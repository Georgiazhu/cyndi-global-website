// Project page speed (combined and parallel reads): the shared reads behind the Portal project page and the Cyndi project page keep the same
// answers per role and per company, need few round trips, and are never served from a cache (a write shows on the next read).
// Real libraries against the in-memory D1 stand-in with the real migrations. Run: node --test tests/project-speed.test.mjs   Every name is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PRICE_KEY_RE } from '../functions/_lib/client-scope.js';
import { capsForRole } from '../functions/_lib/capabilities.js';
import { gate2Summary } from '../functions/_lib/mockups.js';
import { getClientProject, listClientProjects } from '../functions/_lib/project-overview.js';
import { getProjectOrders } from '../functions/_lib/project-orders.js';
import { getAdminProjectOrders } from '../functions/_lib/admin-project-orders.js';
import { CLIENT_A, CLIENT_B, keysOf, selHttpWorld } from './helpers/selection-http-fixture.mjs';
import * as cSelection from '../functions/api/client/projects/[projectNo]/selection.js';
import * as cConfirm from '../functions/api/client/projects/[projectNo]/selection/confirm.js';
import * as cShortlist from '../functions/api/client/shortlist.js';
import { insertLegacyOrder } from './helpers/legacy-order-fixture.mjs';
const USER = { id: 6, displayName: 'Mia Chen', email: 'mia@example.test' };
const ROLES = { admin: 'client_admin', buyer: 'client_buyer', designer: 'client_designer', viewer: 'client_viewer' };
// Wraps the database and counts statements and "waves": a wave starts whenever a call begins while nothing else is in flight, so reads
// that are asked together count once (the round trips of a request, as D1 sees them).
function counting(db) {
  const s = { stmts: 0, waves: 0, inflight: 0 };
  const track = async (fn) => { if (s.inflight === 0) s.waves += 1; s.inflight += 1; try { return await fn(); } finally { s.inflight -= 1; } };
  const wrap = (stmt) => new Proxy(stmt, {
    get(t, k) {
      if (k === 'bind') return (...a) => wrap(t.bind(...a));
      if (k === 'first' || k === 'all' || k === 'run') return (...a) => track(() => t[k](...a));
      return t[k];
    },
  });
  const proxy = {
    prepare: (sql) => { s.stmts += 1; return wrap(db.prepare(sql)); },
    batch: (list) => track(() => db.batch(list.map((x) => x.__raw || x))),
  };
  return { db: proxy, stats: s };
}
async function world() {
  const w = await selHttpWorld();
  await insertLegacyOrder(w.db, { orderNo: 'ORD-26-001-01', projectNo: w.projectNo, user: USER, clientId: CLIENT_A, items: [{ name: 'Hoodie', sku: 'HD-1', quantity: 30, unitPrice: 20 }] });
  w.other = await w.projectB();
  await insertLegacyOrder(w.db, { orderNo: 'ORD-26-002-01', projectNo: w.other, user: { id: 10, displayName: 'Ben', email: 'ben@example.test' }, clientId: CLIENT_B, items: [{ name: 'Secret', sku: 'S-1', quantity: 9, unitPrice: 99 }] });
  return w;
}
const detail = (db, role, no, clientId = CLIENT_A) => getClientProject(db, { clientId, caps: capsForRole(ROLES[role]), companyName: 'A', projectNo: no });
const orders = (db, role, no, clientId = CLIENT_A) => getProjectOrders(db, { clientId, caps: capsForRole(ROLES[role]), projectNo: no });
test('project detail: the same answer as the project row in the list, every role; a warm read is a few waves, not a chain of ten', async () => {
  const w = await world();
  for (const role of ['admin', 'buyer', 'viewer']) {
    const caps = capsForRole(ROLES[role]);
    const one = await detail(w.db, role, w.projectNo);
    const list = await listClientProjects(w.db, { clientId: CLIENT_A, caps, companyName: 'A' });
    assert.deepEqual(one.project, { ...list.projects.find((p) => p.projectNo === w.projectNo) , brief: one.project.brief, deliveryCity: one.project.deliveryCity }, role);
    assert.equal(one.project.orderProgress.orders, 1, role);
  }
  const { db, stats } = counting(w.db);
  await detail(db, 'admin', w.projectNo); // warms the schema probes
  stats.stmts = 0; stats.waves = 0;
  await detail(db, 'admin', w.projectNo);
  assert.ok(stats.waves <= 3, `${stats.waves} waves (project row, then facts + products + activity together)`);
});
test('project detail: no price key for any role, mockup counts only with mockup.view, nothing of another company', async () => {
  const w = await world();
  for (const role of ['admin', 'buyer', 'viewer']) {
    const body = await detail(w.db, role, w.projectNo);
    assert.deepEqual([...keysOf(body)].filter((k) => PRICE_KEY_RE.test(k)), [], `${role}: no price key`);
    assert.ok(!JSON.stringify(body).includes('Secret'), role);
  }
  assert.equal('mockups' in (await detail(w.db, 'viewer', w.projectNo)).project, capsForRole('client_viewer').has('mockup.view'));
  assert.equal('mockups' in (await detail(w.db, 'admin', w.projectNo)).project, true);
  // the designer has no project pages: the capability check in the endpoint refuses before any read
  assert.equal(capsForRole('client_designer').has('shortlist.view'), false);
});
test('project detail: company isolation. Another company\'s project is null, and its orders never count on this company\'s project', async () => {
  const w = await world();
  assert.equal(await detail(w.db, 'admin', w.other, CLIENT_A), null, 'A asks for the project of B');
  assert.equal(await detail(w.db, 'admin', w.projectNo, CLIENT_B), null, 'B asks for the project of A');
  // a stray order of company B that carries the number of A's project (inconsistent data) is not counted for A
  await insertLegacyOrder(w.db, { orderNo: 'ORD-26-009-01', projectNo: w.projectNo, user: USER, clientId: CLIENT_B, items: [{ name: 'Stray', sku: 'X', quantity: 1, unitPrice: 1 }] });
  assert.equal((await detail(w.db, 'admin', w.projectNo)).project.orderProgress.orders, 1);
  const o = await orders(w.db, 'admin', w.projectNo);
  assert.deepEqual(o.orders.map((x) => x.orderNo), ['ORD-26-001-01']);
  assert.equal(await orders(w.db, 'admin', w.other, CLIENT_A), null);
});
test('project detail: the facts of one project are not mixed with a sibling project of the same company', async () => {
  const w = await world();
  const { createProject } = await import('../functions/_lib/selection.js');
  const sibling = (await createProject(w.db, { clientId: CLIENT_A, userId: '6', createdBy: 'Cyndi Global', fields: { title: 'Sibling kit' } })).projectNo;
  const a = await detail(w.db, 'admin', w.projectNo);
  const b = await detail(w.db, 'admin', sibling);
  assert.equal(a.project.orderProgress.orders, 1);
  assert.equal(b.project.orderProgress, undefined, 'the sibling has no order');
  assert.equal(b.summary.lines, 0);
});
test('no cache: a write shows on the very next read (new order, phase change)', async () => {
  const w = await world();
  const before = await detail(w.db, 'admin', w.projectNo);
  assert.equal(before.project.orderProgress.orders, 1);
  await insertLegacyOrder(w.db, { orderNo: 'ORD-26-001-02', projectNo: w.projectNo, user: USER, clientId: CLIENT_A, items: [{ name: 'Cap', sku: 'C-1', quantity: 5, unitPrice: 8 }] });
  assert.equal((await detail(w.db, 'admin', w.projectNo)).project.orderProgress.orders, 2);
  assert.equal((await orders(w.db, 'admin', w.projectNo)).orders.length, 2);
  assert.equal((await getAdminProjectOrders(w.db, w.projectNo)).orders.length, 2);
  w.sqlite.prepare("UPDATE client_projects SET phase = 'CANCELLED', status = 'cancelled' WHERE project_no = ?").run(w.projectNo);
  assert.notEqual((await detail(w.db, 'admin', w.projectNo)).project.phase, before.project.phase);
});
test('Gate 2 summary: closed without a confirmed list, open only when every design is approved; same numbers in the project detail and the orders step', async () => {
  const w = await world();
  assert.deepEqual(await gate2Summary(w.db, w.projectNo), { ok: false, approved: 0, total: 0 }, 'no confirmed selection');
  assert.deepEqual(await gate2Summary(w.db, 'not-a-project'), { ok: false, approved: 0, total: 0 });
  // the real endpoints: pick two products, confirm (one to-do mockup per product is made)
  const sheet = `/api/client/projects/${w.projectNo}/selection`;
  const put = await w.call(cSelection.onRequestPut, sheet, { cookie: w.cookies.admin, method: 'PUT', params: { projectNo: w.projectNo }, body: { lines: [{ op: 'add', productId: 'p1', qty: 10, colorId: 'blk', size: 'S' }, { op: 'add', productId: 'p3', qty: 5 }] } });
  assert.equal(put.status, 200);
  const sl = (await (await w.call(cShortlist.onRequestGet, `/api/client/shortlist?projectNo=${w.projectNo}`, { cookie: w.cookies.admin })).json()).projects[0].sheet;
  const conf = await w.call(cConfirm.onRequestPost, `${sheet}/confirm`, { cookie: w.cookies.admin, method: 'POST', params: { projectNo: w.projectNo }, body: { revision: sl.revision, contentHash: sl.contentHash } });
  assert.equal(conf.status, 200);
  const g = await gate2Summary(w.db, w.projectNo);
  assert.deepEqual(g, { ok: false, approved: 0, total: 2 }, 'confirmed, no design approved yet');
  w.sqlite.prepare("UPDATE mockups SET status = 'submitted', round = 1, content_hash = 'c', submitted_at = 't' WHERE project_no = ?1").run(w.projectNo);
  w.sqlite.prepare("UPDATE mockups SET status = 'approved', decided_by = 6, decided_at = 't' WHERE project_no = ?1").run(w.projectNo);
  assert.deepEqual(await gate2Summary(w.db, w.projectNo), { ok: true, approved: 2, total: 2 }, 'every design approved at the confirmed list');
  w.sqlite.prepare("UPDATE client_projects SET phase = 'MOCKUP_APPROVED' WHERE project_no = ?").run(w.projectNo);
  assert.deepEqual((await orders(w.db, 'admin', w.projectNo)).ordering.gate2, { ok: true, approved: 2, total: 2 }, 'the orders step shows the same');
  assert.deepEqual((await detail(w.db, 'admin', w.projectNo)).project.steps.map((x) => x.key).length > 0, true);
  assert.equal(capsForRole('client_viewer').has('order.confirm'), false);
  assert.equal((await orders(w.db, 'viewer', w.projectNo)).ordering.canOrder, false, 'a viewer may not order even when Gate 2 is open');
  assert.equal((await orders(w.db, 'admin', w.projectNo)).ordering.canOrder, true);
  w.sqlite.prepare("UPDATE mockups SET status = 'void' WHERE project_no = ? AND product_id = 'p1'").run(w.projectNo);
  assert.equal((await gate2Summary(w.db, w.projectNo)).ok, false, 'a product without a live design closes Gate 2 at once (no cache)');
  const { db, stats } = counting(w.db);
  await gate2Summary(db, w.projectNo); // warms the schema probes of the wrapped handle
  stats.waves = 0;
  await gate2Summary(db, w.projectNo);
  assert.ok(stats.waves <= 2, `${stats.waves} waves`);
});
test('the pages: the Portal project page does not fetch the dashboard payload, shares one /api/client/me, starts the project read at once; the admin showcase panel asks both lists together', () => {
  const pub = (f) => readFileSync(new URL(`../product-showcase/public/${f}`, import.meta.url), 'utf8');
  const index = pub('portal/dashboard/index.html');
  assert.match(index, /if\(!\/\[\?&\]project=\/\.test\(location\.search\)\)load\(\);/, 'no dashboard read on a project address');
  assert.match(index, /function ensureLoaded\(\)\{if\(!dashLoaded\)load\(\);\}/);
  assert.match(index, /if\(!p\)\{ensureLoaded\(\);pendingOrder=id;/, 'the order screen asks for it when it needs it');
  assert.match(index, /if\(!project&&typeof ensureLoaded==='function'\)ensureLoaded\(\);/, 'every non-project screen has it');
  assert.match(index, /!document\.hidden&&dashLoaded/, 'no poll until it was loaded');
  assert.match(pub('portal/dashboard/access.js'), /window\.CyndiMeRaw = meRaw/);
  assert.match(pub('portal/dashboard/team-tab.js'), /window\.CyndiMeRaw \? window\.CyndiMeRaw/);
  assert.match(pub('portal/dashboard/tabs-common.js'), /global\.CyndiMeRaw/);
  assert.match(pub('admin/project-tabs.js'), /Promise\.all\(\[fetchInto\(f, aurl\(proj, '\/showcase'\)[^\n]*loadRequests\(\)\]\)/);
  const versions = [...index.matchAll(/\/portal\/dashboard\/[\w-]+\.js\?v=(\w+)/g)].map((m) => m[1]);
  assert.ok(versions.length >= 10 && new Set(versions).size === 1, 'every script of the page has the same ?v= (changed files get a new one)');
});
