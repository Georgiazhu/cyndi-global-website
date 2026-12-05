// Purchase orders of one project, as the Portal's "Purchase order" step shows them (read only).
//
//   getProjectOrders(db, { clientId, caps, projectNo }) -> { project, access: { lines, money }, ordering, orders[], progress } | null (not this company's project)
//     ordering: { phase, completed, canOrder, canComplete, allOrdered, gate2?: { ok, approved, total }, pieces: { confirmed, ordered, left }, lines? }  what may happen next; lines (order.view): per confirmed Shortlist line the confirmed,
//     ordered and remaining pieces (see order-allocation.js). canOrder / canComplete also need order.confirm; the server checks every action again.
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
import { loadAllocation } from './order-allocation.js';
import { gate2Summary } from './mockups.js';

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

// Newest shipment of an order as carrier + status only (every member sees it; tracking details stay with order.view).
function shipmentBrief(list) {
  if (!list || !list.length) return null;
  const s = list[list.length - 1];
  return { count: list.length, carrier: String(s.carrier || ''), status: s.status, statusLabel: s.statusLabel || s.status };
}
function shapeOrder(r, behalf, detail, amounts, shipments, brief) {
  const lines = parseLines(r.items_json);
  const pieces = lines.reduce((n, l) => n + l.qty, 0) || Number(r.item_count) || 0;
  const status = lower(r.status) || 'confirmed';
  const order = {
    orderNo: r.order_no, status, statusLabel: STATUS_LABEL[status] || 'Confirmed', createdAt: day(r.created_at), updatedAt: day(r.status_updated_at),
    pieces, placedBy: behalf.has(r.order_no) ? { by: 'cyndi', name: 'Cyndi Global' } : { by: 'client', name: String(r.customer_name || '') },
    shipment: brief, // null, or { count, carrier, status, statusLabel } of the newest shipment (all members)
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

const LINE_INFO_SQL = `SELECT l.line_no, p.sku, p.name, p.colors_json, l.color_id, l.size FROM selection_sheet_lines l
  LEFT JOIN showcase_products p ON p.id = l.product_id AND p.client_id = ?2 WHERE l.project_no = ?1`;
async function orderingOf(db, p, caps, detail, orders) {
  const phase = String(p.phase || '');
  const open = phase === 'MOCKUP_APPROVED' || phase === 'ORDER_CONFIRMED';
  const live = orders.some((o) => o.status !== 'cancelled');
  const out = { phase, completed: phase === 'COMPLETED', canOrder: false, canComplete: false };
  const mayAct = caps.has('order.confirm');
  if (!open && phase !== 'COMPLETED') return out;
  const alloc = await loadAllocation(db, p.project_no);
  const left = alloc.reduce((n, a) => n + a.remaining, 0);
  // Gate 2 (all non-void mockups approved at the confirmed Shortlist): the same check the server runs when the order is placed.
  if (open) out.gate2 = await gate2Summary(db, p.project_no);
  out.canOrder = open && mayAct && left > 0 && out.gate2.ok;
  out.canComplete = phase === 'ORDER_CONFIRMED' && mayAct && live;
  out.allOrdered = alloc.length > 0 && left === 0;
  // piece counts only (no amounts, no lines): every member sees the progress line "Ordered x / y pcs"
  out.pieces = { confirmed: alloc.reduce((n, a) => n + a.confirmed, 0), ordered: alloc.reduce((n, a) => n + a.ordered, 0), left };
  if (detail) {
    const info = new Map((((await db.prepare(LINE_INFO_SQL).bind(p.project_no, p.client_id).all()).results) || []).map((r) => [Number(r.line_no), r]));
    out.lines = alloc.map((a) => {
      const r = info.get(a.lineNo) || {};
      let colour = a.colorId;
      try { const c = JSON.parse(r.colors_json || '[]').find((x) => x && String(x.id) === String(a.colorId)); if (c && c.name) colour = String(c.name); } catch { /* keep the id */ }
      return { lineNo: a.lineNo, name: String(r.name || 'Product').slice(0, 160), sku: String(r.sku || '').slice(0, 80), color: String(colour || '').slice(0, 80),
        size: a.size.slice(0, 40), confirmed: a.confirmed, ordered: a.ordered, remaining: a.remaining, orders: a.orders };
    });
  }
  return out;
}
export async function getProjectOrders(db, { clientId, caps, projectNo }) {
  if (!PROJECT_NO_RE.test(String(projectNo || ''))) return null;
  await ensureSelectionSchema(db);
  const cid = Number(clientId);
  const p = await db.prepare('SELECT project_no, title, phase, client_id FROM client_projects WHERE client_id = ?1 AND project_no = ?2').bind(cid, String(projectNo)).first();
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
  const ships = await Promise.all(rows.map((r) => shpLoadForOrderSafe(db, r.order_no)));
  const orders = rows.map((r, i) => shapeOrder(r, behalf, detail, amounts, detail ? ships[i] : [], shipmentBrief(ships[i])));
  const byStatus = {};
  for (const o of orders) byStatus[o.status] = (byStatus[o.status] || 0) + 1;
  return {
    project: { projectNo: p.project_no, title: p.title },
    access: { lines: detail, money: amounts },
    ordering: await orderingOf(db, p, caps, detail, orders),
    orders, progress: orderProgress(byStatus),
  };
}
