import { json } from '../_lib/auth.js';
import { showcaseSeed } from '../_lib/showcaseSeed.js';
import { requireShowcaseCustomer } from './showcase/auth-lib.js';
import { invClassifyError } from '../_lib/inventory.js';
import { getCustomerPool, filterByPool } from '../_lib/client-showcase.js';

const parse = (raw, fallback) => {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
};

// Size charts are stored as a JSON array of image URLs. Older rows were
// written as a single URL string, so accept both and always return an array.
const parseCharts = (raw) => {
  if (!raw) return [];
  let val = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try { val = JSON.parse(trimmed); } catch { val = [trimmed]; }
    } else {
      val = [trimmed];
    }
  }
  if (!Array.isArray(val)) return [];
  return val.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean);
};

// The D1 tables may not exist yet (migration not run). Creating them idempotently here
// avoids an unhandled error (Worker 1101) and means no manual migration on first deploy.
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS showcase_categories (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS showcase_products (
     id TEXT PRIMARY KEY, category_id TEXT NOT NULL, sku TEXT, name TEXT NOT NULL, description TEXT,
     features_json TEXT, materials TEXT, image TEXT, gallery_json TEXT, colors_json TEXT, sizes_json TEXT,
     pricing_json TEXT, price_includes TEXT, price_notes_json TEXT, charges_json TEXT,
     currency TEXT NOT NULL DEFAULT '$', spec TEXT, moq INTEGER, lead_time INTEGER, size_chart TEXT,
     hidden INTEGER NOT NULL DEFAULT 0, compact INTEGER NOT NULL DEFAULT 0,
     sort INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS showcase_meta (
     id INTEGER PRIMARY KEY CHECK (id = 1), data_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS showcase_media (
     id TEXT PRIMARY KEY, category_id TEXT, file_name TEXT, content_type TEXT,
     image_data TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_showcase_products_category ON showcase_products(category_id, sort)`,
  `CREATE INDEX IF NOT EXISTS idx_showcase_media_category ON showcase_media(category_id)`,
];

// Column migration for tables created before these fields existed.
// ALTER TABLE ADD COLUMN is idempotent-safe via the error swallow below.
const MIGRATIONS = [
  `ALTER TABLE showcase_products ADD COLUMN spec TEXT`,
  `ALTER TABLE showcase_products ADD COLUMN moq INTEGER`,
  `ALTER TABLE showcase_products ADD COLUMN lead_time INTEGER`,
  `ALTER TABLE showcase_products ADD COLUMN size_chart TEXT`,
  `ALTER TABLE showcase_products ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE showcase_products ADD COLUMN compact INTEGER NOT NULL DEFAULT 0`,
];

let schemaReady = null;

// Exported so functions/api/showcase/orders.js reuses the same DDL instead of duplicating it.
export async function ensureSchema(env) {
  if (schemaReady) return schemaReady;
  schemaReady = (async () => {
    for (const stmt of SCHEMA) {
      try { await env.DB.prepare(stmt).run(); }
      catch (e) { console.error('showcase schema:', e?.message); }
    }
    // Existing tables keep their old shape; add the newer columns if missing.
    for (const stmt of MIGRATIONS) {
      try { await env.DB.prepare(stmt).run(); }
      catch (e) { console.error('showcase migration:', e?.message); }
    }
  })();
  return schemaReady;
}

// Seeds D1 on first access so the page is never blank with an empty admin console.
// If the admin has saved anything (meta or products), the seed is skipped and the database wins.
async function seedIfEmpty(env) {
  try {
    const countRow = await env.DB.prepare('SELECT COUNT(*) AS n FROM showcase_products').first();
    if ((countRow?.n ?? 0) > 0) return false;

    const metaRow = await env.DB.prepare('SELECT data_json FROM showcase_meta WHERE id = 1').first();
    if (metaRow?.data_json) return false;

    const ts = new Date().toISOString();
    const statements = [];

    showcaseSeed.categories.forEach((cat, ci) => {
      statements.push(
        env.DB.prepare('INSERT OR REPLACE INTO showcase_categories (id, name, sort, updated_at) VALUES (?1, ?2, ?3, ?4)')
          .bind(cat.id, cat.name, (ci + 1) * 10, ts)
      );
      cat.products.forEach((p, pi) => {
        statements.push(
          env.DB.prepare(
            `INSERT OR REPLACE INTO showcase_products
               (id, category_id, sku, name, description, features_json, materials, image, gallery_json,
                colors_json, sizes_json, pricing_json, price_includes, price_notes_json, charges_json,
                currency, spec, moq, lead_time, sort, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21)`
          ).bind(
            p.id, cat.id, p.sku || null, p.name, p.description || null,
            JSON.stringify(p.features || []), p.materials || null, p.image || null,
            JSON.stringify(p.gallery || []), JSON.stringify(p.colors || []), JSON.stringify(p.sizes || []),
            JSON.stringify(p.pricing || []), p.priceIncludes || null, JSON.stringify(p.priceNotes || []),
            JSON.stringify([]), p.currency || '$',
            p.spec || null, Number.isFinite(p.moq) ? p.moq : null,
            Number.isFinite(p.leadTime) ? p.leadTime : null, (pi + 1) * 10, ts
          )
        );
      });
    });

    statements.push(
      env.DB.prepare('INSERT OR REPLACE INTO showcase_meta (id, data_json, updated_at) VALUES (1, ?1, ?2)')
        .bind(JSON.stringify(showcaseSeed.meta), ts)
    );

    await env.DB.batch(statements);
    return true;
  } catch (e) {
    console.error('showcase seed:', e?.message);
    return false;
  }
}

// GET /api/showcase — categories + products + global settings.
// Used by https://www.cyndiglobal.com/showcase/.
// Requires a customer session with Showcase access (401 signed out, 403 no access).
export async function onRequestGet({ request, env }) {
  if (!env.DB) return json({ error: 'Database binding is not configured' }, 503);

  // Reject every request without access so the data cannot be fetched around the front end
  const gate = await requireShowcaseCustomer(request, env);
  if (gate.response) return gate.response;

  try {
    await ensureSchema(env);
    await seedIfEmpty(env);

    // This client's showcase is a curated pool carved out of the global catalogue.
    // Customers without a saved pool keep seeing the whole catalogue (legacy behaviour).
    const pool = await getCustomerPool(env.DB, gate.customer?.id ?? gate.customer?.user_id);

    const catRows = await env.DB.prepare(
      'SELECT id, name, sort FROM showcase_categories ORDER BY sort ASC, name ASC'
    ).all();
    const prodRows = await env.DB.prepare(
      `SELECT id, category_id, sku, name, description, features_json, materials,
              image, gallery_json, colors_json, sizes_json, pricing_json,
              price_includes, price_notes_json, currency, spec, moq, lead_time, size_chart, sort, compact
       FROM showcase_products WHERE COALESCE(hidden, 0) = 0 ORDER BY sort ASC, name ASC`
    ).all();

    // Customer-visible stock: only `available` per tracked variant (no sku, reserved,
    // incoming, damaged or threshold). Any failure degrades to "no stock" (untracked).
    const stockByProduct = new Map();
    try {
      const stockRows = await env.DB.prepare('SELECT product_id, color_id, size, available FROM inventory').all();
      for (const r of stockRows.results || []) {
        if (!stockByProduct.has(r.product_id)) stockByProduct.set(r.product_id, []);
        stockByProduct.get(r.product_id).push({ colorId: r.color_id, size: r.size, available: r.available });
      }
    } catch (e) {
      stockByProduct.clear();
      if (invClassifyError(e) !== 'missing_table') console.error('showcase: stock lookup', e?.message);
    }

    const byCategory = {};
    for (const p of filterByPool(prodRows.results || [], pool)) {
      const stock = stockByProduct.get(p.id);
      (byCategory[p.category_id] ||= []).push({
        id: p.id,
        sku: p.sku,
        name: p.name,
        description: p.description,
        features: parse(p.features_json, []),
        materials: p.materials,
        image: p.image,
        gallery: parse(p.gallery_json, []),
        colors: parse(p.colors_json, []),
        sizes: parse(p.sizes_json, []),
        pricing: parse(p.pricing_json, []),
        priceIncludes: p.price_includes,
        priceNotes: parse(p.price_notes_json, []),
        currency: p.currency || '$',
        spec: p.spec,
        moq: p.moq ?? null,
        leadTime: p.lead_time ?? null,
        sizeChart: parseCharts(p.size_chart),
        compact: Number(p.compact || 0) === 1,
        ...(stock ? { stock } : {}),
      });
    }

    const categories = (catRows.results || []).map((c) => ({
      id: c.id,
      name: c.name,
      products: byCategory[c.id] || [],
    })).filter((c) => c.products.length > 0);

    let meta = null;
    const metaRow = await env.DB.prepare('SELECT data_json FROM showcase_meta WHERE id = 1').first();
    if (metaRow?.data_json) meta = parse(metaRow.data_json, null);

    // Protected content must never be cached:
    //  public lets browsers and intermediaries cache the response, so content stays
    //  readable after sign-out and on shared machines. It must be private + no-store.
    return json({ meta, categories }, 200, {
      'Cache-Control': 'private, no-store, no-cache, must-revalidate',
      Vary: 'Cookie',
    });
  } catch (e) {
    return json({ error: e?.message || 'Failed to load showcase', categories: [], meta: null }, 500);
  }
}
