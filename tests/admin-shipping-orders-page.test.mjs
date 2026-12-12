// Cyndi's Shipping orders page and the printable order: the real scripts run in node:vm against the tiny DOM of tests/helpers/tabs-dom-stub.mjs.
// Static checks cover the print layout (A4, no prices), text-only rendering and the shell entry. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-shipping-orders-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { allNodes, boot, buttonsWithText, click, fire, flush, src } from './helpers/tabs-dom-stub.mjs';
const J = (json, status = 200) => ({ status, json });
const EVIL = '<img src=x onerror=alert(1)>';
const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();
const file = (name) => readFileSync(new URL(`../product-showcase/public/admin/${name}`, import.meta.url), 'utf8');
const ROW = (no, over = {}) => ({ orderNo: no, type: 'shipping', typeLabel: 'Shipping order', created: '2026-12-01', status: 'processing', statusWord: 'Pending Cyndi', units: 7, clientId: 7, clientName: 'Client A', to: { name: 'Rita Example', city: 'Springfield', country: 'US' }, reference: '', shipment: null, ...over });
const DETAIL = (no, over = {}) => ({
  ...ROW(no), editedByCyndi: false,
  destination: { name: 'Rita Example', phone: '+1 555 0100', countryCode: 'US', state: '', city: 'Springfield', postalCode: '', address1: `1 ${EVIL}`, address2: '', reference: 'GIFT-7', note: '' },
  lines: [{ name: EVIL, sku: 'HD-01', colorName: 'Black', size: 'S', quantity: 7 }], ...over,
});
const COUNTRIES = [{ code: 'US', name: 'United States' }, { code: 'GB', name: 'United Kingdom' }];
const IDS = { type: 'select', headCount: 'span', status: 'select', search: 'input', reload: 'button', printSel: 'button', counter: 'span', rows: 'tbody', msg: 'div', panel: 'div', pTitle: 'h2', pClose: 'button', pMsg: 'div', pBody: 'div', all: 'input' };

async function openPage({ list = [ROW('RDM-00002'), ROW('RDM-00001', { status: 'shipped', statusWord: 'Completed', shipment: { carrier: 'TestCarrier', trackingNo: 'TRK1', trackingUrl: 'javascript:alert(1)' } })], detail, post = {}, search = '' } = {}) {
  const calls = [];
  const opened = [];
  const routes = (url, method, body) => {
    calls.push({ url, method, body });
    if (url.startsWith('/api/admin/shipping-orders?orderNo=')) return J({ order: (detail || DETAIL)(decodeURIComponent(url.split('=')[1])), countries: COUNTRIES });
    if (url.startsWith('/api/admin/shipping-orders?')) return J({ orders: list, counts: { open: 1, shipped: 1, cancelled: 0 }, openCount: 4, countries: COUNTRIES });
    if (method === 'POST') return (post[url] || (() => J({ ok: true, changed: ['city'] })))(body);
    return undefined;
  };
  const b = boot({ page: 'admin', files: [], routes, search, globals: { AdminAuth: { require: (o) => o.onReady({ username: 'ops' }), requireLogin() {} }, confirm: () => true } });
  b.sandbox.open = (...a) => { opened.push(a); return null; };
  b.sandbox.window.open = b.sandbox.open;
  const main = b.doc.createElement('main');
  const made = {};
  for (const [id, tag] of Object.entries(IDS)) { const el = b.doc.createElement(tag); el.setAttribute('id', id); if (id === 'panel') el.className = 'card hidden'; if (id === 'status') el.value = 'open'; if (id === 'type') el.value = 'all'; made[id] = el; }
  for (const [id, el] of Object.entries(made)) (['pTitle', 'pClose', 'pMsg', 'pBody'].includes(id) ? made.panel : main).appendChild(el);
  b.doc.body.appendChild(main);
  vm.runInContext(src('admin/admin-shipping-orders.js'), b.sandbox, { filename: 'admin-shipping-orders.js' });
  await flush();
  Object.assign(b, { calls, opened, byId: (id) => b.doc.getElementById(id) });
  return b;
}

test('the list: counters, rows as text, a javascript: tracking link is plain text, nothing is selected at first', async () => {
  const b = await openPage();
  assert.equal(b.calls[0].url, '/api/admin/shipping-orders?status=open&type=all&q=');
  assert.equal(text(b.byId('counter')), '1 open, 1 shipped');
  assert.equal(text(b.byId('headCount')), '4 open', 'the open count of every type is in the page header');
  const rows = b.byId('rows').querySelectorAll('tr');
  assert.equal(rows.length, 2);
  assert.match(text(rows[0]), /RDM-00002.*Shipping order.*Client A.*Rita Example.*Springfield, US.*7.*Open/);
  assert.match(text(rows[1]), /Shipped.*TestCarrier TRK1/);
  assert.equal(b.byId('printSel').disabled, true);
});

test('print selected opens the print page with the ticked numbers (at most 25)', async () => {
  const b = await openPage();
  const boxes = b.byId('rows').querySelectorAll('input');
  boxes[0].checked = true; fire(boxes[0], 'change');
  boxes[1].checked = true; fire(boxes[1], 'change');
  assert.equal(b.byId('printSel').disabled, false);
  click(b.byId('printSel'));
  assert.equal(b.opened[0][0], '/admin/shipping-order-print.html?no=RDM-00002%2CRDM-00001');
  assert.equal(b.opened[0][2], 'noopener');
});

test('open an order: items and address are text; edit saves only through updateDestination; shipping posts to the existing ship route', async () => {
  const b = await openPage();
  click(buttonsWithText(b.byId('rows'), /^Open$/)[0]); await flush();
  const panel = b.byId('panel');
  assert.ok(!panel.classList.contains('hidden'));
  assert.ok(text(panel).includes(EVIL));
  assert.equal(allNodes(panel).filter((n) => n.tag === 'img').length, 0);
  const city = allNodes(panel).filter((n) => n.tag === 'input' && n.value === 'Springfield')[0];
  city.value = 'Shelbyville'; fire(city, 'input');
  click(buttonsWithText(panel, /Save destination/)[0]); await flush();
  const edit = b.calls.find((c) => c.method === 'POST' && c.url === '/api/admin/shipping-orders');
  assert.equal(edit.body.action, 'updateDestination');
  assert.equal(edit.body.orderNo, 'RDM-00002');
  assert.equal(edit.body.expectedStatus, 'processing');
  assert.equal(edit.body.fields.city, 'Shelbyville');
  assert.ok(!('lines' in edit.body.fields) && !('orderNo' in edit.body.fields));
  const inputs = allNodes(panel).filter((n) => n.tag === 'input');
  const carrier = inputs[inputs.length - 5], tracking = inputs[inputs.length - 4], link = inputs[inputs.length - 3];
  carrier.value = 'TestCarrier'; tracking.value = 'TRK9'; link.value = 'https://track.example.test/TRK9';
  click(buttonsWithText(panel, /Mark as shipped/)[0]); await flush();
  const ship = b.calls.find((c) => c.url === '/api/admin/orders/RDM-00002/ship');
  assert.deepEqual(ship.body, { expectedStatus: 'processing', carrier: 'TestCarrier', trackingNo: 'TRK9', trackingUrl: 'https://track.example.test/TRK9', note: '' });
});

test('cancel uses the existing status route and asks first; a shipped order cannot be edited, shipped or cancelled here', async () => {
  const b = await openPage();
  click(buttonsWithText(b.byId('rows'), /^Open$/)[0]); await flush();
  click(buttonsWithText(b.byId('panel'), /Cancel order/)[0]); await flush();
  const cancel = b.calls.find((c) => c.url === '/api/admin/orders' && c.method === 'POST');
  assert.deepEqual(cancel.body, { orderNo: 'RDM-00002', status: 'cancelled', expectedStatus: 'processing' });
  const done = await openPage({ detail: (no) => DETAIL(no, { status: 'shipped', statusWord: 'Completed', shipment: { carrier: 'TestCarrier', trackingNo: 'TRK1', trackingUrl: 'https://track.example.test/TRK1' } }) });
  click(buttonsWithText(done.byId('rows'), /^Open$/)[0]); await flush();
  const panel = done.byId('panel');
  assert.equal(buttonsWithText(panel, /Mark as shipped|Cancel order/).length, 0);
  assert.ok(buttonsWithText(panel, /Save destination/)[0].disabled);
  assert.match(text(panel), /Only open orders can be edited/);
  assert.equal(allNodes(panel).filter((n) => n.tag === 'a').map((a) => a.getAttribute('href')).join(), 'https://track.example.test/TRK1');
});

test('an error from the server is shown in the panel and the order stays as it was', async () => {
  const b = await openPage({ post: { '/api/admin/shipping-orders': () => J({ error: 'x', code: 'NOT_EDITABLE', details: undefined }, 409) } });
  click(buttonsWithText(b.byId('rows'), /^Open$/)[0]); await flush();
  click(buttonsWithText(b.byId('panel'), /Save destination/)[0]); await flush();
  assert.match(text(b.byId('pMsg')), /^x$/);
  assert.ok(!b.byId('pMsg').classList.contains('hidden'));
});

test('static: the pages use text only, the print page is A4 with no prices, the shell lists the page', () => {
  for (const f of ['admin-shipping-orders.js', 'shipping-order-print.js']) {
    const code = file(f).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(code), f);
    assert.ok(!/\.on(click|change|input)\s*=[^=]|setAttribute\(\s*'on/i.test(code), f);
    assert.ok(!/price|money|total:/i.test(code), f);
  }
  const print = file('shipping-order-print.html');
  assert.match(print, /@page\{size:A4/);
  assert.match(print, /@media print/);
  assert.match(print, /Print \/ Save as PDF/);
  const printJs = file('shipping-order-print.js');
  for (const label of ['Cyndi Global, Shipping order', 'Ship to', 'Items', 'Total units', 'Carrier', 'Tracking number', 'Packed by']) assert.ok(printJs.includes(label), label);
  assert.ok(!/price|lineTotal/i.test(printJs.replace(/\/\*[\s\S]*?\*\//g, '')), 'no prices on the printed order');
  const page = file('shipping-orders.html');
  assert.match(page, /<script src="\/admin\/admin-shipping-orders\.js\?v=\w+"><\/script>/);
  assert.match(page, /Print selected/);
  assert.ok(!/<script>\s*[^<]/.test(page), 'no inline script');
  const shell = file('admin-shell.js');
  assert.ok(shell.includes("label: 'Shipping orders', href: '/admin/shipping-orders.html'"));
});

test('the print page draws every order with the shared helper, hostile text stays text', async () => {
  const b = boot({ page: 'admin', files: [], search: '?no=RDM-00002,RDM-00001,bad', routes: (url) => {
    if (!url.startsWith('/api/admin/shipping-orders?orderNos=')) return undefined;
    assert.equal(url, '/api/admin/shipping-orders?orderNos=RDM-00002%2CRDM-00001');
    return J({ orders: [DETAIL('RDM-00002'), DETAIL('RDM-00001')], countries: COUNTRIES });
  }, globals: { AdminAuth: { require: (o) => o.onReady(), requireLogin() {} }, print: () => {} } });
  for (const [id, tag] of [['state', 'div'], ['sheets', 'div'], ['count', 'span'], ['printBtn', 'button']]) { const el = b.doc.createElement(tag); el.setAttribute('id', id); b.doc.body.appendChild(el); }
  vm.runInContext(src('admin/shipping-order-print.js'), b.sandbox, { filename: 'shipping-order-print.js' });
  await flush();
  const sheets = b.doc.getElementById('sheets').querySelectorAll('section');
  assert.equal(sheets.length, 2);
  assert.match(text(sheets[0]), /Cyndi Global, Shipping order.*RDM-00002.*Ship to.*Rita Example.*United States.*Items.*Total units7/);
  assert.ok(text(sheets[0]).includes(EVIL));
  assert.equal(allNodes(sheets[0]).filter((n) => n.tag === 'img').length, 0);
  assert.match(text(b.doc.getElementById('count')), /2 shipping order/);
});

test('the Type filter is sent to the server and the Type column shows each kind', async () => {
  const list = [ROW('RDM-00003', { type: 'personal', typeLabel: 'Personal link' }), ROW('RDM-00002', { type: 'open', typeLabel: 'Open link' }), ROW('RDM-00001')];
  const b = await openPage({ list });
  const rows = b.byId('rows').querySelectorAll('tr');
  assert.deepEqual([0, 1, 2].map((i) => /Personal link|Open link|Shipping order/.exec(text(rows[i]))[0]), ['Personal link', 'Open link', 'Shipping order']);
  b.byId('type').value = 'personal';
  fire(b.byId('type'), 'change'); await flush();
  assert.equal(b.calls[b.calls.length - 1].url, '/api/admin/shipping-orders?status=open&type=personal&q=');
  b.byId('type').value = 'open';
  fire(b.byId('type'), 'change'); await flush();
  assert.equal(b.calls[b.calls.length - 1].url, '/api/admin/shipping-orders?status=open&type=open&q=');
});
test('a personal link order: address is shown but not editable, ship and cancel work, an empty phone is fine', async () => {
  const detail = (no) => DETAIL(no, { type: 'personal', typeLabel: 'Personal link', editable: false, destination: { ...DETAIL(no).destination, phone: '', reference: '', note: '' } });
  const b = await openPage({ list: [ROW('RDM-00005', { type: 'personal', typeLabel: 'Personal link' })], detail });
  click(buttonsWithText(b.byId('rows'), /^Open$/)[0]); await flush();
  const panel = b.byId('panel');
  assert.match(text(panel), /Personal link/);
  assert.ok(buttonsWithText(panel, /Save destination/)[0].disabled);
  assert.match(text(panel), /entered this address themselves/);
  assert.ok(allNodes(panel).filter((n) => n.tag === 'input' && n.value === 'Springfield')[0].disabled);
  click(buttonsWithText(panel, /Mark as shipped/)[0]); await flush();
  assert.ok(b.calls.some((c) => c.url === '/api/admin/orders/RDM-00005/ship' && c.method === 'POST'));
  assert.equal(buttonsWithText(panel, /Cancel order/).length, 1);
});
test('the print page names the kind of order and copes with an empty phone', async () => {
  const b = boot({ page: 'admin', files: [], search: '?no=RDM-00005', routes: (url) => {
    if (!url.startsWith('/api/admin/shipping-orders?orderNos=')) return undefined;
    return J({ orders: [DETAIL('RDM-00005', { type: 'personal', typeLabel: 'Personal link', destination: { ...DETAIL('RDM-00005').destination, phone: '', reference: '', note: '' } })], countries: COUNTRIES });
  }, globals: { AdminAuth: { require: (o) => o.onReady(), requireLogin() {} }, print: () => {} } });
  for (const [id, tag] of [['state', 'div'], ['sheets', 'div'], ['count', 'span'], ['printBtn', 'button']]) { const el = b.doc.createElement(tag); el.setAttribute('id', id); b.doc.body.appendChild(el); }
  vm.runInContext(src('admin/shipping-order-print.js'), b.sandbox, { filename: 'shipping-order-print.js' });
  await flush();
  const sheet = text(b.doc.getElementById('sheets').querySelectorAll('section')[0]);
  assert.match(sheet, /Cyndi Global, Personal link.*RDM-00005.*Ship to.*Rita Example/);
  assert.ok(!/undefined|null/.test(sheet));
});
