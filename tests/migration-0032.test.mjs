// Migration 0032: one index on orders(project_no, client_id). Replayable, changes no row, and the project reads use it.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/migration-0032.test.mjs   Every name is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { applyWhole, readMigration, snapshot, verificationRows } from './helpers/apply-migration.mjs';
const F = '0032_orders_project_index.sql';
const make = () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE orders (order_no TEXT PRIMARY KEY, client_id INTEGER, project_no TEXT, status TEXT)');
  db.exec("INSERT INTO orders VALUES ('ORD-26-001-01', 7, 'PRJ-26-001', 'confirmed'), ('ORD-26-002-01', 8, 'PRJ-26-002', 'confirmed')");
  return db;
};
test('0032: the index is created, the verification passes, rows are untouched, a replay changes nothing', () => {
  const db = make();
  const rows = JSON.stringify(db.prepare('SELECT * FROM orders ORDER BY order_no').all());
  assert.equal(verificationRows(db, F)[0].found, 0);
  applyWhole(db, F);
  assert.deepEqual(verificationRows(db, F).map((r) => [r.found, r.expected]), [[1, 1]]);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM orders ORDER BY order_no').all()), rows);
  const done = snapshot(db);
  applyWhole(db, F);
  assert.equal(snapshot(db), done);
});
test('0032: the project reads (client + project, and project alone) use the index', () => {
  const db = make();
  applyWhole(db, F);
  const plan = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join(' | ');
  assert.match(plan("SELECT order_no FROM orders WHERE client_id = 7 AND project_no = 'PRJ-26-001' AND order_no LIKE 'ORD-%'"), /idx_orders_project/);
  assert.match(plan("SELECT order_no FROM orders WHERE project_no = 'PRJ-26-001' AND order_no LIKE 'ORD-%'"), /idx_orders_project/);
});
test('0032: the file is well formed (one index, nothing dropped, no LIKE in code, never migrations apply)', () => {
  const text = readMigration(F);
  const code = text.replace(/--.*$/gm, '');
  assert.equal((code.match(/CREATE INDEX/gi) || []).length, 1);
  assert.ok(!/\b(DROP TABLE|ALTER TABLE|INSERT|UPDATE|DELETE|LIKE|GLOB)\b/i.test(code));
  assert.match(text, /Never use `wrangler d1 \.\.\. --remote` or `migrations apply`/);
  assert.match(text, /ROLLBACK/);
});
