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
const adminPage = ['admin/projects.html', 'admin/project.html', 'admin/admin-mockups.js', 'admin/admin-orders-panel.js', 'admin/admin-project.js'].map((f) => read(f)).join('\n'); // the pages that replaced the old workbench
const newProjectJs = read('admin/admin-new-project.js');
const adminTabs = read('admin/project-tabs.js');
const tab = read('portal/dashboard/shortlist-tab.js');
const stripComments = (c) => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1');

// ---------------------------------------------------------------- D: Portal
const views = read('portal/dashboard/project-views.js');
test('portal: the old per-project Shortlist page and its picker are gone; a project step mounts the Shortlist tab', () => {
  assert.ok(!/id="view-shortlist"/.test(portal), 'old view removed');
  assert.ok(!/slPicker|slRows|slMeta|renderShortlistPicker|addPickedShortlist|removeShortlist|confirmShortlist/.test(portal), 'old picker code removed');
  assert.ok(!/openShortlist|openMockup/.test(portal), 'no per-project card buttons any more');
  assert.match(portal, /<section class="view" id="view-tab-shortlist"/);
  assert.match(views, /setView\(which === 'shortlist' \? 'tab-shortlist' : 'tab-mockups', \{ project: no, step: urlStep \|\| which \}\)/, 'the step page mounts the existing tab under the project header');
});
test('portal: clients cannot create projects: no new-project form, no create call, a note says Cyndi sets them up', () => {
  for (const id of ['npTitle', 'npBrief', 'npCategories', 'npQty', 'npNeededBy', 'npBudget', 'npCity', 'startPicking']) assert.doesNotMatch(portal, new RegExp(`id="${id}"`), id);
  assert.doesNotMatch(portal, /Start a new project|New project|createProject|postProject|showStartPicking/);
  assert.doesNotMatch(views, /method: 'POST'/);
  assert.equal((views.match(/'POST'/g) || []).length, (views.match(/'POST', '\/api\/portal\/dashboard\/', \{ action: '(confirmOrder|completeProject|acceptPrice|questionPrice)'/g) || []).length, 'the project pages write only confirmOrder, completeProject, acceptPrice and questionPrice; no create call');
  assert.match(views, /Projects are set up by Cyndi Global/);
  assert.match(tab, /Pick products in Showcase/);
  assert.match(tab, /Pick more products/);
  assert.match(tab, /Sizes and quantities are chosen later, when you place a purchase order\./);
});
test('portal: the Showcase step links to the Showcase with that project (the list stays Cyndi-curated; the app enforces it)', () => {
  assert.match(views, /T\.showcaseUrl\(no, stepUrl\(no, 'overview'\)\)/);
  assert.doesNotMatch(views, /\/showcase\/\?(?!project)/, 'always with the project');
});
test('portal: the Shortlist tab uses the real endpoints and the real field names', () => {
  const code = stripComments(tab);
  for (const needle of ['/api/client/shortlist', '/selection', "'/confirm'", "'/reopen'", "op: 'update'", "op: 'remove'", 'LINE_NOT_OFFERED', 'confirmedByName', 'legacyShortlist', 'notOffered']) assert.ok(code.includes(needle), needle);
  assert.match(code, /op\.colorIds/);
  assert.ok(!/priceSubtotal|unitPrice|qty|op\.size\b/.test(code), 'no quantity, size or price on the Shortlist');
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
test('admin: the old 01 Shortlist pane, its picker and the customer pool editor are gone; the old workbench is deleted', () => {
  assert.ok(!existsSync(new URL('admin/project-workbench.html', PUBLIC)) || !/id="poolCard"|<main/.test(read('admin/project-workbench.html')), 'the workbench page is only a redirect stub');
  assert.ok(!/>01 Shortlist</.test(adminPage));
  assert.ok(!/publishShortlist|saveShortlist|setStage/.test(adminPage));
  assert.ok(!/id="pushSL"|id="saveSL"|id="picker"|pickerFilter|Pick from/.test(adminPage));
  assert.ok(!/action:'publishShortlist'/.test(adminPage));
  assert.ok(!/poolCard|saveCustomerShowcase|resetCustomerShowcase/.test(adminPage), 'no pool editor (D30)');
  // close-legacy-gates: no "Create order" / "Confirm & push to client" / publishMockups any more; the fee editor of existing orders stays
  assert.ok(!/publishMockups|action:'createOrder'|id="saveMK"|id="pushMK"|Design mockups for client review|id="orderBtn"/.test(adminPage));
  assert.match(adminPage, /Earlier designs \(read-only/);
  assert.match(adminPage, /updateOrderPricing/);
});
test('admin: the New project drawer (the only way to create a project) has the step 1 fields and sends them with the create call', () => {
  for (const id of ['np-title', 'np-brief', 'np-city', 'np-qty', 'np-date', 'np-budget']) assert.match(newProjectJs, new RegExp(`id: '${id}'`), id);
  assert.match(newProjectJs, /action: 'createProject'/);
  assert.doesNotMatch(newProjectJs, /method: 'PATCH'/, 'no second write after the create');
  assert.match(newProjectJs, /out\.qtyEstimate = Number\(q\)/);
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
const pk = haveShowcase ? await import(new URL('src/data/picking.js', SHOWCASE).href) : null;
test('showcase app: ?project= and ?return= are read and validated; the back link is the Shortlist tab with the project', { skip: !haveShowcase }, () => {
  assert.deepEqual(sel.readProjectParams('?project=PRJ-26-001&return=shortlist'), { projectNo: 'PRJ-26-001', invalid: false, returnTo: 'shortlist', returnUrl: '/portal/dashboard/?project=PRJ-26-001&step=shortlist' });
  assert.deepEqual(sel.readProjectParams(''), { projectNo: '', invalid: false, returnTo: '', returnUrl: '' });
  // return= is a Portal project page path of THIS project, or the old value; anything else is dropped (no open redirect)
  const ret = (r, no = 'PRJ-26-001') => sel.readProjectParams(`?project=${no}&return=${encodeURIComponent(r)}`).returnUrl;
  assert.equal(ret('/portal/dashboard/?project=PRJ-26-001'), '/portal/dashboard/?project=PRJ-26-001');
  assert.equal(ret('/portal/dashboard/?project=PRJ-26-001&step=mockups'), '/portal/dashboard/?project=PRJ-26-001&step=mockups');
  for (const bad of ['/portal/dashboard/?project=PRJ-26-002', '//evil.test', 'https://evil.test/', '/portal/dashboard/?project=PRJ-26-001&step=x', '/portal/dashboard/?project=PRJ-26-001&x=1', 'javascript:alert(1)', '/admin/']) assert.equal(ret(bad), '', bad);
  assert.equal(sel.readProjectParams('?return=shortlist').returnUrl, '', 'no project, no return');
  for (const bad of ['?project=x', '?project=PRJ-26-1', '?project=<script>', '?project=../etc', '?project=PRJ-26-001%0A']) {
    const r = sel.readProjectParams(bad);
    assert.equal(r.projectNo, '', bad); assert.equal(r.invalid, true, bad);
  }
  assert.equal(sel.readProjectParams('?project=PRJ-26-001&return=//evil.test').returnTo, '');
  assert.equal(sel.backToShortlistUrl('PRJ-26-001'), '/portal/dashboard/?project=PRJ-26-001&step=shortlist');
  assert.equal(sel.backToProjectUrl('PRJ-26-001'), '/portal/dashboard/?project=PRJ-26-001');
});
test('showcase app: an add is one PUT with an add operation (product and note only), the revision of a draft, and no price or stock', { skip: !haveShowcase }, async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ ok: true, sheet: { status: 'draft', revision: 1, lines: [] } }) }; };
  await pk.pickProduct('PRJ-26-001', 'p1', 'logo left', 3);
  await pk.pickProduct('PRJ-26-001', 'p2');
  assert.equal(calls[0].url, '/api/client/projects/PRJ-26-001/selection');
  assert.equal(calls[0].init.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].init.body), { revision: 3, lines: [{ op: 'add', productId: 'p1', note: 'logo left' }] });
  assert.deepEqual(JSON.parse(calls[1].init.body), { lines: [{ op: 'add', productId: 'p2' }] });
  assert.equal(sel.addSelectionLine, undefined, 'the colour / size / quantity add is gone');
  assert.equal(calls[0].init.credentials, 'same-origin');
  // a malformed project number never reaches the URL unencoded
  await sel.fetchProjectShowcase('PRJ-26-001/../x');
  assert.equal(calls[2].url, '/api/client/projects/PRJ-26-001%2F..%2Fx/showcase');
});
test('showcase app: server refusals map to one plain sentence; a stale or confirmed sheet reloads the page data', { skip: !haveShowcase }, async () => {
  const fail = async (status, body) => {
    globalThis.fetch = async () => ({ ok: false, status, json: async () => body });
    try { await pk.pickProduct('PRJ-26-001', 'p1'); } catch (e) { return e; }
    assert.fail('should have thrown');
  };
  const stale = await fail(409, { error: 'x', code: 'STALE_VERSION', currentRevision: 5 });
  assert.equal(stale.currentRevision, 5);
  assert.deepEqual(Object.keys(sel.addErrorMessage(stale)), ['text', 'reload']);
  assert.equal(sel.addErrorMessage(stale).reload, true);
  const confirmed = sel.addErrorMessage(await fail(409, { error: 'x', code: 'NOT_DRAFT' }));
  assert.match(confirmed.text, /Submitted to Cyndi\. Reopen it in the Shortlist step to make changes\./);
  assert.match(sel.addErrorMessage(await fail(409, { error: 'x', code: 'NOT_IN_SHOWCASE' })).text, /off the Showcase/);
  assert.match(sel.addErrorMessage(await fail(409, { error: 'x', code: 'NO_PUBLISHED_SHOWCASE' })).text, /Ask Cyndi/);
  const denied = await fail(403, { error: 'x', code: 'NO_CAPABILITY' });
  assert.equal(denied.noCapability, true); assert.ok(!denied.authRequired, '403 NO_CAPABILITY is not a sign-out');
  assert.match(sel.addErrorMessage(denied).text, /Ask your company admin/);
  const out = await fail(401, { error: 'Please sign in' });
  assert.equal(out.authRequired, true);
});
test('showcase app: sources have the project bar, the picker, the tray, no raw HTML sinks and no retired helpers', { skip: !haveShowcase }, () => {
  const app = read('src/App.jsx', SHOWCASE);
  const bar = read('src/components/ProjectBar.jsx', SHOWCASE);
  assert.ok(!/Adding to:/.test(bar), 'no ADDING TO label'); assert.ok(!/Choose a project to start picking|CHOOSE_PROJECT_TEXT/.test(bar), 'no project picking on the Catalog');
  assert.ok(!existsSync(new URL('src/components/AddToShortlistDialog.jsx', SHOWCASE)), 'the colour / quantity dialog is gone');
  assert.ok(!existsSync(new URL('src/components/ProjectBanner.jsx', SHOWCASE)), 'the old banner is gone');
  assert.match(app, /readProjectParams\(window\.location\.search\)/);
  assert.ok(!/projects\.js|addToShortlist|createProject/.test(app), 'the old dashboard-action helpers are not used');
  assert.ok(!existsSync(new URL('src/data/projects.js', SHOWCASE)), 'retired helper file removed');
  for (const f of ['src/App.jsx', 'src/data/selection.js', 'src/data/picking.js', 'src/components/ProjectBar.jsx', 'src/components/AskCyndiDialog.jsx', 'src/components/ShortlistDrawer.jsx', 'src/components/AskCyndiButton.jsx', 'src/data/requests.js']) {
    assert.ok(!/dangerouslySetInnerHTML|innerHTML|eval\(/.test(read(f, SHOWCASE)), f);
  }
  const dialog = read('src/components/AskCyndiDialog.jsx', SHOWCASE);
  // no price or stock in the request dialog
  assert.ok(!/stock|unitPrice|formatAmount/i.test(dialog.replace(/\/\*[\s\S]*?\*\//g, '')));
  // the Catalog is browse-only: no cart and no "Your orders" UI (the server endpoints stay)
  assert.ok(!/canSeeOrders|OrdersView|OrderView/.test(app));
  assert.ok(!/onAddToCart|handleAddToCart|CartView/.test(app));
});
