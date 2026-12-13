// Portal test plan, part 3: role-based tab visibility (access.js on the real nav markup, real role table), designer = Mockups only, no prices in the designer view,
// deep links and screen switching (setView of dashboard/index.html, route() of project-views.js). Cases: AUTH/ROLE visibility, DSG-01 DSG-04 DSG-06 DSG-14,
// NAV-05 NAV-06 NAV-08 NAV-09 NAV-12 LNK-01.
// Run: SHOWCASE_DIR=<showcase checkout> ~/.nvm/versions/node/v24.15.0/bin/node --test tests/e2e-portal/roles-nav.dom.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { boot, J, read, src, text, click, fire, flush, allNodes, buttonsWithText, Node } from './dom-world.mjs';
import { ROLE_CAPS, capsForRole } from '../../functions/_lib/capabilities.js';

const PAGE = read('dashboard/index.html');
const ORIGIN = 'https://app.example.com';
// ---------- nav built from the real markup of index.html ----------
function buildNav(doc) {
  const main = doc.createElement('div'); main.className = 'mainnav';
  const nav = doc.createElement('nav'); nav.className = 'nav-pending'; main.appendChild(nav);
  const body = /<nav class="nav-pending"[^>]*>([\s\S]*?)<\/nav>/.exec(PAGE)[1];
  const items = {};
  for (const m of body.matchAll(/<(a|button)([^>]*)>([^<]+)<\/(?:a|button)>/g)) {
    const el = doc.createElement(m[1]);
    for (const a of m[2].matchAll(/([\w-]+)="([^"]*)"/g)) el.setAttribute(a[1], a[2]);
    el.textContent = m[3];
    const view = el.getAttribute('data-view'), navKey = el.getAttribute('data-nav');
    Object.defineProperty(el, 'dataset', { value: { view, nav: navKey } });
    el.click = () => fire(el, 'click');
    nav.appendChild(el);
    items[view || navKey] = el;
  }
  doc.body.appendChild(main);
  return { nav, items };
}
const visibleNav = (items) => Object.entries(items).filter(([, el]) => !el.hasClass('hidden')).map(([k]) => k);
async function access(caps, over = {}) {
  const b = boot({ page: 'portal', files: [], routes: (u) => (u === '/api/client/me' ? (over.reply || J({ capabilities: caps, role: 'x', user: {}, client: {} })) : undefined), globals: { location: { replace: (u) => (b.replaced.push(u)), search: '' } } });
  b.replaced = [];
  const n = buildNav(b.doc);
  vm.runInContext(src('portal/dashboard/access.js'), b.sandbox, { filename: 'access.js' });
  await flush();
  return Object.assign(b, n);
}
const EXPECT = {
  client_admin: ['catalog', 'projects', 'requisitions', 'inventory', 'team'],
  client_designer: ['mockups'],
  client_buyer: ['catalog', 'inventory'],
  client_viewer: ['catalog', 'projects'],
  client_shared: ['catalog', 'projects', 'requisitions', 'inventory'],
};
for (const [role, want] of Object.entries(EXPECT)) {
  test(`role visibility: ${role} sees the tabs [${want.join(', ')}] and the nav is revealed once`, async () => {
    const b = await access([...capsForRole(role)]);
    assert.deepEqual(visibleNav(b.items), want);
    assert.ok(!b.nav.hasClass('nav-pending'), 'nav revealed');
    for (const [k, el] of Object.entries(b.items)) if (el.hasClass('hidden')) assert.equal(el.getAttribute('aria-hidden'), 'true', k + ' hidden from assistive tech');
    assert.equal(b.sandbox.CyndiMockupsOnly, role === 'client_designer');
  });
}
test('role table check: the five roles used above are every role in ROLE_CAPS', () => {
  assert.deepEqual(Object.keys(ROLE_CAPS).sort(), Object.keys(EXPECT).sort());
});
test('role visibility: unknown answer (500, network, non-JSON) never hides data tabs by itself and always reveals the nav; Team stays hidden; 403 NO_MEMBERSHIP goes to /portal/no-access/', async () => {
  const bad = await access([], { reply: J({ error: 'x' }, 500) });
  assert.ok(!bad.nav.hasClass('nav-pending'));
  assert.ok(bad.items.team.hasClass('hidden'), 'Team stays hidden when capabilities are unknown');
  const net = await access([], { reply: { network: true } });
  assert.ok(!net.nav.hasClass('nav-pending'));
  const none = await access([], { reply: J({ code: 'NO_MEMBERSHIP' }, 403) });
  assert.deepEqual(none.replaced, ['/portal/no-access/']);
  const off = await access([], { reply: J({ code: 'MEMBER_DISABLED' }, 403) });
  assert.deepEqual(off.replaced, ['/portal/no-access/?reason=disabled']);
});
test('role visibility: if the active tab (Projects) is hidden for the role, the first visible tab is opened (designer opens Mockups, buyer Inventory)', async () => {
  for (const [role, first] of [['client_designer', 'mockups'], ['client_buyer', 'inventory']]) {
    const b2 = boot({ page: 'portal', files: [], routes: (u) => (u === '/api/client/me' ? J({ capabilities: [...capsForRole(role)] }) : undefined), globals: { location: { replace() {} } } });
    const n = buildNav(b2.doc);
    n.items.projects.classList.add('active');
    let c2 = null; for (const [k, el] of Object.entries(n.items)) el.addEventListener('click', () => { c2 = k; });
    vm.runInContext(src('portal/dashboard/access.js'), b2.sandbox, { filename: 'access.js' });
    await flush();
    assert.equal(c2, first, role);
  }
});
test('DSG-01: the designer\'s nav has the Mockups item only, no Catalog link, no Projects / Requisitions / Inventory / Team', async () => {
  const b = await access([...capsForRole('client_designer')]);
  assert.deepEqual(visibleNav(b.items), ['mockups']);
  assert.ok(b.items.catalog.hasClass('hidden'));
  for (const k of ['projects', 'requisitions', 'inventory', 'team']) assert.ok(b.items[k].hasClass('hidden') && b.items[k].disabled === true, k);
});

// ---------- setView / navKeyOf / syncViewUrl / deep-link IIFE, taken from the real inline script of index.html ----------
const inline = [...PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
const FUNCS = inline.slice(inline.indexOf('function navKeyOf'), inline.indexOf("document.querySelectorAll('.mainnav [data-view]').forEach(b=>b.addEventListener"));
const DEEP = (() => { const a = inline.indexOf("(function(){const q=new URLSearchParams(location.search),v=q.get('view');"); return inline.slice(a, inline.indexOf('})();', a) + 5); })();
function shell({ search = '', mockupsOnly = false } = {}) {
  const href = { v: ORIGIN + '/portal/dashboard/' + search };
  const replaces = [], scrolls = [];
  const location = { get href() { return href.v; }, get search() { return new URL(href.v).search; }, pathname: '/portal/dashboard/' };
  const history = { replaceState(_s, _t, u) { replaces.push(u); href.v = ORIGIN + u; } };
  const b = boot({ page: 'portal', files: [], globals: { location, history, scrollTo: (x, y) => scrolls.push([x, y]) } });
  b.sandbox.CyndiMockupsOnly = mockupsOnly ? true : undefined;
  const { items } = buildNav(b.doc);
  const sections = {};
  for (const m of PAGE.matchAll(/<section class="view( active)?" id="(view-[\w-]+)"/g)) { const s = b.doc.createElement('section'); s.setAttribute('id', m[2]); s.className = 'view' + (m[1] || ''); b.doc.body.appendChild(s); sections[m[2]] = s; }
  vm.runInContext(FUNCS, b.sandbox, { filename: 'index.html(setView)' });
  return Object.assign(b, { items, sections, href, replaces, scrolls, activeView: () => Object.keys(sections).filter((k) => sections[k].hasClass('active')), activeNav: () => Object.entries(items).filter(([, e]) => e.hasClass('active')).map(([k]) => k) });
}
const setView = (b, v, o) => vm.runInContext(`setView(${JSON.stringify(v)}, ${JSON.stringify(o || null)})`, b.sandbox);
test('NAV-09: each nav item opens its screen, marks itself current, writes ?view= with replaceState (Projects has no view parameter) and scrolls to the top', () => {
  const b = shell();
  const cases = [['requisitions', 'view-portals', 'requisitions', '?view=requisitions'], ['inventory', 'view-inventory', 'inventory', '?view=inventory'], ['team', 'view-team', 'team', '?view=team'], ['projects', 'view-projects', 'projects', '']];
  for (const [v, view, nav, qs] of cases) {
    setView(b, v);
    assert.deepEqual(b.activeView(), [view], v);
    assert.deepEqual(b.activeNav(), [nav], v);
    assert.equal(new URL(b.href.v).search, qs, v);
    assert.equal(b.items[nav].getAttribute('aria-current'), 'page');
  }
  assert.equal(b.scrolls.length, 4, 'every screen change scrolls to the top');
});
test('NAV-08: old names (purchase-orders, orders, dashboard) open Projects; requisitions maps to the Requisitions screen', () => {
  for (const old of ['purchase-orders', 'orders', 'dashboard']) { const b = shell(); setView(b, 'inventory'); setView(b, old); assert.deepEqual(b.activeView(), ['view-projects'], old); assert.deepEqual(b.activeNav(), ['projects']); }
  const b = shell(); setView(b, 'requisitions'); assert.deepEqual(b.activeView(), ['view-portals']);
});
test('NAV-06 / NAV-05: ?view=inventory, ?view=team, ?view=requisitions and the old ?view=portals open directly from the page script (no wait for any request)', () => {
  for (const [q, view] of [['inventory', 'view-inventory'], ['team', 'view-team'], ['portals', 'view-portals']]) {
    const b = shell({ search: '?view=' + q });
    vm.runInContext(DEEP, b.sandbox);
    assert.deepEqual(b.activeView(), [view], q);
  }
  const r = shell({ search: '?view=requisitions' });
  vm.runInContext(DEEP, r.sandbox);
  assert.deepEqual(r.activeView(), ['view-portals'], 'the first paint of ?view=requisitions is already the Requisitions screen');
  assert.deepEqual(r.activeNav(), ['requisitions']);
  for (const old of ['purchase-orders', 'orders', 'dashboard']) { const o = shell({ search: '?view=' + old }); vm.runInContext(DEEP, o.sandbox); assert.deepEqual(o.activeView(), ['view-projects'], old); }
});
test('NAV-12: unknown ?view= keeps the default screen (Projects)', () => {
  for (const q of ['nonsense', 'tab-nonsense', 'showcase', 'project', 'orderform']) { const b = shell({ search: '?view=' + q }); vm.runInContext(DEEP, b.sandbox); assert.deepEqual(b.activeView(), ['view-projects'], q); }
});
test('NAV-09: a project page keeps Projects current, writes ?project=&step= and removes ?view=; overview has no step', () => {
  const b = shell({ search: '?view=inventory&sub=x' });
  setView(b, 'project', { project: 'PRJ-26-001', step: 'mockups' });
  assert.equal(b.href.v, ORIGIN + '/portal/dashboard/?project=PRJ-26-001&step=mockups');
  assert.deepEqual(b.activeNav(), ['projects']);
  setView(b, 'project', { project: 'PRJ-26-001', step: 'overview' });
  assert.equal(b.href.v, ORIGIN + '/portal/dashboard/?project=PRJ-26-001');
});
test('DSG-06: for the design team every screen name opens Mockups and the address follows (?view=inventory, ?project=..., requisitions)', () => {
  for (const [v, o] of [['inventory'], ['portals'], ['requisitions'], ['team'], ['project', { project: 'PRJ-26-001', step: 'order' }], ['projects']]) {
    const b = shell({ mockupsOnly: true, search: '?view=inventory' });
    setView(b, v, o);
    assert.deepEqual(b.activeView(), ['view-tab-mockups'], v);
    assert.deepEqual(b.activeNav(), ['mockups'], v);
  }
});
test('LNK-01: the address after each screen change reopens the same screen (setView output fed back through the deep-link code)', () => {
  for (const v of ['inventory', 'team', 'requisitions']) {
    const a = shell(); setView(a, v);
    const search = new URL(a.href.v).search;
    const re = shell({ search }); vm.runInContext(DEEP, re.sandbox);
    assert.deepEqual(re.activeView(), a.activeView(), v);
  }
});

// ---------- route() of project-views.js: what ?view= opens once the capabilities are known ----------
async function route(search, caps) {
  const views = [];
  const b = boot({ page: 'portal', files: ['portal/dashboard/tabs-common.js', 'portal/dashboard/project-views.js'], search,
    routes: (u) => (u === '/api/client/me' ? J({ capabilities: [...caps], role: 'x', user: { email: 'a@example.invalid' }, client: {} }) : u.startsWith('/api/client/projects') ? J({ projects: [], tasks: [], truncated: false }) : undefined),
    globals: { setView: (v, o) => views.push(v), history: { pushState() {}, replaceState() {} }, MutationObserver: class { observe() {} }, localStorage: { getItem: () => null, setItem() {} }, setInterval() {} } });
  for (const id of ['projectHeader', 'view-projects', 'view-project', 'projectNote', 'projectDetails']) { const n = b.doc.createElement('div'); n.setAttribute('id', id); b.doc.body.appendChild(n); }
  b.sandbox.CyndiPortal.start();
  await flush();
  views.calls = b.calls.map((c) => c.url.split('?')[0]);
  return views;
}
test('NAV-05 / NAV-06 / NAV-12: ?view=requisitions opens the Requisitions screen (portals), inventory and team open, unknown names open Projects', async () => {
  const admin = capsForRole('client_admin');
  assert.deepEqual((await route('?view=requisitions', admin)).slice(-1), ['portals']);
  assert.deepEqual((await route('?view=portals', admin)).slice(-1), ['portals']);
  assert.deepEqual((await route('?view=inventory', admin)).slice(-1), ['inventory']);
  assert.deepEqual((await route('?view=team', admin)).slice(-1), ['team']);
  assert.deepEqual((await route('?view=nonsense', admin)).slice(-1), ['projects']);
  assert.deepEqual((await route('?view=purchase-orders', admin)).slice(-1), ['projects']);
});
test('DSG-06: a designer opening ?view=inventory, ?view=requisitions, ?project=PRJ-.. or ?view=team lands on Mockups and sends no project request', async () => {
  const designer = capsForRole('client_designer');
  for (const q of ['?view=inventory', '?view=requisitions', '?project=PRJ-26-001', '?view=team', '?view=purchase-orders']) {
    const views = await route(q, designer);
    assert.equal(views.slice(-1)[0], 'mockups', q);
    assert.deepEqual(views.calls.filter((u) => u !== '/api/client/me'), [], q + ': no data request for another screen');
  }
});

// ---------- designer: Mockups tab shows no price ----------
test('DSG-04 (page): the Mockups tab script never reads or prints a price, tier, fee or total; a payload that carries price keys by mistake is not shown', async () => {
  const code = read('dashboard/mockups-tab.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1');
  assert.ok(!/\b(price|unitPrice|tier|usd\(|total|amount|fee)\b/i.test(code.replace(/can\('price\.view'\)/g, '')), 'no price vocabulary in mockups-tab.js');
  const card = { id: 11, productId: 'p1', productName: 'Hoodie', sku: 'CW-HOOD-01', status: 'submitted', round: 1, submittedAt: '2026-11-24T10:05', contentHash: 'a'.repeat(64), linesChanged: false, lines: [{ note: 'Left chest logo' }], files: [{ id: 101, label: 'Chest logo', contentType: 'image/png', size: 2048, round: 1 }], comments: [], decision: null, latestFile: { id: 101, label: 'Chest logo', contentType: 'image/png', round: 1 }, unitPrice: 'PRICE-LEAK-9.99', price: 'PRICE-LEAK-9.99' };
  const group = { project: { projectNo: 'PRJ-26-002', name: 'Summit', phase: 'SELECTION_CONFIRMED' }, selectionStatus: 'confirmed', selectionConfirmed: true, selectionOpen: false, progress: { ready: 1, total: 1 }, mockups: [card], removed: [], assets: [] };
  const b = boot({ routes: (u) => (u.split('?')[0] === '/api/client/me' ? J({ capabilities: [...capsForRole('client_designer')], role: 'client_designer', user: {}, client: {} }) : u.split('?')[0] === '/api/client/mockups' ? J({ groups: [group] }) : undefined) });
  b.T.bootstrap(); await flush(); b.T.modules.mockups.show(); await flush();
  const t = text(b.nodes.secMock);
  assert.match(t, /Hoodie/);
  assert.ok(!/PRICE-LEAK|\$\s?\d|USD/.test(t), 'no price text in the designer\'s Mockups screen');
});
test('DSG-14: Mockups with nothing submitted shows a clear empty state, not a blank screen', async () => {
  const b = boot({ routes: (u) => (u.split('?')[0] === '/api/client/me' ? J({ capabilities: [...capsForRole('client_designer')], role: 'client_designer', user: {}, client: {} }) : u.split('?')[0] === '/api/client/mockups' ? J({ groups: [] }) : undefined) });
  b.T.bootstrap(); await flush(); b.T.modules.mockups.show(); await flush();
  const t = text(b.nodes.secMock);
  assert.ok(t.length > 20, 'something is shown: ' + JSON.stringify(t));
  assert.match(t, /no mockups|nothing|not .*yet|no designs|waiting/i);
});
