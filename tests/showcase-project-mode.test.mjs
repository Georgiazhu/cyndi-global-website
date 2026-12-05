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
  const start = css.indexOf('/* ======== Project mode');
  const pm = css.slice(start, css.indexOf('/* ======== The Portal\'s top navigation'));
  assert.match(pm, /background-color: #f6f7f9/);
  assert.match(pm, /--color-stone-900: #111418/);
  assert.match(css, /\.pm \.pick-add \{ background-color: #111418; border-color: #111418; color: #fff/);
  assert.match(css, /\.pm \.sc-state \{ color: #15803d; \}/);
  const rules = pm.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{/g, '').split('}').map((r) => r.split('{')[0].trim()).filter(Boolean);
  const loose = rules.filter((r) => !/(^|,\s*)(\.pm|body:has\(\.pm-embed\)|\.pm-embed|html:has\(\.pm\))/.test(r) && !r.split(',').every((p) => /\.pm|body:has\(\.pm-embed\)|html:has\(\.pm\)/.test(p)));
  assert.deepEqual(loose, [], 'every project-mode rule starts with .pm');
  assert.match(read('src/App.jsx'), /\$\{projectNo \? ' pm' : ''\}`\}>/);
});
test('top navigation: the Portal items in the Portal order for the role, line icons, ink underline on the current item, the Portal user block', { skip }, async () => {
  const nav = await import(new URL('src/components/PortalNav.jsx', SHOWCASE).href).catch(() => null);
  const src = read('src/components/PortalNav.jsx');
  const items = [...src.matchAll(/key: '([\w-]+)', label: '([^']+)', href: '([^']+)', icon: '(\w+)', any: \[([^\]]*)\]/g)].map((m) => [m[1], m[2], m[3], m[4], m[5]]);
  assert.deepEqual(items.map((i) => i[1]), ['Showcase', 'Projects', 'Purchase Orders', 'Requisitions', 'Inventory', 'Team'], 'same items, same order as the Portal');
  assert.deepEqual(items.map((i) => i[2]), ['/showcase/', '/portal/dashboard/', '/portal/dashboard/?view=purchase-orders', '/portal/dashboard/?view=requisitions', '/portal/dashboard/?view=inventory', '/portal/dashboard/?view=team']);
  assert.deepEqual(items.map((i) => i[3]), ['grid', 'folder', 'file', 'clip', 'box', 'users'], 'the Portal icons');
  assert.match(items[1][4], /shortlist\.view/); assert.match(items[2][4], /order\.view/); assert.match(items[3][4], /redemption\.manage.*delivery\.plan/); assert.match(items[4][4], /inventory\.view/); assert.match(items[5][4], /users\.manage/);
  assert.match(read('src/components/ShowcaseNav.jsx'), /<PortalNav caps=\{caps\} user=\{user\} onLogout=\{onLogout\} \/>/);
  const css = read('src/index.css');
  assert.match(css, /\.pn-item:hover, \.pn-item\.pn-active \{ border-bottom-color: #111418; \}/, 'thin ink underline, no orange');
  assert.ok(!/#C4763B|#e07a3a/i.test(css.slice(css.indexOf('/* ======== The Portal\'s top navigation'), css.indexOf('/* ======== Project mode: the project\'s own cover'))), 'no orange in the nav styles');
  assert.match(src, /Logout/); assert.match(src, /aria-current/);
  if (nav) {
    assert.deepEqual(nav.visibleItems(['shortlist.view', 'order.view']).map((i) => i.label), ['Showcase', 'Projects', 'Purchase Orders']);
    assert.deepEqual(nav.visibleItems([]).map((i) => i.label), ['Showcase']);
    assert.deepEqual(nav.visibleItems(['users.manage', 'inventory.view']).map((i) => i.label), ['Showcase', 'Inventory', 'Team']);
  }
});
test('project cover: the project\'s own information replaces the company cover; the original cover stays outside project mode; slim price notice', { skip }, () => {
  const app = read('src/App.jsx');
  assert.match(app, /projectNo && projectCtx\?\.status === 'ready' \? \(\s*<ProjectHero title=\{projectCtx\.title\} projectNo=\{projectNo\} company=\{projectCtx\.company\} stats=\{heroStats\} \/>\s*\) : \(\s*<ShowcaseHeader/, 'the old cover is the fallback outside project mode');
  for (const label of ['Delivery target', 'Products in this showcase', 'Categories', 'Your Shortlist', 'Curated by Cyndi']) assert.match(app, new RegExp(`label: '${label}'`), label);
  assert.match(app, /projectCtx\?\.publishedAt/); assert.match(app, /projectCtx\?\.neededBy/);
  const hero = read('src/components/ProjectHero.jsx');
  assert.match(hero, /Project Showcase/); assert.match(hero, /\[projectNo, company\]\.filter\(Boolean\)\.join\(' · '\)/); assert.match(hero, /s\.value\)/, 'empty tiles are left out');
  assert.match(hero, /Prices are indicative unit prices, pre-tax and pre-shipping, and may change without notice\./);
  assert.match(app, /<PriceNotice \/>/);
  assert.match(read('src/data/selection.js'), /neededBy: data\.project\.neededBy/);
});
test('Portal tokens in project mode: soft Out of stock pill with a dot, cool Image pending tile, no old warm colours left in the cards', { skip }, () => {
  const css = read('src/index.css');
  const pm = css.slice(css.indexOf('/* ======== Project mode: the project\'s own cover'));
  assert.match(pm, /\.pm \.sc-oos \{[^}]*background: #fef3f2; color: #b42318;[^}]*text-transform: none;/);
  assert.match(pm, /\.pm \.sc-oos::before \{[^}]*border-radius: 50%/);
  assert.match(pm, /\.pm \.sc-noimg \{ background-color: #f3f4f6;/);
  assert.match(read('src/components/ProductCard.jsx'), /className="sc-oos /);
  assert.match(read('src/components/ProductImage.jsx'), /sc-noimg/);
  assert.ok(!/Image pending[\s\S]{0,80}Image pending/.test(read('src/components/ProductImage.jsx')), 'the placeholder text is not doubled');
  assert.match(pm, /\.pm span\[class\*="bg-\[#e07a3a\]"\] \{ background-color: #9ca3af; \}/, 'feature bullets are grey');
  assert.match(pm, /\.pm button\[class\*="text-\[#b7410e\]"\]/, 'size-chart links are ink');
  const loose = pm.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{/g, '').split('}').map((r) => r.split('{')[0].trim()).filter(Boolean)
    .filter((r) => !r.split(',').every((p) => /\.pm|body:has\(\.pm\)|html:has\(\.pm\)|\.pn-/.test(p.trim())));
  assert.deepEqual(loose, [], 'every project-mode rule is scoped');
});
test('product detail: the image or the name always opens something (photographs, or the detail view when there are none), in project and public mode; the project detail has Shortlist controls and no cart', { skip }, () => {
  const card = read('src/components/ProductCard.jsx');
  assert.match(card, /const openImage = \(\) => \(gallery\.length \? onOpenGallery\?\.\(gallery, 0\) : onOpenDetail\?\.\(\)\)/, 'a product without photographs opens its detail, never a dead click');
  assert.match(card, /onClick=\{openImage\}\n\s+className="block w-full cursor-zoom-in/, 'the image button');
  assert.match(card, /onClick=\{openImage\}\n\s+\/>/, 'the placeholder tile');
  assert.match(card, /onClick=\{onOpenDetail\} className="sc-name-btn/, 'the product name opens the detail');
  const compact = read('src/components/CompactProductCard.jsx');
  assert.match(compact, /gallery\.length \? onOpenGallery\?\.\(gallery, 0\) : onOpenDetail\?\.\(\)/);
  assert.match(compact, /onClick=\{onOpenDetail\} className="sc-name-btn/);
  const app = read('src/App.jsx');
  assert.equal((app.match(/onOpenDetail=\{\(\) => setDetailProduct/g) || []).length, 2, 'both card types are wired in every mode');
  const dlgUse = app.slice(app.indexOf('<ProductDetailDialog'), app.indexOf('<GalleryModal'));
  assert.match(dlgUse, /pick=\{pickFor\(detailProduct\)\}/); assert.match(dlgUse, /canOrder=\{canOrder\}/); assert.match(dlgUse, /onAddToCart=\{canOrder \? handleAddToCart : undefined\}/);
  assert.match(app, /const canOrder = can\('order\.place'\) && !projectNo/, 'no cart in a project, also inside the detail');
  const dlg = read('src/components/ProductDetailDialog.jsx');
  assert.match(dlg, /role="dialog"/); assert.match(dlg, /aria-modal="true"/); assert.match(dlg, /e\.key === 'Escape'/); assert.match(dlg, /md:grid-cols-2/, 'two columns on a desktop, stacked on a narrow screen');
  assert.match(dlg, /<PickButton pick=\{pick\} variant=\{variant\} onDone=\{reset\} align="start" \/>/, 'the Shortlist action sits in the right column');
  assert.match(dlg, /sc-actions mt-auto/, 'the action area is at the bottom of the right column');
  assert.match(dlg, /pricing\.length > 0/, 'quantity prices only when the product carries them (price.view)');
  assert.match(dlg, /FEATURE_LIMIT/, 'long feature lists collapse');
  assert.ok(!/onOpenDetail=/.test(dlg), 'the name inside the dialog is plain text (no nested dialog)');
  assert.match(read('src/components/GalleryModal.jsx'), /z-\[130\]/, 'the lightbox stays above the detail dialog');
});

test('Shortlist action wording: Add to shortlist / Add <colour> · <size> × <qty> to shortlist, On your Shortlist (n pcs) with Add this variant, Remove and Open Shortlist; read-only shows the state and the reason', { skip }, async () => {
  const src = read('src/components/PickButton.jsx');
  assert.match(src, /Remove from shortlist/); assert.match(src, /Open Shortlist/); assert.match(src, /Add this variant/);
  assert.match(src, /pick\.mode !== 'add'/, 'the read-only and submitted states have no buttons');
  const app = read('src/App.jsx');
  assert.match(app, /mode: 'readonly'/); assert.match(app, /onOpenShortlist: \(\) => \{ setDetailProduct\(null\); setDrawerOpen\(true\) \}/);
  assert.match(app, /onRemove: \(\) => requestRemove\(/);
  for (const f of ['ProductCard', 'CompactProductCard']) assert.match(read(`src/components/${f}.jsx`), /<PickButton pick=\{pick\} variant=\{variant\} onDone=\{resetVariant\} \/>/, f);
  // the pure helpers: PickButton.jsx has JSX, so read their bodies out of the source and run them
  const grab = (name) => new RegExp(`export function ${name}[\\s\\S]*?\\n}\\n`).exec(src)[0].replace('export ', '');
  const { addLabel, stateText } = new Function(`${grab('addLabel')}\n${grab('stateText')}\nreturn { addLabel, stateText }`)();
  assert.equal(addLabel(null), 'Add to shortlist');
  assert.equal(addLabel({ catalogueColor: { name: 'Navy' }, size: 'L', qty: '25' }), 'Add Navy · L × 25 to shortlist');
  assert.equal(addLabel({ catalogueColor: { name: 'Navy' }, size: '', qty: '' }), 'Add Navy to shortlist');
  assert.equal(addLabel({ catalogueColor: null, size: 'M', qty: '' }), 'Add M to shortlist');
  assert.equal(addLabel({ catalogueColor: null, size: '', qty: '40' }), 'Add 40 pcs to shortlist');
  assert.equal(addLabel({ catalogueColor: { name: 'Navy' }, size: '', qty: '40' }), 'Add Navy × 40 to shortlist');
  assert.equal(stateText({ pcs: 41 }), '✓ On your Shortlist (41 pcs)');
  assert.equal(stateText({ pcs: 0 }), '✓ On your Shortlist');
});
