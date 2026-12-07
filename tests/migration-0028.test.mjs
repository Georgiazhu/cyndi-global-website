// Migration 0028 (stock receipts): A tables, B two columns (one statement at a time), C index, append-only triggers, go-live date.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/migration-0028.test.mjs   Every name and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOneByOne, applyWhole, readMigration, snapshot, verificationRows } from './helpers/apply-migration.mjs';
import { MIGRATIONS_0028, d1, rows, selSqlite } from './helpers/selection-fixture.mjs';
import { RECEIPT_COLUMNS, RECEIPT_TABLES_DDL, ensureStockReceiptSchema } from '../functions/_lib/stock-receipt-schema.js';
const allOk = (r) => r.length > 0 && r.every((x) => x.found === x.expected);
const MOVE = `INSERT INTO inventory_movements (sku, type, d_available, actor, created_at) VALUES ('HD-01-BLK-S', 'adjust', 3, 'admin:ops', 't')`;
test('0028: A, B (one by one), C on a database with stock rows and movements; they stay as they are; replay changes nothing', () => {
  const sqlite = selSqlite();
  sqlite.exec(MOVE);
  const before = JSON.stringify([rows(sqlite, 'SELECT * FROM inventory ORDER BY sku'), rows(sqlite, 'SELECT * FROM inventory_movements ORDER BY id')]);
  applyWhole(sqlite, MIGRATIONS_0028.A);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0028.A)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0028.A)));
  const b = applyOneByOne(sqlite, MIGRATIONS_0028.B);
  assert.equal(b.length, 2);
  assert.deepEqual(b.filter((r) => r.error), []);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0028.B)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0028.B)));
  applyWhole(sqlite, MIGRATIONS_0028.C);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0028.C)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0028.C)));
  // no back-fill: every existing stock row is visible (0), every old movement has no receipt
  assert.deepEqual(rows(sqlite, 'SELECT DISTINCT catalog_hidden AS h FROM inventory').map((r) => r.h), [0]);
  assert.deepEqual(rows(sqlite, 'SELECT DISTINCT receipt_id AS r FROM inventory_movements').map((r) => r.r), [null]);
  const strip = (r) => { const { catalog_hidden, ...rest } = r; return rest; };
  const after = JSON.stringify([rows(sqlite, 'SELECT * FROM inventory ORDER BY sku').map(strip), rows(sqlite, 'SELECT * FROM inventory_movements ORDER BY id').map(({ receipt_id, ...rest }) => rest)]);
  assert.equal(after, before, 'existing rows and movements are byte-identical apart from the two new columns');
  const done = snapshot(sqlite);
  applyWhole(sqlite, MIGRATIONS_0028.A);
  applyWhole(sqlite, MIGRATIONS_0028.C);
  for (const r of applyOneByOne(sqlite, MIGRATIONS_0028.B)) assert.match(r.error || '', /duplicate column name/i);
  assert.equal(snapshot(sqlite), done, 'A and C replay, B only reports duplicates');
});
test('0028 C: a receipt and its lines cannot be edited or deleted', () => {
  const sqlite = selSqlite();
  applyWhole(sqlite, MIGRATIONS_0028.A);
  applyOneByOne(sqlite, MIGRATIONS_0028.B);
  applyWhole(sqlite, MIGRATIONS_0028.C);
  sqlite.exec(`INSERT INTO stock_receipts (receipt_no, request_key, order_no, client_id, received_on, received_by, created_at)
    VALUES ('RCV-26-001-01-1', 'key-key-key-key-key', 'ORD-26-001-01', 7, '2026-12-01', 'admin:ops', 't')`);
  sqlite.exec(`INSERT INTO stock_receipt_lines (receipt_id, order_no, product_id, color_id, size, sku, ordered_qty, good_qty, damaged_qty)
    VALUES (1, 'ORD-26-001-01', 'p1', 'blk', 'S', 'HD-01-BLK-S', 10, 8, 2)`);
  for (const sql of ['DELETE FROM stock_receipts', "UPDATE stock_receipts SET note = 'x'", 'DELETE FROM stock_receipt_lines', 'UPDATE stock_receipt_lines SET good_qty = 9']) {
    assert.throws(() => sqlite.prepare(sql).run(), /RECEIPT_IMMUTABLE/, sql);
  }
  assert.throws(() => sqlite.exec("INSERT INTO stock_receipt_lines (receipt_id, order_no, product_id, sku, ordered_qty, good_qty, damaged_qty) VALUES (1, 'o', 'p', 's', 1, 0, 0)"), /CHECK/, 'an empty line is refused');
  assert.throws(() => sqlite.exec("INSERT INTO stock_receipts (receipt_no, request_key, order_no, client_id, received_on, received_by, created_at) VALUES ('RCV-x', 'key-key-key-key-key', 'o', 7, 'd', 'a', 't')"), /UNIQUE/, 'one request key, one receipt');
});
test('0028: the run-time schema creates the same tables and columns as the files, no trigger, and the go-live row', async () => {
  const viaCode = selSqlite();
  await ensureStockReceiptSchema(d1(viaCode));
  const viaFiles = selSqlite();
  applyWhole(viaFiles, MIGRATIONS_0028.A);
  applyOneByOne(viaFiles, MIGRATIONS_0028.B);
  const cols = (db, t) => db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS d, pk FROM pragma_table_info('${t}') ORDER BY name`).all();
  for (const t of ['stock_receipts', 'stock_receipt_lines', 'stock_settings', 'inventory', 'inventory_movements']) assert.deepEqual(cols(viaCode, t), cols(viaFiles, t), t);
  assert.equal(viaCode.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name IN ('trg_receipts_frozen', 'trg_receipts_no_delete')").get().n, 0);
  assert.equal(viaCode.prepare("SELECT COUNT(*) AS n FROM stock_settings WHERE key = 'receipts_tracking_from'").get().n, 1);
  const squash = (x) => x.replace(/\s+/g, '');
  const a = squash(readMigration(MIGRATIONS_0028.A));
  for (const ddl of RECEIPT_TABLES_DDL) assert.ok(a.includes(squash(ddl)), ddl.slice(0, 60));
  const b = readMigration(MIGRATIONS_0028.B);
  for (const [t, c, def] of RECEIPT_COLUMNS) assert.ok(b.includes(`ALTER TABLE ${t} ADD COLUMN ${c} ${def};`), c);
  for (const f of Object.values(MIGRATIONS_0028)) {
    const text = readMigration(f);
    for (const line of text.split('\n').filter((l) => l.includes('--remote'))) assert.match(line, /Never use/, f);
    assert.match(text, /Never use `wrangler d1 \.\.\. --remote` or `migrations apply`/, f);
    assert.ok(!/\b(DROP TABLE|ALTER TABLE \w+ (RENAME|DROP))/i.test(text.replace(/--.*$/gm, '')), `${f}: nothing is dropped or renamed`);
  }
  assert.match(readMigration(MIGRATIONS_0028.B), /ONE STATEMENT AT A TIME/);
  assert.match(readMigration(MIGRATIONS_0028.C), /ROLLBACK/);
});
