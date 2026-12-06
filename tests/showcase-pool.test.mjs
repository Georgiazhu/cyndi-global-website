// Legacy dashboard flows after the retirement of the per-account showcase pool (D30). Run: node --test tests/showcase-pool.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  ensureDashboardSchema, loadDashboard, mutateDashboard,
  adminUpdateOrderPricing,
  adminUpdateProject, listAdminProjects,
} from '../functions/_lib/dashboard.js';
import * as dashboard from '../functions/_lib/dashboard.js';
import { insertLegacyOrder, insertLegacyProject } from './helpers/legacy-order-fixture.mjs';
import { ensureClientShowcaseSchema } from '../functions/_lib/client-showcase.js';
import { ensureRedemptionSchema } from '../functions/_lib/redemption.js';
// Minimal D1-compatible wrapper over node:sqlite so the real SQL runs in tests.
function d1(sqlite) {
  return {
    prepare(sql) {
      return {
        args: [],
        bind(...a) { this.args = a; return this; },
        async run() {
          const r = sqlite.prepare(sql).run(...this.args);
          return { success: true, meta: { changes: Number(r.changes || 0) } };
        },
        async all() { return { results: sqlite.prepare(sql).all(...this.args) }; },
        async first() { return sqlite.prepare(sql).get(...this.args) || null; },
      };
    },
    // db.batch: the statements run in order inside one transaction (all or nothing), like D1
    async batch(list) {
      const out = [];
      sqlite.exec('BEGIN');
      try {
        for (const st of list) out.push(await st.run());
        sqlite.exec('COMMIT');
      } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
      return out;
    },
  };
}

async function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT, display_name TEXT, username TEXT, status TEXT);
    CREATE TABLE orders (order_no TEXT PRIMARY KEY, customer_id INTEGER, customer_name TEXT, customer_email TEXT,
      items_json TEXT, item_count INTEGER, total REAL, status TEXT, created_at TEXT, status_updated_at TEXT);
    CREATE TABLE showcase_categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER DEFAULT 0, updated_at TEXT NOT NULL);
    CREATE TABLE showcase_products (id TEXT PRIMARY KEY, category_id TEXT NOT NULL, sku TEXT, name TEXT,
      image TEXT, colors_json TEXT, sizes_json TEXT, pricing_json TEXT, sort INTEGER DEFAULT 0, updated_at TEXT NOT NULL);
    INSERT INTO customers VALUES (1,'alice@example.com','Alice','alice','active'),(2,'bob@example.com','Bob','bob','active');
    INSERT INTO showcase_categories VALUES ('apparel','Apparel',10,'2026-01-01');
    INSERT INTO showcase_products VALUES
      ('p1','apparel','HD-01','Hoodie','','[{"name":"Black"}]','["S","M"]','[{"quantity":1,"price":38}]',10,'2026-01-01'),
      ('p2','apparel','CP-02','Cap','','[{"name":"Navy"}]','["OS"]','[{"quantity":1,"price":14}]',20,'2026-01-01'),
      ('p3','apparel','BT-08','Bottle','','[{"name":"Steel"}]','["OS"]','[{"quantity":1,"price":22}]',30,'2026-01-01');
  `);
  const db = d1(sqlite);
  await ensureDashboardSchema(db);
  await ensureClientShowcaseSchema(db);
  return { db, sqlite, alice: { id: 1, email: 'alice@example.com', displayName: 'Alice' } };
}

// The old per-account showcase pool (client_showcase_pools) is retired (D30, S3a wiring): rows may stay in the table, nothing reads them.
// This file keeps the legacy dashboard flows that still run on shortlist_json / stage (orders, pricing, delivery city) and proves the pool
// no longer matters. The shortlist itself now lives in the selection sheet (tests/selection-endpoints.test.mjs, tests/selection.test.mjs).
test('a leftover pool row changes nothing: the old catalogue stays whole, the old shortlist functions are gone, the row is untouched', async () => {
  const { db, sqlite, alice } = await fixture();
  assert.equal((await loadDashboard(db, alice)).showcase.length, 3);
  sqlite.prepare("INSERT INTO client_showcase_pools (customer_id, product_ids_json, updated_at) VALUES ('1', '[\"p1\",\"p3\"]', 't')").run();
  assert.equal((await loadDashboard(db, alice)).showcase.length, 3, 'the pool row is ignored');
  assert.equal(dashboard.adminPublishShortlist, undefined, 'replaced by the project Showcase');
  assert.equal(dashboard.adminSetStage, undefined, 'the stage follows the phase');
  assert.equal(sqlite.prepare('SELECT product_ids_json FROM client_showcase_pools').get().product_ids_json, '["p1","p3"]');
});
test('legacy order and pricing flow on the old columns, delivery city on the project row', async () => {
  const { db, sqlite, alice } = await fixture();
  const clientProject = await insertLegacyProject(db, { user: alice, title: 'Client project' });
  assert.ok(clientProject.projectNo.startsWith('PRJ-'));
  // The old confirmOrder path is closed (tests/legacy-gates.test.mjs); the readers and the repricing run on an ORD- row put in by SQL.
  const order = await insertLegacyOrder(db, { orderNo: 'ORD-26-901-01', projectNo: clientProject.projectNo, user: alice, items: [
    { name: 'Bottle', sku: 'BT-08', size: 'OS', quantity: 12, color: 'Steel', unitPrice: 22 },
    { name: 'Bottle', sku: 'BT-08', size: 'OS', quantity: 8, color: 'Black', unitPrice: 22 },
  ] });
  const afterOrder = await loadDashboard(db, alice);
  const placed = afterOrder.orders.find((o) => o.id === order.orderNo);
  assert.deepEqual(placed.items.map((it) => [it[1], it[2], it[3], it[4]]), [
    ['BT-08', 'OS', 12, 'Steel'], ['BT-08', 'OS', 8, 'Black'],
  ]);
  assert.equal(afterOrder.inventory.find((r) => r.sku === 'BT-08' && r.color === 'Steel').onHand, 12);
  assert.equal(placed.total, 440); // (12 + 8) × $22 base price
  // Cyndi adds setup / per-piece decoration fees to the final order (one guarded batch with an audit row, so audit_log must exist).
  await ensureRedemptionSchema(db);
  const priced = await adminUpdateOrderPricing(db, order.orderNo, [
    { index: 0, setupFee: 50, printFee: 1.5, decoration: 'embroidery' },
  ], 'Cyndi Global');
  assert.equal(priced.total, 508); // 12×22 + 50 + 12×1.5 + 8×22
  const repriced = (await loadDashboard(db, alice)).orders.find((o) => o.id === order.orderNo);
  assert.equal(repriced.total, 508);
  assert.equal(repriced.items[0][7], 50);
  assert.equal(repriced.items[0][8], 1.5);
  // Delivery City is stored on the project, returned to client/admin, and editable.
  const clientCity = await insertLegacyProject(db, { user: alice, title: 'Delivery test', deliveryCity: 'Singapore' });
  assert.equal((await loadDashboard(db, alice)).projects.find((p) => p.id === clientCity.projectNo).deliveryCity, 'Singapore');
  const rawCity = await db.prepare('SELECT delivery_city FROM client_projects WHERE project_no = ?1').bind(clientCity.projectNo).first();
  assert.equal(rawCity.delivery_city, 'Singapore');
  // Cyndi's create needs the account's company (tests/user-permission.test.mjs and tests/selection-endpoints.test.mjs cover it); this
  // database has no companies, so the second project is a plain row and the admin list and edit are what is under test.
  const adminCity = await insertLegacyProject(db, { user: alice, title: 'Admin delivery', deliveryCity: 'London' });
  assert.equal((await listAdminProjects(db)).find((p) => p.id === adminCity.projectNo).deliveryCity, 'London');
  await adminUpdateProject(db, adminCity.projectNo, { deliveryCity: 'Dubai' }, 'Cyndi Global');
  assert.equal((await loadDashboard(db, alice)).projects.find((p) => p.id === adminCity.projectNo).deliveryCity, 'Dubai');
});
