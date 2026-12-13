// "Ask Cyndi to add to a project" (Catalog): capability, company scope, open project, hidden product, duplicate guard, Cyndi's add and dismiss,
// the client's own view, the activity feed, no e-mail, and migration 0024 (the same table as the run-time DDL, re-runnable).
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/product-requests.test.mjs   Every name and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROLE_CAPS, PLANNED_ENDPOINT_CAPABILITIES } from '../functions/_lib/capabilities.js';
import { PRODUCT_REQUESTS_DDL } from '../functions/_lib/product-requests.js';
import { listActivity } from '../functions/_lib/project-activity.js';
import * as cReq from '../functions/api/client/product-requests.js';
import * as aList from '../functions/api/admin/projects/[projectNo]/product-requests.js';
import * as aOne from '../functions/api/admin/projects/[projectNo]/product-requests/[id].js';
import * as aCount from '../functions/api/admin/product-requests.js';
import * as aItems from '../functions/api/admin/projects/[projectNo]/showcase/items.js';
import { applyWhole, readMigration, verificationRows } from './helpers/apply-migration.mjs';
import { count } from './helpers/selection-fixture.mjs';
import { jsonOf, selHttpWorld } from './helpers/selection-http-fixture.mjs';
const realFetch = globalThis.fetch;
const fetched = [];
globalThis.fetch = async (url, init) => { fetched.push(String(url)); return realFetch(url, init); };
test.after(() => { globalThis.fetch = realFetch; assert.deepEqual(fetched, [], 'no outgoing request (no e-mail)'); });
const get = (w, who) => w.call(cReq.onRequestGet, '/api/client/product-requests', { cookie: w.cookies[who] });
const post = (w, who, body) => w.call(cReq.onRequestPost, '/api/client/product-requests', { cookie: w.cookies[who], method: 'POST', body });
const adminList = (w, no = w.projectNo, who = 'cyndi') => w.call(aList.onRequestGet, `/api/admin/projects/${no}/product-requests`, { cookie: w.cookies[who], params: { projectNo: no } });
const resolve = (w, id, action, no = w.projectNo, who = 'cyndi') => w.call(aOne.onRequestPost, `/api/admin/projects/${no}/product-requests/${id}`, {
  cookie: w.cookies[who], method: 'POST', params: { projectNo: no, id: String(id) }, body: { action } });
test('capability: only selection.edit (client_admin) may list or ask; the design team is refused too; everybody else 403, no session 401', async () => {
  const w = await selHttpWorld();
  for (const who of ['admin']) assert.equal((await get(w, who)).status, 200, who);
  for (const who of ['designer', 'viewer', 'buyer', 'shared', 'signup']) {
    assert.equal((await get(w, who)).status, 403, who);
    assert.equal((await post(w, who, { projectNo: w.projectNo, productId: 'p7' })).status, 403, who);
  }
  assert.equal((await get(w, 'nobody')).status, 401);
  assert.equal(count(w.sqlite, 'project_product_requests'), 0);
  for (const [who, caps] of Object.entries(ROLE_CAPS)) assert.equal(caps.includes('selection.edit'), ['client_admin'].includes(who), who);
  assert.equal(PLANNED_ENDPOINT_CAPABILITIES['POST /api/client/product-requests'], 'selection.edit');
});
test('asking: a visible catalogue product for an open project of the own company; the list, the client view and the activity show it; a duplicate is refused', async () => {
  const w = await selHttpWorld();
  const first = await post(w, 'admin', { projectNo: w.projectNo, productId: 'p7', note: '  for the new hires ' });
  assert.equal(first.status, 200);
  const row = w.sqlite.prepare('SELECT * FROM project_product_requests').get();
  assert.equal(row.status, 'pending'); assert.equal(row.client_id, 7); assert.equal(row.note, 'for the new hires'); assert.equal(row.product_name, 'Mug');
  const dup = await post(w, 'admin', { projectNo: w.projectNo, productId: 'p7' });
  assert.equal(dup.status, 409); assert.equal((await jsonOf(dup)).code, 'ALREADY_REQUESTED');
  assert.equal(count(w.sqlite, 'project_product_requests'), 1);
  const mine = await jsonOf(await get(w, 'admin'));
  assert.deepEqual(mine.requests.map((r) => [r.projectNo, r.productId]), [[w.projectNo, 'p7']], 'a colleague\'s pending request is visible (the duplicate guard)');
  assert.ok(mine.requests[0].createdAt);
  assert.deepEqual(mine.projects.map((p) => p.projectNo), [w.projectNo]);
  assert.ok(!/price|stock|available/i.test(JSON.stringify(mine)), 'no price or stock keys');
  const feed = await listActivity(w.db, [w.projectNo]);
  assert.ok(feed.some((a) => a.action === 'product_requested' && /Mug/.test(a.detail) && a.role === 'client'), 'Recent activity');
  assert.equal(fetched.length, 0);
});
test('refusals: another company\'s project or product, an unknown or hidden product, a closed project, a product already on the list, bad input; nothing is written', async () => {
  const w = await selHttpWorld();
  const projB = await w.projectB();
  const code = async (who, body) => { const r = await post(w, who, body); return [r.status, (await jsonOf(r))?.code]; };
  assert.deepEqual(await code('admin', { projectNo: projB, productId: 'p7' }), [404, 'NOT_FOUND'], 'another company\'s project');
  assert.deepEqual(await code('adminB', { projectNo: w.projectNo, productId: 'q1' }), [404, 'NOT_FOUND']);
  assert.deepEqual(await code('admin', { projectNo: w.projectNo, productId: 'q1' }), [400, 'UNKNOWN_PRODUCT'], 'another company\'s product');
  assert.deepEqual(await code('admin', { projectNo: w.projectNo, productId: 'nope' }), [400, 'UNKNOWN_PRODUCT']);
  w.sqlite.exec("UPDATE showcase_products SET hidden = 1 WHERE id = 'p7'");
  assert.deepEqual(await code('admin', { projectNo: w.projectNo, productId: 'p7' }), [400, 'UNKNOWN_PRODUCT'], 'a hidden product');
  assert.deepEqual(await code('admin', { projectNo: w.projectNo, productId: 'p1' }), [409, 'ALREADY_IN_SHOWCASE']);
  for (const [body, field] of [[{ projectNo: 'PRJ-1', productId: 'p6' }, 'projectNo'], [{ projectNo: w.projectNo }, 'productId'], [{ projectNo: w.projectNo, productId: 'p6', note: 'x'.repeat(301) }, 'note'],
    [{ projectNo: w.projectNo, productId: 'p6', note: 5 }, 'note'], [{ projectNo: w.projectNo, productId: 'p6', clientId: 8 }, 'clientId']]) {
    const r = await post(w, 'admin', body); assert.equal(r.status, 400, field); assert.equal((await jsonOf(r)).code, 'INVALID_INPUT');
  }
  for (const phase of ['ORDER_CONFIRMED', 'COMPLETED', 'CANCELLED']) {
    w.sqlite.prepare('UPDATE client_projects SET phase = ? WHERE project_no = ?').run(phase, w.projectNo);
    assert.deepEqual(await code('admin', { projectNo: w.projectNo, productId: 'p6' }), [409, 'PROJECT_CLOSED'], phase);
    assert.deepEqual((await jsonOf(await get(w, 'admin'))).projects, [], `${phase} is not offered`);
  }
  for (const phase of ['BRIEF', 'SELECTION_CONFIRMED', 'MOCKUP_APPROVED']) {
    w.sqlite.prepare('UPDATE client_projects SET phase = ? WHERE project_no = ?').run(phase, w.projectNo);
    assert.equal((await jsonOf(await get(w, 'admin'))).projects.length, 1, `${phase} is open`);
  }
  assert.equal(count(w.sqlite, 'project_product_requests'), 0);
  const raw = await w.call(cReq.onRequestPost, '/api/client/product-requests', { cookie: w.cookies.admin, method: 'POST', rawBody: '{"projectNo":"x"}', contentType: 'text/plain' });
  assert.ok(raw.status >= 400 && raw.status < 500);
});
test('Cyndi: the list shows the request, "add" puts the product on the project\'s Showcase list and closes it, "dismiss" closes it; handled twice is 409; clients get 401', async () => {
  const w = await selHttpWorld();
  await post(w, 'admin', { projectNo: w.projectNo, productId: 'p7', note: 'mugs please' });
  await post(w, 'admin', { projectNo: w.projectNo, productId: 'p6' });
  assert.equal((await adminList(w, w.projectNo, 'admin')).status, 401, 'a customer cookie is not an admin');
  assert.equal((await resolve(w, 1, 'add', w.projectNo, 'admin')).status, 401);
  const l = await jsonOf(await adminList(w));
  assert.deepEqual(l.requests.map((r) => [r.productId, r.productName, r.note, r.status]), [['p7', 'Mug', 'mugs please', 'pending'], ['p6', 'Badge', '', 'pending']]);
  assert.ok(l.requests[0].requester && l.requests[0].createdAt);
  assert.deepEqual(await jsonOf(await w.call(aCount.onRequestGet, '/api/admin/product-requests', { cookie: w.cookies.cyndi })), { total: 2, projects: [{ projectNo: w.projectNo, count: 2 }] });
  assert.equal((await w.call(aCount.onRequestGet, '/api/admin/product-requests', { cookie: w.cookies.admin })).status, 401);
  const add = await resolve(w, 1, 'add');
  assert.equal(add.status, 200); assert.deepEqual(await jsonOf(add), { ok: true, status: 'added', added: true });
  assert.equal(count(w.sqlite, 'project_showcase_items', `project_no = '${w.projectNo}' AND product_id = 'p7'`), 1);
  assert.equal((await resolve(w, 1, 'add')).status, 409);
  assert.equal((await resolve(w, 1, 'dismiss')).status, 409);
  const dis = await resolve(w, 2, 'dismiss');
  assert.deepEqual(await jsonOf(dis), { ok: true, status: 'dismissed', added: false });
  assert.equal(count(w.sqlite, 'project_showcase_items', "product_id = 'p6'"), 0, 'dismissing adds nothing');
  const after = await jsonOf(await adminList(w));
  assert.deepEqual(after.requests, []); assert.deepEqual(after.handled.map((r) => r.status).sort(), ['added', 'dismissed']);
  assert.equal((await jsonOf(await w.call(aCount.onRequestGet, '/api/admin/product-requests', { cookie: w.cookies.cyndi }))).total, 0);
  assert.equal((await resolve(w, 99, 'add')).status, 404);
  assert.equal((await resolve(w, 2, 'explode')).status, 400);
  await w.call(aItems.onRequestPost, `/api/admin/projects/${w.projectNo}/showcase/items`, { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: w.projectNo }, body: { productId: 'p6' } });
  const feed = await listActivity(w.db, [w.projectNo]);
  assert.ok(feed.some((a) => a.action === 'product_request_added' && /Mug/.test(a.detail)));
  assert.ok(feed.some((a) => a.action === 'product_request_closed' && /Badge/.test(a.detail)));
});
test('a failed add leaves the request pending (closed project, product hidden meanwhile); the other company\'s project is 404 for Cyndi\'s id mix-up', async () => {
  const w = await selHttpWorld();
  await post(w, 'admin', { projectNo: w.projectNo, productId: 'p7' });
  w.sqlite.exec("UPDATE showcase_products SET hidden = 1 WHERE id = 'p7'");
  const r = await resolve(w, 1, 'add');
  assert.equal(r.status, 400); assert.equal((await jsonOf(r)).code, 'UNKNOWN_PRODUCT');
  assert.equal(w.sqlite.prepare('SELECT status FROM project_product_requests WHERE id = 1').get().status, 'pending');
  const projB = await w.projectB();
  assert.equal((await resolve(w, 1, 'add', projB)).status, 404, 'a request id of another project');
  assert.equal((await resolve(w, 1, 'dismiss')).status, 200, 'it can still be dismissed');
});
test('migration 0024 is the run-time DDL, re-runnable, and says what it is', async () => {
  const w = await selHttpWorld();
  const sql = readMigration('0024_product_requests.sql');
  for (const line of sql.split('\n').filter((l) => l.includes('--remote'))) assert.match(line, /Never use/);
  assert.match(sql, /RE-RUNNABLE/); assert.match(sql, /VERIFICATION/); assert.match(sql, /ROLLBACK/);
  const squash = (t) => t.replace(/\s+/g, '');
  for (const ddl of PRODUCT_REQUESTS_DDL) assert.ok(squash(sql).includes(squash(ddl)), ddl.slice(0, 60));
  applyWhole(w.sqlite, '0024_product_requests.sql'); applyWhole(w.sqlite, '0024_product_requests.sql');
  const v = verificationRows(w.sqlite, '0024_product_requests.sql');
  assert.ok(v.length && v.every((x) => x.found === x.expected), JSON.stringify(v));
  assert.throws(() => w.sqlite.exec("INSERT INTO project_product_requests (project_no, client_id, product_id, status, created_at) VALUES ('P', 7, 'x', 'weird', 't')"), /CHECK/);
});
test('the endpoints are guarded in the first awaited call and never read the company from the request', () => {
  for (const f of ['functions/api/client/product-requests.js']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
    assert.equal((src.match(/requireClientCapability\(request, env, 'selection\.edit'\)/g) || []).length, 2, f);
    assert.doesNotMatch(src, /body\.(clientId|client_id)|searchParams\.get\('clientId'\)|readSession|requireCyndiAdmin/);
  }
  for (const f of ['functions/api/admin/product-requests.js', 'functions/api/admin/projects/[projectNo]/product-requests.js', 'functions/api/admin/projects/[projectNo]/product-requests/[id].js']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
    assert.match(src, /await requireCyndiAdmin\(request, env\)/, f);
    assert.doesNotMatch(src, /requireClientCapability/, f);
  }
});
test('admin project page: the Showcase step lists the requests with Add to project Showcase and Dismiss; the shell badge is refreshed after a change; no raw HTML', () => {
  const src = readFileSync(new URL('../product-showcase/public/admin/project-tabs.js', import.meta.url), 'utf8');
  for (const t of ["aurl(proj, '/product-requests')", "'/product-requests/' + enc(String(q.id))", "{ action: 'add' }", "{ action: 'dismiss' }", "'Add to project Showcase'", "'Dismiss'",
    "'Product requests (' + list.length + ')'", "['Product', 'Requested by', 'Note', 'Date', '']", 'refreshBadges()']) assert.ok(src.includes(t), t);
  assert.doesNotMatch(src, /paintCounts|refreshCounts|#projList|data-req-tab/, 'the old project-list badges are gone');
  assert.doesNotMatch(src.slice(src.indexOf('function loadRequests'), src.indexOf('function render(d)')), /innerHTML/);
});
test('note limit: 300 characters accepted, 301 refused with the field message, nothing written', async () => {
  const w = await selHttpWorld();
  const over = await post(w, 'admin', { projectNo: w.projectNo, productId: 'p7', note: 'n'.repeat(301) });
  assert.equal(over.status, 400);
  assert.equal((await jsonOf(over)).error, 'Note: at most 300 characters (you entered 301).');
  assert.equal(count(w.sqlite, 'project_product_requests'), 0);
  const ok = await post(w, 'admin', { projectNo: w.projectNo, productId: 'p7', note: 'n'.repeat(300) });
  assert.equal(ok.status, 200);
  assert.equal(w.sqlite.prepare('SELECT note FROM project_product_requests').get().note.length, 300);
});
