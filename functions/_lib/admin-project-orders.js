// GET /api/admin/projects/:projectNo/orders : the purchase orders of one project as the staff Order step draws them (phase D of the admin redesign).
//
//   getAdminProjectOrders(db, projectNo) -> payload | null (unknown project)
//     { project, client, gate: { ready, code?, message? }, canCreate, canComplete, orders[] }
//     order: { orderNo, status, statusText, stage, priceState, priceLabel, priceVersion, needsCyndi, priceAccepted, canEditFees, canSendPrice,
//              createdAt, updatedAt, placedBy, pieces, lines[], totals, shippingCharge, offers[], question?, accepted?, allowedNext[],
//              warnings, shipment, receipt, shipTo }
//   statusMoveWarning(order, to)  -> text | '' (pure): the warning shown before an order whose price is not accepted moves on
//   priceIsAccepted(priceState)   -> boolean (pure)
//
//     receipt: { state: 'none' | 'not_received' | 'partly' | 'received', label, arrived, ordered, remaining } (stock receipts, design item 11)
// Read only. Nothing here writes; the writes are the existing admin routes (orders, shipments, projects). Statement count does not grow with the
// number of orders (one statement per 80 orders for the offers, one for the shipment counts, one for the newest shipment of each order).
import { adminOrderGate, onBehalfMarkers } from './dashboard.js';
import { breakdownOf, lineAmounts, offersByOrder } from './order-pricing.js';
import { ensureOrderPricingSchema } from './order-pricing-schema.js';
import { lowerStatus, orderStage } from './order-progress.js';
import { allowedNext, statusLabel } from './order-status.js';
import { parseLines } from './project-orders.js';
import { ensureSelectionSchema } from './selection-schema.js';
import { shipmentStatusLabel } from './shipment-status.js';
import { RECEIPT_STATE_LABEL, receiptSummaries } from './stock-receipts.js';

export const MAX_ORDERS = 200;
const PROJECT_NO_RE = /^PRJ-\d{2}-\d{3,}$/;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const OPEN_PRICE = new Set(['estimate', 'offered', 'questioned']);
const PRICE_LABEL = Object.freeze({
  estimate: 'Estimate: set the fees and send the final price',
  offered: 'Final price sent, waiting for the client',
  questioned: 'The client questioned the price',
  accepted: 'Price accepted by the client',
  fixed: 'Fixed price (placed before price offers)',
});
const MOVES_WITH_WARNING = new Set(['processing', 'shipped', 'in_transit', 'delivered']);
export const PRICE_WARNING = 'The client has not accepted the final price yet.';

/** True once the price is settled: accepted, or fixed (an order from before price offers). */
export function priceIsAccepted(priceState) {
  return !OPEN_PRICE.has(String(priceState || 'fixed'));
}
/** The warning for moving an order to `to`, or '' (it never blocks: the staff may go on). */
export function statusMoveWarning(order, to) {
  if (!order || !MOVES_WITH_WARNING.has(String(to))) return '';
  if (lowerStatus(order.status) === 'cancelled') return '';
  return priceIsAccepted(order.priceState) ? '' : PRICE_WARNING;
}
const statusText = (status) => {
  const s = lowerStatus(status);
  return s === 'confirmed' || s === 'pending' || !s ? 'Placed' : statusLabel(s);
};

const ORDER_COLUMNS = `order_no, customer_name, items_json, item_count, total, status, created_at, status_updated_at,
  shipping_name, shipping_city, shipping_state, shipping_country_code, shipping_address_line1, shipping_address_line2, shipping_postal_code,
  price_state, price_version, shipping_charge`;
const marks = (list, from = 1) => list.map((_, i) => `?${i + from}`).join(',');

async function shipmentSummaries(db, orderNos) {
  const out = new Map();
  if (!orderNos.length) return out;
  try {
    const [counts, latest] = await db.batch([
      db.prepare(`SELECT order_no, COUNT(*) AS n, SUM(CASE WHEN COALESCE(tracking_no, '') <> '' THEN 1 ELSE 0 END) AS tracked
        FROM shipments WHERE order_no IN (${marks(orderNos)}) GROUP BY order_no`).bind(...orderNos),
      db.prepare(`SELECT order_no, carrier, tracking_no, tracking_url, status, eta, updated_at FROM shipments
        WHERE id IN (SELECT MAX(id) FROM shipments WHERE order_no IN (${marks(orderNos)}) GROUP BY order_no)`).bind(...orderNos),
    ]);
    for (const r of counts.results || []) out.set(r.order_no, { count: Number(r.n) || 0, withTracking: Number(r.tracked) || 0 });
    for (const r of latest.results || []) {
      const s = out.get(r.order_no) || { count: 1, withTracking: r.tracking_no ? 1 : 0 };
      out.set(r.order_no, {
        ...s, carrier: String(r.carrier || ''), trackingNo: String(r.tracking_no || ''), trackingUrl: String(r.tracking_url || ''),
        status: String(r.status || ''), statusLabel: shipmentStatusLabel(r.status), eta: r.eta || null, updatedAt: String(r.updated_at || ''),
      });
    }
  } catch (e) {
    if (!/no such table/i.test(String(e?.message))) throw e; // a database without shipments: the orders have none
  }
  return out;
}

function shapeLines(raw) {
  return parseLines(raw).map((l, index) => ({
    index, productId: l.productId, name: l.name, sku: l.sku, color: l.color, size: l.size, qty: l.qty, decoration: l.decoration,
    unitPrice: l.unit, setupFee: l.setup, printFee: l.print, additionalFee: l.additional,
    lineTotal: lineAmounts(l.qty, l.unit, l.setup, l.print, l.additional).total,
  }));
}

function shapeOrder(r, behalf, offers, shipment, receipt) {
  const status = lowerStatus(r.status) || 'confirmed';
  const priceState = OPEN_PRICE.has(r.price_state) || r.price_state === 'accepted' ? r.price_state : 'fixed';
  const lines = shapeLines(r.items_json);
  const b = breakdownOf(r.items_json);
  const shipping = round2(r.shipping_charge);
  const cancelled = status === 'cancelled';
  const hasReceipts = !!receipt && (receipt.state === 'partly' || receipt.state === 'received'); // goods counted into stock: no roll-back, no cancel
  const q = priceState === 'questioned' ? offers.find((o) => o.status === 'questioned') : null;
  const acc = priceState === 'accepted' ? offers.find((o) => o.status === 'accepted') : null;
  const order = {
    orderNo: r.order_no, status, statusText: statusText(status), stage: orderStage(status, priceState),
    priceState, priceLabel: PRICE_LABEL[priceState], priceVersion: Number(r.price_version) || 0,
    needsCyndi: !cancelled && (priceState === 'estimate' || priceState === 'questioned'),
    priceAccepted: priceIsAccepted(priceState),
    canEditFees: !cancelled && priceState !== 'accepted' && status !== 'delivered',
    canSendPrice: !cancelled && OPEN_PRICE.has(priceState),
    createdAt: String(r.created_at || ''), updatedAt: String(r.status_updated_at || ''),
    placedBy: behalf.has(r.order_no) ? { by: 'cyndi', name: 'Cyndi Global', at: behalf.get(r.order_no).at } : { by: 'client', name: String(r.customer_name || '') },
    pieces: lines.reduce((n, l) => n + l.qty, 0) || Number(r.item_count) || 0,
    lines,
    // the working copy: goods + the fees on the lines + the shipping charge typed so far (the client sees only the frozen offer)
    totals: { goods: b.goods, fees: b.fees, shipping, total: round2(b.goods + b.fees + shipping) },
    shippingCharge: shipping,
    offers,
    allowedNext: allowedNext(status).filter((value) => !(hasReceipts && (value === 'processing' || value === 'cancelled'))).map((value) => ({ value, label: statusLabel(value), warning: statusMoveWarning({ status, priceState }, value) })),
    shipment: shipment || { count: 0, withTracking: 0 },
    receipt: receipt ? { state: receipt.state, label: RECEIPT_STATE_LABEL[receipt.state] || '', arrived: receipt.arrived, ordered: receipt.ordered, remaining: receipt.remaining } : { state: 'none', label: '', arrived: 0, ordered: 0, remaining: 0 },
    shipTo: r.shipping_name ? { name: r.shipping_name, city: r.shipping_city || '', state: r.shipping_state || '', countryCode: r.shipping_country_code || '' } : null,
  };
  if (q) order.question = { reason: q.reason || '', at: q.decidedAt, by: q.decidedBy, version: q.version };
  if (acc) order.accepted = { at: acc.decidedAt, by: acc.decidedBy, version: acc.version, total: acc.total };
  return order;
}

export async function getAdminProjectOrders(db, projectNo) {
  if (!PROJECT_NO_RE.test(String(projectNo || ''))) return null;
  await ensureSelectionSchema(db);
  await ensureOrderPricingSchema(db);
  const p = await db.prepare(`SELECT p.project_no, p.title, p.phase, p.status, p.client_id, c.name AS client_name
    FROM client_projects p LEFT JOIN clients c ON c.id = p.client_id WHERE p.project_no = ?1`).bind(String(projectNo)).first();
  if (!p) return null;
  const clientId = p.client_id == null ? null : Number(p.client_id);
  const readRows = async () => {
    try {
      return (await db.prepare(`SELECT ${ORDER_COLUMNS} FROM orders WHERE project_no = ?1 AND order_no LIKE 'ORD-%'
        ORDER BY created_at ASC, order_no ASC LIMIT ?2`).bind(p.project_no, MAX_ORDERS).all()).results || [];
    } catch (e) {
      if (!/no such table|no such column/i.test(String(e?.message))) throw e;
      return [];
    }
  };
  // The order rows and the order gate only need the project: read them together.
  const noClient = { ready: false, code: 'PROJECT_NO_CLIENT', message: 'This project has no client, so no order can be created.' };
  const [rows, gate] = await Promise.all([readRows(), clientId === null ? noClient : adminOrderGate(db, p.project_no)]);
  const nos = rows.map((r) => r.order_no);
  const [behalf, offers, ships, receipts] = nos.length
    ? await Promise.all([clientId === null ? new Map() : onBehalfMarkers(db, clientId), offersByOrder(db, nos), shipmentSummaries(db, nos), receiptSummaries(db, rows)])
    : [new Map(), new Map(), new Map(), new Map()];
  const orders = rows.map((r) => shapeOrder(r, behalf, offers.get(r.order_no) || [], ships.get(r.order_no), receipts.get(r.order_no)));
  const live = orders.some((o) => o.status !== 'cancelled');
  const phase = String(p.phase || '');
  return {
    project: { projectNo: p.project_no, title: p.title || '', phase, status: p.status || 'active' },
    client: clientId === null ? null : { id: clientId, name: p.client_name || '' },
    gate,
    canCreate: gate.ready,
    canComplete: clientId !== null && phase === 'ORDER_CONFIRMED' && live,
    orders,
  };
}
