// The Portal navigation has ONE definition: the items, labels, order, capabilities and the active item. Three copies must agree:
// access.js NAV_ITEMS (the list), the markup of portal/dashboard/index.html (rendered before any script runs) and the Catalog app's
// PortalNav.jsx PORTAL_ITEMS (its own copy of the nav). This file pins the order (Catalog first), the labels, the per-role visibility,
// the active item for every page / URL type, and that the nav is shown only once its visibility is decided (no item appears and vanishes).
// Run: SHOWCASE_DIR=/path/to/showcase ~/.nvm/versions/node/v24.15.0/bin/node --test tests/portal-nav.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROLE_CAPS } from '../functions/_lib/capabilities.js';
const PUBLIC = new URL('../product-showcase/public/', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, PUBLIC), 'utf8');
const SHOWCASE = process.env.SHOWCASE_DIR ? pathToFileURL(resolve(process.env.SHOWCASE_DIR) + sep) : new URL('../showcase/', import.meta.url);
const haveApp = existsSync(new URL('src/components/PortalNav.jsx', SHOWCASE));
const ORDER = ['Catalog', 'Projects', 'Mockups', 'Requisitions', 'Inventory', 'Team'];
const KEYS = ['catalog', 'projects', 'mockups', 'requisitions', 'inventory', 'team'];
const page = read('portal/dashboard/index.html');
const access = read('portal/dashboard/access.js');
// access.js NAV_ITEMS, read from the file itself
const NAV_ITEMS = Function(`return (${/var NAV_ITEMS = (\[[\s\S]*?\n {2}\]);/.exec(access)[1]});`)();
const markupItems = () => {
  const nav = /<nav class="nav-pending" aria-label="Portal">([\s\S]*?)<\/nav>/.exec(page)[1];
  return [...nav.matchAll(/<(a|button)([^>]*)>([^<]+)<\/(?:a|button)>/g)].map((m) => ({ key: (/data-(?:view|nav)="([\w-]+)"/.exec(m[2]) || [])[1], label: m[3] }));
};
const appItems = () => [...readFileSync(new URL('src/components/PortalNav.jsx', SHOWCASE), 'utf8')
  .matchAll(/key: '([\w-]+)', label: '([^']+)', href: '([^']+)', icon: '\w+', any: \[([^\]]*)\]/g)]
  .map((m) => ({ key: m[1], label: m[2], href: m[3], any: [...m[4].matchAll(/'([\w.]+)'/g)].map((x) => x[1]) }));
test('one list: Catalog first, then Projects, Mockups (design team only), Requisitions, Inventory, Team (no Purchase Orders tab: orders live in their project), in access.js and the Portal markup', () => {
  assert.deepEqual(NAV_ITEMS.map((i) => i.label), ORDER);
  assert.deepEqual(NAV_ITEMS.map((i) => i.key), KEYS);
  assert.deepEqual(markupItems(), NAV_ITEMS.map((i) => ({ key: i.key, label: i.label })), 'the markup is the same list in the same order');
  assert.doesNotMatch(page, />Showcase<\/a>/, 'the top nav item is called Catalog');
  const tabs = Function(`return (${/var TABS = (\{[\s\S]*?\n {2}\});/.exec(access)[1]});`)();
  for (const i of NAV_ITEMS.slice(1)) assert.deepEqual(tabs[i.key], i.any, `${i.key}: the visibility rule is the list's`);
  assert.deepEqual(NAV_ITEMS[0].any, ['catalog.view'], 'the Catalog needs catalog.view: the design team does not see it');
  assert.deepEqual(NAV_ITEMS.find((i) => i.key === 'mockups').without, ['shortlist.view'], 'Mockups is the design team\'s item: only for an approver without Projects');
});
// The Catalog app is its own repository and ships after this one. Until its PortalNav.jsx has the design-team items, it is compared on
// the five items it already has (key, label, order, links); once it has 'mockups' the full list, the Catalog rule and the hrefs must match.
test('the Catalog app renders the same list (keys, labels, order, capabilities) and links to the same pages', { skip: !haveApp }, () => {
  const items = appItems();
  const migrated = items.some((i) => i.key === 'mockups');
  const expectedItems = migrated ? NAV_ITEMS : NAV_ITEMS.filter((i) => i.key !== 'mockups');
  assert.deepEqual(items.map(({ key, label }) => ({ key, label })), expectedItems.map(({ key, label }) => ({ key, label })));
  if (migrated) assert.deepEqual(items.map(({ key, label, any }) => ({ key, label, any })), NAV_ITEMS.map(({ key, label, any }) => ({ key, label, any })));
  else assert.deepEqual(items.slice(1).map(({ key, any }) => ({ key, any })), expectedItems.slice(1).map(({ key, any }) => ({ key, any })));
  assert.deepEqual(items.map((i) => i.href), migrated
    ? ['/showcase/', '/portal/dashboard/', '/portal/dashboard/?view=mockups', '/portal/dashboard/?view=requisitions', '/portal/dashboard/?view=inventory', '/portal/dashboard/?view=team']
    : ['/showcase/', '/portal/dashboard/', '/portal/dashboard/?view=requisitions', '/portal/dashboard/?view=inventory', '/portal/dashboard/?view=team']);
  const portalHref = /<a href="([^"]+)" data-nav="catalog">/.exec(page)[1];
  assert.equal(portalHref, items[0].href, 'both copies link the Catalog to the same address');
});
// --- per role: what access.js leaves visible -------------------------------------------------------------------------------------
function runAccess(status, body, { rejects = false } = {}) {
  const el = (attrs) => {
    const cls = new Set(attrs.cls || []);
    return { attrs, disabled: false, clicked: 0, classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) }, cls,
      setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; }, click() { this.clicked += 1; } };
  };
  const buttons = Object.fromEntries(markupItems().slice(1).map((i) => [i.key, el({ cls: i.key === 'team' || i.key === 'mockups' ? ['hidden'] : i.key === 'projects' ? ['active'] : [] })]));
  const catalog = el({});
  const navEl = el({ cls: ['nav-pending'] });
  const document = {
    body: { firstChild: null, insertBefore() {} }, createElement: () => el({}),
    querySelector(sel) {
      if (sel === '.mainnav nav') return navEl;
      let m = /^\.mainnav \[data-view="([\w-]+)"\]$/.exec(sel);
      if (m) return buttons[m[1]] || null;
      if (sel === '.mainnav [data-nav="catalog"]') return catalog;
      if (sel === '.mainnav [data-view].active') return Object.values(buttons).find((b) => b.cls.has('active')) || null;
      return null;
    },
  };
  const location = { replaced: '', replace(u) { this.replaced = u; } };
  const fetch = async () => { if (rejects) throw new Error('offline'); return { status, json: async () => body }; };
  const sandbox = { document, location, fetch, window: {}, URLSearchParams };
  vm.runInNewContext(access, sandbox);
  return { buttons, navEl, location, sandbox, catalog };
}
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const visible = (r) => [...(r.catalog.cls.has('hidden') ? [] : ['catalog']), ...Object.keys(r.buttons).filter((k) => !r.buttons[k].cls.has('hidden'))];
test('a direct HRT article link survives the initial role check for buyers and designers', async () => {
  for (const role of ['client_buyer', 'client_designer']) {
    const r = runAccess(200, { client: {code: 'HRT'}, capabilities: [...ROLE_CAPS[role]] });
    r.location.search = '?view=insights&insightReport=sample';
    await flush();
    assert.ok(!r.buttons.mockups.clicked && !r.buttons.inventory.clicked);
    assert.ok(!r.navEl.cls.has('nav-pending'));
  }
});
test('per role: the visible items keep the list order; the nav stays hidden until the decision and is then shown once', async () => {
  const expect = {
    client_admin: KEYS.filter((k) => k !== 'mockups'), client_designer: ['mockups'], client_viewer: ['catalog', 'projects'],
    client_buyer: ['catalog', 'inventory'], client_shared: ['catalog', 'projects', 'requisitions', 'inventory'],
  };
  for (const [role, caps] of Object.entries(ROLE_CAPS)) {
    const r = runAccess(200, { capabilities: [...caps] });
    assert.ok(r.navEl.cls.has('nav-pending'), `${role}: hidden before /api/client/me answers`);
    await flush();
    assert.deepEqual(visible(r), expect[role], role);
    assert.deepEqual(visible(r), KEYS.filter((k) => visible(r).includes(k)), `${role}: same order as the list`);
    assert.ok(!r.navEl.cls.has('nav-pending'), `${role}: shown after the decision`);
    for (const [k, b] of Object.entries(r.buttons)) assert.equal(b.disabled, b.cls.has('hidden'), `${role} ${k}`);
    if (role === 'client_buyer') assert.equal(r.buttons.inventory.clicked, 1, 'a role without Projects opens its first visible item');
    if (role === 'client_designer') {
      assert.equal(r.buttons.mockups.clicked, 1, 'the design team opens Mockups at once');
      assert.equal(r.sandbox.window.CyndiMockupsOnly, true, 'the page learns it is the design team\'s one-screen mode');
      assert.ok(r.catalog.cls.has('hidden') && r.catalog.attrs['aria-hidden'] === 'true', 'no Catalog link');
    } else assert.equal(r.sandbox.window.CyndiMockupsOnly, false, role);
  }
  for (const [status, body, opts] of [[500, {}, {}], [200, { capabilities: 'x' }, {}], [200, {}, { rejects: true }]]) {
    const r = runAccess(status, body, opts); await flush();
    assert.ok(!r.navEl.cls.has('nav-pending'), 'an error never leaves the nav hidden');
    assert.ok(r.buttons.team.cls.has('hidden'), 'Team stays hidden when the capabilities are unknown');
  }
  const r = runAccess(403, { code: 'NO_MEMBERSHIP' }); await flush();
  assert.equal(r.location.replaced, '/portal/no-access/');
  assert.match(page, /\.mainnav nav\.nav-pending\{visibility:hidden\}/, 'hidden keeps its space: nothing moves when it is shown');
});
// --- the active item for every page / URL type ---------------------------------------------------------------------------------
const navKeyOf = Function(`${/function navKeyOf\(v,project\)\{[\s\S]*?\n\}/.exec(page)[0]}; return navKeyOf;`)();
test('active item: every screen and URL type maps to the item of the page shown', () => {
  const cases = [
    // [setView argument as the page and project-views.js call it, project, expected item]
    ['projects', '', 'projects'], ['orders', '', 'projects'], ['portals', '', 'requisitions'], ['inventory', '', 'inventory'], ['team', '', 'team'],
    ['project', 'PRJ-26-004', 'projects'], ['orderform', 'PRJ-26-004', 'projects'], ['tab-shortlist', '', 'projects'], ['tab-mockups', '', 'projects'],
    ['orders', 'PRJ-26-004', 'projects'], ['nonsense', '', 'projects'],
  ];
  for (const [v, project, want] of cases) assert.equal(navKeyOf(v, project), want, `${v} ${project}`);
  const keys = new Set(markupItems().map((i) => i.key));
  for (const [v, project] of cases) assert.ok(keys.has(navKeyOf(v, project)), 'always an existing nav item');
  assert.ok(![...keys].includes('order-history'), 'Order history is gone');
  // setView: the public names (?view=requisitions) are mapped to the screens first, then back to the nav item; the old purchase-orders / orders names open Projects
  const setView = /function setView\(v,opts\)\{[\s\S]*?\n\}/.exec(page)[0];
  assert.match(setView, /v=v==='purchase-orders'\|\|v==='orders'\?'projects':v==='requisitions'\?'portals'/);
  assert.match(setView, /const navView=navKeyOf\(v,project\);/);
  assert.match(setView, /document\.querySelectorAll\('\.mainnav \[data-view\]'\)\.forEach\(x=>\{const on=x\.dataset\.view===navView;x\.classList\.toggle\('active',on\);if\(on\)x\.setAttribute\('aria-current','page'\)/);
  assert.match(page, /document\.querySelectorAll\('\.mainnav \[data-view\]'\)\.forEach\(b=>b\.addEventListener\('click'/);
  // deep links: ?view= (old names too) and ?project=&step= go through project-views.js route() -> setView, back/forward too (popstate)
  const pv = read('portal/dashboard/project-views.js');
  assert.match(pv, /var target = v === 'requisitions' \? 'portals' : v;/);
  assert.match(pv, /if \(v === 'purchase-orders' \|\| v === 'orders'\) \{ legacyOrderLink\(/);
  assert.match(pv, /global\.addEventListener\('popstate', route\)/);
});
test('the Catalog app: Catalog is current on the Catalog, Projects inside a project Showcase; the current item carries aria-current', { skip: !haveApp }, () => {
  const nav = readFileSync(new URL('src/components/ShowcaseNav.jsx', SHOWCASE), 'utf8');
  assert.match(nav, /current=\{projectMode \? 'projects' : 'catalog'\}/);
  const pn = readFileSync(new URL('src/components/PortalNav.jsx', SHOWCASE), 'utf8');
  assert.match(pn, /aria-current=\{i\.key === current \? 'page' : undefined\}/);
  assert.match(pn, /current = 'catalog'/);
  assert.match(readFileSync(new URL('src/App.jsx', SHOWCASE), 'utf8'), /if \(authState === 'checking'\)[\s\S]*?Loading…/, 'the nav is drawn only after the session and capabilities are known');
});
test('cache busting: every Portal dashboard script and the stylesheet carry the same new ?v=', () => {
  const vs = [...page.matchAll(/\/portal\/dashboard\/[\w.-]+\.(?:js|css)\?v=(\w+)/g)].map((m) => m[1]);
  assert.ok(vs.length >= 8);
  assert.equal(new Set(vs).size, 1, 'one version for all');
  assert.notEqual(vs[0], '20270114a', 'bumped with this change');
  assert.notEqual(vs[0], '20270114b', 'bumped with this change');
  assert.notEqual(vs[0], '20270114c', 'bumped with this change');
});
test('design team mode: the Mockups screen carries the Mockups nav item and only HRT Insights is an additional destination', () => {
  const inMode = (flag) => Function('window', `${/function navKeyOf\(v,project\)\{[\s\S]*?\n\}/.exec(page)[0]}; return navKeyOf;`)({ CyndiMockupsOnly: flag });
  assert.equal(inMode(true)('tab-mockups', ''), 'mockups');
  assert.equal(inMode(false)('tab-mockups', ''), 'projects', 'for everybody else Mockups is a project step');
  const setView = /function setView\(v,opts\)\{[\s\S]*?\n\}/.exec(page)[0];
  for (const hrt of [true, false]) {
    for (const view of ['projects', 'inventory', 'team', 'requisitions', 'mockups', 'insights']) {
      let active;
      const ctx = {
        window: { CyndiMockupsOnly: true, CyndiHrtInsights: hrt, scrollTo() {} },
        document: { querySelectorAll: () => [], body: { classList: { toggle() {} } } },
        navKeyOf, syncViewUrl: v => { active = v; },
      };
      vm.runInNewContext(setView + ';setView(' + JSON.stringify(view) + ')', ctx);
      assert.equal(active, (hrt && view === 'insights') ? 'insights' : 'tab-mockups');
    }
  }
  assert.match(setView, /else if\(v==='mockups'\)v='projects';/, 'the Mockups nav button opens the screen only in design team mode');
});
test('A09: the Dashboard logo goes to the workspace and never logs out; only the Logout item calls portalExit', () => {
  const logo = /<a class="logo"[^>]*>/.exec(page)[0];
  assert.match(logo, /href="\/portal\/dashboard\/"/);
  assert.doesNotMatch(logo, /onclick|portalExit|\/api\/logout|\/portal\/login\//);
  const exits = [...page.matchAll(/portalExit\(event\)/g)].length;
  assert.equal(exits, 1, 'one caller of portalExit');
  assert.match(page, /<a role="menuitem" href="#" id="lg" onclick="portalExit\(event\)">Logout<\/a>/);
});
