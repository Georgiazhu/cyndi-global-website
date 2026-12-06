// Order numbers and project numbers across a year change. Orders stay grouped under their PROJECT number: PRJ-26-014 gives ORD-26-014-NN even when
// the order is placed in 2027. New project numbers take the year of the clock. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/order-number-year.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderNoForProject } from '../functions/_lib/dashboard.js';
import { createProject } from '../functions/_lib/selection.js';
import { PROJECT_ORDER_NO_RE, isProjectOrderNo } from '../functions/_lib/orders.js';
import { CLIENT_A, selWorld } from './helpers/selection-fixture.mjs';

const T2026 = new Date('2026-12-31T23:59:59.000Z');
const T2027 = new Date('2027-01-01T00:00:00.000Z');
function ordersDb(existing = []) {
  const w = selWorld();
  for (const no of existing) w.sqlite.prepare("INSERT INTO orders (order_no, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at) VALUES (?, 'x', 'x@example.invalid', '[]', 0, 0, 'confirmed', 't', 't')").run(no);
  return w;
}

test('orderNoForProject: the year comes from the project number, not the clock', async () => {
  const w = ordersDb();
  assert.equal(await orderNoForProject(w.db, 'PRJ-26-012', T2026), 'ORD-26-012-01');
  assert.equal(await orderNoForProject(w.db, 'PRJ-26-012', T2027), 'ORD-26-012-01', 'placed in 2027, still grouped under PRJ-26-012');
  assert.equal(await orderNoForProject(w.db, 'PRJ-27-003', T2026), 'ORD-27-003-01');
  assert.equal(await orderNoForProject(w.db, 'PRJ-27-003', T2027), 'ORD-27-003-01');
});

test('the sequence of a project continues across the year change; another project of the new year starts at 01', async () => {
  const w = ordersDb(['ORD-26-012-01', 'ORD-26-012-02', 'ORD-27-012-01']);
  assert.equal(await orderNoForProject(w.db, 'PRJ-26-012', T2027), 'ORD-26-012-03', 'continues under the project number, whatever the clock says');
  assert.equal(await orderNoForProject(w.db, 'PRJ-27-012', T2027), 'ORD-27-012-02');
  assert.equal(await orderNoForProject(w.db, 'PRJ-27-013', T2027), 'ORD-27-013-01');
  assert.equal(await orderNoForProject(w.db, 'PRJ-26-012', T2026), 'ORD-26-012-03');
});

test('a malformed project number takes the year of the clock (the order gates refuse such a project earlier)', async () => {
  const w = ordersDb();
  assert.equal(await orderNoForProject(w.db, 'weird-012', T2026), 'ORD-26-012-01');
  assert.equal(await orderNoForProject(w.db, 'weird-012', T2027), 'ORD-27-012-01');
  assert.equal(await orderNoForProject(w.db, 'PRJ-xx-012', T2027), 'ORD-27-012-01');
});

test('new project numbers use the year of the clock; the sequence restarts each year', async () => {
  const w = selWorld();
  const make = (now) => createProject(w.db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', fields: { title: 'Kit' }, now });
  assert.equal((await make('2026-12-31T23:59:00.000Z')).projectNo, 'PRJ-26-001');
  assert.equal((await make('2026-12-31T23:59:30.000Z')).projectNo, 'PRJ-26-002');
  assert.equal((await make('2027-01-01T00:00:00.000Z')).projectNo, 'PRJ-27-001');
  assert.equal((await make('2027-03-01T10:00:00.000Z')).projectNo, 'PRJ-27-002');
  assert.equal((await make('2026-12-31T23:59:59.000Z')).projectNo, 'PRJ-26-003', 'a late 2026 clock continues 2026');
});

test('both order-number patterns accept a 2027 project order number', () => {
  assert.ok(PROJECT_ORDER_NO_RE.test('ORD-27-003-01'));
  assert.ok(isProjectOrderNo('ORD-27-003-01'));
  assert.ok(isProjectOrderNo('ORD-26-1000-12'));
  assert.ok(!isProjectOrderNo('ORD-27-3-01'));
});

test('the admin orders route accepts the same numbers', async () => {
  const code = (await import('node:fs')).readFileSync(new URL('../functions/api/admin/orders.js', import.meta.url), 'utf8');
  const m = /const PROJECT_ORDER_NO_RE = (\/.+\/);/.exec(code);
  assert.ok(m);
  const re = new RegExp(m[1].slice(1, -1));
  for (const no of ['ORD-26-012-01', 'ORD-27-003-01', 'ORD-27-1204-15']) assert.ok(re.test(no), no);
});
