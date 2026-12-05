// Purchase orders of one project, as the Portal's "Purchase order" step shows them (read only).
//
//   getProjectOrders(db, { clientId, caps, projectNo }) -> { project, access: { lines, money }, orders[], progress } | null (not this company's project)
//   orderProgress(statusCounts)                         -> see order-progress.js (pure; also used by the project list)
//
// Who sees what (the caller's capabilities decide, the server never trusts the page):
//   every member with project access (shortlist.view): order number, status, date, pieces, who placed it
//   order.view:                                          + lines (product, colour, size, quantity), delivery address, shipments with carrier tracking and photos
//   order.view AND price.view:                           + unit price, per-line fees (setup, print per piece, additional), line totals, order totals
// Scope: the caller's company (client_id) and the project's ORD- orders only. Cancelled orders are listed (status Cancelled).
import { onBehalfMarkers } from './dashboard.js';
import { ORDER_STATUS_LABEL as STATUS_LABEL, lowerStatus, orderProgress } from './order-progress.js';
import { shpLoadForOrderSafe } from './shipments.js';
import { ensureSelectionSchema } from './selection-schema.js';

const MAX_ORDERS = 200;
const PROJECT_NO_RE = /^PRJ-\d{2}-\d{3,}$/;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const day = (v) => String(v || '').slice(0, 10);
const lower = lowerStatus;

export function parseLines(raw) {
  let list = [];
  try { const v = JSON.parse(raw || '[]'); if (Array.isArray(v)) list = v; } catch { list = []; }
  return list.map((it) => {
    const a = Array.isArray(it) ? it : null; // [name, sku, size, qty, color, unitPrice, lineTotal, setupFee, printFee, decoration]
    const o = a ? {} : (it && typeof it === 'object' ? it : {});
    const qty = Math.max(0, Math.trunc(num(a ? a[3] : (o.quantity ?? o.qty))));
    return {
      name: String((a ? a[0] : o.name) || 'Product').slice(0, 160),
      sku: String((a ? a[1] : (o.sku || o.stockSku || o.id)) || '').slice(0, 80),
      color: String((a ? a[4] : (o.colorName || o.color)) || '').slice(0, 80),
      size: String((a ? a[2] : (o.selectedSize || o.size)) || '').slice(0, 40),
      qty,
      unit: round2(a ? a[5] : o.unitPrice),
      setup: round2(a ? a[7] : o.setupFee),
      print: round2(a ? a[8] : o.printFee), // per piece
      additional: round2(a ? 0 : (o.additionalFee ?? 0)), // other fees on the line; 0 until Cyndi records any
      lineTotal: round2(a ? a[6] : o.lineTotal),
      decoration: String((a ? a[9] : o.decoration) || '').slice(0, 60),
    };
  });
}

function shapeLine(l, amounts) {
  const out = { name: l.name, sku: l.sku, color: l.color, size: l.size, qty: l.qty, decoration: l.decoration };
  if (amounts) Object.assign(out, { unitPrice: l.unit, setupFee: l.setup, printFee: l.print, additionalFee: l.additional, lineTotal: l.lineTotal });
  return out;
}

function shapeOrder(r, behalf, detail, amounts, shipments) {
  const lines = parseLines(r.items_json);
  const pieces = lines.reduce((n, l) => n + l.qty, 0) || Number(r.item_count) || 0;
  const status = lower(r.status) || 'confirmed';
  const order = {
    orderNo: r.order_no, status, statusLabel: STATUS_LABEL[status] || 'Confirmed', createdAt: day(r.created_at), updatedAt: day(r.status_updated_at),
    pieces, placedBy: behalf.has(r.order_no) ? { by: 'cyndi', name: 'Cyndi Global' } : { by: 'client', name: String(r.customer_name || '') },
    shipments, // factory to warehouse shipments with carrier tracking; [] without order.view
  };
  if (detail) {
    order.lines = lines.map((l) => shapeLine(l, amounts));
    order.shipTo = r.shipping_name ? {
      name: r.shipping_name, city: r.shipping_city || '', state: r.shipping_state || '', countryCode: r.shipping_country_code || '',
      address1: r.shipping_address_line1 || '', address2: r.shipping_address_line2 || '', postalCode: r.shipping_postal_code || '',
    } : null;
  }
  if (amounts) {
    const sum = (f) => round2(lines.reduce((a, l) => a + f(l), 0));
    order.totals = {
      goods: sum((l) => l.qty * l.unit), setupFees: sum((l) => l.setup), printFees: sum((l) => l.qty * l.print), additionalFees: sum((l) => l.additional),
      total: round2(r.total),
    };
  }
  return order;
}

const ORDER_COLUMNS = `order_no, customer_name, items_json, item_count, total, status, created_at, status_updated_at,
  shipping_name, shipping_city, shipping_state, shipping_country_code, shipping_address_line1, shipping_address_line2, shipping_postal_code`;

export async function getProjectOrders(db, { clientId, caps, projectNo }) {
  if (!PROJECT_NO_RE.test(String(projectNo || ''))) return null;
  await ensureSelectionSchema(db);
  const cid = Number(clientId);
  const p = await db.prepare('SELECT project_no, title FROM client_projects WHERE client_id = ?1 AND project_no = ?2').bind(cid, String(projectNo)).first();
  if (!p) return null;
  const detail = caps.has('order.view');
  const amounts = detail && caps.has('price.view');
  let rows = [];
  try {
    const res = await db.prepare(`SELECT ${ORDER_COLUMNS} FROM orders WHERE client_id = ?1 AND project_no = ?2 AND order_no LIKE 'ORD-%'
      ORDER BY created_at ASC, order_no ASC LIMIT ?3`).bind(cid, p.project_no, MAX_ORDERS).all();
    rows = res.results || [];
  } catch (e) {
    if (!/no such table|no such column/i.test(String(e?.message))) throw e; // a database without orders: the project has none
  }
  const behalf = rows.length ? await onBehalfMarkers(db, cid) : new Map();
  const ships = detail ? await Promise.all(rows.map((r) => shpLoadForOrderSafe(db, r.order_no))) : rows.map(() => []);
  const orders = rows.map((r, i) => shapeOrder(r, behalf, detail, amounts, ships[i]));
  const byStatus = {};
  for (const o of orders) byStatus[o.status] = (byStatus[o.status] || 0) + 1;
  return {
    project: { projectNo: p.project_no, title: p.title },
    access: { lines: detail, money: amounts },
    orders, progress: orderProgress(byStatus),
  };
}
