// Shipping orders (M5): create, preview, limits, cancel, ship by staff, stock integrity, e-mail rows.
import { Client, SEED, as, staff, tc, assert, one, sql, stockOf, outbox, newKey, DEST, SEEDED_STREET_RE, waitLog, logSize, sleep } from './helpers.mjs';

const URL_ = '/api/portal/shipping-orders';
const L = (productId, colorId, size, quantity) => ({ productId, colorId, size, quantity });
const BLK_M = L('a-p1', 'blk', 'M', 0);
const post = (c, body) => c.post(URL_, body);
const create = (c, lines, over = {}) => post(c, { action: 'create', requestKey: newKey('ship'), destination: DEST(), lines, ...over });
const preview = (c, lines, over = {}) => post(c, { action: 'preview', destination: DEST(), lines, ...over });
const orderCount = () => one("SELECT COUNT(*) n FROM orders WHERE order_no LIKE 'RDM-%'").n;
const ctx = {};

tc('REQ-10', 'list returns own stock, orders, countries, limits and canCancel', async (c) => {
  const a = await as('adminA');
  const r = await a.get(URL_);
  c.ev(`GET -> ${r.status}; keys ${Object.keys(r.json)}; limits ${JSON.stringify(r.json.limits)}; canCancel ${r.json.canCancel}; stock products ${r.json.stock.length}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.limits, { maxLines: 300, maxUnits: 200000 });
  assert.equal(r.json.canCancel, true);
  assert.ok(r.json.stock.every((p) => !/Beta/.test(p.name)));
  assert.ok(!r.json.stock.some((p) => p.productId.startsWith('b-')));
  const bsku = r.text.includes('HD-01-BLK-M-B');
  assert.equal(bsku, false);
});

tc('REQ-11/STK-01', 'create happy path: Pending Cyndi, reserved, available reduced, movement row', async (c) => {
  const a = await as('adminA');
  const before = stockOf('HD-01-BLK-M');
  const r = await create(a, [{ ...BLK_M, quantity: 10 }]);
  const after = stockOf('HD-01-BLK-M');
  c.ev(`create 10 x Black-M -> ${r.status} ${r.json?.orderNo || r.text.slice(0, 120)}; available ${before.available}->${after.available}, reserved ${before.reserved}->${after.reserved}`);
  assert.equal(r.status, 200, r.text);
  ctx.order1 = r.json.orderNo;
  assert.match(ctx.order1, /^RDM-\d{5}$/);
  assert.equal(r.json.statusWord, 'Pending Cyndi');
  assert.equal(after.reserved, before.reserved + 10);
  assert.equal(after.available, before.available - 10);
  const mv = sql("SELECT type FROM inventory_movements WHERE ref_order_no = ?", ctx.order1).map((x) => x.type);
  c.ev(`movement rows for ${ctx.order1}: ${mv.join(',')}`);
  assert.ok(mv.some((k) => /reserve/i.test(k)));
  assert.match(one('SELECT approval_status a FROM orders WHERE order_no = ?', ctx.order1).a, /^(APPROVED|NOT_REQUIRED)$/);
});

tc('REQ-12', 'preview writes nothing (valid and invalid)', async (c) => {
  const a = await as('adminA');
  const before = { s: stockOf('HD-01-BLK-M'), n: orderCount() };
  const ok = await preview(a, [{ ...BLK_M, quantity: 5 }]);
  const bad = await preview(a, [{ ...BLK_M, quantity: 99999 }]);
  const after = { s: stockOf('HD-01-BLK-M'), n: orderCount() };
  c.ev(`preview ok -> ${ok.status} ${JSON.stringify(ok.json).slice(0, 120)}; preview 99999 -> ${bad.status} ${JSON.stringify(bad.json).slice(0, 140)}`);
  assert.deepEqual(after, before);
  assert.equal(ok.status, 200);
});

tc('REQ-13/ERR-06', 'shortage: create refused 409 with variant and available count; nothing reserved', async (c) => {
  const a = await as('adminA');
  const before = { m: stockOf('HD-01-BLK-M'), s: stockOf('HD-01-BLK-S'), n: orderCount() };
  const r = await create(a, [{ ...BLK_M, quantity: 5 }, L('a-p1', 'blk', 'S', 9999)]);
  const after = { m: stockOf('HD-01-BLK-M'), s: stockOf('HD-01-BLK-S'), n: orderCount() };
  c.ev(`create with one short line -> ${r.status} ${r.json?.code} details ${JSON.stringify(r.json?.details).slice(0, 200)}`);
  assert.equal(r.status, 409);
  assert.deepEqual(after, before, 'partial reservation or order written');
  const sold = await create(a, [L('a-p1', 'blk', 'L', 1)]);
  const nostock = await create(a, [L('a-p2', '', 'OS', 1), L('a-p1', 'alu', 'L', 1)]);
  c.ev(`sold-out variant (Black-L = 0) -> ${sold.status} ${sold.json?.code}; variant with only "on the way" stock -> ${nostock.status} ${nostock.json?.code}`);
  assert.equal(sold.status, 409);
  assert.equal(nostock.status, 409);
});

tc('REQ-14', 'same requestKey returns the same order and reserves once', async (c) => {
  const a = await as('adminA');
  const key = newKey('idem');
  const before = stockOf('HD-01-ALU-M');
  const r1 = await create(a, [L('a-p1', 'alu', 'M', 2)], { requestKey: key });
  const r2 = await create(a, [L('a-p1', 'alu', 'M', 2)], { requestKey: key });
  const after = stockOf('HD-01-ALU-M');
  c.ev(`first ${r1.status} ${r1.json?.orderNo}; second ${r2.status} ${r2.json?.orderNo} replayed=${r2.json?.replayed}; reserved ${before.reserved}->${after.reserved}`);
  assert.equal(r1.json.orderNo, r2.json.orderNo);
  assert.equal(after.reserved, before.reserved + 2);
  ctx.order2 = r1.json.orderNo;
  const other = await create(a, [L('a-p1', 'alu', 'M', 1)], { requestKey: key });
  c.ev(`same key with different lines -> ${other.status} ${other.json?.code} order ${other.json?.orderNo}`);
});

tc('REQ-15', 'parallel double click with one request key gives one order and one reservation', async (c) => {
  const a = await as('adminA');
  const key = newKey('dbl');
  const before = { s: stockOf('HD-01-ALU-S'), n: orderCount() };
  const [x, y] = await Promise.all([create(a, [L('a-p1', 'alu', 'S', 1)], { requestKey: key }), create(a, [L('a-p1', 'alu', 'S', 1)], { requestKey: key })]);
  const mid = { s: stockOf('HD-01-ALU-S'), n: orderCount() };
  c.ev(`two parallel sends of one key -> ${x.status}/${y.status}; orders +${mid.n - before.n}, reserved +${mid.s.reserved - before.s.reserved}`);
  assert.equal(mid.n - before.n, 1);
  assert.equal(mid.s.reserved - before.s.reserved, 1);
});

const burst = {};
tc('STK-11', 'parallel orders never drive stock negative and every reservation has an order', async (c) => {
  const a = await as('adminA');
  const before = stockOf('HD-01-ALU-S');
  const n0 = orderCount();
  const res = await Promise.all(Array.from({ length: before.available + 4 }, () => create(a, [L('a-p1', 'alu', 'S', 1)])));
  const won = res.filter((r) => r.status === 200).length;
  const end = stockOf('HD-01-ALU-S');
  burst.statuses = res.map((r) => r.status); burst.won = won; burst.avail = before.available; burst.end = end;
  c.ev(`${res.length} parallel orders for ${before.available} units -> ${won} created, statuses ${JSON.stringify(res.reduce((m, r) => ({ ...m, [r.status]: (m[r.status] || 0) + 1 }), {}))}; final available ${end.available}, reserved +${end.reserved - before.reserved}, orders +${orderCount() - n0}`);
  assert.ok(end.available >= 0);
  assert.equal(end.reserved - before.reserved, won);
  assert.equal(orderCount() - n0, won);
  assert.equal(before.available - end.available, won);
});

tc('NEW-01', 'parallel orders that fit in stock are all accepted (no 500 from order-number collisions)', async (c) => {
  c.ev(`from the burst above: ${burst.won} of ${burst.avail} available units were sold; statuses ${JSON.stringify(burst.statuses.reduce((m, r) => ({ ...m, [r]: (m[r] || 0) + 1 }), {}))}; ${burst.end.available} unit(s) left unsold; log: "shipping order create: UNIQUE constraint failed: orders.order_no"`);
  assert.ok(!burst.statuses.includes(500), 'DEFECT: parallel creates return 500 (order number collision, 5 attempts used up) while stock is still available');
  assert.equal(burst.won, burst.avail);
});

tc('REQ-16/VAL-02', '300 lines accepted, 301 refused', async (c) => {
  const a = await as('adminA');
  const sizes = Array.from({ length: 300 }, (_, i) => `V${String(i + 1).padStart(3, '0')}`);
  const lines = sizes.map((s) => L('a-big', '', s, 1));
  const over = await create(a, [...lines, L('a-p2', '', 'OS', 1)]);
  const before = orderCount();
  const t0 = Date.now();
  const ok = await create(a, lines);
  const ms = Date.now() - t0;
  c.ev(`301 lines -> ${over.status} ${over.json?.code}; 300 lines -> ${ok.status} ${ok.json?.orderNo} in ${ms} ms; reserved rows: ${sql('SELECT COUNT(*) n FROM order_stock_lines WHERE order_no = ?', ok.json?.orderNo)[0].n}`);
  assert.equal(over.status, 400);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(orderCount(), before + 1);
  assert.equal(sql('SELECT COUNT(*) n FROM order_stock_lines WHERE order_no = ?', ok.json.orderNo)[0].n, 300);
  const d = await a.get(`${URL_}?orderNo=${ok.json.orderNo}`);
  assert.equal(d.json.order.lines.length, 300);
  ctx.big = ok.json.orderNo;
  c.ev('ran on local SQLite (miniflare D1); the plan asks for one run on real D1 (staging) which is out of scope here');
});

tc('REQ-17/18/VAL-05', 'quantities: zero, negative, fractional, text, NaN, huge, total over 200000, duplicate variant refused', async (c) => {
  const a = await as('adminA');
  const before = { s: stockOf('HD-01-BLK-S'), n: orderCount() };
  const bad = {};
  for (const [k, q] of Object.entries({ zero: 0, negative: -3, fraction: 1.5, text: '2', nan: 'NaN', huge: 2 ** 53, nul: null, over: 200001 })) {
    bad[k] = (await create(a, [L('a-p1', 'blk', 'S', q)])).status;
  }
  const dup = await create(a, [L('a-p1', 'blk', 'S', 1), L('a-p1', 'blk', 'S', 2)]);
  const arr = await post(a, { action: 'create', requestKey: newKey(), destination: DEST(), lines: 'x' });
  c.ev(`quantity results ${JSON.stringify(bad)}; duplicate variant -> ${dup.status} ${JSON.stringify(dup.json?.details).slice(0, 100)}; lines not an array -> ${arr.status}`);
  for (const [k, v] of Object.entries(bad)) assert.equal(v, 400, k);
  assert.equal(dup.status, 400);
  assert.equal(arr.status, 400);
  assert.deepEqual({ s: stockOf('HD-01-BLK-S'), n: orderCount() }, before);
});

tc('REQ-20/21/RDM-07', 'destination validation: required fields, maxima, over max, control characters, unknown country, HTML kept as text', async (c) => {
  const a = await as('adminA');
  const lines = [L('a-p1', 'blk', 'S', 1)];
  const res = {};
  for (const f of ['name', 'phone', 'countryCode', 'city', 'address1']) res[`missing ${f}`] = (await preview(a, lines, { destination: DEST({ [f]: '' }) })).status;
  const max = { name: 120, phone: 40, state: 80, city: 120, postalCode: 40, address1: 200, address2: 200, reference: 60, note: 300 };
  for (const [f, n] of Object.entries(max)) {
    res[`${f} ${n}`] = (await preview(a, lines, { destination: DEST({ [f]: 'x'.repeat(n) }) })).status;
    res[`${f} ${n + 1}`] = (await preview(a, lines, { destination: DEST({ [f]: 'x'.repeat(n + 1) }) })).status;
  }
  res.badCountry = (await preview(a, lines, { destination: DEST({ countryCode: 'ZZ' }) })).status;
  res.noPostal = (await preview(a, lines, { destination: DEST({ postalCode: '' }) })).status;
  res.nonText = (await preview(a, lines, { destination: DEST({ name: ['a'] }) })).status;
  c.ev(JSON.stringify(res));
  for (const [k, v] of Object.entries(res)) {
    if (/^missing|over|badCountry|nonText/.test(k) || /\s(121|41|81|201|61|301)$/.test(k)) assert.equal(v, 400, k);
    else assert.equal(v, 200, k);
  }
  const hostile = '<img src=x onerror=alert(1)>';
  const key = newKey('host');
  const r = await create(a, lines, { requestKey: key, destination: DEST({ name: `Eve\u0000\u0007 ${hostile}`, note: '=HYPERLINK("http://x.test","a")' }) });
  assert.equal(r.status, 200, r.text);
  const d = await a.get(`${URL_}?orderNo=${r.json.orderNo}`);
  const stored = one('SELECT customer_name FROM orders WHERE order_no = ?', r.json.orderNo);
  c.ev(`stored contact name ${JSON.stringify(stored.customer_name)}; detail returns destination.name ${JSON.stringify(d.json.order.destination?.name || d.json.order.address?.name)}`);
  assert.ok(!/[\u0000-\u001f]/.test(stored.customer_name));
  ctx.hostileOrder = r.json.orderNo;
});

tc('REQ-24/ISO-08/STS-01', 'order detail: address, lines, status words; other company order is 404', async (c) => {
  const a = await as('adminA'); const b = await as('adminB');
  const d = await a.get(`${URL_}?orderNo=${ctx.order1}`);
  const cross = await b.get(`${URL_}?orderNo=${ctx.order1}`);
  const unknown = await b.get(`${URL_}?orderNo=RDM-99999`);
  const list = await a.get(URL_);
  const words = [...new Set(list.json.orders.map((o) => o.statusWord))];
  c.ev(`detail ${d.status} keys ${Object.keys(d.json.order)}; company B reads A's order -> ${cross.status}; unknown number -> ${unknown.status}; status words in list ${words}`);
  assert.equal(d.status, 200);
  assert.equal(cross.status, 404);
  assert.equal(cross.text, unknown.text);
  assert.ok(words.every((w) => ['Pending Cyndi', 'Shipped', 'Delivered', 'Closed'].includes(w)));
  assert.ok(!/Completed/.test(JSON.stringify(list.json.orders)));
  const bb = await b.get(URL_);
  assert.ok(!JSON.stringify(bb.json).includes(ctx.order1));
});

tc('REQ-22/STK-02', 'cancel while Pending Cyndi returns the stock; viewer, buyer, designer refused; second cancel refused', async (c) => {
  const a = await as('adminA');
  const mk = await create(a, [L('a-p1', 'alu', 'M', 3)]);
  const no = mk.json.orderNo;
  const before = stockOf('HD-01-ALU-M');
  const denied = {};
  for (const who of ['viewerA', 'buyerA', 'designerA']) denied[who] = (await post(await as(who), { action: 'cancel', orderNo: no })).status;
  const cx = await post(a, { action: 'cancel', orderNo: no });
  const after = stockOf('HD-01-ALU-M');
  const again = await post(a, { action: 'cancel', orderNo: no });
  c.ev(`other roles cancel -> ${JSON.stringify(denied)}; admin cancel -> ${cx.status} ${cx.json?.status}; reserved ${before.reserved}->${after.reserved}, available ${before.available}->${after.available}; cancel again -> ${again.status} ${again.json?.code}`);
  for (const v of Object.values(denied)) assert.equal(v, 403);
  assert.equal(cx.status, 200, cx.text);
  assert.equal(after.reserved, before.reserved - 3);
  assert.equal(after.available, before.available + 3);
  assert.equal(again.status, 409);
  const rel = sql("SELECT type FROM inventory_movements WHERE ref_order_no = ?", no).map((x) => x.type);
  c.ev(`movement rows ${rel.join(',')}`);
  assert.ok(rel.some((k) => /release/i.test(k)));
});

// ---- staff side ----
tc('REQ-25', 'staff edits the destination; the client sees "Edited by Cyndi" with no edit control', async (c) => {
  const s = await staff(); const a = await as('adminA');
  const r = await s.post('/api/admin/shipping-orders', { action: 'updateDestination', orderNo: ctx.order1, expectedStatus: 'processing', fields: DEST({ city: 'Shelbyville' }) });
  const d = await a.get(`${URL_}?orderNo=${ctx.order1}`);
  c.ev(`staff edit -> ${r.status}; client detail: editedByCyndi=${d.json.order.editedByCyndi}, city=${d.json.order.destination.city}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(d.json.order.editedByCyndi, true);
  const clientEdit = await a.post('/api/admin/shipping-orders', { action: 'updateDestination', orderNo: ctx.order1, expectedStatus: 'processing', fields: { city: 'X' } });
  assert.equal(clientEdit.status, 401);
});

tc('REQ-26/STK-03/EML-08', 'staff ships: stock moves reserved->deducted, client sees Shipped with tracking, mail row to the creator without an address', async (c) => {
  const s = await staff(); const a = await as('adminA');
  const before = stockOf('HD-01-BLK-M');
  const off = logSize();
  const r = await s.post(`/api/admin/orders/${ctx.order1}/ship`, { expectedStatus: 'processing', carrier: 'TestCarrier', trackingNo: 'TRK-RDM-1', trackingUrl: 'https://track.example.test/TRK-RDM-1' });
  const after = stockOf('HD-01-BLK-M');
  await waitLog(off, /mail\[log\] kind=shipping\.shipped/, 3000);
  const d = await a.get(`${URL_}?orderNo=${ctx.order1}`);
  const rows = outbox("kind = 'shipping.shipped' AND ref = ?", ctx.order1);
  c.ev(`ship -> ${r.status}; reserved ${before.reserved}->${after.reserved}, available ${before.available}->${after.available}; client status ${d.json.order.statusWord}, shipment ${JSON.stringify(d.json.order.shipment || d.json.order.shipments).slice(0, 160)}; outbox ${JSON.stringify(rows)}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(after.reserved, before.reserved - 10);
  assert.equal(after.available, before.available);
  assert.equal(d.json.order.statusWord, 'Shipped');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'sent');
  assert.equal(rows[0].to_email_norm, SEED.users.adminA.email);
  const cancel = await post(a, { action: 'cancel', orderNo: ctx.order1 });
  c.ev(`REQ-23 cancel after shipped -> ${cancel.status} ${cancel.json?.code}`);
  assert.equal(cancel.status, 409);
  const shipAgain = await s.post(`/api/admin/orders/${ctx.order1}/ship`, { expectedStatus: 'processing', carrier: 'TestCarrier', trackingNo: 'TRK-RDM-1b' });
  c.ev(`ship the same order twice -> ${shipAgain.status}; outbox rows still ${outbox("kind = 'shipping.shipped' AND ref = ?", ctx.order1).length}`);
  assert.equal(outbox("kind = 'shipping.shipped' AND ref = ?", ctx.order1).length, 1);
});

tc('REQ-27', 'staff marks delivered; client sees Delivered', async (c) => {
  const s = await staff(); const a = await as('adminA');
  const r = await s.post('/api/admin/orders', { orderNo: ctx.order1, status: 'delivered', expectedStatus: 'shipped' });
  const d = await a.get(`${URL_}?orderNo=${ctx.order1}`);
  c.ev(`mark delivered -> ${r.status}; client status ${d.json.order.statusWord}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(d.json.order.statusWord, 'Delivered');
});

tc('REQ-28/ISO-12', 'request key of another company does not return its order', async (c) => {
  const b = await as('adminB'); const a = await as('adminA');
  const key = newKey('xco');
  const rb = await create(b, [L('b-p2', '', 'OS', 2)], { requestKey: key });
  assert.equal(rb.status, 200, rb.text);
  ctx.orderB = rb.json.orderNo;
  const ra = await create(a, [L('a-p1', 'blk', 'S', 1)], { requestKey: key });
  c.ev(`B created ${ctx.orderB}; A with the same key -> ${ra.status} order ${ra.json?.orderNo}; B order visible in the answer: ${ra.text.includes(ctx.orderB)}`);
  assert.ok(!ra.text.includes(ctx.orderB));
  assert.notEqual(ra.json?.orderNo, ctx.orderB);
  ctx.orderA3 = ra.json?.orderNo;
});

tc('ISO-08b', 'company B: cancel/detail/preview against company A order and SKU are refused', async (c) => {
  const b = await as('adminB');
  const cancel = await post(b, { action: 'cancel', orderNo: ctx.order2 });
  const sku = await create(b, [L('a-p1', 'blk', 'S', 1)]);
  const keyHit = await create(b, [L('b-p2', '', 'OS', 1)], { requestKey: newKey() });
  const aOrder = one('SELECT status FROM orders WHERE order_no = ?', ctx.order2);
  c.ev(`B cancels A's ${ctx.order2} -> ${cancel.status}; B creates with A's product -> ${sku.status} ${JSON.stringify(sku.json?.details).slice(0, 80)}; A order status unchanged: ${aOrder.status}`);
  assert.equal(cancel.status, 404);
  assert.equal(sku.status, 400);
  assert.equal(aOrder.status, 'processing');
});

tc('VAL-03', 'shipping order body size: over 128 KB refused with 413, items over 200 KB refused', async (c) => {
  const a = await as('adminA');
  const big = await a.req('POST', URL_, { raw: JSON.stringify({ action: 'preview', destination: DEST(), lines: [], pad: 'x'.repeat(130 * 1024) }) });
  const lines = Array.from({ length: 2000 }, (_, i) => L('a-big', '', `V${i}`, 1));
  const many = await preview(a, lines);
  c.ev(`129 KB+ body -> ${big.status}; 2000 lines -> ${many.status} ${many.json?.code}`);
  assert.equal(big.status, 413);
  assert.equal(many.status, 400);
});

tc('REQ-32', 'create notice to Cyndi: one mail per order to the configured notify address, country and city only', async (c) => {
  const rows = outbox("kind = 'shipping.created'");
  const orders = one("SELECT COUNT(*) n FROM orders WHERE source_type = 'SHIPPING_ORDER'").n;
  const mod = await import('../../functions/_lib/redemption-mail.js');
  const m = mod.renderRecipientMail('shipping.created', { orderNo: 'RDM-00001', name: 'Cyndi team', clientName: 'Acme Test', units: 10, country: 'US', city: 'Springfield', trackUrl: '', portalTitle: 'Shipping orders' });
  const dup = new Set(rows.map((r) => r.ref)).size === rows.length;
  c.ev(`shipping orders ${orders}, notice rows ${rows.length} (one per order: ${dup}); recipients ${[...new Set(rows.map((r) => r.to_email_norm))]}; statuses ${[...new Set(rows.map((r) => r.status))]}; body: "${m.text.replace(/\n+/g, ' | ').slice(0, 200)}"`);
  assert.ok(rows.length >= 1);
  assert.ok(dup);
  assert.ok(rows.every((r) => r.to_email_norm.startsWith('ops@') && r.status === 'sent'));
  assert.ok(!/Example Street|\+1 555|90001|Rita/.test(m.text + m.html));
  assert.ok(/Springfield/.test(m.text) && /US/.test(m.text));
});

tc('REQ-19', 'hourly limit of 30 shipping orders per company (company B), company A not affected', async (c) => {
  const b = await as('adminB'); const a = await as('adminA');
  const codes = [];
  for (let i = 0; i < 33; i++) codes.push((await create(b, [L('b-p2', '', 'OS', 1)])).status);
  const first429 = codes.indexOf(429);
  const aOk = await create(a, [L('a-p1', 'blk', 'S', 1)]);
  c.ev(`B: ${codes.length} creates -> first 429 at position ${first429 + 1}; total created ${codes.filter((x) => x === 200).length}; A afterwards -> ${aOk.status}`);
  assert.ok(first429 > 0, 'no 429 within 33 orders');
  assert.ok(first429 <= 30);
  assert.equal(aOk.status, 200);
});

tc('PRV-09', 'audit rows of shipping orders carry no address values', async (c) => {
  const rows = sql("SELECT entity_id, action, before_json, after_json FROM audit_log WHERE entity = 'shipping_order' OR action LIKE 'shipping%' OR action LIKE 'order.%' LIMIT 500");
  const text = JSON.stringify(rows);
  c.ev(`${rows.length} audit rows scanned for address values (street, phone, postal code, name)`);
  assert.ok(!SEEDED_STREET_RE.test(text), 'audit rows contain a street, phone or postal code value');
  assert.ok(!/Rita Recipient|Shelbyville/.test(text));
});
