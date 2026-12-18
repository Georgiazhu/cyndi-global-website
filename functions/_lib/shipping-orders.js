// Shipping orders (Portal name "Shipping order", order number RDM-NNNNN, channel M5).
// A client member picks products from the company's own stock at the Cyndi warehouse, gives ONE destination and confirms. The order is
// pre-approved (the confirmation is the approval), the stock is reserved in the same guarded db.batch (all or nothing, no partial mode),
// Cyndi prints it, arranges the carrier and ships it with the existing admin ship route (ship.js deducts the stock).
//
//   previewShippingOrder(db, ctx, body)        dry run: validates, resolves, reports stock per line; writes nothing
//   createShippingOrder(db, env, ctx, body, o) validates again, reserves and inserts in one batch; same request key = same order
//   cancelShippingOrder(db, ctx, orderNo)      while processing: release the reservation, status cancelled
//   listShippingStock / listShippingOrders / getShippingOrder   what the Portal shows (scoped by ctx.clientId)
//   adminListShippingOrders / adminGetShippingOrder / adminUpdateDestination   what Cyndi sees and may edit
//
// ctx = { customer: { id, email, displayName }, clientId } from requireClientCapability; clientId always comes from the session.
// Audit rows and logs carry ids, counts and field names only: never a name, phone, address, note or reference.
// Names use a `shp` prefix where they could clash (Pages bundles _lib modules into one namespace).
import { auditStatement } from './audit.js';
import { guardStmt, isBatchGuardError, rdxBind } from './batch-guard.js';
import { INV_ORDER_NO_BURST_ATTEMPTS, invClassifyError, invOrderNoPause, invLoadForProducts, invReserveStatements, invTransitionStatements } from './inventory.js';
import { CHANNELS } from './order-channels.js';
import { IDEM_KEY_RE, throttleHit } from './public-guard.js';
import { notifyShippingCreated, runAfterResponse } from './redemption-mail.js';
import { expireDueReservations, shippingCountries } from './redemption.js';
import { ensureShippingOrderSchema } from './shipping-order-schema.js';

export const SHIPPING_LIMITS = Object.freeze({
  maxLines: 300,
  maxUnits: 200000,
  maxItemsJsonBytes: 200 * 1024,
  maxBodyBytes: 128 * 1024,
  perHour: 30,
  stockPage: 500, // variants read per query: the list itself is not capped
  maxOrders: 200, // default page of the order list
  maxOrdersPage: 500,
});
const FIELD_RULES = Object.freeze({
  name: { max: 120, required: true, label: 'Contact name' },
  phone: { max: 40, required: true, label: 'Phone' },
  countryCode: { max: 2, required: true, label: 'Country' },
  state: { max: 80, required: false, label: 'State or province' },
  city: { max: 120, required: true, label: 'City' },
  postalCode: { max: 40, required: false, label: 'Postal code' },
  address1: { max: 200, required: true, label: 'Address line 1' },
  address2: { max: 200, required: false, label: 'Address line 2' },
  reference: { max: 60, required: false, label: 'Reference' },
  note: { max: 300, required: false, label: 'Note for Cyndi' },
});
export const SHIPPING_FIELDS = Object.freeze(Object.keys(FIELD_RULES));
// Audit field names (snake case); the values never go into audit rows.
const AUDIT_NAMES = Object.freeze({
  name: 'name', phone: 'phone', countryCode: 'country_code', state: 'state', city: 'city', postalCode: 'postal_code',
  address1: 'address1', address2: 'address2', reference: 'reference', note: 'note',
});
const COUNTRY_CODES = new Set(shippingCountries().map((c) => c.code));
const CONTROL_RE = /[\u0000-\u001f\u007f]/g;

export class ShippingError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    if (details) this.details = details;
  }
}
const fail = (status, code, message, details) => new ShippingError(status, code, message, details);
const now = () => new Date().toISOString();
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const day = (v) => String(v || '').slice(0, 10);
const httpUrl = (v) => { try { const u = new URL(String(v || '')); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : ''; } catch { return ''; } };
const parseArray = (raw) => { try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const cleanText = (v) => String(v).replace(CONTROL_RE, '').trim();

/** The words the Portal shows (design 2.6). processing = Pending Cyndi; shipped and in transit = Shipped; delivered = Delivered; cancelled = Closed. */
export function shippingStatusWord(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'processing') return 'Pending Cyndi';
  if (s === 'shipped' || s === 'in_transit') return 'Shipped';
  if (s === 'delivered') return 'Delivered';
  if (s === 'cancelled') return 'Closed';
  return 'Pending Cyndi';
}

/**
 * One validation for create, preview and Cyndi's edit. input = { name, phone, countryCode, state, city, postalCode, address1, address2,
 * reference, note }. Strings only, control characters removed, trimmed, over-length is an error that names the field (never cut).
 * Returns the cleaned values, or throws 400 INVALID with details.fields = [{ field, message }].
 */
export function validateDestination(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const values = {};
  const problems = [];
  for (const [field, rule] of Object.entries(FIELD_RULES)) {
    const raw = src[field];
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
      problems.push({ field, message: `${rule.label} must be text` });
      values[field] = '';
      continue;
    }
    let v = raw == null ? '' : cleanText(raw);
    if (field === 'countryCode') v = v.toUpperCase();
    if (!v && rule.required) problems.push({ field, message: `${rule.label} is required` });
    else if (v.length > rule.max) problems.push({ field, message: `${rule.label} is too long (at most ${rule.max} characters)` });
    values[field] = v;
  }
  if (values.countryCode && !COUNTRY_CODES.has(values.countryCode) && !problems.some((p) => p.field === 'countryCode')) {
    problems.push({ field: 'countryCode', message: 'Choose a country from the list' });
  }
  if (problems.length) throw fail(400, 'INVALID', 'Please check the destination.', { fields: problems });
  return values;
}

/** Lines [{ productId, colorId, size, quantity }]: shape, caps and duplicates. Returns cleaned lines with n = 1-based position. */
export function parseShippingLines(lines) {
  if (!Array.isArray(lines) || !lines.length) throw fail(400, 'INVALID', 'Choose at least one product.', { lines: [{ n: 0, message: 'Choose at least one product' }] });
  if (lines.length > SHIPPING_LIMITS.maxLines) {
    throw fail(400, 'INVALID', `A shipping order has at most ${SHIPPING_LIMITS.maxLines} lines.`, { lines: [{ n: 0, message: `At most ${SHIPPING_LIMITS.maxLines} lines` }] });
  }
  const out = [];
  const seen = new Set();
  const problems = [];
  let units = 0;
  lines.forEach((l, i) => {
    const n = i + 1;
    const isObj = l && typeof l === 'object' && !Array.isArray(l);
    const str = (v, max) => (typeof v === 'string' && v.length <= max ? cleanText(v) : null);
    const productId = isObj ? str(l.productId, 80) : null;
    const colorId = isObj ? (l.colorId == null ? '' : str(l.colorId, 24)) : null;
    const size = isObj ? (l.size == null ? '' : str(l.size, 20)) : null;
    const quantity = isObj ? l.quantity : null;
    if (!productId || colorId === null || size === null) { problems.push({ n, message: 'Choose a product, colour and size' }); return; }
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > SHIPPING_LIMITS.maxUnits) { problems.push({ n, message: 'Quantity must be a whole number of at least 1' }); return; }
    const key = JSON.stringify([productId, colorId, size]);
    if (seen.has(key)) { problems.push({ n, message: 'This variant is listed twice' }); return; }
    seen.add(key);
    units += quantity;
    out.push({ n, productId, colorId, size, quantity });
  });
  if (!problems.length && units > SHIPPING_LIMITS.maxUnits) {
    problems.push({ n: 0, message: `At most ${SHIPPING_LIMITS.maxUnits} units in one order` });
  }
  if (problems.length) throw fail(400, 'INVALID', 'Please check the products.', { lines: problems.slice(0, 20) });
  return out;
}

const marks = (n, from = 1) => Array.from({ length: n }, (_, i) => `?${i + from}`).join(',');

async function loadOwnedProducts(db, clientId, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const res = await db.prepare(`SELECT id, sku, name, image, colors_json FROM showcase_products WHERE client_id = ?1 AND id IN (${marks(chunk.length, 2)})`)
      .bind(Number(clientId), ...chunk).all();
    for (const r of res.results || []) out.set(String(r.id), r);
  }
  return out;
}

/**
 * Resolve lines against the company's own products and their stock rows. A product that is not the company's is a 400
 * ("not available", the same answer as for a product that does not exist). Returns rows with status ok | short | unavailable.
 */
async function resolveShippingLines(db, clientId, lines) {
  const productIds = [...new Set(lines.map((l) => l.productId))];
  const products = await loadOwnedProducts(db, clientId, productIds);
  const missing = lines.filter((l) => !products.has(l.productId)).map((l) => ({ n: l.n, message: 'This product is not available' }));
  if (missing.length) throw fail(400, 'INVALID', 'Some products are not available.', { lines: missing.slice(0, 20) });
  const stockRows = await invLoadForProducts(db, productIds);
  const byKey = new Map(stockRows.map((r) => [JSON.stringify([r.product_id, r.color_id, r.size]), r]));
  return lines.map((l) => {
    const p = products.get(l.productId);
    const colors = parseArray(p.colors_json);
    const colorIndex = colors.findIndex((c) => c && String(c.id || '') === l.colorId);
    const color = colorIndex >= 0 ? colors[colorIndex] : null;
    const row = byKey.get(JSON.stringify([l.productId, l.colorId, l.size]));
    const available = row ? Math.max(0, num(row.available)) : 0;
    return {
      ...l,
      name: String(p.name || '').slice(0, 120),
      productSku: p.sku || null,
      colorIndex: colorIndex >= 0 ? colorIndex : null,
      colorName: color?.name ? String(color.name).slice(0, 60) : '',
      colorHex: color?.hex ? String(color.hex).slice(0, 20) : '',
      image: pickImage(color?.image, p.image),
      stockSku: row?.sku || null,
      available,
      status: !row ? 'unavailable' : l.quantity > available ? 'short' : 'ok',
    };
  });
}

// Thumbnail of a line: the colour's own picture, else the product picture; '' when neither is a text value.
const pickImage = (colorImage, productImage) => {
  for (const v of [colorImage, productImage]) if (typeof v === 'string' && v && v.length <= 600) return v;
  return '';
};
const publicLine = (r) => ({
  n: r.n, productId: r.productId, colorId: r.colorId, size: r.size, name: r.name, colorName: r.colorName, colorHex: r.colorHex, image: r.image,
  quantity: r.quantity, available: r.available, status: r.status,
});
const shortageList = (rows) => rows.filter((r) => r.status !== 'ok').map((r) => ({
  n: r.n, productId: r.productId, name: r.name, colorName: r.colorName, size: r.size, requested: r.quantity, available: r.available,
}));
const unitsOf = (rows) => rows.reduce((n, r) => n + r.quantity, 0);

async function prepareOrder(db, ctx, body, env, params = {}) {
  await ensureShippingOrderSchema(db);
  // Overdue pending reservations of this company are released before the stock is checked.
  await expireDueReservations(db, env, { clientId: Number(ctx.clientId) }, params);
  const destination = validateDestination(body?.destination);
  const lines = parseShippingLines(body?.lines);
  const rows = await resolveShippingLines(db, ctx.clientId, lines);
  return { destination, rows };
}

/** Dry run. Writes nothing (no row, no throttle hit, no audit). */
export async function previewShippingOrder(db, ctx, body) {
  const { destination, rows } = await prepareOrder(db, ctx, body);
  const short = rows.some((r) => r.status !== 'ok');
  return {
    ok: !short, lines: rows.map(publicLine), units: unitsOf(rows), lineCount: rows.length,
    warnings: destination.postalCode ? [] : ['No postal code: some carriers need one.'],
    shortages: shortageList(rows),
  };
}

function shippingOrderNo(db) {
  return (async () => {
    const res = await db.prepare(`SELECT order_no FROM orders WHERE order_no LIKE 'RDM-%'
      UNION SELECT order_no FROM redemption_claims WHERE order_no LIKE 'RDM-%'`).all();
    let max = 0;
    for (const r of res.results || []) {
      const m = /^RDM-(?:PL-|OP-)?(\d+)$/.exec(String(r.order_no || ''));
      if (m) max = Math.max(max, Number.parseInt(m[1], 10));
    }
    return `RDM-${String(max + 1).padStart(5, '0')}`;
  })();
}

async function findReplay(db, clientId, key) {
  return db.prepare(`SELECT order_no, status, item_count, items_json, shipping_name, shipping_phone, shipping_country_code, shipping_state,
      shipping_city, shipping_postal_code, shipping_address_line1, shipping_address_line2, client_ref, notes
    FROM orders WHERE client_id = ?1 AND request_key = ?2`).bind(Number(clientId), key).first();
}
const addressOfRow = (r) => ({
  name: r.shipping_name || '', phone: r.shipping_phone || '', countryCode: r.shipping_country_code || '', state: r.shipping_state || '',
  city: r.shipping_city || '', postalCode: r.shipping_postal_code || '', address1: r.shipping_address_line1 || '', address2: r.shipping_address_line2 || '',
  reference: r.client_ref || '', note: r.notes || '',
});
const addressSummary = (a) => [a.address1, a.address2, [a.postalCode, a.city].filter(Boolean).join(' '), a.state, a.countryCode].filter(Boolean).join(', ');
// The saved lines of an order, in the shape the Portal shows. The colour id comes from the product's own colour list.
async function savedLines(db, clientId, row) {
  const snap = parseArray(row.items_json);
  const products = await loadOwnedProducts(db, clientId, [...new Set(snap.map((l) => String(l?.productId || '')).filter(Boolean))]);
  return snap.map((l, i) => {
    const colors = parseArray(products.get(String(l.productId))?.colors_json);
    const color = Number.isInteger(l.colorIndex) ? colors[l.colorIndex] : null;
    return {
      n: i + 1, productId: String(l.productId || ''), colorId: color?.id ? String(color.id) : '', size: String(l.size || ''),
      name: String(l.name || ''), colorName: String(l.colorName || ''), colorHex: String(l.colorHex || ''), quantity: num(l.quantity),
    };
  });
}
const lineKey = (l) => JSON.stringify([l.productId, l.colorId, l.size, l.quantity]);
const sameLines = (a, b) => a.length === b.length && JSON.stringify(a.map(lineKey).sort()) === JSON.stringify(b.map(lineKey).sort());
const sameAddress = (a, b) => SHIPPING_FIELDS.every((f) => String(a[f] || '') === String(b[f] || ''));
const created = (row, replayed, extra = {}) => ({
  ok: true, replayed, orderNo: row.order_no, status: row.status || 'processing', statusWord: shippingStatusWord(row.status || 'processing'),
  units: num(row.item_count), ...extra,
});
/**
 * A request key that was already used by this company: the saved order is the answer. The same content returns it with its real address and
 * lines. Changed content is a 409 that names the saved order and creates nothing. The lookup is scoped by the session's client id.
 */
async function replayAnswer(db, ctx, row, body) {
  const saved = { address: addressOfRow(row), lines: await savedLines(db, ctx.clientId, row) };
  const submittedAddress = validateDestination(body?.destination);
  const submittedLines = parseShippingLines(body?.lines);
  const sent = submittedLines.map((l) => ({ productId: l.productId, colorId: l.colorId, size: l.size, quantity: l.quantity }));
  const same = sameAddress(saved.address, submittedAddress) && sameLines(saved.lines, sent);
  if (!same) {
    throw fail(409, 'REQUEST_CONFLICT', `This request was already saved as ${row.order_no}. Start a new order for different details.`, {
      orderNo: row.order_no, status: row.status || 'processing', units: num(row.item_count), address: saved.address, summary: addressSummary(saved.address),
      lines: saved.lines,
    });
  }
  return created(row, true, saved);
}
/**
 * Create one shipping order. Never partial: if any line is short nothing is written. The request key (from the page) makes a repeat
 * (double click, lost answer) return the first order. params: { waitUntil, baseUrl, fetchImpl }.
 */
export async function createShippingOrder(db, env, ctx, body, params = {}) {
  await ensureShippingOrderSchema(db);
  const key = typeof body?.requestKey === 'string' && IDEM_KEY_RE.test(body.requestKey) ? body.requestKey : null;
  if (!key) throw fail(400, 'INVALID', 'Missing or invalid request key.');
  const replay = await findReplay(db, ctx.clientId, key);
  if (replay) return replayAnswer(db, ctx, replay, body);
  const { destination: d, rows } = await prepareOrder(db, ctx, body, env, params);
  const bad = rows.filter((r) => r.status !== 'ok');
  if (bad.length) {
    throw fail(409, bad.some((r) => r.status === 'unavailable') ? 'UNAVAILABLE' : 'INSUFFICIENT_STOCK',
      'Some items are not available in the quantity you asked for.', { shortages: shortageList(rows) });
  }
  const snapshot = rows.map((r) => ({
    productId: r.productId, sku: r.productSku, name: r.name, colorIndex: r.colorIndex, colorName: r.colorName, colorHex: r.colorHex,
    size: r.size, quantity: r.quantity, unitPrice: 0, lineTotal: 0, stockSku: r.stockSku,
  }));
  const itemsJson = JSON.stringify(snapshot);
  if (new TextEncoder().encode(itemsJson).length > SHIPPING_LIMITS.maxItemsJsonBytes) throw fail(400, 'TOO_LARGE', 'This order is too large.');
  const units = unitsOf(rows);
  const needs = new Map(rows.map((r) => [r.stockSku, { qty: r.quantity }]));
  let hit;
  try { hit = await throttleHit(db, `ship:${ctx.clientId}`, { limit: SHIPPING_LIMITS.perHour, windowSec: 3600 }); } catch {
    throw fail(503, 'THROTTLE_UNAVAILABLE', 'Service temporarily unavailable');
  }
  if (hit.limited) throw fail(429, 'RATE_LIMITED', 'Too many shipping orders this hour. Please try again later.', { retryAfter: hit.retryAfter });

  const ch = CHANNELS.M5;
  const email = String(ctx.customer?.email || '').trim().toLowerCase();
  const customerId = Number(ctx.customer?.id);
  const actor = `client:${customerId}`.slice(0, 80);
  let orderNo;
  for (let attempt = 1; ; attempt++) {
    try {
      orderNo = await shippingOrderNo(db);
      const at = now();
      const cols = {
        order_no: orderNo, customer_id: Number.isFinite(customerId) ? customerId : null, customer_name: d.name, customer_email: email,
        customer_phone: d.phone, company: null, notes: d.note, items_json: itemsJson, item_count: units, total: 0, status: 'processing',
        created_at: at, status_updated_at: at, source_type: ch.sourceType, portal_id: null, invite_id: null, approval_status: ch.approval,
        fulfilment_status: 'READY_FOR_DISPATCH', order_channel: ch.code, origin_type: ch.origin, shipping_name: d.name, shipping_email: '',
        shipping_phone: d.phone, shipping_country_code: d.countryCode, shipping_state: d.state, shipping_city: d.city,
        shipping_postal_code: d.postalCode, shipping_address_line1: d.address1, shipping_address_line2: d.address2, is_test: 0,
        pending_expires_at: null, client_id: Number(ctx.clientId), request_key: key, client_ref: d.reference || null,
      };
      const names = Object.keys(cols);
      await db.batch([
        db.prepare(`INSERT INTO orders (${names.join(',')}) VALUES (${marks(names.length)})`).bind(...Object.values(cols)),
        ...invReserveStatements(db, { orderNo, now: at, actor, needs }),
        auditStatement(db, {
          at, actorKind: 'client_user', actorId: String(customerId), clientId: ctx.clientId, entity: 'redemption_order', entityId: orderNo,
          action: 'shipping.create', after: { channel: 'M5', lines: rows.length, units },
        }, 'EXISTS (SELECT 1 FROM orders WHERE order_no = ?12)', [orderNo]),
        // Sentinel: the order and exactly one reserved stock line per sku exist, or the whole batch rolls back.
        guardStmt(db, `EXISTS (SELECT 1 FROM orders WHERE order_no = ?1)
          AND (SELECT COUNT(*) FROM order_stock_lines WHERE order_no = ?1 AND state = 'reserved') = ?2`, [orderNo, needs.size]),
      ]);
      break;
    } catch (e) {
      const kind = invClassifyError(e);
      const msg = `${String(e?.message || e)} ${String(e?.cause?.message || '')}`;
      if (/orders\.request_key|ux_orders_request_key/.test(msg)) {
        const again = await findReplay(db, ctx.clientId, key);
        if (again) return replayAnswer(db, ctx, again, body);
      }
      if (kind === 'order_no_taken') {
        if (attempt < INV_ORDER_NO_BURST_ATTEMPTS) { await invOrderNoPause(attempt); continue; }
        throw fail(409, 'TRY_AGAIN', 'Please try again.');
      }
      if (kind === 'insufficient') {
        const fresh = await resolveShippingLines(db, ctx.clientId, rows.map(({ n, productId, colorId, size, quantity }) => ({ n, productId, colorId, size, quantity }))).catch(() => rows);
        throw fail(409, 'INSUFFICIENT_STOCK', 'Stock just changed. Please review the quantities.', { shortages: shortageList(fresh) });
      }
      if (kind === 'missing_table') throw fail(409, 'UNAVAILABLE', 'Stock is not set up yet.');
      if (e instanceof ShippingError) throw e;
      console.error('shipping order create:', String(e?.message || e).slice(0, 160));
      throw fail(500, 'INTERNAL', 'Could not create the shipping order');
    }
  }
  await runAfterResponse(params.waitUntil, notifyShippingCreated(db, env, orderNo, { baseUrl: params.baseUrl || '', fetchImpl: params.fetchImpl }));
  return {
    ok: true, replayed: false, orderNo, status: 'processing', statusWord: shippingStatusWord('processing'), units, address: d,
    lines: rows.map((r) => ({ n: r.n, productId: r.productId, colorId: r.colorId, size: r.size, name: r.name, colorName: r.colorName, colorHex: r.colorHex, quantity: r.quantity })),
  };
}

const OWN_PROCESSING = `EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?1 AND o.status = 'processing' AND o.source_type = 'SHIPPING_ORDER' AND o.client_id = ?4)`;

/** Cancel an unshipped shipping order of the member's own company and return its reserved stock. Another company's order is a 404. */
export async function cancelShippingOrder(db, ctx, orderNoRaw) {
  await ensureShippingOrderSchema(db);
  const orderNo = String(orderNoRaw || '').trim().toUpperCase();
  const row = /^RDM-\d{4,}$/.test(orderNo)
    ? await db.prepare(`SELECT order_no, status FROM orders WHERE order_no = ?1 AND source_type = 'SHIPPING_ORDER' AND client_id = ?2`)
      .bind(orderNo, Number(ctx.clientId)).first()
    : null;
  if (!row) throw fail(404, 'NOT_FOUND', 'Shipping order not found');
  if (row.status !== 'processing') throw fail(409, 'NOT_CANCELLABLE', row.status === 'cancelled' ? 'This order is already cancelled.' : 'This order has already shipped.');
  const at = now();
  const actor = `client:${ctx.customer?.id}`.slice(0, 80);
  const cid = Number(ctx.clientId);
  const core = [guardStmt(db, OWN_PROCESSING, [orderNo, at, actor, cid])];
  const stock = invTransitionStatements(db, { effect: 'release', orderNo, now: at, actor, guardSql: OWN_PROCESSING, guardBinds: [cid] });
  const tail = [
    auditStatement(db, {
      at, actorKind: 'client_user', actorId: String(ctx.customer?.id ?? ''), clientId: cid, entity: 'redemption_order', entityId: orderNo,
      action: 'shipping.cancel', before: { status: 'processing' }, after: { status: 'cancelled' },
    }, `EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?12 AND o.status = 'processing')`, [orderNo]),
    // The order UPDATE is last: the stock statements above ran under the same guard.
    rdxBind(db, `UPDATE orders SET status = 'cancelled', fulfilment_status = 'CANCELLED', status_updated_at = ?2
      WHERE order_no = ?1 AND status = 'processing' AND source_type = 'SHIPPING_ORDER' AND client_id = ?3`, [orderNo, at, cid]),
    guardStmt(db, `EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?1 AND o.status = 'cancelled' AND o.status_updated_at = ?2)`, [orderNo, at]),
  ];
  try {
    try {
      await db.batch([...core, ...stock, ...tail]);
    } catch (e) {
      if (invClassifyError(e) === 'missing_table') await db.batch([...core, ...tail]); // inventory not migrated: nothing was reserved
      else throw e;
    }
  } catch (e) {
    if (isBatchGuardError(e)) throw fail(409, 'NOT_CANCELLABLE', 'This order has already shipped or was cancelled.');
    console.error('shipping order cancel:', String(e?.message || e).slice(0, 160));
    throw fail(500, 'INTERNAL', 'Could not cancel the shipping order');
  }
  return { ok: true, orderNo, status: 'cancelled', statusWord: shippingStatusWord('cancelled') };
}

// ---------------- Portal reads ----------------

/** The company's own variants with stock, grouped by product. Includes variants a stock receipt created (hidden from the Catalog). */
export async function listShippingStock(db, clientId, env, params = {}) {
  await expireDueReservations(db, env, { clientId: Number(clientId) }, params);
  await ensureShippingOrderSchema(db);
  const rows = [];
  try {
    // Every variant with stock, read page by page (no silent cut-off).
    for (let offset = 0; ; offset += SHIPPING_LIMITS.stockPage) {
      const res = await db.prepare(`SELECT i.sku AS stock_sku, i.product_id, i.color_id, i.size, i.available, p.name, p.image, p.sku AS product_sku, p.colors_json
        FROM inventory i JOIN showcase_products p ON p.id = i.product_id
        WHERE p.client_id = ?1 AND i.available > 0 ORDER BY p.name, p.id, i.color_id, i.size LIMIT ?2 OFFSET ?3`).bind(Number(clientId), SHIPPING_LIMITS.stockPage, offset).all();
      const part = res.results || [];
      rows.push(...part);
      if (part.length < SHIPPING_LIMITS.stockPage) break;
    }
  } catch (e) {
    if (invClassifyError(e) === 'missing_table') return [];
    throw e;
  }
  const byProduct = new Map();
  for (const r of rows) {
    let p = byProduct.get(r.product_id);
    if (!p) {
      p = { productId: r.product_id, name: r.name || '', sku: r.product_sku || '', image: r.image || '', variants: [] };
      byProduct.set(r.product_id, p);
    }
    const color = parseArray(r.colors_json).find((c) => c && String(c.id || '') === r.color_id);
    p.variants.push({ colorId: r.color_id || '', colorName: color?.name || '', colorHex: color?.hex || '', image: pickImage(color?.image, ''), size: r.size || '', available: num(r.available) });
  }
  return [...byProduct.values()];
}

export const SHIPMENT_SUB = `(SELECT carrier FROM shipments s WHERE s.order_no = o.order_no ORDER BY s.id DESC LIMIT 1) AS carrier,
  (SELECT tracking_no FROM shipments s WHERE s.order_no = o.order_no ORDER BY s.id DESC LIMIT 1) AS tracking_no,
  (SELECT tracking_url FROM shipments s WHERE s.order_no = o.order_no ORDER BY s.id DESC LIMIT 1) AS tracking_url`;
// shipments (migration 0012) may not exist on a fresh install: retry without it.
export async function withShipments(db, build) {
  try { return await build(true); } catch (e) {
    if (/no such table: shipments/i.test(String(e?.message || e))) return build(false);
    throw e;
  }
}
const shipmentOf = (r) => (r.carrier || r.tracking_no || r.tracking_url
  ? { carrier: r.carrier || '', trackingNo: r.tracking_no || '', trackingUrl: httpUrl(r.tracking_url) } : null);

// What kind of RDM- order a row is. Cyndi's list holds all three kinds that she has to ship.
export const ADMIN_ORDER_TYPES = Object.freeze({
  shipping: { source: 'SHIPPING_ORDER', label: 'Shipping order' },
  personal: { source: 'PERSONAL_LINK', label: 'Personal link' },
  open: { source: 'OPEN_PORTAL', label: 'Open link' },
});
const TYPE_BY_SOURCE = Object.freeze(Object.fromEntries(Object.entries(ADMIN_ORDER_TYPES).map(([k, v]) => [v.source, { key: k, label: v.label }])));
function summary(r) {
  const kind = TYPE_BY_SOURCE[r.source_type] || TYPE_BY_SOURCE.SHIPPING_ORDER;
  return {
    orderNo: r.order_no, type: kind.key, typeLabel: kind.label, created: day(r.created_at), status: r.status, statusWord: shippingStatusWord(r.status), units: num(r.item_count),
    to: { name: r.shipping_name || '', city: r.shipping_city || '', country: r.shipping_country_code || '' },
    reference: r.client_ref || '', shipment: shipmentOf(r),
  };
}

/**
 * One page of the company's shipping orders: orders waiting for Cyndi first, then newest first. { orders, total } where total counts every
 * order that matches (the whole company, or the search). `q` matches the number, the recipient, the city or the reference.
 */
export async function listShippingOrders(db, clientId, { offset = 0, limit = SHIPPING_LIMITS.maxOrders, q = '' } = {}) {
  await ensureShippingOrderSchema(db);
  const off = Number.isInteger(offset) && offset > 0 ? offset : 0;
  const lim = Number.isInteger(limit) && limit > 0 ? Math.min(limit, SHIPPING_LIMITS.maxOrdersPage) : SHIPPING_LIMITS.maxOrders;
  const needle = String(q || '').trim().toLowerCase().slice(0, 80);
  const binds = [Number(clientId)];
  let where = "o.client_id = ?1 AND o.source_type = 'SHIPPING_ORDER'";
  if (needle) {
    binds.push(needle);
    where += ` AND (instr(lower(o.order_no), ?2) > 0 OR instr(lower(COALESCE(o.shipping_name, '')), ?2) > 0
      OR instr(lower(COALESCE(o.shipping_city, '')), ?2) > 0 OR instr(lower(COALESCE(o.client_ref, '')), ?2) > 0)`;
  }
  const total = await db.prepare(`SELECT COUNT(*) AS n FROM orders o WHERE ${where}`).bind(...binds).first();
  const res = await withShipments(db, (withShip) => db.prepare(`SELECT o.order_no, o.created_at, o.status, o.item_count, o.shipping_name, o.shipping_city,
      o.shipping_country_code, o.client_ref${withShip ? `, ${SHIPMENT_SUB}` : ''}
    FROM orders o WHERE ${where} ORDER BY CASE WHEN o.status = 'processing' THEN 0 ELSE 1 END, o.created_at DESC, o.order_no DESC
    LIMIT ${lim} OFFSET ${off}`).bind(...binds).all());
  return { orders: (res.results || []).map(summary), total: num(total?.n) };
}
/** The thumbnail of each line from the company's own product (colour picture first). The ids are then dropped: only the picture is added. */
async function addLineImages(db, clientId, lines) {
  const ids = [...new Set(lines.map((l) => l.productId).filter(Boolean))].slice(0, 400);
  if (ids.length && clientId != null) {
    try {
      const products = await loadOwnedProducts(db, clientId, ids);
      for (const l of lines) {
        const p = products.get(l.productId);
        if (!p) continue;
        const color = l.colorIndex != null ? parseArray(p.colors_json)[l.colorIndex] : null;
        l.image = pickImage(color?.image, p.image);
      }
    } catch (e) { console.error('shipping line images:', String(e?.message || e).slice(0, 120)); }
  }
  for (const l of lines) { delete l.productId; delete l.colorIndex; }
}
function detailOf(r, edited) {
  const lines = parseArray(r.items_json).map((l) => ({
    name: String(l?.name || ''), sku: String(l?.sku || ''), colorName: String(l?.colorName || ''), colorHex: String(l?.colorHex || '').slice(0, 20),
    size: String(l?.size || ''), quantity: num(l?.quantity), image: '',
    productId: String(l?.productId || ''), colorIndex: Number.isInteger(l?.colorIndex) ? l.colorIndex : null,
  }));
  return {
    ...summary(r),
    createdAt: r.created_at,
    destination: {
      name: r.shipping_name || '', phone: r.shipping_phone || '', countryCode: r.shipping_country_code || '', state: r.shipping_state || '',
      city: r.shipping_city || '', postalCode: r.shipping_postal_code || '', address1: r.shipping_address_line1 || '',
      address2: r.shipping_address_line2 || '', reference: r.client_ref || '', note: r.notes || '',
    },
    lines, editedByCyndi: !!edited,
  };
}
export const DETAIL_COLS = `o.order_no, o.created_at, o.status, o.item_count, o.items_json, o.notes, o.client_ref, o.client_id, o.shipping_name, o.shipping_phone,
  o.shipping_country_code, o.shipping_state, o.shipping_city, o.shipping_postal_code, o.shipping_address_line1, o.shipping_address_line2`;
async function wasEdited(db, orderNo) {
  const r = await db.prepare(`SELECT 1 AS n FROM audit_log WHERE entity = 'redemption_order' AND entity_id = ?1 AND action = 'shipping.edit' LIMIT 1`).bind(orderNo).first();
  return !!r;
}

/** One order with address, lines and shipment, for the owning company only (any other company gets null). */
export async function getShippingOrder(db, clientId, orderNoRaw) {
  await ensureShippingOrderSchema(db);
  const orderNo = String(orderNoRaw || '').trim().toUpperCase();
  if (!/^RDM-\d{4,}$/.test(orderNo)) return null;
  const row = await withShipments(db, (withShip) => db.prepare(`SELECT ${DETAIL_COLS}${withShip ? `, ${SHIPMENT_SUB}` : ''} FROM orders o
    WHERE o.order_no = ?1 AND o.client_id = ?2 AND o.source_type = 'SHIPPING_ORDER'`).bind(orderNo, Number(clientId)).first());
  if (!row) return null;
  const o = detailOf(row, await wasEdited(db, orderNo));
  await addLineImages(db, row.client_id, o.lines);
  return o;
}

// ---------------- Cyndi side ----------------

const STATUS_GROUPS = Object.freeze({
  open: ['processing'], shipped: ['shipped', 'in_transit'], delivered: ['delivered'], cancelled: ['cancelled'],
});

/**
 * Newest first, at most 200. opts = { status: open|shipped|delivered|cancelled|all, type: shipping|personal|open|all, client, q }.
 * q matches the order number or the contact name. An omitted type means shipping orders only (the original behaviour); the page asks for
 * "all". Test orders and orders still waiting for the client's approval are never listed: Cyndi cannot ship them.
 * counts cover the chosen type (all clients), openCount covers every type: the number in the page header.
 */
export async function adminListShippingOrders(db, opts = {}) {
  await ensureShippingOrderSchema(db);
  // opts.limit (the CSV export asks for more) is optional; without it the list stays at 200.
  const cap = Number.isInteger(opts.limit) && opts.limit > 0 ? Math.min(opts.limit, 5000) : SHIPPING_LIMITS.maxOrders;
  const type = opts.type === 'all' || Object.prototype.hasOwnProperty.call(ADMIN_ORDER_TYPES, opts.type) ? opts.type : 'shipping';
  const sources = type === 'all' ? Object.values(ADMIN_ORDER_TYPES).map((t) => t.source) : [ADMIN_ORDER_TYPES[type].source];
  const where = [`o.source_type IN (${sources.map((x) => `'${x}'`).join(',')})`, 'COALESCE(o.is_test, 0) = 0',
    "o.status IN ('processing','shipped','in_transit','delivered','cancelled')"];
  const binds = [];
  const status = Object.prototype.hasOwnProperty.call(STATUS_GROUPS, opts.status) ? opts.status : opts.status === 'all' ? 'all' : 'open';
  if (status !== 'all') { where.push(`o.status IN (${marks(STATUS_GROUPS[status].length, binds.length + 1)})`); binds.push(...STATUS_GROUPS[status]); }
  const client = Number.parseInt(opts.client, 10);
  if (Number.isFinite(client)) { binds.push(client); where.push(`o.client_id = ?${binds.length}`); }
  const q = String(opts.q || '').trim().slice(0, 40);
  if (q) {
    binds.push(q);
    where.push(`(instr(upper(o.order_no), upper(?${binds.length})) > 0 OR instr(upper(o.shipping_name), upper(?${binds.length})) > 0)`);
  }
  const res = await withShipments(db, (withShip) => db.prepare(`SELECT o.order_no, o.created_at, o.status, o.item_count, o.client_id, o.shipping_name, o.shipping_city,
      o.shipping_country_code, o.client_ref, o.source_type, c.name AS client_name${withShip ? `, ${SHIPMENT_SUB}` : ''}
    FROM orders o LEFT JOIN clients c ON c.id = o.client_id WHERE ${where.join(' AND ')}
    ORDER BY o.created_at DESC, o.order_no DESC LIMIT ${cap}`).bind(...binds).all());
  const counted = await db.prepare(`SELECT source_type, status, COUNT(*) AS n FROM orders
    WHERE source_type IN ('SHIPPING_ORDER','PERSONAL_LINK','OPEN_PORTAL') AND COALESCE(is_test, 0) = 0 GROUP BY source_type, status`).all();
  const rows = counted.results || [];
  const sumOf = (list, inScope) => rows.filter((r) => inScope.includes(r.source_type) && list.includes(r.status)).reduce((n, r) => n + num(r.n), 0);
  const all = Object.values(ADMIN_ORDER_TYPES).map((t) => t.source);
  const perType = Object.fromEntries(Object.entries(ADMIN_ORDER_TYPES).map(([k, v]) => [k, sumOf(STATUS_GROUPS.open, [v.source])]));
  return {
    orders: (res.results || []).map((r) => ({ ...summary(r), clientId: r.client_id ?? null, clientName: r.client_name || '' })),
    counts: { open: sumOf(STATUS_GROUPS.open, sources), shipped: sumOf(STATUS_GROUPS.shipped, sources), delivered: sumOf(STATUS_GROUPS.delivered, sources), cancelled: sumOf(STATUS_GROUPS.cancelled, sources) },
    openCount: sumOf(STATUS_GROUPS.open, all),
    openByType: perType,
    type,
  };
}
export async function adminGetShippingOrder(db, orderNoRaw) {
  await ensureShippingOrderSchema(db);
  const orderNo = String(orderNoRaw || '').trim().toUpperCase();
  if (!/^RDM-\d{4,}$/.test(orderNo)) return null;
  const row = await withShipments(db, (withShip) => db.prepare(`SELECT ${DETAIL_COLS}, o.source_type, c.name AS client_name${withShip ? `, ${SHIPMENT_SUB}` : ''}
    FROM orders o LEFT JOIN clients c ON c.id = o.client_id
    WHERE o.order_no = ?1 AND o.source_type IN ('SHIPPING_ORDER','PERSONAL_LINK','OPEN_PORTAL') AND COALESCE(o.is_test, 0) = 0`).bind(orderNo).first());
  if (!row) return null;
  const detail = detailOf(row, await wasEdited(db, orderNo));
  // A personal or open link order has no client reference, and its notes hold an internal marker, not a note for Cyndi.
  if (row.source_type !== 'SHIPPING_ORDER') { detail.destination.note = ''; detail.destination.reference = ''; }
  await addLineImages(db, row.client_id, detail.lines);
  return { ...detail, editable: row.source_type === 'SHIPPING_ORDER', clientId: row.client_id ?? null, clientName: row.client_name || '' };
}

const EDIT_PROCESSING = `EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?1 AND o.source_type = 'SHIPPING_ORDER' AND o.status = 'processing')`;

/**
 * Cyndi edits the destination while the order is processing. Same validation as create. Lines, client, status and request key never
 * change. The audit row lists the NAMES of the changed fields only. An unchanged form writes nothing.
 */
export async function adminUpdateDestination(db, admin, orderNoRaw, fields) {
  await ensureShippingOrderSchema(db);
  const orderNo = String(orderNoRaw || '').trim().toUpperCase();
  const row = /^RDM-\d{4,}$/.test(orderNo)
    ? await db.prepare(`SELECT order_no, status, client_id, shipping_name, shipping_phone, shipping_country_code, shipping_state, shipping_city,
        shipping_postal_code, shipping_address_line1, shipping_address_line2, client_ref, notes FROM orders WHERE order_no = ?1 AND source_type = 'SHIPPING_ORDER'`)
      .bind(orderNo).first()
    : null;
  if (!row) {
    const other = /^RDM-\d{4,}$/.test(orderNo)
      ? await db.prepare(`SELECT 1 AS n FROM orders WHERE order_no = ?1 AND source_type IN ('PERSONAL_LINK','OPEN_PORTAL')`).bind(orderNo).first() : null;
    if (other) throw fail(409, 'NOT_EDITABLE', 'The person entered this address themselves, so it cannot be edited here.');
    throw fail(404, 'NOT_FOUND', 'Shipping order not found');
  }
  const v = validateDestination(fields);
  if (row.status !== 'processing') throw fail(409, 'NOT_EDITABLE', 'This order is no longer editable.');
  const before = {
    name: row.shipping_name, phone: row.shipping_phone, countryCode: row.shipping_country_code, state: row.shipping_state, city: row.shipping_city,
    postalCode: row.shipping_postal_code, address1: row.shipping_address_line1, address2: row.shipping_address_line2,
    reference: row.client_ref || '', note: row.notes || '',
  };
  const changed = SHIPPING_FIELDS.filter((f) => String(before[f] ?? '') !== v[f]);
  if (!changed.length) return { ok: true, orderNo, changed: [] };
  const at = now();
  const stmts = [
    guardStmt(db, EDIT_PROCESSING, [orderNo]),
    rdxBind(db, `UPDATE orders SET customer_name = ?2, shipping_name = ?2, customer_phone = ?3, shipping_phone = ?3, shipping_country_code = ?4,
        shipping_state = ?5, shipping_city = ?6, shipping_postal_code = ?7, shipping_address_line1 = ?8, shipping_address_line2 = ?9,
        client_ref = ?10, notes = ?11
      WHERE order_no = ?1 AND source_type = 'SHIPPING_ORDER' AND status = 'processing'`,
    [orderNo, v.name, v.phone, v.countryCode, v.state, v.city, v.postalCode, v.address1, v.address2, v.reference || null, v.note]),
    auditStatement(db, {
      at, actorKind: 'cyndi_admin', actorId: admin?.username || null, clientId: row.client_id ?? null, entity: 'redemption_order', entityId: orderNo,
      action: 'shipping.edit', after: { fields: changed.map((f) => AUDIT_NAMES[f]) },
    }, `EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?12 AND o.status = 'processing')`, [orderNo]),
  ];
  try {
    await db.batch(stmts);
  } catch (e) {
    if (isBatchGuardError(e)) throw fail(409, 'NOT_EDITABLE', 'This order is no longer editable.');
    console.error('shipping order edit:', String(e?.message || e).slice(0, 160));
    throw fail(500, 'INTERNAL', 'Could not save the destination');
  }
  return { ok: true, orderNo, changed: changed.map((f) => AUDIT_NAMES[f]) };
}
