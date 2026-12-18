import { reviewPreviews } from './review-staging.js';
// GET /api/admin/projects/:projectNo : everything the staff project page draws, from one function.
//
//   getAdminProjectDetail(db, projectNo, { catalog?, now? }) -> payload | null (unknown project)
//
// The six steps, needs and "Waiting on" come from the same loader the Projects list and the Dashboard use (loadAdminOverview restricted to
// one project), so the page cannot disagree with them. Extra reads for this page, in one batch: the full project row, the company's
// categories, the order counts that decide which lifecycle buttons are offered, the newest 12 activity rows and, on request,
// the catalogue products the Showcase editor can pick from. Only an imported order detail includes prices.
import { loadAdminOverview } from './admin-project-overview.js';
import { lifecycleActions } from './admin-project-status.js';
import { ensureActivitySchema } from './project-activity.js';
import { artworkFor, offlineRecord } from './offline-view.js';

export const ACTIVITY_ROWS = 12;
export const CATALOG_ROWS = 500;
const arr = (raw) => { try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const num = (v) => Number(v) || 0;
export const LEGACY_DESIGN_ROWS = 50;
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
/** The read-only "Earlier designs" of the retired mockups_json column: [{ label, sku, kind, image, pdfUrl }], at most 50, text values only. */
export function legacyDesigns(raw) {
  return arr(raw).slice(0, LEGACY_DESIGN_ROWS).map((m) => {
    const o = typeof m === 'string' ? { label: m } : (m && typeof m === 'object' ? m : {});
    return { label: text(o.label, 200), sku: text(o.sku, 80), kind: o.kind === 'pdf' ? 'pdf' : 'image', image: text(o.image, 500), pdfUrl: text(o.pdfUrl, 500) };
  }).filter((d) => d.label || d.image || d.pdfUrl);
}

/** The step a project opens on: the first Action needed step, else the first Pending client step, else the last finished one. */
export function defaultStepOf(steps) {
  const list = (steps || []).filter((s) => s.key !== 'invoice');
  const pick = list.find((s) => s.state === 'current') || list.find((s) => s.state === 'waiting');
  if (pick) return pick.key;
  const done = list.filter((s) => s.state === 'done');
  return done.length ? done[done.length - 1].key : 'brief';
}

export async function getAdminProjectDetail(db, projectNo, { catalog = false, now = new Date() } = {}) {
  const overview = await loadAdminOverview(db, { now, projectNo });
  const entry = overview.projects[0];
  if (!entry) return null;
  await ensureActivitySchema(db);
  const clientId = entry.facts.clientId;
  const list = [
    db.prepare(`SELECT p.project_no, p.title, p.brief, p.categories_json, p.qty_estimate, p.needed_by, p.budget_note, p.delivery_city, p.phase, p.status,
      p.created_by, p.created_at, p.updated_at, p.mockups_json, i.record_json, i.project_no IS NOT NULL AS offline
      FROM client_projects p LEFT JOIN offline_orders i ON i.project_no = p.project_no AND i.client_id = p.client_id
      WHERE p.project_no = ?1 AND COALESCE(p.status, '') <> 'test_archive'`).bind(projectNo),
    db.prepare(`SELECT COUNT(*) AS orders,
      COALESCE(SUM(CASE WHEN order_no LIKE 'ORD-%' AND LOWER(COALESCE(status, '')) <> 'cancelled' THEN 1 ELSE 0 END), 0) AS live,
      COALESCE(SUM(CASE WHEN LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'delivered') THEN 1 ELSE 0 END), 0) AS active
      FROM orders WHERE project_no = ?1`).bind(projectNo),
    db.prepare(`SELECT id, actor, actor_role, action, detail, created_at FROM client_project_activity WHERE project_no = ?1
      ORDER BY id DESC LIMIT ${ACTIVITY_ROWS}`).bind(projectNo),
  ];
  if (clientId !== null) {
    list.push(db.prepare('SELECT id, name FROM showcase_categories WHERE client_id = ?1 ORDER BY sort ASC, name ASC LIMIT 200').bind(clientId));
    if (catalog && !entry.row.offline) {
      list.push(db.prepare(`SELECT id, sku, name, image FROM showcase_products WHERE client_id = ?1 AND COALESCE(hidden, 0) = 0
        ORDER BY sort ASC, name ASC LIMIT ${CATALOG_ROWS}`).bind(clientId));
    }
  }
  const res = await db.batch(list);
  const row = res[0].results?.[0];
  if (!row || !!row.offline !== !!entry.row.offline) return null;
  const o = res[1].results?.[0] || {};
  const counts = { orders: num(o.orders), liveOrders: num(o.live), activeOrders: num(o.active), pendingRequests: entry.facts.needsFacts.requests };
  const categoryOptions = clientId !== null ? (res[3].results || []).map((c) => ({ id: c.id, name: String(c.name || '') })) : [];
  const names = new Map(categoryOptions.map((c) => [c.id, c.name]));
  const view = entry.view;
  const out = {
    project: {
      projectNo: row.project_no, title: row.title || '', brief: row.brief || '', categories: arr(row.categories_json).map((id) => ({ id, name: names.get(id) || '' })),
      qtyEstimate: row.qty_estimate == null ? null : num(row.qty_estimate), neededBy: row.needed_by || null, budgetNote: row.budget_note || '',
      deliveryCity: row.delivery_city || '', phase: row.phase || 'BRIEF', status: row.status || 'active', createdBy: row.created_by || '',
      createdAt: row.created_at, updatedAt: row.updated_at,
    },
    client: clientId === null ? null : { id: clientId, name: entry.row.client_name || '' },
    steps: view.steps, stage: view.stage, waitingOn: view.waitingOn, badge: view.badge, needs: view.needs, nextText: view.nextText, closed: view.closed,
    defaultStep: defaultStepOf(view.steps),
    categoryOptions,
    activity: (res[2].results || []).map((a) => ({ id: a.id, actor: a.actor || '', role: a.actor_role || '', action: a.action || '', detail: a.detail || '', at: a.created_at })),
    legacyDesigns: legacyDesigns(row.mockups_json),
    counts,
    actions: lifecycleActions({ phase: row.phase, status: row.status, clientId }, counts),
  };
  if (row.offline) {
    out.project.offline = true;
    out.defaultStep = 'invoice';
    out.offlineRecord = offlineRecord(row.record_json, { admin: true, artwork: await artworkFor(db, projectNo, clientId) });
    out.actions = { canComplete: false, canCancel: false, canDelete: false, canReopen: false, readOnly: true, reasons: {} };
  } else if (catalog) out.catalog = clientId === null ? [] : (res[4].results || []).map((p) => ({ sku: p.sku || p.id, name: p.name || '', image: p.image || '' }));
  if (clientId && row.phase === 'SHOWCASE' && !row.offline) out.reviewPreviews = await reviewPreviews(db, projectNo, clientId, { admin: true });
  return out;
}
