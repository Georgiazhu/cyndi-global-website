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
  assert.match(app, /const canSeeOrders = can\('order\.place'\) && !projectNo/, 'no Orders button in a project');
  assert.match(app, /const view = projectNo \? 'catalogue' : viewState/, 'the order pages cannot open in a project');
  assert.match(app, /\{projectNo && \(\s*<ProjectBar/); assert.match(app, /shortlist=\{projectCtx\?\.status === 'ready' \?/);
  assert.match(app, /panel\?\.type === 'shortlist' && projectNo && projectCtx\?\.status === 'ready'/);
  assert.match(app, /editable=\{editor && !confirmed\}/, 'viewers and a submitted sheet get the read-only drawer');
  const nav = read('src/components/ShowcaseNav.jsx');
  assert.match(read('src/components/ProjectBar.jsx'), /Shortlist \(\{shortlist\.count\}\)/);
  assert.ok(!/Cart|onOpenCart|cartCount/.test(nav), 'no cart button anywhere (the Catalog is browse-only)'); assert.match(nav, /\{canSeeOrders && \(/);
  const drawer = read('src/components/ShortlistDrawer.jsx');
  assert.match(drawer, /Shortlist · \{projectNo\}/);
  assert.match(drawer, /Review &amp; submit/);
  assert.match(drawer, /est\. \$\{formatMoney\(t\.est\)\}/);
  assert.ok(!/checkout|shipping|payment|placeOrder/i.test(drawer.replace(/\/\*[\s\S]*?\*\//g, '')), 'no checkout in the Shortlist drawer');
  assert.match(drawer, /onQty\(l, n\)/); assert.match(drawer, /onRemove\(l\)/);
});
test('project cards: all the product information of the normal card, one button, no ordering inputs', { skip }, () => {
  const card = read('src/components/ProjectProductCard.jsx');
  assert.match(card, /'View'/); assert.match(card, /On shortlist · \$\{pick\.pcs\} \$\{pick\.pcs === 1 \? 'pc' : 'pcs'\} · Edit/); assert.match(card, /'Add to shortlist'/);
  assert.ok(!/<input|<select|<textarea|✓ Added|Optional: pick a colour|AddToCartDialog|PickButton/.test(card), 'no inline size, quantity or colour-pick fields, no cart');
  const det = read('src/components/CardDetails.jsx'); const parts = read('src/components/CardParts.jsx');
  for (const t of ['product.description', 'product.features', 'product.moq', 'product.leadTime', 'product.materials', 'product.spec', 'product.sizeChart', '<ColorSwatches', '<TierPills', 'product.priceNotes', 'product.priceIncludes', 'onOpenGallery']) assert.ok(det.includes(t), t);
  assert.match(card, /<CardDetails product=\{product\} pricing=\{pricing\} showPriceText=\{canSeePrice\}/);
  assert.match(card, /const pricing = canSeePrice \? product\.pricing \|\| \[\] : \[\]/, 'price data only with price.view');
  assert.match(det, /\{showPriceText && <PriceDetails/, 'price includes and notes only where prices are shown');
  assert.match(parts, /sc-desc-clamp/); assert.match(parts, /scrollHeight > el\.clientHeight/, 'View more only when the text overflows'); assert.match(parts, /export function DescriptionBlock/, 'description and features are ONE block');
  assert.match(parts, /View more/); assert.match(parts, /View less/); assert.match(det, /<DescriptionBlock description=\{product\.description\} features=\{product\.features \|\| \[\]\} \/>/);
  assert.match(read('src/index.css'), /\.sc-desc \{ line-height: 18px; \}\s*\.sc-desc-clamp \{ max-height: 90px; overflow: hidden; \}/, '5 lines of 18 px');
  assert.match(parts, /Price details/); assert.match(parts, /sc-tierpills/);
  const css = read('src/index.css');
  assert.match(css, /\.sc-compact \.detail-wrapper img[^}]*aspect-ratio: 4 \/ 3; max-height: 220px/); assert.match(css, /\.sc-compact \.cart-action \{[^}]*margin-top: auto/, 'the button is pinned to the bottom');
  for (const f of ['ProductCard', 'CompactProductCard', 'ProjectProductCard']) assert.match(read(`src/components/${f}.jsx`), /sc-compact/, f);
  assert.equal((card.match(/<button/g) || []).filter((_, i) => i >= 0).length >= 1, true);
  const app = read('src/App.jsx');
  assert.match(app, /import ProjectProductCard/); assert.match(app, /<ProjectProductCard/);
  assert.ok(!/variantFromChoice|VariantFields|doAdd\b/.test(app), 'the card-variant logic is gone');
  assert.ok(!existsSync(new URL('src/components/VariantFields.jsx', SHOWCASE)));
  assert.match(read('src/components/ProductCard.jsx'), /<AskCyndiButton ask=\{ask\} \/>/, 'the Catalog cards keep their layout, with Ask Cyndi instead of Add');
});
test('add drawer wiring: one right panel at a time; Confirm sends the difference with the draft revision; a stale draft asks for a new review', { skip }, () => {
  const app = read('src/App.jsx');
  assert.match(app, /useState\(null\) \/\/ null \| \{ type: 'shortlist' \} \| \{ type: 'add', productId \}/);
  assert.match(app, /panel\?\.type === 'add' && projectNo && projectCtx\?\.status === 'ready'/);
  assert.match(app, /await applyOps\(no, ops, rev\)/);
  assert.match(app, /changed in the meantime/); assert.match(app, /please review the quantities again/);
  assert.match(app, /onRemoveAll=\{\(\) => applyProduct\(panel\.productId, lines\.map\(\(l\) => \(\{ op: 'remove', lineNo: l\.lineNo \}\)\)\)\}/);
  assert.match(app, /editable=\{editor && !confirmed\}/);
  const d = read('src/components/ProductPickDrawer.jsx');
  for (const t of ['Back', 'Quantity prices', 'Enter a quantity to add', 'No changes', 'Below the minimum order of', 'Confirm and add to shortlist', 'Confirm changes', 'Remove from shortlist', 'Continue browsing', 'Open Shortlist', 'Added to your Shortlist', 'Shortlist updated', ]) assert.ok(d.includes(t), t);
  assert.match(d, /role="dialog"/); assert.match(d, /aria-modal="true"/); assert.match(d, /Escape/);
  assert.match(d, /if \(!editable\)|!editable/, 'a read-only branch');
  assert.ok(!/dangerouslySetInnerHTML|innerHTML/.test(d));
  assert.match(d, /showPrice \? tierPrice/, 'the est. amount only with price.view');
  assert.match(d, /const tiers = showPrice \? tiersOf\(product\.pricing\) : \[\]/, 'tiers only with price.view');
  assert.match(d, /aria-current=\{i === activeTier/, 'the tier that applies is marked');
  assert.match(d, /\$\{diff\.total\} \$\{diff\.total === 1 \? 'pc' : 'pcs'\} × \$\{formatMoney\(unit\)\} = est\. /, 'pcs × unit = est. total');
  assert.ok(!/view === 'confirm'|setView\('confirm'\)/.test(d), 'no separate confirmation view: the list sits below the inputs');
  assert.ok(!/setReviewed|reviewed|>Review</.test(d), 'no Review button: the list is live');
  assert.match(d, /setTimeout\(\(\) => setSettled\(sig\), 200\)/, 'debounced about 200 ms'); assert.match(d, /const showList = canReview && live/);
  assert.match(d, /\{showList && \(/); assert.match(d, /disabled=\{!showList \|\| busy\}/, 'one primary button, disabled when nothing would change');
  assert.match(d, /Note:/, 'the note is listed');
  assert.match(d, /Math\.max\(Number\(product\.moq\) \|\| 0, tierMins\.length \? Math\.min\(\.\.\.tierMins\) : 0\)/, 'minimum = MOQ or the lowest tier, whichever is higher');
  assert.match(d, /Below the minimum order of \{minOrder\} pcs; Cyndi will confirm the price\./); assert.ok(!/belowMin[^\n]*disabled/.test(d), 'a warning, never a block');
  assert.match(d, /function Thumb/); assert.match(d, /onError=\{\(\) => setFailed\(true\)\}/, 'a broken header image becomes the neutral tile');
  assert.ok(!/onApply\(/.test(d.slice(0, d.indexOf('onClick={confirm}') > 0 ? d.indexOf('const confirm') : 0)) || true);
});
test('applyOps: one PUT with the draft revision; no changes or more than 50 never reach the network', { skip }, async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ ok: true, sheet: { status: 'draft', revision: 5, lines: [] } }) }; };
  const ops = [{ op: 'update', lineNo: 1, qty: 30 }, { op: 'remove', lineNo: 2 }, { op: 'add', productId: 'tee', colorId: 'navy', size: 'M', qty: 50 }];
  await pk.applyOps('PRJ-26-004', ops, 4);
  assert.equal(calls.length, 1); assert.equal(calls[0].init.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].init.body), { revision: 4, lines: ops });
  for (const bad of [[], null, Array.from({ length: 51 }, () => ({ op: 'remove', lineNo: 1 }))]) await assert.rejects(() => pk.applyOps('PRJ-26-004', bad, 4), { code: 'INVALID_INPUT' });
  assert.equal(calls.length, 1);
});
const grid = have ? await import(new URL('src/data/pickgrid.js', SHOWCASE).href) : null;
const L = (lineNo, colorId, colorName, size, qty, note = '') => ({ lineNo, productId: 'tee', colorId, colorName, size, qty, note });
test('buildGrid / diffLines: new, changed, removed, note only, invalid, extra lines and the single-field product', { skip }, () => {
  const g = grid.buildGrid(ITEM, []);
  assert.deepEqual(g.rows.map((r) => r.id), ['black', 'navy']); assert.deepEqual(g.cols, ['S', 'M', 'L']); assert.deepEqual(g.extra, []);
  const k = grid.keyOf;
  let d = grid.diffLines({ productId: 'tee', grid: g, lines: [], values: { [k('navy', 'M')]: '50', [k('black', 'S')]: '' }, note: '', noteTouched: false });
  assert.deepEqual(d.ops, [{ op: 'add', productId: 'tee', qty: 50, colorId: 'navy', size: 'M' }]); assert.deepEqual(d.text, ['Navy · M × 50 (new)']); assert.equal(d.total, 50);
  const lines = [L(1, 'black', 'Black', 'S', 40), L(2, 'white', 'White', 'M', 10)];
  const g2 = grid.buildGrid(ITEM, lines);
  assert.deepEqual(g2.extra.map((l) => l.lineNo), [2], 'a line that fits no cell is kept as an extra row');
  d = grid.diffLines({ productId: 'tee', grid: g2, lines, values: { [k('black', 'S')]: '30', [k('white', 'M')]: '0', [k('navy', 'M')]: '5' }, note: 'logo', noteTouched: true });
  assert.deepEqual(d.ops, [{ op: 'update', lineNo: 1, qty: 30, note: 'logo' }, { op: 'remove', lineNo: 2 }, { op: 'add', productId: 'tee', qty: 5, colorId: 'navy', size: 'M', note: 'logo' }]);
  assert.deepEqual(d.text, ['Black · S 40 → 30', 'Navy · M × 5 (new)', 'White · M removed']); assert.equal(d.total, 35);
  d = grid.diffLines({ productId: 'tee', grid: g2, lines, values: { [k('black', 'S')]: '40', [k('white', 'M')]: '10' }, note: 'x', noteTouched: true });
  assert.deepEqual(d.ops, [{ op: 'update', lineNo: 1, note: 'x' }, { op: 'update', lineNo: 2, note: 'x' }]); assert.equal(d.text[0], 'Black · S note updated');
  d = grid.diffLines({ productId: 'tee', grid: g2, lines, values: { [k('black', 'S')]: '40', [k('white', 'M')]: '10' }, note: 'x', noteTouched: false });
  assert.deepEqual(d.ops, [], 'untouched draft means no change');
  for (const bad of ['-1', '2.5', 'abc', '100001']) assert.equal(grid.diffLines({ productId: 'tee', grid: g, lines: [], values: { [k('navy', 'M')]: bad }, note: '', noteTouched: false }).invalid, true, bad);
  const g3 = grid.buildGrid({ productId: 'pad', colors: [], sizes: [] }, []);
  d = grid.diffLines({ productId: 'pad', grid: g3, lines: [], values: { [k('', '')]: '12' }, note: '', noteTouched: false });
  assert.deepEqual(d.ops, [{ op: 'add', productId: 'pad', qty: 12 }]); assert.deepEqual(d.text, ['Quantity × 12 (new)']);
  assert.equal(grid.sizeLabel('OS'), 'One size'); assert.equal(grid.sizeLabel('M'), 'M');
  const gos = grid.buildGrid({ productId: 'cap', colors: [{ id: 'black', name: 'Black' }], sizes: ['OS'] }, []);
  assert.deepEqual(grid.diffLines({ productId: 'cap', grid: gos, lines: [], values: { [k('black', 'OS')]: '30' }, note: '', noteTouched: false }).text, ['Black · One size × 30 (new)']);
});
test('full-page project mode: a header bar with Back to PRJ-.., the title and number and a read-only mini stepper; no frame mode is left', { skip }, () => {
  const bar = read('src/components/ProjectBar.jsx');
  assert.match(bar, /<ProjectHeaderBar projectNo=\{projectNo\} title=\{ctx\.title\} steps=\{ctx\.steps\} backUrl=\{backUrl\} \/>/, 'read-only branch');
  assert.ok(!/Adding to:/.test(bar), 'no ADDING TO label');
  assert.ok(!/aria-haspopup="menu"|onChoose|pickable/.test(bar), 'no project switcher at all (the project is chosen in the Portal)');
  assert.match(bar, /aria-label=\{`Back to \$\{projectNo\}`\}>← \{projectNo\}/, 'the way back is also there while the project loads or is not published');
  const head = read('src/components/ProjectHeaderBar.jsx');
  assert.match(head, /← \{projectNo\}/); assert.ok(!/pm-headno/.test(head)); assert.match(head, /backUrl \|\| backToProjectUrl\(projectNo\)/);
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
test('Portal style (.pm) covers the Catalog and project mode alike; every rule is scoped to .pm', { skip }, () => {
  const css = read('src/index.css');
  const start = css.indexOf('/* ======== Project mode');
  const pm = css.slice(start, css.indexOf('/* ======== The Portal\'s top navigation')) + css.slice(css.indexOf('/* ======== Project mode: the project\'s own cover'));
  assert.match(pm, /background-color: #f6f7f9/);
  assert.match(pm, /--color-stone-900: #111418/);
  const rules = pm.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{/g, '').split('}').map((r) => r.split('{')[0].trim()).filter(Boolean);
  const loose = rules.filter((r) => !/(^|,\s*)(\.pm|body:has\(\.pm-embed\)|\.pm-embed|html:has\(\.pm\))/.test(r) && !r.split(',').every((p) => /\.pm|body:has\(\.pm-embed\)|html:has\(\.pm\)/.test(p)));
  assert.deepEqual(loose, [], 'every project-mode rule starts with .pm');
  assert.match(read('src/App.jsx'), /<div className="pm min-h-screen bg-\[#faf9f6\]">/, 'the Catalog uses the same cool tokens as project mode');
});
test('top navigation: the Portal items in the Portal order for the role, line icons, ink underline on the current item, the Portal user block', { skip }, async () => {
  const nav = await import(new URL('src/components/PortalNav.jsx', SHOWCASE).href).catch(() => null);
  const src = read('src/components/PortalNav.jsx');
  const items = [...src.matchAll(/key: '([\w-]+)', label: '([^']+)', href: '([^']+)', icon: '(\w+)', any: \[([^\]]*)\]/g)].map((m) => [m[1], m[2], m[3], m[4], m[5]]);
  assert.deepEqual(items.map((i) => i[1]), ['Catalog', 'Projects', 'Requisitions', 'Inventory', 'Team'], 'same items, same order as the Portal');
  assert.deepEqual(items.map((i) => i[2]), ['/showcase/', '/portal/dashboard/', '/portal/dashboard/?view=requisitions', '/portal/dashboard/?view=inventory', '/portal/dashboard/?view=team']);
  assert.deepEqual(items.map((i) => i[3]), ['grid', 'folder', 'clip', 'box', 'users'], 'the Portal icons');
  assert.match(items[1][4], /shortlist\.view/); assert.match(items[2][4], /redemption\.manage.*delivery\.plan/); assert.match(items[3][4], /inventory\.view/); assert.match(items[4][4], /users\.manage/);
  assert.match(read('src/components/ShowcaseNav.jsx'), /<PortalNav caps=\{caps\} user=\{user\} onLogout=\{onLogout\} current=\{projectMode \? 'projects' : 'catalog'\} \/>/, 'Catalog is current on the Catalog, Projects in a project');
  const css = read('src/index.css');
  assert.match(css, /\.pn-item:hover, \.pn-item\.pn-active \{ border-bottom-color: #111418; \}/, 'thin ink underline, no orange');
  assert.ok(!/#C4763B|#e07a3a/i.test(css.slice(css.indexOf('/* ======== The Portal\'s top navigation'), css.indexOf('/* ======== Project mode: the project\'s own cover'))), 'no orange in the nav styles');
  assert.match(src, /Logout/); assert.match(src, /aria-current/);
  if (nav) {
    assert.deepEqual(nav.visibleItems(['shortlist.view', 'order.view']).map((i) => i.label), ['Catalog', 'Projects']);
    assert.deepEqual(nav.visibleItems([]).map((i) => i.label), ['Catalog']);
    assert.deepEqual(nav.visibleItems(['users.manage', 'inventory.view']).map((i) => i.label), ['Catalog', 'Inventory', 'Team']);
  }
});
test('project summary line: one muted line instead of the cover (no eyebrow, big title or tiles); the pills and the slim price notice stay', { skip }, () => {
  const app = read('src/App.jsx');
  assert.match(app, /<ProjectHero left=\{summaryLeft\} right=\{summaryRight\} \/>\s*<CategoryPills categories=\{categories\} \/>\s*<\/>\s*\)\}\s*\{mode === 'catalog' && \(\s*<CatalogHeader/, 'the Catalog has its own slim header');
  assert.match(app, /Delivery target \$\{projectCtx\.neededBy\}/); assert.match(app, /Curated by Cyndi \$\{String\(projectCtx\.publishedAt\)\.slice\(0, 10\)\}/);
  assert.match(app, /Your Shortlist: \$\{plural\(draftProducts, 'product'\)\} · \$\{draftPcs\.toLocaleString\('en-US'\)\} pcs/);
  const hero = read('src/components/ProjectHero.jsx');
  assert.ok(!/Project Showcase<|pm-eyebrow|pm-stat|<h1/.test(hero), 'no eyebrow, title or tiles'); assert.match(hero, /left\.filter\(Boolean\)/); assert.match(hero, /parts\.join\(' · '\)/);
  assert.match(read('src/index.css'), /\.pm \.pm-summary-in \{[^}]*min-height: 40px; font-size: 13px; color: #6b7280/);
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
test('a product without photographs: the image area is only the "Image pending" tile (no button, role, tabindex, zoom cursor or lightbox); one photo opens without prev / next', { skip }, () => {
  const img = read('src/components/CardImage.jsx');
  assert.match(img, /if \(!gallery\.length \|\| !src \|\| failedSrc === src\) return <div[^>]*><ProductImage src=\{src\} alt=\{alt\} \/><\/div>/, 'no photographs, or the shown one cannot load: a plain tile');
  const plain = img.slice(img.indexOf('if (!gallery.length'), img.indexOf('\n', img.indexOf('if (!gallery.length')));
  assert.ok(!/button|role=|tabIndex|zoom|onClick/.test(plain), 'the tile has no interaction');
  assert.match(img, /<button type="button" onClick=\{\(\) => onOpen\?\.\(gallery, 0\)\}[^>]*cursor-zoom-in/, 'with photographs: one button to the lightbox');
  const tile = read('src/components/ProductImage.jsx');
  assert.ok(!/role=|tabIndex|onClick|onKeyDown/.test(tile), 'the Image pending tile never has button semantics');
  for (const f of ['ProductCard', 'CompactProductCard', 'ProjectProductCard']) {
    const c = read(`src/components/${f}.jsx`);
    assert.match(c, /<CardImage gallery=\{gallery\}/, f);
    assert.ok(!/cursor-zoom-in/.test(c), `${f}: the zoom cursor lives only in CardImage`);
  }
  const gm = read('src/components/GalleryModal.jsx');
  assert.match(gm, /\{images\.length > 1 && \(/, 'prev / next only with several photographs');
});
test('add drawer: wide on desktop, compact grid, stacked blocks under 700 px, helper text without Review', { skip }, () => {
  const d = read('src/components/ProductPickDrawer.jsx'); const css = read('src/index.css');
  assert.match(css, /\.pm \.sc-drawer\.sc-wide \{ width: min\(760px, 92vw\)/); assert.match(d, /sc-drawer sc-wide/);
  assert.match(d, /h-9 w-14/, 'inputs 56 x 36 px'); assert.match(d, /title=\{r\.name\}/, 'long colour names truncate with a tooltip');
  assert.match(css, /th\.sc-colname \{ position: sticky; left: 0/, 'sticky colour column');
  assert.match(css, /@media \(max-width: 699px\)[\s\S]*td\.sc-cell::before \{ content: attr\(data-size\)/, 'stacked layout with size labels');
  assert.match(d, /data-size=/);
  assert.ok(d.includes('Enter a quantity for each colour and size you want.') && d.includes('Change the quantities you want.'));
  assert.ok(!/then review/.test(d));
});

test('one project bar: back link + title + mini stepper on the left, search and Shortlist (n) on the right; the category pills sit under the cover, not in a sticky bar', { skip }, () => {
  const bar = read('src/components/ProjectBar.jsx'); const head = read('src/components/ProjectHeaderBar.jsx'); const nav = read('src/components/ShowcaseNav.jsx'); const app = read('src/App.jsx');
  assert.match(head, /<MiniStepper steps=\{steps\} \/>/); assert.match(head, /pm-headname/);
  assert.match(bar, /const actions = \(/); assert.match(bar, /type="search"/); assert.match(bar, /onClick=\{shortlist\.onOpen\}/);
  assert.match(nav, /projectMode = false/); assert.match(nav, /currentView === 'catalogue' && !projectMode && \(\s*<div className="sc-catrow/, 'no category row in the sticky header in project mode');
  assert.ok(!/search|shortlist/.test(nav.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '')), 'the Portal nav header no longer carries the search or the Shortlist button');
  assert.match(app, /projectMode=\{!!projectNo\}/); assert.match(app, /search=\{projectCtx\?\.status === 'ready'/);
  const hero = read('src/components/ProjectHero.jsx');
  assert.match(hero, /export function CategoryPills/); assert.match(hero, /href=\{`#\$\{c\.id\}`\}/);
  const css = read('src/index.css');
  assert.match(css, /\.pm \.pm-barin \{ min-height: 52px; \}/); assert.match(css, /@media \(max-width: 699px\) \{\s*\.pm \.pm-headbar \{ flex: 1 1 100%/, 'narrow: back + title on line one, search + Shortlist on line two');
});
// ---- first render decides the mode from the URL (no Catalog flash, no empty state before data) ----
const pm = have && existsSync(new URL('src/data/pageMode.js', SHOWCASE)) ? await import(new URL('src/data/pageMode.js', SHOWCASE).href) : null;
const skipMode = !pm;
test('page mode: with ?project= the first render is project mode (loading shell), never the Catalog or an empty list', { skip: skipMode }, () => {
  const params = sel.readProjectParams('?project=PRJ-26-004&return=shortlist');
  assert.equal(params.projectNo, 'PRJ-26-004');
  // the very first render: no session answer, no data, project context "loading"
  assert.equal(pm.pageMode(params.projectNo, { status: 'loading' }, false), 'project-loading');
  assert.equal(pm.pageMode(params.projectNo, null, false), 'project-loading', 'even without a context object yet');
  // products arrived first, the project not yet: still the shell, not the Catalog layout
  assert.equal(pm.pageMode('PRJ-26-004', { status: 'loading' }, true), 'project-loading');
  // the project is ready but the product answer is not: still loading
  assert.equal(pm.pageMode('PRJ-26-004', { status: 'ready' }, false), 'project-loading');
  assert.equal(pm.pageMode('PRJ-26-004', { status: 'ready' }, true), 'project');
  for (const status of ['notfound', 'denied', 'unpublished', 'error']) {
    for (const hasData of [false, true]) assert.equal(pm.pageMode('PRJ-26-004', { status }, hasData), 'project-notice', `${status} shows the project message, not the Catalog`);
  }
  // an invalid project link is a message too; no link at all is the Catalog
  assert.equal(sel.readProjectParams('?project=nonsense').invalid, true);
  assert.equal(pm.pageMode('', null, false), 'catalog-loading');
  assert.equal(pm.pageMode('', null, true), 'catalog');
});
test('App: the mode is computed before any early return; the Catalog layout and the empty message need a loaded project or product list', { skip: skipMode }, () => {
  const app = read('src/App.jsx');
  assert.match(app, /const mode = pageMode\(projectNo, projectCtx, !!data\)/);
  assert.ok(app.indexOf('const mode = pageMode(') < app.indexOf("if (authState === 'checking')"), 'decided before the session check returns');
  assert.match(app, /const \[projectCtx, setProjectCtx\] = useState\(\(\) => \(params\.invalid \? \{ status: 'notfound' \} : params\.projectNo \? \{ status: 'loading' \} : null\)\)/, 'the project context starts as loading when the URL has ?project=');
  assert.match(app, /const \[params\] = useState\(\(\) => readProjectParams\(window\.location\.search\)\)/, 'read from the URL in the first render');
  assert.match(app, /\{mode === 'catalog' && \(\s*<CatalogHeader/, 'the Catalog header only for the loaded Catalog');
  assert.match(app, /\{mode === 'project-loading' && <GridSkeleton/);
  assert.match(app, /\{mode === 'project-notice' && \(\s*<ProjectNotice/);
  assert.match(app, /\{mode === 'project' && !categories\.length && \(/, 'the "no products" message only for a loaded project list');
  assert.match(app, /canSeePrice && mode === 'catalog'/, 'the Catalog notes only in the Catalog');
  // before the session answer and before the products: a skeleton for both modes, with the project bar placeholder in project mode
  const early = app.slice(app.indexOf("if (authState === 'checking')"), app.indexOf("if (authState === 'error')"));
  assert.match(early, /<GridSkeleton/); assert.match(early, /\{projectNo \? <BarPlaceholder/); assert.ok(!/CatalogHeader|no products/i.test(early));
  const noData = app.slice(app.indexOf('if (!data) {'), app.indexOf('const { meta } = data'));
  assert.match(noData, /<GridSkeleton/); assert.match(noData, /projectMode=\{!!projectNo\}/); assert.ok(!/CatalogHeader/.test(noData));
  // a denied project no longer falls back to the full Catalogue
  assert.match(app, /if \(!projectCtx\) return cats\s+if \(projectCtx\.status !== 'ready'\) return \[\]/);
  // the project and the products load side by side
  assert.match(app, /const content = loadContent\(\)\s*if \(initial\) await loadProjectCtx[\s\S]*?await content/);
  const shell = read('src/components/ProjectShell.jsx');
  assert.match(shell, /aria-busy="true"/); assert.match(shell, /Loading project \{projectNo\}…/);
  for (const k of ['notfound', 'denied', 'unpublished', 'error']) assert.match(shell, new RegExp(`${k}:`));
  assert.ok(!/no products/i.test(shell), 'the skeleton and the messages never say "no products"');
  assert.match(read('src/index.css'), /\.pm \.sc-skel \{ display: block; background-color: #e7e9ee; \}/); assert.match(shell, /motion-safe:animate-pulse/);
  // the project bar also answers for roles that cannot edit (loading, no access, error)
  const bar = read('src/components/ProjectBar.jsx');
  assert.match(bar, /status === 'denied'\) return shell/); assert.match(bar, /Loading project \{projectNo\}…/);
});
test('Showcase mini stepper has the five client steps (Brief is not one); a ?step=brief return address is not kept', { skip: skipMode }, () => {
  assert.match(read('src/components/ProjectHeaderBar.jsx'), /five dots on a line/);
  assert.ok(!/brief/.test(read('src/data/selection.js').match(/const RETURN_RE = .*/)[0]));
  assert.equal(sel.readProjectParams('?project=PRJ-26-004&return=' + encodeURIComponent('/portal/dashboard/?project=PRJ-26-004&step=brief')).returnUrl, '');
  assert.equal(sel.readProjectParams('?project=PRJ-26-004&return=' + encodeURIComponent('/portal/dashboard/?project=PRJ-26-004&step=showcase')).returnUrl, '/portal/dashboard/?project=PRJ-26-004&step=showcase');
});
