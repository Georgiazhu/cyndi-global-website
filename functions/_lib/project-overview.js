import { reviewPreviews } from './review-staging.js';
// Read side of the Portal project pages: the facts of a company's projects, batched, run through projectSteps().
//
//   listClientProjects(db, { clientId, caps, companyName })           -> { projects[], tasks[], truncated }
//   getClientProject(db, { clientId, caps, companyName, projectNo })  -> { project, summary, activity }   (null: not this company's)
//
// The company is always the caller's (clientId comes from the membership row). Every query is scoped by client_id and runs ONCE for the
// whole list (no per-project query). Prices never appear in lists. Imported records in detail responses are filtered by capability.
import { ensureSelectionSchema } from './selection-schema.js';
import { listActivity } from './project-activity.js';
import { projectSteps, projectTasks } from './project-steps.js';
import { orderProgress, orderStage } from './order-progress.js';
import { gate2Summary } from './mockups.js';
import { ensureOffline } from './offline-schema.js';
import { artworkFor, offlineRecord, offlineSteps } from './offline-view.js';

export const MAX_PROJECTS = 200;
const PROJECT_NO_RE = /^PRJ-\d{2}-\d{3,}$/;
const projectSql = (detail = false) => `SELECT p.project_no, p.title, p.phase, p.status, p.created_by, p.created_at, p.updated_at,
    p.brief, p.delivery_city, p.needed_by, p.qty_estimate, o.project_no IS NOT NULL AS offline${detail ? ', o.record_json' : ''}
  FROM client_projects p LEFT JOIN offline_orders o ON o.project_no = p.project_no AND o.client_id = p.client_id
  WHERE p.client_id = ?1 AND COALESCE(p.status, '') <> 'test_archive'`;
// Activity lines whose text carries an amount ("$123.00 · 600 pcs") are dropped without price.view and order.view.
const PRICED_ACTIVITY = new Set(['order_created', 'order_priced']);

async function rows(db, sql, ...binds) {
  const res = await db.prepare(sql).bind(...binds).all();
  return res.results || [];
}

const rowsOf = (res) => (res && res.results) || [];
/**
 * The facts of the given projects (a Map project_no -> facts). The reads are independent, so they go out together: one db.batch for
 * the project tables, one for the orders tables (a database without orders only loses that second one), and one Gate 2 summary per
 * project at the order step, all in parallel. `only` (a project number) narrows every statement to that one project of the company.
 */
async function loadFacts(db, clientId, projectRows, only) {
  const facts = new Map();
  for (const r of projectRows) {
    facts.set(r.project_no, { phase: r.phase || 'BRIEF', status: r.status || 'active', showcase: { published: false, itemCount: 0 }, sheet: null, mockups: {}, order: false, orderStatus: {} });
  }
  const each = (list, fn) => { for (const r of list) { const f = facts.get(r.project_no); if (f) fn(f, r); } };
  // `only` adds ?2 and the same project filter to the company filter; the company filter is always there.
  const b = only ? [clientId, only] : [clientId];
  const p = (col) => (only ? ` AND ${col} = ?2` : '');
  const main = db.batch([
    db.prepare(`SELECT ps.project_no, (SELECT COUNT(*) FROM project_showcase_items i WHERE i.project_no = ps.project_no AND i.client_id = ps.client_id) AS n
      FROM project_showcases ps WHERE ps.client_id = ?1 AND ps.status = 'published'${p('ps.project_no')}`).bind(...b),
    db.prepare(`SELECT s.project_no, s.status, s.revision,
        (SELECT COUNT(*) FROM selection_sheet_lines l WHERE l.project_no = s.project_no) AS lines
      FROM selection_sheets s WHERE s.client_id = ?1${p('s.project_no')}`).bind(...b),
    db.prepare(`SELECT project_no, status, COUNT(*) AS n FROM mockups WHERE client_id = ?1${p('project_no')} GROUP BY project_no, status`).bind(...b),
    // submitted designs with a picked option (picked, not approved yet)
    db.prepare(`SELECT project_no, COUNT(*) AS n FROM mockups WHERE client_id = ?1 AND status = 'submitted' AND picked_option_id IS NOT NULL${p('project_no')} GROUP BY project_no`).bind(...b),
  ]);
  const orders = db.batch([
    db.prepare(`SELECT project_no, status, price_state, COUNT(*) AS n FROM orders WHERE client_id = ?1 AND project_no IS NOT NULL${p('project_no')} AND order_no LIKE 'ORD-%' GROUP BY project_no, status, price_state`).bind(...b),
    // Price facts of the live orders: an offer waits for the client admin (Action needed), an estimate or a question waits for Cyndi.
    db.prepare(`SELECT project_no, price_state, COUNT(*) AS n FROM orders WHERE client_id = ?1 AND project_no IS NOT NULL${p('project_no')} AND order_no LIKE 'ORD-%'
      AND LOWER(COALESCE(status, '')) <> 'cancelled' AND price_state IN ('estimate', 'offered', 'questioned') GROUP BY project_no, price_state`).bind(...b),
  ]).catch((e) => {
    if (!/no such table|no such column/i.test(String(e?.message))) throw e; // a database without orders: no project has an order
    return null;
  });
  // Gate 2 for projects at the order step, with the same predicate the server uses when an order is placed.
  const gate = Promise.all(projectRows.filter((r) => !r.offline && (r.phase === 'MOCKUP_APPROVED' || r.phase === 'ORDER_CONFIRMED'))
    .map(async (r) => { facts.get(r.project_no).gate2 = await gate2Summary(db, r.project_no); }));
  const [m, o] = await Promise.all([main, orders, gate]);
  each(rowsOf(m[0]), (f, r) => { f.showcase = { published: true, itemCount: Number(r.n) || 0 }; });
  each(rowsOf(m[1]), (f, r) => { f.sheet = { status: r.status, revision: Number(r.revision) || 0, lines: Number(r.lines) || 0 }; });
  each(rowsOf(m[2]), (f, r) => { f.mockups[r.status] = Number(r.n) || 0; });
  each(rowsOf(m[3]), (f, r) => { f.mockups.picked = Number(r.n) || 0; });
  if (o) {
    each(rowsOf(o[0]), (f, r) => { f.order = true; const k = orderStage(r.status, r.price_state).key; f.orderStatus[k] = (f.orderStatus[k] || 0) + (Number(r.n) || 0); });
    each(rowsOf(o[1]), (f, r) => {
      if (r.price_state === 'offered') f.priceAction = (f.priceAction || 0) + Number(r.n);
      else f.pricePending = (f.pricePending || 0) + Number(r.n);
    });
  }
  return facts;
}
function shapeProject(r, facts, caps, companyName) {
  const steps = r.offline ? offlineSteps() : projectSteps(facts, caps);
  const project = {
    projectNo: r.project_no, title: r.title, company: companyName || '', phase: steps.phase, stage: steps.stage,
    createdAt: r.created_at, updatedAt: r.updated_at, neededBy: r.needed_by || null,
    steps: steps.steps, waitingOn: steps.waitingOn, badge: steps.badge, nextAction: steps.nextAction, waitingText: steps.waitingText,
    progress: steps.progress, closed: steps.closed,
  };
  if (r.offline) return { ...project, offline: true };
  // Order progress ("Order confirmed · Shipped", several orders aggregated): status and counts only, no amounts, for every member with project access.
  const progress = orderProgress(facts.orderStatus);
  if (progress) project.orderProgress = progress;
  // Counts of mockups are part of the payload only with mockup.view; the stepper state itself carries only the status.
  if (caps.has('mockup.view')) project.mockups = { submitted: facts.mockups.submitted || 0, withCyndi: (facts.mockups.todo || 0) + (facts.mockups.returned || 0), approved: facts.mockups.approved || 0, picked: facts.mockups.picked || 0 };
  return project;
}

async function ready(db) { await ensureSelectionSchema(db); await ensureOffline(db); }

export async function listClientProjects(db, { clientId, caps, companyName }) {
  await ready(db);
  const cid = Number(clientId);
  const projectRows = await rows(db, `${projectSql()} ORDER BY p.updated_at DESC, p.project_no DESC LIMIT ?2`, cid, MAX_PROJECTS + 1);
  const truncated = projectRows.length > MAX_PROJECTS;
  const page = projectRows.slice(0, MAX_PROJECTS);
  const online = page.filter((r) => !r.offline);
  const facts = online.length ? await loadFacts(db, cid, online) : new Map();
  const projects = page.map((r) => shapeProject(r, facts.get(r.project_no), caps, companyName));
  const tasks = projects.flatMap((p) => projectTasks(p));
  return { projects, tasks, truncated };
}

export async function getClientProject(db, { clientId, caps, companyName, projectNo }) {
  if (!PROJECT_NO_RE.test(String(projectNo || ''))) return null;
  await ready(db);
  const cid = Number(clientId);
  const r = (await rows(db, `${projectSql(true)} AND p.project_no = ?2`, cid, String(projectNo)))[0];
  if (!r) return null;
  const priced = caps.has('price.view') && caps.has('order.view');
  if (r.offline) {
    const project = shapeProject(r, null, caps, companyName);
    const record = offlineRecord(r.record_json, { caps, artwork: caps.has('mockup.view') ? await artworkFor(db, r.project_no, cid) : null });
    const summary = {
      products: new Set(record.lines.map((line) => line.sku || line.name)).size, lines: record.lines.length,
      ...(record.pieces != null ? { units: record.pieces } : {}), deliveryTarget: r.needed_by || null,
    };
    const activity = (await listActivity(db, [r.project_no], 8)).filter((a) => a.action === 'offline_import')
      .map((a) => ({ actor: 'Cyndi Global', action: a.action, detail: a.detail, at: a.at }));
    return { project, summary, activity, offlineRecord: record };
  }
  // Facts, the product count and the activity are independent: one round of parallel reads.
  const [factsMap, prodRow, acts] = await Promise.all([
    loadFacts(db, cid, [r], r.project_no),
    db.prepare('SELECT COUNT(DISTINCT product_id) AS n FROM selection_sheet_lines WHERE project_no = ?1').bind(r.project_no).first(),
    listActivity(db, [r.project_no], 8),
  ]);
  const facts = factsMap.get(r.project_no);
  const project = shapeProject(r, facts, caps, companyName);
  project.brief = String(r.brief || '').slice(0, 600);
  project.deliveryCity = String(r.delivery_city || '').slice(0, 120);
  const sheet = facts.sheet;
  const summary = { products: sheet && sheet.lines ? Number(prodRow && prodRow.n) || 0 : 0, lines: sheet ? sheet.lines : 0, deliveryTarget: r.needed_by || null, deliveryCity: project.deliveryCity };
  const activity = acts
    .filter((a) => priced || !PRICED_ACTIVITY.has(a.action))
    .map((a) => ({ actor: String(a.actor || '').startsWith('admin') ? 'Cyndi Global' : a.actor, action: a.action, detail: a.detail, at: a.at }));
  const previews = r.phase === 'SHOWCASE' && sheet?.status === 'draft' ? await reviewPreviews(db, r.project_no, cid, { caps }) : [];
  return { project, summary, activity, ...(previews.length ? { reviewPreviews: previews } : {}) };
}
