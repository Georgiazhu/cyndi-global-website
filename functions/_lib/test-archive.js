// Archive explicit test IDs only. Projects remain in place to preserve immutable
// selections, designs and audit history. No catalog or membership changes.
import { guardStmt, isBatchGuardError, rdxBind } from './batch-guard.js';
import { auditStatement } from './audit.js';

export class ArchiveError extends Error {
  constructor(message, status = 409) { super(message); this.status = status; }
}
const reject = (message, status) => { throw new ArchiveError(message, status); };
const projectPattern = /^PRJ-\d{2}-\d{3,14}$/;
const orderPattern = /^(?:ORD-[A-Z0-9][A-Z0-9-]{2,47}|SHOWCASE-\d{8}-\d{3,10})$/;
const archivePattern = /^[a-f0-9]{32}$/;
const meta = `CREATE TABLE IF NOT EXISTS test_archives (
  id TEXT NOT NULL PRIMARY KEY, client_id INTEGER NOT NULL, retained_project TEXT NOT NULL,
  manifest TEXT NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL,
  restored_at TEXT, restored_by TEXT, UNIQUE(client_id, retained_project, manifest)
)`;
const counts = m => ({ projects: m.projects.length, orders: m.orders.length, stock: m.stock.length });
const outcome = (id, m) => ({ ok: true, id, ...counts(m) });
function ids(input, pattern) {
  if (!Array.isArray(input) || input.length > 250 || new Set(input).size !== input.length ||
      input.some(v => typeof v !== 'string' || !pattern.test(v))) reject('Provide unique, valid test IDs.', 400);
  return [...input].sort();
}
function manifest(body, clientId) {
  const projects = ids(body.projects, projectPattern);
  const orders = ids(body.orders, orderPattern);
  if (!projects.length || projects.includes(body.projectNo)) reject('Specify old projects and a separate project to keep.', 400);
  if (!Array.isArray(body.stock)) reject('Review the stock list.', 400);
  ids(body.stock.map(x => x?.sku), /^[A-Za-z0-9_-]{1,128}$/);
  const stock = body.stock.map(({ sku, available, reserved, incoming, damaged }) => {
    if (!Number.isSafeInteger(available) || available < 0 || reserved !== 0 || incoming !== 0 || damaged !== 0)
      reject('Only available test stock with no reservations, incoming or damaged units can be archived.');
    return { sku, available, reserved, incoming, damaged };
  }).sort((a, b) => a.sku < b.sku ? -1 : 1);
  const shipments=ids(body.shipments||[], /^\d{1,16}$/);
  return { clientId, clientCode: body.clientCode, projectNo: body.projectNo, projects, orders, stock, shipments };
}

async function retained(db, projectNo) {
  if (typeof projectNo !== 'string' || !projectPattern.test(projectNo)) reject('Select the project to keep.', 400);
  const row = await db.prepare(`SELECT p.client_id, c.code FROM client_projects p JOIN clients c ON c.id=p.client_id
    WHERE p.project_no=?1 AND p.status<>'test_archive' AND c.status='active'`).bind(projectNo).first();
  if (!row) reject('Could not verify the retained project.', 404);
  await db.prepare(meta).run();
  return row;
}
export async function listTestArchives(db, projectNo) {
  const p = await retained(db, projectNo);
  const data = await db.prepare(`SELECT id, created_at, restored_at, manifest FROM test_archives
    WHERE client_id=?1 AND retained_project=?2 ORDER BY created_at DESC`).bind(p.client_id, projectNo).all();
  return { archives: data.results.map(a => ({
    id: a.id, createdAt: a.created_at, ...counts(JSON.parse(a.manifest)), restored: !!a.restored_at,
  })) };
}

// ?1 is a server-normalized manifest. No submitted value becomes SQL.
const cid = "json_extract(?1,'$.clientId')";
const keep = "json_extract(?1,'$.projectNo')";
const projects = "(SELECT value FROM json_each(?1,'$.projects'))";
const orders = "(SELECT value FROM json_each(?1,'$.orders'))";
const skus = "(SELECT json_extract(value,'$.sku') FROM json_each(?1,'$.stock'))";
const activeCompany = `EXISTS (SELECT 1 FROM clients c JOIN client_projects p ON p.client_id=c.id
    WHERE c.id=${cid} AND c.code=json_extract(?1,'$.clientCode') AND c.status='active'
    AND p.project_no=${keep} AND p.status<>'test_archive' AND p.project_no NOT IN ${projects})`;
const common = [
  [activeCompany, 'The retained project or company has changed.'],
  [`NOT EXISTS (SELECT 1 FROM offline_orders WHERE project_no IN ${projects} OR order_no IN ${orders})`, 'A selected record belongs to a live imported order.'],
  [`NOT EXISTS (SELECT 1 FROM redemption_portals WHERE client_id=${cid})
    AND NOT EXISTS (SELECT 1 FROM orders WHERE client_id=${cid} AND (order_no LIKE 'RDM-%' OR order_channel IN ('M3','M4','M5')))
    AND NOT EXISTS (SELECT 1 FROM redemption_claims WHERE client_id=${cid} OR order_no IN ${orders})
    AND NOT EXISTS (SELECT 1 FROM redemption_invites WHERE client_id=${cid} OR order_id IN ${orders})`, 'This company has live campaigns or requisition history. Review those separately.'],
  [`NOT EXISTS (SELECT 1 FROM stock_receipts WHERE order_no IN ${orders} OR project_no IN ${projects})
    AND NOT EXISTS (SELECT 1 FROM stock_receipt_lines WHERE order_no IN ${orders} OR sku IN ${skus})`, 'Physical stock receipt history is protected.'],
  [`NOT EXISTS (SELECT 1 FROM order_price_offers WHERE order_no IN ${orders})`, 'A recorded price offer is linked to an order.'],
  [`NOT EXISTS (SELECT 1 FROM email_outbox WHERE status IN ('queued','sending') AND
    (client_id=${cid} OR ref IN ${orders}))`, 'Wait for pending mail to finish.'],
];
const shipmentChecks = [
  [`(SELECT COUNT(*) FROM shipments WHERE order_no IN ${orders})=json_array_length(?1,'$.shipments')
    AND NOT EXISTS(SELECT 1 FROM shipments WHERE order_no IN ${orders} AND CAST(id AS TEXT) NOT IN (SELECT value FROM json_each(?1,'$.shipments')))
    AND NOT EXISTS(SELECT 1 FROM stock_receipts r JOIN shipments s ON s.id=r.shipment_id WHERE s.order_no IN ${orders})`, 'Review the linked shipments again.'],
 ];
const ownershipChecks = [
  [`NOT EXISTS (SELECT 1 FROM client_projects p WHERE p.project_no IN ${projects}
       AND NOT EXISTS (SELECT 1 FROM customers c WHERE c.id=p.user_id AND c.client_id=${cid}))
    AND NOT EXISTS (SELECT 1 FROM selection_sheets WHERE project_no IN ${projects} AND client_id IS NOT ${cid})
    AND NOT EXISTS (SELECT 1 FROM project_showcases WHERE project_no IN ${projects} AND client_id IS NOT ${cid})
    AND NOT EXISTS (SELECT 1 FROM project_showcase_items WHERE project_no IN ${projects} AND client_id IS NOT ${cid})
    AND NOT EXISTS (SELECT 1 FROM project_assets WHERE project_no IN ${projects} AND client_id IS NOT ${cid})
    AND NOT EXISTS (SELECT 1 FROM project_product_requests WHERE project_no IN ${projects} AND client_id IS NOT ${cid})
    AND NOT EXISTS (SELECT 1 FROM mockups WHERE project_no IN ${projects} AND client_id IS NOT ${cid})`, 'Project or attachment ownership needs review.'],
];
const checks = [
  ...common, ...shipmentChecks, ...ownershipChecks,
  [`(SELECT COUNT(*) FROM client_projects p WHERE p.project_no IN ${projects} AND p.client_id=${cid}
    AND p.status<>'test_archive')=json_array_length(?1,'$.projects')`, 'Review the project IDs. Some are missing, archived or outside this company.'],
  [`NOT EXISTS (SELECT 1 FROM orders WHERE project_no IN ${projects} AND order_no NOT IN ${orders})`, 'An old project has an order outside the selected list.'],
  [`(SELECT COUNT(*) FROM orders o WHERE o.order_no IN ${orders} AND o.client_id=${cid}
    AND ((o.order_no LIKE 'ORD-%' AND o.project_no IN ${projects})
      OR (o.order_no LIKE 'SHOWCASE-%' AND COALESCE(o.project_no,'')=''))
    AND o.order_channel='M1' AND o.source_type='INTERNAL_TEAM' AND o.approval_status='NOT_REQUIRED'
    AND o.price_state='fixed' AND COALESCE(o.portal_id,'')='' AND COALESCE(o.invite_id,'')=''
    AND lower(o.status) IN ('confirmed','processing','pending','cancelled')
    AND EXISTS (SELECT 1 FROM customers c WHERE c.id=o.customer_id AND c.client_id=${cid})
    )=json_array_length(?1,'$.orders')`, 'Some orders are missing or outside the selected company, projects or test states.'],
  [`(SELECT COUNT(*) FROM inventory i JOIN showcase_products p ON p.id=i.product_id
    JOIN json_each(?1,'$.stock') s ON i.sku=json_extract(s.value,'$.sku')
    WHERE p.client_id=${cid} AND i.available=json_extract(s.value,'$.available')
    AND i.reserved=0 AND i.incoming=0 AND i.damaged=0)=json_array_length(?1,'$.stock')`, 'Stock changed or a SKU does not belong to this company.'],
  [`NOT EXISTS (SELECT 1 FROM order_stock_lines WHERE (order_no IN ${orders} OR sku IN ${skus})
    AND (order_no NOT IN ${orders} OR sku NOT IN ${skus} OR state<>'released'))`, 'Stock has reservations, shipments or an order outside the selection.'],
  [`NOT EXISTS (SELECT 1 FROM inventory_movements WHERE (sku IN ${skus} OR ref_order_no IN ${orders})
    AND (sku NOT IN ${skus} OR (COALESCE(ref_order_no,'')<>'' AND ref_order_no NOT IN ${orders})
      OR receipt_id IS NOT NULL OR type IN ('ship','receive')))`, 'Stock movement references a different order or a physical receipt or shipment.'],
];

// Use a single preflight to identify a specific mismatch. Every condition is
// repeated inside the D1 write batch so that a concurrent change rolls it back.
async function validate(db, conditions, args) {
  const sql = conditions.map(([cond], i) => `WHEN NOT COALESCE((${cond}),0) THEN ${i}`).join('\n');
  const result = await rdxBind(db, 'SELECT CASE ' + sql + ' ELSE -1 END AS reason', args).first();
  if (result.reason !== -1) reject(conditions[result.reason][1]);
  return guardStmt(db, conditions.map(([cond]) => '(' + cond + ')').join(' AND '), args);
}

// The order also specifies dependency order for restoration. Remove children first.
const sources = {
  client_projects: `project_no IN ${projects}`,
  orders: `order_no IN ${orders}`,
  shipments: `order_no IN ${orders}`,
  shipment_events: `shipment_id IN (SELECT id FROM shipments WHERE order_no IN ${orders})`,
  shipment_photos: `shipment_id IN (SELECT id FROM shipments WHERE order_no IN ${orders})`,
  inventory: `sku IN ${skus}`,
  order_stock_lines: `order_no IN ${orders} AND sku IN ${skus}`,
  inventory_movements: `sku IN ${skus}`,
};
async function layout(db, creating) {
  const names = Object.keys(sources);
  if (creating) await db.batch(names.map(t => db.prepare(
    `CREATE TABLE IF NOT EXISTS test_backup_${t} AS SELECT '' AS archive_id,* FROM ${t} WHERE 0`)));
  const schema = await db.batch(names.flatMap(t => [db.prepare('PRAGMA table_info(' + t + ')'), db.prepare('PRAGMA table_info(test_backup_' + t + ')')]));
  return names.map((table, i) => {
    const columns = schema[2*i].results.map(x => x.name);
    const backupColumns = schema[2*i+1].results.map(x => x.name).slice(1);
    if (!columns.length || !columns.every(c => /^\w+$/.test(c)) || columns.join() !== backupColumns.join()) {
      reject('Backup schema changed. Review ' + table + ' before continuing.');
    }
    return { table, backup: 'test_backup_' + table, cols: columns.map(c => '"' + c + '"').join(','), where: sources[table] };
  });
}

// Compare each source row to its copy in SQL (never round-trip sensitive rows
// through Workers). Equal cardinality plus EXCEPT is sufficient for keyed tables.
function sameRows(db, { table, cols, where, backup }, args) {
  return guardStmt(db, `(SELECT COUNT(*) FROM ${table} WHERE ${where}) =
    (SELECT COUNT(*) FROM ${backup} WHERE archive_id=?2)
    AND NOT EXISTS (SELECT ${cols} FROM ${table} WHERE ${where}
      EXCEPT SELECT ${cols} FROM ${backup} WHERE archive_id=?2)`, args);
}
function audit(db, user, id, m, ts, action) {
  return auditStatement(db, { at: ts, actorKind: 'cyndi_admin', actorId: user, clientId: m.clientId,
    entity: 'test_archive', entityId: id, action: 'test.' + action, after: { retained: m.projectNo, ...counts(m) } });
}
async function commit(db, statements) {
  try { await db.batch(statements); }
  catch (e) {
    if (isBatchGuardError(e)) reject('Records changed during verification. The whole operation was rolled back.');
    throw e;
  }
}

async function archive(db, m, user, ts) {
  const raw = JSON.stringify(m);
  const existing = await db.prepare(`SELECT id, restored_at FROM test_archives
    WHERE client_id=?1 AND retained_project=?2 AND manifest=?3`).bind(m.clientId, m.projectNo, raw).first();
  if (existing?.restored_at) reject('This archive was already restored. Check its history.');
  if (existing) return outcome(existing.id, m);
  const id = crypto.randomUUID().replace(/-/g, '');
  const args = [raw, id];
  const check = await validate(db, checks, args);
  const tables = await layout(db, true);
  const statements = [
    check,
    db.prepare(`INSERT INTO test_archives (id,client_id,retained_project,manifest,created_by,created_at)
      VALUES (?1,?2,?3,?4,?5,?6)`).bind(id, m.clientId, m.projectNo, raw, user, ts),
  ];
  for (const t of tables) {
    statements.push(db.prepare(`INSERT INTO ${t.backup} (archive_id,${t.cols})
      SELECT ?2,${t.cols} FROM ${t.table} WHERE ${t.where}`).bind(...args), sameRows(db, t, args));
  }
  for (const t of tables.slice(1).reverse()) {
    statements.push(db.prepare(`DELETE FROM ${t.table} WHERE ${t.where}`).bind(raw),
      guardStmt(db, `NOT EXISTS (SELECT 1 FROM ${t.table} WHERE ${t.where})`, args));
  }
  statements.push(db.prepare(`UPDATE client_projects SET status='test_archive',phase='CANCELLED'
    WHERE client_id=${cid} AND project_no IN ${projects}`).bind(raw),
    guardStmt(db, `(SELECT COUNT(*) FROM client_projects WHERE project_no IN ${projects} AND client_id=${cid}
      AND status='test_archive' AND phase='CANCELLED')=json_array_length(?1,'$.projects')`, args),
    audit(db, user, id, m, ts, 'archive'));
  await commit(db, statements);
  return outcome(id, m);
}

async function restore(db, body, p, user, ts) {
  const id = body.id;
  if (typeof id !== 'string' || !archivePattern.test(id)) reject('Choose an archive.', 400);
  const saved = await db.prepare(`SELECT manifest, restored_at FROM test_archives
    WHERE id=?1 AND client_id=?2 AND retained_project=?3`).bind(id, p.client_id, body.projectNo).first();
  if (!saved) reject('Archive not found.', 404);
  const m = manifest(JSON.parse(saved.manifest), p.client_id);
  if (JSON.stringify(m) !== saved.manifest || m.clientCode !== body.clientCode || m.projectNo !== body.projectNo)
    reject('The saved company or project does not match.');
  if (saved.restored_at) return outcome(id, m);
  const args = [saved.manifest, id];
  const tables = await layout(db, false);
  const unchanged = tables[0].cols.split(',').filter(s => !['"status"','"phase"'].includes(s)).join(',');
  const conditions = [
    ...common, ...ownershipChecks,
    [`NOT EXISTS (SELECT 1 FROM shipments WHERE order_no IN ${orders} OR id IN (SELECT id FROM test_backup_shipments WHERE archive_id=?2))`,'An archived shipment number is in use.'],
    [`EXISTS (SELECT 1 FROM test_archives WHERE id=?2 AND manifest=?1 AND restored_at IS NULL)`, 'This archive was already restored.'],
    [`(SELECT COUNT(*) FROM test_backup_client_projects WHERE archive_id=?2 AND project_no IN ${projects} AND client_id=${cid})=json_array_length(?1,'$.projects')
      AND NOT EXISTS (SELECT ${unchanged} FROM test_backup_client_projects WHERE archive_id=?2 EXCEPT
        SELECT ${unchanged} FROM client_projects WHERE status='test_archive' AND phase='CANCELLED' AND project_no IN ${projects})`,
      'An archived project has changed.'],
    [`(SELECT COUNT(*) FROM test_backup_orders b WHERE b.archive_id=?2 AND b.client_id=${cid} AND b.order_no IN ${orders}
      AND EXISTS (SELECT 1 FROM customers c WHERE c.id=b.customer_id AND c.client_id=${cid}))=json_array_length(?1,'$.orders')
      AND NOT EXISTS (SELECT 1 FROM orders WHERE order_no IN ${orders} OR project_no IN ${projects})`, 'An order conflicts with current data.'],
    [`(SELECT COUNT(*) FROM test_backup_inventory b JOIN showcase_products p ON p.id=b.product_id
      WHERE b.archive_id=?2 AND p.client_id=${cid} AND b.sku IN ${skus})=json_array_length(?1,'$.stock')
      AND NOT EXISTS (SELECT 1 FROM inventory i JOIN test_backup_inventory b ON b.archive_id=?2 AND
        (i.sku=b.sku OR (i.product_id=b.product_id AND i.color_id=b.color_id AND i.size=b.size)))
      AND NOT EXISTS (SELECT 1 FROM inventory_movements WHERE sku IN ${skus} OR ref_order_no IN ${orders})
      AND NOT EXISTS (SELECT 1 FROM order_stock_lines WHERE sku IN ${skus} OR order_no IN ${orders})`,
      'A product moved, a SKU is already in use, or there are new movements.'],
  ];
  const statements = [await validate(db, conditions, args)];
  for (const t of tables.slice(1)) {
    statements.push(db.prepare(`INSERT INTO ${t.table} (${t.cols}) SELECT ${t.cols} FROM ${t.backup} WHERE archive_id=?1`).bind(id));
  }
  statements.push(db.prepare(`UPDATE client_projects AS p SET (status,phase) =
    (SELECT b.status,b.phase FROM test_backup_client_projects b WHERE b.archive_id=?2 AND b.project_no=p.project_no)
    WHERE p.client_id=${cid} AND p.project_no IN ${projects} AND p.status='test_archive'`).bind(...args));
  for (const t of tables) statements.push(sameRows(db, t, args));
  statements.push(db.prepare('UPDATE test_archives SET restored_at=?2, restored_by=?3 WHERE id=?1 AND restored_at IS NULL').bind(id, ts, user),
    audit(db, user, id, m, ts, 'restore'));
  await commit(db, statements);
  return outcome(id, m);
}

export async function changeTestArchive(db, body, username) {
  if (!['archive','restore'].includes(body.action)) reject('Choose archive or restore.', 400);
  const p = await retained(db, body.projectNo);
  if (!body.clientCode || body.clientCode !== p.code) reject('Type the exact company code.', 400);
  const ts = new Date().toISOString();
  return body.action === 'archive'
    ? archive(db, manifest(body, p.client_id), username, ts)
    : restore(db, body, p, username, ts);
}
