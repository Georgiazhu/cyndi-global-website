// Shared helpers for the customer-facing endpoints that P2 switched to the capability model
// (user-permission-design.md §5.1, §5.2, §5.4).
//
//   * catalogue reads scoped by client_id (clientId always comes from requireClientCapability,
//     never from the request);
//   * whitelist serialisation: price keys exist only with price.view, stock keys only with
//     inventory.view. The helpers return the extra keys; callers spread them into a fixed base object,
//     so a field added to the table later is absent from the response until someone lists it here;
//   * tagging rows that Cyndi creates from the admin side with the client they belong to.

/** Key names that must never appear in a response for a role without the capability (spec T4). */
export const PRICE_KEY_RE = /price|amount|total|subtotal|charge|fee|cost|currency/i;
export const STOCK_KEY_RE = /available|reserved|onhand|stock|threshold|incoming|damaged/i;

export const hasPrice = (caps) => caps.has('price.view');
export const hasStock = (caps) => caps.has('inventory.view');
/** `fields` only for a role with price.view; otherwise nothing (the keys are not generated). */
export const priceOnly = (caps, fields) => (hasPrice(caps) ? fields : {});
export const stockOnly = (caps, fields) => (hasStock(caps) ? fields : {});

// Price keys of an order line snapshot (items_json): left out for a role without price.view.
export const LINE_PRICE_KEYS = Object.freeze(['unitPrice', 'lineTotal', 'currency', 'price']); // 'price' is the retail shop line snapshot
export function withoutLinePrices(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const out = { ...item };
  for (const k of LINE_PRICE_KEYS) delete out[k];
  return out;
}

// The old per-account showcase pool (client_showcase_pools) is retired (D30, 2026-11-27): nothing reads it any more. The table and
// its rows stay untouched until the clean-up slice. The catalogue boundary is the product's client_id; which products a project
// offers is the project's Showcase list (project_showcase_items, D28), checked by the selection endpoints.

/**
 * The client's whole catalogue: its categories and products. `productColumns` is a fixed column list written in
 * code by the caller, never request data. Rows of other clients and rows without a client are never read.
 * Hidden products (hidden = 1) are never offered to a client, so they are left out here and in loadClientProductsById.
 */
export function catalogStatements(db, ctx, productColumns) {
  const clientId = Number(ctx.clientId);
  return [
    db.prepare('SELECT id, name, sort FROM showcase_categories WHERE client_id = ?1 ORDER BY sort ASC, name ASC').bind(clientId),
    db.prepare(`SELECT ${productColumns} FROM showcase_products WHERE client_id = ?1 AND COALESCE(hidden, 0) = 0 ORDER BY sort ASC, name ASC`).bind(clientId),
  ];
}
export async function loadClientCatalog(db, ctx, productColumns) {
  const [catStmt, prodStmt] = catalogStatements(db, ctx, productColumns);
  const cats = await catStmt.all();
  const prods = await prodStmt.all();
  return { categories: cats.results || [], products: prods.results || [] };
}

/**
 * Products of this client by id, as a Map. Ids of other clients are simply not found. Hidden products are left out, unless
 * `includeHidden` is set (Cyndi's own views and the lines of a selection sheet, which must still be readable); then every row
 * carries `hidden` (0 or 1) so the caller can tell.
 */
export async function loadClientProductsById(db, clientId, ids, columns, { includeHidden = false } = {}) {
  const list = [...new Set((ids || []).map(String))];
  if (!list.length) return new Map();
  const marks = list.map((_, i) => `?${i + 2}`).join(', ');
  const select = includeHidden ? `${columns}, COALESCE(hidden, 0) AS hidden` : columns;
  const hiddenSql = includeHidden ? '' : ' AND COALESCE(hidden, 0) = 0';
  const res = await db.prepare(`SELECT ${select} FROM showcase_products WHERE client_id = ?1${hiddenSql} AND id IN (${marks})`)
    .bind(Number(clientId), ...list).all();
  return new Map((res.results || []).map((r) => [String(r.id), r]));
}

// ---- tagging rows created from the admin side -------------------------------------------------

const TAGGABLE = Object.freeze({
  client_projects: 'project_no',
  orders: 'order_no',
  showcase_products: 'id',
  showcase_categories: 'id',
});

/** The client a customer account belongs to (membership row), or null. */
export async function clientIdOfMember(db, customerId) {
  try {
    const row = await db.prepare('SELECT client_id FROM client_users WHERE customer_id = ?1').bind(Number(customerId)).first();
    return row?.client_id == null ? null : Number(row.client_id);
  } catch { return null; }
}

/**
 * Give a new row its client_id, only while it has none (never overwrites). Best effort: a database that
 * does not have the column yet (migration 0020 B not applied) keeps working, the row stays untagged and
 * is invisible to every client until it is assigned.
 */
export async function tagClient(db, table, key, clientId) {
  const keyColumn = TAGGABLE[table];
  if (!keyColumn || clientId == null || key == null) return false;
  try {
    const res = await db.prepare(`UPDATE ${table} SET client_id = ?1 WHERE ${keyColumn} = ?2 AND client_id IS NULL`)
      .bind(Number(clientId), key).run();
    return Number(res?.meta?.changes) > 0;
  } catch (e) {
    if (!/no such column|no such table/i.test(e?.message || '')) console.error('tag client:', String(e?.message || e).slice(0, 120));
    return false;
  }
}

/**
 * Client for a catalogue row that Cyndi creates in the admin console: the requested client when it exists,
 * else the only client there is (single-tenant installs), else null (left unassigned on purpose).
 */
export async function catalogClientId(db, requested) {
  try {
    const wanted = Number(requested);
    if (Number.isInteger(wanted) && wanted > 0) {
      const row = await db.prepare("SELECT id FROM clients WHERE id = ?1 AND status = 'active'").bind(wanted).first();
      return row ? Number(row.id) : null;
    }
    const rows = await db.prepare("SELECT id FROM clients WHERE status = 'active' LIMIT 2").all();
    const list = rows.results || [];
    return list.length === 1 ? Number(list[0].id) : null;
  } catch { return null; }
}
