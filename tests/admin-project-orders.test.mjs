// Phase D server side: GET /api/admin/projects/:projectNo/orders (the staff Order step) and the order actions behind it.
// Same stand-in database, roles and cookies as tests/order-pricing.test.mjs. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-project-orders.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PRICE_WARNING, getAdminProjectOrders, priceIsAccepted, statusMoveWarning } from '../functions/_lib/admin-project-orders.js';
import { countingDb } from '../functions/_lib/db-timing.js';
import { getAdminDashboard } from '../functions/_lib/admin-dashboard.js';
import { ESTIMATE, ITEMS, count, jsonOf, ordersWorld } from './helpers/admin-orders-world.mjs';

test('the route is admin-session only, no-store, under withDbTiming; 401 for no cookie and for every customer session; 404 for an unknown or malformed number', async () => {
  const code = readFileSync(new URL('../functions/api/admin/projects/[projectNo]/orders.js', import.meta.url), 'utf8');
  assert.match(code, /withDbTiming\(ctx,/);
  assert.match(code, /requireCyndiAdmin/);
  assert.ok(!/onRequestPost|onRequestPut|onRequestDelete/.test(code), 'read only');
  const w = await ordersWorld();
  const ok = await w.orders();
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('Cache-Control'), /no-store/);
  assert.match(ok.headers.get('Server-Timing') || '', /db;desc="stmts=\d+ rt=\d+"/);
  const none = await jsonOf(await w.orders(null));
  for (const cookie of [null, ...Object.keys(w.cookies).filter((k) => k !== 'cyndi').map((k) => w.cookies[k])]) {
    const res = await w.orders(cookie);
    assert.equal(res.status, 401);
    assert.deepEqual(await jsonOf(res), none);
  }
  assert.equal((await w.orders(w.cookies.cyndi, 'PRJ-26-999')).status, 404);
  assert.equal((await w.orders(w.cookies.cyndi, 'not-a-project')).status, 404);
});

test('an estimate order: stage, price state, lines with zero fees, working totals, the next statuses with the warning, the gate, completion', async () => {
  const w = await ordersWorld();
  const p = await w.payload();
  assert.deepEqual(p.project, { projectNo: w.projectNo, title: 'Autumn kit', phase: 'ORDER_CONFIRMED', status: 'active' });
  assert.equal(p.client.id, 7);
  assert.deepEqual([p.gate.ready, p.canCreate, p.canComplete], [true, true, true]);
  const o = p.orders[0];
  assert.equal(o.orderNo, w.orderNo);
  assert.deepEqual([o.stage.label, o.statusText, o.priceState, o.needsCyndi, o.priceAccepted, o.canEditFees, o.canSendPrice], ['Pricing pending', 'Placed', 'estimate', true, false, true, true]);
  assert.deepEqual(o.lines.map((l) => [l.index, l.name, l.qty, l.unitPrice, l.setupFee, l.printFee, l.lineTotal]), [[0, 'Hoodie', 10, 38, 0, 0, 380], [1, 'Tote', 5, 9, 0, 0, 45]]);
  assert.deepEqual(o.totals, { goods: ESTIMATE, fees: 0, shipping: 0, total: ESTIMATE });
  assert.deepEqual(o.allowedNext.map((n) => [n.value, n.warning]), [['processing', PRICE_WARNING], ['cancelled', '']]);
  assert.deepEqual(o.shipment, { count: 0, withTracking: 0 });
  assert.equal(o.placedBy.by, 'client');
  assert.ok(!('question' in o) && !('accepted' in o));
});

test('statusMoveWarning and priceIsAccepted: the warning only for a price that is not accepted, never for cancelled, never blocks', () => {
  for (const s of ['estimate', 'offered', 'questioned']) { assert.equal(priceIsAccepted(s), false, s); assert.equal(statusMoveWarning({ status: 'processing', priceState: s }, 'shipped'), PRICE_WARNING, s); }
  for (const s of ['accepted', 'fixed', undefined]) { assert.equal(priceIsAccepted(s), true, String(s)); assert.equal(statusMoveWarning({ status: 'processing', priceState: s }, 'shipped'), ''); }
  assert.equal(statusMoveWarning({ status: 'confirmed', priceState: 'estimate' }, 'cancelled'), '', 'cancelling needs no price');
  assert.equal(statusMoveWarning({ status: 'cancelled', priceState: 'estimate' }, 'processing'), '');
  assert.equal(statusMoveWarning(null, 'processing'), '');
});

test('fees, final price, the client questions it, Cyndi revises, the client accepts: the payload follows every state and keeps every offer', async () => {
  const w = await ordersWorld();
  const save = await w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: [{ index: 0, setupFee: 50, printFee: 1, decoration: 'embroidery' }], expectedVersion: 0 });
  assert.equal(save.status, 200, JSON.stringify(await jsonOf(save)));
  let o = (await w.payload()).orders[0];
  assert.deepEqual(o.totals, { goods: ESTIMATE, fees: 60, shipping: 0, total: ESTIMATE + 60 });
  assert.equal(o.lines[0].decoration, 'embroidery');
  assert.equal(o.priceState, 'estimate');
  assert.equal(w.audit('order.fees'), 1);
  assert.equal(o.priceVersion, 1, 'the fee save moved the price version');
  // final price: the page sends the version it loaded after the save
  const sent = await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 12, expectedVersion: 1 });
  assert.equal(sent.status, 200);
  o = (await w.payload()).orders[0];
  assert.deepEqual([o.priceState, o.stage.label, o.needsCyndi, o.priceVersion, o.canEditFees, o.canSendPrice], ['offered', 'Final price ready', false, 2, true, true]);
  assert.deepEqual(o.offers.map((f) => [f.version, f.status, f.total]), [[2, 'offered', ESTIMATE + 72]]);
  assert.equal(o.totals.shipping, 12);
  // the client questions it with a reason; Cyndi sees the reason
  const offerId = w.sqlite.prepare("SELECT id FROM order_price_offers WHERE order_no = ? AND status = 'offered'").get(w.orderNo).id;
  const q = await w.client('admin', { action: 'questionPrice', orderNo: w.orderNo, offerId, reason: 'Why is the setup fee so high?' });
  assert.equal(q.status, 200);
  o = (await w.payload()).orders[0];
  assert.deepEqual([o.priceState, o.stage.label, o.needsCyndi], ['questioned', 'Price questioned', true]);
  assert.equal(o.question.reason, 'Why is the setup fee so high?');
  assert.equal(o.question.version, 2);
  // revise and resend: the fee save moves the version to 3, the new offer is version 4, the first offer stays as questioned
  assert.equal((await w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: [{ index: 0, setupFee: 30, printFee: 1 }], expectedVersion: 2 })).status, 200);
  assert.equal((await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 12, expectedVersion: 3 })).status, 200);
  o = (await w.payload()).orders[0];
  assert.deepEqual(o.offers.map((f) => [f.version, f.status]), [[4, 'offered'], [2, 'questioned']]);
  assert.equal(o.offers[1].reason, 'Why is the setup fee so high?');
  assert.ok(!('question' in o), 'the question belongs to the old version');
  // accept: locked
  const id2 = w.sqlite.prepare("SELECT id FROM order_price_offers WHERE order_no = ? AND status = 'offered'").get(w.orderNo).id;
  assert.equal((await w.client('admin', { action: 'acceptPrice', orderNo: w.orderNo, offerId: id2 })).status, 200);
  o = (await w.payload()).orders[0];
  assert.deepEqual([o.priceState, o.stage.label, o.canEditFees, o.canSendPrice, o.priceAccepted, o.needsCyndi], ['accepted', 'Price accepted', false, false, true, false]);
  assert.equal(o.accepted.total, ESTIMATE + 30 + 10 + 12, 'goods + setup 30 + print 1 x 10 pieces + shipping 12');
  assert.ok(o.allowedNext.every((n) => n.warning === ''), 'no warning once the price is accepted');
  assert.equal((await w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: [{ index: 0, setupFee: 1 }] })).status, 409);
});

test('the statement count does not grow with the number of orders', async () => {
  const w = await ordersWorld();
  const run = async () => { const { db, stats } = countingDb(w.db); await getAdminProjectOrders(db, w.projectNo); return stats.stmts; };
  await run(); // warms the schema checks
  const one = await run();
  for (let i = 0; i < 4; i++) {
    const r = await w.admin({ action: 'createOrderForClient', items: [{ productId: 'p3', qty: 2 + i }] });
    assert.equal(r.status, 200, JSON.stringify(await jsonOf(r)));
  }
  const p = await w.payload();
  assert.equal(p.orders.length, 5);
  assert.equal(await run(), one, 'same number of statements for 1 and 5 orders');
});

test('status pipeline through the existing route: processing needs no accepted price (warning only), shipped, delivered; each step leaves one audit row and an activity line; a stale expectedStatus changes nothing', async () => {
  const w = await ordersWorld();
  const no = w.orderNo;
  const first = await w.status(no, 'processing', 'confirmed');
  assert.equal(first.status, 200, 'the warning never blocks');
  assert.equal((await jsonOf(first)).priceState, 'estimate');
  assert.equal(w.audit('order.status', `entity_id = '${no}'`), 1);
  let o = (await w.payload()).orders[0];
  assert.deepEqual([o.status, o.stage.label, o.stage.note], ['processing', 'In production', 'price pending']);
  assert.deepEqual(o.allowedNext.map((n) => n.value), ['shipped', 'cancelled', 'pending']);
  // a stale page: the order is processing, the page still thinks it is confirmed
  const stale = await w.status(no, 'shipped', 'confirmed');
  assert.equal(stale.status, 409);
  assert.equal(w.audit('order.status', `entity_id = '${no}'`), 1, 'no audit row for the refused change');
  assert.equal(w.row().status, 'processing');
  assert.equal((await w.status(no, 'shipped', 'processing')).status, 200);
  assert.equal((await w.status(no, 'delivered', 'shipped')).status, 200);
  assert.equal(w.audit('order.status', `entity_id = '${no}'`), 3);
  o = (await w.payload()).orders[0];
  assert.deepEqual([o.status, o.allowedNext.length], ['delivered', 0]);
  const row = w.sqlite.prepare("SELECT before_json, after_json, actor_kind, actor_id, client_id FROM audit_log WHERE action = 'order.status' ORDER BY id").all();
  assert.deepEqual(row.map((r) => [JSON.parse(r.before_json).status, JSON.parse(r.after_json).status]), [['confirmed', 'processing'], ['processing', 'shipped'], ['shipped', 'delivered']]);
  assert.deepEqual([row[0].actor_kind, row[0].actor_id, row[0].client_id], ['cyndi_admin', 'ops-a', 7]);
  assert.ok(count(w.sqlite, 'client_project_activity', "action = 'order_status'") >= 3);
});

test('a staff status change and a client acceptance race: the change goes through once, and the loser of two identical changes gets 409', async () => {
  const w = await ordersWorld();
  const [a, b] = await Promise.all([w.status(w.orderNo, 'processing', 'confirmed'), w.status(w.orderNo, 'processing', 'confirmed')]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(w.audit('order.status', `entity_id = '${w.orderNo}'`), 1);
});

test('Create order for the client: the same gated path, the on-behalf marker, the new number, the gate answer of a closed project', async () => {
  const w = await ordersWorld({ placeOrder: false });
  let p = await w.payload();
  assert.deepEqual([p.canCreate, p.orders.length, p.canComplete], [true, 0, false]);
  const pre = await jsonOf(await w.admin({ action: 'previewClientOrder' }));
  assert.equal(pre.ready, true);
  assert.ok(pre.products.length >= 2);
  const made = await w.admin({ action: 'createOrderForClient', items: ITEMS, unitPrices: [{ productId: 'p1', unitPrice: 40 }] });
  assert.equal(made.status, 200, JSON.stringify(await jsonOf(made)));
  const out = await jsonOf(made);
  assert.match(out.orderNo, /^ORD-26-001-01$/);
  p = await w.payload();
  assert.deepEqual([p.project.phase, p.orders[0].placedBy.by, p.orders[0].placedBy.name, p.orders[0].priceState], ['ORDER_CONFIRMED', 'cyndi', 'Cyndi Global', 'estimate']);
  assert.equal(p.orders[0].totals.goods, 10 * 40 + 5 * 9);
  assert.equal(p.canComplete, true);
  // a second order gets the next number
  const again = await jsonOf(await w.admin({ action: 'createOrderForClient', items: [{ productId: 'p3', qty: 1 }] }));
  assert.equal(again.orderNo, 'ORD-26-001-02');
  // completed project: the gate says why and nothing can be created
  assert.equal((await w.admin({ action: 'completeProject' })).status, 200);
  p = await w.payload();
  assert.deepEqual([p.canCreate, p.gate.code, p.canComplete], [false, 'PROJECT_COMPLETED', false]);
  assert.equal((await w.admin({ action: 'createOrderForClient', items: [{ productId: 'p3', qty: 1 }] })).status, 409);
});

test('a project without a client: no gate, nothing to create or complete', async () => {
  const w = await ordersWorld({ placeOrder: false });
  w.sqlite.exec(`UPDATE client_projects SET client_id = NULL WHERE project_no = '${w.projectNo}'`);
  const p = await w.payload();
  assert.equal(p.client, null);
  assert.deepEqual([p.canCreate, p.canComplete, p.gate.code], [false, false, 'PROJECT_NO_CLIENT']);
});

test('the shipment summary of an order: count, tracked, the newest carrier, tracking and status', async () => {
  const w = await ordersWorld();
  const no = w.orderNo;
  assert.equal((await w.ship({ op: 'create', orderNo: no, carrier: 'Factory express', trackingNo: '', trackingUrl: '', status: 'pending' })).status, 200);
  let o = (await w.payload()).orders[0];
  assert.deepEqual([o.shipment.count, o.shipment.withTracking], [1, 0]);
  assert.equal((await w.ship({ op: 'create', orderNo: no, carrier: 'Sea freight', trackingNo: 'TRK-77', trackingUrl: '', status: 'shipped' })).status, 200);
  o = (await w.payload()).orders[0];
  assert.deepEqual([o.shipment.count, o.shipment.withTracking, o.shipment.carrier, o.shipment.trackingNo, o.shipment.status, o.shipment.statusLabel], [2, 1, 'Sea freight', 'TRK-77', 'shipped', 'Shipped']);
});

test('values with markup stay data in the payload (the page renders them as text)', async () => {
  const w = await ordersWorld();
  w.sqlite.prepare('UPDATE orders SET customer_name = ? WHERE order_no = ?').run('<img src=x onerror=alert(1)>', w.orderNo);
  const p = await w.payload();
  assert.equal(p.orders[0].placedBy.name, '<img src=x onerror=alert(1)>');
});

test('Dashboard cards 6 to 9 follow the order and every row deep-links to the exact order of the Order step', async () => {
  const w = await ordersWorld();
  const no = w.orderNo;
  const card = async (key) => (await getAdminDashboard(w.db)).cards.find((c) => c.key === key);
  const link = (c) => c.rows.map((r) => [r.projectNo, r.link.step, r.link.order]);
  assert.deepEqual(link(await card('orders_to_price')), [[w.projectNo, 'order', no]], 'an estimate is an order to price');
  // final price sent: waiting for the client, no card; the client questions it: card 7 with the reason
  await w.admin({ action: 'sendFinalPrice', orderNo: no, shippingCharge: 5, expectedVersion: 0 });
  assert.equal((await card('orders_to_price')).items, 0);
  const offerId = w.sqlite.prepare("SELECT id FROM order_price_offers WHERE order_no = ? AND status = 'offered'").get(no).id;
  await w.client('admin', { action: 'questionPrice', orderNo: no, offerId, reason: 'Too much' });
  const q = await card('price_questioned');
  assert.deepEqual(link(q), [[w.projectNo, 'order', no]]);
  assert.match(q.rows[0].label, /Too much/);
  // revised and accepted, then processing without a shipment: card 8; with a shipment: out of card 8; shipped without tracking: card 9
  await w.admin({ action: 'sendFinalPrice', orderNo: no, shippingCharge: 5, expectedVersion: 1 });
  const id2 = w.sqlite.prepare("SELECT id FROM order_price_offers WHERE order_no = ? AND status = 'offered'").get(no).id;
  await w.client('admin', { action: 'acceptPrice', orderNo: no, offerId: id2 });
  assert.equal((await card('price_questioned')).items, 0);
  assert.deepEqual(link(await card('orders_to_ship')), [[w.projectNo, 'order', no]], 'price settled, production to start');
  await w.status(no, 'processing', 'confirmed');
  assert.deepEqual(link(await card('orders_to_ship')), [[w.projectNo, 'order', no]], 'processing and no shipment');
  await w.ship({ op: 'create', orderNo: no, carrier: 'Sea freight', trackingNo: 'TRK-1', status: 'pending' });
  assert.equal((await card('orders_to_ship')).items, 0, 'a shipment exists: in production, nothing to do');
  await w.status(no, 'shipped', 'processing');
  assert.equal((await card('tracking_gap')).items, 0, 'shipped with a tracking number');
  const [s] = (await jsonOf(await w.shipList(no))).shipments;
  await w.ship({ op: 'update', orderNo: no, shipmentId: s.id, expectedUpdatedAt: s.updatedAt, carrier: 'Sea freight', trackingNo: '', trackingUrl: '', status: 'shipped' });
  assert.deepEqual(link(await card('tracking_gap')), [[w.projectNo, 'order', no]], 'tracking removed: update tracking');
  await w.status(no, 'delivered', 'shipped');
  assert.equal((await card('tracking_gap')).items, 0);
});
