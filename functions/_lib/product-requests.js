// "Ask Cyndi to add to a project": a client who may edit selections asks, from the Catalog, for a product outside a project's
// Showcase list to be added to it. The request waits in `project_product_requests` until Cyndi adds the product to that project's
// Showcase list or dismisses the request. No e-mail is sent (D31).
//
// Rules (the endpoint has already checked the capability; the company comes from the membership row, never from the request):
//  - the project belongs to the company and is open (any phase before ORDER_CONFIRMED, not CANCELLED);
//  - the product is in the company's catalogue and not hidden (a hidden product looks like an unknown one);
//  - one pending request per project and product (a unique index decides a race); a product that is already on the project's list is
//    refused (ALREADY_IN_SHOWCASE);
//  - the note is plain text, at most 300 characters.
// Errors are SelectionError values, so selectionErrorResponse() maps them.
// The migration 0024 file mirrors PRODUCT_REQUESTS_DDL; this module creates the same objects on first use (never DROP, never UPDATE of business rows).
import { RAW_DB } from './db-timing.js';
import { runOnce } from './ready-once.js';
import { ddlObjectNames, schemaPresent } from './schema-probe.js';
import { logActivity } from './project-activity.js';
import { loadClientProductsById } from './client-scope.js';
import { PROJECT_NO_RE, SelectionError, addShowcaseItem } from './selection.js';
import { tooLongMessage } from './text-limits.js';
export const REQUEST_NOTE_MAX = 300;
export const REQUEST_STATUSES = Object.freeze(['pending', 'added', 'dismissed']);
export const REQUEST_ERRORS = Object.freeze({ ALREADY_REQUESTED: 409, ALREADY_IN_SHOWCASE: 409, REQUEST_NOT_PENDING: 409 });
// Phases in which a project can still receive a request (before ORDER_CONFIRMED, never CANCELLED).
export const OPEN_REQUEST_PHASES = Object.freeze(['BRIEF', 'SHOWCASE', 'SELECTION_CONFIRMED', 'MOCKUP_APPROVED']);
export const PRODUCT_REQUESTS_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS project_product_requests (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_no   TEXT NOT NULL REFERENCES client_projects(project_no),
    client_id    INTEGER NOT NULL REFERENCES clients(id),
    product_id   TEXT NOT NULL,
    product_name TEXT NOT NULL DEFAULT '',
    requested_by INTEGER REFERENCES customers(id),
    requester    TEXT NOT NULL DEFAULT '',
    note         TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
    status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','added','dismissed')),
    created_at   TEXT NOT NULL,
    resolved_at  TEXT,
    resolved_by  TEXT
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS ux_product_requests_pending ON project_product_requests(project_no, product_id) WHERE status = \'pending\'',
  'CREATE INDEX IF NOT EXISTS idx_product_requests_client ON project_product_requests(client_id, status, id)',
]);
const done = new WeakSet();
const KEY = {};
export async function ensureProductRequestSchema(db) {
  return runOnce(done, (db && db[RAW_DB]) || db || KEY, async () => {
    if (await schemaPresent(db, { objects: ddlObjectNames(PRODUCT_REQUESTS_DDL) })) return;
    for (const sql of PRODUCT_REQUESTS_DDL) await db.prepare(sql).run();
  });
}
const fail = (code, message, details) => new SelectionError(code, message, { status: REQUEST_ERRORS[code], details });
const invalid = (field, reason, message) => new SelectionError('INVALID_INPUT', message || `Invalid ${field}`, { details: { field, reason } });
const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
export function cleanNote(v) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw invalid('note', 'type');
  const s = v.replace(CTRL, '').trim();
  if (s.length > REQUEST_NOTE_MAX) throw invalid('note', 'too_long', tooLongMessage('Note', REQUEST_NOTE_MAX, s.length));
  return s;
}
const asDto = (r) => ({
  id: Number(r.id), projectNo: r.project_no, productId: r.product_id, productName: r.product_name || '', requester: r.requester || '',
  note: r.note || '', status: r.status, createdAt: r.created_at, resolvedAt: r.resolved_at || null, resolvedBy: r.resolved_by || null,
});
const openMarks = () => OPEN_REQUEST_PHASES.map((p) => `'${p}'`).join(', ');
// Re-check the parent on reads and at write time. Requests outlive the active project.
const LIVE_REQUEST = `EXISTS (SELECT 1 FROM client_projects pr WHERE pr.project_no = r.project_no
  AND pr.client_id = r.client_id AND pr.status <> 'test_archive')`;
/**
 * What the Catalog needs: the company's open projects and the pending requests. { projects:[{projectNo,title,phase}], requests:[{id,projectNo,productId,createdAt}] }.
 * Newest project first, at most 100. Requests of the whole company (a colleague's pending request counts: it stops a duplicate).
 */
export async function listRequestable(db, { clientId }) {
  await ensureProductRequestSchema(db);
  const cid = Number(clientId);
  if (!Number.isInteger(cid) || cid < 1) throw invalid('clientId', 'required');
  const projects = await db.prepare(`SELECT project_no, title, phase FROM client_projects WHERE status <> 'test_archive' AND client_id = ?1 AND phase IN (${openMarks()})
    ORDER BY updated_at DESC, project_no DESC LIMIT 100`).bind(cid).all();
  const requests = await db.prepare(`SELECT id, project_no, product_id, created_at FROM project_product_requests r
    WHERE ${LIVE_REQUEST} AND client_id = ?1 AND status = 'pending' ORDER BY id DESC LIMIT 500`).bind(cid).all();
  return {
    projects: (projects.results || []).map((r) => ({ projectNo: r.project_no, title: r.title || r.project_no, phase: r.phase })),
    requests: (requests.results || []).map((r) => ({ id: Number(r.id), projectNo: r.project_no, productId: r.product_id, createdAt: r.created_at })),
  };
}
/** Create one pending request. args: { clientId, customerId, requester, projectNo, productId, note? }. Returns { request }. */
export async function createProductRequest(db, args) {
  await ensureProductRequestSchema(db);
  const clientId = Number(args?.clientId);
  if (!Number.isInteger(clientId) || clientId < 1) throw invalid('clientId', 'required');
  const projectNo = args?.projectNo;
  if (typeof projectNo !== 'string' || !PROJECT_NO_RE.test(projectNo)) throw invalid('projectNo', 'format');
  const productId = args?.productId;
  if (typeof productId !== 'string' || !productId || productId.length > 80) throw invalid('productId', 'required');
  const note = cleanNote(args?.note);
  const project = await db.prepare("SELECT project_no, phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND client_id = ?2").bind(projectNo, clientId).first();
  if (!project) throw new SelectionError('NOT_FOUND', 'Project not found');
  if (!OPEN_REQUEST_PHASES.includes(project.phase)) throw new SelectionError('PROJECT_CLOSED', 'The project is closed');
  const found = await loadClientProductsById(db, clientId, [productId], 'id, name');
  const product = found.get(productId);
  if (!product) throw new SelectionError('UNKNOWN_PRODUCT', 'Product is not in your catalogue', { details: { productIds: [productId] } });
  const listed = await db.prepare('SELECT 1 AS x FROM project_showcase_items WHERE project_no = ?1 AND client_id = ?2 AND product_id = ?3').bind(projectNo, clientId, productId).first();
  if (listed) throw fail('ALREADY_IN_SHOWCASE', 'This product is already in the project\'s Showcase');
  const now = args?.now || new Date().toISOString();
  const requester = String(args?.requester || 'Client').replace(CTRL, '').trim().slice(0, 120) || 'Client';
  const customerId = Number(args?.customerId);
  let id;
  try {
    // The unique index (one pending request per project and product) decides a race; the check below only picks the clear error.
    const res = await db.prepare(`INSERT INTO project_product_requests (project_no, client_id, product_id, product_name, requested_by, requester, note, status, created_at)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', ?8
      WHERE EXISTS (SELECT 1 FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND client_id = ?2 AND phase IN (${openMarks()}))
        AND NOT EXISTS (SELECT 1 FROM project_product_requests WHERE project_no = ?1 AND product_id = ?3 AND status = 'pending')`)
      .bind(projectNo, clientId, productId, String(product.name || '').slice(0, 200), Number.isInteger(customerId) ? customerId : null, requester, note, now).run();
    if (!res?.meta?.changes) throw fail('ALREADY_REQUESTED', 'This product has already been requested for this project');
    id = Number(res.meta.last_row_id) || null;
  } catch (e) {
    if (e instanceof SelectionError) throw e;
    if (/UNIQUE constraint failed/i.test(String(e?.message || '') + String(e?.cause?.message || ''))) throw fail('ALREADY_REQUESTED', 'This product has already been requested for this project');
    throw e;
  }
  await logActivity(db, projectNo, requester, 'product_requested', `Asked Cyndi to add ${product.name || productId} to the Showcase`, 'client');
  return { request: { id, projectNo, productId, productName: product.name || '', note, status: 'pending', createdAt: now } };
}
/** Cyndi's list for one project: pending requests first (oldest first), then the last 20 handled ones. */
export async function adminListProjectRequests(db, { projectNo }) {
  await ensureProductRequestSchema(db);
  if (typeof projectNo !== 'string' || !PROJECT_NO_RE.test(projectNo)) throw invalid('projectNo', 'format');
  const pending = await db.prepare(`SELECT * FROM project_product_requests r WHERE ${LIVE_REQUEST} AND project_no = ?1 AND status = 'pending' ORDER BY id ASC LIMIT 100`).bind(projectNo).all();
  const handled = await db.prepare(`SELECT * FROM project_product_requests r WHERE ${LIVE_REQUEST} AND project_no = ?1 AND status <> 'pending' ORDER BY id DESC LIMIT 20`).bind(projectNo).all();
  return { requests: (pending.results || []).map(asDto), handled: (handled.results || []).map(asDto) };
}
/** Pending requests across the companies: the total and per project (for the badge and the project list). */
export async function adminRequestCounts(db) {
  await ensureProductRequestSchema(db);
  const res = await db.prepare(`SELECT project_no, COUNT(*) AS n FROM project_product_requests r WHERE ${LIVE_REQUEST} AND status = 'pending' GROUP BY project_no ORDER BY project_no`).all();
  const projects = (res.results || []).map((r) => ({ projectNo: r.project_no, count: Number(r.n) }));
  return { total: projects.reduce((n, p) => n + p.count, 0), projects };
}
export const ADMIN_REQUEST_LIMIT_MAX = 100;
const intIn = (v, name, min, max, dflt) => {
  if (v === undefined || v === null || v === '') return dflt;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw invalid(name, 'range');
  return n;
};
/**
 * Pending requests of all clients, newest first, for Cyndi's overview.
 * opts: { clientId?, projectNo?, status? ('pending' only), limit? (1..100, default 20), offset? }.
 * Returns { total, requests:[{ id, projectNo, projectTitle, clientId, clientName, productId, productName, sku, requester, note, status, createdAt }],
 * clients:[{ id, name }] (clients with a pending request, for the filter), hasMore }. total counts the filtered rows.
 */
export async function adminListPendingRequests(db, opts = {}) {
  await ensureProductRequestSchema(db);
  const status = opts.status === undefined || opts.status === null || opts.status === '' ? 'pending' : opts.status;
  if (status !== 'pending') throw invalid('status', 'value');
  const limit = intIn(opts.limit, 'limit', 1, ADMIN_REQUEST_LIMIT_MAX, 20);
  const offset = intIn(opts.offset, 'offset', 0, 100000, 0);
  const where = ["r.status = 'pending'", LIVE_REQUEST];
  const args = [];
  if (opts.clientId !== undefined && opts.clientId !== null && opts.clientId !== '') {
    const cid = Number(opts.clientId);
    if (!Number.isInteger(cid) || cid < 1) throw invalid('client', 'range');
    args.push(cid); where.push(`r.client_id = ?${args.length}`);
  }
  if (opts.projectNo !== undefined && opts.projectNo !== null && opts.projectNo !== '') {
    if (typeof opts.projectNo !== 'string' || !PROJECT_NO_RE.test(opts.projectNo)) throw invalid('project', 'format');
    args.push(opts.projectNo); where.push(`r.project_no = ?${args.length}`);
  }
  const cond = where.join(' AND ');
  const total = await db.prepare(`SELECT COUNT(*) AS n FROM project_product_requests r WHERE ${cond}`).bind(...args).first();
  const rows = await db.prepare(`SELECT r.id, r.project_no, r.client_id, r.product_id, r.product_name, r.requester, r.note, r.status, r.created_at,
      p.title AS project_title, c.name AS client_name, sp.sku AS sku
    FROM project_product_requests r
    LEFT JOIN client_projects p ON p.project_no = r.project_no
    LEFT JOIN clients c ON c.id = r.client_id
    LEFT JOIN showcase_products sp ON sp.id = r.product_id AND sp.client_id = r.client_id
    WHERE ${cond} ORDER BY r.id DESC LIMIT ?${args.length + 1} OFFSET ?${args.length + 2}`).bind(...args, limit, offset).all();
  const cl = await db.prepare(`SELECT r.client_id AS id, c.name AS name FROM project_product_requests r LEFT JOIN clients c ON c.id = r.client_id
    WHERE r.status = 'pending' AND ${LIVE_REQUEST} GROUP BY r.client_id ORDER BY c.name`).all();
  const requests = (rows.results || []).map((r) => ({
    id: Number(r.id), projectNo: r.project_no, projectTitle: r.project_title || r.project_no, clientId: Number(r.client_id), clientName: r.client_name || '',
    productId: r.product_id, productName: r.product_name || '', sku: r.sku || r.product_id, requester: r.requester || '', note: r.note || '',
    status: r.status, createdAt: r.created_at,
  }));
  const n = Number(total?.n) || 0;
  return { total: n, requests, clients: (cl.results || []).map((r) => ({ id: Number(r.id), name: r.name || '' })), hasMore: offset + requests.length < n };
}
/**
 * Cyndi's decision on one pending request of a project. action 'add': the product goes onto the project's Showcase list (draft or published,
 * the same function as the Showcase tab) and the request is marked added; 'dismiss': the request is marked dismissed. A request that is not
 * pending is REQUEST_NOT_PENDING (409), one of another project NOT_FOUND. Nothing is changed when adding to the list fails.
 */
export async function adminResolveRequest(db, { projectNo, id, action, admin, now }) {
  await ensureProductRequestSchema(db);
  if (typeof projectNo !== 'string' || !PROJECT_NO_RE.test(projectNo)) throw invalid('projectNo', 'format');
  if (!Number.isInteger(id) || id < 1) throw invalid('id', 'range');
  if (action !== 'add' && action !== 'dismiss') throw invalid('action', 'value');
  const row = await db.prepare(`SELECT * FROM project_product_requests r WHERE id = ?1 AND project_no = ?2 AND ${LIVE_REQUEST}`).bind(id, projectNo).first();
  if (!row) throw new SelectionError('NOT_FOUND', 'Request not found');
  if (row.status !== 'pending') throw fail('REQUEST_NOT_PENDING', 'This request has already been handled');
  const at = now || new Date().toISOString();
  const by = String(admin || 'Cyndi Global').slice(0, 120);
  let added = false;
  if (action === 'add') {
    const out = await addShowcaseItem(db, { projectNo, actor: { kind: 'cyndi_admin', id: by }, productId: row.product_id, now: at });
    added = out.added;
  }
  const status = action === 'add' ? 'added' : 'dismissed';
  const res = await db.prepare(`UPDATE project_product_requests AS r SET status = ?1, resolved_at = ?2, resolved_by = ?3 WHERE ${LIVE_REQUEST} AND id = ?4 AND project_no = ?5 AND status = 'pending'`)
    .bind(status, at, by, id, projectNo).run();
  if (!res?.meta?.changes) throw fail('REQUEST_NOT_PENDING', 'This request has already been handled');
  await logActivity(db, projectNo, 'Cyndi Global', action === 'add' ? 'product_request_added' : 'product_request_closed',
    action === 'add' ? `Added ${row.product_name || row.product_id} to the Showcase as requested` : `Closed the request for ${row.product_name || row.product_id}`, 'admin');
  return { status, added };
}
