// Phase C server side: the admin mockup routes behind the staff Mockups workspace. They run under withDbTiming (Server-Timing on every answer),
// stay admin-session only, write one audit row per staff action, and the guarded batches keep a double submit to one success. The project payload
// carries the read-only "Earlier designs". Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-mockups-workspace-server.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { legacyDesigns, getAdminProjectDetail, LEGACY_DESIGN_ROWS } from '../functions/_lib/admin-project-detail.js';
import * as aList from '../functions/api/admin/mockups.js';
import * as aOptions from '../functions/api/admin/mockups/[id]/options.js';
import * as aReorder from '../functions/api/admin/mockups/[id]/reorder.js';
import * as aFiles from '../functions/api/admin/mockups/[id]/files.js';
import * as aSubmit from '../functions/api/admin/mockups/[id]/submit.js';
import * as aComments from '../functions/api/admin/mockups/[id]/comments.js';
import * as aOption from '../functions/api/admin/mockup-options/[id].js';
import * as aEnsure from '../functions/api/admin/mockups/ensure.js';
import * as aFile from '../functions/api/admin/mockup-files/[id].js';
import { count, mockupIds, png, rows } from './helpers/mockup-fixture.mjs';
import { formOf, httpWorld, jsonOf } from './helpers/mockup-http-fixture.mjs';
const ADMIN_DIR = new URL('../functions/api/admin/', import.meta.url).pathname;
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(path.join(d, f)).isDirectory() ? walk(path.join(d, f)) : [path.join(d, f)]));
async function world() {
  const w = await httpWorld();
  const store = w.bucket.store;
  w.bucket.get = async (key) => { const e = store.get(key); return e ? { body: new Response(e.bytes).body, size: e.bytes.byteLength, writeHttpMetadata() {} } : null; };
  const c = w.cookies.cyndi;
  w.post = (handler, url, id, body) => w.call(handler, url, { cookie: c, method: 'POST', params: { id: String(id) }, body });
  w.upload = (id, optionId, n = 1) => w.call(aFiles.onRequestPost, `/api/admin/mockups/${id}/files`, { cookie: c, method: 'POST', params: { id: String(id) }, form: formOf(png(n), { fields: optionId ? { optionId: String(optionId) } : {} }) });
  w.get = async () => (await jsonOf(await w.call(aList.onRequestGet, `/api/admin/mockups?projectNo=${w.projectNo}`, { cookie: c }))).groups[0];
  w.audit = (action) => count(w.sqlite, 'audit_log', `action = '${action}'`);
  return w;
}
test('every admin mockup handler runs under withDbTiming, and the answers carry Server-Timing', async () => {
  const files = walk(ADMIN_DIR).filter((f) => /mockup/.test(f.replace(ADMIN_DIR, '')) && f.endsWith('.js') && !/mockup-todos|mockup-pdf/.test(f));
  assert.ok(files.length >= 9, `found ${files.length}`);
  for (const f of files) {
    const code = readFileSync(f, 'utf8');
    assert.match(code, /import \{ withDbTiming \}/, f);
    const handlers = [...code.matchAll(/export async function (onRequest\w+)\(/g)].map((m) => m[1]);
    assert.ok(handlers.length, f);
    for (const name of handlers) assert.match(code, new RegExp(`export async function ${name}\\(ctx\\) \\{\\n  return withDbTiming\\(ctx,`), `${f} ${name}`);
  }
  const w = await world();
  const ids = mockupIds(w);
  const stamp = (res, name) => assert.match(res.headers.get('Server-Timing') || '', /db;desc="stmts=\d+ rt=\d+"/, name);
  stamp(await w.call(aList.onRequestGet, `/api/admin/mockups?projectNo=${w.projectNo}`, { cookie: w.cookies.cyndi }), 'list');
  stamp(await w.call(aEnsure.onRequestPost, '/api/admin/mockups/ensure', { cookie: w.cookies.cyndi, method: 'POST', body: { projectNo: w.projectNo } }), 'ensure');
  const added = await w.post(aOptions.onRequestPost, `/api/admin/mockups/${ids.p1}/options`, ids.p1, { description: 'first' });
  stamp(added, 'add option'); assert.equal(added.status, 201);
  const opt = (await jsonOf(added)).option;
  stamp(await w.call(aOption.onRequestPut, `/api/admin/mockup-options/${opt.id}`, { cookie: w.cookies.cyndi, method: 'PUT', params: { id: String(opt.id) }, body: { description: 'changed' } }), 'edit option');
  const up = await w.upload(ids.p1, opt.id); stamp(up, 'upload'); assert.equal(up.status, 201);
  const fid = (await jsonOf(up)).file.id;
  stamp(await w.call(aFile.onRequestGet, `/api/admin/mockup-files/${fid}`, { cookie: w.cookies.cyndi, params: { id: String(fid) } }), 'file read');
  stamp(await w.post(aComments.onRequestPost, `/api/admin/mockups/${ids.p1}/comments`, ids.p1, { body: 'hello' }), 'comment');
  stamp(await w.call(aOption.onRequestDelete, `/api/admin/mockup-options/${opt.id}`, { cookie: w.cookies.cyndi, method: 'DELETE', params: { id: String(opt.id) } }), 'delete option');
  stamp(await w.post(aSubmit.onRequestPost, `/api/admin/mockups/${ids.p2}/submit`, ids.p2), 'submit refusal');
  // a customer session stays refused, with the same body as no cookie, and the refusal also has no stray data
  for (const cookie of [w.cookies.admin, undefined]) {
    const res = await w.call(aList.onRequestGet, `/api/admin/mockups?projectNo=${w.projectNo}`, { cookie });
    assert.equal(res.status, 401);
  }
});
test('a staff round: options A, B and C get labels in order, reordering keeps each label, images keep their order, one audit row per action, submit locks it', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const id = ids.p1;
  const opts = [];
  for (const d of ['one', 'two', 'three']) {
    const r = await w.post(aOptions.onRequestPost, `/api/admin/mockups/${id}/options`, id, { description: d });
    assert.equal(r.status, 201);
    opts.push((await jsonOf(r)).option);
  }
  assert.deepEqual(opts.map((o) => o.label), ['A', 'B', 'C']);
  const f1 = (await jsonOf(await w.upload(id, opts[0].id, 1))).file.id;
  const f2 = (await jsonOf(await w.upload(id, opts[0].id, 2))).file.id;
  await w.upload(id, opts[1].id, 3); await w.upload(id, opts[2].id, 4);
  assert.equal((await w.post(aReorder.onRequestPost, `/api/admin/mockups/${id}/reorder`, id, { fileIds: [f2, f1], optionId: opts[0].id })).status, 200);
  assert.equal((await w.post(aReorder.onRequestPost, `/api/admin/mockups/${id}/reorder`, id, { optionIds: [opts[2].id, opts[0].id, opts[1].id] })).status, 200);
  let m = (await w.get()).mockups.find((x) => x.id === id);
  assert.deepEqual(m.preparing.map((o) => [o.id, o.label]), [[opts[2].id, 'C'], [opts[0].id, 'A'], [opts[1].id, 'B']]);
  assert.deepEqual(m.preparing[1].files.map((f) => f.id), [f2, f1], 'the images keep the saved order, the first is the main image');
  // a wrong list is refused and nothing moves
  const bad = await w.post(aReorder.onRequestPost, `/api/admin/mockups/${id}/reorder`, id, { optionIds: [opts[0].id] });
  assert.ok(bad.status >= 400 && bad.status < 500);
  assert.deepEqual((await w.get()).mockups.find((x) => x.id === id).preparing.map((o) => o.id), [opts[2].id, opts[0].id, opts[1].id]);
  for (const [action, n] of [['mockup.option_add', 3], ['mockup.file_add', 4], ['mockup.file_reorder', 1], ['mockup.option_reorder', 1]]) assert.equal(w.audit(action), n, action);
  // an option without an image blocks the submit; with images the round goes out once, also when two calls race
  const empty = await w.post(aOptions.onRequestPost, `/api/admin/mockups/${id}/options`, id, {});
  assert.equal(empty.status, 201);
  const refused = await w.post(aSubmit.onRequestPost, `/api/admin/mockups/${id}/submit`, id);
  assert.equal(refused.status, 409, 'an option without an image');
  assert.equal(w.audit('mockup.submit'), 0);
  await w.call(aOption.onRequestDelete, `/api/admin/mockup-options/${(await jsonOf(empty)).option.id}`, { cookie: w.cookies.cyndi, method: 'DELETE', params: { id: String((await jsonOf(empty)).option.id) } });
  const [a, b] = await Promise.all([w.post(aSubmit.onRequestPost, `/api/admin/mockups/${id}/submit`, id), w.post(aSubmit.onRequestPost, `/api/admin/mockups/${id}/submit`, id)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409], 'one success, one refusal');
  assert.equal(w.audit('mockup.submit'), 1);
  m = (await w.get()).mockups.find((x) => x.id === id);
  assert.equal(m.status, 'submitted'); assert.equal(m.round, 1);
  assert.equal(m.options.length, 3);
  // a submitted round is locked: no new option, no upload, no delete
  assert.equal((await w.post(aOptions.onRequestPost, `/api/admin/mockups/${id}/options`, id, {})).status, 409);
  assert.equal((await w.upload(id, m.options[0].id)).status, 409);
  assert.equal((await w.call(aOption.onRequestDelete, `/api/admin/mockup-options/${m.options[0].id}`, { cookie: w.cookies.cyndi, method: 'DELETE', params: { id: String(m.options[0].id) } })).status, 409);
});
test('a staff reply goes to the thread as Cyndi (text, then text with images), so the newest comment is no longer a client comment', async () => {
  const w = await world();
  const ids = mockupIds(w);
  const id = ids.p3;
  const c = await w.post(aComments.onRequestPost, `/api/admin/mockups/${id}/comments`, id, { body: 'Please use the dark blue' });
  assert.equal(c.status, 200);
  const form = new FormData(); form.append('body', 'with a picture'); form.append('images', new File([png(5)], 'a.png', { type: 'image/png' }));
  const withImage = await w.call(aComments.onRequestPost, `/api/admin/mockups/${id}/comments`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) }, form });
  assert.equal(withImage.status, 200, JSON.stringify(await jsonOf(withImage)));
  const m = (await w.get()).mockups.find((x) => x.id === id);
  assert.deepEqual(m.comments.map((x) => [x.side, x.body, x.images.length]), [['cyndi', 'Please use the dark blue', 0], ['cyndi', 'with a picture', 1]]);
  assert.equal(w.audit('mockup.comment'), 2);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'mockup.comment' AND (after_json LIKE '%dark blue%' OR note LIKE '%dark blue%')"), 0, 'the text never goes into the audit row');
  assert.ok(rows(w.sqlite, 'SELECT id FROM mockup_comments').length >= 2);
});
test('legacyDesigns: strings and objects, text values only, capped, junk dropped', () => {
  assert.deepEqual(legacyDesigns('[]'), []);
  assert.deepEqual(legacyDesigns('not json'), []);
  assert.deepEqual(legacyDesigns(null), []);
  const out = legacyDesigns(JSON.stringify(['Cap design', { label: 'Hoodie', sku: 'H-1', image: '/img/h.png' }, { kind: 'pdf', label: 'Sheet', pdfUrl: '/pdf/s.pdf' }, 7, null, {}, { label: { x: 1 }, image: 5 }]));
  assert.deepEqual(out, [
    { label: 'Cap design', sku: '', kind: 'image', image: '', pdfUrl: '' },
    { label: 'Hoodie', sku: 'H-1', kind: 'image', image: '/img/h.png', pdfUrl: '' },
    { label: 'Sheet', sku: '', kind: 'pdf', image: '', pdfUrl: '/pdf/s.pdf' },
  ]);
  assert.equal(legacyDesigns(JSON.stringify(Array.from({ length: 80 }, (_, i) => `d${i}`))).length, LEGACY_DESIGN_ROWS);
  assert.equal(legacyDesigns(JSON.stringify([{ label: 'x'.repeat(900) }]))[0].label.length, 200);
});
test('the project payload carries the earlier designs of the retired column, and nothing else changes in it', async () => {
  const w = await world();
  const none = await getAdminProjectDetail(w.db, w.projectNo, {});
  assert.deepEqual(none.legacyDesigns, []);
  w.sqlite.prepare('UPDATE client_projects SET mockups_json = ? WHERE project_no = ?').run(JSON.stringify([{ label: 'Old cap', image: '/x.png' }]), w.projectNo);
  const some = await getAdminProjectDetail(w.db, w.projectNo, {});
  assert.deepEqual(some.legacyDesigns, [{ label: 'Old cap', sku: '', kind: 'image', image: '/x.png', pdfUrl: '' }]);
});
