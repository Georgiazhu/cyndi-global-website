// Phase D: the staff Purchase order step (admin-orders-panel.js) on project.html. The real script runs in node:vm against the tiny DOM of
// tests/helpers/tabs-dom-stub.mjs with a scripted fetch. Pure helpers are tested without a DOM.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-orders-panel.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { allNodes, boot, buttonsWithText, click, fire, flush, src } from './helpers/tabs-dom-stub.mjs';

const NO = 'PRJ-26-014';
const J = (json, status = 200) => ({ status, json });
const EVIL = '<img src=x onerror=alert(1)>';
const line = (i, over = {}) => ({ index: i, productId: 'p' + i, name: 'Hoodie ' + i, sku: 'HD-0' + i, color: 'Black', size: 'S', qty: 10, decoration: '', unitPrice: 38, setupFee: 0, printFee: 0, additionalFee: 0, lineTotal: 380, ...over });
const stageOf = (key, label, tone, note) => ({ key, label, tone, ...(note ? { note } : {}) });
const PW = 'The client has not accepted the final price yet.';
function order(over = {}) {
  const o = {
    orderNo: 'ORD-26-014-01', status: 'confirmed', statusText: 'Placed', stage: stageOf('pricing_pending', 'Pricing pending', 'cyndi'), priceState: 'estimate', priceLabel: 'Estimate: set the fees and send the final price',
    priceVersion: 0, needsCyndi: true, priceAccepted: false, canEditFees: true, canSendPrice: true, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    placedBy: { by: 'client', name: 'Dana' }, pieces: 20, lines: [line(0), line(1, { qty: 10, unitPrice: 20, lineTotal: 200 })], totals: { goods: 580, fees: 0, shipping: 0, total: 580 }, shippingCharge: 0, offers: [],
    allowedNext: [{ value: 'processing', label: 'Processing', warning: PW }, { value: 'cancelled', label: 'Cancelled', warning: '' }], shipment: { count: 0, withTracking: 0 }, shipTo: null,
    ...over,
  };
  return o;
}
const payload = (orders, over = {}) => ({ project: { projectNo: NO, title: 'Autumn kit', phase: 'ORDER_CONFIRMED', status: 'active' }, client: { id: 7, name: 'Acme' }, gate: { ready: true }, canCreate: true, canComplete: false, orders, ...over });
const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();

async function open({ data = payload([order()]), opts = {}, post, shipments, receipts } = {}) {
  const state = { data, status: 200 };
  const routes = (url, method, body) => {
    if (url === `/api/admin/projects/${NO}/orders` && method === 'GET') return state.status === 200 ? J(state.data) : J({ error: 'x' }, state.status);
    if (method === 'POST' && post) return post(url, body, state);
    if (method === 'POST') return J({ ok: true });
    return undefined;
  };
  const b = boot({ page: 'admin', files: ['portal/dashboard/tabs-common.js'], routes, globals: { AdminAuth: { requireLogin() { b.relogin = (b.relogin || 0) + 1; }, user: () => ({ username: 'ops' }) } } });
  b.mounts = [];
  b.sandbox.CyndiAdminShipments = shipments === false ? undefined : { mount: (host, o) => { b.mounts.push(o); host.appendChild(b.doc.createTextNode('SHIPMENTS ' + o.orderNo)); return { reload() {} }; } };
  b.rmounts = [];
  if (receipts) b.sandbox.CyndiAdminReceipts = { tag: (r) => (r && r.state !== 'none' ? b.doc.createTextNode('TAG ' + r.state) : null), mount: (host, o) => { b.rmounts.push(o); host.appendChild(b.doc.createTextNode('RECEIPTS ' + o.orderNo)); return { reload() {} }; } };
  vm.runInContext(src('admin/admin-orders-panel.js'), b.sandbox, { filename: 'admin-orders-panel.js' });
  b.O = b.sandbox.CyndiAdminOrders;
  b.state = state; b.headerRefreshes = 0; b.selected = [];
  b.panel = b.doc.createElement('section'); b.doc.body.appendChild(b.panel);
  b.ctl = b.O.render(b.panel, { project: { projectNo: NO, title: 'Autumn kit', phase: 'ORDER_CONFIRMED' }, client: { id: 7, name: 'Acme' } }, {
    refreshHeader: () => { b.headerRefreshes += 1; }, onSelect: (no) => b.selected.push(no), onComplete: () => { b.completed = (b.completed || 0) + 1; }, ...opts,
  });
  await flush();
  b.work = () => b.panel.querySelector('.as-ow-work');
  b.item = (no) => b.panel.querySelector(`.as-ow-item[data-order="${no}"]`);
  b.writes = () => b.calls.filter((c) => c.method !== 'GET');
  b.modal = () => b.doc.body.querySelector('.tb-overlay');
  b.confirm = async (re) => { click(buttonsWithText(b.modal(), re)[0]); await flush(); };
  b.input = (label) => allNodes(b.panel).find((n) => n.tag === 'input' && n.getAttribute('aria-label') === label);
  b.type = (label, v) => { const i = b.input(label); i.value = v; fire(i, 'input'); return i; };
  b.live = () => text(b.panel.querySelector('.tb-live'));
  return b;
}

test('pure helpers: nextAction, staffTone, summarise, pipeline, money, errorText', () => {
  const b = boot({ page: 'admin', files: ['portal/dashboard/tabs-common.js'] });
  vm.runInContext(src('admin/admin-orders-panel.js'), b.sandbox);
  const O = b.sandbox.CyndiAdminOrders;
  const na = (o) => { const r = O.nextAction(order(o)); return [r.text, r.tone]; };
  assert.deepEqual(na({}), ['Set the fees and send the final price', 'action']);
  assert.deepEqual(na({ priceState: 'questioned' }), ['The client questioned the price: revise and resend', 'action']);
  assert.deepEqual(na({ priceState: 'offered' }), ['Waiting for the client to accept the price', 'wait']);
  assert.deepEqual(na({ priceState: 'accepted', status: 'processing' }), ['Add the shipment and tracking', 'action']);
  assert.deepEqual(na({ priceState: 'accepted', status: 'processing', shipment: { count: 1, withTracking: 0 } }), ['', '']);
  assert.deepEqual(na({ priceState: 'accepted', status: 'shipped', shipment: { count: 1, withTracking: 0 } }), ['Add the tracking number', 'action']);
  assert.deepEqual(na({ priceState: 'accepted', status: 'in_transit', shipment: { count: 1, withTracking: 1 } }), ['', '']);
  assert.deepEqual(na({ status: 'cancelled' }), ['', '']);
  const tone = (o) => O.staffTone(order(o));
  assert.deepEqual([tone({}), tone({ priceState: 'offered', needsCyndi: false }), tone({ priceState: 'accepted', needsCyndi: false, stage: stageOf('accepted', 'Price accepted', 'ok') }),
    tone({ status: 'cancelled', stage: stageOf('cancelled', 'Cancelled', 'grey') }), tone({ priceState: 'accepted', needsCyndi: false, status: 'delivered', stage: stageOf('delivered', 'Delivered', 'ok') })], ['action', 'wait', 'done', 'closed', 'done']);
  const o = order({ lines: [line(0, { setupFee: 5, printFee: 1 }), line(1, { qty: 10, unitPrice: 20, additionalFee: 3 })] });
  assert.deepEqual({ ...O.summarise(o, null, 12) }, { goods: 580, fees: 5 + 10 + 3, shipping: 12, total: 580 + 18 + 12 });
  assert.deepEqual({ ...O.summarise(o, [{ setupFee: 0, printFee: 0 }, { setupFee: 2, printFee: -5 }], 'x') }, { goods: 580, fees: 2 + 3, shipping: 0, total: 585 }, 'negative and non-numeric values count as 0');
  assert.deepEqual(Array.from(O.pipeline(order({ status: 'shipped' })), (p) => [p.key, p.state]), [['processing', 'done'], ['shipped', 'on'], ['in_transit', 'todo'], ['delivered', 'todo']]);
  assert.deepEqual(Array.from(O.pipeline(order({ status: 'confirmed' })), (p) => p.state), ['todo', 'todo', 'todo', 'todo']);
  assert.deepEqual(Array.from(O.pipeline(order({ status: 'cancelled' }))), []);
  assert.equal(O.money(1234.5), '$1234.50'); assert.equal(O.money('x'), '$0.00');
  assert.match(O.errorText('PRICE_ACCEPTED'), /can no longer be changed/); assert.equal(O.errorText('NOPE', 'server text'), 'server text');
});

test('the list: every order with number, stage pill, pieces and total, what Cyndi has to do; the first order that needs Cyndi opens; the current item has aria-current; items are buttons', async () => {
  const data = payload([
    order({ orderNo: 'ORD-26-014-01', priceState: 'accepted', needsCyndi: false, canEditFees: false, canSendPrice: false, stage: stageOf('accepted', 'Price accepted', 'ok'), accepted: { at: '2026-12-02T10:00:00.000Z', by: 'Dana', version: 1, total: 700 }, status: 'processing', statusText: 'Processing', priceAccepted: true,
      shipment: { count: 1, withTracking: 1, carrier: 'Sea freight', trackingNo: 'TRK-9' }, allowedNext: [{ value: 'shipped', label: 'Shipped', warning: '' }] }),
    order({ orderNo: 'ORD-26-014-02', placedBy: { by: 'cyndi', name: 'Cyndi Global' } }),
    order({ orderNo: 'ORD-26-014-03', priceState: 'offered', needsCyndi: false, stage: stageOf('final_ready', 'Final price ready', 'action'), priceVersion: 1 }),
  ]);
  const b = await open({ data });
  const items = b.panel.querySelectorAll('.as-ow-item');
  assert.deepEqual(items.map((n) => n.getAttribute('data-order')), ['ORD-26-014-01', 'ORD-26-014-02', 'ORD-26-014-03']);
  assert.ok(items.every((n) => n.tag === 'button'));
  assert.equal(b.item('ORD-26-014-02').getAttribute('aria-current'), 'true', 'the first order that needs Cyndi');
  assert.equal(b.item('ORD-26-014-01').getAttribute('aria-current'), null);
  assert.match(text(b.item('ORD-26-014-01')), /Price accepted.*20 pcs.*Sea freight · TRK-9/);
  assert.match(text(b.item('ORD-26-014-02')), /Pricing pending.*\$580\.00 · by Cyndi.*Set the fees and send the final price/);
  assert.match(text(b.item('ORD-26-014-03')), /Final price ready.*Waiting for the client to accept the price/);
  assert.ok(b.item('ORD-26-014-02').querySelector('.as-pill.action'));
  assert.ok(b.item('ORD-26-014-03').querySelector('.as-pill.wait'));
  assert.ok(b.item('ORD-26-014-01').querySelector('.as-pill.done'));
  // choosing another order redraws the detail and tells the page
  click(b.item('ORD-26-014-03')); await flush();
  assert.deepEqual(b.selected, ['ORD-26-014-03']);
  assert.match(text(b.work()), /ORD-26-014-03/);
  assert.equal(b.item('ORD-26-014-03').getAttribute('aria-current'), 'true');
  assert.equal(b.writes().length, 0);
});

test('a deep link (&order=) selects that order; an unknown one falls back to the first that needs Cyndi', async () => {
  const data = payload([order({ orderNo: 'ORD-26-014-01', needsCyndi: false, priceState: 'offered' }), order({ orderNo: 'ORD-26-014-02' })]);
  let b = await open({ data, opts: { order: 'ORD-26-014-01' } });
  assert.equal(b.item('ORD-26-014-01').getAttribute('aria-current'), 'true');
  b = await open({ data, opts: { order: 'ORD-26-014-77' } });
  assert.equal(b.item('ORD-26-014-02').getAttribute('aria-current'), 'true');
});

test('detail of an estimate: lines with editable decoration, setup fee and print fee per line; typing updates the line total and the sum; Save fees sends all lines with the price version', async () => {
  const b = await open({ post: (url, body) => (body.action === 'updateOrderPricing' ? J({ ok: true, orderNo: body.orderNo, total: 640 }) : J({ ok: true })) });
  assert.match(text(b.work()), /Price: Estimate: set the fees and send the final price/);
  assert.equal(b.input('Setup fee, line 1').disabled, false);
  b.type('Setup fee, line 1', '50'); b.type('Print fee per piece, line 1', '1.5'); b.type('Setup fee, line 2', '5');
  assert.equal(text(b.work().querySelector('[data-line-total="0"]')), '$445.00', '10 x 38 + 50 + 10 x 1.5');
  assert.equal(text(b.work().querySelector('[data-line-total="1"]')), '$205.00');
  b.type('Shipping charge', '20');
  assert.equal(text(b.work().querySelector('[data-total]')), '$' + (580 + 50 + 15 + 5 + 20).toFixed(2) + '');
  const dec = allNodes(b.panel).find((n) => n.tag === 'input' && n.getAttribute('aria-label') === 'Decoration, line 1'); dec.value = 'embroidery';
  click(b.work().querySelector('[data-action="save-fees"]')); await flush();
  const w = b.writes();
  assert.equal(w.length, 1);
  assert.equal(w[0].url, '/api/admin/projects');
  assert.deepEqual(JSON.parse(JSON.stringify(w[0].body)), { action: 'updateOrderPricing', orderNo: 'ORD-26-014-01', expectedVersion: 0,
    lines: [{ index: 0, decoration: 'embroidery', setupFee: 50, printFee: 1.5 }, { index: 1, decoration: '', setupFee: 5, printFee: 0 }] });
  assert.match(b.live(), /Fees saved for ORD-26-014-01: \$640\.00/);
  assert.equal(b.headerRefreshes, 1, 'the page header follows');
});

test('Send final price: a confirm that states the sum; unsaved fees are saved first; then sendFinalPrice with the shipping charge and the version; invalid shipping is refused before any call', async () => {
  const order1 = order({ shippingCharge: 0 });
  const b = await open({ data: payload([order1]), post: (url, body) => J(body.action === 'sendFinalPrice' ? { ok: true, version: 1, total: 700 } : { ok: true, total: 650 }) });
  b.type('Shipping charge', '');
  click(b.work().querySelector('[data-action="send-price"]')); await flush();
  assert.equal(b.modal(), null, 'no dialog for a missing shipping charge');
  assert.match(b.live(), /Enter the shipping charge as a number/);
  b.type('Shipping charge', '-3'); click(b.work().querySelector('[data-action="send-price"]')); await flush();
  assert.equal(b.modal(), null);
  b.type('Shipping charge', '25'); b.type('Setup fee, line 1', '40');
  click(b.work().querySelector('[data-action="send-price"]')); await flush();
  assert.match(text(b.modal()), /Send the final price of ORD-26-014-01 to the client\? Goods \$580\.00 \+ fees \$40\.00 \+ shipping \$25\.00 = \$645\.00\. Your unsaved fee changes are saved first\./);
  assert.equal(b.writes().length, 0, 'nothing is sent before the confirm');
  await b.confirm(/^Send final price$/);
  assert.deepEqual(b.writes().map((c) => c.body.action), ['updateOrderPricing', 'sendFinalPrice']);
  assert.deepEqual(JSON.parse(JSON.stringify(b.writes()[1].body)), { action: 'sendFinalPrice', orderNo: 'ORD-26-014-01', shippingCharge: 25, expectedVersion: 0 });
  assert.equal(b.modal(), null, 'the dialog closes');
  assert.match(b.live(), /Final price v1 sent for ORD-26-014-01: \$700\.00/);
});

test('O02: unsaved fees are saved first and Send final price then carries the version the save returned, so the sequence is not stale against itself', async () => {
  const order1 = order({ shippingCharge: 0 });
  const b = await open({ data: payload([order1]), post: (url, body) => J(body.action === 'sendFinalPrice' ? { ok: true, version: 2, total: 700 } : { ok: true, total: 650, version: 1 }) });
  b.type('Shipping charge', '25'); b.type('Setup fee, line 1', '40');
  click(b.work().querySelector('[data-action="send-price"]')); await flush();
  await b.confirm(/^Send final price$/);
  const w = b.writes();
  assert.deepEqual(w.map((c) => c.body.action), ['updateOrderPricing', 'sendFinalPrice']);
  assert.equal(w[0].body.expectedVersion, 0, 'the save carries the loaded version');
  assert.equal(w[1].body.expectedVersion, 1, 'the send carries the version the save returned');
});
test('O03: the preview rounds every line the way the server does: 100 x 7, setup 30, print 0.015, shipping 12 is 743.50; the print fee input takes three decimals', async () => {
  const b = boot({ page: 'admin', files: ['portal/dashboard/tabs-common.js'] });
  vm.runInContext(src('admin/admin-orders-panel.js'), b.sandbox);
  const O = b.sandbox.CyndiAdminOrders;
  const o = order({ lines: [line(0, { qty: 100, unitPrice: 7, setupFee: 0, printFee: 0 })] });
  assert.deepEqual({ ...O.summarise(o, [{ setupFee: 30, printFee: 0.015 }], 12) }, { goods: 700, fees: 31.5, shipping: 12, total: 743.5 });
  const two = order({ lines: [line(0, { qty: 1, unitPrice: 1 }), line(1, { qty: 1, unitPrice: 1 })] });
  assert.equal(O.summarise(two, [{ setupFee: 0, printFee: 0.005 }, { setupFee: 0, printFee: 0.005 }], 0).fees, 0.02, 'each line is rounded, then added');
  const page = await open({ data: payload([order({ shippingCharge: 0 })]) });
  page.type('Print fee per piece, line 1', '0.015');
  assert.equal(page.input('Print fee per piece, line 1').getAttribute('step'), '0.001');
});
test('Revise and resend after a question: the client\'s reason and version are shown; the button says Revise and resend; a stale version reloads and says so', async () => {
  const o = order({ priceState: 'questioned', stage: stageOf('questioned', 'Price questioned', 'cyndi'), priceVersion: 1, shippingCharge: 12, question: { reason: EVIL + ' too high', at: '2026-12-02T09:00:00.000Z', by: 'Dana', version: 1 },
    offers: [{ id: 5, version: 1, status: 'questioned', goods: 580, fees: 40, shipping: 12, total: 632, offeredBy: 'ops', offeredAt: '2026-12-01T12:00:00.000Z', decidedBy: 'Dana', decidedAt: '2026-12-02T09:00:00.000Z', reason: EVIL + ' too high' }] });
  let calls = 0;
  const b = await open({ data: payload([o]), post: (url, body, st) => {
    if (body.action === 'sendFinalPrice') { calls += 1; return J({ error: 'The price changed meanwhile; reload and check it again', code: 'STALE_VERSION' }, 409); }
    return J({ ok: true });
  } });
  const q = b.work().querySelector('[data-question]');
  assert.match(text(q), /The client questioned the price \(version 1, 2026-12-02 09:00\)/);
  assert.ok(text(q).includes(EVIL + ' too high'), 'the reason is text');
  assert.equal(allNodes(b.panel).filter((n) => n.tag === 'img').length, 0, 'markup in the reason never becomes an element');
  assert.match(text(b.work().querySelector('details')), /Price history \(1\).*v1 · questioned.*= \$632\.00/);
  const send = b.work().querySelector('[data-action="send-price"]');
  assert.equal(text(send), 'Revise and resend');
  click(send); await flush();
  assert.match(text(b.modal()), /Send a revised final price of ORD-26-014-01/);
  await b.confirm(/^Resend$/);
  assert.equal(calls, 1);
  assert.match(text(b.modal()), /The order changed meanwhile|price changed meanwhile/, 'the refusal is shown inside the dialog');
  assert.equal(b.calls.filter((c) => c.method === 'GET').length >= 2, true, 'the orders were loaded again');
});

test('an accepted price: the acceptance is shown, fees and shipping are locked, no Send button; the status control has no warning', async () => {
  const o = order({ priceState: 'accepted', needsCyndi: false, priceAccepted: true, canEditFees: false, canSendPrice: false, stage: stageOf('accepted', 'Price accepted', 'ok'), priceVersion: 2,
    accepted: { at: '2026-12-03T10:00:00.000Z', by: 'Dana', version: 2, total: 702 }, allowedNext: [{ value: 'processing', label: 'Processing', warning: '' }, { value: 'cancelled', label: 'Cancelled', warning: '' }] });
  const b = await open({ data: payload([o]) });
  assert.match(text(b.work().querySelector('[data-accepted]')), /Accepted by Dana on 2026-12-03 10:00: \$702\.00\. The price can no longer change\./);
  assert.equal(b.input('Setup fee, line 1').disabled, true);
  assert.equal(b.input('Shipping charge').disabled, true);
  assert.equal(b.work().querySelector('[data-action="save-fees"]'), null);
  assert.equal(b.work().querySelector('[data-action="send-price"]'), null);
  assert.equal(b.work().querySelector('[data-warning]'), null, 'no price warning');
  assert.match(text(b.work()), /The client accepted this price, so the fees are locked\./);
});

test('status pipeline: the steps are shown; moving a non-accepted order shows the warning, in the page and in the confirm, and still goes through; a 409 reloads', async () => {
  let reply = J({ ok: true });
  const b = await open({ post: (url, body) => (url === '/api/admin/orders' ? reply : J({ ok: true })) });
  assert.ok(b.work().querySelector('[data-warning]'), 'the not-accepted warning stays visible');
  assert.match(text(b.work().querySelector('[data-warning]')), /The client has not accepted the final price yet\. You can still move the order on/);
  const sel = b.work().querySelector('.as-ow-status select');
  sel.value = 'processing'; fire(sel, 'change');
  assert.equal(text(b.work().querySelector('[data-move-warning]')), PW);
  sel.value = 'cancelled'; fire(sel, 'change');
  assert.equal(text(b.work().querySelector('[data-move-warning]')), '');
  sel.value = 'processing'; fire(sel, 'change');
  click(b.work().querySelector('[data-action="change-status"]')); await flush();
  assert.match(text(b.modal()), /Change ORD-26-014-01 from Placed to Processing\? The client has not accepted the final price yet\. Move it on anyway\?/);
  await b.confirm(/^Change to Processing$/);
  assert.deepEqual(JSON.parse(JSON.stringify(b.writes()[0].body)), { orderNo: 'ORD-26-014-01', status: 'processing', expectedStatus: 'confirmed' });
  assert.equal(b.writes()[0].url, '/api/admin/orders');
  assert.match(b.live(), /ORD-26-014-01 is now Processing/);
  // 409: someone else changed it
  reply = J({ error: 'Order status was changed by someone else. Refresh and try again.' }, 409);
  const gets = b.calls.filter((c) => c.method === 'GET').length;
  const sel2 = b.work().querySelector('.as-ow-status select'); sel2.value = 'cancelled'; fire(sel2, 'change');
  click(b.work().querySelector('[data-action="change-status"]')); await flush();
  assert.match(text(b.modal()), /Cancelling is final/);
  await b.confirm(/^Change to Cancelled$/);
  assert.match(text(b.modal()), /changed by someone else/);
  assert.ok(b.calls.filter((c) => c.method === 'GET').length > gets, 'reloaded');
});

test('the pipeline of a shipped order marks Processing done and Shipped current; a delivered order has no status control', async () => {
  const shipped = order({ priceState: 'accepted', needsCyndi: false, priceAccepted: true, status: 'shipped', statusText: 'Shipped', stage: stageOf('shipped', 'Shipped', 'cyndi'), allowedNext: [{ value: 'in_transit', label: 'In transit', warning: '' }, { value: 'delivered', label: 'Delivered', warning: '' }] });
  let b = await open({ data: payload([shipped]) });
  assert.deepEqual(b.work().querySelectorAll('.as-ow-pipe li').map((n) => [text(n), n.className]), [['Processing', 'done'], ['Shipped', 'on'], ['In transit', 'todo'], ['Delivered', 'todo']]);
  b = await open({ data: payload([order({ status: 'delivered', statusText: 'Delivered', priceAccepted: true, priceState: 'accepted', needsCyndi: false, stage: stageOf('delivered', 'Delivered', 'ok'), allowedNext: [] })]) });
  assert.match(text(b.work()), /This is a final status and cannot be changed\./);
  assert.equal(b.work().querySelector('[data-action="change-status"]'), null);
});

test('the shipments block mounts the shared panel for the selected order; a later change updates the list and the header only', async () => {
  const b = await open({ data: payload([order({ orderNo: 'ORD-26-014-01' }), order({ orderNo: 'ORD-26-014-02', needsCyndi: false, priceState: 'offered' })]) });
  assert.deepEqual(b.mounts.map((m) => m.orderNo), ['ORD-26-014-01']);
  assert.match(text(b.work().querySelector('[data-sec="shipments"]')), /SHIPMENTS ORD-26-014-01/);
  b.mounts[0].onChange([]); // the first report is the list that was just loaded
  await flush();
  assert.equal(b.headerRefreshes, 0);
  const before = b.calls.filter((c) => c.method === 'GET').length;
  b.state.data = payload([order({ orderNo: 'ORD-26-014-01', shipment: { count: 1, withTracking: 1, carrier: 'Sea freight', trackingNo: 'TRK-1' } }), order({ orderNo: 'ORD-26-014-02', needsCyndi: false, priceState: 'offered' })]);
  b.mounts[0].onChange([{ id: 1 }]); await flush();
  assert.equal(b.calls.filter((c) => c.method === 'GET').length, before + 1);
  assert.equal(b.headerRefreshes, 1);
  assert.match(text(b.item('ORD-26-014-01')), /Sea freight · TRK-1/);
  assert.equal(b.mounts.length, 1, 'the open shipment editor is not mounted again');
  click(b.item('ORD-26-014-02')); await flush();
  assert.deepEqual(b.mounts.map((m) => m.orderNo), ['ORD-26-014-01', 'ORD-26-014-02']);
});

test('no orders yet: the empty message; Create order is enabled or greyed with the gate reason; Mark project completed only when the server says so', async () => {
  let b = await open({ data: payload([], { canCreate: false, gate: { ready: false, code: 'GATE2_NOT_MET', message: 'Every design must be approved first' } }) });
  const create = b.panel.querySelector('[data-action="create-order"]');
  assert.equal(create.disabled, true);
  assert.equal(create.getAttribute('title'), 'Every design must be approved first');
  assert.match(text(b.panel), /No purchase orders yet\./);
  assert.match(text(b.panel.querySelector('#createWhy')), /Every design must be approved first/);
  assert.equal(b.panel.querySelector('[data-action="complete"]'), null);
  b = await open({ data: payload([order()], { canComplete: true }) });
  const done = b.panel.querySelector('[data-action="complete"]');
  assert.equal(text(done), 'Mark project completed');
  click(done);
  assert.equal(b.completed, 1);
  assert.equal(b.panel.querySelector('[data-action="create-order"]').disabled, false);
});

test('Create order for client: products with a colour x size grid, tier hint, optional unit price; empty or invalid input is refused in the dialog; the request carries items and unit prices; the new order is selected', async () => {
  const products = [
    { productId: 'p1', sku: 'HD-01', name: 'Hoodie ' + EVIL, image: '/img/hd.png', colors: [{ id: 'blk', name: 'Black', hex: '#000000' }], sizes: ['S', 'M'], tiers: [{ quantity: 1, price: 38 }, { quantity: 100, price: 30 }], moq: 1, tierUnitPrice: 38, design: { label: 'B' } },
    { productId: 'p3', sku: 'TB-03', name: 'Tote', image: '', colors: [], sizes: [], tiers: [], moq: null, tierUnitPrice: null },
  ];
  const b = await open({ data: payload([]), post: (url, body) => {
    if (body.action === 'previewClientOrder') return J({ ok: true, ready: true, projectNo: NO, products });
    if (body.action === 'createOrderForClient') return J({ ok: true, orderNo: 'ORD-26-014-01', total: 460, pieces: 15 });
    return J({ ok: true });
  } });
  click(b.panel.querySelector('[data-action="create-order"]')); await flush();
  const dlg = b.modal();
  assert.match(text(dlg), /Create order for client/);
  assert.match(text(dlg), /Tier prices: 1\+ \$38\.00 · 100\+ \$30\.00 · MOQ 1/);
  assert.match(text(dlg), /No tier price set for this product: enter a unit price\./);
  assert.match(text(dlg), /Design: option B/);
  assert.equal(dlg.querySelectorAll('img').length, 1, 'only the safe product picture; markup in the name is text');
  assert.equal(dlg.querySelectorAll('input[data-q]').length, 3, 'Black x S, Black x M, and the plain Tote');
  await b.confirm(/^Create the order now$/);
  assert.match(text(b.modal()), /Enter a quantity for at least one product\./);
  const q = (label, v) => { const i = allNodes(dlg).find((n) => n.tag === 'input' && n.getAttribute('aria-label') === label); i.value = v; return i; };
  q('Hoodie ' + EVIL + ' Black S quantity', '1.5');
  await b.confirm(/^Create the order now$/);
  assert.match(text(b.modal()), /Enter a whole number of pieces\./);
  q('Hoodie ' + EVIL + ' Black S quantity', '10'); q('Tote quantity', '5');
  await b.confirm(/^Create the order now$/);
  assert.match(text(b.modal()), /Enter a unit price for Tote\./);
  q('Unit price for Tote', '9');
  q('Unit price for Hoodie ' + EVIL, '40');
  b.state.data = payload([order({ orderNo: 'ORD-26-014-01', placedBy: { by: 'cyndi', name: 'Cyndi Global' } })]);
  await b.confirm(/^Create the order now$/);
  const create = b.writes().filter((c) => c.body.action === 'createOrderForClient');
  assert.equal(create.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(create[0].body)), { action: 'createOrderForClient', projectNo: NO,
    items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 10 }, { productId: 'p3', colorId: '', size: '', qty: 5 }], unitPrices: [{ productId: 'p1', unitPrice: 40 }, { productId: 'p3', unitPrice: 9 }] });
  assert.equal(b.modal(), null);
  assert.deepEqual(b.selected, ['ORD-26-014-01']);
  assert.match(b.live(), /Order ORD-26-014-01 created for the client: estimate \$460\.00/);
  assert.match(text(b.work()), /Created by Cyndi on behalf of the client/);
  assert.equal(b.headerRefreshes, 1);
});

test('a refused create (gate) says why in the page; a server error text is shown in the dialog', async () => {
  const b = await open({ data: payload([]), post: (url, body) => {
    if (body.action === 'previewClientOrder') return J({ ok: true, ready: false, code: 'GATE2_NOT_MET', message: 'Two designs are not approved yet' });
    return J({ ok: true });
  } });
  click(b.panel.querySelector('[data-action="create-order"]')); await flush();
  assert.equal(b.modal(), null);
  assert.match(b.live(), /Two designs are not approved yet/);
});

test('failures: a failed first load shows Try again and loads again; 401 asks for a sign-in; a refresh failure keeps the last good orders', async () => {
  const b = await open({ data: payload([order()]) });
  b.state.status = 500;
  await b.ctl.reload();
  assert.ok(b.panel.querySelector('.as-ow'), 'the last good data stays');
  assert.match(b.live(), /Could not refresh the orders/);
  const d = await open({ data: null });
  assert.match(text(d.panel), /Could not load the purchase orders\./);
  d.state.data = payload([order()]);
  click(buttonsWithText(d.panel, /^Try again$/)[0]); await flush();
  assert.ok(d.panel.querySelector('.as-ow'), 'loaded after Try again');
  const e = await open({ data: payload([order()]) });
  e.state.status = 401; await e.ctl.reload();
  assert.equal(e.relogin, 1);
});

test('values from the server stay text; the script has no innerHTML; every write goes to an existing admin route', () => {
  const code = readFileSync(new URL('../product-showcase/public/admin/admin-orders-panel.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(code));
  const urls = [...code.matchAll(/'(\/api\/admin\/[^']*)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(urls)].sort(), ['/api/admin/mockup-files/', '/api/admin/orders', '/api/admin/projects', '/api/admin/projects/']);
});

test('styles: the order workspace and the shared shipments panel have their rules, and both stack at 860 px', () => {
  const css = readFileSync(new URL('../product-showcase/public/admin/admin-ui.css', import.meta.url), 'utf8');
  for (const sel of ['.as-ow{', '.as-ow-list{', '.as-ow-item.on', '.as-ow-work{', '.as-ow-table', '.as-ow-callout', '.as-ow-pipe li.on', '.as-shp .ship-card', '.as-shp .tl', '.as-shp .photos', '.as-shp .shp-msg.err']) assert.ok(css.includes(sel), sel);
  assert.match(css, /@media\(max-width:860px\)\{\.as-ow\{grid-template-columns:1fr\}/);
  assert.match(css, /@media\(max-width:860px\)\{\.as-shp \.ship-grid\{grid-template-columns:1fr\}\}/);
  const page = readFileSync(new URL('../product-showcase/public/admin/project.html', import.meta.url), 'utf8');
  assert.ok(page.indexOf('admin-shipments-panel.js') < page.indexOf('admin-orders-panel.js') && page.indexOf('admin-orders-panel.js') < page.indexOf('admin-project.js'), 'shipments panel, then orders panel, then the page script');
});
test('item 11: the list item carries the receipt tag, the order has one Stock receipt section with the receipts panel, the deep link opens the form once, and a change refreshes the list', async () => {
  const shipped = order({ status: 'shipped', receipt: { state: 'partly', label: 'Partly received', arrived: 6, ordered: 20, remaining: 14 } });
  const plain = order({ orderNo: 'ORD-26-014-02', receipt: { state: 'none', label: '', arrived: 0, ordered: 0, remaining: 0 } });
  const b = await open({ data: payload([shipped, plain]), receipts: true, opts: { order: 'ORD-26-014-01', openReceive: true } });
  assert.match(text(b.item('ORD-26-014-01')), /TAG partly/);
  assert.ok(!/TAG/.test(text(b.item('ORD-26-014-02'))), 'no tag when there is nothing to receive');
  const sec = b.work().querySelector('[data-sec="receipts"]');
  assert.ok(sec);
  assert.match(text(sec), /Stock receipt.*RECEIPTS ORD-26-014-01/);
  assert.deepEqual(b.rmounts.map((m) => [m.orderNo, m.orderStatus, m.autoOpen]), [['ORD-26-014-01', 'shipped', true]]);
  // opening another order and coming back does not open the form again
  click(b.item('ORD-26-014-02')); await flush(); click(b.item('ORD-26-014-01')); await flush();
  assert.deepEqual(b.rmounts.map((m) => m.autoOpen), [true, false, false]);
  // a receipt reloads the order list (one GET), the open section stays
  const before = b.calls.filter((c) => c.method === 'GET').length;
  b.rmounts[2].onChange({ receiptState: 'received' }); await flush();
  assert.equal(b.calls.filter((c) => c.method === 'GET').length, before + 1);
  assert.equal(b.headerRefreshes >= 1, true);
  // without the receipts script the page still works
  const c = await open({ data: payload([shipped]) });
  assert.ok(c.item('ORD-26-014-01'));
  assert.equal(c.work().querySelector('[data-sec="receipts"]'), null);
  const code = readFileSync(new URL('../product-showcase/public/admin/admin-orders-panel.js', import.meta.url), 'utf8');
  assert.equal((code.match(/CyndiAdminReceipts/g) || []).length, 4, 'the inventory additions in this file stay small: one line each in the list, the section and its mount');
});
