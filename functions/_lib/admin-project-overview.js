// The facts of every project for the staff views (Projects list, Dashboard). One db.batch of EIGHT grouped statements, never one per
// project (it does not call gate2Summary or loadFacts of project-overview.js, which are scoped to one client and grow with the project count).
//
//   loadAdminOverview(db, { now? }) -> { projects: [{ row, facts, view }], truncated, unavailable: [..] }
//   shapeListRow(entry)             -> one row of GET /api/admin/project-list
//
// The statements, in batch order: 1 projects (+ client name, LIMIT 501), 2 Showcase lists, 3 Shortlists, 4 mockups (one statement, the pick
// count is a column), 5 unanswered client comments, 6 non-cancelled project orders by status and price state, 7 orders to ship or to
// track, 8 pending product requests. The schema DDL (ensure*) runs once per binding before the batch and is not part of the bound.
// A database without one of the optional tables (orders, shipments) does not fail the whole page: the batch is retried statement by
// statement and the missing parts are reported in `unavailable`.
import { adminProjectSteps } from './admin-project-steps.js';
import { ensureOrderPricingSchema } from './order-pricing-schema.js';
import { ensureProductRequestSchema } from './product-requests.js';
import { ensureMockupSchema } from './selection-schema.js';
import { ensureOffline } from './offline-schema.js';
import { offlineSteps } from './offline-view.js';

export const MAX_ADMIN_PROJECTS = 500;
export const TRACKING_STALE_DAYS = 7;
const MISSING = /no such table|no such column/i;

export const ORDER_OPEN_SQL = "o.order_no LIKE 'ORD-%' AND o.project_no IS NOT NULL AND LOWER(COALESCE(o.status, '')) <> 'cancelled'";

// Card 8 (a) and card 9, as SQL conditions over alias `o` (orders); TRACK_COND takes the staleness cutoff as ?1. Shared by this loader and the
// Dashboard item queries so the card totals and their preview rows come from the same rule.
export const SHIP_COND = "LOWER(o.status) = 'processing' AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_no = o.order_no)";
export const NEWEST_SHIPMENT_ACTIVITY_SQL = `COALESCE((SELECT MAX(x) FROM (SELECT s.updated_at AS x FROM shipments s WHERE s.order_no = o.order_no
  UNION ALL SELECT e.event_time FROM shipment_events e JOIN shipments s ON s.id = e.shipment_id WHERE s.order_no = o.order_no)), '')`;
export const TRACK_COND = `LOWER(o.status) IN ('shipped', 'in_transit') AND (
  NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_no = o.order_no AND COALESCE(TRIM(s.tracking_no), '') <> '')
  OR ${NEWEST_SHIPMENT_ACTIVITY_SQL} < ?1)`;

/** The eight statements, as [name, sql, binds]. Exported for the statement-count test. */
export function overviewStatements(now = new Date(), only = null) {
  const cutoff = new Date(now.getTime() - TRACKING_STALE_DAYS * 86400000).toISOString();
  // `only` (a project number): the same eight statements restricted to one project (the project page); nothing else changes.
  const one = (col, joiner = 'WHERE') => (only ? ` ${joiner} ${col} = ?1` : '');
  const bind = only ? [only] : [];
  return [
    ['projects', `SELECT p.project_no, p.title, p.phase, p.status, p.client_id, p.created_by, p.created_at, p.updated_at, p.needed_by, p.delivery_city,
      c.name AS client_name, i.project_no IS NOT NULL AS offline
      FROM client_projects p LEFT JOIN clients c ON c.id = p.client_id
      LEFT JOIN offline_orders i ON i.project_no = p.project_no AND i.client_id = p.client_id
      WHERE COALESCE(p.status, '') <> 'test_archive'${one('p.project_no', 'AND')} ORDER BY p.updated_at DESC, p.project_no DESC LIMIT ${MAX_ADMIN_PROJECTS + 1}`, bind],
    ['showcase', `SELECT ps.project_no, ps.status, (SELECT COUNT(*) FROM project_showcase_items i WHERE i.project_no = ps.project_no) AS n FROM project_showcases ps${one('ps.project_no')}`, bind],
    ['sheets', `SELECT s.project_no, s.status, s.revision, (SELECT COUNT(*) FROM selection_sheet_lines l WHERE l.project_no = s.project_no) AS lines FROM selection_sheets s${one('s.project_no')}`, bind],
    ['mockups', `SELECT project_no, status, COUNT(*) AS n, SUM(CASE WHEN status = 'submitted' AND picked_option_id IS NOT NULL THEN 1 ELSE 0 END) AS picked
      FROM mockups${one('project_no')} GROUP BY project_no, status`, bind],
    ['comments', `SELECT m.project_no, COUNT(*) AS n FROM mockups m WHERE m.status <> 'void'${one('m.project_no', 'AND')}
      AND (SELECT c.author_kind || '/' || c.kind FROM mockup_comments c WHERE c.mockup_id = m.id ORDER BY c.id DESC LIMIT 1) = 'client_user/comment' GROUP BY m.project_no`, bind],
    ['orders', `SELECT o.project_no, LOWER(COALESCE(o.status, '')) AS status, o.price_state, COUNT(*) AS n FROM orders o WHERE ${ORDER_OPEN_SQL}${one('o.project_no', 'AND')}
      GROUP BY o.project_no, LOWER(COALESCE(o.status, '')), o.price_state`, bind],
    ['shipping', `SELECT project_no, kind, COUNT(*) AS n FROM (
      SELECT o.project_no, CASE WHEN ${SHIP_COND} THEN 'ship' WHEN ${TRACK_COND} THEN 'track' END AS kind
      FROM orders o WHERE ${ORDER_OPEN_SQL}${only ? ' AND o.project_no = ?2' : ''}) WHERE kind IS NOT NULL GROUP BY project_no, kind`, only ? [cutoff, only] : [cutoff]],
    ['requests', `SELECT project_no, COUNT(*) AS n FROM project_product_requests WHERE status = 'pending'${one('project_no', 'AND')} GROUP BY project_no`, bind],
  ];
}

const nn = (v) => Number(v) || 0;
export async function runStatements(db, list) {
  const stmts = list.map(([, sql, binds]) => db.prepare(sql).bind(...binds));
  try {
    const res = await db.batch(stmts);
    return { results: res.map((r) => r.results || []), unavailable: [] };
  } catch (e) {
    if (!MISSING.test(String(e?.message))) throw e;
  }
  // a database without orders or shipments: run the statements one by one and report the missing ones
  const results = [];
  const unavailable = [];
  for (let i = 0; i < list.length; i++) {
    try { results.push((await stmts[i].all()).results || []); } catch (e) {
      if (!MISSING.test(String(e?.message))) throw e;
      results.push([]); unavailable.push(list[i][0]);
    }
  }
  return { results, unavailable };
}

/** Facts of every project (a Map is not needed: the rows come back in list order). */
export async function loadAdminOverview(db, { now = new Date(), projectNo = null } = {}) {
  await ensureMockupSchema(db);
  await ensureProductRequestSchema(db);
  await ensureOrderPricingSchema(db);
  await ensureOffline(db);
  const list = overviewStatements(now, projectNo);
  const { results, unavailable } = await runStatements(db, list);
  const [projectRows, showcaseRows, sheetRows, mockupRows, commentRows, orderRows, shipRows, requestRows] = results;
  const truncated = projectRows.length > MAX_ADMIN_PROJECTS;
  const page = projectRows.slice(0, MAX_ADMIN_PROJECTS);
  const byNo = new Map();
  for (const r of page) {
    byNo.set(r.project_no, {
      row: r,
      facts: {
        phase: r.phase || 'BRIEF', status: r.status || 'active', clientId: r.client_id === null || r.client_id === undefined ? null : Number(r.client_id),
        showcase: { published: false, itemCount: 0 }, sheet: null, mockups: { todo: 0, submitted: 0, returned: 0, approved: 0, picked: 0, void: 0 },
        order: false, priceAction: 0, pricePending: 0, orders: { open: 0, delivered: 0 },
        needsFacts: { requests: 0, comments: 0, toPrice: 0, questioned: 0, toShip: 0, trackingGap: 0 },
      },
    });
  }
  const each = (rows, fn) => { for (const r of rows) { const e = byNo.get(r.project_no); if (e) fn(e.facts, r); } };
  each(showcaseRows, (f, r) => { if (r.status === 'published') f.showcase = { published: true, itemCount: nn(r.n) }; });
  each(sheetRows, (f, r) => { f.sheet = { status: r.status, revision: nn(r.revision), lines: nn(r.lines) }; });
  each(mockupRows, (f, r) => { f.mockups[r.status] = nn(r.n); if (r.status === 'submitted') f.mockups.picked = nn(r.picked); });
  each(commentRows, (f, r) => { f.needsFacts.comments = nn(r.n); });
  each(orderRows, (f, r) => {
    const k = nn(r.n); const st = String(r.status || ''); const ps = String(r.price_state || '');
    f.order = true;
    if (st === 'delivered') f.orders.delivered += k; else f.orders.open += k;
    if (ps === 'offered') f.priceAction += k;
    if (ps === 'estimate' || ps === 'questioned') f.pricePending += k;
    if (st !== 'delivered') {
      if (ps === 'estimate') f.needsFacts.toPrice += k;
      if (ps === 'questioned') f.needsFacts.questioned += k;
    }
    if ((st === 'confirmed' || st === 'pending') && (ps === 'accepted' || ps === 'fixed')) f.needsFacts.toShip += k;
  });
  each(shipRows, (f, r) => { if (r.kind === 'ship') f.needsFacts.toShip += nn(r.n); else if (r.kind === 'track') f.needsFacts.trackingGap += nn(r.n); });
  each(requestRows, (f, r) => { f.needsFacts.requests = nn(r.n); });
  const projects = page.map((r) => {
    const e = byNo.get(r.project_no);
    return { row: r, facts: e.facts, view: r.offline ? offlineSteps(true) : adminProjectSteps(e.facts) };
  });
  return { projects, truncated, unavailable };
}

/** One row of the Projects list. No prices, no personal data beyond the client and project names. */
export function shapeListRow({ row, facts, view }) {
  return {
    ...(row.offline ? { offline: true } : {}),
    projectNo: row.project_no, title: row.title, clientId: facts.clientId, clientName: row.client_name || '', noClient: facts.clientId === null,
    phase: view.phase, stage: view.stage, steps: view.steps, waitingOn: view.waitingOn, badge: view.badge, needs: view.needs,
    nextText: view.nextText, closed: view.closed, progress: view.progress, neededBy: row.needed_by || null, deliveryCity: row.delivery_city || '',
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}
