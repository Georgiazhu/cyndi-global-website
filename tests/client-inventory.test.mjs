// GET /api/client/inventory (Portal Inventory): real stock of the caller's own company, goods on the way and history; never a discrepancy,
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
const ALLOWED_KEYS = new Set(['stock', 'onTheWay', 'history', 'truncated', 'productId', 'sku', 'name', 'colour', 'size', 'image', 'inStock', 'reserved', 'onTheWay',
  'orderNo', 'projectNo', 'stage', 'lines', 'qty', 'at', 'kind', 'ref']);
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
  assert.deepEqual(b.history.map((h) => [h.kind, h.qty, h.ref]), [['in', 7, 'ORD-26-777-01']]);
  assert.deepEqual(b.onTheWay, []);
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

test('a receipt of 480 good and 20 damaged for an order of 500: the Portal shows +480 in stock and nothing about the 20 or the rest', async () => {
  const w = await receiptsWorld({ priceState: 'accepted' });
  w.sqlite.prepare('UPDATE orders SET items_json = ? WHERE order_no = ?').run(JSON.stringify([{ productId: 'p1', name: 'Hoodie', sku: 'HD-01', colorId: 'blk', color: 'Black', size: 'S', quantity: 500, unitPrice: 38, lineTotal: 19000 }]), w.orderNo);
  assert.equal((await get(w)).onTheWay.length, 1, 'before the receipt the order is on the way');
  assert.equal((await w.receive(w.body([w.line(HOODIE, 480, 20)]))).status, 201);
  const a = await get(w);
  assert.deepEqual(a.onTheWay, [], 'damaged units arrived too: nothing remains on the way, so no shortage shows');
  const hood = a.stock.find((r) => r.sku === 'HD-01-BLK-S');
  assert.deepEqual([hood.inStock, hood.reserved, hood.onTheWay], [485, 1, 0]);
  assert.deepEqual(a.history.map((h) => [h.kind, h.qty, h.ref, h.name, h.colour, h.size]), [['in', 480, w.orderNo, 'Hoodie', 'Black', 'S']]);
  const numbers = (v, out = []) => { if (typeof v === 'number') out.push(v); else if (v && typeof v === 'object') Object.values(v).forEach((x) => numbers(x, out)); return out; };
  assert.ok(!numbers(a).includes(20) && !numbers(a).includes(500), 'neither the damaged number nor the ordered quantity is in the answer');
  // a damaged-only receipt writes no history line for the client
  const w2 = await receiptsWorld({ priceState: 'accepted' });
  await w2.receive(w2.body([w2.line(HOODIE, 0, 3)]));
  assert.deepEqual((await get(w2)).history, []);
});

test('on the way: accepted-price orders not yet received, with the stage and the remaining quantity; a variant without a stock row shows with 0 in stock; hidden rows are included', async () => {
  const w = await receiptsWorld({ priceState: 'accepted' });
  let a = await get(w);
  assert.deepEqual(a.onTheWay.map((o) => [o.orderNo, o.stage, o.lines.map((l) => [l.name, l.colour, l.size, l.qty])]),
    [[w.orderNo, 'Shipped', [['Hoodie', 'Black', 'S', 10], ['Tote', '', '', 5]]]]);
  const tote = a.stock.find((r) => r.name === 'Tote');
  assert.deepEqual([tote.sku, tote.inStock, tote.onTheWay], [null, 0, 5]);
  assert.equal(a.stock.find((r) => r.sku === 'HD-01-BLK-S').onTheWay, 10);
  await w.receive(w.body([w.line(HOODIE, 6), w.line(TOTE, 5)]));
  a = await get(w);
  assert.deepEqual(a.onTheWay[0].lines.map((l) => [l.name, l.qty]), [['Hoodie', 4]]);
  const t = a.stock.find((r) => r.name === 'Tote');
  assert.deepEqual([t.inStock, t.onTheWay, t.sku !== null], [5, 0, true], 'the hidden row the receipt created is shown in the Portal');
  assert.equal(w.variantRow(TOTE).catalog_hidden, 1);
  // closing the order short takes it off the way
  await w.receive(w.body([w.line(HOODIE, 1)], { closeShort: true }));
  assert.deepEqual((await get(w)).onTheWay, []);
});

test('on the way: the stages follow the order; an estimate price, a cancelled order and an order delivered before go-live are not listed', async () => {
  for (const [status, price, stage] of [['processing', 'accepted', 'In production'], ['in_transit', 'fixed', 'In transit'], ['delivered', 'accepted', 'Delivered'], ['confirmed', 'accepted', 'Price accepted']]) {
    const w = await receiptsWorld({ status, priceState: price });
    assert.deepEqual((await get(w)).onTheWay.map((o) => o.stage), [stage], `${status}/${price}`);
  }
  for (const [status, price] of [['shipped', 'estimate'], ['shipped', 'offered'], ['shipped', 'questioned'], ['cancelled', 'accepted']]) {
    const w = await receiptsWorld({ status, priceState: price });
    assert.deepEqual((await get(w)).onTheWay, [], `${status}/${price}`);
  }
  const old = await receiptsWorld({ status: 'delivered', priceState: 'accepted' });
  old.setStatus('delivered', old.orderNo, '2020-01-01T00:00:00.000Z');
  assert.deepEqual((await get(old)).onTheWay, [], 'delivered before go-live and never received: not tracked');
});

test('history: receipts in, requisition draws out, returns back, corrections as a number only; ship, track, threshold and damage events are not shown; newest first', async () => {
  const w = await receiptsWorld();
  await w.receive(w.body([w.line(HOODIE, 10)]));
  w.sqlite.exec("INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at) VALUES ('RDM-00001', 6, 'N', 'n@example.com', '[]', 1, 1, 'pending', 't', 't')");
  await w.db.batch(invReserveStatements(w.db, { orderNo: 'RDM-00001', now: '2026-12-02T00:00:00.000Z', actor: 'customer:6', needs: new Map([['HD-01-BLK-S', { qty: 3 }]]) }));
  await w.db.batch(invTransitionStatements(w.db, { effect: 'release', orderNo: 'RDM-00001', now: '2026-12-03T00:00:00.000Z', actor: 'system', guardSql: '1 = 1' }));
  w.sqlite.exec(`INSERT INTO inventory_movements (sku, type, d_available, d_damaged, reason, actor, created_at) VALUES
    ('HD-01-BLK-S', 'adjust', -2, 0, 'secret reason', 'admin:x', 't1'), ('HD-01-BLK-S', 'stocktake', 1, 0, 'count', 'admin:x', 't2'),
    ('HD-01-BLK-S', 'track', 5, 0, NULL, 'admin:x', 't3'), ('HD-01-BLK-S', 'threshold', 0, 0, NULL, 'admin:x', 't4'),
    ('HD-01-BLK-S', 'damage', 0, 2, NULL, 'admin:x', 't5'), ('HD-01-BLK-S', 'adjust', 0, 0, 'zero', 'admin:x', 't6'),
    ('HD-01-BLK-S', 'ship', 0, 0, NULL, 'system', 't7'), ('HD-01-BLK-S', 'writeoff', -1, 0, 'x', 'admin:x', 't8')`);
  const a = await get(w);
  assert.deepEqual(a.history.map((h) => [h.kind, h.qty]), [['correction', 1], ['correction', -2], ['back', 3], ['out', -3], ['in', 10]]);
  assert.deepEqual(a.history.filter((h) => h.kind === 'out' || h.kind === 'back').map((h) => h.ref), ['RDM-00001', 'RDM-00001']);
  assert.deepEqual(a.history.find((h) => h.kind === 'correction' && h.qty === -2), { at: 't1', kind: 'correction', qty: -2, name: 'Hoodie', colour: 'Black', size: 'S', ref: '' });
  assert.equal(a.truncated, false);
});

test('history: the latest 200 with a truncated flag', async () => {
  const w = await receiptsWorld();
  const ins = w.sqlite.prepare("INSERT INTO inventory_movements (sku, type, d_available, actor, created_at) VALUES ('HD-01-BLK-S', 'adjust', 1, 'admin:x', ?)");
  for (let i = 0; i < 201; i++) ins.run(`2026-12-01T00:00:${String(i % 60).padStart(2, '0')}.${String(i).padStart(3, '0')}Z`);
  const a = await get(w);
  assert.equal(a.history.length, 200);
  assert.equal(a.truncated, true);
});

test('the route: signed out 401, a role without inventory.view 403, no parameters are read, no-store, read only, under withDbTiming', async () => {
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
  assert.ok(!/onRequestPost|onRequestPut|onRequestDelete|searchParams|params\./.test(src));
});
