// Item 11: the Portal Inventory tab (inventory-tab.js): stock, goods on the way and history from GET /api/client/inventory.
// The real script runs in node:vm against the tiny DOM of tests/helpers/tabs-dom-stub.mjs with a scripted fetch. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/portal-inventory-tab.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { allNodes, boot, buttonsWithText, click, fire, flush, src } from './helpers/tabs-dom-stub.mjs';
const J = (json, status = 200) => ({ status, json });
const EVIL = '<img src=x onerror=alert(1)>';
const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();
const cells = (tr) => tr.querySelectorAll('td').map(text).join(' | ');
const SAMPLE = {
  stock: [
    { productId: 'p1', sku: 'HD-01-BLK-S', name: 'Hoodie', colour: 'Black', size: 'S', image: '/img/h.png', inStock: 1485, reserved: 3, onTheWay: 0 },
    { productId: 'p3', sku: null, name: 'Tote', colour: '', size: '', image: 'javascript:alert(1)', inStock: 0, reserved: 0, onTheWay: 320 },
  ],
  onTheWay: [{ orderNo: 'ORD-26-014-01', projectNo: 'PRJ-26-014', stage: 'Shipped', lines: [{ name: 'Tote', colour: '', size: '', qty: 320 }] }],
  history: [
    { at: '2026-12-03T10:00:00.000Z', kind: 'out', qty: -12, name: 'Hoodie', colour: 'Black', size: 'S', ref: 'RDM-00001' },
    { at: '2026-12-01T10:00:00.000Z', kind: 'in', qty: 480, name: 'Hoodie', colour: 'Black', size: 'S', ref: 'ORD-26-014-01' },
    { at: '2026-11-30T10:00:00.000Z', kind: 'correction', qty: -2, name: 'Hoodie', colour: 'Black', size: 'S', ref: '' },
    { at: '2026-11-29T10:00:00.000Z', kind: 'back', qty: 12, name: 'Hoodie', colour: 'Black', size: 'S', ref: 'RDM-00001' },
  ],
  truncated: false,
};
async function open({ reply = J(SAMPLE), active = false, withTabs = false } = {}) {
  const state = { reply };
  const routes = (url) => (url === '/api/client/inventory' ? (typeof state.reply === 'function' ? state.reply() : state.reply) : undefined);
  const b = boot({ page: 'portal', files: withTabs ? ['portal/dashboard/tabs-common.js'] : [], routes });
  const nav = b.doc.createElement('nav'); nav.className = 'mainnav';
  const btn = b.doc.createElement('button'); btn.setAttribute('data-view', 'inventory'); nav.appendChild(btn);
  const section = b.doc.createElement('section'); section.setAttribute('id', 'view-inventory'); section.className = 'view' + (active ? ' active' : '');
  const root = b.doc.createElement('div'); root.setAttribute('id', 'invRoot'); section.appendChild(root);
  b.doc.body.appendChild(nav); b.doc.body.appendChild(section);
  vm.runInContext(src('portal/dashboard/inventory-tab.js'), b.sandbox, { filename: 'inventory-tab.js' });
  Object.assign(b, { state, btn, section, root });
  b.gets = () => b.calls.filter((c) => c.url === '/api/client/inventory');
  await flush();
  return b;
}
for (const withTabs of [false, true]) {
  test(`the tab loads on the first click (${withTabs ? 'through CyndiTabs.request' : 'plain fetch'}) and shows In stock, On the way and History`, async () => {
    const b = await open({ withTabs });
    assert.equal(b.gets().length, 0, 'nothing is read before the tab opens');
    assert.match(text(b.root), /Loading/);
    click(b.btn); await flush();
    assert.equal(b.gets().length, 1);
    const cards = b.root.querySelectorAll('.section').map((c) => text(c.querySelector('h2')));
    assert.deepEqual(cards, ['In stock', 'On the way', 'History']);
    const stock = b.root.querySelectorAll('#invStockBody tbody tr');
    assert.equal(stock.length, 2);
    assert.equal(cells(stock[0]), 'HoodieHD-01-BLK-S | Black | S | 1,485 | 3 | —');
    assert.equal(cells(stock[1]), 'Tote | — | — | 0 | — | 320');
    assert.equal(text(b.root.querySelector('.inv-order-head')), 'ORD-26-014-01PRJ-26-014Shipped');
    assert.match(text(b.root.querySelector('.inv-order .pill')), /Shipped/);
    assert.equal(cells(b.root.querySelector('.inv-order tbody tr')), 'Tote | — | — | 320');
    const hist = b.root.querySelectorAll('#invCardHistory tbody tr').map(cells);
    assert.deepEqual(hist, [
      '2026-12-03 | Requisition | HoodieBlack · S | −12 | RDM-00001',
      '2026-12-01 | Received into stock | HoodieBlack · S | +480 | ORD-26-014-01',
      '2026-11-30 | Correction | HoodieBlack · S | −2 | —',
      '2026-11-29 | Returned to stock | HoodieBlack · S | +12 | RDM-00001',
    ]);
    assert.equal(b.root.querySelectorAll('#invCardHistory .inv-down').length, 2);
    assert.equal(b.root.querySelectorAll('#invCardHistory .inv-up').length, 2);
    click(b.btn); await flush();
    assert.equal(b.gets().length, 1, 'opening the tab again does not read again');
  });
}
test('a deep link (the view is already active) loads at once; Refresh reads again and keeps the search text', async () => {
  const b = await open({ active: true });
  assert.equal(b.gets().length, 1);
  const search = b.root.querySelector('.inv-search');
  search.value = 'tote'; fire(search, 'input');
  assert.equal(b.root.querySelectorAll('#invStockBody tbody tr').length, 1);
  assert.match(text(b.root.querySelector('#invStockBody')), /Tote/);
  search.value = 'zzz'; fire(search, 'input');
  assert.match(text(b.root.querySelector('#invStockBody')), /Nothing matches your search\./);
  click(buttonsWithText(b.root, /^Refresh$/)[0]); await flush();
  assert.equal(b.gets().length, 2);
  assert.equal(b.root.querySelector('.inv-search').value, 'zzz');
});
test('empty states: nothing in stock, nothing on the way, nothing moved', async () => {
  const b = await open({ reply: J({ stock: [], onTheWay: [], history: [], truncated: false }), active: true });
  assert.match(text(b.root.querySelector('#invStockBody')), /Nothing in stock yet\. Goods appear here after Cyndi receives them\./);
  assert.match(text(b.root.querySelector('#invCardWay')), /No goods on the way/);
  assert.match(text(b.root.querySelector('#invCardHistory')), /Nothing has moved yet\./);
});
test('a truncated history says so; an error keeps the page usable and Try again loads once more', async () => {
  const b = await open({ reply: J({ ...SAMPLE, truncated: true }), active: true });
  assert.match(text(b.root.querySelector('#invCardHistory')), /Showing the latest 200\./);
  const e = await open({ reply: J({ error: 'x' }, 500), active: true });
  assert.match(text(e.root.querySelector('[data-state="error"]')), /The inventory could not be loaded right now\./);
  assert.equal(e.root.querySelector('[data-state="error"]').getAttribute('role'), 'alert');
  e.state.reply = J(SAMPLE);
  click(buttonsWithText(e.root, /^Try again$/)[0]); await flush();
  assert.equal(e.root.querySelector('[data-state="error"]'), null);
  assert.ok(e.root.querySelector('#invStockBody'));
  const f = await open({ reply: J({ error: 'no' }, 403), active: true });
  assert.match(text(f.root), /Your role cannot see the inventory\./);
  const g = await open({ reply: { network: true }, active: true });
  assert.match(text(g.root), /could not be loaded right now/);
  const u = await open({ reply: J({ error: 'x' }, 401), active: true });
  assert.equal(u.replaced.length, 1);
  assert.match(u.replaced[0], /^\/portal\/login\//);
});
test('server text stays inert: product names with markup are text, an unsafe image URL is not used, and the script has no innerHTML or inline handler', async () => {
  const evil = { ...SAMPLE, stock: [{ ...SAMPLE.stock[0], name: EVIL, colour: EVIL, image: 'javascript:alert(1)' }, { ...SAMPLE.stock[0], sku: 'X', name: 'Ok', image: 'https://cdn.example.com/a.png' }],
    onTheWay: [{ ...SAMPLE.onTheWay[0], orderNo: EVIL, lines: [{ name: EVIL, colour: EVIL, size: EVIL, qty: 1 }] }], history: [{ ...SAMPLE.history[0], name: EVIL, ref: EVIL }] };
  const b = await open({ reply: J(evil), active: true });
  assert.ok(text(b.root).includes(EVIL));
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'img' && n.getAttribute('alt') !== '').length, 0);
  const imgs = allNodes(b.root).filter((n) => n.tag === 'img').map((n) => n.getAttribute('src'));
  assert.deepEqual(imgs, ['https://cdn.example.com/a.png']);
  const code = readFileSync(new URL('../product-showcase/public/portal/dashboard/inventory-tab.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(code));
  assert.ok(!/\.on(click|change|input)\s*=[^=]|setAttribute\(\s*'on/i.test(code));
});
test('the page shows no discrepancy: the script has no short, damaged, over or incoming wording and shows only the fields the server sends', async () => {
  const code = readFileSync(new URL('../product-showcase/public/portal/dashboard/inventory-tab.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const word of ['damaged', 'discrepan', 'short', 'over ', 'incoming', 'threshold', 'receivedby', 'unitprice', 'total']) assert.ok(!code.toLowerCase().includes(word), word);
  const b = await open({ active: true });
  const all = text(b.root).toLowerCase();
  for (const word of ['damaged', 'short', 'over', 'missing', 'discrepancy']) assert.ok(!all.includes(word), word);
});
test('the page wiring: #invRoot and the script in index.html, the old order-sum table and its renderer are gone, one ?v= for every dashboard file', () => {
  const page = readFileSync(new URL('../product-showcase/public/portal/dashboard/index.html', import.meta.url), 'utf8');
  assert.match(page, /<div id="invRoot"><\/div>/);
  assert.match(page, /<script src="\/portal\/dashboard\/inventory-tab\.js\?v=\w+"><\/script>/);
  assert.ok(page.indexOf('tabs-common.js') < page.indexOf('inventory-tab.js'), 'the shared helpers load first');
  for (const gone of ['invRows', 'renderInventory', 'PO in', 'Req out', 'Purchase orders add stock', 'inventory=d.inventory']) assert.ok(!page.includes(gone), gone);
  const css = readFileSync(new URL('../product-showcase/public/portal/dashboard/tabs.css', import.meta.url), 'utf8');
  for (const sel of ['#view-inventory .inv-table', '#view-inventory .inv-order', '#view-inventory .inv-search']) assert.ok(css.includes(sel), sel);
  const preview = readFileSync(new URL('../product-showcase/public/portal/dashboard/preview-data.js', import.meta.url), 'utf8');
  assert.match(preview, /path === '\/api\/client\/inventory'/);
});
