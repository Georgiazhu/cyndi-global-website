// Price states of a purchase order (new ordering flow). The amount at order time is an ESTIMATE (goods only). Cyndi edits the fees and
// the shipping charge and sends a frozen final price (an offer); the client admin accepts it or questions it. Offers are append-only.
//
//   sendFinalPrice(db, { orderNo, shippingCharge, expectedVersion?, actor, actorName?, now? })  -> { ok, version, total, ... }   (Cyndi)
//   acceptPrice(db, { orderNo, offerId, clientId, actor, actorName?, now? })                    -> { ok, total }                (order.confirm)
//   questionPrice(db, { orderNo, offerId, clientId, reason, actor, actorName?, now? })          -> { ok }                       (order.confirm)
//   listOffers(db, orderNo)                                                                     -> [offer]  newest first (admin)
//   priceView(row, offers, { canConfirm, canPrice })                                            -> { state, stateLabel, ... } (client view)
//
// price_state: fixed (orders placed before this flow: shown as they always were) | estimate | offered | questioned | accepted.
// orders.items_json / total are Cyndi's working copy until acceptance; an offer freezes a copy, and accepting copies it back in the same batch.
import { auditStatement } from './audit.js';
import { guardStmt, isBatchGuardError, rdxBind } from './batch-guard.js';
import { logActivity } from './project-activity.js';
import { ensureOrderPricingSchema } from './order-pricing-schema.js';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const fail = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });
export const MAX_SHIPPING = 1000000;
export const REASON_MAX = 600;
export const PRICE_STATE_LABEL = Object.freeze({
  fixed: '', estimate: 'Pending Cyndi', offered: 'Final price ready', questioned: 'Pending Cyndi', accepted: 'Price accepted',
});

/**
 * One order line, rounded the one way every page and the server use: goods = round2(qty x unit), fees = round2(setup + qty x print + additional),
 * line total = round2(goods + fees). The print fee per piece keeps up to three decimals (PRINT_FEE_DECIMALS); the rounding happens per line.
 */
export const PRINT_FEE_DECIMALS = 3;
export const roundPrint = (n) => Math.round((Number(n) || 0) * 10 ** PRINT_FEE_DECIMALS) / 10 ** PRINT_FEE_DECIMALS;
export function lineAmounts(qty, unit, setup, print, extra = 0) {
  const goods = round2(num(qty) * num(unit));
  const fees = round2(num(setup) + num(qty) * num(print) + num(extra));
  return { goods, fees, total: round2(goods + fees) };
}
/** goods (quantity x unit price), fees (setup + print per piece + additional) and the line count of an items_json; each line is rounded first. */
export function breakdownOf(itemsJson) {
  let list = [];
  try { const v = JSON.parse(itemsJson || '[]'); if (Array.isArray(v)) list = v; } catch { list = []; }
  let goods = 0; let fees = 0; let pieces = 0;
  for (const it of list) {
    const a = Array.isArray(it) ? it : null;
    const qty = Math.max(0, Math.trunc(num(a ? a[3] : (it?.quantity ?? it?.qty))));
    const unit = num(a ? a[5] : it?.unitPrice);
    const setup = num(a ? a[7] : it?.setupFee);
    const print = num(a ? a[8] : it?.printFee);
    const extra = a ? 0 : num(it?.additionalFee);
    const l = lineAmounts(qty, unit, setup, print, extra);
    goods += l.goods; fees += l.fees; pieces += qty;
  }
  return { goods: round2(goods), fees: round2(fees), pieces };
}

async function loadOrder(db, orderNo, clientId = null) {
  await ensureOrderPricingSchema(db);
  const row = await db.prepare(`SELECT order_no, client_id, project_no, items_json, total, price_state, price_version, shipping_charge, status
    FROM orders WHERE order_no = ?1 AND order_no LIKE 'ORD-%'`).bind(String(orderNo || '')).first();
  if (!row || (clientId != null && Number(row.client_id) !== Number(clientId))) throw fail(404, 'NOT_FOUND', 'Order not found');
  return row;
}
const isCancelled = (row) => String(row.status || '').toLowerCase() === 'cancelled';
const cancelled = () => fail(409, 'ORDER_CANCELLED', 'This order is cancelled');
const stale = () => fail(409, 'STALE_VERSION', 'The price changed meanwhile; reload and check it again');

/** Cyndi: freeze the current items, fees and shipping charge as the next offer and tell the client. Can revise and resend until accepted. */
export async function sendFinalPrice(db, args) {
  const row = await loadOrder(db, args?.orderNo);
  const ts = args?.now || new Date().toISOString();
  const actor = args?.actor || { kind: 'cyndi_admin', id: 'admin' };
  if (row.price_state === 'fixed') throw fail(409, 'PRICE_FIXED', 'This order was placed before price offers existed; its price is final');
  if (row.price_state === 'accepted') throw fail(409, 'PRICE_ACCEPTED', 'The client accepted this price; it can no longer be changed');
  if (String(row.status || '').toLowerCase() === 'cancelled') throw fail(409, 'ORDER_CANCELLED', 'This order is cancelled');
  const ship = typeof args?.shippingCharge === 'number' ? args.shippingCharge : (typeof args?.shippingCharge === 'string' && args.shippingCharge.trim() !== '' ? Number(args.shippingCharge) : Number.NaN);
  if (!Number.isFinite(ship) || ship < 0 || ship > MAX_SHIPPING) throw fail(400, 'BAD_SHIPPING', 'Enter the shipping charge as a number (0 or more)');
  if (args?.expectedVersion !== undefined && args.expectedVersion !== null && Number(args.expectedVersion) !== Number(row.price_version)) throw stale();
  const b = breakdownOf(row.items_json);
  if (!(b.goods > 0)) throw fail(409, 'NO_AMOUNT', 'The order has no priced lines');
  const shipping = round2(ship);
  const total = round2(b.goods + b.fees + shipping);
  const version = Number(row.price_version) + 1;
  const by = String(actor.id || 'admin').slice(0, 120);
  // ?1 order, ?2 version read
  const open = "EXISTS (SELECT 1 FROM orders WHERE order_no = ?1 AND price_state IN ('estimate','offered','questioned') AND price_version = ?2 AND LOWER(COALESCE(status,'')) <> 'cancelled')";
  try {
    await db.batch([
      guardStmt(db, open, [row.order_no, row.price_version]),
      rdxBind(db, "UPDATE order_price_offers SET status = 'superseded' WHERE order_no = ?1 AND status = 'offered'", [row.order_no]),
      rdxBind(db, `INSERT INTO order_price_offers (order_no, version, items_json, goods, fees, shipping, total, status, estimate_total, offered_by, offered_at)
        SELECT order_no, price_version + 1, items_json, ?3, ?4, ?5, ?6, 'offered', ?3, ?7, ?8 FROM orders WHERE order_no = ?1 AND price_version = ?2`,
      [row.order_no, row.price_version, b.goods, b.fees, shipping, total, by, ts]),
      rdxBind(db, `UPDATE orders SET price_state = 'offered', shipping_charge = ?3, price_version = price_version + 1, status_updated_at = ?4
        WHERE order_no = ?1 AND price_version = ?2`, [row.order_no, row.price_version, shipping, ts]),
      auditStatement(db, {
        at: ts, actorKind: actor.kind || 'cyndi_admin', actorId: by, clientId: row.client_id, entity: 'order', entityId: row.order_no, action: 'order.price_offer',
        before: { priceState: row.price_state, version: Number(row.price_version) }, after: { version, goods: b.goods, fees: b.fees, shipping, total },
      }, 'EXISTS (SELECT 1 FROM order_price_offers WHERE order_no = ?12 AND version = ?13)', [row.order_no, version]),
      guardStmt(db, "EXISTS (SELECT 1 FROM orders WHERE order_no = ?1 AND price_state = 'offered' AND price_version = ?2)", [row.order_no, version]),
    ]);
  } catch (e) {
    if (isBatchGuardError(e) || /UNIQUE constraint failed: order_price_offers/i.test(String(e?.message))) throw stale();
    throw e;
  }
  if (row.project_no) await logActivity(db, row.project_no, args?.actorName || 'Cyndi Global', 'price_offered', `Final price ready for ${row.order_no}`, 'admin');
  return { ok: true, orderNo: row.order_no, version, goods: b.goods, fees: b.fees, shipping, total, estimateTotal: b.goods };
}

async function loadOffer(db, orderNo, offerId) {
  const id = Number(offerId);
  if (!Number.isInteger(id) || id < 1) throw fail(400, 'BAD_OFFER', 'Choose the offer');
  const offer = await db.prepare('SELECT * FROM order_price_offers WHERE id = ?1 AND order_no = ?2').bind(id, orderNo).first();
  if (!offer) throw fail(404, 'NOT_FOUND', 'Offer not found');
  return offer;
}

// The batch guard failed: say why when the order was cancelled meanwhile, otherwise the offer is gone.
async function offerGone(db, orderNo) {
  const now = await db.prepare('SELECT status FROM orders WHERE order_no = ?1').bind(orderNo).first();
  if (now && String(now.status || '').toLowerCase() === 'cancelled') return cancelled();
  return fail(409, 'NOT_OFFERED', 'There is no final price waiting for you on this order (it may have been revised); reload');
}
/** The client admin accepts the offer that is open now. The accepted offer is copied into the order in the same batch. */
export async function acceptPrice(db, args) {
  const row = await loadOrder(db, args?.orderNo, args?.clientId);
  if (isCancelled(row)) throw cancelled();
  const offer = await loadOffer(db, row.order_no, args?.offerId);
  const ts = args?.now || new Date().toISOString();
  const actor = args?.actor || { kind: 'client_user', id: '0' };
  if (row.price_state !== 'offered' || offer.status !== 'offered' || Number(offer.version) !== Number(row.price_version)) {
    throw fail(409, 'NOT_OFFERED', 'There is no final price waiting for you on this order (it may have been revised); reload');
  }
  const cond = "EXISTS (SELECT 1 FROM orders o JOIN order_price_offers f ON f.order_no = o.order_no AND f.version = o.price_version WHERE o.order_no = ?1 AND o.client_id = ?2 AND o.price_state = 'offered' AND LOWER(COALESCE(o.status, '')) <> 'cancelled' AND f.id = ?3 AND f.status = 'offered')";
  const binds = [row.order_no, row.client_id, offer.id];
  try {
    await db.batch([
      guardStmt(db, cond, binds),
      rdxBind(db, "UPDATE order_price_offers SET status = 'accepted', decided_by = ?4, decided_at = ?5 WHERE id = ?3 AND order_no = ?1 AND status = 'offered'",
        [...binds, String(actor.id), ts]),
      rdxBind(db, `UPDATE orders SET items_json = ?4, total = ?5, shipping_charge = ?6, price_state = 'accepted', status_updated_at = ?7
        WHERE order_no = ?1 AND client_id = ?2 AND price_state = 'offered'`, [...binds, offer.items_json, offer.total, offer.shipping, ts]),
      auditStatement(db, {
        at: ts, actorKind: actor.kind || 'client_user', actorId: String(actor.id), clientId: row.client_id, entity: 'order', entityId: row.order_no, action: 'order.price_accept',
        before: { priceState: 'offered', estimate: num(offer.estimate_total) }, after: { version: Number(offer.version), total: num(offer.total), shipping: num(offer.shipping) },
      }, "EXISTS (SELECT 1 FROM orders WHERE order_no = ?12 AND price_state = 'accepted')", [row.order_no]),
      guardStmt(db, "EXISTS (SELECT 1 FROM orders WHERE order_no = ?1 AND price_state = 'accepted')", [row.order_no]),
    ]);
  } catch (e) {
    if (isBatchGuardError(e)) throw await offerGone(db, row.order_no);
    throw e;
  }
  if (row.project_no) await logActivity(db, row.project_no, args?.actorName || 'Client', 'price_accepted', `Final price accepted for ${row.order_no}`, 'client');
  return { ok: true, orderNo: row.order_no, total: round2(offer.total), message: 'Final price accepted' };
}

/** The client admin sends the offer back to Cyndi with a reason (1 to 600 characters). */
export async function questionPrice(db, args) {
  const row = await loadOrder(db, args?.orderNo, args?.clientId);
  if (isCancelled(row)) throw cancelled();
  const reason = typeof args?.reason === 'string' ? args.reason.trim() : '';
  if (!reason) throw fail(400, 'REASON_REQUIRED', 'Tell Cyndi what does not look right');
  if (reason.length > REASON_MAX) throw fail(400, 'REASON_TOO_LONG', `The reason can have at most ${REASON_MAX} characters`);
  const offer = await loadOffer(db, row.order_no, args?.offerId);
  const ts = args?.now || new Date().toISOString();
  const actor = args?.actor || { kind: 'client_user', id: '0' };
  if (row.price_state !== 'offered' || offer.status !== 'offered' || Number(offer.version) !== Number(row.price_version)) {
    throw fail(409, 'NOT_OFFERED', 'There is no final price waiting for you on this order (it may have been revised); reload');
  }
  const cond = "EXISTS (SELECT 1 FROM orders o JOIN order_price_offers f ON f.order_no = o.order_no AND f.version = o.price_version WHERE o.order_no = ?1 AND o.client_id = ?2 AND o.price_state = 'offered' AND LOWER(COALESCE(o.status, '')) <> 'cancelled' AND f.id = ?3 AND f.status = 'offered')";
  const binds = [row.order_no, row.client_id, offer.id];
  try {
    await db.batch([
      guardStmt(db, cond, binds),
      rdxBind(db, "UPDATE order_price_offers SET status = 'questioned', decided_by = ?4, decided_at = ?5, reason = ?6 WHERE id = ?3 AND order_no = ?1 AND status = 'offered'",
        [...binds, String(actor.id), ts, reason]),
      rdxBind(db, "UPDATE orders SET price_state = 'questioned', status_updated_at = ?4 WHERE order_no = ?1 AND client_id = ?2 AND price_state = 'offered'", [...binds, ts]),
      auditStatement(db, {
        at: ts, actorKind: actor.kind || 'client_user', actorId: String(actor.id), clientId: row.client_id, entity: 'order', entityId: row.order_no, action: 'order.price_question',
        before: { priceState: 'offered' }, after: { version: Number(offer.version), reasonLength: reason.length },
      }, "EXISTS (SELECT 1 FROM orders WHERE order_no = ?12 AND price_state = 'questioned')", [row.order_no]),
      guardStmt(db, "EXISTS (SELECT 1 FROM orders WHERE order_no = ?1 AND price_state = 'questioned')", [row.order_no]),
    ]);
  } catch (e) {
    if (isBatchGuardError(e)) throw await offerGone(db, row.order_no);
    throw e;
  }
  if (row.project_no) await logActivity(db, row.project_no, args?.actorName || 'Client', 'price_questioned', `Price questioned for ${row.order_no}`, 'client');
  return { ok: true, orderNo: row.order_no, message: 'Sent back to Cyndi' };
}

const offerOut = (o) => ({
  id: Number(o.id), version: Number(o.version), status: o.status, goods: round2(o.goods), fees: round2(o.fees), shipping: round2(o.shipping),
  total: round2(o.total), estimateTotal: round2(o.estimate_total), offeredBy: String(o.offered_by || ''), offeredAt: String(o.offered_at || ''),
  decidedBy: o.decided_by == null ? null : String(o.decided_by), decidedAt: o.decided_at || null, reason: o.reason || null,
});
/** Offers of one order, newest first (the admin sees all of them). */
export async function listOffers(db, orderNo) {
  await ensureOrderPricingSchema(db);
  const res = await db.prepare('SELECT * FROM order_price_offers WHERE order_no = ?1 ORDER BY version DESC').bind(String(orderNo)).all();
  return (res.results || []).map(offerOut);
}
/** Offers of several orders: Map(order_no -> [offer, newest first]). */
export async function offersByOrder(db, orderNos) {
  const out = new Map();
  if (!orderNos.length) return out;
  await ensureOrderPricingSchema(db);
  for (let i = 0; i < orderNos.length; i += 80) {
    const part = orderNos.slice(i, i + 80);
    const res = await db.prepare(`SELECT * FROM order_price_offers WHERE order_no IN (${part.map((_, k) => `?${k + 1}`).join(',')}) ORDER BY order_no, version DESC`).bind(...part).all();
    for (const o of res.results || []) { if (!out.has(o.order_no)) out.set(o.order_no, []); out.get(o.order_no).push(offerOut(o)); }
  }
  return out;
}

/**
 * What the client sees of the price of one order. `row` has price_state, price_version, shipping_charge; `offers` newest first.
 * Everyone with project access gets the state and its text; amounts need price.view (`canPrice`); the final price of an open offer
 * only goes to a member who may accept it (`canConfirm`). The estimate is the goods total (quantity x unit price) and never changes.
 */
export function priceView(row, offers, { canConfirm = false, canPrice = false } = {}) {
  const state = PRICE_STATES_OK.has(row.price_state) ? row.price_state : 'fixed';
  const out = { state, stateLabel: PRICE_STATE_LABEL[state], estimate: state === 'estimate' || state === 'offered' || state === 'questioned' };
  const latest = (offers || [])[0] || null;
  if (state === 'offered' && latest && latest.status === 'offered') {
    out.offerId = latest.id; out.version = latest.version; out.offeredAt = latest.offeredAt;
    if (canConfirm && canPrice) out.offer = { goods: latest.goods, fees: latest.fees, shipping: latest.shipping, total: latest.total, estimateTotal: latest.estimateTotal, difference: round2(latest.total - latest.estimateTotal) };
  }
  if (state === 'questioned') {
    const q = (offers || []).find((o) => o.status === 'questioned');
    if (q) out.question = { reason: q.reason || '', at: q.decidedAt, version: q.version };
  }
  if (state === 'accepted') {
    const a = (offers || []).find((o) => o.status === 'accepted');
    if (a) { out.acceptedAt = a.decidedAt; out.acceptedBy = a.decidedBy; out.version = a.version; out.offerId = a.id; }
  }
  return out;
}
const PRICE_STATES_OK = new Set(['fixed', 'estimate', 'offered', 'questioned', 'accepted']);
