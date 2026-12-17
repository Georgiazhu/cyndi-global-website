// Staff project lifecycle: cancel, reopen and complete. One guarded db.batch per action, one audit row per action.
//
//   adminProjectAction(db, { projectNo, action: 'cancel' | 'reopen' | 'complete', expectedPhase, reason?, actor: { id }, now? })
//     -> { ok, projectNo, action, phase, status }
//   derivePhase(facts)                      pure: the phase a cancelled project goes back to when no audit row remembers it
//   lifecycleActions(project, counts)       pure: what the project page may offer (canComplete, canReopen, canCancel, canDelete + reasons)
//
// Rules (design 8.1 plus the owner's decision 5: cancel is refused while an order is active, "active" = not cancelled and not delivered):
//   cancel   phases BRIEF .. ORDER_CONFIRMED, no active order, reason 1..300 characters. phase CANCELLED, status 'cancelled'. 409 ORDERS_ACTIVE.
//   reopen   of CANCELLED: back to the phase of the newest project.cancel audit row (else derivePhase); of COMPLETED: ORDER_CONFIRMED, needs
//            a non-cancelled purchase order. status 'active'.
//   complete the existing adminCompleteProject (phase ORDER_CONFIRMED and one non-cancelled purchase order); this module only checks the phase.
// The UPDATE is this module's own statement WITHOUT a client_id condition (projects without a client can be cancelled and reopened;
// phaseStmt filters on client_id and never matches NULL). `stage` follows legacyStageForPhase and is left alone for CANCELLED.
// A guard statement before and after the write turns a stale page (phase moved meanwhile) into 409 STALE_VERSION and rolls the batch back.
import { auditStatement } from './audit.js';
import { guardStmt, isBatchGuardError, rdxBind } from './batch-guard.js';
import { adminCompleteProject } from './dashboard.js';
import { logActivity } from './project-activity.js';
import { PROJECT_PHASES, SelectionError, legacyStageForPhase } from './selection.js';

export const LIFECYCLE_ACTIONS = Object.freeze(['cancel', 'reopen', 'complete']);
export const CANCELLABLE_PHASES = Object.freeze(['BRIEF', 'SHOWCASE', 'SELECTION_CONFIRMED', 'MOCKUP_APPROVED', 'ORDER_CONFIRMED']);
export const REASON_MAX = 300;
const NO_ACTIVE_ORDER = "NOT EXISTS (SELECT 1 FROM orders WHERE project_no = ?1 AND LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'delivered'))";
const LIVE_PO = "EXISTS (SELECT 1 FROM orders WHERE project_no = ?1 AND order_no LIKE 'ORD-%' AND LOWER(COALESCE(status, '')) <> 'cancelled')";

const fail = (code, message, status, details) => new SelectionError(code, message, { status, details });
const invalid = (field, message) => fail('INVALID_INPUT', message || `Invalid ${field}`, 400, { field });

/** The phase a project without a remembered phase goes back to, from what exists (pure). */
export function derivePhase(facts) {
  const f = facts || {};
  if (f.hasOrder) return 'ORDER_CONFIRMED';
  if (f.sheetConfirmed && f.gate2Met) return 'MOCKUP_APPROVED';
  if (f.sheetConfirmed) return 'SELECTION_CONFIRMED';
  if (f.sheetDraft || f.showcasePublished) return 'SHOWCASE';
  return 'BRIEF';
}

/**
 * What the page may offer for a project (pure). `p` = { phase, status, clientId }, `c` = { orders, liveOrders, activeOrders } (counts).
 * reasons.<action> is the sentence shown next to a greyed button.
 */
export function lifecycleActions(p, c) {
  const phase = String(p?.phase || 'BRIEF');
  const counts = { orders: Number(c?.orders) || 0, liveOrders: Number(c?.liveOrders) || 0, activeOrders: Number(c?.activeOrders) || 0 };
  const noClient = p?.clientId === null || p?.clientId === undefined;
  const reasons = {};
  const canComplete = !noClient && phase === 'ORDER_CONFIRMED' && counts.liveOrders > 0;
  if (!canComplete) {
    reasons.complete = noClient ? 'This project has no client.' : phase === 'COMPLETED' ? 'The project is already completed.'
      : phase === 'CANCELLED' ? 'The project is cancelled.' : phase !== 'ORDER_CONFIRMED' ? 'Place a purchase order first.' : 'Place at least one purchase order first.';
  }
  const canCancel = CANCELLABLE_PHASES.includes(phase) && counts.activeOrders === 0;
  if (!canCancel) reasons.cancel = phase === 'CANCELLED' ? 'The project is already cancelled.' : phase === 'COMPLETED' ? 'A completed project cannot be cancelled. Reopen it first.' : 'Cancel the purchase orders first.';
  const canReopen = phase === 'CANCELLED' || (phase === 'COMPLETED' && counts.liveOrders > 0);
  if (!canReopen) reasons.reopen = 'Only a completed or cancelled project can be reopened.';
  const canDelete = counts.orders === 0;
  if (!canDelete) reasons.delete = 'A project with purchase orders cannot be deleted. Cancel it instead.';
  return { canComplete, canCancel, canReopen, canDelete, readOnly: noClient, reasons };
}

async function loadProject(db, projectNo) {
  const row = await db.prepare("SELECT project_no, phase, status, client_id FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1").bind(projectNo).first();
  if (!row) throw fail('NOT_FOUND', 'Project not found', 404);
  return { projectNo: row.project_no, phase: String(row.phase || 'BRIEF'), status: String(row.status || ''), clientId: row.client_id == null ? null : Number(row.client_id) };
}

/** The phase the newest project.cancel audit row remembers, when it is a phase a project can go back to. */
async function rememberedPhase(db, projectNo) {
  const row = await db.prepare(`SELECT before_json FROM audit_log WHERE entity = 'project' AND entity_id = ?1 AND action = 'project.cancel'
    ORDER BY id DESC LIMIT 1`).bind(projectNo).first();
  if (!row?.before_json) return null;
  try {
    const phase = JSON.parse(row.before_json)?.phase;
    return CANCELLABLE_PHASES.includes(phase) ? phase : null;
  } catch { return null; }
}

async function derivedFacts(db, projectNo) {
  const [sheet, showcase, mock, orders] = await db.batch([
    db.prepare('SELECT status FROM selection_sheets WHERE project_no = ?1').bind(projectNo),
    db.prepare("SELECT COUNT(*) AS n FROM project_showcases WHERE project_no = ?1 AND status = 'published'").bind(projectNo),
    db.prepare("SELECT SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved, SUM(CASE WHEN status <> 'void' THEN 1 ELSE 0 END) AS live FROM mockups WHERE project_no = ?1").bind(projectNo),
    db.prepare(`SELECT ${LIVE_PO} AS ok`).bind(projectNo),
  ]);
  const status = sheet.results?.[0]?.status || '';
  const live = Number(mock.results?.[0]?.live) || 0;
  return {
    sheetConfirmed: status === 'confirmed', sheetDraft: status === 'draft', showcasePublished: Number(showcase.results?.[0]?.n) > 0,
    gate2Met: live > 0 && Number(mock.results?.[0]?.approved) === live, hasOrder: Number(orders.results?.[0]?.ok) > 0,
  };
}

function cleanReason(v, required) {
  if (v === undefined || v === null || v === '') { if (required) throw invalid('reason', 'Please give a reason'); return ''; }
  if (typeof v !== 'string') throw invalid('reason');
  const s = v.replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  if (!s) { if (required) throw invalid('reason', 'Please give a reason'); return ''; }
  if (s.length > REASON_MAX) throw invalid('reason', `The reason can have at most ${REASON_MAX} characters`);
  return s;
}

function moveBatch(db, { projectNo, clientId, from, to, status, now, actorId, action, reason, extraCond, before }) {
  const stage = legacyStageForPhase(to);
  const stageSet = stage == null ? '' : `stage = ${Number(stage)}, `;
  const cond = extraCond ? ` AND ${extraCond}` : '';
  return [
    guardStmt(db, `EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?1 AND status <> 'test_archive' AND phase = ?2)${cond}`, [projectNo, from]),
    rdxBind(db, `UPDATE client_projects SET phase = ?3, status = ?4, ${stageSet}updated_at = ?5 WHERE project_no = ?1 AND status <> 'test_archive' AND phase = ?2${cond}`,
      [projectNo, from, to, status, now]),
    auditStatement(db, {
      at: now, actorKind: 'cyndi_admin', actorId, clientId, entity: 'project', entityId: projectNo, action,
      before: { phase: before || from }, after: { phase: to, ...(reason ? { reason } : {}) },
    }, "EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?12 AND phase = ?13 AND status = ?14)", [projectNo, to, status]),
    guardStmt(db, 'EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?1 AND phase = ?2 AND status = ?3)', [projectNo, to, status]),
  ];
}

export async function adminProjectAction(db, args) {
  const projectNo = args?.projectNo;
  const action = args?.action;
  if (!LIFECYCLE_ACTIONS.includes(action)) throw invalid('action');
  const expected = args?.expectedPhase;
  if (typeof expected !== 'string' || !PROJECT_PHASES.includes(expected)) throw invalid('expectedPhase');
  const actorId = String(args?.actor?.id || '').slice(0, 120);
  if (!actorId) throw invalid('actor');
  const reason = cleanReason(args?.reason, action === 'cancel');
  const now = args?.now || new Date().toISOString();
  const project = await loadProject(db, projectNo);
  if (project.phase !== expected) throw fail('STALE_VERSION', 'The project changed meanwhile, reload', 409, { phase: project.phase });
  const info = { projectNo, action };

  if (action === 'complete') {
    if (project.clientId === null) throw fail('PROJECT_NO_CLIENT', 'This project has no client', 409);
    try {
      await adminCompleteProject(db, projectNo, actorId);
    } catch (e) {
      if (e instanceof SelectionError) throw e;
      if (e?.code && Number(e.status) >= 400 && Number(e.status) < 500) throw fail(String(e.code), e.message, Number(e.status), { phase: project.phase });
      throw e;
    }
    return { ok: true, ...info, phase: 'COMPLETED', status: 'completed' };
  }

  if (action === 'cancel') {
    if (project.phase === 'COMPLETED' || project.phase === 'CANCELLED') throw fail('ALREADY_CLOSED', project.phase === 'CANCELLED' ? 'The project is already cancelled' : 'A completed project cannot be cancelled', 409, { phase: project.phase });
    const active = await db.prepare(`SELECT ${NO_ACTIVE_ORDER} AS ok`).bind(projectNo).first();
    if (!Number(active?.ok)) throw fail('ORDERS_ACTIVE', 'Cancel the purchase orders first', 409);
    try {
      await db.batch(moveBatch(db, { projectNo, clientId: project.clientId, from: project.phase, to: 'CANCELLED', status: 'cancelled', now, actorId, action: 'project.cancel', reason, extraCond: NO_ACTIVE_ORDER }));
    } catch (e) { throw await mapGuardFailure(db, e, projectNo); }
    await logActivity(db, projectNo, 'Cyndi Global', 'project_cancelled', 'Project cancelled by Cyndi Global', 'admin');
    return { ok: true, ...info, phase: 'CANCELLED', status: 'cancelled' };
  }

  // reopen
  if (project.phase === 'CANCELLED') {
    const target = (await rememberedPhase(db, projectNo)) || derivePhase(await derivedFacts(db, projectNo));
    try {
      await db.batch(moveBatch(db, { projectNo, clientId: project.clientId, from: 'CANCELLED', to: target, status: 'active', now, actorId, action: 'project.reopen', reason, before: 'CANCELLED' }));
    } catch (e) { throw await mapGuardFailure(db, e, projectNo); }
    await logActivity(db, projectNo, 'Cyndi Global', 'project_reopened', 'Project reopened by Cyndi Global', 'admin');
    return { ok: true, ...info, phase: target, status: 'active' };
  }
  if (project.phase === 'COMPLETED') {
    const has = await db.prepare(`SELECT ${LIVE_PO} AS ok`).bind(projectNo).first();
    if (!Number(has?.ok)) throw fail('NO_ORDERS', 'This project has no purchase order to go back to', 409);
    try {
      await db.batch(moveBatch(db, { projectNo, clientId: project.clientId, from: 'COMPLETED', to: 'ORDER_CONFIRMED', status: 'active', now, actorId, action: 'project.reopen', reason, extraCond: LIVE_PO }));
    } catch (e) { throw await mapGuardFailure(db, e, projectNo); }
    await logActivity(db, projectNo, 'Cyndi Global', 'project_reopened', 'Project reopened by Cyndi Global', 'admin');
    return { ok: true, ...info, phase: 'ORDER_CONFIRMED', status: 'active' };
  }
  throw fail('WRONG_PHASE', 'Only a completed or cancelled project can be reopened', 409, { phase: project.phase });
}

/** A failed guard means the project (or its orders) changed between the read and the write. */
async function mapGuardFailure(db, e, projectNo) {
  if (!isBatchGuardError(e)) return e;
  const row = await db.prepare("SELECT phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1").bind(projectNo).first().catch(() => null);
  const active = await db.prepare(`SELECT ${NO_ACTIVE_ORDER} AS ok`).bind(projectNo).first().catch(() => null);
  if (row && row.phase !== 'CANCELLED' && active && !Number(active.ok)) return fail('ORDERS_ACTIVE', 'Cancel the purchase orders first', 409);
  return fail('STALE_VERSION', 'The project changed meanwhile, reload', 409, { phase: String(row?.phase || '') });
}

