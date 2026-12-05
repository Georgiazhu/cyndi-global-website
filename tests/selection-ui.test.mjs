// S3a wiring, UI parts D, E, F: string-level checks of the page shells and the pure helpers of the Showcase app.
// There is no browser here (no Playwright). Behaviour of the Shortlist tab and the admin tabs is covered in tests/tabs-shell.test.mjs.
// Run: node --test tests/selection-ui.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
const PUBLIC = new URL('../product-showcase/public/', import.meta.url);
// The Showcase app lives in its own repo: SHOWCASE_DIR points at its checkout (default: ../showcase/ next to the tests).
const SHOWCASE = process.env.SHOWCASE_DIR ? pathToFileURL(resolve(process.env.SHOWCASE_DIR) + sep) : new URL('../showcase/', import.meta.url);
const read = (rel, base = PUBLIC) => readFileSync(new URL(rel, base), 'utf8');
const portal = read('portal/dashboard/index.html');
const adminPage = read('admin/projects.html');
const adminTabs = read('admin/project-tabs.js');
const tab = read('portal/dashboard/shortlist-tab.js');
const stripComments = (c) => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1');

// ---------------------------------------------------------------- D: Portal
test('portal: the old per-project Shortlist page and its picker are gone; the project card opens the Shortlist tab', () => {
  assert.ok(!/id="view-shortlist"/.test(portal), 'old view removed');
  assert.ok(!/slPicker|slRows|slMeta|renderShortlistPicker|addPickedShortlist|removeShortlist|confirmShortlist/.test(portal), 'old picker code removed');
  assert.match(portal, /function openShortlist\(id\)\{[\s\S]*?'#shortlist\?project='\+encodeURIComponent\(id\)/);
  assert.match(portal, /<section class="view" id="view-tab-shortlist"/);
  assert.match(portal, /data-act="\$\{fn\}"/, 'the project card button still uses a data attribute, not an inline handler');
});
test('portal: the new-project form has the step 1 fields and posts to POST /api/client/projects', () => {
  for (const id of ['npTitle', 'npBrief', 'npCategories', 'npQty', 'npNeededBy', 'npBudget', 'npCity']) assert.match(portal, new RegExp(`id="${id}"`), id);
  assert.match(portal, /id="npNeededBy" type="date"/);
  assert.match(portal, /fetch\('\/api\/client\/projects',\{method:'POST'/);
  const create = portal.slice(portal.indexOf('async function createProject()'), portal.indexOf('async function createProject()') + 2600);
  assert.match(create, /body\.qtyEstimate=n/);
  assert.match(create, /body\.neededBy=neededBy/);
  assert.match(create, /body\.budgetNote=budgetNote/);
  assert.match(create, /body\.categories=categories/);
  assert.ok(!/action:'createProject'/.test(create), 'the legacy dashboard action is no longer used by the form');
  assert.ok(!/clientId|phase/.test(create), 'the company and the phase are never sent');
  // category checkboxes are built with the DOM API (text nodes), not with innerHTML
  const cats = portal.slice(portal.indexOf('async function loadNewProjectCategories'), portal.indexOf('function projectCard'));
  assert.ok(!/innerHTML/.test(cats));
  assert.match(cats, /createTextNode\(String\(c\.name\|\|id\)\)/);
});
test('portal: after creating a project a "Start picking products" prompt opens the Showcase with that project (DOM API only)', () => {
  assert.match(portal, /id="startPicking"/);
  const fn = portal.slice(portal.indexOf('function showStartPicking'), portal.indexOf('function highlightProject'));
  assert.match(fn, /Start picking products/);
  assert.match(fn, /'\/showcase\/\?project='\+encodeURIComponent\(projectNo\)\+'&return=shortlist'/);
  assert.ok(!/innerHTML/.test(fn), 'the project number is never put into markup');
  assert.match(fn, /\^PRJ-\\d\{2\}-\\d\{3,\}\$/, 'only a valid project number is used');
  assert.match(portal, /showStartPicking\(r\.projectNo\)/);
  assert.match(portal, /You then pick products from it in the Showcase\./);
  assert.ok(!/pick products from it in the Shortlist tab/.test(portal), 'the old hint is gone');
  assert.match(tab, /Pick products in Showcase/);
  assert.match(tab, /Pick more products/);
  assert.match(tab, /Check colour, size and quantity on every line/);
});
test('portal: the Shortlist tab uses the real endpoints and the real field names', () => {
  const code = stripComments(tab);
  for (const needle of ['/api/client/shortlist', '/selection', "'/confirm'", "'/reopen'", "op: 'update'", "op: 'remove'", 'LINE_NOT_OFFERED', 'confirmedByName', 'legacyShortlist', 'priceSubtotal', 'notOffered']) assert.ok(code.includes(needle), needle);
  assert.ok(!/contentHash: sheet\.contentHash, lines/.test(code), 'PUT no longer sends the old whole-sheet body');
  assert.ok(!/innerHTML|onclick=|onchange=/.test(code));
  assert.ok(!/\b(stock|inventory|onHand)\b/i.test(code), 'stock never in the Shortlist tab');
});
test('portal: preview data is not loaded by the page and uses the real response shapes', () => {
  assert.ok(!/preview-data/.test(portal));
  const pv = read('portal/dashboard/preview-data.js');
  assert.match(pv, /confirmedByName/);
  assert.match(pv, /LINE_NOT_OFFERED/);
  assert.match(pv, /\/api\\\/client\\\/projects\\\/\(\[\^\/\]\+\)\\\/showcase\$/);
});

// ---------------------------------------------------------------- E: admin
test('admin: the old 01 Shortlist pane, its picker and the customer pool editor are gone from the page', () => {
  assert.ok(!/>01 Shortlist</.test(adminPage));
  assert.ok(!/publishShortlist|saveShortlist|setStage/.test(adminPage));
  assert.ok(!/id="pushSL"|id="saveSL"|id="picker"|pickerFilter|Pick from/.test(adminPage));
  assert.ok(!/action:'publishShortlist'/.test(adminPage));
  assert.match(adminPage, /id="poolCard" hidden aria-hidden="true"/, 'pool editor hidden (D30)');
  // close-legacy-gates: the old 02 Mockup pane is read-only history that points to the Mockups tab; the 03 pane keeps only the fee editor
  // of existing orders (no "Create order", no "Confirm & push to client").
  assert.match(adminPage, /data-tab="2"[^>]*>02 Mockup</);
  assert.match(adminPage, /data-tab="3"[^>]*>03 Order & Activity</);
  assert.ok(!/publishMockups|action:'createOrder'|id="saveMK"|id="pushMK"|Design mockups for client review|Create order(?! for client)|id="orderBtn"/.test(adminPage));
  assert.match(adminPage, /Earlier designs \(read-only history\)/);
  assert.match(adminPage, /updateOrderPricing/);
});
test('admin: the create form has the step 1 fields and saves them through the project edit route', () => {
  for (const id of ['newQty', 'newNeededBy', 'newBudget', 'newCats', 'newCity', 'newBrief']) assert.match(adminPage, new RegExp(`id="${id}"`), id);
  assert.match(adminPage, /method:'PATCH'/);
  assert.match(adminPage, /'\/api\/admin\/projects\/'\+encodeURIComponent\(r\.projectNo\)/);
  assert.match(adminPage, /qtyEstimate=n/);
});
test('admin tabs: Showcase and Shortlist use the real routes; Shortlist stays read-only', () => {
  for (const needle of ["'/showcase'", "'/showcase/items'", "'/showcase/publish'", "'/showcase/unpublish'", "'/showcase/from-legacy'", "'/selection'", '/api/admin/shortlists?']) assert.ok(adminTabs.includes(needle), needle);
  const shortlist = adminTabs.slice(adminTabs.indexOf('function shortlistPanel'), adminTabs.indexOf('// ---------- Mockups'));
  assert.ok(!/'(POST|PUT|PATCH|DELETE)'/.test(shortlist), 'the Shortlist panel never writes');
  assert.match(adminTabs, /confirmedByName/);
});

// ---------------------------------------------------------------- F: Showcase app
const haveShowcase = existsSync(new URL('src/data/selection.js', SHOWCASE));
const sel = haveShowcase ? await import(new URL('src/data/selection.js', SHOWCASE).href) : null;
test('showcase app: ?project= and ?return= are read and validated; the back link is the Shortlist tab with the project', { skip: !haveShowcase }, () => {
  assert.deepEqual(sel.readProjectParams('?project=PRJ-26-001&return=shortlist'), { projectNo: 'PRJ-26-001', invalid: false, returnTo: 'shortlist' });
  assert.deepEqual(sel.readProjectParams(''), { projectNo: '', invalid: false, returnTo: '' });
  for (const bad of ['?project=x', '?project=PRJ-26-1', '?project=<script>', '?project=../etc', '?project=PRJ-26-001%0A']) {
    const r = sel.readProjectParams(bad);
    assert.equal(r.projectNo, '', bad); assert.equal(r.invalid, true, bad);
  }
  assert.equal(sel.readProjectParams('?project=PRJ-26-001&return=//evil.test').returnTo, '');
  assert.equal(sel.backToShortlistUrl('PRJ-26-001'), '/portal/dashboard/#shortlist?project=PRJ-26-001');
});
test('showcase app: an add is one PUT with an add operation, the revision of a draft, and no price or stock', { skip: !haveShowcase }, async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ ok: true, sheet: { status: 'draft', revision: 1, lines: [] } }) }; };
  await sel.addSelectionLine('PRJ-26-001', { revision: 3, productId: 'p1', colorId: 'black', size: 'M', qty: 24 });
  await sel.addSelectionLine('PRJ-26-001', { productId: 'p2', qty: 1 });
  assert.equal(calls[0].url, '/api/client/projects/PRJ-26-001/selection');
  assert.equal(calls[0].init.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].init.body), { revision: 3, lines: [{ op: 'add', productId: 'p1', qty: 24, colorId: 'black', size: 'M' }] });
  assert.deepEqual(JSON.parse(calls[1].init.body), { lines: [{ op: 'add', productId: 'p2', qty: 1 }] });
  assert.equal(calls[0].init.credentials, 'same-origin');
  // a malformed project number never reaches the URL unencoded
  await sel.fetchProjectShowcase('PRJ-26-001/../x');
  assert.equal(calls[2].url, '/api/client/projects/PRJ-26-001%2F..%2Fx/showcase');
});
test('showcase app: server refusals map to one plain sentence; a stale or confirmed sheet reloads the page data', { skip: !haveShowcase }, async () => {
  const fail = async (status, body) => {
    globalThis.fetch = async () => ({ ok: false, status, json: async () => body });
    try { await sel.addSelectionLine('PRJ-26-001', { productId: 'p1', qty: 1 }); } catch (e) { return e; }
    assert.fail('should have thrown');
  };
  const stale = await fail(409, { error: 'x', code: 'STALE_VERSION', currentRevision: 5 });
  assert.equal(stale.currentRevision, 5);
  assert.deepEqual(Object.keys(sel.addErrorMessage(stale)), ['text', 'reload']);
  assert.equal(sel.addErrorMessage(stale).reload, true);
  const confirmed = sel.addErrorMessage(await fail(409, { error: 'x', code: 'NOT_DRAFT' }));
  assert.match(confirmed.text, /Selection confirmed\. Reopen it in Shortlist to make changes\./);
  assert.match(sel.addErrorMessage(await fail(409, { error: 'x', code: 'NOT_IN_SHOWCASE' })).text, /off the Showcase/);
  assert.match(sel.addErrorMessage(await fail(409, { error: 'x', code: 'DUPLICATE_LINE' })).text, /already on the Shortlist/);
  assert.match(sel.addErrorMessage(await fail(400, { error: 'x', code: 'INVALID_COLOUR' })).text, /Ask Cyndi/);
  const denied = await fail(403, { error: 'x', code: 'NO_CAPABILITY' });
  assert.equal(denied.noCapability, true); assert.ok(!denied.authRequired, '403 NO_CAPABILITY is not a sign-out');
  assert.match(sel.addErrorMessage(denied).text, /Ask your company admin/);
  const out = await fail(401, { error: 'Please sign in' });
  assert.equal(out.authRequired, true);
});
test('showcase app: sources have the project bar, the picker, the tray, no raw HTML sinks and no retired helpers', { skip: !haveShowcase }, () => {
  const app = read('src/App.jsx', SHOWCASE);
  const bar = read('src/components/ProjectBar.jsx', SHOWCASE);
  assert.match(bar, /Adding to:/); assert.match(bar, /Go to Shortlist/); assert.match(bar, /Choose a project to start picking|CHOOSE_PROJECT_TEXT/);
  assert.ok(!existsSync(new URL('src/components/AddToShortlistDialog.jsx', SHOWCASE)), 'the colour / quantity dialog is gone');
  assert.ok(!existsSync(new URL('src/components/ProjectBanner.jsx', SHOWCASE)), 'the old banner is gone');
  assert.match(app, /readProjectParams\(window\.location\.search\)/);
  assert.ok(!/projects\.js|addToShortlist|createProject/.test(app), 'the old dashboard-action helpers are not used');
  assert.ok(!existsSync(new URL('src/data/projects.js', SHOWCASE)), 'retired helper file removed');
  for (const f of ['src/App.jsx', 'src/data/selection.js', 'src/data/picking.js', 'src/components/ProjectBar.jsx', 'src/components/ProjectPickerDialog.jsx', 'src/components/SelectionTray.jsx', 'src/components/PickButton.jsx']) {
    assert.ok(!/dangerouslySetInnerHTML|innerHTML|eval\(/.test(read(f, SHOWCASE)), f);
  }
  const dialog = read('src/components/PickButton.jsx', SHOWCASE);
  // no price or stock in the dialog (the Shortlist holds a purchase quantity)
  assert.ok(!/stock|unitPrice|formatAmount/i.test(dialog.replace(/\/\*[\s\S]*?\*\//g, '')));
  // the cart and the order views are still wired (shared storefront account behaviour unchanged)
  assert.match(app, /canOrder = can\('order\.place'\)/);
  assert.match(app, /onAddToCart=\{canOrder \? handleAddToCart : undefined\}/);
});
