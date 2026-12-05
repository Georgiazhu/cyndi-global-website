// Showcase app, project mode (phase 2): no cart or checkout, the Shortlist drawer replaces the cart, variant add from a card, embed mode,
// the Portal style scoped to .pm. Pure helpers are imported; components are checked as source text (no browser here).
// The Showcase app is a separate checkout: SHOWCASE_DIR points at it (default ../showcase/); without it these tests are skipped.
// Run: SHOWCASE_DIR=/path/to/showcase ~/.nvm/versions/node/v24.15.0/bin/node --test tests/showcase-project-mode.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
const SHOWCASE = process.env.SHOWCASE_DIR ? pathToFileURL(resolve(process.env.SHOWCASE_DIR) + sep) : new URL('../showcase/', import.meta.url);
const have = existsSync(new URL('src/data/selection.js', SHOWCASE)) && existsSync(new URL('src/components/ShortlistDrawer.jsx', SHOWCASE));
const skip = !have;
const read = (rel) => readFileSync(new URL(rel, SHOWCASE), 'utf8');
const sel = have ? await import(new URL('src/data/selection.js', SHOWCASE).href) : null;
const pk = have ? await import(new URL('src/data/picking.js', SHOWCASE).href) : null;
const ITEM = { productId: 'tee', colors: [{ id: 'black', name: 'Black' }, { id: 'navy', name: 'Navy' }], sizes: ['S', 'M', 'L'] };
test('variantFromChoice: the swatch is matched by id then by name; what was not chosen takes the first colour / size; no quantity is 1', { skip }, () => {
  assert.deepEqual(sel.variantFromChoice(ITEM, { colorIndex: 1, catalogueColor: { id: 'navy', name: 'Navy' }, size: 'M', qty: '40' }), { colorId: 'navy', size: 'M', qty: 40 });
  assert.deepEqual(sel.variantFromChoice(ITEM, { colorIndex: 1, catalogueColor: { name: 'Navy' }, size: '', qty: '' }), { colorId: 'navy', size: 'S', qty: 1 }, 'by name, first size, quantity 1');
  assert.deepEqual(sel.variantFromChoice(ITEM, { qty: '5' }), { colorId: 'black', size: 'S', qty: 5 }, 'no swatch: the first colour');
  assert.deepEqual(sel.variantFromChoice({ productId: 'pad', colors: [], sizes: [] }, { qty: '12' }), { qty: 12 }, 'no colours or sizes: nothing but the quantity');
  assert.deepEqual(sel.variantFromChoice(ITEM, { colorIndex: 0, catalogueColor: { id: 'zz', name: 'Zed' } }), { error: 'COLOUR' }, 'a colour that is not on the list is never guessed');
  assert.deepEqual(sel.variantFromChoice(ITEM, { size: 'XXL' }), { error: 'SIZE' });
  for (const q of ['0', '-1', '2.5', 'abc', '100001']) assert.deepEqual(sel.variantFromChoice(ITEM, { qty: q }), { error: 'QTY' }, q);
});
test('setLineQty: one update of one line with the draft revision; bad numbers never reach the network', { skip }, async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ ok: true, sheet: { status: 'draft', revision: 4, lines: [] } }) }; };
  await pk.setLineQty('PRJ-26-004', 3, 25, 4);
  assert.equal(calls[0].url, '/api/client/projects/PRJ-26-004/selection');
  assert.equal(calls[0].init.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].init.body), { revision: 4, lines: [{ op: 'update', lineNo: 3, qty: 25 }] });
  for (const [no, q] of [[0, 5], [3, 0], [3, 1.5], [3, 100001], ['3', 5]]) await assert.rejects(() => pk.setLineQty('PRJ-26-004', no, q, 4), { code: 'INVALID_INPUT' });
  assert.equal(calls.length, 1);
});
test('project mode has no cart: no cart, order or checkout controls, the Shortlist button and drawer take their place', { skip }, () => {
  const app = read('src/App.jsx');
  assert.match(app, /const canOrder = can\('order\.place'\) && !projectNo/, 'no Add to cart, Cart or Orders button in a project');
  assert.match(app, /const view = projectNo \? 'catalogue' : viewState/, 'the cart, order and orders pages cannot open in a project');
  assert.match(app, /shortlist=\{projectNo && projectCtx\?\.status === 'ready'/);
  assert.match(app, /drawerOpen && projectNo && projectCtx\?\.status === 'ready'/);
  assert.match(app, /editable=\{editor && !confirmed\}/, 'viewers and a submitted sheet get the read-only drawer');
  const nav = read('src/components/ShowcaseNav.jsx');
  assert.match(nav, /Shortlist \(\{shortlist\.count\}\)/);
  assert.match(nav, /\{canOrder && \(/, 'the cart button of the public page is unchanged');
  const drawer = read('src/components/ShortlistDrawer.jsx');
  assert.match(drawer, /Shortlist · \{projectNo\}/);
  assert.match(drawer, /Review &amp; submit/);
  assert.match(drawer, /est\. \$\{formatMoney\(t\.est\)\}/);
  assert.ok(!/checkout|shipping|payment|placeOrder/i.test(drawer.replace(/\/\*[\s\S]*?\*\//g, '')), 'no checkout in the Shortlist drawer');
  assert.match(drawer, /onQty\(l, n\)/); assert.match(drawer, /onRemove\(l\)/);
});
test('variant add: the card passes colour, size and quantity; plain add stays a product-only add; the server still decides', { skip }, () => {
  const app = read('src/App.jsx');
  assert.match(app, /variantFromChoice\(item, variant\)/);
  assert.match(app, /addSelectionLine\(no, \{ revision: rev, productId: product\.id, colorId: choice\.colorId, size: choice\.size, qty: choice\.qty, hidden: product\.hidden \}\)/);
  assert.match(app, /: await addProduct\(no, \{ productId: product\.id, revision: rev, hidden: product\.hidden \}\)/);
  assert.match(read('src/components/PickButton.jsx'), /Add this variant/);
  for (const f of ['ProductCard', 'CompactProductCard']) assert.match(read(`src/components/${f}.jsx`), /<VariantFields pick=\{pick\}/, f);
});
test('full-page project mode: a header bar with Back to PRJ-.., the title and number and a read-only mini stepper; no frame mode is left', { skip }, () => {
  const bar = read('src/components/ProjectBar.jsx');
  assert.match(bar, /<ProjectHeaderBar projectNo=\{projectNo\} title=\{ctx\.title\} steps=\{ctx\.steps\} backUrl=\{backUrl\} \/>/, 'read-only branch');
  assert.match(bar, /lead=\{<span[^>]*>Adding to:<\/span>\}/, 'editor branch keeps "Adding to:"');
  assert.match(bar, /Back to \{projectNo\}/, 'the way back is also there while the project loads or is not published');
  const head = read('src/components/ProjectHeaderBar.jsx');
  assert.match(head, /← Back to \{projectNo\}/); assert.match(head, /backUrl \|\| backToProjectUrl\(projectNo\)/);
  assert.match(head, /<ol className="pm-mini"/); assert.match(head, /Cyndi is working on this/);
  assert.ok(!/onClick|<button/.test(head), 'the stepper is read-only');
  const app = read('src/App.jsx');
  assert.match(app, /backUrl=\{params\.returnUrl\}/);
  assert.match(app, /fetchProjectOverview\(no\)/);
  for (const f of ['src/App.jsx', 'src/components/ShowcaseNav.jsx', 'src/components/ProjectBar.jsx', 'src/components/ShortlistDrawer.jsx', 'src/data/selection.js', 'src/index.css']) {
    assert.ok(!/embed|pm-embed|target="_top"/.test(read(f)), `${f}: the frame (embed) mode is gone`);
  }
  assert.match(read('src/components/ShortlistDrawer.jsx'), /editable && !canSubmit && /, 'the "only your company admin submits" note is for users who cannot submit');
  assert.match(app, /canSubmit=\{can\('selection\.confirm'\)\}/);
});
test('Portal style is scoped to project mode (.pm) so the public browse page keeps its look', { skip }, () => {
  const css = read('src/index.css');
  const pm = css.slice(css.indexOf('/* ======== Project mode'));
  assert.match(pm, /background-color: #f6f7f9/);
  assert.match(pm, /--color-stone-900: #111418/);
  assert.match(pm, /\.pm \.pick-btn\.pick-on \{ background-color: #111418/);
  const rules = pm.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{/g, '').split('}').map((r) => r.split('{')[0].trim()).filter(Boolean);
  const loose = rules.filter((r) => !/(^|,\s*)(\.pm|body:has\(\.pm-embed\)|\.pm-embed|html:has\(\.pm\))/.test(r) && !r.split(',').every((p) => /\.pm|body:has\(\.pm-embed\)|html:has\(\.pm\)/.test(p)));
  assert.deepEqual(loose, [], 'every project-mode rule starts with .pm');
  assert.match(read('src/App.jsx'), /\$\{projectNo \? ' pm' : ''\}`\}>/);
});
