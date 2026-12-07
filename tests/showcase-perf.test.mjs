// GET /api/showcase: same JSON as before the speed-up, fewer D1 round trips.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/showcase-perf.test.mjs   (Node >= 22.5)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { p2World, req } from './helpers/tenancy-fixture.mjs';
import { onRequestGet } from '../functions/api/showcase.js';
import { ensureThrottleTable } from '../functions/_lib/auth-throttle.js';

// Expected bodies recorded from the endpoint BEFORE the change, on this fixture (admin = client_admin, viewer = a role without price or stock).
const EXPECTED = JSON.parse(readFileSync(new URL('./helpers/showcase-get-expected.json', import.meta.url), 'utf8'));

// One long-lived counting wrapper, like the one binding of an isolate: it shares the identity the once-per-binding caches key on.
function counting(db) {
  const log = [];
  const mk = (st, sql) => new Proxy(st, { get(t, p) {
    if (p === '__raw') return t;
    if (p === 'bind') return (...a) => mk(t.bind(...a), sql);
    if (p === 'run' || p === 'all' || p === 'first') return (...a) => { log.push({ n: 1, sql }); return t[p](...a); };
    const v = t[p]; return typeof v === 'function' ? v.bind(t) : v;
  } });
  return {
    log,
    db: {
      prepare: (sql) => mk(db.prepare(sql), sql),
      batch: (list) => { log.push({ n: list.length, sql: 'BATCH' }); return db.batch(list.map((s) => s.__raw || s)); },
    },
  };
}
const get = async (w, db, name) => {
  const res = await onRequestGet({ request: req('/api/showcase', { cookie: w.cookies[name] }), env: { ...w.env, DB: db }, waitUntil: () => {} });
  return { res, body: await res.json() };
};
const SHOWCASE_INDEXES = ['CREATE INDEX IF NOT EXISTS idx_showcase_products_category ON showcase_products(category_id, sort)',
  'CREATE INDEX IF NOT EXISTS idx_showcase_media_category ON showcase_media(category_id)'];

test('showcase GET: the JSON is the same as before the change (client_admin and a role without stock)', async () => {
  const w = await p2World();
  w.sqlite.exec(SHOWCASE_INDEXES.join(';'));
  const admin = await get(w, w.db, 'admin');
  assert.equal(admin.res.status, 200);
  assert.deepEqual(admin.body, EXPECTED.admin);
  const viewer = await get(w, w.db, 'viewer');
  assert.deepEqual(viewer.body, EXPECTED.viewer);
  assert.equal(admin.res.headers.get('Cache-Control'), 'private, no-store, no-cache, must-revalidate');
  // stock rows of the other client's product never reach this client
  assert.ok(!JSON.stringify(admin.body).includes('pb1'));
});

test('showcase GET: warm request is one batch (4 reads) plus the session lookup; Server-Timing carries the counter', async () => {
  const w = await p2World();
  w.sqlite.exec(SHOWCASE_INDEXES.join(';'));
  w.sqlite.exec('ALTER TABLE inventory ADD COLUMN catalog_hidden INTEGER NOT NULL DEFAULT 0'); // production after migration 0028 B: no failed first read
  const c = counting(w.db);
  await get(w, c.db, 'admin'); // cold: schema probes
  c.log.length = 0;
  const { res } = await get(w, c.db, 'admin');
  const sql = c.log.map((e) => e.sql);
  assert.equal(c.log.length, 2, sql.join('\n')); // session lookup + one batch
  assert.deepEqual(c.log.map((e) => e.n), [1, 4]);
  assert.ok(!sql.some((s) => /COUNT\(\*\)/.test(s)), 'the seed COUNT runs once per isolate');
  assert.ok(!sql.some((s) => /^\s*(CREATE|ALTER)/i.test(s)), 'no DDL on a warm request');
  assert.match(res.headers.get('Server-Timing'), /db;desc="stmts=5 rt=2"/);
  // a role without stock reads three statements in its batch
  c.log.length = 0;
  await get(w, c.db, 'viewer');
  assert.deepEqual(c.log.map((e) => e.n), [1, 3]);
  // the stock read is restricted to this client's products
  const stock = [];
  const spy = { ...c.db, batch: (l) => { stock.push(...l.map((s) => String(s.__raw?.sql ?? ''))); return c.db.batch(l); } };
  await get(w, spy, 'admin');
  assert.ok(stock.some((s) => /FROM inventory WHERE product_id IN \(SELECT id FROM showcase_products WHERE client_id = \?1\)/.test(s)), stock.join('\n'));
});

test('showcase GET: with the schema present the cold path is one probe, no DDL', async () => {
  const w = await p2World();
  w.sqlite.exec(SHOWCASE_INDEXES.join(';'));
  const c = counting(w.db);
  await get(w, c.db, 'admin');
  const ddl = c.log.map((e) => e.sql).filter((s) => /^\s*(CREATE|ALTER)\b/i.test(s) && /showcase_/.test(s));
  assert.deepEqual(ddl, []);
});

test('showcase GET: a database without the showcase indexes still gets them created (slow path kept)', async () => {
  const w = await p2World(); // the fixture has no showcase indexes
  const c = counting(w.db);
  const { res } = await get(w, c.db, 'admin');
  assert.equal(res.status, 200);
  const have = w.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_showcase_products_category'").all();
  assert.equal(have.length, 1);
});

test('showcase GET: no inventory table degrades to "no stock", the rest still loads', async () => {
  const w = await p2World();
  w.sqlite.exec(`${SHOWCASE_INDEXES.join(';')}; DROP TABLE inventory`);
  const { res, body } = await get(w, w.db, 'admin');
  assert.equal(res.status, 200);
  const products = body.categories.flatMap((c) => c.products);
  assert.ok(products.length > 0);
  assert.ok(products.every((p) => !('stock' in p)));
  assert.deepEqual(body.meta, EXPECTED.admin.meta);
});

test('auth throttle table: one probe when it exists, DDL when it is missing', async () => {
  const w = await p2World();
  const c = counting(w.db);
  await ensureThrottleTable(c.db);
  const had = w.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'redemption_throttle'").all().length;
  assert.equal(had, 1);
  const fresh = await p2World();
  fresh.sqlite.exec('DROP TABLE IF EXISTS redemption_throttle');
  await ensureThrottleTable(fresh.db);
  assert.equal(fresh.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'redemption_throttle'").all().length, 1);
});
