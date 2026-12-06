// The admin shell (admin-shell.js): navigation groups and the active item for every admin URL, the badge poll (never faster than 60 s,
// back-off after a failure, no poll on the Dashboard or in preview), the one link builder for project steps, and no module-level promise.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-shell.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { allNodes, boot, flush, src } from './helpers/tabs-dom-stub.mjs';

const ADMIN_DIR = new URL('../product-showcase/public/admin/', import.meta.url);
const GROUPS = ['Dashboard', 'Projects', 'Catalog', 'Clients & users', 'Logistics', 'Inventory', 'Settings'];

function shellPage({ path = '/admin/', search = '', body = {}, user = { username: 'ops' }, counts = { total: 3, actionProjects: 2, requests: 1 }, status = 200 } = {}) {
  const clock = { t: 1_000_000, timers: [] };
  const fetches = [];
  const routes = (url) => { fetches.push({ url, at: clock.t }); return status === 200 ? { status, json: { counts } } : { status, json: {} }; };
  const b = boot({ page: 'admin', files: [], routes, globals: { AdminAuth: { user: () => user } } });
  const s = b.sandbox;
  s.location = { pathname: path, search, hash: '' };
  s.Date = { now: () => clock.t };
  s.setTimeout = (fn, ms) => { clock.timers.push({ fn, ms, at: clock.t + ms }); return clock.timers.length; };
  s.clearTimeout = () => {};
  b.doc.visibilityState = 'visible';
  for (const [k, v] of Object.entries(body)) b.doc.body.setAttribute(k, v);
  const old = b.doc.createElement('header'); old.setAttribute('data-admin-auth-slot', ''); old.textContent = 'old header';
  b.doc.body.insertBefore(old, b.doc.body.firstChild);
  vm.runInContext(src('admin/admin-shell.js'), s, { filename: 'admin-shell.js' });
  b.clock = clock; b.fetches = fetches;
  b.ready = async () => { b.doc.listeners.filter((l) => l.type === 'DOMContentLoaded').forEach((l) => l.fn()); await flush(); };
  b.visible = async () => { b.doc.listeners.filter((l) => l.type === 'visibilitychange').forEach((l) => l.fn()); await flush(); };
  return b;
}

test('seven groups in the agreed order; the second-level strips of Projects, Catalog and Logistics', async () => {
  const b = shellPage();
  await b.ready();
  assert.deepEqual([...b.sandbox.CyndiAdminShell.NAV.map((g) => g.label)], GROUPS);
  const nav = b.doc.body.querySelector('nav.as-nav');
  assert.deepEqual(nav.querySelectorAll('a').map((a) => a.textContent.replace(/\d+$/, '')), GROUPS);
  const subs = Object.fromEntries([...b.sandbox.CyndiAdminShell.NAV].filter((g) => g.sub).map((g) => [g.label, [...g.sub.map((s) => s.label)]]));
  assert.deepEqual(subs, { Projects: ['Projects', 'Product requests'], Catalog: ['Client catalogues', 'Shop products'], Logistics: ['Orders & shipments', 'Tracking records'] });
});

test('every admin page and old URL has an active group; no page is left without one (nothing is unreachable)', async () => {
  const pages = readdirSync(ADMIN_DIR).filter((f) => f.endsWith('.html'));
  const b = shellPage();
  const S = b.sandbox.CyndiAdminShell;
  for (const f of pages) assert.ok(S.activeGroup(`/admin/${f}`), `${f} belongs to a navigation group`);
  assert.equal(S.activeGroup('/admin/').label, 'Dashboard');
  assert.equal(S.activeGroup('/admin').label, 'Dashboard');
  // the host serves /admin/projects.html as /admin/projects: both forms are the same page
  assert.equal(S.activeGroup('/admin/projects').label, 'Projects');
  assert.equal(S.activeGroup('/admin/product-requests').label, 'Projects');
  assert.equal(S.activeSub(S.activeGroup('/admin/product-requests'), '/admin/product-requests').label, 'Product requests');
  assert.equal(S.activeGroup('/admin/users').label, 'Clients & users');
  assert.equal(S.activeGroup('/admin/index').label, 'Dashboard');
  assert.equal(S.activeGroup('/admin/project-workbench.html').label, 'Projects');
  assert.equal(S.activeGroup('/admin/product-requests.html').label, 'Projects');
  assert.equal(S.activeSub(S.activeGroup('/admin/product-requests.html'), '/admin/product-requests.html').label, 'Product requests');
  assert.equal(S.activeGroup('/admin/showcase.html').label, 'Catalog');
  assert.equal(S.activeGroup('/admin/products.html').label, 'Catalog');
  assert.equal(S.activeGroup('/admin/customers.html').label, 'Clients & users');
  assert.equal(S.activeGroup('/admin/logistics.html').label, 'Logistics');
  assert.equal(S.activeGroup('/admin/portal-projects.html').label, 'Settings');
  // every link of the navigation points at a file that exists
  for (const g of S.NAV) for (const href of [g.href, ...(g.sub || []).map((x) => x.href)]) {
    const file = href === '/admin/' ? 'index.html' : href.replace('/admin/', '');
    assert.ok(pages.includes(file), `${href} exists`);
  }
});

test('the header replaces the page header, keeps the auth slot, marks the active item and draws the strip', async () => {
  const b = shellPage({ path: '/admin/product-requests.html' });
  await b.ready();
  const head = b.doc.body.querySelector('.as-header');
  assert.ok(head);
  assert.ok(!b.doc.body.textContent.includes('old header'), 'the old header is gone');
  assert.equal(b.doc.body.querySelectorAll('[data-admin-auth-slot]').length, 1);
  assert.equal(head.querySelector('nav.as-nav a.on').textContent.replace(/\d+$/, ''), 'Projects');
  assert.equal(head.querySelector('nav.as-nav a.on').getAttribute('aria-current'), 'page');
  assert.equal(head.querySelector('nav.as-sub a.on').textContent.replace(/\d+$/, ''), 'Product requests');
  assert.ok(b.doc.body.hasClass('as-legacy'));
  const n = shellPage({ body: { 'data-as-page': '' } }); await n.ready();
  assert.ok(n.doc.body.hasClass('as-page'));
});

test('badges: one poll of dashboard?countOnly=1; Dashboard = total, Projects = projects with Action needed, Product requests = pending requests; text only', async () => {
  const b = shellPage({ path: '/admin/product-requests.html' });
  await b.ready();
  assert.deepEqual(b.fetches.map((f) => f.url), ['/api/admin/dashboard?countOnly=1']);
  const text = (label) => b.doc.body.querySelectorAll('nav a').find((a) => a.textContent.startsWith(label));
  assert.equal(text('Dashboard').querySelector('.as-badge').textContent, '3');
  assert.equal(text('Projects').querySelector('.as-badge').textContent, '2');
  assert.equal(text('Product requests').querySelector('.as-badge').textContent, '1');
  assert.equal(text('Catalog').querySelector('.as-badge'), null);
  b.sandbox.CyndiAdminShell.setCounts({ total: 250, actionProjects: 0, requests: 0 });
  assert.equal(text('Dashboard').querySelector('.as-badge').textContent, '99+');
  assert.equal(text('Projects').querySelector('.as-badge').hidden, true);
});

test('polling: first request at once, then never faster than 60 s; the tab becoming visible within 60 s asks nothing; after a failure 120 s', async () => {
  const b = shellPage();
  await b.ready();
  assert.equal(b.fetches.length, 1);
  const next = b.clock.timers.at(-1);
  assert.ok(next.ms >= 60000, `next poll in ${next.ms} ms`);
  b.clock.t += 30_000; await b.visible();
  assert.equal(b.fetches.length, 1, 'visible again after 30 s: no request');
  await b.sandbox.CyndiAdminShell.refreshBadges();
  assert.equal(b.fetches.length, 2, 'an action refresh after 10 s or more is allowed (event, not polling)');
  b.clock.t += 61_000; await b.visible();
  assert.equal(b.fetches.length, 3, 'visible again after 60 s: one request');
  const f = shellPage({ status: 500 });
  await f.ready();
  assert.equal(f.fetches.length, 1);
  assert.equal(f.clock.timers.at(-1).ms, 120000, 'back-off after a failed poll');
  assert.ok(f.sandbox.CyndiAdminShell.BACKOFF_MS >= 120000 && f.sandbox.CyndiAdminShell.POLL_MS >= 60000);
});

test('no poll on the Dashboard (its own fetch feeds the badges), in preview, or while signed out', async () => {
  const d = shellPage({ body: { 'data-as-feeds-badges': '' } }); await d.ready();
  assert.equal(d.fetches.length, 0); assert.equal(d.clock.timers.length, 0);
  const p = shellPage({ search: '?preview=1' }); await p.ready();
  assert.equal(p.fetches.length, 0);
  const o = shellPage({ user: null }); await o.ready();
  assert.equal(o.fetches.length, 0, 'signed out: it waits for the sign-in (one second at a time)');
  assert.equal(o.clock.timers.at(-1).ms, 1000);
});

test('projectUrl: every step has a tab on the project page (Mockups and Purchase order are placeholders that link to the workbench); no step opens the default step; a bad number goes to the list', () => {
  const S = shellPage().sandbox.CyndiAdminShell;
  assert.deepEqual(Object.keys(S.SHIPPED_STEPS).sort(), ['brief', 'mockups', 'order', 'shortlist', 'showcase']);
  assert.equal(S.projectUrl('PRJ-26-002', 'showcase', { panel: 'requests' }), '/admin/project.html?project=PRJ-26-002&step=showcase&panel=requests');
  assert.equal(S.projectUrl('PRJ-26-002', 'shortlist'), '/admin/project.html?project=PRJ-26-002&step=shortlist');
  assert.equal(S.projectUrl('PRJ-26-002', 'mockups', { mockup: 4, anchor: 'thread' }), '/admin/project.html?project=PRJ-26-002&step=mockups&mockup=4#thread');
  assert.equal(S.projectUrl('PRJ-26-002', 'order', { order: 'ORD-26-002-01' }), '/admin/project.html?project=PRJ-26-002&step=order&order=ORD-26-002-01');
  assert.equal(S.projectUrl('PRJ-26-002', 'brief'), '/admin/project.html?project=PRJ-26-002&step=brief');
  assert.equal(S.projectUrl('PRJ-26-002'), '/admin/project.html?project=PRJ-26-002');
  assert.equal(S.projectUrl('x', 'order'), '/admin/projects.html');
  assert.equal(S.workbenchUrl('PRJ-26-002', 'order'), '/admin/project-workbench.html#project=PRJ-26-002&tab=orders');
  assert.equal(S.workbenchUrl('PRJ-26-002', 'mockups'), '/admin/project-workbench.html#project=PRJ-26-002&tab=mockups');
  assert.equal(S.workbenchUrl('PRJ-26-002'), '/admin/project-workbench.html#project=PRJ-26-002');
  assert.equal(S.workbenchUrl('x', 'order'), '/admin/projects.html');
});

test('static: no module-level promise or in-flight cache in the shell; a busy flag only; the old badge aliases stay', () => {
  const code = readFileSync(new URL('admin-shell.js', ADMIN_DIR), 'utf8');
  assert.ok(!/\b(inflight|inFlight|pendingPromise|cachedPromise)\b/.test(code));
  assert.ok(!/^\s*var\s+\w+\s*=\s*(?:global\.)?fetch\(/m.test(code));
  assert.match(code, /CyndiMockupBadge = \{ refresh/);
  assert.match(code, /CyndiRequestBadge = \{ refresh/);
});
