// Migration 0026 (price offers of a purchase order): A table, B orders columns (one statement at a time), C append-only triggers.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/migration-0026.test.mjs   Every name and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOneByOne, applyWhole, readMigration, snapshot, verificationRows } from './helpers/apply-migration.mjs';
import { MIGRATIONS_0026, d1, rows, selSqlite } from './helpers/selection-fixture.mjs';
import { PRICE_COLUMNS, PRICE_TABLES_DDL, ensureOrderPricingSchema } from '../functions/_lib/order-pricing-schema.js';
const allOk = (r) => r.length > 0 && r.every((x) => x.found === x.expected);
const ORDER = `INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, project_no, client_id)
  VALUES ('ORD-26-001-01', 6, 'N', 'n@example.com', '[{"name":"Hoodie","quantity":10,"unitPrice":38,"lineTotal":380}]', 10, 380, 'shipped', 't', 't', 'PRJ-26-001', 7)`;

test('0026: A, B (one by one), C on a database with an existing order; the order keeps its numbers and gets price_state fixed; replay changes nothing', () => {
  const sqlite = selSqlite({ P: false });
  sqlite.exec(ORDER);
  const orderBefore = JSON.stringify(rows(sqlite, 'SELECT order_no, items_json, item_count, total, status FROM orders'));
  applyWhole(sqlite, MIGRATIONS_0026.A);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0026.A)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0026.A)));
  const b = applyOneByOne(sqlite, MIGRATIONS_0026.B);
  assert.equal(b.length, 3); assert.deepEqual(b.filter((r) => r.error), []);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0026.B)));
  applyWhole(sqlite, MIGRATIONS_0026.C);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0026.C)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0026.C)));
  assert.equal(JSON.stringify(rows(sqlite, 'SELECT order_no, items_json, item_count, total, status FROM orders')), orderBefore);
  assert.deepEqual({ ...rows(sqlite, 'SELECT price_state, shipping_charge, price_version FROM orders')[0] }, { price_state: 'fixed', shipping_charge: null, price_version: 0 });
  const done = snapshot(sqlite);
  applyWhole(sqlite, MIGRATIONS_0026.A); applyWhole(sqlite, MIGRATIONS_0026.C);
  for (const r of applyOneByOne(sqlite, MIGRATIONS_0026.B)) assert.match(r.error || '', /duplicate column name/i);
  assert.equal(snapshot(sqlite), done, 'A and C replay, B only reports duplicates');
});

test('0026 C: an offer cannot be deleted and its amounts and version cannot change; the decision columns can', () => {
  const sqlite = selSqlite();
  sqlite.prepare(`INSERT INTO order_price_offers (order_no, version, items_json, goods, fees, shipping, total, estimate_total, offered_by, offered_at)
    VALUES ('ORD-26-001-01', 1, '[]', 100, 10, 5, 115, 100, 'ops', 't')`).run();
  for (const sql of ['DELETE FROM order_price_offers', 'UPDATE order_price_offers SET total = 1', 'UPDATE order_price_offers SET version = 2',
    "UPDATE order_price_offers SET items_json = '[1]'", "UPDATE order_price_offers SET offered_by = 'x'"]) {
    assert.throws(() => sqlite.prepare(sql).run(), /OFFER_IMMUTABLE/, sql);
  }
  sqlite.prepare("UPDATE order_price_offers SET status = 'accepted', decided_by = '6', decided_at = 't'").run();
  assert.throws(() => sqlite.prepare("UPDATE order_price_offers SET status = 'bogus'").run(), /CHECK/);
  assert.throws(() => sqlite.prepare("INSERT INTO order_price_offers (order_no, version, items_json, goods, fees, shipping, total, estimate_total, offered_by, offered_at) VALUES ('ORD-26-001-01', 1, '[]', 1, 1, 1, 1, 1, 'x', 't')").run(), /UNIQUE/);
  assert.throws(() => sqlite.prepare(`UPDATE order_price_offers SET reason = ?`).run('r'.repeat(601)), /CHECK/);
});

test('0026: the run-time schema creates the same table and columns as the files, and no trigger', async () => {
  const viaCode = selSqlite({ P: false });
  await ensureOrderPricingSchema(d1(viaCode));
  const viaFiles = selSqlite();
  const cols = (db, t) => db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS d, pk FROM pragma_table_info('${t}') ORDER BY name`).all();
  assert.deepEqual(cols(viaCode, 'order_price_offers'), cols(viaFiles, 'order_price_offers'));
  assert.deepEqual(cols(viaCode, 'orders'), cols(viaFiles, 'orders'));
  assert.equal(viaCode.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_price_offers%'").get().n, 0);
  const squash = (x) => x.replace(/\s+/g, '');
  const a = squash(readMigration(MIGRATIONS_0026.A));
  for (const ddl of PRICE_TABLES_DDL) assert.ok(a.includes(squash(ddl)), ddl.slice(0, 60));
  const b = readMigration(MIGRATIONS_0026.B);
  for (const [t, c, def] of PRICE_COLUMNS) assert.ok(b.includes(`ALTER TABLE ${t} ADD COLUMN ${c} ${def};`), c);
  for (const f of Object.values(MIGRATIONS_0026)) {
    for (const line of readMigration(f).split('\n').filter((l) => l.includes('--remote'))) assert.match(line, /Never use/, f);
  }
  assert.match(readMigration(MIGRATIONS_0026.B), /ONE STATEMENT AT A TIME/);
  assert.match(readMigration(MIGRATIONS_0026.C), /ROLLBACK/);
});
