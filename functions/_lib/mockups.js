// Domain logic for steps 4-5 of the six-step workflow: ONE mockup per product (D32), created automatically when the client
// confirms the selection (D33), submitted by Cyndi, approved or returned by the client one by one, and Gate 2 (D34).
// workflow-redesign.md §3 steps 4-5, §4, §5, §13.2, §14.3.2-14.3.4, §16 S3b and §16.2; workflow-decisions.md D31-D35.
//
// PURE DOMAIN LAYER, like selection.js: no HTTP, no cookies. The endpoint authenticates first (requireClientCapability /
// requireCyndiAdmin) and passes in WHO is acting and WHAT that identity may do:
//   * client tier   args: { clientId, actor: {kind:'client_user', id: customers.id}, caps: ctx.caps, ... }
//   * Cyndi (admin) args: { actor: {kind:'cyndi_admin', id: <admin user name>}, ... }  (clientId optional; when given the
//                          mockup / project must belong to it, else NOT_FOUND)
// Every function re-checks the capability itself (defence in depth): a client function without `caps`, or with the wrong
// capability, is NO_CAPABILITY (403); a Cyndi admin can NEVER approve or return for the client (NO_CAPABILITY), and a client
// can never upload a design file or submit. clientId always comes from the membership row, never from the request.
//
// Tenant rule: every client-tier query carries client_id. A mockup, file, asset or project of another client looks exactly
// like one that does not exist (NOT_FOUND). 403 is only for a missing capability and does not depend on the id.
// Atomicity: every write is one db.batch() that starts with guardStmt() and ends with a result check (§3 hard rule). Nothing
// relies on meta.changes after the commit. The 0021b / 0021c triggers are a back-stop, the code works without them.
// No e-mail anywhere (D31). No price, no stock anywhere (a mockup has none). No personal data in audit_log: ids, rounds, counts.
// Files: PNG / JPEG / WebP only, recognised by the leading bytes (upload-sniff.js), never by the declared type or the name,
// <= 10 MB, R2 only (no bucket = STORAGE_UNAVAILABLE, nothing is stored in D1). Keys are random and private
// (`mockups/...`, `assets/...`; /api/media serves `warehouse/...` only); reading goes through getFileForRead + an
// authenticated route (phase 2).
//
// ===== EXPORTED API ======================================================================================
//   MockupError(code, message, {status, details})   extends SelectionError; MOCKUP_ERROR_CODES; MOCKUP_LIMITS
//   ensureMockupTodos(db, {projectNo, clientId, actor?, now?}) -> {revision, created, revived, voided, kept, phase}
//        idempotent; the same four writes as the confirm batch (mockup-sql.js), then Gate 2 is recomputed in BOTH directions
//        (SELECTION_CONFIRMED <-> MOCKUP_APPROVED). errors: INVALID_INPUT, NOT_FOUND, GATE1_NOT_CONFIRMED, WRONG_PHASE
//   listMockupTodos(db, {clientId?, projectNo?}) -> {items, counts:{mockups, projects}}   (Cyndi; todo + returned; no actor needed
//        because it only reads; the endpoint checks the admin cookie)
//   listMockups(db, {actor, clientId?, caps?, projectNo?, status?}) -> {groups, counts, truncated}
//        client: needs mockup.view; never a todo, never a file with round NULL; groups have progress {ready,total}
//        Cyndi: everything incl. todo and files still in preparation
//   getMockup(db, {actor, mockupId, clientId?, caps?}) -> mockup view (same visibility rules)
//   uploadMockupFile(db, {actor:cyndi, bucket, mockupId, bytes, label?, clientId?, now?}) -> {file, mockup}
//        a design is a SET of 1..12 images (MOCKUP_LIMITS.FILES_PER_ROUND); `position` orders them, the first one is the main image
//   deleteMockupFile(db, {actor:cyndi, bucket?, mockupId, fileId, clientId?, now?}) -> {deleted:true}   only a file of the round in preparation
//   reorderMockupFiles(db, {actor:cyndi, mockupId, fileIds, clientId?, now?}) -> {order:[fileId...]}   the whole set of the round in preparation
//   submitMockup(db, {actor:cyndi, mockupId, note?, clientId?, now?}) -> {mockup, files}
//        the files in preparation become the new round; a resubmit replaces the whole set (older rounds are kept in storage but
//        never shown or served again; approve / return always apply to the whole set)
//   pickMockup(db, {actor:client, caps, clientId, mockupId, round, optionId, contentHash?, now?}) -> {mockup, project, gate2}  (selects only; on an approved mockup it takes the approval back)
//   approveMockup(db, {actor:client, caps, clientId, mockupId, round, contentHash, optionId?, ipHash?, now?}) -> {mockup, project, gate2}  (approves the picked option)
//   unapproveMockup(db, {actor:client, caps, clientId, mockupId, round, now?}) -> {mockup, project, gate2}
//   returnMockup(db, {actor:client, caps, clientId, mockupId, round, contentHash?, reason, images?, bucket?, ipHash?, now?}) -> {mockup, project}
//        also records the reason as a comment (kind 'return') with up to 10 images
//   addComment(db, {actor, caps?, clientId?, mockupId, body, images?, bucket?, now?}) -> {comment}   up to 10 images (bytes, 25 MB together) per comment
//   uploadAsset(db, {actor:client, caps, clientId, bucket, projectNo, bytes, fileName?, now?}) -> {asset}
//   listAssets(db, {actor, caps?, clientId?, projectNo}) -> {assets}
//   getFileForRead(db, {actor, kind:'mockup'|'asset'|'comment', fileId, clientId?, caps?}) -> {key, contentType, size, sha256, fileName?}
//        the authenticated read path decides here what a caller may open; the route streams the object with the stored type
//   assertGate2(db, projectNo, {revision?, contentHash?, clientId?}) -> {ok:true, revision, contentHash, mockupIds} | {ok:false, code:'GATE2_NOT_APPROVED', status:409}
// ==========================================================================================================
import { auditStatement } from './audit.js';
import { guardStmt, isBatchGuardError, rdxBind } from './batch-guard.js';
import { logActivity } from './project-activity.js';
import { ensureMockupSchema } from './selection-schema.js';
import { PROJECT_NO_RE, SelectionError, computeContentHash, computeLegacyContentHash, phaseStmt } from './selection.js';
import {
  MOCKUP_TODO_STATUSES, gate2ConditionSql, mockupSyncAuditStatement, mockupSyncStatements, mockupsConsistentSql, planMockupSync,
} from './mockup-sql.js';
import { sniffImageType } from './upload-sniff.js';
import { humanizeField, tooLongMessage } from './text-limits.js';

export { gate2ConditionSql };
export const MOCKUP_LIMITS = Object.freeze({
  FILE_BYTES: 10 * 1024 * 1024, FILES_PER_ROUND: 12, COMMENT_IMAGES: 10, COMMENT_TOTAL_BYTES: 25 * 1024 * 1024, ASSETS_PER_PROJECT: 50, LABEL: 80, NOTE: 600, REASON: 600, COMMENT: 2000,
  COMMENTS_PER_MOCKUP: 300, FILE_NAME: 120, MAX_GROUPS: 100, TODO_ITEMS: 200,
  // design options (0027): several per product and round; no fixed maximum for the owner, 50 is a technical safety ceiling
  OPTIONS_PER_ROUND: 50, OPTION_DESCRIPTION: 300,
});
const CHUNK = 90; // D1 allows 100 bound values per statement
const HASH_RE = /^[a-f0-9]{64}$/;
const CLIENT_STATUS_FILTER = ['submitted', 'approved', 'returned', 'void'];
const ADMIN_STATUS_FILTER = ['todo', 'submitted', 'approved', 'returned', 'void'];

// ---- errors ----------------------------------------------------------------------------------------------
const STATUS = {
  NO_CAPABILITY: 403, GATE2_NOT_APPROVED: 409, WRONG_STATUS: 409, MOCKUP_VOID: 409, NO_FILES: 409, FILE_LIMIT: 409,
  FILE_TOO_LARGE: 413, UNSUPPORTED_FILE_TYPE: 400, STORAGE_UNAVAILABLE: 503, STORAGE_ERROR: 503,
  NOT_FOUND: 404, INVALID_INPUT: 400, STALE_VERSION: 409, GATE1_NOT_CONFIRMED: 409, WRONG_PHASE: 409, CONFLICT: 409,
  SCHEMA_MISSING: 503, SCHEMA_OUTDATED: 503, LIMIT_EXCEEDED: 400, OPTION_REQUIRED: 400, ORDER_EXISTS: 409,
};
export const MOCKUP_ERROR_CODES = Object.freeze(Object.keys(STATUS));
export class MockupError extends SelectionError {
  constructor(code, message, { status, details } = {}) {
    super(code, message, { status: status || STATUS[code] || 400, details });
    this.name = 'MockupError';
  }
}
const fail = (code, message, details) => new MockupError(code, message, { details });
const invalid = (field, reason, message) => fail('INVALID_INPUT', message || `Invalid ${field}`, { field, reason });
const notFound = (what = 'Not found') => fail('NOT_FOUND', what);

// ---- small helpers -------------------------------------------------------------------------------------------
const nowIso = () => new Date().toISOString();
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const CTRL_ALL = /[\u0000-\u001F\u007F]/g;
const CTRL_KEEP_NL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const marks = (n, from = 1) => Array.from({ length: n }, (_, i) => `?${i + from}`).join(', ');
function chunks(list, size = CHUNK) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
function posInt(v, field, { optional = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return undefined;
    throw invalid(field, 'required');
  }
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d{1,12}$/.test(v) ? Number(v) : NaN);
  if (!Number.isInteger(n) || n < 1) throw invalid(field, 'range');
  return n;
}
const projectNoOf = (v) => {
  if (typeof v !== 'string' || !PROJECT_NO_RE.test(v)) throw invalid('projectNo', 'format', 'Invalid project number');
  return v;
};
function text(v, field, max, { newline = false, required = false } = {}) {
  if (v === undefined || v === null) {
    if (required) throw invalid(field, 'required');
    return '';
  }
  if (typeof v !== 'string') throw invalid(field, 'type');
  const s = v.replace(newline ? CTRL_KEEP_NL : CTRL_ALL, '').trim();
  if (required && !s) throw invalid(field, 'required');
  if (s.length > max) throw invalid(field, 'too_long', tooLongMessage(humanizeField(field), max, s.length));
  return s;
}
const capsOf = (caps) => (caps instanceof Set ? caps : new Set(Array.isArray(caps) ? caps : []));
/** NO_CAPABILITY unless the passed capability set has `cap`. A missing set fails closed. */
function needCap(caps, cap) {
  if (!capsOf(caps).has(cap)) throw fail('NO_CAPABILITY', 'You do not have permission to do this', { capability: cap });
}
/** The acting identity. kinds: the allowed actor kinds of the function. Returns the audit shape plus the raw id. */
function actorOf(actor, kinds) {
  if (!isObj(actor) || !kinds.includes(actor.kind) || actor.id === undefined || actor.id === null || String(actor.id) === '') {
    // a wrong KIND is a permission problem (a client calling Cyndi's function or the other way round), not a typo
    if (isObj(actor) && typeof actor.kind === 'string' && ['client_user', 'cyndi_admin', 'system'].includes(actor.kind)) {
      throw fail('NO_CAPABILITY', 'You do not have permission to do this', { actorKind: actor.kind });
    }
    throw invalid('actor', 'required', 'actor is required');
  }
  return { actorKind: actor.kind, actorId: String(actor.id).slice(0, 120) };
}
async function prep(db) {
  if (!db || typeof db.prepare !== 'function') throw new Error('mockups: db is required');
  try { await ensureMockupSchema(db); } catch (e) {
    if (e?.code === 'SCHEMA_OUTDATED') throw fail('SCHEMA_OUTDATED', e.message, { columns: e.columns });
    throw e;
  }
}
class GuardFailure extends Error {}
function mapDbError(e) {
  if (e instanceof SelectionError || e instanceof GuardFailure) return e;
  if (isBatchGuardError(e)) return new GuardFailure('guard');
  const msg = `${String(e?.message || e || '')} ${String(e?.cause?.message || '')}`;
  if (/GATE1_NOT_CONFIRMED/.test(msg)) return fail('GATE1_NOT_CONFIRMED', 'The selection sheet is not confirmed (Gate 1)');
  if (/MOCKUP_FILE_LOCKED|MOCKUP_EDGE_NOT_ALLOWED|DOCUMENT_IMMUTABLE|MOCKUP_OPTION_LOCKED|MOCKUP_OPTION_MISMATCH|MOCKUP_PICK_INVALID|MOCKUP_PICK_REQUIRED/.test(msg)) return fail('WRONG_STATUS', 'The mockup is not in a state that allows this');
  if (/UNIQUE constraint failed|PRIMARY KEY/.test(msg)) return fail('CONFLICT', 'The mockup changed at the same moment, please retry');
  if (/no such table|no such column/i.test(msg)) return fail('SCHEMA_MISSING', 'The mockup tables are not installed yet');
  return e;
}
async function runBatch(db, statements) {
  try { return await db.batch(statements); } catch (e) {
    // a database that still has the 0022 CHECK (position BETWEEN 1 AND 3) refuses the 4th image of a comment: say which file to paste
    if (/CHECK constraint failed: position BETWEEN 1 AND 3/i.test(String(e?.message || e))) throw fail('SCHEMA_OUTDATED', 'More than 3 images per comment needs migration 0023 (0023_mockup_comment_images_limit.sql)');
    throw mapDbError(e);
  }
}
const sha256Hex = async (bytes) => [...new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');
const hashOf = async (value) => sha256Hex(new TextEncoder().encode(JSON.stringify(value)));

// ---- loading ---------------------------------------------------------------------------------------------------
// Frozen mockup documents survive archival. Check the project before exposing their metadata or object keys.
const LIVE_MOCKUP_PROJECT = "JOIN client_projects p ON p.project_no = m.project_no AND p.client_id = m.client_id AND p.status <> 'test_archive'";
const LIVE_ASSET_PROJECT = `EXISTS (SELECT 1 FROM client_projects p WHERE p.project_no = project_assets.project_no
  AND p.client_id = project_assets.client_id AND p.status <> 'test_archive')`;
const MOCKUP_COLS = `m.id, m.project_no, m.client_id, m.product_id, m.status, m.round, m.selection_revision, m.selection_hash, m.lines_hash,
  m.note, m.content_hash, m.submitted_at, m.decided_by, m.decided_at, m.decision_note, m.created_at, m.updated_at,
  m.picked_option_id, m.picked_by, m.picked_at, p.phase AS project_phase, p.title AS project_title`;
/** A mockup row (with its project's phase) or NOT_FOUND. clientId given = only that client's mockups. */
async function loadMockup(db, mockupId, clientId) {
  const sql = `SELECT ${MOCKUP_COLS} FROM mockups m ${LIVE_MOCKUP_PROJECT}
    WHERE m.id = ?1${clientId == null ? '' : ' AND m.client_id = ?2'}`;
  const row = await (clientId == null ? db.prepare(sql).bind(mockupId) : db.prepare(sql).bind(mockupId, clientId)).first();
  if (!row) throw notFound('Mockup not found');
  return row;
}
async function sheetOf(db, projectNo) {
  return db.prepare(`SELECT s.status, s.revision, s.content_hash, s.client_id FROM selection_sheets s
    JOIN client_projects p ON p.project_no = s.project_no AND p.client_id = s.client_id
    WHERE s.project_no = ?1 AND p.status <> 'test_archive'`).bind(projectNo).first();
}
/** Gate 1 for one mockup: the sheet is confirmed (else GATE1_NOT_CONFIRMED) and the mockup is bound to it (else STALE_VERSION). */
function assertBound(m, sheet) {
  if (!sheet || sheet.status !== 'confirmed') throw fail('GATE1_NOT_CONFIRMED', 'The selection sheet is being changed (Gate 1)');
  if (Number(sheet.revision) !== Number(m.selection_revision) || sheet.content_hash !== m.selection_hash) {
    throw fail('STALE_VERSION', 'The mockup was made for an earlier version of the selection', { currentRevision: Number(sheet.revision) });
  }
  if (!['SELECTION_CONFIRMED', 'MOCKUP_APPROVED'].includes(m.project_phase)) throw fail('WRONG_PHASE', 'The project is closed', { phase: m.project_phase });
}
// "This mockup (?1) is bound to the confirmed sheet and its project is open": the SQL form of assertBound, first statement of every write.
const BOUND_SQL = `EXISTS (SELECT 1 FROM mockups m JOIN selection_sheets s ON s.project_no = m.project_no AND s.status = 'confirmed'
  AND s.revision = m.selection_revision AND s.content_hash = m.selection_hash
  ${LIVE_MOCKUP_PROJECT} AND p.phase IN ('SELECTION_CONFIRMED', 'MOCKUP_APPROVED') WHERE m.id = ?1`;
const productLines = async (db, projectNo, productId) => (await db.prepare(`SELECT product_id, note, (SELECT sc.colors_json FROM shortlist_colors sc WHERE sc.project_no=selection_sheet_lines.project_no AND sc.product_id=selection_sheet_lines.product_id) AS picked_colors_json FROM selection_sheet_lines
  WHERE project_no = ?1 AND product_id = ?2 ORDER BY line_no`).bind(projectNo, productId).all()).results || [];
const touch = async (db, projectNo, actorName, kind, detail, side) => logActivity(db, projectNo, actorName || (side === 'admin' ? 'Cyndi' : 'Client'), kind, detail, side);

// ---- ensureMockupTodos -----------------------------------------------------------------------------------
/**
 * Make the mockups of a confirmed selection exactly right, idempotently. confirmSheet does the same inside its own batch
 * (mockup-sql.js); this is the standalone version (repair, seed scripts, tests). One todo per distinct product, a void mockup whose
 * product is back returns to todo on the same row, mockups of products that left become void, kept ones move to the current
 * (revision, hash), then Gate 2 is recomputed in both directions. A second call changes nothing.
 */
export async function ensureMockupTodos(db, args) {
  await prep(db);
  const projectNo = projectNoOf(args?.projectNo);
  const clientId = posInt(args?.clientId, 'clientId');
  const actor = actorOf(args?.actor || { kind: 'system', id: 'system' }, ['client_user', 'cyndi_admin', 'system']);
  const now = args?.now || nowIso();
  const project = await db.prepare("SELECT phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND client_id = ?2").bind(projectNo, clientId).first();
  if (!project) throw notFound('Project not found');
  const sheet = await sheetOf(db, projectNo);
  if (!sheet || sheet.status !== 'confirmed' || Number(sheet.client_id) !== clientId) throw fail('GATE1_NOT_CONFIRMED', 'The selection sheet is not confirmed (Gate 1)');
  if (!['SELECTION_CONFIRMED', 'MOCKUP_APPROVED'].includes(project.phase)) throw fail('WRONG_PHASE', 'The project is not at the mockup step', { phase: project.phase });
  const revision = Number(sheet.revision);
  const hash = sheet.content_hash;
  const lines = (await db.prepare('SELECT DISTINCT product_id FROM selection_sheet_lines WHERE project_no = ?1').bind(projectNo).all()).results || [];
  const plan = await planMockupSync(db, { projectNo, clientId, productIds: lines.map((l) => l.product_id) });
  const changed = plan.created + plan.revived + plan.voided > 0;
  const statements = [
    guardStmt(db, `EXISTS (SELECT 1 FROM selection_sheets s JOIN client_projects p ON p.project_no = s.project_no AND p.client_id = s.client_id
      WHERE s.project_no = ?1 AND s.client_id = ?2 AND s.status = 'confirmed' AND s.revision = ?3 AND s.content_hash = ?4
        AND p.status <> 'test_archive' AND p.phase IN ('SELECTION_CONFIRMED', 'MOCKUP_APPROVED'))`, [projectNo, clientId, revision, hash]),
    ...mockupSyncStatements(db, { projectNo, clientId, revision, hash, now }),
    // Gate 2 forwards (all live mockups approved) and backwards (a new todo appeared on a project that was already approved)
    phaseStmt(db, { projectNo, clientId, from: 'SELECTION_CONFIRMED', to: 'MOCKUP_APPROVED', now, cond: gate2ConditionSql('?1', '?5', '?6'), condBinds: [revision, hash] }),
    auditStatement(db, {
      at: now, ...actor, clientId, entity: 'project', entityId: projectNo, action: 'project.phase',
      before: { phase: 'SELECTION_CONFIRMED' }, after: { phase: 'MOCKUP_APPROVED' },
    }, 'changes() > 0'),
    phaseStmt(db, { projectNo, clientId, from: 'MOCKUP_APPROVED', to: 'SELECTION_CONFIRMED', now, cond: `NOT ${gate2ConditionSql('?1', '?5', '?6')}`, condBinds: [revision, hash] }),
    auditStatement(db, {
      at: now, ...actor, clientId, entity: 'project', entityId: projectNo, action: 'project.phase',
      before: { phase: 'MOCKUP_APPROVED' }, after: { phase: 'SELECTION_CONFIRMED' },
    }, 'changes() > 0'),
    ...(changed ? [mockupSyncAuditStatement(db, { projectNo, clientId, actor, revision, plan, now })] : []),
    guardStmt(db, `EXISTS (SELECT 1 FROM selection_sheets WHERE project_no = ?1 AND status = 'confirmed' AND revision = ?3 AND content_hash = ?2)
      AND ${mockupsConsistentSql('?1', '?3', '?2')}`, [projectNo, hash, revision]),
  ];
  try { await runBatch(db, statements); } catch (e) {
    if (e instanceof GuardFailure) throw fail('CONFLICT', 'The selection changed at the same moment, please retry');
    throw e;
  }
  const after = await db.prepare("SELECT phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1").bind(projectNo).first();
  return { revision, ...plan, phase: after?.phase || project.phase };
}

// ---- Gate 2 ----------------------------------------------------------------------------------------------------
/**
 * Gate 2 (D34): every live (non-void) mockup of the project is approved at the CONFIRMED selection, there is at least one, and
 * every product of the selection has one. Returns a result and never throws for "closed". Quotes and orders call this (S4a);
 * its SQL form, gate2ConditionSql, goes into the INSERT ... WHERE of the writing statement.
 */
export async function assertGate2(db, projectNo, opts = {}) {
  await prep(db);
  const closed = { ok: false, code: 'GATE2_NOT_APPROVED', status: 409, message: 'Not every design is approved yet (Gate 2)' };
  if (typeof projectNo !== 'string' || !PROJECT_NO_RE.test(projectNo)) return closed;
  const sheet = await sheetOf(db, projectNo);
  if (!sheet || sheet.status !== 'confirmed') return closed;
  if (opts.revision !== undefined && Number(opts.revision) !== Number(sheet.revision)) return closed;
  if (opts.contentHash !== undefined && opts.contentHash !== sheet.content_hash) return closed;
  if (opts.clientId !== undefined && Number(opts.clientId) !== Number(sheet.client_id)) return closed;
  const ok = await db.prepare(`SELECT 1 AS x WHERE ${gate2ConditionSql('?1', '?2', '?3')}`).bind(projectNo, Number(sheet.revision), sheet.content_hash).first();
  if (!ok) return closed;
  const ids = (await db.prepare("SELECT id FROM mockups WHERE project_no = ?1 AND status <> 'void' ORDER BY id").bind(projectNo).all()).results || [];
  return { ok: true, revision: Number(sheet.revision), contentHash: sheet.content_hash, mockupIds: ids.map((r) => Number(r.id)) };
}

/**
 * Gate 2 for display: the SAME predicate as assertGate2 (so the Portal never offers an order the server will refuse), plus the numbers
 * for the sentence "N of M approved". total counts the live mockups, or the products of the Shortlist when some have no mockup yet.
 * Returns { ok, approved, total }; never throws for "closed".
 */
export async function gate2Summary(db, projectNo) {
  await prep(db);
  const valid = typeof projectNo === 'string' && PROJECT_NO_RE.test(projectNo);
  const sheet = valid ? await sheetOf(db, projectNo) : null;
  if (!sheet) return { ok: false, approved: 0, total: 0 };
  const rev = sheet ? Number(sheet.revision) : 0;
  const hash = sheet ? sheet.content_hash : '';
  const no = String(projectNo);
  // The predicate, the approved count and the product count are independent reads: one round trip (db.batch) instead of three in a row.
  const [gate, mRes, pRes] = await db.batch([
    db.prepare(`SELECT 1 AS x WHERE ${gate2ConditionSql('?1', '?2', '?3')}`).bind(no, rev, hash),
    db.prepare(`SELECT COALESCE(SUM(status <> 'void'), 0) AS live,
      COALESCE(SUM(status = 'approved' AND selection_revision = ?2 AND selection_hash = ?3
        AND (picked_option_id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM mockup_options o WHERE o.mockup_id = mockups.id AND o.round = mockups.round))), 0) AS approved
    FROM mockups WHERE project_no = ?1`).bind(no, rev, hash),
    db.prepare('SELECT COUNT(DISTINCT product_id) AS n FROM selection_sheet_lines WHERE project_no = ?1').bind(no),
  ]);
  const ok = valid && !!sheet && sheet.status === 'confirmed' && ((gate && gate.results) || []).length > 0;
  const m = (mRes && mRes.results && mRes.results[0]) || {};
  const prod = pRes && pRes.results && pRes.results[0];
  const live = Number(m.live) || 0;
  return { ok, approved: Number(m.approved) || 0, total: Math.max(live, Number(prod?.n) || 0) };
}
// ---- Cyndi's to do list ------------------------------------------------------------------------------------
/**
 * `todo` (new) and `returned` (needs rework) mockups, across projects and clients, oldest first, at most 200; counts are over ALL
 * of them (nav badge). Cancelled projects are left out. `selectionOpen` = the client reopened the selection (Gate 1 is closed, so
 * Cyndi cannot act yet). clientId / projectNo narrow the list. The endpoint checks the admin cookie; there is no personal data here.
 */
export async function listMockupTodos(db, args = {}) {
  await prep(db);
  const where = ["m.status IN ('todo', 'returned')", "p.phase <> 'CANCELLED'"];
  const binds = [];
  if (args.clientId !== undefined && args.clientId !== null) {
    const id = posInt(args.clientId, 'clientId');
    const exists = await db.prepare('SELECT 1 AS x FROM clients WHERE id = ?1').bind(id).first();
    if (!exists) throw notFound('Client not found');
    binds.push(id); where.push(`m.client_id = ?${binds.length}`);
  }
  if (args.projectNo !== undefined && args.projectNo !== null) {
    binds.push(projectNoOf(args.projectNo)); where.push(`m.project_no = ?${binds.length}`);
  }
  const from = `FROM mockups m ${LIVE_MOCKUP_PROJECT} JOIN clients cl ON cl.id = m.client_id
    LEFT JOIN showcase_products sp ON sp.id = m.product_id AND sp.client_id = m.client_id
    LEFT JOIN selection_sheets s ON s.project_no = m.project_no
    WHERE ${where.join(' AND ')}`;
  const list = await db.prepare(`SELECT m.id, m.project_no, m.client_id, m.product_id, m.status, m.round, m.updated_at, m.decided_at, m.decision_note,
      p.title AS project_title, cl.name AS client_name, sp.name AS product_name, sp.sku AS product_sku, sp.image AS product_image,
      CASE WHEN s.status = 'confirmed' THEN 0 ELSE 1 END AS selection_open
    ${from}
    ORDER BY CASE WHEN m.status = 'returned' THEN m.decided_at ELSE m.updated_at END ASC, m.id ASC LIMIT ${MOCKUP_LIMITS.TODO_ITEMS}`)
    .bind(...binds).all();
  const totals = await db.prepare(`SELECT COUNT(*) AS mockups, COUNT(DISTINCT m.project_no) AS projects ${from}`).bind(...binds).first();
  return {
    items: (list.results || []).map((r) => ({
      mockupId: Number(r.id), projectNo: r.project_no, projectName: r.project_title, clientId: Number(r.client_id), clientName: r.client_name,
      productId: r.product_id, productName: r.product_name ?? null, sku: r.product_sku ?? null, image: r.product_image || null,
      status: r.status, round: Number(r.round), waitingSince: r.status === 'returned' ? r.decided_at : r.updated_at,
      returnReason: r.status === 'returned' ? r.decision_note : null, selectionOpen: Number(r.selection_open) === 1,
    })),
    counts: { mockups: Number(totals?.mockups) || 0, projects: Number(totals?.projects) || 0 },
  };
}

// ---- views -----------------------------------------------------------------------------------------------------
async function inChunks(list, fn) {
  // chunks are independent reads: one round trip in parallel instead of one after another (order is kept)
  return (await Promise.all(chunks(list).map(fn))).flat();
}
const fileOut = (f, admin) => ({
  id: Number(f.id), label: f.label, contentType: f.content_type, size: Number(f.size_bytes), round: f.round == null ? null : Number(f.round),
  position: Number(f.position) || 0, optionId: f.option_id == null ? null : Number(f.option_id), createdAt: f.created_at,
  ...(admin ? { uploadedBy: f.uploaded_by } : {}),
});
/** { id, label, contentType, round, createdAt } of the first file of the highest submitted round, or null (no design yet). */
function latestOf(files) {
  let best = null;
  for (const f of files) {
    if (f.round == null) continue;
    if (!best || Number(f.round) > Number(best.round)) best = f;
  }
  return best ? { id: Number(best.id), label: best.label, contentType: best.content_type, round: Number(best.round), createdAt: best.created_at } : null;
}
/**
 * Views of mockup rows (already filtered by the caller). admin = Cyndi's view (everything, also files still in preparation and
 * todo); client = only what the client may see. Products are looked up per client, never across clients.
 */
async function buildViews(db, rows, { admin }) {
  if (!rows.length) return [];
  const ids = rows.map((r) => Number(r.id));
  // only the CURRENT set: the files of the current round, and for Cyndi also the round in preparation (round NULL).
  // Files of older rounds stay in storage but are never listed (no history, owner decision).
  const decidedBy = [...new Set(rows.flatMap((r) => [r.decided_by, r.picked_by]).filter((v) => v != null))];
  const byClient = new Map();
  for (const r of rows) {
    if (!byClient.has(r.client_id)) byClient.set(r.client_id, new Set());
    byClient.get(r.client_id).add(r.product_id);
  }
  const projects = [...new Set(rows.map((r) => r.project_no))];
  // The reads below depend only on `rows`, not on each other: they run together (one round trip of waiting).
  const [files, comments, commentImages, nameRows, productRows, lineRows, archiveRows, optionRows, olderFiles] = await Promise.all([
    inChunks(ids, async (part) => (await db.prepare(`SELECT f.id, f.mockup_id, f.label, f.content_type, f.size_bytes, f.round, f.position, f.option_id, f.uploaded_by, f.created_at
    FROM mockup_files f JOIN mockups m ON m.id = f.mockup_id
    WHERE f.mockup_id IN (${marks(part.length)}) AND (f.round = m.round${admin ? ' OR f.round IS NULL' : ''})
    ORDER BY COALESCE(f.round, 2147483647), f.position, f.id`).bind(...part).all()).results || []),
    inChunks(ids, async (part) => (await db.prepare(`SELECT c.id, c.mockup_id, c.author_kind, c.kind, c.body, c.created_at, cu.display_name
    FROM mockup_comments c LEFT JOIN customers cu ON c.author_kind = 'client_user' AND cu.id = CAST(c.author_id AS INTEGER) AND cu.client_id = c.client_id
    WHERE c.mockup_id IN (${marks(part.length)}) ORDER BY c.id`).bind(...part).all()).results || []),
    // ids and metadata of comment images only (never a key); a todo mockup's comments are not shown to a client by the caller
    inChunks(ids, async (part) => (await db.prepare(`SELECT id, comment_id, content_type, position FROM mockup_comment_images
    WHERE mockup_id IN (${marks(part.length)}) ORDER BY comment_id, position`).bind(...part).all()).results || []),
    inChunks(decidedBy, async (part) => (await db.prepare(`SELECT id, client_id, display_name FROM customers WHERE id IN (${marks(part.length)})`).bind(...part).all()).results || []),
    // products are looked up per client, never across clients
    Promise.all([...byClient].map(([cid, set]) => inChunks([...set], async (part) => (await db.prepare(`SELECT id, sku, name, image, colors_json FROM showcase_products
      WHERE client_id = ?1 AND id IN (${marks(part.length, 2)})`).bind(cid, ...part).all()).results || []).then((list) => list.map((r) => [cid, r])))),
    inChunks(projects, async (part) => (await db.prepare(`SELECT project_no, product_id, note, (SELECT sc.colors_json FROM shortlist_colors sc WHERE sc.project_no=selection_sheet_lines.project_no AND sc.product_id=selection_sheet_lines.product_id) AS picked_colors_json FROM selection_sheet_lines
    WHERE project_no IN (${marks(part.length)}) ORDER BY project_no, line_no`).bind(...part).all()).results || []),
    // the variant rows of a migrated Shortlist (migration 0025): a mockup submitted before it stored the hash of those rows
    inChunks(projects, async (part) => (await db.prepare(`SELECT project_no, product_id, color_id, size, qty, note FROM selection_line_archive
    WHERE project_no IN (${marks(part.length)}) ORDER BY project_no, line_no`).bind(...part).all()).results || []),
    // design options (0027) of every round; a client never sees an option in preparation
    inChunks(ids, async (part) => (await db.prepare(`SELECT ${OPTION_COLS} FROM mockup_options
    WHERE mockup_id IN (${marks(part.length)})${admin ? '' : ' AND round IS NOT NULL'} ORDER BY mockup_id, round, position, id`).bind(...part).all()).results || []),
    // the images of earlier rounds (shown read only, collapsed)
    inChunks(ids, async (part) => (await db.prepare(`SELECT f.id, f.mockup_id, f.label, f.content_type, f.size_bytes, f.round, f.position, f.option_id, f.uploaded_by, f.created_at
    FROM mockup_files f JOIN mockups m ON m.id = f.mockup_id
    WHERE f.mockup_id IN (${marks(part.length)}) AND f.round IS NOT NULL AND f.round < m.round ORDER BY f.round, f.position, f.id`).bind(...part).all()).results || []),
  ]);
  const imagesOf = new Map();
  for (const i of commentImages) (imagesOf.get(Number(i.comment_id)) || imagesOf.set(Number(i.comment_id), []).get(Number(i.comment_id)))
    .push({ id: Number(i.id), contentType: i.content_type, position: Number(i.position) });
  const names = new Map();
  for (const r of nameRows) names.set(Number(r.id), r);
  const products = new Map();
  for (const [cid, r] of productRows.flat()) products.set(`${cid}:${r.id}`, r);
  const byFile = new Map(); const byComment = new Map(); const byLines = new Map();
  for (const f of files) (byFile.get(Number(f.mockup_id)) || byFile.set(Number(f.mockup_id), []).get(Number(f.mockup_id))).push(f);
  for (const c of comments) (byComment.get(Number(c.mockup_id)) || byComment.set(Number(c.mockup_id), []).get(Number(c.mockup_id))).push(c);
  for (const l of lineRows) {
    const k = `${l.project_no}:${l.product_id}`;
    (byLines.get(k) || byLines.set(k, []).get(k)).push(l);
  }
  const byArchive = new Map();
  for (const l of archiveRows) {
    const k = `${l.project_no}:${l.product_id}`;
    (byArchive.get(k) || byArchive.set(k, []).get(k)).push(l);
  }
  const optionsBy = new Map();
  for (const o of optionRows) (optionsBy.get(Number(o.mockup_id)) || optionsBy.set(Number(o.mockup_id), []).get(Number(o.mockup_id))).push(o);
  const olderBy = new Map();
  for (const f of olderFiles) (olderBy.get(Number(f.mockup_id)) || olderBy.set(Number(f.mockup_id), []).get(Number(f.mockup_id))).push(f);
  const out = [];
  for (const r of rows) {
    const product = products.get(`${r.client_id}:${r.product_id}`) || null;
    const opts = optionsBy.get(Number(r.id)) || [];
    const allFiles = [...(byFile.get(Number(r.id)) || []), ...(olderBy.get(Number(r.id)) || [])];
    /** The options of one round (null = in preparation), each with its images; images without an option row (a design made before
     * options existed) form one option "A" with id null. */
    const optionsOf = (round) => {
      const real = opts.filter((o) => (o.round == null ? null : Number(o.round)) === round);
      const fs = allFiles.filter((f) => (f.round == null ? null : Number(f.round)) === round);
      const list = real.map((o) => ({ ...optionOut(o), files: fs.filter((f) => Number(f.option_id) === Number(o.id)).map((f) => fileOut(f, admin)) }));
      const orphan = fs.filter((f) => !real.some((o) => Number(o.id) === Number(f.option_id)));
      if (orphan.length) list.push({ id: null, label: real.length ? optionLabel(real.length) : 'A', description: '', position: 0, round, createdAt: orphan[0].created_at, files: orphan.map((f) => fileOut(f, admin)) });
      for (const o of list) o.main = o.files.length ? { id: o.files[0].id, contentType: o.files[0].contentType } : null;
      return list;
    };
    const submittedRound = Number(r.round) >= 1 && r.status !== 'todo' ? Number(r.round) : null;
    const currentOptions = submittedRound ? optionsOf(submittedRound) : [];
    const earlierRounds = [];
    for (let k = 1; k < Number(r.round); k += 1) {
      const list = optionsOf(k);
      if (list.length) earlierRounds.push({ round: k, options: list });
    }
    const pickedOption = r.picked_option_id == null ? null : currentOptions.find((o) => o.id === Number(r.picked_option_id)) || null;
    const picker = r.picked_by != null ? names.get(Number(r.picked_by)) : null;
    const lines = byLines.get(`${r.project_no}:${r.product_id}`) || [];
    // lines_hash is the product-level hash (sel2); a mockup submitted before migration 0025 stored the hash of the variant rows (sel1)
    const hash = r.lines_hash ? await computeContentHash(lines) : null;
    const archived = byArchive.get(`${r.project_no}:${r.product_id}`) || [];
    const legacy = r.lines_hash && archived.length && hash !== r.lines_hash ? await computeLegacyContentHash(archived) : null;
    const decider = r.decided_by != null ? names.get(Number(r.decided_by)) : null;
    const view = {
      id: Number(r.id), projectNo: r.project_no, productId: r.product_id,
      productName: product ? product.name : null, sku: product ? product.sku : null, image: product ? product.image : null,
      status: r.status, round: Number(r.round), submittedAt: r.submitted_at || null, note: !admin && r.status === 'todo' ? null : r.note,
      // the approve request carries it together with `round`; only a submitted mockup can be approved
      contentHash: admin || r.status === 'submitted' || r.status === 'approved' ? r.content_hash || null : null,
      // computed, not stored: the product's lines changed after the mockup was submitted (D35)
      linesChanged: r.lines_hash ? hash !== r.lines_hash && legacy !== r.lines_hash : false,
      lines: lines.map(l => {
        const colors = JSON.parse(l.picked_colors_json || '[]').map(c => c.name);
        return { note: colors.length ? ['Colors: ' + colors.join(', '), l.note].filter(Boolean).join(' · ') : l.note };
      }),
      files: (byFile.get(Number(r.id)) || []).map((f) => fileOut(f, admin)),
      // the LATEST design both sides preview: the first file of the highest SUBMITTED round (never a file still in preparation).
      // Only ids and metadata; the bytes are read through the access-checked file routes, never from a public URL.
      latestFile: (() => {
        const o = pickedOption || currentOptions[0];
        const f = o && o.files[0];
        return f ? { id: f.id, label: f.label, contentType: f.contentType, round: f.round, createdAt: f.createdAt } : latestOf(byFile.get(Number(r.id)) || []);
      })(),
      // design options (0027): the submitted round, the pick, and the earlier rounds (read only)
      options: !admin && r.status === 'todo' ? [] : currentOptions,
      earlierRounds: !admin && r.status === 'todo' ? [] : earlierRounds,
      pickedOptionId: r.picked_option_id == null ? null : Number(r.picked_option_id),
      picked: r.picked_at ? {
        by: picker && Number(picker.client_id) === Number(r.client_id) ? picker.display_name || 'Client user' : 'Client user', at: r.picked_at,
        label: pickedOption ? pickedOption.label : null,
      } : null,
      comments: (!admin && r.status === 'todo' ? [] : byComment.get(Number(r.id)) || []).map((c) => ({
        id: Number(c.id), side: c.author_kind === 'cyndi_admin' ? 'cyndi' : 'client',
        author: c.author_kind === 'cyndi_admin' ? 'Cyndi' : (c.display_name || 'Client user'), at: c.created_at, body: c.body,
        kind: c.kind === 'return' ? 'return' : 'comment', images: imagesOf.get(Number(c.id)) || [],
      })),
      decision: r.decided_at ? {
        by: decider && Number(decider.client_id) === Number(r.client_id) ? decider.display_name || 'Client user' : 'Client user',
        at: r.decided_at, reason: r.decision_note || null,
        images: (() => {
          const rc = (byComment.get(Number(r.id)) || []).filter((c) => c.kind === 'return' && c.created_at === r.decided_at).pop();
          return rc ? imagesOf.get(Number(rc.id)) || [] : [];
        })(),
      } : null,
      updatedAt: r.updated_at,
    };
    if (admin) { view.clientId = Number(r.client_id); view.selectionRevision = Number(r.selection_revision); view.preparing = MOCKUP_TODO_STATUSES.includes(r.status) ? optionsOf(null) : []; }
    out.push(view);
  }
  return out;
}

/** The identity of a read call: { admin: true } for Cyndi, { admin: false, clientId } for a client member with mockup.view. */
function readerOf(args) {
  const actor = actorOf(args?.actor, ['client_user', 'cyndi_admin']);
  if (actor.actorKind === 'cyndi_admin') {
    return { admin: true, clientId: args.clientId == null ? null : posInt(args.clientId, 'clientId') };
  }
  needCap(args?.caps, 'mockup.view');
  return { admin: false, clientId: posInt(args?.clientId, 'clientId') };
}
function statusFilter(v, admin) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !(admin ? ADMIN_STATUS_FILTER : CLIENT_STATUS_FILTER).includes(v)) throw invalid('status', 'enum', 'Unknown status');
  return v;
}

/**
 * Mockups grouped by project. Client: every project of the client (newest first, at most 100 groups) with its live mockups,
 * `removed` (void mockups that were submitted once, read-only), `progress` {ready, total} (the todo ones only count in `total`),
 * the selection state, and the brand assets of the project; counts.toReview (submitted ones) only for a role with mockup.approve.
 * A client gets a todo mockup as a bare card (product, lines, status; no comments, note or files); a file of a round in preparation is never returned. Cyndi sees everything.
 * A client gets no group for a project without a non-void mockup (never confirmed Shortlist); Cyndi still gets every project.
 */
export async function listMockups(db, args) {
  await prep(db);
  const who = readerOf(args);
  const filter = statusFilter(args?.status, who.admin);
  const projectNo = args?.projectNo == null || args.projectNo === '' ? null : projectNoOf(args.projectNo);
  const where = ["p.phase <> 'CANCELLED'", "p.status <> 'test_archive'"]; const binds = [];
  if (who.clientId != null) { binds.push(who.clientId); where.push(`p.client_id = ?${binds.length}`); }
  else where.push('p.client_id IS NOT NULL');
  if (projectNo) { binds.push(projectNo); where.push(`p.project_no = ?${binds.length}`); }
  // a client only sees a project that has at least one non-void mockup (a Shortlist that was never confirmed has none)
  if (!who.admin) where.push("EXISTS (SELECT 1 FROM mockups mk WHERE mk.project_no = p.project_no AND mk.status <> 'void')");
  const projects = ((await db.prepare(`SELECT p.project_no, p.client_id, p.title, p.phase, p.updated_at FROM client_projects p
    WHERE ${where.join(' AND ')} ORDER BY p.updated_at DESC, p.project_no DESC LIMIT ${MOCKUP_LIMITS.MAX_GROUPS + 1}`).bind(...binds).all()).results || []);
  if (projectNo && !projects.length) throw notFound('Project not found');
  const truncated = projects.length > MOCKUP_LIMITS.MAX_GROUPS;
  const shown = projects.slice(0, MOCKUP_LIMITS.MAX_GROUPS);
  const nos = shown.map((p) => p.project_no);
  const rows = nos.length ? await inChunks(nos, async (part) => (await db.prepare(`SELECT ${MOCKUP_COLS} FROM mockups m ${LIVE_MOCKUP_PROJECT}
    WHERE m.project_no IN (${marks(part.length)}) ORDER BY m.project_no, m.id`).bind(...part).all()).results || []) : [];
  // a client also gets the todo mockups (greyed "waiting for Cyndi" cards); buildViews strips everything but product, lines and status
  const visible = who.admin ? rows : rows.filter((r) => r.status !== 'void' || Number(r.round) >= 1);
  const wantsCount = who.admin || capsOf(args?.caps).has('mockup.approve');
  // sheets, views, assets and the review count read different tables and need only `rows`: they run together
  const [sheetRows, viewList, assets, reviewAll, lockedRows] = await Promise.all([
    inChunks(nos, async (part) => (await db.prepare(`SELECT project_no, status, revision FROM selection_sheets WHERE project_no IN (${marks(part.length)})`).bind(...part).all()).results || []),
    buildViews(db, visible, { admin: who.admin }),
    assetsByProject(db, nos),
    // the number counts every project of the client, not only the ones shown
    wantsCount && !who.admin && who.clientId != null
      ? db.prepare(`SELECT COUNT(*) AS n FROM mockups m ${LIVE_MOCKUP_PROJECT} WHERE m.client_id = ?1 AND m.status = 'submitted' AND p.phase <> 'CANCELLED'`).bind(who.clientId).first()
      : null,
    // projects with a live purchase order: picks and approvals are locked there
    inChunks(nos, async (part) => {
      try {
        return (await db.prepare(`SELECT DISTINCT project_no FROM orders WHERE project_no IN (${marks(part.length)}) AND order_no LIKE 'ORD-%'
          AND LOWER(COALESCE(status, '')) <> 'cancelled'`).bind(...part).all()).results || [];
      } catch (e) { if (/no such table/i.test(String(e?.message))) return []; throw e; }
    }),
  ]);
  const lockedSet = new Set(lockedRows.map((r) => r.project_no));
  const sheets = new Map();
  for (const r of sheetRows) sheets.set(r.project_no, r);
  const views = new Map(viewList.map((v) => [v.id, v]));
  // The design team (a client caller without shortlist.view) is not told how far the order side is: only the two phases the
  // Mockups screen works with are returned, every later one is blanked.
  const designerMode = !who.admin && !capsOf(args?.caps).has('shortlist.view');
  const phaseFor = (phase) => (!designerMode || phase === 'SELECTION_CONFIRMED' || phase === 'MOCKUP_APPROVED' ? phase : '');
  const groups = shown.map((p) => {
    const mine = rows.filter((r) => r.project_no === p.project_no);
    const live = mine.filter((r) => r.status !== 'void');
    const sheet = sheets.get(p.project_no) || null;
    const pick = (r) => views.get(Number(r.id));
    let main = mine.filter((r) => r.status !== 'void').map(pick);
    let removed = mine.filter((r) => r.status === 'void' && views.has(Number(r.id))).map(pick);
    if (filter) {
      main = main.filter((v) => v.status === filter);
      if (filter !== 'void') removed = [];
    }
    return {
      project: { projectNo: p.project_no, name: p.title, phase: phaseFor(p.phase), ...(who.admin ? { clientId: Number(p.client_id) } : {}) },
      selectionStatus: sheet ? sheet.status : 'none',
      selectionConfirmed: !!sheet && sheet.status === 'confirmed',
      // the client reopened a selection that was confirmed once (a first draft has revision 1): Gate 1 is closed
      selectionOpen: !!sheet && sheet.status === 'draft' && Number(sheet.revision) > 1,
      progress: {
        ready: live.filter((r) => ['submitted', 'approved', 'returned'].includes(r.status)).length,
        // the design team gets the count under a name that cannot be read as an amount (no key of its payload looks like a price)
        [designerMode ? 'designs' : 'total']: live.length,
        approved: live.filter((r) => r.status === 'approved').length,
        picked: live.filter((r) => r.status === 'submitted' && r.picked_option_id != null).length,
      },
      // a purchase order exists: picks and approvals are read only
      orderLocked: lockedSet.has(p.project_no),
      mockups: main, removed, assets: assets.get(p.project_no) || [],
    };
  });
  const out = { groups, truncated };
  if (wantsCount) {
    out.counts = { toReview: rows.filter((r) => r.status === 'submitted').length };
    if (!who.admin && who.clientId != null) out.counts = { toReview: Number(reviewAll?.n) || 0 };
  }
  return out;
}

/** One mockup, with the same visibility rules as listMockups (a todo mockup is NOT_FOUND for a client). */
export async function getMockup(db, args) {
  await prep(db);
  const who = readerOf(args);
  const mockupId = posInt(args?.mockupId, 'mockupId');
  const row = await loadMockup(db, mockupId, who.clientId);
  if (!who.admin && (row.status === 'todo' || (row.status === 'void' && Number(row.round) < 1))) throw notFound('Mockup not found');
  return (await buildViews(db, [row], { admin: who.admin }))[0];
}

// ---- design options (0027) ---------------------------------------------------------------------------------------
// A mockup round holds one or more OPTIONS; each option is a set of images. Labels are automatic per mockup and round: A .. Z, AA, AB ...
// (the next label after the highest one in preparation; a deleted option's label is not reused in the same round).
export function optionLabel(index) {
  let n = index; let out = '';
  do { out = String.fromCharCode(65 + (n % 26)) + out; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return out;
}
function labelIndex(label) {
  let n = 0;
  for (const ch of String(label || '')) { const c = ch.charCodeAt(0) - 64; if (c < 1 || c > 26) return -1; n = n * 26 + c; }
  return n - 1;
}
const OPTION_COLS = 'id, mockup_id, round, label, description, position, created_by, created_at';
async function prepOptions(db, mockupId) {
  return (await db.prepare(`SELECT ${OPTION_COLS} FROM mockup_options WHERE mockup_id = ?1 AND round IS NULL ORDER BY position, id`).bind(mockupId).all()).results || [];
}
const optionOut = (o) => ({
  id: o.id == null ? null : Number(o.id), label: o.label, description: o.description || '', position: Number(o.position) || 0,
  round: o.round == null ? null : Number(o.round), createdAt: o.created_at || null,
});
/** The mockup of a Cyndi write on the round in preparation: live, new or returned, bound to the confirmed sheet. */
async function preparableMockup(db, mockupId, clientId, what) {
  const m = await loadMockup(db, mockupId, clientId);
  if (m.status === 'void') throw fail('MOCKUP_VOID', 'This product is no longer in the selection');
  if (!MOCKUP_TODO_STATUSES.includes(m.status)) throw fail('WRONG_STATUS', `${what} only while the mockup is new or returned`, { status: m.status });
  assertBound(m, await sheetOf(db, m.project_no));
  return m;
}
/**
 * Insert the next option of the round in preparation. When it is the first one, files that an older version of the code put in
 * preparation without an option are attached to it (one batch). Returns the new option row.
 */
async function insertOption(db, { m, actor, description, now }) {
  const prepList = await prepOptions(db, m.id);
  if (prepList.length >= MOCKUP_LIMITS.OPTIONS_PER_ROUND) throw fail('LIMIT_EXCEEDED', `A round holds at most ${MOCKUP_LIMITS.OPTIONS_PER_ROUND} options`);
  const label = optionLabel(prepList.reduce((mx, o) => Math.max(mx, labelIndex(o.label)), -1) + 1);
  const position = prepList.reduce((mx, o) => Math.max(mx, Number(o.position) || 0), 0) + 1;
  const statements = [
    guardStmt(db, `${BOUND_SQL} AND m.status IN ('todo', 'returned'))
      AND (SELECT COUNT(*) FROM mockup_options WHERE mockup_id = ?1 AND round IS NULL) = ?2
      AND NOT EXISTS (SELECT 1 FROM mockup_options WHERE mockup_id = ?1 AND round IS NULL AND label = ?3)`, [m.id, prepList.length, label]),
    rdxBind(db, `INSERT INTO mockup_options (mockup_id, round, label, description, position, created_by, created_at) VALUES (?1, NULL, ?2, ?3, ?4, ?5, ?6)`,
      [m.id, label, description, position, actor.actorId, now]),
    ...(prepList.length ? [] : [rdxBind(db, `UPDATE mockup_files SET option_id = (SELECT id FROM mockup_options WHERE mockup_id = ?1 AND round IS NULL AND label = ?2)
      WHERE mockup_id = ?1 AND round IS NULL AND option_id IS NULL`, [m.id, label])]),
    auditStatement(db, {
      at: now, ...actor, clientId: Number(m.client_id), entity: 'mockup', entityId: String(m.id), action: 'mockup.option_add', after: { round: Number(m.round) + 1, label },
    }, 'EXISTS (SELECT 1 FROM mockup_options WHERE mockup_id = ?12 AND round IS NULL AND label = ?13)', [m.id, label]),
  ];
  try { await runBatch(db, statements); } catch (e) {
    if (e instanceof GuardFailure) throw fail('CONFLICT', 'The options changed at the same moment, please retry');
    throw e;
  }
  return db.prepare(`SELECT ${OPTION_COLS} FROM mockup_options WHERE mockup_id = ?1 AND round IS NULL AND label = ?2`).bind(m.id, label).first();
}
/** The option a new image goes to: the one named, else the only one in preparation, else a new "A" (none yet). */
async function optionForUpload(db, { m, optionId, actor, now }) {
  if (optionId !== undefined) {
    const o = await db.prepare(`SELECT ${OPTION_COLS} FROM mockup_options WHERE id = ?1 AND mockup_id = ?2`).bind(optionId, m.id).first();
    if (!o) throw notFound('Option not found');
    if (o.round != null) throw fail('WRONG_STATUS', 'A submitted option is read-only', { round: Number(o.round) });
    return o;
  }
  const prepList = await prepOptions(db, m.id);
  if (prepList.length === 1) return prepList[0];
  if (prepList.length > 1) throw fail('OPTION_REQUIRED', 'Choose the option this image belongs to');
  try { return await insertOption(db, { m, actor, description: '', now }); } catch (e) {
    if (e?.code !== 'CONFLICT') throw e;
    const again = await prepOptions(db, m.id); // a concurrent upload created it
    if (again.length === 1) return again[0];
    throw e;
  }
}
/** Cyndi adds an option to the round in preparation (label automatic, description optional, <= 300). */
export async function addMockupOption(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const mockupId = posInt(args?.mockupId, 'mockupId');
  const clientId = args?.clientId == null ? null : posInt(args.clientId, 'clientId');
  const description = text(args?.description, 'description', MOCKUP_LIMITS.OPTION_DESCRIPTION, { newline: true });
  const now = args?.now || nowIso();
  const m = await preparableMockup(db, mockupId, clientId, 'Options can be added');
  return { option: optionOut(await insertOption(db, { m, actor, description, now })) };
}
async function loadPrepOption(db, optionId, clientId) {
  const o = await db.prepare(`SELECT o.id, o.mockup_id, o.round, o.label, o.description, o.position, o.created_by, o.created_at FROM mockup_options o
    JOIN mockups m ON m.id = o.mockup_id ${LIVE_MOCKUP_PROJECT} WHERE o.id = ?1${clientId == null ? '' : ' AND m.client_id = ?2'}`).bind(...(clientId == null ? [optionId] : [optionId, clientId])).first();
  if (!o) throw notFound('Option not found');
  if (o.round != null) throw fail('WRONG_STATUS', 'A submitted option is read-only', { round: Number(o.round) });
  return o;
}
/** Cyndi changes the description of an option in preparation. */
export async function updateMockupOption(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const optionId = posInt(args?.optionId, 'optionId');
  const clientId = args?.clientId == null ? null : posInt(args.clientId, 'clientId');
  const description = text(args?.description, 'description', MOCKUP_LIMITS.OPTION_DESCRIPTION, { newline: true });
  const now = args?.now || nowIso();
  const o = await loadPrepOption(db, optionId, clientId);
  const m = await preparableMockup(db, Number(o.mockup_id), clientId, 'Options can be changed');
  try {
    await runBatch(db, [
      guardStmt(db, `${BOUND_SQL} AND m.status IN ('todo', 'returned')) AND EXISTS (SELECT 1 FROM mockup_options WHERE id = ?2 AND mockup_id = ?1 AND round IS NULL)`, [m.id, optionId]),
      rdxBind(db, 'UPDATE mockup_options SET description = ?2 WHERE id = ?1 AND round IS NULL', [optionId, description]),
      auditStatement(db, { at: now, ...actor, clientId: Number(m.client_id), entity: 'mockup', entityId: String(m.id), action: 'mockup.option_edit', after: { label: o.label, length: description.length } }),
    ]);
  } catch (e) {
    if (e instanceof GuardFailure) throw fail('WRONG_STATUS', 'The option can no longer be changed');
    throw e;
  }
  return { option: optionOut({ ...o, description }) };
}
/** Cyndi deletes an option in preparation together with its images (and their stored objects). */
export async function deleteMockupOption(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const optionId = posInt(args?.optionId, 'optionId');
  const clientId = args?.clientId == null ? null : posInt(args.clientId, 'clientId');
  const now = args?.now || nowIso();
  const o = await loadPrepOption(db, optionId, clientId);
  const m = await loadMockup(db, Number(o.mockup_id), clientId);
  if (!MOCKUP_TODO_STATUSES.includes(m.status)) throw fail('WRONG_STATUS', 'Options can only be removed while the mockup is new or returned', { status: m.status });
  const keys = ((await db.prepare('SELECT r2_key FROM mockup_files WHERE option_id = ?1 AND round IS NULL').bind(optionId).all()).results || []).map((r) => r.r2_key);
  try {
    await runBatch(db, [
      guardStmt(db, `EXISTS (SELECT 1 FROM mockup_options o JOIN mockups m ON m.id = o.mockup_id ${LIVE_MOCKUP_PROJECT} WHERE o.id = ?1 AND o.round IS NULL AND m.status IN ('todo', 'returned'))`, [optionId]),
      rdxBind(db, 'DELETE FROM mockup_files WHERE option_id = ?1 AND round IS NULL', [optionId]),
      rdxBind(db, 'DELETE FROM mockup_options WHERE id = ?1 AND round IS NULL', [optionId]),
      auditStatement(db, { at: now, ...actor, clientId: Number(m.client_id), entity: 'mockup', entityId: String(m.id), action: 'mockup.option_remove', after: { label: o.label, files: keys.length } }),
      guardStmt(db, 'NOT EXISTS (SELECT 1 FROM mockup_options WHERE id = ?1) AND NOT EXISTS (SELECT 1 FROM mockup_files WHERE option_id = ?1)', [optionId]),
    ]);
  } catch (e) {
    if (e instanceof GuardFailure) throw fail('WRONG_STATUS', 'The option can no longer be removed');
    throw e;
  }
  for (const k of keys) await dropObject(args?.bucket, k);
  return { deleted: true };
}
/** Cyndi sets the order of the options in preparation (`optionIds` = every one of them, once). */
export async function reorderMockupOptions(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const mockupId = posInt(args?.mockupId, 'mockupId');
  const clientId = args?.clientId == null ? null : posInt(args.clientId, 'clientId');
  const now = args?.now || nowIso();
  if (!Array.isArray(args?.optionIds) || args.optionIds.length > MOCKUP_LIMITS.OPTIONS_PER_ROUND) throw invalid('optionIds', 'type');
  const optionIds = args.optionIds.map((v) => posInt(v, 'optionIds'));
  if (new Set(optionIds).size !== optionIds.length) throw invalid('optionIds', 'duplicate');
  const m = await preparableMockup(db, mockupId, clientId, 'Options can be reordered');
  const prepList = await prepOptions(db, mockupId);
  const have = new Set(prepList.map((o) => Number(o.id)));
  if (!optionIds.length || optionIds.length !== have.size || optionIds.some((id) => !have.has(id))) throw invalid('optionIds', 'set', 'List every option exactly once');
  const n = optionIds.length;
  try {
    await runBatch(db, [
      guardStmt(db, `${BOUND_SQL} AND m.status IN ('todo', 'returned')) AND (SELECT COUNT(*) FROM mockup_options WHERE mockup_id = ?1 AND round IS NULL) = ?2`, [mockupId, n]),
      ...optionIds.map((id, i) => rdxBind(db, 'UPDATE mockup_options SET position = ?3 WHERE id = ?2 AND mockup_id = ?1 AND round IS NULL', [mockupId, id, i + 1])),
      auditStatement(db, { at: now, ...actor, clientId: Number(m.client_id), entity: 'mockup', entityId: String(mockupId), action: 'mockup.option_reorder', after: { options: n } }),
    ]);
  } catch (e) {
    if (e instanceof GuardFailure) throw fail('CONFLICT', 'The options changed at the same moment, please retry');
    throw e;
  }
  return { order: optionIds };
}

// ---- Cyndi: upload, delete, submit ------------------------------------------------------------------------
/** Validated bytes of an upload: size, signature, sha-256. The declared type and the file name are never looked at. */
async function inspectUpload(bytesIn) {
  const view = bytesIn instanceof Uint8Array ? bytesIn : (bytesIn instanceof ArrayBuffer ? new Uint8Array(bytesIn) : null);
  if (!view) throw invalid('file', 'type', 'A file is required');
  if (view.byteLength < 1) throw invalid('file', 'empty', 'The file is empty');
  if (view.byteLength > MOCKUP_LIMITS.FILE_BYTES) throw fail('FILE_TOO_LARGE', 'The file must be smaller than 10 MB', { max: MOCKUP_LIMITS.FILE_BYTES });
  const sniffed = sniffImageType(view.subarray(0, 16));
  if (!sniffed) throw fail('UNSUPPORTED_FILE_TYPE', 'Only PNG, JPEG or WebP images are allowed');
  return { view, sniffed, size: view.byteLength, sha256: await sha256Hex(view) };
}
function requireBucket(bucket) {
  if (!bucket || typeof bucket.put !== 'function') throw fail('STORAGE_UNAVAILABLE', 'Image storage is not available');
}
async function storeObject(bucket, key, upload) {
  try { await bucket.put(key, upload.view, { httpMetadata: { contentType: upload.sniffed.type } }); } catch (e) {
    console.error('mockup storage put failed:', String(e?.message || e).slice(0, 120));
    throw fail('STORAGE_ERROR', 'The image could not be stored, please retry');
  }
}
async function dropObject(bucket, key) {
  try { await bucket?.delete?.(key); } catch (e) { console.error('mockup storage cleanup failed:', String(e?.message || e).slice(0, 120)); }
}
const newKey = (prefix, ext) => `${prefix}/${globalThis.crypto.randomUUID()}.${ext}`;
/**
 * Validate a list of images (comment / return images) BEFORE anything is stored: at most `max`, each one PNG / JPEG / WebP by its
 * leading bytes and <= 10 MB. One bad image rejects the whole list, so nothing is stored for a rejected request.
 */
async function inspectImages(list, max) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw invalid('images', 'type');
  if (list.length > max) throw fail('FILE_LIMIT', `At most ${max} images`, { max });
  const out = [];
  for (const bytes of list) out.push(await inspectUpload(bytes));
  return out;
}
/** Store validated images under the private mockup prefix; on a failure every object stored so far is removed again. */
async function storeImages(bucket, prefix, uploads) {
  const keys = [];
  try {
    for (const u of uploads) { const key = newKey(prefix, u.sniffed.ext); await storeObject(bucket, key, u); keys.push(key); }
  } catch (e) {
    for (const k of keys) await dropObject(bucket, k);
    throw e;
  }
  return keys;
}
/** One INSERT per comment image; comment_id is looked up inside the batch (the comment row was inserted just before). */
function commentImageStmt(db, { mockupId, clientId, authorKind, authorId, kind, at, position, key, upload }) {
  return rdxBind(db, `INSERT INTO mockup_comment_images (comment_id, mockup_id, client_id, position, r2_key, content_type, size_bytes, sha256, created_at)
    SELECT c.id, ?1, ?2, ?7, ?8, ?9, ?10, ?11, ?6 FROM mockup_comments c
    WHERE c.mockup_id = ?1 AND c.author_kind = ?3 AND c.author_id = ?4 AND c.kind = ?5 AND c.created_at = ?6 ORDER BY c.id DESC LIMIT 1`,
  [mockupId, clientId, authorKind, authorId, kind, at, position, key, upload.sniffed.type, upload.size, upload.sha256]);
}
const imagesPresentSql = '(SELECT COUNT(*) FROM mockup_comment_images WHERE r2_key IN (SELECT value FROM json_each(?1))) = ?2';

/**
 * Cyndi adds a design file to a mockup in `todo` or `returned` (round in preparation: client cannot see it yet).
 * Needs Gate 1 and the mockup bound to the confirmed sheet. The stored content type is the sniffed one.
 */
export async function uploadMockupFile(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const mockupId = posInt(args?.mockupId, 'mockupId');
  const clientId = args?.clientId == null ? null : posInt(args.clientId, 'clientId');
  const label = text(args?.label, 'label', MOCKUP_LIMITS.LABEL);
  const optionArg = args?.optionId === undefined || args?.optionId === null || args?.optionId === '' ? undefined : posInt(args.optionId, 'optionId');
  const now = args?.now || nowIso();
  const upload = await inspectUpload(args?.bytes);
  requireBucket(args?.bucket);
  const m = await preparableMockup(db, mockupId, clientId, 'Files can be added');
  const option = await optionForUpload(db, { m, optionId: optionArg, actor, now });
  const optionId = Number(option.id);
  const key = newKey(`mockups/${m.client_id}/${m.project_no}/${m.id}`, upload.sniffed.ext);
  await storeObject(args.bucket, key, upload);
  const statements = [
    guardStmt(db, `${BOUND_SQL} AND m.status IN ('todo', 'returned'))
      AND EXISTS (SELECT 1 FROM mockup_options WHERE id = ?3 AND mockup_id = ?1 AND round IS NULL)
      AND (SELECT COUNT(*) FROM mockup_files WHERE mockup_id = ?1 AND round IS NULL AND option_id = ?3) < ?2`, [mockupId, MOCKUP_LIMITS.FILES_PER_ROUND, optionId]),
    rdxBind(db, `INSERT INTO mockup_files (mockup_id, label, r2_key, content_type, size_bytes, sha256, round, uploaded_by, created_at, position, option_id)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, ?8, (SELECT COALESCE(MAX(position), 0) + 1 FROM mockup_files WHERE mockup_id = ?1 AND round IS NULL AND option_id = ?9), ?9)`,
    [mockupId, label, key, upload.sniffed.type, upload.size, upload.sha256, actor.actorId, now, optionId]),
    auditStatement(db, {
      at: now, ...actor, clientId: Number(m.client_id), entity: 'mockup', entityId: String(mockupId), action: 'mockup.file_add',
      after: { round: Number(m.round) + 1, option: option.label, size: upload.size, type: upload.sniffed.type },
    }, 'EXISTS (SELECT 1 FROM mockup_files WHERE r2_key = ?12 AND mockup_id = ?13)', [key, mockupId]),
    guardStmt(db, 'EXISTS (SELECT 1 FROM mockup_files WHERE r2_key = ?1 AND mockup_id = ?2 AND round IS NULL)', [key, mockupId]),
  ];
  try { await runBatch(db, statements); } catch (e) {
    await dropObject(args.bucket, key);
    if (e instanceof GuardFailure) {
      const again = await loadMockup(db, mockupId, clientId);
      if (!MOCKUP_TODO_STATUSES.includes(again.status)) throw fail('WRONG_STATUS', 'Files can only be added while the mockup is new or returned', { status: again.status });
      const n = await db.prepare('SELECT COUNT(*) AS n FROM mockup_files WHERE mockup_id = ?1 AND round IS NULL AND option_id = ?2').bind(mockupId, optionId).first();
      if (Number(n.n) >= MOCKUP_LIMITS.FILES_PER_ROUND) throw fail('FILE_LIMIT', `An option holds up to ${MOCKUP_LIMITS.FILES_PER_ROUND} images`);
      const still = await db.prepare('SELECT 1 AS x FROM mockup_options WHERE id = ?1 AND round IS NULL').bind(optionId).first();
      if (!still) throw notFound('Option not found');
      throw fail('GATE1_NOT_CONFIRMED', 'The selection sheet is being changed (Gate 1)');
    }
    throw e;
  }
  const file = await db.prepare(`SELECT id, label, content_type, size_bytes, round, position, option_id, uploaded_by, created_at FROM mockup_files WHERE r2_key = ?1`).bind(key).first();
  return { file: fileOut(file, true), option: optionOut(option), mockup: { id: mockupId, status: m.status, round: Number(m.round) } };
}

/** Cyndi removes a file of the round in preparation (round NULL). Returns the object key so the caller can also drop it from R2 (done here when a bucket is passed). */
export async function deleteMockupFile(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const mockupId = posInt(args?.mockupId, 'mockupId');
  const fileId = posInt(args?.fileId, 'fileId');
  const clientId = args?.clientId == null ? null : posInt(args.clientId, 'clientId');
  const now = args?.now || nowIso();
  const m = await loadMockup(db, mockupId, clientId);
  const file = await db.prepare('SELECT id, r2_key, round FROM mockup_files WHERE id = ?1 AND mockup_id = ?2').bind(fileId, mockupId).first();
  if (!file) throw notFound('File not found');
  if (file.round != null) throw fail('WRONG_STATUS', 'A file of a submitted round is read-only', { round: Number(file.round) });
  if (!MOCKUP_TODO_STATUSES.includes(m.status)) throw fail('WRONG_STATUS', 'Files can only be removed while the mockup is new or returned', { status: m.status });
  try {
    await runBatch(db, [
      guardStmt(db, `EXISTS (SELECT 1 FROM mockup_files f JOIN mockups m ON m.id = f.mockup_id ${LIVE_MOCKUP_PROJECT} WHERE f.id = ?1 AND f.mockup_id = ?2
        AND f.round IS NULL AND m.status IN ('todo', 'returned'))`, [fileId, mockupId]),
      auditStatement(db, {
        at: now, ...actor, clientId: Number(m.client_id), entity: 'mockup', entityId: String(mockupId), action: 'mockup.file_remove', after: { round: Number(m.round) + 1 },
      }),
      rdxBind(db, 'DELETE FROM mockup_files WHERE id = ?1 AND mockup_id = ?2 AND round IS NULL', [fileId, mockupId]),
      guardStmt(db, 'NOT EXISTS (SELECT 1 FROM mockup_files WHERE id = ?1)', [fileId]),
    ]);
  } catch (e) {
    if (e instanceof GuardFailure) throw fail('WRONG_STATUS', 'The file can no longer be removed');
    throw e;
  }
  await dropObject(args?.bucket, file.r2_key);
  return { deleted: true };
}

/**
 * Cyndi sets the order of the images of the round in preparation: `fileIds` must be exactly the ids of those files, each once; the
 * first id becomes the main image. Only for a mockup in todo / returned that is bound to the confirmed sheet. One batch.
 * A database that has 0021c but not 0022 part D refuses the UPDATE (trigger): that is reported as SCHEMA_OUTDATED.
 */
export async function reorderMockupFiles(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const mockupId = posInt(args?.mockupId, 'mockupId');
  const clientId = args?.clientId == null ? null : posInt(args.clientId, 'clientId');
  const now = args?.now || nowIso();
  if (!Array.isArray(args?.fileIds) || args.fileIds.length > MOCKUP_LIMITS.FILES_PER_ROUND) throw invalid('fileIds', 'type');
  const fileIds = args.fileIds.map((v) => posInt(v, 'fileIds'));
  if (new Set(fileIds).size !== fileIds.length) throw invalid('fileIds', 'duplicate');
  const optionArg = args?.optionId === undefined || args?.optionId === null || args?.optionId === '' ? undefined : posInt(args.optionId, 'optionId');
  const m = await loadMockup(db, mockupId, clientId);
  if (m.status === 'void') throw fail('MOCKUP_VOID', 'This product is no longer in the selection');
  if (!MOCKUP_TODO_STATUSES.includes(m.status)) throw fail('WRONG_STATUS', 'Images can only be reordered while the mockup is new or returned', { status: m.status });
  assertBound(m, await sheetOf(db, m.project_no));
  // the images of ONE option; without optionId the only option in preparation (several: OPTION_REQUIRED)
  let optionId = optionArg;
  if (optionId === undefined) {
    const prepList = await prepOptions(db, mockupId);
    if (prepList.length > 1) throw fail('OPTION_REQUIRED', 'Choose the option whose images you reorder');
    optionId = prepList.length ? Number(prepList[0].id) : null;
  }
  const current = (await db.prepare('SELECT id, position FROM mockup_files WHERE mockup_id = ?1 AND round IS NULL AND option_id IS ?2').bind(mockupId, optionId).all()).results || [];
  const have = new Set(current.map((r) => Number(r.id)));
  if (!fileIds.length || fileIds.length !== have.size || fileIds.some((id) => !have.has(id))) throw invalid('fileIds', 'set', 'List every image of the design exactly once');
  const positionOf = new Map(current.map((r) => [Number(r.id), Number(r.position)]));
  const n = fileIds.length;
  const statements = [
    guardStmt(db, `${BOUND_SQL} AND m.status IN ('todo', 'returned'))
      AND (SELECT COUNT(*) FROM mockup_files WHERE mockup_id = ?1 AND round IS NULL AND option_id IS ?3) = ?2`, [mockupId, n, optionId]),
    // a row that already has its position is not touched (the 0022 D trigger only allows a real change)
    ...fileIds.flatMap((id, i) => (positionOf.get(id) === i + 1 ? [] : [rdxBind(db,
      'UPDATE mockup_files SET position = ?3 WHERE id = ?2 AND mockup_id = ?1 AND round IS NULL', [mockupId, id, i + 1])])),
    auditStatement(db, {
      at: now, ...actor, clientId: Number(m.client_id), entity: 'mockup', entityId: String(mockupId), action: 'mockup.file_reorder', after: { round: Number(m.round) + 1, files: n },
    }),
    guardStmt(db, `(SELECT COUNT(*) FROM mockup_files WHERE mockup_id = ?1 AND round IS NULL AND option_id IS ?3 AND position BETWEEN 1 AND ?2) = ?2
      AND (SELECT COUNT(DISTINCT position) FROM mockup_files WHERE mockup_id = ?1 AND round IS NULL AND option_id IS ?3) = ?2`, [mockupId, n, optionId]),
  ];
  try { await db.batch(statements); } catch (e) {
    if (/MOCKUP_FILE_LOCKED/.test(`${String(e?.message || '')} ${String(e?.cause?.message || '')}`)) {
      throw fail('SCHEMA_OUTDATED', 'Reordering needs migration 0022 parts C and D (0022_mockup_images_finish.sql, 0022b_mockup_images_after_deploy.sql)');
    }
    const mapped = mapDbError(e);
    if (mapped instanceof GuardFailure) throw fail('CONFLICT', 'The images changed at the same moment, please retry');
    throw mapped;
  }
  return { order: fileIds };
}

/**
 * Cyndi submits the round in preparation: todo|returned -> submitted. Needs Gate 1 (bound to the confirmed sheet), at least one
 * option and at least one image in every option. round + 1; the options and their files get the round number and are read-only from
 * then on; content_hash (the options of the round: label, description and the image hashes in display order, definition 'mk3') and
 * lines_hash (the product's Shortlist line now) are stored. A previous decision (return reason) and pick are cleared.
 */
export async function submitMockup(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const mockupId = posInt(args?.mockupId, 'mockupId');
  const clientId = args?.clientId == null ? null : posInt(args.clientId, 'clientId');
  const note = text(args?.note, 'note', MOCKUP_LIMITS.NOTE, { newline: true });
  const now = args?.now || nowIso();
  const m = await loadMockup(db, mockupId, clientId);
  if (m.status === 'void') throw fail('MOCKUP_VOID', 'This product is no longer in the selection');
  if (!MOCKUP_TODO_STATUSES.includes(m.status)) throw fail('WRONG_STATUS', 'Only a new or returned mockup can be submitted', { status: m.status });
  assertBound(m, await sheetOf(db, m.project_no));
  // images that an older version of the code prepared without an option go to the first option (a new "A" when there is none)
  const orphans = await db.prepare('SELECT COUNT(*) AS n FROM mockup_files WHERE mockup_id = ?1 AND round IS NULL AND option_id IS NULL').bind(mockupId).first();
  if (Number(orphans?.n) > 0) {
    const prepNow = await prepOptions(db, mockupId);
    if (!prepNow.length) await insertOption(db, { m, actor, description: '', now });
    else {
      await runBatch(db, [rdxBind(db, 'UPDATE mockup_files SET option_id = ?2 WHERE mockup_id = ?1 AND round IS NULL AND option_id IS NULL', [mockupId, Number(prepNow[0].id)])]);
    }
  }
  const options = await prepOptions(db, mockupId);
  const files = (await db.prepare('SELECT id, sha256, option_id, position FROM mockup_files WHERE mockup_id = ?1 AND round IS NULL ORDER BY position, id').bind(mockupId).all()).results || [];
  if (!options.length || !files.length) throw fail('NO_FILES', 'Upload at least one image for this design first');
  const byOption = new Map(options.map((o) => [Number(o.id), []]));
  for (const f of files) byOption.get(Number(f.option_id))?.push(f);
  for (const o of options) {
    const list = byOption.get(Number(o.id));
    if (!list.length) throw fail('NO_FILES', `Option ${o.label} has no image yet`, { option: o.label });
    if (list.length > MOCKUP_LIMITS.FILES_PER_ROUND) throw fail('FILE_LIMIT', `An option holds up to ${MOCKUP_LIMITS.FILES_PER_ROUND} images`);
  }
  if (options.length > MOCKUP_LIMITS.OPTIONS_PER_ROUND) throw fail('LIMIT_EXCEEDED', `A round holds at most ${MOCKUP_LIMITS.OPTIONS_PER_ROUND} options`);
  const round = Number(m.round) + 1;
  // the ORDER is part of the submitted version: options in position order, the images of each in display order
  const contentHash = await hashOf(['mk3', round, options.map((o) => [o.label, o.description || '', byOption.get(Number(o.id)).map((f) => f.sha256)])]);
  const linesHash = await computeContentHash(await productLines(db, m.project_no, m.product_id));
  const fileList = JSON.stringify(files.map((f) => [Number(f.id), Number(f.option_id), Number(f.position), f.sha256]));
  const optionList = JSON.stringify(options.map((o) => [Number(o.id), Number(o.position), o.description || '']));
  const statements = [
    // the options and images in preparation are exactly the ones that were hashed (a change between read and write fails the guard)
    guardStmt(db, `${BOUND_SQL} AND m.status IN ('todo', 'returned') AND m.round = ?2)
      AND (SELECT COUNT(*) FROM mockup_files WHERE mockup_id = ?1 AND round IS NULL) = ?3
      AND (SELECT COUNT(*) FROM mockup_options WHERE mockup_id = ?1 AND round IS NULL) = ?5
      AND NOT EXISTS (SELECT 1 FROM json_each(?4) j WHERE NOT EXISTS (SELECT 1 FROM mockup_files f WHERE f.id = json_extract(j.value, '$[0]')
        AND f.mockup_id = ?1 AND f.round IS NULL AND f.option_id = json_extract(j.value, '$[1]') AND f.position = json_extract(j.value, '$[2]')
        AND f.sha256 = json_extract(j.value, '$[3]')))
      AND NOT EXISTS (SELECT 1 FROM json_each(?6) j WHERE NOT EXISTS (SELECT 1 FROM mockup_options o WHERE o.id = json_extract(j.value, '$[0]')
        AND o.mockup_id = ?1 AND o.round IS NULL AND o.position = json_extract(j.value, '$[1]') AND o.description = json_extract(j.value, '$[2]')))`,
    [mockupId, Number(m.round), files.length, fileList, options.length, optionList]),
    rdxBind(db, `UPDATE mockups SET status = 'submitted', round = ?3, content_hash = ?4, lines_hash = ?5, note = ?6, submitted_at = ?7,
        decided_by = NULL, decided_at = NULL, decided_ip_hash = NULL, decision_note = NULL, picked_option_id = NULL, picked_by = NULL, picked_at = NULL, updated_at = ?7
      WHERE id = ?1 AND status IN ('todo', 'returned') AND round = ?2`, [mockupId, Number(m.round), round, contentHash, linesHash, note, now]),
    rdxBind(db, `UPDATE mockup_files SET round = ?2 WHERE mockup_id = ?1 AND round IS NULL
      AND EXISTS (SELECT 1 FROM mockups WHERE id = ?1 AND status = 'submitted' AND round = ?2)`, [mockupId, round]),
    rdxBind(db, `UPDATE mockup_options SET round = ?2 WHERE mockup_id = ?1 AND round IS NULL
      AND EXISTS (SELECT 1 FROM mockups WHERE id = ?1 AND status = 'submitted' AND round = ?2)`, [mockupId, round]),
    auditStatement(db, {
      at: now, ...actor, clientId: Number(m.client_id), entity: 'mockup', entityId: String(mockupId), action: 'mockup.submit',
      before: { status: m.status, round: Number(m.round) }, after: { status: 'submitted', round, options: options.length, files: files.length, hash: contentHash },
    }, "EXISTS (SELECT 1 FROM mockups WHERE id = ?12 AND status = 'submitted' AND round = ?13)", [mockupId, round]),
    guardStmt(db, `EXISTS (SELECT 1 FROM mockups WHERE id = ?1 AND status = 'submitted' AND round = ?2 AND content_hash = ?3)
      AND NOT EXISTS (SELECT 1 FROM mockup_files WHERE mockup_id = ?1 AND round IS NULL)
      AND NOT EXISTS (SELECT 1 FROM mockup_options WHERE mockup_id = ?1 AND round IS NULL)
      AND (SELECT COUNT(*) FROM mockup_files WHERE mockup_id = ?1 AND round = ?2) = ?4`, [mockupId, round, contentHash, files.length]),
  ];
  try { await runBatch(db, statements); } catch (e) {
    if (e instanceof GuardFailure) {
      const again = await loadMockup(db, mockupId, clientId);
      if (!MOCKUP_TODO_STATUSES.includes(again.status)) throw fail('WRONG_STATUS', 'Only a new or returned mockup can be submitted', { status: again.status });
      assertBound(again, await sheetOf(db, again.project_no));
      throw fail('CONFLICT', 'The files changed at the same moment, please retry');
    }
    throw e;
  }
  await touch(db, m.project_no, args?.actorName, 'mockup_submitted', `Design submitted (round ${round}${options.length > 1 ? `, ${options.length} options` : ''})`, 'admin');
  return { mockup: { id: mockupId, projectNo: m.project_no, productId: m.product_id, status: 'submitted', round, contentHash }, files: files.length, options: options.length };
}

// ---- the client decides: approve, return ------------------------------------------------------------------
/** Shared checks of approve and return. The client names the exact round and file set it looked at. */
async function loadForDecision(db, args, cap) {
  actorOf(args?.actor, ['client_user']);
  needCap(args?.caps, cap);
  const clientId = posInt(args?.clientId, 'clientId');
  const customerId = posInt(args?.actor?.id, 'actor.id');
  const mockupId = posInt(args?.mockupId, 'mockupId');
  const round = posInt(args?.round, 'round');
  const m = await loadMockup(db, mockupId, clientId);
  if (m.status === 'void') throw fail('MOCKUP_VOID', 'This product is no longer in the selection');
  if (m.status !== 'submitted') throw fail('WRONG_STATUS', 'Only a submitted mockup can be approved or returned', { status: m.status });
  assertBound(m, await sheetOf(db, m.project_no));
  if (Number(m.round) !== round) throw fail('STALE_VERSION', 'The mockup changed, please reload', { currentRound: Number(m.round) });
  return { m, clientId, customerId, mockupId, round };
}
const DECIDE_GUARD = `${BOUND_SQL} AND m.client_id = ?2 AND m.status = 'submitted' AND m.round = ?3 AND m.content_hash = ?4)
  AND EXISTS (SELECT 1 FROM mockups m ${LIVE_MOCKUP_PROJECT} WHERE m.id = ?1 AND p.phase = 'SELECTION_CONFIRMED')`;

/** The options of a submitted round: real rows, or (a design submitted before options existed) none. */
async function roundOptions(db, mockupId, round) {
  return (await db.prepare(`SELECT ${OPTION_COLS} FROM mockup_options WHERE mockup_id = ?1 AND round = ?2 ORDER BY position, id`).bind(mockupId, round).all()).results || [];
}
/** The option the client picks: the one named, or the only one of the round. null = the round has no option rows (an older design). */
function pickFrom(options, raw) {
  if (raw === undefined || raw === null || raw === '') {
    if (options.length > 1) throw fail('OPTION_REQUIRED', 'Choose the option you want');
    return options.length ? options[0] : null;
  }
  const id = posInt(raw, 'optionId');
  const o = options.find((x) => Number(x.id) === id);
  if (!o) throw notFound('Option not found');
  return o;
}
const LIVE_ORDER_SQL = "EXISTS (SELECT 1 FROM orders o WHERE o.project_no = ?1 AND o.order_no LIKE 'ORD-%' AND LOWER(COALESCE(o.status, '')) <> 'cancelled')";
async function hasLiveOrder(db, projectNo) {
  try { return !!(await db.prepare(`SELECT 1 AS x WHERE ${LIVE_ORDER_SQL}`).bind(projectNo).first()); } catch (e) {
    if (/no such table/i.test(String(e?.message))) return false;
    throw e;
  }
}
const NO_ORDER_SQL = "NOT EXISTS (SELECT 1 FROM orders o JOIN mockups mk ON mk.project_no = o.project_no WHERE mk.id = ?1 AND o.order_no LIKE 'ORD-%' AND LOWER(COALESCE(o.status, '')) <> 'cancelled')";
const LOCKED_MSG = 'A purchase order exists; the design can no longer be changed';
// Gate 2 backwards (a design is not approved any more): the project goes back from MOCKUP_APPROVED, in the same batch as the change.
const gate2BackStatements = (db, { projectNo, clientId, revision, hash, now, actor }) => [
  phaseStmt(db, { projectNo, clientId, from: 'MOCKUP_APPROVED', to: 'SELECTION_CONFIRMED', now, cond: `NOT ${gate2ConditionSql('?1', '?5', '?6')}`, condBinds: [revision, hash] }),
  auditStatement(db, {
    at: now, ...actor, clientId, entity: 'project', entityId: projectNo, action: 'project.phase',
    before: { phase: 'MOCKUP_APPROVED' }, after: { phase: 'SELECTION_CONFIRMED' },
  }, 'changes() > 0'),
];
/** Shared checks of pick and unapprove: a member holding mockup.approve, a live mockup that is submitted or approved, bound to the confirmed selection, the round the person saw. */
async function loadForPick(db, args, statuses) {
  actorOf(args?.actor, ['client_user']);
  needCap(args?.caps, 'mockup.approve');
  const clientId = posInt(args?.clientId, 'clientId');
  const customerId = posInt(args?.actor?.id, 'actor.id');
  const mockupId = posInt(args?.mockupId, 'mockupId');
  const round = posInt(args?.round, 'round');
  const m = await loadMockup(db, mockupId, clientId);
  if (m.status === 'void') throw fail('MOCKUP_VOID', 'This product is no longer in the selection');
  if (!statuses.includes(m.status)) throw fail('WRONG_STATUS', 'This design is not waiting for your decision', { status: m.status });
  assertBound(m, await sheetOf(db, m.project_no));
  if (Number(m.round) !== round) throw fail('STALE_VERSION', 'The mockup changed, please reload', { currentRound: Number(m.round) });
  if (args?.contentHash !== undefined && args.contentHash !== null && args.contentHash !== m.content_hash) throw fail('STALE_VERSION', 'The mockup changed, please reload');
  if (await hasLiveOrder(db, m.project_no)) throw fail('ORDER_EXISTS', LOCKED_MSG);
  return { m, clientId, customerId, mockupId, round };
}
/** Why a pick / unapprove batch was refused: from a fresh read. */
async function pickFailure(db, e, mockupId, clientId, round, before) {
  if (!(e instanceof GuardFailure)) return e;
  if (await hasLiveOrder(db, before.project_no)) return fail('ORDER_EXISTS', LOCKED_MSG);
  const now = await loadMockup(db, mockupId, clientId);
  if (now.status === 'void') return fail('MOCKUP_VOID', 'This product is no longer in the selection');
  if (now.status !== 'submitted' && now.status !== 'approved') return fail('WRONG_STATUS', 'Somebody else already decided this mockup', { status: now.status });
  if (Number(now.round) !== round || now.content_hash !== before.content_hash) return fail('STALE_VERSION', 'The mockup changed, please reload');
  return fail('CONFLICT', 'The design changed at the same moment, please reload');
}
/**
 * A member with mockup.approve (client_designer or client_admin) PICKS one option of one mockup ("Pick this"). A pick is not an approval: the mockup stays
 * `submitted` (Action needed) with picked_option_id, and the pick can be changed any number of times. Called on an APPROVED mockup it
 * takes the approval back and picks the new option (status back to submitted, Gate 2 no longer met, the project leaves
 * MOCKUP_APPROVED), so a "Change" before an order needs no extra step. Locked (409 ORDER_EXISTS) once a purchase order exists.
 * `optionId` must be an option of the current round. Cyndi cannot call this.
 */
export async function pickMockup(db, args) {
  await prep(db);
  const { m, clientId, customerId, mockupId, round } = await loadForPick(db, args, ['submitted', 'approved']);
  const options = await roundOptions(db, mockupId, round);
  if (!options.length) throw fail('OPTION_REQUIRED', 'This design has no options to pick from');
  if (args?.optionId === undefined || args?.optionId === null || args?.optionId === '') throw invalid('optionId', 'required');
  const picked = pickFrom(options, args.optionId);
  const pickedId = Number(picked.id);
  const wasApproved = m.status === 'approved';
  if (!wasApproved && Number(m.picked_option_id) === pickedId) {
    return { mockup: { id: mockupId, projectNo: m.project_no, productId: m.product_id, status: 'submitted', round, pickedOptionId: pickedId }, project: { projectNo: m.project_no, phase: m.project_phase }, gate2: { ok: false }, changed: false };
  }
  const actor = { actorKind: 'client_user', actorId: String(customerId) };
  const now = args?.now || nowIso();
  const revision = Number(m.selection_revision);
  const hash = m.selection_hash;
  const statements = [
    guardStmt(db, `${BOUND_SQL} AND m.client_id = ?2 AND m.status IN ('submitted', 'approved') AND m.round = ?3 AND m.content_hash = ?5)
      AND EXISTS (SELECT 1 FROM mockup_options WHERE id = ?4 AND mockup_id = ?1 AND round = ?3) AND ${NO_ORDER_SQL}`, [mockupId, clientId, round, pickedId, m.content_hash]),
    rdxBind(db, `UPDATE mockups SET status = 'submitted', picked_option_id = ?4, picked_by = ?5, picked_at = ?6, decided_by = NULL, decided_at = NULL, decided_ip_hash = NULL,
        decision_note = NULL, updated_at = ?6
      WHERE id = ?1 AND client_id = ?2 AND status IN ('submitted', 'approved') AND round = ?3 AND content_hash = ?7`, [mockupId, clientId, round, pickedId, customerId, now, m.content_hash]),
    auditStatement(db, {
      at: now, ...actor, clientId, entity: 'mockup', entityId: String(mockupId), action: 'mockup.pick',
      before: { status: m.status, option: m.picked_option_id == null ? null : Number(m.picked_option_id) }, after: { status: 'submitted', round, option: pickedId, label: picked.label },
    }, "EXISTS (SELECT 1 FROM mockups WHERE id = ?12 AND status = 'submitted' AND picked_option_id = ?13 AND picked_at = ?14)", [mockupId, pickedId, now]),
    ...(wasApproved ? [auditStatement(db, {
      at: now, ...actor, clientId, entity: 'mockup', entityId: String(mockupId), action: 'mockup.unapprove',
      before: { status: 'approved', round }, after: { status: 'submitted', round, reason: 'another option picked' },
    }, "EXISTS (SELECT 1 FROM mockups WHERE id = ?12 AND status = 'submitted' AND picked_at = ?13)", [mockupId, now])] : []),
    ...gate2BackStatements(db, { projectNo: m.project_no, clientId, revision, hash, now, actor }),
    guardStmt(db, "EXISTS (SELECT 1 FROM mockups WHERE id = ?1 AND status = 'submitted' AND round = ?2 AND picked_option_id = ?3 AND picked_at = ?4)", [mockupId, round, pickedId, now]),
  ];
  try { await runBatch(db, statements); } catch (e) { throw await pickFailure(db, e, mockupId, clientId, round, m); }
  const project = await db.prepare("SELECT phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1").bind(m.project_no).first();
  await touch(db, m.project_no, args?.actorName, 'mockup_picked', `Design option ${picked.label} picked, not approved yet (round ${round})`, 'client');
  return {
    mockup: { id: mockupId, projectNo: m.project_no, productId: m.product_id, status: 'submitted', round, pickedOptionId: pickedId },
    project: { projectNo: m.project_no, phase: project?.phase }, gate2: { ok: project?.phase === 'MOCKUP_APPROVED' }, changed: true,
  };
}
/**
 * A member with mockup.approve (client_designer or client_admin) APPROVES the product's design with the option already picked: submitted -> approved, bound to
 * its round and content_hash and to the CURRENT confirmed selection. Needs a pick (409 OPTION_REQUIRED) unless the round has exactly one
 * option (that one is used) or none (a design made before options existed). `optionId`, when sent, must be the stored pick
 * (409 STALE_VERSION otherwise). In the same batch Gate 2 is recomputed: when this was the last live mockup to approve, the project goes
 * to MOCKUP_APPROVED. A returned mockup does not stop the others (D34). Locked (409 ORDER_EXISTS) once a purchase order exists.
 */
export async function approveMockup(db, args) {
  await prep(db);
  const { m, clientId, customerId, mockupId, round } = await loadForDecision(db, args, 'mockup.approve');
  if (typeof args?.contentHash !== 'string' || !HASH_RE.test(args.contentHash)) throw invalid('contentHash', 'format');
  if (args.contentHash !== m.content_hash) throw fail('STALE_VERSION', 'The mockup changed, please reload');
  if (await hasLiveOrder(db, m.project_no)) throw fail('ORDER_EXISTS', LOCKED_MSG);
  const options = await roundOptions(db, mockupId, round);
  const stored = m.picked_option_id == null ? null : Number(m.picked_option_id);
  let pickedId = stored;
  if (pickedId == null && options.length === 1) pickedId = Number(options[0].id);
  if (pickedId == null && options.length > 1) throw fail('OPTION_REQUIRED', 'Pick an option first, then approve it');
  if (args?.optionId !== undefined && args?.optionId !== null && args?.optionId !== '' && pickedId != null && Number(args.optionId) !== pickedId) {
    throw fail('STALE_VERSION', 'The picked option changed, please reload');
  }
  const picked = pickedId == null ? null : options.find((o) => Number(o.id) === pickedId) || null;
  if (pickedId != null && !picked) throw fail('STALE_VERSION', 'The mockup changed, please reload');
  const actor = { actorKind: 'client_user', actorId: String(customerId) };
  const ipHash = args?.ipHash == null ? null : String(args.ipHash).slice(0, 64);
  const now = args?.now || nowIso();
  const revision = Number(m.selection_revision);
  const hash = m.selection_hash;
  const statements = [
    guardStmt(db, `${DECIDE_GUARD}
      AND (SELECT picked_option_id FROM mockups WHERE id = ?1) IS ?9
      AND (?5 IS NULL OR EXISTS (SELECT 1 FROM mockup_options WHERE id = ?5 AND mockup_id = ?1 AND round = ?3))
      AND (?5 IS NOT NULL OR NOT EXISTS (SELECT 1 FROM mockup_options WHERE mockup_id = ?1 AND round = ?3))
      AND ${NO_ORDER_SQL}`, [mockupId, clientId, round, m.content_hash, pickedId, null, null, null, stored]),
    rdxBind(db, `UPDATE mockups SET status = 'approved', decided_by = ?5, decided_at = ?6, decided_ip_hash = ?7, decision_note = NULL, updated_at = ?6,
        picked_by = CASE WHEN ?8 IS NULL THEN NULL WHEN picked_option_id IS ?8 THEN picked_by ELSE ?5 END,
        picked_at = CASE WHEN ?8 IS NULL THEN NULL WHEN picked_option_id IS ?8 THEN picked_at ELSE ?6 END,
        picked_option_id = ?8
      WHERE id = ?1 AND client_id = ?2 AND status = 'submitted' AND round = ?3 AND content_hash = ?4`, [mockupId, clientId, round, m.content_hash, customerId, now, ipHash, pickedId]),
    auditStatement(db, {
      at: now, ...actor, clientId, entity: 'mockup', entityId: String(mockupId), action: 'mockup.approve',
      before: { status: 'submitted', round }, after: { status: 'approved', round, revision, hash: m.content_hash, ...(picked ? { option: picked.label } : {}) }, ipHash,
    }, "EXISTS (SELECT 1 FROM mockups WHERE id = ?12 AND status = 'approved' AND round = ?13 AND decided_at = ?14)", [mockupId, round, now]),
    // Gate 2 (D34) in the same batch: the last approval moves the project, no second action needed
    phaseStmt(db, { projectNo: m.project_no, clientId, from: 'SELECTION_CONFIRMED', to: 'MOCKUP_APPROVED', now, cond: gate2ConditionSql('?1', '?5', '?6'), condBinds: [revision, hash] }),
    auditStatement(db, {
      at: now, ...actor, clientId, entity: 'project', entityId: m.project_no, action: 'project.phase',
      before: { phase: 'SELECTION_CONFIRMED' }, after: { phase: 'MOCKUP_APPROVED' },
    }, 'changes() > 0'),
    guardStmt(db, "EXISTS (SELECT 1 FROM mockups WHERE id = ?1 AND status = 'approved' AND round = ?2 AND decided_by = ?3)", [mockupId, round, customerId]),
  ];
  try { await runBatch(db, statements); } catch (e) { throw await decisionFailure(db, e, mockupId, clientId, round, m); }
  const project = await db.prepare("SELECT phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1").bind(m.project_no).first();
  await touch(db, m.project_no, args?.actorName, 'mockup_approved', picked && picked.label ? `Design option ${picked.label} approved (round ${round})` : `Design approved (round ${round})`, 'client');
  return {
    mockup: { id: mockupId, projectNo: m.project_no, productId: m.product_id, status: 'approved', round, decidedAt: now, pickedOptionId: pickedId },
    project: { projectNo: m.project_no, phase: project?.phase },
    gate2: { ok: project?.phase === 'MOCKUP_APPROVED' },
  };
}
/**
 * A member with mockup.approve (client_designer or client_admin) takes an approval back ("Undo approval", or "Change" and then another pick): approved ->
 * submitted with the pick kept, so the product is "picked, not approved" again and Gate 2 is no longer met (the project leaves
 * MOCKUP_APPROVED in the same batch). Only while the project has no live purchase order (409 ORDER_EXISTS).
 */
export async function unapproveMockup(db, args) {
  await prep(db);
  const { m, clientId, customerId, mockupId, round } = await loadForPick(db, args, ['approved']);
  const actor = { actorKind: 'client_user', actorId: String(customerId) };
  const now = args?.now || nowIso();
  const revision = Number(m.selection_revision);
  const hash = m.selection_hash;
  const statements = [
    guardStmt(db, `${BOUND_SQL} AND m.client_id = ?2 AND m.status = 'approved' AND m.round = ?3 AND m.content_hash = ?4) AND ${NO_ORDER_SQL}`, [mockupId, clientId, round, m.content_hash]),
    rdxBind(db, `UPDATE mockups SET status = 'submitted', decided_by = NULL, decided_at = NULL, decided_ip_hash = NULL, decision_note = NULL, updated_at = ?5
      WHERE id = ?1 AND client_id = ?2 AND status = 'approved' AND round = ?3 AND content_hash = ?4`, [mockupId, clientId, round, m.content_hash, now]),
    auditStatement(db, {
      at: now, ...actor, clientId, entity: 'mockup', entityId: String(mockupId), action: 'mockup.unapprove',
      before: { status: 'approved', round }, after: { status: 'submitted', round },
    }, "EXISTS (SELECT 1 FROM mockups WHERE id = ?12 AND status = 'submitted' AND updated_at = ?13)", [mockupId, now]),
    ...gate2BackStatements(db, { projectNo: m.project_no, clientId, revision, hash, now, actor }),
    guardStmt(db, "EXISTS (SELECT 1 FROM mockups WHERE id = ?1 AND status = 'submitted' AND round = ?2 AND updated_at = ?3)", [mockupId, round, now]),
  ];
  try { await runBatch(db, statements); } catch (e) { throw await pickFailure(db, e, mockupId, clientId, round, m); }
  const project = await db.prepare("SELECT phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1").bind(m.project_no).first();
  await touch(db, m.project_no, args?.actorName, 'mockup_unapproved', `Design approval taken back (round ${round})`, 'client');
  return {
    mockup: { id: mockupId, projectNo: m.project_no, productId: m.product_id, status: 'submitted', round, pickedOptionId: m.picked_option_id == null ? null : Number(m.picked_option_id) },
    project: { projectNo: m.project_no, phase: project?.phase }, gate2: { ok: false },
  };
}
/** A member with mockup.approve returns ONE mockup with a required reason (<= 600 characters): submitted -> returned; back on Cyndi's to do list. */
export async function returnMockup(db, args) {
  await prep(db);
  const reason = text(args?.reason, 'reason', MOCKUP_LIMITS.REASON, { newline: true, required: true });
  const { m, clientId, customerId, mockupId, round } = await loadForDecision(db, args, 'mockup.approve');
  if (args?.contentHash !== undefined && args.contentHash !== m.content_hash) throw fail('STALE_VERSION', 'The mockup changed, please reload');
  const actor = { actorKind: 'client_user', actorId: String(customerId) };
  const ipHash = args?.ipHash == null ? null : String(args.ipHash).slice(0, 64);
  const now = args?.now || nowIso();
  const uploads = await inspectImages(args?.images, MOCKUP_LIMITS.COMMENT_IMAGES); // before anything is stored
  if (uploads.length) requireBucket(args?.bucket);
  const keys = await storeImages(args?.bucket, `mockups/${m.client_id}/${m.project_no}/${m.id}/c`, uploads);
  const statements = [
    guardStmt(db, DECIDE_GUARD, [mockupId, clientId, round, m.content_hash]),
    rdxBind(db, `UPDATE mockups SET status = 'returned', decided_by = ?5, decided_at = ?6, decided_ip_hash = ?7, decision_note = ?8, updated_at = ?6
      WHERE id = ?1 AND client_id = ?2 AND status = 'submitted' AND round = ?3 AND content_hash = ?4`, [mockupId, clientId, round, m.content_hash, customerId, now, ipHash, reason]),
    auditStatement(db, {
      at: now, ...actor, clientId, entity: 'mockup', entityId: String(mockupId), action: 'mockup.return',
      before: { status: 'submitted', round }, after: { status: 'returned', round, reasonLength: reason.length, ...(uploads.length ? { images: uploads.length } : {}) }, ipHash,
    }, "EXISTS (SELECT 1 FROM mockups WHERE id = ?12 AND status = 'returned' AND round = ?13 AND decided_at = ?14)", [mockupId, round, now]),
    // the reason is also a comment (kind 'return') so it shows in the comments list together with its images
    rdxBind(db, `INSERT INTO mockup_comments (mockup_id, client_id, author_kind, author_id, body, created_at, kind)
      SELECT ?1, ?2, 'client_user', ?3, ?4, ?5, 'return' WHERE EXISTS (SELECT 1 FROM mockups WHERE id = ?1 AND status = 'returned' AND decided_at = ?5)`,
    [mockupId, clientId, String(customerId), reason, now]),
    ...uploads.map((upload, i) => commentImageStmt(db, {
      mockupId, clientId, authorKind: 'client_user', authorId: String(customerId), kind: 'return', at: now, position: i + 1, key: keys[i], upload,
    })),
    guardStmt(db, `EXISTS (SELECT 1 FROM mockups WHERE id = ?1 AND status = 'returned' AND round = ?2 AND decided_by = ?3)
      AND EXISTS (SELECT 1 FROM mockup_comments WHERE mockup_id = ?1 AND kind = 'return' AND created_at = ?4 AND author_id = ?7)
      AND ${imagesPresentSql.replace('?1', '?5').replace('?2', '?6')}`, [mockupId, round, customerId, now, JSON.stringify(keys), uploads.length, String(customerId)]),
  ];
  try { await runBatch(db, statements); } catch (e) {
    for (const k of keys) await dropObject(args.bucket, k);
    throw await decisionFailure(db, e, mockupId, clientId, round, m);
  }
  const project = await db.prepare("SELECT phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1").bind(m.project_no).first();
  await touch(db, m.project_no, args?.actorName, 'mockup_returned', `Design returned (round ${round})`, 'client');
  return {
    mockup: { id: mockupId, projectNo: m.project_no, productId: m.product_id, status: 'returned', round, decidedAt: now },
    project: { projectNo: m.project_no, phase: project?.phase },
  };
}
/** A guard failed in a decision batch: say why from a fresh read (somebody else decided first, or the selection moved). */
async function decisionFailure(db, e, mockupId, clientId, round, before) {
  if (!(e instanceof GuardFailure)) return e;
  const now = await loadMockup(db, mockupId, clientId);
  if (now.status === 'void') return fail('MOCKUP_VOID', 'This product is no longer in the selection');
  if (now.status !== 'submitted') return fail('WRONG_STATUS', 'Somebody else already decided this mockup', { status: now.status });
  try { assertBound(now, await sheetOf(db, now.project_no)); } catch (err) { return err; }
  if (Number(now.round) !== round || now.content_hash !== before.content_hash) return fail('STALE_VERSION', 'The mockup changed, please reload');
  return fail('CONFLICT', 'The project changed at the same moment, please retry');
}

// ---- comments ---------------------------------------------------------------------------------------------------
/**
 * One comment thread per mockup; text only (stored as given after removing control characters; the page escapes it). A client needs
 * mockup.comment (and mockup.view), a mockup that is not todo and not void; Cyndi may comment on any live mockup. Needs Gate 1 (§5).
 */
export async function addComment(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['client_user', 'cyndi_admin']);
  const admin = actor.actorKind === 'cyndi_admin';
  let clientId = null;
  if (admin) clientId = args?.clientId == null ? null : posInt(args.clientId, 'clientId');
  else {
    needCap(args?.caps, 'mockup.comment');
    needCap(args?.caps, 'mockup.view');
    clientId = posInt(args?.clientId, 'clientId');
    posInt(actor.actorId, 'actor.id');
  }
  const mockupId = posInt(args?.mockupId, 'mockupId');
  const body = text(args?.body, 'body', MOCKUP_LIMITS.COMMENT, { newline: true, required: true });
  const now = args?.now || nowIso();
  const m = await loadMockup(db, mockupId, clientId);
  // Waiting for Cyndi (todo: first design in progress; returned: revising): the client's thread is read-only until she submits
  if (!admin && (m.status === 'todo' || m.status === 'returned')) throw fail('WRONG_STATUS', 'Cyndi is working on this design. You can comment again when she submits it.', { status: m.status });
  if (m.status === 'void') throw fail('MOCKUP_VOID', 'This product is no longer in the selection');
  assertBound(m, await sheetOf(db, m.project_no));
  const kind = admin ? 'cyndi_admin' : 'client_user';
  const uploads = await inspectImages(args?.images, MOCKUP_LIMITS.COMMENT_IMAGES); // before anything is stored
  if (uploads.length) requireBucket(args?.bucket);
  const keys = await storeImages(args?.bucket, `mockups/${m.client_id}/${m.project_no}/${m.id}/c`, uploads);
  const statements = [
    guardStmt(db, `${BOUND_SQL} AND m.client_id = ?2 AND m.status <> 'void'${admin ? '' : " AND m.status NOT IN ('todo', 'returned')"})
      AND (SELECT COUNT(*) FROM mockup_comments WHERE mockup_id = ?1 AND kind = 'comment') < ?3`, [mockupId, Number(m.client_id), MOCKUP_LIMITS.COMMENTS_PER_MOCKUP]),
    rdxBind(db, `INSERT INTO mockup_comments (mockup_id, client_id, author_kind, author_id, body, created_at, kind) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'comment')`,
      [mockupId, Number(m.client_id), kind, actor.actorId, body, now]),
    ...uploads.map((upload, i) => commentImageStmt(db, {
      mockupId, clientId: Number(m.client_id), authorKind: kind, authorId: actor.actorId, kind: 'comment', at: now, position: i + 1, key: keys[i], upload,
    })),
    // the text itself never goes into the audit row
    auditStatement(db, {
      at: now, ...actor, clientId: Number(m.client_id), entity: 'mockup', entityId: String(mockupId), action: 'mockup.comment',
      after: { length: body.length, ...(uploads.length ? { images: uploads.length, bytes: uploads.reduce((n, u) => n + u.size, 0) } : {}) },
    }, 'changes() > 0'),
    guardStmt(db, `EXISTS (SELECT 1 FROM mockup_comments WHERE mockup_id = ?1 AND author_kind = ?2 AND author_id = ?3 AND created_at = ?4 AND body = ?5)
      AND ${imagesPresentSql.replace('?1', '?6').replace('?2', '?7')}`,
    [mockupId, kind, actor.actorId, now, body, JSON.stringify(keys), uploads.length]),
  ];
  try { await runBatch(db, statements); } catch (e) {
    for (const k of keys) await dropObject(args.bucket, k);
    if (e instanceof GuardFailure) {
      const n = await db.prepare("SELECT COUNT(*) AS n FROM mockup_comments WHERE mockup_id = ?1 AND kind = 'comment'").bind(mockupId).first();
      if (Number(n.n) >= MOCKUP_LIMITS.COMMENTS_PER_MOCKUP) throw fail('LIMIT_EXCEEDED', `At most ${MOCKUP_LIMITS.COMMENTS_PER_MOCKUP} comments per mockup`);
      throw fail('GATE1_NOT_CONFIRMED', 'The selection sheet is being changed (Gate 1)');
    }
    throw e;
  }
  const row = await db.prepare(`SELECT c.id, c.created_at FROM mockup_comments c WHERE c.mockup_id = ?1 AND c.author_kind = ?2 AND c.author_id = ?3 ORDER BY c.id DESC LIMIT 1`)
    .bind(mockupId, kind, actor.actorId).first();
  const images = (await db.prepare('SELECT id, content_type, position FROM mockup_comment_images WHERE comment_id = ?1 ORDER BY position').bind(row.id).all()).results || [];
  return {
    comment: {
      id: Number(row.id), mockupId, side: admin ? 'cyndi' : 'client', at: row.created_at, body, kind: 'comment',
      images: images.map((i) => ({ id: Number(i.id), contentType: i.content_type, position: Number(i.position) })),
    },
  };
}

// ---- client brand assets (project level) --------------------------------------------------------------------
const cleanFileName = (v) => {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string') throw invalid('fileName', 'type');
  // only the display name: no path, no control characters, never used to build the storage key
  return v.replace(/^.*[\\/]/, '').replace(CTRL_ALL, '').trim().slice(0, MOCKUP_LIMITS.FILE_NAME);
};
/**
 * client_admin or client_designer (asset.upload) stores a brand file (logo, ...) for one of the client's projects. Same file rules as
 * the design files; kept apart from the mockups (project_assets). A project of another client is NOT_FOUND.
 */
export async function uploadAsset(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['client_user']);
  needCap(args?.caps, 'asset.upload');
  const clientId = posInt(args?.clientId, 'clientId');
  posInt(actor.actorId, 'actor.id');
  const projectNo = projectNoOf(args?.projectNo);
  const fileName = cleanFileName(args?.fileName);
  const now = args?.now || nowIso();
  const upload = await inspectUpload(args?.bytes);
  requireBucket(args?.bucket);
  const project = await db.prepare("SELECT phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND client_id = ?2").bind(projectNo, clientId).first();
  if (!project) throw notFound('Project not found');
  if (project.phase === 'CANCELLED') throw fail('WRONG_PHASE', 'The project is closed', { phase: project.phase });
  const key = newKey(`assets/${clientId}/${projectNo}`, upload.sniffed.ext);
  await storeObject(args.bucket, key, upload);
  const statements = [
    guardStmt(db, `EXISTS (SELECT 1 FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND client_id = ?2 AND phase <> 'CANCELLED')
      AND (SELECT COUNT(*) FROM project_assets WHERE project_no = ?1 AND client_id = ?2) < ?3`, [projectNo, clientId, MOCKUP_LIMITS.ASSETS_PER_PROJECT]),
    rdxBind(db, `INSERT INTO project_assets (project_no, client_id, r2_key, content_type, size_bytes, file_name, uploaded_by, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`, [projectNo, clientId, key, upload.sniffed.type, upload.size, fileName, actor.actorId, now]),
    auditStatement(db, {
      at: now, ...actor, clientId, entity: 'project_asset', entityId: projectNo, action: 'asset.upload', after: { size: upload.size, type: upload.sniffed.type },
    }, 'EXISTS (SELECT 1 FROM project_assets WHERE r2_key = ?12)', [key]),
    guardStmt(db, 'EXISTS (SELECT 1 FROM project_assets WHERE r2_key = ?1 AND client_id = ?2)', [key, clientId]),
  ];
  try { await runBatch(db, statements); } catch (e) {
    await dropObject(args.bucket, key);
    if (e instanceof GuardFailure) {
      const n = await db.prepare('SELECT COUNT(*) AS n FROM project_assets WHERE project_no = ?1 AND client_id = ?2').bind(projectNo, clientId).first();
      if (Number(n.n) >= MOCKUP_LIMITS.ASSETS_PER_PROJECT) throw fail('FILE_LIMIT', `At most ${MOCKUP_LIMITS.ASSETS_PER_PROJECT} files per project`);
      throw fail('WRONG_PHASE', 'The project is closed');
    }
    throw e;
  }
  return { asset: (await assetsByKey(db, key)) };
}
const assetOut = (r, names) => ({
  id: Number(r.id), projectNo: r.project_no, name: r.file_name || '', contentType: r.content_type, size: Number(r.size_bytes), at: r.created_at,
  by: names.get(String(r.uploaded_by)) || (String(r.uploaded_by).startsWith('cyndi') ? 'Cyndi' : 'Client user'),
});
async function namesOf(db, rows) {
  const ids = [...new Set(rows.map((r) => r.uploaded_by).filter((v) => /^\d{1,12}$/.test(String(v))).map(Number))];
  const names = new Map();
  for (const r of await inChunks(ids, async (part) => (await db.prepare(`SELECT id, client_id, display_name FROM customers WHERE id IN (${marks(part.length)})`).bind(...part).all()).results || [])) {
    names.set(String(r.id), { clientId: Number(r.client_id), name: r.display_name || 'Client user' });
  }
  return names;
}
async function assetsByKey(db, key) {
  const r = await db.prepare('SELECT id, project_no, client_id, content_type, size_bytes, file_name, uploaded_by, created_at FROM project_assets WHERE r2_key = ?1').bind(key).first();
  const names = await namesOf(db, [r]);
  return assetOut(r, new Map([...names].filter(([, v]) => v.clientId === Number(r.client_id)).map(([k, v]) => [k, v.name])));
}
async function assetsByProject(db, projectNos) {
  const out = new Map();
  if (!projectNos.length) return out;
  const rows = await inChunks(projectNos, async (part) => (await db.prepare(`SELECT id, project_no, client_id, content_type, size_bytes, file_name, uploaded_by, created_at
    FROM project_assets WHERE ${LIVE_ASSET_PROJECT} AND project_no IN (${marks(part.length)}) ORDER BY id`).bind(...part).all()).results || []);
  const names = await namesOf(db, rows);
  for (const r of rows) {
    const mine = new Map([...names].filter(([, v]) => v.clientId === Number(r.client_id)).map(([k, v]) => [k, v.name]));
    (out.get(r.project_no) || out.set(r.project_no, []).get(r.project_no)).push(assetOut(r, mine));
  }
  return out;
}
/** Brand assets of one project (client: needs mockup.view; Cyndi: any project). */
export async function listAssets(db, args) {
  await prep(db);
  const who = readerOf(args);
  const projectNo = projectNoOf(args?.projectNo);
  const sql = who.clientId == null ? "SELECT 1 AS x FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1" : "SELECT 1 AS x FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND client_id = ?2";
  const own = await (who.clientId == null ? db.prepare(sql).bind(projectNo) : db.prepare(sql).bind(projectNo, who.clientId)).first();
  if (!own) throw notFound('Project not found');
  return { assets: (await assetsByProject(db, [projectNo])).get(projectNo) || [] };
}

// ---- the authenticated read path -------------------------------------------------------------------------------
/**
 * What the file route may open. Client: capability mockup.view (403 without it, whatever the id), then only a file of the client's own
 * mockup with a round (never a file still in preparation), of a mockup that is not todo; or an asset of the client's own project.
 * Anything else, another client's id and an unknown id alike, is NOT_FOUND. Cyndi: any mockup file or asset. The caller streams
 * `key` from R2 with `contentType` (the type stored from the signature check), `nosniff`, `private, no-store`.
 */
export async function getFileForRead(db, args) {
  await prep(db);
  const who = readerOf(args);
  const fileId = posInt(args?.fileId, 'fileId');
  if (args?.kind !== 'mockup' && args?.kind !== 'asset' && args?.kind !== 'comment') throw invalid('kind', 'enum');
  let row = null;
  if (args.kind === 'comment') {
    // an image of a comment or return reason: same company, and never on a mockup the client cannot see (todo)
    const scope = who.admin
      ? (who.clientId == null ? '' : ' AND m.client_id = ?2')
      : " AND m.client_id = ?2 AND m.status <> 'todo'";
    const sql = `SELECT i.r2_key, i.content_type, i.size_bytes, i.sha256 FROM mockup_comment_images i JOIN mockups m ON m.id = i.mockup_id ${LIVE_MOCKUP_PROJECT}
      WHERE i.id = ?1 AND i.client_id = m.client_id${scope}`;
    row = await (who.clientId == null ? db.prepare(sql).bind(fileId) : db.prepare(sql).bind(fileId, who.clientId)).first();
  } else if (args.kind === 'mockup') {
    // submitted rounds (the current one and the earlier ones, shown read only) for a client; Cyndi also the round in preparation
    const scope = who.admin
      ? ` AND (f.round <= m.round OR f.round IS NULL)${who.clientId == null ? '' : ' AND m.client_id = ?2'}`
      : " AND m.client_id = ?2 AND f.round IS NOT NULL AND f.round <= m.round AND m.status <> 'todo'";
    const sql = `SELECT f.r2_key, f.content_type, f.size_bytes, f.sha256 FROM mockup_files f JOIN mockups m ON m.id = f.mockup_id ${LIVE_MOCKUP_PROJECT} WHERE f.id = ?1${scope}`;
    row = await (who.clientId == null ? db.prepare(sql).bind(fileId) : db.prepare(sql).bind(fileId, who.clientId)).first();
  } else {
    const sql = `SELECT r2_key, content_type, size_bytes, file_name FROM project_assets WHERE ${LIVE_ASSET_PROJECT} AND id = ?1${who.clientId == null ? '' : ' AND client_id = ?2'}`;
    row = await (who.clientId == null ? db.prepare(sql).bind(fileId) : db.prepare(sql).bind(fileId, who.clientId)).first();
  }
  if (!row) throw notFound('File not found');
  return { key: row.r2_key, contentType: row.content_type, size: Number(row.size_bytes), sha256: row.sha256 || null, fileName: row.file_name ?? null };
}
