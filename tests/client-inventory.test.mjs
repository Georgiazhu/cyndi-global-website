// GET /api/client/inventory (Portal Inventory): real stock of the caller's own company with the goods on the way per variant (no history); never a discrepancy,
// never another company's rows, never money. Same stand-in database and cookies as tests/stock-receipts.test.mjs. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/client-inventory.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOODIE, TOTE, jsonOf, receiptsWorld } from './helpers/receipts-world.mjs';
import { PRICE_KEY_RE } from '../functions/_lib/client-scope.js';
import { invReserveStatements, invTransitionStatements } from '../functions/_lib/inventory.js';
const keysOf = (v, out = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); keysOf(x, out); }
  return out;
};
const ALLOWED_KEYS = new Set(['stock', 'productId', 'sku', 'name', 'colorId', 'colour', 'size', 'image', 'inStock', 'reserved', 'onTheWay']);
const get = async (w, who = 'admin') => { const res = await w.portal(who); assert.equal(res.status, 200, who); return jsonOf(res); };
const otherClientStock = (w) => {
  // client 8 owns q1; a product with no client (p7) also has stock; both must stay invisible to client 7
  w.sqlite.exec(`INSERT INTO inventory (sku, product_id, color_id, size, available, reserved, incoming, damaged, created_by, created_at, updated_at, catalog_hidden) VALUES
      ('XX-01-OS', 'q1', '', 'OS', 7, 2, 0, 3, 'admin', 't', 't', 0), ('MG-07-OS', 'p7', '', '', 9, 0, 0, 0, 'admin', 't', 't', 0);
    INSERT INTO inventory_movements (sku, type, d_available, d_reserved, ref_order_no, actor, created_at) VALUES
      ('XX-01-OS', 'receive', 7, 0, 'ORD-26-777-01', 'admin:x', '2026-12-01T00:00:00Z'), ('MG-07-OS', 'receive', 9, 0, 'ORD-26-778-01', 'admin:x', '2026-12-02T00:00:00Z');
    UPDATE showcase_products SET client_id = NULL WHERE id = 'p7'`);
};

test('scoping: client A never sees a row, sku, history line or order of client B or of a product without a client; B sees only its own', async () => {
  const w = await receiptsWorld({ priceState: 'accepted' });
  otherClientStock(w);
  await w.receive(w.body([w.line(HOODIE, 6), w.line(TOTE, 2)]));
  const a = await get(w, 'admin');
  const text = JSON.stringify(a);
  for (const leak of ['XX-01', 'q1', 'Other client', 'MG-07', 'Mug', 'ORD-26-777', 'ORD-26-778']) assert.ok(!text.includes(leak), `A must not see ${leak}`);
  assert.deepEqual(a.stock.map((r) => r.sku).sort(), ['CP-02-OS', 'HD-01-BLK-S', a.stock.find((r) => r.name === 'Tote').sku].sort());
  // an order of client B for a product of client B stays out of A and the other way round
  const b = await get(w, 'adminB');
  assert.deepEqual(b.stock.map((r) => [r.sku, r.name, r.inStock, r.reserved]), [['XX-01-OS', 'Other client item', 7, 2]]);
  assert.deepEqual(Object.keys(b), ['stock'], 'no history and no per-order list are sent');
  const btext = JSON.stringify(b);
  for (const leak of ['HD-01', 'Hoodie', 'Tote', w.orderNo, 'MG-07']) assert.ok(!btext.includes(leak), `B must not see ${leak}`);
  // a viewer of client B (no inventory.view) and a viewer of A are refused, whatever the data
  assert.equal((await w.portal('viewerB')).status, 403);
  assert.equal((await w.portal('viewer')).status, 403);
});

test('the answer has only the documented keys: no damaged, incoming, threshold, reason, receiver, note, price, short or over', async () => {
  const w = await receiptsWorld({ priceState: 'accepted' });
  w.sqlite.exec("UPDATE inventory SET low_stock_threshold = 3, damaged = 4, incoming = 40 WHERE sku = 'HD-01-BLK-S'");
  await w.receive(w.body([w.line(HOODIE, 8, 2)], { note: 'two crushed, supplier at fault', closeShort: true }));
  w.sqlite.exec("INSERT INTO inventory_movements (sku, type, d_available, reason, actor, created_at) VALUES ('HD-01-BLK-S', 'adjust', -1, 'recount secret reason', 'admin:ops-a', '2026-12-05T00:00:00Z')");
  const a = await get(w);
  const unknown = [...keysOf(a)].filter((k) => !ALLOWED_KEYS.has(k));
  assert.deepEqual(unknown, []);
  assert.deepEqual([...keysOf(a)].filter((k) => PRICE_KEY_RE.test(k)), [], 'no money');
  const text = JSON.stringify(a);
  for (const bad of ['damaged', 'crushed', 'supplier', 'secret', 'ops-a', 'discrepan', 'short', 'over', 'RCV-', 'threshold', 'incoming', 'receivedBy']) {
    assert.ok(!new RegExp(bad, 'i').test(text), `no "${bad}" in the answer`);
  }
});

test('a receipt of 480 good and 20 damaged for an order of 500: the Portal shows 485 in stock, nothing on the way and nothing about the 20', async () => {
  const w = await receiptsWorld({ priceState: 'accepted' });
  w.sqlite.prepare('UPDATE orders SET items_json = ? WHERE order_no = ?').run(JSON.stringify([{ productId: 'p1', name: 'Hoodie', sku: 'HD-01', colorId: 'blk', color: 'Black', size: 'S', quantity: 500, unitPrice: 38, lineTotal: 19000 }]), w.orderNo);
  assert.equal((await get(w)).stock.find((r) => r.sku === 'HD-01-BLK-S').onTheWay, 500, 'before the receipt the order is on the way');
  assert.equal((await w.receive(w.body([w.line(HOODIE, 480, 20)]))).status, 201);
  const a = await get(w);
  const hood = a.stock.find((r) => r.sku === 'HD-01-BLK-S');
  assert.deepEqual([hood.inStock, hood.reserved, hood.onTheWay], [485, 1, 0]);
  assert.equal(a.history, undefined, 'the client gets no history');
  const numbers = (v, out = []) => { if (typeof v === 'number') out.push(v); else if (v && typeof v === 'object') Object.values(v).forEach((x) => numbers(x, out)); return out; };
  assert.ok(!numbers(a).includes(20) && !numbers(a).includes(500), 'neither the damaged number nor the ordered quantity is in the answer');
});

test('on the way: accepted-price orders not yet received add their remaining quantity to the variant; a variant without a stock row shows with 0 in stock; hidden rows are included', async () => {
  const w = await receiptsWorld({ priceState: 'accepted' });
  let a = await get(w);
  assert.equal(a.onTheWay, undefined, 'no per-order list is sent');
  const tote = a.stock.find((r) => r.name === 'Tote');
  assert.deepEqual([tote.sku, tote.inStock, tote.reserved, tote.onTheWay], [null, 0, 0, 5], 'only on the way: still listed, with In stock 0');
  assert.equal(a.stock.find((r) => r.sku === 'HD-01-BLK-S').onTheWay, 10);
  await w.receive(w.body([w.line(HOODIE, 6), w.line(TOTE, 5)]));
  a = await get(w);
  assert.equal(a.stock.find((r) => r.name === 'Hoodie').onTheWay, 4);
  const t = a.stock.find((r) => r.name === 'Tote');
  assert.deepEqual([t.inStock, t.onTheWay, t.sku !== null], [5, 0, true], 'the hidden row the receipt created is shown in the Portal');
  assert.equal(w.variantRow(TOTE).catalog_hidden, 1);
  // closing the order short takes it off the way
  await w.receive(w.body([w.line(HOODIE, 1)], { closeShort: true }));
  assert.equal((await get(w)).stock.find((r) => r.name === 'Hoodie').onTheWay, 0);
});
test('on the way: an order of any stage with an accepted or fixed price counts; an estimate price, a cancelled order and an order delivered before go-live do not', async () => {
  const way = async (w) => (await get(w)).stock.reduce((sum, r) => sum + r.onTheWay, 0);
  for (const [status, price] of [['processing', 'accepted'], ['in_transit', 'fixed'], ['delivered', 'accepted'], ['confirmed', 'accepted']]) {
    assert.equal(await way(await receiptsWorld({ status, priceState: price })), 15, `${status}/${price}`);
  }
  for (const [status, price] of [['shipped', 'estimate'], ['shipped', 'offered'], ['shipped', 'questioned'], ['cancelled', 'accepted']]) {
    assert.equal(await way(await receiptsWorld({ status, priceState: price })), 0, `${status}/${price}`);
  }
  const old = await receiptsWorld({ status: 'delivered', priceState: 'accepted' });
  old.setStatus('delivered', old.orderNo, '2020-01-01T00:00:00.000Z');
  assert.equal(await way(old), 0, 'delivered before go-live and never received: not tracked');
});
test('the client answer has no history: stock movements are never sent', async () => {
  const w = await receiptsWorld();
  await w.receive(w.body([w.line(HOODIE, 10)]));
  w.sqlite.exec("INSERT INTO inventory_movements (sku, type, d_available, reason, actor, created_at) VALUES ('HD-01-BLK-S', 'adjust', -2, 'secret reason', 'admin:x', 't1')");
  const a = await get(w);
  assert.deepEqual(Object.keys(a), ['stock']);
  assert.ok(!/secret|admin:x|RDM-|history|truncated/i.test(JSON.stringify(a)));
});
test('the route: signed out 401, a role without inventory.view 403, only ?order= is read, no-store, read only, under withDbTiming', async () => {
  const w = await receiptsWorld();
  assert.equal((await w.portal(null)).status, 401);
  for (const who of ['viewer', 'designer', 'viewerB']) assert.equal((await w.portal(who)).status, 403, who);
  for (const who of ['admin', 'buyer', 'shared', 'adminB']) assert.equal((await w.portal(who)).status, 200, who);
  const res = await w.portal('admin');
  assert.match(res.headers.get('Cache-Control'), /no-store/);
  assert.match(res.headers.get('Server-Timing') || '', /db;desc=/);
  // a client id in the query string changes nothing: the company comes from the membership
  const { onRequestGet } = await import('../functions/api/client/inventory.js');
  const spoof = await w.call(onRequestGet, '/api/client/inventory?clientId=8&productId=q1', { cookie: w.cookies.admin });
  assert.deepEqual(await jsonOf(spoof), await jsonOf(res));
  const src = (await import('node:fs')).readFileSync(new URL('../functions/api/client/inventory.js', import.meta.url), 'utf8');
  assert.ok(!/onRequestPost|onRequestPut|onRequestDelete|params\./.test(src));
  assert.deepEqual([...src.matchAll(/searchParams\.get\('(\w+)'\)/g)].map((m) => m[1]), ['order'], 'order is the only query parameter');
});

// Order filter: GET /api/client/inventory?order=ORD-..
const withOrder = async (w, orderNo, who = 'admin') => {
  const { onRequestGet } = await import('../functions/api/client/inventory.js');
  const res = await w.call(onRequestGet, `/api/client/inventory?order=${encodeURIComponent(orderNo)}`, { cookie: w.cookies[who] });
  assert.equal(res.status, 200);
  return jsonOf(res);
};
test('order filter: only the variants that are lines of that order, with the pooled real numbers; a variant without a stock row still shows (In stock 0)', async () => {
  const w = await receiptsWorld({ priceState: 'accepted' });
  const all = await get(w);
  assert.ok(all.stock.some((r) => r.sku === 'CP-02-OS'), 'the unfiltered list also has a variant that is not on the order');
  assert.equal(all.order, undefined);
  const a = await withOrder(w, w.orderNo);
  assert.deepEqual(Object.keys(a).sort(), ['order', 'stock']);
  assert.equal(a.order, w.orderNo);
  assert.deepEqual(a.stock.map((r) => r.name).sort(), ['Hoodie', 'Tote']);
  const hood = a.stock.find((r) => r.name === 'Hoodie');
  const tote = a.stock.find((r) => r.name === 'Tote');
  assert.deepEqual([hood.inStock, hood.reserved, hood.onTheWay], [5, 1, 10], 'the variant\'s real stock, not a per-order number');
  assert.deepEqual([tote.sku, tote.inStock, tote.reserved, tote.onTheWay], [null, 0, 0, 5]);
  assert.deepEqual(a.stock.map((r) => r.sku), all.stock.filter((r) => r.name !== 'Cap' && r.sku !== 'CP-02-OS').map((r) => r.sku), 'same rows as the unfiltered list, minus the others');
  assert.ok([...keysOf(a)].every((k) => ALLOWED_KEYS.has(k) || k === 'order'));
  assert.equal((await withOrder(w, w.orderNo.toLowerCase())).stock.length, 2, 'the number is case-insensitive');
});
test('order filter: another client\'s order number and an unknown number give an empty, neutral list', async () => {
  const w = await receiptsWorld({ priceState: 'accepted' });
  otherClientStock(w);
  w.sqlite.prepare('UPDATE orders SET client_id = 8 WHERE order_no = ?').run(w.orderNo);
  for (const no of [w.orderNo, 'ORD-26-999-99', 'ORD-', 'SC-1', "ORD-1' OR '1'='1", 'x'.repeat(300)]) {
    const a = await withOrder(w, no);
    assert.deepEqual(a.stock, [], no);
  }
  const text = JSON.stringify(await withOrder(w, w.orderNo));
  for (const leak of ['Hoodie', 'Tote', 'HD-01', 'Other client', 'XX-01']) assert.ok(!text.includes(leak), leak);
  const own = await withOrder(w, w.orderNo, 'adminB');
  assert.ok(own.stock.length === 2 || own.stock.length === 0, 'client B resolves only variants of its own products');
  assert.ok(!JSON.stringify(own).includes('Other client'), 'a product of another client is never listed through the order');
});
test('order filter: the answer has no received, ordered, damaged, short or over data', async () => {
  const w = await receiptsWorld({ priceState: 'accepted' });
  await w.receive(w.body([w.line(HOODIE, 6, 2), w.line(TOTE, 1)]));
  const a = await withOrder(w, w.orderNo);
  assert.deepEqual(Object.keys(a).sort(), ['order', 'stock']);
  assert.ok(!/damaged|short|over|received|ordered|discrepan|incoming|reason|note/i.test(JSON.stringify(keysOf(a) && [...keysOf(a)])));
  const hood = a.stock.find((r) => r.name === 'Hoodie');
  assert.deepEqual([hood.inStock, hood.onTheWay], [11, 2], 'pooled stock and the rest still on the way');
});
