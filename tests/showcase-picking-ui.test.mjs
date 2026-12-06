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
const rq = have && existsSync(new URL('src/data/requests.js', SHOWCASE)) ? await import(new URL('src/data/requests.js', SHOWCASE).href) : null;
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
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  assert.equal(pk.readStoredProject('ana@client.test', broken), '');
  assert.equal(pk.storeProject('ana@client.test', 'PRJ-26-004', broken), false);
});
test('Ask Cyndi helpers: the remembered project is preselected only while it is open, "Requested on" lines per product, malformed rows dropped', { skip }, () => {
  const projects = [{ projectNo: 'PRJ-26-006', title: 'Newest' }, { projectNo: 'PRJ-26-004', title: 'Autumn' }];
  assert.equal(rq.preselectProject(projects, 'PRJ-26-004'), 'PRJ-26-004');
  assert.equal(rq.preselectProject(projects, 'PRJ-26-009'), 'PRJ-26-006', 'a closed or unknown remembered project falls back to the newest open one');
  assert.equal(rq.preselectProject([], 'PRJ-26-004'), '');
  const state = rq.normaliseRequestable({ projects: [...projects, { projectNo: '<b>' }, null], requests: [
    { id: 1, projectNo: 'PRJ-26-004', productId: 'p7', createdAt: '2026-12-05T09:00:00.000Z' }, { projectNo: 'x', productId: 'p7' }, { projectNo: 'PRJ-26-006', productId: 5 }] });
  assert.deepEqual(state.projects.map((p) => p.projectNo), ['PRJ-26-006', 'PRJ-26-004']);
  assert.deepEqual(rq.requestsFor('p7', state), [{ projectNo: 'PRJ-26-004', title: 'Autumn', date: '2026-12-05' }]);
  assert.deepEqual(rq.requestsFor('p1', state), []);
  assert.equal(rq.REQUEST_NOTE_MAX, 300);
  assert.match(rq.requestErrorMessage({ code: 'ALREADY_REQUESTED' }), /already been requested/);
});
test('Ask Cyndi requests: GET and POST /api/client/product-requests; a note over 300 characters or a bad project never reaches the network', { skip }, async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ ok: true, request: { id: 3 }, projects: [], requests: [] }) }; };
  await rq.fetchRequestable();
  assert.equal(calls[0].url, '/api/client/product-requests'); assert.equal(calls[0].init.credentials, 'same-origin');
  await rq.sendProductRequest({ projectNo: 'PRJ-26-004', productId: 'p7', note: '  mugs ' });
  assert.equal(calls[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].init.body), { projectNo: 'PRJ-26-004', productId: 'p7', note: 'mugs' });
  await rq.sendProductRequest({ projectNo: 'PRJ-26-004', productId: 'p7', note: '' });
  assert.deepEqual(JSON.parse(calls[2].init.body), { projectNo: 'PRJ-26-004', productId: 'p7' });
  for (const bad of [{ projectNo: 'x', productId: 'p7' }, { projectNo: 'PRJ-26-004', productId: '' }, { projectNo: 'PRJ-26-004', productId: 'p7', note: 'x'.repeat(301) }]) {
    await assert.rejects(rq.sendProductRequest(bad), (e) => e.code === 'INVALID_INPUT');
  }
  assert.equal(calls.length, 3);
  globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: 'x', code: 'NO_CAPABILITY' }) });
  await assert.rejects(rq.fetchRequestable(), (e) => e.noCapability === true);
});
test('add, note and remove requests: one request each with the draft revision; products only; the Catalog-side add helpers are gone', { skip }, async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ ok: true, sheet: { status: 'draft', revision: 2, lines: [] } }) }; };
  await pk.removeProduct('PRJ-26-004', [4, 7], 3);
  assert.equal(calls[0].url, '/api/client/projects/PRJ-26-004/selection');
  assert.equal(calls[0].init.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].init.body), { revision: 3, lines: [{ op: 'remove', lineNo: 4 }, { op: 'remove', lineNo: 7 }] });
  await assert.rejects(pk.removeProduct('PRJ-26-004', [], 3), /Nothing to remove/);
  await pk.pickProduct('PRJ-26-004', 'p1', '  logo left  ', 3);
  assert.deepEqual(JSON.parse(calls[1].init.body), { revision: 3, lines: [{ op: 'add', productId: 'p1', note: 'logo left' }] }, 'no colour, size or quantity');
  await pk.pickProduct('PRJ-26-004', 'p2', '', 3);
  assert.deepEqual(JSON.parse(calls[2].init.body).lines, [{ op: 'add', productId: 'p2' }]);
  await pk.setLineNote('PRJ-26-004', 4, 'navy', 3);
  assert.deepEqual(JSON.parse(calls[3].init.body).lines, [{ op: 'update', lineNo: 4, note: 'navy' }]);
  await assert.rejects(pk.pickProduct('PRJ-26-004', 'p1', 'n'.repeat(301), 3), { code: 'INVALID_INPUT' });
  await assert.rejects(pk.setLineNote('PRJ-26-004', 0, 'x', 3), { code: 'INVALID_INPUT' });
  assert.equal(calls.length, 4);
  assert.equal(pk.setLineQty, undefined, 'no quantity on the Shortlist');
  for (const gone of ['addProduct', 'fetchPickable', 'resolveStoredProject', 'clearStoredProject', 'CHOOSE_PROJECT_TEXT']) assert.equal(pk[gone], undefined, gone);
});
test('selected products helper: products still on the list and not hidden, one row per product with all its line numbers', { skip }, () => {
  const sheet = { status: 'draft', revision: 2, lines: [
    { lineNo: 1, productId: 'p1', name: 'Hoodie', image: '/h.png', qty: 1, note: '' },
    { lineNo: 2, productId: 'p3', name: 'Tote', image: '', qty: 1, note: '' },
    { lineNo: 3, productId: 'p1', name: 'Hoodie', image: '/h.png', qty: 20, note: '' }, // an old two-line product (before 0025): asked first
    { lineNo: 4, productId: 'p5', name: 'Gone', image: '', qty: 1, note: '' },
    { lineNo: 5, productId: 'p6', name: 'Hidden', image: '', qty: 1, note: '' },
    { lineNo: 6, productId: '12', name: 'Mug', image: '', qty: 1, note: 'logo left' },
  ] };
  const items = [{ productId: 'p1' }, { productId: 'p3' }, { productId: 'p6', hidden: true }, { productId: '12', name: 'Mug' }];
  const rows = pk.selectedProducts(sheet, items);
  assert.deepEqual(rows.map((r) => [r.productId, r.lineNos, r.needsConfirm]), [['p1', [1, 3], true], ['p3', [2], false], ['12', [6], true]]);
  assert.equal(rows[0].name, 'Hoodie'); assert.equal(rows[0].image, '/h.png');
  assert.deepEqual(pk.selectedProducts(null, items), []);
  assert.equal(pk.removalNeedsConfirm([{ note: '' }]), false, 'a plain line goes at once');
  assert.equal(pk.removalNeedsConfirm([{ note: 'logo left' }]), true, 'a note would be lost: ask first');
  assert.deepEqual(Object.keys(pk.linesByProduct(sheet)).sort(), ['12', 'p1', 'p3', 'p5', 'p6']);
});
test('texts of the owner decision are exact', { skip }, () => {
  assert.equal(sel.CONFIRMED_TEXT, 'Submitted to Cyndi. Reopen it in the Shortlist step to make changes.');
});
test('components: project bar, Shortlist drawer; the Catalog cards carry "Ask Cyndi to add to a project" and no Add / cart button', { skip }, () => {
  const bar = read('src/components/ProjectBar.jsx');
  assert.ok(!/Adding to:|aria-haspopup="menu"|Choose a project to start picking/.test(bar), 'no project switcher on the Catalog');
  assert.match(bar, /if \(!editor\)/, 'non-editors get a separate read-only branch without add wording');
  assert.match(bar, /if \(!projectNo\) return null \/\/ the Catalog has no project bar/);
  for (const gone of ['ProjectPickerDialog', 'PickButton', 'AddToCartDialog', 'CartView', 'ShowcaseHeader', 'SelectionTray', 'AddToShortlistDialog']) assert.ok(!existsSync(new URL(`src/components/${gone}.jsx`, SHOWCASE)), gone);
  assert.ok(!existsSync(new URL('src/data/cart.js', SHOWCASE)), 'no cart storage');
  const drawer = read('src/components/ShortlistDrawer.jsx');
  assert.match(drawer, /Review &amp; submit/); assert.match(drawer, /backToShortlistUrl\(projectNo\)/); assert.match(drawer, /aria-modal="true"/); assert.match(drawer, /Remove/); assert.match(drawer, /Nothing on the Shortlist yet/);
  for (const f of ['src/components/ProductCard.jsx', 'src/components/CompactProductCard.jsx']) {
    const card = read(f);
    assert.match(card, /<AskCyndiButton ask=\{ask\} \/>/, f);
    assert.ok(!/Add to cart|Add to shortlist|PickButton|AddToCartDialog|onAddToCart|canOrder/.test(card), `${f}: no cart and no shortlist button`);
  }
  assert.match(read('src/components/AskCyndiButton.jsx'), /Ask Cyndi to add to a project/); assert.match(read('src/components/AskCyndiButton.jsx'), /`Requested on \$\{r\.date\} · \$\{r\.title\}`/);
  const dlg = read('src/components/AskCyndiDialog.jsx');
  for (const t of ['Ask Cyndi to add to a project', 'Send request', 'maxLength={REQUEST_NOTE_MAX}', 'preselectProject(projects, remembered)', 'role="dialog"', 'aria-modal="true"', 'Escape']) assert.ok(dlg.includes(t), t);
  for (const f of ['ProjectBar', 'ShortlistDrawer', 'ProductPickDrawer', 'ProjectProductCard', 'ConfirmRemoveDialog', 'AskCyndiDialog', 'AskCyndiButton', 'ProductCard', 'CompactProductCard']) assert.ok(!/dangerouslySetInnerHTML|innerHTML/.test(read(`src/components/${f}.jsx`)), f);
});
test('App: the Catalog is browse-only for every role; Ask Cyndi only with selection.edit; project mode only from ?project=', { skip }, () => {
  const app = read('src/App.jsx');
  assert.match(app, /const editor = can\('selection\.edit'\)/);
  assert.match(app, /if \(projectNo \|\| !editor \|\| !requestable \|\| isHiddenProduct\(product\)\) return undefined/, 'no Ask button without selection.edit, never for a hidden product');
  assert.match(app, /if \(!projectNo \|\| projectCtx\?\.status !== 'ready' \|\| !can\('shortlist\.view'\)\) return undefined/, 'no picking button on the Catalog');
  assert.match(app, /const projectNo = params\.projectNo/, 'only ?project= opens project mode; the remembered project never does');
  assert.ok(!/resolveStoredProject|fetchPickable|refreshPickable|ProjectPickerDialog|addProduct\(/.test(app));
  assert.match(app, /pickProduct\(no, panel\.productId, note, rev\)/, 'the project-mode add sends the product and the note only');
  assert.match(app, /else if \(editor\) await refreshRequestable\(\)/, 'the request list is only asked for by editors');
  assert.match(app, /remembered=\{readStoredProject\(user\?\.email\)\}/);
  assert.match(app, /panel\?\.type === 'shortlist' && projectNo/);
  assert.ok(!/CartView|AddToCart|placeOrder|handleCheckout|handleAddToCart|cartCount|loadCart|View cart|onAddToCart/.test(app), 'no cart, checkout or order placement');
  for (const card of [/<CompactProductCard[\s\S]*?ask=\{askFor\(product\)\}/, /<ProductCard[\s\S]*?ask=\{askFor\(product\)\}/]) assert.match(app, card);
  assert.ok(!/localStorage\./.test(app), 'storage only through picking.js');
});
