// The Portal "Shipping order" screen (shipping-tab.js): list, three-step flow, shortage, cancel, hostile text. The real script runs in node:vm against
// the tiny DOM of tests/helpers/tabs-dom-stub.mjs with a scripted fetch. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/portal-shipping-tab.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { allNodes, boot, buttonsWithText, click, fire, flush, src } from './helpers/tabs-dom-stub.mjs';
const J = (json, status = 200) => ({ status, json });
const EVIL = '<img src=x onerror=alert(1)>';
const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();
const URL_API = '/api/portal/shipping-orders';
const ORDER = { orderNo: 'RDM-00007', created: '2026-12-01', status: 'processing', statusWord: 'Pending Cyndi', units: 12, to: { name: 'Rita Example', city: 'Springfield', country: 'US' }, reference: '', shipment: null };
const SHIPPED = { ...ORDER, orderNo: 'RDM-00006', status: 'shipped', statusWord: 'Shipped', shipment: { carrier: 'TestCarrier', trackingNo: 'TRK1', trackingUrl: 'https://track.example.test/TRK1' } };
const BAD = { ...ORDER, orderNo: 'RDM-00005', to: { name: EVIL, city: EVIL, country: 'US' }, shipment: { carrier: EVIL, trackingNo: 'x', trackingUrl: 'javascript:alert(1)' } };
const SAMPLE = {
  stock: [
    { productId: 'p1', name: 'Hoodie', sku: 'HD-01', image: '/img/h.jpg', variants: [{ colorId: 'blk', colorName: 'Black', colorHex: '#000', image: '/img/blk.jpg', size: 'S', available: 50 }, { colorId: 'blk', colorName: 'Black', colorHex: '#000', size: 'M', available: 3 }] },
    { productId: 'p2', name: EVIL, sku: 'CP-02', image: 'javascript:alert(1)', variants: [{ colorId: '', colorName: '', size: 'OS', available: 10 }] },
  ],
  orders: [ORDER, SHIPPED, BAD], countries: [{ code: 'US', name: 'United States' }, { code: 'GB', name: 'United Kingdom' }], limits: { maxLines: 300, maxUnits: 200000 }, canCancel: true,
};
async function open({ routes = {}, active = true, confirmAnswer = true } = {}) {
  const calls = [];
  const state = { get: () => J(SAMPLE), ...routes };
  const route = (url, method, body) => {
    if (!url.startsWith(URL_API)) return undefined;
    calls.push({ url, method, body });
    if (method === 'GET' && url.includes('orderNo=')) return (state.detail || (() => J({ order: DETAIL })))(url);
    if (method === 'GET') return state.get();
    return (state[body && body.action] || (() => J({}, 404)))(body);
  };
  const b = boot({ page: 'portal', files: ['portal/dashboard/thumb-common.js'], routes: route, globals: { confirm: () => confirmAnswer } });
  const section = b.doc.createElement('section'); section.setAttribute('id', 'view-portals'); section.className = 'view' + (active ? ' active' : '');
  const root = b.doc.createElement('div'); root.setAttribute('id', 'shipRoot'); section.appendChild(root);
  const head = b.doc.createElement('div'); head.setAttribute('id', 'shipHead'); section.appendChild(head);
  const newBtn = b.doc.createElement('button'); newBtn.setAttribute('id', 'shipNewBtn'); head.appendChild(newBtn);
  const pops = [], pushes = [];
  b.sandbox.addEventListener = (t, f) => { if (t === 'popstate') pops.push(f); };
  b.sandbox.history = { pushState: () => { pushes.push(1); } };
  b.doc.body.appendChild(section);
  vm.runInContext(src('portal/dashboard/status-colours.js'), b.sandbox, { filename: 'status-colours.js' });
  vm.runInContext(src('portal/dashboard/shipping-tab.js'), b.sandbox, { filename: 'shipping-tab.js' });
  Object.assign(b, { state, root, section, newBtn, head, pops, pushes, api: calls });
  await flush();
  return b;
}
const DETAIL = {
  ...ORDER, createdAt: 't', editedByCyndi: true,
  destination: { name: EVIL, phone: '+1 555 0100', countryCode: 'US', state: '', city: 'Springfield', postalCode: '', address1: `1 ${EVIL}`, address2: '', reference: '', note: '' },
  lines: [{ name: EVIL, sku: 'HD-01', colorName: 'Black', colorHex: '#000', image: '/img/h.jpg', size: 'S', quantity: 12 }],
};
const find = (root, sel) => root.querySelector(sel);
const setValue = (el, v) => { el.value = v; fire(el, 'input'); fire(el, 'change'); };
const qtyInputs = (root) => root.querySelectorAll('input.ship-qty');
const fillDestination = (root, over = {}) => {
  const d = { name: 'Rita Example', phone: '+1 555 0100', countryCode: 'US', city: 'Springfield', address1: '1 Example Street', ...over };
  for (const [k, v] of Object.entries(d)) setValue(find(root, '#ship-f-' + k), v);
};

test('the screen reads once when the Requisitions tab is active and lists the orders; every server value is text', async () => {
  const b = await open();
  assert.equal(b.api.filter((c) => c.method === 'GET').length, 1);
  const rows = b.root.querySelectorAll('tbody tr');
  assert.equal(rows.length, 3);
  assert.match(text(rows[0]), /RDM-00007.*Rita Example.*Springfield, US.*12.*Pending Cyndi/);
  assert.match(text(rows[1]), /Shipped.*TestCarrier TRK1/);
  // hostile name, city and carrier stay text; a javascript: tracking link is not a link
  assert.ok(text(rows[2]).includes(EVIL));
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'img').length, 0, 'no element was created from a server value');
  const links = allNodes(b.root).filter((n) => n.tag === 'a');
  assert.deepEqual(links.map((a) => a.getAttribute('href')), ['https://track.example.test/TRK1']);
  assert.equal(links[0].getAttribute('rel'), 'noopener noreferrer');
});

test('nothing is read before the tab is shown; a forbidden role sees a clear message', async () => {
  const idle = await open({ active: false });
  assert.equal(idle.api.length, 0);
  const denied = await open({ routes: { get: () => J({ error: 'x', code: 'NO_CAPABILITY' }, 403) } });
  assert.match(text(denied.root), /Your role cannot create shipping orders/);
  const down = await open({ routes: { get: () => J({}, 500) } });
  assert.match(text(down.root), /could not be loaded/);
  assert.equal(buttonsWithText(down.root, /Try again/).length, 1);
});

test('three steps: products, destination, review; preview and create carry the lines, the destination and one request key', async () => {
  const b = await open({
    routes: {
      preview: (body) => J({ ok: true, units: 7, lineCount: 2, warnings: ['No postal code: some carriers need one.'], shortages: [],
        lines: body.lines.map((l, i) => ({ n: i + 1, ...l, name: i ? 'Hoodie' : 'Hoodie', colorName: 'Black', available: 50, status: 'ok' })) }),
      create: () => J({ ok: true, replayed: false, orderNo: 'RDM-00008', status: 'processing', statusWord: 'Pending Cyndi', units: 7 }),
    },
  });
  click(b.newBtn); await flush();
  assert.match(text(b.root), /Products \(current step\)/);
  assert.match(text(b.root), /50 available/);
  const next = () => buttonsWithText(b.root, /^Next/)[0];
  assert.equal(next().disabled, true, 'no product chosen yet');
  const [s, m, cap] = qtyInputs(b.root);
  setValue(s, '5'); setValue(m, '99'); setValue(cap, '2');
  assert.equal(m.value, '3', 'a quantity is capped at the available stock');
  assert.match(text(find(b.root, '[data-total]')), /3 line\(s\), 10 unit\(s\)/);
  click(next()); await flush();
  assert.match(text(b.root), /Destination \(current step\)/);
  // required fields: Next stays disabled until they are filled
  assert.equal(next().disabled, true);
  fillDestination(b.root, { name: '' });
  assert.equal(next().disabled, true, 'a required field is empty');
  fillDestination(b.root);
  assert.equal(next().disabled, false);
  click(next()); await flush();
  const pre = b.api.find((c) => c.method === 'POST' && c.body.action === 'preview');
  assert.ok(pre, 'preview was asked');
  assert.deepEqual(pre.body.lines, [{ productId: 'p1', colorId: 'blk', size: 'S', quantity: 5 }, { productId: 'p1', colorId: 'blk', size: 'M', quantity: 3 }, { productId: 'p2', colorId: '', size: 'OS', quantity: 2 }]);
  assert.equal(pre.body.destination.name, 'Rita Example');
  assert.equal(pre.body.destination.countryCode, 'US');
  assert.match(text(b.root), /Review \(current step\)/);
  assert.match(text(b.root), /some carriers need one/);
  click(buttonsWithText(b.root, /Generate shipping order/)[0]); await flush();
  const made = b.api.find((c) => c.method === 'POST' && c.body.action === 'create');
  assert.match(made.body.requestKey, /^[a-f0-9]{32}$/);
  assert.deepEqual(made.body.lines, pre.body.lines);
  assert.match(text(b.root), /RDM-00008.*created.*pending cyndi/i);
  assert.equal(b.api.filter((c) => c.method === 'GET' && !c.url.includes('orderNo')).length, 2, 'the list was read again');
  assert.equal(buttonsWithText(b.root, /Create another/).length, 0, 'no repeat button');
  assert.equal(buttonsWithText(b.root, /New shipping order|Refresh/).length, 0, 'the page header owns the New button');
});

test('a shortage on Generate lists the variants, nothing is created, and the quantities are kept', async () => {
  const b = await open({
    routes: {
      preview: (body) => J({ ok: true, units: 5, lineCount: 1, warnings: [], shortages: [], lines: body.lines.map((l, i) => ({ n: i + 1, ...l, name: 'Hoodie', colorName: 'Black', available: 50, status: 'ok' })) }),
      create: () => J({ error: 'x', code: 'INSUFFICIENT_STOCK', details: { shortages: [{ n: 1, productId: 'p1', name: 'Hoodie', colorName: 'Black', size: 'S', requested: 5, available: 2 }] } }, 409),
    },
  });
  click(b.newBtn); await flush();
  setValue(qtyInputs(b.root)[0], '5');
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  fillDestination(b.root);
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  click(buttonsWithText(b.root, /Generate shipping order/)[0]); await flush();
  assert.match(text(b.root), /Not enough stock. Nothing was created/);
  assert.match(text(b.root), /Hoodie \/ Black \/ S: you asked for 5, 2 available/);
  assert.match(text(b.root), /Products \(current step\)/);
  assert.equal(qtyInputs(b.root)[0].value, '5');
});

test('server field errors send the member back to the destination step with the message under the field', async () => {
  const b = await open({
    routes: {
      preview: () => J({ error: 'x', code: 'INVALID', details: { fields: [{ field: 'phone', message: 'Phone is too long (at most 40 characters)' }] } }, 400),
    },
  });
  click(b.newBtn); await flush();
  setValue(qtyInputs(b.root)[0], '1');
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  fillDestination(b.root);
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  assert.match(text(b.root), /Destination \(current step\)/);
  assert.match(text(b.root), /Phone is too long/);
});

test('detail: address and lines as text, "edited by Cyndi" note, Cancel only while pending and with the right; cancel asks first', async () => {
  const b = await open({ routes: { cancel: () => J({ ok: true, orderNo: 'RDM-00007', status: 'cancelled', statusWord: 'Closed' }) } });
  click(buttonsWithText(b.root, /^View$/)[0]); await flush();
  assert.ok(b.api.some((c) => c.url === `${URL_API}?orderNo=RDM-00007`));
  assert.match(text(b.root), /Cyndi corrected the destination/);
  assert.ok(text(b.root).includes(EVIL));
  assert.deepEqual(allNodes(b.root).filter((n) => n.tag === 'img').map((n) => n.getAttribute('src')), ['/img/h.jpg'], 'only the line picture, never an element made from text');
  click(buttonsWithText(b.root, /Cancel this order/)[0]); await flush();
  const posted = b.api.find((c) => c.method === 'POST' && c.body.action === 'cancel');
  assert.deepEqual(posted.body, { action: 'cancel', orderNo: 'RDM-00007' });
  // declined confirmation: nothing is sent
  const declined = await open({ confirmAnswer: false });
  click(buttonsWithText(declined.root, /^View$/)[0]); await flush();
  click(buttonsWithText(declined.root, /Cancel this order/)[0]); await flush();
  assert.equal(declined.api.filter((c) => c.method === 'POST').length, 0);
  // a member without the cancel right does not see the button; a shipped order has none either
  const noRight = await open({ routes: { get: () => J({ ...SAMPLE, canCancel: false }) } });
  click(buttonsWithText(noRight.root, /^View$/)[0]); await flush();
  assert.equal(buttonsWithText(noRight.root, /Cancel this order/).length, 0);
  const shipped = await open({ routes: { detail: () => J({ order: { ...DETAIL, status: 'shipped', statusWord: 'Shipped', shipment: SHIPPED.shipment } }) } });
  click(buttonsWithText(shipped.root, /^View$/)[0]); await flush();
  assert.equal(buttonsWithText(shipped.root, /Cancel this order/).length, 0);
  assert.match(text(shipped.root), /TestCarrier TRK1/);
});

test('the list shows each client status word with its pill style (Delivered green, Shipped blue, Closed grey)', async () => {
  const words = [['processing', 'Pending Cyndi', 'st-cyndi'], ['shipped', 'Shipped', 'st-cyndi'], ['in_transit', 'Shipped', 'st-cyndi'], ['delivered', 'Delivered', 'st-done'], ['cancelled', 'Closed', 'st-idle']];
  const b = await open({ routes: { get: () => J({ ...SAMPLE, orders: words.map(([status, statusWord], i) => ({ ...ORDER, orderNo: `RDM-0001${i}`, status, statusWord })) }) } });
  const pills = allNodes(b.root).filter((n) => n.className && /\bpill\b/.test(n.className));
  assert.deepEqual(pills.map((n) => [text(n), n.className.replace('pill', '').trim()]), words.map(([, w, c]) => [w, c]));
  assert.ok(!text(b.root).includes('Completed'));
});
test('static: no innerHTML, no inline handlers, text only; the page wiring, the card text, the styles and the preview sample', () => {
  const dir = new URL('../product-showcase/public/portal/dashboard/', import.meta.url);
  const code = readFileSync(new URL('shipping-tab.js', dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(code));
  assert.ok(!/\.on(click|change|input)\s*=[^=]|setAttribute\(\s*'on/i.test(code));
  const page = readFileSync(new URL('index.html', dir), 'utf8');
  assert.match(page, /<div id="shipRoot"><\/div>/);
  assert.match(page, /<script src="\/portal\/dashboard\/shipping-tab\.js\?v=\w+"><\/script>/);
  assert.ok(page.indexOf('tabs-common.js') < page.indexOf('shipping-tab.js'));
  assert.match(page, /<h2>Shipping order<\/h2>/);
  assert.ok(page.indexOf('<h2>Shipping order</h2>') < page.indexOf('<h2>Personal links</h2>') && page.indexOf('<h2>Personal links</h2>') < page.indexOf('<h2>Public link</h2>'), 'order: Shipping order, Personal links, Public link');
  assert.match(page, /Send goods from your stock at Cyndi to one address/);
  assert.match(page, /id="shipNewBtn"/);
  assert.ok(!page.includes('startBulkPortal') && !page.includes('Create purchase order'));
  const css = readFileSync(new URL('tabs.css', dir), 'utf8');
  assert.ok(!code.includes('ship-steps'), 'the project stepper classes are used');
  assert.ok(page.indexOf('thumb-common.js') < page.indexOf('inventory-tab.js') && page.indexOf('thumb-common.js') < page.indexOf('shipping-tab.js'));
  for (const sel of ['#shipRoot .ship-table', '#shipRoot .ship-qty', '.cy-thumb']) assert.ok(css.includes(sel), sel);
  const preview = readFileSync(new URL('preview-data.js', dir), 'utf8');
  assert.match(preview, /path === '\/api\/portal\/shipping-orders'/);
  // no price anywhere on the screen
  for (const word of ['price', 'money', '$']) assert.ok(!code.toLowerCase().includes(word), word);
});

test('the picker rows show thumbnail, name, SKU, colour swatch, size and availability; a failing or unsafe picture falls back to a placeholder', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  const rows = b.root.querySelectorAll('label.ship-variant');
  assert.equal(rows.length, 3);
  const first = text(rows[0]);
  assert.match(first, /Hoodie.*HD-01.*Black.*S.*50 available/);
  const img = (r) => allNodes(r).filter((n) => n.tag === 'img');
  assert.equal(img(rows[0])[0].getAttribute('src'), '/img/blk.jpg', 'the colour picture comes first');
  assert.equal(img(rows[0])[0].getAttribute('alt'), '');
  assert.equal(img(rows[1])[0].getAttribute('src'), '/img/h.jpg', 'no colour picture: the product picture');
  assert.equal(img(rows[2]).length, 0, 'javascript: is never a picture');
  assert.ok(rows[2].querySelector('.cy-thumb-empty'));
  assert.ok(rows[0].querySelector('.ps-swatch'));
  assert.equal(rows[0].querySelector('.ps-swatch').style.backgroundColor, '#000');
  fire(img(rows[0])[0], 'error');
  assert.equal(img(rows[0])[0].getAttribute('src'), '/img/h.jpg', 'a failing colour picture falls through to the product picture');
  fire(img(rows[0])[0], 'error');
  assert.equal(img(rows[0]).length, 0);
  assert.ok(rows[0].querySelector('.cy-thumb-empty'));
  // search keeps the same rows
  setValue(find(b.root, 'input.ship-search'), 'cp-02');
  assert.equal(b.root.querySelectorAll('label.ship-variant').length, 1);
});
test('the step view is the project stepper: states, check icon, only done steps are links, a summary line', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  const items = () => b.root.querySelectorAll('ol.ps-stepper li');
  assert.equal(items().length, 3);
  assert.match(text(items()[0]), /1Products \(current step\)/);
  assert.ok(items()[0].querySelector('.ps-current'));
  assert.ok(items()[1].querySelector('.ps-locked') && items()[2].querySelector('.ps-locked'));
  assert.equal(b.root.querySelectorAll('ol.ps-stepper button.ps-step').length, 0, 'nothing to go back to yet');
  assert.equal(text(find(b.root, '.ship-summary')), '');
  const [s, m] = qtyInputs(b.root);
  setValue(s, '5'); setValue(m, '2');
  assert.equal(text(find(b.root, '.ship-summary')), '1 product, 7 units');
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  assert.ok(items()[0].querySelector('.ps-done'));
  assert.match(text(items()[0]), /^✓Products \(done\)/);
  assert.ok(items()[1].querySelector('.ps-current'));
  assert.equal(b.root.querySelectorAll('ol.ps-stepper button.ps-step').length, 1);
  assert.equal(text(find(b.root, '.ship-summary')), '1 product, 7 units');
  fillDestination(b.root, { city: 'Shelbyville' });
  click(b.root.querySelector('ol.ps-stepper button.ps-step')); await flush();
  assert.ok(items()[0].querySelector('.ps-current'));
  assert.equal(qtyInputs(b.root)[0].value, '5', 'going back keeps the quantities');
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  assert.equal(find(b.root, '#ship-f-city').value, 'Shelbyville', 'and the destination');
});
test('the order detail shows a thumbnail per line', async () => {
  const b = await open();
  click(buttonsWithText(b.root, /^View$/)[0]); await flush();
  const imgs = allNodes(b.root).filter((n) => n.tag === 'img');
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].getAttribute('src'), '/img/h.jpg');
  assert.ok(b.root.querySelector('.ps-swatch'));
});

const newShown = (b) => !b.head.classList.contains('hidden') && b.head.querySelectorAll('button').length === 1;
const crumbOf = (b) => b.root.querySelectorAll('.req-crumb');
test('the New button is shown only on the list: not on an order detail nor in the New shipping order flow; the breadcrumb goes back', async () => {
  const b = await open();
  assert.ok(newShown(b)); assert.equal(crumbOf(b).length, 0);
  click(buttonsWithText(b.root, /^View$/)[0]); await flush();
  assert.ok(!newShown(b));
  let c = crumbOf(b); assert.equal(c.length, 1);
  assert.match(text(c[0]), new RegExp('^Shipping orders \u203a ' + DETAIL.orderNo + '\\s*\u21bb Updated \\d\\d:\\d\\d$'));
  click(c[0].querySelector('.req-crumb-link')); await flush();
  assert.ok(newShown(b)); assert.equal(crumbOf(b).length, 0);
  click(b.newBtn); await flush();
  assert.ok(!newShown(b));
  c = crumbOf(b); assert.equal(c.length, 1);
  assert.equal(text(c[0]), 'Shipping orders \u203a New shipping order');
  b.pops.forEach((f) => f()); await flush();
  assert.ok(newShown(b));
});
const scrollSpy = (b, y = 600) => { const calls = []; b.sandbox.pageYOffset = y; b.sandbox.scrollTo = (x, yy) => { calls.push([x, yy]); }; return calls; };
const noJump = (calls) => assert.ok(!calls.some(([x, y]) => x === 0 && y === 0), 'no scrollTo(0,0): ' + JSON.stringify(calls));
const everyButtonTyped = (root) => { const bad = allNodes(root).filter((n) => n.tag === 'button' && n.getAttribute('type') !== 'button'); assert.equal(bad.length, 0, 'buttons without type=button'); };
const noHashLinks = (root) => assert.equal(allNodes(root).filter((n) => n.tag === 'a' && /^#?$/.test(n.getAttribute('href') || '#')).length, 0, 'no <a href="#">');
test('the list, detail and New order flow have typed buttons, no <a href="#">, and their actions do not scroll to the top', async () => {
  const b = await open();
  const calls = scrollSpy(b);
  everyButtonTyped(b.root); noHashLinks(b.root);
  click(buttonsWithText(b.root, /^View$/)[0]); await flush();
  everyButtonTyped(b.root); noHashLinks(b.root);
  assert.equal(buttonsWithText(b.root, /^Back to|Refresh/).length, 0);
  assert.match(find(b.root, '[data-reload]').textContent, /^\u21bb Updated \d\d:\d\d$/);
  click(find(b.root, '.req-crumb-link')); await flush();
  click(b.newBtn); await flush();
  const q = qtyInputs(b.root)[0]; q.focus(); setValue(q, '2');
  setValue(find(b.root, 'input.ship-search'), 'cp-02');
  everyButtonTyped(b.root); noHashLinks(b.root);
  noJump(calls);
});
// QA I06: a submitted or cancelled shipping order changes the stock the Inventory tab shows, so that tab must read again.
test('I06: a created shipping order and a cancelled one each tell the Inventory tab its numbers are out of date', async () => {
  const b = await open({
    routes: {
      preview: (body) => J({ ok: true, units: 5, lineCount: 1, warnings: [], shortages: [], lines: body.lines.map((l, i) => ({ n: i + 1, ...l, name: 'Hoodie', colorName: 'Black', available: 50, status: 'ok' })) }),
      create: () => J({ ok: true, replayed: false, orderNo: 'RDM-00008', status: 'processing', statusWord: 'Pending Cyndi', units: 5 }),
      cancel: () => J({ ok: true, orderNo: 'RDM-00007', status: 'cancelled', statusWord: 'Closed' }),
    },
  });
  let stale = 0;
  b.sandbox.window.CyndiPortalInventory = { invalidate: () => { stale += 1; } };
  click(b.newBtn); await flush();
  setValue(qtyInputs(b.root)[0], '5');
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  fillDestination(b.root);
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  assert.equal(stale, 0, 'nothing changed before the order is created');
  click(buttonsWithText(b.root, /Generate shipping order/)[0]); await flush();
  assert.equal(stale, 1, 'created');
  click(buttonsWithText(b.root, /^View$/)[0]); await flush();
  click(buttonsWithText(b.root, /Cancel this order/)[0]); await flush();
  assert.equal(stale, 2, 'cancelled');
});
test('I06: a refused cancel changes nothing, so the Inventory tab is not told', async () => {
  const b = await open({ routes: { cancel: () => J({ error: 'No' }, 409) } });
  let stale = 0;
  b.sandbox.window.CyndiPortalInventory = { invalidate: () => { stale += 1; } };
  click(buttonsWithText(b.root, /^View$/)[0]); await flush();
  click(buttonsWithText(b.root, /Cancel this order/)[0]); await flush();
  assert.equal(stale, 0);
});
const PREVIEW = (body) => J({ ok: true, units: 5, lineCount: 1, warnings: [], shortages: [], lines: body.lines.map((l, i) => ({ n: i + 1, ...l, name: 'Hoodie', colorName: 'Black', available: 50, status: 'ok' })) });
const MADE = { ok: true, replayed: false, orderNo: 'RDM-00008', status: 'processing', statusWord: 'Pending Cyndi', units: 5, address: { name: 'Rita Example', address1: '1 Example Street', city: 'Springfield', state: '', postalCode: '', countryCode: 'US' } };
async function fillAndGenerate(b, over = {}) {
  setValue(qtyInputs(b.root)[0], '5');
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  fillDestination(b.root, over);
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  click(buttonsWithText(b.root, /Generate shipping order/)[0]); await flush();
}
test('R03: a new order starts with an empty recipient, address, reference and note', async () => {
  const b = await open({ routes: { preview: PREVIEW, create: () => J(MADE) } });
  click(b.newBtn); await flush();
  await fillAndGenerate(b, { reference: 'GIFT-7', note: 'Call first', address2: 'Suite 4' });
  click(b.newBtn); await flush();
  setValue(qtyInputs(b.root)[0], '1');
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  for (const f of ['name', 'phone', 'city', 'address1', 'address2', 'reference', 'note']) assert.equal(find(b.root, '#ship-f-' + f).value, '', f);
  assert.equal(find(b.root, '#ship-f-countryCode').value, '');
});
test('R05: a failed list read after a successful create keeps the order number and offers Retry, not "No shipping orders yet"', async () => {
  let reads = 0;
  const b = await open({ routes: { get: () => { reads += 1; return reads === 1 ? J({ ...SAMPLE, orders: [] }) : reads === 2 ? J({ error: 'boom' }, 500) : J({ ...SAMPLE, orders: [ORDER] }); }, preview: PREVIEW, create: () => J(MADE) } });
  click(b.newBtn); await flush();
  await fillAndGenerate(b);
  const shown = text(b.root);
  assert.match(shown, /RDM-00008/);
  assert.match(shown, /Could not refresh the list/);
  assert.doesNotMatch(shown, /No shipping orders yet/);
  click(buttonsWithText(b.root, /^Retry$/)[0]); await flush();
  assert.doesNotMatch(text(b.root), /Could not refresh the list/);
  assert.match(text(b.root), /RDM-00007/);
});
test('R01: the success notice shows the order number and the address the server saved', async () => {
  const b = await open({ routes: { preview: PREVIEW, create: () => J({ ...MADE, replayed: true, address: { ...MADE.address, address1: '9 Saved Road' } }) } });
  click(b.newBtn); await flush();
  await fillAndGenerate(b);
  assert.match(text(b.root), /RDM-00008.*9 Saved Road/);
  assert.doesNotMatch(text(b.root), /1 Example Street/);
});
test('R01: a REQUEST_CONFLICT names the saved order and address and a button opens that order', async () => {
  const conflict = { error: 'This request was already saved as RDM-00008. Start a new order for different details.', code: 'REQUEST_CONFLICT', details: { orderNo: 'RDM-00008', units: 5, summary: '9 Saved Road, Springfield, US', address: { address1: '9 Saved Road' }, lines: [] } };
  const b = await open({ routes: { preview: PREVIEW, create: () => J(conflict, 409) } });
  click(b.newBtn); await flush();
  await fillAndGenerate(b);
  assert.match(text(b.root), /This request was already saved as RDM-00008 \(address 9 Saved Road, Springfield, US\)\. Start a new order for different details\./);
  const before = b.api.length;
  click(buttonsWithText(b.root, /Open RDM-00008/)[0]); await flush();
  assert.ok(b.api.slice(before).some((c) => c.method === 'GET' && c.url.includes('orderNo=RDM-00008')));
});

test('R10: more orders than the first page: the list says how many there are and Show more adds the next page (no duplicates)', async () => {
  const more = { ...ORDER, orderNo: 'RDM-00001', created: '2026-01-01' };
  const b = await open({ routes: { get: () => J({ ...SAMPLE, ordersTotal: 4 }) } });
  assert.match(text(b.root), /Showing 3 of 4/);
  const calls = b.api.length;
  b.state.get = () => J({ orders: [ORDER, more], ordersTotal: 4 }); // the server repeats one row and adds one
  const button = buttonsWithText(b.root, /Show more/)[0];
  assert.ok(button, 'a text button in the existing style');
  await click(button); await flush();
  const asked = b.api.slice(calls).filter((c) => c.method === 'GET').map((c) => c.url);
  assert.deepEqual(asked, ['/api/portal/shipping-orders?offset=3']);
  assert.equal(b.root.querySelectorAll('tbody tr').length, 4);
  assert.equal(buttonsWithText(b.root, /Show more/).length, 0, 'all rows are loaded');
});
test('R10: a list that fits shows no Show more button and no count line', async () => {
  const b = await open();
  assert.equal(buttonsWithText(b.root, /Show more/).length, 0);
  assert.ok(!/Showing/.test(text(b.root)));
});
test('R10: a failed Show more keeps the rows and says so with a retry', async () => {
  const b = await open({ routes: { get: () => J({ ...SAMPLE, ordersTotal: 9 }) } });
  b.state.get = () => J({ error: 'x' }, 500);
  await click(buttonsWithText(b.root, /Show more/)[0]); await flush();
  assert.equal(b.root.querySelectorAll('tbody tr').length, 3);
  assert.match(text(b.root), /Could not load more/);
  assert.equal(buttonsWithText(b.root, /Show more/).length, 1, 'it can be tried again');
});
