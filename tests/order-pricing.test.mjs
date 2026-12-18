// Price states of a purchase order: estimate -> final price offered by Cyndi -> questioned / re-offered -> accepted by the client admin.
// Same stand-in database, roles and cookies as tests/legacy-gates.test.mjs. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/order-pricing.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capsForRole } from '../functions/_lib/capabilities.js';
import { getProjectOrders } from '../functions/_lib/project-orders.js';
import { listClientProjects } from '../functions/_lib/project-overview.js';
import { acceptPrice, sendFinalPrice, breakdownOf } from '../functions/_lib/order-pricing.js';
import { PRICE_KEY_RE } from '../functions/_lib/client-scope.js';
import * as dash from '../functions/api/portal/dashboard.js';
import * as adminProjects from '../functions/api/admin/projects.js';
import * as adminOrders from '../functions/api/admin/orders.js';
import { CLIENT_A, count, mockupIds, png, rows } from './helpers/mockup-fixture.mjs';
import { formOf, httpWorld, jsonOf } from './helpers/mockup-http-fixture.mjs';
import * as cApprove from '../functions/api/client/mockups/[id]/approve.js';
import * as aFiles from '../functions/api/admin/mockups/[id]/files.js';
import * as aSubmit from '../functions/api/admin/mockups/[id]/submit.js';
const DASH = '/api/portal/dashboard/';
const ITEMS = [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 10 }, { productId: 'p3', qty: 5 }];
const keysOf = (v, acc = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, acc));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { acc.add(k); keysOf(x, acc); }
  return acc;
};
async function world() {
  const w = await httpWorld();
  w.post = (who, body) => w.call(dash.onRequestPost, DASH, { cookie: w.cookies[who], method: 'POST', body: { projectNo: w.projectNo, ...body } });
  w.admin = (body) => w.call(adminProjects.onRequestPost, '/api/admin/projects', { cookie: w.cookies.cyndi, method: 'POST', body });
  for (const id of Object.values(mockupIds(w))) {
    await w.call(aFiles.onRequestPost, `/api/admin/mockups/${id}/files`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) }, form: formOf(png(id)) });
    const { mockup } = await jsonOf(await w.call(aSubmit.onRequestPost, `/api/admin/mockups/${id}/submit`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) } }));
    const ok = await w.call(cApprove.onRequestPost, `/api/client/mockups/${id}/approve`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(id) }, body: { round: mockup.round, contentHash: mockup.contentHash } });
    assert.equal(ok.status, 200);
  }
  const placed = await jsonOf(await w.post('admin', { action: 'confirmOrder', items: ITEMS }));
  w.orderNo = placed.orderNo;
  w.order = () => w.sqlite.prepare('SELECT * FROM orders WHERE order_no = ?').get(w.orderNo);
  w.view = async (role = 'client_admin') => (await getProjectOrders(w.db, { clientId: CLIENT_A, caps: capsForRole(role), projectNo: w.projectNo })).orders[0];
  w.offerId = () => w.sqlite.prepare("SELECT id FROM order_price_offers WHERE order_no = ? AND status = 'offered'").get(w.orderNo)?.id;
  return w;
}
const estimate = 10 * 38 + 5 * 9;

test('an order starts as an estimate: goods only, shipping to be confirmed, Pending Cyndi; the project waits for Cyndi', async () => {
  const w = await world();
  assert.equal(w.order().price_state, 'estimate');
  const v = await w.view();
  assert.deepEqual(v.quote, { state: 'estimate', stateLabel: 'Pending Cyndi', estimate: true });
  assert.deepEqual(v.totals, { goods: estimate, setupFees: 0, printFees: 0, additionalFees: 0, shipping: null, total: estimate });
  const p = (await listClientProjects(w.db, { clientId: CLIENT_A, caps: capsForRole('client_admin'), companyName: 'A' })).projects.find((x) => x.projectNo === w.projectNo);
  assert.deepEqual([p.waitingOn, p.badge.text, p.waitingText], ['cyndi', 'Pending Cyndi', 'Waiting for Cyndi: confirming the final price']);
});

test('estimate -> Cyndi edits fees and sends the final price -> the client admin questions it -> Cyndi resends -> the client admin accepts; every offer is kept', async () => {
  const w = await world();
  // Cyndi's working fees do not reach the client while the price is an estimate
  assert.equal((await w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: [{ index: 0, setupFee: 50, printFee: 1 }] })).status, 200);
  assert.equal((await w.view()).totals.total, estimate, 'still the estimate for the client');
  // a negative or missing shipping charge, a fixed (older) order and a stale version are refused
  for (const ship of [-1, 'x', undefined, 2e6]) assert.equal((await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: ship })).status, 400, String(ship));
  assert.equal((await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 12, expectedVersion: 3 })).status, 409);
  assert.equal((await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 12, expectedVersion: 0 })).status, 409, 'the page that loaded before the fee save is stale');
  const sent = await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 12, expectedVersion: 1 });
  assert.equal(sent.status, 200, JSON.stringify(await jsonOf(sent)));
  const s1 = await jsonOf(sent);
  assert.deepEqual([s1.version, s1.goods, s1.fees, s1.shipping, s1.total], [2, estimate, 60, 12, estimate + 60 + 12]);
  let v = await w.view();
  assert.equal(v.quote.state, 'offered'); assert.equal(v.quote.stateLabel, 'Final price ready');
  assert.deepEqual(v.quote.offer, { goods: estimate, fees: 60, shipping: 12, total: estimate + 72, estimateTotal: estimate, difference: 72 });
  // designers and viewers see the state text only, no amount of the offer
  for (const role of ['client_designer', 'client_viewer']) {
    const d = await w.view(role);
    assert.equal(d.quote.state, 'offered', role);
    assert.deepEqual([...keysOf(d.quote)].filter((k) => PRICE_KEY_RE.test(k)), [], role);
    assert.equal(d.quote.offer, undefined, role);
  }
  // a member without order.confirm cannot accept or question; a reason is required and capped
  for (const who of ['designer', 'viewer', 'shared']) assert.equal((await w.post(who, { action: 'acceptPrice', orderNo: w.orderNo, offerId: w.offerId() })).status, 403, who);
  assert.equal((await w.post('admin', { action: 'questionPrice', orderNo: w.orderNo, offerId: w.offerId(), reason: '  ' })).status, 400);
  assert.equal((await w.post('admin', { action: 'questionPrice', orderNo: w.orderNo, offerId: w.offerId(), reason: 'r'.repeat(601) })).status, 400);
  assert.equal((await w.post('adminB', { action: 'acceptPrice', orderNo: w.orderNo, offerId: w.offerId() })).status, 404, 'another company');
  const q = await w.post('admin', { action: 'questionPrice', orderNo: w.orderNo, offerId: w.offerId(), reason: 'Shipping looks high' });
  assert.equal(q.status, 200, JSON.stringify(await jsonOf(q)));
  v = await w.view();
  assert.deepEqual([v.quote.state, v.quote.stateLabel, v.quote.question.reason], ['questioned', 'Pending Cyndi', 'Shipping looks high']);
  assert.equal(v.totals.total, estimate, 'back to the estimate while Cyndi looks at it');
  // Cyndi revises and resends; the first offer stays (questioned), the new one is version 2
  const s2 = await jsonOf(await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 8 }));
  assert.equal(s2.version, 3);
  const offers = (await jsonOf(await w.admin({ action: 'orderOffers', orderNo: w.orderNo }))).offers;
  assert.deepEqual(offers.map((o) => [o.version, o.status]), [[3, 'offered'], [2, 'questioned']]);
  assert.equal(offers[1].reason, 'Shipping looks high');
  // accept: the offer is copied into the order in the same batch
  const old = w.sqlite.prepare("SELECT id FROM order_price_offers WHERE order_no = ? AND version = 2").get(w.orderNo).id;
  assert.equal((await w.post('admin', { action: 'acceptPrice', orderNo: w.orderNo, offerId: old })).status, 409, 'an earlier offer cannot be accepted');
  const ok = await w.post('admin', { action: 'acceptPrice', orderNo: w.orderNo, offerId: w.offerId() });
  assert.equal(ok.status, 200, JSON.stringify(await jsonOf(ok)));
  const row = w.order();
  assert.deepEqual([row.price_state, row.total, row.shipping_charge], ['accepted', estimate + 60 + 8, 8]);
  v = await w.view();
  assert.equal(v.quote.state, 'accepted'); assert.equal(v.quote.acceptedBy, 'admin-a'); assert.ok(v.quote.acceptedAt);
  assert.equal(v.totals.total, estimate + 68); assert.equal(v.totals.shipping, 8); assert.equal(v.totals.setupFees, 50);
  // after acceptance: no more edits, no resend, no second accept
  assert.equal((await w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: [{ index: 0, setupFee: 1 }] })).status, 409);
  assert.equal((await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 1 })).status, 409);
  assert.equal((await w.post('admin', { action: 'acceptPrice', orderNo: w.orderNo, offerId: w.sqlite.prepare("SELECT id FROM order_price_offers WHERE version = 3").get().id })).status, 409);
  // audit rows: send x2, question, accept; no address and no reason text in them
  const audit = rows(w.sqlite, "SELECT action, actor_kind, after_json FROM audit_log WHERE entity = 'order' AND action LIKE 'order.price%' ORDER BY id").map((r) => r.action);
  assert.deepEqual(audit, ['order.price_offer', 'order.price_question', 'order.price_offer', 'order.price_accept']);
  assert.ok(!JSON.stringify(rows(w.sqlite, "SELECT * FROM audit_log WHERE action LIKE 'order.price%'")).includes('Shipping looks high'));
  assert.equal(count(w.sqlite, 'order_price_offers', 'order_no = ?', w.orderNo), 2);
});

test('an offered price makes the project and the Purchase order step "Action needed" for the client admin, "Pending Cyndi" for a designer', async () => {
  const w = await world();
  await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 0 });
  const as = async (role) => (await listClientProjects(w.db, { clientId: CLIENT_A, caps: capsForRole(role), companyName: 'A' })).projects.find((x) => x.projectNo === w.projectNo);
  const admin = await as('client_admin');
  assert.deepEqual([admin.waitingOn, admin.badge.text, admin.nextAction.label, admin.nextAction.canAct], ['you', 'Action needed', 'Accept final price', true]);
  assert.equal(admin.steps.find((s) => s.key === 'order').state, 'current');
  const list = await listClientProjects(w.db, { clientId: CLIENT_A, caps: capsForRole('client_admin'), companyName: 'A' });
  assert.ok(list.tasks.some((t) => t.projectNo === w.projectNo && t.label === 'Accept final price'), 'an attention task on the dashboard');
  const designer = await as('client_designer');
  assert.equal(designer.nextAction.canAct, false);
  assert.equal((await listClientProjects(w.db, { clientId: CLIENT_A, caps: capsForRole('client_designer'), companyName: 'A' })).tasks.length, 0);
});

test('two accepts at the same moment: one wins; an older fixed order cannot be offered; the admin status change warns before acceptance but never blocks', async () => {
  const w = await world();
  await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 5 });
  const id = w.offerId();
  const actor = { kind: 'client_user', id: '6' };
  const results = await Promise.allSettled([acceptPrice(w.db, { orderNo: w.orderNo, offerId: id, clientId: CLIENT_A, actor }), acceptPrice(w.db, { orderNo: w.orderNo, offerId: id, clientId: CLIENT_A, actor })]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'order.price_accept'"), 1);
  // an order placed before this flow keeps its price as it is
  w.sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, project_no, client_id)
    VALUES ('ORD-26-050-01', 6, 'N', 'n@example.com', '[{"name":"Cap","quantity":2,"unitPrice":5,"lineTotal":10}]', 2, 10, 'confirmed', 't', 't', ?, 7)`).run(w.projectNo);
  await assert.rejects(sendFinalPrice(w.db, { orderNo: 'ORD-26-050-01', shippingCharge: 1 }), (e) => e.code === 'PRICE_FIXED');
  const fixed = (await getProjectOrders(w.db, { clientId: CLIENT_A, caps: capsForRole('client_admin'), projectNo: w.projectNo })).orders.find((o) => o.orderNo === 'ORD-26-050-01');
  assert.deepEqual([fixed.quote.state, fixed.quote.estimate, fixed.totals.total], ['fixed', false, 10]);
  // the admin order list carries the price state; moving an estimate to processing is allowed (the page warns)
  const y = await world();
  const list = await jsonOf(await y.call(adminProjects.onRequestGet, '/api/admin/projects', { cookie: y.cookies.cyndi }));
  assert.equal(list.projects.find((p) => p.id === y.projectNo).orders[0].priceState, 'estimate');
  const res = await y.call(adminOrders.onRequestPost, '/api/admin/orders', { cookie: y.cookies.cyndi, method: 'POST', body: { orderNo: y.orderNo, status: 'processing', expectedStatus: 'confirmed' } });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  assert.equal((await jsonOf(res)).priceState, 'estimate');
});

test('totals: Products = sum of quantity x unit price only; Fees = setup + print x pieces + additional; a line total is all-in', () => {
  const items = [
    { quantity: 300, unitPrice: 14.5, setupFee: 0, printFee: 0.5, additionalFee: 0, lineTotal: 4500 },
    { quantity: 120, unitPrice: 36, setupFee: 60, printFee: 1.25, additionalFee: 25, lineTotal: 4555 },
    { quantity: 400, unitPrice: 6.9, setupFee: 0, printFee: 0, additionalFee: 40, lineTotal: 2800 },
  ];
  const b = breakdownOf(JSON.stringify(items));
  assert.deepEqual({ goods: b.goods, fees: b.fees }, { goods: 11430, fees: 425 });
  assert.equal(b.goods + b.fees, items.reduce((n, l) => n + l.lineTotal, 0), 'goods + fees = the sum of the all-in line totals, nothing counted twice');
});
// ---- QA items O02 to O05 ----
const status = (w, to, from = 'confirmed') => w.call(adminOrders.onRequestPost, '/api/admin/orders', { cookie: w.cookies.cyndi, method: 'POST', body: { orderNo: w.orderNo, status: to, expectedStatus: from } });
const version = (w) => w.sqlite.prepare('SELECT price_version FROM orders WHERE order_no = ?').get(w.orderNo).price_version;
test('O02: a fee save moves the price version; Send final price from a page that loaded the old version is refused with 409 STALE_VERSION and no offer is made', async () => {
  const w = await world();
  assert.equal(version(w), 0);
  const saved = await w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: [{ index: 0, setupFee: 60, printFee: 0 }], expectedVersion: 0 });
  assert.equal(saved.status, 200, JSON.stringify(await jsonOf(saved)));
  assert.equal((await jsonOf(saved)).version, 1, 'the answer carries the new version');
  assert.equal(version(w), 1);
  const stale = await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 0, expectedVersion: 0 });
  assert.equal(stale.status, 409); assert.equal((await jsonOf(stale)).code, 'STALE_VERSION');
  assert.equal(count(w.sqlite, 'order_price_offers', 'order_no = ?', w.orderNo), 0);
  const ok = await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 0, expectedVersion: 1 });
  assert.equal(ok.status, 200); assert.equal((await jsonOf(ok)).total, estimate + 60);
  // a second save from a page that still shows version 1 is refused too
  assert.equal((await w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: [{ index: 0, setupFee: 1 }], expectedVersion: 1 })).status, 409);
});
test('O02: a fee save on a questioned order moves the version; on an order with an open offer the version stays so the client can still accept that offer', async () => {
  const w = await world();
  await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 5 });
  const v1 = version(w);
  assert.equal((await w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: [{ index: 0, setupFee: 9 }], expectedVersion: v1 })).status, 200);
  assert.equal(version(w), v1, 'working-copy edit while an offer is open: the offer stays valid');
  assert.equal((await w.post('admin', { action: 'acceptPrice', orderNo: w.orderNo, offerId: w.offerId() })).status, 200, 'the open offer can still be accepted');
  const x = await world();
  await x.admin({ action: 'sendFinalPrice', orderNo: x.orderNo, shippingCharge: 5 });
  await x.post('admin', { action: 'questionPrice', orderNo: x.orderNo, offerId: x.offerId(), reason: 'too high' });
  const before = version(x);
  assert.equal((await x.admin({ action: 'updateOrderPricing', orderNo: x.orderNo, lines: [{ index: 0, setupFee: 9 }], expectedVersion: before })).status, 200);
  assert.equal(version(x), before + 1);
});
test('O03: 100 x 7, setup 30, print 0.015, shipping 12: the preview arithmetic, the offer and the order total are the same 743.50, line by line', async () => {
  const items = JSON.stringify([{ productId: 'p1', colorId: 'blk', name: 'Hoodie', sku: 'HD-01', size: 'S', quantity: 100, color: 'Black', unitPrice: 7, lineTotal: 700 }]);
  const w = await world();
  w.sqlite.prepare('UPDATE orders SET items_json = ?, total = 700 WHERE order_no = ?').run(items, w.orderNo);
  const b = breakdownOf(items);
  assert.deepEqual([b.goods, b.fees], [700, 0]);
  const saved = await jsonOf(await w.admin({ action: 'updateOrderPricing', orderNo: w.orderNo, lines: [{ index: 0, setupFee: 30, printFee: 0.015 }] }));
  assert.equal(saved.total + 12, 743.5, 'line total (goods + rounded fees) plus shipping');
  const stored = JSON.parse(w.order().items_json)[0];
  assert.deepEqual([stored.setupFee, stored.printFee, stored.lineTotal], [30, 0.015, 731.5], 'the print fee keeps three decimals; the line is rounded once');
  const after = breakdownOf(w.order().items_json);
  assert.deepEqual([after.goods, after.fees], [700, 31.5]);
  const sent = await jsonOf(await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 12 }));
  assert.equal(sent.total, 743.5);
  await w.post('admin', { action: 'acceptPrice', orderNo: w.orderNo, offerId: w.offerId() });
  assert.equal(w.order().total, 743.5);
  const v = await w.view();
  assert.equal(v.totals.total, 743.5);
  assert.equal(v.lines[0].printFee, 0.015, 'the client sees the fee that was charged');
  // rounding is per line: two lines of 0.005 fees each are 0.01 + 0.01, not 0.01 for the pair
  const two = breakdownOf(JSON.stringify([{ quantity: 1, unitPrice: 1, printFee: 0.005 }, { quantity: 1, unitPrice: 1, printFee: 0.005 }]));
  assert.equal(two.fees, 0.02);
});
test('O04: accept and question of a cancelled order answer 409 ORDER_CANCELLED and change nothing; cancelling closes the open offer so the client page shows no buttons', async () => {
  const w = await world();
  await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 5 });
  const id = w.offerId();
  assert.equal((await status(w, 'cancelled')).status, 200);
  assert.equal(w.offerId(), undefined, 'no offer is open any more');
  assert.equal(w.sqlite.prepare('SELECT status FROM order_price_offers WHERE id = ?').get(id).status, 'superseded');
  const v = await w.view();
  assert.equal(v.status, 'cancelled'); assert.equal(v.quote.offerId, undefined); assert.equal(v.quote.offer, undefined, 'nothing to accept');
  for (const action of ['acceptPrice', 'questionPrice']) {
    const res = await w.post('admin', { action, orderNo: w.orderNo, offerId: id, reason: 'x' });
    assert.equal(res.status, 409, action); assert.equal((await jsonOf(res)).code, 'ORDER_CANCELLED', action);
  }
  assert.equal(count(w.sqlite, 'audit_log', "action IN ('order.price_accept','order.price_question')"), 0);
  assert.notEqual(w.order().price_state, 'accepted');
  // an old page: the offer was still open when the order was cancelled in between (the guard in the batch)
  const x = await world();
  await x.admin({ action: 'sendFinalPrice', orderNo: x.orderNo, shippingCharge: 5 });
  const xid = x.offerId();
  x.sqlite.prepare("UPDATE orders SET status = 'cancelled' WHERE order_no = ?").run(x.orderNo);
  assert.equal((await x.post('admin', { action: 'acceptPrice', orderNo: x.orderNo, offerId: xid })).status, 409);
  assert.equal(x.order().price_state, 'offered');
  // scoping is unchanged: another company still gets 404, and a member without the right still 403
  assert.equal((await x.post('adminB', { action: 'acceptPrice', orderNo: x.orderNo, offerId: xid })).status, 404);
  assert.equal((await x.post('viewer', { action: 'acceptPrice', orderNo: x.orderNo, offerId: xid })).status, 403);
});
test('O05: Mark project as completed is refused with 409 PRICE_PENDING while a final price waits (offered or questioned), from the client and from Cyndi; it works once the price is settled or the order is cancelled', async () => {
  const w = await world();
  const complete = () => w.post('admin', { action: 'completeProject' });
  const phase = () => w.sqlite.prepare('SELECT phase FROM client_projects WHERE project_no = ?').get(w.projectNo).phase;
  await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 5 });
  let res = await complete();
  assert.equal(res.status, 409); const body = await jsonOf(res); assert.equal(body.code, 'PRICE_PENDING'); assert.match(body.error, /final price/i);
  assert.equal((await w.admin({ action: 'completeProject', projectNo: w.projectNo })).status, 409);
  assert.equal(phase(), 'ORDER_CONFIRMED');
  await w.post('admin', { action: 'questionPrice', orderNo: w.orderNo, offerId: w.offerId(), reason: 'too high' });
  assert.equal((await complete()).status, 409, 'questioned is pending too');
  await w.admin({ action: 'sendFinalPrice', orderNo: w.orderNo, shippingCharge: 4 });
  await w.post('admin', { action: 'acceptPrice', orderNo: w.orderNo, offerId: w.offerId() });
  assert.equal((await complete()).status, 200);
  assert.equal(phase(), 'COMPLETED');
  // a cancelled order with an offer does not hold the project back
  const x = await world();
  await x.admin({ action: 'sendFinalPrice', orderNo: x.orderNo, shippingCharge: 5 });
  const second = await jsonOf(await x.post('admin', { action: 'confirmOrder', items: [{ productId: 'p3', qty: 2 }] }));
  await x.call(adminOrders.onRequestPost, '/api/admin/orders', { cookie: x.cookies.cyndi, method: 'POST', body: { orderNo: x.orderNo, status: 'cancelled', expectedStatus: 'confirmed' } });
  assert.ok(second.orderNo);
  assert.equal((await x.post('admin', { action: 'completeProject' })).status, 200);
});
