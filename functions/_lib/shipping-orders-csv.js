// CSV export of the admin Shipping orders list (route: /api/admin/shipping-orders-export).
// One row per item line; the order-level columns repeat on every row. Values come from the order's items_json snapshot and its
// destination columns only. No price columns. Test orders are never exported.
// Format: UTF-8 with BOM, CRLF, every field double-quoted (quotes doubled), text that starts with = + - @ tab or CR gets a leading apostrophe.
// Names use a `shpCsv` prefix where they could clash (Pages bundles _lib modules into one namespace).
import { DETAIL_COLS, ADMIN_ORDER_TYPES, SHIPMENT_SUB, adminListShippingOrders, shippingStatusWord, withShipments } from './shipping-orders.js';
import { ensureShippingOrderSchema } from './shipping-order-schema.js';

export const SHP_CSV_HEADER = Object.freeze([
  'order_no', 'type', 'created', 'client', 'status', 'contact_name', 'phone', 'country', 'state', 'city', 'postal_code', 'address_line1',
  'address_line2', 'client_reference', 'note_for_cyndi', 'order_total_units', 'sku', 'product', 'colour', 'size', 'quantity', 'carrier', 'tracking_no',
]);
export const SHP_CSV_LIMITS = Object.freeze({ ticked: 200, filtered: 1000 });
const BOM = '\uFEFF';
const ORDER_NO_RE = /^RDM-\d{4,}$/;
const TYPE_BY_SOURCE = Object.freeze(Object.fromEntries(Object.values(ADMIN_ORDER_TYPES).map((t) => [t.source, t])));
const SOURCES = Object.values(ADMIN_ORDER_TYPES).map((t) => `'${t.source}'`).join(',');

/** One text field: formula-injection safe, quoted, quotes doubled. */
export function shpCsvField(value) {
  let v = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return `"${v.replace(/"/g, '""')}"`;
}
const shpCsvInt = (v) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) && n > 0 ? String(n) : '0'; };
const shpCsvLine = (cells) => cells.join(',');
const parseArray = (raw) => { try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

/** Rows of one order (already loaded by shpCsvLoad). An order without lines still gets one row so it is not lost. */
function shpCsvOrderRows(o) {
  const lines = parseArray(o.items_json).map((l) => ({
    sku: l?.sku, name: l?.name, colour: l?.colorName, size: l?.size, qty: Math.max(0, Math.trunc(Number(l?.quantity)) || 0),
  }));
  const total = lines.reduce((n, l) => n + l.qty, 0);
  const own = o.source_type === 'SHIPPING_ORDER'; // a link order's notes hold an internal marker and it has no client reference
  const kind = TYPE_BY_SOURCE[o.source_type] || TYPE_BY_SOURCE.SHIPPING_ORDER;
  const head = [
    o.order_no, kind.label, String(o.created_at || '').slice(0, 10), o.client_name, shippingStatusWord(o.status), o.shipping_name, o.shipping_phone,
    o.shipping_country_code, o.shipping_state, o.shipping_city, o.shipping_postal_code, o.shipping_address_line1, o.shipping_address_line2,
    own ? o.client_ref : '', own ? o.notes : '',
  ].map(shpCsvField);
  const ship = [o.carrier, o.tracking_no].map(shpCsvField);
  const body = lines.length ? lines : [{ sku: '', name: '', colour: '', size: '', qty: null }];
  return body.map((l) => shpCsvLine([...head, shpCsvField(shpCsvInt(total)), shpCsvField(l.sku), shpCsvField(l.name), shpCsvField(l.colour), shpCsvField(l.size),
    shpCsvField(l.qty == null ? '' : shpCsvInt(l.qty)), ...ship]));
}

/** The CSV text for loaded orders: BOM, header, one line per item, CRLF. Returns { csv, rows }. */
export function shpCsvBuild(orders) {
  const rows = orders.flatMap(shpCsvOrderRows);
  const header = shpCsvLine(SHP_CSV_HEADER.map(shpCsvField));
  return { csv: `${BOM}${[header, ...rows].join('\r\n')}\r\n`, rows: rows.length };
}

/** Order numbers from a comma list: trimmed, upper case, unique, only RDM- numbers. */
export function shpCsvParseOrderNos(raw) {
  return [...new Set(String(raw || '').split(',').map((s) => s.trim().toUpperCase()).filter((s) => ORDER_NO_RE.test(s)))];
}

// Reads the orders in chunks (D1 allows few bound values per statement). Test orders and orders waiting for approval are skipped.
async function shpCsvLoad(db, nos) {
  await ensureShippingOrderSchema(db);
  const found = new Map();
  for (let i = 0; i < nos.length; i += 50) {
    const chunk = nos.slice(i, i + 50);
    const marks = chunk.map((_, k) => `?${k + 1}`).join(',');
    const res = await withShipments(db, (withShip) => db.prepare(`SELECT ${DETAIL_COLS}, o.source_type, c.name AS client_name${withShip ? `, ${SHIPMENT_SUB}` : ''}
      FROM orders o LEFT JOIN clients c ON c.id = o.client_id
      WHERE o.order_no IN (${marks}) AND o.source_type IN (${SOURCES}) AND COALESCE(o.is_test, 0) = 0
        AND o.status IN ('processing','shipped','in_transit','delivered','cancelled')`).bind(...chunk).all());
    for (const r of res.results || []) found.set(r.order_no, r);
  }
  return found;
}

/**
 * Loads what to export. query = URLSearchParams. With orderNos: exactly those orders (at most 200, more is a 400 error object);
 * otherwise the orders the list shows for the same filters (type, status, client, q), newest first, at most 1000.
 * Returns { orders, mode, truncated } or { error: { status, code, message } }.
 */
export async function shpCsvSelect(db, query) {
  if (query.get('orderNos')) {
    const nos = shpCsvParseOrderNos(query.get('orderNos'));
    if (!nos.length) return { error: { status: 400, code: 'INVALID', message: 'No valid order numbers.' } };
    if (nos.length > SHP_CSV_LIMITS.ticked) return { error: { status: 400, code: 'TOO_MANY', message: `Tick at most ${SHP_CSV_LIMITS.ticked} orders.` } };
    const found = await shpCsvLoad(db, nos);
    const orders = [...found.values()].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || String(b.order_no).localeCompare(String(a.order_no)));
    return { orders, mode: 'ticked', truncated: false };
  }
  const listed = await adminListShippingOrders(db, {
    status: query.get('status') || 'open', type: query.get('type') || undefined, client: query.get('client'), q: query.get('q'), limit: SHP_CSV_LIMITS.filtered + 1,
  });
  const truncated = listed.orders.length > SHP_CSV_LIMITS.filtered;
  const nos = listed.orders.slice(0, SHP_CSV_LIMITS.filtered).map((o) => o.orderNo);
  const found = await shpCsvLoad(db, nos);
  return { orders: nos.map((n) => found.get(n)).filter(Boolean), mode: 'filter', truncated };
}
