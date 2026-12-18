// Shipping orders (Portal "Shipping order", RDM-NNNNN, channel M5): validation, preview, atomic reserve, idempotency, scoping, permissions,
// cancel, ship progress, Cyndi's destination edit, audit and log hygiene. Every name, address and id here is made up.
// Run: SHOWCASE_DIR=... ~/.nvm/versions/node/v24.15.0/bin/node --test tests/shipping-orders.test.mjs   (Node >= 22.5)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAP, DEST, HOODIE_M, HOODIE_S, OTHER_TOTE, jsonOf, key, shippingWorld } from './helpers/shipping-world.mjs';
import { MEMBERS } from './helpers/tenancy-fixture.mjs';
import { SHIPPING_LIMITS, shippingStatusWord, validateDestination } from '../functions/_lib/shipping-orders.js';
import { CHANNELS, allowedNextStatuses, orderKind } from '../functions/_lib/order-channels.js';
import { cloneOrders } from './helpers/bulk-orders.mjs';

const L = (v, quantity) => ({ ...v, quantity });
const created = async (w, lines = [L(HOODIE_S, 5)], who = 'admin', over = {}) => {
  const res = await w.create(lines, who, over);
  const body = await jsonOf(res);
  assert.equal(res.status, 200, JSON.stringify(body));
  return body;
};
const tables = ['orders', 'order_stock_lines', 'inventory_movements', 'audit_log', 'redemption_throttle'];
const snapshot = (w) => JSON.stringify([tables.map((t) => w.count(t)), w.sqlite.prepare('SELECT sku, available, reserved FROM inventory ORDER BY sku').all().map((r) => ({ ...r }))]);
const sums = (w, product) => ({ ...w.sqlite.prepare('SELECT SUM(available) AS a, SUM(reserved) AS r FROM inventory WHERE product_id = ?').get(product) });
/** Records console output while fn runs (the code must never log a name, phone or address). */
async function withLogs(fn) {
  const seen = [];
  const saved = { error: console.error, log: console.log, warn: console.warn };
  for (const k of Object.keys(saved)) console[k] = (...a) => seen.push(a.map(String).join(' '));
  try { await fn(); } finally { Object.assign(console, saved); }
  return seen.join('\n');
}
const PII = ['Rita Recipient', '+1 555 0100', '12 Example Street', 'Suite 4', 'Springfield', 'Please call first', 'GIFT-7'];

test('validateDestination: required fields, limits, control characters, country list', () => {
  const ok = validateDestination(DEST({ name: '  Rita \u0007Recipient\u0000 ', countryCode: 'us' }));
  assert.equal(ok.name, 'Rita Recipient');
  assert.equal(ok.countryCode, 'US');
  const fieldsOf = (input) => { try { validateDestination(input); return []; } catch (e) { assert.equal(e.status, 400); assert.equal(e.code, 'INVALID'); return e.details.fields.map((f) => f.field); } };
  for (const f of ['name', 'phone', 'countryCode', 'city', 'address1']) assert.deepEqual(fieldsOf(DEST({ [f]: '' })), [f], `${f} is required`);
  for (const f of ['state', 'postalCode', 'address2', 'reference', 'note']) assert.deepEqual(fieldsOf(DEST({ [f]: '' })), [], `${f} is optional`);
  const max = { name: 120, phone: 40, state: 80, city: 120, postalCode: 40, address1: 200, address2: 200, reference: 60, note: 300 };
  for (const [f, n] of Object.entries(max)) {
    assert.deepEqual(fieldsOf(DEST({ [f]: 'x'.repeat(n) })), [], `${f} at the limit`);
    assert.deepEqual(fieldsOf(DEST({ [f]: 'x'.repeat(n + 1) })), [f], `${f} over the limit is refused, not cut`);
  }
  assert.deepEqual(fieldsOf(DEST({ countryCode: 'ZZ' })), ['countryCode']);
  assert.deepEqual(fieldsOf(DEST({ name: 5 })), ['name'], 'not text');
  assert.deepEqual(fieldsOf(DEST({ city: '   \u0001  ' })), ['city'], 'only blanks and control characters');
  assert.deepEqual(fieldsOf(null), ['name', 'phone', 'countryCode', 'city', 'address1']);
  const formula = validateDestination(DEST({ name: '=HYPERLINK("x")', note: '+1+1' }));
  assert.equal(formula.name, '=HYPERLINK("x")', 'text is kept as typed: nothing is exported to CSV, pages use textContent');
});

test('create: reserves the stock, writes one M5 order, the ledger and a PII-free audit row', async () => {
  const w = await shippingWorld();
  const body = await created(w, [L(HOODIE_S, 5), L(CAP, 2)]);
  assert.match(body.orderNo, /^RDM-\d{5}$/);
  assert.equal(body.statusWord, 'Pending Cyndi');
  assert.equal(body.units, 7);
  assert.deepEqual(w.stock('HD-01-BLK-S'), { available: 45, reserved: 5 });
  assert.deepEqual(w.stock('CP-02-OS'), { available: 8, reserved: 2 });
  assert.equal(w.count('order_stock_lines', `order_no = '${body.orderNo}' AND state = 'reserved'`), 2);
  assert.equal(w.count('inventory_movements', `ref_order_no = '${body.orderNo}' AND type = 'reserve'`), 2);
  const o = w.order(body.orderNo);
  assert.equal(o.status, 'processing');
  assert.equal(o.order_channel, 'M5');
  assert.equal(o.source_type, 'SHIPPING_ORDER');
  assert.equal(o.approval_status, 'NOT_REQUIRED');
  assert.equal(o.fulfilment_status, 'READY_FOR_DISPATCH');
  assert.equal(o.client_id, 7);
  assert.equal(o.portal_id, null);
  assert.equal(o.is_test, 0);
  assert.equal(o.customer_email, 'admin-a@example.com', 'the creating member, for the shipped mail');
  assert.equal(o.shipping_email, '');
  assert.equal(o.shipping_name, 'Rita Recipient');
  assert.equal(o.shipping_country_code, 'US');
  assert.equal(o.client_ref, 'GIFT-7');
  assert.equal(o.total, 0);
  assert.equal(o.item_count, 7);
  const items = JSON.parse(o.items_json);
  assert.equal(items.length, 2);
  assert.ok(!('image' in items[0]), 'the snapshot has no image');
  assert.equal(items[0].stockSku, 'HD-01-BLK-S');
  const audit = w.sqlite.prepare('SELECT * FROM audit_log WHERE entity_id = ?').all(body.orderNo);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'shipping.create');
  assert.equal(audit[0].actor_kind, 'client_user');
  assert.deepEqual(JSON.parse(audit[0].after_json), { channel: 'M5', lines: 2, units: 7 });
  assert.equal(orderKind(o), 'REQUISITION');
});

test('order numbers follow the existing RDM- sequence', async () => {
  const w = await shippingWorld();
  w.sqlite.prepare(`INSERT INTO orders (order_no, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at)
    VALUES ('RDM-00041', 'x', 'x@example.test', '[]', 0, 0, 'processing', 't', 't')`).run();
  assert.equal((await created(w)).orderNo, 'RDM-00042');
  assert.equal((await created(w)).orderNo, 'RDM-00043');
});

test('preview writes nothing and reports each line', async () => {
  const w = await shippingWorld();
  const before = snapshot(w);
  const res = await w.preview([L(HOODIE_S, 5), L(HOODIE_M, 99), L(CAP, 1)]);
  const body = await jsonOf(res);
  assert.equal(res.status, 200);
  assert.equal(body.ok, false);
  assert.deepEqual(body.lines.map((l) => [l.status, l.available]), [['ok', 50], ['short', 20], ['ok', 10]]);
  assert.deepEqual(body.shortages.map((s) => [s.requested, s.available]), [[99, 20]]);
  assert.equal(body.units, 105);
  assert.equal(snapshot(w), before, 'no order, no reserve, no audit row, no throttle hit');
  const fine = await jsonOf(await w.preview([L(HOODIE_S, 5)], 'admin', { destination: DEST({ postalCode: '' }) }));
  assert.equal(fine.ok, true);
  assert.equal(fine.warnings.length, 1, 'no postal code warns');
  assert.equal(snapshot(w), before);
  const bad = await w.preview([L(HOODIE_S, 5)], 'admin', { destination: DEST({ city: '' }) });
  assert.equal(bad.status, 400);
  assert.equal(snapshot(w), before);
});

test('idempotency: the same request key returns the first order and reserves once', async () => {
  const w = await shippingWorld();
  const k = key();
  const one = await jsonOf(await w.create([L(HOODIE_S, 5)], 'admin', { requestKey: k }));
  const two = await w.create([L(HOODIE_S, 5)], 'admin', { requestKey: k });
  const again = await jsonOf(two);
  assert.equal(two.status, 200);
  assert.equal(again.replayed, true);
  assert.equal(again.orderNo, one.orderNo);
  assert.equal(w.count('orders', "source_type = 'SHIPPING_ORDER'"), 1);
  assert.deepEqual(w.stock('HD-01-BLK-S'), { available: 45, reserved: 5 });
  // two clicks at once
  const k2 = key();
  const pair = await Promise.all([w.create([L(CAP, 1)], 'admin', { requestKey: k2 }), w.create([L(CAP, 1)], 'admin', { requestKey: k2 })]);
  const bodies = await Promise.all(pair.map(jsonOf));
  assert.deepEqual(pair.map((r) => r.status), [200, 200]);
  assert.equal(bodies[0].orderNo, bodies[1].orderNo);
  assert.equal(w.count('orders', "source_type = 'SHIPPING_ORDER'"), 2);
  assert.deepEqual(w.stock('CP-02-OS'), { available: 9, reserved: 1 });
  // another company cannot read an order with a guessed key: it just makes its own
  w.sqlite.prepare("UPDATE inventory SET available = 5 WHERE sku = 'OT-01-OS'").run();
  const other = await jsonOf(await w.create([L(OTHER_TOTE, 1)], 'adminB', { requestKey: k }));
  assert.notEqual(other.orderNo, one.orderNo);
  assert.equal(other.replayed, false);
  // a missing or malformed key is refused
  assert.equal((await w.create([L(CAP, 1)], 'admin', { requestKey: 'short' })).status, 400);
  assert.equal((await w.create([L(CAP, 1)], 'admin', { requestKey: undefined })).status, 400);
});

test('all or nothing: one short line creates nothing and lists every short variant', async () => {
  const w = await shippingWorld();
  const before = snapshot(w);
  const res = await w.create([L(HOODIE_S, 5), L(HOODIE_M, 21), L(CAP, 11)]);
  const body = await jsonOf(res);
  assert.equal(res.status, 409);
  assert.equal(body.code, 'INSUFFICIENT_STOCK');
  assert.deepEqual(body.details.shortages.map((s) => [s.n, s.requested, s.available]), [[2, 21, 20], [3, 11, 10]]);
  assert.equal(w.count('orders', "source_type = 'SHIPPING_ORDER'"), 0);
  assert.equal(snapshot(w), before, 'no order, no stock line, no ledger row, no audit row, no stock change');
  // a variant without a stock row
  const none = await w.create([L({ productId: 'pa1', colorId: 'blk', size: 'XL' }, 1)]);
  assert.equal(none.status, 409);
  assert.equal((await jsonOf(none)).code, 'UNAVAILABLE');
});

test('a loss of stock between the check and the batch rolls the whole order back', async () => {
  const w = await shippingWorld();
  // the pre-check sees 20, the database then holds 3: the CHECK constraint refuses the reserve and the order insert rolls back with it
  const realBatch = w.db.batch.bind(w.db);
  w.db.batch = async (stmts) => { w.sqlite.prepare("UPDATE inventory SET available = 3 WHERE sku = 'HD-01-BLK-M'").run(); return realBatch(stmts); };
  const res = await w.create([L(CAP, 2), L(HOODIE_M, 10)]);
  w.db.batch = realBatch;
  const body = await jsonOf(res);
  assert.equal(res.status, 409);
  assert.equal(body.code, 'INSUFFICIENT_STOCK');
  assert.deepEqual(body.details.shortages.map((s) => [s.requested, s.available]), [[10, 3]]);
  assert.equal(w.count('orders', "source_type = 'SHIPPING_ORDER'"), 0);
  assert.deepEqual(w.stock('CP-02-OS'), { available: 10, reserved: 0 }, 'the other line was not reserved either');
});

test('two orders for the last units: one is created, one gets 409', async () => {
  const w = await shippingWorld();
  const [a, b] = await Promise.all([w.create([L(HOODIE_M, 15)]), w.create([L(HOODIE_M, 15)], 'shared')]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.deepEqual(w.stock('HD-01-BLK-M'), { available: 5, reserved: 15 });
  assert.equal(w.count('orders', "source_type = 'SHIPPING_ORDER'"), 1);
});

test('limits: 301 lines, 200001 units, bad quantities, duplicates and a malformed body are 400 and write nothing', async () => {
  const w = await shippingWorld();
  const before = snapshot(w);
  const many = Array.from({ length: SHIPPING_LIMITS.maxLines + 1 }, (_, i) => ({ productId: 'pa1', colorId: 'blk', size: `S${i}`, quantity: 1 }));
  for (const lines of [many, [], null, 'x', [L(HOODIE_S, 0)], [L(HOODIE_S, -1)], [L(HOODIE_S, 1.5)], [L(HOODIE_S, '5')], [L(HOODIE_S, 200001)],
    [L(HOODIE_S, 120000), L(HOODIE_M, 90000)], [L(HOODIE_S, 1), L(HOODIE_S, 2)], [{ productId: 7, quantity: 1 }], [null], [{ ...HOODIE_S }]]) {
    const res = await w.create(lines);
    assert.equal(res.status, 400, JSON.stringify(lines).slice(0, 60));
    assert.equal((await jsonOf(res)).code, 'INVALID');
  }
  assert.equal(snapshot(w), before);
  const two = await w.create([L(HOODIE_S, 100000), L(HOODIE_M, 100000)]);
  assert.equal(two.status, 409, '200000 units in total is within the cap (then stock decides)');
});

function seed300(w) {
  const colors = '[{"id":"blk","name":"Black","hex":"#000"}]';
  const sizes = Array.from({ length: 300 }, (_, i) => `Z${String(i).padStart(3, '0')}`);
  w.sqlite.prepare(`INSERT INTO showcase_products (id, category_id, sku, name, description, features_json, image, gallery_json, colors_json, sizes_json,
    pricing_json, currency, sort, updated_at, client_id) VALUES ('pa3', 'cat-a', 'MX-03', 'Matrix tee', 'd', '[]', '', '[]', ?, ?, '[]', '$', 30, 't', 7)`)
    .run(colors, JSON.stringify(sizes));
  const ins = w.sqlite.prepare("INSERT INTO inventory VALUES (?, 'pa3', 'blk', ?, 5, 0, 0, 0, NULL, 'admin', 't', 't')");
  sizes.forEach((s, i) => ins.run(`MX-03-BLK-${String(i).padStart(3, '0')}`, s));
  return sizes;
}

test('300 variant lines are one all-or-nothing order; cancelling releases every line', async () => {
  const w = await shippingWorld();
  const sizes = seed300(w);
  const lines = sizes.map((size) => ({ productId: 'pa3', colorId: 'blk', size, quantity: 2 }));
  const res = await w.create(lines);
  const body = await jsonOf(res);
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.units, 600);
  assert.equal(w.count('orders', "source_type = 'SHIPPING_ORDER'"), 1);
  assert.equal(w.count('order_stock_lines', `order_no = '${body.orderNo}' AND state = 'reserved'`), 300);
  assert.equal(w.count('inventory_movements', `ref_order_no = '${body.orderNo}' AND type = 'reserve'`), 300);
  assert.deepEqual(sums(w, 'pa3'), { a: 900, r: 600 });
  assert.ok(Buffer.byteLength(w.order(body.orderNo).items_json) < SHIPPING_LIMITS.maxItemsJsonBytes);
  const cancel = await w.cancel(body.orderNo);
  assert.equal(cancel.status, 200);
  assert.deepEqual(sums(w, 'pa3'), { a: 1500, r: 0 });
  assert.equal(w.count('order_stock_lines', `order_no = '${body.orderNo}' AND state = 'released'`), 300);
  // one short line among 300: nothing at all is created
  w.sqlite.prepare("UPDATE inventory SET available = 1 WHERE sku = 'MX-03-BLK-150'").run();
  const short = await w.create(lines);
  assert.equal(short.status, 409);
  assert.equal(w.count('orders', "source_type = 'SHIPPING_ORDER' AND status = 'processing'"), 0);
  assert.equal(w.sqlite.prepare("SELECT SUM(reserved) AS r FROM inventory WHERE product_id = 'pa3'").get().r, 0);
});

test('scoping: another company\'s products, orders and detail are invisible', async () => {
  const w = await shippingWorld();
  const mine = await created(w, [L(CAP, 1)]);
  w.sqlite.prepare("UPDATE inventory SET available = 5 WHERE sku = 'OT-01-OS'").run();
  const theirs = await created(w, [L(OTHER_TOTE, 1)], 'adminB');
  // product of the other company: same answer as a product that does not exist
  const foreign = await w.create([L(OTHER_TOTE, 1)]);
  const missing = await w.create([L({ productId: 'nope', colorId: '', size: '' }, 1)]);
  assert.equal(foreign.status, 400);
  assert.deepEqual(await jsonOf(foreign), await jsonOf(missing));
  assert.equal((await w.preview([L(OTHER_TOTE, 1)])).status, 400);
  // lists, stock picker and detail
  const a = await jsonOf(await w.list('admin'));
  const b = await jsonOf(await w.list('adminB'));
  assert.deepEqual(a.orders.map((o) => o.orderNo), [mine.orderNo]);
  assert.deepEqual(b.orders.map((o) => o.orderNo), [theirs.orderNo]);
  assert.ok(!JSON.stringify(a).includes('OT-01') && !JSON.stringify(a.stock).includes('Other tote'));
  assert.ok(!JSON.stringify(b.stock).includes('Hoodie'));
  assert.equal((await w.detail(theirs.orderNo, 'admin')).status, 404);
  assert.equal((await w.detail(mine.orderNo, 'adminB')).status, 404);
  assert.equal((await w.cancel(theirs.orderNo, 'admin')).status, 404);
  assert.equal(w.order(theirs.orderNo).status, 'processing');
  assert.equal(w.stock('OT-01-OS').reserved, 1);
  // every colleague of the company sees the same orders
  assert.deepEqual((await jsonOf(await w.list('shared'))).orders.map((o) => o.orderNo), [mine.orderNo]);
  // an order of this company that is not a shipping order is never listed or opened
  w.sqlite.prepare("INSERT INTO orders (order_no, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, client_id) VALUES ('RDM-09999','x','x@example.test','[]',0,0,'processing','t','t',7)").run();
  assert.equal((await w.detail('RDM-09999')).status, 404);
  assert.equal((await w.cancel('RDM-09999')).status, 404);
});

test('stock picker: own variants with stock only', async () => {
  const w = await shippingWorld();
  w.sqlite.prepare("UPDATE inventory SET available = 0 WHERE sku = 'HD-01-BLK-M'").run();
  const body = await jsonOf(await w.list());
  assert.deepEqual(body.stock.map((p) => p.productId), ['pa2', 'pa1'].sort((x, y) => (x === 'pa2' ? -1 : 1)));
  const hoodie = body.stock.find((p) => p.productId === 'pa1');
  assert.deepEqual(hoodie.variants.map((v) => [v.colorId, v.colorName, v.size, v.available]), [['blk', 'Black', 'S', 50]]);
  assert.ok(body.countries.some((c) => c.code === 'US'));
  assert.deepEqual(body.limits, { maxLines: 300, maxUnits: 200000 });
  // stock created by a receipt (hidden from the Catalog) can be shipped
  w.sqlite.exec('ALTER TABLE inventory ADD COLUMN catalog_hidden INTEGER NOT NULL DEFAULT 0');
  w.sqlite.prepare("UPDATE inventory SET catalog_hidden = 1 WHERE sku = 'CP-02-OS'").run();
  assert.ok((await jsonOf(await w.list())).stock.some((p) => p.productId === 'pa2'));
  assert.equal((await w.create([L(CAP, 1)])).status, 200);
});

test('permissions per role and per action', async () => {
  const w = await shippingWorld();
  const mine = await created(w, [L(CAP, 1)]);
  const roles = Object.fromEntries(Object.entries(MEMBERS).map(([n, m]) => [n, m[2]]));
  const manage = ['admin', 'shared'];
  for (const who of Object.keys(roles)) {
    if (who === 'adminB' || who === 'viewerB') continue;
    const allowed = manage.includes(who);
    for (const [label, run] of [['GET', () => w.list(who)], ['detail', () => w.detail(mine.orderNo, who)], ['preview', () => w.preview([L(CAP, 1)], who)],
      ['create', () => w.create([L(CAP, 1)], who)], ['cancel', () => w.cancel(mine.orderNo, who)]]) {
      const res = await run();
      if (allowed) assert.ok([200, 409].includes(res.status), `${who} ${label}: ${res.status}`);
      else {
        assert.equal(res.status, 403, `${who} ${label}`);
        assert.equal((await jsonOf(res)).code, 'NO_CAPABILITY', `${who} ${label}`);
      }
    }
  }
  assert.equal(w.order(mine.orderNo).status === 'cancelled', true, 'only the allowed roles got through (the first cancel)');
  // not signed in, no company membership
  assert.equal((await w.run((await import('../functions/api/portal/shipping-orders.js')).onRequestGet, '/api/portal/shipping-orders')).status, 401);
  assert.equal((await w.post(w.body([L(CAP, 1)]), 'signup')).status, 403);
  assert.equal((await w.list('signup')).status, 403);
});

test('POST guards: cross-origin, content type, size, unknown action', async () => {
  const w = await shippingWorld();
  const before = snapshot(w);
  assert.equal((await w.post(w.body([L(CAP, 1)]), 'admin', { headers: { Origin: 'https://evil.example.test' } })).status, 403);
  assert.equal((await w.post(w.body([L(CAP, 1)]), 'admin', { headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await w.post({ ...w.body([L(CAP, 1)]), note: 'x'.repeat(130 * 1024) })).status, 413);
  assert.equal((await w.post({ action: 'explode' })).status, 400);
  assert.equal(snapshot(w), before);
});

test('rate limit: the 31st order within an hour gets 429 and writes nothing', async () => {
  const w = await shippingWorld();
  for (let i = 0; i < SHIPPING_LIMITS.perHour; i++) assert.equal((await w.create([L(HOODIE_S, 1)])).status, 200, `order ${i + 1}`);
  const limited = await w.create([L(HOODIE_S, 1)]);
  assert.equal(limited.status, 429);
  assert.ok((await jsonOf(limited)).details.retryAfter >= 1);
  assert.equal(w.count('orders', "source_type = 'SHIPPING_ORDER'"), 30);
  // a replay does not count and is not blocked
});

test('cancel releases the reserved stock exactly once; the audit row has no values', async () => {
  const w = await shippingWorld();
  const { orderNo } = await created(w, [L(HOODIE_S, 5), L(CAP, 2)]);
  const res = await w.cancel(orderNo);
  assert.equal(res.status, 200);
  assert.deepEqual(w.stock('HD-01-BLK-S'), { available: 50, reserved: 0 });
  assert.deepEqual(w.stock('CP-02-OS'), { available: 10, reserved: 0 });
  assert.equal(w.order(orderNo).status, 'cancelled');
  assert.equal(w.order(orderNo).fulfilment_status, 'CANCELLED');
  assert.equal(w.count('inventory_movements', `ref_order_no = '${orderNo}' AND type = 'release'`), 2);
  const again = await w.cancel(orderNo);
  assert.equal(again.status, 409);
  assert.deepEqual(w.stock('HD-01-BLK-S'), { available: 50, reserved: 0 }, 'not released twice');
  const audit = w.sqlite.prepare("SELECT before_json, after_json FROM audit_log WHERE entity_id = ? AND action = 'shipping.cancel'").all(orderNo);
  assert.equal(audit.length, 1);
  assert.deepEqual(JSON.parse(audit[0].after_json), { status: 'cancelled' });
  // the released units can be ordered again
  assert.equal((await w.create([L(HOODIE_S, 50)])).status, 200);
});

test('ship then cancel is 409; cancel then ship is 409 and ships nothing', async () => {
  const w = await shippingWorld();
  const a = (await created(w, [L(HOODIE_S, 5)])).orderNo;
  const shipped = await w.ship(a);
  assert.equal(shipped.status, 200, JSON.stringify(await jsonOf(shipped)));
  assert.equal((await w.cancel(a)).status, 409);
  assert.equal(w.order(a).status, 'shipped');
  assert.deepEqual(w.stock('HD-01-BLK-S'), { available: 45, reserved: 0 }, 'the shipped units left the warehouse');
  const b = (await created(w, [L(CAP, 3)])).orderNo;
  assert.equal((await w.cancel(b)).status, 200);
  assert.equal((await w.ship(b)).status, 409);
  assert.equal(w.count('shipments', `order_no = '${b}'`), 0);
  assert.deepEqual(w.stock('CP-02-OS'), { available: 10, reserved: 0 });
});

test('ship updates the progress the client and Cyndi see; the tracking link must be http(s)', async () => {
  const w = await shippingWorld();
  const { orderNo } = await created(w);
  const open = await jsonOf(await w.adminList());
  assert.deepEqual(open.counts, { open: 1, shipped: 0, delivered: 0, cancelled: 0 });
  assert.equal((await w.ship(orderNo, { trackingUrl: 'https://track.example.test/T1' })).status, 200);
  const row = (await jsonOf(await w.list())).orders[0];
  assert.equal(row.status, 'shipped');
  assert.equal(row.statusWord, 'Shipped');
  assert.deepEqual(row.shipment, { carrier: 'TestCarrier', trackingNo: 'TRK123', trackingUrl: 'https://track.example.test/T1' });
  assert.deepEqual((await jsonOf(await w.adminList())).counts, { open: 0, shipped: 1, delivered: 0, cancelled: 0 });
  assert.equal((await jsonOf(await w.adminList('?status=shipped'))).orders[0].shipment.carrier, 'TestCarrier');
  assert.equal(w.order(orderNo).fulfilment_status, 'ON_THE_WAY');
  // a stored non-http link is never handed to the page
  w.sqlite.prepare("UPDATE shipments SET tracking_url = 'javascript:alert(1)' WHERE order_no = ?").run(orderNo);
  assert.equal((await jsonOf(await w.list())).orders[0].shipment.trackingUrl, '');
  assert.equal((await jsonOf(await w.detail(orderNo))).order.shipment.trackingUrl, '');
});

test('the admin status path: M5 may only ship or cancel from processing; delivered is refused', async () => {
  const w = await shippingWorld();
  assert.deepEqual(allowedNextStatuses({ orderChannel: 'M5', status: 'processing' }), ['shipped', 'cancelled']);
  assert.deepEqual(allowedNextStatuses({ orderChannel: 'M5', status: 'shipped' }), ['in_transit', 'delivered']);
  assert.deepEqual(allowedNextStatuses({ orderChannel: 'M5', status: 'cancelled' }), []);
  assert.equal(CHANNELS.M5.label, 'Shipping order');
  const { orderNo } = await created(w, [L(HOODIE_S, 5)]);
  const bad = await w.adminStatus(orderNo, 'delivered', 'processing');
  assert.equal(bad.status, 409);
  assert.equal(w.order(orderNo).status, 'processing');
  assert.deepEqual(w.stock('HD-01-BLK-S'), { available: 45, reserved: 5 }, 'never delivered without going through ship');
  const cancel = await w.adminStatus(orderNo, 'cancelled', 'processing');
  assert.equal(cancel.status, 200, JSON.stringify(await jsonOf(cancel)));
  assert.deepEqual(w.stock('HD-01-BLK-S'), { available: 50, reserved: 0 }, 'Cyndi cancelling returns the stock too');
  const detail = await jsonOf(await w.run((await import('../functions/api/admin/orders.js')).onRequestGet, `/api/admin/orders?orderNo=${orderNo}`, { cookie: w.cookies.cyndi }));
  assert.ok(JSON.stringify(detail).includes('Shipping order'));
});

test('the old dashboard payload no longer carries shipping orders (and their addresses)', async () => {
  const w = await shippingWorld();
  const { orderNo } = await created(w);
  const { onRequestGet } = await import('../functions/api/portal/dashboard.js');
  const res = await onRequestGet({ request: (await import('./helpers/tenancy-fixture.mjs')).req('/api/portal/dashboard/', { cookie: w.cookies.admin }), env: w.env, waitUntil: () => {} });
  assert.equal(res.status, 200);
  const text = JSON.stringify(await res.json());
  assert.ok(text.includes('SHOWCASE-20260101-001'), 'the normal orders are still there');
  assert.ok(!text.includes(orderNo) && !text.includes('12 Example Street'));
});

test('status words', () => {
  assert.deepEqual(['processing', 'shipped', 'in_transit', 'delivered', 'cancelled'].map(shippingStatusWord),
    ['Pending Cyndi', 'Shipped', 'Shipped', 'Delivered', 'Closed']);
});
test('Mark delivered: allowed from shipped and in transit, refused from processing and cancelled, no stock movement, audit without personal data', async () => {
  const w = await shippingWorld();
  const a = (await created(w, [L(HOODIE_S, 5)])).orderNo;
  const b = (await created(w, [L(HOODIE_S, 4)])).orderNo;
  const c = (await created(w, [L(CAP, 2)])).orderNo;
  assert.equal((await w.adminStatus(a, 'delivered', 'processing')).status, 409, 'refused from processing');
  assert.equal((await w.ship(a)).status, 200);
  assert.equal((await w.ship(b)).status, 200);
  assert.equal((await w.cancel(c)).status, 200);
  assert.equal((await w.adminStatus(c, 'delivered', 'cancelled')).status, 409, 'refused from cancelled');
  assert.equal(w.order(c).status, 'cancelled');
  assert.equal((await w.adminStatus(b, 'in_transit', 'shipped')).status, 200);
  assert.equal((await jsonOf(await w.detail(b))).order.statusWord, 'Shipped', 'in transit still reads Shipped');
  const stock = JSON.stringify([w.stock('HD-01-BLK-S'), w.stock('CP-02-OS')]);
  const ledger = w.count('inventory_movements');
  const fromShipped = await w.adminStatus(a, 'delivered', 'shipped');
  assert.equal(fromShipped.status, 200, JSON.stringify(await jsonOf(fromShipped)));
  assert.equal((await w.adminStatus(b, 'delivered', 'in_transit')).status, 200);
  assert.equal(w.order(a).status, 'delivered');
  assert.equal(w.order(a).fulfilment_status, 'DELIVERED');
  assert.equal(w.order(b).status, 'delivered');
  assert.equal(JSON.stringify([w.stock('HD-01-BLK-S'), w.stock('CP-02-OS')]), stock, 'delivering never moves stock');
  assert.equal(w.count('inventory_movements'), ledger);
  const rows = (await jsonOf(await w.list())).orders;
  assert.deepEqual(rows.filter((o) => o.orderNo === a || o.orderNo === b).map((o) => o.statusWord), ['Delivered', 'Delivered']);
  assert.equal((await jsonOf(await w.detail(a))).order.statusWord, 'Delivered');
  assert.equal((await w.adminStatus(a, 'delivered', 'shipped')).status, 409, 'a second click is refused');
  const audit = w.sqlite.prepare("SELECT actor_kind, before_json, after_json, note FROM audit_log WHERE entity_id = ? AND action = 'order.status'").all(a);
  const last = audit.map((r) => [JSON.parse(r.before_json), JSON.parse(r.after_json)]).pop();
  assert.deepEqual(last, [{ status: 'shipped' }, { status: 'delivered' }]);
  assert.equal(audit.filter((r) => JSON.parse(r.after_json).status === 'delivered').length, 1, 'one audit row per change');
  const text = JSON.stringify(w.sqlite.prepare('SELECT * FROM audit_log WHERE entity_id = ?').all(a));
  for (const pii of PII) assert.ok(!text.includes(pii), pii);
  // the admin list: the new Delivered filter and counter
  const list = await jsonOf(await w.adminList('?status=delivered'));
  assert.deepEqual(list.orders.map((o) => o.orderNo).sort(), [a, b].sort());
  assert.deepEqual(list.counts, { open: 0, shipped: 0, delivered: 2, cancelled: 1 });
  assert.equal((await jsonOf(await w.adminList('?status=shipped'))).orders.length, 0);
  assert.equal((await jsonOf(await w.adminList('?status=all'))).orders.find((o) => o.orderNo === a).status, 'delivered', 'Cyndi sees the internal status');
});
test('a client of another company never sees a delivered order', async () => {
  const w = await shippingWorld();
  const a = (await created(w, [L(HOODIE_S, 5)])).orderNo;
  assert.equal((await w.ship(a)).status, 200);
  assert.equal((await w.adminStatus(a, 'delivered', 'shipped')).status, 200);
  assert.equal((await jsonOf(await w.detail(a, 'adminB'))).order ?? null, null);
  assert.equal((await w.detail(a, 'adminB')).status, 404);
  assert.ok(!(await jsonOf(await w.list('adminB'))).orders.some((o) => o.orderNo === a));
});

test('Cyndi list and detail: filters, full address, lines', async () => {
  const w = await shippingWorld();
  const a = (await created(w, [L(HOODIE_S, 5), L(CAP, 1)], 'admin', { destination: DEST({ name: 'Alice Example' }) })).orderNo;
  w.sqlite.prepare("UPDATE inventory SET available = 5 WHERE sku = 'OT-01-OS'").run();
  const b = (await created(w, [L(OTHER_TOTE, 1)], 'adminB', { destination: DEST({ name: 'Bob Example', city: 'Shelbyville' }) })).orderNo;
  const all = await jsonOf(await w.adminList('?status=all'));
  assert.deepEqual(all.orders.map((o) => o.orderNo), [b, a]);
  assert.deepEqual(all.orders.map((o) => o.clientId), [8, 7]);
  assert.ok(all.orders[0].clientName);
  assert.deepEqual((await jsonOf(await w.adminList('?client=7'))).orders.map((o) => o.orderNo), [a]);
  assert.deepEqual((await jsonOf(await w.adminList('?q=bob'))).orders.map((o) => o.orderNo), [b]);
  assert.deepEqual((await jsonOf(await w.adminList(`?q=${a}`))).orders.map((o) => o.orderNo), [a]);
  assert.ok(!JSON.stringify(all).includes('12 Example Street'), 'the list has no street address');
  const d = (await jsonOf(await w.adminList(`?orderNo=${a}`))).order;
  assert.equal(d.destination.address1, '12 Example Street');
  assert.equal(d.destination.phone, '+1 555 0100');
  assert.equal(d.lines.length, 2);
  assert.deepEqual(d.lines[0], { name: 'Hoodie', sku: 'HD-01', colorName: 'Black', colorHex: '#000', size: 'S', quantity: 5, image: '/img/h.jpg' });
  assert.ok(!('productId' in d.lines[0]) && !('colorIndex' in d.lines[0]), 'only the picture is added, no ids');
  const print = await jsonOf(await w.adminList(`?orderNos=${a},${b},RDM-77777`));
  assert.deepEqual(print.orders.map((o) => o.orderNo), [a, b]);
  assert.equal((await w.adminList('?orderNo=RDM-77777')).status, 404);
  assert.equal((await w.adminList('', null)).status, 401);
  assert.equal((await w.adminList('', w.cookies.admin)).status, 401, 'a client session is not an admin session');
});

test('Cyndi edits the destination: only while processing, same validation, names-only audit, the client sees it', async () => {
  const w = await shippingWorld();
  const { orderNo } = await created(w, [L(HOODIE_S, 5)]);
  const res = await w.edit(orderNo, DEST({ city: 'Shelbyville', postalCode: '90002', note: 'Leave at the desk' }));
  assert.equal(res.status, 200);
  assert.deepEqual((await jsonOf(res)).changed, ['city', 'postal_code', 'note']);
  const o = w.order(orderNo);
  assert.equal(o.shipping_city, 'Shelbyville');
  assert.equal(o.shipping_postal_code, '90002');
  assert.equal(o.notes, 'Leave at the desk');
  assert.equal(o.customer_name, 'Rita Recipient');
  assert.equal(o.item_count, 5, 'lines are not editable');
  assert.deepEqual(w.stock('HD-01-BLK-S'), { available: 45, reserved: 5 });
  const audit = w.sqlite.prepare("SELECT actor_kind, actor_id, before_json, after_json, note FROM audit_log WHERE action = 'shipping.edit'").all();
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_kind, 'cyndi_admin');
  assert.equal(audit[0].before_json, null);
  assert.deepEqual(JSON.parse(audit[0].after_json), { fields: ['city', 'postal_code', 'note'] });
  const text = JSON.stringify(audit);
  for (const v of ['Shelbyville', '90002', 'Leave at the desk', 'Springfield', '90001', 'Please call first']) assert.ok(!text.includes(v), v);
  // the client sees the new address and that Cyndi edited it; the client cannot edit
  const seen = (await jsonOf(await w.detail(orderNo))).order;
  assert.equal(seen.destination.city, 'Shelbyville');
  assert.equal(seen.editedByCyndi, true);
  const client = await w.run((await import('../functions/api/admin/shipping-orders.js')).onRequestPost, '/api/admin/shipping-orders',
    { cookie: w.cookies.admin, method: 'POST', body: { action: 'updateDestination', orderNo, expectedStatus: 'processing', fields: DEST() } });
  assert.equal(client.status, 401);
  // invalid input, unchanged input, wrong expectedStatus
  assert.equal((await w.edit(orderNo, DEST({ countryCode: 'ZZ' }))).status, 400);
  assert.equal((await w.edit(orderNo, DEST({ phone: '' }))).status, 400);
  const same = await w.edit(orderNo, DEST({ city: 'Shelbyville', postalCode: '90002', note: 'Leave at the desk' }));
  assert.deepEqual((await jsonOf(same)).changed, []);
  assert.equal(w.count('audit_log', "action = 'shipping.edit'"), 1, 'nothing changed, nothing written');
  assert.equal((await w.adminPost({ action: 'updateDestination', orderNo, fields: DEST() })).status, 400);
  assert.equal((await w.edit('RDM-77777', DEST())).status, 404);
  // not editable once shipped or cancelled
  assert.equal((await w.ship(orderNo)).status, 200);
  const late = await w.edit(orderNo, DEST({ city: 'Capital City' }));
  assert.equal(late.status, 409);
  assert.equal(w.order(orderNo).shipping_city, 'Shelbyville');
  const c = (await created(w, [L(CAP, 1)])).orderNo;
  await w.cancel(c);
  assert.equal((await w.edit(c, DEST({ city: 'Capital City' }))).status, 409);
});

test('no name, phone, address, note or reference reaches audit_log or the logs', async () => {
  const w = await shippingWorld();
  let orderNo;
  const logs = await withLogs(async () => {
    orderNo = (await created(w, [L(HOODIE_S, 5)])).orderNo;
    await w.create([L(HOODIE_S, 999)]); // refused
    await w.create([L(HOODIE_S, 1)], 'admin', { destination: DEST({ city: '' }) }); // refused
    await w.edit(orderNo, DEST({ address1: '99 Moved Road' }));
    await w.ship(orderNo);
    const c = (await created(w, [L(CAP, 1)])).orderNo;
    await w.cancel(c);
  });
  const audit = JSON.stringify(w.sqlite.prepare('SELECT * FROM audit_log').all());
  for (const v of [...PII, '99 Moved Road']) {
    assert.ok(!audit.includes(v), `audit_log has ${v}`);
    assert.ok(!logs.includes(v), `a log line has ${v}`);
  }
  assert.ok(w.count('audit_log') >= 5);
});

test('an unexpected failure is a generic 500 and logs no payload', async () => {
  const w = await shippingWorld();
  const realBatch = w.db.batch.bind(w.db);
  w.db.batch = async () => { throw new Error('disk on fire'); };
  let res;
  const logs = await withLogs(async () => { res = await w.create([L(HOODIE_S, 1)]); });
  w.db.batch = realBatch;
  assert.equal(res.status, 500);
  assert.ok(!JSON.stringify(await jsonOf(res)).includes('disk'));
  for (const v of PII) assert.ok(!logs.includes(v));
  assert.equal(w.count('orders', "source_type = 'SHIPPING_ORDER'"), 0);
});

test('without the migration the run-time schema adds the columns and the index (and a second start changes nothing)', async () => {
  const w = await shippingWorld({ migrate: false });
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('orders') WHERE name IN ('request_key', 'client_ref')").get().n, 0);
  const { orderNo } = await created(w);
  assert.equal(w.order(orderNo).client_ref, 'GIFT-7');
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'ux_orders_request_key'").get().n, 1);
});
test('F-10: an order-number collision is retried with a fresh number; when every try collides the answer is 409 "Please try again", never 500, and nothing is reserved', async () => {
  const w = await shippingWorld();
  const db = w.env.DB;
  const realBatch = db.batch.bind(db);
  const collide = () => Object.assign(new Error('D1_ERROR: UNIQUE constraint failed: orders.order_no: SQLITE_CONSTRAINT'), {});
  let calls = 0;
  db.batch = async (stmts) => { if (++calls <= 8) throw collide(); return realBatch(stmts); };
  const ok = await w.create([L(HOODIE_S, 1)]);
  assert.equal(ok.status, 200, 'eight collisions in a row are still absorbed');
  assert.equal(calls, 9);
  assert.deepEqual(w.stock('HD-01-BLK-S'), { available: 49, reserved: 1 });
  db.batch = async () => { throw collide(); };
  const before = snapshot(w);
  const res = await w.create([L(HOODIE_S, 1)]);
  const body = await jsonOf(res);
  assert.equal(res.status, 409);
  assert.equal(body.code, 'TRY_AGAIN');
  assert.match(body.error, /try again/i);
  db.batch = realBatch;
  assert.equal(snapshot(w), before, 'nothing reserved, no order, no audit row');
});
test('R01 replay: same key and same content returns the saved order with its real address and lines', async () => {
  const w = await shippingWorld();
  const k = key();
  const first = await created(w, [L(HOODIE_S, 5)], 'admin', { requestKey: k });
  const res = await w.create([L(HOODIE_S, 5)], 'admin', { requestKey: k });
  const again = await jsonOf(res);
  assert.equal(res.status, 200);
  assert.equal(again.replayed, true);
  assert.equal(again.orderNo, first.orderNo);
  assert.equal(again.units, 5);
  assert.equal(again.address.address1, '12 Example Street');
  assert.equal(again.address.city, 'Springfield');
  assert.deepEqual(again.lines.map((l) => [l.productId, l.colorId, l.size, l.quantity]), [['pa1', 'blk', 'S', 5]]);
  assert.equal(w.count('orders', "source_type = 'SHIPPING_ORDER'"), 1);
});
test('R01 replay: same key with a changed address or quantity is a 409 REQUEST_CONFLICT with the saved order and nothing written', async () => {
  const w = await shippingWorld();
  const k = key();
  const first = await created(w, [L(HOODIE_S, 5)], 'admin', { requestKey: k });
  const before = snapshot(w);
  const changedAddress = await w.create([L(HOODIE_S, 5)], 'admin', { requestKey: k, destination: DEST({ address1: '99 Other Road', city: 'Shelbyville' }) });
  const a = await jsonOf(changedAddress);
  assert.equal(changedAddress.status, 409);
  assert.equal(a.code, 'REQUEST_CONFLICT');
  assert.equal(a.details.orderNo, first.orderNo);
  assert.equal(a.details.units, 5);
  assert.equal(a.details.address.address1, '12 Example Street');
  assert.match(a.details.summary, /12 Example Street/);
  const changedQty = await w.create([L(HOODIE_S, 3)], 'admin', { requestKey: k });
  const q = await jsonOf(changedQty);
  assert.equal(changedQty.status, 409);
  assert.equal(q.code, 'REQUEST_CONFLICT');
  assert.equal(q.details.orderNo, first.orderNo);
  const changedVariant = await w.create([L(HOODIE_M, 5)], 'admin', { requestKey: k });
  assert.equal(changedVariant.status, 409);
  assert.equal(snapshot(w), before, 'nothing written');
  assert.equal(w.count('orders', "source_type = 'SHIPPING_ORDER'"), 1);
  assert.deepEqual(w.stock('HD-01-BLK-S'), { available: 45, reserved: 5 }, 'stock locked only for the saved quantity');
  assert.deepEqual(w.stock('HD-01-BLK-M'), { available: 20, reserved: 0 });
});
test('R01 replay: another company never sees the saved order of a key it does not own', async () => {
  const w = await shippingWorld();
  const k = key();
  const first = await created(w, [L(HOODIE_S, 5)], 'admin', { requestKey: k });
  w.sqlite.prepare("UPDATE inventory SET available = 5 WHERE sku = 'OT-01-OS'").run();
  const res = await w.create([L(OTHER_TOTE, 1)], 'adminB', { requestKey: k, destination: DEST({ address1: '1 Elsewhere' }) });
  const body = await jsonOf(res);
  assert.equal(res.status, 200);
  assert.equal(body.replayed, false);
  assert.notEqual(body.orderNo, first.orderNo);
  assert.equal(JSON.stringify(body).includes('12 Example Street'), false);
});
// ---- R10: the Portal list is complete, paged, searchable and says its total ----
const rdm = (i) => `RDM-${String(60000 + i)}`;
const day = (i) => `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00.000Z`;
async function manyShipping(count = 200) {
  const w = await shippingWorld();
  const first = await created(w, [L(HOODIE_S, 1)]);
  cloneOrders(w.sqlite, first.orderNo, count, (i) => ({ order_no: rdm(i), request_key: null, status: 'shipped', created_at: day(i), shipping_name: `Name ${i}`, client_ref: `REF-${i}` }));
  w.sqlite.prepare("UPDATE orders SET status = 'shipped', created_at = '2026-01-01T00:00:00.000Z', shipping_name = 'Olga Oldest' WHERE order_no = ?").run(first.orderNo);
  w.first = first.orderNo;
  return w;
}
test('R10: 201 shipping orders: the list reports the total, no order is dropped, and the next page holds the rest', async () => {
  const w = await manyShipping(200);
  const page1 = await jsonOf(await w.list());
  assert.equal(page1.ordersTotal, 201);
  assert.equal(page1.orders.length, 200);
  const page2 = await jsonOf(await w.list('admin', '?offset=200'));
  assert.equal(page2.ordersTotal, 201);
  assert.deepEqual(page2.orders.map((o) => o.orderNo), [w.first], 'the oldest order is on the last page, not lost');
  assert.equal(page2.stock, undefined, 'a page read carries no stock');
  const seen = new Set([...page1.orders, ...page2.orders].map((o) => o.orderNo));
  assert.equal(seen.size, 201);
});
test('R10: orders waiting for Cyndi come first, whatever their age', async () => {
  const w = await manyShipping(200);
  w.sqlite.prepare("UPDATE orders SET status = 'processing' WHERE order_no = ?").run(w.first);
  const page1 = await jsonOf(await w.list());
  assert.equal(page1.orders[0].orderNo, w.first);
  assert.equal(page1.orders[0].statusWord, 'Pending Cyndi');
});
test('R10: a search finds an old order on the server, with its own total, and stays inside the company', async () => {
  const w = await manyShipping(200);
  const hit = await jsonOf(await w.list('admin', '?q=olga'));
  assert.deepEqual(hit.orders.map((o) => o.orderNo), [w.first]);
  assert.equal(hit.ordersTotal, 1);
  const byRef = await jsonOf(await w.list('admin', '?q=REF-199'));
  assert.deepEqual(byRef.orders.map((o) => o.to.name), ['Name 199']);
  assert.equal((await jsonOf(await w.list('adminB', '?q=olga'))).ordersTotal, 0, 'another company finds nothing');
  assert.equal((await jsonOf(await w.list('adminB', '?offset=0'))).ordersTotal, 0);
  assert.equal((await w.list('viewer', '?offset=0')).status, 403, 'the role check applies to page reads too');
  assert.equal((await w.list(null, '?offset=0')).status, 401);
});
test('R10: paging inputs are bounded: a bad offset or limit falls back, a huge limit is cut to the page maximum', async () => {
  const w = await manyShipping(10);
  const odd = await jsonOf(await w.list('admin', '?offset=-5&limit=abc'));
  assert.equal(odd.orders.length, 11);
  const one = await jsonOf(await w.list('admin', '?limit=1'));
  assert.equal(one.orders.length, 1);
  assert.equal(one.ordersTotal, 11);
  assert.ok((await jsonOf(await w.list('admin', '?limit=999999'))).orders.length <= 500);
});
test('R10: 2001 shippable variants are all listed', async () => {
  const w = await shippingWorld();
  const ins = w.sqlite.prepare("INSERT INTO inventory (sku, product_id, color_id, size, available, reserved, incoming, damaged, created_by, created_at, updated_at) VALUES (?, 'pa1', 'blk', ?, 5, 0, 0, 0, 'admin', 't', 't')");
  w.sqlite.exec('BEGIN');
  for (let i = 0; i < 2001; i++) ins.run(`HD-01-BLK-X${i}`, `X${i}`);
  w.sqlite.exec('COMMIT');
  const stock = (await jsonOf(await w.list())).stock;
  const variants = stock.filter((p) => p.productId === 'pa1').reduce((n, p) => n + p.variants.length, 0);
  assert.equal(variants, 2001 + 2, 'two variants from the fixture plus 2001 new ones');
});
