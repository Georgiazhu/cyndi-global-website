// Portal access after sign-in: role x page matrix. No role may be refused (403) by a call the Portal makes right after sign-in;
// sections without the capability are left out of the answer and hidden by the page, never an error. A signed-in account
// without a company membership gets a clear "not linked" page. Every address and password here is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/portal-access.test.mjs   (Node >= 22.5)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROLES, capsForRole } from '../functions/_lib/capabilities.js';
import { MEMBERS, p2World, req } from './helpers/tenancy-fixture.mjs';
import { PRICE_KEY_RE, STOCK_KEY_RE } from '../functions/_lib/client-scope.js';
import { onRequestGet as meGet } from '../functions/api/client/me.js';
import { onRequestGet as legacyMeGet } from '../functions/api/me.js';
import { onRequestGet as dashGet } from '../functions/api/portal/dashboard.js';
import { onRequestGet as portalsGet } from '../functions/api/portal/portals.js';
import { onRequestGet as showcaseGet } from '../functions/api/showcase.js';
import { onRequestGet as usersGet } from '../functions/api/client/users.js';

const page = (f) => readFileSync(new URL(`../product-showcase/public/portal/${f}`, import.meta.url), 'utf8');
const callOf = (handler, env) => (path, cookie) => handler({ request: req(path, { cookie }), env, waitUntil: () => {} });
const jsonOf = async (res) => res.clone().json().catch(() => null);
const keysOf = (v, out = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); keysOf(x, out); }
  return out;
};
const badKeys = (v, re) => [...keysOf(v)].filter((k) => re.test(k));
const has = (role, cap) => capsForRole(role).has(cap);
// Tab -> capabilities, read from the page script itself so the test follows what the page really does.
const TABS = (() => {
  const body = /var TABS = (\{[\s\S]*?\n {2}\});/.exec(page('dashboard/access.js'))[1];
  return Function(`return (${body});`)();
})();
const visibleTabs = (role) => Object.keys(TABS).filter((t) => TABS[t].some((c) => has(role, c)));
// The calls the Portal makes after sign-in. `when` = the capability the page checks before it makes the call (null = always).
const AFTER_SIGN_IN = [
  ['GET /api/me', null, (env, c) => callOf(legacyMeGet, env)('/api/me', c)],
  ['GET /api/client/me', null, (env, c) => callOf(meGet, env)('/api/client/me', c)],
  ['GET /api/portal/dashboard/', null, (env, c) => callOf(dashGet, env)('/api/portal/dashboard/', c)],
  ['GET /api/showcase', 'catalog.view', (env, c) => callOf(showcaseGet, env)('/api/showcase', c)],
  ['GET /api/portal/portals/', 'redemption.manage', (env, c) => callOf(portalsGet, env)('/api/portal/portals/', c)],
  ['GET /api/client/users', 'users.manage', (env, c) => callOf(usersGet, env)('/api/client/users', c)],
];

test('matrix: every role gets 200 from every call the Portal makes right after sign-in (calls the role may not use are not made)', async () => {
  const w = await p2World();
  for (const name of Object.keys(MEMBERS)) {
    const role = MEMBERS[name][2];
    for (const [label, when, run] of AFTER_SIGN_IN) {
      if (when && !has(role, when)) continue; // the page does not call it (checked in the page-source tests below)
      const res = await run(w.env, w.cookies[name]);
      assert.equal(res.status, 200, `${role}: ${label} -> ${res.status}`);
    }
  }
});

test('matrix: dashboard sections follow the role: projects, mockups, orders, stock, prices are included only with their capability', async () => {
  const w = await p2World();
  for (const name of Object.keys(MEMBERS)) {
    const role = MEMBERS[name][2];
    const res = await callOf(dashGet, w.env)('/api/portal/dashboard/', w.cookies[name]);
    assert.equal(res.status, 200, role);
    const d = await jsonOf(res);
    assert.deepEqual(d.capabilities, [...capsForRole(role)].sort(), `${role}: the page learns its capabilities from the answer`);
    const canProjects = has(role, 'shortlist.view'); // the design team (mockup.view only) gets its projects from the Mockups screen
    assert.equal(d.projects.length > 0, canProjects, `${role}: projects`);
    for (const p of d.projects) {
      if (!has(role, 'shortlist.view')) assert.deepEqual(p.shortlist, [], `${role}: no shortlist`);
      if (!has(role, 'mockup.view')) assert.deepEqual(p.mockups, [], `${role}: no mockups`);
    }
    assert.equal(Object.hasOwn(d, 'orders'), has(role, 'order.view') && has(role, 'price.view'), `${role}: orders key`);
    assert.equal(Object.hasOwn(d, 'inventory'), false, `${role}: stock is no longer netted from orders; it has its own endpoint (/api/client/inventory)`);
    if (!has(role, 'price.view')) assert.deepEqual(badKeys(d, PRICE_KEY_RE), [], `${role}: no price keys`);
    if (!has(role, 'inventory.view')) assert.deepEqual(badKeys(d, STOCK_KEY_RE), [], `${role}: no stock keys`);
    assert.ok(Array.isArray(d.showcase) && (d.showcase.length > 0) === has(role, 'catalog.view'), `${role}: catalogue picker follows catalog.view`);
    if (role === 'client_designer') for (const k of ['projects', 'showcase', 'showcases', 'portals']) assert.deepEqual(d[k], [], `design team: ${k} is empty`);
    // another company's project never shows
    const own = MEMBERS[name][1] === 7 ? ['PRJ-26-002'] : ['PRJ-26-001', 'PRJ-26-003'];
    assert.ok(!d.projects.some((p) => own.includes(p.id)), `${name}: no other company`);
  }
});

test('matrix: the transitional shared account sees projects and shortlist, price, stock and channels, and still cannot manage users or see mockups', async () => {
  const w = await p2World();
  const d = await jsonOf(await callOf(dashGet, w.env)('/api/portal/dashboard/', w.cookies.shared));
  assert.deepEqual(d.projects.map((p) => p.id).sort(), ['PRJ-26-001', 'PRJ-26-003']);
  assert.ok(d.projects.find((p) => p.id === 'PRJ-26-001').shortlist.length > 0);
  assert.equal(Object.hasOwn(d, 'inventory'), false);
  assert.equal((await callOf(portalsGet, w.env)('/api/portal/portals/', w.cookies.shared)).status, 200);
  assert.equal((await callOf(usersGet, w.env)('/api/client/users', w.cookies.shared)).status, 403);
  assert.deepEqual(d.projects.find((p) => p.id === 'PRJ-26-001').mockups, []);
});

test('matrix: every role has at least one visible tab and the first one is something it may read', () => {
  for (const role of ROLES) assert.ok(visibleTabs(role).length > 0, `${role} would see an empty Portal`);
  assert.deepEqual(visibleTabs('client_buyer'), ['inventory']);
  assert.deepEqual(visibleTabs('client_viewer'), ['projects']);
  assert.ok(visibleTabs('client_shared').includes('projects') && visibleTabs('client_shared').includes('inventory'));
});

test('matrix: a signed-in account without a company membership gets 403 NO_MEMBERSHIP everywhere, never data', async () => {
  const w = await p2World();
  for (const [label, , run] of AFTER_SIGN_IN) {
    if (label === 'GET /api/me') continue; // the shop account call has no membership notion
    const res = await run(w.env, w.cookies.signup);
    assert.equal(res.status, 403, label);
    assert.equal((await jsonOf(res)).code, 'NO_MEMBERSHIP', label);
  }
});

test('page: the dashboard sends NO_MEMBERSHIP to the no-access page, which says the account is not linked and offers sign out', () => {
  const dash = page('dashboard/index.html');
  assert.match(dash, /e\.code==='NO_MEMBERSHIP'[^]*?location\.replace\('\/portal\/no-access\//);
  assert.match(page('dashboard/access.js'), /NO_MEMBERSHIP[^]*?\/portal\/no-access\//);
  const na = page('no-access/index.html');
  assert.match(na, /Your account is not linked to a company yet\. Please contact your company administrator or Cyndi Global\./);
  assert.match(na, /id="out"[^>]*>Sign out</);
  assert.match(na, /\/api\/logout/);
  // owner decision: invitations only, no company picker
  assert.doesNotMatch(na, /<select|company-search|choose your company/i);
});

test('page: the dashboard makes the requisition-channel call only with redemption.manage and never treats a missing capability as an error', () => {
  const dash = page('dashboard/index.html');
  // the dashboard page itself no longer reads the requisition channels: the three tabs do, each on its own, and the server answers 403 to a role without the right
  assert.doesNotMatch(dash, /fetch\('\/api\/portal\/portals\//);
  assert.match(page('dashboard/access.js'), /requisitions: \['redemption\.manage', 'delivery\.plan'\]/);
  assert.match(dash, /myCaps=Array\.isArray\(d\.capabilities\)/);
  // the team tab asks for the user list only after /api/client/me listed users.manage
  assert.match(page('dashboard/team-tab.js'), /indexOf\('users\.manage'\) === -1\) return;/);
  // the sign-in page sends everyone to the dashboard by default: that page must work for every role (tests above); a safe `next` still wins
  assert.match(page('login/index.html'), /PortalNext\.safe\(nextRaw\)/);
  assert.match(page('portal-next.js'), /DEFAULT_NEXT = '\/portal\/dashboard\/'/);
});

// Speed: a fresh isolate (new binding object, empty ensure caches) must not replay schema DDL when the schema is there.
const countingDb = (db, log) => {
  const wrap = (stmt, sql) => new Proxy(stmt, { get(t, k) {
    if (k === 'bind') return (...a) => wrap(t.bind(...a), sql);
    if (['run', 'all', 'first'].includes(k)) return () => { log.push(sql.replace(/\s+/g, ' ').trim()); return t[k](); };
    return t[k];
  } });
  return { prepare: (sql) => wrap(db.prepare(sql), sql), batch: (s) => db.batch(s) };
};
test('speed: with the schema in place a cold isolate runs no CREATE / ALTER / UPDATE schema statements for sign-in reads, and reads activity in one query', async () => {
  const w = await p2World();
  await callOf(dashGet, w.env)('/api/portal/dashboard/', w.cookies.admin); // primes the per-process portal flag only
  for (const [path, run] of [
    ['/api/portal/dashboard/', (env) => dashGet({ request: req('/api/portal/dashboard/', { cookie: w.cookies.admin }), env, waitUntil() {} })],
    ['/api/me', (env) => legacyMeGet({ request: req('/api/me', { cookie: w.cookies.admin }), env })],
    ['/api/client/me', (env) => meGet({ request: req('/api/client/me', { cookie: w.cookies.admin }), env })],
  ]) {
    const log = [];
    const res = await run({ ...w.env, DB: countingDb(w.env.DB, log) });
    assert.equal(res.status, 200, path);
    assert.deepEqual(log.filter((s) => /^(CREATE|ALTER|UPDATE|INSERT|DROP)/i.test(s)), [], `${path}: no DDL or writes on a cold start`);
    if (path.startsWith('/api/portal')) assert.equal(log.filter((s) => /FROM client_project_activity/.test(s)).length, 1, 'activity: one query for all projects');
  }
});
test('speed: when something is missing the old self-healing path still runs (a missing column is added)', async () => {
  const w = await p2World();
  await callOf(dashGet, w.env)('/api/portal/dashboard/', w.cookies.admin);
  w.sqlite.exec('DROP INDEX IF EXISTS idx_client_projects_user');
  const log = [];
  const res = await dashGet({ request: req('/api/portal/dashboard/', { cookie: w.cookies.admin }), env: { ...w.env, DB: countingDb(w.env.DB, log) }, waitUntil() {} });
  assert.equal(res.status, 200);
  assert.ok(log.some((s) => /CREATE INDEX IF NOT EXISTS idx_client_projects_user/.test(s)), 'DDL replayed because the probe found a gap');
  assert.ok(w.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_client_projects_user'").get(), 'index is back');
});
