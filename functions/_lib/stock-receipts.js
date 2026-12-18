// Stock receipts: a Cyndi admin counts the goods of a purchase order (ORD-) into the warehouse (migration 0028).
//
//   receiveStock(db, { username, body, now? })      validates, then writes ONE db.batch (receipt rows, stock, ledger, audit); returns the receipt
//   getReceiveForm(db, orderNo)                     the data of the Receive form (lines with ordered / arrived / remaining, past receipts)
//   waitingReceipts(db, { clientId })               orders still to receive, delivered first
//   receiptHistory(db, { clientId, q })             newest receipts
//   receiptSummaries(db, orderRows)                 Map orderNo -> { state, arrived, ordered, remaining } (the tag of the admin order list)
//   clientInventory(db, clientId)                   what the client Portal shows: stock per variant with the goods on the way (no history, no discrepancy, no money)
//
// Rules (design 3.6): remaining = ordered - (good + damaged) of earlier receipts, per product + colour + size. Damaged goods did arrive.
// A line may not go over without the admin ticking "Accept extra" (checked here and again inside the batch). One request key = one receipt.
// Marking an order Delivered never writes here: a receipt is always a manual confirm (decision 4). Nothing is back-filled (decision 5).
// Stock is per client through showcase_products.client_id (decision 1): a product with another client, or none, is refused.
// The receipt state is derived, never stored. Names use `rcp` / `Receipt` prefixes (Pages bundles _lib modules into one namespace).
import { auditStatement } from './audit.js';
import { guardStmt, isBatchGuardError, rdxBind } from './batch-guard.js';
import { invClassifyError, invSkuCode, invSkuProductPart } from './inventory.js';
import { lowerStatus } from './order-progress.js';
import { ensureOrderPricingSchema } from './order-pricing-schema.js';
import { parseLines } from './project-orders.js';
import { expireDueReservations } from './redemption.js';
import { TRACKING_FROM_KEY, ensureStockReceiptSchema } from './stock-receipt-schema.js';

export const RECEIVABLE_STATUSES = Object.freeze(['shipped', 'in_transit', 'delivered']);
export const RECEIPT_STATE_LABEL = Object.freeze({ not_received: 'Not received', partly: 'Partly received', received: 'Received' });
export const RECEIPT_ORDER_NO_RE = /^ORD-[0-9A-Z-]{3,40}$/;
export const REQUEST_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_QTY = 100000;
const MAX_LINES = 100;
const MAX_NOTE = 500;
const MAX_WAITING = 200;
const MAX_HISTORY = 100;
const PORTAL_PAGE = 200; // orders read per page for the on-the-way totals: the totals run over all pages
const WAITING_PAGE = 600;
const IN_CHUNK = 80; // D1 binds at most 100 values per statement
const RECEIVE_ATTEMPTS = 3;
const DAY_MS = 86400000;

export class ReceiptError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
const fail = (status, code, message, details) => new ReceiptError(status, code, message, details);
const marks = (list, from = 1) => list.map((_, i) => `?${i + from}`).join(',');
const chunksOf = (list, size = IN_CHUNK) => { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; };
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const keyOf = (productId, colorId, size) => JSON.stringify([productId, colorId || '', size || '']);
const isMissingTable = (e) => /no such table|no such column/i.test(String(e?.message || e));

// ---- The lines of an order --------------------------------------------------------------------------------------------------------

/** Map key -> { productId, colorId, size, name, color, ordered } from an order's items_json (lines without a product id cannot be received). */
export function rcpOrderLines(itemsJson) {
  const out = new Map();
  for (const l of parseLines(itemsJson)) {
    if (!l.productId || l.qty <= 0) continue;
    const k = keyOf(l.productId, l.colorId, l.size);
    const prev = out.get(k);
    if (prev) prev.ordered += l.qty;
    else out.set(k, { key: k, productId: l.productId, colorId: l.colorId || '', size: l.size || '', name: l.name, color: l.color, ordered: l.qty });
  }
  return out;
}

/** receiptState for one order. `arrived` is Map key -> pieces counted (good + damaged); `closed`: a receipt closed it short. Pure. */
export function rcpStateOf({ status, statusUpdatedAt }, lines, arrived, { receipts = 0, closed = false } = {}, trackingFrom = null) {
  let ordered = 0;
  let got = 0;
  let remaining = 0;
  for (const l of lines.values()) {
    const a = arrived.get(l.key) || 0;
    ordered += l.ordered;
    remaining += Math.max(0, l.ordered - a);
  }
  for (const a of arrived.values()) got += a;
  const st = lowerStatus(status);
  // delivered before go-live and never received: not tracked (decision 5, no back-fill)
  const untracked = !receipts && st === 'delivered' && !!trackingFrom && String(statusUpdatedAt || '') < trackingFrom;
  const base = { arrived: got, ordered, remaining, untracked };
  if (!receipts) {
    if (!RECEIVABLE_STATUSES.includes(st) || untracked) return { state: 'none', ...base };
    return { state: 'not_received', ...base };
  }
  if (closed || remaining === 0) return { state: 'received', ...base };
  return { state: 'partly', ...base };
}

async function trackingFromOf(db) {
  try {
    const row = await db.prepare('SELECT value FROM stock_settings WHERE key = ?1').bind(TRACKING_FROM_KEY).first();
    return row?.value ? String(row.value) : null;
  } catch (e) {
    if (isMissingTable(e)) return null;
    throw e;
  }
}

/** { arrived: Map orderNo -> Map key -> pieces, meta: Map orderNo -> { receipts, closed } } for the given orders: 2 statements per 80 orders. */
async function receiptTotals(db, orderNos) {
  const arrived = new Map();
  const meta = new Map();
  if (!orderNos.length) return { arrived, meta };
  try {
    for (const part of chunksOf(orderNos)) {
      const [lines, heads] = await db.batch([
        db.prepare(`SELECT order_no, product_id, color_id, size, SUM(good_qty + damaged_qty) AS n FROM stock_receipt_lines
          WHERE order_no IN (${marks(part)}) GROUP BY order_no, product_id, color_id, size`).bind(...part),
        db.prepare(`SELECT order_no, COUNT(*) AS n, MAX(closes_short) AS closed FROM stock_receipts
          WHERE order_no IN (${marks(part)}) GROUP BY order_no`).bind(...part),
      ]);
      for (const r of lines.results || []) {
        if (!arrived.has(r.order_no)) arrived.set(r.order_no, new Map());
        arrived.get(r.order_no).set(keyOf(r.product_id, r.color_id, r.size), num(r.n));
      }
      for (const r of heads.results || []) meta.set(r.order_no, { receipts: num(r.n), closed: num(r.closed) === 1 });
    }
  } catch (e) {
    if (!isMissingTable(e)) throw e; // a database without receipts: nothing has been received
  }
  return { arrived, meta };
}

/** True when at least one receipt exists for the order (a database without the receipt tables has none). */
export async function orderHasReceipts(db, orderNo) {
  try {
    return !!(await db.prepare('SELECT 1 AS n FROM stock_receipts WHERE order_no = ?1 LIMIT 1').bind(orderNo).first());
  } catch (e) {
    if (isMissingTable(e)) return false;
    throw e;
  }
}
/** Map orderNo -> { state, arrived, ordered, remaining } for order rows ({ order_no, status, items_json, status_updated_at }). */
export async function receiptSummaries(db, orderRows) {
  const out = new Map();
  if (!orderRows.length) return out;
  await ensureStockReceiptSchema(db);
  const nos = orderRows.map((r) => r.order_no);
  const [totals, from] = await Promise.all([receiptTotals(db, nos), trackingFromOf(db)]);
  for (const r of orderRows) {
    const lines = rcpOrderLines(r.items_json);
    out.set(r.order_no, rcpStateOf({ status: r.status, statusUpdatedAt: r.status_updated_at }, lines,
      totals.arrived.get(r.order_no) || new Map(), totals.meta.get(r.order_no) || {}, from));
  }
  return out;
}

// ---- Validation -------------------------------------------------------------------------------------------------------------------

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const wholeQty = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_QTY;
const todayUtc = (now) => new Date(now).toISOString().slice(0, 10);

/** The body of POST /api/admin/receipts -> a clean request, or throws ReceiptError 400. `orderCreated` is the order's created_at (ISO). */
export function parseReceiveBody(body, now = Date.now()) {
  if (!isObj(body)) throw fail(400, 'BAD_BODY', 'Invalid request');
  const orderNo = typeof body.orderNo === 'string' ? body.orderNo.trim() : '';
  if (!RECEIPT_ORDER_NO_RE.test(orderNo)) throw fail(400, 'BAD_ORDER_NO', 'Invalid order number');
  const requestKey = typeof body.requestKey === 'string' ? body.requestKey : '';
  if (!REQUEST_KEY_RE.test(requestKey)) throw fail(400, 'BAD_REQUEST_KEY', 'Invalid request key');
  let receivedOn = todayUtc(now);
  if (body.receivedOn !== undefined && body.receivedOn !== null && body.receivedOn !== '') {
    const d = typeof body.receivedOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.receivedOn) ? Date.parse(`${body.receivedOn}T00:00:00Z`) : NaN;
    if (!Number.isFinite(d) || new Date(d).toISOString().slice(0, 10) !== body.receivedOn || d > now + DAY_MS) throw fail(400, 'BAD_DATE', 'Invalid date');
    receivedOn = body.receivedOn;
  }
  let note = null;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string') throw fail(400, 'BAD_NOTE', 'The note must be text');
    note = body.note.trim();
    if (note.length > MAX_NOTE) throw fail(400, 'BAD_NOTE', `The note is too long (max ${MAX_NOTE})`);
    note = note || null;
  }
  if (body.closeShort !== undefined && typeof body.closeShort !== 'boolean') throw fail(400, 'BAD_BODY', 'closeShort must be true or false');
  let shipmentId = null;
  if (body.shipmentId !== undefined && body.shipmentId !== null) {
    if (!Number.isInteger(body.shipmentId) || body.shipmentId < 1) throw fail(400, 'BAD_SHIPMENT', 'Invalid shipment');
    shipmentId = body.shipmentId;
  }
  // closing an order short needs no new quantity: the lines may then be empty (or all zero)
  if (!Array.isArray(body.lines) || (body.lines.length < 1 && body.closeShort !== true) || body.lines.length > MAX_LINES) throw fail(400, 'BAD_LINES', `Send 1 to ${MAX_LINES} lines`);
  const seen = new Set();
  const lines = [];
  for (const raw of body.lines) {
    if (!isObj(raw)) throw fail(400, 'BAD_LINES', 'Invalid line');
    const productId = typeof raw.productId === 'string' ? raw.productId : '';
    const colorId = raw.colorId === undefined || raw.colorId === null ? '' : raw.colorId;
    const size = raw.size === undefined || raw.size === null ? '' : raw.size;
    if (!productId || productId.length > 100 || typeof colorId !== 'string' || typeof size !== 'string' || colorId.length > 80 || size.length > 40) {
      throw fail(400, 'BAD_LINES', 'Invalid line');
    }
    const good = raw.good === undefined ? 0 : raw.good;
    const damaged = raw.damaged === undefined ? 0 : raw.damaged;
    if (!wholeQty(good) || !wholeQty(damaged)) throw fail(400, 'BAD_QUANTITY', 'A quantity must be a whole number of pieces');
    if (raw.overOk !== undefined && typeof raw.overOk !== 'boolean') throw fail(400, 'BAD_LINES', 'Invalid line');
    const key = keyOf(productId, colorId, size);
    if (seen.has(key)) throw fail(400, 'BAD_LINES', 'The same line is listed twice');
    seen.add(key);
    if (good + damaged === 0) continue; // zero lines are not stored
    lines.push({ key, productId, colorId, size, good, damaged, overOk: raw.overOk === true });
  }
  if (!lines.length && body.closeShort !== true) throw fail(400, 'BAD_QUANTITY', 'Enter a quantity for at least one line');
  if (!lines.length && !note) throw fail(400, 'BAD_NOTE', 'Give the reason for closing the order as short');
  return { orderNo, requestKey, receivedOn, note, closeShort: body.closeShort === true, shipmentId, lines };
}

// ---- Reads of one order -----------------------------------------------------------------------------------------------------------

async function loadOrder(db, orderNo) {
  return db.prepare(`SELECT order_no, status, items_json, client_id, project_no, created_at, status_updated_at FROM orders
    WHERE order_no = ?1`).bind(orderNo).first();
}

async function loadProducts(db, ids) {
  const out = new Map();
  if (!ids.length) return out;
  for (const part of chunksOf(ids)) {
    const res = await db.prepare(`SELECT id, sku, name, colors_json, sizes_json, client_id, image FROM showcase_products
      WHERE id IN (${marks(part)})`).bind(...part).all();
    for (const r of res.results || []) out.set(r.id, r);
  }
  return out;
}

const parseJsonArray = (raw) => { try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

async function loadStockRows(db, ids) {
  const out = new Map();
  if (!ids.length) return { byKey: out };
  for (const part of chunksOf(ids)) {
    const res = await db.prepare(`SELECT sku, product_id, color_id, size, available, reserved, damaged FROM inventory
      WHERE product_id IN (${marks(part)})`).bind(...part).all();
    for (const r of res.results || []) out.set(keyOf(r.product_id, r.color_id, r.size), r);
  }
  return { byKey: out };
}

async function takenSkus(db, prefixes) {
  const taken = new Set();
  for (const p of prefixes) {
    const res = await db.prepare('SELECT sku FROM inventory WHERE instr(sku, ?1) = 1').bind(p).all();
    for (const r of res.results || []) taken.add(r.sku);
  }
  return taken;
}

/** Receipts of one order, newest first, with their lines (the admin sees damaged and over). */
async function receiptsOfOrder(db, orderNo) {
  const [heads, lines] = await db.batch([
    db.prepare(`SELECT id, receipt_no, received_on, received_by, closes_short, has_discrepancy, note, created_at, shipment_id
      FROM stock_receipts WHERE order_no = ?1 ORDER BY id DESC`).bind(orderNo),
    db.prepare(`SELECT receipt_id, product_id, color_id, size, sku, ordered_qty, good_qty, damaged_qty, over_ok
      FROM stock_receipt_lines WHERE order_no = ?1 ORDER BY id`).bind(orderNo),
  ]);
  const by = new Map();
  for (const l of lines.results || []) {
    if (!by.has(l.receipt_id)) by.set(l.receipt_id, []);
    by.get(l.receipt_id).push({ productId: l.product_id, colorId: l.color_id, size: l.size, sku: l.sku, ordered: l.ordered_qty, good: l.good_qty, damaged: l.damaged_qty, overOk: l.over_ok === 1 });
  }
  return (heads.results || []).map((r) => ({
    receiptNo: r.receipt_no, receivedOn: r.received_on, receivedBy: r.received_by, closesShort: r.closes_short === 1, hasDiscrepancy: r.has_discrepancy === 1,
    note: r.note || '', createdAt: r.created_at, shipmentId: r.shipment_id ?? null, lines: by.get(r.id) || [],
    good: (by.get(r.id) || []).reduce((n, l) => n + l.good, 0), damaged: (by.get(r.id) || []).reduce((n, l) => n + l.damaged, 0),
  }));
}

/** GET /api/admin/receipts?orderNo=: the data of the Receive form, or null for an unknown order. */
export async function getReceiveForm(db, orderNo) {
  await ensureStockReceiptSchema(db);
  const order = await loadOrder(db, orderNo);
  if (!order) return null;
  const status = lowerStatus(order.status);
  const lines = rcpOrderLines(order.items_json);
  const [totals, from, receipts] = await Promise.all([receiptTotals(db, [orderNo]), trackingFromOf(db), receiptsOfOrder(db, orderNo)]);
  const arrived = totals.arrived.get(orderNo) || new Map();
  const meta = totals.meta.get(orderNo) || {};
  const summary = rcpStateOf({ status, statusUpdatedAt: order.status_updated_at }, lines, arrived, meta, from);
  const products = await loadProducts(db, [...new Set([...lines.values()].map((l) => l.productId))]);
  const stock = (await loadStockRows(db, [...products.keys()])).byKey;
  let blocked = '';
  let blockedCode = '';
  if (status === 'cancelled') { blocked = 'This order is cancelled.'; blockedCode = 'ORDER_NOT_RECEIVABLE'; }
  else if (!RECEIVABLE_STATUSES.includes(status)) { blocked = 'Available once the order is shipped'; blockedCode = 'ORDER_NOT_RECEIVABLE'; }
  else if (meta.closed) { blocked = 'This order was closed as short; nothing more will be received.'; blockedCode = 'ORDER_CLOSED'; }
  else if (order.client_id == null) { blocked = 'This order has no client.'; blockedCode = 'ORDER_NOT_RECEIVABLE'; }
  const out = [...lines.values()].map((l) => {
    const p = products.get(l.productId);
    const a = arrived.get(l.key) || 0;
    const row = stock.get(l.key);
    return {
      productId: l.productId, colorId: l.colorId, size: l.size, name: l.name, colour: l.color, sizeLabel: l.size,
      ordered: l.ordered, arrived: a, remaining: Math.max(0, l.ordered - a), tracked: !!row, onHand: row ? num(row.available) : null,
      clientOk: !!p && p.client_id != null && Number(p.client_id) === Number(order.client_id),
    };
  });
  return {
    order: { orderNo, status, clientId: order.client_id == null ? null : Number(order.client_id), projectNo: order.project_no || '' },
    canReceive: !blocked, blocked, blockedCode,
    receiptState: summary.state, receiptLabel: RECEIPT_STATE_LABEL[summary.state] || '',
    ordered: summary.ordered, arrived: summary.arrived, remaining: summary.remaining,
    lines: out, receipts,
  };
}

// ---- The write --------------------------------------------------------------------------------------------------------------------

const rcpNo = (orderNo, seq) => `RCV-${orderNo.slice(4)}-${seq}`;
const GUARD_COND = `EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?1 AND o.client_id = ?2 AND lower(o.status) IN ('shipped', 'in_transit', 'delivered'))
  AND NOT EXISTS (SELECT 1 FROM stock_receipts r WHERE r.request_key = ?3 OR r.receipt_no = ?5)
  AND NOT EXISTS (SELECT 1 FROM stock_receipts r WHERE r.order_no = ?1 AND r.closes_short = 1)
  AND NOT EXISTS (SELECT 1 FROM json_each(?4) j WHERE NOT EXISTS (
    SELECT 1 FROM showcase_products p WHERE p.id = json_extract(j.value, '$.productId') AND p.client_id = ?2))
  AND NOT EXISTS (SELECT 1 FROM json_each(?4) j WHERE json_extract(j.value, '$.overOk') = 0
    AND COALESCE((SELECT SUM(l.good_qty + l.damaged_qty) FROM stock_receipt_lines l WHERE l.order_no = ?1
      AND l.product_id = json_extract(j.value, '$.productId') AND l.color_id = json_extract(j.value, '$.colorId')
      AND l.size = json_extract(j.value, '$.size')), 0) + json_extract(j.value, '$.good') + json_extract(j.value, '$.damaged')
      > json_extract(j.value, '$.ordered'))`;

function buildReceiptBatch(db, { order, req, rows, receiptNo, username, now, flags }) {
  const payload = JSON.stringify(rows.map((r) => ({
    productId: r.productId, colorId: r.colorId, size: r.size, sku: r.sku, ordered: r.ordered, good: r.good, damaged: r.damaged, overOk: r.overOk ? 1 : 0,
  })));
  const actor = `admin:${username}`;
  const guardBinds = [order.order_no, Number(order.client_id), req.requestKey, payload, receiptNo];
  const variant = `i.product_id = json_extract(j.value, '$.productId') AND i.color_id = json_extract(j.value, '$.colorId') AND i.size = json_extract(j.value, '$.size')`;
  const rid = '(SELECT id FROM stock_receipts WHERE receipt_no = ?2)';
  return [
    guardStmt(db, GUARD_COND, guardBinds),
    rdxBind(db, `INSERT INTO stock_receipts (receipt_no, request_key, order_no, client_id, project_no, shipment_id, received_on, received_by,
        closes_short, has_discrepancy, note, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
    [receiptNo, req.requestKey, order.order_no, Number(order.client_id), order.project_no || null, req.shipmentId, req.receivedOn, actor,
      flags.closesShort ? 1 : 0, flags.discrepancy ? 1 : 0, req.note, now]),
    // a variant that is not tracked yet gets a stock row, hidden from the Catalog and Showcase (design 3.7); an existing row keeps its flag
    rdxBind(db, `INSERT INTO inventory (sku, product_id, color_id, size, available, reserved, incoming, damaged, created_by, created_at, updated_at, catalog_hidden)
      SELECT json_extract(j.value, '$.sku'), json_extract(j.value, '$.productId'), json_extract(j.value, '$.colorId'), json_extract(j.value, '$.size'),
        0, 0, 0, 0, 'receipt', ?2, ?2, 1 FROM json_each(?1) j
      WHERE NOT EXISTS (SELECT 1 FROM inventory i WHERE ${variant})`, [payload, now]),
    rdxBind(db, `INSERT INTO stock_receipt_lines (receipt_id, order_no, product_id, color_id, size, sku, ordered_qty, good_qty, damaged_qty, over_ok)
      SELECT ${rid}, ?3, json_extract(j.value, '$.productId'), json_extract(j.value, '$.colorId'), json_extract(j.value, '$.size'),
        (SELECT i.sku FROM inventory i WHERE ${variant}), json_extract(j.value, '$.ordered'), json_extract(j.value, '$.good'),
        json_extract(j.value, '$.damaged'), json_extract(j.value, '$.overOk') FROM json_each(?1) j`, [payload, receiptNo, order.order_no]),
    rdxBind(db, `WITH n AS (SELECT json_extract(value, '$.productId') AS pid, json_extract(value, '$.colorId') AS cid, json_extract(value, '$.size') AS sz,
        json_extract(value, '$.good') AS good, json_extract(value, '$.damaged') AS dmg FROM json_each(?1))
      UPDATE inventory SET
        available = available + (SELECT n.good FROM n WHERE n.pid = inventory.product_id AND n.cid = inventory.color_id AND n.sz = inventory.size),
        damaged = damaged + (SELECT n.dmg FROM n WHERE n.pid = inventory.product_id AND n.cid = inventory.color_id AND n.sz = inventory.size),
        updated_at = ?2
      WHERE EXISTS (SELECT 1 FROM n WHERE n.pid = inventory.product_id AND n.cid = inventory.color_id AND n.sz = inventory.size)`, [payload, now]),
    rdxBind(db, `INSERT INTO inventory_movements (sku, type, d_available, d_reserved, d_incoming, d_damaged, available_after, reserved_after, incoming_after,
        damaged_after, reason, ref_order_no, actor, created_at, receipt_id)
      SELECT i.sku, 'receive', l.good_qty, 0, 0, l.damaged_qty, i.available, i.reserved, i.incoming, i.damaged, ?2, ?3, ?4, ?5, l.receipt_id
      FROM stock_receipt_lines l JOIN inventory i ON i.sku = l.sku WHERE l.receipt_id = (SELECT id FROM stock_receipts WHERE receipt_no = ?1)`,
    [receiptNo, `Receipt ${receiptNo}`, order.order_no, actor, now]),
    auditStatement(db, {
      at: now, actorKind: 'cyndi_admin', actorId: username, clientId: Number(order.client_id), entity: 'stock_receipt', entityId: receiptNo,
      action: 'stock.receive',
      after: { order: order.order_no, lines: rows.length, good: flags.totalGood, damaged: flags.totalDamaged, short: flags.short, over: flags.over, closesShort: flags.closesShort },
    }, 'EXISTS (SELECT 1 FROM stock_receipts WHERE receipt_no = ?12)', [receiptNo]),
    guardStmt(db, 'EXISTS (SELECT 1 FROM stock_receipts WHERE receipt_no = ?1)', [receiptNo]),
  ];
}

function receiptReply(summary, receipt) {
  return {
    receipt,
    order: { receiptState: summary.state, receiptLabel: RECEIPT_STATE_LABEL[summary.state] || '', arrived: summary.arrived, ordered: summary.ordered, remaining: summary.remaining },
  };
}

async function loadReceiptByKey(db, requestKey) {
  const head = await db.prepare('SELECT id, receipt_no, order_no, received_on, closes_short FROM stock_receipts WHERE request_key = ?1').bind(requestKey).first();
  if (!head) return null;
  const lines = (await db.prepare(`SELECT product_id, color_id, size, sku, good_qty, damaged_qty FROM stock_receipt_lines WHERE receipt_id = ?1 ORDER BY id`)
    .bind(head.id).all()).results || [];
  return {
    receiptNo: head.receipt_no, orderNo: head.order_no, receivedOn: head.received_on, closesShort: head.closes_short === 1,
    lines: lines.map((l) => ({ productId: l.product_id, colorId: l.color_id, size: l.size, sku: l.sku, good: l.good_qty, damaged: l.damaged_qty })),
    totals: { good: lines.reduce((n, l) => n + l.good_qty, 0), damaged: lines.reduce((n, l) => n + l.damaged_qty, 0) },
  };
}

// A replay is only the same request when the lines, the date (when one was sent) and the close-short choice match the saved receipt.
function sameReceiptRequest(saved, req, body) {
  if (body.receivedOn && body.receivedOn !== saved.receivedOn) return false;
  if (saved.closesShort && !req.closeShort) return false;
  const saw = new Map(saved.lines.map((l) => [keyOf(l.productId, l.colorId, l.size), l]));
  if (saw.size !== req.lines.length) return false;
  return req.lines.every((l) => { const o = saw.get(l.key); return o && o.good === l.good && o.damaged === l.damaged; });
}
async function summaryOf(db, orderNo) {
  const order = await loadOrder(db, orderNo);
  const totals = await receiptTotals(db, [orderNo]);
  return rcpStateOf({ status: order?.status, statusUpdatedAt: order?.status_updated_at }, rcpOrderLines(order?.items_json), totals.arrived.get(orderNo) || new Map(),
    totals.meta.get(orderNo) || {}, await trackingFromOf(db));
}

/**
 * Confirm one receipt. Returns { replayed, status, receipt, order }. Throws ReceiptError (400 validation, 404, 409 rules, 503 RETRY / NEEDS_MIGRATION).
 * `username` is the admin session name. Nothing is written unless every check passes; the batch is atomic.
 */
export async function receiveStock(db, { username, body, now = Date.now() }) {
  const req = parseReceiveBody(body, now);
  await ensureStockReceiptSchema(db);
  const stamp = new Date(now).toISOString();
  for (let attempt = 1; attempt <= RECEIVE_ATTEMPTS; attempt++) {
    const replay = await loadReceiptByKey(db, req.requestKey);
    if (replay) {
      if (replay.orderNo !== req.orderNo) throw fail(409, 'REQUEST_KEY_USED', 'This request key belongs to another receipt');
      if (!sameReceiptRequest(replay, req, body)) throw fail(409, 'REQUEST_CONFLICT', 'This request key was already used for a receipt with different content');
      return { replayed: true, status: 200, ...receiptReply(await summaryOf(db, req.orderNo), replay) };
    }
    const order = await loadOrder(db, req.orderNo);
    if (!order) throw fail(404, 'NOT_FOUND', 'Order not found');
    const status = lowerStatus(order.status);
    if (!RECEIVABLE_STATUSES.includes(status) || order.client_id == null) {
      throw fail(409, 'ORDER_NOT_RECEIVABLE', status === 'cancelled' ? 'This order is cancelled' : 'Goods can be received once the order is shipped');
    }
    if (String(order.created_at || '').slice(0, 10) > req.receivedOn) throw fail(400, 'BAD_DATE', 'The date is before the order was placed');
    const orderLines = rcpOrderLines(order.items_json);
    const [totals, past] = await Promise.all([receiptTotals(db, [req.orderNo]), db.prepare('SELECT COUNT(*) AS n FROM stock_receipts WHERE order_no = ?1').bind(req.orderNo).first()]);
    const meta = totals.meta.get(req.orderNo) || {};
    if (meta.closed) throw fail(409, 'ORDER_CLOSED', 'This order was closed as short');
    // a short close without a new quantity only follows an earlier receipt; the first receipt needs goods
    if (!req.lines.length && !num(past?.n)) throw fail(400, 'BAD_QUANTITY', 'Enter a quantity for at least one line');
    const arrived = totals.arrived.get(req.orderNo) || new Map();
    if (req.shipmentId !== null) {
      let ok = null;
      try { ok = await db.prepare('SELECT id FROM shipments WHERE id = ?1 AND order_no = ?2').bind(req.shipmentId, req.orderNo).first(); } catch (e) { if (!isMissingTable(e)) throw e; }
      if (!ok) throw fail(400, 'BAD_SHIPMENT', 'This shipment does not belong to the order');
    }
    for (const l of req.lines) if (!orderLines.has(l.key)) throw fail(400, 'UNKNOWN_LINE', 'A line is not part of this order', { productIds: [l.productId] });
    // scoping (decision 1): every product must belong to the order's client
    const products = await loadProducts(db, [...new Set(req.lines.map((l) => l.productId))]);
    const bad = [...new Set(req.lines.filter((l) => {
      const p = products.get(l.productId);
      return !p || p.client_id == null || Number(p.client_id) !== Number(order.client_id);
    }).map((l) => l.productId))];
    if (bad.length) {
      console.warn('stock receipt: product client mismatch', req.orderNo, bad.slice(0, 10).join(','));
      throw fail(409, 'PRODUCT_CLIENT_MISMATCH', 'A product of this order does not belong to the order\'s client', { productIds: bad.slice(0, 20) });
    }
    // over-receipt guard
    const over = [];
    for (const l of req.lines) {
      const ol = orderLines.get(l.key);
      const a = arrived.get(l.key) || 0;
      l.ordered = ol.ordered;
      l.isOver = a + l.good + l.damaged > ol.ordered;
      if (l.isOver && !l.overOk) over.push({ productId: l.productId, colorId: l.colorId, size: l.size, remaining: Math.max(0, ol.ordered - a) });
      if (!l.isOver) l.overOk = false;
    }
    if (over.length) throw fail(409, 'OVER_RECEIPT', 'More than ordered. Tick Accept extra or lower the number.', { lines: over });
    // stock rows: existing ones are used, the others get a new sku (the variant must exist in the product)
    const stock = (await loadStockRows(db, [...products.keys()])).byKey;
    const prefixes = [...new Set([...products.values()].map((p) => invSkuProductPart(p)))];
    const taken = await takenSkus(db, prefixes);
    for (const l of req.lines) {
      const row = stock.get(l.key);
      if (row) { l.sku = row.sku; continue; }
      const p = products.get(l.productId);
      const colours = parseJsonArray(p.colors_json);
      const sizes = parseJsonArray(p.sizes_json).filter((s) => typeof s === 'string');
      const colour = colours.length ? colours.find((c) => c && typeof c === 'object' && c.id === l.colorId) : null;
      const okColour = colours.length ? !!colour : l.colorId === '';
      const okSize = sizes.length ? sizes.includes(l.size) : l.size === '';
      // Custom variants are bound to the exact key in the stored purchase order, never to a submitted label.
      const external = (!okColour || !okSize) && parseJsonArray(order.items_json).find(x => x?.offlineVariant === true &&
        x.productId === l.productId && x.colorId === l.colorId && x.size === l.size);
      if ((!okColour || !okSize) && !external) throw fail(409, 'VARIANT_NOT_IN_PRODUCT', 'A variant of this order is no longer part of its product', { productIds: [l.productId] });
      l.sku = invSkuCode(p, colour || (external ? { name: external.color, id: l.colorId } : null), l.size, taken);
      taken.add(l.sku);
    }
    // flags
    let remainingAfter = 0;
    for (const ol of orderLines.values()) {
      const l = req.lines.find((x) => x.key === ol.key);
      remainingAfter += Math.max(0, ol.ordered - (arrived.get(ol.key) || 0) - (l ? l.good + l.damaged : 0));
    }
    if (!req.lines.length && remainingAfter <= 0) throw fail(409, 'NOTHING_TO_CLOSE', 'Everything ordered has arrived; there is nothing to close');
    const closesShort = req.closeShort && remainingAfter > 0;
    const totalGood = req.lines.reduce((n, l) => n + l.good, 0);
    const totalDamaged = req.lines.reduce((n, l) => n + l.damaged, 0);
    const anyOver = req.lines.some((l) => l.overOk);
    const flags = { closesShort, short: closesShort, over: anyOver, discrepancy: totalDamaged > 0 || anyOver || closesShort, totalGood, totalDamaged };
    const receiptNo = rcpNo(req.orderNo, num(past?.n) + 1);
    try {
      await db.batch(buildReceiptBatch(db, { order, req, rows: req.lines, receiptNo, username, now: stamp, flags }));
    } catch (e) {
      if (isBatchGuardError(e)) {
        console.warn('stock receipt: guard failed', req.orderNo);
        if (attempt < RECEIVE_ATTEMPTS && await loadReceiptByKey(db, req.requestKey)) continue; // our own earlier try went through
        throw fail(409, 'STALE_VERSION', 'The order changed meanwhile. Reload and check the numbers again.');
      }
      const kind = invClassifyError(e);
      if (kind === 'duplicate' || /UNIQUE constraint failed: stock_receipts\./.test(String(e?.message))) {
        if (attempt < RECEIVE_ATTEMPTS) continue;
        throw fail(503, 'RETRY', 'Please try again');
      }
      if (kind === 'missing_table' || /no such table: stock_receipt/.test(String(e?.message))) throw fail(503, 'NEEDS_MIGRATION', 'Run migration 0028 first');
      console.error('stock receipt failed:', String(e?.message || e).slice(0, 160));
      throw fail(500, 'SERVER_ERROR', 'Could not save the receipt');
    }
    const saved = await loadReceiptByKey(db, req.requestKey);
    return { replayed: false, status: 201, ...receiptReply(await summaryOf(db, req.orderNo), saved) };
  }
  throw fail(503, 'RETRY', 'Please try again');
}

// ---- Admin lists ------------------------------------------------------------------------------------------------------------------

/** Orders still to receive (status shipped / in transit / delivered, not fully received, not closed short, not untracked): delivered first. */
export async function waitingReceipts(db, { clientId = null } = {}) {
  await ensureStockReceiptSchema(db);
  const list = [];
  // Read in keyset pages (oldest status change first) and apply the receipt filter to every page, so old orders that need nothing never crowd out new ones.
  let afterAt = null;
  let afterNo = '';
  for (;;) {
    const binds = [];
    let where = "o.order_no LIKE 'ORD-%' AND lower(o.status) IN ('shipped', 'in_transit', 'delivered')";
    if (clientId !== null) { binds.push(clientId); where += ` AND o.client_id = ?${binds.length}`; }
    if (afterAt !== null) {
      binds.push(afterAt, afterNo);
      where += ` AND (COALESCE(o.status_updated_at, '') > ?${binds.length - 1} OR (COALESCE(o.status_updated_at, '') = ?${binds.length - 1} AND o.order_no > ?${binds.length}))`;
    }
    const rows = (await db.prepare(`SELECT o.order_no, o.status, o.items_json, o.project_no, o.client_id, o.status_updated_at, c.name AS client_name
      FROM orders o LEFT JOIN clients c ON c.id = o.client_id WHERE ${where} ORDER BY COALESCE(o.status_updated_at, '') ASC, o.order_no ASC LIMIT ${WAITING_PAGE}`).bind(...binds).all()).results || [];
    const sums = await receiptSummaries(db, rows);
    for (const r of rows) {
      const s = sums.get(r.order_no);
      if (!s || (s.state !== 'not_received' && s.state !== 'partly')) continue;
      list.push({
        orderNo: r.order_no, projectNo: r.project_no || '', clientId: r.client_id == null ? null : Number(r.client_id), clientName: r.client_name || '',
        status: lowerStatus(r.status), receiptState: s.state, receiptLabel: RECEIPT_STATE_LABEL[s.state], ordered: s.ordered, arrived: s.arrived, remaining: s.remaining,
        since: r.status_updated_at || '',
      });
    }
    if (rows.length < WAITING_PAGE) break;
    const last = rows[rows.length - 1];
    afterAt = last.status_updated_at || '';
    afterNo = last.order_no;
  }
  list.sort((a, b) => (a.status === 'delivered' ? 0 : 1) - (b.status === 'delivered' ? 0 : 1));
  return { orders: list.slice(0, MAX_WAITING), total: list.length, truncated: list.length > MAX_WAITING };
}

/** The newest receipts (admin: includes damaged and flags). `q` matches the receipt, order or project number with instr(). */
export async function receiptHistory(db, { clientId = null, q = '' } = {}) {
  await ensureStockReceiptSchema(db);
  const binds = [];
  const where = [];
  if (clientId !== null) { binds.push(clientId); where.push(`r.client_id = ?${binds.length}`); }
  const term = String(q || '').trim().slice(0, 40).toUpperCase();
  if (term) {
    binds.push(term);
    const n = binds.length;
    where.push(`(instr(upper(r.receipt_no), ?${n}) > 0 OR instr(upper(r.order_no), ?${n}) > 0 OR instr(upper(COALESCE(r.project_no, '')), ?${n}) > 0)`);
  }
  const res = await db.prepare(`SELECT r.receipt_no, r.order_no, r.project_no, r.client_id, c.name AS client_name, r.received_on, r.received_by, r.closes_short,
      r.has_discrepancy, r.note, r.created_at,
      (SELECT COALESCE(SUM(l.good_qty), 0) FROM stock_receipt_lines l WHERE l.receipt_id = r.id) AS good,
      (SELECT COALESCE(SUM(l.damaged_qty), 0) FROM stock_receipt_lines l WHERE l.receipt_id = r.id) AS damaged
    FROM stock_receipts r LEFT JOIN clients c ON c.id = r.client_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY r.id DESC LIMIT ${MAX_HISTORY}`).bind(...binds).all();
  return {
    receipts: (res.results || []).map((r) => ({
      receiptNo: r.receipt_no, orderNo: r.order_no, projectNo: r.project_no || '', clientId: Number(r.client_id), clientName: r.client_name || '',
      receivedOn: r.received_on, receivedBy: r.received_by, closesShort: r.closes_short === 1, hasDiscrepancy: r.has_discrepancy === 1,
      note: String(r.note || '').slice(0, 80), good: num(r.good), damaged: num(r.damaged), createdAt: r.created_at,
    })),
  };
}

// ---- Client Portal ----------------------------------------------------------------------------------------------------------------


function colourName(colorsJson, colorId) {
  if (!colorId) return '';
  const c = parseJsonArray(colorsJson).find((x) => x && typeof x === 'object' && x.id === colorId);
  return c && c.name ? String(c.name) : '';
}

/**
 * GET /api/client/inventory for one client (the id comes from the session). Selected through showcase_products.client_id only, so another
 * client's stock or orders can never appear. No damaged, incoming, threshold, discrepancy, reason, receiver or money.
 */
export async function clientInventory(db, clientId, orderNoRaw = '', ctx = {}) {
  // Overdue pending reservations are released first, so the numbers shown are the ones a shipping order can use.
  await expireDueReservations(db, ctx.env, { clientId: Number(clientId) }, ctx);
  // Optional order filter: only the variants that are lines of this order, and only when the order belongs to this client (anything else is an empty list).
  const wanted = String(orderNoRaw || '').trim().toUpperCase();
  let orderKeys = null;
  let orderLines = new Map();
  if (wanted) {
    orderKeys = new Set();
    if (RECEIPT_ORDER_NO_RE.test(wanted)) {
      const row = await db.prepare(`SELECT items_json FROM orders WHERE client_id = ?1 AND order_no = ?2`).bind(Number(clientId), wanted).first();
      if (row) { orderLines = rcpOrderLines(row.items_json); for (const k of orderLines.keys()) orderKeys.add(k); }
    }
  }
  await ensureStockReceiptSchema(db);
  await ensureOrderPricingSchema(db);
  const cid = Number(clientId);
  const [stockRes, from] = await Promise.all([
    db.prepare(`SELECT i.sku, i.product_id, i.color_id, i.size, i.available, i.reserved, p.name, p.image, p.colors_json
      FROM inventory i JOIN showcase_products p ON p.id = i.product_id WHERE p.client_id = ?1 ORDER BY p.name, i.color_id, i.size`).bind(cid).all(),
    trackingFromOf(db),
  ]);
  const wayByVariant = new Map();
  const meta = new Map();
  // The on-the-way totals run over ALL qualifying orders, newest first, one page at a time (a total must never depend on a page size).
  let afterAt = null;
  let afterNo = '';
  for (;;) {
    const keyset = afterAt === null ? '' : ' AND (created_at < ?2 OR (created_at = ?2 AND order_no < ?3))';
    const page = (await db.prepare(`SELECT order_no, status, items_json, project_no, price_state, status_updated_at, created_at FROM orders
      WHERE client_id = ?1 AND order_no LIKE 'ORD-%' AND lower(status) <> 'cancelled' AND price_state IN ('accepted', 'fixed')${keyset}
      ORDER BY created_at DESC, order_no DESC LIMIT ${PORTAL_PAGE}`).bind(...(afterAt === null ? [cid] : [cid, afterAt, afterNo])).all()).results || [];
    const totals = await receiptTotals(db, page.map((o) => o.order_no));
    for (const o of page) {
      // An imported order waiting for an invoice has no goods in transit before dispatch.
      if (!RECEIVABLE_STATUSES.includes(lowerStatus(o.status)) && parseJsonArray(o.items_json).some(x => x?.offlineVariant === true)) continue;
      const lines = rcpOrderLines(o.items_json);
      const s = rcpStateOf({ status: o.status, statusUpdatedAt: o.status_updated_at }, lines, totals.arrived.get(o.order_no) || new Map(),
        totals.meta.get(o.order_no) || {}, from);
      if (s.state === 'received' || s.untracked || s.remaining <= 0) continue;
      const arrived = totals.arrived.get(o.order_no) || new Map();
      for (const l of lines.values()) {
        const qty = Math.max(0, l.ordered - (arrived.get(l.key) || 0));
        if (!qty) continue;
        wayByVariant.set(l.key, (wayByVariant.get(l.key) || 0) + qty);
        meta.set(l.key, { productId: l.productId, colorId: l.colorId, size: l.size, name: l.name, colour: l.color });
      }
    }
    if (page.length < PORTAL_PAGE) break;
    const last = page[page.length - 1];
    afterAt = last.created_at || '';
    afterNo = last.order_no;
  }
  for (const l of orderLines.values()) {
    if (!meta.has(l.key)) meta.set(l.key, { productId: l.productId, colorId: l.colorId, size: l.size, name: l.name, colour: l.color });
  }
  const stock = [];
  const seen = new Set();
  for (const r of stockRes.results || []) {
    const k = keyOf(r.product_id, r.color_id, r.size);
    if (orderKeys && !orderKeys.has(k)) continue;
    seen.add(k);
    stock.push({
      productId: r.product_id, sku: r.sku, name: r.name, colorId: r.color_id || '', colour: colourName(r.colors_json, r.color_id) || meta.get(k)?.colour || '', size: r.size, image: r.image || '',
      inStock: num(r.available), reserved: num(r.reserved), onTheWay: wayByVariant.get(k) || 0,
    });
  }
  // goods on the way for a variant that has no stock row yet: shown with 0 in stock, but only for products of this client
  const missing = [...(orderKeys ? orderKeys : wayByVariant.keys())].filter((k) => !seen.has(k) && meta.has(k));
  if (missing.length) {
    const ids = [...new Set(missing.map((k) => meta.get(k).productId))];
    const prods = await loadProducts(db, ids);
    for (const k of missing) {
      const m = meta.get(k);
      const p = prods.get(m.productId);
      if (!p || p.client_id == null || Number(p.client_id) !== cid) continue;
      stock.push({ productId: m.productId, sku: null, name: p.name || m.name, colorId: m.colorId || '', colour: m.colour, size: m.size, image: p.image || '', inStock: 0, reserved: 0, onTheWay: wayByVariant.get(k) || 0 });
    }
  }
  return orderKeys ? { stock, order: wanted } : { stock };
}
