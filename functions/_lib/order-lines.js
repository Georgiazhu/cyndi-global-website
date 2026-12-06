// Order lines of the new ordering flow: colour x size x quantity per product, chosen when a purchase order is placed.
//
//   ORDER_LIMITS                                          { LINES, QTY }
//   buildOrderLines(db, { projectNo, clientId, items, unitPrices? })
//       -> { snapshot, pieces, goods, productIds }       throws orderError-shaped errors (status, code)
//   orderableProducts(db, projectNo, clientId)            -> [{ productId, sku, name, image, colors, sizes, tiers, moq, tierUnitPrice, note }]
//   tierUnitFor(pricingJson, quantity)                    -> unit price of the quantity tier (0 when the product has no price)
//
// Request: items = [{ productId, colorId, size, qty, note? }]. The product must be on the confirmed Shortlist of the project and not
// hidden; colour and size must be those of the product ('' when the product has none). A quantity of 0 drops the entry, the same
// (product, colour, size) twice is summed, and the unit price is the quantity tier of the TOTAL quantity of that product.
// There is no cap and no "remaining" quantity: the Shortlist has no quantities.
import { coloursOf, sizesOf, tierUnitPrice } from './selection.js';

export const ORDER_LIMITS = Object.freeze({ LINES: 200, QTY: 100000, NOTE: 300, MAX_UNIT_PRICE: 100000 });
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const orderError = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });
const parseArray = (raw) => { try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
export const tierUnitFor = (pricing, quantity) => tierUnitPrice(pricing, quantity);

/** Tiers [{ quantity, price }] sorted by quantity (only valid numbers). */
function tiersOf(pricing) {
  return parseArray(pricing).filter((t) => t && Number.isFinite(Number(t.quantity)) && Number.isFinite(Number(t.price)))
    .map((t) => ({ quantity: Number(t.quantity), price: round2(t.price) })).sort((a, b) => a.quantity - b.quantity);
}
const PRODUCT_SQL = `SELECT l.line_no, l.product_id, l.note, p.id AS found_id, p.sku, p.name, p.image, p.colors_json, p.sizes_json, p.pricing_json,
    COALESCE(p.hidden, 0) AS hidden
  FROM selection_sheet_lines l LEFT JOIN showcase_products p ON p.id = l.product_id AND p.client_id = ?2
  WHERE l.project_no = ?1 ORDER BY l.line_no ASC`;

/** The approved Shortlist products of a project with what the order drawer needs (colours with ids, sizes, tiers). */
export async function orderableProducts(db, projectNo, clientId, { withPrice = true } = {}) {
  const rows = (await db.prepare(PRODUCT_SQL).bind(projectNo, clientId).all()).results || [];
  return rows.filter((r) => r.found_id != null && Number(r.hidden) !== 1).map((r) => {
    const tiers = tiersOf(r.pricing_json);
    return {
      productId: r.product_id, sku: String(r.sku || r.product_id), name: String(r.name || 'Product'), image: String(r.image || ''),
      colors: coloursOf(r).map((c) => ({ id: c.id, name: c.name, hex: c.hex })), sizes: sizesOf(r), note: String(r.note || ''),
      ...(withPrice ? { tiers, moq: tiers.length ? tiers[0].quantity : null, tierUnitPrice: tiers.length ? tiers[0].price : null } : {}),
    };
  });
}

function parseUnitPrices(raw, productIds) {
  const out = new Map();
  if (raw == null) return out;
  if (!Array.isArray(raw)) throw orderError(400, 'BAD_PRICE', 'Unit prices must be a list');
  for (const e of raw) {
    const pid = typeof e?.productId === 'string' ? e.productId : '';
    if (!productIds.has(pid) || out.has(pid)) throw orderError(400, 'UNKNOWN_PRODUCT', 'A unit price names a product that is not on the confirmed Shortlist');
    const v = e.unitPrice;
    const price = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN);
    if (!Number.isFinite(price) || price <= 0 || price > ORDER_LIMITS.MAX_UNIT_PRICE) {
      throw orderError(400, 'BAD_PRICE', `A unit price must be a number above 0 and at most ${ORDER_LIMITS.MAX_UNIT_PRICE}`);
    }
    out.set(pid, round2(price));
  }
  return out;
}

/** Validates the request against the confirmed Shortlist and builds the order snapshot rows. */
export async function buildOrderLines(db, { projectNo, clientId, items, unitPrices = null }) {
  if (!Array.isArray(items) || !items.length) throw orderError(400, 'BAD_ITEMS', 'Choose at least one product with a quantity');
  if (items.length > ORDER_LIMITS.LINES * 5) throw orderError(400, 'BAD_ITEMS', 'Too many order lines');
  const rows = (await db.prepare(PRODUCT_SQL).bind(projectNo, clientId).all()).results || [];
  if (!rows.length) throw orderError(409, 'EMPTY_SELECTION', 'The confirmed selection has no products');
  const byId = new Map(rows.map((r) => [r.product_id, r]));
  const merged = new Map(); // key product|colour|size -> { r, colour, size, qty, note }
  for (const e of items) {
    if (!e || typeof e !== 'object' || Array.isArray(e) || typeof e.productId !== 'string') throw orderError(400, 'BAD_ITEMS', 'An order line is not valid');
    if (e.lineNo !== undefined) throw orderError(400, 'BAD_ITEMS', 'Order lines name a product, colour, size and quantity');
    const qty = typeof e.qty === 'number' ? e.qty : Number.NaN;
    if (!Number.isInteger(qty) || qty < 0 || qty > ORDER_LIMITS.QTY) throw orderError(400, 'BAD_QUANTITY', 'A quantity must be a whole number of pieces');
    const r = byId.get(e.productId);
    if (!r) throw orderError(400, 'UNKNOWN_PRODUCT', 'A product is not part of the confirmed Shortlist');
    if (r.found_id == null || Number(r.hidden) === 1) throw orderError(409, 'PRODUCT_UNAVAILABLE', 'A product of this Shortlist is no longer available; ask Cyndi');
    const colours = coloursOf(r);
    const sizes = sizesOf(r);
    const colorId = e.colorId === undefined || e.colorId === null ? '' : e.colorId;
    const size = e.size === undefined || e.size === null ? '' : e.size;
    if (typeof colorId !== 'string' || typeof size !== 'string') throw orderError(400, 'BAD_ITEMS', 'Colour and size must be text');
    let colour = null;
    if (colours.length) {
      colour = colours.find((c) => c.id === colorId) || null;
      if (!colour) throw orderError(400, 'INVALID_COLOUR', 'Choose one of the colours of this product', { productId: e.productId });
    } else if (colorId !== '') throw orderError(400, 'INVALID_COLOUR', 'This product has no colours', { productId: e.productId });
    if (sizes.length) {
      if (!sizes.includes(size)) throw orderError(400, 'INVALID_SIZE', 'Choose one of the sizes of this product', { productId: e.productId });
    } else if (size !== '') throw orderError(400, 'INVALID_SIZE', 'This product has no sizes', { productId: e.productId });
    let note = '';
    if (e.note !== undefined && e.note !== null) {
      if (typeof e.note !== 'string' || e.note.length > ORDER_LIMITS.NOTE * 2) throw orderError(400, 'BAD_ITEMS', 'A note is too long');
      note = e.note.trim().slice(0, ORDER_LIMITS.NOTE);
    }
    if (qty === 0) continue; // an empty cell is not part of the order
    const key = JSON.stringify([e.productId, colour ? colour.id : '', size]);
    const prev = merged.get(key);
    if (prev) { prev.qty += qty; if (!prev.note) prev.note = note; } else merged.set(key, { r, colour, size, qty, note });
    if (merged.get(key).qty > ORDER_LIMITS.QTY) throw orderError(400, 'BAD_QUANTITY', `A line holds at most ${ORDER_LIMITS.QTY} pieces`);
  }
  if (!merged.size) throw orderError(400, 'BAD_QUANTITY', 'Enter a quantity for at least one product');
  if (merged.size > ORDER_LIMITS.LINES) throw orderError(400, 'BAD_ITEMS', `An order holds at most ${ORDER_LIMITS.LINES} lines`);
  const totalByProduct = new Map();
  for (const m of merged.values()) totalByProduct.set(m.r.product_id, (totalByProduct.get(m.r.product_id) || 0) + m.qty);
  const overrides = parseUnitPrices(unitPrices, new Set(byId.keys()));
  for (const pid of overrides.keys()) if (!totalByProduct.has(pid)) throw orderError(400, 'UNKNOWN_PRODUCT', 'A unit price names a product that is not on this order');
  const snapshot = [];
  for (const m of merged.values()) {
    const pid = m.r.product_id;
    const unitPrice = overrides.get(pid) ?? tierUnitFor(m.r.pricing_json, totalByProduct.get(pid));
    if (!(unitPrice > 0)) throw orderError(409, 'PRICE_MISSING', 'A product of this Shortlist has no price yet; ask Cyndi');
    snapshot.push({
      productId: pid, name: String(m.r.name || 'Product'), sku: String(m.r.sku || pid), colorId: m.colour ? m.colour.id : '',
      color: m.colour ? m.colour.name : '', size: m.size, quantity: m.qty, unitPrice, lineTotal: round2(m.qty * unitPrice),
      setupFee: 0, printFee: 0, decoration: '', ...(m.note ? { note: m.note } : {}),
    });
  }
  return {
    snapshot, pieces: snapshot.reduce((s, it) => s + it.quantity, 0), goods: round2(snapshot.reduce((s, it) => s + it.lineTotal, 0)),
    productIds: [...totalByProduct.keys()],
  };
}
