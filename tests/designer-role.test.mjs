// The design team (client role client_designer) approves mockups and sees nothing else: no Catalog, Showcase, Shortlist, project pages,
// orders, stock, team, and no price anywhere in what it receives.
// Server first: capability table, the four decision routes per role, a sweep over every client-facing handler with a designer cookie
// (deny by default, new routes fail the sweep until classified), a recursive price-key scan of every answer, the masked project phase.
// Then the Portal pages: nav gating, one-screen routing, read-only wording for a role that cannot approve, the Team tab warning.
// Run: SHOWCASE_DIR=/path/to/showcase-repo ~/.nvm/versions/node/v24.15.0/bin/node --test tests/designer-role.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import vm from 'node:vm';
import { CAPABILITIES, ROLES, ROLE_CAPS, capsForRole } from '../functions/_lib/capabilities.js';
import { PRICE_KEY_RE } from '../functions/_lib/client-scope.js';
import { adminOverview, listClientUsers } from '../functions/_lib/client-users.js';
import * as cApprove from '../functions/api/client/mockups/[id]/approve.js';
import * as cPick from '../functions/api/client/mockups/[id]/pick.js';
import * as cReturn from '../functions/api/client/mockups/[id]/return.js';
import * as cUnapprove from '../functions/api/client/mockups/[id]/unapprove.js';
import * as cComments from '../functions/api/client/mockups/[id]/comments.js';
import * as cList from '../functions/api/client/mockups.js';
import { mockupIds, count } from './helpers/mockup-fixture.mjs';
import { formOf, httpWorld, jsonOf } from './helpers/mockup-http-fixture.mjs';
import { png } from './helpers/mockup-fixture.mjs';
import { buttonsWithText, flush } from './helpers/tabs-dom-stub.mjs';

const ROOT = new URL('../', import.meta.url);
const keysOf = (v, acc = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, acc));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { acc.add(k); keysOf(x, acc); }
  return acc;
};
const priceKeys = (v) => [...keysOf(v)].filter((k) => PRICE_KEY_RE.test(k));
const DESIGN_CAPS = ['asset.upload', 'mockup.approve', 'mockup.comment', 'mockup.view'];

// ---------------------------------------------------------------------------------------------------------------------------------
// Capability table
// ---------------------------------------------------------------------------------------------------------------------------------
test('role table: the design team holds exactly mockup.view, mockup.comment, mockup.approve and asset.upload; only it and the client admin can approve', () => {
  assert.deepEqual([...ROLE_CAPS.client_designer].sort(), DESIGN_CAPS);
  assert.deepEqual(ROLES.filter((r) => capsForRole(r).has('mockup.approve')).sort(), ['client_admin', 'client_designer']);
  for (const r of ['client_buyer', 'client_viewer', 'client_shared']) assert.equal(capsForRole(r).has('mockup.approve'), false, r);
  // nothing outside the four, in particular no Catalog, Showcase, Shortlist, price, stock, order or team capability
  for (const cap of CAPABILITIES.filter((c) => !DESIGN_CAPS.includes(c))) assert.equal(capsForRole('client_designer').has(cap), false, cap);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The four decision routes, per role
// ---------------------------------------------------------------------------------------------------------------------------------
async function world() {
  const w = await httpWorld();
  const store = w.bucket.store;
  w.bucket.get = async (key) => { const e = store.get(key); return e ? { body: new Response(e.bytes).body, size: e.bytes.byteLength, writeHttpMetadata() {} } : null; };
  return w;
}
// Cyndi uploads one design and submits it (a single option); returns what a client needs to decide.
async function submitted(w, id, n = 1) {
  const aFiles = await import('../functions/api/admin/mockups/[id]/files.js');
  const aSubmit = await import('../functions/api/admin/mockups/[id]/submit.js');
  const up = await w.call(aFiles.onRequestPost, `/api/admin/mockups/${id}/files`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) }, form: formOf(png(n)) });
  assert.equal(up.status, 201, JSON.stringify(await jsonOf(up)));
  const sub = await w.call(aSubmit.onRequestPost, `/api/admin/mockups/${id}/submit`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) } });
  assert.equal(sub.status, 200, JSON.stringify(await jsonOf(sub)));
  const { mockup } = await jsonOf(sub);
  return { round: mockup.round, contentHash: mockup.contentHash };
}
const decide = (w, mod, name, id, who, body) => w.call(mod.onRequestPost, `/api/client/mockups/${id}/${name}`, {
  cookie: w.cookies[who], method: 'POST', params: { id: String(id) }, body });
const dbState = (w) => JSON.stringify({
  m: w.sqlite.prepare('SELECT id, status, picked_option_id, round FROM mockups ORDER BY id').all(),
  a: w.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'mockup.%'").get().n,
});

test('the design team picks, approves, requests changes and undoes an approval; the client admin may too (owner decision); a buyer, viewer and the shared login get 403 and nothing is written', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const s1 = await submitted(w, ids.p1, 1);
  const s3 = await submitted(w, ids.p3, 2);
  const optionId = (await jsonOf(await w.call(cList.onRequestGet, '/api/client/mockups', { cookie: w.cookies.designer })))
    .groups[0].mockups.find((m) => m.id === ids.p1).options[0].id;

  // refusals first: every non-approving role, every route, with a valid body
  const before = dbState(w);
  for (const who of ['buyer', 'viewer', 'shared']) {
    for (const [mod, name, body] of [
      [cPick, 'pick', { round: s1.round, contentHash: s1.contentHash, optionId }],
      [cApprove, 'approve', { round: s1.round, contentHash: s1.contentHash }],
      [cReturn, 'return', { round: s1.round, reason: 'no' }],
      [cUnapprove, 'unapprove', { round: s1.round }],
    ]) {
      const res = await decide(w, mod, name, ids.p1, who, body);
      assert.equal(res.status, 403, `${who} ${name}`);
      const out = await jsonOf(res);
      assert.equal(out.code, 'NO_CAPABILITY', `${who} ${name}`);
      assert.match(out.error, /permission/i);
    }
  }
  assert.equal(dbState(w), before, 'nothing was written by the refusals');

  // the design team
  const pick = await decide(w, cPick, 'pick', ids.p1, 'designer', { round: s1.round, contentHash: s1.contentHash, optionId });
  assert.equal(pick.status, 200, JSON.stringify(await jsonOf(pick)));
  const approve = await decide(w, cApprove, 'approve', ids.p1, 'designer', { round: s1.round, contentHash: s1.contentHash, optionId });
  assert.equal(approve.status, 200, JSON.stringify(await jsonOf(approve)));
  assert.equal((await jsonOf(approve)).mockup.status, 'approved');
  const undo = await decide(w, cUnapprove, 'unapprove', ids.p1, 'designer', { round: s1.round });
  assert.equal(undo.status, 200, JSON.stringify(await jsonOf(undo)));
  assert.equal((await jsonOf(undo)).mockup.status, 'submitted');
  const back = await decide(w, cReturn, 'return', ids.p3, 'designer', { round: s3.round, reason: 'Please make the logo larger' });
  assert.equal(back.status, 200, JSON.stringify(await jsonOf(back)));
  assert.equal((await jsonOf(back)).mockup.status, 'returned');

  // the audit rows keep ids only: the designer's customer id as actor, no name, no e-mail
  const audit = w.sqlite.prepare("SELECT actor_kind, actor_id, before_json, after_json FROM audit_log WHERE action LIKE 'mockup.%' AND actor_kind = 'client_user'").all();
  assert.ok(audit.length >= 4);
  assert.ok(audit.every((r) => r.actor_id === '7'), 'the actor is the designer customer id');
  assert.doesNotMatch(JSON.stringify(audit), /designer-a|@|Please make the logo larger/);

  // the client admin keeps the right (Rev 2): the same routes work for it
  const adminApprove = await decide(w, cApprove, 'approve', ids.p1, 'admin', { round: s1.round, contentHash: s1.contentHash, optionId });
  assert.equal(adminApprove.status, 200, JSON.stringify(await jsonOf(adminApprove)));
  // another company's designer-less admin cannot touch this client's mockup
  assert.equal((await decide(w, cApprove, 'approve', ids.p3, 'adminB', { round: s3.round, contentHash: s3.contentHash })).status, 404);
});

test('a designer of one company cannot decide on a mockup of another company (404 on every decision route); no session is 401', async () => {
  const w = await world();
  const id = mockupIds(w).p1;
  const s = await submitted(w, id);
  const before = dbState(w);
  // adminB acts as the other company's approver (it holds mockup.approve): the mockup of client A does not exist for it
  for (const [mod, name, body] of [[cPick, 'pick', { round: s.round, optionId: 1 }], [cApprove, 'approve', { round: s.round, contentHash: s.contentHash }], [cReturn, 'return', { round: s.round, reason: 'x' }], [cUnapprove, 'unapprove', { round: s.round }]]) {
    assert.equal((await decide(w, mod, name, id, 'adminB', body)).status, 404, name);
    const anon = await w.call(mod.onRequestPost, `/api/client/mockups/${id}/${name}`, { method: 'POST', params: { id: String(id) }, body });
    assert.equal(anon.status, 401, `${name} without a session`);
  }
  assert.equal(dbState(w), before);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Sweep: every client-facing handler, designer cookie, deny by default
// ---------------------------------------------------------------------------------------------------------------------------------
const walk = (dir) => readdirSync(new URL(dir, ROOT), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}${e.name}/`) : e.name.endsWith('.js') ? [`${dir}${e.name}`] : []));
// Files that are public by design (sign-in, sign-up, password reset, the public shop, invitations, redemption pages) or admin-only are
// not client routes; every other file under these folders must answer a designer with 403 unless it is listed below.
const SCOPE = [...walk('functions/api/client/'), ...walk('functions/api/portal/'), 'functions/api/showcase/media.js', 'functions/api/showcase/orders.js',
  'functions/api/showcase.js', 'functions/api/orders/mine.js', 'functions/api/orders/shipment-photo.js'];
const PUBLIC_FILES = new Set(['functions/api/portal/register/complete.js', 'functions/api/portal/register/request.js', 'functions/api/portal/register/verify.js', 'functions/api/portal/mockup-upload.js']);
// METHOD file -> statuses the designer may get (and why). Everything else must be 403.
const DESIGNER_ALLOWED = {
  'GET functions/api/client/me.js': [200],
  'POST functions/api/client/projects.js': [410], // retired for every caller: no data, no capability needed
  'GET functions/api/client/mockups.js': [200],
  'GET functions/api/client/mockup-files/[id].js': [200, 404],
  'POST functions/api/client/mockups/[id]/comments.js': [400, 404, 409, 200],
  'POST functions/api/client/mockups/[id]/approve.js': [400, 404, 409, 200],
  'POST functions/api/client/mockups/[id]/pick.js': [400, 404, 409, 200],
  'POST functions/api/client/mockups/[id]/return.js': [400, 404, 409, 200],
  'POST functions/api/client/mockups/[id]/unapprove.js': [400, 404, 409, 200],
  'GET functions/api/client/projects/[projectNo]/assets.js': [200],
  'POST functions/api/client/projects/[projectNo]/assets.js': [415, 400],
  'GET functions/api/portal/dashboard.js': [200],
  'GET functions/api/orders/mine.js': [200],
  'GET functions/api/orders/shipment-photo.js': [400, 404], // answers like "not found": no order of the company is readable without order.view
};
test('sweep: with a designer cookie every client-facing handler answers 403 (NO_CAPABILITY) except the mockup routes, assets, the empty dashboard, me and the own-orders list; no answer carries a price key', async () => {
  const w = await world();
  const seen = [];
  const answers = [];
  for (const file of SCOPE) {
    if (PUBLIC_FILES.has(file)) continue;
    const mod = await import(new URL(file, ROOT));
    const params = { id: '1', projectNo: w.projectNo, key: 'x' };
    for (const [exportName, fn] of Object.entries(mod).filter(([k]) => /^onRequest(Get|Post|Put|Patch|Delete)$/.test(k))) {
      const method = exportName.slice('onRequest'.length).toUpperCase();
      const label = `${method} ${file}`;
      seen.push(label);
      if (file === 'functions/api/portal/dashboard.js' && method === 'POST') continue; // swept per action below
      const query = file.endsWith('shipment-photo.js') ? '?orderNo=ORD-26-001-01&id=1' : file.endsWith('mockups.js') ? '' : '';
      const res = await w.call(fn, `/api/x${query}`, { cookie: w.cookies.designer, method, params, ...(method === 'GET' ? {} : { body: { action: 'createPortal', type: 'M2', name: 'x' } }) });
      const allowed = DESIGNER_ALLOWED[label];
      if (allowed) assert.ok(allowed.includes(res.status), `${label} gave ${res.status}`);
      else {
        assert.equal(res.status, 403, `${label} must be 403 for the design team, got ${res.status}`);
        assert.equal((await jsonOf(res))?.code, 'NO_CAPABILITY', label);
      }
      const body = await jsonOf(res);
      if (body) answers.push([label, body]);
    }
  }
  // every allow-list entry names a handler that exists (a renamed route cannot silently keep an exemption)
  for (const label of Object.keys(DESIGNER_ALLOWED)) assert.ok(seen.includes(label), `${label} is in the allow list but not in the sweep`);
  for (const [label, body] of answers) assert.deepEqual(priceKeys(body), [], `${label}: no price key in the answer`);
  // dashboard POST: every action is refused for a role with no capability for it
  const dash = await import('../functions/api/portal/dashboard.js');
  for (const action of ['addShortlist', 'removeShortlist', 'confirmShortlist', 'confirmOrder', 'completeProject', 'acceptPrice', 'questionPrice', 'createProject', 'uploadMockup', 'confirmMockup', 'returnMockup', 'removeMockup', 'nonsense']) {
    const res = await w.call(dash.onRequestPost, '/api/portal/dashboard', { cookie: w.cookies.designer, method: 'POST', body: { action, projectNo: w.projectNo } });
    assert.ok([403, 410, 400].includes(res.status), `dashboard ${action}: ${res.status}`);
    assert.notEqual(res.status, 200, action);
  }
  assert.equal(count(w.sqlite, 'orders'), 0);
});

test('a new route under the client folders fails the sweep until it is classified: every handler file is either in the scope, public by design, or admin-only', () => {
  const known = new Set([...SCOPE, ...PUBLIC_FILES]);
  const sweepable = walk('functions/api/client/').concat(walk('functions/api/portal/'));
  for (const f of sweepable) assert.ok(known.has(f), `${f} is not classified in the designer sweep`);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// What the designer receives
// ---------------------------------------------------------------------------------------------------------------------------------
test('payloads: the design team gets no price, no project list, no catalogue and no order data; /api/client/me names only the four capabilities', async () => {
  const w = await world();
  const ids = mockupIds(w);
  await submitted(w, ids.p1);
  const get = async (file, path, who = 'designer', params = {}) => w.call((await import(new URL(file, ROOT))).onRequestGet, path, { cookie: w.cookies[who], params });
  const me = await jsonOf(await get('functions/api/client/me.js', '/api/client/me'));
  assert.deepEqual([...me.capabilities].sort(), DESIGN_CAPS);
  const dash = await jsonOf(await get('functions/api/portal/dashboard.js', '/api/portal/dashboard'));
  for (const k of ['projects', 'showcase', 'showcases', 'portals']) assert.deepEqual(dash[k], [], k);
  assert.equal('orders' in dash, false);
  const list = await jsonOf(await w.call(cList.onRequestGet, '/api/client/mockups', { cookie: w.cookies.designer }));
  assert.ok(list.groups.length >= 1);
  assert.deepEqual(priceKeys(list), []);
  assert.deepEqual(priceKeys(dash), []);
  assert.deepEqual(priceKeys(me), []);
  assert.deepEqual(list.counts, { toReview: 1 }, 'the design team sees how many designs wait for it');
  assert.deepEqual(Object.keys(list.groups[0].progress).sort(), ['approved', 'designs', 'picked', 'ready'], 'a count of designs, not a key that reads like a total');
  // the same company's other roles are unchanged: a viewer still has no mockups at all
  assert.equal((await w.call(cList.onRequestGet, '/api/client/mockups', { cookie: w.cookies.viewer })).status, 403);
});

test('payloads: once an order exists the design team is not told (project phase blanked, lock text neutral); the client admin still gets the phase', async () => {
  const w = await world();
  const ids = mockupIds(w);
  await submitted(w, ids.p1);
  w.sqlite.prepare('UPDATE client_projects SET phase = ? WHERE project_no = ?').run('ORDER_CONFIRMED', w.projectNo);
  const mine = await jsonOf(await w.call(cList.onRequestGet, '/api/client/mockups', { cookie: w.cookies.designer }));
  assert.equal(mine.groups[0].project.phase, '', 'later phases are blanked');
  const admin = await jsonOf(await w.call(cList.onRequestGet, '/api/client/mockups', { cookie: w.cookies.admin }));
  assert.equal(admin.groups[0].project.phase, 'ORDER_CONFIRMED');
  w.sqlite.prepare('UPDATE client_projects SET phase = ? WHERE project_no = ?').run('MOCKUP_APPROVED', w.projectNo);
  assert.equal((await jsonOf(await w.call(cList.onRequestGet, '/api/client/mockups', { cookie: w.cookies.designer }))).groups[0].project.phase, 'MOCKUP_APPROVED', 'the two phases of the Mockups screen are kept');
});

test('orders: a company member without price.view gets no amount in the own-orders list or the order lookup; a shop customer without a membership is unchanged', async () => {
  const w = await world();
  const mine = await import('../functions/api/orders/mine.js');
  const lookup = await import('../functions/api/orders.js');
  w.sqlite.prepare(`INSERT INTO orders (order_no, customer_name, customer_email, items_json, item_count, total, status, created_at, customer_id)
    VALUES ('SW-20260101-ABC123', 'Designer A', 'designer-a@example.test', '[{"name":"Mug","price":5,"qty":2}]', 2, 10, 'pending', '2026-01-01', 7)`).run();
  for (const who of ['designer', 'viewer']) {
    const list = await jsonOf(await w.call(mine.onRequestGet, '/api/orders/mine', { cookie: w.cookies[who] }));
    if (who === 'designer') assert.equal(list.orders.length, 1);
    for (const o of list.orders) { assert.equal('total' in o, false, `${who}: no total`); assert.equal('currency' in o, false); }
    assert.deepEqual(priceKeys(list), [], who);
  }
  const one = await jsonOf(await w.call(lookup.onRequestGet, '/api/orders?orderNo=SW-20260101-ABC123', { cookie: w.cookies.designer }));
  assert.equal(one.orderNo, 'SW-20260101-ABC123');
  assert.deepEqual(priceKeys(one), [], 'no price key for the design team');
  const anonymous = await jsonOf(await w.call(lookup.onRequestGet, '/api/orders?orderNo=SW-20260101-ABC123', {}));
  assert.equal(anonymous.total, 10, 'public order tracking is unchanged');
  const buyer = await jsonOf(await w.call(mine.onRequestGet, '/api/orders/mine', { cookie: w.cookies.buyer }));
  assert.ok(buyer.orders.every((o) => 'total' in o), 'a buyer (price.view) still sees amounts');
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Users page: the "no designer" warning
// ---------------------------------------------------------------------------------------------------------------------------------
test('no-designer warning: adminOverview and the Team list flag a company without an active, unexpired designer; the flag clears when one is added and returns when disabled or expired', async () => {
  const w = await world();
  const flagged = async () => (await adminOverview(w.db)).noDesigner;
  const memberOf = async () => (await listClientUsers(w.db, 7, { full: true })).noDesigner;
  assert.equal((await flagged()).includes(7), false, 'client 7 has an active designer (designer-a)');
  assert.equal(await memberOf(), false);
  w.sqlite.prepare("UPDATE client_users SET status = 'disabled' WHERE customer_id = 7").run();
  assert.equal((await flagged()).includes(7), true, 'disabled designer: warning');
  assert.equal(await memberOf(), true);
  w.sqlite.prepare("UPDATE client_users SET status = 'active', expires_at = '2000-01-01T00:00:00.000Z' WHERE customer_id = 7").run();
  assert.equal((await flagged()).includes(7), true, 'expired designer: warning');
  w.sqlite.prepare("UPDATE client_users SET expires_at = NULL WHERE customer_id = 7").run();
  assert.equal((await flagged()).includes(7), false, 'back to normal');
  w.sqlite.prepare("UPDATE client_users SET role = 'client_viewer' WHERE customer_id = 7").run();
  assert.equal((await flagged()).includes(7), true, 'role changed away from designer: warning');
  assert.deepEqual((await adminOverview(w.db, 8)).noDesigner.filter((c) => c !== 8), [], 'one-company overview judges only that company');
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Portal pages
// ---------------------------------------------------------------------------------------------------------------------------------
const PUBLIC = new URL('../product-showcase/public/', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, PUBLIC), 'utf8');

test('nav gating: the design team sees only Mockups (no Catalog link, no Projects, Requisitions, Inventory or Team); the client admin sees no Mockups item', async () => {
  const page = read('portal/dashboard/index.html');
  const access = read('portal/dashboard/access.js');
  const nav = /<nav class="nav-pending" aria-label="Portal">([\s\S]*?)<\/nav>/.exec(page)[1];
  const items = [...nav.matchAll(/<(a|button)([^>]*)>([^<]+)<\/(?:a|button)>/g)].map((m) => ({ tag: m[1], attrs: m[2], label: m[3] }));
  assert.deepEqual(items.map((i) => i.label), ['Catalog', 'Projects', 'Mockups', 'Requisitions', 'Inventory', 'Team']);
  const run = async (caps) => {
    const el = (cls = []) => { const c = new Set(cls); return { cls: c, attrs: {}, clicked: 0, disabled: false, classList: { add: (x) => c.add(x), remove: (x) => c.delete(x), contains: (x) => c.has(x) }, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; }, click() { this.clicked += 1; } }; };
    const btn = { projects: el(['active']), mockups: el(['hidden']), requisitions: el(), inventory: el(), team: el(['hidden']) };
    const catalog = el();
    const doc = {
      body: { firstChild: null, insertBefore() {} }, createElement: () => el(),
      querySelector(sel) {
        let m = /^\.mainnav \[data-view="([\w-]+)"\]$/.exec(sel);
        if (m) return btn[m[1]] || null;
        if (sel === '.mainnav [data-nav="catalog"]') return catalog;
        if (sel === '.mainnav [data-view].active') return Object.values(btn).find((b) => b.cls.has('active')) || null;
        return el(['nav-pending']);
      },
    };
    const sandbox = { document: doc, location: { replace() {} }, window: {}, fetch: async () => ({ status: 200, json: async () => ({ capabilities: caps }) }) };
    vm.runInNewContext(access, sandbox);
    await flush();
    return { shown: ['catalog', ...Object.keys(btn)].filter((k) => (k === 'catalog' ? !catalog.cls.has('hidden') : !btn[k].cls.has('hidden'))), btn, sandbox };
  };
  const d = await run([...ROLE_CAPS.client_designer]);
  assert.deepEqual(d.shown, ['mockups']);
  assert.equal(d.btn.mockups.clicked, 1, 'opens on Mockups');
  assert.equal(d.sandbox.window.CyndiMockupsOnly, true);
  const a = await run([...ROLE_CAPS.client_admin]);
  assert.deepEqual(a.shown, ['catalog', 'projects', 'requisitions', 'inventory', 'team']);
  assert.equal(a.sandbox.window.CyndiMockupsOnly, false);
  for (const role of ['client_buyer', 'client_viewer', 'client_shared']) assert.ok(!(await run([...ROLE_CAPS[role]])).shown.includes('mockups'), role);
});

test('the Mockups screen: a role that can view but not approve gets the explanation and no buttons; the design team has the decision buttons and no Shortlist or purchase-order wording', () => {
  const src = read('portal/dashboard/mockups-tab.js');
  assert.match(src, /Only the design team can approve mockups\./);
  assert.doesNotMatch(src, /Your company admin approves/);
  assert.match(src, /var LOCK_TEXT_TEAM = 'Approvals are closed for this project\.'/);
  assert.match(src, /function lockText\(\) \{ return can\('shortlist\.view'\) \? LOCK_TEXT_FULL : LOCK_TEXT_TEAM; \}/);
  const steps = readFileSync(new URL('functions/_lib/project-steps.js', ROOT), 'utf8');
  assert.match(steps, /Only the design team can approve mockups/);
  assert.doesNotMatch(read('portal/dashboard/preview-data.js'), /designer: \[[^\]]*(catalog|shortlist|selection)/);
});

test('Team tab: the "no designer" banner shows only when the server flags it', async () => {
  const src = read('portal/dashboard/team-tab.js');
  assert.match(src, /state\.data\.noDesigner === true/);
  assert.match(src, /You have no designer yet\. Mockups can only be approved by a client admin\./);
  const users = readFileSync(new URL('admin/users.html', PUBLIC), 'utf8');
  assert.match(users, /No designer: mockups can only be approved by the client admin/);
  assert.match(users, /state\.noDesigner=new Set\(ov\.noDesigner\|\|\[\]\)/);
});

test('the design team is not mentioned as a source of price anywhere in its own files: mockups-tab.js has no money formatting', () => {
  const src = read('portal/dashboard/mockups-tab.js').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(src, /T\.money|toFixed\(2\)|currency|priceTiers|\bprice\b/i);
  assert.ok(statSync(new URL('portal/dashboard/mockups-tab.js', PUBLIC)).size > 0);
  assert.equal(typeof buttonsWithText, 'function');
});
