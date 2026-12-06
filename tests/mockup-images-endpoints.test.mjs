// HTTP tests of multi-image designs and images in comments / return reasons: POST /api/admin/mockups/:id/files (up to 6), /reorder,
// /api/admin/mockups/:id/comments, /api/client/mockups/:id/comments and /return (JSON or multipart with up to 10 images), and the access-checked
// file routes with ?kind=comment. Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/mockup-images-endpoints.test.mjs
// The handlers run against the in-memory D1 with the real migrations (0021 + 0022) and an in-memory R2. Every name and id is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as cFile from '../functions/api/client/mockup-files/[id].js';
import * as cApprove from '../functions/api/client/mockups/[id]/approve.js';
import * as cComments from '../functions/api/client/mockups/[id]/comments.js';
import * as cReturn from '../functions/api/client/mockups/[id]/return.js';
import * as cList from '../functions/api/client/mockups.js';
import * as aList from '../functions/api/admin/mockups.js';
import * as aFiles from '../functions/api/admin/mockups/[id]/files.js';
import * as aSubmit from '../functions/api/admin/mockups/[id]/submit.js';
import * as aComments from '../functions/api/admin/mockups/[id]/comments.js';
import * as aReorder from '../functions/api/admin/mockups/[id]/reorder.js';
import * as aFile from '../functions/api/admin/mockup-files/[id].js';
import * as media from '../functions/api/media.js';
import { FAKE_PNG_TEXT, GIF, PDF, SVG, count, jpeg, mockupIds, png, rows, webp } from './helpers/mockup-fixture.mjs';
import { formOf, httpWorld, jsonOf } from './helpers/mockup-http-fixture.mjs';

const mb = (n, extra = 0) => png(1, n * 1024 * 1024 + extra);
async function world(opts) {
  const w = await httpWorld(opts);
  const store = w.bucket.store;
  w.bucket.get = async (key) => {
    const e = store.get(key);
    return e ? { body: new Response(e.bytes).body, size: e.bytes.byteLength, writeHttpMetadata() {} } : null;
  };
  w.upload = (id, bytes, cookie = w.cookies.cyndi) => w.call(aFiles.onRequestPost, `/api/admin/mockups/${id}/files`, { cookie, method: 'POST', params: { id: String(id) }, form: formOf(bytes) });
  w.reorder = (id, fileIds, cookie = w.cookies.cyndi) => w.call(aReorder.onRequestPost, `/api/admin/mockups/${id}/reorder`, { cookie, method: 'POST', params: { id: String(id) }, body: { fileIds } });
  w.submit = (id) => w.call(aSubmit.onRequestPost, `/api/admin/mockups/${id}/submit`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) } });
  w.design = async (id, images = [png(1)]) => {
    for (const b of images) assert.equal((await w.upload(id, b)).status, 201);
    const sub = await w.submit(id);
    assert.equal(sub.status, 200, JSON.stringify(await jsonOf(sub)));
    const { mockup } = await jsonOf(sub);
    return { round: mockup.round, contentHash: mockup.contentHash };
  };
  /** multipart body: string fields + any number of `images` entries (File, or a plain string to test a non-file value) */
  w.imageForm = (fields, images, name = 'pic') => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
    images.forEach((b, i) => form.append('images', typeof b === 'string' ? b : new File([b], `${name}${i}.png`, { type: 'image/png' })));
    return form;
  };
  w.comment = (id, who, fields, images) => w.call(cComments.onRequestPost, `/api/client/mockups/${id}/comments`, { cookie: w.cookies[who], method: 'POST', params: { id: String(id) }, ...(images ? { form: w.imageForm(fields, images) } : { body: fields }) });
  w.adminComment = (id, fields, images, cookie = w.cookies.cyndi) => w.call(aComments.onRequestPost, `/api/admin/mockups/${id}/comments`, { cookie, method: 'POST', params: { id: String(id) }, ...(images ? { form: w.imageForm(fields, images) } : { body: fields }) });
  w.sendBack = (id, who, fields, images) => w.call(cReturn.onRequestPost, `/api/client/mockups/${id}/return`, { cookie: w.cookies[who], method: 'POST', params: { id: String(id) }, ...(images ? { form: w.imageForm(fields, images) } : { body: fields }) });
  w.readFile = (id, who, kind = '') => w.call(cFile.onRequestGet, `/api/client/mockup-files/${id}${kind}`, { cookie: w.cookies[who], params: { id: String(id) } });
  w.adminRead = (id, kind = '', cookie = w.cookies.cyndi) => w.call(aFile.onRequestGet, `/api/admin/mockup-files/${id}${kind}`, { cookie, params: { id: String(id) } });
  w.view = async (who, id) => (await jsonOf(await w.call(cList.onRequestGet, '/api/client/mockups', { cookie: w.cookies[who] }))).groups[0].mockups.find((m) => m.id === id);
  w.adminView = async (id) => (await jsonOf(await w.call(aList.onRequestGet, `/api/admin/mockups?projectNo=${w.projectNo}`, { cookie: w.cookies.cyndi }))).groups[0].mockups.find((m) => m.id === id);
  return w;
}
const noKeys = (v) => assert.ok(!/mockups\/\d|r2_key|assets\/\d/.test(JSON.stringify(v)), 'no storage key in a response');

test('design images over HTTP: up to 12 images, the 13th is 409 FILE_LIMIT and stores nothing; only Cyndi uploads; a bad file is refused with the same codes as before', async () => {
  const w = await world();
  const id = mockupIds(w).p1;
  const bodies = [png(1), jpeg(2), webp(3), png(4), jpeg(5), webp(6), png(7), jpeg(8), webp(9), png(10), jpeg(11), webp(12)];
  for (const b of bodies) assert.equal((await w.upload(id, b)).status, 201);
  const keys = w.bucket.keys().length;
  const seventh = await w.upload(id, png(13));
  assert.equal(seventh.status, 409); assert.equal((await jsonOf(seventh)).code, 'FILE_LIMIT'); assert.match((await jsonOf(seventh)).error, /up to 12 images/);
  assert.equal(w.bucket.keys().length, keys);
  for (const [bytes, status, code] of [[SVG, 400, 'UNSUPPORTED_FILE_TYPE'], [GIF, 400, 'UNSUPPORTED_FILE_TYPE'], [PDF, 400, 'UNSUPPORTED_FILE_TYPE'], [FAKE_PNG_TEXT, 400, 'UNSUPPORTED_FILE_TYPE'], [mb(10, 1), 413, 'FILE_TOO_LARGE']]) {
    const r = await w.upload(mockupIds(w).p3, bytes);
    assert.equal(r.status, status); assert.equal((await jsonOf(r)).code, code);
  }
  for (const who of ['admin', 'designer', 'viewer', 'adminB', undefined]) assert.equal((await w.upload(id, png(9), w.cookies[who] ?? null)).status, 401, `${who} cannot upload a design image`);
  const view = await w.adminView(id);
  assert.deepEqual(view.files.map((f) => f.position), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]); noKeys(view);
  assert.equal((await w.submit(id)).status, 200);
});
test('reorder over HTTP: the whole new order in one request, the first image becomes the main one and what the client gets; refusals leave the order alone', async () => {
  const w = await world();
  const id = mockupIds(w).p1;
  const ids = [];
  for (const b of [png(1), jpeg(2), webp(3)]) ids.push((await jsonOf(await w.upload(id, b))).file.id);
  const [a, b, c] = ids;
  const ok = await w.reorder(id, [c, a, b]);
  assert.equal(ok.status, 200); assert.deepEqual((await jsonOf(ok)).order, [c, a, b]);
  assert.deepEqual((await w.adminView(id)).files.map((f) => f.id), [c, a, b]);
  for (const bad of [[a, b], [a, a, b], [a, b, c, 9999], 'x', [], ['1']]) {
    const r = await w.reorder(id, bad);
    assert.ok([400].includes(r.status), `${JSON.stringify(bad)} -> ${r.status}`);
  }
  assert.equal((await w.reorder(999999, [a])).status, 404);
  for (const who of ['admin', 'designer', 'viewer', 'buyer', 'adminB', undefined]) assert.equal((await w.reorder(id, [a, b, c], w.cookies[who] ?? null)).status, 401, `${who} cannot reorder`);
  assert.deepEqual((await w.adminView(id)).files.map((f) => f.id), [c, a, b]);
  assert.equal((await w.submit(id)).status, 200);
  assert.equal((await w.reorder(id, [a, b, c])).status, 409, 'a submitted round is read-only');
  const client = await w.view('admin', id);
  assert.deepEqual(client.files.map((f) => f.id), [c, a, b]); assert.equal(client.latestFile.id, c);
});
test('resubmit replaces the set over HTTP: the client sees the new images as the current design, the old ones stay readable as an earlier round, the old hash is a 409', async () => {
  const w = await world();
  const id = mockupIds(w).p1;
  const r1 = await w.design(id, [png(1), jpeg(2)]);
  const old = (await w.view('admin', id)).files.map((f) => f.id);
  assert.equal((await w.sendBack(id, 'admin', { round: r1.round, reason: 'New colours' })).status, 200);
  const r2 = await w.design(id, [webp(3)]);
  assert.equal(r2.round, 2); assert.notEqual(r2.contentHash, r1.contentHash);
  const now = (await w.view('admin', id)).files.map((f) => f.id);
  assert.equal(now.length, 1); assert.ok(!old.includes(now[0]));
  for (const oldId of old) {
    assert.equal((await w.readFile(oldId, 'admin')).status, 200); assert.equal((await w.adminRead(oldId)).status, 200);
  }
  assert.deepEqual((await w.view('admin', id)).earlierRounds.map((x) => x.round), [1]);
  assert.equal((await w.readFile(now[0], 'admin')).status, 200);
  const stale = await w.call(cApprove.onRequestPost, `/api/client/mockups/${id}/approve`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(id) }, body: { round: 2, contentHash: r1.contentHash } });
  assert.equal(stale.status, 409); assert.equal((await jsonOf(stale)).code, 'STALE_VERSION');
  const fine = await w.call(cApprove.onRequestPost, `/api/client/mockups/${id}/approve`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(id) }, body: { round: 2, contentHash: r2.contentHash } });
  assert.equal(fine.status, 200);
});
test('comment images over HTTP: client_admin, client_designer and Cyndi send up to 3; JSON without images still works; responses carry ids, never keys', async () => {
  const w = await world();
  const id = mockupIds(w).p1;
  await w.design(id);
  const a = await w.comment(id, 'admin', { body: 'Look at this' }, [png(11)]);
  const d = await w.comment(id, 'designer', { body: 'And these' }, [png(12), jpeg(13), webp(14)]);
  const c = await w.adminComment(id, { body: 'Cyndi answers' }, [jpeg(15), jpeg(16)]);
  const text = await w.comment(id, 'designer', { body: 'Only words' });
  assert.deepEqual([a, d, c, text].map((r) => r.status), [200, 200, 200, 200]);
  const body = await jsonOf(d);
  assert.deepEqual(body.comment.images.map((i) => i.position), [1, 2, 3]); noKeys(body);
  assert.deepEqual((await jsonOf(text)).comment.images, []);
  for (const view of [await w.view('designer', id), await w.adminView(id)]) {
    assert.deepEqual(view.comments.map((x) => x.images.length), [1, 3, 2, 0]); noKeys(view);
    assert.deepEqual(view.comments.map((x) => x.side), ['client', 'client', 'cyndi', 'client']);
  }
  // audit: counts only
  const audits = rows(w.sqlite, "SELECT after_json FROM audit_log WHERE action = 'mockup.comment'").map((r) => r.after_json).join(' ');
  assert.ok(!/Look at this|mockups\//.test(audits));
});
test('comment image limits over HTTP: 11 images, wrong type, wrong magic bytes, over 10 MB, a non-file value: refused, and nothing is stored (no comment, no object)', async () => {
  const w = await world();
  const id = mockupIds(w).p1;
  await w.design(id);
  const base = w.bucket.keys().length;
  const cases = [
    [Array.from({ length: 11 }, (_, i) => png(i + 1)), 409, 'FILE_LIMIT'], [[png(1), SVG], 400, 'UNSUPPORTED_FILE_TYPE'], [[GIF], 400, 'UNSUPPORTED_FILE_TYPE'],
    [[PDF], 400, 'UNSUPPORTED_FILE_TYPE'], [[FAKE_PNG_TEXT], 400, 'UNSUPPORTED_FILE_TYPE'], [[png(1), mb(10, 1)], 413, 'FILE_TOO_LARGE'], [[png(1), 'not a file'], 400, 'INVALID_INPUT'],
  ];
  for (const [images, status, code] of cases) {
    for (const send of [(i) => w.comment(id, 'designer', { body: 'x' }, i), (i) => w.adminComment(id, { body: 'x' }, i)]) {
      const r = await send(images);
      assert.equal(r.status, status, `${code}: ${JSON.stringify(await jsonOf(r))}`); assert.equal((await jsonOf(r)).code, code);
    }
  }
  assert.equal(w.bucket.keys().length, base); assert.equal(count(w.sqlite, 'mockup_comments'), 0); assert.equal(count(w.sqlite, 'mockup_comment_images'), 0);
  // 10 images are fine; two images of exactly 10 MB plus one of 5 MB are exactly at the 25 MB total; one byte more is refused with a clear message
  const ten = await w.comment(id, 'designer', { body: 'ten' }, Array.from({ length: 10 }, (_, i) => png(i + 1)));
  assert.equal(ten.status, 200, JSON.stringify(await jsonOf(ten)));
  assert.equal(count(w.sqlite, 'mockup_comment_images'), 10);
  const edge = await w.comment(id, 'designer', { body: 'big' }, [mb(10), mb(10), mb(5)]);
  assert.equal(edge.status, 200, JSON.stringify(await jsonOf(edge)));
  assert.equal(count(w.sqlite, 'mockup_comment_images'), 13);
  const over = await w.comment(id, 'designer', { body: 'too big' }, [mb(10), mb(10), mb(5, 1)]);
  assert.equal(over.status, 413); assert.equal((await jsonOf(over)).code, 'FILE_TOO_LARGE'); assert.match((await jsonOf(over)).error, /25 MB together/);
  assert.equal(count(w.sqlite, 'mockup_comment_images'), 13, 'the refused comment stored nothing');
  // a multipart body without a text is refused by the domain like a JSON one
  assert.equal((await w.comment(id, 'designer', {}, [png(1)])).status, 400);
});
test('comment endpoints: viewer and buyer are 403, another company is 404, a todo mockup is refused (409) for a client, no session is 401; Cyndi cannot use the client route', async () => {
  const w = await world();
  const ids = mockupIds(w);
  await w.design(ids.p1);
  for (const who of ['viewer', 'buyer', 'shared']) {
    const r = await w.comment(ids.p1, who, { body: 'x' }, [png(1)]);
    assert.equal(r.status, 403, who); assert.equal((await jsonOf(r)).code, 'NO_CAPABILITY');
    assert.equal((await w.sendBack(ids.p1, who, { round: 1, reason: 'x' }, [png(1)])).status, 403, `${who} cannot return`);
  }
  assert.equal((await w.comment(ids.p1, 'designer', { body: 'x' }, [png(1)]).then((r) => r.status)), 200);
  assert.equal((await w.sendBack(ids.p1, 'designer', { round: 1, reason: 'x' }, [png(1)])).status, 403, 'a designer comments but does not return');
  assert.equal((await w.comment(ids.p1, 'adminB', { body: 'x' }, [png(1)])).status, 404);
  assert.equal((await w.sendBack(ids.p1, 'adminB', { round: 1, reason: 'x' }, [png(1)])).status, 404);
  assert.equal((await w.comment(ids.p3, 'admin', { body: 'x' }, [png(1)])).status, 409, 'todo: waiting for Cyndi');
  const anon = await w.call(cComments.onRequestPost, `/api/client/mockups/${ids.p1}/comments`, { method: 'POST', params: { id: String(ids.p1) }, form: w.imageForm({ body: 'x' }, [png(1)]) });
  assert.equal(anon.status, 401);
  assert.equal((await w.call(cComments.onRequestPost, `/api/client/mockups/${ids.p1}/comments`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(ids.p1) }, form: w.imageForm({ body: 'x' }, [png(1)]) })).status, 401);
  assert.equal((await w.adminComment(ids.p1, { body: 'x' }, [png(1)], w.cookies.admin)).status, 401, 'a client_admin cookie is not an admin session');
  assert.equal((await w.adminComment(ids.p3, { body: 'to do note' }, [png(1)])).status, 200, 'Cyndi may comment on a todo mockup');
  assert.equal((await w.adminComment(999999, { body: 'x' })).status, 404);
  // a cross-origin multipart post is refused before the body is read
  const cross = await w.call(cComments.onRequestPost, `/api/client/mockups/${ids.p1}/comments`, { cookie: w.cookies.designer, method: 'POST', params: { id: String(ids.p1) }, form: w.imageForm({ body: 'x' }, [png(1)]), headers: { Origin: 'https://evil.example' } });
  assert.equal(cross.status, 403); assert.equal((await jsonOf(cross)).code, 'CROSS_ORIGIN');
});
test('return with images over HTTP: reason and up to 10 images, shown as the decision and as a "return" comment; JSON return still works; 11 images leave the mockup submitted', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const one = await w.design(ids.p1); const two = await w.design(ids.p3);
  const bad = await w.sendBack(ids.p1, 'admin', { round: one.round, reason: 'Too big', contentHash: one.contentHash }, Array.from({ length: 11 }, (_, i) => png(i + 1)));
  assert.equal(bad.status, 409); assert.equal((await jsonOf(bad)).code, 'FILE_LIMIT');
  assert.equal((await w.sendBack(ids.p1, 'admin', { round: one.round, reason: 'Too big' }, [GIF])).status, 400);
  assert.equal(rows(w.sqlite, 'SELECT status FROM mockups WHERE id = ?', ids.p1)[0].status, 'submitted');
  const ok = await w.sendBack(ids.p1, 'admin', { round: one.round, reason: 'Too big, see the marks', contentHash: one.contentHash }, [png(21), jpeg(22)]);
  assert.equal(ok.status, 200, JSON.stringify(await jsonOf(ok)));
  const json = await w.sendBack(ids.p3, 'admin', { round: two.round, reason: 'Plain reason' });
  assert.equal(json.status, 200);
  for (const view of [await w.view('admin', ids.p1), await w.adminView(ids.p1)]) {
    assert.equal(view.status, 'returned'); assert.equal(view.decision.reason, 'Too big, see the marks'); assert.equal(view.decision.images.length, 2);
    const rc = view.comments.filter((x) => x.kind === 'return'); assert.equal(rc.length, 1); assert.deepEqual(rc[0].images, view.decision.images); noKeys(view);
  }
  assert.deepEqual((await w.view('designer', ids.p3)).decision.images, []);
  // every image of the reason opens through the access-checked routes only
  for (const img of (await w.view('admin', ids.p1)).decision.images) {
    const mine = await w.readFile(img.id, 'designer', '?kind=comment');
    assert.equal(mine.status, 200); assert.equal(mine.headers.get('Content-Type'), img.contentType); assert.equal(mine.headers.get('X-Content-Type-Options'), 'nosniff');
  }
});
test('comment image file routes: same company or Cyndi only; another company, an unknown id, a todo mockup (client) and a viewer are refused; /api/media never serves them', async () => {
  const w = await world();
  const ids = mockupIds(w);
  await w.design(ids.p1);
  const mine = (await jsonOf(await w.comment(ids.p1, 'admin', { body: 'x' }, [jpeg(7)]))).comment.images[0];
  const todoNote = (await jsonOf(await w.adminComment(ids.p3, { body: 'internal' }, [png(8)]))).comment.images[0];
  const ok = await w.readFile(mine.id, 'designer', '?kind=comment');
  assert.equal(ok.status, 200); assert.equal(ok.headers.get('Content-Type'), 'image/jpeg');
  assert.match(ok.headers.get('Cache-Control'), /private, no-store/); assert.match(ok.headers.get('Content-Security-Policy'), /sandbox/);
  assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), jpeg(7));
  assert.equal((await w.adminRead(mine.id, '?kind=comment')).status, 200);
  assert.equal((await w.adminRead(todoNote.id, '?kind=comment')).status, 200);
  // another company: the same 404 as an unknown id
  const other = await w.readFile(mine.id, 'adminB', '?kind=comment'); const unknown = await w.readFile(999999, 'adminB', '?kind=comment');
  assert.equal(other.status, 404); assert.deepEqual(await jsonOf(other), await jsonOf(unknown));
  assert.equal((await w.readFile(todoNote.id, 'admin', '?kind=comment')).status, 404, 'a todo mockup is invisible to a client');
  for (const who of ['viewer', 'buyer', 'shared']) assert.equal((await w.readFile(mine.id, who, '?kind=comment')).status, 403, who);
  assert.equal((await w.readFile(mine.id, undefined, '?kind=comment')).status, 401);
  assert.equal((await w.adminRead(mine.id, '?kind=comment', w.cookies.admin)).status, 401);
  assert.equal((await w.readFile(mine.id, 'admin', '?kind=other')).status, 404);
  // the design file route does not open a comment image id as a design file of another mockup
  assert.equal((await w.readFile(999, 'admin')).status, 404);
  // /api/media: the raw key is 404 and the bucket is not even asked
  const key = rows(w.sqlite, 'SELECT r2_key FROM mockup_comment_images')[0].r2_key;
  let asked = false;
  const spy = { get: async () => { asked = true; return null; } };
  const res = await w.call(media.onRequestGet, `/api/media?key=${encodeURIComponent(key)}`, { envOver: { MEDIA: spy } });
  assert.equal(res.status, 404); assert.equal(asked, false);
});
test('another company can neither see nor reach an image of a design or a comment through any list, view or file route', async () => {
  const w = await world();
  const ids = mockupIds(w);
  await w.design(ids.p1, [png(1), jpeg(2)]);
  await w.comment(ids.p1, 'admin', { body: 'x' }, [png(5)]);
  const designId = (await w.view('admin', ids.p1)).files[0].id;
  const otherList = await jsonOf(await w.call(cList.onRequestGet, '/api/client/mockups', { cookie: w.cookies.adminB }));
  assert.deepEqual(otherList.groups, []);
  assert.equal((await w.readFile(designId, 'adminB')).status, 404);
  assert.equal((await w.readFile(designId, 'viewerB')).status, 403);
  assert.equal((await w.readFile(1, 'adminB', '?kind=comment')).status, 404);
});
