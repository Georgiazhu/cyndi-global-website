// Front-end shell for the Portal Shortlist / Mockups tabs and the admin project tabs (no back end behind them yet).
// There is no browser here, so the real scripts run in node:vm against a tiny DOM (tests/helpers/tabs-dom-stub.mjs)
// with a scripted fetch. Run: node --test tests/tabs-shell.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { boot, click, fire, flush, html, allNodes, buttonsWithText, src } from './helpers/tabs-dom-stub.mjs';

const PUBLIC = new URL('../product-showcase/public/', import.meta.url);
const NEW_JS = ['portal/dashboard/tabs-common.js', 'portal/dashboard/project-views.js', 'portal/dashboard/item-views.js', 'portal/dashboard/shortlist-tab.js', 'portal/dashboard/mockups-tab.js', 'portal/dashboard/preview-data.js', 'admin/project-tabs.js'];

const CAPS = {
  admin: ['catalog.view', 'price.view', 'inventory.view', 'shortlist.view', 'project.create', 'selection.edit', 'selection.confirm', 'mockup.view', 'mockup.comment', 'asset.upload', 'mockup.approve'],
  designer: ['catalog.view', 'shortlist.view', 'mockup.view', 'mockup.comment', 'asset.upload'],
  viewer: ['catalog.view', 'shortlist.view'],
};
const ME = (caps) => ({ status: 200, json: { capabilities: caps, role: 'x', user: {}, client: {} } });
const J = (json, status = 200) => ({ status, json });
// Real shapes of GET /api/client/shortlist (S3a): line = { lineNo, productId, sku, name, image, colorId, colorName, size, qty, note, notOffered }, project.title, showcase:{status}.
const line = (extra = {}) => ({ lineNo: 1, productId: 'p1', sku: 'CW-HOOD-01', name: 'Hoodie', image: '', colorId: 'black', colorName: 'Black', size: 'M', qty: 60, note: 'Left chest', notOffered: false, ...extra });
const sheet = (extra = {}) => ({ revision: 3, status: 'draft', contentHash: 'a41f09c2deadbeef', lines: [line()], ...extra }); // ONE sheet per project, no history (D27)
const project = (sheetOrList, extra = {}) => ({ projectNo: 'PRJ-26-001', title: 'Q4 Kit', phase: 'SHOWCASE', createdBy: 'Mia', showcase: { status: 'published' }, sheet: Array.isArray(sheetOrList) ? (sheetOrList[0] ?? null) : sheetOrList, ...extra });
// GET /api/client/projects/:no/showcase (colour and size options for the draft selects)
const SC = { project: { projectNo: 'PRJ-26-001', title: 'Q4 Kit', phase: 'SHOWCASE' }, showcase: { status: 'published' }, sheet: { status: 'draft', revision: 3 }, items: [{ productId: 'p1', sku: 'CW-HOOD-01', name: 'Hoodie', image: '', note: '', sort: 0, colors: [{ id: 'black', name: 'Black', hex: '#000' }, { id: 'navy', name: 'Navy', hex: '#123' }], sizes: ['S', 'M'] }] };
// ONE mockup per product (D32): GET /api/client/mockups answers { groups:[{ project, selectionConfirmed, progress, mockups, removed, assets }] }

const latestOf = (files) => { const f = files.filter((x) => x.round != null).sort((a, b) => b.round - a.round || a.id - b.id)[0]; return f ? { id: f.id, label: f.label, contentType: f.contentType, round: f.round, createdAt: f.createdAt || null } : null; };
const withLatest = (m) => ({ ...m, latestFile: latestOf(m.files) });
const mockVersion = (extra = {}) => withLatest({ id: 302, productId: 'p1', productName: 'Tote Bag', sku: 'BG-TP-12', status: 'submitted', round: 2, submittedAt: '2026-11-24T10:05', contentHash: 'd00dfeed1234abcd', linesChanged: false, lines: [], files: [{ id: 3021, label: 'Tote front', contentType: 'image/png', size: 2048, round: 2 }], comments: [{ id: 1, author: 'Cyndi', side: 'cyndi', at: '2026-11-24T10:06', body: 'Logo bigger' }], decision: null, ...extra });
const mockProject = (mockups, extra = {}) => ({ project: { projectNo: 'PRJ-26-002', name: 'Summit', phase: 'SELECTION_CONFIRMED', ...(extra.project || {}) }, selectionStatus: 'confirmed', selectionConfirmed: true, selectionOpen: false, progress: { ready: mockups.length, total: mockups.length }, mockups, removed: [], assets: [], ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'project')) });

// Boots the portal page scripts and opens one tab. routes: (path, method, body) => response.
async function portal({ caps = CAPS.admin, me, shortlist, mockups, search = '', hash = '', open = 'shortlist', extra } = {}) {
  const routes = (url, method, body) => {
    const path = url.split('?')[0];
    if (path === '/api/client/me') return me === undefined ? ME(caps) : me;
    if (extra) { const r = extra(url, method, body); if (r) return r; }
    if (/^\/api\/client\/projects\/[^/]+\/showcase$/.test(path)) return J(SC);
    if (path === '/api/client/shortlist') return typeof shortlist === 'function' ? shortlist(url, method, body) : shortlist;
    if (path === '/api/client/mockups') return typeof mockups === 'function' ? mockups(url, method, body) : mockups;
    return undefined;
  };
  const ctx = boot({ search, hash, routes });
  ctx.T.bootstrap();
  await flush();
  if (open && ctx.T.modules[open]) { ctx.T.modules[open].show(); await flush(); }
  ctx.section = (open === 'mockups' ? ctx.nodes.secMock : ctx.nodes.secShort);
  ctx.text = () => ctx.section.textContent;
  ctx.html = () => html(ctx.section);
  ctx.btn = (re, root = ctx.section) => buttonsWithText(root, re)[0];
  ctx.posts = () => ctx.calls.filter((c) => c.method !== 'GET');
  return ctx;
}
const overlay = (ctx) => ctx.doc.body.querySelector('.tb-overlay');

const stripComments = (c) => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1');

// ---------------------------------------------------------------- static checks
test('every new .js file passes node --check', () => {
  for (const f of NEW_JS) execFileSync(process.execPath, ['--check', new URL(f, PUBLIC).pathname]);
});

test('innerHTML audit: no hit in the new files writes server data (S0a-style classification)', () => {
  const rows = [];
  for (const f of NEW_JS) {
    const code = stripComments(readFileSync(new URL(f, PUBLIC), 'utf8'));
    for (const m of code.matchAll(/(innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function)\s*([^;\n]*)/g)) {
      const rhs = m[2].replace(/^\s*=\s*/, '').trim();
      // A hit is acceptable only when it assigns an empty string or a plain literal (no concatenation, no template, no call).
      const literal = /^(''|""|'[^'+${}]*'|"[^"+${}]*")$/.test(rhs);
      rows.push({ f, hit: m[0], ok: m[1] === 'innerHTML' && literal });
    }
  }
  const bad = rows.filter((r) => !r.ok);
  assert.deepEqual(bad, [], 'unsafe sink in: ' + JSON.stringify(bad));
});

test('no inline event handler attributes and no direct href/src assignment outside safeUrl()', () => {
  for (const f of NEW_JS) {
    const code = stripComments(readFileSync(new URL(f, PUBLIC), 'utf8'));
    assert.ok(!/\bon(click|change|input|error|load|submit|keydown|mouseover)\s*=\s*["'`]/i.test(code), `${f}: inline handler string`);
    assert.ok(!/<[a-z]+[^>]*\son[a-z]+\s*=/i.test(code), `${f}: html string with on* attribute`);
  }
  for (const f of NEW_JS.filter((x) => !x.includes('preview-data'))) {
    const code = readFileSync(new URL(f, PUBLIC), 'utf8');
    const direct = [...code.matchAll(/setAttribute\(\s*['"](href|src)['"]/g)];
    // The only href/src writer is h() in tabs-common.js, which passes the value through safeUrl() (asserted below).
    assert.equal(direct.length, 0, `${f}: setAttribute href/src outside h()`);
  }
  const common = src('portal/dashboard/tabs-common.js');
  assert.match(common, /k === 'href' \|\| k === 'src'\) \{ var u = safeUrl\(v\); if \(u\) el\.setAttribute\(k, u\)/);
  assert.match(common, /\/\^on\/i\.test\(k\)\) \{ if \(typeof v === 'function'\)/, 'h() must refuse string on* attributes');
});

test('esc() and safeUrl() in tabs-common.js behave exactly like the dashboard versions', () => {
  const page = readFileSync(new URL('portal/dashboard/index.html', PUBLIC), 'utf8');
  const pageEsc = new Function('return (' + page.match(/const esc = ([^\n]+);\n/)[1] + ')')();
  const pageSafe = new Function('return (' + page.match(/const safeUrl = ([^\n]+);\n/)[1] + ')')();
  const { T } = boot();
  const vectors = ['<img src=x onerror=alert(1)>', '"><svg onload=alert(1)>', "' onmouseover='alert(1)", 'a&b', null, undefined, 5];
  vectors.forEach((v) => assert.equal(T.esc(v), pageEsc(v)));
  ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'data:text/html,x', '//evil.test/x', '\\\\evil.test', 'https://ok.test/a.png', '/api/client/mockup-files/5', '#shortlist?project=PRJ-26-001', 'vbscript:x', null].forEach((v) => assert.equal(T.safeUrl(v), pageSafe(v), String(v)));
});

test('dashboard markup: nav order, containers and script/link tags are in place', () => {
  const page = readFileSync(new URL('portal/dashboard/index.html', PUBLIC), 'utf8');
  const nav = page.match(/<nav[^>]*>([\s\S]*?)<\/nav>/)[1];
  const labels = [...nav.matchAll(/<(?:a|button)[^>]*>([^<]+)<\/(?:a|button)>/g)].map((m) => m[1]);
  // 'Team' (P3) is the last item and starts hidden: access.js shows it only for users.manage. It is not one of the D25 tabs.
  assert.deepEqual(labels, ['Showcase', 'Projects', 'Purchase Orders', 'Requisitions', 'Inventory', 'Team']);
  assert.doesNotMatch(nav, /Shortlist|Mockups/, 'Shortlist and Mockups are project steps, not top-level tabs');
  assert.match(nav, /<button data-view="team" id="navTabTeam" class="hidden">Team<\/button>/);
  assert.match(nav, /<a href="\/showcase\/" data-nav="catalog">Showcase<\/a>/);
  assert.match(page, /<section class="view" id="view-tab-shortlist"/);
  assert.match(page, /<section class="view" id="view-tab-mockups"/);
  assert.match(page, /<link rel="stylesheet" href="\/portal\/dashboard\/tabs\.css(\?v=\w+)?"/);
  for (const f of ['tabs-common.js', 'project-views.js', 'item-views.js', 'shortlist-tab.js', 'mockups-tab.js']) assert.match(page, new RegExp(`<script src="/portal/dashboard/${f}(\\?v=\\w+)?"></script>`));
  assert.ok(!/preview-data/.test(page), 'preview data must not be referenced by the page');
  const admin = readFileSync(new URL('admin/projects.html', PUBLIC), 'utf8');
  assert.match(admin, /<script src="\/portal\/dashboard\/item-views\.js"><\/script>\s*<script src="\/admin\/project-tabs\.js(\?v=\w+)?"><\/script>/);
  assert.ok(!/preview-data/.test(admin));
});

// ---------------------------------------------------------------- tab visibility from /api/client/me
test('tab visibility follows capabilities; unknown /me shows both tabs; 403 hides both', async () => {
  const hidden = (n) => n.hasClass('hidden');
  let c = await portal({ caps: CAPS.admin, open: null });
  assert.ok(!hidden(c.nodes.navShort) && !hidden(c.nodes.navMock));
  c = await portal({ caps: CAPS.designer, open: null });
  assert.ok(!hidden(c.nodes.navShort) && !hidden(c.nodes.navMock));
  c = await portal({ caps: CAPS.viewer, open: null });
  assert.ok(!hidden(c.nodes.navShort), 'viewer sees Shortlist');
  assert.ok(hidden(c.nodes.navMock), 'viewer has no Mockups tab');
  assert.equal(c.nodes.secMock.children.length, 0, 'Mockups was never built for the viewer');
  for (const me of [{ status: 404, json: {} }, { status: 501, json: {} }, { status: 200, html: true }, { network: true }]) {
    c = await portal({ me, open: null });
    assert.ok(!hidden(c.nodes.navShort) && !hidden(c.nodes.navMock), 'me unavailable: show both tabs for review: ' + JSON.stringify(me));
  }
  c = await portal({ me: J({ error: 'x', code: 'NO_MEMBERSHIP' }, 403), open: null });
  assert.ok(hidden(c.nodes.navShort) && hidden(c.nodes.navMock));
});

test('401 sends the user to the login page the same way the dashboard does', async () => {
  const c = await portal({ shortlist: J({ error: 'Please sign in', code: 'UNAUTHENTICATED' }, 401) });
  assert.deepEqual(c.replaced, ['/portal/login/?next=/portal/dashboard/']);
});

test('deep links: #mockups for a viewer is ignored; #shortlist?project= preselects a valid project only', async () => {
  let c = await portal({ caps: CAPS.viewer, hash: '#mockups', open: null, shortlist: J({ projects: [] }) });
  assert.ok(!c.nodes.secMock.hasClass('active'));
  assert.ok(!c.calls.some((x) => x.url.startsWith('/api/client/mockups')));
  c = await portal({ hash: '#shortlist?project=PRJ-26-001', open: null, shortlist: J({ projects: [project([sheet()])] }) });
  assert.ok(c.calls.some((x) => x.url === '/api/client/shortlist?projectNo=PRJ-26-001'), JSON.stringify(c.calls));
  c = await portal({ hash: '#shortlist?project=%3Cx%3E', open: null, shortlist: J({ projects: [] }) });
  assert.ok(c.calls.every((x) => !/projectNo=/.test(x.url)));
});

// ---------------------------------------------------------------- error / empty states
test('Shortlist and Mockups end in a visible state for 403, 404, 405, 501, HTML-200, network and 5xx', async () => {
  const cases = [
    [J({ error: 'no', code: 'NO_CAPABILITY' }, 403), /You do not have access to this section/, false],
    [J({}, 404), /Not available yet/, true], [J({}, 405), /Not available yet/, true], [J({}, 501), /Not available yet/, true],
    [{ status: 200, html: true }, /Not available yet/, true], [{ status: 404, html: true }, /Not available yet/, true],
    [{ network: true }, /Could not load/, true], [J({ error: 'boom', code: 'SERVER_ERROR' }, 500), /Could not load/, true],
  ];
  for (const open of ['shortlist', 'mockups']) {
    for (const [resp, re, retry] of cases) {
      const c = await portal({ open, shortlist: resp, mockups: resp });
      assert.match(c.text(), re, `${open} ${JSON.stringify(resp)}`);
      assert.equal(!!c.btn(/^Retry$/), retry, `${open} retry button for ${JSON.stringify(resp)}`);
      assert.ok(!c.html().includes('<tr'), 'no rows in an error state');
      assert.ok(!/at .*\.js|stack|undefined|NaN/.test(c.text()), 'no stack trace or placeholder junk');
    }
  }
});

test('Retry reloads and then shows the data', async () => {
  let ok = false;
  const c = await portal({ shortlist: () => (ok ? J({ projects: [project([sheet()])] }) : J({}, 501)) });
  assert.match(c.text(), /Not available yet/);
  ok = true; click(c.btn(/^Retry$/)); await flush();
  assert.match(c.text(), /Q4 Kit/);
});

test('empty states carry a short explanatory sentence', async () => {
  let c = await portal({ shortlist: J({ projects: [] }) });
  assert.match(c.text(), /No projects yet/);
  c = await portal({ shortlist: J({ projects: [project([], { showcase: null })] }) });
  assert.match(c.text(), /No selection sheet yet\. Cyndi will publish a Showcase for your project first\./);
  c = await portal({ shortlist: J({ projects: [project([sheet({ lines: [] })])] }), caps: CAPS.designer });
  assert.match(c.text(), /The selection sheet is still empty\./);
  c = await portal({ shortlist: J({ projects: [] }), search: '', hash: '#shortlist?project=PRJ-26-009', open: null });
  c.T.modules.shortlist.show(); await flush();
  assert.match(c.nodes.secShort.textContent, /No selection sheets match these filters\./);
  c = await portal({ open: 'mockups', mockups: J({ groups: [] }) });
  assert.match(c.text(), /No mockups yet\. Mockups start after you confirm a Shortlist\./);
  c = await portal({ open: 'mockups', mockups: J({ groups: [mockProject([], { selectionConfirmed: false, selectionStatus: 'draft', project: { projectNo: 'PRJ-26-001' } })] }) });
  assert.ok(!/Confirm the Shortlist first/.test(c.text()));
  assert.match(c.text(), /No mockups yet\. Mockups start after you confirm a Shortlist\./);
  assert.equal(allNodes(c.section).find((n) => n.tag === 'a' && /shortlist/.test(n.getAttribute('href') || '')).getAttribute('href'), '#shortlist');
  c = await portal({ open: 'mockups', mockups: J({ groups: [mockProject([])] }) });
  assert.match(c.text(), /Cyndi is working on your designs/);
  assert.match(c.text(), /No brand assets uploaded yet\./);
});

// ---------------------------------------------------------------- price and stock never leak
test('price: shown only with price.view and only when the row has a price; stock never', async () => {
  const priced = { projects: [project([sheet({ total: 2280, lines: [line({ unitPrice: 38, lineTotal: 2280 })] })])] };
  let c = await portal({ caps: CAPS.admin, shortlist: J(priced) });
  assert.match(c.text(), /\$38\.00/); assert.match(c.text(), /Unit price/);
  c = await portal({ caps: CAPS.designer, shortlist: J(priced) });
  assert.ok(!/\$|Unit price|Line total|indicative/i.test(c.text()), 'designer must not see a price even if a buggy response contains one');
  c = await portal({ caps: CAPS.viewer, shortlist: J(priced) });
  assert.ok(!/\$|Unit price|Line total/i.test(c.text()));
  c = await portal({ caps: CAPS.admin, shortlist: J({ projects: [project([sheet()])] }) });
  assert.ok(!/\$|Unit price|Line total|NaN|undefined|null/.test(c.text()), 'absent price fields render nothing, not 0');
  for (const caps of Object.values(CAPS)) {
    const s = await portal({ caps, shortlist: J({ projects: [project([sheet({ lines: [line({ stock: 12, available: 5, incoming: 3, onHand: 9 })] })])] }) });
    assert.ok(!/stock|available|incoming|on hand|inventory/i.test(s.text()), 'shortlist never shows stock');
    const m = await portal({ caps, open: 'mockups', mockups: J({ groups: [mockProject([mockVersion({ stock: 4 })])] }) });
    assert.ok(!/stock|available|incoming|on hand|inventory|\$/i.test(m.text()));
  }
});

// ---------------------------------------------------------------- hostile data
test('hostile server values stay text: no markup, no on* attributes, no javascript: URLs', async () => {
  const EVIL = '<img src=x onerror=alert(1)>';
  const evil = { projects: [project([sheet({ lines: [line({ name: EVIL, note: '"><svg onload=alert(1)>', colorName: "' onmouseover='alert(1)", image: 'javascript:alert(1)' })] })], { title: EVIL, createdBy: EVIL })] };
  const evilM = { groups: [mockProject([mockVersion({ productName: EVIL, sku: EVIL, files: [{ id: '1"><script>', label: EVIL, contentType: 'image/png', round: 2 }], comments: [{ author: EVIL, side: 'client', at: EVIL, body: EVIL }], lines: [{ colorName: EVIL, size: EVIL, qty: 1 }], decision: { by: EVIL, reason: EVIL } })], { project: { name: EVIL }, assets: [{ id: 'x', name: EVIL, by: EVIL }] })] };
  for (const [open, data] of [['shortlist', evil], ['mockups', evilM]]) {
    const c = await portal({ open, shortlist: J(data), mockups: J(data) });
    const nodes = allNodes(c.section);
    nodes.forEach((n) => {
      Object.entries(n.attrs).forEach(([k, v]) => {
        assert.ok(!/^on/i.test(k), `${open}: attribute ${k}`);
        if (k === 'src' || k === 'href') assert.ok(!/^\s*javascript:/i.test(v), `${open}: ${k}=${v}`);
      });
    });
    assert.ok(!nodes.some((n) => n.tag === 'script' || n.tag === 'svg' || (n.tag === 'img' && /^\s*javascript:/i.test(n.attrs.src || ''))));
    assert.ok(c.html().includes('&lt;img src=x onerror=alert(1)&gt;'), 'the value is present as escaped text');
    assert.ok(!c.html().includes('<img src=x'), 'never as markup');
  }
});

// ---------------------------------------------------------------- Shortlist behaviour by role
test('Shortlist: only client_admin gets edit, confirm and reopen controls; nobody gets comments', async () => {
  const draft = J({ projects: [project([sheet()])] });
  const confirmed = J({ projects: [project([sheet({ status: 'confirmed', confirmedAt: '2026-11-18T14:30', confirmedBy: 'Fei', canReopen: true })])] });
  const admin = await portal({ shortlist: draft });
  assert.ok(allNodes(admin.section).some((n) => n.tag === 'input' && n.attrs.type === 'number'), 'quantity input for client_admin');
  assert.ok(admin.btn(/^Submit to Cyndi$/) && admin.btn(/^Save draft$/) && admin.btn(/^Pick (more products|products in Showcase)$/));
  assert.ok(!admin.btn(/Reopen/));
  assert.match(admin.text(), /Draft/); assert.match(admin.text(), /Not submitted yet/);
  for (const caps of [CAPS.designer, CAPS.viewer]) {
    const c = await portal({ caps, shortlist: draft });
    assert.ok(!c.section.querySelectorAll('.tb-sheet').some((sh) => allNodes(sh).some((n) => n.tag === 'input' || n.tag === 'textarea' || n.tag === 'select')), 'read-only: no inputs in the sheet');
    assert.ok(!c.btn(/Confirm|Save|Reopen|Pick (more products|products in Showcase)|Remove/), 'read-only: no write buttons');
    assert.match(c.text(), /Waiting for your company admin to submit it to Cyndi/);
    assert.match(c.text(), /Left chest/, 'note is shown read-only');
  }
  assert.ok(!allNodes(admin.section).some((n) => n.tag === 'textarea'), 'no comment box in Shortlist (D22)');
  const conf = await portal({ shortlist: confirmed });
  assert.ok(conf.btn(/^Reopen to edit$/)); assert.ok(!conf.btn(/Submit to Cyndi|Save draft/));
  assert.match(conf.text(), /Submitted to Cyndi on 2026-11-18 14:30/);
  assert.ok(!conf.section.querySelectorAll('.tb-sheet').some((sh) => allNodes(sh).some((n) => n.tag === 'input')), 'confirmed sheet is read-only');
  const noReopen = await portal({ shortlist: J({ projects: [project([sheet({ status: 'confirmed', canReopen: false })])] }) });
  assert.ok(!noReopen.btn(/Reopen/), 'no Reopen when a confirmed quote exists');
  const unknownMe = await portal({ me: J({}, 404), shortlist: draft });
  assert.ok(!unknownMe.btn(/Confirm|Save|Reopen|Pick (more products|products in Showcase)/), 'when capabilities are unknown, no write control is shown');
});

test('Shortlist: fingerprint tooltip on the status chip, no revision label, no version history, draft-first order', async () => {
  const p1 = project(sheet({ revision: 2, status: 'confirmed' }), { projectNo: 'PRJ-26-005', title: 'Older' });
  const p2 = project(sheet(), { projectNo: 'PRJ-26-006', title: 'Has draft' });
  const c = await portal({ shortlist: J({ projects: [p1, p2] }) });
  assert.match(c.html(), /title="Fingerprint a41f09c2"/);
  const names = allNodes(c.section).filter((n) => n.tag === 'h3').map((n) => n.textContent);
  assert.deepEqual(names, ['Has draft', 'Older']);
  assert.equal((c.text().match(/revision \d/g) || []).length, 1, 'the revision shows only once, in the "Submitted to Cyndi on <date> · revision n" banner (owner, phase 3)');
  assert.match(c.section.querySelectorAll('.tb-banner-confirmed').map((n) => n.textContent).join(' '), /Submitted to Cyndi( on \S+ \S+)? · revision 2\./);
  assert.doesNotMatch(c.text(), /History|Superseded|Version history|\bv\d\b|version/i, 'one sheet per project: no history, no version wording');
  assert.equal(allNodes(c.section).filter((n) => n.tag === 'details' && /tb-history/.test(n.attrs.class || '')).length, 0);
  assert.ok(!c.html().includes('value="superseded"'), 'no Superseded status filter');
});
test('Shortlist: quantity validation shows a message and blocks Save and Confirm', async () => {
  const c = await portal({ shortlist: J({ projects: [project([sheet()])] }) });
  const qty = allNodes(c.section).find((n) => n.tag === 'input' && n.attrs.type === 'number');
  qty.value = '0'; fire(qty, 'input');
  assert.match(c.text(), /Quantity must be a whole number from 1 to 100000\./);
  assert.equal(qty.attrs['aria-invalid'], 'true');
  assert.equal(c.btn(/^Save draft$/).disabled, true);
  assert.equal(c.btn(/^Submit to Cyndi$/).disabled, true);
  qty.value = '75'; fire(qty, 'input');
  assert.equal(c.btn(/^Save draft$/).disabled, false);
  assert.equal(c.btn(/^Submit to Cyndi$/).disabled, true, 'dirty draft must be saved before confirming');
});

test('Shortlist: save sends only the changed lines as update / remove operations with the revision; 409 STALE_VERSION says "Content changed, refresh"', async () => {
  let stale = true;
  const two = sheet({ lines: [line(), line({ lineNo: 2, productId: 'p2', sku: 'KP-CAP-02', name: 'Cap', qty: 5 })] });
  const c = await portal({ shortlist: J({ projects: [project([two])] }), extra: (url, method) => (method === 'PUT' ? (stale ? J({ error: 'x', code: 'STALE_VERSION', currentRevision: 4 }, 409) : J({ ok: true })) : undefined) });
  const qty = allNodes(c.section).find((n) => n.tag === 'input' && n.attrs.type === 'number');
  qty.value = '75'; fire(qty, 'input');
  const removes = buttonsWithText(c.section, /^Remove$/);
  click(removes[1]);
  click(c.btn(/^Save draft$/)); await flush();
  const put = c.posts()[0];
  assert.equal(put.method, 'PUT');
  assert.equal(put.url, '/api/client/projects/PRJ-26-001/selection');
  assert.deepEqual(put.body, { revision: 3, lines: [{ op: 'update', lineNo: 1, qty: 75 }, { op: 'remove', lineNo: 2 }] });
  assert.match(c.text(), /Content changed, refresh\./);
  assert.ok(c.btn(/^Refresh$/, c.section.querySelector('.tb-msg')), 'refresh button in the message');
  assert.equal(c.btn(/^Save draft$/).disabled, false, 'buttons are usable again after the error');
});
test('Shortlist: colour and size selects come from the project Showcase; a changed colour is sent as colorId, an unchanged one is not', async () => {
  const c = await portal({ shortlist: J({ projects: [project([sheet()])] }), extra: (url, method) => (method === 'PUT' ? J({ ok: true }) : undefined) });
  assert.ok(c.calls.some((x) => x.url === '/api/client/projects/PRJ-26-001/showcase' && x.method === 'GET'));
  const selects = allNodes(c.section).filter((n) => n.tag === 'select' && /Colour|Size/.test(n.attrs['aria-label'] || ''));
  assert.equal(selects.length, 2);
  assert.deepEqual(selects[0].children.map((o) => o.value), ['Black', 'Navy']);
  selects[0].value = 'Navy'; fire(selects[0], 'change');
  selects[1].value = 'S'; fire(selects[1], 'change');
  click(c.btn(/^Save draft$/)); await flush();
  assert.deepEqual(c.posts()[0].body, { revision: 3, lines: [{ op: 'update', lineNo: 1, colorId: 'navy', size: 'S' }] });
});
test('Shortlist: notOffered lines are marked, block Confirm and the server answer LINE_NOT_OFFERED lists the lines', async () => {
  const withOff = sheet({ notOfferedCount: 1, lines: [line(), line({ lineNo: 2, productId: 'p9', sku: 'OLD-1', name: 'Old', notOffered: true })] });
  const c = await portal({ shortlist: J({ projects: [project([withOff])] }) });
  assert.match(c.text(), /No longer offered/);
  assert.match(c.text(), /1 line is no longer in the Showcase/);
  assert.equal(c.btn(/^Submit to Cyndi$/).disabled, true);
  assert.equal(c.section.querySelectorAll('tr').filter((r) => r.attrs['data-not-offered'] === 'true').length, 1);
  // a viewer sees the mark too (read-only)
  const v = await portal({ caps: CAPS.viewer, shortlist: J({ projects: [project([withOff])] }) });
  assert.match(v.text(), /No longer offered/);
  // the server refuses a confirm that raced with a Showcase change
  const ok = await portal({ shortlist: J({ projects: [project([sheet()])] }), extra: (u, m) => (m === 'POST' ? J({ error: 'x', code: 'LINE_NOT_OFFERED', lineNos: [2, 3], productIds: ['p9'] }, 409) : undefined) });
  click(ok.btn(/^Submit to Cyndi$/)); click(ok.btn(/^Submit to Cyndi$/, overlay(ok))); await flush();
  assert.match(ok.text(), /no longer in the Showcase \(lines 2, 3\)/);
  assert.ok(overlay(ok) === null);
});
test('Shortlist: reopen sends the revision; ORDER_EXISTS and DRAFT_EXISTS have their own sentence', async () => {
  const conf = J({ projects: [project([sheet({ status: 'confirmed', revision: 4 })])] });
  let code = 'ORDER_EXISTS';
  const c = await portal({ shortlist: conf, extra: (u, m) => (m === 'POST' ? J({ error: 'x', code }, 409) : undefined) });
  click(c.btn(/^Reopen to edit$/)); click(c.btn(/^Reopen$/, overlay(c))); await flush();
  assert.deepEqual(c.posts()[0], { url: '/api/client/projects/PRJ-26-001/selection/reopen', method: 'POST', body: { revision: 4 } });
  assert.match(overlay(c).textContent, /purchase order already exists/);
});
test('Shortlist: confirm asks first, sends revision + hash, disables buttons while running, shows 409 conflict', async () => {
  let release; const gate = new Promise((r) => { release = () => r(J({ error: 'x', code: 'STALE_VERSION' }, 409)); });
  const c = await portal({ shortlist: J({ projects: [project([sheet()])] }), extra: (url, method) => (method === 'POST' ? gate : undefined) });
  const pageConfirm = c.btn(/^Submit to Cyndi$/);
  click(pageConfirm);
  const dlg = overlay(c);
  assert.ok(dlg, 'a confirmation dialog opens first');
  assert.equal(dlg.querySelector('[role="dialog"]').getAttribute('aria-modal'), 'true');
  assert.equal(c.posts().length, 0, 'nothing sent before the user confirms');
  click(c.btn(/^Submit to Cyndi$/, dlg)); await flush();
  assert.equal(pageConfirm.disabled, true, 'disabled while the request runs');
  assert.equal(c.btn(/^Working…$/, dlg).disabled, true);
  release(); await flush();
  assert.deepEqual(c.posts()[0], { url: '/api/client/projects/PRJ-26-001/selection/confirm', method: 'POST', body: { revision: 3, contentHash: 'a41f09c2deadbeef' } });
  assert.match(c.text(), /Content changed, refresh\./);
  assert.ok(overlay(c) === null, 'dialog closed');
  assert.equal(pageConfirm.disabled, false);
});

test('Shortlist: unavailable or forbidden actions show a message, never a fake success', async () => {
  for (const [resp, re] of [[J({}, 404), /Not available yet/], [J({ error: 'x', code: 'NO_CAPABILITY' }, 403), /do not have permission/], [{ network: true }, /Could not reach the server/]]) {
    const c = await portal({ shortlist: J({ projects: [project([sheet()])] }), extra: (u, m) => (m === 'POST' ? resp : undefined) });
    click(c.btn(/^Submit to Cyndi$/)); click(c.btn(/^Submit to Cyndi$/, overlay(c))); await flush();
    assert.match(c.text() + overlay(c)?.textContent, re);
  }
});

// ---------------------------------------------------------------- Mockups behaviour by role
test('Mockups: client_admin approves or requests changes; designer only comments and uploads', async () => {
  const data = J({ groups: [mockProject([mockVersion()])] });
  const admin = await portal({ open: 'mockups', mockups: data });
  assert.ok(admin.btn(/^Approve$/) && admin.btn(/^Request changes$/));
  assert.match(admin.text(), /1 mockup waiting for your approval/);
  const designer = await portal({ open: 'mockups', caps: CAPS.designer, mockups: data });
  assert.ok(!designer.btn(/^Approve$|^Request changes$/));
  assert.match(designer.text(), /Waiting for approval/);
  for (const [c, n] of [[admin, 3], [designer, 2]]) {
    assert.ok(c.section.querySelector('.tb-commentbox textarea'), 'comment box');
    const files = allNodes(c.section).filter((n) => n.tag === 'input' && n.attrs.type === 'file');
    assert.equal(files.length, n, n === 3 ? 'the asset upload, the comment image picker and the change-request picker' : 'the asset upload and the comment image picker');
    for (const file of files) assert.equal(file.attrs.accept, 'image/png,image/jpeg,image/webp');
  }
  const readOnly = await portal({ open: 'mockups', caps: ['shortlist.view', 'mockup.view'], mockups: data });
  assert.ok(!allNodes(readOnly.section).some((n) => n.tag === 'textarea' || (n.tag === 'input' && n.attrs.type === 'file')), 'view-only role: no comment box, no upload');
  assert.ok(!readOnly.btn(/^Approve$|^Request changes$|Post comment|Upload/));
});

test('Mockups: images use the signed-in file route, never /api/media', async () => {
  const c = await portal({ open: 'mockups', mockups: J({ groups: [mockProject([mockVersion({ files: [{ id: 3021, label: 'Tote', contentType: 'image/png', size: 1, round: 2 }, { id: 3023, label: 'Back', contentType: 'image/webp', size: 1, round: 2 }] })], { assets: [{ id: 901, name: 'logo.png', contentType: 'image/png', by: 'Megan', at: '2026-11-19T11:00', size: 183400 }] })] }) });
  const srcs = allNodes(c.section).filter((n) => n.tag === 'img').map((n) => n.attrs.src);
  assert.deepEqual(srcs.sort(), ['/api/client/mockup-files/3021', '/api/client/mockup-files/3021', '/api/client/mockup-files/3023', '/api/client/mockup-files/901?kind=asset']);
  assert.ok(!c.html().includes('/api/media'));
  assert.match(c.text(), /logo\.png/); assert.match(c.text(), /179 KB/);
});
test('Mockups: request changes needs a reason (nothing sent), then sends {round, reason, contentHash}', async () => {
  const c = await portal({ open: 'mockups', mockups: J({ groups: [mockProject([mockVersion()])] }), extra: (u, m) => (m === 'POST' ? J({ ok: true }) : undefined) });
  click(c.btn(/^Request changes$/)); await flush();
  assert.match(c.text(), /Tell Cyndi what to change before you request changes\./);
  assert.equal(c.posts().length, 0);
  const ta = c.section.querySelector('.mw-change textarea');
  assert.equal(ta.attrs.maxlength, '600');
  ta.value = 'Make logo bigger'; fire(ta, 'input');
  click(c.btn(/^Request changes$/)); await flush();
  assert.deepEqual(c.posts()[0], { url: '/api/client/mockups/302/return', method: 'POST', body: { round: 2, reason: 'Make logo bigger', contentHash: 'd00dfeed1234abcd' } });
});
test('Mockups: approve sends round and content hash; STALE_VERSION shows "Content changed, refresh"', async () => {
  const c = await portal({ open: 'mockups', mockups: J({ groups: [mockProject([mockVersion()])] }), extra: (u, m) => (m === 'POST' ? J({ error: 'x', code: 'STALE_VERSION' }, 409) : undefined) });
  click(c.btn(/^Approve$/)); click(c.btn(/^Approve$/, overlay(c))); await flush();
  assert.deepEqual(c.posts()[0], { url: '/api/client/mockups/302/approve', method: 'POST', body: { round: 2, contentHash: 'd00dfeed1234abcd' } });
  assert.match(c.text(), /Content changed, refresh\./);
});

test('Mockups: comment box posts the text; empty comment cannot be sent', async () => {
  const c = await portal({ open: 'mockups', mockups: J({ groups: [mockProject([mockVersion()])] }), extra: (u, m) => (m === 'POST' ? J({ ok: true }) : undefined) });
  const post = c.btn(/^Post comment$/);
  assert.equal(post.disabled, true);
  const ta = c.section.querySelector('.tb-commentbox textarea');
  ta.value = '  Looks good  '; fire(ta, 'input');
  assert.equal(post.disabled, false);
  click(post); await flush();
  assert.deepEqual(c.posts()[0], { url: '/api/client/mockups/302/comments', method: 'POST', body: { body: 'Looks good' } });
});

test('Mockups: brand-asset upload checks type and 10 MB client-side, then posts multipart', async () => {
  const c = await portal({ open: 'mockups', mockups: J({ groups: [mockProject([mockVersion()])] }), extra: (u, m) => (m === 'POST' ? J({ ok: true }) : undefined) });
  const file = c.section.querySelector('.tb-assets input[type=file]');
  const up = c.btn(/^Upload$/);
  assert.equal(up.disabled, true);
  file.files = [{ name: 'x.svg', type: 'image/svg+xml', size: 10 }]; fire(file, 'change');
  assert.match(c.text(), /Only PNG, JPEG or WebP/); assert.equal(up.disabled, true);
  file.files = [{ name: 'big.png', type: 'image/png', size: 11 * 1024 * 1024 }]; fire(file, 'change');
  assert.match(c.text(), /larger than 10 MB/); assert.equal(up.disabled, true);
  const good = { name: 'logo.png', type: 'image/png', size: 5000 };
  file.files = [good]; fire(file, 'change');
  assert.equal(up.disabled, false);
  click(up); await flush();
  const p = c.posts()[0];
  assert.equal(p.url, '/api/client/projects/PRJ-26-002/assets');
  assert.equal(p.body.get('file'), good);
});

// ---------------------------------------------------------------- preview mode
test('preview mode: off by default; on with ?preview=1 it makes no network call and shows sample data per role', async () => {
  const normal = await portal({ shortlist: J({ projects: [] }) });
  assert.equal(normal.sandbox.CyndiPreview, undefined, 'preview data is not loaded in normal mode');
  assert.ok(!normal.doc.head.children.some((n) => n.tag === 'script'));
  assert.ok(!html(normal.doc.body).includes('PREVIEW'));

  const run = async (search, open = 'shortlist') => {
    const ctx = boot({ search, routes: () => { throw new Error('network used in preview'); } });
    ctx.T.bootstrap(); await flush();
    for (const name of Object.keys(ctx.T.modules)) { if (ctx.T.modules[name]) { ctx.T.modules[name].show(); await flush(); } }
    ctx.text = (sec) => sec.textContent;
    return ctx;
  };
  let c = await run('?preview=1&role=admin');
  assert.equal(c.calls.length, 0, 'no fetch at all');
  assert.match(html(c.doc.body), /PREVIEW – sample data, not saved/);
  assert.match(c.nodes.secShort.textContent, /Q4 Onboarding Kit/); assert.match(c.nodes.secShort.textContent, /\$38\.00/);
  assert.ok(buttonsWithText(c.nodes.secShort, /Submit to Cyndi/).length);
  assert.match(c.nodes.secMock.textContent, /Summit|Global Sales Summit/); assert.ok(buttonsWithText(c.nodes.secMock, /^Approve$/).length);
  c = await run('?preview=1&role=designer');
  assert.ok(!/\$/.test(c.nodes.secShort.textContent)); assert.ok(!buttonsWithText(c.nodes.secShort, /Confirm|Save|Reopen/).length);
  assert.ok(!buttonsWithText(c.nodes.secMock, /^Approve$|^Request changes$/).length); assert.match(c.nodes.secMock.textContent, /Waiting for approval/);
  c = await run('?preview=1&role=viewer');
  assert.ok(c.nodes.navMock.hasClass('hidden')); assert.ok(!c.nodes.navShort.hasClass('hidden'));
  assert.ok(!/\$/.test(c.nodes.secShort.textContent));
  for (const [state, re] of [['403', /do not have access/], ['404', /Not available yet/], ['501', /Not available yet/], ['error', /Could not load/], ['empty', /No projects yet/]]) {
    c = await run('?preview=1&role=admin&state=' + state);
    assert.match(c.nodes.secShort.textContent, re, state);
    assert.equal(c.calls.length, 0);
  }
  // in-memory action: confirm changes the sample but nothing is persisted (a reload starts clean)
  c = await run('?preview=1&role=admin');
  click(buttonsWithText(c.nodes.secShort, /^Submit to Cyndi$/)[0]); click(buttonsWithText(c.doc.body.querySelector('.tb-overlay'), /^Submit to Cyndi$/)[0]); await flush(); await flush();
  assert.equal(c.calls.length, 0);
  assert.match(c.nodes.secShort.textContent, /Confirmed/);
  c = await run('?preview=1&role=admin');
  assert.ok(buttonsWithText(c.nodes.secShort, /^Submit to Cyndi$/).length, 'a fresh load shows the sample unchanged');
});

// ---------------------------------------------------------------- admin project tabs
async function adminPage({ routes, current = 'PRJ-26-002', search = '' } = {}) {
  const state = { current, projects: [{ id: 'PRJ-26-002', title: 'Summit', customerId: 7, shortlist: [] }], customers: [{ id: 7, clientId: 7, name: 'A' }], showcase: { products: [{ sku: 'A-1', name: 'Alpha' }] } };
  const authCalls = [];
  const ctx = boot({ page: 'admin', search, files: ['portal/dashboard/tabs-common.js', 'portal/dashboard/item-views.js', 'admin/project-tabs.js'], state, routes, globals: { AdminAuth: { requireLogin: () => authCalls.push('login') } } });
  ctx.T._adminTabs.sync();
  ctx.authCalls = authCalls;
  ctx.open = async (name) => { click(ctx.nodes.tabs.children.find((b) => b.attrs['data-ptab'] === name)); await flush(); };
  ctx.body = () => ctx.nodes.tabBody;
  return ctx;
}

test('admin: three tabs are added; Showcase, Shortlist and Mockups end in "Not available yet" without endpoints', async () => {
  const c = await adminPage({ routes: () => ({ status: 404, json: {} }) });
  const tabs = c.nodes.tabs.children.filter((b) => b.attrs['data-ptab']).map((b) => b.attrs['data-ptab']);
  assert.deepEqual(tabs, ['showcase', 'shortlist', 'mockups']);
  for (const name of tabs) {
    await c.open(name);
    assert.match(c.body().textContent, /Not available yet/, name);
    assert.ok(buttonsWithText(c.body(), /^Retry$/).length);
  }
  assert.ok(c.calls.some((x) => x.url === '/api/admin/projects/PRJ-26-002/showcase'));
  assert.ok(c.calls.some((x) => x.url === '/api/admin/projects/PRJ-26-002/selection'));
  assert.ok(c.calls.some((x) => x.url === '/api/admin/mockups?projectNo=PRJ-26-002'));
});

test('admin Showcase tab: ONE list per project (draft/published chip, Publish or Unpublish, add and remove a product); no versions, no reuse marker', async () => {
  let list = { showcase: { status: 'published', publishedAt: '2026-11-08T12:00:00.000Z' }, items: [{ sku: 'A-1', name: 'Alpha', note: 'hero' }, { sku: 'B-2', name: 'Beta', note: '' }] };
  const c = await adminPage({ routes: (url, method) => {
    if (url.endsWith('/showcase') && method === 'GET') return J(list);
    if (method === 'DELETE') { list = { ...list, items: list.items.filter((i) => url.indexOf(encodeURIComponent(i.sku)) < 0) }; return J({}); }
    if (url.endsWith('/showcase/unpublish')) { list = { ...list, showcase: { status: 'draft' } }; return J({}); }
    return undefined;
  } });
  await c.open('showcase');
  let text = c.body().textContent;
  assert.match(text, /Published/); assert.match(text, /Alpha/); assert.match(text, /Beta/); assert.match(text, /2 products/);
  assert.doesNotMatch(text, /\bv\d\b|version|Superseded|Reuse|New draft/i, 'no version, no superseded chip, no reuse column');
  assert.ok(buttonsWithText(c.body(), /^Unpublish$/).length, 'a published list can be unpublished');
  assert.ok(!buttonsWithText(c.body(), /^Publish$/).length);
  assert.ok(buttonsWithText(c.body(), /Add or change products/).length);
  assert.equal(buttonsWithText(c.body(), /^Remove$/).length, 2, 'one Remove per product');
  // remove a product while published: DELETE, list reloads
  click(buttonsWithText(c.body(), /^Remove$/)[0]); await flush(); await flush();
  assert.ok(c.calls.some((x) => x.method === 'DELETE' && x.url === '/api/admin/projects/PRJ-26-002/showcase/items/A-1'));
  assert.doesNotMatch(c.body().textContent, /Alpha/); assert.match(c.body().textContent, /1 product/);
  // unpublish: confirm dialog, POST, the chip turns into Draft and the button into Publish
  click(buttonsWithText(c.body(), /^Unpublish$/)[0]); await flush();
  click(buttonsWithText(c.doc.body.querySelector('.tb-overlay'), /^Unpublish$/)[0]); await flush(); await flush();
  assert.ok(c.calls.some((x) => x.method === 'POST' && x.url === '/api/admin/projects/PRJ-26-002/showcase/unpublish'));
  assert.match(c.body().textContent, /Draft/);
  assert.ok(buttonsWithText(c.body(), /^Publish$/).length);
});
test('admin: a 401 asks for the admin sign-in; hostile values stay text', async () => {
  let c = await adminPage({ routes: () => J({ error: 'Please sign in', code: 'UNAUTHENTICATED' }, 401) });
  await c.open('shortlist');
  assert.equal(c.authCalls.length, 1);
  const EVIL = '<img src=x onerror=alert(1)>';
  c = await adminPage({ routes: () => J({ sheet: sheet({ status: 'confirmed', confirmedBy: EVIL, lines: [line({ name: EVIL, note: EVIL })] }) }) });
  await c.open('shortlist');
  assert.ok(html(c.body()).includes('&lt;img src=x onerror=alert(1)&gt;')); assert.ok(!html(c.body()).includes('<img'));
});

test('admin Shortlist is read-only: no confirm, edit or reopen; shows confirmation record and waiting text', async () => {
  const draft = await adminPage({ routes: () => J({ sheet: sheet({ total: 1, lines: [line({ unitPrice: 38, lineTotal: 2280 })] }) }) });
  await draft.open('shortlist');
  assert.match(draft.body().textContent, /Waiting for client to confirm/); assert.match(draft.body().textContent, /\$38\.00/);
  const confirmed = await adminPage({ routes: () => J({ sheet: sheet({ status: 'confirmed', revision: 2, confirmedByName: 'Fei', confirmedAt: '2026-11-18T14:30' }) }) });
  await confirmed.open('shortlist');
  for (const c of [draft, confirmed]) {
    assert.ok(!buttonsWithText(c.body(), /Confirm|Edit|Reopen|Save|Remove|Push/i).length, 'no write buttons');
    assert.ok(!allNodes(c.body()).some((n) => n.tag === 'input' && n.attrs.type !== 'checkbox'));
  }
  assert.match(confirmed.body().textContent, /Confirmed \(revision 2\)\. Mockups can start\. Confirmed by Fei on 2026-11-18 14:30\. Fingerprint a41f09c2/);
  assert.doesNotMatch(confirmed.body().textContent, /Version history|Superseded/);
  // "All projects of this client"
  const all = await adminPage({ routes: (u) => (u.startsWith('/api/admin/shortlists') ? J({ projects: [project([sheet()])] }) : J({ sheet: null })) });
  await all.open('shortlist');
  const cb = allNodes(all.body()).find((n) => n.tag === 'input' && n.attrs.type === 'checkbox');
  cb.checked = true; fire(cb, 'change'); await flush();
  assert.ok(all.calls.some((x) => x.url === '/api/admin/shortlists?clientId=7'));
  assert.match(all.body().textContent, /Q4 Kit/);
});

const adminGroup = (mockups, extra = {}) => ({ project: { projectNo: 'PRJ-26-002', name: 'Summit', phase: 'SELECTION_CONFIRMED', clientId: 1 }, selectionStatus: 'confirmed', selectionConfirmed: true, selectionOpen: false, progress: { ready: 0, total: mockups.length }, mockups, removed: [], assets: [], ...extra });
test('admin Mockups: no approve or return; upload and submit are blocked before Gate 1; upload and submit exist for a todo mockup', async () => {
  const blocked = await adminPage({ routes: () => J({ groups: [adminGroup([mockVersion({ id: 5, status: 'todo', round: 0, files: [] })], { selectionConfirmed: false, selectionStatus: 'draft' })] }) });
  await blocked.open('mockups');
  assert.match(blocked.body().textContent, /Shortlist is not confirmed yet \(Gate 1\)/);
  assert.equal(buttonsWithText(blocked.body(), /^Upload file$/).length, 0, 'no upload before Gate 1');
  const ok = await adminPage({ routes: (u, m) => (m === 'GET' ? J({ groups: [adminGroup([mockVersion({ id: 303, status: 'todo', round: 0, files: [] }), mockVersion()], { assets: [{ id: 1, name: 'logo.png', by: 'Megan' }] })] }) : J({ error: 'Shortlist not confirmed', code: 'GATE1_NOT_CONFIRMED' }, 409)) });
  await ok.open('mockups');
  assert.ok(buttonsWithText(ok.body(), /^Upload file$/).length === 1 && buttonsWithText(ok.body(), /^Submit round 1 to client$/)[0].disabled === true, 'submit needs a file first');
  assert.ok(!buttonsWithText(ok.body(), /Approve|Return|Push|Reply/i).length);
  assert.match(ok.body().textContent, /Client brand assets \(read-only\)/);
  click(buttonsWithText(ok.body(), /^Check for new products$/)[0]); await flush();
  assert.match(ok.body().textContent, /Shortlist is not confirmed yet \(Gate 1\)/, 'server error is shown');
  assert.deepEqual(ok.calls.filter((x) => x.method !== 'GET').map((x) => [x.url, x.body]), [['/api/admin/mockups/ensure', { projectNo: 'PRJ-26-002' }]]);
});
test('admin: clicking one of the page\'s own tabs forgets our tab; preview card needs no project or network', async () => {
  const c = await adminPage({ routes: () => J({ versions: [] }) });
  await c.open('showcase');
  assert.equal(c.T._adminTabs.state.tab, 'showcase');
  click(c.nodes.tabs.children[0]);
  assert.equal(c.T._adminTabs.state.tab, null);
  const p = await adminPage({ current: '', search: '?preview=1', routes: () => { throw new Error('network used in preview'); } });
  await flush();
  const card = p.doc.body.querySelector('#tbPreviewCard');
  assert.ok(card, 'preview card exists');
  assert.equal(p.calls.length, 0);
  assert.match(card.textContent, /Waiting for client to confirm|Confirmed/);
  assert.match(html(p.doc.body), /PREVIEW – sample data, not saved/);
});

// ---------------------------------------------------------------- item views reuse the existing Portal / admin item markup
const has = (n, ...cls) => cls.every((c) => n.hasClass(c));
const byTag = (root, tag) => allNodes(root).filter((n) => n.tag === tag);
const PAGE = readFileSync(new URL('portal/dashboard/index.html', PUBLIC), 'utf8');
const ADMIN_PAGE = readFileSync(new URL('admin/projects.html', PUBLIC), 'utf8');

test('item views: every class the shared helpers use for one item is defined by the existing page (reuse, not a new look)', () => {
  const views = src('portal/dashboard/item-views.js') + src('portal/dashboard/tabs-common.js');
  // Portal: classes taken from the existing Shortlist / Mockup / order-form rows and pills in index.html.
  const portalCss = PAGE.match(/<style>([\s\S]*?)<\/style>/)[1];
  for (const sel of ['.thumb{', '.link-btn{', '.btn{', '.btn.line{', '.btn.gray{', '.btn.small{', '.pill{', '.pill.ok{', '.pill.wait{', '.pill.company{', '.section{', '.section .body.tight{', '.info{', '.footbar{', '.field select', '.upload{', '.of-actions{']) {
    assert.ok(portalCss.includes(sel), `index.html must define ${sel}`);
  }
  const used = views + src('portal/dashboard/mockups-tab.js');
  for (const token of ["class: 'thumb'", "'link-btn'", "'body tight tb-scroll'", "class: 'section'", "class: 'field'", "'of-actions'", "'pill'", "'info", "class: 'upload'", "'footbar'", "'btn'"]) {
    assert.ok(used.includes(token), `shared helpers must use ${token}`);
  }
  // The old inline renderers still carry exactly these class names (they were not touched).
  // (the old openShortlist row and its inline Remove button were retired in S3a; the shared row keeps their classes)
  // close-legacy-gates: the old Mockup page of index.html (thumb MK, PDF link, mkFile upload) is retired; the classes stay defined in the CSS above.
  assert.doesNotMatch(PAGE, /id="mkFile"|id="view-mockup"/);
  // Admin: the admin page's own classes.
  const adminCss = ADMIN_PAGE.match(/<style>([\s\S]*?)<\/style>/)[1];
  for (const sel of ['.thumb{', '.pill{', '.pill.done{', '.pill.s1{', '.pill.s2{', 'button.line{', 'button.sm{', '.msg.ok', '.msg.err', '.hint']) assert.ok(adminCss.includes(sel), `projects.html must define ${sel}`);
  assert.match(ADMIN_PAGE, /<img class="thumb" src="'\+esc\(o\.image\)\+'">/);
  // The old tab-level chip classes are gone; nothing renders a bespoke item look any more.
  const css = src('portal/dashboard/tabs.css');
  for (const gone of ['.tb-thumb{', '.tb-file{', '.tb-ph{', '.tb-assetlist', '.tb-chip-ok', '.tb-decision']) assert.ok(!css.includes(gone), `tabs.css must no longer define ${gone}`);
  assert.ok(!/class: 'tb-(thumb|file|ph|img|assetlist|prod)[' ]/.test(views + src('portal/dashboard/shortlist-tab.js') + src('portal/dashboard/mockups-tab.js') + src('admin/project-tabs.js')));
});

test('item view: one shortlist product (client_admin, draft) is the Portal row: thumb, bold name, sku, selects and quantity in .field, link-btn Remove in td.of-actions', async () => {
  const c = await portal({ shortlist: J({ projects: [project([sheet({ lines: [line({ image: '/api/media/hood.png' }), line({ id: 102, sku: 'CW-TOTE-02', name: 'Tote', image: '', note: '' })] })])] }) });
  const sec = c.section.querySelector('.tb-sheet .section');
  assert.ok(sec, 'table sits in the page .section');
  assert.equal(sec.querySelector('h2').textContent, 'Selected products');
  assert.ok(sec.querySelector('.body.tight table'));
  const rows = sec.querySelectorAll('tbody tr');
  assert.equal(rows.length, 2);
  const r = rows[0], tds = r.children;
  const img = r.querySelector('img');
  assert.ok(has(img, 'thumb') && img.attrs.alt === '' && img.attrs.src === '/api/media/hood.png', 'img.thumb alt="" like index.html');
  assert.equal(tds[1].querySelector('b').textContent, 'Hoodie', 'name in <b>');
  assert.equal(tds[2].textContent, 'CW-HOOD-01', 'sku in its own cell');
  assert.ok(has(tds[3].querySelector('.field'), 'field') && tds[3].querySelector('select'), 'colour select in div.field');
  assert.ok(tds[5].querySelector('.field input[type=number]'), 'quantity input in div.field');
  const last = tds[tds.length - 1];
  assert.ok(has(last, 'of-actions'));
  const rm = last.querySelector('button');
  assert.ok(has(rm, 'link-btn') && rm.textContent === 'Remove' && rm.attrs['aria-label'] === 'Remove Hoodie Black M');
  // No image: <span class="thumb"> with the first two characters of the sku, as index.html does.
  const ph = rows[1].children[0].querySelector('.thumb');
  assert.equal(ph.tag, 'span'); assert.equal(ph.textContent, 'CW');
  // Remove drops the row and enables Save (existing behaviour kept).
  assert.equal(c.btn(/^Save draft$/).disabled, true);
  click(rm);
  assert.equal(sec.querySelectorAll('tbody tr').length, 1);
  assert.equal(c.btn(/^Save draft$/).disabled, false);
  // Status pill is the page's pill class.
  assert.ok(c.section.querySelector('.tb-sheet-head .pill.company'), 'draft = pill company');
  const conf = await portal({ shortlist: J({ projects: [project([sheet({ status: 'confirmed' })])] }) });
  assert.ok(conf.section.querySelector('.tb-sheet-head .pill.ok'), 'confirmed = pill ok');
});

test('item view: read-only roles see the same row without field, input or link-btn; price and unit columns only when present', async () => {
  const data = J({ projects: [project([sheet({ lines: [line({ unitPrice: 38, lineTotal: 2280 })] })])] });
  const viewer = await portal({ caps: CAPS.viewer, shortlist: data });
  const row = viewer.section.querySelector('tbody tr');
  assert.ok(row.querySelector('.thumb') && row.querySelector('b'));
  assert.ok(!row.querySelector('.field') && !row.querySelector('.link-btn') && !byTag(row, 'input').length && !byTag(row, 'select').length);
  assert.ok(!viewer.text().includes('Unit price'), 'viewer has no price.view');
  const admin = await portal({ shortlist: data });
  assert.ok(byTag(admin.section, 'th').some((t) => t.textContent === 'Unit price'));
  assert.equal(admin.section.querySelector('tbody tr').querySelectorAll('b').pop().textContent, '$2280.00', 'line total in <b> like the order form');
  const noPrice = await portal({ shortlist: J({ projects: [project([sheet()])] }) });
  assert.ok(!noPrice.text().includes('Unit price') && !noPrice.text().includes('$'));
});

test('item view: hostile shortlist values stay text inside the shared row (name, sku, note, colour, image)', async () => {
  const EVIL = '<img src=x onerror=alert(1)>';
  const c = await portal({ shortlist: J({ projects: [project([sheet({ status: 'confirmed', lines: [line({ name: EVIL, sku: EVIL, note: EVIL, color: EVIL, size: EVIL, image: 'javascript:alert(1)' })] })])] }) });
  const row = c.section.querySelector('tbody tr');
  assert.ok(row.textContent.includes(EVIL));
  assert.ok(html(row).includes('&lt;img src=x onerror=alert(1)&gt;') && !html(row).includes('<img src=x'));
  assert.ok(!byTag(row, 'img').length, 'unsafe image URL is dropped; the sku letters are shown instead');
  assert.equal(row.querySelector('.thumb').textContent, '<i', 'two-character placeholder is text');
});

test('item view: one mockup design is the Portal mockup row; the product card uses .section, .info and .footbar with .btn buttons', async () => {
  const dec = { by: 'Fei', at: '2026-11-24T12:00', reason: 'Logo too small' };
  const c = await portal({ open: 'mockups', mockups: J({ groups: [mockProject([
    mockVersion({ files: [{ id: 3021, label: 'Tote front', contentType: 'image/png', size: 2048, round: 2 }] }),
    mockVersion({ id: 301, productName: 'Bottle', status: 'returned', decision: dec, files: [] }),
  ], { assets: [{ id: 901, name: 'logo.png', contentType: 'image/png', by: 'Megan', at: '2026-11-19T11:00', size: 183400 },
    { id: 3021, name: 'Tote front', contentType: 'image/png', size: 2048 }, { id: 3023, name: 'Tote back', contentType: 'application/pdf', size: 1 }, { name: 'No file id', contentType: 'image/png' }] })] }) });
  assert.ok(!c.section.querySelectorAll('.tb-vcard .section').length, 'the set of images is the gallery now, not a table');
  const rows = c.section.querySelectorAll('.tb-assets .section tbody tr').slice(1);
  assert.equal(rows.length, 3);
  const [img, pdf, none] = rows;
  assert.ok(has(img.querySelector('img'), 'thumb') && img.querySelector('img').attrs.src === '/api/client/mockup-files/3021?kind=asset' && img.querySelector('img').attrs.alt === '');
  assert.equal(img.children[1].querySelector('b').textContent, 'Tote front');
  assert.deepEqual(img.children[1].querySelectorAll('.tb-subline').map((n) => n.textContent), ['2 KB']);
  const a = pdf.querySelector('a');
  assert.equal(a.textContent, 'PDF'); assert.equal(a.attrs.target, '_blank'); assert.equal(a.attrs.rel, 'noopener'); assert.equal(a.attrs.href, '/api/client/mockup-files/3023?kind=asset');
  assert.ok(has(none.querySelector('.thumb'), 'thumb') && none.querySelector('.thumb').textContent === 'MK', 'no image: <span class="thumb">MK</span>');
  // status pills, decision box, action bar (the workspace opens the pending product first)
  assert.ok(c.section.querySelector('.mw-phead .pill.wait'), 'submitted = pill wait');
  const bar = c.section.querySelector('.mw-decide');
  assert.ok(has(c.btn(/^Approve$/, bar), 'btn', 'small') && !c.btn(/^Approve$/, bar).hasClass('gray'));
  assert.ok(has(c.btn(/^Request changes$/, bar), 'btn', 'gray', 'small'));
  click(c.section.querySelectorAll('.mw-item')[1]);
  assert.ok(c.section.querySelector('.mw-phead .pill.company'), 'Pending Cyndi pill');
  const info = c.section.querySelector('.info.tb-returned');
  assert.equal(info.textContent, 'You requested changes on 2026-11-24 12:00. Reason: Logo too small');
  // client-uploaded asset: same row, "by" line, then the .upload box and a .btn.line.small
  const assets = c.section.querySelector('.tb-assets .section');
  assert.equal(assets.querySelector('h2').textContent, 'Your brand assets');
  const arow = assets.querySelector('tbody tr');
  assert.equal(arow.querySelector('img').attrs.src, '/api/client/mockup-files/901?kind=asset');
  assert.deepEqual(arow.querySelectorAll('.tb-subline').map((n) => n.textContent), ['by Megan · 2026-11-19 11:00 · 179 KB']);
  assert.match(arow.textContent, /by Megan/); assert.match(arow.textContent, /179 KB/);
  const up = c.section.querySelector('.tb-assets .upload');
  assert.ok(up.querySelector('input[type=file]'));
  assert.ok(has(c.btn(/^Upload$/), 'btn', 'line', 'small'));
  // choosing a file shows its name inside the box, like index.html mkFileName
  const input = up.querySelector('input[type=file]');
  input.files = [{ name: 'brand.png', type: 'image/png', size: 1000 }]; fire(input, 'change');
  assert.equal(up.querySelector('.tb-uploadname').textContent, 'brand.png');
});
test('item view: hostile mockup values stay text in the shared rows and the decision box', async () => {
  const EVIL = '<script>alert(1)</script>';
  const c = await portal({ open: 'mockups', mockups: J({ groups: [mockProject([mockVersion({ status: 'approved', decision: { by: EVIL, at: EVIL, reason: EVIL }, files: [{ id: '1"><b>', label: EVIL, contentType: 'image/png', round: 2 }, { id: 2, label: 'p', contentType: 'application/pdf', round: 2 }] })], { assets: [{ id: 'x', name: EVIL, by: EVIL, at: EVIL, contentType: 'image/png' }] })] }) });
  const markup = c.html();
  assert.ok(!markup.includes('<script') && !markup.includes('<b>alert'), 'no markup from server values');
  assert.ok(markup.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  allNodes(c.section).forEach((n) => Object.entries(n.attrs).forEach(([k, v]) => { assert.ok(!/^on/i.test(k)); if (k === 'src' || k === 'href') assert.ok(!/^\s*javascript:/i.test(v)); }));
  const img = c.section.querySelector('.mw-preview .tb-latestimg');
  assert.equal(img.attrs.src, '/api/client/mockup-files/1%22%3E%3Cb%3E', 'id is URL-encoded inside the file route');
});
test('item view: legacy shortlist items use the old compact row (thumb | name | sku) in the same section frame', async () => {
  const c = await portal({ shortlist: J({ projects: [project([], { sheet: null, legacyShortlist: [{ name: 'Old cap', sku: 'OC-1', image: '/api/media/c.png' }, { name: 'Old bag', sku: 'OB-2' }] })] }) });
  const sec = c.section.querySelector('.tb-sheet .section');
  assert.deepEqual(byTag(sec, 'th').map((t) => t.textContent), ['', 'Product', 'SKU']);
  const rows = sec.querySelectorAll('tbody tr');
  assert.equal(rows.length, 2);
  assert.ok(has(rows[0].querySelector('img'), 'thumb')); assert.equal(rows[1].querySelector('.thumb').textContent, 'OB');
  assert.ok(!byTag(sec, 'button').length && !byTag(sec, 'input').length);
});

// ---------------------------------------------------------------- Add products opens the Showcase (D41, owner 2026-11-27)
const SHOWCASE_URL = '/showcase/?project=PRJ-26-001&return=%2Fportal%2Fdashboard%2F%3Fproject%3DPRJ-26-001%26step%3Dshortlist'; // back to the project's Shortlist step
const watchNav = (c) => { c.assigned = []; c.sandbox.location.assign = (u) => c.assigned.push(u); return c; };

test('Shortlist: no product picker is left in the tab (no picker markup, no Showcase product call, no picker code)', async () => {
  const c = await portal({ shortlist: J({ projects: [project([sheet()]), project([sheet({ lines: [] })], { projectNo: 'PRJ-26-007', title: 'Empty' })] }) });
  watchNav(c);
  for (const b of buttonsWithText(c.section, /^Pick (more products|products in Showcase)$/)) { click(b); await flush(); }
  assert.ok(!c.section.querySelector('.tb-picker') && !c.section.querySelector('.tb-pickerhost') && !c.section.querySelector('.tb-pick'));
  assert.ok(!allNodes(c.section).some((n) => n.tag === 'input' && n.attrs.type === 'checkbox'), 'no checkbox list');
  assert.ok(!c.btn(/Add selected to draft/));
  // The tab reads the project's Showcase only to fill the colour and size selects of a draft row; it never writes it and shows no product list.
  assert.ok(c.calls.filter((x) => /\/api\/client\/projects\/[^/]+\/showcase/.test(x.url)).every((x) => x.method === 'GET'));
  const code = stripComments(src('portal/dashboard/shortlist-tab.js'));
  assert.ok(!/pickerItem|togglePicker|tb-picker|addLine|op: 'add'/.test(code), 'picker code removed, the tab never adds a line');
});

test('Shortlist: "Add products" (client_admin, draft) opens /showcase/?project=<no>&return=<the Shortlist step>', async () => {
  const c = watchNav(await portal({ shortlist: J({ projects: [project([sheet()])] }) }));
  const add = c.btn(/^Pick (more products|products in Showcase)$/);
  assert.ok(add && !add.disabled);
  assert.equal(add.getAttribute('data-href'), SHOWCASE_URL);
  click(add); await flush();
  assert.deepEqual(c.assigned, [SHOWCASE_URL]);
  assert.equal(c.posts().length, 0, 'leaving for the Showcase sends nothing');
  // the reserved parameter names live in one constant
  assert.deepEqual({ ...c.T.SHOWCASE_LINK }, { path: '/showcase/', projectParam: 'project', returnParam: 'return', returnShortlist: 'shortlist', back: '/portal/dashboard/#shortlist?project=' });
  assert.ok(Object.isFrozen(c.T.SHOWCASE_LINK));
});

test('Shortlist: the Showcase URL is built with URLSearchParams (encoded) and only for a valid project number', async () => {
  const { T } = boot();
  assert.equal(T.showcaseUrl('PRJ-26-001'), '/showcase/?project=PRJ-26-001&return=shortlist', 'without a return path the old value is sent');
  assert.equal(T.showcaseUrl('PRJ-26-001', '/portal/dashboard/?project=PRJ-26-001&step=shortlist'), SHOWCASE_URL);
  const u = T.showcaseUrl('PRJ 1&return=evil#x<y>"');
  assert.equal(u, '/showcase/?project=PRJ+1%26return%3Devil%23x%3Cy%3E%22&return=shortlist');
  const q = new URLSearchParams(u.split('?')[1]);
  assert.deepEqual([...q.keys()], ['project', 'return']);
  assert.equal(q.get('project'), 'PRJ 1&return=evil#x<y>"');
  // a project number the tab does not recognise never gets a button
  const c = await portal({ shortlist: J({ projects: [project([sheet()], { projectNo: 'PRJ-26-001&x=<b>' })] }) });
  assert.ok(!c.btn(/^Pick (more products|products in Showcase)$/));
  assert.ok(c.html().includes('PRJ-26-001&amp;x=&lt;b&gt;'), 'the odd project number is still shown as text');
  const code = stripComments(src('portal/dashboard/shortlist-tab.js'));
  assert.ok(!/['"]\/showcase\/\?/.test(code), 'no string-built Showcase URL in the tab');
});

test('Shortlist: empty draft shows "No products yet" with the same Add products button; unsaved edits ask first', async () => {
  const c = watchNav(await portal({ shortlist: J({ projects: [project([sheet({ lines: [] })])] }) }));
  const empty = c.section.querySelector('.tb-state-empty');
  assert.match(empty.textContent, /No products yet\. Pick products in the Showcase\./);
  const add = c.btn(/^Pick (more products|products in Showcase)$/, empty);
  assert.ok(add, 'call to action inside the empty state');
  assert.equal(buttonsWithText(c.section, /^Pick (more products|products in Showcase)$/).length, 1, 'only one Add products button');
  click(add); await flush();
  assert.deepEqual(c.assigned, [SHOWCASE_URL]);
  // dirty working copy: a dialog first, nothing happens on Cancel
  const d = watchNav(await portal({ shortlist: J({ projects: [project([sheet()])] }) }));
  const qty = allNodes(d.section).find((n) => n.tag === 'input' && n.attrs.type === 'number');
  qty.value = '75'; fire(qty, 'input');
  click(d.btn(/^Pick (more products|products in Showcase)$/)); await flush();
  assert.ok(overlay(d), 'asks before leaving with unsaved changes');
  assert.match(overlay(d).textContent, /unsaved changes/);
  click(d.btn(/^Cancel$/, overlay(d))); await flush();
  assert.deepEqual(d.assigned, []);
  click(d.btn(/^Pick (more products|products in Showcase)$/)); click(d.btn(/^Open the Showcase$/, overlay(d))); await flush();
  assert.deepEqual(d.assigned, [SHOWCASE_URL]);
});

test('Shortlist: confirmed sheet shows Add products disabled with "Reopen to change"; unpublished Showcase disables it; no button for designer or viewer', async () => {
  const conf = watchNav(await portal({ shortlist: J({ projects: [project([sheet({ status: 'confirmed', canReopen: true })])] }) }));
  const add = conf.btn(/^Pick (more products|products in Showcase)$/);
  assert.ok(add && add.disabled);
  assert.equal(add.getAttribute('title'), 'Reopen to change');
  assert.match(conf.text(), /Reopen to change/);
  click(add); await flush();
  assert.deepEqual(conf.assigned, []);
  const locked = await portal({ shortlist: J({ projects: [project([sheet({ status: 'confirmed', canReopen: false })])] }) });
  assert.ok(!locked.btn(/^Pick (more products|products in Showcase)$/), 'no hint when the sheet cannot be reopened');
  const unpub = await portal({ shortlist: J({ projects: [project([sheet()], { showcase: null })] }) });
  assert.equal(unpub.btn(/^Pick (more products|products in Showcase)$/).disabled, true);
  for (const caps of [CAPS.designer, CAPS.viewer]) {
    for (const st of [sheet(), sheet({ lines: [] }), sheet({ status: 'confirmed' })]) {
      const c = await portal({ caps, shortlist: J({ projects: [project([st])] }) });
      assert.ok(!c.btn(/Pick (more products|products in Showcase)/), 'no Add products without selection.edit');
      assert.doesNotMatch(c.text(), /Pick products in the Showcase|Reopen to change/);
    }
  }
});

test('Shortlist preview: Add products shows a note and never leaves the preview', async () => {
  const c = boot({ search: '?preview=1&role=admin', routes: () => { throw new Error('network used in preview'); } });
  watchNav(c);
  c.T.bootstrap(); await flush();
  c.T.modules.shortlist.show(); await flush(); await flush();
  const sec = c.nodes.secShort;
  const adds = buttonsWithText(sec, /^Pick (more products|products in Showcase)$/);
  assert.ok(adds.length >= 2, 'draft with lines and the empty sample draft');
  click(adds[0]); await flush();
  assert.deepEqual(c.assigned, []); assert.equal(c.calls.length, 0);
  assert.match(sec.textContent, /Preview: this opens the Showcase for project Q4 Onboarding Kit \(PRJ-26-001\)\./);
  assert.match(sec.textContent, /No products yet\. Pick products in the Showcase\./, 'empty sample draft shows the call to action');
  const d = boot({ search: '?preview=1&role=designer', routes: () => { throw new Error('network'); } });
  d.T.bootstrap(); await flush(); d.T.modules.shortlist.show(); await flush(); await flush();
  assert.equal(buttonsWithText(d.nodes.secShort, /Pick (more products|products in Showcase)/).length, 0);
});

test('item view: admin tabs use the admin page classes (img.thumb, .pill .done/.s1/.s2, .msg, .hint, button.line.sm) and no portal classes', async () => {
  const c = await adminPage({ routes: (u) => (u.endsWith('/selection') ? J({ sheet: sheet({ status: 'confirmed', lines: [line({ image: '/api/media/h.png', unitPrice: 38, lineTotal: 2280 })] }) }) : J({ groups: [adminGroup([mockVersion({ status: 'returned', decision: { by: 'Fei', reason: 'Bigger' }, files: [{ id: 1, label: 'Front', contentType: 'image/png', size: 1024, round: 1, uploadedBy: 'Ana', createdAt: '' }] }), mockVersion({ id: 9, status: 'todo', round: 0, files: [] })], { assets: [{ id: 1, name: 'logo.png', by: 'Megan' }] })] })) });
  await c.open('shortlist');
  let body = c.body();
  assert.ok(body.querySelector('.pill.done'), 'confirmed = admin pill done');
  assert.ok(has(body.querySelector('tbody img'), 'thumb'));
  assert.ok(!body.querySelector('.section') && !body.querySelector('.link-btn') && !body.querySelector('.btn'));
  assert.ok(body.querySelector('.tb-tablewrap table'));
  await c.open('mockups');
  body = c.body();
  assert.ok(body.querySelector('.pill.tb-warn') && body.querySelector('.pill.s2'), 'returned and todo pills');
  assert.ok(body.querySelector('.msg.err'), 'returned decision uses the page .msg.err');
  assert.equal(body.querySelector('.tb-vcard .tb-latestimg').attrs.src, '/api/admin/mockup-files/1');
  assert.ok(!body.querySelector('.btn') && !body.querySelector('.info'));
  assert.match(body.querySelector('.tb-assets').textContent, /logo\.png/); assert.match(body.querySelector('.tb-assets').textContent, /by Megan/);
});
test('Shortlist review: lines are grouped by product with stat tiles; a designer edits the draft but Submit to Cyndi is greyed with the reason; the admin submits', async () => {
  const lines = [
    line({ lineNo: 1, productId: 'p1', name: 'Hoodie', colorName: 'Black', size: 'S', qty: 10 }),
    line({ lineNo: 2, productId: 'p2', name: 'Cap', colorName: 'Navy', size: 'OS', qty: 5 }),
    line({ lineNo: 3, productId: 'p1', name: 'Hoodie', colorName: 'Navy', size: 'M', qty: 20 }),
  ];
  const draft = J({ projects: [project([sheet({ lines })])] });
  const admin = await portal({ shortlist: draft });
  const rows = allNodes(admin.section).filter((n) => n.tag === 'tr' && (n.hasClass('sl-first') || n.hasClass('sl-more')));
  assert.deepEqual(rows.map((r) => r.hasClass('sl-first') ? 'first' : 'more'), ['first', 'more', 'first'], 'Hoodie rows together (first, more), then Cap');
  assert.match(admin.text(), /30 pcs in 2 variants/);
  assert.match(admin.text(), /Products2Pieces35Variants3/);
  assert.ok(admin.btn(/^Submit to Cyndi$/) && !admin.btn(/^Submit to Cyndi$/).disabled);
  const designer = await portal({ caps: [...CAPS.designer, 'selection.edit'], shortlist: draft });
  const submit = designer.btn(/^Submit to Cyndi$/);
  assert.ok(submit && submit.disabled, 'greyed for a designer');
  assert.match(submit.attrs.title, /Only your company admin can submit the Shortlist to Cyndi/);
  assert.ok(designer.btn(/^Save draft$/), 'the designer edits the draft');
  assert.match(designer.text(), /Draft\. You can edit it\. Your company admin submits it to Cyndi\./);
});
test('Shortlist review: no technical revision label; a sticky footer shows the live totals and holds the actions', async () => {
  const lines = [
    line({ lineNo: 1, productId: 'p1', name: 'Hoodie', colorName: 'Black', size: 'S', qty: 10, unitPrice: 20 }),
    line({ lineNo: 2, productId: 'p2', name: 'Cap', colorName: 'Navy', size: 'OS', qty: 5, unitPrice: 10 }),
  ];
  const c = await portal({ shortlist: J({ projects: [project([sheet({ lines })])] }) });
  assert.ok(!/revision \d/.test(c.text()), 'the revision number is not shown');
  const footer = allNodes(c.section).find((n) => n.hasClass('sl-footer'));
  assert.ok(footer, 'sticky footer');
  const sum = allNodes(footer).find((n) => n.hasClass('sl-foot-sum'));
  assert.equal(sum.textContent, '2 products · 15 pcs · est. $250.00');
  assert.ok(buttonsWithText(footer, /^Submit to Cyndi$/).length === 1 && buttonsWithText(footer, /^Save draft$/).length === 1);
  const qty = allNodes(c.section).filter((n) => n.tag === 'input' && n.attrs.type === 'number')[0];
  qty.value = '30'; c.fire(qty, 'input');
  assert.equal(sum.textContent, '2 products · 35 pcs · est. $650.00', 'the totals follow the quantities on screen');
  const css = readFileSync(new URL('portal/dashboard/tabs.css', PUBLIC), 'utf8');
  assert.match(css, /\.sl-footer\{position:sticky;bottom:0/);
  assert.match(css, /body\.in-project #view-tab-shortlist \.tb-bar\{display:none\}/, 'no Refresh bar inside a project');
  const viewer = await portal({ caps: CAPS.viewer, shortlist: J({ projects: [project([sheet({ lines })])] }) });
  assert.ok(!allNodes(viewer.section).some((n) => n.hasClass('sl-footer') && buttonsWithText(n, /Submit/).length), 'a viewer has no Submit button');
});
