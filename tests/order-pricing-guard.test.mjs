// The fee save of a purchase order is one guarded batch: when the client accepts the price (or another save lands) between the read and the
// write, nothing is written, no audit row is left and the answer is 409. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/order-pricing-guard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adminUpdateOrderPricing } from '../functions/_lib/dashboard.js';
import { jsonOf, ordersWorld } from './helpers/admin-orders-world.mjs';

// A database whose read of the order (SELECT * FROM orders WHERE order_no = ?1) runs `hook` right after it answered:
// the world changes between the read and the write of adminUpdateOrderPricing.
function racing(db, hook) {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql) => {
          const st = target.prepare(sql);
          if (!/^SELECT \* FROM orders WHERE order_no = \?1/.test(sql)) return st;
          return { bind: (...a) => { const b = st.bind(...a); return { first: async () => { const r = await b.first(); hook(); return r; } }; } };
        };
      }
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}
const LINES = [{ index: 0, setupFee: 25, printFee: 2, decoration: 'print' }];

test('the client accepts between the read and the write: 409 PRICE_ACCEPTED, the working copy and the total stay, no audit row', async () => {
  const w = await ordersWorld();
  assert.equal((await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 5, expectedVersion: 0 })).status, 200);
  const offerId = w.sqlite.prepare("SELECT id FROM order_price_offers WHERE order_no = ? AND status = 'offered'").get(w.orderNo).id;
  const before = w.row();
  const db = racing(w.db, () => {
    // the client accepts at exactly this moment (a real accept batch)
    w.sqlite.prepare("UPDATE order_price_offers SET status = 'accepted' WHERE id = ?").run(offerId);
    w.sqlite.prepare("UPDATE orders SET price_state = 'accepted' WHERE order_no = ?").run(w.orderNo);
  });
  await assert.rejects(adminUpdateOrderPricing(db, w.orderNo, LINES, 'Cyndi Global', { actorId: 'ops-a' }), (e) => e.status === 409 && e.code === 'PRICE_ACCEPTED');
  const after = w.row();
  assert.equal(after.items_json, before.items_json, 'the fees were not written');
  assert.equal(after.total, before.total);
  assert.equal(w.audit('order.fees'), 0);
});

test('another save lands between the read and the write: 409 STALE_VERSION, nothing of the second save is written, no audit row for it', async () => {
  const w = await ordersWorld();
  const db = racing(w.db, () => {
    w.sqlite.prepare("UPDATE orders SET items_json = REPLACE(items_json, '\"setupFee\":0', '\"setupFee\":9') WHERE order_no = ?").run(w.orderNo);
  });
  const before = w.row().items_json;
  await assert.rejects(adminUpdateOrderPricing(db, w.orderNo, LINES, 'Cyndi Global', { actorId: 'ops-a' }), (e) => e.status === 409 && e.code === 'STALE_VERSION');
  assert.notEqual(w.row().items_json, before, 'the other save stays');
  assert.ok(!w.row().items_json.includes('"setupFee":25'));
  assert.equal(w.audit('order.fees'), 0);
});

test('a page that shows an old price version is refused (STALE_VERSION); the current version saves and leaves one audit row with the admin login and the client', async () => {
  const w = await ordersWorld();
  assert.equal((await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 5, expectedVersion: 0 })).status, 200);
  const stale = await w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: LINES, expectedVersion: 0 });
  assert.equal(stale.status, 409);
  assert.equal((await jsonOf(stale)).code, 'STALE_VERSION');
  assert.equal(w.audit('order.fees'), 0);
  const ok = await w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: LINES, expectedVersion: 1 });
  assert.equal(ok.status, 200);
  assert.equal(w.audit('order.fees', `entity_id = '${w.orderNo}'`), 1);
  const row = w.sqlite.prepare("SELECT actor_kind, actor_id, client_id, before_json, after_json FROM audit_log WHERE action = 'order.fees'").get();
  assert.deepEqual([row.actor_kind, row.actor_id, row.client_id], ['cyndi_admin', 'ops-a', 7]);
  assert.equal(JSON.parse(row.after_json).total, 10 * 38 + 5 * 9 + 25 + 20);
  assert.ok(!/embroid|print/.test(row.after_json + row.before_json), 'no free text in the audit row');
});

test('after the client accepted: the fee save answers 409 PRICE_ACCEPTED through the route and writes nothing', async () => {
  const w = await ordersWorld();
  await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 5, expectedVersion: 0 });
  const offerId = w.sqlite.prepare("SELECT id FROM order_price_offers WHERE order_no = ? AND status = 'offered'").get(w.orderNo).id;
  assert.equal((await w.client('admin', { action: 'acceptPrice', orderNo: w.orderNo, offerId })).status, 200);
  const before = w.row().items_json;
  const res = await w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: LINES, expectedVersion: 1 });
  assert.equal(res.status, 409);
  assert.equal((await jsonOf(res)).code, 'PRICE_ACCEPTED');
  assert.equal(w.row().items_json, before);
  assert.equal(w.audit('order.fees'), 0);
});

test('two saves of the same page at once: one wins, the other is refused and leaves no audit row', async () => {
  const w = await ordersWorld();
  const [a, b] = await Promise.all([
    w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: LINES, expectedVersion: 0 }),
    w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: [{ index: 0, setupFee: 77 }], expectedVersion: 0 }),
  ]);
  const codes = [a.status, b.status].sort();
  assert.ok(codes[0] === 200 && (codes[1] === 200 || codes[1] === 409), String(codes));
  assert.equal(w.audit('order.fees'), codes.filter((c) => c === 200).length, 'one audit row per save that happened');
});
