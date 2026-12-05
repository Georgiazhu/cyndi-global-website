// Showcase picking, app side: pure helpers of src/data/picking.js (remembered project, tray rows, request bodies) and string checks of
// the components. There is no browser and no Playwright here. The Showcase app is a separate checkout: SHOWCASE_DIR points at it
// (default ../showcase/ next to the tests); without it these tests are skipped.
// Run: SHOWCASE_DIR=/path/to/showcase ~/.nvm/versions/node/v24.15.0/bin/node --test tests/showcase-picking-ui.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
const SHOWCASE = process.env.SHOWCASE_DIR ? pathToFileURL(resolve(process.env.SHOWCASE_DIR) + sep) : new URL('../showcase/', import.meta.url);
const have = existsSync(new URL('src/data/picking.js', SHOWCASE));
const skip = !have;
const read = (rel) => readFileSync(new URL(rel, SHOWCASE), 'utf8');
const pk = have ? await import(new URL('src/data/picking.js', SHOWCASE).href) : null;
const sel = have ? await import(new URL('src/data/selection.js', SHOWCASE).href) : null;
const memory = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};
test('remembered project: stored per user (lower-cased e-mail), validated on read, survives a broken storage', { skip }, () => {
  const st = memory();
  assert.equal(pk.readStoredProject('Ana@Client.test', st), '');
  assert.equal(pk.storeProject('Ana@Client.test', 'PRJ-26-004', st), true);
  assert.equal(pk.readStoredProject('ana@client.test', st), 'PRJ-26-004', 'same user, any letter case');
  assert.equal(pk.readStoredProject('bob@client.test', st), '', 'another user has no remembered project');
  assert.deepEqual([...st.m.keys()], ['cyndi.picking.project:ana@client.test']);
  for (const bad of ['x', 'PRJ-26-1', '<script>', 'PRJ-26-004\n', '../PRJ-26-004', '']) {
    assert.equal(pk.storeProject('ana@client.test', bad, st), false, bad);
  }
  st.setItem('cyndi.picking.project:ana@client.test', '<img src=x>');
  assert.equal(pk.readStoredProject('ana@client.test', st), '', 'a malformed stored value is ignored');
  assert.equal(pk.storeProject('', 'PRJ-26-004', st), false, 'no user, no key');
  pk.storeProject('ana@client.test', 'PRJ-26-005', st);
  pk.clearStoredProject('ana@client.test', st);
  assert.equal(pk.readStoredProject('ana@client.test', st), '');
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  assert.equal(pk.readStoredProject('ana@client.test', broken), '');
  assert.equal(pk.storeProject('ana@client.test', 'PRJ-26-004', broken), false);
  assert.doesNotThrow(() => pk.clearStoredProject('ana@client.test', broken));
});
test('remembered project: used only while the server still offers it for picking', { skip }, () => {
  const list = [{ projectNo: 'PRJ-26-004' }, { projectNo: 'PRJ-26-006' }];
  assert.equal(pk.resolveStoredProject('PRJ-26-004', list), 'PRJ-26-004');
  assert.equal(pk.resolveStoredProject('PRJ-26-009', list), '', 'confirmed, unpublished or another company');
  assert.equal(pk.resolveStoredProject('', list), '');
  assert.equal(pk.resolveStoredProject('PRJ-26-004', null), '');
});
test('picker filtering: GET /api/client/picking?productId= is asked for the product; confirmed or malformed projects are dropped', { skip }, async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ projects: [
      { projectNo: 'PRJ-26-004', title: 'A', sheet: { status: 'draft', revision: 2 } },
      { projectNo: 'PRJ-26-005', title: 'B', sheet: { status: 'confirmed', revision: 3 } },
      { projectNo: 'bad<no>', title: 'C', sheet: { status: null } },
      null,
    ], truncated: false }) };
  };
  const out = await pk.fetchPickable('p 1/x');
  assert.equal(calls[0].url, '/api/client/picking?productId=p%201%2Fx');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.deepEqual(out.projects.map((p) => p.projectNo), ['PRJ-26-004']);
  await pk.fetchPickable();
  assert.equal(calls[1].url, '/api/client/picking');
  globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: 'x', code: 'NO_CAPABILITY' }) });
  await assert.rejects(pk.fetchPickable(), (e) => e.noCapability === true);
});
test('add and remove requests: add sends only the product (useDefaults), remove sends one op per line in ONE request', { skip }, async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ ok: true, sheet: { status: 'draft', revision: 2, lines: [] } }) }; };
  await pk.addProduct('PRJ-26-004', { productId: 'p1' });
  await pk.addProduct('PRJ-26-004', { productId: 'p2', revision: 3 });
  await pk.removeProduct('PRJ-26-004', [4, 7], 3);
  assert.equal(calls[0].url, '/api/client/projects/PRJ-26-004/selection');
  assert.equal(calls[0].init.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].init.body), { lines: [{ op: 'add', productId: 'p1', useDefaults: true }] });
  assert.deepEqual(JSON.parse(calls[1].init.body), { revision: 3, lines: [{ op: 'add', productId: 'p2', useDefaults: true }] });
  assert.deepEqual(JSON.parse(calls[2].init.body), { revision: 3, lines: [{ op: 'remove', lineNo: 4 }, { op: 'remove', lineNo: 7 }] });
  for (const c of calls) assert.ok(!/colorId|size|qty|price|stock/i.test(c.init.body), 'no colour, size, quantity, price or stock');
  await assert.rejects(pk.removeProduct('PRJ-26-004', [], 3), /Nothing to remove/);
  await assert.rejects(pk.addProduct('PRJ-26-004', { productId: 'p9', hidden: true }), (e) => e.code === 'NOT_IN_SHOWCASE');
  assert.equal(calls.length, 3, 'a hidden product never reaches the server');
});
test('selected products helper: products still on the list and not hidden, one row per product with all its line numbers', { skip }, () => {
  const sheet = { status: 'draft', revision: 2, lines: [
    { lineNo: 1, productId: 'p1', name: 'Hoodie', image: '/h.png', qty: 1, note: '' },
    { lineNo: 2, productId: 'p3', name: 'Tote', image: '', qty: 1, note: '' },
    { lineNo: 3, productId: 'p1', name: 'Hoodie', image: '/h.png', qty: 20, note: '' },
    { lineNo: 4, productId: 'p5', name: 'Gone', image: '', qty: 1, note: '' },
    { lineNo: 5, productId: 'p6', name: 'Hidden', image: '', qty: 1, note: '' },
    { lineNo: 6, productId: '12', name: 'Mug', image: '', qty: 1, note: 'logo left' },
  ] };
  const items = [{ productId: 'p1' }, { productId: 'p3' }, { productId: 'p6', hidden: true }, { productId: '12', name: 'Mug' }];
  const rows = pk.selectedProducts(sheet, items);
  assert.deepEqual(rows.map((r) => [r.productId, r.lineNos, r.needsConfirm]), [['p1', [1, 3], true], ['p3', [2], false], ['12', [6], true]]);
  assert.equal(rows[0].name, 'Hoodie'); assert.equal(rows[0].image, '/h.png');
  assert.deepEqual(pk.selectedProducts(null, items), []);
  assert.equal(pk.removalNeedsConfirm([{ qty: 1, note: '' }]), false, 'a plain default line goes at once');
  assert.equal(pk.removalNeedsConfirm([{ qty: 2, note: '' }]), true);
  assert.deepEqual(Object.keys(pk.linesByProduct(sheet)).sort(), ['12', 'p1', 'p3', 'p5', 'p6']);
});
test('texts of the owner decision are exact', { skip }, () => {
  assert.equal(pk.NOT_IN_ANY_LIST_TEXT, 'This product is not in any of your project lists. Ask Cyndi to add it.');
  assert.equal(pk.CHOOSE_PROJECT_TEXT, 'Choose a project to start picking');
  assert.equal(sel.CONFIRMED_TEXT, 'Submitted to Cyndi. Reopen it in the Shortlist step to make changes.');
});
test('components: bar, menu, picker, Shortlist drawer and the Shortlist action (Add / On your Shortlist) on both card types', { skip }, () => {
  const bar = read('src/components/ProjectBar.jsx');
  assert.match(bar, /Adding to:/); assert.match(bar, /Go to Shortlist/); assert.match(bar, /aria-haspopup="menu"/);
  assert.match(bar, /Escape/);
  assert.match(bar, /if \(!editor\)/, 'non-editors get a separate read-only branch without add wording');
  const picker = read('src/components/ProjectPickerDialog.jsx');
  assert.match(picker, /fetchPickable\(product\.id\)/); assert.match(picker, /NOT_IN_ANY_LIST_TEXT/); assert.match(picker, /role="dialog"/);
  const drawer = read('src/components/ShortlistDrawer.jsx');
  assert.match(drawer, /Review &amp; submit/); assert.match(drawer, /backToShortlistUrl\(projectNo\)/); assert.match(drawer, /aria-modal="true"/); assert.match(drawer, /Remove/); assert.match(drawer, /Nothing on the Shortlist yet/);
  assert.ok(!existsSync(new URL('src/components/SelectionTray.jsx', SHOWCASE)), 'the old tray is merged into the Shortlist drawer');
  const btn = read('src/components/PickButton.jsx');
  assert.match(btn, /Add to shortlist/); assert.match(btn, /✓ On your Shortlist/); assert.match(btn, /CONFIRMED_TEXT/);
  assert.ok(!/✓ Added/.test(btn), 'the small Added pill is replaced by the state text');
  for (const f of ['src/components/ProductCard.jsx', 'src/components/CompactProductCard.jsx']) assert.match(read(f), /<PickButton pick=\{pick\}/, f);
  assert.ok(!existsSync(new URL('src/components/AddToShortlistDialog.jsx', SHOWCASE)));
  for (const f of ['ProjectBar', 'ProjectPickerDialog', 'ShortlistDrawer', 'VariantFields', 'PickButton', 'ConfirmRemoveDialog']) assert.ok(!/dangerouslySetInnerHTML|innerHTML/.test(read(`src/components/${f}.jsx`)), f);
});
test('App: editors only (selection.edit), project from ?project= or the remembered one, hidden products never sent', { skip }, () => {
  const app = read('src/App.jsx');
  assert.match(app, /const editor = can\('selection\.edit'\)/);
  assert.match(app, /if \(!editor\) return can\('shortlist\.view'\) \? \{ \.\.\.base, mode: 'readonly'/, 'without selection.edit the state and the reason, no Add button');
  assert.match(app, /readStoredProject\(s\.user\?\.email\)/);
  assert.match(app, /resolveStoredProject\(stored, list\)/);
  assert.match(app, /if \(editor\) \{\s*const list = await refreshPickable\(\)/, 'the picking list is only asked for by editors');
  assert.match(app, /hidden: product\.hidden/);
  assert.match(app, /drawerOpen && projectNo/);
  assert.match(app, /window\.history\.replaceState/);
  assert.ok(!/localStorage\./.test(read('src/App.jsx')), 'storage only through picking.js');
});
