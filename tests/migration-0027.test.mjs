// Migration 0027 (mockup design options): A table, B columns, C backfill (every design becomes option "A", approved ones get the
// pick), D triggers. Fresh chain, production-like mockups, replay, run-time schema, and the admin option routes over HTTP.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/migration-0027.test.mjs   Every name and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOneByOne, applyWhole, readMigration, snapshot, verificationRows } from './helpers/apply-migration.mjs';
import { MIGRATIONS_0027, applyNewFlow, d1, rows, selSqlite } from './helpers/selection-fixture.mjs';
import { MOCKUP_OPTIONS_DDL, MOCKUP_OPTION_COLUMNS, ensureMockupSchema } from '../functions/_lib/selection-schema.js';
import { gate2ConditionSql } from '../functions/_lib/mockup-sql.js';
import { asAdminA, count, mockupIds, mockupRow, mockupWorld, png, submitDesign } from './helpers/mockup-fixture.mjs';
import { approveMockup, getMockup } from '../functions/_lib/mockups.js';
import { formOf, httpWorld, jsonOf } from './helpers/mockup-http-fixture.mjs';
import * as aOptions from '../functions/api/admin/mockups/[id]/options.js';
import * as aOption from '../functions/api/admin/mockup-options/[id].js';
import * as aFiles from '../functions/api/admin/mockups/[id]/files.js';
import * as aReorder from '../functions/api/admin/mockups/[id]/reorder.js';
import * as aSubmit from '../functions/api/admin/mockups/[id]/submit.js';
import * as cApprove from '../functions/api/client/mockups/[id]/approve.js';
import * as cPick from '../functions/api/client/mockups/[id]/pick.js';
import * as cUnapprove from '../functions/api/client/mockups/[id]/unapprove.js';
const allOk = (r) => r.length > 0 && r.every((x) => x.found === x.expected);

test('0027 A, B, C, D on a fresh chain: every verification row matches; A, C and D replay without a change; B only reports duplicates', () => {
  const sqlite = selSqlite({ E: true, F: true, G: true, P: false });
  applyNewFlow(sqlite, { F: false, G: false }); // 0025, 0026, 0027 A + B
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0027.A)));
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0027.B)));
  applyWhole(sqlite, MIGRATIONS_0027.C);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0027.C)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0027.C)));
  applyWhole(sqlite, MIGRATIONS_0027.D);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0027.D)));
  const done = snapshot(sqlite);
  applyWhole(sqlite, MIGRATIONS_0027.A); applyWhole(sqlite, MIGRATIONS_0027.D);
  for (const r of applyOneByOne(sqlite, MIGRATIONS_0027.B)) assert.match(r.error || '', /duplicate column name/i);
  assert.equal(snapshot(sqlite), done);
  // the 0022 D check of the file trigger still finds its edge in the 0027 text
  assert.ok(allOk(verificationRows(sqlite, '0022b_mockup_images_after_deploy.sql')));
});

test('0027 C on production-like designs: one option A per mockup and round, files attached, approved mockups get their pick, Gate 2 unchanged, nothing else changes', async () => {
  // designs made with the code before options: build them with the current code, then strip the option data the way 0027 C finds it
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  const a1 = await submitDesign(w, ids.p1, { n: 1, files: 2 });
  await approveMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, contentHash: a1.contentHash });
  await submitDesign(w, ids.p3, { n: 3 });
  await w.db.prepare("INSERT INTO mockup_files (mockup_id, label, r2_key, content_type, size_bytes, sha256, round, uploaded_by, created_at, position) VALUES (?1, '', 'k-prep', 'image/png', 5, ?2, NULL, 'x', 't', 1)").bind(ids.p5, 'b'.repeat(64)).run();
  for (const t of ['trg_mockup_options_ins', 'trg_mockup_options_upd', 'trg_mockup_options_del', 'trg_mockup_files_option', 'trg_mockup_files_option_upd', 'trg_mockups_pick_valid', 'trg_mockups_pick_required', 'trg_mockup_files_frozen_upd']) w.sqlite.exec(`DROP TRIGGER IF EXISTS ${t}`);
  w.sqlite.exec('UPDATE mockup_files SET option_id = NULL; UPDATE mockups SET picked_option_id = NULL, picked_by = NULL, picked_at = NULL; DELETE FROM mockup_options;');
  const sheet = w.sqlite.prepare('SELECT revision, content_hash FROM selection_sheets').get();
  const filesBefore = JSON.stringify(rows(w.sqlite, 'SELECT id, mockup_id, r2_key, sha256, round, position FROM mockup_files ORDER BY id'));
  const mockupsBefore = JSON.stringify(rows(w.sqlite, 'SELECT id, status, round, content_hash, lines_hash, decided_by, decided_at FROM mockups ORDER BY id'));
  applyWhole(w.sqlite, MIGRATIONS_0027.C);
  assert.ok(allOk(verificationRows(w.sqlite, MIGRATIONS_0027.C)), JSON.stringify(verificationRows(w.sqlite, MIGRATIONS_0027.C)));
  assert.deepEqual(rows(w.sqlite, 'SELECT mockup_id, round, label, created_by FROM mockup_options ORDER BY mockup_id, round').map((r) => ({ ...r })),
    [{ mockup_id: ids.p1, round: 1, label: 'A', created_by: 'system' }, { mockup_id: ids.p3, round: 1, label: 'A', created_by: 'system' }, { mockup_id: ids.p5, round: null, label: 'A', created_by: 'system' }]);
  assert.equal(count(w.sqlite, 'mockup_files', 'option_id IS NULL'), 0);
  const p1 = mockupRow(w, ids.p1);
  assert.equal(p1.picked_option_id, w.sqlite.prepare('SELECT id FROM mockup_options WHERE mockup_id = ? AND round = 1').get(ids.p1).id);
  assert.deepEqual([p1.picked_by, p1.picked_at], [p1.decided_by, p1.decided_at]);
  assert.equal(mockupRow(w, ids.p3).picked_option_id, null, 'a submitted design is not picked');
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT id, mockup_id, r2_key, sha256, round, position FROM mockup_files ORDER BY id')), filesBefore);
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT id, status, round, content_hash, lines_hash, decided_by, decided_at FROM mockups ORDER BY id')), mockupsBefore);
  // replay: no change; then D
  const once = snapshot(w.sqlite);
  applyWhole(w.sqlite, MIGRATIONS_0027.C);
  assert.equal(snapshot(w.sqlite), once);
  applyWhole(w.sqlite, MIGRATIONS_0027.D);
  assert.ok(allOk(verificationRows(w.sqlite, MIGRATIONS_0027.D)));
  // the client view: option A with the files, the pick shown; Gate 2 SQL agrees
  const v = await getMockup(w.db, { ...asAdminA(), mockupId: ids.p1 });
  assert.deepEqual(v.options.map((o) => [o.label, o.files.length]), [['A', 2]]);
  assert.equal(v.pickedOptionId, p1.picked_option_id);
  const gate = () => w.sqlite.prepare(`SELECT ${gate2ConditionSql('?1', '?2', '?3')} AS ok`).get(w.projectNo, sheet.revision, sheet.content_hash).ok;
  assert.equal(gate(), 0, 'p3 and p5 are not approved yet');
  // D refuses the pick of an option of another mockup and an approve without pick on a round with options
  const other = w.sqlite.prepare('SELECT id FROM mockup_options WHERE mockup_id = ?').get(ids.p3).id;
  assert.throws(() => w.sqlite.prepare('UPDATE mockups SET picked_option_id = ? WHERE id = ?').run(other, ids.p1), /MOCKUP_PICK_INVALID/);
  assert.throws(() => w.sqlite.prepare("UPDATE mockups SET status = 'approved', decided_by = 6, decided_at = 't' WHERE id = ?").run(ids.p3), /MOCKUP_PICK_REQUIRED/);
  assert.throws(() => w.sqlite.prepare("UPDATE mockup_options SET description = 'x' WHERE mockup_id = ? AND round = 1").run(ids.p1), /MOCKUP_OPTION_LOCKED/);
  assert.throws(() => w.sqlite.prepare("DELETE FROM mockup_options WHERE mockup_id = ?").run(ids.p1), /MOCKUP_OPTION_LOCKED/);
  assert.throws(() => w.sqlite.prepare("INSERT INTO mockup_options (mockup_id, round, label, created_by, created_at) VALUES (?, 1, 'B', 'x', 't')").run(ids.p3), /MOCKUP_OPTION_LOCKED/);
});

test('0027: the run-time schema creates the same table and columns; the constants match the files', async () => {
  const viaCode = selSqlite({ A: false, B: false, C: false, D: false });
  await ensureMockupSchema(d1(viaCode));
  const viaFiles = selSqlite({ F: true });
  const cols = (db, t) => db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS d, pk FROM pragma_table_info('${t}') ORDER BY name`).all();
  assert.deepEqual(cols(viaCode, 'mockup_options'), cols(viaFiles, 'mockup_options'));
  for (const [t, c] of MOCKUP_OPTION_COLUMNS) assert.ok(cols(viaCode, t).some((x) => x.name === c), `${t}.${c}`);
  const squash = (x) => x.replace(/\s+/g, '');
  for (const ddl of MOCKUP_OPTIONS_DDL) assert.ok(squash(readMigration(MIGRATIONS_0027.A)).includes(squash(ddl)), ddl.slice(0, 50));
  for (const [t, c, def] of MOCKUP_OPTION_COLUMNS) assert.ok(readMigration(MIGRATIONS_0027.B).includes(`ALTER TABLE ${t} ADD COLUMN ${c} ${def};`));
  for (const f of Object.values(MIGRATIONS_0027)) {
    for (const line of readMigration(f).split('\n').filter((l) => l.includes('--remote'))) assert.match(line, /Never use/, f);
  }
  assert.match(readMigration(MIGRATIONS_0027.D), /ROLLBACK/);
});

test('admin option routes over HTTP: add options, upload per option, reorder options, edit and delete in preparation, submit; the client picks with optionId', async () => {
  const w = await httpWorld();
  const id = mockupIds(w).p1;
  const call = (mod, method, path, extra) => w.call(mod, path, { cookie: w.cookies.cyndi, method, ...extra });
  const add = async (description) => jsonOf(await call(aOptions.onRequestPost, 'POST', `/api/admin/mockups/${id}/options`, { params: { id: String(id) }, body: { description } }));
  const a = (await add('Navy')).option; const b = (await add('White')).option;
  assert.deepEqual([a.label, b.label], ['A', 'B']);
  assert.equal((await w.call(aOptions.onRequestPost, `/api/admin/mockups/${id}/options`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(id) }, body: {} })).status, 401, 'a client cookie is not Cyndi');
  const upload = (optionId, n) => w.call(aFiles.onRequestPost, `/api/admin/mockups/${id}/files`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) }, form: (() => { const f = formOf(png(n)); if (optionId) f.append('optionId', String(optionId)); return f; })() });
  assert.equal((await jsonOf(await upload(null, 1))).code, 'OPTION_REQUIRED');
  assert.equal((await upload(a.id, 2)).status, 201);
  assert.equal((await upload(b.id, 3)).status, 201);
  const c = (await add('')).option;
  assert.equal((await call(aOption.onRequestPut, 'PUT', `/api/admin/mockup-options/${b.id}`, { params: { id: String(b.id) }, body: { description: 'White, small logo' } })).status, 200);
  assert.equal((await call(aOption.onRequestDelete, 'DELETE', `/api/admin/mockup-options/${c.id}`, { params: { id: String(c.id) } })).status, 200);
  assert.equal((await call(aReorder.onRequestPost, 'POST', `/api/admin/mockups/${id}/reorder`, { params: { id: String(id) }, body: { optionIds: [b.id, a.id] } })).status, 200);
  const sub = await jsonOf(await call(aSubmit.onRequestPost, 'POST', `/api/admin/mockups/${id}/submit`, { params: { id: String(id) } }));
  assert.equal(sub.mockup.round, 1);
  assert.equal((await call(aOption.onRequestPut, 'PUT', `/api/admin/mockup-options/${a.id}`, { params: { id: String(a.id) }, body: { description: 'late' } })).status, 409);
  const post = (mod, name, body, cookie = w.cookies.admin) => w.call(mod.onRequestPost, `/api/client/mockups/${id}/${name}`, { cookie, method: 'POST', params: { id: String(id) }, body });
  const pick = (optionId, cookie) => post(cPick, 'pick', { round: 1, contentHash: sub.mockup.contentHash, ...(optionId ? { optionId } : {}) }, cookie);
  const approve = (extra) => post(cApprove, 'approve', { round: 1, contentHash: sub.mockup.contentHash, ...extra });
  const unapprove = (cookie) => post(cUnapprove, 'unapprove', { round: 1 }, cookie);
  assert.equal((await jsonOf(await approve({}))).code, 'OPTION_REQUIRED', 'approve needs a pick first');
  assert.equal((await pick(null)).status, 400, 'pick names the option');
  assert.equal((await pick(a.id, w.cookies.designer)).status, 403, 'a designer cannot pick');
  const ok = await pick(a.id);
  assert.equal(ok.status, 200, JSON.stringify(await jsonOf(ok)));
  const okBody = await jsonOf(ok);
  assert.equal(okBody.mockup.pickedOptionId, a.id); assert.equal(okBody.mockup.status, 'submitted', 'a pick is not an approval');
  assert.equal((await pick(b.id)).status, 200, 'the pick can change any number of times');
  assert.equal((await approve({})).status, 200);
  assert.equal((await unapprove(w.cookies.designer)).status, 403);
  const un = await unapprove();
  assert.equal(un.status, 200); assert.equal((await jsonOf(un)).mockup.status, 'submitted');
  assert.equal((await approve({ optionId: b.id })).status, 200);
  const again = await pick(a.id);
  assert.equal(again.status, 200); assert.equal((await jsonOf(again)).mockup.status, 'submitted', 'picking another option takes the approval back');
});
