// RETIRED (D30, S3a wiring, 2026-11-27): nothing in functions/ imports this file any more. The per-account pool is replaced by the
// project's Showcase list (selection.js, table project_showcase_items). The table client_showcase_pools and its rows stay as they are
// (no migration, no DROP) until the clean-up slice S6a deletes this file together with the table.
//
// Customer-specific Showcase pools.
//
// The global showcase_products table is Cyndi's catalogue. Each customer sees a
// curated subset of it: their own "showcase" / selection pool. Cyndi admins add
// new products and remove ones that do not fit the client's taste; shortlists
// for a project are then picked FROM that pool (by Cyndi or by the client).
//
// A customer with no pool row keeps the legacy behaviour (sees every catalogue
// product), so existing accounts are unaffected until an admin curates a pool.

const now = () => new Date().toISOString();
const parseJson = (raw, fallback) => {
  try {
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
};

const SCHEMA = `CREATE TABLE IF NOT EXISTS client_showcase_pools (
  customer_id TEXT PRIMARY KEY,
  product_ids_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
)`;

const HIDDEN_COLUMN = `ALTER TABLE showcase_products ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0`;
const schemaReady = new WeakMap();

export async function ensureClientShowcaseSchema(db) {
  if (schemaReady.has(db)) return schemaReady.get(db);
  const ready = (async () => {
    await db.prepare(SCHEMA).run();
    // Older databases predate the hide flag. Adding it here keeps every
    // client-facing catalogue query able to filter hidden products.
    try { await db.prepare(HIDDEN_COLUMN).run(); } catch { /* already there or table not created yet */ }
  })();
  schemaReady.set(db, ready);
  try { await ready; } catch (e) { schemaReady.delete(db); throw e; }
}

/** null = not curated yet (all catalogue products), [] = intentionally empty pool. */
export async function getCustomerPool(db, customerId) {
  await ensureClientShowcaseSchema(db);
  const row = await db.prepare(
    'SELECT product_ids_json FROM client_showcase_pools WHERE customer_id = ?1'
  ).bind(String(customerId ?? '')).first();
  if (!row) return null;
  const arr = parseJson(row.product_ids_json, []);
  return (Array.isArray(arr) ? arr : []).map(String);
}

/** Replace the products visible to one customer in their showcase. */
export async function setCustomerPool(db, customerId, productIds) {
  await ensureClientShowcaseSchema(db);
  const id = String(customerId ?? '');
  if (!id || id === '0') throw Object.assign(new Error('customerId is required'), { status: 400 });
  const unique = [...new Set((Array.isArray(productIds) ? productIds : []).map(String).filter(Boolean))];
  await db.prepare(`INSERT INTO client_showcase_pools (customer_id, product_ids_json, updated_at)
    VALUES (?1, ?2, ?3)
    ON CONFLICT(customer_id) DO UPDATE SET product_ids_json = excluded.product_ids_json, updated_at = excluded.updated_at`)
    .bind(id, JSON.stringify(unique), now()).run();
  // P2: the pool row also records the company of the account (membership row), so every named member of that
  // company inherits it. Best effort: before migration 0020 B the column is not there and nothing changes.
  try {
    await db.prepare(`UPDATE client_showcase_pools SET client_id = (SELECT client_id FROM client_users WHERE customer_id = CAST(?1 AS INTEGER))
      WHERE customer_id = ?1 AND EXISTS (SELECT 1 FROM client_users WHERE customer_id = CAST(?1 AS INTEGER))`).bind(id).run();
  } catch { /* no client_users / client_id yet */ }
  return { ok: true, customerId: id, count: unique.length };
}

/** Apply a customer's pool to a catalogue product list, preserving pool order. */
export function filterByPool(products, pool) {
  if (!Array.isArray(pool)) return products;
  const wanted = new Set(pool.map(String));
  const byId = new Map((products || []).map((p) => [String(p.id), p]));
  return pool.map((id) => byId.get(String(id))).filter(Boolean);
}

/** Pool membership as a plain id list, for picker checkboxes. */
export async function customerPoolIds(db, customerId) {
  const pool = await getCustomerPool(db, customerId);
  return pool;
}
