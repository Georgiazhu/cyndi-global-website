// GET /api/client/projects/:projectNo/orders (Purchase order step) and the order progress label of the project list.
// Real handlers against the in-memory D1 stand-in with the real migrations. Run: node --test tests/project-orders.test.mjs
// Every name, address and number is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { onRequestGet as photoGet } from '../functions/api/orders/shipment-photo.js';
import { PRICE_KEY_RE } from '../functions/_lib/client-scope.js';
import { capsForRole } from '../functions/_lib/capabilities.js';
import { auditWrite } from '../functions/_lib/audit.js';
import { orderProgress, orderStage } from '../functions/_lib/order-progress.js';
import { getProjectOrders } from '../functions/_lib/project-orders.js';
import { listClientProjects } from '../functions/_lib/project-overview.js';
import * as cOrders from '../functions/api/client/projects/[projectNo]/orders.js';
import * as cProjects from '../functions/api/client/projects.js';
import { CLIENT_A, CLIENT_B, jsonOf, keysOf, selHttpWorld } from './helpers/selection-http-fixture.mjs';
import { insertLegacyOrder } from './helpers/legacy-order-fixture.mjs';
import { cloneOrders } from './helpers/bulk-orders.mjs';
const get = (w, who, no) => w.call(cOrders.onRequestGet, `/api/client/projects/${no}/orders`, { cookie: w.cookies[who], params: { projectNo: no } });
const USER = { id: 6, displayName: 'Mia Chen', email: 'mia@example.test' };
async function world() {
  const w = await selHttpWorld();
  await insertLegacyOrder(w.db, { orderNo: 'ORD-26-001-01', projectNo: w.projectNo, user: USER, clientId: CLIENT_A, ts: '2026-03-02T10:00:00.000Z',
    items: [{ name: 'Hoodie', sku: 'HD-1', size: 'M', color: 'Black', quantity: 30, unitPrice: 20 }, { name: 'Tote', sku: 'TB-2', quantity: 10, unitPrice: 5 }] });
  // fees of the first line, as Cyndi's pricing writes them, and a delivery address
  w.sqlite.prepare("UPDATE orders SET items_json = ?1, total = 700, shipping_name = 'HRT Austin', shipping_city = 'Austin', shipping_country_code = 'US' WHERE order_no = 'ORD-26-001-01'").run(JSON.stringify([
    { name: 'Hoodie', sku: 'HD-1', size: 'M', color: 'Black', quantity: 30, unitPrice: 20, lineTotal: 695, setupFee: 50, printFee: 1.5, decoration: 'Embroidery' },
    { name: 'Tote', sku: 'TB-2', size: 'OS', color: '', quantity: 10, unitPrice: 5, lineTotal: 50, setupFee: 0, printFee: 0, decoration: '' }]));
  await insertLegacyOrder(w.db, { orderNo: 'ORD-26-001-02', projectNo: w.projectNo, user: USER, clientId: CLIENT_A, ts: '2026-03-05T10:00:00.000Z', items: [{ name: 'Cap', sku: 'CP-1', quantity: 5, unitPrice: 8 }] });
  w.sqlite.prepare("UPDATE orders SET status = 'shipped' WHERE order_no = 'ORD-26-001-02'").run();
  await auditWrite(w.db, { actorKind: 'cyndi_admin', actorId: 'ops-a', clientId: CLIENT_A, entity: 'order', entityId: 'ORD-26-001-02', action: 'order.create_on_behalf' });
  // a Catalog order of the same company, a requisition-like number, and an order of another company: none of them belongs here
  await insertLegacyOrder(w.db, { orderNo: 'SHOWCASE-20260101-001', projectNo: w.projectNo, user: USER, clientId: CLIENT_A, items: [{ name: 'Mug', sku: 'MG', quantity: 1, unitPrice: 1 }] });
  w.other = await w.projectB();
  await insertLegacyOrder(w.db, { orderNo: 'ORD-26-002-01', projectNo: w.other, user: { id: 10, displayName: 'Ben', email: 'ben@example.test' }, clientId: CLIENT_B, items: [{ name: 'Secret', sku: 'S', quantity: 1, unitPrice: 999 }] });
  return w;
}
test('admin: every ORD- order of the project, oldest first, with lines, the three fees apart, totals, who placed it, address; nothing of other orders or companies', async () => {
  const w = await world();
  const res = await get(w, 'admin', w.projectNo);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  assert.match(res.headers.get('Server-Timing') || '', /db;desc="stmts=\d+ rt=\d+"/, 'db timing header');
  const body = await jsonOf(res);
  assert.deepEqual(body.orders.map((o) => o.orderNo), ['ORD-26-001-01', 'ORD-26-001-02']);
  assert.deepEqual(body.access, { lines: true, money: true });
  const [one, two] = body.orders;
  assert.equal(one.status, 'confirmed'); assert.equal(one.statusLabel, 'Price accepted'); assert.equal(one.stage.key, 'accepted'); assert.equal(one.pieces, 40); assert.equal(one.createdAt, '2026-03-02');
  assert.deepEqual(one.placedBy, { by: 'client', name: 'Mia Chen' });
  assert.deepEqual(two.placedBy, { by: 'cyndi', name: 'Cyndi Global' });
  assert.equal(two.status, 'shipped');
  assert.deepEqual(one.lines[0], { name: 'Hoodie', sku: 'HD-1', color: 'Black', size: 'M', qty: 30, decoration: 'Embroidery', unitPrice: 20, setupFee: 50, printFee: 1.5, additionalFee: 0, lineTotal: 695 });
  assert.deepEqual(one.totals, { goods: 650, setupFees: 50, printFees: 45, additionalFees: 0, total: 700 });
  assert.equal(one.shipTo.city, 'Austin');
  assert.deepEqual(one.shipments, []);
  assert.deepEqual(body.progress, { label: 'Price accepted \u00b7 1 of 2 orders', orders: 2, active: 2, delivered: 0 });
  const text = JSON.stringify(body);
  assert.ok(!text.includes('Mug') && !text.includes('Secret') && !text.includes('ops-a'), 'no catalog order, no other company, no admin login');
});
test('without order.view / price.view: status for everyone with project access, lines only with order.view, amounts only with order.view and price.view', async () => {
  const w = await world();
  assert.equal((await get(w, 'designer', w.projectNo)).status, 403, 'the design team has no project orders at all');
  for (const who of ['viewer', 'shared']) {
    const body = await jsonOf(await get(w, who, w.projectNo));
    assert.deepEqual(body.orders.map((o) => [o.orderNo, o.status]), [['ORD-26-001-01', 'confirmed'], ['ORD-26-001-02', 'shipped']], who);
    assert.deepEqual(body.access, { lines: false, money: false }, who);
    assert.deepEqual([...keysOf(body)].filter((k) => PRICE_KEY_RE.test(k)), [], `${who}: no price key`);
    assert.ok(!JSON.stringify(body).includes('Hoodie') && !JSON.stringify(body).includes('Austin'), `${who}: no lines, no address`);
  }
  // a role with order.view but no price.view would see the lines without amounts (capabilities made up for the check)
  const caps = new Set(capsForRole('client_admin')); caps.delete('price.view');
  const out = await getProjectOrders(w.db, { clientId: CLIENT_A, caps, projectNo: w.projectNo });
  assert.equal(out.orders[0].lines[0].name, 'Hoodie');
  assert.deepEqual([...keysOf(out)].filter((k) => PRICE_KEY_RE.test(k)), []);
  assert.equal(out.orders[0].totals, undefined);
});
test('a buyer (no project access) is 403, no session 401, another company\'s or an unknown or malformed project 404; nothing is written', async () => {
  const w = await world();
  assert.equal((await get(w, 'buyer', w.projectNo)).status, 403);
  assert.equal((await w.call(cOrders.onRequestGet, '/x', { params: { projectNo: w.projectNo } })).status, 401);
  assert.equal((await get(w, 'adminB', w.projectNo)).status, 404, 'company B cannot read company A\'s project');
  assert.equal((await get(w, 'admin', w.other)).status, 404, 'nor company A company B\'s');
  assert.equal((await get(w, 'admin', 'PRJ-26-999')).status, 404);
  assert.equal((await get(w, 'admin', 'nope')).status, 404);
  const own = await jsonOf(await get(w, 'adminB', w.other));
  assert.deepEqual(own.orders.map((o) => o.orderNo), ['ORD-26-002-01']);
});
test('a project with no order answers an empty list and no progress; the handler checks the capability before any database access', async () => {
  const w = await selHttpWorld();
  const body = await jsonOf(await get(w, 'admin', w.projectNo));
  assert.deepEqual(body.orders, []); assert.equal(body.progress, null);
  const src = readFileSync(new URL('../functions/api/client/projects/[projectNo]/orders.js', import.meta.url), 'utf8');
  assert.ok(src.indexOf("requireClientCapability(request, env, 'shortlist.view')") < src.indexOf('env.DB'));
  assert.match(src, /withDbTiming\(/);
});
test('order stage: one combined status from the order status and the price state; never "Confirmed"', () => {
  const S = (st, ps) => orderStage(st, ps);
  const flow = [['confirmed', 'estimate', 'Pricing pending', 'cyndi'], ['confirmed', 'offered', 'Final price ready', 'action'], ['confirmed', 'questioned', 'Price questioned', 'cyndi'],
    ['confirmed', 'accepted', 'Price accepted', 'ok'], ['processing', 'accepted', 'In production', 'cyndi'], ['shipped', 'accepted', 'Shipped', 'cyndi'],
    ['in_transit', 'accepted', 'In transit', 'cyndi'], ['delivered', 'accepted', 'Delivered', 'ok'], ['cancelled', 'accepted', 'Cancelled', 'grey']];
  for (const [st, ps, label, tone] of flow) { const g = S(st, ps); assert.deepEqual([g.label, g.tone, g.note], [label, tone, undefined], `${st}/${ps}`); }
  assert.equal(S('cancelled', 'estimate').label, 'Cancelled', 'cancelled wins over the price');
  assert.deepEqual(S('shipped', 'estimate'), { key: 'shipped', label: 'Shipped', tone: 'cyndi', note: 'price pending' }, 'production/shipping wins, with a secondary note');
  assert.equal(S('delivered', 'offered').note, 'price pending'); assert.equal(S('processing', 'questioned').note, 'price pending');
  assert.equal(S('processing', 'accepted').note, undefined);
  for (const st of ['confirmed', 'pending', '', null, 'weird']) { assert.equal(S(st, 'fixed').label, 'Price accepted', `an older order (${st}) is never "Confirmed"`); assert.equal(S(st, undefined).label, 'Price accepted'); }
  assert.equal(S('shipped', 'fixed').label, 'Shipped'); assert.equal(S('shipped', 'fixed').note, undefined);
});
test('order progress label (project list, header): none, one order per stage, several orders aggregated, cancelled ignored unless all are cancelled', () => {
  const L = (m) => (orderProgress(m) || {}).label;
  assert.equal(orderProgress({}), null);
  assert.equal(L({ pricing_pending: 1 }), 'Pricing pending');
  assert.equal(L({ final_ready: 1 }), 'Final price ready');
  assert.equal(L({ questioned: 1 }), 'Price questioned');
  assert.equal(L({ accepted: 1 }), 'Price accepted');
  assert.equal(L({ in_production: 1 }), 'In production');
  assert.equal(L({ shipped: 1 }), 'Shipped');
  assert.equal(L({ in_transit: 1 }), 'In transit');
  assert.equal(L({ delivered: 1 }), 'Delivered');
  assert.equal(L({ cancelled: 2 }), 'Order cancelled');
  assert.equal(L({ shipped: 1, cancelled: 1 }), 'Shipped', 'a cancelled order does not count');
  assert.equal(L({ shipped: 2, delivered: 1 }), 'Shipped \u00b7 2 of 3 orders');
  assert.equal(L({ pricing_pending: 1, delivered: 2 }), 'Pricing pending \u00b7 1 of 3 orders', 'the least advanced order sets the stage');
  assert.equal(L({ delivered: 2 }), 'Delivered \u00b7 2 of 2 orders');
  assert.equal(L({ weird: 1 }), 'Price accepted', 'an unknown stage never reads Confirmed');
  assert.ok(!/confirmed/i.test(L({ accepted: 1, in_production: 1 })));
});
test('project list and detail carry orderProgress (status only, no amounts) for every role with project access; a project without orders has none; same statement count', async () => {
  const w = await world();
  for (const who of ['admin', 'viewer']) {
    const caps = capsForRole({ admin: 'client_admin', viewer: 'client_viewer' }[who]);
    const out = await listClientProjects(w.db, { clientId: CLIENT_A, caps, companyName: 'A' });
    const p = out.projects.find((x) => x.projectNo === w.projectNo);
    assert.deepEqual(p.orderProgress, { label: 'Price accepted \u00b7 1 of 2 orders', orders: 2, active: 2, delivered: 0 }, who);
    assert.deepEqual([...keysOf(out)].filter((k) => PRICE_KEY_RE.test(k)), [], `${who}: no price key`);
  }
  const empty = await selHttpWorld();
  const out = await listClientProjects(empty.db, { clientId: CLIENT_A, caps: capsForRole('client_admin'), companyName: 'A' });
  assert.equal(out.projects[0].orderProgress, undefined);
  let n = 0;
  const counting = { prepare: (sql) => { n += 1; return w.db.prepare(sql); }, batch: (s) => w.db.batch(s) };
  await listClientProjects(counting, { clientId: CLIENT_A, caps: capsForRole('client_admin'), companyName: 'A' });
  n = 0;
  await listClientProjects(counting, { clientId: CLIENT_A, caps: capsForRole('client_admin'), companyName: 'A' });
  assert.ok(n <= 8, `${n} statements for the list`);
});
test('the endpoint is registered with its capability and the order libs keep no in-flight work at module level', () => {
  const caps = readFileSync(new URL('../functions/_lib/capabilities.js', import.meta.url), 'utf8');
  assert.match(caps, /'GET \/api\/client\/projects\/:no\/orders': 'shortlist\.view'/);
  for (const f of ['project-orders.js', 'order-progress.js']) {
    const src = readFileSync(new URL('../functions/_lib/' + f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /^(let|var|const)\s+\w+\s*=.*(Promise|fetch\(|\.all\(|\.first\()/m, f + ': nothing in flight is cached at module level');
  }
});

test('shipments of a project order: carrier tracking and photos for order.view, none for other roles; the photo proxy needs order.view of the same company', async () => {
  const w = await world();
  w.sqlite.exec(readFileSync(new URL('../migrations/0012_shipments.sql', import.meta.url), 'utf8'));
  w.sqlite.exec(`INSERT INTO shipments (order_no, carrier, tracking_no, tracking_url, status, origin, destination, created_at, updated_at)
      VALUES ('ORD-26-001-02', 'DHL', 'TRK123', 'https://track.example.test/TRK123', 'in_transit', 'Factory', 'Warehouse', 't', 't');
    INSERT INTO shipment_events (shipment_id, event_time, status, title, created_at, updated_at) VALUES (1, '2026-03-06T08:00:00Z', 'in_transit', 'Left the factory', 't', 't');
    INSERT INTO shipment_photos (shipment_id, r2_key, content_type, size_bytes, created_at) VALUES (1, 'shipments/x.jpg', 'image/jpeg', 10, 't')`);
  const body = await jsonOf(await get(w, 'admin', w.projectNo));
  assert.deepEqual(body.orders[0].shipments, []);
  const sh = body.orders[1].shipments[0];
  assert.equal(sh.carrier, 'DHL'); assert.equal(sh.trackingNo, 'TRK123'); assert.equal(sh.trackingUrl, 'https://track.example.test/TRK123');
  assert.equal(sh.status, 'in_transit'); assert.equal(sh.events[0].title, 'Left the factory');
  assert.equal(sh.photos[0].url, '/api/orders/shipment-photo?orderNo=ORD-26-001-02&id=1');
  assert.ok(!JSON.stringify(body).includes('shipments/x.jpg') && !('internalNote' in sh), 'no storage key, no admin field');
  assert.equal((await get(w, 'designer', w.projectNo)).status, 403, 'designer: no project orders, so no shipments');
  for (const who of ['viewer', 'shared']) {
    const o = (await jsonOf(await get(w, who, w.projectNo))).orders;
    assert.deepEqual(o[1].shipments, [], who);
    assert.deepEqual(o[1].shipment, { count: 1, carrier: 'DHL', status: 'in_transit', statusLabel: 'In transit' }, who + ': carrier and status only');
    assert.equal(o[0].shipment, null, who);
    assert.ok(!JSON.stringify(o).includes('TRK123'), who + ': no tracking number');
  }
  const env = { MEDIA: { async get() { return { body: 'jpegbytes' }; } } };
  const photo = (cookie) => w.call(photoGet, '/api/orders/shipment-photo?orderNo=ORD-26-001-02&id=1', { cookie, envOver: env });
  assert.equal((await photo(w.cookies.admin)).status, 200);
  assert.equal((await photo(w.cookies.cyndi)).status, 200);
  assert.equal((await photo(w.cookies.adminB)).status, 404, 'another company');
  assert.equal((await photo(w.cookies.viewer)).status, 404, 'no order.view');
  assert.equal((await photo(undefined)).status, 404, 'anonymous');
});

test('receipt state on the client orders: partly / received (closed short counts) / null; only the derived state, never counts or discrepancy; another company sees nothing', async () => {
  const w = await world();
  const { ensureStockReceiptSchema } = await import('../functions/_lib/stock-receipt-schema.js');
  await ensureStockReceiptSchema(w.db);
  const item = (productId, quantity) => JSON.stringify([{ productId, colorId: '', size: '', name: 'Thing', sku: 'T-1', quantity, unitPrice: 5 }]);
  const set = w.sqlite.prepare('UPDATE orders SET items_json = ?1 WHERE order_no = ?2');
  set.run(item('p1', 30), 'ORD-26-001-01'); set.run(item('p2', 5), 'ORD-26-001-02');
  await insertLegacyOrder(w.db, { orderNo: 'ORD-26-001-03', projectNo: w.projectNo, user: USER, clientId: CLIENT_A, items: [{ name: 'Cap', sku: 'CP-1', quantity: 5, unitPrice: 8 }] });
  set.run(item('p3', 5), 'ORD-26-001-03');
  w.sqlite.prepare("UPDATE orders SET status = 'shipped' WHERE order_no IN ('ORD-26-001-01', 'ORD-26-001-03')").run();
  const receipt = (n, orderNo, good, damaged, productId, closes) => {
    w.sqlite.prepare("INSERT INTO stock_receipts (receipt_no, request_key, order_no, client_id, received_on, received_by, closes_short, has_discrepancy, created_at) VALUES (?1, ?1, ?2, ?3, '2026-12-05', 'ops-a', ?4, 1, 't')").run(n, orderNo, CLIENT_A, closes);
    w.sqlite.prepare("INSERT INTO stock_receipt_lines (receipt_id, order_no, product_id, sku, ordered_qty, good_qty, damaged_qty) VALUES ((SELECT id FROM stock_receipts WHERE receipt_no = ?1), ?2, ?3, 'T-1', 30, ?4, ?5)").run(n, orderNo, productId, good, damaged);
  };
  receipt('RCV-T1', 'ORD-26-001-01', 10, 2, 'p1', 0); // 12 of 30: partly
  receipt('RCV-T2', 'ORD-26-001-02', 3, 0, 'p2', 1); // 3 of 5, closed short: received
  const body = await jsonOf(await get(w, 'admin', w.projectNo));
  const by = Object.fromEntries(body.orders.map((o) => [o.orderNo, o.receipt]));
  assert.deepEqual(by, { 'ORD-26-001-01': 'partly', 'ORD-26-001-02': 'received', 'ORD-26-001-03': null });
  const text = JSON.stringify(body);
  assert.ok(!/damaged|discrepan|RCV-|ops-a|has_discrepancy|closes|remaining|arrived/i.test(text), 'no discrepancy or receipt detail in the payload');
  assert.ok(!/"short"|"over"/i.test(text));
  // every member sees the state (it is a status, like the shipment brief); another company's project is still refused
  const viewer = await jsonOf(await get(w, 'viewer', w.projectNo));
  assert.deepEqual(Object.fromEntries(viewer.orders.map((o) => [o.orderNo, o.receipt])), by);
  assert.equal((await get(w, 'admin', w.other)).status, 404);
});

// ---- O09: more than 200 orders in one project: pending orders first, totals over all, a next page ----
const PAGE_ITEMS = [{ name: 'Hoodie', sku: 'HD-1', size: 'M', color: 'Black', quantity: 10, unitPrice: 20 }];
async function bigWorld(count = 201) {
  const w = await selHttpWorld();
  await insertLegacyOrder(w.db, { orderNo: 'ORD-26-100-01', projectNo: w.projectNo, user: USER, clientId: CLIENT_A, ts: '2026-03-01T00:00:00.000Z', items: PAGE_ITEMS });
  cloneOrders(w.sqlite, 'ORD-26-100-01', count - 1, (i) => ({ order_no: `ORD-26-${String(101 + i).padStart(3, '0')}-01`, created_at: `2026-03-02T00:00:00.${String(i).padStart(3, '0')}Z` }));
  const last = `ORD-26-${String(101 + count - 2).padStart(3, '0')}-01`;
  w.sqlite.prepare("UPDATE orders SET price_state = 'offered' WHERE order_no = ?").run(last); // the newest order has a final price waiting
  w.last = last;
  return w;
}
const getPage = (w, query = '', who = 'admin') => w.call(cOrders.onRequestGet, `/api/client/projects/${w.projectNo}/orders${query}`, { cookie: w.cookies[who], params: { projectNo: w.projectNo } });
test('O09: 201 orders, a final price on the 201st: page 1 lists it first, the totals count all 201 orders and 2010 pieces', async () => {
  const w = await bigWorld();
  w.sqlite.prepare("UPDATE client_projects SET phase = 'ORDER_CONFIRMED' WHERE project_no = ?").run(w.projectNo);
  const body = await jsonOf(await getPage(w));
  assert.equal(body.ordering.pieces.ordered, 2010, 'pieces ordered count every order, not the page');
  assert.equal(body.orders[0].orderNo, w.last, 'the order that needs an answer comes first');
  assert.equal(body.orders[0].stage.key, 'final_ready');
  assert.equal(body.orders.length, 200);
  assert.deepEqual(body.page, { count: 201, offset: 0, limit: 200, more: true });
  assert.equal(body.summary.orders, 201);
  assert.equal(body.summary.pieces, 2010);
  assert.equal(body.summary.stages.final_ready, 1);
  assert.equal(body.progress.orders, 201);
});
test('O09: the next page holds the rest, without repeats; a bad offset or limit falls back', async () => {
  const w = await bigWorld();
  const one = await jsonOf(await getPage(w));
  const two = await jsonOf(await getPage(w, '?offset=200'));
  assert.equal(two.orders.length, 1);
  assert.deepEqual(two.page, { count: 201, offset: 200, limit: 200, more: false });
  const seen = new Set([...one.orders, ...two.orders].map((o) => o.orderNo));
  assert.equal(seen.size, 201);
  const odd = await jsonOf(await getPage(w, '?offset=-3&limit=zzz'));
  assert.equal(odd.page.offset, 0);
  assert.equal(odd.orders.length, 200);
  assert.equal((await jsonOf(await getPage(w, '?limit=10'))).orders.length, 10);
});
test('O09: the overview shows the pending price and the orders page reaches the order behind it', async () => {
  const w = await bigWorld();
  w.sqlite.prepare("UPDATE client_projects SET phase = 'ORDER_CONFIRMED' WHERE project_no = ?").run(w.projectNo);
  const list = await jsonOf(await w.call(cProjects.onRequestGet, '/api/client/projects', { cookie: w.cookies.admin }));
  const project = list.projects.find((p) => p.projectNo === w.projectNo);
  assert.equal(project.nextAction.label, 'Accept final price');
  assert.equal(project.orderProgress.orders, 201);
  const first = (await jsonOf(await getPage(w))).orders[0];
  assert.equal(first.orderNo, w.last);
});
test('O09: another company cannot read a page of this project, and a page keeps the role limits', async () => {
  const w = await bigWorld(5);
  assert.equal((await getPage(w, '?offset=0', 'adminB')).status, 404);
  assert.equal((await getPage(w, '?offset=0', 'designer')).status, 403);
  const viewerBody = await jsonOf(await getPage(w, '?offset=2', 'viewer'));
  assert.ok(viewerBody.orders.every((o) => o.lines === undefined && o.totals === undefined), 'no lines or amounts without the capabilities');
  assert.deepEqual([...keysOf(viewerBody)].filter((k) => PRICE_KEY_RE.test(k)), [], 'no money keys for a viewer');
});
