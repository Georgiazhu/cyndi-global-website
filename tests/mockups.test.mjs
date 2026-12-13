// Tests of the steps 4-5 domain layer, functions/_lib/mockups.js (+ mockup-sql.js and the confirm batch of selection.js), phase 1:
// data model (migration 0021 A, 0021b, 0021c), one mockup per product created inside the confirmation (D33), reopen and
// re-confirmation (D35), Gate 2 (D34), stale approval, capabilities per role, client isolation, file rules, the authenticated read
// decision, audit content. No HTTP, no endpoint (phase 2). Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/mockups.test.mjs
// Every name, address and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROLES, ROLE_CAPS } from '../functions/_lib/capabilities.js';
import {
  MOCKUP_ERROR_CODES, MOCKUP_LIMITS, MockupError, addComment, approveMockup, assertGate2, deleteMockupFile, ensureMockupTodos, gate2ConditionSql,
  getFileForRead, getMockup, listAssets, listMockupTodos, listMockups, pickMockup, returnMockup, unapproveMockup, submitMockup, uploadAsset, uploadMockupFile,
  addMockupOption, deleteMockupOption, reorderMockupFiles, reorderMockupOptions, updateMockupOption,
} from '../functions/_lib/mockups.js';
import { createHash } from 'node:crypto';
import { listClientProjects } from '../functions/_lib/project-overview.js';
import {
  addLine, assertGate1, confirmSheet, createProject, ensureDraftSheet, removeLine, reopenSheet, SelectionError, updateLine,
  computeContentHash, publishShowcase, setShowcaseItems,
} from '../functions/_lib/selection.js';
import { ensureMockupSchema } from '../functions/_lib/selection-schema.js';
import { PRICE_KEY_RE, STOCK_KEY_RE } from '../functions/_lib/client-scope.js';
import { applyOneByOne, applyWhole, readMigration, snapshot, verificationRows } from './helpers/apply-migration.mjs';
import { MIGRATIONS_0021, MIGRATIONS_0025, T0, d1, selSqlite } from './helpers/selection-fixture.mjs';
import {
  ADMIN_A, CLIENT_A, CLIENT_B, CYNDI, FAKE_PNG_TEXT, GIF, PDF, SVG, asAdminA, asAdminB, asBuyerA, asClient, asCyndi,
  asDesignerA, asViewerA, caps, confirmNow, count, designAndApprove, fakeBucket, jpeg, mockupIds, mockupRow, mockupWorld, phaseOf, png,
  rows, sheetOf, submitDesign, webp,
} from './helpers/mockup-fixture.mjs';

const seen = new Set();
const allOk = (r) => r.length > 0 && r.every((x) => x.found === x.expected);
/** Await a promise that must reject with a MockupError / SelectionError of this code; records the code for the coverage test. */
async function rejects(promise, code, check) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  assert.ok(err, `expected ${code}, but the call succeeded`);
  assert.ok(err instanceof SelectionError, `expected a SelectionError/MockupError ${code}, got ${err?.stack || err}`);
  assert.equal(err.code, code, `${code} expected, got ${err.code}: ${err.message}`);
  assert.equal(typeof err.status, 'number');
  seen.add(code);
  if (check) check(err);
  return err;
}
const keysOf = (v, acc = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, acc));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { acc.add(k); keysOf(x, acc); }
  return acc;
};
const sqlThrows = (sqlite, sql, re, ...binds) => assert.throws(() => sqlite.prepare(sql).run(...binds), re, sql);

// =====================================================================================================
// Migration 0021 A / 0021b / 0021c
// =====================================================================================================
test('0021: A -> B -> C -> D -> 0021c succeed in order and every verification row matches (A has the new mockup tables)', () => {
  const sqlite = selSqlite({ A: false, B: false, C: false, D: false });
  applyWhole(sqlite, MIGRATIONS_0021.A);
  const a = verificationRows(sqlite, MIGRATIONS_0021.A);
  assert.ok(allOk(a), JSON.stringify(a));
  assert.equal(a.length, 5);
  assert.deepEqual(rows(sqlite, "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'mockup%' ORDER BY name").map((r) => r.name), ['mockup_comments', 'mockup_files', 'mockups']);
  assert.equal(count(sqlite, 'sqlite_master', "type = 'table' AND name = 'mockup_versions'"), 0);
  assert.equal(applyOneByOne(sqlite, MIGRATIONS_0021.B).filter((r) => r.error).length, 0);
  applyWhole(sqlite, MIGRATIONS_0021.C);
  applyWhole(sqlite, MIGRATIONS_0021.D);
  const d = verificationRows(sqlite, MIGRATIONS_0021.D);
  assert.ok(allOk(d)); assert.equal(d[0].found, 11);
  applyWhole(sqlite, MIGRATIONS_0021.E);
  const e = verificationRows(sqlite, MIGRATIONS_0021.E);
  assert.ok(allOk(e), JSON.stringify(e));
  assert.equal(e[0].found, 10);
  assert.equal(count(sqlite, 'sqlite_master', "type = 'trigger' AND name = 'trg_gate1_mockup'"), 1);
  assert.match(rows(sqlite, "SELECT sql FROM sqlite_master WHERE name = 'trg_gate1_mockup'")[0].sql, /BEFORE INSERT ON mockups/);
});
test('0021: replaying A, C, D and 0021c changes nothing; B only reports duplicate column name', () => {
  const sqlite = selSqlite({ E: true, P: false }); // before 0025 (after 0025 C the 0021 line index no longer applies)
  const before = snapshot(sqlite);
  for (let i = 0; i < 2; i += 1) {
    applyWhole(sqlite, MIGRATIONS_0021.A);
    applyWhole(sqlite, MIGRATIONS_0021.C);
    applyWhole(sqlite, MIGRATIONS_0021.D);
    applyWhole(sqlite, MIGRATIONS_0021.E);
    assert.equal(snapshot(sqlite), before, `replay #${i + 1}`);
  }
  for (const r of applyOneByOne(sqlite, MIGRATIONS_0021.B)) assert.match(r.error || '', /duplicate column name/i, r.sql);
  assert.equal(snapshot(sqlite), before);
});
test('0021c: the files say what they are (re-runnable, ten triggers, rollback block, no --remote, 5-term verification)', () => {
  const sql = readMigration(MIGRATIONS_0021.E);
  const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.equal((code.match(/CREATE TRIGGER IF NOT EXISTS/g) || []).length, 10);
  assert.equal((code.match(/CREATE TRIGGER/g) || []).length, 10, 'nothing but IF NOT EXISTS triggers');
  assert.equal((sql.match(/DROP TRIGGER IF EXISTS/g) || []).length, 10);
  for (const name of code.match(/trg_\w+/g)) assert.ok(sql.includes(`DROP TRIGGER IF EXISTS ${name};`), `rollback drops ${name}`);
  for (const line of sql.split('\n').filter((l) => l.includes('--remote'))) assert.match(line, /Never use/);
  assert.match(sql, /RE-RUNNABLE/);
  // the A file carries the warning for a local database that still has the old tables
  assert.match(readMigration(MIGRATIONS_0021.A), /reset-local-mockup-tables\.sql/);
  // D (0021b) must still contain exactly the Gate 1 trigger for mockups and none of the 0021c ones
  const d = readMigration(MIGRATIONS_0021.D);
  assert.match(d, /CREATE TRIGGER IF NOT EXISTS trg_gate1_mockup\s+BEFORE INSERT ON mockups/);
  assert.doesNotMatch(d, /trg_mockups_edges|trg_mockup_files/);
});
test('0021c: dropping the rollback block removes the ten triggers and re-pasting installs them again', () => {
  const sqlite = selSqlite({ E: true });
  const drops = readMigration(MIGRATIONS_0021.E).split('\n').filter((l) => /^--\s+DROP TRIGGER/.test(l)).map((l) => l.replace(/^--\s+/, ''));
  assert.equal(drops.length, 10);
  for (const sql of drops) sqlite.exec(sql);
  assert.equal(verificationRows(sqlite, MIGRATIONS_0021.E)[0].found, 0);
  assert.equal(count(sqlite, 'sqlite_master', "type = 'trigger' AND name = 'trg_gate1_mockup'"), 1, '0021b is not touched by the 0021c rollback');
  applyWhole(sqlite, MIGRATIONS_0021.E);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0021.E)));
});
test('0021c: the one-time phase check moves a MOCKUP_APPROVED project whose Gate 2 does not hold back to SELECTION_CONFIRMED, once', async () => {
  const w = await mockupWorld({ world: { E: false } });
  const ids = mockupIds(w);
  // the old client confirmMockup could do this: phase says approved, but one mockup is still a todo
  await designAndApprove(w, ids.p1); await designAndApprove(w, ids.p3);
  w.sqlite.prepare("UPDATE client_projects SET phase = 'MOCKUP_APPROVED', stage = 3 WHERE project_no = ?").run(w.projectNo);
  assert.equal(verificationRows(w.sqlite, MIGRATIONS_0021.E).find((r) => /Gate 2/.test(r.check_name)).found, 1);
  // a project that DOES satisfy Gate 2 is left alone
  const ok = await mockupWorld({ world: { E: false } });
  for (const id of Object.values(mockupIds(ok))) await designAndApprove(ok, id);
  assert.equal(phaseOf(ok), 'MOCKUP_APPROVED');
  applyWhole(w.sqlite, MIGRATIONS_0021.E); applyWhole(ok.sqlite, MIGRATIONS_0021.E);
  assert.equal(phaseOf(w), 'SELECTION_CONFIRMED');
  assert.equal(w.sqlite.prepare('SELECT stage FROM client_projects WHERE project_no = ?').get(w.projectNo).stage, 2);
  assert.equal(phaseOf(ok), 'MOCKUP_APPROVED');
  assert.ok(allOk(verificationRows(w.sqlite, MIGRATIONS_0021.E)));
  const snap = snapshot(w.sqlite);
  applyWhole(w.sqlite, MIGRATIONS_0021.E);
  assert.equal(snapshot(w.sqlite), snap);
});
test('an old local database (mockup_versions, mockup_files with mockup_version_id): the verification query says so, ensureMockupSchema refuses, the selection functions keep working, the reset SQL fixes it', async () => {
  const sqlite = selSqlite({ A: false, B: true, C: false, D: false, P: false });
  // the shape of migration 0021 A before D32: three mockup tables around mockup_versions
  sqlite.exec(`CREATE TABLE mockup_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, project_no TEXT NOT NULL, client_id INTEGER NOT NULL, version INTEGER NOT NULL,
      selection_revision INTEGER NOT NULL, selection_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', created_by TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE mockup_files (id INTEGER PRIMARY KEY AUTOINCREMENT, mockup_version_id INTEGER NOT NULL REFERENCES mockup_versions(id), product_id TEXT,
      label TEXT NOT NULL DEFAULT '', r2_key TEXT NOT NULL UNIQUE, content_type TEXT NOT NULL, size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL);
    CREATE TABLE mockup_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, mockup_version_id INTEGER NOT NULL, client_id INTEGER NOT NULL, author_kind TEXT NOT NULL,
      author_id TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
    INSERT INTO mockup_versions (project_no, client_id, version, selection_revision, selection_hash, created_by, created_at) VALUES ('PRJ-26-701', 7, 1, 2, 'h', 'x', 'y');`);
  sqlite.exec(readMigration(MIGRATIONS_0021.A).split('-- VERIFICATION')[0].replace(/CREATE INDEX IF NOT EXISTS idx_mockup_files_mockup[^;]*;/, '')
    .replace(/CREATE INDEX IF NOT EXISTS idx_mockup_comments_mockup[^;]*;/, '')); // what D1 Studio would do (the two indexes fail on the old tables)
  const bad = verificationRows(sqlite, MIGRATIONS_0021.A).filter((r) => r.found !== r.expected).map((r) => r.check_name);
  assert.ok(bad.some((n) => /leftover old-shape/.test(n)), JSON.stringify(bad));
  for (const f of Object.values(MIGRATIONS_0025)) applyWhole(sqlite, f); // the line table of the new ordering flow
  const db = d1(sqlite);
  const err = await ensureMockupSchema(db).then(() => null, (e) => e);
  assert.equal(err?.code, 'SCHEMA_OUTDATED');
  assert.deepEqual(err.columns.sort(), ['mockup_comments.mockup_version_id', 'mockup_files.mockup_version_id']);
  assert.match(err.message, /reset-local-mockup-tables\.sql/);
  await rejects(listMockups(db, { ...asAdminA() }), 'SCHEMA_OUTDATED', (e) => assert.equal(e.status, 503));
  // the S3a functions are NOT blocked by it: the demo-data job keeps confirming selections on this database
  const p = await createProject(db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', fields: { title: 'Old local db' } });
  await setShowcaseItems(db, { projectNo: p.projectNo, actor: CYNDI, items: [{ productId: 'p3' }] });
  await publishShowcase(db, { projectNo: p.projectNo, actor: CYNDI });
  await ensureDraftSheet(db, { clientId: CLIENT_A, projectNo: p.projectNo, actor: ADMIN_A });
  await addLine(db, { clientId: CLIENT_A, projectNo: p.projectNo, actor: ADMIN_A, productId: 'p3' });
  const sheet = (await sheetOf({ db, projectNo: p.projectNo }));
  const done = await confirmSheet(db, { clientId: CLIENT_A, projectNo: p.projectNo, actor: ADMIN_A, expectedRevision: sheet.revision, expectedHash: sheet.contentHash });
  assert.deepEqual(done.mockups, { created: 1, revived: 0, voided: 0, kept: 0 });
  // the reset (mockup tables only) and the backfill
  const reset = readFileSync(new URL('../scripts/reset-local-mockup-tables.sql', import.meta.url), 'utf8');
  assert.match(reset, /LOCAL DATABASES ONLY/);
  assert.doesNotMatch(reset.split('\n').filter((l) => !l.startsWith('--')).join('\n'), /selection_sheet|project_showcase|client_projects|project_assets|audit_log|customers|orders|inventory/, 'only the mockup tables');
  const sheetsBefore = rows(sqlite, 'SELECT * FROM selection_sheets');
  sqlite.exec(reset);
  assert.equal(count(sqlite, 'sqlite_master', "name IN ('mockups', 'mockup_versions', 'mockup_files', 'mockup_comments')"), 0);
  assert.deepEqual(rows(sqlite, 'SELECT * FROM selection_sheets'), sheetsBefore, 'sheets and lines are kept');
  sqlite.exec(reset); // twice is harmless
  // after 0025 C the line table has the product-level shape, so 0021 A (its variant index) is not pasted again: the code creates the mockup tables
  await ensureMockupSchema(d1(sqlite));
  applyWhole(sqlite, MIGRATIONS_0021.D); applyWhole(sqlite, MIGRATIONS_0021.E);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0021.D))); assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0021.E)));
  const backfill = readFileSync(new URL('../scripts/backfill-local-mockup-todos.sql', import.meta.url), 'utf8');
  sqlite.exec(backfill);
  assert.deepEqual(rows(sqlite, 'SELECT project_no, product_id, status, round, created_by FROM mockups'), [{ project_no: p.projectNo, product_id: 'p3', status: 'todo', round: 0, created_by: 'system' }]);
  const snap = snapshot(sqlite);
  sqlite.exec(backfill);
  assert.equal(snapshot(sqlite), snap, 'the backfill is re-runnable');
  await ensureMockupSchema(d1(sqlite)); // works now
});
test('the run-time schema creates the mockup tables without triggers, and the domain code works without any SQL pasted', async () => {
  const sqlite = selSqlite({ A: false, B: false, C: false, D: false });
  const w = { sqlite, db: d1(sqlite), bucket: fakeBucket() };
  const created = await createProject(w.db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', fields: { title: 'No SQL pasted yet' } });
  w.projectNo = created.projectNo;
  await setShowcaseItems(w.db, { projectNo: w.projectNo, actor: CYNDI, items: [{ productId: 'p3' }] });
  await publishShowcase(w.db, { projectNo: w.projectNo, actor: CYNDI });
  await ensureDraftSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A });
  await addLine(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A, productId: 'p3', qty: 2 });
  await confirmNow(w);
  const ids = mockupIds(w);
  await designAndApprove(w, ids.p3);
  assert.equal(phaseOf(w), 'MOCKUP_APPROVED');
  assert.equal(count(sqlite, 'sqlite_master', "type = 'trigger' AND (name LIKE 'trg_mockup%' OR name = 'trg_gate1_mockup')"), 0);
  assert.equal(count(sqlite, 'sqlite_master', "type = 'table' AND name IN ('mockups', 'mockup_files', 'mockup_comments', 'project_assets')"), 4);
  // the file table holds no data of the file: no blob / base64 column
  assert.deepEqual(rows(sqlite, "SELECT name FROM pragma_table_info('mockup_files') ORDER BY cid").map((r) => r.name),
    ['id', 'mockup_id', 'label', 'r2_key', 'content_type', 'size_bytes', 'sha256', 'round', 'uploaded_by', 'created_at', 'position', 'option_id']);
});

// =====================================================================================================
// Todo creation inside the confirmation (D33)
// =====================================================================================================
test('confirming the selection creates ONE todo mockup per distinct product in the same batch: 3 products from 4 lines = 3 todos', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const list = rows(w.sqlite, 'SELECT product_id, status, round, created_by, selection_revision, selection_hash, content_hash, client_id FROM mockups ORDER BY product_id');
  assert.equal(list.length, 3, 'p5 has two lines (red, blue) and one mockup');
  const sheet = await sheetOf(w);
  for (const r of list) {
    assert.equal(r.status, 'todo'); assert.equal(r.round, 0); assert.equal(r.created_by, 'system'); assert.equal(r.client_id, CLIENT_A);
    assert.equal(r.selection_revision, sheet.revision); assert.equal(r.selection_hash, sheet.contentHash); assert.equal(r.content_hash, null);
  }
  assert.deepEqual(list.map((r) => r.product_id), ['p1', 'p3', 'p5']);
  assert.deepEqual(w.confirmed.mockups, { created: 3, revived: 0, voided: 0, kept: 0 });
  assert.equal(w.confirmed.project.phase, 'SELECTION_CONFIRMED', 'new todos: Gate 2 stays closed');
  assert.equal(phaseOf(w), 'SELECTION_CONFIRMED');
  // audit: one mockups.sync row with counts only; no e-mail is queued anywhere (D31)
  const sync = rows(w.sqlite, "SELECT actor_kind, entity, entity_id, after_json FROM audit_log WHERE action = 'mockups.sync'");
  assert.equal(sync.length, 1);
  assert.equal(sync[0].entity, 'mockup'); assert.equal(sync[0].actor_kind, 'client_user');
  assert.deepEqual(JSON.parse(sync[0].after_json), { revision: sheet.revision, created: 3, revived: 0, voided: 0, kept: 0 });
  assert.equal(count(w.sqlite, 'sqlite_master', "type = 'table' AND name = 'email_outbox'") === 0 ? 0 : count(w.sqlite, 'email_outbox'), 0, 'no e-mail row (D31)');
});
test('the todo rows are created AFTER the sheet became confirmed: the Gate 1 trigger sees the confirmed state; placing the INSERT before the UPDATE is refused', async () => {
  const w = await mockupWorld({ confirm: false });
  const sheet = await sheetOf(w);
  const ins = "INSERT INTO mockups (project_no, client_id, product_id, status, round, selection_revision, selection_hash, created_by, created_at, updated_at) VALUES (?, 7, 'p3', 'todo', 0, ?, ?, 'system', ?, ?)";
  // the draft is revision 1: the confirmation would be revision 2 with the hash the draft has now
  w.sqlite.exec('BEGIN');
  assert.throws(() => w.sqlite.prepare(ins).run(w.projectNo, sheet.revision + 1, sheet.contentHash, T0, T0), /GATE1_NOT_CONFIRMED/, 'INSERT before the UPDATE: refused');
  w.sqlite.exec('ROLLBACK');
  w.sqlite.exec('BEGIN');
  w.sqlite.prepare("UPDATE selection_sheets SET status = 'confirmed', revision = revision + 1, content_hash = ?, confirmed_by = 6, confirmed_at = ? WHERE project_no = ?").run(sheet.contentHash, T0, w.projectNo);
  assert.doesNotThrow(() => w.sqlite.prepare(ins).run(w.projectNo, sheet.revision + 1, sheet.contentHash, T0, T0), 'UPDATE first, then INSERT: allowed');
  w.sqlite.exec('ROLLBACK');
  // and the domain code does exactly that, with the triggers installed
  await confirmNow(w);
  assert.equal(count(w.sqlite, 'mockups'), 3);
});
test('the confirmation and its todos are ATOMIC: a failing todo insert or a failed result check rolls the confirmation back too', async () => {
  // (a) the insert of one todo fails
  const a = await mockupWorld({ confirm: false });
  a.sqlite.exec("CREATE TRIGGER boom BEFORE INSERT ON mockups WHEN NEW.product_id = 'p3' BEGIN SELECT RAISE(ABORT, 'BOOM'); END");
  await assert.rejects(confirmNow(a), /BOOM/);
  assert.equal(count(a.sqlite, 'mockups'), 0);
  assert.equal(a.sqlite.prepare('SELECT status FROM selection_sheets WHERE project_no = ?').get(a.projectNo).status, 'draft', 'the sheet is still a draft');
  assert.equal(phaseOf(a), 'SHOWCASE');
  assert.equal(count(a.sqlite, 'audit_log', "action IN ('selection.confirm', 'mockups.sync')"), 0, 'no audit row of an action that did not happen');
  // (b) the rows are written but one product ends up without a live mockup: the result check fails
  const b = await mockupWorld({ confirm: false });
  b.sqlite.exec("CREATE TRIGGER lose AFTER INSERT ON mockups WHEN NEW.product_id = 'p3' BEGIN UPDATE mockups SET status = 'void' WHERE id = NEW.id; END");
  await assert.rejects(confirmNow(b));
  assert.equal(count(b.sqlite, 'mockups'), 0);
  assert.equal(b.sqlite.prepare('SELECT status FROM selection_sheets WHERE project_no = ?').get(b.projectNo).status, 'draft');
  assert.equal(phaseOf(b), 'SHOWCASE');
  // (c) a stale tab changes nothing either
  const c = await mockupWorld({ confirm: false });
  const sheet = await sheetOf(c);
  await rejects(confirmSheet(c.db, { clientId: CLIENT_A, projectNo: c.projectNo, actor: ADMIN_A, expectedRevision: sheet.revision, expectedHash: 'a'.repeat(64) }), 'STALE_VERSION');
  assert.equal(count(c.sqlite, 'mockups'), 0);
  // (d) the same atomicity holds without any trigger installed (the guard statements alone)
  const d = await mockupWorld({ confirm: false, world: { D: false } });
  d.sqlite.exec("CREATE TRIGGER boom BEFORE INSERT ON mockups WHEN NEW.product_id = 'p5' BEGIN SELECT RAISE(ABORT, 'BOOM'); END");
  await assert.rejects(confirmNow(d), /BOOM/);
  assert.equal(count(d.sqlite, 'mockups'), 0); assert.equal(phaseOf(d), 'SHOWCASE');
});
test('ensureMockupTodos is idempotent: it never duplicates, a second call changes nothing and writes no audit row', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const snap = snapshot(w.sqlite);
  const r1 = await ensureMockupTodos(w.db, { projectNo: w.projectNo, clientId: CLIENT_A, actor: { kind: 'system', id: 'repair' } });
  assert.deepEqual({ created: r1.created, revived: r1.revived, voided: r1.voided, kept: r1.kept }, { created: 0, revived: 0, voided: 0, kept: 3 });
  assert.equal(r1.phase, 'SELECTION_CONFIRMED');
  assert.equal(snapshot(w.sqlite), snap, 'nothing at all changed');
  // two parallel calls on a database where a todo is missing: the row exists once
  const x = await mockupWorld({ world: { D: false, E: false } });
  x.sqlite.prepare("DELETE FROM mockups WHERE product_id = 'p3'").run();
  const both = await Promise.allSettled([1, 2].map(() => ensureMockupTodos(x.db, { projectNo: x.projectNo, clientId: CLIENT_A, actor: { kind: 'system', id: 'repair' } })));
  assert.ok(both.some((r) => r.status === 'fulfilled'));
  assert.equal(count(x.sqlite, 'mockups', "product_id = 'p3'"), 1);
  assert.equal(count(x.sqlite, 'mockups'), 3);
  // the unique constraint is the last line of defence
  sqlThrows(w.sqlite, "INSERT INTO mockups (project_no, client_id, product_id, status, round, selection_revision, selection_hash, created_by, created_at, updated_at) SELECT project_no, client_id, product_id, 'todo', 0, selection_revision, selection_hash, 'x', 'y', 'z' FROM mockups WHERE product_id = 'p1'", /UNIQUE|GATE1/);
});
test('ensureMockupTodos on its own: a missing todo is created, a void one is revived, a gone product is voided, and Gate 2 follows in both directions', async () => {
  const w = await mockupWorld({ world: { D: false } });
  const ids = mockupIds(w);
  for (const id of Object.values(ids)) await designAndApprove(w, id);
  assert.equal(phaseOf(w), 'MOCKUP_APPROVED');
  // somebody adds a line behind the back of the function (data repair scenario): p2 has no mockup => Gate 2 must close again
  w.sqlite.exec(`UPDATE selection_sheets SET status = 'draft', revision = revision, content_hash = NULL, confirmed_by = NULL, confirmed_at = NULL WHERE project_no = '${w.projectNo}'`);
  w.sqlite.prepare("INSERT INTO selection_sheet_lines (project_no, line_no, product_id, note) VALUES (?, 10, 'p2', '')").run(w.projectNo);
  const fp = await computeContentHash(rows(w.sqlite, 'SELECT * FROM selection_sheet_lines WHERE project_no = ?', w.projectNo));
  w.sqlite.prepare("UPDATE selection_sheets SET status = 'confirmed', content_hash = ?, confirmed_by = 6, confirmed_at = ? WHERE project_no = ?").run(fp, T0, w.projectNo);
  const out = await ensureMockupTodos(w.db, { projectNo: w.projectNo, clientId: CLIENT_A, actor: { kind: 'system', id: 'repair' } });
  assert.deepEqual({ c: out.created, k: out.kept }, { c: 1, k: 3 });
  assert.equal(out.phase, 'SELECTION_CONFIRMED', 'a new todo reopens Gate 2');
  assert.equal(mockupRow(w, ids.p1).selection_hash, fp, 'kept mockups follow the current confirmation');
  assert.equal(mockupRow(w, ids.p1).status, 'approved');
  assert.equal(rows(w.sqlite, "SELECT status FROM mockups WHERE product_id = 'p2'")[0].status, 'todo');
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND json_extract(after_json, '$.phase') = 'SELECTION_CONFIRMED' AND json_extract(before_json, '$.phase') = 'MOCKUP_APPROVED'"), 1);
  // errors
  await rejects(ensureMockupTodos(w.db, { projectNo: 'nonsense', clientId: CLIENT_A }), 'INVALID_INPUT');
  await rejects(ensureMockupTodos(w.db, { projectNo: w.projectNo, clientId: CLIENT_B }), 'NOT_FOUND');
  await rejects(ensureMockupTodos(w.db, { projectNo: 'PRJ-26-999', clientId: CLIENT_A }), 'NOT_FOUND');
  const open = await mockupWorld({ confirm: false });
  await rejects(ensureMockupTodos(open.db, { projectNo: open.projectNo, clientId: CLIENT_A }), 'GATE1_NOT_CONFIRMED');
  w.sqlite.prepare("UPDATE client_projects SET phase = 'ORDER_CONFIRMED' WHERE project_no = ?").run(w.projectNo);
  await rejects(ensureMockupTodos(w.db, { projectNo: w.projectNo, clientId: CLIENT_A }), 'WRONG_PHASE');
});

// =====================================================================================================
// Reopen and re-confirmation (D35) and Gate 2 (D34)
// =====================================================================================================
const reopen = (w) => reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A });
const snapMockups = (w) => JSON.stringify(rows(w.sqlite, 'SELECT * FROM mockups ORDER BY id'));
const statusMap = (w) => Object.fromEntries(rows(w.sqlite, 'SELECT product_id, status FROM mockups ORDER BY product_id').map((r) => [r.product_id, r.status]));

test('D35 reopen: the reopen itself does not touch one single column of any mockup; Gate 1 blocks every write while the sheet is a draft', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  await designAndApprove(w, ids.p1);
  const sub = await submitDesign(w, ids.p3, { n: 2 });
  await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p5, bytes: png(77) }); // a file in preparation
  const before = snapMockups(w);
  const filesBefore = JSON.stringify(rows(w.sqlite, 'SELECT * FROM mockup_files ORDER BY id'));
  await reopen(w);
  assert.equal(snapMockups(w), before, 'every mockup is exactly as it was');
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM mockup_files ORDER BY id')), filesBefore);
  assert.equal(phaseOf(w), 'SHOWCASE');
  assert.equal((await assertGate1(w.db, w.projectNo)).ok, false);
  // every write path answers GATE1_NOT_CONFIRMED (the code checks first; the SQL conditions and triggers say the same)
  const g = 'GATE1_NOT_CONFIRMED';
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p5, bytes: png(78) }), g);
  await rejects(submitMockup(w.db, { ...asCyndi(), mockupId: ids.p5 }), g);
  await rejects(approveMockup(w.db, { ...asAdminA(), mockupId: ids.p3, round: sub.round, contentHash: sub.contentHash }), g);
  await rejects(returnMockup(w.db, { ...asAdminA(), mockupId: ids.p3, round: sub.round, reason: 'no' }), g);
  await rejects(addComment(w.db, { ...asDesignerA(), mockupId: ids.p3, body: 'hello' }), g);
  await rejects(addComment(w.db, { ...asCyndi(), mockupId: ids.p3, body: 'hello' }), g);
  assert.equal(snapMockups(w), before);
  // reading still works and tells the client the selection is open
  const list = await listMockups(w.db, asAdminA());
  assert.equal(list.groups[0].selectionOpen, true); assert.equal(list.groups[0].selectionConfirmed, false);
  assert.equal(list.groups[0].mockups.find((m) => m.status === 'approved').productId, 'p1', 'the approved card stays as it was');
});
test('D35 re-confirm, nothing changed: every mockup keeps its status, moves to the new (revision, hash); all approved => straight back to MOCKUP_APPROVED', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  for (const id of Object.values(ids)) await designAndApprove(w, id);
  assert.equal(phaseOf(w), 'MOCKUP_APPROVED');
  const before = rows(w.sqlite, 'SELECT * FROM mockups ORDER BY id');
  await reopen(w);
  const done = await confirmNow(w);
  const sheet = await sheetOf(w);
  assert.deepEqual(done.mockups, { created: 0, revived: 0, voided: 0, kept: 3 });
  assert.equal(done.project.phase, 'MOCKUP_APPROVED', 'no new product and every kept mockup approved: Gate 2 holds again in the same batch');
  assert.equal(phaseOf(w), 'MOCKUP_APPROVED');
  const after = rows(w.sqlite, 'SELECT * FROM mockups ORDER BY id');
  assert.equal(after.length, 3);
  for (let i = 0; i < 3; i += 1) {
    assert.equal(after[i].id, before[i].id, 'same rows');
    assert.equal(after[i].status, 'approved');
    assert.equal(after[i].selection_revision, sheet.revision); assert.ok(after[i].selection_revision > before[i].selection_revision);
    assert.equal(after[i].selection_hash, sheet.contentHash);
    for (const col of ['round', 'content_hash', 'lines_hash', 'decided_by', 'decided_at', 'updated_at', 'submitted_at']) assert.equal(after[i][col], before[i][col], col);
  }
  assert.equal((await assertGate2(w.db, w.projectNo)).ok, true);
  // the approval is not stale: the mockups follow the new confirmation, nothing needs approving twice
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND json_extract(after_json, '$.phase') = 'MOCKUP_APPROVED'"), 2, 'one per time Gate 2 was passed');
});
test('D35 re-confirm: a product that left becomes void (file, comment, approval stay), the others keep their status; Gate 2 is judged on the rest', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  await designAndApprove(w, ids.p1); await designAndApprove(w, ids.p3);
  await submitDesign(w, ids.p5, { n: 3 });                      // submitted, not approved
  // comment limit: 2000 characters are accepted, 2001 are refused with a message naming the field and the limit; nothing is written
  const commentsNow = () => rows(w.sqlite, 'SELECT id FROM mockup_comments').length;
  const nBefore = commentsNow();
  await assert.rejects(addComment(w.db, { ...asDesignerA(), mockupId: ids.p5, body: 'c'.repeat(MOCKUP_LIMITS.COMMENT + 1) }),
    (e) => e.code === 'INVALID_INPUT' && e.message === `Body: at most ${MOCKUP_LIMITS.COMMENT} characters (you entered ${MOCKUP_LIMITS.COMMENT + 1}).`);
  assert.equal(commentsNow(), nBefore);
  await addComment(w.db, { ...asDesignerA(), mockupId: ids.p5, body: 'c'.repeat(MOCKUP_LIMITS.COMMENT) });
  assert.equal(commentsNow(), nBefore + 1);
  const p5before = mockupRow(w, ids.p5);
  await reopen(w);
  await removeLine(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A, lineNo: 3 });   // p5 is gone from the selection
  const done = await confirmNow(w);
  assert.deepEqual(done.mockups, { created: 0, revived: 0, voided: 1, kept: 2 });
  assert.deepEqual(statusMap(w), { p1: 'approved', p3: 'approved', p5: 'void' });
  const p5 = mockupRow(w, ids.p5);
  assert.equal(p5.id, ids.p5, 'the row is kept, never deleted'); assert.equal(p5.round, p5before.round); assert.equal(p5.content_hash, p5before.content_hash);
  assert.equal(count(w.sqlite, 'mockup_files', 'mockup_id = ?', ids.p5), 1);
  assert.equal(count(w.sqlite, 'mockup_comments', 'mockup_id = ?', ids.p5), 1);
  assert.equal(done.project.phase, 'MOCKUP_APPROVED', 'void does not count: the two live ones are approved');
  assert.deepEqual((await assertGate2(w.db, w.projectNo)).mockupIds, [ids.p1, ids.p3]);
  // a void mockup accepts nothing
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p5, bytes: png(5) }), 'MOCKUP_VOID');
  await rejects(submitMockup(w.db, { ...asCyndi(), mockupId: ids.p5 }), 'MOCKUP_VOID');
  await rejects(approveMockup(w.db, { ...asAdminA(), mockupId: ids.p5, round: 1, contentHash: p5.content_hash }), 'MOCKUP_VOID');
  await rejects(returnMockup(w.db, { ...asAdminA(), mockupId: ids.p5, round: 1, reason: 'x' }), 'MOCKUP_VOID');
  await rejects(addComment(w.db, { ...asDesignerA(), mockupId: ids.p5, body: 'x' }), 'MOCKUP_VOID');
  // the client sees it in `removed` (it was submitted once), read-only, with its file
  const list = await listMockups(w.db, asAdminA());
  assert.deepEqual(list.groups[0].removed.map((m) => m.productId), ['p5']);
  assert.equal(list.groups[0].removed[0].files.length, 1);
  assert.equal(list.groups[0].mockups.length, 2);
  assert.deepEqual(list.groups[0].progress, { ready: 2, total: 2, approved: 2, picked: 0 });
});
test('D35 re-confirm: a new product gets a new todo and Gate 2 closes; a returning product revives the SAME void row with its round and files, decision cleared', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  for (const id of Object.values(ids)) await designAndApprove(w, id);
  assert.equal(phaseOf(w), 'MOCKUP_APPROVED');
  // add p2: a NEW product
  await reopen(w);
  await addLine(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A, productId: 'p2' });
  const added = await confirmNow(w);
  assert.deepEqual(added.mockups, { created: 1, revived: 0, voided: 0, kept: 3 });
  assert.equal(added.project.phase, 'SELECTION_CONFIRMED', 'a todo exists: Gate 2 is closed again');
  const p2 = mockupRow(w, mockupIds(w).p2);
  assert.deepEqual({ s: p2.status, r: p2.round, by: p2.created_by }, { s: 'todo', r: 0, by: 'system' });
  assert.equal((await assertGate2(w.db, w.projectNo)).ok, false);
  assert.equal((await assertGate2(w.db, w.projectNo)).code, 'GATE2_NOT_APPROVED'); seen.add('GATE2_NOT_APPROVED');
  // p5 leaves, then comes back
  await reopen(w);
  await removeLine(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A, lineNo: 3 });
  await confirmNow(w);
  assert.equal(mockupRow(w, ids.p5).status, 'void');
  const decidedBefore = mockupRow(w, ids.p5);
  assert.ok(decidedBefore.decided_by, 'the approval is kept on the void row');
  await reopen(w);
  await addLine(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A, productId: 'p5' });
  const back = await confirmNow(w);
  assert.deepEqual(back.mockups, { created: 0, revived: 1, voided: 0, kept: 3 });
  const p5 = mockupRow(w, ids.p5);
  assert.equal(p5.id, ids.p5, 'the same row, not a second one');
  assert.equal(p5.status, 'todo'); assert.equal(p5.round, 1, 'the round count stays'); assert.equal(p5.content_hash, null);
  assert.equal(p5.decided_by, null); assert.equal(p5.decided_at, null); assert.equal(p5.decision_note, null);
  assert.equal(count(w.sqlite, 'mockup_files', 'mockup_id = ? AND round = 1', ids.p5), 1, 'the old file is still there (read-only)');
  assert.equal(count(w.sqlite, 'mockups', 'product_id = ?', 'p5'), 1);
  // Cyndi continues on the revived row: a new round, 2
  const again = await submitDesign(w, ids.p5, { n: 9 });
  assert.equal(again.round, 2);
  assert.equal(count(w.sqlite, 'mockup_files', 'mockup_id = ? AND round = 2', ids.p5), 1);
});
test('D35 re-confirm: only a note change: statuses stay, the card shows "the selection changed after submit" (linesChanged), Gate 2 holds', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  for (const id of Object.values(ids)) await designAndApprove(w, id);
  await reopen(w);
  await updateLine(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A, lineNo: 1, note: 'navy print' });   // p1
  const done = await confirmNow(w);
  assert.deepEqual(done.mockups, { created: 0, revived: 0, voided: 0, kept: 3 });
  assert.equal(done.project.phase, 'MOCKUP_APPROVED');
  assert.deepEqual(statusMap(w), { p1: 'approved', p3: 'approved', p5: 'approved' });
  const list = await listMockups(w.db, asAdminA());
  const flags = Object.fromEntries(list.groups[0].mockups.map((m) => [m.productId, m.linesChanged]));
  assert.deepEqual(flags, { p1: true, p3: false, p5: false });
  assert.deepEqual(list.groups[0].mockups.find((m) => m.productId === 'p1').lines, [{ note: 'navy print' }], 'the card shows the CURRENT line');
});
test('D34 Gate 2: every live mockup approved; a returned one does not stop the others from being approved, but the project waits for it', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  // the third one is returned first, the other two are approved afterwards
  const s5 = await submitDesign(w, ids.p5, { n: 5 });
  const ret = await returnMockup(w.db, { ...asAdminA(), mockupId: ids.p5, round: s5.round, reason: 'Logo too small', ipHash: 'a'.repeat(64) });
  assert.equal(ret.mockup.status, 'returned'); assert.equal(phaseOf(w), 'SELECTION_CONFIRMED');
  const first = await designAndApprove(w, ids.p1);
  assert.equal(first.gate2.ok, false); assert.equal(first.project.phase, 'SELECTION_CONFIRMED');
  assert.equal((await assertGate2(w.db, w.projectNo)).ok, false);
  const second = await designAndApprove(w, ids.p3);
  assert.equal(second.project.phase, 'SELECTION_CONFIRMED', 'two of three approved: the project does not move');
  // Cyndi reworks the returned one: round 2, then the client approves it: the LAST approval moves the project in the same batch
  const s5b = await submitDesign(w, ids.p5, { n: 6 });
  assert.equal(s5b.round, 2);
  const stale = await rejects(approveMockup(w.db, { ...asAdminA(), mockupId: ids.p5, round: 1, contentHash: s5.contentHash }), 'STALE_VERSION');
  assert.equal(stale.details.currentRound, 2, 'the old tab (round 1) cannot approve round 2');
  const last = await approveMockup(w.db, { ...asAdminA(), mockupId: ids.p5, round: 2, contentHash: s5b.contentHash });
  assert.equal(last.gate2.ok, true); assert.equal(last.project.phase, 'MOCKUP_APPROVED');
  assert.equal(phaseOf(w), 'MOCKUP_APPROVED');
  assert.equal(w.sqlite.prepare('SELECT stage FROM client_projects WHERE project_no = ?').get(w.projectNo).stage, 3, 'the legacy stage follows the phase');
  const gate = await assertGate2(w.db, w.projectNo);
  const sheet = await sheetOf(w);
  assert.deepEqual(gate, { ok: true, revision: sheet.revision, contentHash: sheet.contentHash, mockupIds: Object.values(ids).sort((a, b) => a - b) });
  assert.equal((await assertGate2(w.db, w.projectNo, { revision: sheet.revision + 1 })).ok, false);
  assert.equal((await assertGate2(w.db, w.projectNo, { contentHash: 'e'.repeat(64) })).ok, false);
  assert.equal((await assertGate2(w.db, w.projectNo, { clientId: CLIENT_B })).ok, false);
  assert.equal((await assertGate2(w.db, 'nonsense')).ok, false);
  // two audit rows for the last approval: the mockup and the phase
  assert.equal(count(w.sqlite, 'audit_log', "action = 'mockup.approve'"), 3);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'mockup.return'"), 1);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND json_extract(after_json, '$.phase') = 'MOCKUP_APPROVED'"), 1);
});
test('Gate 2: the function and the SQL fragment agree over a truth table (no mockup, a todo, a stale pair, a missing product, void ones)', async () => {
  const w = await mockupWorld({ world: { D: false } });
  const ids = mockupIds(w);
  const sheet = await sheetOf(w);
  const frag = () => !!w.sqlite.prepare(`SELECT ${gate2ConditionSql('?1', '?2', '?3')} AS ok`).get(w.projectNo, sheet.revision, sheet.contentHash).ok;
  const check = async (label, expected) => {
    assert.equal((await assertGate2(w.db, w.projectNo)).ok, expected, `${label}: function`);
    assert.equal(frag(), expected, `${label}: SQL fragment`);
  };
  await check('three todos', false);
  await designAndApprove(w, ids.p1); await check('one approved', false);
  await designAndApprove(w, ids.p3); await designAndApprove(w, ids.p5); await check('all approved', true);
  w.sqlite.prepare("UPDATE mockups SET selection_hash = ? WHERE id = ?").run('f'.repeat(64), ids.p1);
  await check('one approved mockup bound to an older hash', false);
  w.sqlite.prepare("UPDATE mockups SET selection_hash = ? WHERE id = ?").run(sheet.contentHash, ids.p1);
  await check('bound again', true);
  w.sqlite.prepare("UPDATE mockups SET status = 'void' WHERE id = ?").run(ids.p5);
  await check('a product of the sheet (p5) without a live mockup', false);
  w.sqlite.prepare("UPDATE mockups SET status = 'approved' WHERE id = ?").run(ids.p5);
  w.sqlite.prepare("INSERT INTO mockups (project_no, client_id, product_id, status, round, selection_revision, selection_hash, created_by, created_at, updated_at) VALUES (?, 7, 'p2', 'void', 0, ?, ?, 's', ?, ?)").run(w.projectNo, sheet.revision, sheet.contentHash, T0, T0);
  await check('an extra VOID mockup does not count', true);
  w.sqlite.prepare("UPDATE mockups SET status = 'todo' WHERE product_id = 'p2'").run();
  await check('an extra live mockup that is not approved', false);
  w.sqlite.exec('DELETE FROM mockup_files; DELETE FROM mockup_options; DELETE FROM mockups');
  await check('no mockups at all', false);
});

// =====================================================================================================
// Stale approval, concurrency, files frozen by round
// =====================================================================================================
test('stale approval: wrong round, wrong content hash, a mockup bound to an older selection, and two admins at the same moment', async () => {
  const w = await mockupWorld({ world: { D: false } });
  const ids = mockupIds(w);
  const s = await submitDesign(w, ids.p1, { n: 1 });
  await rejects(approveMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 2, contentHash: s.contentHash }), 'STALE_VERSION');
  await rejects(approveMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, contentHash: 'a'.repeat(64) }), 'STALE_VERSION');
  await rejects(approveMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, contentHash: 'not a hash' }), 'INVALID_INPUT');
  await rejects(approveMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 0, contentHash: s.contentHash }), 'INVALID_INPUT');
  await rejects(returnMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 2, reason: 'x' }), 'STALE_VERSION');
  await rejects(returnMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, contentHash: 'b'.repeat(64), reason: 'x' }), 'STALE_VERSION');
  assert.equal(mockupRow(w, ids.p1).status, 'submitted', 'nothing changed');
  // a mockup that is bound to an OLDER confirmation (the selection was re-confirmed without it moving): STALE_VERSION
  w.sqlite.prepare('UPDATE mockups SET selection_hash = ? WHERE id = ?').run('f'.repeat(64), ids.p1);
  await rejects(approveMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, contentHash: s.contentHash }), 'STALE_VERSION');
  await rejects(returnMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, reason: 'x' }), 'STALE_VERSION');
  await rejects(submitMockup(w.db, { ...asCyndi(), mockupId: ids.p3 }), 'NO_FILES');
  const sheet = await sheetOf(w);
  w.sqlite.prepare('UPDATE mockups SET selection_hash = ? WHERE id = ?').run(sheet.contentHash, ids.p1);
  // two client admins click Approve at the same moment: exactly one wins, the other gets WRONG_STATUS; one audit row
  const results = await Promise.allSettled([1, 2].map(() => approveMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, contentHash: s.contentHash })));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const loser = results.find((r) => r.status === 'rejected').reason;
  assert.equal(loser.code, 'WRONG_STATUS'); seen.add('WRONG_STATUS');
  assert.equal(count(w.sqlite, 'audit_log', "action = 'mockup.approve'"), 1);
  // approve and return at the same moment: one of them
  const x = await submitDesign(w, ids.p3, { n: 4 });
  const pair = await Promise.allSettled([
    approveMockup(w.db, { ...asAdminA(), mockupId: ids.p3, round: 1, contentHash: x.contentHash }),
    returnMockup(w.db, { ...asAdminA(), mockupId: ids.p3, round: 1, reason: 'no' }),
  ]);
  assert.equal(pair.filter((r) => r.status === 'fulfilled').length, 1);
  // an approved mockup cannot be approved, returned, uploaded to or submitted any more
  await rejects(approveMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, contentHash: s.contentHash }), 'WRONG_STATUS');
  await rejects(returnMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, reason: 'x' }), 'WRONG_STATUS');
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: png(9) }), 'WRONG_STATUS');
  await rejects(submitMockup(w.db, { ...asCyndi(), mockupId: ids.p1 }), 'WRONG_STATUS');
  // a todo cannot be approved (409), a returned reason is required
  await rejects(approveMockup(w.db, { ...asAdminA(), mockupId: ids.p5, round: 1, contentHash: 'c'.repeat(64) }), 'WRONG_STATUS');
  const s5 = await submitDesign(w, ids.p5, { n: 8 });
  await rejects(returnMockup(w.db, { ...asAdminA(), mockupId: ids.p5, round: s5.round, reason: '   ' }), 'INVALID_INPUT');
  await rejects(returnMockup(w.db, { ...asAdminA(), mockupId: ids.p5, round: s5.round, reason: 'x'.repeat(MOCKUP_LIMITS.REASON + 1) }), 'INVALID_INPUT');
  await returnMockup(w.db, { ...asAdminA(), mockupId: ids.p5, round: s5.round, reason: 'x'.repeat(MOCKUP_LIMITS.REASON) });
  assert.equal(mockupRow(w, ids.p5).decision_note.length, 600);
});
test('approve is one atomic batch: a failing statement leaves mockup, project phase and audit_log untouched (also with no trigger installed)', async () => {
  const w = await mockupWorld({ world: { D: false } });
  const ids = mockupIds(w);
  await designAndApprove(w, ids.p1); await designAndApprove(w, ids.p3);
  const s = await submitDesign(w, ids.p5, { n: 3 });
  // the last approval would move the project; make that step blow up
  w.sqlite.exec("CREATE TRIGGER boom BEFORE UPDATE OF phase ON client_projects BEGIN SELECT RAISE(ABORT, 'BOOM'); END");
  const mockupBefore = JSON.stringify(mockupRow(w, ids.p5));
  const auditBefore = count(w.sqlite, 'audit_log');
  await assert.rejects(approveMockup(w.db, { ...asAdminA(), mockupId: ids.p5, round: s.round, contentHash: s.contentHash }), /BOOM/);
  assert.equal(JSON.stringify(mockupRow(w, ids.p5)), mockupBefore);
  assert.equal(phaseOf(w), 'SELECTION_CONFIRMED');
  assert.equal(count(w.sqlite, 'audit_log'), auditBefore);
  w.sqlite.exec('DROP TRIGGER boom');
  const ok = await approveMockup(w.db, { ...asAdminA(), mockupId: ids.p5, round: s.round, contentHash: s.contentHash });
  assert.equal(ok.project.phase, 'MOCKUP_APPROVED');
});
test('rounds: a returned mockup keeps the files of earlier rounds read-only; Cyndi needs at least one NEW file; the decision of the earlier round is cleared on resubmit', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  const r1 = await submitDesign(w, ids.p1, { n: 1, files: 2 });
  assert.equal(r1.round, 1);
  assert.deepEqual(rows(w.sqlite, 'SELECT round FROM mockup_files WHERE mockup_id = ? ORDER BY id', ids.p1).map((r) => r.round), [1, 1], 'the files got the round number');
  await returnMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, reason: 'Make the logo bigger' });
  const returned = mockupRow(w, ids.p1);
  assert.deepEqual({ s: returned.status, n: returned.decision_note, by: returned.decided_by }, { s: 'returned', n: 'Make the logo bigger', by: 6 });
  // resubmit without a new file: refused
  await rejects(submitMockup(w.db, { ...asCyndi(), mockupId: ids.p1 }), 'NO_FILES');
  assert.equal(mockupRow(w, ids.p1).status, 'returned');
  const r2 = await submitDesign(w, ids.p1, { n: 2, files: 1 });
  assert.equal(r2.round, 2); assert.notEqual(r2.contentHash, r1.contentHash);
  const m = mockupRow(w, ids.p1);
  assert.deepEqual({ s: m.status, round: m.round, d: m.decided_by, note: m.decision_note }, { s: 'submitted', round: 2, d: null, note: null });
  assert.deepEqual(rows(w.sqlite, 'SELECT round FROM mockup_files WHERE mockup_id = ? ORDER BY id', ids.p1).map((r) => r.round), [1, 1, 2]);
  // earlier rounds are read-only by SQL as well (0021c installed here)
  sqlThrows(w.sqlite, 'UPDATE mockup_files SET label = ? WHERE mockup_id = ? AND round = 1', /MOCKUP_FILE_LOCKED/, 'x', ids.p1);
  sqlThrows(w.sqlite, 'DELETE FROM mockup_files WHERE mockup_id = ? AND round = 1', /MOCKUP_FILE_LOCKED/, ids.p1);
  sqlThrows(w.sqlite, 'UPDATE mockup_files SET round = NULL WHERE mockup_id = ?', /MOCKUP_FILE_LOCKED/, ids.p1);
  // the client sees only the current set (round 2: the older rounds are replaced, not listed) and can approve round 2
  const view = await getMockup(w.db, { ...asAdminA(), mockupId: ids.p1 });
  assert.deepEqual(view.files.map((f) => f.round), [2]);
  assert.equal(view.round, 2); assert.equal(view.contentHash, r2.contentHash); assert.equal(view.decision, null);
  const ok = await approveMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 2, contentHash: r2.contentHash });
  assert.equal(ok.mockup.status, 'approved');
  const done = await getMockup(w.db, { ...asAdminA(), mockupId: ids.p1 });
  assert.deepEqual({ by: done.decision.by, reason: done.decision.reason }, { by: 'admin-a', reason: null });
});
test('deleting a file: only a file of the round in preparation, only by Cyndi, and the object leaves R2', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  const up = await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: png(1), label: 'front' });
  const key = rows(w.sqlite, 'SELECT r2_key FROM mockup_files WHERE id = ?', up.file.id)[0].r2_key;
  assert.ok(w.bucket.store.has(key));
  await rejects(deleteMockupFile(w.db, { ...asAdminA(), mockupId: ids.p1, fileId: up.file.id }), 'NO_CAPABILITY');
  await rejects(deleteMockupFile(w.db, { ...asCyndi(), mockupId: ids.p3, fileId: up.file.id }), 'NOT_FOUND');
  await rejects(deleteMockupFile(w.db, { ...asCyndi(), mockupId: ids.p1, fileId: 99999 }), 'NOT_FOUND');
  await deleteMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, fileId: up.file.id });
  assert.equal(w.bucket.store.has(key), false);
  assert.equal(count(w.sqlite, 'mockup_files'), 0);
  await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: png(2) });
  await submitMockup(w.db, { ...asCyndi(), mockupId: ids.p1 });
  const stamped = rows(w.sqlite, 'SELECT id FROM mockup_files WHERE mockup_id = ?', ids.p1)[0].id;
  await rejects(deleteMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, fileId: stamped }), 'WRONG_STATUS');
  assert.equal(count(w.sqlite, 'mockup_files'), 1);
});

// =====================================================================================================
// Capabilities per role at domain level; Cyndi can never approve or return
// =====================================================================================================
/** Every client-tier operation with the capability it needs; `call` runs it for a given identity against a fresh submitted mockup. */
const CLIENT_OPS = {
  'mockup.view': {
    list: (w, who) => listMockups(w.db, { ...who }),
    get: (w, who) => getMockup(w.db, { ...who, mockupId: w.ids.p1 }),
    assets: (w, who) => listAssets(w.db, { ...who, projectNo: w.projectNo }),
    file: (w, who) => getFileForRead(w.db, { ...who, kind: 'mockup', fileId: w.fileId }),
  },
  'mockup.comment': { comment: (w, who) => addComment(w.db, { ...who, mockupId: w.ids.p1, body: 'a comment' }) },
  'asset.upload': { asset: (w, who) => uploadAsset(w.db, { ...who, bucket: w.bucket, projectNo: w.projectNo, bytes: png(50), fileName: 'logo.png' }) },
  'mockup.approve': {
    approve: (w, who) => approveMockup(w.db, { ...who, mockupId: w.ids.p3, round: w.s3.round, contentHash: w.s3.contentHash }),
    return: (w, who) => returnMockup(w.db, { ...who, mockupId: w.ids.p5, round: w.s5.round, reason: 'nope' }),
  },
};
async function opsWorld() {
  const w = await mockupWorld({ world: { D: false } });
  w.ids = mockupIds(w);
  await submitDesign(w, w.ids.p1, { n: 1 });
  w.s3 = await submitDesign(w, w.ids.p3, { n: 3 });
  w.s5 = await submitDesign(w, w.ids.p5, { n: 5 });
  w.fileId = rows(w.sqlite, 'SELECT id FROM mockup_files WHERE mockup_id = ? LIMIT 1', w.ids.p1)[0].id;
  return w;
}
const CUSTOMER_FOR_ROLE = { client_admin: '6', client_designer: '7', client_viewer: '8', client_buyer: '9', client_shared: '3' };
test('capability matrix at domain level: for every client role, every operation succeeds exactly when the role has the capability', async () => {
  for (const role of ROLES) {
    const who = asClient({ kind: 'client_user', id: CUSTOMER_FOR_ROLE[role] }, role);
    for (const [cap, ops] of Object.entries(CLIENT_OPS)) {
      for (const [name, op] of Object.entries(ops)) {
        const w = await opsWorld();
        const allowed = ROLE_CAPS[role].includes(cap);
        let err = null;
        try { await op(w, who); } catch (e) { err = e; }
        if (allowed) assert.equal(err, null, `${role} must be able to ${name}: ${err?.code} ${err?.message}`);
        else {
          assert.ok(err instanceof MockupError, `${role} must NOT be able to ${name}`);
          assert.equal(err.code, 'NO_CAPABILITY', `${role} ${name}`);
          assert.equal(err.status, 403);
          seen.add('NO_CAPABILITY');
        }
      }
    }
  }
});
test('the named rules: the design team and the client admin approve and return; viewer, buyer and the shared account cannot decide and have no mockup access at all', async () => {
  const w = await opsWorld();
  await approveMockup(w.db, { ...asAdminA(), mockupId: w.ids.p3, round: w.s3.round, contentHash: w.s3.contentHash });
  await returnMockup(w.db, { ...asAdminA(), mockupId: w.ids.p5, round: w.s5.round, reason: 'again' });
  assert.equal(mockupRow(w, w.ids.p3).status, 'approved'); assert.equal(mockupRow(w, w.ids.p5).status, 'returned');
  const x = await opsWorld();
  await addComment(x.db, { ...asDesignerA(), mockupId: x.ids.p1, body: 'nice' });
  await uploadAsset(x.db, { ...asDesignerA(), bucket: x.bucket, projectNo: x.projectNo, bytes: jpeg(1) });
  await getMockup(x.db, { ...asDesignerA(), mockupId: x.ids.p1 });
  const SHARED_A = asClient({ kind: 'client_user', id: '3' }, 'client_shared');
  for (const who of [asViewerA(), asBuyerA(), SHARED_A]) {
    await rejects(approveMockup(x.db, { ...who, mockupId: x.ids.p3, round: x.s3.round, contentHash: x.s3.contentHash }), 'NO_CAPABILITY');
    await rejects(returnMockup(x.db, { ...who, mockupId: x.ids.p3, round: x.s3.round, reason: 'x' }), 'NO_CAPABILITY');
  }
  assert.equal(mockupRow(x, x.ids.p3).status, 'submitted', 'nothing changed');
  // the design team decides
  await approveMockup(x.db, { ...asDesignerA(), mockupId: x.ids.p3, round: x.s3.round, contentHash: x.s3.contentHash });
  await returnMockup(x.db, { ...asDesignerA(), mockupId: x.ids.p5, round: x.s5.round, reason: 'again, from the design team' });
  assert.equal(mockupRow(x, x.ids.p3).status, 'approved'); assert.equal(mockupRow(x, x.ids.p5).status, 'returned');
  for (const who of [asViewerA(), asBuyerA()]) {
    await rejects(listMockups(x.db, who), 'NO_CAPABILITY');
    await rejects(getMockup(x.db, { ...who, mockupId: x.ids.p1 }), 'NO_CAPABILITY');
    await rejects(addComment(x.db, { ...who, mockupId: x.ids.p1, body: 'x' }), 'NO_CAPABILITY');
    await rejects(uploadAsset(x.db, { ...who, bucket: x.bucket, projectNo: x.projectNo, bytes: png(1) }), 'NO_CAPABILITY');
    await rejects(getFileForRead(x.db, { ...who, kind: 'mockup', fileId: x.fileId }), 'NO_CAPABILITY');
    await rejects(getFileForRead(x.db, { ...who, kind: 'asset', fileId: 1 }), 'NO_CAPABILITY');
  }
  // 403 does not depend on the id: a viewer asking for an id that does not exist gets the same answer as for one that does
  await rejects(getMockup(x.db, { ...asViewerA(), mockupId: 987654 }), 'NO_CAPABILITY');
  await rejects(approveMockup(x.db, { ...asViewerA(), mockupId: 987654, round: 1, contentHash: 'a'.repeat(64) }), 'NO_CAPABILITY');
  // without a capability set at all, the function fails closed (and a plain array of capability names works like a Set)
  await rejects(approveMockup(x.db, { actor: ADMIN_A, clientId: CLIENT_A, mockupId: x.ids.p3, round: 1, contentHash: x.s3.contentHash }), 'NO_CAPABILITY');
  await rejects(listMockups(x.db, { actor: ADMIN_A, clientId: CLIENT_A }), 'NO_CAPABILITY');
  assert.ok((await listMockups(x.db, { ...asAdminA(), caps: ['mockup.view'] })).groups.length >= 1);
  assert.equal((await listMockups(x.db, { ...asAdminA(), caps: ['mockup.view'] })).counts, undefined, 'the review count only for a role that can approve');
  assert.ok((await listMockups(x.db, asAdminA())).counts.toReview >= 1);
});
test('Cyndi can NEVER approve or return for the client, and a client can never do Cyndi\'s work (upload a design file, submit, delete a file)', async () => {
  const w = await opsWorld();
  for (const actor of [CYNDI, { kind: 'cyndi_admin', id: 'root-admin' }, { kind: 'system', id: 'system' }]) {
    await rejects(approveMockup(w.db, { actor, caps: caps('client_admin'), clientId: CLIENT_A, mockupId: w.ids.p3, round: w.s3.round, contentHash: w.s3.contentHash }), 'NO_CAPABILITY');
    await rejects(returnMockup(w.db, { actor, caps: caps('client_admin'), clientId: CLIENT_A, mockupId: w.ids.p3, round: w.s3.round, reason: 'x' }), 'NO_CAPABILITY');
    await rejects(uploadAsset(w.db, { actor, caps: caps('client_admin'), clientId: CLIENT_A, bucket: w.bucket, projectNo: w.projectNo, bytes: png(1) }), 'NO_CAPABILITY');
  }
  await rejects(approveMockup(w.db, { ...asCyndi(), mockupId: w.ids.p3, round: w.s3.round, contentHash: w.s3.contentHash }), 'NO_CAPABILITY', (e) => assert.equal(e.status, 403));
  assert.equal(mockupRow(w, w.ids.p3).status, 'submitted');
  assert.equal(count(w.sqlite, 'mockups', "status = 'approved'"), 0);
  // an admin of the CLIENT (the strongest client role) is still not Cyndi
  const todo = (await mockupWorld({ world: { D: false } }));
  const ids = mockupIds(todo);
  await rejects(uploadMockupFile(todo.db, { ...asAdminA(), bucket: todo.bucket, mockupId: ids.p1, bytes: png(1) }), 'NO_CAPABILITY');
  await rejects(submitMockup(todo.db, { ...asAdminA(), mockupId: ids.p1 }), 'NO_CAPABILITY');
  await rejects(deleteMockupFile(todo.db, { ...asAdminA(), mockupId: ids.p1, fileId: 1 }), 'NO_CAPABILITY');
  await rejects(uploadMockupFile(todo.db, { actor: undefined, bucket: todo.bucket, mockupId: ids.p1, bytes: png(1) }), 'INVALID_INPUT');
  assert.equal(count(todo.sqlite, 'mockup_files'), 0);
});

// =====================================================================================================
// Isolation between clients
// =====================================================================================================
test('isolation: client B (even its admin) gets exactly the NOT_FOUND of an unknown id for every mockup, file, asset and project of client A', async () => {
  const w = await opsWorld();
  const b = asAdminB();
  const up = await uploadAsset(w.db, { ...asAdminA(), bucket: w.bucket, projectNo: w.projectNo, bytes: png(60) });
  const unknownFile = await getFileForRead(w.db, { ...b, kind: 'mockup', fileId: 424242 }).catch((e) => e);
  assert.equal(unknownFile.code, 'NOT_FOUND');
  const calls = {
    get: () => getMockup(w.db, { ...b, mockupId: w.ids.p1 }),
    approve: () => approveMockup(w.db, { ...b, mockupId: w.ids.p3, round: w.s3.round, contentHash: w.s3.contentHash }),
    return: () => returnMockup(w.db, { ...b, mockupId: w.ids.p3, round: w.s3.round, reason: 'x' }),
    comment: () => addComment(w.db, { ...b, mockupId: w.ids.p1, body: 'x' }),
    listProject: () => listMockups(w.db, { ...b, projectNo: w.projectNo }),
    asset: () => uploadAsset(w.db, { ...b, bucket: w.bucket, projectNo: w.projectNo, bytes: png(61) }),
    listAssets: () => listAssets(w.db, { ...b, projectNo: w.projectNo }),
    fileMockup: () => getFileForRead(w.db, { ...b, kind: 'mockup', fileId: w.fileId }),
    fileAsset: () => getFileForRead(w.db, { ...b, kind: 'asset', fileId: up.asset.id }),
    ensure: () => ensureMockupTodos(w.db, { projectNo: w.projectNo, clientId: CLIENT_B }),
    cyndiWithOtherClient: () => getMockup(w.db, { ...asCyndi({ clientId: CLIENT_B }), mockupId: w.ids.p1 }),
    cyndiUpload: () => uploadMockupFile(w.db, { ...asCyndi({ clientId: CLIENT_B }), bucket: w.bucket, mockupId: w.ids.p1, bytes: png(2) }),
    cyndiSubmit: () => submitMockup(w.db, { ...asCyndi({ clientId: CLIENT_B }), mockupId: w.ids.p1 }),
    cyndiAssets: () => listAssets(w.db, { ...asCyndi({ clientId: CLIENT_B }), projectNo: w.projectNo }),
  };
  const snapBefore = snapshot(w.sqlite);
  for (const [name, call] of Object.entries(calls)) {
    const err = await call().then(() => null, (e) => e);
    assert.ok(err instanceof MockupError || err instanceof SelectionError, name);
    assert.equal(err.code, 'NOT_FOUND', `${name}: another client's id looks unknown (got ${err.code})`);
    assert.equal(err.status, 404, name);
    assert.equal(err.message.includes(w.projectNo), false, `${name}: the message does not leak the id`);
  }
  seen.add('NOT_FOUND');
  assert.equal(snapshot(w.sqlite), snapBefore, 'nothing was written by any of them');
  // the list of client B never contains client A's groups, and its counts do not see A's submitted mockups
  const list = await listMockups(w.db, b);
  assert.equal(list.groups.length, 0);
  assert.deepEqual(list.counts, { toReview: 0 });
  assert.equal(JSON.stringify(list).includes(w.projectNo), false);
  // viewer of B: still 403 first (capability), not a 404 that tells anything
  await rejects(getMockup(w.db, { ...asClient({ kind: 'client_user', id: '11' }, 'client_viewer', CLIENT_B), mockupId: w.ids.p1 }), 'NO_CAPABILITY');
});

// =====================================================================================================
// Files: signature, size, storage, keys
// =====================================================================================================
test('upload rules: PNG, JPEG and WebP are found by their leading bytes; SVG, GIF, PDF, text posing as PNG and empty files are refused', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  const up = (bytes, extra = {}) => uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes, ...extra });
  const ok = [[png(1), 'image/png', 'png'], [jpeg(2), 'image/jpeg', 'jpg'], [webp(3), 'image/webp', 'webp']];
  for (const [bytes, type, ext] of ok) {
    const r = await up(bytes, { label: `a ${type}` });
    assert.equal(r.file.contentType, type);
    const row = rows(w.sqlite, 'SELECT * FROM mockup_files WHERE id = ?', r.file.id)[0];
    assert.equal(row.content_type, type, 'the stored type is the one found in the bytes');
    assert.match(row.r2_key, new RegExp(`^mockups/7/${w.projectNo}/${ids.p1}/[0-9a-f-]{36}\\.${ext}$`));
    assert.equal(row.size_bytes, bytes.byteLength);
    assert.equal(row.round, null); assert.equal(row.uploaded_by, 'cyndi-test');
    assert.equal(w.bucket.store.get(row.r2_key).options.httpMetadata.contentType, type);
    assert.deepEqual([...w.bucket.store.get(row.r2_key).bytes], [...bytes]);
    assert.equal(row.sha256, [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join(''));
  }
  const before = { files: count(w.sqlite, 'mockup_files'), objects: w.bucket.keys().length };
  for (const [name, bytes] of [['svg', SVG], ['gif', GIF], ['pdf', PDF], ['text posing as png', FAKE_PNG_TEXT], ['png signature cut short', png(1).slice(0, 5)]]) {
    await rejects(up(bytes, { label: name }), 'UNSUPPORTED_FILE_TYPE', (e) => assert.equal(e.status, 400));
  }
  await rejects(up(new Uint8Array(0)), 'INVALID_INPUT');
  await rejects(up('data:image/png;base64,AAAA'), 'INVALID_INPUT');
  await rejects(up(undefined), 'INVALID_INPUT');
  assert.deepEqual({ files: count(w.sqlite, 'mockup_files'), objects: w.bucket.keys().length }, before, 'a refused file leaves no row and no object');
  // the declared type or a file name cannot make a bad file good, or a good file bad: the function does not even take them
  const r = await up(png(9), { declaredType: 'image/svg+xml', fileName: 'x.svg', contentType: 'text/html' });
  assert.equal(r.file.contentType, 'image/png');
  // label rules: control characters are removed, too long is refused
  const labelled = await up(png(10), { label: ' fr\u0000ont\n ' });
  assert.equal(rows(w.sqlite, 'SELECT label FROM mockup_files WHERE id = ?', labelled.file.id)[0].label, 'front');
  await rejects(up(png(11), { label: 'x'.repeat(MOCKUP_LIMITS.LABEL + 1) }), 'INVALID_INPUT');
  // D1 holds no data of the image: no table of this database has an image_data / blob column (the old logistics_media fallback is not used)
  assert.equal(rows(w.sqlite, "SELECT m.name FROM sqlite_master m, pragma_table_info(m.name) p WHERE m.type = 'table' AND p.name IN ('image_data') OR p.type = 'BLOB'").length, 0);
});
test('size rule: 10 MB is the limit (10 MB accepted, one byte more refused before anything is stored)', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  const exact = png(1, MOCKUP_LIMITS.FILE_BYTES);
  const r = await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: exact });
  assert.equal(r.file.size, 10 * 1024 * 1024);
  const before = w.bucket.keys().length;
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: png(2, MOCKUP_LIMITS.FILE_BYTES + 1) }), 'FILE_TOO_LARGE', (e) => assert.equal(e.status, 413));
  assert.equal(w.bucket.keys().length, before);
  sqlThrows(w.sqlite, "INSERT INTO mockup_files (mockup_id, label, r2_key, content_type, size_bytes, sha256, round, uploaded_by, created_at) VALUES (?, '', 'k', 'image/png', 10485761, ?, NULL, 'x', 'y')", /CHECK|constraint/i, ids.p1, 'a'.repeat(64));
  sqlThrows(w.sqlite, "INSERT INTO mockup_files (mockup_id, label, r2_key, content_type, size_bytes, sha256, round, uploaded_by, created_at) VALUES (?, '', 'k2', 'image/svg+xml', 10, ?, NULL, 'x', 'y')", /CHECK|constraint/i, ids.p1, 'a'.repeat(64));
  sqlThrows(w.sqlite, "INSERT INTO mockup_files (mockup_id, label, r2_key, content_type, size_bytes, sha256, round, uploaded_by, created_at) VALUES (?, '', 'k3', 'application/pdf', 10, ?, NULL, 'x', 'y')", /CHECK|constraint/i, ids.p1, 'a'.repeat(64));
});
test('storage: R2 is required (no D1 fallback), a failing put stores nothing, a failing database write removes the object again', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), mockupId: ids.p1, bytes: png(1) }), 'STORAGE_UNAVAILABLE', (e) => assert.equal(e.status, 503));
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: {}, mockupId: ids.p1, bytes: png(1) }), 'STORAGE_UNAVAILABLE');
  await rejects(uploadAsset(w.db, { ...asAdminA(), projectNo: w.projectNo, bytes: png(1) }), 'STORAGE_UNAVAILABLE');
  assert.equal(count(w.sqlite, 'mockup_files'), 0); assert.equal(count(w.sqlite, 'project_assets'), 0);
  const broken = fakeBucket({ failPut: true });
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: broken, mockupId: ids.p1, bytes: png(1) }), 'STORAGE_ERROR', (e) => assert.equal(e.status, 503));
  assert.equal(count(w.sqlite, 'mockup_files'), 0);
  // the database refuses after the object was stored: the object is removed (here: a trigger that blocks the insert)
  w.sqlite.exec("CREATE TRIGGER nope BEFORE INSERT ON mockup_files BEGIN SELECT RAISE(ABORT, 'NOPE'); END");
  await assert.rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: png(1) }), /NOPE/);
  assert.equal(w.bucket.keys().length, 0, 'no orphan object');
  const a = await uploadAsset(w.db, { ...asAdminA(), bucket: w.bucket, projectNo: w.projectNo, bytes: png(1) }).catch((e) => e);
  assert.ok(a.asset, 'assets have their own table and trigger-free insert');
  assert.equal(w.bucket.keys().length, 1);
});
test('keys are random, private and never served by /api/media; the limits per round and per project hold', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  const media = /^warehouse\/[A-Z0-9_-]+\/[a-z0-9-]+\.[a-z0-9]+$/i; // the only shape functions/api/media.js serves
  const a = await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: png(1) });
  const b = await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: png(1) });
  const asset = await uploadAsset(w.db, { ...asDesignerA(), bucket: w.bucket, projectNo: w.projectNo, bytes: png(1), fileName: '../../etc/passwd\u0000.png' });
  const keys = rows(w.sqlite, 'SELECT r2_key FROM mockup_files UNION ALL SELECT r2_key FROM project_assets').map((r) => r.r2_key);
  assert.equal(keys.length, 3); assert.equal(new Set(keys).size, 3, 'the same bytes get different keys');
  for (const k of keys) { assert.ok(!media.test(k), k); assert.match(k, /^(mockups|assets)\/7\/PRJ-\d{2}-\d{3}\//); assert.ok(!k.includes('..')); }
  assert.equal(asset.asset.name, 'passwd.png', 'the display name loses the path; it never builds the key');
  assert.ok(a.file.id !== b.file.id);
  // at most 20 files per round
  for (let i = 0; i < MOCKUP_LIMITS.FILES_PER_ROUND - 2; i += 1) await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: png(100 + i) });
  const objects = w.bucket.keys().length;
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: png(300) }), 'FILE_LIMIT');
  assert.equal(w.bucket.keys().length, objects, 'the refused 21st file is not left in R2');
  // at most 50 brand assets per project
  for (let i = 0; i < MOCKUP_LIMITS.ASSETS_PER_PROJECT - 1; i += 1) await uploadAsset(w.db, { ...asAdminA(), bucket: w.bucket, projectNo: w.projectNo, bytes: webp(i) });
  await rejects(uploadAsset(w.db, { ...asAdminA(), bucket: w.bucket, projectNo: w.projectNo, bytes: webp(999) }), 'FILE_LIMIT');
  assert.equal(count(w.sqlite, 'project_assets'), MOCKUP_LIMITS.ASSETS_PER_PROJECT);
});
test('uploads to the wrong state: submitted, approved and void mockups, a closed project and a bad project number are refused', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  await submitDesign(w, ids.p1); await designAndApprove(w, ids.p3);
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: png(1) }), 'WRONG_STATUS');
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p3, bytes: png(1) }), 'WRONG_STATUS');
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: 99999, bytes: png(1) }), 'NOT_FOUND');
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: 'abc', bytes: png(1) }), 'INVALID_INPUT');
  await rejects(uploadAsset(w.db, { ...asAdminA(), bucket: w.bucket, projectNo: 'nonsense', bytes: png(1) }), 'INVALID_INPUT');
  await rejects(uploadAsset(w.db, { ...asAdminA(), bucket: w.bucket, projectNo: 'PRJ-26-999', bytes: png(1) }), 'NOT_FOUND');
  w.sqlite.prepare("UPDATE client_projects SET phase = 'CANCELLED' WHERE project_no = ?").run(w.projectNo);
  await rejects(uploadAsset(w.db, { ...asAdminA(), bucket: w.bucket, projectNo: w.projectNo, bytes: png(1) }), 'WRONG_PHASE');
  w.sqlite.prepare("UPDATE client_projects SET phase = 'ORDER_CONFIRMED' WHERE project_no = ?").run(w.projectNo);
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p5, bytes: png(1) }), 'WRONG_PHASE');
});
test('the 0021c triggers keep the state machine and the files honest even when the code is bypassed (direct SQL)', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  const s = await submitDesign(w, ids.p1);
  // edges
  sqlThrows(w.sqlite, "UPDATE mockups SET status = 'approved' WHERE id = ?", /MOCKUP_EDGE_NOT_ALLOWED|constraint/i, ids.p3);            // todo -> approved
  sqlThrows(w.sqlite, "UPDATE mockups SET status = 'todo' WHERE id = ?", /MOCKUP_EDGE_NOT_ALLOWED/, ids.p1);                           // submitted -> todo
  sqlThrows(w.sqlite, "UPDATE mockups SET status = 'submitted', round = 5 WHERE id = ?", /MOCKUP_EDGE_NOT_ALLOWED|constraint/i, ids.p3); // round must be +1
  sqlThrows(w.sqlite, "UPDATE mockups SET round = 9 WHERE id = ?", /MOCKUP_EDGE_NOT_ALLOWED/, ids.p1);
  sqlThrows(w.sqlite, "UPDATE mockups SET product_id = 'p2' WHERE id = ?", /DOCUMENT_IDENTITY_IMMUTABLE/, ids.p1);
  sqlThrows(w.sqlite, "UPDATE mockups SET project_no = 'PRJ-26-999' WHERE id = ?", /DOCUMENT_IDENTITY_IMMUTABLE/, ids.p1);
  sqlThrows(w.sqlite, "UPDATE mockups SET client_id = 8 WHERE id = ?", /DOCUMENT_IDENTITY_IMMUTABLE/, ids.p1);
  sqlThrows(w.sqlite, 'DELETE FROM mockups WHERE id = ?', /DOCUMENT_IMMUTABLE/, ids.p3);
  // the binding can only move to the CURRENT confirmed pair
  sqlThrows(w.sqlite, "UPDATE mockups SET selection_hash = ? WHERE id = ?", /GATE1_NOT_CONFIRMED/, 'f'.repeat(64), ids.p3);
  sqlThrows(w.sqlite, "UPDATE mockups SET selection_revision = 9 WHERE id = ?", /GATE1_NOT_CONFIRMED/, ids.p3);
  // approve by SQL needs the same binding, and the allowed edge works
  sqlThrows(w.sqlite, "UPDATE mockups SET status = 'approved', decided_by = 6, decided_at = ? WHERE id = ?", /MOCKUP_PICK_REQUIRED/, T0, ids.p1); // 0027 D: a round with options needs a pick
  assert.doesNotThrow(() => w.sqlite.prepare("UPDATE mockups SET status = 'approved', decided_by = 6, decided_at = ?, picked_option_id = (SELECT id FROM mockup_options WHERE mockup_id = ?2 AND round = 1) WHERE id = ?2").run(T0, ids.p1));
  sqlThrows(w.sqlite, "UPDATE mockups SET note = 'edited' WHERE id = ?", /MOCKUP_EDGE_NOT_ALLOWED/, ids.p1); // an approved mockup keeps its note
  assert.equal(mockupRow(w, ids.p1).content_hash, s.contentHash);
  // file triggers: a new file only on todo / returned and only without a round; comments only for live mockups of the same client
  const ins = (mid, round) => w.sqlite.prepare("INSERT INTO mockup_files (mockup_id, label, r2_key, content_type, size_bytes, sha256, round, uploaded_by, created_at) VALUES (?, '', ?, 'image/png', 5, ?, ?, 'x', 'y')").run(mid, `k-${Math.random()}`, 'a'.repeat(64), round);
  assert.doesNotThrow(() => ins(ids.p3, null));
  assert.throws(() => ins(ids.p3, 1), /MOCKUP_FILE_LOCKED/, 'a file cannot be inserted with a round');
  assert.throws(() => ins(ids.p1, null), /MOCKUP_FILE_LOCKED/, 'not into an approved mockup');
  assert.throws(() => ins(99999, null), /MOCKUP_FILE_LOCKED|FOREIGN KEY/);
  const com = (mid, client) => w.sqlite.prepare("INSERT INTO mockup_comments (mockup_id, client_id, author_kind, author_id, body, created_at) VALUES (?, ?, 'client_user', '6', 'hi', 'y')").run(mid, client);
  assert.doesNotThrow(() => com(ids.p1, 7));
  assert.throws(() => com(ids.p1, 8), /MOCKUP_NOT_FOUND/, 'a comment of another client for this mockup');
  assert.throws(() => com(99999, 7), /MOCKUP_NOT_FOUND/);
  sqlThrows(w.sqlite, "UPDATE mockup_comments SET body = 'changed'", /DOCUMENT_IMMUTABLE/);
  sqlThrows(w.sqlite, 'DELETE FROM mockup_comments', /DOCUMENT_IMMUTABLE/);
  // Gate 1 by trigger for files and comments while the sheet is a draft
  await reopen(w);
  assert.throws(() => ins(ids.p3, null), /MOCKUP_FILE_LOCKED/);
  assert.throws(() => com(ids.p1, 7), /MOCKUP_NOT_FOUND/);
  sqlThrows(w.sqlite, "UPDATE mockups SET status = 'submitted', round = round + 1 WHERE id = ?", /MOCKUP_EDGE_NOT_ALLOWED/, ids.p3);
});
test('the whole flow gives the same results without any trigger installed (the SQL conditions and guard statements carry the rules)', async () => {
  for (const world of [{ D: false, E: false }, { D: true, E: true }]) {
    const w = await mockupWorld({ world });
    const ids = mockupIds(w);
    for (const id of Object.values(ids)) await designAndApprove(w, id);
    assert.equal(phaseOf(w), 'MOCKUP_APPROVED');
    await reopen(w);
    await removeLine(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A, lineNo: 1 });
    await confirmNow(w);
    assert.deepEqual(statusMap(w), { p1: 'void', p3: 'approved', p5: 'approved' });
    assert.equal(phaseOf(w), 'MOCKUP_APPROVED');
    // a write on a project whose sheet is a draft is refused (a todo mockup is the one that could still take a file)
    const x = await mockupWorld({ world });
    const xids = mockupIds(x);
    await reopen(x);
    await rejects(uploadMockupFile(x.db, { ...asCyndi(), bucket: x.bucket, mockupId: xids.p3, bytes: png(1) }), 'GATE1_NOT_CONFIRMED');
    assert.equal(count(x.sqlite, 'mockup_files'), 0); assert.equal(x.bucket.keys().length, 0);
  }
});

// =====================================================================================================
// What a client sees and what Cyndi sees
// =====================================================================================================

// =====================================================================================================
// What a client sees and what Cyndi sees
// =====================================================================================================
test('client list: no todo, no file of a round in preparation, progress {ready,total}, review count only for a role that can approve; status=todo is refused', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  // nothing submitted yet: three todos exist; the client sees them as bare cards (status todo, no files / comments / hash) plus the progress
  let list = await listMockups(w.db, asAdminA());
  assert.equal(list.groups.length, 1);
  let g = list.groups[0];
  assert.deepEqual(g.mockups.map((m) => m.status), ['todo', 'todo', 'todo']); assert.deepEqual(g.removed, []);
  assert.ok(g.mockups.every((m) => m.files.length === 0 && m.comments.length === 0 && m.contentHash === null && m.latestFile == null));
  assert.deepEqual(g.progress, { ready: 0, total: 3, approved: 0, picked: 0 });
  assert.equal(g.selectionConfirmed, true); assert.equal(g.selectionOpen, false); assert.equal(g.selectionStatus, 'confirmed');
  assert.deepEqual(g.project, { projectNo: w.projectNo, name: 'Autumn kit', phase: 'SELECTION_CONFIRMED' });
  assert.deepEqual(list.counts, { toReview: 0 });
  // Cyndi prepares a file for p1 (round in preparation) and submits p3 with two files
  await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: png(1), label: 'draft idea' });
  const s3 = await submitDesign(w, ids.p3, { n: 3, files: 2 });
  list = await listMockups(w.db, asAdminA());
  g = list.groups[0];
  assert.deepEqual(g.mockups.filter((m) => m.status !== 'todo').map((m) => m.productId), ['p3'], 'one submitted card; the others are bare todo cards');
  assert.deepEqual(g.mockups.find((m) => m.productId === 'p1').files, [], 'the file in preparation stays hidden');
  assert.deepEqual(g.progress, { ready: 1, total: 3, approved: 0, picked: 0 });
  assert.deepEqual(list.counts, { toReview: 1 });
  const card = g.mockups.find((m) => m.productId === 'p3');
  assert.equal(card.status, 'submitted'); assert.equal(card.round, 1); assert.equal(card.contentHash, s3.contentHash);
  assert.deepEqual(card.files.map((f) => [f.round, f.label]), [[1, 'view 1'], [1, 'view 2']]);
  assert.equal(card.productName, 'Tote'); assert.equal(card.sku, 'TB-03');
  assert.deepEqual(card.lines, [{ note: '' }]);
  // the design team sees the cards and the review count (it approves); a caller who can only view has no count
  const d = await listMockups(w.db, asDesignerA());
  assert.equal(d.groups[0].mockups.length, 3); assert.deepEqual(d.counts, { toReview: 1 });
  assert.equal((await listMockups(w.db, { ...asAdminA(), caps: ['mockup.view'] })).counts, undefined);
  // a todo mockup and a file in preparation are invisible to the client by id as well
  await rejects(getMockup(w.db, { ...asAdminA(), mockupId: ids.p1 }), 'NOT_FOUND');
  const prepFile = rows(w.sqlite, 'SELECT id FROM mockup_files WHERE mockup_id = ?', ids.p1)[0].id;
  await rejects(getFileForRead(w.db, { ...asAdminA(), kind: 'mockup', fileId: prepFile }), 'NOT_FOUND');
  await rejects(addComment(w.db, { ...asAdminA(), mockupId: ids.p1, body: 'can you see me?' }), 'WRONG_STATUS');
  // but Cyndi sees everything: the todo, the file in preparation and its uploader
  const cyndi = await listMockups(w.db, asCyndi());
  assert.deepEqual(cyndi.groups[0].mockups.map((m) => m.status).sort(), ['submitted', 'todo', 'todo']);
  assert.deepEqual(cyndi.groups[0].mockups.find((m) => m.productId === 'p1').files.map((f) => [f.round, f.uploadedBy]), [[null, 'cyndi-test']]);
  assert.equal(cyndi.groups[0].project.clientId, CLIENT_A);
  assert.equal((await getMockup(w.db, { ...asCyndi(), mockupId: ids.p1 })).status, 'todo');
  // filters
  assert.equal((await listMockups(w.db, { ...asAdminA(), status: 'submitted' })).groups[0].mockups.length, 1);
  assert.equal((await listMockups(w.db, { ...asAdminA(), status: 'approved' })).groups[0].mockups.length, 0);
  assert.equal((await listMockups(w.db, { ...asAdminA(), projectNo: w.projectNo })).groups.length, 1);
  await rejects(listMockups(w.db, { ...asAdminA(), status: 'todo' }), 'INVALID_INPUT', (e) => assert.equal(e.details.field, 'status'));
  await rejects(listMockups(w.db, { ...asAdminA(), status: 'bogus' }), 'INVALID_INPUT');
  await rejects(listMockups(w.db, { ...asAdminA(), projectNo: 'nonsense' }), 'INVALID_INPUT');
  await rejects(listMockups(w.db, { ...asAdminA(), projectNo: 'PRJ-26-999' }), 'NOT_FOUND');
  assert.equal((await listMockups(w.db, { ...asCyndi(), status: 'todo' })).groups[0].mockups.length, 2, 'Cyndi may filter by todo');
});
test('client response keys: no price, no stock, no storage key, no hash of the selection, no admin user name (key scan)', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  await designAndApprove(w, ids.p1);
  await submitDesign(w, ids.p3);
  await addComment(w.db, { ...asDesignerA(), mockupId: ids.p3, body: 'nice' });
  await uploadAsset(w.db, { ...asDesignerA(), bucket: w.bucket, projectNo: w.projectNo, bytes: png(1), fileName: 'logo.png' });
  const list = await listMockups(w.db, asDesignerA());
  const keys = [...keysOf(list)];
  // `progress.total` is a plain count of designs; it is the one key that matches the generic price regex and is allowed by name
  const priceLike = keys.filter((k) => PRICE_KEY_RE.test(k) && k !== 'total');
  assert.deepEqual(priceLike, [], `price-like keys: ${priceLike}`);
  assert.deepEqual(keys.filter((k) => STOCK_KEY_RE.test(k)), []);
  for (const k of ['r2_key', 'r2Key', 'key', 'sha256', 'selectionHash', 'selection_hash', 'linesHash', 'decidedIpHash', 'uploadedBy', 'ipHash']) assert.equal(keys.includes(k), false, k);
  assert.equal(JSON.stringify(list).includes('cyndi-test'), false, 'no admin user name');
  assert.equal(JSON.stringify(list).includes('mockups/7/'), false, 'no storage key');
  assert.equal(JSON.stringify(list).includes('assets/7/'), false);
  const one = await getMockup(w.db, { ...asDesignerA(), mockupId: ids.p3 });
  assert.deepEqual([...keysOf(one)].filter((k) => PRICE_KEY_RE.test(k) || STOCK_KEY_RE.test(k)), []);
});
test('a project with no selection and a project whose selection is open show the right flags; cancelled projects are not listed', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  const empty = await createProject(w.db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', fields: { title: 'Brand new' } });
  const cancelled = await createProject(w.db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', fields: { title: 'Gone' } });
  w.sqlite.prepare("UPDATE client_projects SET phase = 'CANCELLED' WHERE project_no = ?").run(cancelled.projectNo);
  await submitDesign(w, ids.p1);
  await reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A });
  const clientList = await listMockups(w.db, asAdminA());
  const clientNos = clientList.groups.map((g) => g.project.projectNo);
  assert.ok(!clientNos.includes(empty.projectNo), 'a client does not get a project that has no non-void mockup');
  assert.ok(clientNos.includes(w.projectNo), 'a reopened project keeps its mockups');
  await rejects(listMockups(w.db, { ...asAdminA(), projectNo: empty.projectNo }), 'NOT_FOUND');
  const list = await listMockups(w.db, { actor: { kind: 'cyndi_admin', id: 'admin' } });
  const byNo = Object.fromEntries(list.groups.map((g) => [g.project.projectNo, g]));
  assert.equal(byNo[cancelled.projectNo], undefined);
  assert.deepEqual({ s: byNo[empty.projectNo].selectionStatus, c: byNo[empty.projectNo].selectionConfirmed, o: byNo[empty.projectNo].selectionOpen, p: byNo[empty.projectNo].progress },
    { s: 'none', c: false, o: false, p: { ready: 0, total: 0, approved: 0, picked: 0 } });
  assert.deepEqual({ s: byNo[w.projectNo].selectionStatus, o: byNo[w.projectNo].selectionOpen }, { s: 'draft', o: true });
  assert.equal(byNo[w.projectNo].mockups[0].status, 'submitted', 'the card stays as it was');
  const todos = await listMockupTodos(w.db, { projectNo: w.projectNo });
  assert.ok(todos.items.every((i) => i.selectionOpen === true), 'Cyndi sees that the client reopened (Gate 1 closed)');
});
test('Cyndi\'s to do list: todo and returned only, oldest first, counts over all, filters, validation, no personal data', async () => {
  const w = await mockupWorld({ now: '2026-05-01T08:00:00.000Z' });
  const ids = mockupIds(w);
  // a second client with its own project: it must not appear when the list is narrowed to client A
  const b = await createProject(w.db, { clientId: CLIENT_B, userId: '10', createdBy: 'Admin B', fields: { title: 'Other kit' } });
  await setShowcaseItems(w.db, { projectNo: b.projectNo, actor: CYNDI, items: [{ productId: 'q1' }] });
  await publishShowcase(w.db, { projectNo: b.projectNo, actor: CYNDI });
  await ensureDraftSheet(w.db, { clientId: CLIENT_B, projectNo: b.projectNo, actor: { kind: 'client_user', id: '10' } });
  await addLine(w.db, { clientId: CLIENT_B, projectNo: b.projectNo, actor: { kind: 'client_user', id: '10' }, productId: 'q1', size: 'OS', qty: 2 });
  const bs = (await import('../functions/_lib/selection.js')).getProjectSelection;
  const bsheet = (await bs(w.db, { clientId: CLIENT_B, projectNo: b.projectNo })).sheet;
  await confirmSheet(w.db, { clientId: CLIENT_B, projectNo: b.projectNo, actor: { kind: 'client_user', id: '10' }, expectedRevision: bsheet.revision, expectedHash: bsheet.contentHash, now: '2026-05-02T08:00:00.000Z' });
  let t = await listMockupTodos(w.db);
  assert.deepEqual(t.counts, { mockups: 4, projects: 2 });
  assert.equal(t.items.length, 4);
  assert.deepEqual(t.items.map((i) => i.status), ['todo', 'todo', 'todo', 'todo']);
  assert.equal(t.items[3].clientId, CLIENT_B, 'the newest waiting item is last');
  assert.equal(t.items[0].waitingSince, '2026-05-01T08:00:00.000Z');
  assert.deepEqual(Object.keys(t.items[0]).sort(), ['clientId', 'clientName', 'image', 'mockupId', 'productId', 'productName', 'projectName', 'projectNo', 'returnReason', 'round', 'selectionOpen', 'sku', 'status', 'waitingSince']);
  const only = await listMockupTodos(w.db, { clientId: CLIENT_A });
  assert.deepEqual(only.counts, { mockups: 3, projects: 1 }); assert.equal(only.items.every((i) => i.clientId === CLIENT_A), true);
  assert.equal((await listMockupTodos(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).items.length, 3);
  assert.equal((await listMockupTodos(w.db, { clientId: CLIENT_B, projectNo: w.projectNo })).items.length, 0, 'the project of another client is simply not in the list');
  // submitting removes it from the list; a return brings it back with the reason and the time of the decision
  const s = await submitDesign(w, ids.p1, { now: '2026-05-03T08:00:00.000Z' });
  assert.equal((await listMockupTodos(w.db, { clientId: CLIENT_A })).counts.mockups, 2);
  await returnMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: s.round, reason: 'Logo too small', now: '2026-05-04T08:00:00.000Z' });
  t = await listMockupTodos(w.db, { clientId: CLIENT_A });
  assert.deepEqual(t.counts, { mockups: 3, projects: 1 });
  const ret = t.items.find((i) => i.status === 'returned');
  assert.deepEqual({ r: ret.round, why: ret.returnReason, since: ret.waitingSince, name: ret.productName }, { r: 1, why: 'Logo too small', since: '2026-05-04T08:00:00.000Z', name: 'Hoodie' });
  assert.equal(t.items[t.items.length - 1].status, 'returned', 'oldest first: the returned one waits since the 4th');
  // approved and void are not on the list; a cancelled project is not either
  await designAndApprove(w, ids.p3);
  assert.equal((await listMockupTodos(w.db, { clientId: CLIENT_A })).counts.mockups, 2);
  w.sqlite.prepare("UPDATE client_projects SET phase = 'CANCELLED' WHERE project_no = ?").run(b.projectNo);
  assert.deepEqual((await listMockupTodos(w.db)).counts, { mockups: 2, projects: 1 });
  // validation
  await rejects(listMockupTodos(w.db, { projectNo: 'nonsense' }), 'INVALID_INPUT');
  await rejects(listMockupTodos(w.db, { clientId: 'abc' }), 'INVALID_INPUT');
  await rejects(listMockupTodos(w.db, { clientId: 999 }), 'NOT_FOUND');
  assert.equal(JSON.stringify(await listMockupTodos(w.db)).includes('@'), false);
});

// =====================================================================================================
// Comments, brand assets, the read decision, audit
// =====================================================================================================
test('comments: text only, capped, control characters removed, author names from the same client, Gate 1 needed, audit holds the length only', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  await submitDesign(w, ids.p1);
  const html = '<img src=x onerror=alert(1)> & "quotes"';
  const c1 = await addComment(w.db, { ...asDesignerA(), mockupId: ids.p1, body: `  ${html}\u0000\u0007 \n second line  ` });
  assert.equal(c1.comment.side, 'client');
  const c2 = await addComment(w.db, { ...asCyndi(), mockupId: ids.p1, body: 'Thanks, noted.' });
  assert.equal(c2.comment.side, 'cyndi');
  const stored = rows(w.sqlite, 'SELECT author_kind, author_id, client_id, body FROM mockup_comments ORDER BY id');
  assert.equal(stored[0].body, `${html} \n second line`, 'stored as given: no HTML processing, control characters removed');
  assert.deepEqual(stored.map((r) => [r.author_kind, r.author_id, r.client_id]), [['client_user', '7', 7], ['cyndi_admin', 'cyndi-test', 7]]);
  const view = await getMockup(w.db, { ...asAdminA(), mockupId: ids.p1 });
  assert.deepEqual(view.comments.map((c) => [c.side, c.author]), [['client', 'designer-a'], ['cyndi', 'Cyndi']], 'Cyndi shows as "Cyndi", never as the admin user name');
  assert.equal(JSON.stringify(view).includes('cyndi-test'), false);
  // caps
  await rejects(addComment(w.db, { ...asCyndi(), mockupId: ids.p1, body: '' }), 'INVALID_INPUT');
  await rejects(addComment(w.db, { ...asCyndi(), mockupId: ids.p1, body: '   \n  ' }), 'INVALID_INPUT');
  await rejects(addComment(w.db, { ...asCyndi(), mockupId: ids.p1, body: 'x'.repeat(MOCKUP_LIMITS.COMMENT + 1) }), 'INVALID_INPUT');
  await rejects(addComment(w.db, { ...asCyndi(), mockupId: ids.p1, body: { $gt: '' } }), 'INVALID_INPUT');
  await addComment(w.db, { ...asCyndi(), mockupId: ids.p1, body: 'x'.repeat(MOCKUP_LIMITS.COMMENT) });
  const before = count(w.sqlite, 'mockup_comments');
  for (let i = before; i < MOCKUP_LIMITS.COMMENTS_PER_MOCKUP; i += 1) await addComment(w.db, { ...asCyndi(), mockupId: ids.p1, body: `n${i}` });
  await rejects(addComment(w.db, { ...asCyndi(), mockupId: ids.p1, body: 'one too many' }), 'LIMIT_EXCEEDED');
  // audit: ids and lengths, never the text
  const audit = rows(w.sqlite, "SELECT before_json, after_json, note FROM audit_log WHERE action = 'mockup.comment' ORDER BY id");
  assert.equal(audit.length, MOCKUP_LIMITS.COMMENTS_PER_MOCKUP);
  assert.deepEqual(JSON.parse(audit[0].after_json), { length: stored[0].body.length });
  assert.equal(JSON.stringify(audit).includes('onerror'), false);
});
test('brand assets: client_admin and client_designer upload, list and read them; they are NOT mockup files; the list shows names of the same client only', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const a = await uploadAsset(w.db, { ...asAdminA(), bucket: w.bucket, projectNo: w.projectNo, bytes: png(1), fileName: 'C:\\brand\\Logo final.PNG', now: '2026-05-01T10:00:00.000Z' });
  const b = await uploadAsset(w.db, { ...asDesignerA(), bucket: w.bucket, projectNo: w.projectNo, bytes: jpeg(2), fileName: 'pattern.jpg', now: '2026-05-01T11:00:00.000Z' });
  assert.deepEqual({ n: a.asset.name, t: a.asset.contentType, by: a.asset.by, p: a.asset.projectNo }, { n: 'Logo final.PNG', t: 'image/png', by: 'admin-a', p: w.projectNo });
  assert.deepEqual({ n: b.asset.name, t: b.asset.contentType, by: b.asset.by }, { n: 'pattern.jpg', t: 'image/jpeg', by: 'designer-a' });
  const list = await listAssets(w.db, { ...asDesignerA(), projectNo: w.projectNo });
  assert.deepEqual(list.assets.map((x) => x.name), ['Logo final.PNG', 'pattern.jpg']);
  assert.equal((await listAssets(w.db, { ...asCyndi(), projectNo: w.projectNo })).assets.length, 2);
  assert.equal((await listMockups(w.db, asAdminA())).groups[0].assets.length, 2);
  assert.equal(count(w.sqlite, 'mockup_files'), 0, 'an asset is never a mockup file');
  assert.equal(JSON.stringify(list).includes('assets/7'), false);
  // read decision
  const r = await getFileForRead(w.db, { ...asDesignerA(), kind: 'asset', fileId: a.asset.id });
  assert.deepEqual({ ct: r.contentType, size: r.size }, { ct: 'image/png', size: 64 });
  assert.ok(w.bucket.store.has(r.key));
  await rejects(getFileForRead(w.db, { ...asDesignerA(), kind: 'asset', fileId: 99999 }), 'NOT_FOUND');
  await rejects(getFileForRead(w.db, { ...asDesignerA(), kind: 'mockup', fileId: a.asset.id }), 'NOT_FOUND', undefined); // an asset id is not a mockup file id
  await rejects(getFileForRead(w.db, { ...asDesignerA(), kind: 'both', fileId: 1 }), 'INVALID_INPUT');
  await rejects(getFileForRead(w.db, { ...asDesignerA(), kind: 'asset', fileId: 'abc' }), 'INVALID_INPUT');
  // asset rows are audited without the file name
  const audit = rows(w.sqlite, "SELECT entity, entity_id, after_json FROM audit_log WHERE action = 'asset.upload'");
  assert.equal(audit.length, 2); assert.equal(JSON.stringify(audit).includes('Logo'), false);
  assert.deepEqual(audit.map((x) => x.entity_id), [w.projectNo, w.projectNo]);
});
test('the read decision for mockup files: the round is stamped (visible), todo and void-before-submit are not, Cyndi opens everything; the stored type is returned', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  const prep = await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: webp(1) });
  await rejects(getFileForRead(w.db, { ...asDesignerA(), kind: 'mockup', fileId: prep.file.id }), 'NOT_FOUND');
  const cyn = await getFileForRead(w.db, { ...asCyndi(), kind: 'mockup', fileId: prep.file.id });
  assert.equal(cyn.contentType, 'image/webp'); assert.match(cyn.key, /^mockups\//);
  await submitMockup(w.db, { ...asCyndi(), mockupId: ids.p1 });
  const seenByClient = await getFileForRead(w.db, { ...asDesignerA(), kind: 'mockup', fileId: prep.file.id });
  assert.deepEqual({ ct: seenByClient.contentType, key: seenByClient.key, sha: seenByClient.sha256 }, { ct: 'image/webp', key: cyn.key, sha: cyn.sha256 });
  assert.equal(seenByClient.sha256.length, 64);
  await rejects(getFileForRead(w.db, { ...asAdminB(), kind: 'mockup', fileId: prep.file.id }), 'NOT_FOUND');
  await rejects(getFileForRead(w.db, { ...asCyndi({ clientId: CLIENT_B }), kind: 'mockup', fileId: prep.file.id }), 'NOT_FOUND');
  // after a return the OLD round stays readable while the mockup is returned; once revived from void as todo it is hidden again
  await returnMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: 1, reason: 'again' });
  assert.ok(await getFileForRead(w.db, { ...asDesignerA(), kind: 'mockup', fileId: prep.file.id }));
  w.sqlite.prepare("UPDATE mockups SET status = 'void' WHERE id = ?").run(ids.p1);
  assert.ok(await getFileForRead(w.db, { ...asDesignerA(), kind: 'mockup', fileId: prep.file.id }), 'a void mockup that was submitted stays readable (read-only)');
  w.sqlite.prepare("UPDATE mockups SET status = 'todo', decided_by = NULL, decided_at = NULL, decision_note = NULL, content_hash = NULL, submitted_at = NULL WHERE id = ?").run(ids.p1);
  await rejects(getFileForRead(w.db, { ...asDesignerA(), kind: 'mockup', fileId: prep.file.id }), 'NOT_FOUND');
});
test('audit rows of steps 4-5 hold ids, rounds, counts and hashes only: no names, no e-mail, no label, no file name, no comment text, no reason', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: ids.p1, bytes: png(1), label: 'Secret label front' });
  const s = await submitDesign(w, ids.p1, { n: 2 });
  await addComment(w.db, { ...asDesignerA(), mockupId: ids.p1, body: 'Private feedback text' });
  await returnMockup(w.db, { ...asAdminA(), mockupId: ids.p1, round: s.round, reason: 'Reason with Ünïcode and name Megan', ipHash: 'a'.repeat(64) });
  await designAndApprove(w, ids.p3);
  await uploadAsset(w.db, { ...asAdminA(), bucket: w.bucket, projectNo: w.projectNo, bytes: png(3), fileName: 'Confidential logo.png' });
  const all = rows(w.sqlite, "SELECT * FROM audit_log WHERE entity IN ('mockup', 'project_asset') OR action = 'project.phase'");
  const mine = all.filter((r) => r.entity === 'mockup' || r.entity === 'project_asset');
  assert.ok(mine.length >= 9);
  const text = JSON.stringify(all);
  for (const needle of ['@', 'Secret label', 'Private feedback', 'Megan', 'Ünïcode', 'Confidential', 'Autumn kit', 'admin-a', 'designer-a', 'cyndi-test@']) assert.equal(text.includes(needle), false, `audit holds "${needle}"`);
  for (const r of mine) {
    for (const col of ['before_json', 'after_json']) if (r[col]) assert.match(r[col], /^\{("[A-Za-z]+":("[A-Za-z0-9_/+.-]+"|\d+|null|true|false),?)+\}$/, `${r.action} ${col}`);
    assert.equal(r.note, null);
    assert.ok(['client_user', 'cyndi_admin'].includes(r.actor_kind));
    assert.equal(r.client_id, CLIENT_A);
  }
  assert.deepEqual([...new Set(mine.map((r) => r.action))].sort(), ['asset.upload', 'mockup.approve', 'mockup.comment', 'mockup.file_add', 'mockup.option_add', 'mockup.return', 'mockup.submit', 'mockups.sync']);
  const ret = JSON.parse(all.find((r) => r.action === 'mockup.return').after_json);
  assert.deepEqual(ret, { status: 'returned', round: 1, reasonLength: 'Reason with Ünïcode and name Megan'.length });
  assert.equal(all.find((r) => r.action === 'mockup.return').ip_hash, 'a'.repeat(64));
  assert.equal(all.find((r) => r.action === 'mockup.submit').actor_kind, 'cyndi_admin');
  assert.equal(all.find((r) => r.action === 'mockup.approve').actor_kind, 'client_user');
});
test('no e-mail is ever queued or sent by steps 3-5 (D31): the mail tables stay empty through the whole flow', async () => {
  const w = await mockupWorld();
  const ids = mockupIds(w);
  for (const id of Object.values(ids)) await designAndApprove(w, id);
  await addComment(w.db, { ...asCyndi(), mockupId: ids.p1, body: 'hi' });
  const tables = rows(w.sqlite, "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE '%outbox%' OR name LIKE '%mail%')").map((r) => r.name);
  for (const t of tables) assert.equal(count(w.sqlite, t), 0, `${t} is empty`);
  const src = readFileSync(new URL('../functions/_lib/mockups.js', import.meta.url), 'utf8') + readFileSync(new URL('../functions/_lib/mockup-sql.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n'), /mailer|sendEmail|email_outbox|Resend/i);
});
test('SCHEMA_MISSING when a table disappears under the code; CONFLICT when the sheet moves between the read and the batch', async () => {
  const w = await mockupWorld({ world: { D: false } });
  const ids = mockupIds(w);
  // CONFLICT: a repair call whose sheet changes revision after it was read
  const racing = { prepare: (sql) => w.db.prepare(sql), batch: async (stmts) => { w.sqlite.prepare('UPDATE selection_sheets SET revision = revision + 1 WHERE project_no = ?').run(w.projectNo); return w.db.batch(stmts); } };
  await rejects(ensureMockupTodos(racing, { projectNo: w.projectNo, clientId: CLIENT_A }), 'CONFLICT', (e) => assert.equal(e.status, 409));
  // SCHEMA_MISSING (the schema helper is cached per binding, so the code does not know the table went away)
  await listMockups(w.db, asAdminA());
  w.sqlite.exec('DROP TABLE project_assets');
  await rejects(uploadAsset(w.db, { ...asAdminA(), bucket: w.bucket, projectNo: w.projectNo, bytes: png(1) }), 'SCHEMA_MISSING', (e) => assert.equal(e.status, 503));
  assert.ok(ids.p1);
});
test('design options (0027): several options per round, labels A, B, C, per-option images, one submit, the client picks one, Gate 2 needs the pick, re-pick until an order exists', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const ids = mockupIds(w);
  const m = ids.p1;
  const a = await addMockupOption(w.db, { ...asCyndi(), mockupId: m, description: 'Front print' });
  const b = await addMockupOption(w.db, { ...asCyndi(), mockupId: m, description: 'Back print' });
  const c = await addMockupOption(w.db, { ...asCyndi(), mockupId: m });
  assert.deepEqual([a.option.label, b.option.label, c.option.label], ['A', 'B', 'C']);
  await rejects(addMockupOption(w.db, { ...asCyndi(), mockupId: m, description: 'x'.repeat(301) }), 'INVALID_INPUT');
  await rejects(addMockupOption(w.db, { ...asAdminA(), mockupId: m }), 'NO_CAPABILITY');
  // with several options an image must name its option; each option has its own images
  await rejects(uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: m, bytes: png(1) }), 'OPTION_REQUIRED');
  await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: m, bytes: png(1), optionId: a.option.id });
  await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: m, bytes: png(2), optionId: a.option.id });
  await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: m, bytes: png(3), optionId: b.option.id });
  await rejects(submitMockup(w.db, { ...asCyndi(), mockupId: m }), 'NO_FILES', (e) => assert.match(e.message, /Option C/));
  await deleteMockupOption(w.db, { ...asCyndi(), optionId: c.option.id, bucket: w.bucket });
  const d = await addMockupOption(w.db, { ...asCyndi(), mockupId: m });
  assert.equal(d.option.label, 'C', 'the next label after the highest one in preparation');
  await deleteMockupOption(w.db, { ...asCyndi(), optionId: d.option.id });
  await updateMockupOption(w.db, { ...asCyndi(), optionId: b.option.id, description: 'Back print, large' });
  await reorderMockupOptions(w.db, { ...asCyndi(), mockupId: m, optionIds: [b.option.id, a.option.id] });
  await rejects(reorderMockupFiles(w.db, { ...asCyndi(), mockupId: m, fileIds: [1] }), 'OPTION_REQUIRED');
  const s = await submitMockup(w.db, { ...asCyndi(), mockupId: m });
  assert.equal(s.options, 2);
  const shas = (label) => rows(w.sqlite, "SELECT f.sha256 FROM mockup_files f JOIN mockup_options o ON o.id = f.option_id WHERE o.label = ? AND o.mockup_id = ? ORDER BY f.position, f.id", label, m).map((r) => r.sha256);
  const expected = createHash('sha256').update(JSON.stringify(['mk3', 1, [['B', 'Back print, large', shas('B')], ['A', 'Front print', shas('A')]]])).digest('hex');
  assert.equal(s.mockup.contentHash, expected, 'mk3: options in position order with label, description and image hashes');
  await rejects(updateMockupOption(w.db, { ...asCyndi(), optionId: a.option.id, description: 'late' }), 'WRONG_STATUS');
  // the client sees both options of the round; the picked one is not set yet
  const view = await getMockup(w.db, { ...asAdminA(), mockupId: m });
  assert.deepEqual(view.options.map((o) => [o.label, o.files.length, !!o.main]), [['B', 1, true], ['A', 2, true]]);
  assert.equal(view.pickedOptionId, null);
  const hash = s.mockup.contentHash;
  const pickIt = (optionId, extra = {}) => pickMockup(w.db, { ...asAdminA(), mockupId: m, round: 1, optionId, ...extra });
  const approveIt = (extra = {}) => approveMockup(w.db, { ...asAdminA(), mockupId: m, round: 1, contentHash: hash, ...extra });
  // approve needs a pick first (two options)
  await rejects(approveIt(), 'OPTION_REQUIRED');
  await rejects(pickIt(undefined), 'INVALID_INPUT');
  await rejects(pickIt(99999), 'NOT_FOUND');
  await rejects(pickMockup(w.db, { ...asViewerA(), mockupId: m, round: 1, optionId: b.option.id }), 'NO_CAPABILITY');
  await rejects(pickMockup(w.db, { ...asCyndi(), mockupId: m, round: 1, optionId: b.option.id }), 'NO_CAPABILITY');
  // "Pick this" only selects: the status stays submitted, nothing is approved, Gate 2 stays closed
  const picked = await pickIt(b.option.id);
  assert.equal(picked.mockup.pickedOptionId, b.option.id);
  assert.deepEqual({ status: mockupRow(w, m).status, picked: mockupRow(w, m).picked_option_id, by: mockupRow(w, m).picked_by, decided: mockupRow(w, m).decided_at }, { status: 'submitted', picked: b.option.id, by: 6, decided: null });
  assert.equal(count(w.sqlite, 'audit_log', "action = 'mockup.approve'"), 0);
  // pick again, any number of times (the same pick again changes nothing)
  assert.equal((await pickIt(a.option.id)).changed, true);
  assert.equal((await pickIt(a.option.id)).changed, false);
  await pickIt(b.option.id);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'mockup.pick'"), 3);
  const view1 = await getMockup(w.db, { ...asAdminA(), mockupId: m });
  assert.equal(view1.status, 'submitted'); assert.equal(view1.picked.label, 'B'); assert.equal(view1.latestFile.id, view1.options[0].files[0].id, 'the preview is the picked option');
  // the project list counts the pick: "Approve 1 design" once something is picked, and the group progress says picked / approved
  const overview = (await listClientProjects(w.db, { clientId: 7, caps: ROLE_CAPS.client_admin ? new Set(ROLE_CAPS.client_admin) : caps('client_admin'), companyName: 'HRT' })).projects.find((x) => x.projectNo === w.projectNo);
  assert.equal(overview.nextAction.label, 'Approve 1 design');
  assert.equal(overview.mockups.picked, 1);
  assert.equal((await listMockups(w.db, asAdminA())).groups[0].progress.picked, 1);
  // a stale approve (another option than the stored pick) is refused
  await rejects(approveIt({ optionId: a.option.id }), 'STALE_VERSION');
  await rejects(approveMockup(w.db, { ...asViewerA(), mockupId: m, round: 1, contentHash: hash }), 'NO_CAPABILITY');
  // approve: status approved with the picked option, who and when recorded
  const done = await approveIt({ optionId: b.option.id });
  assert.equal(done.mockup.status, 'approved');
  assert.deepEqual({ status: mockupRow(w, m).status, picked: mockupRow(w, m).picked_option_id, by: mockupRow(w, m).decided_by }, { status: 'approved', picked: b.option.id, by: 6 });
  assert.equal(count(w.sqlite, 'audit_log', "action = 'mockup.approve'"), 1);
  const after = await getMockup(w.db, { ...asAdminA(), mockupId: m });
  assert.equal(after.picked.label, 'B'); assert.equal(after.picked.by, 'admin-a');
  // the other products (one option each) need no pick; Gate 2 opens with the last approval
  assert.notEqual(phaseOf(w), 'MOCKUP_APPROVED');
  await designAndApprove(w, ids.p3); await designAndApprove(w, ids.p5);
  assert.equal(phaseOf(w), 'MOCKUP_APPROVED');
  // a pick that disappears (direct SQL) closes Gate 2 again: approved alone is not enough when the round has options
  const sheet = await sheetOf(w);
  w.sqlite.exec('DROP TRIGGER IF EXISTS trg_mockups_pick_valid');
  w.sqlite.prepare('UPDATE mockups SET picked_option_id = NULL WHERE id = ?').run(m);
  assert.equal(w.sqlite.prepare(`SELECT ${gate2ConditionSql('?1', '?2', '?3')} AS ok`).get(w.projectNo, sheet.revision, sheet.contentHash).ok, 0);
  w.sqlite.prepare('UPDATE mockups SET picked_option_id = ? WHERE id = ?').run(b.option.id, m);
  // change before an order: another pick takes the approval back (picked, not approved), Gate 2 closes, the project leaves MOCKUP_APPROVED
  const before = mockupRow(w, m);
  const re = await pickIt(a.option.id);
  assert.equal(re.mockup.status, 'submitted');
  const now = mockupRow(w, m);
  assert.deepEqual([now.status, now.picked_option_id, now.decided_at, now.round, now.content_hash], ['submitted', a.option.id, null, before.round, before.content_hash]);
  assert.equal(phaseOf(w), 'SELECTION_CONFIRMED');
  assert.equal((await assertGate2(w.db, w.projectNo)).ok, false, 'a pick alone is not an approval');
  assert.equal(count(w.sqlite, 'audit_log', "action = 'mockup.unapprove'"), 1);
  // approve again, then "Undo approval": back to picked, not approved, the pick is kept
  await approveIt();
  assert.equal(phaseOf(w), 'MOCKUP_APPROVED');
  const un = await unapproveMockup(w.db, { ...asAdminA(), mockupId: m, round: 1 });
  assert.equal(un.mockup.status, 'submitted'); assert.equal(un.gate2.ok, false);
  assert.deepEqual([mockupRow(w, m).status, mockupRow(w, m).picked_option_id, phaseOf(w)], ['submitted', a.option.id, 'SELECTION_CONFIRMED']);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'mockup.unapprove'"), 2);
  await rejects(unapproveMockup(w.db, { ...asAdminA(), mockupId: m, round: 1 }), 'WRONG_STATUS');
  await rejects(unapproveMockup(w.db, { ...asViewerA(), mockupId: m, round: 1 }), 'NO_CAPABILITY');
  await approveIt();
  assert.equal(phaseOf(w), 'MOCKUP_APPROVED');
  // once a live purchase order exists, picks, approvals and undo are locked
  w.sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, project_no, client_id)
    VALUES ('ORD-26-901-01', 6, 'N', 'n@example.com', '[]', 1, 1, 'confirmed', 't', 't', ?, 7)`).run(w.projectNo);
  await rejects(pickIt(b.option.id), 'ORDER_EXISTS');
  await rejects(unapproveMockup(w.db, { ...asAdminA(), mockupId: m, round: 1 }), 'ORDER_EXISTS');
  assert.deepEqual([mockupRow(w, m).status, mockupRow(w, m).picked_option_id], ['approved', a.option.id]);
  assert.equal((await listMockups(w.db, asAdminA())).groups[0].orderLocked, true);
  // a cancelled order does not lock
  w.sqlite.prepare("UPDATE orders SET status = 'cancelled' WHERE order_no = 'ORD-26-901-01'").run();
  assert.equal((await pickIt(b.option.id)).mockup.status, 'submitted');
});
test('design options: a design prepared before options existed (images without option) is adopted as option A; a return keeps the round as an earlier round', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const m = mockupIds(w).p3;
  // what the old code wrote between part C and the deploy: an image in preparation without option
  w.sqlite.prepare("INSERT INTO mockup_files (mockup_id, label, r2_key, content_type, size_bytes, sha256, round, uploaded_by, created_at, position) VALUES (?, '', 'k-old', 'image/png', 5, ?, NULL, 'x', 't', 1)").run(m, 'a'.repeat(64));
  const s = await submitMockup(w.db, { ...asCyndi(), mockupId: m });
  assert.equal(s.options, 1);
  assert.deepEqual(rows(w.sqlite, 'SELECT label, round FROM mockup_options WHERE mockup_id = ?', m), [{ label: 'A', round: 1 }]);
  await returnMockup(w.db, { ...asAdminA(), mockupId: m, round: 1, reason: 'Bigger' });
  await submitDesign(w, m, { n: 7 });
  const v = await getMockup(w.db, { ...asAdminA(), mockupId: m });
  assert.equal(v.round, 2);
  assert.deepEqual(v.earlierRounds.map((x) => [x.round, x.options.map((o) => o.label)]), [[1, ['A']]]);
  assert.deepEqual(v.options.map((o) => o.label), ['A'], 'labels restart at A each round');
});
test('every error code of the mockup layer was reached by a test above; errors carry a suggested HTTP status', () => {
  const missing = MOCKUP_ERROR_CODES.filter((c) => !seen.has(c));
  assert.deepEqual(missing, [], `codes without a test: ${missing.join(', ')}`);
  assert.equal(new Set(MOCKUP_ERROR_CODES).size, MOCKUP_ERROR_CODES.length);
  assert.equal(new MockupError('NO_CAPABILITY').status, 403);
  assert.equal(new MockupError('FILE_TOO_LARGE').status, 413);
  assert.equal(new MockupError('STORAGE_UNAVAILABLE').status, 503);
  assert.ok(new MockupError('X', 'm', { status: 418 }).status === 418);
  assert.ok(new MockupError('NOT_FOUND') instanceof SelectionError, 'endpoints can map both with one instanceof');
});
