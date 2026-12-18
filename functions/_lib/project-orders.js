// Purchase orders of one project, as the Portal's "Purchase order" step shows them (read only).
//
//   getProjectOrders(db, { clientId, caps, projectNo, offset?, limit? }) -> { project, access: { lines, money }, ordering, orders[], progress, page, summary } | null (not this company's project)
//     orders: one page (200 at most), orders with a final price waiting first, then oldest first; page: { count, offset, limit, more }; summary: { orders, pieces, stages }
//     counts every live order of the project, not only the page (progress and ordering.pieces too)
//     ordering: { phase, completed, canOrder, canComplete, gate2?: { ok, approved, total }, pieces: { ordered }, products? }  what may happen next;
//     products (order.view, project open): the approved Shortlist products with their colours, sizes and (price.view) quantity tiers, for the order
//     drawer. There is no cap and no "remaining" quantity. canOrder / canComplete also need order.confirm; the server checks every action again.
//     Each order carries quote (the price state; no amount keys without price.view): { state, stateLabel, estimate, offerId?, offer? (order.confirm + price.view), question?, acceptedAt?, acceptedBy? }
//     (see order-pricing.js); amounts of an order that is not accepted are the ESTIMATE (goods only, no fees, shipping null).
//   orderProgress(statusCounts)                         -> see order-progress.js (pure; also used by the project list)
//
// Who sees what (the caller's capabilities decide, the server never trusts the page):
//   every member with project access (shortlist.view): order number, status, date, pieces, who placed it
//   order.view:                                          + lines (product, colour, size, quantity), delivery address, shipments with carrier tracking and photos
//   order.view AND price.view:                           + unit price, per-line fees (setup, print per piece, additional), line totals, order totals
// Scope: the caller's company (client_id) and the project's ORD- orders only. Cancelled orders are listed (status Cancelled).
import { onBehalfMarkers } from './dashboard.js';
import { lowerStatus, orderProgress, orderStage } from './order-progress.js';
import { shpLoadForOrderSafe } from './shipments.js';
import { ensureSelectionSchema } from './selection-schema.js';
import { orderableProducts, productVisuals } from './order-lines.js';
import { offersByOrder, priceView, roundPrint } from './order-pricing.js';
import { ensureOrderPricingSchema } from './order-pricing-schema.js';
import { gate2Summary } from './mockups.js';
import { receiptSummaries } from './stock-receipts.js';
import { ensureOffline } from './offline-schema.js';
import { artworkFor, offlineRecord } from './offline-view.js';

const MAX_ORDERS = 200; // default and largest page of the order list; the totals run over every order
const SUMMARY_PAGE = 500;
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
      productId: a ? '' : String(o.productId || '').slice(0, 80), colorId: a ? '' : String(o.colorId || '').slice(0, 80),
      name: String((a ? a[0] : o.name) || 'Product').slice(0, 160),
      sku: String((a ? a[1] : (o.sku || o.stockSku || o.id)) || '').slice(0, 80),
      color: String((a ? a[4] : (o.colorName || o.color)) || '').slice(0, 80),
      size: String((a ? a[2] : (o.selectedSize || o.size)) || '').slice(0, 40),
      qty,
      unit: round2(a ? a[5] : o.unitPrice),
      setup: round2(a ? a[7] : o.setupFee),
      print: roundPrint(a ? a[8] : o.printFee), // per piece (three decimals)
      additional: round2(a ? 0 : (o.additionalFee ?? 0)), // other fees on the line; 0 until Cyndi records any
      lineTotal: round2(a ? a[6] : o.lineTotal),
      note: String((a ? '' : o.note) || '').slice(0, 300),
      decoration: String((a ? a[9] : o.decoration) || '').slice(0, 60),
    };
  });
}

function shapeLine(l, amounts, estimate) {
  const out = { ...(l.productId ? { productId: l.productId } : {}), ...(l.colorId ? { colorId: l.colorId } : {}), name: l.name, sku: l.sku, color: l.color, size: l.size, qty: l.qty, decoration: l.decoration };
  if (l.note) out.note = l.note;
  // An order whose price is not accepted yet shows the estimate: quantity x unit price, none of Cyndi's working fees.
  if (amounts && estimate) Object.assign(out, { unitPrice: l.unit, setupFee: 0, printFee: 0, additionalFee: 0, lineTotal: round2(l.qty * l.unit) });
  else if (amounts) Object.assign(out, { unitPrice: l.unit, setupFee: l.setup, printFee: l.print, additionalFee: l.additional, lineTotal: l.lineTotal });
  return out;
}

// Newest shipment of an order as carrier + status only (every member sees it; tracking details stay with order.view).
function shipmentBrief(list) {
  if (!list || !list.length) return null;
  const s = list[list.length - 1];
  return { count: list.length, carrier: String(s.carrier || ''), status: s.status, statusLabel: s.statusLabel || s.status };
}
// The one combined status of an order (see order-progress.js). The amber "Action needed" tone only goes to a member who may accept the price.
function stageOf(r, caps) {
  const s = orderStage(r.status, r.price_state);
  return s.tone === 'action' && !caps.has('order.confirm') ? { ...s, tone: 'cyndi' } : s;
}
function shapeOrder(r, behalf, detail, amounts, shipments, brief, offers, caps) {
  const lines = parseLines(r.items_json);
  const pieces = lines.reduce((n, l) => n + l.qty, 0) || Number(r.item_count) || 0;
  const status = lower(r.status) || 'confirmed';
  const quote = priceView(r, offers, { canConfirm: caps.has('order.confirm'), canPrice: amounts });
  const order = {
    orderNo: r.order_no, status, stage: stageOf(r, caps), statusLabel: orderStage(status, r.price_state).label, createdAt: day(r.created_at), updatedAt: day(r.status_updated_at),
    quote, pieces, placedBy: behalf.has(r.order_no) ? { by: 'cyndi', name: 'Cyndi Global' } : { by: 'client', name: String(r.customer_name || '') },
    shipment: brief, // null, or { count, carrier, status, statusLabel } of the newest shipment (all members)
    shipments, // factory to warehouse shipments with carrier tracking; [] without order.view
  };
  if (detail) {
    order.lines = lines.map((l) => shapeLine(l, amounts, quote.estimate));
    order.shipTo = r.shipping_name ? {
      name: r.shipping_name, city: r.shipping_city || '', state: r.shipping_state || '', countryCode: r.shipping_country_code || '',
      address1: r.shipping_address_line1 || '', address2: r.shipping_address_line2 || '', postalCode: r.shipping_postal_code || '',
    } : null;
  }
  if (amounts) {
    const sum = (f) => round2(lines.reduce((a, l) => a + f(l), 0));
    const goods = sum((l) => l.qty * l.unit);
    if (quote.estimate) {
      // The estimate: goods only. Shipping and other charges are confirmed by Cyndi.
      order.totals = { goods, setupFees: 0, printFees: 0, additionalFees: 0, shipping: null, total: goods };
    } else {
      order.totals = {
        goods, setupFees: sum((l) => l.setup), printFees: sum((l) => round2(l.qty * l.print)), additionalFees: sum((l) => l.additional),
        total: round2(r.total),
      };
      if (quote.state === 'accepted') order.totals.shipping = round2(r.shipping_charge);
    }
  }
  return order;
}

const ORDER_COLUMNS = `order_no, customer_name, items_json, item_count, total, status, created_at, status_updated_at,
  shipping_name, shipping_city, shipping_state, shipping_country_code, shipping_address_line1, shipping_address_line2, shipping_postal_code,
  price_state, price_version, shipping_charge`;
// order.receipt: 'partly' | 'received' (closed short counts as received) once at least one receipt exists, else null. Only this derived state is sent:
// no counts, no damaged, short or over numbers (the Cyndi-side receipt detail stays in the admin pages). A failure here only hides the tag.
async function addReceiptStates(db, rows, orders) {
  let sums = new Map();
  try { sums = await receiptSummaries(db, rows); } catch (e) { console.error('client order receipts:', String(e?.message || e).slice(0, 160)); }
  orders.forEach((o, i) => {
    const st = sums.get(rows[i].order_no)?.state;
    o.receipt = st === 'partly' || st === 'received' ? st : null;
  });
}
async function orderingOf(p, caps, summary, gate2, products) {
  const phase = String(p.phase || '');
  const open = phase === 'MOCKUP_APPROVED' || phase === 'ORDER_CONFIRMED';
  const live = summary.orders > 0;
  const out = { phase, completed: phase === 'COMPLETED', canOrder: false, canComplete: false };
  const mayAct = caps.has('order.confirm');
  if (p.offline || (!open && phase !== 'COMPLETED')) return out;
  // Gate 2 (every non-void mockup has a picked design at the confirmed Shortlist): the same check the server runs when the order is placed.
  if (open) out.gate2 = gate2;
  out.canOrder = open && mayAct && out.gate2.ok;
  out.canComplete = phase === 'ORDER_CONFIRMED' && mayAct && live;
  // piece counts only (no amounts, no lines): every member sees "p pieces ordered"
  out.pieces = { ordered: summary.pieces };
  if (products) out.products = products;
  return out;
}
// "Price accepted on <date> by <name>": the id of the member who accepted becomes a display name (same company only).
async function nameAcceptors(db, orders, clientId) {
  const ids = [...new Set(orders.map((o) => o.quote.acceptedBy).filter((v) => v != null && /^\d+$/.test(String(v))))];
  if (!ids.length) return;
  const names = new Map();
  try {
    const res = await db.prepare(`SELECT id, display_name FROM customers WHERE client_id = ?1 AND id IN (${ids.map((_, i) => `?${i + 2}`).join(',')})`)
      .bind(clientId, ...ids.map(Number)).all();
    for (const r of res.results || []) names.set(String(r.id), String(r.display_name || ''));
  } catch { /* the name is optional */ }
  for (const o of orders) if (o.quote.acceptedBy != null) o.quote.acceptedBy = names.get(String(o.quote.acceptedBy)) || '';
}
// Thumbnail and colour swatch of each order line (additive keys; a line of an old order without a product id keeps none).
async function addLineVisuals(db, projectNo, clientId, orders, withDesign) {
  const ids = orders.flatMap((o) => (o.lines || []).map((l) => l.productId).filter(Boolean));
  if (!ids.length) return;
  let vis;
  try { vis = await productVisuals(db, projectNo, clientId, ids, { withDesign }); } catch (e) { console.error('order line visuals:', String(e?.message || e).slice(0, 120)); return; }
  for (const o of orders) {
    for (const l of o.lines || []) {
      const v = l.productId ? vis.get(l.productId) : null;
      if (!v) continue;
      if (v.image) l.image = v.image;
      if (v.design && v.design.fileId != null) l.design = v.design;
      const sw = l.colorId ? v.colors.get(l.colorId) : null;
      if (sw) l.swatch = sw;
    }
  }
}

// The original order table consumes "image". A product id alone cannot identify
// the approved proof: two colours can have the same SKU and different artwork.
async function addRecordedVisuals(db, p, cid, orders, caps) {
  if (!p.record_json || !caps.has('mockup.view') || !caps.has('order.view') || !caps.has('shortlist.view')) return;
  const order = orders.find(o => o.orderNo === p.offline);
  if (!order?.lines?.length) return;
  const record = offlineRecord(p.record_json, { caps, artwork: await artworkFor(db, p.project_no, cid) });
  if (record.projectNo !== p.project_no || record.orderNo !== order.orderNo) return;
  for (const line of order.lines) {
    const matches = record.lines.filter(row => row.sku === line.sku && row.variant === line.color);
    const match = matches.length === 1 ? matches[0] : matches.find(row => row.parts.some(part => part.size === line.size));
    if (!match?.previewUrl) continue;
    delete line.design;
    line.image = line.previewUrl = match.previewUrl;
    if (match.proofs) line.proofs = match.proofs;
    if (record.designUrl) line.designUrl = record.designUrl;
  }
}
// Counts over EVERY order of the project (the page of orders is only a window): live orders, their pieces and the combined stage of each.
async function summaryOf(db, cid, projectNo, loaded, total) {
  const out = { orders: 0, pieces: 0, stages: {}, all: {} };
  const add = (r) => {
    const stage = orderStage(r.status, r.price_state).key;
    out.all[stage] = (out.all[stage] || 0) + 1;
    if (lower(r.status) === 'cancelled') return;
    out.orders += 1;
    out.stages[stage] = (out.stages[stage] || 0) + 1;
    out.pieces += parseLines(r.items_json).reduce((n, l) => n + l.qty, 0) || Number(r.item_count) || 0;
  };
  if (loaded) { loaded.forEach(add); return out; }
  for (let offset = 0; offset < total; offset += SUMMARY_PAGE) {
    const res = await db.prepare(`SELECT status, price_state, items_json, item_count FROM orders WHERE client_id = ?1 AND project_no = ?2 AND order_no LIKE 'ORD-%'
      ORDER BY order_no LIMIT ${SUMMARY_PAGE} OFFSET ${offset}`).bind(cid, projectNo).all();
    (res.results || []).forEach(add);
  }
  return out;
}
const wholeNumber = (v, fallback) => { const n = Number.parseInt(String(v ?? ''), 10); return Number.isInteger(n) && n >= 0 ? n : fallback; };
export async function getProjectOrders(db, { clientId, caps, projectNo, offset = 0, limit = MAX_ORDERS }) {
  if (!PROJECT_NO_RE.test(String(projectNo || ''))) return null;
  await ensureSelectionSchema(db);
  await ensureOrderPricingSchema(db);
  await ensureOffline(db);
  const cid = Number(clientId);
  const detail = caps.has('order.view');
  const canViewProofs = detail && caps.has('shortlist.view') && caps.has('mockup.view');
  const p = await db.prepare(`SELECT p.project_no, p.title, p.phase, p.client_id, o.order_no AS offline,
    CASE WHEN ?3 AND p.status NOT IN ('archived', 'cancelled') AND p.phase <> 'CANCELLED' THEN o.record_json END AS record_json
    FROM client_projects p LEFT JOIN offline_orders o ON o.project_no = p.project_no AND o.client_id = p.client_id
    WHERE p.status <> 'test_archive' AND p.client_id = ?1 AND p.project_no = ?2`).bind(cid, String(projectNo), canViewProofs ? 1 : 0).first();
  if (!p) return null;
  const amounts = detail && caps.has('price.view');
  const open = !p.offline && (p.phase === 'MOCKUP_APPROVED' || p.phase === 'ORDER_CONFIRMED');
  const off = wholeNumber(offset, 0);
  const lim = Math.min(MAX_ORDERS, Math.max(1, wholeNumber(limit, MAX_ORDERS)));
  const missingTable = (e) => /no such table|no such column/i.test(String(e?.message)); // a database without orders: the project has none
  const readTotal = async () => {
    try {
      return Number((await db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE client_id = ?1 AND project_no = ?2 AND order_no LIKE 'ORD-%'`).bind(cid, p.project_no).first())?.n) || 0;
    } catch (e) { if (!missingTable(e)) throw e; return 0; }
  };
  // A final price waiting for the client's answer comes first, then the oldest order first.
  const readOrders = async () => {
    try {
      const res = await db.prepare(`SELECT ${ORDER_COLUMNS} FROM orders WHERE client_id = ?1 AND project_no = ?2 AND order_no LIKE 'ORD-%'
        ORDER BY CASE WHEN price_state = 'offered' AND lower(COALESCE(status, '')) <> 'cancelled' THEN 0 ELSE 1 END, created_at ASC, order_no ASC LIMIT ?3 OFFSET ?4`)
        .bind(cid, p.project_no, lim, off).all();
      return res.results || [];
    } catch (e) {
      if (!missingTable(e)) throw e;
      return [];
    }
  };
  // The order rows, Gate 2 and the orderable products do not depend on each other: read them together.
  const [rows, total, gate2, products] = await Promise.all([
    readOrders(),
    readTotal(),
    open ? gate2Summary(db, p.project_no) : null,
    detail && open ? orderableProducts(db, p.project_no, p.client_id, { withPrice: caps.has('price.view'), withDesign: caps.has('mockup.view') }) : null,
  ]);
  const [behalf, ships, offers] = await Promise.all([
    rows.length ? onBehalfMarkers(db, cid) : new Map(),
    Promise.all(rows.map((r) => shpLoadForOrderSafe(db, r.order_no))),
    offersByOrder(db, rows.map((r) => r.order_no)),
  ]);
  const orders = rows.map((r, i) => shapeOrder(r, behalf, detail, amounts, detail ? ships[i] : [], shipmentBrief(ships[i]), offers.get(r.order_no) || [], caps));
  // acceptor names, receipt tags and line pictures fill separate keys of the orders: read together
  await Promise.all([
    nameAcceptors(db, orders, cid),
    addReceiptStates(db, rows, orders),
    detail ? addLineVisuals(db, p.project_no, cid, orders, !p.offline && caps.has('mockup.view')) : null,
  ]);
  if (p.offline && canViewProofs) await addRecordedVisuals(db, p, cid, orders, caps);
  const summary = await summaryOf(db, cid, p.project_no, off === 0 && total <= rows.length ? rows : null, total);
  return {
    project: { projectNo: p.project_no, title: p.title },
    access: { lines: detail, money: amounts },
    ordering: await orderingOf(p, caps, summary, gate2, products),
    orders, progress: orderProgress(summary.all),
    page: { count: total, offset: off, limit: lim, more: off + rows.length < total },
    summary: { orders: summary.orders, pieces: summary.pieces, stages: summary.stages },
  };
}
