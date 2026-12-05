// User and permission slice (S2). P1 foundation, then P2 (switched endpoints, at the end of this file); P3 extends it.
//   P1: capabilities table, membership lookup on every request, session revocation, GET /api/client/me,
//       Cyndi admin gate, audit helper, migration 0020 A/B/C/D (order, replay, backfill, triggers).
//   P2: T1, T2, T3, T4, T6, T13, T16, T17, T19, T20, T21 data side: cross-client and cross-role matrices, public sign-up
//       grants nothing, price and stock keys absent, admin vs customer cookie, set-initial-password, throttles, replay.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/user-permission.test.mjs   (Node >= 22.5)
// Every address, password and token below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  ANY_MEMBER, ASSIGNABLE_ROLES, CAPABILITIES, PLANNED_ENDPOINT_CAPABILITIES, ROLES, ROLE_CAPS, TAB_CAPABILITIES,
  capsForRole, isAssignableRole, isCapability,
} from '../functions/_lib/capabilities.js';
import {
  AuthError, authErrorResponse, membershipIsLive, requireClientCapability, requireCyndiAdmin,
} from '../functions/_lib/client-auth.js';
import { createCustomerSession, readCustomerSession, revokeSessionsStatement } from '../functions/_lib/customer-auth.js';
import { createSession } from '../functions/_lib/auth.js';
import {
  maskEmail, requestIpHash, snapshotOf, userAuditEntry, userAuditStatement, userAuditWrite, USER_AUDIT_ACTIONS,
} from '../functions/_lib/client-audit.js';
import { ensureTenancySchema, TEN_COLUMNS, TEN_META_CLIENT_DDL, TEN_TABLES_DDL } from '../functions/_lib/tenancy-schema.js';
import { onRequestGet as meGet } from '../functions/api/client/me.js';
import { onRequestGet as adminClientUsersGet } from '../functions/api/admin/client-users.js';
import {
  MIGRATIONS as M0019, applyOneByOne, applyWhole, readMigration, snapshot, verificationRows,
} from './helpers/apply-migration.mjs';
import { d1 } from './helpers/d1.mjs';
import {
  ADMIN_SECRET, BASE, ITEM, MEMBERS, MIGRATIONS_0020, SECRET, addAccounts, addMemberships, adminCookie, applyAll0020,
  b64urlDecode, count, customerCookie, p2World, prodBefore0020, req, rolesWith, world,
} from './helpers/tenancy-fixture.mjs';
import { onRequestGet as showcaseGet } from '../functions/api/showcase.js';
import { onRequestGet as adminShowcaseGet, onRequestPost as adminShowcasePost } from '../functions/api/admin/showcase.js';
import { onRequestGet as showcaseMediaGet } from '../functions/api/showcase/media.js';
import { onRequestGet as scOrdersGet, onRequestPost as scOrdersPost } from '../functions/api/showcase/orders.js';
import { onRequestGet as scAuthGet } from '../functions/api/showcase/auth.js';
import { onRequestGet as dashGet, onRequestPost as dashPost } from '../functions/api/portal/dashboard.js';
import { onRequestGet as portalsGet, onRequestPost as portalsPost } from '../functions/api/portal/portals.js';
import { onRequestGet as downloadGet } from '../functions/api/portal/download.js';
import { onRequest as uploadPost } from '../functions/api/portal/mockup-upload.js';
import { onRequestGet as projectGet } from '../functions/api/portal/project.js';
import { onRequestGet as ordersGet } from '../functions/api/orders.js';
import { onRequestGet as ordersMineGet } from '../functions/api/orders/mine.js';
import { onRequestGet as photoGet } from '../functions/api/orders/shipment-photo.js';
import { onRequestGet as meLegacyGet } from '../functions/api/me.js';
import { onRequestPost as loginPost } from '../functions/api/login.js';
import { onRequestPost as registerPost } from '../functions/api/register.js';
import { onRequestPost as setPasswordPost } from '../functions/api/set-initial-password.js';
import { onRequestPost as resetRequestPost } from '../functions/api/password-reset/request.js';
import { onRequestGet as adminProjectsGet } from '../functions/api/admin/projects.js';
import { authThrottle, AUTH_LIMITS } from '../functions/_lib/auth-throttle.js';
import { publishShowcase, setShowcaseItems } from '../functions/_lib/selection.js';
import { PRICE_KEY_RE, STOCK_KEY_RE, catalogClientId, tagClient } from '../functions/_lib/client-scope.js';
import { adminCreateProject, mutateDashboard, DASHBOARD_ACTION_CAPS } from '../functions/_lib/dashboard.js';
import { ensureTenancyColumns } from '../functions/_lib/tenancy-schema.js';
import { hashPassword } from '../functions/_lib/customer-auth.js';
const allOk = (rows) => rows.every((r) => r.found === r.expected);
const ctxOf = (env, path, cookie, extra = {}) => ({ request: req(path, { cookie, ...extra }), env });
async function status(env, cookie, cap) {
  try { await requireClientCapability(req('/api/client/x', { cookie }), env, cap); return 200; } catch (e) {
    if (e instanceof AuthError) return `${e.status} ${e.code}`;
    throw e;
  }
}
// ---------------------------------------------------------------------------------------------
// Capability table (owner decisions, spec §2.2, D21, D22, D23)
// ---------------------------------------------------------------------------------------------
// An independent copy of the matrix in user-permission-design.md §2.2 (client columns only).
const MATRIX = {
  'catalog.view': ['client_admin', 'client_buyer', 'client_designer', 'client_viewer', 'client_shared'],
  'catalog.download': ['client_admin', 'client_designer'],
  'price.view': ['client_admin', 'client_buyer', 'client_shared'],
  'inventory.view': ['client_admin', 'client_buyer', 'client_shared'],
  'shortlist.view': ['client_admin', 'client_designer', 'client_viewer', 'client_shared'],
  'selection.edit': ['client_admin', 'client_designer'],
  'selection.confirm': ['client_admin'],
  'mockup.view': ['client_admin', 'client_designer'],
  'mockup.comment': ['client_admin', 'client_designer'],
  'asset.upload': ['client_admin', 'client_designer'],
  'mockup.approve': ['client_admin'],
  'order.view': ['client_admin'],
  'order.place': ['client_admin', 'client_buyer', 'client_shared'],
  'order.confirm': ['client_admin'],
  'delivery.plan': ['client_admin'],
  'redemption.manage': ['client_admin', 'client_shared'],
  'redemption.approve': ['client_admin', 'client_shared'],
  'reports.view': ['client_admin'],
  'users.manage': ['client_admin'],
};
test('capabilities: exactly 19, five roles, the role table equals the spec matrix cell by cell', () => {
  assert.equal(CAPABILITIES.length, 19);
  assert.equal(new Set(CAPABILITIES).size, 19);
  assert.deepEqual([...ROLES].sort(), ['client_admin', 'client_buyer', 'client_designer', 'client_shared', 'client_viewer']);
  assert.deepEqual(Object.keys(MATRIX).sort(), [...CAPABILITIES].sort());
  for (const cap of CAPABILITIES) {
    for (const role of ROLES) {
      assert.equal(capsForRole(role).has(cap), MATRIX[cap].includes(role), `${role} / ${cap}`);
    }
  }
  for (const role of ROLES) assert.equal(new Set(ROLE_CAPS[role]).size, ROLE_CAPS[role].length, `${role} has no duplicates`);
});
test('capabilities: T21 gating facts (mockup.view only admin + designer, shortlist.view adds viewer and the shared account), price/stock rules', () => {
  const has = (role, cap) => capsForRole(role).has(cap);
  assert.deepEqual(ROLES.filter((r) => has(r, 'mockup.view')).sort(), ['client_admin', 'client_designer']);
  assert.deepEqual(ROLES.filter((r) => has(r, 'shortlist.view')).sort(), ['client_admin', 'client_designer', 'client_shared', 'client_viewer']);
  for (const role of ['client_viewer', 'client_designer']) {
    assert.equal(has(role, 'price.view'), false, `${role}: no price`);
    assert.equal(has(role, 'inventory.view'), false, `${role}: no stock`);
    assert.equal(has(role, 'order.place'), false, `${role}: cannot place cart orders`);
  }
  // D23: a viewer sees the shortlist and nothing else beyond browsing the catalogue.
  assert.deepEqual([...capsForRole('client_viewer')].sort(), ['catalog.view', 'shortlist.view']);
  // D22: there is no selection.comment capability.
  assert.equal(isCapability('selection.comment'), false);
  // The shared transitional account sees projects and the shortlist but never signs, manages users, exports or sees mockups.
  assert.equal(has('client_shared', 'shortlist.view'), true);
  for (const cap of ['users.manage', 'selection.confirm', 'mockup.approve', 'order.confirm', 'reports.view', 'mockup.view', 'selection.edit']) {
    assert.equal(has('client_shared', cap), false, `client_shared must not have ${cap}`);
  }
  assert.equal(has('client_shared', 'redemption.approve'), true, 'today\'s approval right is kept (U6 default)');
  assert.deepEqual([...capsForRole('client_admin')].sort(), [...CAPABILITIES].sort());
  assert.deepEqual(capsForRole('no_such_role').size, 0, 'unknown role: nothing');
  assert.deepEqual(capsForRole(undefined).size, 0);
});
test('capabilities: invitations can never grant client_shared; planned endpoints and tabs only use real capabilities', () => {
  assert.deepEqual([...ASSIGNABLE_ROLES].sort(), ['client_admin', 'client_buyer', 'client_designer', 'client_viewer']);
  assert.equal(isAssignableRole('client_shared'), false);
  assert.equal(isAssignableRole('client_admin'), true);
  assert.equal(isAssignableRole('admin'), false);
  for (const [route, cap] of Object.entries(PLANNED_ENDPOINT_CAPABILITIES)) assert.ok(cap === ANY_MEMBER || isCapability(cap), route);
  for (const [tab, caps] of Object.entries(TAB_CAPABILITIES)) for (const c of caps) assert.ok(isCapability(c), `${tab}: ${c}`);
  assert.equal(PLANNED_ENDPOINT_CAPABILITIES['GET /api/client/mockups'], 'mockup.view');
  assert.equal(PLANNED_ENDPOINT_CAPABILITIES['GET /api/client/shortlist'], 'shortlist.view');
  assert.equal(PLANNED_ENDPOINT_CAPABILITIES['POST /api/client/mockups/:id/approve'], 'mockup.approve');
  assert.equal(PLANNED_ENDPOINT_CAPABILITIES['POST /api/client/projects/:no/selection/confirm'], 'selection.confirm');
  // Tabs shown for each role follow the capabilities (spec §6.4): viewer sees Projects + Shortlist only.
  const tabsOf = (role) => Object.entries(TAB_CAPABILITIES).filter(([, caps]) => caps.some((c) => capsForRole(role).has(c))).map(([t]) => t);
  assert.deepEqual(tabsOf('client_viewer'), ['projects', 'shortlist']);
  assert.deepEqual(tabsOf('client_designer'), ['projects', 'shortlist', 'mockups']);
  assert.ok(tabsOf('client_admin').includes('team'));
  assert.ok(!tabsOf('client_buyer').includes('shortlist') && tabsOf('client_buyer').includes('inventory'));
  assert.ok(tabsOf('client_shared').includes('shortlist') && !tabsOf('client_shared').includes('mockups'));
});
// ---------------------------------------------------------------------------------------------
// requireClientCapability: both directions (authorization rule: check both directions)
// ---------------------------------------------------------------------------------------------
test('requireClientCapability: entitled roles pass, every other role gets 403 NO_CAPABILITY (matrix generated from the table)', async () => {
  const { env } = await world();
  const cookies = {};
  for (const [name, [id]] of Object.entries(MEMBERS)) cookies[name] = await customerCookie(env, id);
  const roleOf = (name) => MEMBERS[name][2];
  for (const cap of CAPABILITIES) {
    for (const name of Object.keys(MEMBERS)) {
      const expected = capsForRole(roleOf(name)).has(cap) ? 200 : '403 NO_CAPABILITY';
      assert.equal(await status(env, cookies[name], cap), expected, `${name} -> ${cap}`);
    }
  }
  for (const name of Object.keys(MEMBERS)) assert.equal(await status(env, cookies[name], ANY_MEMBER), 200, `${name} is a member`);
});
test('requireClientCapability: the result carries clientId, role and caps from the database row, never from the request', async () => {
  const { env } = await world();
  const cookie = await customerCookie(env, MEMBERS.adminB[0]);
  const request = req('/api/client/x?clientId=7&client_id=7', {
    cookie, headers: { 'X-Client-Id': '7' }, method: 'POST', body: { clientId: 7, client_id: 7, role: 'client_admin' },
  });
  const ctx = await requireClientCapability(request, env, 'users.manage');
  assert.equal(ctx.clientId, 8);
  assert.equal(ctx.role, 'client_admin');
  assert.equal(ctx.customer.id, MEMBERS.adminB[0]);
  assert.equal(ctx.shared, false);
  assert.ok(ctx.caps instanceof Set && ctx.caps.size === 19);
  const viewer = await requireClientCapability(req('/api/client/x', { cookie: await customerCookie(env, MEMBERS.viewerB[0]) }), env, 'shortlist.view');
  assert.equal(viewer.clientId, 8);
  assert.equal(viewer.caps.has('price.view'), false);
});
test('requireClientCapability: no cookie, junk cookie, forged signature -> 401; unknown capability name throws (fail closed)', async () => {
  const { env } = await world();
  assert.equal(await status(env, undefined, 'catalog.view'), '401 UNAUTHENTICATED');
  assert.equal(await status(env, 'customer_session=garbage', 'catalog.view'), '401 UNAUTHENTICATED');
  const good = await customerCookie(env, 7);
  const forged = good.replace(/\.[^.]+$/, '.AAAA');
  assert.equal(await status(env, forged, 'catalog.view'), '401 UNAUTHENTICATED');
  assert.equal(await status(env, good, 'catalog.view'), 200);
  await assert.rejects(() => requireClientCapability(req('/x', { cookie: good }), env, 'catalog.hack'), /unknown capability/);
  await assert.rejects(() => requireClientCapability(req('/x', { cookie: good }), env, undefined), /unknown capability/);
  // Misconfiguration answers 503, never "allowed".
  await assert.rejects(() => requireClientCapability(req('/x', { cookie: good }), { ...env, CUSTOMER_SESSION_SECRET: '' }, 'catalog.view'), (e) => e.status === 503);
  await assert.rejects(() => requireClientCapability(req('/x', { cookie: good }), { CUSTOMER_SESSION_SECRET: SECRET }, 'catalog.view'), (e) => e.status === 503);
});
test('T1 (P1 part): an account without a client_users row has no capability and nothing creates one', async () => {
  const { env, sqlite } = await world();
  const cookie = await customerCookie(env, 4); // public sign-up
  for (const cap of [...CAPABILITIES, ANY_MEMBER]) assert.equal(await status(env, cookie, cap), '403 NO_MEMBERSHIP', cap);
  const before = count(sqlite, 'client_users');
  const res = await meGet(ctxOf(env, '/api/client/me', cookie));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'NO_MEMBERSHIP');
  assert.equal(count(sqlite, 'client_users'), before, 'a rejected call writes nothing');
  // An account bound to a client through the OLD column alone (no row) is no member either.
  assert.equal(await status(env, await customerCookie(env, 1), 'catalog.view'), '403 NO_MEMBERSHIP');
  // Only migrations (and P3's invitation code) may insert members: the public sign-up code never does.
  for (const f of ['functions/api/register.js', ...readdirSync(new URL('../functions/api/portal/register', import.meta.url)).map((n) => `functions/api/portal/register/${n}`)]) {
    assert.doesNotMatch(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), /client_users/, f);
  }
});
test('T9: disabled member, expired shared account, disabled client, disabled customer -> refused on the next request', async () => {
  const { env, sqlite } = await world();
  const designer = await customerCookie(env, MEMBERS.designer[0]);
  const shared = await customerCookie(env, MEMBERS.shared[0]);
  assert.equal(await status(env, designer, 'mockup.view'), 200);
  sqlite.prepare("UPDATE client_users SET status = 'disabled' WHERE customer_id = ?1").run(MEMBERS.designer[0]);
  assert.equal(await status(env, designer, 'mockup.view'), '403 MEMBER_DISABLED');
  assert.equal(await status(env, designer, ANY_MEMBER), '403 MEMBER_DISABLED');
  sqlite.prepare("UPDATE client_users SET status = 'active' WHERE customer_id = ?1").run(MEMBERS.designer[0]);
  assert.equal(await status(env, designer, 'mockup.view'), 200, 'nothing is cached: re-enabling works at once');
  // shared account past its expiry
  assert.equal(await status(env, shared, 'order.place'), 200);
  sqlite.prepare('UPDATE client_users SET expires_at = ?2 WHERE customer_id = ?1').run(MEMBERS.shared[0], new Date(Date.now() - 1000).toISOString());
  assert.equal(await status(env, shared, 'order.place'), '403 MEMBER_DISABLED');
  sqlite.prepare("UPDATE client_users SET expires_at = 'not a date' WHERE customer_id = ?1").run(MEMBERS.shared[0]);
  assert.equal(await status(env, shared, 'order.place'), '403 MEMBER_DISABLED', 'an unreadable expiry fails closed');
  sqlite.prepare('UPDATE client_users SET expires_at = ?2 WHERE customer_id = ?1').run(MEMBERS.shared[0], new Date(Date.now() + 3600e3).toISOString());
  assert.equal(await status(env, shared, 'order.place'), 200);
  // the whole client switched off
  sqlite.prepare("UPDATE clients SET status = 'disabled' WHERE id = 7").run();
  for (const name of ['admin', 'designer', 'viewer', 'buyer', 'shared']) {
    assert.equal(await status(env, await customerCookie(env, MEMBERS[name][0]), ANY_MEMBER), '403 MEMBER_DISABLED', name);
  }
  assert.equal(await status(env, await customerCookie(env, MEMBERS.adminB[0]), ANY_MEMBER), 200, 'other clients are unaffected');
  sqlite.prepare("UPDATE clients SET status = 'active' WHERE id = 7").run();
  // the customer account itself disabled: the session is gone (401), not a membership problem
  sqlite.prepare("UPDATE customers SET status = 'disabled' WHERE id = ?1").run(MEMBERS.viewer[0]);
  assert.equal(await status(env, await customerCookie(env, MEMBERS.viewer[0]), ANY_MEMBER), '401 UNAUTHENTICATED');
  assert.equal(membershipIsLive({ status: 'active', client_status: 'active', role: 'client_viewer', expires_at: null }), true);
  assert.equal(membershipIsLive({ status: 'active', client_status: 'active', role: 'client_root', expires_at: null }), false, 'unknown role');
  assert.equal(membershipIsLive(null), false);
});
test('T10: a role change applies to the very next request with the same cookie', async () => {
  const { env, sqlite } = await world();
  const cookie = await customerCookie(env, MEMBERS.viewer[0]);
  assert.equal(await status(env, cookie, 'price.view'), '403 NO_CAPABILITY');
  assert.equal(await status(env, cookie, 'shortlist.view'), 200);
  sqlite.prepare("UPDATE client_users SET role = 'client_buyer' WHERE customer_id = ?1").run(MEMBERS.viewer[0]);
  assert.equal(await status(env, cookie, 'price.view'), 200);
  assert.equal(await status(env, cookie, 'shortlist.view'), '403 NO_CAPABILITY');
  sqlite.prepare("UPDATE client_users SET role = 'client_designer' WHERE customer_id = ?1").run(MEMBERS.viewer[0]);
  assert.equal(await status(env, cookie, 'mockup.view'), 200);
  assert.equal(await status(env, cookie, 'price.view'), '403 NO_CAPABILITY');
});
// ---------------------------------------------------------------------------------------------
// Sessions: iat and sessions_valid_after (T16)
// ---------------------------------------------------------------------------------------------
async function legacyToken(payload, secret = SECRET) {
  const enc = (s) => Buffer.from(s).toString('base64url');
  const body = enc(JSON.stringify(payload));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))).toString('base64url');
  return `${body}.${sig}`;
}
test('T16: new sessions carry iat; a bump of sessions_valid_after kills older cookies, a session made after it works', async () => {
  const { env, db, sqlite } = await world();
  const token = await createCustomerSession(env, 7);
  const payload = b64urlDecode(token.split('.')[0]);
  assert.equal(payload.aud, 'customer');
  assert.ok(Math.abs(payload.iat - Date.now()) < 5000, 'iat is the issue time in ms');
  assert.equal(payload.exp, payload.iat + 30 * 86400000, '30 day lifetime kept');
  const old = `customer_session=${token}`;
  assert.equal(await status(env, old, ANY_MEMBER), 200);
  const at = Date.now() + 10;
  await db.batch([revokeSessionsStatement(db, 7, at)]);
  assert.equal(sqlite.prepare('SELECT sessions_valid_after AS v FROM customers WHERE id = 7').get().v, at);
  assert.equal(await status(env, old, ANY_MEMBER), '401 UNAUTHENTICATED', 'old cookie is dead');
  const read = await readCustomerSession(req('/x', { cookie: old }), env);
  assert.equal(read.customer, null);
  await new Promise((r) => setTimeout(r, 25));
  const fresh = await customerCookie(env, 7);
  assert.equal(await status(env, fresh, ANY_MEMBER), 200, 'a cookie issued after the bump works');
  // other accounts are untouched
  assert.equal(await status(env, await customerCookie(env, 8), ANY_MEMBER), 200);
});
test('T16: a token without iat counts as iat 0: valid while sessions_valid_after is empty, dead once it is set', async () => {
  const { env, sqlite } = await world();
  const t = await legacyToken({ aud: 'customer', cid: 7, exp: Date.now() + 86400000 });
  assert.equal(await status(env, `customer_session=${t}`, ANY_MEMBER), 200, 'cookies issued before this release keep working until a revocation');
  sqlite.prepare('UPDATE customers SET sessions_valid_after = ?1 WHERE id = 7').run(Date.now() - 60000);
  assert.equal(await status(env, `customer_session=${t}`, ANY_MEMBER), '401 UNAUTHENTICATED');
  // a token that claims a later iat than the real one is only possible with the secret: signature check covers it
  const tampered = t.split('.')[0].replace(/.$/, 'A') + '.' + t.split('.')[1];
  assert.equal(await status(env, `customer_session=${tampered}`, ANY_MEMBER), '401 UNAUTHENTICATED');
  const expired = await legacyToken({ aud: 'customer', cid: 8, iat: 1, exp: Date.now() - 1 });
  assert.equal(await status(env, `customer_session=${expired}`, ANY_MEMBER), '401 UNAUTHENTICATED');
});
// ---------------------------------------------------------------------------------------------
// GET /api/client/me
// ---------------------------------------------------------------------------------------------
test('GET /api/client/me: role, capability list, company; the list equals the table for every role', async () => {
  const { env } = await world();
  for (const [name, [id, , role]] of Object.entries(MEMBERS)) {
    const res = await meGet(ctxOf(env, '/api/client/me', await customerCookie(env, id)));
    assert.equal(res.status, 200, name);
    const body = await res.json();
    assert.equal(body.role, role);
    assert.deepEqual(body.capabilities, [...capsForRole(role)].sort(), name);
    assert.equal(body.shared, role === 'client_shared');
    assert.equal(typeof body.client.name, 'string');
    assert.ok(body.client.code === 'HRT' || body.client.code === 'OTH');
    assert.equal(Object.hasOwn(body, 'clientId'), false, 'no internal id');
    assert.doesNotMatch(JSON.stringify(body).replace('mustChangePassword', ''), /password|hash|salt|token|secret/i, 'no credential field');
  }
});
test('GET /api/client/me: viewer has shortlist but no price/stock/mockup; designer has mockup but cannot approve; shared shows its expiry', async () => {
  const { env } = await world();
  const get = async (name) => (await meGet(ctxOf(env, '/api/client/me', await customerCookie(env, MEMBERS[name][0])))).json();
  const viewer = await get('viewer');
  assert.ok(viewer.capabilities.includes('shortlist.view'));
  for (const c of ['price.view', 'inventory.view', 'mockup.view', 'order.place']) assert.ok(!viewer.capabilities.includes(c), c);
  const designer = await get('designer');
  assert.ok(designer.capabilities.includes('mockup.view') && !designer.capabilities.includes('mockup.approve'));
  const shared = await get('shared');
  assert.ok(!shared.capabilities.includes('users.manage'));
  assert.equal(shared.shared, true);
  assert.ok(Date.parse(shared.expiresAt) > Date.now());
  assert.equal((await get('admin')).expiresAt, null);
  assert.equal(viewer.mustChangePassword, false);
});
test('GET /api/client/me: 401 without a session, 403 codes for no/disabled membership, private no-store headers, no CORS', async () => {
  const { env, sqlite } = await world();
  const none = await meGet(ctxOf(env, '/api/client/me'));
  assert.equal(none.status, 401);
  assert.equal((await none.json()).code, 'UNAUTHENTICATED');
  const ok = await meGet(ctxOf(env, '/api/client/me', await customerCookie(env, 7), { headers: { Origin: 'https://evil.example' } }));
  for (const res of [none, ok]) {
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(res.headers.get('Vary'), 'Cookie');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
    assert.match(res.headers.get('Content-Type'), /application\/json/);
  }
  sqlite.prepare("UPDATE client_users SET status = 'disabled' WHERE customer_id = 7").run();
  const off = await meGet(ctxOf(env, '/api/client/me', await customerCookie(env, 7)));
  assert.equal(off.status, 403);
  assert.equal((await off.json()).code, 'MEMBER_DISABLED');
  assert.equal((await meGet(ctxOf(env, '/api/client/me', await customerCookie(env, 4)))).status, 403);
  // an infrastructure failure is a 500 with no detail, never a pass
  const broken = await meGet({ request: req('/api/client/me', { cookie: await customerCookie(env, 8) }), env: { ...env, DB: { prepare() { throw new Error('boom secret detail'); } } } });
  assert.equal(broken.status, 500);
  assert.doesNotMatch(await broken.text(), /boom|secret detail/);
});
// ---------------------------------------------------------------------------------------------
// T6: the two account systems stay apart
// ---------------------------------------------------------------------------------------------
test('T6: an admin cookie is nothing on the client tier, a customer cookie is nothing for requireCyndiAdmin', async () => {
  const { env } = await world();
  const admin = await adminCookie();
  const cust = await customerCookie(env, MEMBERS.admin[0]);
  assert.equal(await status(env, admin, ANY_MEMBER), '401 UNAUTHENTICATED');
  assert.equal(await status(env, admin.replace('logistics_admin=', 'customer_session='), ANY_MEMBER), '401 UNAUTHENTICATED', 'an admin token under the customer cookie name');
  await assert.rejects(() => requireCyndiAdmin(req('/api/admin/x', { cookie: cust }), env), (e) => e.status === 401);
  await assert.rejects(() => requireCyndiAdmin(req('/api/admin/x', { cookie: cust.replace('customer_session=', 'logistics_admin=') }), env), (e) => e.status === 401, 'a customer token under the admin cookie name');
  // both cookies at once: each side reads only its own
  const both = `${cust}; ${admin}`;
  assert.equal(await status(env, both, 'users.manage'), 200);
  assert.equal((await requireCyndiAdmin(req('/api/admin/x', { cookie: both }), env)).username, 'root-admin');
  assert.equal(await status(env, admin, 'catalog.view'), '401 UNAUTHENTICATED');
});
test('T6: even when both signing secrets are the same string, the audience keeps the tokens apart', async () => {
  const same = 'one-shared-secret-for-both';
  const { env } = await world({ extraEnv: { CUSTOMER_SESSION_SECRET: same, LOGISTICS_SESSION_SECRET: same } });
  const adminToken = await createSession(same, 'root-admin');
  assert.equal(await status(env, `customer_session=${adminToken}`, ANY_MEMBER), '401 UNAUTHENTICATED');
  const custToken = await createCustomerSession(env, MEMBERS.admin[0]);
  await assert.rejects(() => requireCyndiAdmin(req('/x', { cookie: `logistics_admin=${custToken}` }), env), (e) => e.status === 401);
  assert.equal(await status(env, `customer_session=${custToken}`, ANY_MEMBER), 200);
});
test('R12: requireCyndiAdmin re-checks admin_users; legacy single-password mode still works without rows', async () => {
  const { env, sqlite } = await world();
  sqlite.exec(`CREATE TABLE admin_users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL, display_name TEXT, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  // no admin_users rows: legacy mode accepts a valid admin cookie
  assert.equal((await requireCyndiAdmin(req('/x', { cookie: await adminCookie('anyone') }), env)).username, 'anyone');
  sqlite.prepare("INSERT INTO admin_users (username, password_hash, password_salt, status, created_at, updated_at) VALUES ('ops-a','h','s','active','t','t'), ('ops-b','h','s','disabled','t','t')").run();
  assert.equal((await requireCyndiAdmin(req('/x', { cookie: await adminCookie('ops-a') }), env)).username, 'ops-a');
  for (const who of ['ops-b', 'removed-person']) {
    const cookie = await adminCookie(who);
    await assert.rejects(() => requireCyndiAdmin(req('/x', { cookie }), env), (e) => e.status === 401, who);
  }
  await assert.rejects(() => requireCyndiAdmin(req('/x'), env), (e) => e.status === 401);
  await assert.rejects(() => requireCyndiAdmin(req('/x', { cookie: 'logistics_admin=junk.junk' }), env), (e) => e.status === 401);
  const opsCookie = await adminCookie('ops-a');
  await assert.rejects(() => requireCyndiAdmin(req('/x', { cookie: opsCookie }), { CUSTOMER_SESSION_SECRET: SECRET }), (e) => e.status === 503);
  assert.equal(authErrorResponse(new AuthError(403, 'NO_CAPABILITY', 'x')).status, 403);
});
test('GET /api/admin/client-users: admin cookie only, members with their e-mail (Cyndi admin only, spec §6.2), never cached', async () => {
  const { env } = await world();
  const call = (cookie) => adminClientUsersGet(ctxOf(env, '/api/admin/client-users', cookie));
  assert.equal((await call(undefined)).status, 401);
  assert.equal((await call(await customerCookie(env, MEMBERS.admin[0]))).status, 401, 'a client admin is not a Cyndi admin');
  assert.equal((await call(`customer_session=${await createSession(ADMIN_SECRET, 'x')}`)).status, 401, 'an admin token under the customer cookie name');
  const res = await call(await adminCookie());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  const { members } = await res.json();
  assert.equal(members.length, Object.keys(MEMBERS).length);
  const shared = members.find((m) => m.role === 'client_shared');
  assert.deepEqual(shared.capabilities, [...capsForRole('client_shared')].sort());
  assert.equal(members.find((m) => m.customerId === MEMBERS.viewerB[0]).clientCode, 'OTH');
  assert.ok(members.every((m) => /@example\.com$|@clients\.example\.invalid$/.test(m.email)), 'P3: the Cyndi admin sees the address');
  assert.doesNotMatch(JSON.stringify(members), /password|hash|token/i, 'no credential field');
});
// ---------------------------------------------------------------------------------------------
// Static checks (T13, P1 part)
// ---------------------------------------------------------------------------------------------
const walk = (dir) => readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true }).flatMap((e) => (
  e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
test('T13 (P1): every handler under functions/api/client calls requireClientCapability before it touches the database or the body', () => {
  const files = walk('functions/api/client').filter((f) => f.endsWith('.js'));
  assert.ok(files.includes('functions/api/client/me.js'));
  for (const f of files) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    const handlers = [...src.matchAll(/export async function (onRequest\w*)\s*\(/g)];
    assert.ok(handlers.length > 0, f);
    for (const h of handlers) {
      const start = h.index;
      const next = src.indexOf('export async function', start + 10);
      const body = src.slice(start, next < 0 ? src.length : next);
      // The one exception: the retired client project create answers 410 to everybody and touches neither the database nor the body.
      if (f === 'functions/api/client/projects.js' && h[1] === 'onRequestPost') {
        assert.match(body, /PROJECT_CREATE_RETIRED/);
        assert.doesNotMatch(body, /env\.DB|\.prepare\(|request\./);
        continue;
      }
      const guard = body.indexOf('requireClientCapability(');
      assert.ok(guard > 0, `${f} ${h[1]} calls requireClientCapability`);
      const before = body.slice(0, guard);
      assert.doesNotMatch(before, /env\.DB|\.prepare\(|request\.(json|text|formData|arrayBuffer)\(/, `${f} ${h[1]}: nothing runs before the check`);
    }
  }
});
test('T13 (P1): the admin client-users handler calls requireCyndiAdmin before it touches the database', () => {
  const src = readFileSync(new URL('../functions/api/admin/client-users.js', import.meta.url), 'utf8');
  const guard = src.indexOf('requireCyndiAdmin(request');
  assert.ok(guard > 0);
  assert.doesNotMatch(src.slice(0, guard).replace(/\/\/.*$/gm, ''), /env\.DB|\.prepare\(|request\.(json|text)\(/);
  assert.doesNotMatch(src, /customer_session|readCustomerSession/, 'the admin side never reads the customer cookie');
  assert.doesNotMatch(readFileSync(new URL('../functions/api/client/me.js', import.meta.url), 'utf8'), /logistics_admin|readSession|getAdminSecret/, 'the client side never reads the admin cookie');
});
test('T13 (P1): authorization code does not read the retired customers columns (client_id, portal_role, showcase_access)', () => {
  const files = ['functions/_lib/client-auth.js', 'functions/_lib/capabilities.js', 'functions/_lib/client-audit.js',
    ...walk('functions/api/client').filter((f) => f.endsWith('.js'))];
  for (const f of files) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(src, /portal_role|showcase_access|customers\.client_id|c\.client_id|customer\.client_id/, f);
  }
});
test('no personal data in the P1 files: no real-looking address, password or token literal', () => {
  const files = ['functions/_lib/capabilities.js', 'functions/_lib/client-auth.js', 'functions/_lib/client-audit.js', 'functions/_lib/tenancy-schema.js',
    'functions/api/client/me.js', 'functions/api/admin/client-users.js', ...Object.values(MIGRATIONS_0020).map((m) => `migrations/${m}`)];
  for (const f of files) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    for (const m of src.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)) {
      assert.match(m[1], /(^|\.)(example\.(com|test|net)|invalid)$|^domain$/, `${f}: ${m[0]}`);
    }
    assert.doesNotMatch(src, /password\s*[:=]\s*['"][^'"]{4,}['"]/i, f);
  }
});
// ---------------------------------------------------------------------------------------------
// Audit helper (T11, audit part)
// ---------------------------------------------------------------------------------------------
const auditRows = (sqlite) => sqlite.prepare('SELECT * FROM audit_log ORDER BY id').all();
test('audit helper: one row per event in the same batch as the change, with actor, subject, client, before/after and ip hash', async () => {
  const { env, db, sqlite } = await world({ extraEnv: { AUDIT_IP_SECRET: 'unit-test-ip-secret' } });
  const request = req('/api/client/users', { headers: { 'CF-Connecting-IP': '203.0.113.9' } });
  const ipHash = await requestIpHash(env, request);
  assert.match(ipHash, /^[a-f0-9]{32}$/);
  assert.equal(ipHash, await requestIpHash(env, req('/x', { headers: { 'CF-Connecting-IP': '203.0.113.9' } })), 'same IP, same hash');
  assert.notEqual(ipHash, await requestIpHash(env, req('/x', { headers: { 'CF-Connecting-IP': '203.0.113.10' } })));
  const params = {
    actor: { actorKind: 'client_user', actorId: '6' }, clientId: 7, customerId: 8, action: 'role.change',
    before: { role: 'client_viewer', status: 'active', email: 'leak@example.com', name: 'Leak' }, after: { role: 'client_buyer', status: 'active' },
    ipHash, note: 'by admin',
  };
  const res = await db.batch([
    db.prepare("UPDATE client_users SET role = 'client_buyer' WHERE customer_id = 8 AND role = 'client_viewer'"),
    userAuditStatement(db, params, 'changes() > 0'),
  ]);
  assert.equal(res[0].meta.changes, 1);
  const rows = auditRows(sqlite);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.deepEqual([row.actor_kind, row.actor_id, row.client_id, row.entity, row.entity_id, row.action, row.ip_hash],
    ['client_user', '6', 7, 'client_user', '8', 'role.change', ipHash]);
  assert.deepEqual(JSON.parse(row.before_json), { role: 'client_viewer', status: 'active' }, 'email and name are dropped');
  assert.deepEqual(JSON.parse(row.after_json), { role: 'client_buyer', status: 'active' });
  assert.doesNotMatch(JSON.stringify(row), /@|leak|203\.0\.113/i);
  // The change did nothing (role no longer viewer): no audit row for an action that did not happen.
  await db.batch([
    db.prepare("UPDATE client_users SET role = 'client_buyer' WHERE customer_id = 8 AND role = 'client_viewer'"),
    userAuditStatement(db, params, 'changes() > 0'),
  ]);
  assert.equal(count(sqlite, 'audit_log'), 1);
  // A failing statement rolls the audit row back with it.
  await assert.rejects(() => db.batch([
    userAuditStatement(db, { ...params, action: 'member.disable' }),
    db.prepare("UPDATE client_users SET role = 'nonsense' WHERE customer_id = 8"),
  ]));
  assert.equal(count(sqlite, 'audit_log'), 1);
});
test('audit helper: only known actions, a subject is required, no IP secret means ip_hash NULL, best-effort writer never throws', async () => {
  const { env, db, sqlite } = await world();
  assert.equal(await requestIpHash(env, req('/x', { headers: { 'CF-Connecting-IP': '203.0.113.9' } })), null);
  for (const action of USER_AUDIT_ACTIONS) assert.equal(userAuditEntry({ actor: { actorKind: 'system', actorId: 'x' }, customerId: 1, action }).action, action);
  assert.equal(USER_AUDIT_ACTIONS.length, 14);
  assert.throws(() => userAuditEntry({ actor: {}, customerId: 1, action: 'role.chnage' }), /unknown action/);
  assert.throws(() => userAuditEntry({ actor: {}, action: 'role.change' }), /customerId/);
  await userAuditWrite(db, { actor: { actorKind: 'cyndi_admin', actorId: 'ops-a' }, clientId: 7, customerId: 3, action: 'shared.login', ipHash: null });
  const row = auditRows(sqlite)[0];
  assert.equal(row.actor_kind, 'cyndi_admin');
  assert.equal(row.ip_hash, null);
  await userAuditWrite({ prepare() { throw new Error('db down'); } }, { actor: {}, customerId: 3, action: 'shared.login' }); // must not throw
  assert.equal(maskEmail('Maria@Example.com'), 'M***@Example.com');
  assert.equal(maskEmail('nonsense'), '***');
  assert.equal(snapshotOf({ role: 'client_admin', secret: 'x', expiresAt: '2027-01-01T00:00:00.000Z', nested: { a: 1 } }).secret, undefined);
  assert.equal(snapshotOf(null), null);
  assert.equal(snapshotOf({ foo: 1 }), null);
});
test('T11 (audit part): 0019b makes the table append-only; the one allowed UPDATE fills an empty client_id', async () => {
  const { db, sqlite } = await world();
  await userAuditWrite(db, { actor: { actorKind: 'system', actorId: 'x' }, clientId: null, customerId: 3, action: 'shared.extend' });
  await userAuditWrite(db, { actor: { actorKind: 'system', actorId: 'x' }, clientId: 7, customerId: 3, action: 'shared.close' });
  assert.throws(() => sqlite.prepare("UPDATE audit_log SET note = 'edit' WHERE id = 1").run(), /AUDIT_LOG_APPEND_ONLY/);
  assert.throws(() => sqlite.prepare('UPDATE audit_log SET client_id = 8 WHERE id = 2').run(), /AUDIT_LOG_APPEND_ONLY/, 'a client cannot be re-assigned once set');
  assert.throws(() => sqlite.prepare('DELETE FROM audit_log WHERE id = 1').run(), /AUDIT_LOG_APPEND_ONLY/);
  assert.equal(sqlite.prepare('UPDATE audit_log SET client_id = 7 WHERE id = 1').run().changes, 1, 'NULL -> value is the allowed backfill');
});
// ---------------------------------------------------------------------------------------------
// Migration 0020 (T12) and the audit_log ordering fix (spec §4.4 / §7.3)
// ---------------------------------------------------------------------------------------------
/** A production-shaped database with the S2 data situation: shared account, bound accounts, public sign-up, history. */
function legacyWorld({ with0019D = true, runtime = true } = {}) {
  const sqlite = prodBefore0020({ with0019D, runtime });
  if (!runtime) {
    // the run-time tables do not exist yet: part A creates them, so the history rows below wait for it
    applyWhole(sqlite, MIGRATIONS_0020.A);
  }
  addAccounts(sqlite);
  const t = '2026-01-01T00:00:00.000Z';
  sqlite.prepare("INSERT INTO showcase_meta (id, data_json, updated_at) VALUES (1, '{\"title\":\"Legacy page\"}', ?1)").run(t);
  sqlite.prepare("INSERT INTO showcase_users (username, password_hash, password_salt, status, created_at, updated_at) VALUES ('HRT','h','s','active',?1,?1), ('OLD','h','s','migrated',?1,?1)").run(t);
  sqlite.prepare("INSERT INTO orders (order_no, customer_id, items_json, item_count, total, status, created_at, status_updated_at) VALUES ('SHOWCASE-20260101-001', 3, '[]', 0, 0, 'pending', ?1, ?1), ('SW-1', 4, '[]', 0, 0, 'pending', ?1, ?1), ('SW-2', NULL, '[]', 0, 0, 'pending', ?1, ?1)").run(t);
  sqlite.prepare("INSERT INTO redemption_portals (id, customer_id, name, type, slug, status, created_by, created_at, updated_at) VALUES ('PT-1','3','Personal','PERSONAL_LINK','s1','ACTIVE','x',?1,?1), ('PT-2','4','Public one','PERSONAL_LINK','s2','ACTIVE','x',?1,?1)").run(t);
  sqlite.prepare("INSERT INTO redemption_invites (id, portal_id, recipient_name, recipient_email, token, created_at) VALUES ('IN-1','PT-1','A','a@example.com',?1,?2)").run('c'.repeat(64), t);
  const ins = sqlite.prepare('INSERT INTO audit_log (at, actor_kind, actor_id, client_id, entity, entity_id, action) VALUES (?1,?2,?3,?4,?5,?6,?7)');
  ins.run(t, 'client_user', '3', null, 'channel', 'PT-1', 'channel.create');
  ins.run(t, 'client_user', '4', null, 'channel', 'PT-2', 'channel.create');
  ins.run(t, 'cyndi_admin', 'x', null, 'redemption_order', 'SHOWCASE-20260101-001', 'order.status');
  ins.run(t, 'cyndi_admin', 'x', null, 'channel', 'PT-GONE', 'channel.close');
  ins.run(t, 'system', 'x', null, 'project', 'PRJ-NONE', 'project.cancel');
  sqlite.prepare("INSERT INTO client_projects (project_no, user_id, title, created_by, created_at, updated_at) VALUES ('PRJ-1','3','p','x',?1,?1), ('PRJ-2','4','q','x',?1,?1)").run(t);
  ins.run(t, 'client_user', '3', null, 'project', 'PRJ-1', 'project.create');
  return sqlite;
}
const PUB = (sqlite, id) => sqlite.prepare('SELECT * FROM client_users WHERE customer_id = ?1').get(id);
test('T12: fresh database: A -> B (one statement at a time) -> C -> D succeed and every verification row matches', () => {
  const sqlite = prodBefore0020({ with0019D: false, runtime: false });
  addAccounts(sqlite);
  assert.equal(count(sqlite, 'sqlite_master', "type = 'table' AND name = 'client_projects'"), 0, 'the run-time tables are absent before A');
  applyWhole(sqlite, MIGRATIONS_0020.A);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0020.A)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0020.A)));
  const b = applyOneByOne(sqlite, MIGRATIONS_0020.B);
  assert.equal(b.length, 12, 'twelve ALTER statements, one per paste');
  assert.deepEqual(b.filter((r) => r.error), []);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0020.B)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0020.B)));
  applyWhole(sqlite, MIGRATIONS_0020.C);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0020.C)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0020.C)));
  applyWhole(sqlite, MIGRATIONS_0020.D);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0020.D)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0020.D)));
});
test('T12: production-shaped database (run-time tables and columns already there): only those four columns report duplicate column name', () => {
  const sqlite = legacyWorld({ with0019D: true, runtime: true });
  applyWhole(sqlite, MIGRATIONS_0020.A);
  const b = applyOneByOne(sqlite, MIGRATIONS_0020.B);
  assert.deepEqual(b.filter((r) => r.error).map((r) => r.sql.match(/(\w+ ADD COLUMN \w+)/)[1]).sort(),
    ['orders ADD COLUMN project_no', 'showcase_products ADD COLUMN lead_time', 'showcase_products ADD COLUMN moq', 'showcase_products ADD COLUMN spec']);
  for (const r of b.filter((x) => x.error)) assert.match(r.error, /duplicate column name/i);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0020.B)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0020.B)));
  applyWhole(sqlite, MIGRATIONS_0020.C);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0020.C)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0020.C)));
  applyWhole(sqlite, MIGRATIONS_0020.D);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0020.D)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0020.D)));
});
test('T12: backfill rules: shared account -> client_shared (365 days), other bound accounts -> client_viewer, public sign-ups and disabled accounts -> no row', () => {
  const sqlite = legacyWorld();
  applyAll0020(sqlite);
  const shared = PUB(sqlite, 3);
  assert.equal(shared.role, 'client_shared');
  assert.equal(shared.client_id, 7);
  assert.equal(shared.status, 'active');
  assert.equal(shared.invited_by, 'migration:0020');
  const days = (Date.parse(shared.expires_at) - Date.now()) / 86400000;
  assert.ok(days > 364.9 && days < 365.1, `expires in about 365 days, got ${days}`);
  for (const id of [1, 2]) {
    const row = PUB(sqlite, id);
    assert.equal(row.role, 'client_viewer', `account ${id}`);
    assert.equal(row.expires_at, null);
  }
  assert.equal(PUB(sqlite, 2).client_id, 8);
  assert.equal(PUB(sqlite, 4), undefined, 'public sign-up: no row, no capability');
  assert.equal(PUB(sqlite, 5), undefined, 'disabled account: no row');
  assert.equal(count(sqlite, 'client_users', "role = 'client_admin'"), 0, 'nobody is promoted by a migration');
  assert.equal(count(sqlite, 'client_users', "role NOT IN ('client_viewer','client_shared')"), 0);
  assert.equal(count(sqlite, 'showcase_users', "status = 'active'"), 0, 'old Showcase users are closed');
  assert.equal(sqlite.prepare("SELECT status FROM showcase_users WHERE username = 'OLD'").get().status, 'migrated');
});
test('T12: client_id backfills resolve what can be resolved and leave the rest NULL', () => {
  const sqlite = legacyWorld();
  applyAll0020(sqlite);
  const one = (sql) => sqlite.prepare(sql).get();
  assert.equal(one("SELECT client_id AS c FROM orders WHERE order_no = 'SHOWCASE-20260101-001'").c, 7);
  assert.equal(one("SELECT client_id AS c FROM orders WHERE order_no = 'SW-1'").c, null, 'public sign-up order stays unassigned');
  assert.equal(one("SELECT client_id AS c FROM orders WHERE order_no = 'SW-2'").c, null);
  assert.equal(one("SELECT client_id AS c FROM client_projects WHERE project_no = 'PRJ-1'").c, 7);
  assert.equal(one("SELECT client_id AS c FROM client_projects WHERE project_no = 'PRJ-2'").c, null);
  assert.equal(one("SELECT client_id AS c FROM redemption_portals WHERE id = 'PT-1'").c, 7);
  assert.equal(one("SELECT client_id AS c FROM redemption_portals WHERE id = 'PT-2'").c, null);
  assert.equal(one("SELECT client_id AS c FROM redemption_invites WHERE id = 'IN-1'").c, 7);
  assert.equal(count(sqlite, 'showcase_products', 'client_id IS NULL'), 0, 'the catalogue is HRT today');
  assert.equal(count(sqlite, 'showcase_categories', 'client_id IS NULL'), 0);
  assert.equal(sqlite.prepare("SELECT client_id AS c FROM showcase_products WHERE id = 'p1'").get().c, 7);
  const metaRows = sqlite.prepare('SELECT client_id, data_json FROM showcase_meta_client').all();
  assert.deepEqual(metaRows.map((r) => r.client_id), [7], 'the legacy page settings row is copied to HRT only');
  assert.equal(JSON.parse(metaRows[0].data_json).title, 'Legacy page');
  assert.equal(count(sqlite, 'showcase_meta'), 1, 'the legacy row itself is left alone');
});
test('audit ordering fix: the C backfill works with the narrow 0019b trigger installed and only touches rows it can resolve', () => {
  const sqlite = legacyWorld({ with0019D: true });
  assert.equal(count(sqlite, 'sqlite_master', "type = 'trigger' AND name = 'trg_audit_no_update'"), 1, 'the trigger is in place before 0020 C runs');
  applyWhole(sqlite, MIGRATIONS_0020.A);
  applyOneByOne(sqlite, MIGRATIONS_0020.B);
  applyWhole(sqlite, MIGRATIONS_0020.C);
  const cid = (entity, id) => sqlite.prepare('SELECT client_id AS c FROM audit_log WHERE entity = ?1 AND entity_id = ?2').get(entity, id).c;
  assert.equal(cid('channel', 'PT-1'), 7);
  assert.equal(cid('channel', 'PT-2'), null, 'its owner has no client: stays NULL, which is a legal state');
  assert.equal(cid('redemption_order', 'SHOWCASE-20260101-001'), 7);
  assert.equal(cid('channel', 'PT-GONE'), null);
  assert.equal(cid('project', 'PRJ-NONE'), null);
  assert.equal(cid('project', 'PRJ-1'), 7);
  // Nothing but client_id changed: every other column is intact (the trigger would have refused otherwise).
  assert.equal(sqlite.prepare("SELECT action FROM audit_log WHERE entity_id = 'PT-1'").get().action, 'channel.create');
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0020.C)));
  const before = snapshot(sqlite);
  applyWhole(sqlite, MIGRATIONS_0020.C);
  assert.equal(snapshot(sqlite), before, 'second run: no row matches, no trigger fires');
});
test('audit ordering fix: the naive unguarded form would be refused by the trigger, which is why C guards every statement', () => {
  const sqlite = legacyWorld({ with0019D: true });
  applyWhole(sqlite, MIGRATIONS_0020.A);
  applyOneByOne(sqlite, MIGRATIONS_0020.B);
  assert.throws(
    () => sqlite.exec("UPDATE audit_log SET client_id = (SELECT p.client_id FROM redemption_portals p WHERE p.id = audit_log.entity_id) WHERE client_id IS NULL AND entity = 'channel'"),
    /AUDIT_LOG_APPEND_ONLY/,
  );
  const c = readMigration(MIGRATIONS_0020.C);
  const auditUpdates = c.split(';').filter((s) => /UPDATE audit_log/.test(s));
  assert.equal(auditUpdates.length, 3);
  for (const stmt of auditUpdates) assert.match(stmt, /client_id IS NULL[\s\S]*AND EXISTS/, 'guarded by EXISTS');
});
test('T12: replaying A, C and D changes nothing; replaying B only reports duplicate column name', () => {
  const sqlite = legacyWorld();
  applyAll0020(sqlite);
  const before = snapshot(sqlite);
  for (let i = 0; i < 2; i++) {
    applyWhole(sqlite, MIGRATIONS_0020.A);
    applyWhole(sqlite, MIGRATIONS_0020.C);
    applyWhole(sqlite, MIGRATIONS_0020.D);
    assert.equal(snapshot(sqlite), before, `replay #${i + 1} must change no row and no schema object`);
  }
  const replayB = applyOneByOne(sqlite, MIGRATIONS_0020.B);
  assert.equal(replayB.length, 12);
  for (const r of replayB) assert.match(r.error || '', /duplicate column name/i, r.sql);
  assert.equal(snapshot(sqlite), before, 'a failed B replay changes nothing');
});
test('T12: B tolerates columns that the run-time code already added (duplicate column = skip, the rest still applies)', () => {
  const sqlite = legacyWorld({ runtime: false });
  applyWhole(sqlite, MIGRATIONS_0020.A);
  sqlite.exec('ALTER TABLE orders ADD COLUMN project_no TEXT');
  sqlite.exec('ALTER TABLE showcase_products ADD COLUMN spec TEXT');
  const b = applyOneByOne(sqlite, MIGRATIONS_0020.B);
  assert.deepEqual(b.filter((r) => r.error).map((r) => r.sql.match(/ADD COLUMN (\w+)/)[1]).sort(), ['project_no', 'spec']);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0020.B)));
});
test('T12: the run-time schema code and the SQL files create the same tables and columns, and no triggers', async () => {
  const viaFiles = legacyWorld();
  applyWhole(viaFiles, MIGRATIONS_0020.A);
  applyOneByOne(viaFiles, MIGRATIONS_0020.B);
  const viaCode = prodBefore0020();
  addAccounts(viaCode);
  await ensureTenancySchema(d1(viaCode));
  const cols = (db, t) => db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS d, pk FROM pragma_table_info('${t}') ORDER BY name`).all();
  for (const t of ['client_users', 'client_user_invites']) assert.deepEqual(cols(viaCode, t), cols(viaFiles, t), t);
  assert.deepEqual(cols(viaCode, 'customers').filter((c) => c.name === 'sessions_valid_after'), cols(viaFiles, 'customers').filter((c) => c.name === 'sessions_valid_after'));
  const idx = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_client_users_client','ux_cui_pending','idx_cui_client') ORDER BY name").all();
  assert.deepEqual(idx(viaCode), idx(viaFiles));
  assert.equal(count(viaCode, 'sqlite_master', "type = 'trigger' AND name LIKE 'trg_client%'"), 0, 'run-time code never creates the 0020b triggers');
  // Part B in the file and the constant list name the same columns.
  const b = readMigration(MIGRATIONS_0020.B);
  for (const [table, col] of TEN_COLUMNS) assert.match(b, new RegExp(`ALTER TABLE ${table} ADD COLUMN ${col}\\b`), `${table}.${col}`);
  assert.equal(TEN_COLUMNS.length, 12);
  // The per-client page settings table: same shape through the run-time DDL and through part A.
  const viaCodeMeta = new DatabaseSync(':memory:');
  viaCodeMeta.exec(TEN_META_CLIENT_DDL);
  assert.deepEqual(cols(viaCodeMeta, 'showcase_meta_client'), cols(viaFiles, 'showcase_meta_client'));
  assert.ok(TEN_TABLES_DDL.length >= 5);
  // a second call is a no-op and keeps the migrated DB intact
  await ensureTenancySchema(d1(viaCode));
});
test('T12: files carry the warnings and verification queries; A, B and C hold no triggers; D holds only the three triggers and a rollback', () => {
  for (const f of Object.values(MIGRATIONS_0020)) assert.match(readMigration(f), /VERIFICATION/, f);
  assert.match(readMigration(MIGRATIONS_0020.B), /NOT RE-RUNNABLE/);
  assert.match(readMigration(MIGRATIONS_0020.B), /ONE STATEMENT AT A TIME/);
  for (const f of [MIGRATIONS_0020.A, MIGRATIONS_0020.B, MIGRATIONS_0020.C]) assert.doesNotMatch(readMigration(f), /CREATE TRIGGER/i, `${f} has no trigger`);
  const d = readMigration(MIGRATIONS_0020.D);
  const dCode = d.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.equal((dCode.match(/CREATE TRIGGER IF NOT EXISTS/g) || []).length, 3);
  assert.equal((dCode.match(/CREATE TRIGGER/g) || []).length, 3, 'nothing but IF NOT EXISTS triggers');
  assert.match(d, /-- ROLLBACK/);
  assert.equal((d.match(/DROP TRIGGER IF EXISTS/g) || []).length, 3);
  // the rule-by-rule statements of the spec are present
  const c = readMigration(MIGRATIONS_0020.C);
  assert.match(c, /\+365 days/);
  assert.doesNotMatch(c, /\+30 days/, 'the spec sample SQL said 30 days; the owner decision U5 is 365');
  assert.doesNotMatch(c, /INSERT OR IGNORE/i);
  assert.match(c, /lower\(c\.email\) LIKE '%\.invalid'/);
  assert.match(c, /lower\(c\.email\) NOT LIKE '%\.invalid'/);
  assert.match(c, /UPDATE showcase_users SET status = 'migrated'/);
  for (const f of Object.values(MIGRATIONS_0020)) {
    for (const line of readMigration(f).split('\n').filter((l) => /--remote/.test(l))) assert.match(line, /Never use/, `${f}: --remote only appears in the warning`);
  }
  // D1 refuses more than 5 terms in one compound SELECT (found on the local D1: "too many terms in compound SELECT").
  // node:sqlite allows 500, so the limit is checked here by counting.
  for (const f of Object.values(MIGRATIONS_0020)) {
    const sql = readMigration(f);
    const verification = sql.slice(sql.indexOf('-- VERIFICATION')).split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(';')[0];
    assert.ok((verification.match(/UNION ALL/g) || []).length + 1 <= 5, `${f}: at most 5 compound terms in the verification query`);
  }
});
// ---------------------------------------------------------------------------------------------
// 0020b: last client_admin (T5 safety net)
// ---------------------------------------------------------------------------------------------
test('0020b: the last active client_admin of a client cannot be demoted, disabled, moved, deleted or have the account disabled', () => {
  const sqlite = legacyWorld();
  applyAll0020(sqlite);
  // C already gave the bound accounts 6..11 a client_viewer row; promote the ones this test needs.
  const ins = { run: (id, client, role) => assert.equal(sqlite.prepare('UPDATE client_users SET role = ?3 WHERE customer_id = ?1 AND client_id = ?2').run(id, client, role).changes, 1) };
  ins.run(6, 7, 'client_admin');
  ins.run(7, 7, 'client_designer');
  ins.run(10, 8, 'client_admin');
  const lastAdmin = /LAST_CLIENT_ADMIN/;
  assert.throws(() => sqlite.prepare("UPDATE client_users SET role = 'client_viewer' WHERE customer_id = 6").run(), lastAdmin, 'demote');
  assert.throws(() => sqlite.prepare("UPDATE client_users SET status = 'disabled' WHERE customer_id = 6").run(), lastAdmin, 'disable');
  assert.throws(() => sqlite.prepare('UPDATE client_users SET client_id = 8 WHERE customer_id = 6').run(), lastAdmin, 'move to another client');
  assert.throws(() => sqlite.prepare('DELETE FROM client_users WHERE customer_id = 6').run(), lastAdmin, 'delete');
  assert.throws(() => sqlite.prepare("UPDATE customers SET status = 'disabled' WHERE id = 6").run(), lastAdmin, 'disable the account');
  // Other roles and other fields are free.
  assert.equal(sqlite.prepare("UPDATE client_users SET role = 'client_viewer' WHERE customer_id = 7").run().changes, 1);
  assert.equal(sqlite.prepare("UPDATE client_users SET expires_at = NULL, invited_by = 'x' WHERE customer_id = 6").run().changes, 1);
  // A second admin makes the first one removable; then the second is the last one.
  ins.run(9, 7, 'client_admin');
  assert.equal(sqlite.prepare("UPDATE client_users SET role = 'client_viewer' WHERE customer_id = 6").run().changes, 1);
  assert.throws(() => sqlite.prepare("UPDATE client_users SET role = 'client_viewer' WHERE customer_id = 9").run(), lastAdmin, 'the other one is now the last');
  // Two admins demoting each other: the second statement loses.
  assert.equal(sqlite.prepare("UPDATE client_users SET role = 'client_admin' WHERE customer_id = 6").run().changes, 1);
  assert.equal(sqlite.prepare("UPDATE client_users SET status = 'disabled' WHERE customer_id = 6").run().changes, 1);
  assert.throws(() => sqlite.prepare("UPDATE client_users SET status = 'disabled' WHERE customer_id = 9").run(), lastAdmin);
  // An admin whose customer account is disabled does not count as "another admin".
  sqlite.prepare("UPDATE client_users SET status = 'active' WHERE customer_id = 6").run();
  sqlite.prepare("UPDATE customers SET status = 'disabled' WHERE id = 6").run();
  assert.throws(() => sqlite.prepare("UPDATE client_users SET role = 'client_viewer' WHERE customer_id = 9").run(), lastAdmin);
  // Another client is independent, and switching a whole client off goes through clients.status.
  assert.throws(() => sqlite.prepare("UPDATE client_users SET role = 'client_viewer' WHERE customer_id = 10").run(), lastAdmin);
  assert.equal(sqlite.prepare("UPDATE clients SET status = 'disabled' WHERE id = 8").run().changes, 1);
});
test('0020b: without the triggers (before D) the same demotion goes through, so the code check is the primary guard', () => {
  const sqlite = legacyWorld();
  applyAll0020(sqlite, { withD: false });
  sqlite.prepare("UPDATE client_users SET role = 'client_admin' WHERE customer_id = 6").run();
  assert.equal(sqlite.prepare("UPDATE client_users SET role = 'client_viewer' WHERE customer_id = 6").run().changes, 1);
});
test('0019b already holds the narrow audit trigger the spec asks for (no 0019 change needed)', () => {
  const d = readMigration(M0019.D);
  assert.match(d, /OLD\.client_id IS NULL AND NEW\.client_id IS NOT NULL/);
  assert.match(d, /BEFORE DELETE ON audit_log/);
});
// =============================================================================================
// P2: the switched customer endpoints (user-permission-design.md §5.4, tests T1-T4, T6, T13, T16, T17, T19-T21)
// =============================================================================================
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const callOf = (handler, env) => (path, { cookie, method = 'GET', body, headers, ip } = {}) => handler({
  request: req(path, { method, cookie, body, headers: { ...(ip ? { 'CF-Connecting-IP': ip } : {}), ...headers } }), env, waitUntil: () => {},
});
const jsonOf = async (res) => res.clone().json().catch(() => null);
const CONTACT = { name: 'Buyer', email: 'buyer@example.com' };
const UPLOAD_PATH = '/api/portal/mockup-upload';
const uploadFor = (env, cookie, projectNo = 'PRJ-26-001') => {
  const form = new FormData();
  form.set('projectNo', projectNo);
  form.set('file', new File([PNG], 'a.png', { type: 'image/png' }));
  return uploadPost({ request: new Request(`${BASE}${UPLOAD_PATH}`, { method: 'POST', body: form, headers: cookie ? { Cookie: cookie } : {} }),
    env: { ...env, MEDIA: { async put() {} } } });
};
// Every switched client-tier endpoint with the capability it needs: [label, capability, (env, cookie) => Response].
const SWITCHED = [
  ['GET /api/showcase', 'catalog.view', (env, c) => callOf(showcaseGet, env)('/api/showcase', { cookie: c })],
  ['GET /api/showcase/media', 'catalog.view', (env, c) => callOf(showcaseMediaGet, env)('/api/showcase/media?id=33333333-3333-4333-8333-333333333333', { cookie: c })],
  ['GET /api/showcase/orders', 'order.place', (env, c) => callOf(scOrdersGet, env)('/api/showcase/orders', { cookie: c })],
  ['POST /api/showcase/orders', 'order.place', (env, c) => callOf(scOrdersPost, env)('/api/showcase/orders', { cookie: c, method: 'POST', body: { contact: CONTACT, items: [{ productId: 'pa2', quantity: 1 }] } })],
  // GET /api/portal/dashboard needs only a membership (any member); see tests/portal-access.test.mjs for its role matrix.
  ['POST /api/portal/dashboard confirmOrder', 'order.confirm', (env, c) => callOf(dashPost, env)('/api/portal/dashboard/', { cookie: c, method: 'POST', body: { action: 'confirmOrder', projectNo: 'PRJ-26-999' } })],
  ['GET /api/portal/portals', 'redemption.manage', (env, c) => callOf(portalsGet, env)('/api/portal/portals/', { cookie: c })],
  ['POST /api/portal/portals listInvites', 'redemption.manage', (env, c) => callOf(portalsPost, env)('/api/portal/portals/', { cookie: c, method: 'POST', body: { action: 'listInvites', portalId: 'nope' } })],
  ['POST /api/portal/portals pendingApprovals', 'redemption.approve', (env, c) => callOf(portalsPost, env)('/api/portal/portals/', { cookie: c, method: 'POST', body: { action: 'pendingApprovals' } })],
  ['GET /api/portal/download', 'catalog.download', (env, c) => callOf(downloadGet, env)('/api/portal/download?productId=pa1', { cookie: c })],
  // POST /api/portal/mockup-upload is retired (410 for everyone, tests/legacy-gates.test.mjs), so it is not a capability endpoint any more.
  ['GET /api/portal/project', 'shortlist.view', (env, c) => callOf(projectGet, env)('/api/portal/project', { cookie: c })],
];
const snapshotTables = (sqlite, tables) => JSON.stringify(tables.map((t) => sqlite.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()));
const TOUCHED = ['client_users', 'client_projects', 'orders', 'redemption_portals', 'redemption_invites', 'customers', 'inventory', 'showcase_products'];
const keysOf = (value, out = new Set()) => {
  if (Array.isArray(value)) value.forEach((v) => keysOf(v, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { out.add(k); keysOf(v, out); }
  return out;
};
const badKeys = (value, re) => [...keysOf(value)].filter((k) => re.test(k));

test('T1 (P2): a public sign-up cookie gets 403 NO_MEMBERSHIP on every switched endpoint (reads and writes) and nothing is written', async () => {
  const w = await p2World();
  const before = snapshotTables(w.sqlite, TOUCHED);
  for (const [label, , run] of SWITCHED) {
    const res = await run(w.env, w.cookies.signup);
    assert.equal(res.status, 403, label);
    assert.equal((await jsonOf(res))?.code, 'NO_MEMBERSHIP', label);
  }
  for (const action of Object.keys(DASHBOARD_ACTION_CAPS)) {
    const res = await callOf(dashPost, w.env)('/api/portal/dashboard/', { cookie: w.cookies.signup, method: 'POST', body: { action, projectNo: 'PRJ-26-001', productId: 'pa1' } });
    assert.equal(res.status, 403, action);
  }
  for (const action of ['createPortal', 'updatePortal', 'setItems', 'importInvites', 'sendInvites', 'approveOrder', 'rejectOrder', 'pendingApprovals']) {
    const res = await callOf(portalsPost, w.env)('/api/portal/portals/', { cookie: w.cookies.signup, method: 'POST', body: { action, portalId: w.portalA } });
    assert.equal(res.status, 403, action);
  }
  assert.equal(snapshotTables(w.sqlite, TOUCHED), before, 'every refused call left the database as it was');
  // The old shop endpoints still work for it, and say so: no member summary, no company data.
  const me = await jsonOf(await callOf(meLegacyGet, w.env)('/api/me', { cookie: w.cookies.signup }));
  assert.equal(me.user.email, 'signup@example.com');
  assert.equal(me.member, null);
  const auth = await jsonOf(await callOf(scAuthGet, w.env)('/api/showcase/auth', { cookie: w.cookies.signup }));
  assert.deepEqual({ a: auth.authenticated, m: auth.member, s: auth.showcaseAccess, c: auth.capabilities }, { a: true, m: false, s: false, c: [] });
});
test('T1 (P2): creating an account through the public sign-up endpoint grants no membership and no capability, ever', async () => {
  const w = await p2World();
  const env = { ...w.env, CUSTOMER_PBKDF2_ITERATIONS: '10000' };
  w.sqlite.exec('ALTER TABLE customers ADD COLUMN created_at TEXT'); // the lean fixture table has no such column
  const before = count(w.sqlite, 'client_users');
  const res = await callOf(registerPost, env)('/api/register', { method: 'POST', ip: '198.51.100.1', body: { email: 'new.person@example.com', password: 'Passw0rd!', displayName: 'New' } });
  assert.equal(res.status, 201);
  const cookie = res.headers.get('Set-Cookie').split(';')[0];
  assert.equal(count(w.sqlite, 'client_users'), before);
  for (const [label, , run] of SWITCHED) assert.equal((await run(env, cookie)).status, 403, label);
  assert.equal((await callOf(meGet, env)('/api/client/me', { cookie })).status, 403);
  const row = w.sqlite.prepare("SELECT client_id, showcase_access, portal_role FROM customers WHERE email = 'new.person@example.com'").get();
  assert.deepEqual({ ...row }, { client_id: null, showcase_access: 0, portal_role: 'viewer' });
});
test('T1 (P2): the account bound to a client only through the OLD column (no membership row) is refused too', async () => {
  const w = await p2World({ members: false });
  const cookie = await customerCookie(w.env, 6);
  for (const [label, , run] of SWITCHED) assert.equal((await run(w.env, cookie)).status, 403, label);
});
test('T3 (P2): cross-role matrix generated from the capability table: entitled -> goes through, every other role -> 403 NO_CAPABILITY', async () => {
  for (const [label, cap, run] of SWITCHED) {
    for (const name of Object.keys(MEMBERS)) {
      const w = await p2World(); // a fresh database per call: the order POST and the project POST write
      const res = await run(w.env, w.cookies[name]);
      if (capsForRole(MEMBERS[name][2]).has(cap)) {
        assert.ok(![401, 403, 415].includes(res.status) && res.status < 500, `${label} as ${name} -> ${res.status}`);
      } else {
        assert.equal(res.status, 403, `${label} as ${name}`);
        assert.equal((await jsonOf(res)).code, 'NO_CAPABILITY', `${label} as ${name}`);
      }
    }
  }
});
test('T3 (P2): the dashboard needs the capability of each ACTION (table in the library), the endpoint and the library agree', async () => {
  const w = await p2World();
  const post = (name, body) => callOf(dashPost, w.env)('/api/portal/dashboard/', { cookie: w.cookies[name], method: 'POST', body });
  for (const [action, cap] of Object.entries(DASHBOARD_ACTION_CAPS)) {
    for (const name of Object.keys(MEMBERS)) {
      const res = await post(name, { action, projectNo: 'PRJ-26-001', productId: 'pa1', title: 'x', index: 99, reason: 'r', imageUrl: '/api/media?key=k', fileName: 'f.png', items: [] });
      if (capsForRole(MEMBERS[name][2]).has(cap)) assert.ok(![401, 403].includes(res.status), `${action} as ${name} -> ${res.status}`);
      else assert.deepEqual([res.status, (await jsonOf(res)).code], [403, 'NO_CAPABILITY'], `${action} as ${name}`);
    }
  }
  assert.equal((await post('admin', { action: 'dropEverything' })).status, 400, 'unknown action');
  assert.equal((await post('viewer', { action: 'dropEverything' })).status, 400, 'unknown action, even for a viewer');
  // The library refuses on its own too (default deny) when it gets a scope.
  await assert.rejects(() => mutateDashboard(w.db, { id: 8 }, { action: 'confirmShortlist', projectNo: 'PRJ-26-001' }, { clientId: 7, caps: capsForRole('client_viewer') }),
    (e) => e.status === 403 && e.code === 'NO_CAPABILITY');
});
test('T3 (P2): writes need a JSON content type (415) and a same-origin request (403)', async () => {
  const w = await p2World();
  const raw = (handler, path, headers, body = '{"action":"createProject"}') => handler({
    request: new Request(`${BASE}${path}`, { method: 'POST', headers: { Cookie: w.cookies.admin, ...headers }, body }), env: w.env, waitUntil: () => {},
  });
  for (const [handler, path] of [[dashPost, '/api/portal/dashboard/'], [portalsPost, '/api/portal/portals/'], [scOrdersPost, '/api/showcase/orders']]) {
    assert.equal((await raw(handler, path, { 'Content-Type': 'text/plain' })).status, 415, path);
  }
  for (const [handler, path] of [[dashPost, '/api/portal/dashboard/'], [portalsPost, '/api/portal/portals/']]) {
    assert.equal((await raw(handler, path, { 'Content-Type': 'application/json', Origin: 'https://evil.example' })).status, 403, path);
  }
});
test('T2: cross-client matrix: client B (admin and viewer) against client A projects, orders, products, images and channels: 404 or "not found", database unchanged', async () => {
  const w = await p2World();
  const dash = (name, body) => callOf(dashPost, w.env)('/api/portal/dashboard/', { cookie: w.cookies[name], method: 'POST', body });
  const portals = (name, body) => callOf(portalsPost, w.env)('/api/portal/portals/', { cookie: w.cookies[name], method: 'POST', body });
  const before = snapshotTables(w.sqlite, TOUCHED);
  // Projects: every action on A's project number, by B's admin (who holds every capability), is a 404.
  for (const body of [
    { action: 'addShortlist', productId: 'pb1' }, { action: 'removeShortlist', index: 0 }, { action: 'confirmShortlist' },
    { action: 'confirmOrder', items: [{ qty: 1 }] },
  ]) {
    const res = await dash('adminB', { ...body, projectNo: 'PRJ-26-001' });
    assert.equal(res.status, 404, body.action);
  }
  // The old mockup actions and the old upload route are retired: 410 whoever asks, whichever project (tests/legacy-gates.test.mjs).
  for (const body of [{ action: 'uploadMockup', fileName: 'x.png' }, { action: 'confirmMockup' }, { action: 'returnMockup', reason: 'r' }, { action: 'removeMockup', index: 0 }]) {
    assert.equal((await dash('adminB', { ...body, projectNo: 'PRJ-26-001' })).status, 410, body.action);
  }
  assert.equal((await uploadFor(w.env, w.cookies.adminB, 'PRJ-26-001')).status, 410, 'the old upload route is gone');
  // Reads show only B's own rows.
  const dB = await jsonOf(await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: w.cookies.adminB }));
  assert.deepEqual(dB.projects.map((p) => p.id), ['PRJ-26-002']);
  assert.deepEqual(dB.orders.map((o) => o.id), ['SHOWCASE-20260101-003'], 'only B\'s own order rows');
  assert.deepEqual(dB.showcase.map((p) => p.id), ['pb1']);
  assert.doesNotMatch(JSON.stringify(dB), /PRJ-26-001|PRJ-26-003|HD-01|Hoodie|HRT project/);
  // Orders, order lists, cancellation, products, images.
  for (const no of ['SHOWCASE-20260101-001', 'SHOWCASE-20260101-002']) {
    assert.equal((await callOf(ordersGet, w.env)(`/api/orders?orderNo=${no}`, { cookie: w.cookies.adminB })).status, 404, no);
    assert.equal((await callOf(scOrdersGet, w.env)(`/api/showcase/orders?orderNo=${no}`, { cookie: w.cookies.adminB })).status, 404, no);
    assert.equal((await callOf(scOrdersPost, w.env)('/api/showcase/orders', { cookie: w.cookies.adminB, method: 'POST', body: { op: 'cancel', orderNo: no } })).status, 404, no);
  }
  const listB = await jsonOf(await callOf(scOrdersGet, w.env)('/api/showcase/orders', { cookie: w.cookies.adminB }));
  assert.deepEqual(listB.orders.map((o) => o.orderNo), ['SHOWCASE-20260101-003']);
  const mineB = await jsonOf(await callOf(ordersMineGet, w.env)('/api/orders/mine', { cookie: w.cookies.adminB }));
  assert.deepEqual(mineB.orders.map((o) => o.orderNo).sort(), ['SHOWCASE-20260101-003']);
  const place = await callOf(scOrdersPost, w.env)('/api/showcase/orders', { cookie: w.cookies.adminB, method: 'POST', body: { contact: CONTACT, items: [{ productId: 'pa1', quantity: 5 }] } });
  assert.equal(place.status, 400, "A's product cannot be ordered by B");
  assert.match((await jsonOf(place)).error, /product not found/);
  assert.equal((await callOf(downloadGet, w.env)('/api/portal/download?productId=pa1', { cookie: w.cookies.adminB })).status, 404);
  assert.equal((await callOf(downloadGet, w.env)('/api/portal/download?productId=pb1', { cookie: w.cookies.adminB })).status, 200, 'B\'s own product');
  assert.equal((await callOf(showcaseMediaGet, w.env)('/api/showcase/media?id=33333333-3333-4333-8333-333333333333', { cookie: w.cookies.adminB })).status, 404, 'image in A\'s category');
  assert.equal((await callOf(showcaseMediaGet, w.env)('/api/showcase/media?id=11111111-1111-4111-8111-111111111111', { cookie: w.cookies.adminB })).status, 404, 'image used by A\'s product');
  assert.equal((await callOf(showcaseMediaGet, w.env)('/api/showcase/media?id=22222222-2222-4222-8222-222222222222', { cookie: w.cookies.adminB })).status, 200, 'B\'s own image');
  const sc = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.adminB }));
  assert.deepEqual(sc.categories.flatMap((c) => c.products.map((p) => p.id)), ['pb1']);
  // Channels: A's portal id in every management action is a 404; B's list holds only B's.
  for (const action of ['updatePortal', 'deletePortal', 'clearTestData', 'rotateOpenToken', 'setItems', 'importInvites', 'listInvites', 'getInviteTokens', 'markSent', 'sendInvites']) {
    assert.equal((await portals('adminB', { action, portalId: w.portalA, status: 'CLOSED', items: [], invites: [], ids: [] })).status, 404, action);
  }
  assert.equal((await portals('adminB', { action: 'approveOrder', orderNo: 'RDM-00001' })).status, 404);
  const lB = await jsonOf(await callOf(portalsGet, w.env)('/api/portal/portals/', { cookie: w.cookies.adminB }));
  assert.deepEqual(lB.portals.map((p) => p.id), [w.portalB]);
  assert.deepEqual(lB.products.map((p) => p.id), ['pb1']);
  assert.equal((await portals('adminB', { action: 'setItems', portalId: w.portalB, items: [{ productId: 'pa1' }] })).status, 400, 'a channel cannot use another client\'s product');
  assert.equal(snapshotTables(w.sqlite, TOUCHED), before, 'nothing of A changed (and B changed nothing either)');
});
test('T2: the same holds for B\'s viewer (no shortlist action is possible, nothing of A is visible) and for A against B', async () => {
  const w = await p2World();
  const dB = await jsonOf(await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: w.cookies.viewerB }));
  assert.deepEqual(dB.projects.map((p) => p.id), ['PRJ-26-002']);
  assert.equal((await callOf(dashPost, w.env)('/api/portal/dashboard/', { cookie: w.cookies.viewerB, method: 'POST', body: { action: 'confirmShortlist', projectNo: 'PRJ-26-001' } })).status, 403);
  const dA = await jsonOf(await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: w.cookies.admin }));
  assert.deepEqual(dA.projects.map((p) => p.id).sort(), ['PRJ-26-001', 'PRJ-26-003']);
  assert.doesNotMatch(JSON.stringify(dA), /PRJ-26-002|Other project|OT-01/);
  assert.equal((await callOf(scOrdersGet, w.env)('/api/showcase/orders?orderNo=SHOWCASE-20260101-003', { cookie: w.cookies.admin })).status, 404);
  assert.equal((await callOf(downloadGet, w.env)('/api/portal/download?productId=pb1', { cookie: w.cookies.admin })).status, 404);
  assert.equal((await callOf(portalsPost, w.env)('/api/portal/portals/', { cookie: w.cookies.admin, method: 'POST', body: { action: 'updatePortal', portalId: w.portalB, name: 'x' } })).status, 404);
});
test('T2: shipment photos of another client\'s showcase order are a 404, the member and the client\'s order.view role get the file', async () => {
  const w = await p2World();
  w.sqlite.exec(readMigration('0012_shipments.sql'));
  w.sqlite.exec(`INSERT INTO shipments (order_no, status, created_at, updated_at) VALUES ('SHOWCASE-20260101-002', 'pending', 't', 't');
    INSERT INTO shipment_photos (shipment_id, r2_key, content_type, size_bytes, created_at) VALUES (1, 'shipments/x.jpg', 'image/jpeg', 10, 't')`);
  const env = { ...w.env, MEDIA: { async get() { return { body: 'jpegbytes' }; } } };
  const get = (cookie) => callOf(photoGet, env)('/api/orders/shipment-photo?orderNo=SHOWCASE-20260101-002&id=1', { cookie });
  assert.equal((await get(w.cookies.adminB)).status, 404, 'other client');
  assert.equal((await get(w.cookies.signup)).status, 404, 'public sign-up');
  assert.equal((await get(undefined)).status, 404, 'anonymous');
  assert.equal((await get(w.cookies.viewer)).status, 404, 'same client, no order capability');
  assert.equal((await get(w.cookies.designer)).status, 404, 'same client, no order capability');
  assert.equal((await get(w.cookies.admin)).status, 200, 'client admin sees the client\'s orders (order.view)');
  assert.equal((await get(w.cookies.buyer)).status, 200, 'the buyer who placed it');
  assert.equal((await get(w.cookies.shared)).status, 404, 'a colleague with order.place sees only their own orders');
});
test('T4: price and stock keys are absent for viewer and designer in every client response, present for client_admin (positive control)', async () => {
  const w = await p2World();
  const reads = [
    ['dashboard', callOf(dashGet, w.env), '/api/portal/dashboard/'],
    ['showcase', callOf(showcaseGet, w.env), '/api/showcase'],
    ['portals', callOf(portalsGet, w.env), '/api/portal/portals/'],
    ['project', callOf(projectGet, w.env), '/api/portal/project'],
    ['me', callOf(meGet, w.env), '/api/client/me'],
    ['mine', callOf(ordersMineGet, w.env), '/api/orders/mine'],
    ['legacy me', callOf(meLegacyGet, w.env), '/api/me'],
    ['showcase auth', callOf(scAuthGet, w.env), '/api/showcase/auth'],
  ];
  for (const name of ['viewer', 'designer']) {
    for (const [label, call, path] of reads) {
      const res = await call(path, { cookie: w.cookies[name] });
      if (res.status !== 200) { assert.equal(res.status, 403, `${label} as ${name}`); continue; }
      const body = await res.json();
      assert.deepEqual(badKeys(body, PRICE_KEY_RE), [], `${label} as ${name}: price keys`);
      assert.deepEqual(badKeys(body, STOCK_KEY_RE), [], `${label} as ${name}: stock keys`);
    }
    for (const orderNo of ['SHOWCASE-20260101-001']) assert.equal((await callOf(ordersGet, w.env)(`/api/orders?orderNo=${orderNo}`, { cookie: w.cookies[name] })).status, 404);
  }
  // The positive control: the same endpoints do carry them for the admin, so the scan can fail.
  const admin = {
    showcase: await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.admin })),
    dashboard: await jsonOf(await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: w.cookies.admin })),
    order: await jsonOf(await callOf(ordersGet, w.env)('/api/orders?orderNo=SHOWCASE-20260101-001', { cookie: w.cookies.admin })),
  };
  assert.ok(badKeys(admin.showcase, PRICE_KEY_RE).length >= 3 && badKeys(admin.showcase, STOCK_KEY_RE).length >= 1);
  assert.ok(badKeys(admin.dashboard, PRICE_KEY_RE).length >= 2 && badKeys(admin.dashboard, STOCK_KEY_RE).length >= 1);
  assert.ok(badKeys(admin.order, PRICE_KEY_RE).includes('total'));
});
test('T4: what a viewer / designer does see: the catalogue without price keys, no stock, shortlist price slot empty, no orders or inventory section, no recipient e-mail', async () => {
  const w = await p2World();
  const sc = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.viewer }));
  const hoodie = sc.categories[0].products.find((p) => p.id === 'pa1');
  assert.deepEqual(Object.keys(hoodie).sort(), ['colors', 'compact', 'description', 'features', 'gallery', 'id', 'image', 'leadTime', 'materials', 'moq', 'name', 'sizeChart', 'sizes', 'sku', 'spec']);
  assert.deepEqual(sc.meta.recipients, [{ name: 'Rita Example', company: 'Example Co' }]);
  assert.equal(sc.meta.disclaimer, undefined, 'the price disclaimer goes to roles that see prices');
  assert.doesNotMatch(JSON.stringify(sc), /rita@example|stock|available/);
  const d = await jsonOf(await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: w.cookies.designer }));
  assert.equal('orders' in d, false);
  assert.equal('inventory' in d, false);
  assert.deepEqual(d.projects.find((p) => p.id === 'PRJ-26-001').shortlist, [['Hoodie', 'HD-01', null, '']]);
  assert.equal('orderCount' in d.projects[0], false);
  assert.ok(d.projects.find((p) => p.id === 'PRJ-26-001').mockups.length === 1, 'the designer has mockup.view');
  const v = await jsonOf(await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: w.cookies.viewer }));
  assert.deepEqual(v.projects.find((p) => p.id === 'PRJ-26-001').mockups, [], 'D23: the viewer gets no mockups');
  assert.deepEqual(Object.keys(v.showcase[0]).sort(), ['category', 'colors', 'id', 'image', 'name', 'sizes', 'sku']);
  const admin = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.admin }));
  assert.match(admin.meta.disclaimer, /prices/);
  assert.ok(admin.categories[0].products.find((p) => p.id === 'pa1').stock.length === 2);
  const buyer = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.buyer }));
  assert.ok(buyer.categories[0].products[0].pricing && buyer.categories[0].products[0].stock, 'buyer: price.view and inventory.view');
});
test('T2: page settings (title, project name, date, recipients) are per client: client B never receives client A\'s', async () => {
  const w = await p2World();
  const secretsOfA = /Rita|Example Co|rita@|"Proj"|SHOWCASE"|1\/1\/26/;
  for (const who of ['adminB', 'viewerB']) {
    const sc = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies[who] }));
    assert.equal(sc.meta.title, 'OTHERSHOW', who);
    assert.equal(sc.meta.projectName, 'OtherProj');
    assert.deepEqual(sc.meta.recipients, [{ name: 'Otto Other', company: 'Other Co' }]);
    assert.doesNotMatch(JSON.stringify(sc.meta), secretsOfA, `${who}: nothing of client A in the settings`);
    assert.doesNotMatch(JSON.stringify(sc.meta), /otto@/, 'recipient e-mail addresses never leave the server');
  }
  // Client A still gets its own settings, and the price disclaimer follows price.view per role.
  const a = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.admin }));
  assert.equal(a.meta.title, 'SHOWCASE');
  assert.doesNotMatch(JSON.stringify(a.meta), /Otto|Other/);
  const vb = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.viewerB }));
  assert.equal(vb.meta.disclaimer, undefined);
  const ab = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.adminB }));
  assert.equal(ab.meta.disclaimer, 'Other client prices', 'client_admin sees prices: the disclaimer is its own client\'s');
  // A client with no settings row gets null, never another client's row (the legacy global row is not read at all).
  w.sqlite.exec('DELETE FROM showcase_meta_client WHERE client_id = 8');
  const none = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.viewerB }));
  assert.equal(none.meta, null);
  assert.doesNotMatch(JSON.stringify(none), secretsOfA);
});
test('T2: admin page settings: saveMeta writes the requested client\'s row only; several clients and no clientId is refused', async () => {
  const w = await p2World();
  const admin = await adminCookie();
  const post = (body) => callOf(adminShowcasePost, w.env)('/api/admin/showcase', { cookie: admin, method: 'POST', body });
  const rowOf = (id) => w.sqlite.prepare('SELECT data_json FROM showcase_meta_client WHERE client_id = ?1').get(id)?.data_json;
  const aBefore = rowOf(7);
  const refused = await post({ op: 'saveMeta', meta: { title: 'NO CLIENT' } });
  assert.equal(refused.status, 400);
  assert.equal(rowOf(7), aBefore);
  assert.equal(rowOf(8).includes('NO CLIENT'), false);
  assert.equal((await post({ op: 'saveMeta', clientId: 8, meta: { title: 'B NEW', recipients: [{ name: 'Bea', company: 'B Co' }] } })).status, 200);
  assert.equal(JSON.parse(rowOf(8)).title, 'B NEW');
  assert.equal(rowOf(7), aBefore, 'client A untouched');
  assert.equal(count(w.sqlite, 'showcase_meta', "data_json LIKE '%B NEW%'"), 0, 'the legacy global row is not written any more');
  const sc = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.viewerB }));
  assert.equal(sc.meta.title, 'B NEW');
  assert.doesNotMatch(JSON.stringify(sc.meta), /Rita|Example Co/);
  assert.equal((await post({ op: 'saveMeta', clientId: 99, meta: { title: 'X' } })).status, 400, 'unknown client');
  // The admin editor reads the same per-client row.
  const get = (q) => callOf(adminShowcaseGet, w.env)(`/api/admin/showcase${q}`, { cookie: admin });
  assert.equal((await jsonOf(await get('?clientId=8'))).meta.title, 'B NEW');
  assert.equal((await jsonOf(await get('?clientId=7'))).meta.title, 'SHOWCASE');
  assert.equal((await jsonOf(await get(''))).meta, null, 'several clients and none requested: no row is guessed');
  // Customer cookies are not admin cookies.
  assert.equal((await callOf(adminShowcaseGet, w.env)('/api/admin/showcase', { cookie: w.cookies.admin })).status, 401);
});
test('T4: activity lines that print an amount are not sent to a role without price.view', async () => {
  const w = await p2World();
  w.sqlite.exec(`INSERT INTO client_project_activity (project_no, actor, actor_role, action, detail, created_at) VALUES
    ('PRJ-26-001', 'Cyndi', 'admin', 'order_created', 'ORD-26-001-01 created · $380.00 · 10 pcs', '2026-02-01T00:00:00Z'),
    ('PRJ-26-001', 'Cyndi', 'admin', 'shortlist_published', 'Shortlist published', '2026-01-01T00:00:00Z')`);
  const dv = await jsonOf(await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: w.cookies.viewer }));
  assert.doesNotMatch(JSON.stringify(dv), /380\.00|order_created/);
  assert.match(JSON.stringify(dv), /shortlist_published/);
  const da = await jsonOf(await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: w.cookies.admin }));
  assert.match(JSON.stringify(da), /380\.00/);
});
test('T6 (P2): the admin cookie is nothing on the switched endpoints, the customer cookie is nothing on admin endpoints, both together keep to their own side', async () => {
  const w = await p2World();
  const admin = await adminCookie('root-admin');
  for (const [label, , run] of SWITCHED) assert.equal((await run(w.env, admin)).status, 401, `${label}: admin cookie only`);
  assert.equal((await callOf(meLegacyGet, w.env)('/api/me', { cookie: admin }).then(jsonOf)).user, null);
  assert.equal((await callOf(adminProjectsGet, w.env)('/api/admin/projects', { cookie: w.cookies.admin })).status, 401, 'customer cookie on an admin endpoint');
  assert.equal((await callOf(adminProjectsGet, w.env)('/api/admin/projects', { cookie: admin })).status, 200);
  const both = `${w.cookies.designer}; ${admin}`;
  assert.equal((await callOf(adminProjectsGet, w.env)('/api/admin/projects', { cookie: both })).status, 200, 'the admin endpoint reads the admin cookie');
  const dash = await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: both });
  assert.equal(dash.status, 200);
  assert.equal((await jsonOf(dash)).user.id, 7, 'the customer endpoint answers as the customer (designer), not as an admin');
  assert.equal((await callOf(dashPost, w.env)('/api/portal/dashboard/', { cookie: both, method: 'POST', body: { action: 'confirmOrder' } })).status, 403, 'the designer\'s capabilities apply, not "admin"');
});
test('T16 (P2): after sessions_valid_after moves, every switched endpoint answers 401 to the old cookie; a cookie issued afterwards works; other accounts are untouched', async () => {
  const w = await p2World();
  w.sqlite.prepare('UPDATE customers SET sessions_valid_after = ?1 WHERE id = 6').run(Date.now() + 5);
  await new Promise((r) => setTimeout(r, 15));
  for (const [label, , run] of SWITCHED) assert.equal((await run(w.env, w.cookies.admin)).status, 401, label);
  assert.equal((await jsonOf(await callOf(meLegacyGet, w.env)('/api/me', { cookie: w.cookies.admin }))).user, null);
  assert.equal((await callOf(ordersMineGet, w.env)('/api/orders/mine', { cookie: w.cookies.admin })).status, 401);
  assert.equal((await callOf(ordersGet, w.env)('/api/orders?orderNo=SHOWCASE-20260101-001', { cookie: w.cookies.admin })).status, 404);
  const fresh = await customerCookie(w.env, 6);
  assert.equal((await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: fresh })).status, 200);
  assert.equal((await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: w.cookies.designer })).status, 200);
});
test('T17: cart orders: viewer and designer 403, buyer / admin / shared place; client_id comes from the membership row, not the request; prices and totals are computed on the server', async () => {
  const w = await p2World();
  w.sqlite.exec("UPDATE inventory SET available = 1000 WHERE sku = 'HD-01-BLK-S'");
  const place = (name, body) => callOf(scOrdersPost, w.env)('/api/showcase/orders', { cookie: w.cookies[name], method: 'POST', body });
  const cart = { contact: CONTACT, items: [{ productId: 'pa1', colorIndex: 0, size: 'S', quantity: 100 }, { productId: 'pa2', size: 'OS', quantity: 2 }] };
  for (const name of ['viewer', 'designer']) assert.equal((await place(name, cart)).status, 403, name);
  assert.equal(count(w.sqlite, 'orders', "order_no LIKE 'SHOWCASE-%' AND order_no > 'SHOWCASE-20260101-003'"), 0, 'nothing was written');
  for (const [name, clientId] of [['buyer', 7], ['admin', 7], ['shared', 7], ['adminB', 8]]) {
    const body = name === 'adminB' ? { ...cart, items: [{ productId: 'pb1', size: 'OS', quantity: 1 }] } : cart;
    // The request tries to choose the client and the price; both are ignored.
    const res = await place(name, { ...body, clientId: 99, client_id: 99, customerId: 1, total: 1, items: body.items.map((i) => ({ ...i, unitPrice: 0.01 })) });
    assert.equal(res.status, 200, name);
    const json = await res.json();
    const row = w.sqlite.prepare('SELECT client_id, customer_id, total FROM orders WHERE order_no = ?').get(json.orderNo);
    assert.equal(row.client_id, clientId, name);
    assert.equal(row.customer_id, MEMBERS[name][0], name);
    if (name !== 'adminB') assert.equal(row.total, 100 * 30 + 2 * 14, 'tier price 30 at 100 pieces + 2 caps, server side');
    assert.equal(json.order.total, row.total, 'a role with price.view sees the amount');
  }
  // Another client's product. The old per-account showcase pool is retired (D30): a leftover pool row changes nothing.
  assert.equal((await place('admin', { contact: CONTACT, items: [{ productId: 'pb1', quantity: 1 }] })).status, 400);
  w.sqlite.prepare("INSERT INTO client_showcase_pools (customer_id, product_ids_json, updated_at, client_id) VALUES ('6', '[\"pa1\",\"pb1\"]', 't', 7)").run();
  assert.equal((await place('admin', { contact: CONTACT, items: [{ productId: 'pa2', size: 'OS', quantity: 1 }] })).status, 200, 'pa2 is outside the old pool, which is no longer read');
  assert.equal((await place('admin', { contact: CONTACT, items: [{ productId: 'pb1', quantity: 1 }] })).status, 400, 'pb1 is in the pool list but belongs to client 8');
  assert.equal((await place('admin', { contact: CONTACT, items: [{ productId: 'pa1', size: 'S', colorIndex: 0, quantity: 1 }] })).status, 200);
  // The caller's own list: only own orders, only inside the client.
  const mine = await jsonOf(await callOf(scOrdersGet, w.env)('/api/showcase/orders', { cookie: w.cookies.buyer }));
  assert.ok(mine.orders.length >= 2 && mine.orders.every((o) => /^SHOWCASE-/.test(o.orderNo)));
  assert.ok(!mine.orders.some((o) => o.orderNo === 'SHOWCASE-20260101-001'), 'the admin\'s order is not in the buyer\'s own list');
  // Cancel releases stock and is owner + client scoped.
  const cancelled = await place('buyer', { op: 'cancel', orderNo: 'SHOWCASE-20260101-001' });
  assert.equal(cancelled.status, 404, 'a colleague\'s order');
  assert.equal((await place('buyer', { op: 'cancel', orderNo: 'SHOWCASE-20260101-002' })).status, 200);
  assert.equal(w.sqlite.prepare("SELECT status FROM orders WHERE order_no = 'SHOWCASE-20260101-002'").get().status, 'cancelled');
});
test('order lists: a client_admin (order.view) sees the whole client, a buyer only own orders, a viewer none; the public shop order stays public', async () => {
  const w = await p2World();
  const mine = async (name) => (await jsonOf(await callOf(ordersMineGet, w.env)('/api/orders/mine', { cookie: w.cookies[name] }))).orders.map((o) => o.orderNo).sort();
  assert.deepEqual(await mine('admin'), ['SHOWCASE-20260101-001', 'SHOWCASE-20260101-002', 'SW-20260101-ABCDEF']);
  assert.deepEqual(await mine('buyer'), ['SHOWCASE-20260101-002']);
  assert.deepEqual(await mine('shared'), []);
  assert.deepEqual(await mine('viewer'), []);
  assert.deepEqual(await mine('signup'), []);
  const one = (name, no) => callOf(ordersGet, w.env)(`/api/orders?orderNo=${no}`, { cookie: w.cookies[name] });
  assert.equal((await one('admin', 'SHOWCASE-20260101-002')).status, 200, 'order.view');
  assert.equal((await one('buyer', 'SHOWCASE-20260101-001')).status, 404, 'a colleague\'s order is not the buyer\'s');
  assert.equal((await one('buyer', 'SHOWCASE-20260101-002')).status, 200);
  assert.equal((await one('signup', 'SHOWCASE-20260101-002')).status, 404);
  assert.equal((await one(undefined, 'SHOWCASE-20260101-002')).status, 404);
  const sw = await one(undefined, 'SW-20260101-ABCDEF');
  assert.equal(sw.status, 200, 'shop orders keep their public tracking');
  assert.equal((await jsonOf(sw)).total, 380);
  // Without the client_id on the row nobody but nobody sees a showcase order (not backfilled = invisible).
  w.sqlite.exec("UPDATE orders SET client_id = NULL WHERE order_no = 'SHOWCASE-20260101-002'");
  assert.equal((await one('admin', 'SHOWCASE-20260101-002')).status, 404);
});
test('T19: set-initial-password needs must_change_password = 1; it then clears the flag, revokes older cookies and hands out a fresh one', async () => {
  const w = await p2World();
  const env = { ...w.env, CUSTOMER_PBKDF2_ITERATIONS: '10000' };
  const post = (cookie, body = { newPassword: 'Newpass123' }, extra = {}) => callOf(setPasswordPost, env)('/api/set-initial-password', { cookie, method: 'POST', body, ip: '198.51.100.7', ...extra });
  const hashOf = () => w.sqlite.prepare('SELECT password_hash, must_change_password, sessions_valid_after FROM customers WHERE id = 4').get();
  const before = { ...hashOf() };
  // Flag 0 (every normal account): refused, nothing changes, whatever the body.
  const refused = await post(w.cookies.signup);
  assert.equal(refused.status, 403);
  assert.equal((await jsonOf(refused)).code, 'NOT_REQUIRED');
  assert.deepEqual({ ...hashOf() }, before);
  assert.equal((await post(w.cookies.signup, { newPassword: 'x' })).status, 403, 'the precondition is checked before the password rules');
  assert.equal((await post(undefined)).status, 401);
  // Flag 1.
  w.sqlite.exec('UPDATE customers SET must_change_password = 1 WHERE id = 4');
  const old = w.cookies.signup;
  await new Promise((r) => setTimeout(r, 8));
  assert.equal((await post(old, { newPassword: 'short' })).status, 400);
  assert.equal((await post(old, { newPassword: 'alllowercase1' })).status, 400);
  assert.equal(hashOf().must_change_password, 1, 'a rejected password does not clear the flag');
  const ok = await post(old);
  assert.equal(ok.status, 200);
  const state = hashOf();
  assert.equal(state.must_change_password, 0);
  assert.notEqual(state.password_hash, before.password_hash);
  assert.match(state.password_hash, /^pbkdf2\$/);
  assert.ok(state.sessions_valid_after > 0);
  const fresh = ok.headers.get('Set-Cookie').split(';')[0];
  assert.equal((await callOf(meLegacyGet, env)('/api/me', { cookie: old }).then(jsonOf)).user, null, 'the cookie from before the change is dead');
  assert.equal((await callOf(meLegacyGet, env)('/api/me', { cookie: fresh }).then(jsonOf)).user.email, 'signup@example.com', 'the new cookie works');
  assert.equal((await post(fresh)).status, 403, 'the flag is gone: a second call is refused');
});
test('T19: two parallel calls cannot both change the password (the UPDATE is conditional on the flag)', async () => {
  const w = await p2World();
  const env = { ...w.env, CUSTOMER_PBKDF2_ITERATIONS: '10000' };
  w.sqlite.exec('UPDATE customers SET must_change_password = 1 WHERE id = 4');
  const results = await Promise.all([1, 2, 3].map(() => callOf(setPasswordPost, env)('/api/set-initial-password', { cookie: w.cookies.signup, method: 'POST', body: { newPassword: 'Newpass123' }, ip: '198.51.100.8' })));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
});
test('T20: login is limited per address and per account; every attempt counts; a broken counter refuses (503) instead of letting guesses through', async () => {
  const w = await p2World();
  const env = { ...w.env, CUSTOMER_PBKDF2_ITERATIONS: '10000' };
  await w.sqlite.exec(`UPDATE customers SET password_hash = '${(await hashPassword('Rightpass1', env)).hash}', password_salt = 'x' WHERE id = 6`);
  const login = (id, password, ip) => callOf(loginPost, env)('/api/login', { method: 'POST', body: { identifier: id, password }, ip });
  // Per address: the 21st attempt inside the window is 429, whichever account is tried.
  const statuses = [];
  for (let i = 0; i < 22; i++) statuses.push((await login(`nobody${i}@example.com`, 'Wrongpass1', '203.0.113.5')).status);
  assert.deepEqual(statuses.slice(0, 20), Array(20).fill(401));
  assert.deepEqual(statuses.slice(20), [429, 429]);
  const limited = await login('nobody@example.com', 'Wrongpass1', '203.0.113.5');
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) >= 1);
  assert.equal((await jsonOf(limited)).code, 'RATE_LIMITED');
  // Per account: a guess spread over many addresses is stopped at the 11th try, and the right password is refused too.
  for (let i = 0; i < 10; i++) assert.equal((await login('admin-a@example.com', 'Wrongpass1', `203.0.113.${20 + i}`)).status, 401);
  assert.equal((await login('admin-a@example.com', 'Wrongpass1', '203.0.113.99')).status, 429);
  assert.equal((await login('ADMIN-A@example.com', 'Rightpass1', '203.0.113.98')).status, 429, 'the account counter ignores case and the password');
  // Another account from a fresh address still works; the response has no legacy `role` key.
  const ok = await login('viewer-a@example.com', 'Wrongpass1', '203.0.113.77');
  assert.equal(ok.status, 401);
  w.sqlite.exec(`UPDATE customers SET password_hash = '${(await hashPassword('Rightpass1', env)).hash}', password_salt = 'x' WHERE id = 8`);
  const good = await login('viewer-a@example.com', 'Rightpass1', '203.0.113.78');
  assert.equal(good.status, 200);
  assert.ok(good.headers.get('Set-Cookie').startsWith('customer_session='));
  assert.deepEqual(Object.keys((await good.json()).user).sort(), ['clientName', 'displayName', 'email', 'mustChangePassword', 'username']);
  // The counter holds no address or e-mail in clear text.
  const keys = w.sqlite.prepare('SELECT key FROM redemption_throttle').all().map((r) => r.key).join('\n');
  assert.doesNotMatch(keys, /203\.0\.113|example\.com/);
  // No usable counter: refuse. No caller address (not behind Cloudflare, not loopback): refuse.
  const broken = { DB: { prepare() { throw new Error('down'); } } };
  assert.deepEqual(await authThrottle(broken, req('/x', { headers: { 'CF-Connecting-IP': '203.0.113.1' } }), 'login', [['ip', AUTH_LIMITS.loginIp]]), { status: 503 });
  assert.deepEqual(await authThrottle(w.env, req('/x'), 'login', [['ip', AUTH_LIMITS.loginIp]]), { status: 503 });
  assert.equal((await callOf(loginPost, { ...env, DB: broken.DB })('/api/login', { method: 'POST', body: { identifier: 'a@example.com', password: 'x' }, ip: '203.0.113.1' })).status, 503);
});
test('T20: sign-up, sign-up codes and password-reset codes are limited too; the reset-code answer stays generic until the limit', async () => {
  const w = await p2World();
  const env = { ...w.env, CUSTOMER_PBKDF2_ITERATIONS: '10000' };
  w.sqlite.exec('ALTER TABLE customers ADD COLUMN created_at TEXT');
  const reg = (i) => callOf(registerPost, env)('/api/register', { method: 'POST', ip: '203.0.113.9', body: { email: `limit${i}@example.com`, password: 'Passw0rd!' } });
  const regStatuses = [];
  for (let i = 0; i < 12; i++) regStatuses.push((await reg(i)).status);
  assert.deepEqual(regStatuses, [...Array(10).fill(201), 429, 429]);
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM client_users").get().n, 7, 'sign-ups added no membership');
  const reset = (email, ip) => callOf(resetRequestPost, env)('/api/password-reset/request', { method: 'POST', ip, body: { email } });
  const unknown = [];
  for (let i = 0; i < 6; i++) unknown.push((await reset('ghost@example.com', `203.0.113.${50 + i}`)).status);
  assert.deepEqual(unknown, [200, 200, 200, 200, 200, 429]);
  const known = (await reset('admin-a@example.com', '203.0.113.60'));
  assert.equal(known.status, 200);
  assert.deepEqual(await jsonOf(known), await jsonOf(await reset('ghost2@example.com', '203.0.113.61')), 'same answer for a known and an unknown address');
});
test('T21 (data side): GET /api/client/me lists exactly the capabilities that the switched endpoints then honour, for every role', async () => {
  const w = await p2World();
  for (const name of Object.keys(MEMBERS)) {
    const me = await jsonOf(await callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies[name] }));
    for (const [label, cap, run] of SWITCHED) {
      const res = await run({ ...w.env }, w.cookies[name]);
      const forbidden = res.status === 403 && (await jsonOf(res)).code === 'NO_CAPABILITY';
      assert.equal(me.capabilities.includes(cap), !forbidden, `${name}: ${label} <-> /api/client/me lists ${cap}`);
    }
  }
});
test('T13 (P2): every handler of a switched endpoint starts with the capability check, before the database or the body is touched', () => {
  const strict = [
    'functions/api/showcase.js', 'functions/api/showcase/media.js', 'functions/api/showcase/orders.js',
    'functions/api/portal/dashboard.js', 'functions/api/portal/portals.js', 'functions/api/portal/download.js', 'functions/api/portal/project.js',
  ];
  for (const f of strict) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    const handlers = [...src.matchAll(/export async function (onRequest\w*)\s*\(/g)].filter((h) => h[1] !== 'onRequestOptions');
    assert.ok(handlers.length > 0, f);
    for (const h of handlers) {
      const next = src.indexOf('export async function', h.index + 10);
      const body = src.slice(h.index, next < 0 ? src.length : next);
      // The one exception: the retired client project create answers 410 to everybody and touches neither the database nor the body.
      if (f === 'functions/api/client/projects.js' && h[1] === 'onRequestPost') {
        assert.match(body, /PROJECT_CREATE_RETIRED/);
        assert.doesNotMatch(body, /env\.DB|\.prepare\(|request\./);
        continue;
      }
      const guard = body.indexOf('requireClientCapability(');
      assert.ok(guard > 0, `${f} ${h[1]} calls requireClientCapability`);
      assert.doesNotMatch(body.slice(0, guard), /env\.DB|\.prepare\(|request\.(json|text|formData|arrayBuffer)\(|new URL\(request/, `${f} ${h[1]}: nothing before the check`);
    }
  }
  // The old upload route is retired: it reads nothing and has no capability check (it answers 410 to everyone).
  const upload = readFileSync(new URL('../functions/api/portal/mockup-upload.js', import.meta.url), 'utf8');
  assert.doesNotMatch(upload, /env\.DB|env\.MEDIA|requireClientCapability|request\.(formData|json|text)/);
  assert.match(upload, /410/);
});
test('T13 (P2): the capability named in each handler is the one of the spec table (§5.4 and §6.4)', () => {
  const need = {
    'functions/api/showcase.js': ["'catalog.view'"], 'functions/api/showcase/media.js': ["'catalog.view'"],
    'functions/api/showcase/orders.js': ["'order.place'"], 'functions/api/portal/download.js': ["'catalog.download'"],
    'functions/api/portal/project.js': ["'shortlist.view'"],
    'functions/api/portal/dashboard.js': ['ANY_MEMBER', 'DASHBOARD_ACTION_CAPS'],
    'functions/api/portal/portals.js': ["'redemption.manage'", "'redemption.approve'"],
  };
  for (const [f, needles] of Object.entries(need)) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    for (const n of needles) assert.ok(src.includes(n), `${f} mentions ${n}`);
  }
  assert.deepEqual(DASHBOARD_ACTION_CAPS, {
    addShortlist: 'selection.edit', removeShortlist: 'selection.edit', confirmShortlist: 'selection.confirm',
    confirmOrder: 'order.confirm',
  });
  for (const cap of Object.values(DASHBOARD_ACTION_CAPS)) assert.ok(isCapability(cap), cap);
});
test('T13 (P2): switched endpoints do not read the retired customers columns, the old senior flag or the old "any customer" gate', () => {
  const files = ['showcase.js', 'showcase/media.js', 'showcase/orders.js', 'showcase/auth.js', 'portal/dashboard.js', 'portal/portals.js', 'portal/download.js',
    'portal/mockup-upload.js', 'portal/project.js', 'orders.js', 'orders/mine.js', 'orders/shipment-photo.js', 'me.js', 'set-initial-password.js'].map((f) => `functions/api/${f}`);
  files.push('functions/_lib/client-scope.js', 'functions/_lib/auth-throttle.js');
  for (const f of files) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(src, /portal_role|showcase_access|customers\.client_id|c\.client_id|customer\.client_id|isSenior|hasShowcaseAccess|requireShowcaseCustomer/, f);
  }
  assert.throws(() => readFileSync(new URL('../functions/api/showcase/auth-lib.js', import.meta.url)), /ENOENT/, 'the old gate file is gone');
  assert.doesNotMatch(readFileSync(new URL('../functions/_lib/customer-auth.js', import.meta.url), 'utf8'), /hasShowcaseAccess|role,\s*\n\s*mustChangePassword/);
  assert.equal('role' in publicUserSample(), false);
});
import { publicUser } from '../functions/_lib/customer-auth.js';
const publicUserSample = () => publicUser({ email: 'a@example.com', username: 'a', display_name: 'A', client_name: 'X', portal_role: 'senior', showcase_access: 1, must_change_password: 0, password_hash: 'pbkdf2$1$aa$bb' });
test('T13 (P2): every route of PLANNED_ENDPOINT_CAPABILITIES under /api/client that exists today already uses its capability', () => {
  for (const [route, cap] of Object.entries(PLANNED_ENDPOINT_CAPABILITIES)) {
    if (route !== 'GET /api/client/me') continue; // the others arrive with S3a / S3b / P3
    const src = readFileSync(new URL('../functions/api/client/me.js', import.meta.url), 'utf8');
    assert.ok(src.includes(cap === ANY_MEMBER ? 'ANY_MEMBER' : `'${cap}'`), route);
  }
});
test('showcase pool is retired (D30): pool rows change nothing in the catalogue, the dashboard or the channel product list, and are never modified', async () => {
  const w = await p2World();
  const ids = async (name) => (await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies[name] }))).categories.flatMap((c) => c.products.map((p) => p.id));
  const before = await ids('buyer');
  w.sqlite.exec(`INSERT INTO client_showcase_pools (customer_id, product_ids_json, updated_at, client_id) VALUES ('6', '["pa1","pb1"]', '2026-01-02', 7)`);
  w.sqlite.exec(`INSERT INTO client_showcase_pools (customer_id, product_ids_json, updated_at, client_id) VALUES ('9', '["pa2"]', '2026-01-01', 7)`);
  const rowsBefore = JSON.stringify(w.sqlite.prepare('SELECT * FROM client_showcase_pools ORDER BY customer_id').all());
  assert.deepEqual(before, ['pa1', 'pa2'], 'the whole catalogue of the company');
  for (const name of ['buyer', 'admin']) assert.deepEqual(await ids(name), ['pa1', 'pa2'], `${name}: the pool rows are ignored`);
  assert.deepEqual(await ids('adminB'), ['pb1']);
  const dash = await jsonOf(await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: w.cookies.admin }));
  assert.deepEqual(dash.showcase.map((p) => p.id).sort(), ['pa1', 'pa2']);
  const portals = await jsonOf(await callOf(portalsGet, w.env)('/api/portal/portals/', { cookie: w.cookies.admin }));
  assert.deepEqual(portals.products.map((p) => p.id).sort(), ['pa1', 'pa2']);
  assert.equal((await callOf(portalsPost, w.env)('/api/portal/portals/', { cookie: w.cookies.admin, method: 'POST', body: { action: 'setItems', portalId: w.portalA, items: [{ productId: 'pa2' }] } })).status, 200, 'pa2 is outside the old pool, which is no longer read');
  assert.equal((await callOf(portalsPost, w.env)('/api/portal/portals/', { cookie: w.cookies.admin, method: 'POST', body: { action: 'setItems', portalId: w.portalA, items: [{ productId: 'pb1' }] } })).status, 400, 'another company\'s product');
  assert.equal(JSON.stringify(w.sqlite.prepare('SELECT * FROM client_showcase_pools ORDER BY customer_id').all()), rowsBefore, 'the rows are untouched');
});
test('channels: every member with redemption.manage works on the whole client\'s channels; approvals need redemption.approve; a designer reaches nothing', async () => {
  const w = await p2World();
  const post = (name, body) => callOf(portalsPost, w.env)('/api/portal/portals/', { cookie: w.cookies[name], method: 'POST', body });
  const shared = await jsonOf(await callOf(portalsGet, w.env)('/api/portal/portals/', { cookie: w.cookies.shared }));
  assert.deepEqual(shared.portals.map((p) => p.id), [w.portalA], 'the shared account sees the channel the client admin made');
  assert.equal((await post('shared', { action: 'updatePortal', portalId: w.portalA, name: 'Renamed by a colleague', status: 'CLOSED' })).status, 200);
  const row = w.sqlite.prepare('SELECT name, status, customer_id, client_id FROM redemption_portals WHERE id = ?').get(w.portalA);
  assert.deepEqual({ ...row }, { name: 'Renamed by a colleague', status: 'CLOSED', customer_id: '6', client_id: 7 });
  const made = await post('shared', { action: 'createPortal', type: 'OPEN_PORTAL', name: 'By shared' });
  assert.equal(made.status, 200);
  assert.equal(w.sqlite.prepare('SELECT client_id FROM redemption_portals WHERE id = ?').get((await jsonOf(made)).portalId).client_id, 7, 'client_id comes from the membership');
  assert.equal((await jsonOf(await callOf(portalsGet, w.env)('/api/portal/portals/', { cookie: w.cookies.admin }))).portals.length, 2, 'the client admin sees the colleague\'s channel next to their own');
  assert.equal((await post('designer', { action: 'listInvites', portalId: w.portalA })).status, 403);
  assert.equal((await callOf(portalsGet, w.env)('/api/portal/portals/', { cookie: w.cookies.viewer })).status, 403);
  assert.equal((await post('buyer', { action: 'pendingApprovals' })).status, 403);
  assert.equal((await post('shared', { action: 'pendingApprovals' })).status, 200, 'client_shared keeps today\'s approval right (U6)');
});
test('dashboard: every member of the client sees the same projects; actions need their own capability; a client_admin\'s action works on a colleague\'s project', async () => {
  const w = await p2World();
  const dash = (name) => callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: w.cookies[name] });
  const post = (name, body) => callOf(dashPost, w.env)('/api/portal/dashboard/', { cookie: w.cookies[name], method: 'POST', body });
  for (const name of ['admin', 'designer', 'viewer']) assert.deepEqual((await jsonOf(await dash(name))).projects.map((p) => p.id).sort(), ['PRJ-26-001', 'PRJ-26-003'], name);
  assert.equal((await dash('buyer')).status, 200, 'no shortlist.view: still signed in, empty project list');
  assert.deepEqual((await jsonOf(await dash('buyer'))).projects, []);
  assert.deepEqual((await jsonOf(await dash('shared'))).projects.map((p) => p.id).sort(), ['PRJ-26-001', 'PRJ-26-003'], 'client_shared sees the company projects');
  // designer: asset.upload yes, approvals no
  // The old mockup actions are retired: 410 for every role, nothing written (tests/legacy-gates.test.mjs).
  assert.equal((await post('designer', { action: 'uploadMockup', projectNo: 'PRJ-26-001', fileName: 'x.png', imageUrl: '/api/media?key=warehouse%2Fx.png' })).status, 410);
  assert.equal((await post('designer', { action: 'confirmMockup', projectNo: 'PRJ-26-001' })).status, 410);
  assert.equal((await post('designer', { action: 'confirmShortlist', projectNo: 'PRJ-26-001' })).status, 403);
  assert.equal((await post('designer', { action: 'createProject', title: 'x' })).status, 410, 'projects are set up by Cyndi: retired for every role');
  // admin: acts on a project a colleague started; the client_id of a new project comes from the membership
  // S3a: confirmShortlist is retired for everybody (the Shortlist tab confirms with revision + hash): 410 and the stage does not move.
  assert.equal((await post('admin', { action: 'confirmShortlist', projectNo: 'PRJ-26-003' })).status, 410);
  const retired = await post('admin', { action: 'confirmShortlist', projectNo: 'PRJ-26-001' });
  assert.equal(retired.status, 410);
  assert.equal((await jsonOf(retired)).code, 'USE_SELECTION_CONFIRM');
  assert.equal(w.sqlite.prepare("SELECT stage FROM client_projects WHERE project_no = 'PRJ-26-001'").get().stage, 1);
  const retiredCreate = await post('admin', { action: 'createProject', title: 'Fresh', clientId: 8 });
  assert.equal(retiredCreate.status, 410);
  assert.equal((await jsonOf(retiredCreate)).code, 'PROJECT_CREATE_RETIRED');
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM client_projects WHERE title = 'Fresh'").get().n, 0);
  // addShortlist writes the draft selection sheet and needs a published Showcase of the project (S3a): without one it is a 409.
  assert.equal((await post('adminB', { action: 'addShortlist', projectNo: 'PRJ-26-002', productId: 'pb1' })).status, 409);
  const cyndi = { kind: 'cyndi_admin', id: 'ops-a' };
  await setShowcaseItems(w.db, { projectNo: 'PRJ-26-002', actor: cyndi, items: [{ productId: 'pb1' }] });
  await publishShowcase(w.db, { projectNo: 'PRJ-26-002', actor: cyndi });
  assert.equal((await post('adminB', { action: 'addShortlist', projectNo: 'PRJ-26-002', productId: 'pb1' })).status, 200);
  const foreign = await post('adminB', { action: 'addShortlist', projectNo: 'PRJ-26-002', productId: 'pa1' });
  assert.equal(foreign.status, 409, 'another client\'s product is simply not on the Showcase list');
  assert.equal((await jsonOf(foreign)).code, 'NOT_IN_SHOWCASE');
  assert.deepEqual(w.sqlite.prepare("SELECT product_id FROM selection_sheet_lines WHERE project_no = 'PRJ-26-002'").all().map((r) => r.product_id), ['pb1'], 'the foreign one never landed');
  assert.equal(JSON.parse(w.sqlite.prepare("SELECT shortlist_json FROM client_projects WHERE project_no = 'PRJ-26-002'").get().shortlist_json).length, 1, 'the old column is not written any more');
  // confirmOrder is gated (Gate 1 and Gate 2): a project without a confirmed selection cannot be ordered, whatever the old stage says.
  // (The order row carrying the client of the membership is tested in tests/legacy-gates.test.mjs.)
  w.sqlite.exec("UPDATE client_projects SET stage = 3 WHERE project_no = 'PRJ-26-003'");
  const refused = await post('admin', { action: 'confirmOrder', projectNo: 'PRJ-26-003', items: [{ productIndex: 0, qty: 5, color: 'Black', size: 'S' }] });
  assert.equal(refused.status, 409);
  assert.equal((await jsonOf(refused)).code, 'GATE1_NOT_CONFIRMED');
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM orders WHERE project_no = 'PRJ-26-003'").get().n, 0);
});
test('showcase images: a member gets an image of their own client (category or product reference), nosniff, private; ids are validated', async () => {
  const w = await p2World();
  const get = (name, id) => callOf(showcaseMediaGet, w.env)(`/api/showcase/media?id=${id}`, { cookie: w.cookies[name] });
  const own = await get('viewer', '33333333-3333-4333-8333-333333333333');
  assert.equal(own.status, 200);
  assert.equal(own.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(own.headers.get('Cache-Control'), /private/);
  assert.equal((await get('viewer', '11111111-1111-4111-8111-111111111111')).status, 200, 'category "misc", but the client\'s product uses it');
  assert.equal((await get('viewer', '22222222-2222-4222-8222-222222222222')).status, 404);
  for (const bad of ['..%2F..%2Fetc', 'a%25b', 'x', '%27%20OR%201%3D1']) assert.equal((await get('viewer', bad)).status, 404, bad);
  assert.equal((await get('signup', '33333333-3333-4333-8333-333333333333')).status, 403);
  assert.equal((await callOf(showcaseMediaGet, w.env)('/api/showcase/media?id=33333333-3333-4333-8333-333333333333')).status, 401);
});
test('admin side keeps the catalogue visible: rows Cyndi creates get the client (requested, or the only one), projects and orders follow the account\'s membership', async () => {
  const w = await p2World();
  assert.equal(await catalogClientId(w.db, 8), 8);
  assert.equal(await catalogClientId(w.db, 99), null, 'unknown client: unassigned');
  assert.equal(await catalogClientId(w.db, null), null, 'two clients and none requested: unassigned');
  w.sqlite.exec("UPDATE clients SET status = 'disabled' WHERE id = 8");
  assert.equal(await catalogClientId(w.db, null), 7, 'a single active client is the default');
  assert.equal(await catalogClientId(w.db, 8), null, 'a disabled client gets nothing new');
  w.sqlite.exec("INSERT INTO showcase_products (id, category_id, name, updated_at) VALUES ('new1', 'cat-a', 'New', 't')");
  assert.equal(await tagClient(w.db, 'showcase_products', 'new1', 7), true);
  assert.equal(await tagClient(w.db, 'showcase_products', 'new1', 8), false, 'never overwrites');
  assert.equal(await tagClient(w.db, 'nope_table', 'x', 7), false);
  const made = await adminCreateProject(w.db, { id: 7, email: 'designer-a@example.com' }, { title: 'By Cyndi' }, 'Cyndi Global');
  assert.equal(w.sqlite.prepare('SELECT client_id FROM client_projects WHERE project_no = ?').get(made.projectNo).client_id, 7);
  const before = w.sqlite.prepare('SELECT COUNT(*) AS n FROM client_projects').get().n;
  await assert.rejects(() => adminCreateProject(w.db, { id: 4, email: 'signup@example.com' }, { title: 'No member' }, 'Cyndi Global'),
    (e) => e.status === 409 && e.code === 'PROJECT_NO_CLIENT');
  assert.equal(w.sqlite.prepare('SELECT COUNT(*) AS n FROM client_projects').get().n, before, 'no membership: no project is written');
  const seen = await jsonOf(await callOf(dashGet, w.env)('/api/portal/dashboard/', { cookie: w.cookies.viewer }));
  assert.ok(seen.projects.some((p) => p.id === made.projectNo));
});
test('migration replay (P2): the run-time column code and migration 0020 B agree in either order, both are replay safe, and an unfinished catalogue retries', async () => {
  // Code first (no migration pasted yet), then the owner pastes A, B (one by one), C: only duplicate-column errors, state intact.
  const sqlite = prodBefore0020({ runtime: false });
  addAccounts(sqlite);
  sqlite.exec('DROP TABLE showcase_products; DROP TABLE showcase_categories'); // on a new database showcase.js creates them lazily
  const db = d1(sqlite);
  await ensureTenancyColumns(db); // creates the three run-time tables and every client_id column that can be added
  const col = (t) => sqlite.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map((r) => r.name);
  assert.ok(col('orders').includes('client_id') && col('orders').includes('project_no'));
  assert.ok(col('redemption_portals').includes('client_id') && col('redemption_invites').includes('client_id'));
  assert.ok(col('client_projects').includes('client_id') && col('client_showcase_pools').includes('client_id'));
  assert.ok(!col('showcase_products').includes('client_id'), 'the catalogue table is created lazily elsewhere: not complete yet');
  sqlite.exec(`CREATE TABLE showcase_products (id TEXT PRIMARY KEY, category_id TEXT, name TEXT, updated_at TEXT);
    CREATE TABLE showcase_categories (id TEXT PRIMARY KEY, name TEXT, sort INTEGER, updated_at TEXT)`);
  await ensureTenancyColumns(db); // the missing tables appeared: the next call finishes the job
  assert.ok(col('showcase_products').includes('client_id') && col('showcase_categories').includes('client_id') && col('showcase_products').includes('moq'));
  await ensureTenancyColumns(db); // a third call changes nothing
  const before = snapshot(sqlite);
  applyWhole(sqlite, MIGRATIONS_0020.A);
  const b = applyOneByOne(sqlite, MIGRATIONS_0020.B);
  assert.ok(b.every((r) => !r.error || /duplicate column name/i.test(r.error)), 'only duplicate-column errors');
  assert.equal(b.filter((r) => !r.error).length, 1, 'only sessions_valid_after was still missing');
  applyWhole(sqlite, MIGRATIONS_0020.C);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0020.B)) && allOk(verificationRows(sqlite, MIGRATIONS_0020.C)));
  applyWhole(sqlite, MIGRATIONS_0020.D);
  assert.notEqual(snapshot(sqlite), before);
  const after = snapshot(sqlite);
  applyWhole(sqlite, MIGRATIONS_0020.A); applyWhole(sqlite, MIGRATIONS_0020.C); applyWhole(sqlite, MIGRATIONS_0020.D);
  assert.equal(snapshot(sqlite), after, 'replaying A, C and D after the code changed nothing');
});
// =============================================================================================
// P3: user management (user-permission-design.md §4.5, §5.3, §6, §7.2; tests T5, T7, T8, T9-T11, T13, T14, T16, T18, T20)
// =============================================================================================
import { onRequestGet as clientUsersGet, onRequestPost as clientUsersPost } from '../functions/api/client/users.js';
import { onRequestGet as clientHistoryGet } from '../functions/api/client/users/history.js';
import { onRequestPost as adminClientUsersPost } from '../functions/api/admin/client-users.js';
import { onRequestGet as inviteGet, onRequestPost as invitePost } from '../functions/api/public/invite.js';
import { onRequestGet as adminCustomersGet, onRequestPost as adminCustomersPost } from '../functions/api/admin/customers.js';
import { mailbox, p3World } from './helpers/tenancy-fixture.mjs';
import { INVITE_TTL_MS, noteSharedLogin, timingSafeEqualHex } from '../functions/_lib/client-users.js';
import { sha256Hex } from '../functions/_lib/public-guard.js';
const IP = '198.51.100.7';
const clientPost = (w, who, body, extra = {}) => callOf(clientUsersPost, w.env)('/api/client/users', { cookie: w.cookies[who], method: 'POST', body, ip: IP, ...extra });
const clientGet = (w, who) => callOf(clientUsersGet, w.env)('/api/client/users', { cookie: w.cookies[who], ip: IP });
const adminPost = (w, body, extra = {}) => callOf(adminClientUsersPost, w.env)('/api/admin/client-users', { cookie: w.cookies.admin_cyndi, method: 'POST', body, ip: IP, ...extra });
const acceptPost = (w, body, extra = {}) => callOf(invitePost, w.env)('/api/public/invite', { method: 'POST', body, ip: IP, ...extra });
const auditAll = (sqlite, where = '1 = 1') => sqlite.prepare(`SELECT * FROM audit_log WHERE ${where} ORDER BY id`).all();
const PW = 'Brand-new-pass-1';
const sha = (s) => sha256Hex(s);
/** Invite by e-mail through the endpoint and return the token read from the stubbed mailbox. */
async function invite(w, mb, who, email, role = 'client_viewer', extra = {}) {
  const before = mb.mails.length;
  const res = await (who === 'cyndi' ? adminPost(w, { action: 'invite', clientId: 7, email, role, ...extra }) : clientPost(w, who, { action: 'invite', email, role, ...extra }));
  const body = await res.json();
  const link = mb.mails.slice(before).map((m) => mb.linkOf(m)).filter(Boolean).at(-1) || null;
  return { res, body, token: link };
}
const withMail = async (fn, opts) => {
  const w = await p3World(opts);
  const mb = mailbox();
  try { return await fn(w, mb); } finally { mb.restore(); }
};
const allRowsText = (sqlite) => {
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  return JSON.stringify(tables.map((t) => sqlite.prepare(`SELECT * FROM "${t}"`).all()));
};

// ---- invitation flow: create, mail, preview, accept -------------------------------------------------------------------
test('T7: invite -> e-mail -> preview -> accept: the token only lives in the mail, the database holds its hash, the account becomes a member and is signed in', () => withMail(async (w, mb) => {
  const { res, body, token } = await invite(w, mb, 'admin', 'New.Person@Example.com', 'client_designer', { displayName: 'New P' });
  assert.equal(res.status, 200);
  assert.ok(token, 'the link is in the e-mail');
  assert.equal(mb.mails.length, 1);
  assert.deepEqual(mb.last().to, ['new.person@example.com']);
  assert.equal(body.mailSent, true);
  assert.equal(body.invite.email.includes('New'), false, 'a client admin gets the masked address back');
  assert.match(body.invite.email, /^n\*\*\*@example\.com$/);
  assert.doesNotMatch(JSON.stringify(body), new RegExp(token), 'the response never carries the token');
  const row = w.sqlite.prepare('SELECT * FROM client_user_invites').get();
  assert.equal(row.token_hash, await sha(token));
  assert.equal(row.status, 'pending');
  assert.equal(row.client_id, 7);
  assert.equal(row.role, 'client_designer');
  assert.equal(row.created_by_kind, 'client_user');
  assert.ok(Date.parse(row.expires_at) - Date.now() > INVITE_TTL_MS - 5000 && Date.parse(row.expires_at) - Date.now() <= INVITE_TTL_MS);
  assert.ok(!allRowsText(w.sqlite).includes(token), 'no table contains the plain token (invites, audit, throttle, outbox)');
  // GET shows company and masked address and changes nothing
  const tables = ['client_user_invites', 'customers', 'client_users', 'audit_log'];
  const snap = snapshotTables(w.sqlite, tables);
  const pre = await callOf(inviteGet, w.env)(`/api/public/invite?t=${token}`, { ip: IP });
  assert.equal(pre.status, 200);
  assert.deepEqual(await pre.json(), { valid: true, kind: 'invite', company: 'HRT', email: 'n***@example.com', expiresAt: row.expires_at });
  assert.equal(pre.headers.get('Cache-Control'), 'no-store');
  assert.equal(pre.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(snapshotTables(w.sqlite, tables), snap, 'a GET (a mail scanner) does not use the invitation up');
  // accept
  const res2 = await acceptPost(w, { token, password: PW, displayName: 'New Person' });
  assert.equal(res2.status, 200);
  const out = await res2.json();
  assert.deepEqual(out, { ok: true, company: 'HRT', redirect: '/portal/dashboard/' });
  assert.doesNotMatch(JSON.stringify(out), new RegExp(token));
  const cookie = res2.headers.get('Set-Cookie').split(';')[0];
  assert.match(res2.headers.get('Set-Cookie'), /HttpOnly/);
  const me = await (await callOf(meGet, w.env)('/api/client/me', { cookie })).json();
  assert.equal(me.role, 'client_designer');
  assert.equal(me.user.displayName, 'New Person');
  const cust = w.sqlite.prepare("SELECT * FROM customers WHERE email = 'new.person@example.com'").get();
  assert.equal(cust.client_id, 7);
  assert.equal(cust.status, 'active');
  assert.match(cust.password_hash, /^pbkdf2\$/);
  const member = w.sqlite.prepare('SELECT * FROM client_users WHERE customer_id = ?').get(cust.id);
  assert.deepEqual([member.client_id, member.role, member.status, member.expires_at, member.invited_by], [7, 'client_designer', 'active', null, 'client_user:6']);
  const done = w.sqlite.prepare('SELECT * FROM client_user_invites').get();
  assert.deepEqual([done.status, done.accepted_customer_id], ['accepted', cust.id]);
  assert.ok(done.accepted_at);
  // the new password signs in
  const login = await callOf(loginPost, w.env)('/api/login', { method: 'POST', body: { identifier: 'new.person@example.com', password: PW }, ip: '198.51.100.8' });
  assert.equal(login.status, 200);
}));
test('T7: single use: the second POST with the same token is refused (410), also when two arrive together; nothing is written twice', () => withMail(async (w, mb) => {
  const { token } = await invite(w, mb, 'admin', 'once@example.com');
  const [a, b] = await Promise.all([acceptPost(w, { token, password: PW }, { ip: '198.51.100.20' }), acceptPost(w, { token, password: PW }, { ip: '198.51.100.21' })]);
  assert.deepEqual([a.status, b.status].sort(), [200, 410]);
  const again = await acceptPost(w, { token, password: 'Another-pass-2' });
  assert.equal(again.status, 410);
  assert.equal(count(w.sqlite, 'customers', "email = 'once@example.com'"), 1);
  assert.equal(count(w.sqlite, 'client_users', "invited_by = 'client_user:6'"), 1);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'invite.accept'"), 1);
  const pre = await callOf(inviteGet, w.env)(`/api/public/invite?t=${token}`, { ip: IP });
  assert.equal(pre.status, 410, 'the link page says "no longer valid"');
}));
test('T7: expired, revoked, replaced (resent) and unknown tokens all give the same 410 answer and write nothing', () => withMail(async (w, mb) => {
  const tables = ['customers', 'client_users', 'client_user_invites'];
  const expired = (await invite(w, mb, 'admin', 'late@example.com')).token;
  w.sqlite.exec("UPDATE client_user_invites SET expires_at = '2020-01-01T00:00:00.000Z' WHERE email_norm = 'late@example.com'");
  const revoked = (await invite(w, mb, 'admin', 'withdrawn@example.com')).token;
  const id = w.sqlite.prepare("SELECT id FROM client_user_invites WHERE email_norm = 'withdrawn@example.com'").get().id;
  assert.equal((await clientPost(w, 'admin', { action: 'revokeInvite', inviteId: id })).status, 200);
  const first = (await invite(w, mb, 'admin', 'again@example.com')).token;
  const id2 = w.sqlite.prepare("SELECT id FROM client_user_invites WHERE email_norm = 'again@example.com'").get().id;
  assert.equal((await clientPost(w, 'admin', { action: 'resendInvite', inviteId: id2 })).status, 200);
  const second = mb.linkOf(mb.last());
  assert.notEqual(first, second);
  const unknown = 'a'.repeat(64);
  const snap = snapshotTables(w.sqlite, tables);
  const answers = [];
  for (const token of [expired, revoked, first, unknown]) {
    const r = await acceptPost(w, { token, password: PW }, { ip: `198.51.100.${30 + answers.length}` });
    answers.push([r.status, await r.json()]);
  }
  assert.ok(answers.every(([s, b]) => s === 410 && b.code === 'INVITE_INVALID' && b.error === answers[0][1].error), 'one answer for every kind of dead link');
  assert.equal(snapshotTables(w.sqlite, tables).replace(/"status":"pending"/g, '"status":"x"').length > 0, true);
  assert.equal(count(w.sqlite, 'customers', "email IN ('late@example.com','withdrawn@example.com','again@example.com')"), 0);
  assert.equal((await acceptPost(w, { token: second, password: PW }, { ip: '198.51.100.40' })).status, 200, 'the newest link works');
  assert.notEqual(snapshotTables(w.sqlite, tables), snap);
  for (const bad of ['', 'zz', 'A'.repeat(64), 'a'.repeat(63), `${'a'.repeat(63)}'`]) {
    assert.equal((await acceptPost(w, { token: bad, password: PW }, { ip: '198.51.100.41' })).status, 410, `bad token ${bad.slice(0, 8)}`);
  }
}));
test('T7: an account that already exists without a membership (a squatter, or an old sign-up) is re-used but nothing of it is trusted: new password, old password dead, old sessions revoked', () => withMail(async (w, mb) => {
  const rec = await hashPassword('Old-squat-pass-1', w.env);
  w.sqlite.prepare("INSERT INTO customers (id, email, display_name, status, password_hash, password_salt, client_id, showcase_access, created_at) VALUES (40, 'squat@example.com', 'Squatter', 'active', ?, ?, NULL, 0, 't')").run(rec.hash, rec.salt);
  const oldCookie = await customerCookie(w.env, 40);
  assert.equal((await callOf(meGet, w.env)('/api/client/me', { cookie: oldCookie })).status, 403, 'a sign-up has no membership');
  const { token } = await invite(w, mb, 'cyndi', 'squat@example.com', 'client_buyer');
  const res = await acceptPost(w, { token, password: PW });
  assert.equal(res.status, 200);
  assert.equal(count(w.sqlite, 'customers', "email = 'squat@example.com'"), 1, 'the row is re-used, not duplicated');
  const row = w.sqlite.prepare('SELECT * FROM customers WHERE id = 40').get();
  assert.ok(row.sessions_valid_after > 0);
  assert.equal(row.client_id, 7);
  assert.equal(w.sqlite.prepare('SELECT role FROM client_users WHERE customer_id = 40').get().role, 'client_buyer');
  assert.equal((await callOf(meGet, w.env)('/api/client/me', { cookie: oldCookie })).status, 401, 'the squatter\'s cookie is dead');
  const newCookie = res.headers.get('Set-Cookie').split(';')[0];
  assert.equal((await callOf(meGet, w.env)('/api/client/me', { cookie: newCookie })).status, 200);
  const old = await callOf(loginPost, w.env)('/api/login', { method: 'POST', body: { identifier: 'squat@example.com', password: 'Old-squat-pass-1' }, ip: '198.51.100.50' });
  assert.equal(old.status, 401, 'the squatter\'s password no longer works');
  const fresh = await callOf(loginPost, w.env)('/api/login', { method: 'POST', body: { identifier: 'squat@example.com', password: PW }, ip: '198.51.100.51' });
  assert.equal(fresh.status, 200);
  const audit = auditAll(w.sqlite, "action = 'invite.accept'");
  assert.equal(audit.length, 1);
  assert.deepEqual([audit[0].entity, audit[0].entity_id, audit[0].actor_kind, audit[0].actor_id, audit[0].client_id], ['client_user', '40', 'client_user', '40', 7]);
  assert.deepEqual(JSON.parse(audit[0].after_json), { role: 'client_buyer', status: 'active', sessionsRevoked: true });
}));
test('T7: an address that already belongs to another client or to this one: 409, nothing changes; the inviting client admin only gets a generic answer, Cyndi admin the reason', () => withMail(async (w, mb) => {
  const mails = mb.mails.length;
  const asClient = await clientPost(w, 'admin', { action: 'invite', email: 'viewer-b@example.com', role: 'client_viewer' });
  assert.equal(asClient.status, 409);
  const cb = await asClient.json();
  assert.equal(cb.code, 'CANNOT_INVITE');
  assert.doesNotMatch(JSON.stringify(cb), /OTH|other|Other|client 8/);
  const asCyndi = await adminPost(w, { action: 'invite', clientId: 7, email: 'viewer-b@example.com', role: 'client_viewer' });
  assert.equal(asCyndi.status, 409);
  assert.equal((await asCyndi.json()).code, 'MEMBER_OF_OTHER_CLIENT');
  const same = await clientPost(w, 'admin', { action: 'invite', email: 'viewer-a@example.com', role: 'client_viewer' });
  assert.deepEqual([same.status, (await same.json()).code], [409, 'ALREADY_MEMBER']);
  assert.equal(mb.mails.length, mails, 'no mail went out');
  assert.equal(count(w.sqlite, 'client_user_invites'), 0);
  assert.equal(count(w.sqlite, 'audit_log'), 0);
  // The invitation was sent before the person became a member of ANOTHER company: acceptance is refused, nothing changes.
  const { token } = await invite(w, mb, 'admin', 'late-join@example.com');
  w.sqlite.prepare("INSERT INTO customers (id, email, display_name, status, password_hash, password_salt, created_at) VALUES (50, 'late-join@example.com', 'LJ', 'active', 'x', 'y', 't')").run();
  w.sqlite.prepare("INSERT INTO client_users (customer_id, client_id, role, status, invited_by, created_at, updated_at) VALUES (50, 8, 'client_viewer', 'active', 'test', 't', 't')").run();
  const snap = snapshotTables(w.sqlite, ['customers', 'client_users']);
  const r = await acceptPost(w, { token, password: PW });
  assert.deepEqual([r.status, (await r.json()).code], [409, 'CANNOT_ACCEPT']);
  assert.equal(snapshotTables(w.sqlite, ['customers', 'client_users']), snap);
  assert.equal(w.sqlite.prepare("SELECT status FROM client_user_invites WHERE email_norm = 'late-join@example.com'").get().status, 'pending', 'rolled back as a whole');
}));
test('T7: a pending invitation blocks a second one for the same address (resend instead); an expired one does not; quotas: 3 per address and 20 per client per day, then 429', () => withMail(async (w, mb) => {
  const first = await invite(w, mb, 'admin', 'dup@example.com');
  assert.equal(first.res.status, 200);
  const dup = await clientPost(w, 'admin', { action: 'invite', email: 'DUP@example.com', role: 'client_viewer' });
  assert.deepEqual([dup.status, (await dup.json()).code], [409, 'INVITE_PENDING']);
  w.sqlite.exec("UPDATE client_user_invites SET expires_at = '2020-01-01T00:00:00.000Z'");
  assert.equal((await clientPost(w, 'admin', { action: 'invite', email: 'dup@example.com', role: 'client_viewer' })).status, 200, 'an expired pending row is replaced');
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM client_user_invites WHERE status = 'expired'").get().n, 1);
  const id = w.sqlite.prepare("SELECT id FROM client_user_invites WHERE status = 'pending'").get().id;
  assert.equal((await clientPost(w, 'admin', { action: 'resendInvite', inviteId: id })).status, 200); // third mail to this address today
  const fourth = await clientPost(w, 'admin', { action: 'resendInvite', inviteId: id });
  assert.equal(fourth.status, 429);
  assert.equal((await fourth.json()).code, 'INVITE_QUOTA');
  assert.ok(Number(fourth.headers.get('Retry-After')) >= 1);
  assert.equal(mb.mails.length, 3, 'the fourth mail was never sent');
  // 20 per client per day (every attempt counts, also the refused ones; a second client is not affected)
  for (let i = 0; i < 16; i += 1) assert.equal((await clientPost(w, 'admin', { action: 'invite', email: `bulk${i}@example.com`, role: 'client_viewer' })).status, 200, `invite ${i}`);
  const over = await clientPost(w, 'admin', { action: 'invite', email: 'bulk-over@example.com', role: 'client_viewer' });
  assert.equal(over.status, 429);
  assert.equal((await clientPost(w, 'adminB', { action: 'invite', email: 'b-side@example.com', role: 'client_viewer' })).status, 200);
}));
test('T7: invitation input is validated: role (never client_shared), address, name, ids; unknown actions; bodies', () => withMail(async (w) => {
  const bad = async (body, code, status = 400) => { const r = await clientPost(w, 'admin', body); assert.deepEqual([r.status, (await r.json()).code], [status, code], JSON.stringify(body)); };
  await bad({ action: 'invite', email: 'x@example.com', role: 'client_shared' }, 'INVALID_ROLE');
  await bad({ action: 'invite', email: 'x@example.com', role: 'root' }, 'INVALID_ROLE');
  await bad({ action: 'invite', email: 'x@example.com' }, 'INVALID_ROLE');
  await bad({ action: 'invite', email: 'not-an-address', role: 'client_viewer' }, 'INVALID_EMAIL');
  await bad({ action: 'invite', email: 'a b@example.com', role: 'client_viewer' }, 'INVALID_EMAIL');
  await bad({ action: 'invite', email: 'a@example.com,b@example.com', role: 'client_viewer' }, 'INVALID_EMAIL');
  await bad({ action: 'invite', email: ['x@example.com'], role: 'client_viewer' }, 'INVALID_EMAIL');
  await bad({ action: 'invite', email: 'x@example.com', role: 'client_viewer', displayName: 'n'.repeat(61) }, 'INVALID_NAME');
  await bad({ action: 'resendInvite', inviteId: 'abc' }, 'INVALID_ID');
  await bad({ action: 'setRole', customerId: -1, role: 'client_viewer' }, 'INVALID_ID');
  await bad({ action: 'setStatus', customerId: 8, status: 'banned' }, 'INVALID_STATUS');
  await bad({ action: 'nope' }, 'UNKNOWN_ACTION');
  await bad({ action: '__proto__' }, 'UNKNOWN_ACTION');
  await bad({}, 'UNKNOWN_ACTION');
  assert.equal(count(w.sqlite, 'client_user_invites'), 0);
  // A client admin cannot send a clientId: the company is the caller's own. (The field is simply ignored.)
  const ok = await clientPost(w, 'admin', { action: 'invite', email: 'own@example.com', role: 'client_viewer', clientId: 8 });
  assert.equal(ok.status, 200);
  assert.equal(w.sqlite.prepare("SELECT client_id FROM client_user_invites WHERE email_norm = 'own@example.com'").get().client_id, 7);
  // Cyndi admin must name the company
  const none = await adminPost(w, { action: 'invite', email: 'nocl@example.com', role: 'client_viewer' });
  assert.deepEqual([none.status, (await none.json()).code], [400, 'INVALID_ID']);
  const ghost = await adminPost(w, { action: 'invite', clientId: 99, email: 'ghost@example.com', role: 'client_viewer' });
  assert.equal(ghost.status, 404);
}));
test('T7: the mail is a fixed template (company name and validity, no role, no name of the inviter); the link base comes from the environment, never from the request', () => withMail(async (w, mb) => {
  const { token } = await invite(w, mb, 'admin', 'tpl@example.com', 'client_admin', { displayName: '<script>x</script>' });
  const mail = mb.mails.find((m) => m.text.includes('accept-invite'));
  const notice = mb.mails.find((m) => !m.text.includes('accept-invite'));
  assert.deepEqual(notice.to, ['admin-a@example.com'], 'U2: the existing administrators are told that another administrator was invited');
  assert.doesNotMatch(notice.text + notice.html, /tpl@|accept-invite|\?t=/, 'the notice has no address and no link');
  assert.match(mail.subject, /HRT/);
  assert.ok(mail.text.includes(`${BASE}/portal/accept-invite/?t=${token}`));
  assert.doesNotMatch(mail.text + mail.html, /client_admin|admin-a|<script>/i);
  assert.match(mail.text, /7 days/);
  // a request that claims another host does not change the link
  const res = await callOf(clientUsersPost, w.env)('/api/client/users', {
    cookie: w.cookies.admin, method: 'POST', ip: IP, headers: { Host: 'evil.example.net', 'X-Forwarded-Host': 'evil.example.net' }, body: { action: 'invite', email: 'host@example.com', role: 'client_viewer' } });
  assert.equal(res.status, 200);
  assert.ok(mb.mails.at(-1).text.includes(`${BASE}/portal/accept-invite/`));
  assert.doesNotMatch(mb.mails.at(-1).text, /evil/);
}));
test('T7: without REDEEM_PUBLIC_BASE_URL a non-local request cannot create an invitation (no link from request headers), and nothing is written', async () => {
  const w = await p3World({ extraEnv: { REDEEM_PUBLIC_BASE_URL: '' } });
  const res = await clientPost(w, 'admin', { action: 'invite', email: 'x@example.com', role: 'client_viewer' });
  assert.deepEqual([res.status, (await res.json()).code], [503, 'NOT_CONFIGURED']);
  assert.equal(count(w.sqlite, 'client_user_invites'), 0);
  const w2 = await p3World({ extraEnv: { REDEEM_PUBLIC_BASE_URL: 'http://not-local.example.com' } });
  assert.equal((await clientPost(w2, 'admin', { action: 'invite', email: 'x@example.com', role: 'client_viewer' })).status, 503, 'http only for loopback');
  const local = await p3World({ extraEnv: { REDEEM_PUBLIC_BASE_URL: '' } });
  const req2 = new Request('http://127.0.0.1:8788/api/client/users', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: local.cookies.admin, 'CF-Connecting-IP': IP }, body: JSON.stringify({ action: 'invite', email: 'x@example.com', role: 'client_viewer' }) });
  const mb = mailbox();
  try {
    assert.equal((await clientUsersPost({ request: req2, env: local.env, waitUntil() {} })).status, 200, 'a loopback request (local development) may build a local link');
    assert.ok(mb.last().text.includes('http://127.0.0.1:8788/portal/accept-invite/?t='));
  } finally { mb.restore(); }
});
test('T7: where the plain link may appear: only in REDEEM_MAIL_MODE=log (one console line, local development); never in a provider-mode run, a response or an audit row', async () => {
  const lines = [];
  const realLog = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); };
  try {
    // provider mode: nothing printed
    await withMail(async (w, mb) => {
      const { token, body } = await invite(w, mb, 'admin', 'quiet@example.com');
      assert.ok(token);
      assert.ok(!lines.join('\n').includes(token), 'provider mode does not log the link');
      assert.doesNotMatch(JSON.stringify(body), /accept-invite|\?t=/);
    });
    // log mode: no provider, the link is printed once, the response still has no link
    const w = await p3World({ extraEnv: { RESEND_API_KEY: '', REDEEM_MAIL_MODE: 'log' } });
    lines.length = 0;
    const res = await clientPost(w, 'admin', { action: 'invite', email: 'local@example.com', role: 'client_viewer' });
    const body = await res.json();
    assert.equal(body.mailSent, true);
    const printed = lines.filter((l) => l.startsWith('invite[log]'));
    assert.equal(printed.length, 1);
    const token = printed[0].match(/\?t=([a-f0-9]{64})/)[1];
    assert.doesNotMatch(JSON.stringify(body), new RegExp(token));
    assert.ok(!allRowsText(w.sqlite).includes(token));
    assert.ok(lines.filter((l) => l.includes(token)).length === 1, 'exactly one line holds the token');
    assert.ok(lines.some((l) => /^mail\[log\] kind=client\.invite to=@example\.com$/.test(l)), 'the generic mail log line holds only kind and domain');
    assert.equal((await acceptPost(w, { token, password: PW })).status, 200, 'and the logged link works');
  } finally { console.log = realLog; }
});
test('T7: no mail provider: the invitation is created, the answer says the mail was not sent, and Resend works once mail is configured', async () => {
  const w = await p3World({ extraEnv: { RESEND_API_KEY: '' } });
  const res = await clientPost(w, 'admin', { action: 'invite', email: 'pending@example.com', role: 'client_viewer' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).mailSent, false);
  assert.equal(count(w.sqlite, 'client_user_invites'), 1);
  const w2 = { ...w, env: { ...w.env, RESEND_API_KEY: 'test-key-not-real' } };
  const mb = mailbox();
  try {
    const id = w.sqlite.prepare('SELECT id FROM client_user_invites').get().id;
    const re = await clientPost(w2, 'admin', { action: 'resendInvite', inviteId: id });
    assert.equal((await re.json()).mailSent, true);
    assert.ok(mb.linkOf(mb.last()));
  } finally { mb.restore(); }
});
test('T7 (public endpoint): password rules, display name type, same-origin, JSON only, size cap, no address, sessions not configured', () => withMail(async (w, mb) => {
  const { token } = await invite(w, mb, 'admin', 'rules@example.com');
  const weak = async (password, text) => { const r = await acceptPost(w, { token, password }, { ip: `198.51.100.${60 + Math.floor(Math.random() * 100)}` }); assert.deepEqual([r.status, (await r.json()).code], [400, 'WEAK_PASSWORD'], text); };
  await weak('short1A', 'too short');
  await weak('alllowercase1', 'no capital');
  await weak('NoDigitsHere', 'no digit');
  await weak('A1' + 'x'.repeat(200), 'too long');
  assert.equal((await acceptPost(w, { token, password: 12345678 })).status, 400);
  assert.equal((await acceptPost(w, { password: PW })).status, 400);
  assert.equal((await acceptPost(w, { token, password: PW, displayName: { a: 1 } })).status, 400);
  assert.equal((await acceptPost(w, { token, password: PW }, { headers: { Origin: 'https://evil.example.net' }, ip: '198.51.100.90' })).status, 403, 'cross-origin');
  assert.equal((await acceptPost(w, { token, password: PW }, { headers: { Origin: BASE }, ip: '198.51.100.91' })).status, 200, 'same origin is fine');
}));
test('T20: /api/public/invite is limited per address (burst 8 a minute) and fails closed without a caller address; the page GET has its own limit; the body is capped and must be JSON', async () => {
  const w = await p3World();
  const junk = { token: 'b'.repeat(64), password: PW };
  const statuses = [];
  for (let i = 0; i < 10; i += 1) statuses.push((await acceptPost(w, junk, { ip: '198.51.100.99' })).status);
  assert.deepEqual(statuses, [410, 410, 410, 410, 410, 410, 410, 410, 429, 429]);
  const limited = await acceptPost(w, junk, { ip: '198.51.100.99' });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) >= 1);
  assert.equal((await acceptPost(w, junk, { ip: '198.51.100.100' })).status, 410, 'another address is not affected');
  assert.equal((await acceptPost(w, junk, { ip: null })).status, 503, 'no CF-Connecting-IP on a public host: refused, not let through');
  const get = (ip) => callOf(inviteGet, w.env)(`/api/public/invite?t=${'c'.repeat(64)}`, { ip });
  for (let i = 0; i < 60; i += 1) assert.equal((await get('198.51.100.110')).status, 410);
  assert.equal((await get('198.51.100.110')).status, 429, 'the preview page is limited too');
  assert.equal((await acceptPost(w, junk, { ip: '198.51.100.110' })).status, 410, 'looking at the page did not use up the attempts to accept');
  const text = new Request(`${BASE}/api/public/invite`, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'CF-Connecting-IP': '198.51.100.120' }, body: 'x' });
  assert.equal((await invitePost({ request: text, env: w.env })).status, 415);
  const big = new Request(`${BASE}/api/public/invite`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.121' }, body: JSON.stringify({ token: 'd'.repeat(64), password: PW, displayName: 'x'.repeat(5000) }) });
  assert.equal((await invitePost({ request: big, env: w.env })).status, 413);
  const noSecret = await p3World();
  delete noSecret.env.CUSTOMER_SESSION_SECRET;
  assert.equal((await acceptPost(noSecret, junk, { ip: '198.51.100.122' })).status, 503);
  assert.equal((await acceptPost({ ...w, env: { ...w.env, DB: undefined } }, junk, { ip: '198.51.100.123' })).status, 503);
});
test('timingSafeEqualHex: equal strings match, any difference or length change does not', async () => {
  const a = await sha('x');
  assert.equal(timingSafeEqualHex(a, a), true);
  assert.equal(timingSafeEqualHex(a, `${a.slice(0, 63)}0`.replace(/.$/, a.endsWith('0') ? '1' : '0')), false);
  assert.equal(timingSafeEqualHex(a, a.slice(1)), false);
  assert.equal(timingSafeEqualHex(a, null), false);
  assert.equal(timingSafeEqualHex(undefined, a), false);
});

// ---- T5: the last administrator ---------------------------------------------------------------------------------------
test('T5: the last active client_admin cannot be demoted or deactivated, by the client admin or by Cyndi admin; a refused change leaves no audit row', async () => {
  for (const withD of [false, true]) { // without and with the 0020b triggers: the code answers the same way
    const w = await p3World({ withD });
    const audits = () => count(w.sqlite, 'audit_log');
    const role = (id) => w.sqlite.prepare('SELECT role, status FROM client_users WHERE customer_id = ?').get(id);
    const attempts = [
      ['client demotes self', () => clientPost(w, 'admin', { action: 'setRole', customerId: 6, role: 'client_viewer' })],
      ['client deactivates self', () => clientPost(w, 'admin', { action: 'setStatus', customerId: 6, status: 'disabled' })],
      ['Cyndi demotes', () => adminPost(w, { action: 'setRole', customerId: 6, role: 'client_designer' })],
      ['Cyndi deactivates', () => adminPost(w, { action: 'setStatus', customerId: 6, status: 'disabled' })],
    ];
    for (const [label, run] of attempts) {
      const res = await run();
      assert.deepEqual([res.status, (await res.json()).code], [409, 'LAST_ADMIN'], `${label} (triggers: ${withD})`);
    }
    assert.deepEqual({ ...role(6) }, { role: 'client_admin', status: 'active' });
    assert.equal(audits(), 0, 'nothing happened, so nothing is logged');
    assert.equal(w.sqlite.prepare('SELECT sessions_valid_after FROM customers WHERE id = 6').get().sessions_valid_after, null, 'and no session was revoked');
    // the customers admin page cannot switch the account off either
    const off = await callOf(adminCustomersPost, w.env)('/api/admin/customers', { cookie: w.cookies.admin_cyndi, method: 'POST', body: { action: 'updateCustomer', id: 6, status: 'disabled' } });
    assert.deepEqual([off.status, (await off.json()).code], [409, 'LAST_ADMIN']);
    assert.equal(w.sqlite.prepare('SELECT status FROM customers WHERE id = 6').get().status, 'active');
    // a second administrator makes it possible; then the second one is the last
    assert.equal((await clientPost(w, 'admin', { action: 'setRole', customerId: 7, role: 'client_admin' })).status, 200);
    assert.equal((await clientPost(w, 'admin', { action: 'setRole', customerId: 6, role: 'client_viewer' })).status, 200);
    const last = await clientPost(w, 'designer', { action: 'setRole', customerId: 7, role: 'client_viewer' });
    assert.deepEqual([last.status, (await last.json()).code], [409, 'LAST_ADMIN'], 'the new last admin is protected too');
    assert.equal(role(7).role, 'client_admin');
  }
});
test('T5: two administrators demoting or deactivating each other at the same time: exactly one wins, one administrator is left', async () => {
  const w = await p3World();
  w.sqlite.exec("UPDATE client_users SET role = 'client_admin' WHERE customer_id = 7");
  const adminCount = () => count(w.sqlite, 'client_users', "client_id = 7 AND role = 'client_admin' AND status = 'active'");
  const [a, b] = await Promise.all([
    clientPost(w, 'admin', { action: 'setRole', customerId: 7, role: 'client_viewer' }),
    clientPost(w, 'designer', { action: 'setRole', customerId: 6, role: 'client_viewer' }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(adminCount(), 1);
  w.sqlite.exec("UPDATE client_users SET role = 'client_admin', status = 'active' WHERE customer_id IN (6, 7)");
  const [c, d] = await Promise.all([
    clientPost(w, 'admin', { action: 'setStatus', customerId: 7, status: 'disabled' }),
    clientPost(w, 'designer', { action: 'setStatus', customerId: 6, status: 'disabled' }),
  ]);
  assert.deepEqual([c.status, d.status].sort(), [200, 409]);
  assert.equal(adminCount(), 1);
  // Cyndi admin and a client admin racing
  w.sqlite.exec("UPDATE client_users SET role = 'client_admin', status = 'active' WHERE customer_id IN (6, 7)");
  const [e, f] = await Promise.all([
    adminPost(w, { action: 'setRole', customerId: 7, role: 'client_buyer' }),
    clientPost(w, 'admin', { action: 'setRole', customerId: 6, role: 'client_buyer' }, { ip: '198.51.100.77' }),
  ]);
  assert.deepEqual([e.status, f.status].sort(), [200, 409]);
  assert.equal(adminCount(), 1);
});
test('T5: an administrator whose shop account is disabled does not count as "another administrator"; a disabled company switches every user off at once', async () => {
  const w = await p3World();
  w.sqlite.exec("UPDATE client_users SET role = 'client_admin' WHERE customer_id = 7; UPDATE customers SET status = 'disabled' WHERE id = 7");
  const res = await clientPost(w, 'admin', { action: 'setRole', customerId: 6, role: 'client_viewer' });
  assert.deepEqual([res.status, (await res.json()).code], [409, 'LAST_ADMIN']);
  w.sqlite.exec("UPDATE customers SET status = 'active' WHERE id = 7");
  w.sqlite.exec("UPDATE clients SET status = 'disabled' WHERE id = 7");
  for (const who of ['admin', 'designer', 'viewer', 'buyer', 'shared']) {
    const r = await callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies[who] });
    assert.deepEqual([r.status, (await r.json()).code], [403, 'MEMBER_DISABLED'], who);
  }
  assert.equal((await callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies.adminB })).status, 200, 'the other company is untouched');
  const inv = await adminPost(w, { action: 'invite', clientId: 7, email: 'x@example.com', role: 'client_viewer' });
  assert.deepEqual([inv.status, (await inv.json()).code], [409, 'CLIENT_DISABLED']);
});

// ---- T8, T3: who may manage users ------------------------------------------------------------------------------------
test('T8: a client admin cannot touch another company\'s users or invitations (404), cannot grant client_shared, cannot touch the shared account; nothing changes', () => withMail(async (w, mb) => {
  const otherInvite = await invite(w, mb, 'adminB', 'b-new@example.com');
  assert.equal(otherInvite.res.status, 200);
  const otherId = w.sqlite.prepare("SELECT id FROM client_user_invites WHERE email_norm = 'b-new@example.com'").get().id;
  const tables = ['client_users', 'customers', 'client_user_invites', 'audit_log'];
  const snap = snapshotTables(w.sqlite, tables);
  const calls = [
    { action: 'setRole', customerId: 11, role: 'client_admin' }, { action: 'setRole', customerId: 10, role: 'client_viewer' },
    { action: 'setStatus', customerId: 11, status: 'disabled' }, { action: 'setStatus', customerId: 10, status: 'disabled' },
    { action: 'resetAccess', customerId: 11 }, { action: 'resendInvite', inviteId: otherId }, { action: 'revokeInvite', inviteId: otherId },
  ];
  for (const body of calls) {
    const r = await clientPost(w, 'admin', body);
    assert.deepEqual([r.status, (await r.json()).code], [404, 'NOT_FOUND'], JSON.stringify(body));
  }
  assert.equal(snapshotTables(w.sqlite, tables), snap, 'the database did not change');
  for (const body of [{ action: 'setRole', customerId: 3, role: 'client_viewer' }, { action: 'setStatus', customerId: 3, status: 'disabled' }, { action: 'resetAccess', customerId: 3 }]) {
    const r = await clientPost(w, 'admin', body);
    assert.deepEqual([r.status, (await r.json()).code], [403, 'SHARED_ACCOUNT'], JSON.stringify(body));
  }
  for (const role of ['client_shared', 'Client_Admin', '', null, 7]) {
    const r = await clientPost(w, 'admin', { action: 'setRole', customerId: 8, role });
    assert.deepEqual([r.status, (await r.json()).code], [400, 'INVALID_ROLE'], String(role));
  }
  for (const action of ['extendShared', 'closeShared']) assert.equal((await clientPost(w, 'admin', { action, customerId: 3, days: 30, confirm: true })).status, 400, `${action} is not a client action`);
  assert.equal(w.sqlite.prepare('SELECT role FROM client_users WHERE customer_id = 3').get().role, 'client_shared');
  // a promotion to client_shared is impossible through the assignable-role list; a demotion of the shared account too
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM client_users WHERE role = 'client_shared'").get().n, 1);
}));
test('T3 (P3): /api/client/users needs users.manage: every other role, a public sign-up and the admin cookie are refused; cross-origin and non-JSON writes too', async () => {
  const w = await p3World();
  const expected = { admin: 200, designer: 403, viewer: 403, buyer: 403, shared: 403, signup: 403 };
  for (const [who, status] of Object.entries(expected)) {
    assert.equal((await clientGet(w, who)).status, status, `GET ${who}`);
    const r = await clientPost(w, who, { action: 'setStatus', customerId: 8, status: 'active' });
    assert.equal(r.status, status === 200 ? 200 : status, `POST ${who}`);
    const h = await callOf(clientHistoryGet, w.env)('/api/client/users/history', { cookie: w.cookies[who], ip: IP });
    assert.equal(h.status, status, `history ${who}`);
  }
  const codes = {};
  for (const who of ['designer', 'signup']) codes[who] = (await (await clientGet(w, who)).json()).code;
  assert.deepEqual(codes, { designer: 'NO_CAPABILITY', signup: 'NO_MEMBERSHIP' });
  assert.equal((await callOf(clientUsersGet, w.env)('/api/client/users', { ip: IP })).status, 401, 'no cookie');
  assert.equal((await callOf(clientUsersGet, w.env)('/api/client/users', { cookie: w.cookies.admin_cyndi, ip: IP })).status, 401, 'the Cyndi admin cookie is nothing on the client tier');
  assert.equal((await callOf(adminClientUsersPost, w.env)('/api/admin/client-users', { cookie: w.cookies.admin, method: 'POST', body: { action: 'setStatus', customerId: 8, status: 'active' }, ip: IP })).status, 401, 'a client admin is not a Cyndi admin');
  assert.equal((await clientPost(w, 'admin', { action: 'setStatus', customerId: 8, status: 'active' }, { headers: { Origin: 'https://evil.example.net' } })).status, 403, 'cross-origin');
  const text = new Request(`${BASE}/api/client/users`, { method: 'POST', headers: { 'Content-Type': 'text/plain', Cookie: w.cookies.admin }, body: '{"action":"setStatus"}' });
  assert.equal((await clientUsersPost({ request: text, env: w.env })).status, 415);
  const big = new Request(`${BASE}/api/client/users`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: w.cookies.admin }, body: JSON.stringify({ action: 'invite', pad: 'x'.repeat(5000) }) });
  assert.equal((await clientUsersPost({ request: big, env: w.env })).status, 413);
  for (const h of [await clientGet(w, 'admin')]) {
    assert.equal(h.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(h.headers.get('Vary'), 'Cookie');
    assert.equal(h.headers.get('Access-Control-Allow-Origin'), null);
  }
});
test('T10 (P3): a role change through the endpoint applies to the very next request with the same cookie; deactivation kills the cookie (401) and a re-activation does not bring it back', () => withMail(async (w) => {
  const me = async (cookie) => { const r = await callOf(meGet, w.env)('/api/client/me', { cookie }); return [r.status, r.status === 200 ? (await r.json()).role : (await r.json()).code]; };
  assert.deepEqual(await me(w.cookies.viewer), [200, 'client_viewer']);
  assert.equal((await callOf(downloadGet, w.env)('/api/portal/download?productId=pa1', { cookie: w.cookies.viewer })).status, 403);
  assert.equal((await clientPost(w, 'admin', { action: 'setRole', customerId: 8, role: 'client_designer' })).status, 200);
  assert.deepEqual(await me(w.cookies.viewer), [200, 'client_designer'], 'the same cookie, the new role');
  assert.deepEqual(await me(w.cookies.viewer), [200, 'client_designer']);
  assert.equal((await clientPost(w, 'admin', { action: 'setRole', customerId: 8, role: 'client_viewer' })).status, 200);
  assert.deepEqual(await me(w.cookies.viewer), [200, 'client_viewer'], 'and back');
  assert.equal((await clientPost(w, 'admin', { action: 'setStatus', customerId: 8, status: 'disabled' })).status, 200);
  assert.deepEqual(await me(w.cookies.viewer), [401, 'UNAUTHENTICATED'], 'T16: deactivation revokes the sessions');
  assert.equal((await clientPost(w, 'admin', { action: 'setStatus', customerId: 8, status: 'active' })).status, 200);
  assert.deepEqual(await me(w.cookies.viewer), [401, 'UNAUTHENTICATED'], 'the old cookie stays dead after re-activation');
  const fresh = await customerCookie(w.env, 8);
  assert.deepEqual(await me(fresh), [200, 'client_viewer'], 'a new sign-in works');
  w.sqlite.exec("UPDATE client_users SET status = 'disabled' WHERE customer_id = 9");
  assert.deepEqual(await me(w.cookies.buyer), [403, 'MEMBER_DISABLED'], 'T9: a disabled member is refused on the next request');
}));

// ---- T11: audit rows for every user event ------------------------------------------------------------------------------
test('T11: every user-management action writes exactly one audit row (actor, subject, client, before/after, ip hash); failed or refused actions write none; no address, name or token in any row', () => withMail(async (w, mb) => {
  const rows = () => auditAll(w.sqlite);
  const step = async (label, run, expectedAction, check) => {
    const before = rows().length;
    const res = await run();
    assert.equal(res.status, 200, `${label}: ${res.status}`);
    const added = rows().slice(before);
    assert.equal(added.length, 1, `${label}: exactly one new row`);
    assert.equal(added[0].action, expectedAction, label);
    assert.equal(added[0].client_id, 7, label);
    assert.match(added[0].ip_hash, /^[a-f0-9]{32}$/, `${label}: ip hash`);
    if (check) check(added[0]);
    return res;
  };
  await step('invite', () => clientPost(w, 'admin', { action: 'invite', email: 'aud1@example.com', role: 'client_buyer', displayName: 'Audit One' }), 'invite.create', (r) => {
    assert.deepEqual([r.entity, r.actor_kind, r.actor_id], ['client_user_invite', 'client_user', '6']);
    assert.equal(r.entity_id, String(w.sqlite.prepare("SELECT id FROM client_user_invites WHERE email_norm = 'aud1@example.com'").get().id));
    assert.deepEqual(JSON.parse(r.after_json), { role: 'client_buyer', status: 'pending' });
  });
  const inviteId = w.sqlite.prepare("SELECT id FROM client_user_invites WHERE email_norm = 'aud1@example.com'").get().id;
  await step('resend', () => clientPost(w, 'admin', { action: 'resendInvite', inviteId }), 'invite.resend', (r) => assert.equal(r.entity_id, String(inviteId)));
  await step('revoke', () => clientPost(w, 'admin', { action: 'revokeInvite', inviteId }), 'invite.revoke', (r) => {
    assert.deepEqual(JSON.parse(r.before_json), { status: 'pending' });
    assert.deepEqual(JSON.parse(r.after_json), { status: 'revoked' });
  });
  await step('role change', () => clientPost(w, 'admin', { action: 'setRole', customerId: 8, role: 'client_designer' }), 'role.change', (r) => {
    assert.deepEqual([r.entity, r.entity_id], ['client_user', '8']);
    assert.deepEqual(JSON.parse(r.before_json), { role: 'client_viewer', status: 'active' });
    assert.deepEqual(JSON.parse(r.after_json), { role: 'client_designer', status: 'active' });
  });
  await step('deactivate', () => clientPost(w, 'admin', { action: 'setStatus', customerId: 9, status: 'disabled' }), 'member.disable', (r) => {
    assert.deepEqual(JSON.parse(r.after_json), { role: 'client_buyer', status: 'disabled', sessionsRevoked: true });
  });
  await step('activate', () => clientPost(w, 'admin', { action: 'setStatus', customerId: 9, status: 'active' }), 'member.enable');
  await step('reset access', () => clientPost(w, 'admin', { action: 'resetAccess', customerId: 7 }), 'access.reset', (r) => assert.equal(r.entity_id, '7'));
  await step('Cyndi invites', () => adminPost(w, { action: 'invite', clientId: 7, email: 'aud2@example.com', role: 'client_viewer' }), 'invite.create', (r) => {
    assert.deepEqual([r.actor_kind, r.actor_id], ['cyndi_admin', 'ops-a']);
  });
  await step('Cyndi changes a role', () => adminPost(w, { action: 'setRole', customerId: 9, role: 'client_viewer' }), 'role.change', (r) => assert.deepEqual([r.actor_kind, r.actor_id], ['cyndi_admin', 'ops-a']));
  // refused or unchanged: no rows
  const count0 = rows().length;
  for (const body of [{ action: 'setRole', customerId: 6, role: 'client_viewer' }, { action: 'setRole', customerId: 11, role: 'client_viewer' },
    { action: 'setRole', customerId: 8, role: 'client_designer' }, { action: 'setStatus', customerId: 8, status: 'active' },
    { action: 'revokeInvite', inviteId }, { action: 'resendInvite', inviteId }, { action: 'invite', email: 'bad', role: 'client_viewer' }]) {
    await clientPost(w, 'admin', body);
  }
  assert.equal(rows().length, count0, 'refused, unchanged and invalid actions leave no audit row');
  const text = JSON.stringify(rows());
  assert.doesNotMatch(text, /@|example\.com|Audit One|aud1|aud2/i, 'no address or name in the audit log');
  assert.ok(!text.includes(mb.mails.map((m) => mb.linkOf(m)).find(Boolean)), 'and no token');
  // the log cannot be edited or deleted (0019 D), only an empty client_id can be filled in
  assert.throws(() => w.sqlite.prepare("UPDATE audit_log SET action = 'x' WHERE id = 1").run(), /AUDIT_LOG_APPEND_ONLY/);
  assert.throws(() => w.sqlite.prepare('DELETE FROM audit_log WHERE id = 1').run(), /AUDIT_LOG_APPEND_ONLY/);
}));
test('T11: an action whose batch fails leaves neither the change nor the audit row (all or nothing)', () => withMail(async (w) => {
  // a trigger that refuses the INSERT of the audit row makes the whole batch roll back
  w.sqlite.exec("CREATE TRIGGER t_refuse_audit BEFORE INSERT ON audit_log WHEN NEW.action = 'role.change' BEGIN SELECT RAISE(ABORT, 'boom'); END");
  const res = await clientPost(w, 'admin', { action: 'setRole', customerId: 8, role: 'client_designer' });
  assert.equal(res.status, 500);
  assert.equal((await res.json()).code, 'SERVER_ERROR');
  assert.equal(w.sqlite.prepare('SELECT role FROM client_users WHERE customer_id = 8').get().role, 'client_viewer', 'the role did not change');
  assert.equal(count(w.sqlite, 'audit_log'), 0);
  w.sqlite.exec("DROP TRIGGER t_refuse_audit; CREATE TRIGGER t_refuse_audit BEFORE INSERT ON audit_log WHEN NEW.action = 'member.disable' BEGIN SELECT RAISE(ABORT, 'boom'); END");
  assert.equal((await clientPost(w, 'admin', { action: 'setStatus', customerId: 8, status: 'disabled' })).status, 500);
  const row = w.sqlite.prepare('SELECT status FROM client_users WHERE customer_id = 8').get();
  assert.equal(row.status, 'active');
  assert.equal(w.sqlite.prepare('SELECT sessions_valid_after FROM customers WHERE id = 8').get().sessions_valid_after, null, 'the sessions were not revoked either');
}));
test('T11: the accept batch is all or nothing too: a failing audit row means no account, no membership and the invitation stays usable', () => withMail(async (w, mb) => {
  const { token } = await invite(w, mb, 'admin', 'atomic@example.com');
  w.sqlite.exec("CREATE TRIGGER t_refuse_audit BEFORE INSERT ON audit_log WHEN NEW.action = 'invite.accept' BEGIN SELECT RAISE(ABORT, 'boom'); END");
  const res = await acceptPost(w, { token, password: PW });
  assert.equal(res.status, 500);
  assert.equal(count(w.sqlite, 'customers', "email = 'atomic@example.com'"), 0);
  assert.equal(count(w.sqlite, 'client_users', "invited_by = 'client_user:6'"), 0);
  assert.equal(w.sqlite.prepare("SELECT status FROM client_user_invites WHERE email_norm = 'atomic@example.com'").get().status, 'pending');
  w.sqlite.exec('DROP TRIGGER t_refuse_audit');
  assert.equal((await acceptPost(w, { token, password: PW })).status, 200, 'and the same link works once the fault is gone');
}));

// ---- access reset ----------------------------------------------------------------------------------------------------
test('reset access: a reset link goes to the user\'s own address, the old password works until it is used, then every old session and the old password are dead; membership is unchanged; single use', () => withMail(async (w, mb) => {
  const rec = await hashPassword('Old-viewer-pass-1', w.env);
  w.sqlite.prepare('UPDATE customers SET password_hash = ?, password_salt = ? WHERE id = 8').run(rec.hash, rec.salt);
  const res = await clientPost(w, 'admin', { action: 'resetAccess', customerId: 8 });
  assert.equal(res.status, 200);
  assert.deepEqual(mb.last().to, ['viewer-a@example.com']);
  const token = mb.linkOf(mb.last());
  assert.ok(token);
  const row = w.sqlite.prepare('SELECT * FROM client_user_invites').get();
  assert.deepEqual([row.kind, row.customer_id, row.role, row.client_id, row.token_hash], ['reset', 8, 'client_viewer', 7, await sha(token)]);
  assert.equal((await callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies.viewer })).status, 200, 'nothing changes until the link is used');
  assert.equal((await callOf(loginPost, w.env)('/api/login', { method: 'POST', body: { identifier: 'viewer-a@example.com', password: 'Old-viewer-pass-1' }, ip: '198.51.100.140' })).status, 200);
  const pre = await (await callOf(inviteGet, w.env)(`/api/public/invite?t=${token}`, { ip: IP })).json();
  assert.deepEqual([pre.kind, pre.company, pre.email], ['reset', 'HRT', 'v***@example.com']);
  // asking again while pending re-sends (one pending reset per user, the old link dies)
  const again = await clientPost(w, 'admin', { action: 'resetAccess', customerId: 8 });
  assert.equal(again.status, 200);
  assert.equal(count(w.sqlite, 'client_user_invites', "kind = 'reset'"), 1);
  const newToken = mb.linkOf(mb.last());
  assert.notEqual(newToken, token);
  assert.equal((await acceptPost(w, { token, password: PW })).status, 410, 'the replaced link is dead');
  const ok = await acceptPost(w, { token: newToken, password: PW }, { ip: '198.51.100.141' });
  assert.equal(ok.status, 200);
  assert.equal((await callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies.viewer })).status, 401, 'T16: the old cookie is dead');
  assert.equal((await callOf(loginPost, w.env)('/api/login', { method: 'POST', body: { identifier: 'viewer-a@example.com', password: 'Old-viewer-pass-1' }, ip: '198.51.100.142' })).status, 401);
  assert.equal((await callOf(loginPost, w.env)('/api/login', { method: 'POST', body: { identifier: 'viewer-a@example.com', password: PW }, ip: '198.51.100.143' })).status, 200);
  assert.equal(w.sqlite.prepare('SELECT role, status FROM client_users WHERE customer_id = 8').get().role, 'client_viewer');
  assert.equal(count(w.sqlite, 'customers', "email = 'viewer-a@example.com'"), 1);
  assert.equal((await acceptPost(w, { token: newToken, password: 'Third-pass-33' }, { ip: '198.51.100.144' })).status, 410);
  assert.deepEqual(auditAll(w.sqlite).map((r) => r.action), ['access.reset', 'invite.resend', 'access.reset']);
}));
test('reset access: not for the shared account, a disabled user or another company; and a reset whose address changed in the meantime is refused', () => withMail(async (w, mb) => {
  for (const [who, body, status, code] of [
    ['admin', { action: 'resetAccess', customerId: 3 }, 403, 'SHARED_ACCOUNT'], ['admin', { action: 'resetAccess', customerId: 11 }, 404, 'NOT_FOUND'],
    ['admin', { action: 'resetAccess', customerId: 999 }, 404, 'NOT_FOUND'],
  ]) {
    const r = await clientPost(w, who, body);
    assert.deepEqual([r.status, (await r.json()).code], [status, code], JSON.stringify(body));
  }
  w.sqlite.exec("UPDATE client_users SET status = 'disabled' WHERE customer_id = 9");
  const dis = await clientPost(w, 'admin', { action: 'resetAccess', customerId: 9 });
  assert.deepEqual([dis.status, (await dis.json()).code], [409, 'MEMBER_DISABLED']);
  assert.equal(mb.mails.length, 0);
  assert.equal((await clientPost(w, 'admin', { action: 'resetAccess', customerId: 8 })).status, 200);
  const token = mb.linkOf(mb.last());
  w.sqlite.exec("UPDATE customers SET email = 'viewer-moved@example.com' WHERE id = 8");
  const r = await acceptPost(w, { token, password: PW });
  assert.deepEqual([r.status, (await r.json()).code], [409, 'CANNOT_ACCEPT']);
  assert.equal(w.sqlite.prepare("SELECT status FROM client_user_invites WHERE kind = 'reset'").get().status, 'pending');
}));

// ---- T14: the transitional shared account ------------------------------------------------------------------------------
test('T14: shared account: logins are logged (shared.login), nobody else\'s are; it cannot manage users; Cyndi admin can change the expiry (audited) within limits; the client cannot', () => withMail(async (w) => {
  const rec = await hashPassword('Shared-pass-for-test-1', w.env);
  w.sqlite.prepare('UPDATE customers SET password_hash = ?, password_salt = ?, username = ? WHERE id = 3').run(rec.hash, rec.salt, 'STORE');
  for (let i = 0; i < 2; i += 1) {
    const r = await callOf(loginPost, w.env)('/api/login', { method: 'POST', body: { identifier: 'STORE', password: 'Shared-pass-for-test-1' }, ip: `198.51.100.${150 + i}` });
    assert.equal(r.status, 200);
  }
  const viewerRec = await hashPassword('Viewer-pass-for-test-1', w.env);
  w.sqlite.prepare('UPDATE customers SET password_hash = ?, password_salt = ? WHERE id = 8').run(viewerRec.hash, viewerRec.salt);
  assert.equal((await callOf(loginPost, w.env)('/api/login', { method: 'POST', body: { identifier: 'viewer-a@example.com', password: 'Viewer-pass-for-test-1' }, ip: '198.51.100.152' })).status, 200);
  assert.equal((await callOf(loginPost, w.env)('/api/login', { method: 'POST', body: { identifier: 'STORE', password: 'wrong-pass-1A' }, ip: '198.51.100.153' })).status, 401);
  const logins = auditAll(w.sqlite, "action = 'shared.login'");
  assert.equal(logins.length, 2, 'two successful shared sign-ins, nothing for the viewer or the failed attempt');
  assert.deepEqual([logins[0].entity, logins[0].entity_id, logins[0].actor_kind, logins[0].actor_id, logins[0].client_id], ['client_user', '3', 'client_user', '3', 7]);
  assert.match(logins[0].ip_hash, /^[a-f0-9]{32}$/);
  // the Showcase sign-in path logs it too
  const sc = await callOf(showcaseAuthPost, w.env)('/api/showcase/auth', { method: 'POST', body: { identifier: 'STORE', password: 'Shared-pass-for-test-1' }, ip: '198.51.100.154' });
  assert.equal(sc.status, 200);
  assert.equal(auditAll(w.sqlite, "action = 'shared.login'").length, 3);
  // no user management for it
  assert.equal((await clientGet(w, 'shared')).status, 403);
  // extend: Cyndi admin only, with limits
  const extend = (body) => adminPost(w, { action: 'extendShared', customerId: 3, ...body });
  const before = w.sqlite.prepare('SELECT expires_at FROM client_users WHERE customer_id = 3').get().expires_at;
  const ok = await extend({ days: 90 });
  assert.equal(ok.status, 200);
  const after = w.sqlite.prepare('SELECT expires_at FROM client_users WHERE customer_id = 3').get().expires_at;
  assert.ok(Math.abs(Date.parse(after) - (Date.now() + 90 * 86400000)) < 60000);
  const ev = auditAll(w.sqlite, "action = 'shared.extend'");
  assert.equal(ev.length, 1);
  assert.deepEqual(JSON.parse(ev[0].before_json).expiresAt, before);
  assert.deepEqual(JSON.parse(ev[0].after_json).expiresAt, after);
  assert.deepEqual([ev[0].actor_kind, ev[0].actor_id], ['cyndi_admin', 'ops-a']);
  for (const body of [{ days: 0 }, { days: 731 }, { days: 1.5 }, { days: 'x' }, { expiresAt: '2020-01-01T00:00:00Z' }, { expiresAt: 'tomorrow-ish' }, { expiresAt: new Date(Date.now() + 800 * 86400000).toISOString() }, {}]) {
    const r = await extend(body);
    assert.deepEqual([r.status, (await r.json()).code], [400, 'INVALID_EXPIRY'], JSON.stringify(body));
  }
  assert.equal(auditAll(w.sqlite, "action = 'shared.extend'").length, 1);
  assert.equal((await adminPost(w, { action: 'extendShared', customerId: 6, days: 10 })).status, 404, 'only the shared account can be extended');
  assert.equal((await adminPost(w, { action: 'extendShared', customerId: 3, expiresAt: new Date(Date.now() + 10 * 86400000).toISOString() })).status, 200, 'a date works too (also a shorter one)');
}));
test('T14: shared account expiry: past expires_at = refused with MEMBER_DISABLED, one member.expire row per expiry date (no flood), extending makes it live again', () => withMail(async (w) => {
  const me = async () => callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies.shared });
  assert.equal((await me()).status, 200);
  w.sqlite.exec("UPDATE client_users SET expires_at = '2026-01-01T00:00:00.000Z' WHERE customer_id = 3");
  for (let i = 0; i < 3; i += 1) assert.deepEqual([(await me()).status], [403]);
  assert.equal((await (await me()).json()).code, 'MEMBER_DISABLED');
  const rows = auditAll(w.sqlite, "action = 'member.expire'");
  assert.equal(rows.length, 1, 'once per expiry date');
  assert.deepEqual([rows[0].entity_id, rows[0].client_id, rows[0].actor_kind], ['3', 7, 'system']);
  assert.equal((await adminPost(w, { action: 'extendShared', customerId: 3, days: 30 })).status, 200);
  assert.equal((await me()).status, 200);
  w.sqlite.exec("UPDATE client_users SET expires_at = '2026-02-02T00:00:00.000Z' WHERE customer_id = 3");
  assert.equal((await me()).status, 403);
  assert.equal(auditAll(w.sqlite, "action = 'member.expire'").length, 2, 'a later expiry is a new event');
  // a viewer whose membership is simply disabled is not an expiry
  w.sqlite.exec("UPDATE client_users SET status = 'disabled' WHERE customer_id = 8");
  assert.equal((await callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies.viewer })).status, 403);
  assert.equal(auditAll(w.sqlite, "action = 'member.expire'").length, 2);
}));
test('T14: shutting the shared account down: needs confirm, switches off membership, shop account and password, revokes every cookie, keeps the row and its orders; second call and extend are refused', () => withMail(async (w) => {
  w.sqlite.exec("INSERT INTO orders (order_no, customer_id, items_json, item_count, total, status, created_at, status_updated_at) VALUES ('SHOWCASE-20260101-777', 3, '[]', 0, 0, 'pending', 't', 't')");
  const noConfirm = await adminPost(w, { action: 'closeShared', customerId: 3 });
  assert.deepEqual([noConfirm.status, (await noConfirm.json()).code], [400, 'CONFIRM_REQUIRED']);
  assert.equal((await callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies.shared })).status, 200);
  assert.equal((await adminPost(w, { action: 'closeShared', customerId: 6, confirm: true })).status, 404, 'only the shared account');
  const ok = await adminPost(w, { action: 'closeShared', customerId: 3, confirm: true });
  assert.equal(ok.status, 200);
  assert.equal((await callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies.shared })).status, 401, 'the old window goes back to sign-in');
  const cust = w.sqlite.prepare('SELECT status, password_hash, sessions_valid_after FROM customers WHERE id = 3').get();
  assert.deepEqual([cust.status, cust.password_hash], ['disabled', '!']);
  assert.ok(cust.sessions_valid_after > 0);
  assert.equal(w.sqlite.prepare('SELECT status FROM client_users WHERE customer_id = 3').get().status, 'disabled');
  assert.equal(count(w.sqlite, 'orders', 'customer_id = 3'), 1, 'history stays attached');
  const ev = auditAll(w.sqlite, "action = 'shared.close'");
  assert.equal(ev.length, 1);
  assert.deepEqual(JSON.parse(ev[0].after_json), { role: 'client_shared', status: 'disabled', sessionsRevoked: true });
  assert.deepEqual([(await adminPost(w, { action: 'closeShared', customerId: 3, confirm: true })).status, (await adminPost(w, { action: 'extendShared', customerId: 3, days: 5 })).status], [409, 409]);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'shared.close'"), 1);
  const login = await callOf(loginPost, w.env)('/api/login', { method: 'POST', body: { identifier: 'STORE', password: '!' }, ip: '198.51.100.160' });
  assert.equal(login.status, 401);
}));
test('T14: the old shared-user table is closed: a showcase_users row cannot create an account at sign-in any more (the lazy migration is gone)', async () => {
  const w = await p3World();
  const rec = await hashPassword('Legacy-pass-1', w.env);
  w.sqlite.prepare("INSERT INTO showcase_users (username, password_hash, password_salt, display_name, status, created_at, updated_at) VALUES ('HRT', ?, ?, 'HRT', 'active', 't', 't')").run(rec.hash, rec.salt);
  const before = count(w.sqlite, 'customers');
  const res = await callOf(loginPost, w.env)('/api/login', { method: 'POST', body: { identifier: 'HRT', password: 'Legacy-pass-1' }, ip: '198.51.100.170' });
  assert.equal(res.status, 401);
  assert.equal(count(w.sqlite, 'customers'), before, 'no account was created');
  assert.equal(w.sqlite.prepare("SELECT status FROM showcase_users WHERE username = 'HRT'").get().status, 'active', 'nothing in the legacy table is touched');
  assert.doesNotMatch(readFileSync(new URL('../functions/_lib/customer-auth.js', import.meta.url), 'utf8').replace(/\/\/.*$/gm, ''), /showcase_users|migrateShowcaseUser/, 'no code path reads the legacy table');
});
import { onRequestPost as showcaseAuthPost } from '../functions/api/showcase/auth.js';

// ---- T18, T16: /api/admin/customers no longer hands out access or passwords ---------------------------------------------
const customersPost = (w, body, cookie = w.cookies.admin_cyndi) => callOf(adminCustomersPost, w.env)('/api/admin/customers', { cookie, method: 'POST', body, ip: IP });
test('T18: clientId, showcaseAccess and portalRole are refused with 400 USE_CLIENT_USERS (any value, create and update); memberships and old columns do not change', async () => {
  const w = await p3World();
  const tables = ['client_users', 'customers'];
  const snap = snapshotTables(w.sqlite, tables);
  for (const extra of [{ clientId: 7 }, { clientId: null }, { showcaseAccess: true }, { showcaseAccess: false }, { portalRole: 'senior' }, { portalRole: 'viewer' }, { clientId: 8, portalRole: 'senior', showcaseAccess: true }]) {
    for (const body of [{ action: 'updateCustomer', id: 4, displayName: 'X', ...extra }, { action: 'createCustomer', email: 'x@example.com', password: 'Shop-pass-1', ...extra }]) {
      const r = await customersPost(w, body);
      assert.deepEqual([r.status, (await r.json()).code], [400, 'USE_CLIENT_USERS'], JSON.stringify(body));
    }
  }
  assert.equal(snapshotTables(w.sqlite, tables), snap, 'T18: the member rows and the customer rows did not change');
  assert.equal((await customersPost(w, { action: 'updateCustomer', id: 4, displayName: 'Plain Edit' })).status, 200, 'plain fields still work');
  assert.equal(w.sqlite.prepare('SELECT display_name FROM customers WHERE id = 4').get().display_name, 'Plain Edit');
  assert.equal((await customersPost(w, { action: 'updateCustomer', id: 4, displayName: 'X' }, w.cookies.admin)).status, 401, 'a customer cookie is nothing here');
  assert.equal((await customersPost(w, { action: 'updateCustomer', id: 4, displayName: 'X' }, '')).status, 401);
});
test('T18: no plain-text temporary password anywhere: create and reset need the password the admin typed, never generate one and never return one; company members get a reset link instead', async () => {
  const w = await p3World();
  const secretLike = (res, text) => assert.doesNotMatch(text, /temporaryPassword|Shop-pass-1|Typed-pass-2B/, 'the response carries no password');
  let r = await customersPost(w, { action: 'createCustomer', email: 'shopper@example.com' });
  assert.deepEqual([r.status, (await r.json()).error.includes('password')], [400, true], 'no generated password: it is required');
  assert.equal(count(w.sqlite, 'customers', "email = 'shopper@example.com'"), 0);
  r = await customersPost(w, { action: 'createCustomer', email: 'shopper@example.com', password: 'short' });
  assert.equal(r.status, 400);
  r = await customersPost(w, { action: 'createCustomer', email: 'shopper@example.com', password: 'Shop-pass-1', requirePasswordSetup: true });
  assert.equal(r.status, 200);
  const text = JSON.stringify(await r.json());
  secretLike(r, text);
  const made = w.sqlite.prepare("SELECT * FROM customers WHERE email = 'shopper@example.com'").get();
  assert.deepEqual([made.client_id, made.showcase_access, made.portal_role, made.must_change_password], [null, 0, 'viewer', 1], 'a plain shop account: no company, no access');
  assert.equal(count(w.sqlite, 'client_users', `customer_id = ${made.id}`), 0);
  assert.match(made.password_hash, /^pbkdf2\$/);
  // reset for a non-member: needs a typed password, bumps sessions, audits
  const cookie4 = w.cookies.signup;
  r = await customersPost(w, { action: 'resetPassword', id: 4 });
  assert.equal(r.status, 400);
  r = await customersPost(w, { action: 'resetPassword', id: 4, password: 'Typed-pass-2B' });
  assert.equal(r.status, 200);
  secretLike(r, JSON.stringify(await r.json()));
  assert.equal((await (await callOf(meLegacyGet, w.env)('/api/me', { cookie: cookie4 })).json()).user, null, 'T16: a password change revokes the older cookie');
  assert.deepEqual(auditAll(w.sqlite, "entity = 'customer' AND action = 'account.password'").map((a) => [a.entity_id, a.actor_kind, a.actor_id]), [['4', 'cyndi_admin', 'ops-a']]);
  // reset for a company member: a link, not a password
  for (const id of [6, 7, 8, 9]) {
    r = await customersPost(w, { action: 'resetPassword', id, password: 'Typed-pass-2B' });
    assert.deepEqual([r.status, (await r.json()).code], [409, 'USE_CLIENT_USERS'], `member ${id}`);
  }
  // the shared account has no mailbox: Cyndi types a new password (P0 step 0), audited as access.reset, every cookie dies
  r = await customersPost(w, { action: 'resetPassword', id: 3, password: 'Typed-pass-2B' });
  assert.equal(r.status, 200);
  secretLike(r, JSON.stringify(await r.json()));
  assert.equal((await callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies.shared })).status, 401);
  const ev = auditAll(w.sqlite, "action = 'access.reset' AND entity_id = '3'");
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].actor_kind, ev[0].actor_id, ev[0].client_id], ['cyndi_admin', 'ops-a', 7]);
  assert.doesNotMatch(JSON.stringify(auditAll(w.sqlite)), /Typed-pass|Shop-pass|@/, 'no password and no address in the audit log');
});
test('T18: disabling an account through the customers page revokes its sessions, is audited, and the list shows the member role read-only', async () => {
  const w = await p3World();
  const r = await customersPost(w, { action: 'updateCustomer', id: 8, status: 'disabled' });
  assert.equal(r.status, 200);
  assert.equal((await callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies.viewer })).status, 401);
  const ev = auditAll(w.sqlite, "entity = 'customer' AND action = 'account.update'");
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].entity_id, ev[0].client_id, ev[0].note], ['8', 7, 'fields: status']);
  const list = await (await callOf(adminCustomersGet, w.env)('/api/admin/customers?pageSize=100', { cookie: w.cookies.admin_cyndi })).json();
  const byId = Object.fromEntries(list.customers.map((c) => [c.id, c]));
  assert.deepEqual([byId[6].memberRole, byId[6].memberStatus, byId[6].memberClientId], ['client_admin', 'active', 7]);
  assert.deepEqual([byId[3].memberRole, byId[4].memberRole], ['client_shared', null]);
  assert.doesNotMatch(JSON.stringify(list), /password_hash|pbkdf2|temporary/i);
  // clients: create / update are audited too
  const c = await customersPost(w, { action: 'createClient', code: 'NEWCO', name: 'New Company' });
  assert.equal(c.status, 200);
  assert.equal(count(w.sqlite, 'audit_log', "entity = 'client' AND action = 'client.create'"), 1);
  const cid = (await c.json()).client.id;
  assert.equal((await customersPost(w, { action: 'updateClient', id: cid, status: 'disabled' })).status, 200);
  const upd = auditAll(w.sqlite, "action = 'client.update'");
  assert.deepEqual([upd.length, JSON.parse(upd[0].after_json).status, upd[0].client_id], [1, 'disabled', cid]);
});

// ---- lists, history, the effective-capability view -----------------------------------------------------------------------
test('GET /api/client/users: names, roles and masked addresses of the caller\'s company only; the Cyndi list adds e-mail, effective state and capabilities; history names, never addresses or staff user names', () => withMail(async (w, mb) => {
  await invite(w, mb, 'admin', 'listed@example.com', 'client_buyer');
  await adminPost(w, { action: 'setRole', customerId: 8, role: 'client_designer' });
  const body = await (await clientGet(w, 'admin')).json();
  assert.deepEqual(body.client, { id: 7, code: 'HRT', name: 'HRT', status: 'active' });
  assert.deepEqual(body.members.map((m) => m.customerId).sort((a, b) => a - b), [3, 6, 7, 8, 9]);
  assert.ok(body.members.every((m) => !('email' in m) && !('invitedBy' in m) && !('capabilities' in m)));
  const shared = body.members.find((m) => m.shared);
  assert.deepEqual([shared.role, shared.status, typeof shared.expiresAt], ['client_shared', 'active', 'string']);
  assert.equal(body.members.find((m) => m.customerId === 6).lastAdmin, true);
  assert.equal(body.invites.length, 1);
  assert.deepEqual([body.invites[0].email, body.invites[0].role, body.invites[0].status], ['l***@example.com', 'client_buyer', 'pending']);
  const text = JSON.stringify(body);
  assert.doesNotMatch(text, /viewer-b|admin-b|OTH|listed@|admin-a@|buyer-a@/, 'nothing of another company, no full address');
  assert.ok([...text.matchAll(/"email":"([^"]*)"/g)].every((m) => /^.\*\*\*@/.test(m[1])), 'every address in the answer is masked');
  const hist = await (await callOf(clientHistoryGet, w.env)('/api/client/users/history', { cookie: w.cookies.admin, ip: IP })).json();
  assert.deepEqual(hist.events.map((e) => e.action), ['role.change', 'invite.create']);
  assert.equal(hist.events[0].actor, 'Cyndi Global', 'a client sees "Cyndi Global", never a staff user name');
  assert.equal(hist.events[1].actor, 'admin-a');
  assert.equal(hist.events[1].subject, 'invitation');
  assert.equal(hist.events[0].subject, 'viewer-a');
  assert.doesNotMatch(JSON.stringify(hist), /ops-a|@|listed/);
  // Cyndi view
  const adminList = await (await callOf(adminClientUsersGetAll, w.env)('/api/admin/client-users?clientId=7', { cookie: w.cookies.admin_cyndi })).json();
  assert.deepEqual(adminList.members.map((m) => m.customerId).sort((a, b) => a - b), [3, 6, 7, 8, 9], 'filtered by company');
  const v = adminList.members.find((m) => m.customerId === 8);
  assert.deepEqual([v.email, v.role, v.state], ['viewer-a@example.com', 'client_designer', 'active']);
  assert.deepEqual(v.capabilities, [...capsForRole('client_designer')].sort());
  assert.equal(adminList.capabilityCatalog.length, 19);
  assert.deepEqual(adminList.roles, [...ASSIGNABLE_ROLES]);
  assert.deepEqual(adminList.clients.map((c) => c.code), ['HRT', 'OTH']);
  assert.equal(adminList.invites[0].email, 'listed@example.com');
  assert.equal(adminList.shared[0].clientId, 7);
  assert.equal(adminList.shared[0].activeAdmins, 1);
  const adminHist = await (await callOf(adminClientUsersGetAll, w.env)('/api/admin/client-users?history=1&clientId=7', { cookie: w.cookies.admin_cyndi })).json();
  assert.equal(adminHist.events[0].actor, 'Cyndi: ops-a');
  assert.equal((await callOf(adminClientUsersGetAll, w.env)('/api/admin/client-users?clientId=abc', { cookie: w.cookies.admin_cyndi })).status, 400);
  assert.equal((await callOf(adminClientUsersGetAll, w.env)('/api/admin/client-users?clientId=8', { cookie: w.cookies.admin_cyndi }).then((r) => r.json())).members.length, 2);
  // states shown in the effective view
  w.sqlite.exec("UPDATE client_users SET expires_at = '2020-01-01T00:00:00.000Z' WHERE customer_id = 3; UPDATE client_users SET status = 'disabled' WHERE customer_id = 9; UPDATE customers SET status = 'disabled' WHERE id = 7");
  const states = Object.fromEntries((await (await callOf(adminClientUsersGetAll, w.env)('/api/admin/client-users?clientId=7', { cookie: w.cookies.admin_cyndi })).json()).members.map((m) => [m.customerId, m.state]));
  assert.deepEqual(states, { 3: 'expired', 6: 'active', 7: 'account_disabled', 8: 'active', 9: 'member_disabled' });
}));
import { onRequestGet as adminClientUsersGetAll } from '../functions/api/admin/client-users.js';

// ---- the whole thing together with every migration, and replay -----------------------------------------------------------
test('migration replay (P3): replaying 0020 A, C and D (and 0019 D) after invitations, members and audit rows exist changes nothing; the flows work with the 0020b triggers installed', () => withMail(async (w, mb) => {
  const w2 = await p3World({ withD: true });
  const mb2 = mailbox();
  try {
    const { token } = await invite(w2, mb2, 'admin', 'replay@example.com', 'client_admin');
    assert.equal((await acceptPost(w2, { token, password: PW })).status, 200);
    assert.equal((await clientPost(w2, 'admin', { action: 'setRole', customerId: 6, role: 'client_viewer' })).status, 200, 'a second administrator makes the first one demotable (triggers installed)');
    assert.equal((await adminPost(w2, { action: 'setStatus', customerId: 9, status: 'disabled' })).status, 200);
    await invite(w2, mb2, 'cyndi', 'pending-replay@example.com');
    applyWhole(w2.sqlite, MIGRATIONS_0020.C); // the fixture's bound accounts without a membership get their (viewer) rows once
    const before = snapshotTables(w2.sqlite, ['client_users', 'client_user_invites', 'customers', 'audit_log', 'redemption_claims']);
    const objects = w2.sqlite.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
    applyWhole(w2.sqlite, MIGRATIONS_0020.A); applyWhole(w2.sqlite, MIGRATIONS_0020.C); applyWhole(w2.sqlite, MIGRATIONS_0020.D); applyWhole(w2.sqlite, M0019.D);
    assert.equal(snapshotTables(w2.sqlite, ['client_users', 'client_user_invites', 'customers', 'audit_log', 'redemption_claims']), before, 'rows are untouched by the replay');
    assert.deepEqual(w2.sqlite.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all(), objects, 'so is the schema');
    assert.ok(allOk(verificationRows(w2.sqlite, MIGRATIONS_0020.A)) && allOk(verificationRows(w2.sqlite, MIGRATIONS_0020.D)));
    // the back-stop: bypassing the code, the trigger still refuses to remove the last administrator
    w2.sqlite.exec("UPDATE client_users SET role = 'client_viewer' WHERE customer_id IN (SELECT customer_id FROM client_users WHERE client_id = 7 AND role = 'client_admin' AND customer_id <> (SELECT MAX(customer_id) FROM client_users WHERE client_id = 7 AND role = 'client_admin'))");
    const last = w2.sqlite.prepare("SELECT customer_id FROM client_users WHERE client_id = 7 AND role = 'client_admin'").all();
    assert.equal(last.length, 1);
    assert.throws(() => w2.sqlite.prepare("UPDATE client_users SET status = 'disabled' WHERE customer_id = ?").run(last[0].customer_id), /LAST_CLIENT_ADMIN/);
    // and the code maps a trigger refusal to the same 409 (a race that got past the SQL condition)
    assert.throws(() => w2.sqlite.prepare("DELETE FROM client_users WHERE customer_id = ?").run(last[0].customer_id), /LAST_CLIENT_ADMIN/);
  } finally { mb2.restore(); }
  assert.ok(w);
}));
test('migration 0020 needs nothing more for P3: the invitation table is the one of spec §4.2 (hash only, role without client_shared, one pending row per client + address + kind), and the verification still reads 7 / 5', async () => {
  const sqlite = prodBefore0020();
  applyWhole(sqlite, MIGRATIONS_0020.A);
  const cols = sqlite.prepare("SELECT name FROM pragma_table_info('client_user_invites')").all().map((r) => r.name);
  assert.deepEqual(cols, ['id', 'client_id', 'kind', 'email_norm', 'customer_id', 'role', 'display_name', 'token_hash', 'status', 'expires_at', 'created_by_kind', 'created_by_id', 'created_at', 'accepted_at', 'accepted_customer_id', 'send_count']);
  const ins = (o) => sqlite.prepare(`INSERT INTO client_user_invites (client_id, kind, email_norm, role, token_hash, status, expires_at, created_by_kind, created_by_id, created_at)
    VALUES (7, ?, 'a@example.com', ?, ?, ?, 't', 'cyndi_admin', 'x', 't')`).run(o.kind || 'invite', o.role || 'client_viewer', o.hash, o.status || 'pending');
  ins({ hash: 'h1' });
  assert.throws(() => ins({ hash: 'h2' }), /UNIQUE/, 'one pending invitation per client, address and kind');
  assert.throws(() => ins({ hash: 'h1', status: 'revoked' }), /UNIQUE/, 'token hashes are unique');
  ins({ hash: 'h3', status: 'revoked' });
  ins({ hash: 'h4', kind: 'reset' });
  assert.throws(() => ins({ hash: 'h5', role: 'client_shared', status: 'accepted' }), /CHECK/, 'an invitation can never hand out the transitional role');
  assert.throws(() => ins({ hash: 'h6', status: 'bogus' }), /CHECK/);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0020.A)));
  assert.deepEqual(verificationRows(sqlite, MIGRATIONS_0020.A).map((r) => r.expected), [7, 5]);
});

// ---- static checks (T13 for P3) and the pages ----------------------------------------------------------------------------
const PUBLIC_DIR = 'product-showcase/public';
const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const noComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
test('T13 (P3): /api/client/users and /history ask for users.manage first; /api/admin/client-users asks requireCyndiAdmin first in GET and POST and never reads a customer cookie', () => {
  for (const f of ['functions/api/client/users.js', 'functions/api/client/users/history.js']) {
    const text = src(f);
    assert.match(text, /requireClientCapability\(request, env, 'users\.manage'\)/, f);
    assert.doesNotMatch(noComments(text), /logistics_admin|readSession|getAdminSecret|requireCyndiAdmin/, `${f}: the client side never reads the admin cookie`);
  }
  const admin = src('functions/api/admin/client-users.js');
  const handlers = [...admin.matchAll(/export async function (onRequest\w+)\s*\(/g)];
  assert.deepEqual(handlers.map((h) => h[1]), ['onRequestGet', 'onRequestPost']);
  for (const h of handlers) {
    const next = admin.indexOf('export async function', h.index + 10);
    const body = admin.slice(h.index, next < 0 ? admin.length : next);
    const guard = body.indexOf('requireCyndiAdmin(request');
    assert.ok(guard > 0, h[1]);
    assert.doesNotMatch(body.slice(0, guard), /env\.DB|\.prepare\(|request\.(json|text)\(|new URL\(request/, `${h[1]}: nothing before the admin check`);
  }
  assert.doesNotMatch(noComments(admin), /customer_session|readCustomerSession|requireClientCapability/);
  const pub = noComments(src('functions/api/public/invite.js'));
  assert.doesNotMatch(pub, /readCustomerSession|readSession|requireClientCapability|requireCyndiAdmin|headers\.get\('Cookie'\)|logistics_admin|customer_session/, 'the public endpoint takes no credential but the token');
  assert.match(pub, /sameOriginOk/);
  assert.match(pub, /readCappedJson\(request, MAX_BODY_BYTES\)/);
});
test('T13 (P3): authorization code of the new files does not read the retired customers columns; the library takes client ids from its caller only', () => {
  const lib = noComments(src('functions/_lib/client-users.js'));
  // The only mention is the WRITE of the display column when an account is created (spec §4.1): nothing here reads it.
  const readsOnly = lib.split('\n').filter((l) => !/INSERT INTO customers/.test(l)).join('\n');
  assert.doesNotMatch(readsOnly, /portal_role|showcase_access|customers\.client_id|c\.client_id|customer\.client_id/);
  for (const f of ['functions/api/client/users.js', 'functions/api/client/users/history.js', 'functions/api/public/invite.js', 'functions/api/admin/client-users.js']) {
    assert.doesNotMatch(noComments(src(f)), /portal_role|showcase_access|customers\.client_id|c\.client_id|customer\.client_id/, f);
  }
  const clientEndpoint = noComments(src('functions/api/client/users.js'));
  assert.doesNotMatch(clientEndpoint, /body\.clientId|input\.clientId/, 'a client admin\'s company never comes from the body');
  assert.match(lib, /caller\.kind === 'client' \? caller\.scopeClientId : normalizeId\(input\.clientId/);
  // every SQL statement that names a member or an invitation by id also carries the caller's scope
  for (const needle of ['(?2 IS NULL OR u.client_id = ?2)', '(?2 IS NULL OR i.client_id = ?2)', '(?5 IS NULL OR client_id = ?5)']) assert.ok(lib.includes(needle), needle);
});
test('T7/T13 (P3): the token is never logged, returned or put in an audit row by the code: the only console line that holds a link is gated by REDEEM_MAIL_MODE=log', () => {
  const lib = src('functions/_lib/client-users.js');
  const lines = lib.split('\n');
  const logs = lines.map((l, i) => [i, l]).filter(([, l]) => /console\.(log|info|warn|error|debug)\(/.test(l));
  for (const [i, line] of logs) {
    if (/link|token/i.test(line)) {
      assert.match(lines[i], /if \(env\?\.REDEEM_MAIL_MODE === 'log'\)/, 'a log line with the link sits behind the local log mode');
      assert.equal(logs.filter(([, l]) => /link|token/i.test(l)).length, 1, 'exactly one such line');
    } else {
      assert.doesNotMatch(line, /email|token|hash|password|link/i, line);
    }
  }
  for (const f of ['functions/api/client/users.js', 'functions/api/admin/client-users.js', 'functions/api/public/invite.js']) {
    for (const line of src(f).split('\n').filter((l) => /console\./.test(l))) assert.doesNotMatch(line.replace(/\$\{body\.action\}/g, ''), /token|password|email|body/i, `${f}: ${line}`);
  }
  assert.doesNotMatch(noComments(lib), /JSON\.stringify\(\{[^}]*token/);
});
test('P3 files: no real-looking address, password or token literal', () => {
  const files = ['functions/_lib/client-users.js', 'functions/api/client/users.js', 'functions/api/client/users/history.js', 'functions/api/admin/client-users.js', 'functions/api/public/invite.js',
    'functions/api/admin/customers.js', 'functions/_lib/client-audit.js', `${PUBLIC_DIR}/admin/client-users.html`, `${PUBLIC_DIR}/admin/customers.html`,
    `${PUBLIC_DIR}/portal/accept-invite/index.html`, `${PUBLIC_DIR}/portal/dashboard/team-tab.js`, `${PUBLIC_DIR}/portal/dashboard/access.js`];
  for (const f of files) {
    const text = src(f);
    for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)) assert.match(m[1], /(^|\.)(example\.(com|test|net)|invalid)$|^cyndiglobal\.com$/, `${f}: ${m[0]}`);
    assert.doesNotMatch(text, /password\s*[:=]\s*['"][^'"]{6,}['"]/i, f);
    assert.doesNotMatch(text, /[a-f0-9]{64}/, `${f}: no 64-hex literal`);
  }
});
test('pages (P3): every value that comes from the server is written with textContent / createTextNode; no innerHTML, no inline handlers, no eval', () => {
  for (const f of [`${PUBLIC_DIR}/admin/client-users.html`, `${PUBLIC_DIR}/portal/accept-invite/index.html`, `${PUBLIC_DIR}/portal/dashboard/team-tab.js`, `${PUBLIC_DIR}/portal/dashboard/access.js`]) {
    const text = noComments(src(f));
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/, f);
    assert.doesNotMatch(text, /\son(click|change|submit|load|error)\s*=/i, `${f}: no inline handlers`);
  }
  const accept = src(`${PUBLIC_DIR}/portal/accept-invite/index.html`);
  assert.match(accept, /<meta name="referrer" content="no-referrer">/);
  assert.match(accept, /<meta name="robots" content="noindex,nofollow">/);
  assert.match(accept, /history\.replaceState\(null, '', location\.pathname\)/, 'the token leaves the address bar at once');
  assert.match(accept, /\/api\/public\/invite\?t=/);
  assert.match(accept, /method: 'POST'/);
  assert.doesNotMatch(accept, /localStorage|sessionStorage|document\.cookie/, 'the token is kept in memory only');
  assert.doesNotMatch(accept, /https?:\/\/(?!www\.w3)/, 'no third-party resource on the page that holds the token');
  assert.match(accept, /\/\^\[a-f0-9\]\{64\}\$\//);
});
test('pages (P3): admin Client users page and Customers page: nav link everywhere, shared-account controls, no temporary-password box, no permission fields; Portal has the Team tab hidden by default', () => {
  const page = src(`${PUBLIC_DIR}/admin/client-users.html`);
  for (const needle of ['AdminAuth.require', "'closeShared'", "'extendShared'", "'setRole'", "'setStatus'", "'resetAccess'", "'resendInvite'", "'revokeInvite'", 'What can they do?', 'capabilityCatalog', 'lastAdmin', 'Keep at least one administrator', 'Shut down', 'Change expiry', 'confirm:true']) {
    assert.ok(page.includes(needle), needle);
  }
  for (const f of ['index', 'customers', 'inventory', 'logistics', 'orders', 'portal-projects', 'products', 'projects', 'showcase']) {
    assert.match(src(`${PUBLIC_DIR}/admin/${f}.html`), /href="\/admin\/client-users\.html"/, `${f}.html links to Client users`);
  }
  const customers = src(`${PUBLIC_DIR}/admin/customers.html`);
  assert.doesNotMatch(customers, /temporaryPassword|dSecret|showSecret|fShowcase|fRole|fClient|portalRole|showcaseAccess|Temporary password/);
  assert.match(customers, /memberRole/);
  const dash = src(`${PUBLIC_DIR}/portal/dashboard/index.html`);
  assert.match(dash, /<button data-view="team" id="navTabTeam" class="hidden">Team<\/button>/);
  assert.match(dash, /<section class="view" id="view-team"/);
  assert.match(dash, /<script src="\/portal\/dashboard\/team-tab\.js(\?v=\w+)?"><\/script>/);
  assert.doesNotMatch(dash, /data-view="shortlist"|data-view="mockups"/, 'the Shortlist and Mockups tabs are not part of P3');
  const team = src(`${PUBLIC_DIR}/portal/dashboard/team-tab.js`);
  assert.match(team, /caps\.indexOf\('users\.manage'\) === -1\) return;/, 'shown only with users.manage');
  for (const needle of ["'/api/client/users'", "'/api/client/users/history'", "action: 'setRole'", "action: 'setStatus'", "action: 'resetAccess'", "action: 'resendInvite'", "action: 'revokeInvite'", "action: 'invite'", 'Keep at least one administrator', 'LAST_ADMIN']) {
    assert.ok(team.includes(needle), needle);
  }
  assert.doesNotMatch(team, /client_shared'\s*\]|ROLES = \[[^\]]*client_shared/, 'the role list of the Team tab has no shared role');
  assert.match(src(`${PUBLIC_DIR}/portal/dashboard/access.js`), /This shared login will be switched off on/);
});

// ---- the Team tab script, run against the DOM stub of the tab tests ---------------------------------------------------------
import vm from 'node:vm';
import { allNodes, boot as bootDom, buttonsWithText, click as domClick, fire as domFire, flush as domFlush, html as domHtml, src as pubSrc } from './helpers/tabs-dom-stub.mjs';
const J = (json, status = 200) => ({ status, json });
async function teamPage({ caps, users, history, post }) {
  const calls = [];
  const ctx = bootDom({ files: [], routes: (url, method, body) => {
    calls.push({ url, method, body });
    if (url === '/api/client/me') return J({ capabilities: caps });
    if (url === '/api/client/users' && method === 'GET') return users;
    if (url === '/api/client/users/history') return history || J({ events: [] });
    if (url === '/api/client/users' && method === 'POST') return typeof post === 'function' ? post(body) : post;
    return undefined;
  } });
  const mk = (tag, attrs, cls = '') => { const n = ctx.doc.createElement(tag); Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v)); n.className = cls; return n; };
  const nav = mk('button', { id: 'navTabTeam', 'data-view': 'team' }, 'hidden');
  const view = mk('section', { id: 'view-team' }, 'view');
  ctx.doc.body.appendChild(nav); ctx.doc.body.appendChild(view);
  ctx.sandbox.confirm = () => true;
  vm.runInContext(pubSrc('portal/dashboard/team-tab.js'), ctx.sandbox, { filename: 'team-tab.js' });
  await domFlush();
  return { ...ctx, nav, view, calls };
}
const USERS = (extra = {}) => J({
  client: { id: 7, code: 'HRT', name: 'HRT', status: 'active' },
  members: [
    { customerId: 6, displayName: '<img src=x onerror=alert(1)>', role: 'client_admin', status: 'active', shared: false, lastAdmin: true },
    { customerId: 8, displayName: 'Vera', role: 'client_viewer', status: 'active', shared: false, lastAdmin: false },
    { customerId: 3, displayName: 'Storefront', role: 'client_shared', status: 'active', shared: true, expiresAt: '2027-01-01T00:00:00.000Z', lastAdmin: false },
  ],
  invites: [{ id: 4, kind: 'invite', email: 'n***@example.com', role: 'client_buyer', status: 'pending', expiresAt: '2026-12-01T00:00:00.000Z' }],
  ...extra,
});
test('Team tab: shown only with users.manage; other roles never see it and the script makes no call to the user endpoint', async () => {
  for (const caps of [['catalog.view', 'shortlist.view'], ['catalog.view', 'mockup.view'], []]) {
    const p = await teamPage({ caps, users: USERS() });
    assert.ok(p.nav.hasClass('hidden'), caps.join());
    domClick(p.nav); await domFlush();
    assert.ok(!p.calls.some((c) => c.url.startsWith('/api/client/users')), 'no request for the user list');
  }
  const bad = await bootDom({ files: [], routes: () => ({ network: true }) });
  assert.ok(bad);
  const ok = await teamPage({ caps: [...capsForRole('client_admin')], users: USERS() });
  assert.ok(!ok.nav.hasClass('hidden'));
  assert.ok(!ok.calls.some((c) => c.url === '/api/client/users'), 'loaded lazily, on the first click');
  domClick(ok.nav); await domFlush();
  assert.ok(ok.calls.some((c) => c.url === '/api/client/users' && c.method === 'GET'));
  assert.ok(ok.calls.some((c) => c.url === '/api/client/users/history'));
});
test('Team tab: renders names as text (no markup from the server), the shared login without actions, a role list without client_shared, and keeps the last administrator\'s controls off', async () => {
  const p = await teamPage({ caps: [...capsForRole('client_admin')], users: USERS() });
  domClick(p.nav); await domFlush();
  const out = domHtml(p.view);
  assert.ok(out.includes('&lt;img src=x onerror=alert(1)&gt;'), 'the hostile name is text');
  assert.ok(!/<img/i.test(out));
  assert.ok(allNodes(p.view).every((n) => !Object.keys(n.attrs).some((k) => /^on/i.test(k))), 'no inline handlers');
  const selects = allNodes(p.view).filter((n) => n.tag === 'select' && n.attrs['aria-label']);
  assert.equal(selects.length, 2, 'one role list per editable member; the shared login has none');
  for (const s of selects) assert.deepEqual(s.children.map((o) => o.value), ['client_admin', 'client_buyer', 'client_designer', 'client_viewer']);
  const lastAdminSelect = selects.find((s) => s.attrs['aria-label'].includes('<img'));
  assert.ok(lastAdminSelect.disabled, 'the last administrator\'s role list is greyed out');
  const deactivate = buttonsWithText(p.view, /^Deactivate$/);
  assert.deepEqual(deactivate.map((b) => b.disabled), [true, false], 'the last administrator cannot be deactivated here, the viewer can');
  const all = allNodes(p.view).filter((n) => n.tag === 'tr' && n.textContent.includes('Storefront'))[0];
  assert.equal(allNodes(all).filter((n) => n.tag === 'button').length, 0, 'the shared login row has no buttons for the client');
  assert.ok(out.includes('n***@example.com'));
});
test('Team tab: actions post the right body; a LAST_ADMIN refusal shows a clear message and reloads; the invite form sends role and name', async () => {
  const seen = [];
  const p = await teamPage({ caps: [...capsForRole('client_admin')], users: USERS(), post: (body) => { seen.push(body); return body.action === 'setRole' ? J({ error: 'x', code: 'LAST_ADMIN' }, 409) : J({ ok: true, mailSent: true }); } });
  domClick(p.nav); await domFlush();
  const viewerSelect = allNodes(p.view).filter((n) => n.tag === 'select' && n.attrs['aria-label'] === 'Role of Vera')[0];
  viewerSelect.value = 'client_admin'; domFire(viewerSelect, 'change'); await domFlush();
  assert.deepEqual(seen[0], { action: 'setRole', customerId: 8, role: 'client_admin' });
  assert.ok(domHtml(p.view).includes('Your company needs at least one active administrator.'));
  domClick(buttonsWithText(p.view, /^Deactivate$/).filter((b) => !b.disabled)[0]); await domFlush();
  assert.deepEqual(seen[1], { action: 'setStatus', customerId: 8, status: 'disabled' });
  domClick(buttonsWithText(p.view, /^Reset access$/).filter((b) => !b.disabled)[1] || buttonsWithText(p.view, /^Reset access$/)[1]); await domFlush();
  assert.equal(seen[2].action, 'resetAccess');
  assert.equal(seen[2].customerId, 8);
  domClick(buttonsWithText(p.view, /^Resend$/)[0]); await domFlush();
  assert.deepEqual(seen[3], { action: 'resendInvite', inviteId: 4 });
  domClick(buttonsWithText(p.view, /^Revoke$/)[0]); await domFlush();
  assert.deepEqual(seen[4], { action: 'revokeInvite', inviteId: 4 });
  const form = allNodes(p.view).filter((n) => n.tag === 'form')[0];
  const field = (id) => allNodes(form).filter((n) => n.attrs.id === id)[0];
  field('teamEmail').value = ' New@Example.com '; field('teamName').value = 'New Name'; field('teamRole').value = 'client_designer';
  domFire(form, 'submit'); await domFlush();
  assert.deepEqual(seen[5], { action: 'invite', email: 'New@Example.com', displayName: 'New Name', role: 'client_designer' });
  assert.ok(!domHtml(p.view).includes('accept-invite'), 'no link anywhere on the page');
  // a 401 sends the person to sign in again
  const p2 = await teamPage({ caps: [...capsForRole('client_admin')], users: USERS(), post: J({ error: 'x' }, 401) });
  domClick(p2.nav); await domFlush();
  domClick(buttonsWithText(p2.view, /^Resend$/)[0]); await domFlush();
  assert.deepEqual(p2.replaced, ['/portal/login/']);
});

// ---- the Cyndi admin page, run against the same DOM stub ---------------------------------------------------------------------
async function adminPage(overview, { post } = {}) {
  const page = pubSrc('admin/client-users.html');
  const script = page.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/)[1];
  const calls = [];
  const ctx = bootDom({ files: [], page: 'admin', routes: (url, method, body) => {
    calls.push({ url, method, body });
    if (method === 'POST') return typeof post === 'function' ? post(body) : (post || J({ ok: true }));
    if (url.includes('history=1')) return J({ events: [{ id: 1, at: '2026-01-01T00:00:00.000Z', action: 'role.change', actor: 'Cyndi: ops-a', subject: '<b>Vera</b>', before: { role: 'client_viewer', status: 'active' }, after: { role: 'client_designer', status: 'active' } }] });
    return J(overview);
  } });
  for (const [, tag, id] of page.matchAll(/<(\w+)[^>]*\sid="([\w-]+)"/g)) {
    if (['script', 'html', 'body'].includes(tag)) continue;
    const n = ctx.doc.createElement(tag); n.attrs.id = id;
    if (/class="[^"]*hidden/.test(page.match(new RegExp(`<${tag}[^>]*id="${id}"[^>]*>`))[0])) n.className = 'hidden';
    ctx.doc.body.appendChild(n);
  }
  const prompts = [];
  Object.assign(ctx.sandbox, { confirm: () => true, prompt: (...a) => { prompts.push(a); return '2027-06-30'; },
    AdminAuth: { require: (o) => o.onReady(), requireLogin() { ctx.sandbox.signedOut = true; } } });
  vm.runInContext(script, ctx.sandbox, { filename: 'client-users.html' });
  await domFlush();
  return { ...ctx, calls, prompts, $: (id) => ctx.doc.body.querySelector(`#${id}`) };
}
const OVERVIEW = {
  clients: [{ id: 7, code: 'HRT', name: 'HRT Co', status: 'active' }, { id: 8, code: 'OTH', name: 'Other', status: 'active' }],
  capabilityCatalog: [...CAPABILITIES], roles: [...ASSIGNABLE_ROLES],
  members: [
    { customerId: 6, clientId: 7, displayName: 'Fei <b>x</b>', email: 'fei@example.com', role: 'client_admin', status: 'active', shared: false, expiresAt: null, state: 'active', lastAdmin: true, capabilities: [...capsForRole('client_admin')] },
    { customerId: 8, clientId: 7, displayName: 'Vera', email: 'vera@example.com', role: 'client_viewer', status: 'active', shared: false, expiresAt: null, state: 'active', lastAdmin: false, capabilities: [...capsForRole('client_viewer')] },
    { customerId: 3, clientId: 7, displayName: 'Storefront', email: 's@clients.example.invalid', role: 'client_shared', status: 'active', shared: true, expiresAt: '2027-01-01T00:00:00.000Z', state: 'active', lastAdmin: false, capabilities: [...capsForRole('client_shared')] },
    { customerId: 10, clientId: 8, displayName: 'Other admin', email: 'o@example.com', role: 'client_admin', status: 'active', shared: false, state: 'active', lastAdmin: true, capabilities: [] },
  ],
  invites: [{ id: 4, clientId: 7, kind: 'invite', email: 'new@example.com', role: 'client_buyer', status: 'pending', expiresAt: '2026-12-01T00:00:00.000Z', sendCount: 2 }],
  shared: [{ clientId: 7, activeAdmins: 1, lastSharedLoginAt: null }],
};
test('admin Client users page: lists the selected company only, shows what each role cannot do, greys out the last administrator, offers the shared-account controls, renders every server value as text', async () => {
  const p = await adminPage(OVERVIEW);
  const out = domHtml(p.$('members'));
  assert.ok(out.includes('Fei &lt;b&gt;x&lt;/b&gt;') && !/<b>x/.test(out), 'hostile name is text');
  assert.ok(!out.includes('Other admin'), 'only the selected company');
  const sel = allNodes(p.$('members')).filter((n) => n.tag === 'select');
  assert.equal(sel.length, 2, 'the shared row has no role list');
  assert.ok(sel[0].disabled && !sel[1].disabled, 'the last administrator cannot be re-assigned');
  const lastAdminButtons = allNodes(p.$('members')).filter((n) => n.tag === 'tr' && n.textContent.includes('Fei'))[0];
  assert.ok(buttonsWithText(lastAdminButtons, /^Deactivate$/)[0].disabled);
  assert.deepEqual(buttonsWithText(p.$('members'), /Change expiry|Shut down/).map((b) => b.textContent), ['Change expiry', 'Shut down']);
  assert.ok(domHtml(p.$('sharedChecks')).includes('At least 2 active administrators (1 now)'));
  assert.ok(domHtml(p.$('invites')).includes('new@example.com'));
  assert.ok(domHtml(p.$('history')).includes('&lt;b&gt;Vera&lt;/b&gt;'));
  // effective capabilities: viewer
  domClick(buttonsWithText(p.$('members'), /What can they do\?/)[1]); await domFlush();
  const caps = p.$('dCaps').children.map((n) => n.textContent);
  assert.equal(caps.length, 19);
  assert.deepEqual(caps.filter((c) => c.startsWith('✔')), ['✔ catalog.view', '✔ shortlist.view']);
  assert.ok(caps.includes('✘ price.view'));
  assert.ok(!p.$('drawer').hasClass('hidden'));
  // client switch
  const clientSel = p.$('clientSel'); clientSel.value = '8'; domFire(clientSel, 'change'); await domFlush();
  assert.ok(domHtml(p.$('members')).includes('Other admin') && !domHtml(p.$('members')).includes('Vera'));
  assert.ok(p.calls.some((c) => c.url.includes('clientId=8')));
});
test('admin Client users page: the actions send the right bodies (invite, role, deactivate, reset, resend, revoke, change expiry, shut down with confirm) and an error is shown, not swallowed', async () => {
  const seen = [];
  const p = await adminPage(OVERVIEW, { post: (b) => { seen.push(b); return b.action === 'setRole' ? J({ error: 'x', code: 'LAST_ADMIN' }, 409) : J({ ok: true, mailSent: true }); } });
  const body = p.$('members');
  const vera = allNodes(body).filter((n) => n.tag === 'tr' && n.textContent.includes('Vera'))[0];
  const roleSel = allNodes(vera).filter((n) => n.tag === 'select')[0];
  roleSel.value = 'client_designer'; domFire(roleSel, 'change'); await domFlush();
  assert.deepEqual(seen.shift(), { action: 'setRole', customerId: 8, role: 'client_designer' });
  assert.ok(domHtml(p.$('msg')).includes('At least one administrator must remain.'));
  domClick(buttonsWithText(vera, /^Deactivate$/)[0]); await domFlush();
  assert.deepEqual(seen.shift(), { action: 'setStatus', customerId: 8, status: 'disabled' });
  domClick(buttonsWithText(vera, /^Reset access$/)[0]); await domFlush();
  assert.deepEqual(seen.shift(), { action: 'resetAccess', customerId: 8 });
  domClick(buttonsWithText(p.$('invites'), /^Resend$/)[0]); await domFlush();
  assert.deepEqual(seen.shift(), { action: 'resendInvite', inviteId: 4 });
  domClick(buttonsWithText(p.$('invites'), /^Revoke$/)[0]); await domFlush();
  assert.deepEqual(seen.shift(), { action: 'revokeInvite', inviteId: 4 });
  domClick(buttonsWithText(p.$('members'), /^Change expiry$/)[0]); await domFlush();
  assert.equal(seen[0].action, 'extendShared'); assert.equal(seen[0].customerId, 3); assert.match(seen[0].expiresAt, /^2027-06-30T23:59:59/); seen.shift();
  domClick(buttonsWithText(p.$('members'), /^Shut down$/)[0]); await domFlush();
  assert.deepEqual(seen.shift(), { action: 'closeShared', customerId: 3, confirm: true });
  p.$('iEmail').value = ' New.Person@Example.com '; p.$('iName').value = 'N'; p.$('iRole').value = 'client_buyer';
  domFire(p.$('inviteForm'), 'submit'); await domFlush();
  assert.deepEqual(seen.shift(), { action: 'invite', clientId: 7, email: 'New.Person@Example.com', displayName: 'N', role: 'client_buyer' });
  assert.equal(p.$('iEmail').value, '', 'the form is cleared after sending');
  assert.ok(domHtml(p.$('msg')).includes('Invitation sent'));
  assert.deepEqual([...p.$('iRole').children.map((o) => o.attrs.value)], [...ASSIGNABLE_ROLES], 'no client_shared in the invite list');
});

// ---- the invitation page, run against the same DOM stub ------------------------------------------------------------------------
async function acceptPage(search, routes) {
  const page = pubSrc('portal/accept-invite/index.html');
  const script = page.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/)[1];
  const calls = []; const replaced = [];
  const ctx = bootDom({ files: [], search, routes: (url, method, body) => { calls.push({ url, method, body }); return routes(url, method, body); } });
  for (const [, tag, id] of page.matchAll(/<(\w+)[^>]*\sid="([\w-]+)"/g)) {
    const n = ctx.doc.createElement(tag); n.attrs.id = id; ctx.doc.body.appendChild(n);
  }
  const hidden = (id) => { const n = ctx.doc.body.querySelector(`#${id}`); n.className = 'hidden'; return n; };
  ['invalid', 'unavailable', 'formWrap'].forEach(hidden);
  const history = { calls: [], replaceState(...a) { this.calls.push(a); } };
  Object.assign(ctx.sandbox, { history, location: { search, pathname: '/portal/accept-invite/', replace: (u) => replaced.push(u) } });
  vm.runInContext(script, ctx.sandbox, { filename: 'accept-invite' });
  await domFlush();
  const $ = (id) => ctx.doc.body.querySelector(`#${id}`);
  return { ...ctx, calls, replaced, history, $ };
}
test('invitation page: the token leaves the address bar at once; a malformed link makes no request; a dead link and a network fault each have their own message; no value from the server is written as markup', async () => {
  const good = 'a'.repeat(64);
  let p = await acceptPage('?t=nonsense', () => { throw new Error('no request expected'); });
  assert.deepEqual(p.history.calls[0], [null, '', '/portal/accept-invite/']);
  assert.equal(p.calls.length, 0);
  assert.ok(!p.$('invalid').hasClass('hidden') && p.$('formWrap').hasClass('hidden'));
  p = await acceptPage(`?t=${good}`, () => J({ valid: false, code: 'INVITE_INVALID' }, 410));
  assert.ok(!p.$('invalid').hasClass('hidden'));
  p = await acceptPage(`?t=${good}`, () => ({ network: true }));
  assert.ok(!p.$('unavailable').hasClass('hidden'));
  p = await acceptPage(`?t=${good}`, (url, method) => (method === 'GET' ? J({ valid: true, kind: 'invite', company: '<i>HRT</i>', email: 'f***@example.com' }) : J({ ok: true, redirect: '/portal/dashboard/' })));
  assert.equal(p.calls[0].url, `/api/public/invite?t=${good}`);
  assert.ok(!p.$('formWrap').hasClass('hidden'));
  assert.ok(domHtml(p.$('who')).includes('&lt;i&gt;HRT&lt;/i&gt;'), 'company name is text');
  // weak password: no request
  p.$('p1').value = 'weak'; p.$('p2').value = 'weak'; domFire(p.$('f'), 'submit'); await domFlush();
  assert.equal(p.calls.filter((c) => c.method === 'POST').length, 0);
  p.$('name').value = 'Fei'; p.$('p1').value = 'Passw0rd-ok'; p.$('p2').value = 'Passw0rd-ok'; domFire(p.$('f'), 'submit'); await domFlush();
  const post = p.calls.find((c) => c.method === 'POST');
  assert.deepEqual(post.body, { token: good, password: 'Passw0rd-ok', displayName: 'Fei' });
  assert.deepEqual(p.replaced, ['/portal/dashboard/']);
  // a used link on submit: the invalid message, form gone
  p = await acceptPage(`?t=${good}`, (url, method) => (method === 'GET' ? J({ valid: true, kind: 'reset', company: 'HRT', email: 'f***@example.com' }) : J({ code: 'INVITE_INVALID' }, 410)));
  assert.ok(p.$('nameField').hasClass('hidden'), 'a reset has no name field');
  p.$('p1').value = 'Passw0rd-ok'; p.$('p2').value = 'Passw0rd-ok'; domFire(p.$('f'), 'submit'); await domFlush();
  assert.deepEqual(p.calls.find((c) => c.method === 'POST').body, { token: good, password: 'Passw0rd-ok' });
  assert.ok(!p.$('invalid').hasClass('hidden') && p.$('formWrap').hasClass('hidden'));
  assert.deepEqual(p.replaced, []);
});

// ---- more T5: the back-stop trigger's refusal and switching a whole company off through the clients page ----------------------
test('T5: if the 0020b trigger refuses a change that got past the SQL condition, the answer is the same 409 LAST_ADMIN and nothing (no audit row, no session revocation) is left behind', async () => {
  const w = await p3World({ withD: true });
  w.sqlite.exec("UPDATE client_users SET role = 'client_admin' WHERE customer_id = 7");
  // a stand-in for "the code check and the trigger disagree": an extra trigger that raises the 0020b error
  w.sqlite.exec("CREATE TRIGGER t_backstop BEFORE UPDATE OF role, status ON client_users WHEN OLD.customer_id = 7 BEGIN SELECT RAISE(ABORT, 'LAST_CLIENT_ADMIN'); END");
  for (const body of [{ action: 'setRole', customerId: 7, role: 'client_viewer' }, { action: 'setStatus', customerId: 7, status: 'disabled' }]) {
    const res = await adminPost(w, body);
    assert.deepEqual([res.status, (await res.json()).code], [409, 'LAST_ADMIN'], JSON.stringify(body));
  }
  assert.deepEqual({ ...w.sqlite.prepare('SELECT role, status FROM client_users WHERE customer_id = 7').get() }, { role: 'client_admin', status: 'active' });
  assert.equal(count(w.sqlite, 'audit_log'), 0);
  assert.equal(w.sqlite.prepare('SELECT sessions_valid_after FROM customers WHERE id = 7').get().sessions_valid_after, null);
});
test('T5: switching a company off on the clients page (clients.status = disabled): every user of it is refused on the next request (403), the other company is untouched, and the page records it', async () => {
  const w = await p3World();
  const res = await callOf(adminCustomersPost, w.env)('/api/admin/customers', { cookie: w.cookies.admin_cyndi, method: 'POST', body: { action: 'updateClient', id: 7, status: 'disabled' } });
  assert.equal(res.status, 200);
  for (const who of ['admin', 'designer', 'viewer', 'buyer', 'shared']) {
    const r = await callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies[who] });
    assert.deepEqual([r.status, (await r.json()).code], [403, 'MEMBER_DISABLED'], who);
    assert.equal((await clientGet(w, who)).status, 403, `${who} cannot even list users`);
  }
  assert.equal((await callOf(meGet, w.env)('/api/client/me', { cookie: w.cookies.adminB })).status, 200);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'client.update' AND client_id = 7"), 1);
  // and an accepted invitation of that company is dead too (same answer as any dead link)
  w.sqlite.exec("INSERT INTO client_user_invites (client_id, kind, email_norm, role, token_hash, status, expires_at, created_by_kind, created_by_id, created_at) VALUES (7, 'invite', 'x@example.com', 'client_viewer', '" + await sha('t'.repeat(64)) + "', 'pending', '2999-01-01T00:00:00.000Z', 'cyndi_admin', 'x', 't')");
  assert.equal((await acceptPost(w, { token: 't'.repeat(64), password: PW })).status, 410);
});
