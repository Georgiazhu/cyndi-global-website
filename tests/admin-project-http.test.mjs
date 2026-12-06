// GET /api/admin/projects/:projectNo and POST /api/admin/projects/:projectNo/status: admin cookie only, same origin, JSON only, rate limit,
// no-store, Server-Timing, the shapes, and the staff edit round trip through PATCH. Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-project-http.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as detail from '../functions/api/admin/projects/[projectNo].js';
import * as status from '../functions/api/admin/projects/[projectNo]/status.js';
import * as projects from '../functions/api/admin/projects.js';
import { createProject } from '../functions/_lib/selection.js';
import { BASE, CLIENT_A, jsonOf, keysOf, selHttpWorld } from './helpers/selection-http-fixture.mjs';

const ROLES = [null, 'admin', 'designer', 'viewer', 'buyer', 'signup'];
const getDetail = (w, no, who = 'cyndi', q = '') => w.call(detail.onRequestGet, `/api/admin/projects/${no}${q}`, { cookie: who ? w.cookies[who] : undefined, params: { projectNo: no } });
const postStatus = (w, no, body, o = {}) => w.call(status.onRequestPost, `/api/admin/projects/${no}/status`, { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: no }, body, ...o });

test('both endpoints: no cookie and every customer session are 401 with the same body; the admin gets through', async () => {
  const w = await selHttpWorld();
  const none = await jsonOf(await getDetail(w, w.projectNo, null));
  for (const who of ROLES) {
    const res = await getDetail(w, w.projectNo, who);
    assert.equal(res.status, 401, `GET ${who}`);
    assert.deepEqual(await jsonOf(res), none);
    const post = await w.call(status.onRequestPost, `/api/admin/projects/${w.projectNo}/status`, { cookie: who ? w.cookies[who] : undefined, method: 'POST', params: { projectNo: w.projectNo }, body: { action: 'cancel', expectedPhase: 'SHOWCASE', reason: 'x' } });
    assert.equal(post.status, 401, `POST ${who}`);
    assert.deepEqual(await jsonOf(post), none);
  }
  assert.equal((await getDetail(w, w.projectNo)).status, 200);
  assert.equal(w.sqlite.prepare("SELECT phase FROM client_projects WHERE project_no = ?").get(w.projectNo).phase, 'SHOWCASE', 'a refused call changed nothing');
});

test('GET: no-store, Server-Timing, the payload shape, the catalogue only with ?catalog=1, 404 for an unknown or malformed number, no price keys', async () => {
  const w = await selHttpWorld();
  const res = await getDetail(w, w.projectNo);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.match(res.headers.get('Server-Timing'), /db;desc="stmts=\d+ rt=\d+"/);
  const body = await jsonOf(res);
  assert.deepEqual(Object.keys(body).sort(), ['actions', 'activity', 'badge', 'categoryOptions', 'client', 'closed', 'counts', 'defaultStep', 'legacyDesigns', 'needs', 'nextText', 'project', 'stage', 'steps', 'waitingOn']);
  assert.equal(body.steps.length, 6);
  assert.deepEqual([...keysOf(body)].filter((k) => /price|total$|amount/i.test(k)), []);
  assert.equal(body.catalog, undefined);
  assert.ok((await jsonOf(await getDetail(w, w.projectNo, 'cyndi', '?catalog=1'))).catalog.length > 0);
  assert.equal((await getDetail(w, 'PRJ-26-999')).status, 404);
  assert.equal((await getDetail(w, 'nonsense')).status, 404);
});

test('GET: a project without a client answers 200 with client null and readOnly (not 409)', async () => {
  const w = await selHttpWorld();
  w.sqlite.prepare('UPDATE client_projects SET client_id = NULL WHERE project_no = ?').run(w.projectNo);
  const res = await getDetail(w, w.projectNo);
  assert.equal(res.status, 200);
  const body = await jsonOf(res);
  assert.equal(body.client, null); assert.equal(body.actions.readOnly, true);
});

test('POST status: cancel, then reopen, through the endpoint (200, JSON result, no-store, Server-Timing, audit rows)', async () => {
  const w = await selHttpWorld();
  const res = await postStatus(w, w.projectNo, { action: 'cancel', expectedPhase: 'SHOWCASE', reason: 'Client changed plans' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store'); assert.ok(res.headers.get('Server-Timing'));
  assert.deepEqual(await jsonOf(res), { ok: true, projectNo: w.projectNo, action: 'cancel', phase: 'CANCELLED', status: 'cancelled' });
  const detailBody = await jsonOf(await getDetail(w, w.projectNo));
  assert.equal(detailBody.waitingOn, 'closed'); assert.equal(detailBody.actions.canReopen, true); assert.equal(detailBody.project.phase, 'CANCELLED');
  const again = await postStatus(w, w.projectNo, { action: 'cancel', expectedPhase: 'SHOWCASE', reason: 'twice' });
  assert.equal(again.status, 409); assert.equal((await jsonOf(again)).code, 'STALE_VERSION');
  const back = await postStatus(w, w.projectNo, { action: 'reopen', expectedPhase: 'CANCELLED' });
  assert.equal(back.status, 200); assert.equal((await jsonOf(back)).phase, 'SHOWCASE');
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity_id = ? AND action IN ('project.cancel', 'project.reopen')").get(w.projectNo).n, 2);
});

test('POST status: input errors are 400 with the field; unknown keys, wrong content type, cross origin, oversized body and unknown project are refused', async () => {
  const w = await selHttpWorld();
  const field = async (body, f) => { const r = await postStatus(w, w.projectNo, body); assert.equal(r.status, 400, JSON.stringify(body)); const j = await jsonOf(r); assert.equal(j.code, 'INVALID_INPUT'); assert.equal(j.field, f); };
  await field({ action: 'cancel', expectedPhase: 'SHOWCASE' }, 'reason');
  await field({ action: 'cancel', expectedPhase: 'SHOWCASE', reason: 'x'.repeat(301) }, 'reason');
  await field({ action: 'nuke', expectedPhase: 'SHOWCASE', reason: 'x' }, 'action');
  await field({ action: 'cancel', expectedPhase: 'MOON', reason: 'x' }, 'expectedPhase');
  await field({ action: 'cancel', expectedPhase: 'SHOWCASE', reason: 'x', phase: 'COMPLETED' }, 'phase');
  assert.equal((await postStatus(w, w.projectNo, undefined, { rawBody: 'not json' })).status, 400);
  assert.equal((await postStatus(w, w.projectNo, undefined, { rawBody: '{}', contentType: 'text/plain' })).status, 415);
  assert.equal((await postStatus(w, w.projectNo, { action: 'cancel', expectedPhase: 'SHOWCASE', reason: 'x' }, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await postStatus(w, w.projectNo, { action: 'cancel', expectedPhase: 'SHOWCASE', reason: 'x'.repeat(6000) })).status, 413);
  assert.equal((await postStatus(w, 'PRJ-26-999', { action: 'cancel', expectedPhase: 'SHOWCASE', reason: 'x' })).status, 404);
  assert.equal((await postStatus(w, 'nonsense', { action: 'cancel', expectedPhase: 'SHOWCASE', reason: 'x' })).status, 404);
  assert.equal(w.sqlite.prepare('SELECT phase FROM client_projects WHERE project_no = ?').get(w.projectNo).phase, 'SHOWCASE');
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'project.cancel'").get().n, 0);
});

test('POST status: cancelling a project with an active order is 409 ORDERS_ACTIVE', async () => {
  const w = await selHttpWorld();
  w.sqlite.prepare("UPDATE client_projects SET phase = 'ORDER_CONFIRMED' WHERE project_no = ?").run(w.projectNo);
  w.sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, project_no, client_id, price_state)
    VALUES ('ORD-26-001-01', 6, 'x', 'x@example.com', '[]', 0, 100, 'processing', 't', 't', ?, 7, 'fixed')`).run(w.projectNo);
  const res = await postStatus(w, w.projectNo, { action: 'cancel', expectedPhase: 'ORDER_CONFIRMED', reason: 'x' });
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'ORDERS_ACTIVE');
});

test('POST status: the admin write rate limit is per Cyndi user (the 241st call in ten minutes is 429 with Retry-After)', async () => {
  const w = await selHttpWorld();
  for (let i = 0; i < 240; i += 1) assert.equal((await postStatus(w, w.projectNo, { action: 'nuke', expectedPhase: 'SHOWCASE' })).status, 400, `call ${i}`);
  const limited = await postStatus(w, w.projectNo, { action: 'nuke', expectedPhase: 'SHOWCASE' });
  assert.equal(limited.status, 429); assert.ok(Number(limited.headers.get('Retry-After')) >= 1);
});

test('Brief edit round trip: PATCH changes only the sent keys, shows in GET, writes one project.update audit row; a bad value is a 400 with the field', async () => {
  const w = await selHttpWorld();
  const patch = (body) => w.call(detail.onRequestPatch, `/api/admin/projects/${w.projectNo}`, { cookie: w.cookies.cyndi, method: 'PATCH', params: { projectNo: w.projectNo }, body });
  const before = (await jsonOf(await getDetail(w, w.projectNo))).project;
  const ok = await patch({ title: 'Winter kit', neededBy: '2027-02-01' });
  assert.equal(ok.status, 200);
  const after = (await jsonOf(await getDetail(w, w.projectNo))).project;
  assert.equal(after.title, 'Winter kit'); assert.equal(after.neededBy, '2027-02-01');
  assert.equal(after.brief, before.brief); assert.equal(after.deliveryCity, before.deliveryCity);
  const audit = w.sqlite.prepare("SELECT after_json FROM audit_log WHERE entity_id = ? AND action = 'project.update'").all(w.projectNo);
  assert.equal(audit.length, 1); assert.deepEqual(JSON.parse(audit[0].after_json), { fields: 'title,neededBy' });
  const bad = await patch({ neededBy: '2027-13-40' });
  assert.equal(bad.status, 400); assert.equal((await jsonOf(bad)).field, 'neededBy');
});

test('the projects endpoint: GET and POST answer with Server-Timing; a cross-origin POST is refused; unknown actions stay 400; deleting an empty project writes the audit row', async () => {
  const w = await selHttpWorld();
  const call = (handler, method, body, o = {}) => w.call(handler, '/api/admin/projects', { cookie: w.cookies.cyndi, method, body, ...o });
  const get = await call(projects.onRequestGet, 'GET');
  assert.equal(get.status, 200); assert.match(get.headers.get('Server-Timing'), /db;desc="stmts=\d+/);
  const noCookie = await w.call(projects.onRequestPost, '/api/admin/projects', { method: 'POST', body: { action: 'deleteProject', projectNo: w.projectNo } });
  assert.equal(noCookie.status, 401);
  const cross = await call(projects.onRequestPost, 'POST', { action: 'deleteProject', projectNo: w.projectNo }, { headers: { Origin: 'https://evil.example' } });
  assert.equal(cross.status, 403); assert.equal((await jsonOf(cross)).code, 'CROSS_ORIGIN');
  assert.equal((await call(projects.onRequestPost, 'POST', { action: 'nope' })).status, 400);
  const blocked = await call(projects.onRequestPost, 'POST', { action: 'deleteProject', projectNo: w.projectNo }, { headers: { Origin: BASE } });
  assert.equal(blocked.status, 409, 'a project with a Showcase list cannot be deleted');
  assert.match((await jsonOf(blocked)).error, /Cancel it instead/);
  assert.equal(w.sqlite.prepare('SELECT COUNT(*) AS n FROM client_projects WHERE project_no = ?').get(w.projectNo).n, 1);
  const { projectNo: empty } = await createProject(w.db, { clientId: CLIENT_A, userId: '6', createdBy: 'x', fields: { title: 'Empty' } });
  const same = await call(projects.onRequestPost, 'POST', { action: 'deleteProject', projectNo: empty }, { headers: { Origin: BASE } });
  assert.equal(same.status, 200); assert.match(same.headers.get('Server-Timing'), /stmts=/);
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'project.delete' AND entity_id = ? AND actor_id = 'ops-a'").get(empty).n, 1);
});
