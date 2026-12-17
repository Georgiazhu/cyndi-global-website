import { json } from '../_lib/auth.js';
import { withDbTiming } from '../_lib/db-timing.js';
import { runOnce } from '../_lib/ready-once.js';
import { ddlObjectNames, schemaPresent } from '../_lib/schema-probe.js';
import { showcaseSeed } from '../_lib/showcaseSeed.js';
import { authErrorResponse, requireClientCapability } from '../_lib/client-auth.js';
import { invClassifyError } from '../_lib/inventory.js';
import { catalogClientId, catalogStatements, hasPrice, hasStock, priceOnly } from '../_lib/client-scope.js';
import { ensureTenancyColumns } from '../_lib/tenancy-schema.js';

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

// Fast path: one read tells whether every table, index and migrated column exists; then no DDL runs.
// Only a settled result is cached per binding (ready-once.js), never an in-flight promise.
const PROBE = {
  objects: ddlObjectNames(SCHEMA),
  columns: MIGRATIONS.map((m) => /ALTER TABLE (\w+) ADD COLUMN (\w+)/.exec(m)).map((m) => `${m[1]}.${m[2]}`),
};
const schemaDone = new WeakSet();

// Exported so functions/api/showcase/orders.js reuses the same DDL instead of duplicating it.
export async function ensureSchema(env) {
  return runOnce(schemaDone, env.DB, async () => {
    if (await schemaPresent(env.DB, PROBE)) return;
    for (const stmt of SCHEMA) {
      try { await env.DB.prepare(stmt).run(); }
      catch (e) { console.error('showcase schema:', e?.message); }
    }
    // Existing tables keep their old shape; add the newer columns if missing.
    for (const stmt of MIGRATIONS) {
      try { await env.DB.prepare(stmt).run(); }
      catch (e) { console.error('showcase migration:', e?.message); }
    }
  });
}

// Seeds D1 on first access so the page is never blank with an empty admin console.
// If the admin has saved anything (meta or products), the seed is skipped and the database wins.
// The emptiness check runs once per isolate and binding (settled result only); a failed check is retried next time.
const seedChecked = new WeakSet();
function seedIfEmpty(env) {
  return runOnce(seedChecked, env.DB, () => seedIfEmptyNow(env));
}
async function seedIfEmptyNow(env) {
  try {
    const countRow = await env.DB.prepare('SELECT COUNT(*) AS n FROM showcase_products').first();
    if ((countRow?.n ?? 0) > 0) return true;

    const metaRow = await env.DB.prepare('SELECT data_json FROM showcase_meta WHERE id = 1').first();
    if (metaRow?.data_json) return true;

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
    // Seed rows belong to the only client on a single-client install, else to nobody (unassigned).
    const seedClient = await catalogClientId(env.DB, null);
    if (seedClient != null) {
      try {
        await env.DB.prepare('INSERT OR IGNORE INTO showcase_meta_client (client_id, data_json, updated_at) VALUES (?1, ?2, ?3)')
          .bind(seedClient, JSON.stringify(showcaseSeed.meta), ts).run();
      } catch (e) { console.error('showcase seed meta:', e?.message); }
      for (const table of ['showcase_categories', 'showcase_products']) {
        try { await env.DB.prepare(`UPDATE ${table} SET client_id = ?1 WHERE client_id IS NULL`).bind(seedClient).run(); } catch {}
      }
    }
    return true;
  } catch (e) {
    console.error('showcase seed:', e?.message);
    return false; // not settled: check again on the next request
  }
}

// GET /api/showcase — the signed-in client's categories + products + settings.
// Used by https://www.cyndiglobal.com/showcase/.
// Capability catalog.view (a live client_users row). 401 signed out, 403 NO_MEMBERSHIP / NO_CAPABILITY.
// Every query is scoped by the member's client_id; price keys exist only with price.view and stock keys
// only with inventory.view (they are not generated otherwise, see client-scope.js).
const SHOWCASE_HEADERS = {
  // Protected content must never be cached: private + no-store.
  'Cache-Control': 'private, no-store, no-cache, must-revalidate',
  Vary: 'Cookie',
};
// Settings are per client (showcase_meta_client, read with the member's client_id; spec §5.4). A client without a
// row gets meta: null. Only these keys leave the server; recipients are cut down to name and company (no e-mail).
const META_KEYS = ['title', 'subtitle', 'projectName', 'date'];
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, handleGet);
}
async function handleGet({ request, env }) {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'catalog.view');
  } catch (e) {
    return authErrorResponse(e, SHOWCASE_HEADERS);
  }
  try {
    await ensureSchema(env);
    await ensureTenancyColumns(env.DB);
    await seedIfEmpty(env);
    // One round trip: categories, products, this client's stock rows (only for roles that see stock) and the settings.
    const wantStock = hasStock(ctx.caps);
    // ORDER BY rowid keeps the row order of the old full-table read (the variants of a product keep their order).
    // Rows a stock receipt created (catalog_hidden = 1) are left out: the Catalog shows no number and sets no limit for them.
    const stockStmt = (hidden = true) => env.DB.prepare(
      `SELECT product_id, color_id, size, available FROM inventory WHERE product_id IN (SELECT id FROM showcase_products WHERE client_id = ?1)${hidden ? ' AND catalog_hidden = 0' : ''} ORDER BY rowid`)
      .bind(Number(ctx.clientId));
    const metaStmt = env.DB.prepare('SELECT data_json FROM showcase_meta_client WHERE client_id = ?1').bind(Number(ctx.clientId));
    // Keep original URLs for zoom, swatches and orders. Load the small card
    // images in the same authenticated, tenant-filtered catalog read.
    const previewColumn = ctx.membership?.clientCode === 'HRT'
      ? `, (SELECT m.image_data FROM showcase_media m
                 WHERE m.id = 'thumb:' || showcase_products.image AND m.content_type = 'image/webp') AS cover_preview` : '';
    const base = catalogStatements(env.DB, ctx,
      `id, category_id, sku, name, description, features_json, materials,
       image, gallery_json, colors_json, sizes_json, pricing_json,
       price_includes, price_notes_json, currency, spec, moq, lead_time, size_chart, sort, compact${previewColumn}`);
    // Customer-visible stock: only `available` per tracked variant (no sku, reserved,
    // incoming, damaged or threshold). A failing stock read degrades to "no stock" (untracked).
    const stockByProduct = new Map();
    let results;
    if (wantStock) {
      try {
        results = await env.DB.batch([...base, metaStmt, stockStmt()]);
      } catch (e) {
        if (/no such column: catalog_hidden/i.test(String(e?.message || e))) {
          // before migration 0028 B no row can be hidden: read every row
          try { results = await env.DB.batch([...base, metaStmt, stockStmt(false)]); } catch (e2) { console.error('showcase: stock lookup', e2?.message); }
        } else if (invClassifyError(e) !== 'missing_table') {
          // inventory table missing (or unreadable): same result as before, no stock, the rest still loads
          console.error('showcase: stock lookup', e?.message);
        }
      }
    }
    if (!results) results = await env.DB.batch([...base, metaStmt]);
    const [catRes, prodRes, metaRes, stockRes] = results;
    const catRows = catRes.results || [];
    const products = prodRes.results || [];
    for (const r of stockRes?.results || []) {
      if (!stockByProduct.has(r.product_id)) stockByProduct.set(r.product_id, []);
      stockByProduct.get(r.product_id).push({ colorId: r.color_id, size: r.size, available: r.available });
    }
    const byCategory = {};
    for (const p of products) {
      const stock = stockByProduct.get(p.id);
      (byCategory[p.category_id] ||= []).push({
        id: p.id,
        sku: p.sku,
        name: p.name,
        description: p.description,
        features: parse(p.features_json, []),
        materials: p.materials,
        image: p.image,
        ...(p.cover_preview ? { coverPreview: 'data:image/webp;base64,' + p.cover_preview } : {}),
        gallery: parse(p.gallery_json, []),
        colors: parse(p.colors_json, []),
        sizes: parse(p.sizes_json, []),
        spec: p.spec,
        moq: p.moq ?? null,
        leadTime: p.lead_time ?? null,
        sizeChart: parseCharts(p.size_chart),
        ...priceOnly(ctx.caps, {
          pricing: parse(p.pricing_json, []),
          priceIncludes: p.price_includes,
          priceNotes: parse(p.price_notes_json, []),
          currency: p.currency || '$',
        }),
        compact: Number(p.compact || 0) === 1,
        ...(stock ? { stock } : {}),
      });
    }
    const categories = catRows.map((c) => ({
      id: c.id,
      name: c.name,
      products: byCategory[c.id] || [],
    })).filter((c) => c.products.length > 0);
    let meta = null;
    const metaRow = metaRes.results?.[0] ?? null;
    const rawMeta = metaRow?.data_json ? parse(metaRow.data_json, null) : null;
    if (rawMeta && typeof rawMeta === 'object') {
      meta = {};
      for (const k of META_KEYS) if (typeof rawMeta[k] === 'string') meta[k] = rawMeta[k];
      if (Array.isArray(rawMeta.recipients)) {
        meta.recipients = rawMeta.recipients.slice(0, 10)
          .filter((r) => r && typeof r === 'object')
          .map((r) => ({ name: String(r.name || '').slice(0, 120), company: String(r.company || '').slice(0, 160) }));
      }
      // The disclaimer talks about prices: it goes only to roles that see prices.
      if (hasPrice(ctx.caps) && typeof rawMeta.disclaimer === 'string') meta.disclaimer = rawMeta.disclaimer;
    }
    const headers = ctx.membership?.clientCode === 'HRT'
      ? { ...SHOWCASE_HEADERS, 'X-Showcase-Layout': 'uniform' }
      : SHOWCASE_HEADERS;
    return json({ meta, categories }, 200, headers);
  } catch (e) {
    console.error('showcase GET:', String(e?.message || e).slice(0, 160));
    return json({ error: 'Failed to load showcase', categories: [], meta: null }, 500, SHOWCASE_HEADERS);
  }
}
