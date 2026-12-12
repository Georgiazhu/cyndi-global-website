// Migration 0029 (shipping orders): B two columns on orders (one statement at a time), C one unique index. No new table, so no part A.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/migration-0029.test.mjs   Every name and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOneByOne, applyWhole, readMigration, snapshot, verificationRows } from './helpers/apply-migration.mjs';
import { MIGRATIONS_0029, shippingWorld } from './helpers/shipping-world.mjs';
import { SHIPPING_COLUMNS, SHIPPING_INDEX_DDL, ensureShippingOrderSchema } from '../functions/_lib/shipping-order-schema.js';

const allOk = (r) => r.length > 0 && r.every((x) => x.found === x.expected);
const ORDER = (no, client, key) => `INSERT INTO orders (order_no, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, client_id, request_key)
  VALUES ('${no}', 'n', 'n@example.test', '[]', 0, 0, 'processing', 't', 't', ${client}, ${key})`;

test('0029: B (one by one) then C on a database with orders; existing rows are untouched; replay changes nothing', async () => {
  const { sqlite } = await shippingWorld({ migrate: false });
  sqlite.exec(ORDER('RDM-00001', 7, 'NULL').replace(', request_key)', ')').replace(', NULL)', ')'));
  const before = JSON.stringify(sqlite.prepare('SELECT * FROM orders ORDER BY order_no').all());
  const b = applyOneByOne(sqlite, MIGRATIONS_0029.B);
  assert.equal(b.length, 2);
  assert.deepEqual(b.filter((r) => r.error), []);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0029.B)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0029.B)));
  applyWhole(sqlite, MIGRATIONS_0029.C);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0029.C)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0029.C)));
  const strip = (r) => { const { request_key, client_ref, ...rest } = r; assert.equal(request_key, null); assert.equal(client_ref, null); return rest; };
  assert.equal(JSON.stringify(sqlite.prepare('SELECT * FROM orders ORDER BY order_no').all().map(strip)), before, 'old rows are byte-identical apart from the two new columns');
  const done = snapshot(sqlite);
  applyWhole(sqlite, MIGRATIONS_0029.C);
  for (const r of applyOneByOne(sqlite, MIGRATIONS_0029.B)) assert.match(r.error || '', /duplicate column name/i);
  assert.equal(snapshot(sqlite), done, 'C replays, B only reports duplicates');
});

test('0029 C: one key once per company; NULL keys repeat; another company may reuse a key', async () => {
  const { sqlite } = await shippingWorld({ migrate: false });
  applyOneByOne(sqlite, MIGRATIONS_0029.B);
  applyWhole(sqlite, MIGRATIONS_0029.C);
  sqlite.exec(ORDER('RDM-00001', 7, "'k1'"));
  assert.throws(() => sqlite.exec(ORDER('RDM-00002', 7, "'k1'")), /UNIQUE/);
  sqlite.exec(ORDER('RDM-00003', 8, "'k1'"));
  sqlite.exec(ORDER('RDM-00004', 7, 'NULL'));
  sqlite.exec(ORDER('RDM-00005', 7, 'NULL'));
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM orders WHERE order_no BETWEEN 'RDM-00001' AND 'RDM-00005'").get().n, 4);
});

test('0029: the run-time schema creates the same columns and index as the files; the files are well formed', async () => {
  const viaCode = (await shippingWorld({ migrate: false }));
  await ensureShippingOrderSchema(viaCode.db);
  const viaFiles = (await shippingWorld({ migrate: false }));
  applyOneByOne(viaFiles.sqlite, MIGRATIONS_0029.B);
  applyWhole(viaFiles.sqlite, MIGRATIONS_0029.C);
  const cols = (db) => db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS d FROM pragma_table_info('orders') ORDER BY name`).all();
  assert.deepEqual(cols(viaCode.sqlite), cols(viaFiles.sqlite));
  const idx = (db) => db.prepare("SELECT sql FROM sqlite_master WHERE name = 'ux_orders_request_key'").get().sql.replace(/\s+/g, ' ');
  assert.equal(idx(viaCode.sqlite), idx(viaFiles.sqlite));
  const b = readMigration(MIGRATIONS_0029.B);
  for (const [t, c, def] of SHIPPING_COLUMNS) assert.ok(b.includes(`ALTER TABLE ${t} ADD COLUMN ${c} ${def};`), c);
  assert.ok(readMigration(MIGRATIONS_0029.C).includes(`${SHIPPING_INDEX_DDL};`));
  const alters = b.split('\n').filter((l) => /^\s*ALTER TABLE/i.test(l));
  assert.equal(alters.length, 2, 'one statement per line');
  assert.match(b, /ONE STATEMENT AT A TIME/);
  assert.match(readMigration(MIGRATIONS_0029.C), /ROLLBACK/);
  for (const f of Object.values(MIGRATIONS_0029)) {
    const text = readMigration(f);
    assert.match(text, /Never use `wrangler d1 \.\.\. --remote` or `migrations apply`/, f);
    assert.ok(!/\b(DROP TABLE|ALTER TABLE \w+ (RENAME|DROP))/i.test(text.replace(/--.*$/gm, '')), `${f}: nothing is dropped or renamed`);
    assert.ok(!/\b(LIKE|GLOB)\b/i.test(text.replace(/--.*$/gm, '')), `${f}: no LIKE or GLOB pattern at all`);
  }
});
