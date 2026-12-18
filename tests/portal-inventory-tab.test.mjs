// Item 11: the Portal Inventory tab (inventory-tab.js): stock with its on-the-way column from GET /api/client/inventory.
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
  test(`the tab loads on the first click (${withTabs ? 'through CyndiTabs.request' : 'plain fetch'}) and shows only the In stock table with its On the way column`, async () => {
    const b = await open({ withTabs });
    assert.equal(b.gets().length, 0, 'nothing is read before the tab opens');
    assert.match(text(b.root), /Loading/);
    click(b.btn); await flush();
    assert.equal(b.gets().length, 1);
    const cards = b.root.querySelectorAll('.section').map((c) => text(c.querySelector('h2')));
    assert.deepEqual(cards, ['In stock']);
    assert.equal(b.root.querySelector('#invCardWay'), null);
    assert.equal(b.root.querySelector('#invCardHistory'), null);
    assert.equal(b.root.querySelector('.inv-order'), null);
    const stock = b.root.querySelectorAll('#invStockBody tbody tr');
    assert.equal(stock.length, 2);
    assert.equal(cells(stock[0]), 'HoodieHD-01-BLK-S | Black | S | 1,485 | 3 | —');
    assert.equal(cells(stock[1]), 'Tote | — | — | 0 | — | 320');
    assert.deepEqual(b.root.querySelectorAll('#invStockBody thead th').map(text), ['Product', 'Colour', 'Size', 'In stock', 'Reserved', 'On the way']);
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
test('empty state: nothing in stock; an error keeps the page usable and Try again loads once more', async () => {
  const b = await open({ reply: J({ stock: [] }), active: true });
  assert.match(text(b.root.querySelector('#invStockBody')), /Nothing in stock yet\. Goods appear here after Cyndi receives them\./);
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
  const evil = { ...SAMPLE, stock: [{ ...SAMPLE.stock[0], name: EVIL, colour: EVIL, image: 'javascript:alert(1)' }, { ...SAMPLE.stock[0], sku: 'X', name: 'Ok', image: 'https://cdn.example.com/a.png' }],};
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
  const code = readFileSync(new URL('../product-showcase/public/portal/dashboard/inventory-tab.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/var HEAD_TIPS = \{[\s\S]*?\n  \};/, ''); // the three header explanations are fixed texts, scanned in the rendered text below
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
  for (const sel of ['#view-inventory .inv-table', '#view-inventory .inv-search']) assert.ok(css.includes(sel), sel);
  const preview = readFileSync(new URL('../product-showcase/public/portal/dashboard/preview-data.js', import.meta.url), 'utf8');
  assert.match(preview, /path === '\/api\/client\/inventory'/);
});

// Order filter in the tab: ?order= in the address, the bar, Show all, the nav.
test('order filter: the script asks for the order, shows the "Showing items from" bar, Show all clears it and reads again; the nav shows everything', async () => {
  const urls = [];
  const FILTERED = { stock: [SAMPLE.stock[1]], order: 'ORD-26-099-01' };
  const routes = (url) => { if (!url.startsWith('/api/client/inventory')) return undefined; urls.push(url); return J(/order=ORD-26-099-01/.test(url) ? FILTERED : SAMPLE); };
  const b = boot({ page: 'portal', files: [], routes, search: '?view=inventory&order=ord-26-099-01' });
  const nav = b.doc.createElement('nav'); nav.className = 'mainnav';
  const btn = b.doc.createElement('button'); btn.setAttribute('data-view', 'inventory'); nav.appendChild(btn);
  const section = b.doc.createElement('section'); section.setAttribute('id', 'view-inventory'); section.className = 'view active';
  const root = b.doc.createElement('div'); root.setAttribute('id', 'invRoot'); section.appendChild(root);
  b.doc.body.appendChild(nav); b.doc.body.appendChild(section);
  vm.runInContext(src('portal/dashboard/inventory-tab.js'), b.sandbox, { filename: 'inventory-tab.js' });
  await flush();
  assert.deepEqual(urls, ['/api/client/inventory?order=ORD-26-099-01']);
  assert.match(text(root.querySelector('.inv-order')), /^Showing items from ORD-26-099-01 Show all$/);
  assert.equal(root.querySelectorAll('#invStockBody tbody tr').length, 1);
  assert.equal(cells(root.querySelectorAll('#invStockBody tbody tr')[0]), 'Tote | — | — | 0 | — | 320');
  click(buttonsWithText(root, /^Show all$/)[0]); await flush();
  assert.equal(urls[1], '/api/client/inventory');
  assert.equal(root.querySelector('.inv-order'), null);
  assert.equal(root.querySelectorAll('#invStockBody tbody tr').length, 2);
  // the link sets the filter, then clicks the nav: the nav click must keep it; a later plain nav click clears it
  assert.ok(b.sandbox.window.CyndiPortalInventory.showOrder('ORD-26-099-01'));
  click(btn); await flush();
  assert.match(urls[urls.length - 1], /order=ORD-26-099-01$/);
  assert.ok(root.querySelector('.inv-order'));
  click(btn); await flush();
  assert.equal(urls[urls.length - 1], '/api/client/inventory');
  assert.equal(root.querySelector('.inv-order'), null);
  assert.equal(b.sandbox.window.CyndiPortalInventory.showOrder('not an order'), false);
});
test('order filter: an order with no items shows a neutral message', async () => {
  const routes = (url) => (url.startsWith('/api/client/inventory') ? J({ stock: [], order: 'ORD-26-999-99' }) : undefined);
  const b = boot({ page: 'portal', files: [], routes, search: '?view=inventory&order=ORD-26-999-99' });
  const section = b.doc.createElement('section'); section.setAttribute('id', 'view-inventory'); section.className = 'view active';
  const root = b.doc.createElement('div'); root.setAttribute('id', 'invRoot'); section.appendChild(root);
  b.doc.body.appendChild(section);
  vm.runInContext(src('portal/dashboard/inventory-tab.js'), b.sandbox, { filename: 'inventory-tab.js' });
  await flush();
  assert.match(text(root.querySelector('#invStockBody')), /No items found for this order\./);
});
test('only In stock, Reserved and On the way headers carry an explanation (aria-describedby -> role=tooltip); names stay plain', async () => {
  const b = await open({ active: true });
  const ths = b.root.querySelectorAll('#invStockBody thead th');
  assert.deepEqual(ths.map(text), ['Product', 'Colour', 'Size', 'In stock', 'Reserved', 'On the way']);
  const tipped = ths.map((th) => th.querySelector('[aria-describedby]'));
  assert.deepEqual(tipped.map((x) => !!x), [false, false, false, true, true, true]);
  const want = [/^Ready to use\. Reserved goods not included\.$/, /^Held for orders not shipped yet\.$/, /^Ordered, not at the warehouse yet\.$/];
  tipped.slice(3).forEach((lab, i) => {
    assert.equal(lab.getAttribute('tabindex'), '0');
    const tip = b.root.querySelector('#' + lab.getAttribute('aria-describedby'));
    assert.equal(tip.getAttribute('role'), 'tooltip');
    assert.match(text(tip), want[i]);
    fire(lab, 'focus'); assert.ok(tip.classList.contains('open'));
    fire(lab, 'keydown', { key: 'Escape' }); assert.ok(!tip.classList.contains('open'));
    fire(lab, 'mouseenter'); assert.ok(tip.classList.contains('open'));
    fire(lab, 'mouseleave'); assert.ok(!tip.classList.contains('open'));
  });
});
test('I06: invalidate() makes the next visit read again; a read that was out when it was called does not count as fresh', async () => {
  const b = await open({ active: true });
  assert.equal(b.gets().length, 1);
  click(b.btn); await flush();
  assert.equal(b.gets().length, 1, 'still fresh');
  b.sandbox.window.CyndiPortalInventory.invalidate();
  click(b.btn); await flush();
  assert.equal(b.gets().length, 2, 'the numbers were changed elsewhere: read again');
  // a read in flight while the stock changes
  let release;
  const slow = await open({ reply: () => new Promise((res) => { release = () => res(J(SAMPLE)); }) });
  click(slow.btn); await flush();
  slow.sandbox.window.CyndiPortalInventory.invalidate();
  release(); await flush();
  click(slow.btn); await flush();
  assert.equal(slow.gets().length, 2, 'the answer that was out before the change is not trusted');
});
