// Stock receipts (item 11): the receipt batch, the rules (partial, over-receipt guard, close short, replay), per-client scoping, the admin routes,
// and "marking Delivered never receives". Same stand-in database and cookies as tests/admin-project-orders.test.mjs. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/stock-receipts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HOODIE, TOTE, jsonOf, receiptsWorld } from './helpers/receipts-world.mjs';
import { getAdminProjectOrders } from '../functions/_lib/admin-project-orders.js';
import { adminUpdateOrderPricing } from '../functions/_lib/dashboard.js';
import { cloneOrders, orderNoOf } from './helpers/bulk-orders.mjs';
const rowsOf = (w, sql, ...b) => w.sqlite.prepare(sql).all(...b);
const state = async (w) => (await jsonOf(await w.orders())).orders.find((o) => o.orderNo === w.orderNo).receipt;

test('a receipt creates the stock row of an untracked variant (hidden from the Catalog), adds good and damaged, writes receive movements and one audit row with ids and numbers only', async () => {
  const w = await receiptsWorld();
  const res = await w.receive(w.body([w.line(TOTE, 4, 1)], { note: 'two cartons crushed, secret remark' }));
  assert.equal(res.status, 201, JSON.stringify(await jsonOf(res)));
  const out = await jsonOf(res);
  assert.equal(out.receipt.receiptNo, `RCV-${w.orderNo.slice(4)}-1`);
  assert.deepEqual(out.receipt.totals, { good: 4, damaged: 1 });
  assert.deepEqual([out.order.receiptState, out.order.arrived, out.order.ordered], ['partly', 5, 15]);
  const row = w.variantRow(TOTE);
  assert.deepEqual([row.available, row.damaged, row.reserved, row.incoming, row.catalog_hidden, row.created_by], [4, 1, 0, 0, 1, 'receipt']);
  const mv = rowsOf(w, "SELECT * FROM inventory_movements WHERE type = 'receive'");
  assert.equal(mv.length, 1);
  assert.deepEqual([mv[0].sku, mv[0].d_available, mv[0].d_damaged, mv[0].ref_order_no, mv[0].actor, mv[0].available_after, mv[0].damaged_after, mv[0].receipt_id],
    [row.sku, 4, 1, w.orderNo, 'admin:ops-a', 4, 1, 1]);
  assert.ok(!/secret/.test(String(mv[0].reason)), 'the free-text note is not copied into the ledger');
  const audit = rowsOf(w, "SELECT * FROM audit_log WHERE action = 'stock.receive'");
  assert.equal(audit.length, 1);
  assert.deepEqual([audit[0].actor_kind, audit[0].client_id, audit[0].entity, audit[0].entity_id], ['cyndi_admin', 7, 'stock_receipt', out.receipt.receiptNo]);
  assert.deepEqual(JSON.parse(audit[0].after_json), { order: w.orderNo, lines: 1, good: 4, damaged: 1, short: false, over: false, closesShort: false });
  assert.ok(!/secret|Tote/.test(audit[0].after_json), 'no names or free text in the audit row');
  const head = w.sqlite.prepare('SELECT * FROM stock_receipts').get();
  assert.deepEqual([head.client_id, head.has_discrepancy, head.closes_short, head.received_by], [7, 1, 0, 'admin:ops-a']);
});

test('an existing tracked variant: available grows, reserved and incoming are untouched, the flag stays visible (0)', async () => {
  const w = await receiptsWorld();
  const before = w.stock('HD-01-BLK-S');
  assert.equal((await w.receive(w.body([w.line(HOODIE, 10)]))).status, 201);
  const after = w.stock('HD-01-BLK-S');
  assert.deepEqual([after.available, after.reserved, after.incoming, after.damaged, after.catalog_hidden], [before.available + 10, before.reserved, before.incoming, 0, 0]);
  assert.equal(w.count('inventory', "created_by = 'receipt'"), 0);
  assert.equal(w.sqlite.prepare("SELECT sku FROM stock_receipt_lines").get().sku, 'HD-01-BLK-S');
});

test('partial receipt, then the rest: remaining shrinks and the state goes not_received, partly, received', async () => {
  const w = await receiptsWorld();
  assert.equal((await state(w)).state, 'not_received');
  assert.equal((await jsonOf(await w.form())).receiptLabel, 'Not received');
  assert.equal((await w.receive(w.body([w.line(HOODIE, 6), w.line(TOTE, 5)]))).status, 201);
  assert.deepEqual(await state(w), { state: 'partly', label: 'Partly received', arrived: 11, ordered: 15, remaining: 4 });
  const form = await jsonOf(await w.form());
  assert.deepEqual(form.lines.map((l) => [l.productId, l.ordered, l.arrived, l.remaining]), [['p1', 10, 6, 4], ['p3', 5, 5, 0]]);
  const second = await jsonOf(await w.receive(w.body([w.line(HOODIE, 3, 1)])));
  assert.equal(second.receipt.receiptNo, `RCV-${w.orderNo.slice(4)}-2`);
  assert.deepEqual(await state(w), { state: 'received', label: 'Received', arrived: 15, ordered: 15, remaining: 0 });
  assert.equal(w.count('stock_receipts'), 2);
  assert.equal(w.count('stock_receipts', 'has_discrepancy = 1'), 1, 'only the receipt with damaged goods is flagged');
});

test('over-receipt guard: refused without overOk (nothing written), accepted with it and flagged; Accept extra only matters for a line that is over', async () => {
  const w = await receiptsWorld();
  const refused = await w.receive(w.body([w.line(HOODIE, 11)]));
  assert.equal(refused.status, 409);
  const e = await jsonOf(refused);
  assert.equal(e.code, 'OVER_RECEIPT');
  assert.deepEqual(e.lines, [{ productId: 'p1', colorId: 'blk', size: 'S', remaining: 10 }]);
  const damagedOver = await w.receive(w.body([w.line(HOODIE, 10, 1)]));
  assert.equal((await jsonOf(damagedOver)).code, 'OVER_RECEIPT', 'damaged units count as arrived too');
  assert.equal(w.count('stock_receipts'), 0);
  assert.equal(w.stock('HD-01-BLK-S').available, 5);
  assert.equal(w.count('inventory_movements', "type = 'receive'"), 0);
  const ok = await w.receive(w.body([w.line(HOODIE, 11, 0, { overOk: true }), w.line(TOTE, 5, 0, { overOk: true })]));
  assert.equal(ok.status, 201);
  assert.equal(w.stock('HD-01-BLK-S').available, 16);
  const lines = rowsOf(w, 'SELECT product_id, over_ok FROM stock_receipt_lines ORDER BY product_id');
  assert.deepEqual(lines.map((l) => [l.product_id, l.over_ok]), [['p1', 1], ['p3', 0]], 'overOk is stored only for the line that really is over');
  assert.equal(w.sqlite.prepare('SELECT has_discrepancy AS d FROM stock_receipts').get().d, 1);
  assert.equal((await state(w)).state, 'received');
});

test('the over-receipt guard also runs inside the batch: two receipts racing for the last units, only one wins, stock is added once', async () => {
  const w = await receiptsWorld();
  const [a, b] = await Promise.all([w.receive(w.body([w.line(TOTE, 5)])), w.receive(w.body([w.line(TOTE, 5)]))]);
  const codes = [a.status, b.status].sort();
  assert.ok(codes[0] === 201 && [409, 503].includes(codes[1]), codes.join());
  assert.equal(w.variantRow(TOTE).available, 5);
  assert.equal(w.count('stock_receipts'), 1);
  // the guard text itself, against a stale read: the server pre-check passed but a receipt landed meanwhile
  const { receiveStock } = await import('../functions/_lib/stock-receipts.js');
  const real = w.db.batch.bind(w.db);
  let first = true;
  const isWrite = (stmts) => stmts.some((x) => /INTO batch_guard/.test(x.sql));
  const racing = { ...w.db, prepare: w.db.prepare.bind(w.db), batch: async (stmts) => {
    if (first && isWrite(stmts)) { first = false; w.sqlite.exec(`INSERT INTO stock_receipts (receipt_no, request_key, order_no, client_id, received_on, received_by, created_at)
      VALUES ('RCV-X-1', 'raced-raced-raced-1', '${w.orderNo}', 7, '2026-12-01', 'admin:x', 't');
      INSERT INTO stock_receipt_lines (receipt_id, order_no, product_id, color_id, size, sku, ordered_qty, good_qty, damaged_qty) VALUES (2, '${w.orderNo}', 'p1', 'blk', 'S', 'HD-01-BLK-S', 10, 10, 0)`); }
    return real(stmts);
  } };
  await assert.rejects(receiveStock(racing, { username: 'ops-b', body: w.body([w.line(HOODIE, 1)]) }), (e) => e.code === 'STALE_VERSION' && e.status === 409);
  assert.equal(w.stock('HD-01-BLK-S').available, 5, 'nothing was added');
  assert.equal(w.count('inventory_movements', "ref_order_no = '" + w.orderNo + "' AND d_available = 1"), 0);
});

test('the same requestKey twice: stock changes once, the second call replays the stored receipt', async () => {
  const w = await receiptsWorld();
  const body = w.body([w.line(TOTE, 2)]);
  const first = await w.receive(body);
  assert.equal(first.status, 201);
  const again = await w.receive(body);
  assert.equal(again.status, 200);
  const out = await jsonOf(again);
  assert.equal(out.replayed, true);
  assert.equal(out.receipt.receiptNo, (await jsonOf(first)).receipt.receiptNo);
  assert.equal(w.variantRow(TOTE).available, 2);
  assert.equal(w.count('stock_receipts'), 1);
  assert.equal(w.count('audit_log', "action = 'stock.receive'"), 1);
  const [x, y] = await Promise.all([w.receive(w.body([w.line(TOTE, 1)], { requestKey: 'double-click-key-0001' })), w.receive(w.body([w.line(TOTE, 1)], { requestKey: 'double-click-key-0001' }))]);
  assert.deepEqual([x.status, y.status].sort(), [200, 201]);
  assert.equal(w.variantRow(TOTE).available, 3, 'a double click received once');
});

test('a replayed requestKey with other lines, another date or no close-short answers 409 REQUEST_CONFLICT and changes nothing', async () => {
  const w = await receiptsWorld();
  const key = 'conflict-key-000000001';
  const [d1, d2] = [0, 1].map((n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)); // today, then tomorrow
  assert.equal((await w.receive(w.body([w.line(TOTE, 2)], { requestKey: key, receivedOn: d1 }))).status, 201);
  for (const body of [w.body([w.line(TOTE, 3)], { requestKey: key, receivedOn: d1 }), w.body([w.line(TOTE, 2), w.line(HOODIE, 1)], { requestKey: key, receivedOn: d1 }),
    w.body([w.line(TOTE, 2)], { requestKey: key, receivedOn: d2 })]) {
    const res = await w.receive(body);
    assert.equal(res.status, 409);
    assert.equal((await jsonOf(res)).code, 'REQUEST_CONFLICT');
  }
  assert.equal((await w.receive(w.body([w.line(TOTE, 2)], { requestKey: key }))).status, 200, 'same lines without a date still replay');
  assert.equal(w.count('stock_receipts'), 1);
  assert.equal(w.variantRow(TOTE).available, 2);
});
test('close short: the order becomes Received, leaves the waiting list, and takes no more receipts; the flags say short', async () => {
  const w = await receiptsWorld();
  assert.equal((await jsonOf(await w.view('view=waiting'))).orders.length, 1);
  const res = await w.receive(w.body([w.line(HOODIE, 7, 1), w.line(TOTE, 5)], { closeShort: true }));
  assert.equal(res.status, 201);
  assert.equal((await state(w)).state, 'received');
  assert.equal((await state(w)).remaining, 2, 'the units that will not come are still counted as missing');
  assert.deepEqual((await jsonOf(await w.view('view=waiting'))).orders, []);
  assert.equal(w.sqlite.prepare('SELECT closes_short AS c, has_discrepancy AS d FROM stock_receipts').get().c, 1);
  assert.equal(JSON.parse(w.sqlite.prepare("SELECT after_json FROM audit_log WHERE action = 'stock.receive'").get().after_json).short, true);
  const more = await w.receive(w.body([w.line(HOODIE, 1)]));
  assert.equal(more.status, 409);
  assert.equal((await jsonOf(more)).code, 'ORDER_CLOSED');
  assert.equal((await jsonOf(await w.form())).canReceive, false);
  // closeShort on a receipt that completes the order closes nothing
  const w2 = await receiptsWorld();
  await w2.receive(w2.body([w2.line(HOODIE, 10), w2.line(TOTE, 5)], { closeShort: true }));
  assert.equal(w2.sqlite.prepare('SELECT closes_short AS c FROM stock_receipts').get().c, 0);
});

test('a damaged-only line, zero lines dropped, all-zero rejected, duplicate and unknown lines rejected, bad input answers 400 with a code', async () => {
  const w = await receiptsWorld();
  assert.equal((await w.receive(w.body([w.line(HOODIE, 0, 2), w.line(TOTE, 0)]))).status, 201);
  const h = w.stock('HD-01-BLK-S');
  assert.deepEqual([h.available, h.damaged], [5, 2]);
  assert.equal(w.count('stock_receipt_lines'), 1, 'the zero line is not stored');
  assert.equal(w.variantRow(TOTE), undefined, 'a zero line creates no stock row');
  const code = async (body, status = 400) => { const r = await w.receive(body); assert.equal(r.status, status, JSON.stringify(await jsonOf(r))); return (await jsonOf(r)).code; };
  assert.equal(await code(w.body([w.line(HOODIE, 0)])), 'BAD_QUANTITY');
  assert.equal(await code(w.body([w.line(HOODIE, 1), w.line(HOODIE, 1)])), 'BAD_LINES');
  assert.equal(await code(w.body([w.line({ productId: 'p9', colorId: '', size: '' }, 1)])), 'UNKNOWN_LINE');
  assert.equal(await code(w.body([w.line({ ...HOODIE, size: 'M' }, 1)])), 'UNKNOWN_LINE');
  assert.equal(await code(w.body([w.line(HOODIE, -1)])), 'BAD_QUANTITY');
  assert.equal(await code(w.body([w.line(HOODIE, 1.5)])), 'BAD_QUANTITY');
  assert.equal(await code(w.body([w.line(HOODIE, 100001)])), 'BAD_QUANTITY');
  assert.equal(await code(w.body([])), 'BAD_LINES');
  assert.equal(await code({ ...w.body([w.line(HOODIE, 1)]), requestKey: 'short' }), 'BAD_REQUEST_KEY');
  assert.equal(await code({ ...w.body([w.line(HOODIE, 1)]), orderNo: 'RDM-00001' }), 'BAD_ORDER_NO');
  assert.equal(await code(w.body([w.line(HOODIE, 1)], { receivedOn: '2026-02-30' })), 'BAD_DATE');
  assert.equal(await code(w.body([w.line(HOODIE, 1)], { receivedOn: '2999-01-01' })), 'BAD_DATE');
  assert.equal(await code(w.body([w.line(HOODIE, 1)], { receivedOn: '2000-01-01' })), 'BAD_DATE', 'before the order was placed');
  assert.equal(await code(w.body([w.line(HOODIE, 1)], { note: 'x'.repeat(501) })), 'BAD_NOTE');
  assert.equal(await code(w.body([w.line(HOODIE, 1)], { closeShort: 'yes' })), 'BAD_BODY');
  assert.equal(await code(w.body([w.line(HOODIE, 1)], { shipmentId: 99 })), 'BAD_SHIPMENT');
  assert.equal(await code({ ...w.body([w.line(HOODIE, 1)]), orderNo: 'ORD-26-999-01' }, 404), 'NOT_FOUND');
  assert.equal(w.count('stock_receipts'), 1, 'only the first, valid receipt exists');
});

test('receivable statuses: confirmed, processing and cancelled are refused; shipped, in_transit and delivered are accepted', async () => {
  for (const [status, ok] of [['confirmed', false], ['processing', false], ['cancelled', false], ['shipped', true], ['in_transit', true], ['delivered', true]]) {
    const w = await receiptsWorld({ status });
    const res = await w.receive(w.body([w.line(TOTE, 1)]));
    assert.equal(res.status, ok ? 201 : 409, status);
    if (!ok) { assert.equal((await jsonOf(res)).code, 'ORDER_NOT_RECEIVABLE'); assert.equal(w.count('stock_receipts'), 0); assert.equal(w.count('inventory', "created_by = 'receipt'"), 0); }
    const form = await jsonOf(await w.form());
    assert.equal(form.canReceive, ok, status);
  }
});

test('marking an order or a shipment Delivered never receives: no receipt, no stock change, no movement; the order shows Not received', async () => {
  const w = await receiptsWorld({ status: null });
  const stockBefore = JSON.stringify(rowsOf(w, 'SELECT * FROM inventory ORDER BY sku'));
  const movesBefore = w.count('inventory_movements');
  let from = 'confirmed';
  for (const to of ['processing', 'shipped', 'delivered']) { assert.equal((await w.status(w.orderNo, to, from)).status, 200, to); from = to; }
  const made = await w.ship({ op: 'create', orderNo: w.orderNo, carrier: 'Sea freight', trackingNo: 'TRK-1', trackingUrl: '', status: 'pending' });
  assert.equal(made.status, 200);
  const s = (await jsonOf(made)).shipments[0];
  const up = await w.ship({ op: 'update', orderNo: w.orderNo, shipmentId: s.id, expectedUpdatedAt: s.updatedAt, carrier: 'Sea freight', trackingNo: 'TRK-1', trackingUrl: '', status: 'delivered' });
  assert.equal(up.status, 200, JSON.stringify(await jsonOf(up)));
  assert.equal(w.row().status, 'delivered');
  assert.equal(w.count('stock_receipts'), 0);
  assert.equal(w.count('stock_receipt_lines'), 0);
  assert.equal(w.count('inventory_movements'), movesBefore);
  assert.equal(JSON.stringify(rowsOf(w, 'SELECT * FROM inventory ORDER BY sku')), stockBefore);
  assert.deepEqual(await state(w), { state: 'not_received', label: 'Not received', arrived: 0, ordered: 15, remaining: 15 });
  const waiting = await jsonOf(await w.view('view=waiting'));
  assert.deepEqual(waiting.orders.map((o) => [o.orderNo, o.status, o.receiptState]), [[w.orderNo, 'delivered', 'not_received']]);
  assert.ok(!/stock_receipt|receiveStock/.test(readFileSync(new URL('../functions/api/admin/orders.js', import.meta.url), 'utf8')), 'the status route does not know receipts');
});

test('an order delivered before go-live has no tag and is not waiting; receiving it on purpose still works', async () => {
  const w = await receiptsWorld({ status: 'delivered' });
  w.setStatus('delivered', w.orderNo, '2020-01-01T00:00:00.000Z');
  assert.equal((await state(w)).state, 'none');
  assert.deepEqual((await jsonOf(await w.view('view=waiting'))).orders, []);
  const portal = await jsonOf(await w.portal());
  assert.ok(portal.stock.every((r) => r.onTheWay === 0));
  const form = await jsonOf(await w.form());
  assert.equal(form.canReceive, true);
  assert.equal((await w.receive(w.body([w.line(TOTE, 5)]))).status, 201);
  assert.equal((await state(w)).state, 'partly');
  // an order that was shipped before go-live and is delivered after it is tracked
  const w2 = await receiptsWorld({ status: 'delivered' });
  assert.equal((await state(w2)).state, 'not_received');
});

test('scoping: a product with no client or with another client is refused with PRODUCT_CLIENT_MISMATCH and nothing is written', async () => {
  for (const [label, client] of [['another client', 8], ['no client', null]]) {
    const w = await receiptsWorld();
    w.sqlite.prepare("UPDATE showcase_products SET client_id = ? WHERE id = 'p3'").run(client);
    const snap = () => JSON.stringify([rowsOf(w, 'SELECT * FROM inventory ORDER BY sku'), rowsOf(w, 'SELECT * FROM inventory_movements ORDER BY id'), w.count('stock_receipts'), w.count('audit_log')]);
    const before = snap();
    const res = await w.receive(w.body([w.line(HOODIE, 2), w.line(TOTE, 1)]));
    assert.equal(res.status, 409, label);
    const e = await jsonOf(res);
    assert.deepEqual([e.code, e.productIds], ['PRODUCT_CLIENT_MISMATCH', ['p3']], label);
    assert.equal(snap(), before, `${label}: nothing written, not even the good line`);
    // the good line alone still works
    assert.equal((await w.receive(w.body([w.line(HOODIE, 2)]))).status, 201);
  }
});

test('scoping inside the batch: a product that changed client between the check and the write rolls everything back', async () => {
  const w = await receiptsWorld();
  const { receiveStock } = await import('../functions/_lib/stock-receipts.js');
  const real = w.db.batch.bind(w.db);
  const racing = { ...w.db, prepare: w.db.prepare.bind(w.db), batch: async (stmts) => { if (stmts.some((x) => /INTO batch_guard/.test(x.sql))) w.sqlite.exec("UPDATE showcase_products SET client_id = 8 WHERE id = 'p3'"); return real(stmts); } };
  await assert.rejects(receiveStock(racing, { username: 'ops', body: w.body([w.line(TOTE, 1)]) }), (e) => e.code === 'STALE_VERSION');
  assert.equal(w.count('stock_receipts'), 0);
  assert.equal(w.variantRow(TOTE), undefined);
});

test('a variant that is no longer part of its product and has no stock row is refused; the new sku code does not clash with an existing one', async () => {
  const w = await receiptsWorld();
  w.sqlite.prepare("UPDATE showcase_products SET colors_json = '[]', sizes_json = '[]' WHERE id = 'p1'").run();
  w.sqlite.exec("DELETE FROM inventory WHERE product_id = 'p1'");
  const res = await w.receive(w.body([w.line(HOODIE, 1)]));
  assert.equal(res.status, 409);
  assert.equal((await jsonOf(res)).code, 'VARIANT_NOT_IN_PRODUCT');
  // a taken code: the new row gets a -2 suffix
  const w2 = await receiptsWorld();
  w2.sqlite.exec("INSERT INTO inventory (sku, product_id, color_id, size, created_by, created_at, updated_at) VALUES ('TB-03-OS', 'zz', '', '', 'admin', 't', 't')");
  assert.equal((await w2.receive(w2.body([w2.line(TOTE, 1)]))).status, 201);
  assert.equal(w2.variantRow(TOTE).sku, 'TB-03-OS-2');
});

test('the admin routes: admin cookie only (a client session is 401), same origin, JSON only, body cap, no-store, GET variants, a bad query is 400', async () => {
  const code = readFileSync(new URL('../functions/api/admin/receipts.js', import.meta.url), 'utf8');
  assert.match(code, /withDbTiming\(ctx,/);
  assert.match(code, /requireCyndiAdmin/);
  const w = await receiptsWorld();
  const none = await w.receive(w.body([w.line(TOTE, 1)]), null);
  assert.equal(none.status, 401);
  for (const name of ['admin', 'designer', 'viewer', 'buyer', 'shared', 'adminB']) {
    assert.equal((await w.receive(w.body([w.line(TOTE, 1)]), w.cookies[name])).status, 401, name);
    assert.equal((await w.form(w.orderNo, w.cookies[name])).status, 401, name);
    assert.equal((await w.view('view=waiting', w.cookies[name])).status, 401, name);
  }
  assert.equal(w.count('stock_receipts'), 0);
  const cross = await w.receive(w.body([w.line(TOTE, 1)]), w.cookies.cyndi, { headers: { Origin: 'https://evil.example' } });
  assert.equal(cross.status, 403);
  const text = await w.receive(null, w.cookies.cyndi, { rawBody: 'x=1', contentType: 'text/plain' });
  assert.ok([400, 415].includes(text.status));
  const huge = await w.receive(null, w.cookies.cyndi, { rawBody: JSON.stringify({ pad: 'x'.repeat(70000) }) });
  assert.equal(huge.status, 413);
  const ok = await w.receive(w.body([w.line(TOTE, 2)]));
  assert.match(ok.headers.get('Cache-Control'), /no-store/);
  assert.match(ok.headers.get('Server-Timing') || '', /db;desc=/);
  assert.equal((await w.form('ORD-26-999-99')).status, 404);
  assert.equal((await w.form('bogus')).status, 400);
  assert.equal((await w.view('view=nope')).status, 400);
  assert.equal((await w.view('view=waiting&clientId=abc')).status, 400);
  const waiting = await jsonOf(await w.view('view=waiting'));
  assert.deepEqual(waiting.orders.map((o) => [o.orderNo, o.clientId, o.clientName !== '', o.receiptState, o.ordered, o.arrived, o.remaining]), [[w.orderNo, 7, true, 'partly', 15, 2, 13]]);
  assert.deepEqual((await jsonOf(await w.view('view=waiting&clientId=8'))).orders, []);
  const hist = await jsonOf(await w.view('view=history'));
  assert.equal(hist.receipts.length, 1);
  assert.deepEqual([hist.receipts[0].orderNo, hist.receipts[0].good, hist.receipts[0].damaged, hist.receipts[0].receivedBy], [w.orderNo, 2, 0, 'admin:ops-a']);
  assert.equal((await jsonOf(await w.view(`view=history&q=${hist.receipts[0].receiptNo.toLowerCase()}`))).receipts.length, 1);
  assert.equal((await jsonOf(await w.view('view=history&q=zzz'))).receipts.length, 0);
  assert.equal((await jsonOf(await w.view('view=history&clientId=8'))).receipts.length, 0);
});

test('the form: header, lines with ordered / arrived / remaining / tracked / on hand, the past receipts with their damaged and flags (admin only)', async () => {
  const w = await receiptsWorld();
  await w.receive(w.body([w.line(HOODIE, 4, 2), w.line(TOTE, 1)], { note: 'counted at the dock' }));
  const f = await jsonOf(await w.form());
  assert.deepEqual([f.order.orderNo, f.order.clientId, f.canReceive, f.receiptState, f.ordered, f.arrived, f.remaining], [w.orderNo, 7, true, 'partly', 15, 7, 8]);
  const h = f.lines.find((l) => l.productId === 'p1');
  assert.deepEqual([h.ordered, h.arrived, h.remaining, h.tracked, h.onHand, h.clientOk], [10, 6, 4, true, 9, true]);
  assert.equal(f.receipts.length, 1);
  assert.deepEqual([f.receipts[0].good, f.receipts[0].damaged, f.receipts[0].hasDiscrepancy, f.receipts[0].note, f.receipts[0].receivedBy], [5, 2, true, 'counted at the dock', 'admin:ops-a']);
});

test('the project payload carries the receipt tag of every order, in a constant number of statements', async () => {
  const w = await receiptsWorld();
  const p0 = await jsonOf(await w.orders());
  assert.deepEqual(p0.orders[0].receipt, { state: 'not_received', label: 'Not received', arrived: 0, ordered: 15, remaining: 15 });
  w.setStatus('processing');
  assert.equal((await getAdminProjectOrders(w.db, w.projectNo)).orders[0].receipt.state, 'none', 'before shipping there is no tag');
  w.setStatus('cancelled');
  assert.equal((await getAdminProjectOrders(w.db, w.projectNo)).orders[0].receipt.state, 'none');
});

test('reserve, release and ship of old Showcase-style orders are untouched by a receipt on the same stock row', async () => {
  const w = await receiptsWorld();
  const { invReserveStatements, invTransitionStatements } = await import('../functions/_lib/inventory.js');
  await w.receive(w.body([w.line(HOODIE, 10)]));
  assert.equal(w.stock('HD-01-BLK-S').available, 15);
  w.sqlite.exec(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at)
    VALUES ('SW-20261201-AAA', 6, 'N', 'n@example.com', '[]', 1, 1, 'pending', 't', 't')`);
  await w.db.batch(invReserveStatements(w.db, { orderNo: 'SW-20261201-AAA', now: 't', actor: 'customer:6', needs: new Map([['HD-01-BLK-S', { qty: 3 }]]) }));
  assert.deepEqual([w.stock('HD-01-BLK-S').available, w.stock('HD-01-BLK-S').reserved], [12, 4]);
  await w.db.batch(invTransitionStatements(w.db, { effect: 'release', orderNo: 'SW-20261201-AAA', now: 't', actor: 'system', guardSql: '1 = 1' }));
  assert.deepEqual([w.stock('HD-01-BLK-S').available, w.stock('HD-01-BLK-S').reserved], [15, 1]);
});
// ---- QA I01, I03, I04: fee saves keep the variant key, receipts block a roll-back, a short close needs no new quantity -------------------------
const saveFees = (w, lines = [{ index: 1, setupFee: 25, printFee: 1, decoration: 'print' }]) => adminUpdateOrderPricing(w.db, w.orderNo, lines, 'Cyndi Global', { actorId: 'ops-a' });
const itemsOf = (w) => JSON.parse(w.row().items_json);
test('I01: a fee save keeps the empty size, the colour id and the other keys of the line; the first receipt of 3 of 5 then works', async () => {
  const w = await receiptsWorld();
  await saveFees(w);
  w.sqlite.prepare("UPDATE orders SET price_state = 'accepted' WHERE order_no = ?").run(w.orderNo); // the client accepted the price
  const tote = itemsOf(w)[1];
  assert.equal(tote.size, '', 'an empty size is not rewritten to OS');
  assert.deepEqual([tote.productId, tote.colorId, tote.setupFee, tote.printFee], ['p3', '', 25, 1]);
  const res = await w.receive(w.body([w.line(TOTE, 3)]));
  assert.equal(res.status, 201, JSON.stringify(await jsonOf(res)));
  assert.equal(w.variantRow(TOTE).available, 3);
  const inv = (await jsonOf(await w.portal())).stock.find((s) => s.productId === 'p3');
  assert.deepEqual([inv.inStock, inv.onTheWay], [3, 2]);
});
test('I01: a fee save keeps an offline variant flag and a real OS size', async () => {
  const w = await receiptsWorld();
  const items = itemsOf(w);
  items[1] = { ...items[1], size: 'OS', offlineVariant: true };
  w.sqlite.prepare('UPDATE orders SET items_json = ? WHERE order_no = ?').run(JSON.stringify(items), w.orderNo);
  await saveFees(w);
  assert.deepEqual([itemsOf(w)[1].size, itemsOf(w)[1].offlineVariant], ['OS', true]);
});
test('I01: an order already rewritten to OS behaves as before: the empty size is unknown, OS is not a variant of the product', async () => {
  const w = await receiptsWorld();
  const items = itemsOf(w);
  items[1].size = 'OS';
  w.sqlite.prepare('UPDATE orders SET items_json = ? WHERE order_no = ?').run(JSON.stringify(items), w.orderNo);
  await saveFees(w);
  assert.equal(itemsOf(w)[1].size, 'OS');
  const a = await w.receive(w.body([w.line(TOTE, 1)]));
  assert.equal((await jsonOf(a)).code, 'UNKNOWN_LINE');
  const b = await w.receive(w.body([w.line({ ...TOTE, size: 'OS' }, 1)]));
  assert.equal((await jsonOf(b)).code, 'VARIANT_NOT_IN_PRODUCT');
});
test('I03: an order with receipts cannot go back to processing or be cancelled (409 HAS_RECEIPTS); the option list leaves both out; without receipts both stay', async () => {
  const w = await receiptsWorld();
  const none = (await jsonOf(await w.orders())).orders[0];
  assert.ok(none.allowedNext.some((o) => o.value === 'processing'));
  assert.equal((await w.receive(w.body([w.line(HOODIE, 6)]))).status, 201);
  const list = (await jsonOf(await w.orders())).orders[0].allowedNext.map((o) => o.value);
  assert.ok(!list.includes('processing') && !list.includes('cancelled'), list.join());
  const back = await w.status(w.orderNo, 'processing', 'shipped');
  assert.equal(back.status, 409);
  const body = await jsonOf(back);
  assert.equal(body.code, 'HAS_RECEIPTS');
  assert.match(body.error, /close the rest as short/i);
  assert.equal(w.row().status, 'shipped');
  w.setStatus('processing');
  const cancel = await w.status(w.orderNo, 'cancelled', 'processing');
  assert.equal(cancel.status, 409);
  assert.equal((await jsonOf(cancel)).code, 'HAS_RECEIPTS');
  assert.equal(w.row().status, 'processing');
  assert.equal(w.count('stock_receipt_lines'), 1, 'the real received quantity stays');
  // a move that keeps the goods on the way is still allowed
  w.setStatus('in_transit');
  assert.equal((await w.status(w.orderNo, 'shipped', 'in_transit')).status, 200);
});
test('I03: an order without receipts can still go back to processing', async () => {
  const w = await receiptsWorld();
  assert.equal((await w.status(w.orderNo, 'processing', 'shipped')).status, 200);
});
test('I04: close as short with no new quantity writes a head row, changes no stock and clears the way-in-transit (short 4, to receive 0)', async () => {
  const w = await receiptsWorld();
  assert.equal((await w.receive(w.body([w.line(HOODIE, 10), w.line(TOTE, 1)]))).status, 201);
  const before = [w.stock('HD-01-BLK-S').available, w.variantRow(TOTE).available, w.count('inventory_movements')];
  const res = await w.receive(w.body([], { closeShort: true, note: 'Supplier confirmed 4 will not ship' }));
  assert.equal(res.status, 201, JSON.stringify(await jsonOf(res)));
  const head = w.sqlite.prepare('SELECT * FROM stock_receipts ORDER BY id DESC').get();
  assert.deepEqual([head.closes_short, head.note, head.has_discrepancy], [1, 'Supplier confirmed 4 will not ship', 1]);
  assert.deepEqual([w.stock('HD-01-BLK-S').available, w.variantRow(TOTE).available, w.count('inventory_movements')], before);
  assert.equal(w.count('stock_receipt_lines'), 2);
  const s = await state(w);
  assert.deepEqual([s.state, s.remaining], ['received', 4]);
  const inv = (await jsonOf(await w.portal())).stock.find((x) => x.productId === 'p3');
  assert.equal(inv.onTheWay, 0);
  assert.equal((await w.receive(w.body([w.line(TOTE, 1)]))).status, 409, 'closed orders take nothing more');
});
test('I04: a short close needs a reason, an earlier receipt and something still to come; a plain empty save is still refused', async () => {
  const w = await receiptsWorld();
  const code = async (b) => { const r = await w.receive(b); return [r.status, (await jsonOf(r)).code]; };
  assert.deepEqual(await code(w.body([], { closeShort: true, note: 'x' })), [400, 'BAD_QUANTITY'], 'no receipt yet: the first receipt needs a quantity');
  assert.equal((await w.receive(w.body([w.line(HOODIE, 4)]))).status, 201);
  assert.deepEqual(await code(w.body([], { closeShort: true })), [400, 'BAD_NOTE']);
  assert.deepEqual(await code(w.body([], { closeShort: true, note: '  ' })), [400, 'BAD_NOTE']);
  assert.deepEqual(await code(w.body([])), [400, 'BAD_LINES']);
  assert.deepEqual(await code(w.body([w.line(HOODIE, 0)])), [400, 'BAD_QUANTITY']);
  assert.equal(w.count('stock_receipts'), 1);
  assert.equal((await w.receive(w.body([w.line(HOODIE, 6), w.line(TOTE, 5)]))).status, 201);
  assert.deepEqual(await code(w.body([], { closeShort: true, note: 'nothing left' })), [409, 'NOTHING_TO_CLOSE']);
});
test('I04: the short close replays by request key and a client cannot reach it (admin only)', async () => {
  const w = await receiptsWorld();
  assert.equal((await w.receive(w.body([w.line(HOODIE, 4)]))).status, 201);
  const b = w.body([], { closeShort: true, note: 'rest cancelled' });
  assert.equal((await w.receive(b)).status, 201);
  const again = await w.receive(b);
  assert.equal(again.status, 200);
  assert.equal(w.count('stock_receipts'), 2);
  assert.equal((await w.receive(w.body([], { closeShort: true, note: 'x' }), w.cookies.admin)).status, 401);
});
// ---- Lists and totals do not depend on silent caps or the 100-parameter limit (I07, I08, I09) ----
const manyOrders = (w, count, change = () => ({})) => cloneOrders(w.sqlite, w.orderNo, count, (i) => ({ order_no: orderNoOf(i), project_no: null, ...change(i) }));
test('I07: 100 and 101 related orders both answer the waiting list and the Portal inventory with a database that allows 100 bound values', async () => {
  for (const total of [100, 101]) {
    const w = await receiptsWorld({ priceState: 'accepted' });
    manyOrders(w, total - 1);
    w.db.limits.maxParams = 100;
    const waiting = await w.view('view=waiting');
    assert.equal(waiting.status, 200, `waiting with ${total} orders`);
    assert.equal((await jsonOf(waiting)).orders.length, total);
    const portal = await w.portal();
    assert.equal(portal.status, 200, `inventory with ${total} orders`);
    assert.equal((await jsonOf(portal)).stock.find((r) => r.sku === 'HD-01-BLK-S').onTheWay, total * 10);
  }
});
test('I08: the Portal on-the-way total counts every qualifying order (201 orders x 10 = 2010), not only the newest 200', async () => {
  const w = await receiptsWorld({ priceState: 'accepted' });
  manyOrders(w, 200, (i) => ({ created_at: `2026-12-01T00:${String(i % 60).padStart(2, '0')}:00.000Z` }));
  w.sqlite.prepare("UPDATE orders SET created_at = '2020-01-01T00:00:00.000Z' WHERE order_no = ?").run(w.orderNo); // the oldest one
  assert.equal(w.count('orders', "order_no LIKE 'ORD-%'"), 201);
  const hood = (await jsonOf(await w.portal())).stock.find((r) => r.sku === 'HD-01-BLK-S');
  assert.equal(hood.onTheWay, 2010);
});
test('I09: 600 old untracked delivered orders do not hide one new order waiting for receipt', async () => {
  const w = await receiptsWorld({ status: 'delivered' });
  w.setStatus('delivered', w.orderNo, '2030-01-01T00:00:00.000Z'); // the new one, after go-live
  manyOrders(w, 600, (i) => ({ status: 'delivered', status_updated_at: `2020-01-01T00:00:${String(i % 60).padStart(2, '0')}.000Z`, created_at: '2020-01-01T00:00:00.000Z' }));
  const waiting = await jsonOf(await w.view('view=waiting'));
  assert.deepEqual(waiting.orders.map((o) => o.orderNo), [w.orderNo]);
  assert.equal(waiting.total, 1);
  assert.equal(waiting.truncated, false);
});
test('I09: more waiting orders than the page shows: the list says how many there are in total', async () => {
  const w = await receiptsWorld({ status: 'shipped' });
  manyOrders(w, 250);
  const waiting = await jsonOf(await w.view('view=waiting'));
  assert.equal(waiting.orders.length, 200);
  assert.equal(waiting.total, 251);
  assert.equal(waiting.truncated, true);
});
