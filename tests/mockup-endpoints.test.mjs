// Tests of the steps 4-5 HTTP layer (phase 2): /api/client/mockups*, /api/client/mockup-files/:id, /api/client/projects/:no/assets,
// /api/admin/mockup-todos, /api/admin/mockups*, /api/admin/mockup-files/:id and the refusal in the public /api/media route.
// The handlers run against the in-memory D1 stand-in with the real migrations (0021 A-D + 0021c) and an in-memory R2.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/mockup-endpoints.test.mjs   Every name, address and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { ROLE_CAPS } from '../functions/_lib/capabilities.js';
import { PRICE_KEY_RE, STOCK_KEY_RE } from '../functions/_lib/client-scope.js';
import { fileResponse, mockupErrorResponse } from '../functions/_lib/mockup-http.js';
import { MOCKUP_LIMITS } from '../functions/_lib/mockups.js';
import { confirmSheet, createProject, getProjectSelection, removeLine, reopenSheet } from '../functions/_lib/selection.js';
import * as cAssets from '../functions/api/client/projects/[projectNo]/assets.js';
import * as cFile from '../functions/api/client/mockup-files/[id].js';
import * as cApprove from '../functions/api/client/mockups/[id]/approve.js';
import * as cComments from '../functions/api/client/mockups/[id]/comments.js';
import * as cReturn from '../functions/api/client/mockups/[id]/return.js';
import * as cList from '../functions/api/client/mockups.js';
import * as aTodos from '../functions/api/admin/mockup-todos.js';
import * as aList from '../functions/api/admin/mockups.js';
import * as aEnsure from '../functions/api/admin/mockups/ensure.js';
import * as aFiles from '../functions/api/admin/mockups/[id]/files.js';
import * as aSubmit from '../functions/api/admin/mockups/[id]/submit.js';
import * as aFile from '../functions/api/admin/mockup-files/[id].js';
import * as media from '../functions/api/media.js';
import { ADMIN_A, CLIENT_A, CLIENT_B, FAKE_PNG_TEXT, GIF, PDF, SVG, count, jpeg, mockupIds, png, rows, webp } from './helpers/mockup-fixture.mjs';
import { formOf, httpWorld, jsonOf } from './helpers/mockup-http-fixture.mjs';

const mb = (n) => new Uint8Array(n * 1024 * 1024).fill(7);
const keysOf = (v, acc = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, acc));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { acc.add(k); keysOf(x, acc); }
  return acc;
};
/** httpWorld whose R2 returns objects shaped like the real binding (a body stream, a size). */
async function world(opts) {
  const w = await httpWorld(opts);
  const store = w.bucket.store;
  w.bucket.get = async (key) => {
    const e = store.get(key);
    return e ? { body: new Response(e.bytes).body, size: e.bytes.byteLength, writeHttpMetadata() {} } : null;
  };
  // shortcuts over the handlers
  w.adminUpload = (id, bytes, { name, type, label, cookie = w.cookies.cyndi } = {}) => w.call(aFiles.onRequestPost, `/api/admin/mockups/${id}/files`, {
    cookie, method: 'POST', params: { id: String(id) }, form: formOf(bytes, { name, type, fields: label ? { label } : {} }) });
  w.adminSubmit = (id, note) => w.call(aSubmit.onRequestPost, `/api/admin/mockups/${id}/submit`, {
    cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) }, ...(note ? { body: { note } } : {}) });
  w.design = async (id, n = 1) => {
    const up = await w.adminUpload(id, png(n));
    assert.equal(up.status, 201, JSON.stringify(await jsonOf(up)));
    const sub = await w.adminSubmit(id);
    assert.equal(sub.status, 200, JSON.stringify(await jsonOf(sub)));
    const { mockup } = await jsonOf(sub);
    return { round: mockup.round, contentHash: mockup.contentHash };
  };
  w.approve = (id, round, contentHash, who = 'admin', extra = {}) => w.call(cApprove.onRequestPost, `/api/client/mockups/${id}/approve`, {
    cookie: w.cookies[who], method: 'POST', params: { id: String(id) }, body: { round, contentHash, ...extra } });
  w.sendBack = (id, round, reason, who = 'admin') => w.call(cReturn.onRequestPost, `/api/client/mockups/${id}/return`, {
    cookie: w.cookies[who], method: 'POST', params: { id: String(id) }, body: { round, reason } });
  w.comment = (id, body, who = 'designer') => w.call(cComments.onRequestPost, `/api/client/mockups/${id}/comments`, {
    cookie: w.cookies[who], method: 'POST', params: { id: String(id) }, body: { body } });
  w.list = (who = 'admin', query = '') => w.call(cList.onRequestGet, `/api/client/mockups${query}`, { cookie: w.cookies[who] });
  w.readFile = (id, who = 'admin', query = '') => w.call(cFile.onRequestGet, `/api/client/mockup-files/${id}${query}`, { cookie: w.cookies[who], params: { id: String(id) } });
  w.phase = () => w.sqlite.prepare('SELECT phase FROM client_projects WHERE project_no = ?').get(w.projectNo).phase;
  return w;
}
const sel = (w) => ({ clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A });

// =====================================================================================================
// Authorization matrix (capability first, before any lookup)
// =====================================================================================================
const ROLE_COOKIES = { admin: 'client_admin', designer: 'client_designer', viewer: 'client_viewer', buyer: 'client_buyer', shared: 'client_shared', adminB: 'client_admin', viewerB: 'client_viewer' };
const CLIENT_ENDPOINTS = (w) => [
  { name: 'GET mockups', cap: 'mockup.view', ok: 200, run: (cookie) => w.call(cList.onRequestGet, '/api/client/mockups', { cookie }) },
  { name: 'GET mockup-files/:id', cap: 'mockup.view', ok: 404, run: (cookie) => w.call(cFile.onRequestGet, '/api/client/mockup-files/999999', { cookie, params: { id: '999999' } }) },
  { name: 'POST comments', cap: 'mockup.comment', ok: 404, run: (cookie) => w.call(cComments.onRequestPost, '/api/client/mockups/999999/comments', { cookie, method: 'POST', params: { id: '999999' }, body: { body: 'x' } }) },
  { name: 'POST approve', cap: 'mockup.approve', ok: 404, run: (cookie) => w.call(cApprove.onRequestPost, '/api/client/mockups/999999/approve', { cookie, method: 'POST', params: { id: '999999' }, body: { round: 1, contentHash: 'a'.repeat(64) } }) },
  { name: 'POST return', cap: 'mockup.approve', ok: 404, run: (cookie) => w.call(cReturn.onRequestPost, '/api/client/mockups/999999/return', { cookie, method: 'POST', params: { id: '999999' }, body: { round: 1, reason: 'x' } }) },
  { name: 'GET assets', cap: 'asset.upload', ok: 404, run: (cookie) => w.call(cAssets.onRequestGet, '/api/client/projects/PRJ-26-999/assets', { cookie, params: { projectNo: 'PRJ-26-999' } }) },
  { name: 'POST assets', cap: 'asset.upload', ok: 404, run: (cookie) => w.call(cAssets.onRequestPost, '/api/client/projects/PRJ-26-999/assets', { cookie, method: 'POST', params: { projectNo: 'PRJ-26-999' }, form: formOf(png(1)) }) },
];
test('client endpoints: every role gets exactly what its capability table says; no capability = 403 before any lookup, whatever the id', async () => {
  const w = await world();
  for (const ep of CLIENT_ENDPOINTS(w)) {
    for (const [cookieName, role] of Object.entries(ROLE_COOKIES)) {
      const res = await ep.run(w.cookies[cookieName]);
      if (ROLE_CAPS[role].includes(ep.cap)) {
        assert.equal(res.status, ep.ok, `${ep.name} as ${cookieName}: ${JSON.stringify(await jsonOf(res))}`);
      } else {
        assert.equal(res.status, 403, `${ep.name} as ${cookieName}`);
        assert.equal((await jsonOf(res)).code, 'NO_CAPABILITY', `${ep.name} as ${cookieName}`);
      }
      assert.match(res.headers.get('Cache-Control'), /no-store/, `${ep.name} is never cached`);
    }
    assert.equal((await ep.run(undefined)).status, 401, `${ep.name} without a session`);
    const signup = await ep.run(w.cookies.signup);
    assert.equal(signup.status, 403); assert.equal((await jsonOf(signup)).code, 'NO_MEMBERSHIP', ep.name);
    assert.equal((await ep.run(w.cookies.cyndi)).status, 401, `${ep.name}: the admin cookie is not a customer session`);
  }
  assert.equal(count(w.sqlite, 'mockup_comments'), 0);
  assert.equal(count(w.sqlite, 'project_assets'), 0);
});
test('the viewer role has no mockup access at all (D23): list, file and assets are 403 NO_CAPABILITY, also for a real file id', async () => {
  const w = await world();
  const ids = mockupIds(w);
  await w.design(ids.p1);
  const fileId = rows(w.sqlite, 'SELECT id FROM mockup_files')[0].id;
  assert.equal((await w.list('viewer')).status, 403);
  const real = await w.readFile(fileId, 'viewer'); const fake = await w.readFile(999999, 'viewer');
  assert.equal(real.status, 403); assert.deepEqual(await jsonOf(real), await jsonOf(fake));
  assert.equal((await w.readFile(fileId, 'buyer')).status, 403);
  assert.equal((await w.readFile(fileId, 'shared')).status, 403);
});
test('Cyndi endpoints: the admin cookie is required (a customer session, even a client_admin one, is 401); the admin is not a client member', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const eps = [
    ['GET todos', () => w.call(aTodos.onRequestGet, '/api/admin/mockup-todos', { cookie: w.cookies.cyndi })],
    ['GET project', () => w.call(aList.onRequestGet, `/api/admin/mockups?projectNo=${w.projectNo}`, { cookie: w.cookies.cyndi })],
    ['POST ensure', () => w.call(aEnsure.onRequestPost, '/api/admin/mockups/ensure', { cookie: w.cookies.cyndi, method: 'POST', body: { projectNo: w.projectNo } })],
    ['POST file', () => w.adminUpload(ids.p1, png(1))],
    ['POST submit', () => w.adminSubmit(ids.p1)],
    ['GET file', () => w.call(aFile.onRequestGet, '/api/admin/mockup-files/1', { cookie: w.cookies.cyndi, params: { id: '1' } })],
  ];
  for (const [name, cyndi] of eps) {
    const asCyndi = await cyndi();
    assert.notEqual(asCyndi.status, 401, name); assert.notEqual(asCyndi.status, 403, name);
  }
  // the same calls with customer cookies of every kind, and with nothing
  for (const cookieName of ['admin', 'designer', 'viewer', 'adminB', 'signup']) {
    const c = w.cookies[cookieName];
    for (const res of [
      await w.call(aTodos.onRequestGet, '/api/admin/mockup-todos', { cookie: c }),
      await w.call(aList.onRequestGet, `/api/admin/mockups?projectNo=${w.projectNo}`, { cookie: c }),
      await w.call(aEnsure.onRequestPost, '/api/admin/mockups/ensure', { cookie: c, method: 'POST', body: { projectNo: w.projectNo } }),
      await w.adminUpload(ids.p3, png(2), { cookie: c }),
      await w.call(aSubmit.onRequestPost, `/api/admin/mockups/${ids.p3}/submit`, { cookie: c, method: 'POST', params: { id: String(ids.p3) } }),
      await w.call(aFile.onRequestGet, '/api/admin/mockup-files/1', { cookie: c, params: { id: '1' } }),
    ]) assert.equal(res.status, 401, `${cookieName}: ${res.url}`);
  }
  assert.equal((await w.call(aTodos.onRequestGet, '/api/admin/mockup-todos')).status, 401);
  // the files route and the others never got a write from the failed calls
  assert.equal(rows(w.sqlite, "SELECT id FROM mockups WHERE project_no = ? AND id = ? AND status = 'todo'", w.projectNo, ids.p3).length, 1);
  assert.equal(count(w.sqlite, 'mockup_files', 'mockup_id = ?', ids.p3), 0);
});
test('Cyndi has no approve or return endpoint, and no route file of the admin tree can approve or return (only the client decides)', () => {
  const dir = new URL('../functions/api/admin/', import.meta.url);
  const walk = (u, out = []) => {
    for (const e of readdirSync(u, { withFileTypes: true })) {
      if (e.isDirectory()) walk(new URL(`${e.name}/`, u), out);
      else if (e.name.endsWith('.js')) out.push(new URL(e.name, u));
    }
    return out;
  };
  const files = walk(dir);
  assert.ok(files.length > 10);
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.doesNotMatch(src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n'), /approveMockup|returnMockup/, f.pathname);
  }
  assert.deepEqual(readdirSync(new URL('mockups/[id]/', dir)).sort(), ['comments.js', 'files.js', 'options.js', 'reorder.js', 'submit.js']);
  assert.deepEqual(readdirSync(new URL('mockups/', dir)).sort(), ['[id]', 'ensure.js']);
});
test('every client mockup handler calls requireClientCapability before anything else, with the capability the spec names; the admin ones requireCyndiAdmin', () => {
  const root = new URL('../functions/api/', import.meta.url);
  const expected = {
    'client/mockups.js': ['GET mockup.view'], 'client/mockup-files/[id].js': ['GET mockup.view'],
    'client/mockups/[id]/comments.js': ['POST mockup.comment'], 'client/mockups/[id]/approve.js': ['POST mockup.approve'], 'client/mockups/[id]/return.js': ['POST mockup.approve'],
    'client/projects/[projectNo]/assets.js': ['GET asset.upload', 'POST asset.upload'],
  };
  for (const [file, handlers] of Object.entries(expected)) {
    const src = readFileSync(new URL(file, root), 'utf8');
    const parts = src.split(/export async function onRequest/).slice(1);
    assert.equal(parts.length, handlers.length, file);
    parts.forEach((part, i) => {
      const [method, cap] = handlers[i].split(' ');
      assert.ok(part.startsWith(method[0] + method.slice(1).toLowerCase()), `${file}: handler ${i} is ${method}`);
      const firstAwait = part.indexOf('await ');
      assert.ok(firstAwait > 0, file);
      assert.match(part.slice(0, firstAwait + 80), new RegExp(`await requireClientCapability\\(request, env, '${cap.replace('.', '\\.')}'\\)`), `${file} ${method}: capability is the first awaited call`);
      assert.ok(part.indexOf('env.DB') > firstAwait || part.indexOf('env.DB') === -1, `${file}: nothing touches the database before the check`);
    });
  }
  for (const file of ['admin/mockup-todos.js', 'admin/mockups.js', 'admin/mockups/ensure.js', 'admin/mockups/[id]/files.js', 'admin/mockups/[id]/submit.js', 'admin/mockup-files/[id].js']) {
    const src = readFileSync(new URL(file, root), 'utf8');
    for (const part of src.split(/export async function onRequest/).slice(1)) {
      assert.match(part.slice(0, part.indexOf('await ') + 60), /await requireCyndiAdmin\(request, env\)/, file);
    }
    assert.doesNotMatch(src, /requireClientCapability/, file);
  }
});

// =====================================================================================================
// Client list, progress, comments
// =====================================================================================================
test('GET /api/client/mockups: no todo, no file of a round in preparation, progress {ready,total}, no keys, no price, no stock, no storage details', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const first = await w.list('admin');
  assert.equal(first.status, 200);
  const g0 = (await jsonOf(first)).groups[0];
  assert.deepEqual(g0.progress, { ready: 0, total: 3, approved: 0, picked: 0 });
  assert.deepEqual(g0.mockups.map((m) => m.status), ['todo', 'todo', 'todo'], 'a client sees a todo as a bare "waiting for Cyndi" card');
  assert.ok(g0.mockups.every((m) => m.files.length === 0 && m.comments.length === 0 && m.contentHash === null && m.latestFile == null), 'no files, comments or hash on a todo');
  await w.adminUpload(ids.p1, png(1));                       // a file in preparation
  assert.deepEqual((await jsonOf(await w.list('admin'))).groups[0].mockups.find((m) => m.productId === 'p1').files, [], 'a file in preparation stays hidden');
  await w.design(ids.p3, 2);
  const body = await jsonOf(await w.list('admin'));
  const g = body.groups[0];
  assert.deepEqual(g.progress, { ready: 1, total: 3, approved: 0, picked: 0 });
  assert.equal(g.mockups.length, 3);
  const m = g.mockups.find((x) => x.status === 'submitted');
  assert.equal(m.productId, 'p3'); assert.equal(m.status, 'submitted'); assert.equal(m.round, 1);
  assert.match(m.contentHash, /^[a-f0-9]{64}$/);
  assert.equal(m.files.length, 1); assert.equal(m.files[0].round, 1); assert.equal(m.files[0].contentType, 'image/png');
  assert.equal(body.counts.toReview, 1);
  // keys: the only key that looks like a price is progress.total (a count of designs)
  const bad = [...keysOf(body)].filter((k) => PRICE_KEY_RE.test(k) || STOCK_KEY_RE.test(k) || /key|r2|sha|bucket|path|url/i.test(k));
  assert.deepEqual(bad, ['total']);
  assert.doesNotMatch(JSON.stringify(body).replace(/"image":"[^"]*"/g, ''), /mockups\/7\/|assets\/7\/|\.png"|cyndi-test|ops-a/); // the product's own image is catalogue data
  // a designer sees the same mockups but not the review counter; the other client sees nothing of it
  const designer = await jsonOf(await w.list('designer'));
  assert.equal(designer.groups[0].mockups.length, 3); assert.equal(designer.counts, undefined);
  const other = await jsonOf(await w.list('adminB'));
  assert.deepEqual(other.groups, []);
  // filters
  assert.equal((await jsonOf(await w.list('admin', '?status=approved'))).groups[0].mockups.length, 0);
  assert.equal((await jsonOf(await w.list('admin', '?status=submitted'))).groups[0].mockups.length, 1);
  assert.equal((await w.list('admin', '?status=todo')).status, 400);
  assert.equal((await w.list('admin', '?projectNo=nonsense')).status, 400);
  assert.equal((await w.list('admin', '?projectNo=PRJ-99-999')).status, 404);
  assert.equal((await w.list('adminB', `?projectNo=${w.projectNo}`)).status, 404, 'the other company cannot even ask for it');
});
test('POST comments: the designer may comment (mockup.comment), the text is stored once, never in audit; a todo mockup is refused (409) for a client', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const waiting = await w.comment(ids.p1, 'hello');
  assert.equal(waiting.status, 409, 'todo: waiting for Cyndi, the server refuses the comment');
  assert.equal((await jsonOf(waiting)).code, 'WRONG_STATUS');
  assert.equal(count(w.sqlite, 'mockup_comments'), 0);
  await w.design(ids.p1);
  const ok = await w.comment(ids.p1, 'Please make the logo bigger\nthanks');
  assert.equal(ok.status, 200);
  const c = (await jsonOf(ok)).comment;
  assert.equal(c.side, 'client'); assert.equal(c.body, 'Please make the logo bigger\nthanks');
  const listed = (await jsonOf(await w.list('admin'))).groups[0].mockups[0].comments;
  assert.deepEqual(listed.map((x) => x.body), ['Please make the logo bigger\nthanks']);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'mockup.comment' AND (after_json LIKE '%logo%' OR note LIKE '%logo%')"), 0);
  // an XSS-looking comment is stored as text and returned as text
  const xss = await w.comment(ids.p1, '<img src=x onerror=alert(1)>');
  assert.equal((await jsonOf(xss)).comment.body, '<img src=x onerror=alert(1)>');
  assert.match(xss.headers.get('Content-Type'), /^application\/json/);
  // validation
  for (const body of ['', '   ', 'x'.repeat(MOCKUP_LIMITS.COMMENT + 1)]) {
    const res = await w.comment(ids.p1, body);
    assert.equal(res.status, 400, JSON.stringify(body.slice(0, 5)));
    assert.equal((await jsonOf(res)).code, 'INVALID_INPUT');
  }
  const noBody = await w.call(cComments.onRequestPost, `/api/client/mockups/${ids.p1}/comments`, { cookie: w.cookies.designer, method: 'POST', params: { id: String(ids.p1) }, body: {} });
  assert.equal(noBody.status, 400);
  assert.equal((await w.comment(ids.p1, 'a comment by a viewer', 'viewer')).status, 403);
  assert.equal((await w.comment(ids.p1, 'a comment by the other client', 'adminB')).status, 404);
  assert.equal(count(w.sqlite, 'mockup_comments'), 2);
});

// =====================================================================================================
// Files: the authenticated read route and the public /api/media
// =====================================================================================================
test('GET /api/client/mockup-files/:id: bytes with the stored type, nosniff, private no-store, sandboxing CSP; everything not yours is the same 404', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const png1 = png(1, 200);
  await w.adminUpload(ids.p1, png1, { label: 'Front', name: 'front.png' });
  await w.adminSubmit(ids.p1);
  await w.adminUpload(ids.p3, jpeg(2, 300));                        // a file in preparation (not submitted)
  await w.adminUpload(ids.p5, webp(3, 100));                        // on a todo mockup
  const fid = (mid) => rows(w.sqlite, 'SELECT id FROM mockup_files WHERE mockup_id = ?', mid)[0].id;
  const res = await w.readFile(fid(ids.p1));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'image/png');
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(res.headers.get('Cache-Control'), /private/); assert.match(res.headers.get('Cache-Control'), /no-store/);
  assert.match(res.headers.get('Content-Security-Policy'), /sandbox/);
  assert.equal(res.headers.get('Content-Disposition'), 'inline');
  assert.equal(res.headers.get('Content-Length'), '200');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), png1);
  assert.doesNotMatch([...res.headers.keys()].join(' '), /set-cookie|access-control/i);
  assert.equal((await w.readFile(fid(ids.p1), 'designer')).status, 200, 'mockup.view is enough');
  // a file nobody may open: in preparation, on a todo, a foreign company, unknown, malformed
  const nobody = await jsonOf(await w.readFile(999999));
  for (const [what, id, who] of [['in preparation', fid(ids.p3), 'admin'], ['on a todo mockup', fid(ids.p5), 'admin'], ['other company', fid(ids.p1), 'adminB'], ['unknown', 999999, 'admin']]) {
    const r = await w.readFile(id, who);
    assert.equal(r.status, 404, what); assert.deepEqual(await jsonOf(r), nobody, `${what}: same body as an unknown id`);
    assert.match(r.headers.get('Cache-Control'), /no-store/);
  }
  for (const id of ['abc', '0', '-1', '1e3', '1.5', '01', '99999999999999', '%2e%2e', '1; DROP TABLE mockups']) {
    assert.equal((await w.call(cFile.onRequestGet, '/api/client/mockup-files/x', { cookie: w.cookies.admin, params: { id } })).status, 404, id);
  }
  assert.equal((await w.readFile(fid(ids.p1), 'admin', '?kind=bogus')).status, 404);
  assert.equal((await w.readFile(fid(ids.p1), 'admin', '?kind=asset')).status, 404, 'a mockup file id is not an asset id');
  // the object is gone from R2 / R2 is not configured
  const key = rows(w.sqlite, 'SELECT r2_key FROM mockup_files WHERE id = ?', fid(ids.p1))[0].r2_key;
  assert.match(key, /^mockups\/7\/PRJ-/);
  const stash = w.bucket.store.get(key); w.bucket.store.delete(key);
  assert.equal((await w.readFile(fid(ids.p1))).status, 404);
  w.bucket.store.set(key, stash);
  const noR2 = await w.call(cFile.onRequestGet, `/api/client/mockup-files/${fid(ids.p1)}`, { cookie: w.cookies.admin, params: { id: String(fid(ids.p1)) }, envOver: { MEDIA: undefined } });
  assert.equal(noR2.status, 503); assert.equal((await jsonOf(noR2)).code, 'STORAGE_UNAVAILABLE');
  // Cyndi reads the file in preparation through her own route
  const cy = await w.call(aFile.onRequestGet, `/api/admin/mockup-files/${fid(ids.p3)}`, { cookie: w.cookies.cyndi, params: { id: String(fid(ids.p3)) } });
  assert.equal(cy.status, 200); assert.equal(cy.headers.get('Content-Type'), 'image/jpeg'); assert.equal(cy.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(cy.headers.get('Cache-Control'), /no-store/);
  assert.equal((await w.call(aFile.onRequestGet, '/api/admin/mockup-files/999999', { cookie: w.cookies.cyndi, params: { id: '999999' } })).status, 404);
});
test('the file response refuses a stored type that is not png/jpeg/webp and a key outside mockups/ and assets/ (a row written by something else)', async () => {
  const w = await world();
  w.bucket.store.set('mockups/7/x/1/a.svg', { bytes: SVG });
  w.bucket.store.set('warehouse/PRJ/abc-def.png', { bytes: png(1) });
  const good = { key: 'mockups/7/x/1/a.png', contentType: 'image/png', size: 64 };
  w.bucket.store.set(good.key, { bytes: png(1) });
  assert.equal((await fileResponse(w.env, good)).status, 200);
  for (const bad of [
    { ...good, contentType: 'image/svg+xml' }, { ...good, contentType: 'text/html' }, { ...good, contentType: 'image/gif' }, { ...good, contentType: 'application/pdf' },
    { ...good, contentType: 'image/png; charset=utf-8' }, { ...good, key: 'warehouse/PRJ/abc-def.png' }, { ...good, key: 'showcase/x/a.png' }, { ...good, key: '../mockups/a.png' },
  ]) assert.equal((await fileResponse(w.env, bad)).status, 404, JSON.stringify(bad));
});
test('public /api/media never serves mockup files or assets: a guessed or leaked key is 404 and the bucket is not even asked', async () => {
  const w = await world();
  const ids = mockupIds(w);
  await w.adminUpload(ids.p1, png(1)); await w.adminSubmit(ids.p1);
  const asset = await w.call(cAssets.onRequestPost, `/api/client/projects/${w.projectNo}/assets`, { cookie: w.cookies.designer, method: 'POST', params: { projectNo: w.projectNo }, form: formOf(png(9), { name: 'logo.png' }) });
  assert.equal(asset.status, 201);
  const keys = rows(w.sqlite, 'SELECT r2_key FROM mockup_files UNION SELECT r2_key FROM project_assets').map((r) => r.r2_key);
  assert.equal(keys.length, 2);
  const asked = [];
  const spy = { async get(key) { asked.push(key); return w.bucket.store.has(key) ? { body: new Response(w.bucket.store.get(key).bytes).body, writeHttpMetadata() {} } : null; } };
  const get = (key) => media.onRequestGet({ request: new Request(`https://app.example.com/api/media?key=${encodeURIComponent(key)}`), env: { DB: w.db, MEDIA: spy } });
  for (const key of keys) {
    for (const variant of [key, key.toUpperCase(), ` ${key}`, `warehouse/../${key}`, `warehouse/PRJ/${key.split('/').pop()}`, key.replace('/', '%2F')]) {
      const res = await get(variant);
      assert.equal(res.status, 404, variant);
      assert.equal(await res.text(), 'Not found');
    }
  }
  assert.deepEqual(asked.filter((k) => /^(mockups|assets)\//.test(k)), [], 'a private key is never read through the public route');
  // the public route still serves what it always served
  w.bucket.store.set('warehouse/PRJ-1/abc-def.png', { bytes: png(5) });
  const ok = await get('warehouse/PRJ-1/abc-def.png');
  assert.equal(ok.status, 200); assert.match(ok.headers.get('Cache-Control'), /public/);
  // the key prefixes cannot collide with the one shape /api/media serves
  for (const key of keys) assert.doesNotMatch(key, /^warehouse\/[A-Z0-9_-]+\/[a-z0-9-]+\.[a-z0-9]+$/i);
});

// =====================================================================================================
// Upload rules (Cyndi)
// =====================================================================================================
test('Cyndi upload: png, jpeg and webp by signature; svg, gif, pdf, a text file named .png and an empty file are refused whatever the declared type; the key is random', async () => {
  const w = await world();
  const ids = mockupIds(w);
  for (const [bytes, ext, type] of [[png(1), 'png', 'image/png'], [jpeg(2), 'jpg', 'image/jpeg'], [webp(3), 'webp', 'image/webp']]) {
    const res = await w.adminUpload(ids.p1, bytes, { name: `../../etc/pass wd/evil.${ext}.exe`, type: 'application/x-msdownload', label: ' Front view ' });
    assert.equal(res.status, 201, JSON.stringify(await jsonOf(res)));
    const out = await jsonOf(res);
    assert.equal(out.file.contentType, type); assert.equal(out.file.label, 'Front view'); assert.equal(out.file.round, null); assert.equal(out.file.uploadedBy, 'ops-a');
    assert.doesNotMatch(JSON.stringify(out), /r2|mockups\/|sha/i, 'no storage details in the response');
  }
  const stored = rows(w.sqlite, 'SELECT r2_key, content_type FROM mockup_files ORDER BY id');
  assert.equal(stored.length, 3);
  for (const s of stored) assert.match(s.r2_key, /^mockups\/7\/PRJ-[0-9-]+\/\d+\/[0-9a-f-]{36}\.(png|jpg|webp)$/);
  assert.equal(new Set(stored.map((s) => s.r2_key)).size, 3);
  assert.deepEqual(w.bucket.keys().sort(), stored.map((s) => s.r2_key).sort());
  for (const [what, bytes, declared] of [['svg', SVG, 'image/png'], ['gif', GIF, 'image/gif'], ['pdf', PDF, 'application/pdf'], ['text as png', FAKE_PNG_TEXT, 'image/png'], ['html', new TextEncoder().encode('<html><script>alert(1)</script>'), 'image/jpeg'], ['empty', new Uint8Array(0), 'image/png'], ['short', new Uint8Array([0x89, 0x50]), 'image/png']]) {
    const res = await w.adminUpload(ids.p3, bytes, { type: declared, name: 'x.png' });
    assert.equal(res.status, 400, what);
    assert.ok(['UNSUPPORTED_FILE_TYPE', 'INVALID_INPUT'].includes((await jsonOf(res)).code), what);
  }
  assert.equal(count(w.sqlite, 'mockup_files', 'mockup_id = ?', ids.p3), 0);
  assert.equal(w.bucket.keys().length, 3, 'a refused file is never stored');
  // not a multipart body, two files, no file, a label that is too long
  const raw = await w.call(aFiles.onRequestPost, `/api/admin/mockups/${ids.p3}/files`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(ids.p3) }, rawBody: png(1), contentType: 'image/png' });
  assert.equal(raw.status, 415);
  const two = formOf(png(1)); two.append('file', new File([png(2)], 'b.png', { type: 'image/png' }));
  assert.equal((await w.call(aFiles.onRequestPost, `/api/admin/mockups/${ids.p3}/files`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(ids.p3) }, form: two })).status, 400);
  const none = new FormData(); none.append('label', 'x');
  assert.equal((await w.call(aFiles.onRequestPost, `/api/admin/mockups/${ids.p3}/files`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(ids.p3) }, form: none })).status, 400);
  const fakeFile = new FormData(); fakeFile.append('file', 'just text');
  assert.equal((await w.call(aFiles.onRequestPost, `/api/admin/mockups/${ids.p3}/files`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(ids.p3) }, form: fakeFile })).status, 400);
  assert.equal((await w.adminUpload(ids.p3, png(1), { label: 'x'.repeat(81) })).status, 400);
  assert.equal(count(w.sqlite, 'mockup_files', 'mockup_id = ?', ids.p3), 0);
});
test('Cyndi upload: size cap (10 MB file = ok, one byte more = 413, a huge body is cut off while reading), R2 required (503, nothing stored), a failing R2 leaves no row', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const exact = mb(10); exact.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(exact.byteLength, MOCKUP_LIMITS.FILE_BYTES);
  assert.equal((await w.adminUpload(ids.p1, exact)).status, 201);
  const over = new Uint8Array(MOCKUP_LIMITS.FILE_BYTES + 1); over.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const r1 = await w.adminUpload(ids.p3, over);
  assert.equal(r1.status, 413); assert.equal((await jsonOf(r1)).code, 'FILE_TOO_LARGE');
  const huge = mb(13); huge.set([0x89, 0x50, 0x4e, 0x47]);
  const r2 = await w.adminUpload(ids.p3, huge);
  assert.equal(r2.status, 413);
  const declared = await w.call(aFiles.onRequestPost, `/api/admin/mockups/${ids.p3}/files`, {
    cookie: w.cookies.cyndi, method: 'POST', params: { id: String(ids.p3) }, form: formOf(png(1)), headers: { 'Content-Length': String(50 * 1024 * 1024) } });
  assert.equal(declared.status, 413, 'a declared length over the cap is refused before reading');
  assert.equal(count(w.sqlite, 'mockup_files', 'mockup_id = ?', ids.p3), 0);
  // no R2 bucket: 503 and nothing in D1 (no blob fallback)
  const noR2 = await w.call(aFiles.onRequestPost, `/api/admin/mockups/${ids.p3}/files`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(ids.p3) }, form: formOf(png(1)), envOver: { MEDIA: undefined } });
  assert.equal(noR2.status, 503); assert.equal((await jsonOf(noR2)).code, 'STORAGE_UNAVAILABLE');
  assert.equal(count(w.sqlite, 'mockup_files', 'mockup_id = ?', ids.p3), 0);
  const cols = rows(w.sqlite, "SELECT name, type FROM pragma_table_info('mockup_files')");
  assert.ok(!cols.some((c) => /blob|data|base64/i.test(c.name) || c.type.toUpperCase() === 'BLOB'), 'no byte column exists');
  // a bucket that throws on put
  w.bucket.put = async () => { throw new Error('R2 is down (test)'); };
  const down = await w.adminUpload(ids.p3, png(1));
  assert.equal(down.status, 503); assert.equal((await jsonOf(down)).code, 'STORAGE_ERROR');
  assert.equal(count(w.sqlite, 'mockup_files', 'mockup_id = ?', ids.p3), 0);
});
test('Cyndi upload and submit rules: a file per round, NO_FILES, submitted round is read-only, delete only in preparation, resubmission is round 2', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const empty = await w.adminSubmit(ids.p1);
  assert.equal(empty.status, 409); assert.equal((await jsonOf(empty)).code, 'NO_FILES');
  const up = await jsonOf(await w.adminUpload(ids.p1, png(1)));
  const del = await w.call(aFiles.onRequestDelete, `/api/admin/mockups/${ids.p1}/files?fileId=${up.file.id}`, { cookie: w.cookies.cyndi, method: 'DELETE', params: { id: String(ids.p1) } });
  assert.equal(del.status, 200); assert.equal(w.bucket.keys().length, 0, 'the object is removed from R2 too');
  assert.equal(count(w.sqlite, 'mockup_files'), 0);
  const round1 = await w.design(ids.p1, 2);
  assert.equal(round1.round, 1);
  const frozen = rows(w.sqlite, 'SELECT id FROM mockup_files')[0].id;
  const delFrozen = await w.call(aFiles.onRequestDelete, `/api/admin/mockups/${ids.p1}/files?fileId=${frozen}`, { cookie: w.cookies.cyndi, method: 'DELETE', params: { id: String(ids.p1) } });
  assert.equal(delFrozen.status, 409); assert.equal((await jsonOf(delFrozen)).code, 'WRONG_STATUS');
  assert.equal((await w.adminUpload(ids.p1, png(3))).status, 409, 'a submitted mockup takes no new file');
  assert.equal((await w.adminSubmit(ids.p1)).status, 409, 'a submitted mockup cannot be submitted again');
  for (const [mid, fid] of [[ids.p1, 999999], [999999, frozen], ['abc', 1]]) {
    const r = await w.call(aFiles.onRequestDelete, `/api/admin/mockups/${mid}/files?fileId=${fid}`, { cookie: w.cookies.cyndi, method: 'DELETE', params: { id: String(mid) } });
    assert.equal(r.status, 404, `${mid}/${fid}`);
  }
  assert.equal((await w.sqlite.prepare('SELECT COUNT(*) AS n FROM mockup_files').get()).n, 1);
  // return -> todo list -> round 2
  assert.equal((await w.sendBack(ids.p1, 1, 'Logo too small')).status, 200);
  const todos = await jsonOf(await w.call(aTodos.onRequestGet, '/api/admin/mockup-todos', { cookie: w.cookies.cyndi }));
  const mine = todos.items.find((i) => i.mockupId === ids.p1);
  assert.equal(mine.status, 'returned'); assert.equal(mine.returnReason, 'Logo too small'); assert.equal(mine.round, 1);
  const r2 = await w.design(ids.p1, 4);
  assert.equal(r2.round, 2); assert.notEqual(r2.contentHash, round1.contentHash);
  const view = (await jsonOf(await w.list('admin'))).groups[0].mockups.find((m) => m.productId === 'p1');
  assert.equal(view.round, 2); assert.equal(view.status, 'submitted'); assert.deepEqual(view.files.map((f) => f.round), [2], 'only the current set is listed (a resubmit replaces the whole set)');
  assert.equal(view.decision, null, 'the older return reason is no longer shown as the current decision');
});
test('Cyndi submit and ensure: the note is optional, validated and visible; ensure is idempotent and refuses an unconfirmed or unknown project', async () => {
  const w = await world();
  const ids = mockupIds(w);
  await w.adminUpload(ids.p1, png(1));
  assert.equal((await w.adminSubmit(ids.p1, 'x'.repeat(601))).status, 400);
  const ok = await w.adminSubmit(ids.p1, 'Pantone matched\nsee notes');
  assert.equal(ok.status, 200);
  assert.equal((await jsonOf(await w.list('admin'))).groups[0].mockups[0].note, 'Pantone matched\nsee notes');
  const cj = (path, body, extra = {}) => w.call(aEnsure.onRequestPost, path, { cookie: w.cookies.cyndi, method: 'POST', body, ...extra });
  const e1 = await jsonOf(await cj('/api/admin/mockups/ensure', { projectNo: w.projectNo }));
  assert.deepEqual([e1.created, e1.revived, e1.voided, e1.kept], [0, 0, 0, 3]);
  const before = JSON.stringify(rows(w.sqlite, 'SELECT * FROM mockups ORDER BY id'));
  await cj('/api/admin/mockups/ensure', { projectNo: w.projectNo });
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM mockups ORDER BY id')), before, 'idempotent');
  assert.equal((await cj('/api/admin/mockups/ensure', { projectNo: 'PRJ-99-999' })).status, 404);
  assert.equal((await cj('/api/admin/mockups/ensure', { projectNo: 'nope' })).status, 400);
  assert.equal((await cj('/api/admin/mockups/ensure', {})).status, 400);
  const other = await createProject(w.db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', fields: { title: 'Unconfirmed' } });
  const unconfirmed = await cj('/api/admin/mockups/ensure', { projectNo: other.projectNo });
  assert.equal(unconfirmed.status, 409); assert.equal((await jsonOf(unconfirmed)).code, 'GATE1_NOT_CONFIRMED');
  const bad = await w.call(aEnsure.onRequestPost, '/api/admin/mockups/ensure', { cookie: w.cookies.cyndi, method: 'POST', rawBody: '{nope', contentType: 'application/json' });
  assert.equal(bad.status, 400);
});
test('Cyndi lists: the to do list with the nav-badge count (todo + returned), countOnly, filters; the project view shows todo mockups and files in preparation', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const todos = (q = '') => w.call(aTodos.onRequestGet, `/api/admin/mockup-todos${q}`, { cookie: w.cookies.cyndi });
  const t0 = await jsonOf(await todos());
  assert.deepEqual(t0.counts, { mockups: 3, projects: 1 });
  assert.deepEqual(t0.items.map((i) => i.status), ['todo', 'todo', 'todo']);
  assert.deepEqual(Object.keys(t0.items[0]).sort(), ['clientId', 'clientName', 'image', 'mockupId', 'productId', 'productName', 'projectName', 'projectNo', 'returnReason', 'round', 'selectionOpen', 'sku', 'status', 'waitingSince']);
  assert.deepEqual(await jsonOf(await todos('?countOnly=1')), { counts: { mockups: 3, projects: 1 } });
  await w.design(ids.p1);
  assert.deepEqual((await jsonOf(await todos('?countOnly=1'))).counts, { mockups: 2, projects: 1 }, 'submitted leaves the list');
  const a = await w.approve(ids.p1, 1, rows(w.sqlite, 'SELECT content_hash FROM mockups WHERE id = ?', ids.p1)[0].content_hash);
  assert.equal(a.status, 200);
  assert.deepEqual((await jsonOf(await todos('?countOnly=1'))).counts, { mockups: 2, projects: 1 });
  assert.deepEqual((await jsonOf(await todos(`?clientId=${CLIENT_B}`))).counts, { mockups: 0, projects: 0 });
  assert.equal((await todos('?clientId=999')).status, 404);
  assert.equal((await todos('?clientId=abc')).status, 400);
  assert.equal((await todos('?projectNo=nonsense')).status, 400);
  await w.adminUpload(ids.p3, png(5));
  const view = await jsonOf(await w.call(aList.onRequestGet, `/api/admin/mockups?projectNo=${w.projectNo}`, { cookie: w.cookies.cyndi }));
  const g = view.groups[0];
  assert.equal(g.mockups.length, 3);
  assert.equal(g.mockups.find((m) => m.productId === 'p3').files[0].round, null, 'Cyndi sees the file in preparation');
  assert.equal(g.mockups.find((m) => m.productId === 'p5').status, 'todo');
  assert.equal((await w.call(aList.onRequestGet, '/api/admin/mockups', { cookie: w.cookies.cyndi })).status, 400);
  assert.equal((await w.call(aList.onRequestGet, '/api/admin/mockups?projectNo=PRJ-99-999', { cookie: w.cookies.cyndi })).status, 404);
  assert.equal((await w.call(aList.onRequestGet, `/api/admin/mockups?projectNo=${w.projectNo}&status=bogus`, { cookie: w.cookies.cyndi })).status, 400);
});

// =====================================================================================================
// Gate 2 (D34), stale approval, D35
// =====================================================================================================
test('Gate 2 (D34): a returned mockup does not stop the others from being approved; the project moves to MOCKUP_APPROVED with the LAST approval, in the same call', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const d = {};
  for (const [i, pid] of ['p1', 'p3', 'p5'].entries()) d[pid] = await w.design(ids[pid], i + 1);
  const progress = (await jsonOf(await w.list('admin'))).groups[0].progress;
  assert.deepEqual(progress, { ready: 3, total: 3, approved: 0, picked: 0 });
  const a1 = await w.approve(ids.p1, d.p1.round, d.p1.contentHash);
  assert.equal(a1.status, 200); assert.equal((await jsonOf(a1)).gate2.ok, false); assert.equal(w.phase(), 'SELECTION_CONFIRMED');
  const r3 = await w.sendBack(ids.p3, d.p3.round, 'Wrong colour');
  assert.equal(r3.status, 200); assert.equal((await jsonOf(r3)).mockup.status, 'returned');
  const a5 = await w.approve(ids.p5, d.p5.round, d.p5.contentHash);
  assert.equal(a5.status, 200, 'approving after a return is allowed');
  assert.equal((await jsonOf(a5)).gate2.ok, false, 'the returned one still blocks Gate 2');
  assert.equal(w.phase(), 'SELECTION_CONFIRMED');
  const again = await w.design(ids.p3, 9);
  assert.equal(again.round, 2);
  const last = await w.approve(ids.p3, again.round, again.contentHash);
  const out = await jsonOf(last);
  assert.equal(last.status, 200); assert.equal(out.gate2.ok, true); assert.equal(out.project.phase, 'MOCKUP_APPROVED');
  assert.equal(w.phase(), 'MOCKUP_APPROVED');
  assert.deepEqual(rows(w.sqlite, 'SELECT status FROM mockups ORDER BY product_id').map((r) => r.status), ['approved', 'approved', 'approved']);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%MOCKUP_APPROVED%'"), 1);
  assert.equal((await jsonOf(await w.list('admin'))).counts.toReview, 0);
  // a second approval of the same mockup, and a return of an approved one
  const dup = await w.approve(ids.p3, again.round, again.contentHash);
  assert.equal(dup.status, 409); assert.equal((await jsonOf(dup)).code, 'WRONG_STATUS');
  assert.equal((await w.sendBack(ids.p1, 1, 'changed my mind')).status, 409);
});
test('approve and return: STALE_VERSION for another round or file set, bad input is 400, return needs a reason, the designer and the other company cannot decide', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const d = await w.design(ids.p1, 1);
  const wrongRound = await w.approve(ids.p1, 2, d.contentHash);
  assert.equal(wrongRound.status, 409); assert.equal((await jsonOf(wrongRound)).code, 'STALE_VERSION'); assert.equal((await jsonOf(wrongRound)).currentRound, 1);
  const wrongHash = await w.approve(ids.p1, 1, 'f'.repeat(64));
  assert.equal(wrongHash.status, 409); assert.equal((await jsonOf(wrongHash)).code, 'STALE_VERSION');
  for (const body of [{}, { round: 1 }, { contentHash: d.contentHash }, { round: 'one', contentHash: d.contentHash }, { round: 0, contentHash: d.contentHash }, { round: 1, contentHash: 'xyz' }, { round: 1, contentHash: 12 }]) {
    const res = await w.call(cApprove.onRequestPost, `/api/client/mockups/${ids.p1}/approve`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(ids.p1) }, body });
    assert.equal(res.status, 400, JSON.stringify(body)); assert.equal((await jsonOf(res)).code, 'INVALID_INPUT');
  }
  for (const reason of [undefined, '', '   ', 42, 'x'.repeat(601)]) {
    const res = await w.call(cReturn.onRequestPost, `/api/client/mockups/${ids.p1}/return`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(ids.p1) }, body: { round: 1, ...(reason === undefined ? {} : { reason }) } });
    assert.equal(res.status, 400, String(reason)); assert.equal((await jsonOf(res)).code, 'INVALID_INPUT'); assert.equal((await jsonOf(res)).field, 'reason');
  }
  const staleReturn = await w.call(cReturn.onRequestPost, `/api/client/mockups/${ids.p1}/return`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(ids.p1) }, body: { round: 1, reason: 'no', contentHash: 'e'.repeat(64) } });
  assert.equal(staleReturn.status, 409);
  assert.equal((await w.approve(ids.p1, 1, d.contentHash, 'designer')).status, 403, 'a designer cannot approve');
  assert.equal((await w.sendBack(ids.p1, 1, 'x', 'designer')).status, 403);
  assert.equal((await w.approve(ids.p1, 1, d.contentHash, 'adminB')).status, 404, 'another company cannot see it exists');
  assert.equal((await w.sendBack(ids.p1, 1, 'x', 'adminB')).status, 404);
  // none of it changed anything, and a client-sent client id is not trusted
  assert.equal(rows(w.sqlite, 'SELECT status FROM mockups WHERE id = ?', ids.p1)[0].status, 'submitted');
  const forged = await w.approve(ids.p1, 1, d.contentHash, 'adminB', { clientId: CLIENT_A, client_id: CLIENT_A });
  assert.equal(forged.status, 404);
  assert.equal(rows(w.sqlite, 'SELECT status FROM mockups WHERE id = ?', ids.p1)[0].status, 'submitted');
  assert.equal((await w.approve(ids.p1, 1, d.contentHash, 'admin', { clientId: CLIENT_B })).status, 200, 'the membership decides, the body field is ignored');
  assert.equal(rows(w.sqlite, 'SELECT client_id FROM mockups WHERE id = ?', ids.p1)[0].client_id, CLIENT_A);
  const dec = rows(w.sqlite, 'SELECT decided_by FROM mockups WHERE id = ?', ids.p1)[0];
  assert.equal(String(dec.decided_by), '6');
});
test('D35 over HTTP: a reopened selection blocks every write (409 GATE1_NOT_CONFIRMED) but touches no mockup; re-confirm voids what left and keeps the rest approvable', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const d1 = await w.design(ids.p1, 1); const d5 = await w.design(ids.p5, 2); const d3 = await w.design(ids.p3, 3);
  assert.equal((await w.approve(ids.p3, d3.round, d3.contentHash)).status, 200);
  assert.equal((await w.sendBack(ids.p5, d5.round, 'Try another colour')).status, 200);   // p5 is back pending Cyndi (returned)
  const snap = () => JSON.stringify(rows(w.sqlite, 'SELECT * FROM mockups ORDER BY id'));
  const before = snap();
  await reopenSheet(w.db, sel(w));
  assert.equal(snap(), before, 'reopen touches no mockup');
  const blocked = [
    await w.approve(ids.p1, d1.round, d1.contentHash), await w.sendBack(ids.p1, d1.round, 'later'), await w.comment(ids.p1, 'hi'),
    await w.adminUpload(ids.p5, png(8)), await w.adminSubmit(ids.p5),
  ];
  for (const res of blocked) { assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'GATE1_NOT_CONFIRMED'); }
  assert.equal(snap(), before);
  const open = (await jsonOf(await w.list('admin'))).groups[0];
  assert.equal(open.selectionOpen, true); assert.equal(open.mockups.length, 3, 'the client still sees them');
  assert.equal((await w.readFile(rows(w.sqlite, 'SELECT id FROM mockup_files LIMIT 1')[0].id)).status, 200, 'files stay readable');
  // remove p5 from the selection and confirm again
  const sheet = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  assert.ok(sheet);
  await removeLine(w.db, { ...sel(w), lineNo: 3 });
  const now = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  const done = await confirmSheet(w.db, { ...sel(w), expectedRevision: now.revision, expectedHash: now.contentHash });
  assert.deepEqual(done.mockups, { created: 0, revived: 0, voided: 1, kept: 2 });
  const after = (await jsonOf(await w.list('admin'))).groups[0];
  assert.deepEqual(after.removed.map((m) => m.productId), ['p5']);
  assert.deepEqual(after.mockups.map((m) => m.productId).sort(), ['p1', 'p3']);
  assert.deepEqual(after.progress, { ready: 2, total: 2, approved: 1, picked: 0 });
  const gone = await w.approve(ids.p5, d5.round, d5.contentHash);
  assert.equal(gone.status, 409); assert.equal((await jsonOf(gone)).code, 'MOCKUP_VOID');
  assert.equal((await w.comment(ids.p5, 'x')).status, 409);
  const last = await w.approve(ids.p1, d1.round, d1.contentHash);
  assert.equal(last.status, 200, 'a kept mockup is approvable against the new revision');
  assert.equal((await jsonOf(last)).project.phase, 'MOCKUP_APPROVED', 'void does not count for Gate 2');
});

// =====================================================================================================
// Brand assets
// =====================================================================================================
test('project brand assets: designer and admin upload and list; the viewer and the buyer cannot; the other company cannot see or write; files read through the authenticated route only', async () => {
  const w = await world();
  const path = `/api/client/projects/${w.projectNo}/assets`;
  const post = (who, bytes, name = 'logo.png', type = 'image/png', projectNo = w.projectNo) => w.call(cAssets.onRequestPost, `/api/client/projects/${projectNo}/assets`, {
    cookie: w.cookies[who], method: 'POST', params: { projectNo }, form: formOf(bytes, { name, type }) });
  const ok = await post('designer', png(1), '../brand/Logo Final.png');
  assert.equal(ok.status, 201);
  const asset = (await jsonOf(ok)).asset;
  assert.equal(asset.name, 'Logo Final.png', 'a path in the name is cut off'); assert.equal(asset.contentType, 'image/png'); assert.equal(asset.by, 'designer-a');
  assert.doesNotMatch(JSON.stringify(asset), /r2|assets\/7|sha/i);
  assert.equal((await post('admin', jpeg(2), 'colors.jpg', 'image/jpeg')).status, 201);
  assert.equal((await post('admin', webp(3), 'x.webp', 'image/webp')).status, 201);
  const key = rows(w.sqlite, 'SELECT r2_key FROM project_assets ORDER BY id')[0].r2_key;
  assert.match(key, /^assets\/7\/PRJ-[0-9-]+\/[0-9a-f-]{36}\.png$/); assert.doesNotMatch(key, /Logo|brand/);
  const list = await jsonOf(await w.call(cAssets.onRequestGet, path, { cookie: w.cookies.designer, params: { projectNo: w.projectNo } }));
  assert.equal(list.assets.length, 3);
  const mine = await jsonOf(await w.list('designer'));
  assert.equal(mine.groups[0].assets.length, 3, 'the mockups list carries the assets of the project too');
  for (const who of ['viewer', 'buyer', 'shared']) {
    assert.equal((await post(who, png(4))).status, 403, who);
    assert.equal((await w.call(cAssets.onRequestGet, path, { cookie: w.cookies[who], params: { projectNo: w.projectNo } })).status, 403, who);
  }
  const files = w.bucket.keys().length;
  for (const [what, bytes, type] of [['svg', SVG, 'image/svg+xml'], ['gif', GIF, 'image/gif'], ['pdf', PDF, 'application/pdf'], ['text', FAKE_PNG_TEXT, 'image/png']]) {
    assert.equal((await post('admin', bytes, 'x.png', type)).status, 400, what);
  }
  assert.equal((await post('admin', new Uint8Array(1024))).status, 400, 'no signature');
  const big = mb(10); big.set([0xff, 0xd8, 0xff]); const bigPlus = new Uint8Array(big.length + 1); bigPlus.set(big);
  assert.equal((await post('admin', bigPlus, 'big.jpg', 'image/jpeg')).status, 413);
  assert.equal(w.bucket.keys().length, files);
  // read it
  const id = rows(w.sqlite, 'SELECT id FROM project_assets ORDER BY id')[0].id;
  const read = await w.readFile(id, 'designer', '?kind=asset');
  assert.equal(read.status, 200); assert.equal(read.headers.get('Content-Type'), 'image/png'); assert.equal(read.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal((await w.readFile(id, 'adminB', '?kind=asset')).status, 404);
  assert.equal((await w.readFile(id, 'designer')).status, 404, 'an asset id is not a mockup file id');
  const cy = await w.call(aFile.onRequestGet, `/api/admin/mockup-files/${id}?kind=asset`, { cookie: w.cookies.cyndi, params: { id: String(id) } });
  assert.equal(cy.status, 200);
  // the other company: unknown project and a foreign project look the same, nothing is stored
  const stored = count(w.sqlite, 'project_assets');
  const foreign = await post('adminB', png(5), 'x.png', 'image/png');
  const unknown = await post('adminB', png(5), 'x.png', 'image/png', 'PRJ-99-999');
  assert.equal(foreign.status, 404); assert.deepEqual(await jsonOf(foreign), await jsonOf(unknown));
  assert.equal((await w.call(cAssets.onRequestGet, path, { cookie: w.cookies.adminB, params: { projectNo: w.projectNo } })).status, 404);
  assert.equal((await post('admin', png(5), 'x.png', 'image/png', 'bad%20no')).status, 400);
  assert.equal(count(w.sqlite, 'project_assets'), stored);
  assert.equal(w.bucket.keys().length, files);
  // no R2: 503 and nothing in D1
  const noR2 = await w.call(cAssets.onRequestPost, path, { cookie: w.cookies.admin, method: 'POST', params: { projectNo: w.projectNo }, form: formOf(png(7)), envOver: { MEDIA: undefined } });
  assert.equal(noR2.status, 503); assert.equal(count(w.sqlite, 'project_assets'), stored);
});

// =====================================================================================================
// Cross-client isolation
// =====================================================================================================
test('cross-client isolation: client B sees, reads, comments on, approves and returns nothing of client A; every refusal equals the answer for an id that does not exist', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const d = await w.design(ids.p1, 1);
  await w.comment(ids.p1, 'internal remark');
  const fid = rows(w.sqlite, 'SELECT id FROM mockup_files')[0].id;
  const asset = await w.call(cAssets.onRequestPost, `/api/client/projects/${w.projectNo}/assets`, { cookie: w.cookies.admin, method: 'POST', params: { projectNo: w.projectNo }, form: formOf(png(3)) });
  assert.equal(asset.status, 201);
  const snap = () => JSON.stringify([rows(w.sqlite, 'SELECT * FROM mockups'), rows(w.sqlite, 'SELECT * FROM mockup_comments'), rows(w.sqlite, 'SELECT * FROM mockup_files'), rows(w.sqlite, 'SELECT * FROM project_assets'), rows(w.sqlite, 'SELECT phase FROM client_projects'), count(w.sqlite, 'audit_log')]);
  const before = snap();
  const GHOST = 987654;
  const pairs = [
    [await w.readFile(fid, 'adminB'), await w.readFile(GHOST, 'adminB')],
    [await w.comment(ids.p1, 'mine now', 'adminB'), await w.comment(GHOST, 'mine now', 'adminB')],
    [await w.approve(ids.p1, d.round, d.contentHash, 'adminB'), await w.approve(GHOST, d.round, d.contentHash, 'adminB')],
    [await w.sendBack(ids.p1, d.round, 'no', 'adminB'), await w.sendBack(GHOST, d.round, 'no', 'adminB')],
    [await w.list('adminB', `?projectNo=${w.projectNo}`), await w.list('adminB', '?projectNo=PRJ-99-999')],
    [await w.call(cAssets.onRequestGet, `/api/client/projects/${w.projectNo}/assets`, { cookie: w.cookies.adminB, params: { projectNo: w.projectNo } }),
      await w.call(cAssets.onRequestGet, '/api/client/projects/PRJ-99-999/assets', { cookie: w.cookies.adminB, params: { projectNo: 'PRJ-99-999' } })],
  ];
  for (const [real, ghost] of pairs) {
    assert.equal(real.status, 404); assert.equal(real.status, ghost.status);
    assert.deepEqual(await jsonOf(real), await jsonOf(ghost));
  }
  assert.deepEqual((await jsonOf(await w.list('adminB'))).groups, []);
  assert.equal(snap(), before, 'nothing changed');
  assert.doesNotMatch(JSON.stringify(await jsonOf(await w.list('adminB'))), /Autumn|p1|Hoodie/);
});

// =====================================================================================================
// Request hygiene: origin, content type, size, rate limit, errors, audit, mail
// =====================================================================================================
test('POST hygiene: a cross-origin request is refused, JSON only, a body over the cap is 413; none of it writes; errors carry no internals', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const d = await w.design(ids.p1, 1);
  const url = `/api/client/mockups/${ids.p1}/approve`;
  const opts = (extra) => ({ cookie: w.cookies.admin, method: 'POST', params: { id: String(ids.p1) }, ...extra });
  const evil = await w.call(cApprove.onRequestPost, url, opts({ body: { round: 1, contentHash: d.contentHash }, headers: { Origin: 'https://evil.example' } }));
  assert.equal(evil.status, 403); assert.equal((await jsonOf(evil)).code, 'CROSS_ORIGIN');
  assert.equal((await w.call(cApprove.onRequestPost, url, opts({ rawBody: 'round=1', contentType: 'text/plain' }))).status, 415);
  assert.equal((await w.call(cApprove.onRequestPost, url, opts({ rawBody: 'x'.repeat(5000) }))).status, 413);
  assert.equal((await w.call(cApprove.onRequestPost, url, opts({ rawBody: '[1,2]' }))).status, 400);
  assert.equal((await w.call(cApprove.onRequestPost, url, opts({ rawBody: '{bad' }))).status, 400);
  assert.equal((await w.call(cComments.onRequestPost, `/api/client/mockups/${ids.p1}/comments`, opts({ headers: { Origin: 'https://evil.example' }, body: { body: 'x' } }))).status, 403);
  const adminEvil = await w.call(aSubmit.onRequestPost, `/api/admin/mockups/${ids.p3}/submit`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(ids.p3) }, headers: { Origin: 'https://evil.example' } });
  assert.equal(adminEvil.status, 403);
  const adminEvilUp = await w.call(aFiles.onRequestPost, `/api/admin/mockups/${ids.p3}/files`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(ids.p3) }, form: formOf(png(1)), headers: { Origin: 'https://evil.example' } });
  assert.equal(adminEvilUp.status, 403);
  assert.equal(rows(w.sqlite, 'SELECT status FROM mockups WHERE id = ?', ids.p1)[0].status, 'submitted');
  assert.equal(count(w.sqlite, 'mockup_files', 'mockup_id = ?', ids.p3), 0);
  // the same origin is fine
  assert.equal((await w.call(cComments.onRequestPost, `/api/client/mockups/${ids.p1}/comments`, opts({ headers: { Origin: 'https://app.example.com' }, body: { body: 'ok' } }))).status, 200);
  // an unexpected failure is a 500 without the message
  const spy = [];
  const real = console.error; console.error = (...a) => spy.push(a.join(' '));
  try {
    const res = mockupErrorResponse(new Error('secret table name mockups_internal'));
    assert.equal(res.status, 500); assert.deepEqual(await res.json(), { error: 'Service error', code: 'SERVER_ERROR' });
  } finally { console.error = real; }
  assert.equal(spy.length, 1);
  // a database failure in the middle of a handler is a 500 without internals
  const flaky = new Proxy(w.db, { get: (t, k) => (k === 'prepare' ? (sql) => { if (/FROM mockups m/.test(sql)) throw new Error('boom: secret table detail'); return t.prepare(sql); } : t[k]) });
  const quiet = console.error; console.error = () => {};
  let res;
  try { res = await w.call(cList.onRequestGet, '/api/client/mockups', { cookie: w.cookies.admin, envOver: { DB: flaky } }); } finally { console.error = quiet; }
  assert.equal(res.status, 500); assert.deepEqual(await jsonOf(res), { error: 'Service error', code: 'SERVER_ERROR' });
});
test('rate limit: a member is limited per user (61st comment in ten minutes is 429 with Retry-After), another member is not; no address means no write (fail closed)', async () => {
  const w = await world();
  const ids = mockupIds(w);
  await w.design(ids.p1, 1);
  for (let i = 0; i < 60; i += 1) {
    const res = await w.comment(ids.p1, `note ${i}`, 'designer');
    assert.equal(res.status, 200, `comment ${i}`);
  }
  const limited = await w.comment(ids.p1, 'one too many', 'designer');
  assert.equal(limited.status, 429); assert.equal((await jsonOf(limited)).code, 'RATE_LIMITED'); assert.ok(Number(limited.headers.get('Retry-After')) >= 1);
  assert.equal(count(w.sqlite, 'mockup_comments'), 60);
  assert.equal((await w.comment(ids.p1, 'another member', 'admin')).status, 200, 'the counter is per member');
  assert.doesNotMatch(JSON.stringify(rows(w.sqlite, 'SELECT * FROM redemption_throttle')), /designer|ops-a|203\.0\.113/, 'the counter holds hashes only');
  const noIp = await w.call(cComments.onRequestPost, `/api/client/mockups/${ids.p1}/comments`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(ids.p1) }, body: { body: 'x' }, ip: null, headers: {} });
  assert.equal(noIp.status, 503, 'no caller address, no write');
  assert.equal(count(w.sqlite, 'mockup_comments'), 61);
});
test('audit and mail: the whole HTTP flow writes ids, rounds and counts only (no name, label, file name, comment, reason, address) and sends no e-mail (D31)', async () => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (...a) => { sent.push(String(a[0])); throw new Error('no network in tests'); };
  try {
    const w = await world();
    const ids = mockupIds(w);
    await w.adminUpload(ids.p1, png(1), { label: 'Secret label front', name: 'Secret file name.png' });
    const sub = await w.adminSubmit(ids.p1, 'Secret note');
    const d = (await jsonOf(sub)).mockup;
    await w.comment(ids.p1, 'Private feedback text');
    await w.sendBack(ids.p1, d.round, 'Reason mentioning Megan Example');
    await w.call(cAssets.onRequestPost, `/api/client/projects/${w.projectNo}/assets`, { cookie: w.cookies.admin, method: 'POST', params: { projectNo: w.projectNo }, form: formOf(png(3), { name: 'Confidential logo.png' }) });
    const d3 = await w.design(ids.p3, 4);
    await w.approve(ids.p3, d3.round, d3.contentHash);
    const text = JSON.stringify(rows(w.sqlite, 'SELECT * FROM audit_log'));
    for (const needle of ['Secret', 'Private feedback', 'Megan', 'Confidential', 'Autumn kit', 'admin-a@', 'designer-a', '@example.com']) assert.equal(text.includes(needle), false, `audit holds "${needle}"`);
    assert.ok(count(w.sqlite, 'audit_log', "entity IN ('mockup', 'project_asset')") >= 8);
    assert.deepEqual(sent, [], 'no outgoing request at all');
    const mailTables = rows(w.sqlite, "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE '%outbox%' OR name LIKE '%mail%')").map((r) => r.name);
    for (const t of mailTables) assert.equal(count(w.sqlite, t), 0, t);
    const src = ['mockup-http.js'].map((f) => readFileSync(new URL(`../functions/_lib/${f}`, import.meta.url), 'utf8')).join('\n');
    assert.doesNotMatch(src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n'), /mailer|sendEmail|Resend|notifyOrder/);
  } finally { globalThis.fetch = realFetch; }
});
test('the whole flow also works when the 0021b / 0021c triggers are not installed (the code does not depend on them)', async () => {
  const w = await world({ world: { D: false, E: false } });
  assert.equal(count(w.sqlite, 'sqlite_master', "type = 'trigger' AND name LIKE 'trg_mockup%'"), 0);
  const ids = mockupIds(w);
  for (const [i, id] of Object.values(ids).entries()) {
    const d = await w.design(id, i + 1);
    const res = await w.approve(id, d.round, d.contentHash);
    assert.equal(res.status, 200);
  }
  assert.equal(w.phase(), 'MOCKUP_APPROVED');
});
test('mockup cards: the product thumbnail (Showcase image) is in the client and the Cyndi responses, the to do list too; a product without image gives an empty one', async () => {
  const w = await world();
  const ids = mockupIds(w);
  await w.design(ids.p1, 1);
  await w.design(ids.p3, 2);
  const client = (await jsonOf(await w.list('admin'))).groups[0].mockups;
  assert.equal(client.find((m) => m.productId === 'p1').image, '/img/hd.png');
  assert.ok(!client.find((m) => m.productId === 'p3').image, 'no Showcase image: empty, the page draws its placeholder');
  const admin = (await jsonOf(await w.call(aList.onRequestGet, `/api/admin/mockups?projectNo=${w.projectNo}`, { cookie: w.cookies.cyndi }))).groups[0].mockups;
  assert.equal(admin.find((m) => m.productId === 'p1').image, '/img/hd.png');
  for (const m of admin) assert.ok('image' in m, 'every Cyndi card has the thumbnail field');
  const todo = (await jsonOf(await w.call(aTodos.onRequestGet, '/api/admin/mockup-todos', { cookie: w.cookies.cyndi }))).items;
  assert.ok(todo.length > 0 && todo.every((i) => 'image' in i));
  assert.ok(todo.every((i) => i.image === null || typeof i.image === 'string'));
});
test('mockup cards: the latest design is an id of the access-checked file route, never a URL or a storage key; no design yet = null; both sides see the same one', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const adminView = async () => (await jsonOf(await w.call(aList.onRequestGet, `/api/admin/mockups?projectNo=${w.projectNo}`, { cookie: w.cookies.cyndi }))).groups[0].mockups.find((m) => m.productId === 'p1');
  assert.equal((await adminView()).latestFile, null, 'todo: no design yet');
  await w.adminUpload(ids.p1, png(1));
  assert.equal((await adminView()).latestFile, null, 'a file still in preparation is not the latest design');
  await w.adminSubmit(ids.p1);
  const sent = (await adminView()).latestFile;
  assert.equal(sent.round, 1);
  const clientCard = (await jsonOf(await w.list('admin'))).groups[0].mockups.find((m) => m.productId === 'p1');
  assert.deepEqual(clientCard.latestFile, sent, 'client and Cyndi see the same latest design');
  assert.deepEqual(Object.keys(sent).sort(), ['contentType', 'createdAt', 'id', 'label', 'round']);
  assert.doesNotMatch(JSON.stringify(clientCard), /mockups\/\d|assets\/\d|https?:/, 'no storage key and no public URL');
  // the id opens through the access-checked routes only; the public image route refuses the prefix
  assert.equal((await w.readFile(sent.id)).status, 200);
  assert.equal((await w.readFile(sent.id, 'adminB')).status, 404, 'another company cannot read it');
  assert.equal((await w.call(aFile.onRequestGet, `/api/admin/mockup-files/${sent.id}`, { cookie: w.cookies.cyndi, params: { id: String(sent.id) } })).status, 200);
  assert.equal((await w.call(aFile.onRequestGet, `/api/admin/mockup-files/${sent.id}`, { params: { id: String(sent.id) } })).status, 401);
  // a round 2 replaces it as the latest; the old round is not offered
  const back = await w.sendBack(ids.p1, 1, 'Bigger logo');
  assert.equal(back.status, 200);
  await w.design(ids.p1, 3);
  const next = (await adminView()).latestFile;
  assert.equal(next.round, 2); assert.notEqual(next.id, sent.id);
});
test('mockup pages: the latest design URL is built only from the access-checked file routes (client and admin), the product thumbnail only from the product image', () => {
  const read = (f) => readFileSync(new URL(`../product-showcase/public/${f}`, import.meta.url), 'utf8');
  const items = read('portal/dashboard/item-views.js');
  assert.match(items, /function latestDesign\(m, o\)[\s\S]*o\.fileUrl\(f\.id\)/, 'the preview URL comes from the caller');
  assert.doesNotMatch(items.slice(items.indexOf('function latestDesign'), items.indexOf('// ---------- table frame')), /\/api\/media|f\.url|\.image/);
  assert.match(read('portal/dashboard/mockups-tab.js'), /I\.latestDesign\(v, \{ fileUrl: function \(id\) \{ return fileUrl\(id\); \} \}\)/);
  assert.match(read('portal/dashboard/mockups-tab.js'), /FILE_ROUTE = '\/api\/client\/mockup-files\/'/);
  assert.match(read('admin/project-tabs.js'), /I\.latestDesign\(m, \{ fileUrl: function \(id\) \{ return adminFileUrl\(id\); \} \}\)/);
  assert.match(read('admin/project-tabs.js'), /ADMIN_FILE = '\/api\/admin\/mockup-files\/'/);
});
// =====================================================================================================
// "Waiting for Cyndi": todo and returned mockups are shown to the client but the server refuses every client write on them
// =====================================================================================================
test('waiting for Cyndi: a todo mockup is listed as a bare card, and comment, approve and return are refused by the server', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const card = (await jsonOf(await w.list('admin'))).groups[0].mockups.find((m) => m.productId === 'p1');
  assert.equal(card.status, 'todo'); assert.deepEqual(card.files, []); assert.equal(card.contentHash, null);
  const commentsBefore = count(w.sqlite, 'mockup_comments');
  const c = await w.comment(ids.p1, 'hurry up', 'admin');
  assert.equal(c.status, 409); assert.equal((await jsonOf(c)).code, 'WRONG_STATUS');
  assert.equal((await w.approve(ids.p1, 1, 'a'.repeat(64))).status, 409, 'approve refused on a todo');
  assert.equal((await w.sendBack(ids.p1, 1, 'nope')).status, 409, 'return refused on a todo');
  assert.equal(count(w.sqlite, 'mockup_comments'), commentsBefore, 'nothing was stored');
  assert.equal(rows(w.sqlite, 'SELECT status FROM mockups WHERE id = ?', ids.p1)[0].status, 'todo');
});
test('waiting for Cyndi: a returned mockup keeps its reason and images for the client, but comment, approve and return are refused until Cyndi submits again', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const d = await w.design(ids.p1, 2);
  assert.equal((await w.comment(ids.p1, 'before the decision', 'admin')).status, 200, 'a submitted mockup still takes comments');
  assert.equal((await w.sendBack(ids.p1, d.round, 'Logo too small')).status, 200);
  const view = (await jsonOf(await w.list('admin'))).groups[0].mockups.find((m) => m.productId === 'p1');
  assert.equal(view.status, 'returned'); assert.equal(view.decision.reason, 'Logo too small');
  assert.ok(view.comments.some((x) => x.kind === 'return'), 'the return reason stays readable');
  const n = count(w.sqlite, 'mockup_comments');
  for (const who of ['admin', 'designer']) {
    const r = await w.comment(ids.p1, 'one more thing', who);
    assert.equal(r.status, 409, who); assert.equal((await jsonOf(r)).code, 'WRONG_STATUS');
  }
  assert.equal((await w.approve(ids.p1, d.round, d.contentHash)).status, 409);
  assert.equal((await w.sendBack(ids.p1, d.round, 'again')).status, 409);
  assert.equal(count(w.sqlite, 'mockup_comments'), n, 'nothing was stored');
  const d2 = await w.design(ids.p1, 5); // Cyndi submits round 2: the card is live again
  assert.equal((await w.comment(ids.p1, 'looks better', 'admin')).status, 200);
  assert.equal((await w.approve(ids.p1, d2.round, d2.contentHash)).status, 200);
});
