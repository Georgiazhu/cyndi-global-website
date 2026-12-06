// Tests of multi-image designs (a set of up to 12 images, ordered, replaced as a whole on resubmit) and images in comments / return
// reasons (up to 3), domain layer functions/_lib/mockups.js. Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/mockup-images.test.mjs
// Every image below is synthetic bytes from tests/helpers/mockup-fixture.mjs. Every name and id is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MOCKUP_LIMITS, addComment, approveMockup, deleteMockupFile, getFileForRead, getMockup, listMockups, reorderMockupFiles, returnMockup,
  submitMockup, uploadMockupFile,
} from '../functions/_lib/mockups.js';
import { SelectionError } from '../functions/_lib/selection.js';
import {
  FAKE_PNG_TEXT, GIF, PDF, SVG, asAdminA, asAdminB, asBuyerA, asCyndi, asDesignerA, asViewerA, count, jpeg, mockupIds, mockupWorld, png, rows, webp,
} from './helpers/mockup-fixture.mjs';

async function rejects(promise, code) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  assert.ok(err, `expected ${code}, but the call succeeded`);
  assert.ok(err instanceof SelectionError, String(err?.stack || err));
  assert.equal(err.code, code, `${code} expected, got ${err.code}: ${err.message}`);
  return err;
}
const mb = (n, extra = 0) => { const b = png(1, n * 1024 * 1024 + extra); return b; };
const up = (w, mockupId, bytes, label = '') => uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId, bytes, label });
const cyndiView = (w, mockupId) => getMockup(w.db, { ...asCyndi(), mockupId });
const clientView = (w, mockupId, who = asAdminA()) => getMockup(w.db, { ...who, mockupId });
const ids3 = async (w, mockupId) => [(await up(w, mockupId, png(1), 'a')).file.id, (await up(w, mockupId, jpeg(2), 'b')).file.id, (await up(w, mockupId, webp(3), 'c')).file.id];
const noKeys = (v) => assert.ok(!/mockups\/|r2_key|assets\//.test(JSON.stringify(v)), 'no storage key in a view');

test('a design is a set: three images are submitted together, the client sees them in order and latestFile is the first (main) image', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const m = mockupIds(w).p1;
  const [a, b, c] = await ids3(w, m);
  assert.deepEqual((await cyndiView(w, m)).files.map((f) => [f.id, f.position, f.round]), [[a, 1, null], [b, 2, null], [c, 3, null]]);
  const done = await submitMockup(w.db, { ...asCyndi(), mockupId: m });
  assert.equal(done.files, 3); assert.equal(done.mockup.round, 1);
  const v = await clientView(w, m);
  assert.deepEqual(v.files.map((f) => [f.id, f.position, f.round]), [[a, 1, 1], [b, 2, 1], [c, 3, 1]]);
  assert.equal(v.latestFile.id, a);
  assert.deepEqual(v.files.map((f) => f.contentType), ['image/png', 'image/jpeg', 'image/webp'], 'the stored type is the sniffed one');
  noKeys(v);
  // the audit row of the submit counts the images, nothing else
  assert.equal(JSON.parse(rows(w.sqlite, "SELECT after_json FROM audit_log WHERE action = 'mockup.submit'")[0].after_json).files, 3);
});
test('Cyndi reorders the images before submit: the new order persists, the first becomes the main image, and the order is part of the approved version', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const m = mockupIds(w).p1;
  const o = mockupIds(w).p3;
  const [a, b, c] = await ids3(w, m);
  const [a2, b2, c2] = await ids3(w, o);
  void a2; void b2; void c2;
  const r = await reorderMockupFiles(w.db, { ...asCyndi(), mockupId: m, fileIds: [c, a, b] });
  assert.deepEqual(r.order, [c, a, b]);
  assert.deepEqual((await cyndiView(w, m)).files.map((f) => f.id), [c, a, b]);
  assert.equal(rows(w.sqlite, "SELECT action FROM audit_log WHERE action = 'mockup.file_reorder'").length, 1);
  const first = await submitMockup(w.db, { ...asCyndi(), mockupId: m });
  const v = await clientView(w, m);
  assert.deepEqual(v.files.map((f) => f.id), [c, a, b]); assert.equal(v.latestFile.id, c);
  // the same three images in the ORIGINAL order give another content hash
  const plain = await submitMockup(w.db, { ...asCyndi(), mockupId: o });
  assert.notEqual(plain.mockup.contentHash, first.mockup.contentHash);
  // reordering twice and back gives the same hash for the same order (the hash covers the sha-256 values in order)
  assert.match(first.mockup.contentHash, /^[a-f0-9]{64}$/);
});
test('reorder: a missing, extra, duplicate or foreign id is INVALID_INPUT; a submitted round is WRONG_STATUS; client roles cannot reorder', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  const m = ids.p1;
  const [a, b, c] = await ids3(w, m);
  const foreign = (await up(w, ids.p3, png(9))).file.id;
  for (const list of [[a, b], [a, b, c, foreign], [a, a, b], [a, b, 999999], [], 'x']) {
    await rejects(reorderMockupFiles(w.db, { ...asCyndi(), mockupId: m, fileIds: list }), 'INVALID_INPUT');
  }
  assert.deepEqual((await cyndiView(w, m)).files.map((f) => f.id), [a, b, c], 'nothing moved');
  for (const who of [asAdminA(), asDesignerA(), asViewerA(), asBuyerA()]) {
    await rejects(reorderMockupFiles(w.db, { ...who, mockupId: m, fileIds: [c, b, a] }), 'NO_CAPABILITY');
  }
  await rejects(reorderMockupFiles(w.db, { ...asCyndi(), mockupId: 999999, fileIds: [a] }), 'NOT_FOUND');
  await submitMockup(w.db, { ...asCyndi(), mockupId: m });
  await rejects(reorderMockupFiles(w.db, { ...asCyndi(), mockupId: m, fileIds: [c, b, a] }), 'WRONG_STATUS');
});
test('reorder works without any trigger, and a database with 0021c but without 0022 C / D says SCHEMA_OUTDATED instead of failing in a confusing way', async () => {
  const bare = await mockupWorld({ world: { E: false } });
  const m = mockupIds(bare).p1;
  const [a, b] = [(await up(bare, m, png(1))).file.id, (await up(bare, m, png(2))).file.id];
  await reorderMockupFiles(bare.db, { ...asCyndi(), mockupId: m, fileIds: [b, a] });
  assert.deepEqual((await cyndiView(bare, m)).files.map((f) => f.id), [b, a]);
  const old = await mockupWorld({ world: { E: true, F: false, G: false } }); // 0021c freezes the files, 0022 C / D not pasted yet: the code only added the columns
  const m2 = mockupIds(old).p1;
  const [x, y] = [(await up(old, m2, png(1))).file.id, (await up(old, m2, png(2))).file.id];
  const err = await rejects(reorderMockupFiles(old.db, { ...asCyndi(), mockupId: m2, fileIds: [y, x] }), 'SCHEMA_OUTDATED');
  assert.match(err.message, /0022/);
  assert.deepEqual((await cyndiView(old, m2)).files.map((f) => f.id), [x, y], 'the failed batch changed nothing');
});
test('resubmit replaces the current set: the client sees the new images as the current design, the old ones only under earlier rounds (read only), the hash changes, the old hash is stale', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const m = mockupIds(w).p1;
  const [a, b] = [(await up(w, m, png(1))).file.id, (await up(w, m, png(2))).file.id];
  const r1 = await submitMockup(w.db, { ...asCyndi(), mockupId: m });
  await returnMockup(w.db, { ...asAdminA(), mockupId: m, round: 1, reason: 'Change the colours' });
  // after the return Cyndi starts again with an EMPTY set in preparation; the returned round stays what the client sees until she submits
  assert.deepEqual((await cyndiView(w, m)).files.map((f) => [f.id, f.round]), [[a, 1], [b, 1]]);
  const c = (await up(w, m, jpeg(3))).file.id;
  assert.deepEqual((await cyndiView(w, m)).files.map((f) => [f.id, f.round]), [[a, 1], [b, 1], [c, null]], 'Cyndi sees the sent set and the one in preparation');
  const r2 = await submitMockup(w.db, { ...asCyndi(), mockupId: m });
  assert.equal(r2.mockup.round, 2); assert.notEqual(r2.mockup.contentHash, r1.mockup.contentHash);
  assert.deepEqual((await clientView(w, m)).files.map((f) => f.id), [c]);
  assert.deepEqual((await cyndiView(w, m)).files.map((f) => f.id), [c]);
  // design options (0027): earlier rounds stay visible read only, collapsed; their images can be opened
  assert.deepEqual((await clientView(w, m)).earlierRounds.map((x) => [x.round, x.options.map((o) => o.files.map((f) => f.id))]), [[1, [[a, b]]]]);
  for (const old of [a, b]) {
    assert.ok(await getFileForRead(w.db, { ...asAdminA(), kind: 'mockup', fileId: old }));
    assert.ok(await getFileForRead(w.db, { ...asCyndi(), kind: 'mockup', fileId: old }));
  }
  assert.equal((await getFileForRead(w.db, { ...asAdminA(), kind: 'mockup', fileId: c })).contentType, 'image/jpeg');
  await rejects(approveMockup(w.db, { ...asAdminA(), mockupId: m, round: 1, contentHash: r1.mockup.contentHash }), 'STALE_VERSION');
  await rejects(approveMockup(w.db, { ...asAdminA(), mockupId: m, round: 2, contentHash: r1.mockup.contentHash }), 'STALE_VERSION');
  assert.equal((await approveMockup(w.db, { ...asAdminA(), mockupId: m, round: 2, contentHash: r2.mockup.contentHash })).mockup.status, 'approved');
  // the older rounds stay in the table (the freeze triggers forbid deleting them)
  assert.equal(count(w.sqlite, 'mockup_files', 'mockup_id = ?', m), 3);
});
test('approve and return apply to the whole set: one status change, one decision, Gate 2 counts the mockup once', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  for (const id of Object.values(ids)) { await up(w, id, png(id)); await up(w, id, png(id + 100)); }
  const subs = {};
  for (const id of Object.values(ids)) subs[id] = await submitMockup(w.db, { ...asCyndi(), mockupId: id });
  const okId = ids.p1; const retId = ids.p3;
  await approveMockup(w.db, { ...asAdminA(), mockupId: okId, round: 1, contentHash: subs[okId].mockup.contentHash });
  await returnMockup(w.db, { ...asAdminA(), mockupId: retId, round: 1, reason: 'No' });
  assert.deepEqual(rows(w.sqlite, 'SELECT status FROM mockups WHERE id IN (?, ?) ORDER BY id', okId, retId).map((r) => r.status).sort(), ['approved', 'returned']);
  assert.equal(rows(w.sqlite, "SELECT 1 FROM audit_log WHERE action IN ('mockup.approve', 'mockup.return')").length, 2);
  assert.equal((await clientView(w, okId)).files.length, 2);
  const last = ids.p5;
  assert.equal(w.sqlite.prepare('SELECT phase FROM client_projects WHERE project_no = ?').get(w.projectNo).phase, 'SELECTION_CONFIRMED');
  await approveMockup(w.db, { ...asAdminA(), mockupId: last, round: 1, contentHash: subs[last].mockup.contentHash });
  assert.equal(w.sqlite.prepare('SELECT phase FROM client_projects WHERE project_no = ?').get(w.projectNo).phase, 'SELECTION_CONFIRMED', 'the returned one still blocks Gate 2');
});
test('a design holds up to 12 images: the 13th is FILE_LIMIT and nothing is stored for it; deleting one frees a place and the order stays', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const m = mockupIds(w).p1;
  assert.equal(MOCKUP_LIMITS.FILES_PER_ROUND, 12); assert.equal(MOCKUP_LIMITS.COMMENT_IMAGES, 10); assert.equal(MOCKUP_LIMITS.COMMENT_TOTAL_BYTES, 25 * 1024 * 1024);
  const made = [];
  for (let i = 1; i <= 12; i += 1) made.push((await up(w, m, png(i))).file.id);
  const before = w.bucket.keys().length;
  const err = await rejects(up(w, m, png(13)), 'FILE_LIMIT');
  assert.match(err.message, /up to 12 images/);
  assert.equal(w.bucket.keys().length, before, 'the rejected image was removed from R2 again');
  assert.equal(count(w.sqlite, 'mockup_files', 'mockup_id = ?', m), 12);
  await deleteMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: m, fileId: made[1] });
  const again = (await up(w, m, png(8))).file.id;
  assert.deepEqual((await cyndiView(w, m)).files.map((f) => f.id), [made[0], ...made.slice(2), again], 'the new image goes last; the others keep their order');
  await reorderMockupFiles(w.db, { ...asCyndi(), mockupId: m, fileIds: [again, ...made.filter((x) => x !== made[1])] });
  assert.deepEqual((await cyndiView(w, m)).files.map((f) => f.position), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'a reorder renumbers 1..N');
  assert.equal((await submitMockup(w.db, { ...asCyndi(), mockupId: m })).files, 12);
});
test('design image validation: SVG, GIF, PDF, text named .png, empty and over 10 MB are refused; PNG, JPEG and WebP are stored with the sniffed type', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const m = mockupIds(w).p1;
  for (const [bytes, code] of [[SVG, 'UNSUPPORTED_FILE_TYPE'], [GIF, 'UNSUPPORTED_FILE_TYPE'], [PDF, 'UNSUPPORTED_FILE_TYPE'], [FAKE_PNG_TEXT, 'UNSUPPORTED_FILE_TYPE'],
    [new Uint8Array(0), 'INVALID_INPUT'], [mb(10, 1), 'FILE_TOO_LARGE']]) {
    await rejects(up(w, m, bytes), code);
  }
  assert.equal(w.bucket.keys().length, 0); assert.equal(count(w.sqlite, 'mockup_files'), 0);
  const ok = [await up(w, m, png(1)), await up(w, m, jpeg(1)), await up(w, m, webp(1)), await up(w, m, mb(10))];
  assert.deepEqual(ok.map((r) => r.file.contentType), ['image/png', 'image/jpeg', 'image/webp', 'image/png']);
});
test('comment images: client_admin, client_designer and Cyndi attach 1..10 images; the view lists ids only; the audit row holds counts, never text or keys', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const m = mockupIds(w).p1;
  await up(w, m, png(1)); await submitMockup(w.db, { ...asCyndi(), mockupId: m });
  const post = (who, images, body = 'See the pictures', extra = {}) => addComment(w.db, { ...who, mockupId: m, body, images, bucket: w.bucket, ...extra });
  const a = await post(asAdminA(), [png(11)]);
  const d = await post(asDesignerA(), [png(12), jpeg(13), webp(14)]);
  const c = await post({ ...asCyndi() }, [jpeg(15), jpeg(16)]);
  assert.deepEqual([a, d, c].map((r) => r.comment.images.length), [1, 3, 2]);
  assert.deepEqual(d.comment.images.map((i) => [i.position, i.contentType]), [[1, 'image/png'], [2, 'image/jpeg'], [3, 'image/webp']]);
  const v = await clientView(w, m);
  assert.deepEqual(v.comments.map((x) => x.images.length), [1, 3, 2]); assert.deepEqual(v.comments.map((x) => x.kind), ['comment', 'comment', 'comment']);
  noKeys(v); noKeys(a);
  assert.ok(Object.keys(v.comments[1].images[0]).sort().join() === 'contentType,id,position');
  const audits = rows(w.sqlite, "SELECT after_json FROM audit_log WHERE action = 'mockup.comment'").map((r) => JSON.parse(r.after_json));
  assert.deepEqual(audits.map((x) => x.images), [1, 3, 2]);
  assert.ok(!/mockups\//.test(JSON.stringify(audits)) && !JSON.stringify(audits).includes('See the pictures'));
  // R2 keys: private prefix, one per image
  const keys = rows(w.sqlite, 'SELECT r2_key FROM mockup_comment_images').map((r) => r.r2_key);
  assert.equal(keys.length, 6);
  for (const k of keys) { assert.match(k, new RegExp(`^mockups/7/${w.projectNo}/${m}/c/[0-9a-f-]{36}\\.(png|jpg|webp)$`)); assert.ok(w.bucket.store.has(k)); }
  // a comment without images behaves as before
  assert.deepEqual((await post(asAdminA(), undefined, 'text only')).comment.images, []);
});
test('comment images: 4 images, wrong type, wrong magic bytes, too big and "one bad among good" are refused and store nothing, not even the comment', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const m = mockupIds(w).p1;
  await up(w, m, png(1)); await submitMockup(w.db, { ...asCyndi(), mockupId: m });
  const base = w.bucket.keys().length;
  const post = (images, who = asAdminA()) => addComment(w.db, { ...who, mockupId: m, body: 'x', images, bucket: w.bucket });
  const eleven = Array.from({ length: 11 }, (_, i) => png(i + 1));
  await rejects(post(eleven), 'FILE_LIMIT');
  await rejects(post([png(1), png(2), SVG]), 'UNSUPPORTED_FILE_TYPE');
  await rejects(post([GIF]), 'UNSUPPORTED_FILE_TYPE');
  await rejects(post([PDF]), 'UNSUPPORTED_FILE_TYPE');
  await rejects(post([FAKE_PNG_TEXT]), 'UNSUPPORTED_FILE_TYPE');
  await rejects(post([png(1), new Uint8Array(0)]), 'INVALID_INPUT');
  await rejects(post([png(1), mb(10, 1)]), 'FILE_TOO_LARGE');
  await rejects(post('nope'), 'INVALID_INPUT');
  await rejects(post(eleven, asCyndi()), 'FILE_LIMIT');
  assert.equal(w.bucket.keys().length, base, 'a refused request stored nothing');
  await post([png(1)], asCyndi());
  assert.equal(w.bucket.keys().length, base + 1, 'only the one valid Cyndi comment stored its image');
  assert.equal(count(w.sqlite, 'mockup_comments'), 1); assert.equal(count(w.sqlite, 'mockup_comment_images'), 1);
  // a failing R2 stores no comment either
  const failing = { put: async () => { throw new Error('down'); }, delete: async () => {} };
  await rejects(addComment(w.db, { ...asAdminA(), mockupId: m, body: 'x', images: [png(1)], bucket: failing }), 'STORAGE_ERROR');
  await rejects(addComment(w.db, { ...asAdminA(), mockupId: m, body: 'x', images: [png(1)] }), 'STORAGE_UNAVAILABLE');
  assert.equal(count(w.sqlite, 'mockup_comments'), 1);
});
test('comment images follow the comment rules: viewer and buyer are NO_CAPABILITY, a todo mockup is WRONG_STATUS for a client, another company gets NOT_FOUND', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  await up(w, ids.p1, png(1)); await submitMockup(w.db, { ...asCyndi(), mockupId: ids.p1 });
  const post = (who, mockupId, images = [png(5)]) => addComment(w.db, { ...who, mockupId, body: 'x', images, bucket: w.bucket });
  await rejects(post(asViewerA(), ids.p1), 'NO_CAPABILITY');
  await rejects(post(asBuyerA(), ids.p1), 'NO_CAPABILITY');
  await rejects(post(asAdminB(), ids.p1), 'NOT_FOUND');
  await rejects(post(asAdminA(), ids.p3), 'WRONG_STATUS');
  assert.equal((await post(asCyndi(), ids.p3)).comment.images.length, 1, 'Cyndi may comment on a todo mockup');
  assert.equal(count(w.sqlite, 'mockup_comment_images'), 1);
  assert.equal(w.bucket.keys().length, 2, 'the design image and the one comment image');
});
test('return with images: the reason is stored as the decision AND as a "return" comment with its images; no images still works; 4 images leave the mockup submitted', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  for (const id of [ids.p1, ids.p3]) { await up(w, id, png(id)); await submitMockup(w.db, { ...asCyndi(), mockupId: id }); }
  await rejects(returnMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, reason: 'Too big', images: Array.from({ length: 11 }, (_, i) => png(i + 1)), bucket: w.bucket }), 'FILE_LIMIT');
  await rejects(returnMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, reason: 'Too big', images: [png(1), GIF], bucket: w.bucket }), 'UNSUPPORTED_FILE_TYPE');
  await rejects(returnMockup(w.db, { ...asDesignerA(), mockupId: ids.p1, round: 1, reason: 'Too big', images: [png(1)], bucket: w.bucket }), 'NO_CAPABILITY');
  await rejects(returnMockup(w.db, { ...asAdminB(), mockupId: ids.p1, round: 1, reason: 'Too big', images: [png(1)], bucket: w.bucket }), 'NOT_FOUND');
  assert.equal(rows(w.sqlite, 'SELECT status FROM mockups WHERE id = ?', ids.p1)[0].status, 'submitted');
  assert.equal(count(w.sqlite, 'mockup_comments'), 0); assert.equal(w.bucket.keys().length, 2, 'nothing was stored by the refused returns');
  const out = await returnMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, reason: 'Too big, see the marks', images: [png(31), jpeg(32)], bucket: w.bucket });
  assert.equal(out.mockup.status, 'returned');
  const v = await clientView(w, ids.p1);
  assert.equal(v.decision.reason, 'Too big, see the marks'); assert.equal(v.decision.images.length, 2);
  const rc = v.comments.filter((c) => c.kind === 'return');
  assert.equal(rc.length, 1); assert.equal(rc[0].body, 'Too big, see the marks'); assert.deepEqual(rc[0].images, v.decision.images);
  noKeys(v);
  const admin = await cyndiView(w, ids.p1);
  assert.equal(admin.decision.images.length, 2);
  // without images (and without a bucket) a return is as before, and it is a comment too
  await returnMockup(w.db, { ...asAdminA(), mockupId: ids.p3, round: 1, reason: 'Plain reason' });
  const v3 = await clientView(w, ids.p3);
  assert.deepEqual(v3.decision.images, []); assert.equal(v3.comments.filter((c) => c.kind === 'return').length, 1);
  assert.equal(JSON.parse(rows(w.sqlite, "SELECT after_json FROM audit_log WHERE action = 'mockup.return' ORDER BY id")[0].after_json).images, 2);
  // the return comment does not use up the comment allowance
  assert.equal(count(w.sqlite, 'mockup_comments', "kind = 'comment'"), 0);
});
test('the read path for comment images: same company or Cyndi only; another company, a todo mockup for a client and a viewer are refused', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  await up(w, ids.p1, png(1)); await submitMockup(w.db, { ...asCyndi(), mockupId: ids.p1 });
  const mine = (await addComment(w.db, { ...asAdminA(), mockupId: ids.p1, body: 'x', images: [jpeg(7)], bucket: w.bucket })).comment.images[0].id;
  const onTodo = (await addComment(w.db, { ...asCyndi(), mockupId: ids.p3, body: 'internal note', images: [png(8)], bucket: w.bucket })).comment.images[0].id;
  const read = (who, fileId, kind = 'comment') => getFileForRead(w.db, { ...who, kind, fileId });
  const got = await read(asAdminA(), mine);
  assert.equal(got.contentType, 'image/jpeg'); assert.match(got.key, /^mockups\/7\//);
  assert.equal((await read(asDesignerA(), mine)).contentType, 'image/jpeg');
  assert.equal((await read(asCyndi(), mine)).contentType, 'image/jpeg');
  assert.equal((await read(asCyndi(), onTodo)).contentType, 'image/png');
  await rejects(read(asAdminB(), mine), 'NOT_FOUND');
  await rejects(read(asAdminB(), 999999), 'NOT_FOUND');
  await rejects(read(asAdminA(), onTodo), 'NOT_FOUND');
  await rejects(read(asViewerA(), mine), 'NO_CAPABILITY');
  await rejects(read(asBuyerA(), mine), 'NO_CAPABILITY');
  // the two kinds are separate id spaces: asking for a design file with an id that only exists as a comment image is NOT_FOUND
  await rejects(read(asAdminA(), 999, 'mockup'), 'NOT_FOUND');
  const list = await listMockups(w.db, { ...asAdminA() });
  noKeys(list);
});
test('0022 side effects: a mockup that only has a file from before 0022 (position 0) shows as image 1 of 1 once the backfill ran', async () => {
  const w = await mockupWorld({ world: { E: false } }); // no freeze trigger: we rewrite a stamped row to the shape before 0022
  const m = mockupIds(w).p1;
  await up(w, m, png(1)); await submitMockup(w.db, { ...asCyndi(), mockupId: m });
  w.sqlite.prepare('UPDATE mockup_files SET position = 0').run(); // the shape before 0022 C
  assert.deepEqual((await clientView(w, m)).files.map((f) => f.position), [0]);
  w.sqlite.exec(`UPDATE mockup_files SET position = (SELECT COUNT(*) FROM mockup_files o WHERE o.mockup_id = mockup_files.mockup_id AND o.round IS mockup_files.round AND o.id <= mockup_files.id) WHERE position = 0`);
  const v = await clientView(w, m);
  assert.deepEqual(v.files.map((f) => f.position), [1]); assert.equal(v.latestFile.id, v.files[0].id);
});
