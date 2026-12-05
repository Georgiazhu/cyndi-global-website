// S3a data layer (steps 1-3, Gate 1): migration 0021 A/B/C/D, the run-time schema helper and the pure domain
// library functions/_lib/selection.js. No HTTP, no endpoint (the wiring is a later job).
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/selection.test.mjs   (Node >= 22.5)
// Every name, address and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  LEGACY_STAGE_BY_PHASE, LIMITS, PROJECT_PHASES, SELECTION_ERROR_CODES, SelectionError, addLine, addShowcaseItem, adminProjectClientId,
  assertGate1, computeContentHash, confirmSheet, createDraftSheet, createProject, ensureDraftSheet,
  gate1ConditionSql, getProjectSelection, getPublishedShowcase, getShowcase, legacyAddToDraft, legacyShortlistToDraft, legacyStageForPhase,
  listShortlist, publishShowcase, removeLine, removeShowcaseItem, reopenSheet, setShowcaseItems, syncLegacyStage, unpublishShowcase,
  updateLine, validateProjectFields,
} from '../functions/_lib/selection.js';
import { MOCKUP_FILES_DDL, SEL_COLUMNS, SEL_MOCKUPS_DDL, SEL_TABLES_DDL, ensureSelectionSchema } from '../functions/_lib/selection-schema.js';
import { PRICE_KEY_RE, STOCK_KEY_RE } from '../functions/_lib/client-scope.js';
import { applyOneByOne, applyWhole, readMigration, snapshot, verificationRows } from './helpers/apply-migration.mjs';
import {
  A_ADMIN, B_ADMIN, CLIENT_A, CLIENT_B, CYNDI, MIGRATIONS_0021, T0, count, d1, insertProject, one, rows, selSqlite, selWorld,
} from './helpers/selection-fixture.mjs';

const allOk = (r) => r.length > 0 && r.every((x) => x.found === x.expected);
const seen = new Set();
/** Await a promise that must reject with a SelectionError of this code; records the code for the coverage test. */
async function rejects(promise, code, check) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  assert.ok(err, `expected ${code}, but the call succeeded`);
  assert.ok(err instanceof SelectionError, `expected SelectionError ${code}, got ${err?.stack || err}`);
  assert.equal(err.code, code, `${code} expected, got ${err.code}: ${err.message}`);
  assert.equal(typeof err.status, 'number');
  seen.add(code);
  if (check) check(err);
  return err;
}
const argsA = (projectNo, extra = {}) => ({ clientId: CLIENT_A, projectNo, actor: A_ADMIN, ...extra });
const argsB = (projectNo, extra = {}) => ({ clientId: CLIENT_B, projectNo, actor: B_ADMIN, ...extra });

/**
 * A project of client A at the SHOWCASE step with a published Showcase of p1, p2, p3, p5, p6 (and a project of
 * client B with q1). `world` options are passed to selSqlite (D: false = no triggers installed).
 */
async function ready({ world = {}, items = ['p1', 'p2', 'p3', 'p5', 'p6'], withB = false } = {}) {
  const w = selWorld(world);
  const created = await createProject(w.db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', fields: { title: 'Autumn kit' } });
  await setShowcaseItems(w.db, { projectNo: created.projectNo, actor: CYNDI, items: items.map((productId) => ({ productId })) });
  await publishShowcase(w.db, { projectNo: created.projectNo, actor: CYNDI });
  const out = { ...w, projectNo: created.projectNo };
  if (withB) {
    const b = await createProject(w.db, { clientId: CLIENT_B, userId: '10', createdBy: 'Admin B', fields: { title: 'Other kit' } });
    await setShowcaseItems(w.db, { projectNo: b.projectNo, actor: CYNDI, items: [{ productId: 'q1' }] });
    await publishShowcase(w.db, { projectNo: b.projectNo, actor: CYNDI });
    out.projectNoB = b.projectNo;
  }
  return out;
}
/** Draft with two lines (hoodie black S x10, tote x5), ready to confirm. */
async function withDraft(w) {
  await ensureDraftSheet(w.db, argsA(w.projectNo));
  await addLine(w.db, argsA(w.projectNo, { productId: 'p1', colorId: 'blk', size: 'S', qty: 10, note: 'for the team' }));
  await addLine(w.db, argsA(w.projectNo, { productId: 'p3', qty: 5 }));
  const g = await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo });
  return g.sheet;
}
const confirmArgs = (w, sheet, extra = {}) => argsA(w.projectNo, { expectedRevision: sheet.revision, expectedHash: sheet.contentHash, ...extra });
const phaseOf = (sqlite, no) => ({ ...one(sqlite, 'SELECT phase, stage FROM client_projects WHERE project_no = ?', no) });
const sqlThrows = (sqlite, sql, re, ...binds) => assert.throws(() => sqlite.prepare(sql).run(...binds), re, sql);
const keysOf = (v, acc = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, acc));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { acc.add(k); keysOf(x, acc); }
  return acc;
};

// =====================================================================================================
// Migration 0021: files, order, replay, verification queries
// =====================================================================================================
test('0021: A -> B (statement by statement) -> C -> D succeed on a database after 0020 and every verification row matches', () => {
  const sqlite = selSqlite({ A: false, B: false, C: false, D: false });
  applyWhole(sqlite, MIGRATIONS_0021.A);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0021.A)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0021.A)));
  const b = applyOneByOne(sqlite, MIGRATIONS_0021.B);
  assert.equal(b.length, 6, 'six ALTER statements');
  assert.deepEqual(b.filter((r) => r.error), []);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0021.B)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0021.B)));
  applyWhole(sqlite, MIGRATIONS_0021.C);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0021.C)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0021.C)));
  applyWhole(sqlite, MIGRATIONS_0021.D);
  const d = verificationRows(sqlite, MIGRATIONS_0021.D);
  assert.ok(allOk(d), JSON.stringify(d));
  assert.equal(d[0].found, 11);
});
test('0021: a verification query that finds something missing reports found <> expected (it is not vacuous)', () => {
  const sqlite = selSqlite({ A: false, B: false, C: false, D: false });
  applyWhole(sqlite, MIGRATIONS_0021.A);
  sqlite.exec('DROP INDEX ux_selection_lines_variant');
  assert.equal(allOk(verificationRows(sqlite, MIGRATIONS_0021.A)), false);
  // B before the ALTERs: 0 of 6 columns
  const fresh = selSqlite({ B: false, C: false, D: false });
  const b = verificationRows(fresh, MIGRATIONS_0021.B);
  assert.equal(b[0].found, 0);
  assert.equal(b[0].expected, 6);
  // D before the triggers: 0 of 11
  assert.equal(verificationRows(selSqlite({ D: false }), MIGRATIONS_0021.D)[0].found, 0);
});
test('0021: replaying A, C and D changes nothing; B is the only part that cannot be replayed (duplicate column name)', () => {
  const sqlite = selSqlite({ C: false, D: false });
  // legacy rows exist when C runs the first time
  insertProject(sqlite, { project_no: 'PRJ-26-801', stage: 2, shortlist_json: '[["Hoodie","HD-01",38,""]]' });
  insertProject(sqlite, { project_no: 'PRJ-26-802', status: 'completed', stage: 3 });
  applyWhole(sqlite, MIGRATIONS_0021.C);
  applyWhole(sqlite, MIGRATIONS_0021.D);
  const before = snapshot(sqlite);
  for (let i = 0; i < 2; i++) {
    applyWhole(sqlite, MIGRATIONS_0021.A);
    applyWhole(sqlite, MIGRATIONS_0021.C);
    applyWhole(sqlite, MIGRATIONS_0021.D);
    assert.equal(snapshot(sqlite), before, `replay #${i + 1} must change no row and no schema object`);
  }
  const replayB = applyOneByOne(sqlite, MIGRATIONS_0021.B);
  assert.equal(replayB.length, 6);
  for (const r of replayB) assert.match(r.error || '', /duplicate column name/i, r.sql);
  assert.equal(snapshot(sqlite), before, 'a failed B replay changes nothing');
  assert.throws(() => applyWhole(sqlite, MIGRATIONS_0021.B), /duplicate column name/i, 'B as a whole file is not re-runnable');
});
test('0021: the verification queries use at most 5 compound terms (D1 limit) and the files carry the warnings', () => {
  for (const f of Object.values(MIGRATIONS_0021)) {
    const sql = readMigration(f);
    const marker = sql.indexOf('-- VERIFICATION');
    assert.ok(marker > 0, `${f}: verification query`);
    const query = sql.slice(marker).split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    const terms = (query.match(/\bUNION ALL\b/g) || []).length + 1;
    assert.ok(terms <= 5, `${f}: ${terms} terms`);
    for (const line of sql.split('\n').filter((l) => l.includes('--remote'))) assert.match(line, /Never use/, `${f}: --remote only appears in the warning`);
  }
  assert.match(readMigration(MIGRATIONS_0021.B), /NOT RE-RUNNABLE/);
  assert.match(readMigration(MIGRATIONS_0021.B), /ONE STATEMENT AT A TIME/);
  assert.doesNotMatch(readMigration(MIGRATIONS_0021.B), /client_id INTEGER/, 'client_projects.client_id is 0020');
  for (const f of [MIGRATIONS_0021.A, MIGRATIONS_0021.B, MIGRATIONS_0021.C]) assert.doesNotMatch(readMigration(f), /CREATE TRIGGER/i, `${f} has no trigger`);
  assert.match(readMigration(MIGRATIONS_0021.A), /RE-RUNNABLE/);
  assert.match(readMigration(MIGRATIONS_0021.C), /RE-RUNNABLE/);
  const d = readMigration(MIGRATIONS_0021.D);
  const dCode = d.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.equal((dCode.match(/CREATE TRIGGER IF NOT EXISTS/g) || []).length, 11);
  assert.equal((dCode.match(/CREATE TRIGGER/g) || []).length, 11, 'nothing but IF NOT EXISTS triggers');
  assert.match(d, /-- ROLLBACK/);
  assert.equal((d.match(/DROP TRIGGER IF EXISTS/g) || []).length, 11);
  assert.doesNotMatch(dCode, /project_showcases[\s\S]{0,200}(version|superseded)/, 'no versioned-Showcase trigger is left');
  for (const name of dCode.match(/trg_\w+/g)) assert.ok(d.includes(`DROP TRIGGER IF EXISTS ${name};`), `rollback drops ${name}`);
});
test('0021 D: rollback block drops every trigger, then re-pasting D installs them again', () => {
  const sqlite = selSqlite();
  const drops = readMigration(MIGRATIONS_0021.D).split('\n').filter((l) => /^--\s+DROP TRIGGER/.test(l)).map((l) => l.replace(/^--\s+/, ''));
  assert.equal(drops.length, 11);
  for (const sql of drops) sqlite.exec(sql);
  assert.equal(count(sqlite, 'sqlite_master', "type = 'trigger' AND name LIKE 'trg_%' AND name NOT LIKE 'trg_client_admin%' AND name NOT LIKE 'trg_portal%' AND name NOT LIKE 'trg_audit%'"), 0);
  assert.equal(verificationRows(sqlite, MIGRATIONS_0021.D)[0].found, 0);
  applyWhole(sqlite, MIGRATIONS_0021.D);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0021.D)));
});
test('0021 C: backfill follows D12 option B (only phase; no sheet, no legacy column, old columns untouched)', () => {
  const sqlite = selSqlite({ C: false, D: false });
  const shortlist = '[["Hoodie","HD-01",38,"i.png"]]';
  insertProject(sqlite, { project_no: 'PRJ-26-811', stage: 1, shortlist_json: '[]' });                       // stays BRIEF
  insertProject(sqlite, { project_no: 'PRJ-26-812', stage: 1, shortlist_json: shortlist });                  // -> SHOWCASE
  insertProject(sqlite, { project_no: 'PRJ-26-813', stage: 2, shortlist_json: shortlist, mockups_json: '[{"x":1}]' }); // -> SHOWCASE (confirmation does not count)
  insertProject(sqlite, { project_no: 'PRJ-26-814', stage: 3, shortlist_json: shortlist, mockups_json: '[{"x":1}]' }); // -> SHOWCASE
  insertProject(sqlite, { project_no: 'PRJ-26-815', stage: 3, status: 'completed', shortlist_json: shortlist }); // -> ORDER_CONFIRMED
  insertProject(sqlite, { project_no: 'PRJ-26-816', stage: 2, shortlist_json: shortlist, client_id: null });  // no client: still gets its phase
  insertProject(sqlite, { project_no: 'PRJ-26-817', stage: 1, shortlist_json: '' });                         // empty string counts as empty
  const legacyBefore = JSON.stringify(rows(sqlite, 'SELECT project_no, stage, status, shortlist_json, mockups_json FROM client_projects ORDER BY project_no'));
  applyWhole(sqlite, MIGRATIONS_0021.C);
  const phases = Object.fromEntries(rows(sqlite, 'SELECT project_no, phase FROM client_projects').map((r) => [r.project_no, r.phase]));
  assert.deepEqual(phases, {
    'PRJ-26-811': 'BRIEF', 'PRJ-26-812': 'SHOWCASE', 'PRJ-26-813': 'SHOWCASE', 'PRJ-26-814': 'SHOWCASE',
    'PRJ-26-815': 'ORDER_CONFIRMED', 'PRJ-26-816': 'SHOWCASE', 'PRJ-26-817': 'BRIEF',
  });
  assert.equal(JSON.stringify(rows(sqlite, 'SELECT project_no, stage, status, shortlist_json, mockups_json FROM client_projects ORDER BY project_no')), legacyBefore,
    'stage, status, shortlist_json and mockups_json are not changed');
  assert.equal(count(sqlite, 'selection_sheets'), 0, 'no header-only legacy sheet');
  assert.equal(count(sqlite, 'selection_sheet_lines'), 0);
  assert.equal(count(sqlite, 'mockups'), 0);
  assert.equal(count(sqlite, 'project_showcases'), 0);
  assert.deepEqual(rows(sqlite, "SELECT name FROM pragma_table_info('selection_sheets') WHERE name LIKE '%legacy%'"), []);
  assert.deepEqual(rows(sqlite, "SELECT name FROM pragma_table_info('selection_sheet_lines') WHERE name LIKE '%legacy%'"), []);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0021.C)));
  // a project that is already beyond BRIEF is never moved back
  sqlite.prepare("UPDATE client_projects SET phase = 'SELECTION_CONFIRMED' WHERE project_no = 'PRJ-26-812'").run();
  applyWhole(sqlite, MIGRATIONS_0021.C);
  assert.equal(one(sqlite, "SELECT phase FROM client_projects WHERE project_no = 'PRJ-26-812'").phase, 'SELECTION_CONFIRMED');
});
test('0021 C: the verification query catches a legacy project that was missed and an invalid phase', () => {
  const sqlite = selSqlite({ C: false, D: false });
  insertProject(sqlite, { project_no: 'PRJ-26-821', stage: 2, shortlist_json: '[["a","b",1,""]]' });
  assert.equal(allOk(verificationRows(sqlite, MIGRATIONS_0021.C)), false, 'before the backfill the check reports the project');
  applyWhole(sqlite, MIGRATIONS_0021.C);
  sqlite.prepare("UPDATE client_projects SET phase = 'WEIRD'").run();
  assert.equal(allOk(verificationRows(sqlite, MIGRATIONS_0021.C)), false);
});
test('0021: the run-time schema helper creates the same tables, columns and indexes as the files, and no triggers', async () => {
  const viaFiles = selSqlite({ D: false });
  const viaCode = selSqlite({ A: false, B: false, C: false, D: false });
  await ensureSelectionSchema(d1(viaCode));
  const cols = (db, t) => db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS d, pk FROM pragma_table_info('${t}') ORDER BY name`).all();
  for (const t of ['project_showcases', 'project_showcase_items', 'selection_sheets', 'selection_sheet_lines', 'client_projects']) {
    assert.deepEqual(cols(viaCode, t), cols(viaFiles, t), t);
  }
  const idx = (db) => db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (
    'idx_project_showcases_client','ux_selection_sheets_draft','ux_selection_sheets_confirmed','idx_selection_sheets_client','ux_selection_lines_variant','idx_client_projects_phase') ORDER BY name`).all();
  assert.equal(idx(viaCode).length, 4, 'no partial unique indexes any more: project_no is the primary key of the sheet');
  assert.deepEqual(idx(viaCode), idx(viaFiles));
  assert.equal(count(viaCode, 'sqlite_master', "type = 'trigger' AND name LIKE 'trg_selection%' OR type = 'trigger' AND name LIKE 'trg_project_showcases%' OR type = 'trigger' AND name LIKE 'trg_gate1%'"), 0, 'the helper never creates the 0021b triggers');
  assert.equal(count(viaCode, 'sqlite_master', "type = 'table' AND name = 'mockup_versions'"), 0, 'the table of the earlier draft is gone');
  assert.equal(count(viaCode, 'sqlite_master', "type = 'table' AND name = 'mockups'"), 1, 'confirmSheet writes mockups, so the helper creates it');
  assert.equal(count(viaCode, 'sqlite_master', "type = 'table' AND name IN ('mockup_files', 'mockup_comments', 'project_assets')"), 0, 'those three come with ensureMockupSchema (mockups.js)');
  assert.deepEqual(cols(viaCode, 'mockups'), cols(viaFiles, 'mockups'), 'mockups: same columns from the helper and from the file');
  // the constants and the files name the same objects
  assert.equal(SEL_COLUMNS.length, 6);
  const b = readMigration(MIGRATIONS_0021.B);
  for (const [table, col] of SEL_COLUMNS) assert.match(b, new RegExp(`ALTER TABLE ${table} ADD COLUMN ${col}\\b`), `${table}.${col}`);
  const a = readMigration(MIGRATIONS_0021.A);
  const squash = (text) => text.replace(/\s+/g, '');
  for (const sql of SEL_TABLES_DDL) assert.ok(squash(a).includes(squash(sql)), `file A holds: ${sql.slice(0, 70)}`);
  assert.equal(SEL_TABLES_DDL.length, 7, '4 tables and 3 indexes of the S3a part of A');
  for (const sql of [...SEL_MOCKUPS_DDL, ...MOCKUP_FILES_DDL]) assert.ok(squash(a).includes(squash(sql)), `file A holds: ${sql.slice(0, 70)}`);
  assert.equal(SEL_MOCKUPS_DDL.length, 3, 'mockups and its 2 indexes');
  assert.equal(MOCKUP_FILES_DDL.length, 6, 'mockup_files, mockup_comments, project_assets and their 3 indexes');
  const sheetCols = (db) => db.prepare("SELECT name, pk FROM pragma_table_info('selection_sheets') ORDER BY cid").all().map((r) => `${r.name}${r.pk ? '*' : ''}`);
  assert.deepEqual(sheetCols(viaCode), ['project_no*', 'client_id', 'status', 'revision', 'content_hash', 'confirmed_by', 'confirmed_at', 'confirmed_ip_hash', 'created_by', 'created_at', 'updated_at'],
    'one row per project: no id, no version');
  assert.deepEqual(sheetCols(viaFiles), sheetCols(viaCode));
  assert.deepEqual(viaCode.prepare("SELECT name FROM pragma_table_info('selection_sheet_lines') WHERE pk > 0 ORDER BY pk").all().map((r) => r.name), ['project_no', 'line_no']);
  // pasting the files afterwards: A changes none of the objects the helper made (it only adds the mockup tables), B only reports duplicates
  const s3a = (db) => JSON.stringify(db.prepare("SELECT name, sql FROM sqlite_master WHERE name IN ('project_showcases','project_showcase_items','selection_sheets','selection_sheet_lines') OR name LIKE 'ux_selection%' OR name LIKE 'ux_project_showcases%' OR name LIKE 'idx_selection%' OR name LIKE 'idx_project_showcases%' ORDER BY name").all());
  const before = s3a(viaCode);
  applyWhole(viaCode, MIGRATIONS_0021.A);
  assert.equal(s3a(viaCode), before);
  assert.equal(count(viaCode, 'sqlite_master', "type = 'table' AND name = 'mockup_files'"), 1, 'A adds the three tables the helper does not create');
  for (const r of applyOneByOne(viaCode, MIGRATIONS_0021.B)) assert.match(r.error || '', /duplicate column name/i);
  const afterA = snapshot(viaCode);
  await ensureSelectionSchema(d1(viaCode)); // second call: no change
  assert.equal(snapshot(viaCode), afterA);
});
test('0021: the domain code works before the owner pastes any SQL (run-time schema only), without triggers', async () => {
  const sqlite = selSqlite({ A: false, B: false, C: false, D: false });
  const db = d1(sqlite);
  const p = await createProject(db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', fields: { title: 'No SQL pasted yet' } });
  await setShowcaseItems(db, { projectNo: p.projectNo, actor: CYNDI, items: [{ productId: 'p1' }] });
  await publishShowcase(db, { projectNo: p.projectNo, actor: CYNDI });
  await ensureDraftSheet(db, argsA(p.projectNo));
  await addLine(db, argsA(p.projectNo, { productId: 'p1', colorId: 'blk', size: 'M', qty: 3 }));
  const sheet = (await getProjectSelection(db, { clientId: CLIENT_A, projectNo: p.projectNo })).sheet;
  const done = await confirmSheet(db, confirmArgs({ projectNo: p.projectNo }, sheet));
  assert.equal(done.sheet.status, 'confirmed');
  assert.equal((await assertGate1(db, p.projectNo)).ok, true);
});

// =====================================================================================================
// Triggers (0021b) by direct SQL
// =====================================================================================================
test('freeze: a confirmed sheet and its lines cannot be changed or deleted, by the domain functions and by direct SQL; reopen is the one legal way back', async () => {
  const w = await ready();
  const sheet = await withDraft(w);
  await confirmSheet(w.db, confirmArgs(w, sheet));
  const no = w.projectNo;
  // domain functions
  await rejects(addLine(w.db, argsA(no, { productId: 'p2', size: 'OS', qty: 1 })), 'NOT_DRAFT', (e) => assert.equal(e.details.latestStatus, 'confirmed'));
  await rejects(updateLine(w.db, argsA(no, { lineNo: 1, qty: 99 })), 'NOT_DRAFT');
  await rejects(removeLine(w.db, argsA(no, { lineNo: 1 })), 'NOT_DRAFT');
  // direct SQL: every way in
  sqlThrows(w.sqlite, 'UPDATE selection_sheet_lines SET qty = 99 WHERE project_no = ?', /DOCUMENT_IMMUTABLE/, no);
  sqlThrows(w.sqlite, "UPDATE selection_sheet_lines SET project_no = 'PRJ-26-999' WHERE project_no = ?", /DOCUMENT_IMMUTABLE|FOREIGN KEY/, no);
  sqlThrows(w.sqlite, 'DELETE FROM selection_sheet_lines WHERE project_no = ?', /DOCUMENT_IMMUTABLE/, no);
  sqlThrows(w.sqlite, "INSERT INTO selection_sheet_lines (project_no, line_no, product_id, color_id, size, qty, note) VALUES (?, 9, 'p2', '', 'OS', 1, '')", /DOCUMENT_IMMUTABLE/, no);
  sqlThrows(w.sqlite, "UPDATE selection_sheets SET content_hash = 'tampered' WHERE project_no = ?", /DOCUMENT_IMMUTABLE/, no);
  sqlThrows(w.sqlite, "UPDATE selection_sheets SET status = 'draft' WHERE project_no = ?", /DOCUMENT_IMMUTABLE/, no);                       // back to draft only by the reopen edge
  sqlThrows(w.sqlite, "UPDATE selection_sheets SET status = 'draft', revision = revision + 1 WHERE project_no = ?", /DOCUMENT_IMMUTABLE/, no); // ... which also clears the confirmation
  sqlThrows(w.sqlite, "UPDATE selection_sheets SET status = 'draft', revision = revision + 5, content_hash = NULL, confirmed_by = NULL, confirmed_at = NULL, confirmed_ip_hash = NULL WHERE project_no = ?", /DOCUMENT_IMMUTABLE/, no);
  sqlThrows(w.sqlite, 'UPDATE selection_sheets SET confirmed_by = 10 WHERE project_no = ?', /DOCUMENT_IMMUTABLE/, no);
  sqlThrows(w.sqlite, 'UPDATE selection_sheets SET revision = 1 WHERE project_no = ?', /DOCUMENT_IMMUTABLE/, no);
  sqlThrows(w.sqlite, "UPDATE selection_sheets SET updated_at = 'x' WHERE project_no = ?", /DOCUMENT_IMMUTABLE/, no);
  sqlThrows(w.sqlite, "UPDATE selection_sheets SET status = 'superseded' WHERE project_no = ?", /DOCUMENT_IMMUTABLE|CHECK constraint/, no);
  sqlThrows(w.sqlite, 'UPDATE selection_sheets SET client_id = 8 WHERE project_no = ?', /DOCUMENT_(IDENTITY_)?IMMUTABLE/, no);
  sqlThrows(w.sqlite, "UPDATE selection_sheets SET project_no = 'PRJ-26-999' WHERE project_no = ?", /DOCUMENT_(IDENTITY_)?IMMUTABLE/, no);
  sqlThrows(w.sqlite, 'DELETE FROM selection_sheets WHERE project_no = ?', /DOCUMENT_IMMUTABLE/, no);
  assert.equal(count(w.sqlite, 'selection_sheet_lines', 'project_no = ?', no), 2);
  assert.equal(one(w.sqlite, 'SELECT status, revision FROM selection_sheets').revision, 2, 'confirm moved the revision from 1 to 2');
  // the one legal edge: confirmed -> draft with revision + 1 and the confirmation cleared (what reopenSheet writes)
  w.sqlite.prepare("UPDATE selection_sheets SET status = 'draft', revision = revision + 1, content_hash = NULL, confirmed_by = NULL, confirmed_at = NULL, confirmed_ip_hash = NULL WHERE project_no = ?").run(no);
  assert.doesNotThrow(() => w.sqlite.prepare('UPDATE selection_sheet_lines SET qty = 3 WHERE project_no = ? AND line_no = 1').run(no), 'a draft row: the lines are editable again');
  assert.equal(one(w.sqlite, 'SELECT revision FROM selection_sheets').revision, 3);
});
test('freeze: draft rules in SQL (empty sheet cannot be confirmed, only legal edges, identity fixed, draft can be deleted with its lines)', async () => {
  const w = await ready();
  await ensureDraftSheet(w.db, argsA(w.projectNo));
  const no = w.projectNo;
  const confirmSql = "UPDATE selection_sheets SET status = 'confirmed', revision = 2, content_hash = ?2, confirmed_by = 6, confirmed_at = '2026-03-02T00:00:00.000Z' WHERE project_no = ?1";
  sqlThrows(w.sqlite, confirmSql, /EMPTY_SHEET/, no, 'a'.repeat(64));
  sqlThrows(w.sqlite, "UPDATE selection_sheets SET status = 'superseded' WHERE project_no = ?", /DOCUMENT_IMMUTABLE|CHECK constraint/, no);
  sqlThrows(w.sqlite, "UPDATE selection_sheets SET status = 'confirmed' WHERE project_no = ?", /sheet_confirmed_fields|EMPTY_SHEET|DOCUMENT_IMMUTABLE/, no);
  sqlThrows(w.sqlite, 'UPDATE selection_sheets SET project_no = ? WHERE project_no = ?', /DOCUMENT_IDENTITY_IMMUTABLE/, 'PRJ-26-999', no);
  sqlThrows(w.sqlite, "UPDATE selection_sheets SET created_by = 'x' WHERE project_no = ?", /DOCUMENT_IDENTITY_IMMUTABLE/, no);
  sqlThrows(w.sqlite, 'UPDATE selection_sheets SET revision = 7 WHERE project_no = ?', /DOCUMENT_IMMUTABLE/, no); // a draft keeps its revision
  sqlThrows(w.sqlite, "UPDATE selection_sheets SET content_hash = 'x' WHERE project_no = ?", /sheet_confirmed_fields|CHECK constraint/, no); // a draft has no hash
  sqlThrows(w.sqlite, "INSERT INTO selection_sheets (project_no, client_id, status, revision, created_by, created_at, updated_at) VALUES (?, 7, 'draft', 1, 'x', 'x', 'x')", /UNIQUE|PRIMARY KEY/, no); // one row per project
  // CHECK constraints of the table itself
  sqlThrows(w.sqlite, "INSERT INTO selection_sheet_lines VALUES (?, 5, 'p2', '', 'OS', 0, '')", /sel_line_qty|CHECK/, no);
  sqlThrows(w.sqlite, "INSERT INTO selection_sheet_lines VALUES (?, 5, 'p2', '', 'OS', 100001, '')", /sel_line_qty|CHECK/, no);
  sqlThrows(w.sqlite, "INSERT INTO selection_sheet_lines VALUES (?, 5, 'p2', '', 'OS', 1, ?)", /sel_line_note|CHECK/, no, 'x'.repeat(301));
  // the empty confirm passed the trigger only because the first trigger of the three raised: with a line it confirms by SQL too
  await addLine(w.db, argsA(no, { productId: 'p3', qty: 2 }));
  assert.equal(count(w.sqlite, 'selection_sheet_lines'), 1);
  // a draft with lines can be deleted (the cascade is not blocked by the freeze trigger)
  w.sqlite.prepare('DELETE FROM selection_sheets WHERE project_no = ?').run(no);
  assert.equal(count(w.sqlite, 'selection_sheet_lines'), 0);
});
test('Showcase triggers (D26): NOT frozen, edits while published are fine; only identity, empty publish and foreign products are guarded', async () => {
  const w = await ready();
  const no = w.projectNo;
  // published Showcase: items and header can be edited by plain SQL (no freeze trigger exists)
  assert.doesNotThrow(() => w.sqlite.prepare("UPDATE project_showcase_items SET note = 'x' WHERE project_no = ? AND product_id = 'p1'").run(no));
  assert.doesNotThrow(() => w.sqlite.prepare("DELETE FROM project_showcase_items WHERE project_no = ? AND product_id = 'p6'").run(no));
  assert.doesNotThrow(() => w.sqlite.prepare("INSERT INTO project_showcase_items (project_no, client_id, product_id, created_at) VALUES (?, 7, 'p7', '2026-03-03')").run(no));
  assert.doesNotThrow(() => w.sqlite.prepare("UPDATE project_showcases SET status = 'draft' WHERE project_no = ?").run(no));
  // identity
  sqlThrows(w.sqlite, 'UPDATE project_showcases SET client_id = 8 WHERE project_no = ?', /DOCUMENT_IDENTITY_IMMUTABLE/, no);
  sqlThrows(w.sqlite, "UPDATE project_showcases SET project_no = 'PRJ-26-999' WHERE project_no = ?", /DOCUMENT_IDENTITY_IMMUTABLE/, no);
  // a product of another client, or an item whose client differs from the Showcase
  sqlThrows(w.sqlite, "INSERT INTO project_showcase_items (project_no, client_id, product_id, created_at) VALUES (?, 7, 'q1', '2026-03-03')", /PRODUCT_NOT_IN_CLIENT_CATALOG/, no);
  sqlThrows(w.sqlite, "INSERT INTO project_showcase_items (project_no, client_id, product_id, created_at) VALUES (?, 8, 'q1', '2026-03-03')", /PRODUCT_NOT_IN_CLIENT_CATALOG/, no);
  // table constraints: no 'superseded', published needs published_at, one row per project, no version column
  sqlThrows(w.sqlite, "UPDATE project_showcases SET status = 'superseded' WHERE project_no = ?", /CHECK constraint/, no);
  sqlThrows(w.sqlite, "UPDATE project_showcases SET status = 'published', published_at = NULL WHERE project_no = ?", /showcase_published_at|CHECK constraint/, no);
  sqlThrows(w.sqlite, "INSERT INTO project_showcases (project_no, client_id, status, updated_at, updated_by) VALUES (?, 7, 'draft', 'x', 'y')", /UNIQUE|PRIMARY KEY/, no);
  assert.deepEqual(rows(w.sqlite, "SELECT name FROM pragma_table_info('project_showcases') ORDER BY cid").map((r) => r.name),
    ['project_no', 'client_id', 'status', 'published_at', 'updated_at', 'updated_by']);
  assert.deepEqual(rows(w.sqlite, "SELECT name FROM pragma_table_info('project_showcase_items') ORDER BY cid").map((r) => r.name),
    ['project_no', 'client_id', 'product_id', 'note', 'sort_order', 'created_at']);
  assert.deepEqual(rows(w.sqlite, "SELECT name FROM pragma_table_info('selection_sheets') WHERE name LIKE '%showcase%'"), [], 'a sheet no longer points at a Showcase version');
  // an empty list cannot be published by SQL either; a published list may become empty afterwards
  w.sqlite.prepare('DELETE FROM project_showcase_items WHERE project_no = ?').run(no);
  sqlThrows(w.sqlite, "UPDATE project_showcases SET status = 'published', published_at = '2026-03-03T00:00:00.000Z' WHERE project_no = ?", /EMPTY_SHOWCASE/, no);
  w.sqlite.prepare("INSERT INTO project_showcase_items (project_no, client_id, product_id, created_at) VALUES (?, 7, 'p1', 'x')").run(no);
  w.sqlite.prepare("UPDATE project_showcases SET status = 'published', published_at = '2026-03-03T00:00:00.000Z' WHERE project_no = ?").run(no);
  assert.doesNotThrow(() => w.sqlite.prepare('DELETE FROM project_showcase_items WHERE project_no = ?').run(no));
});
test('freeze triggers are a back-stop: without 0021b the domain code still refuses, the database alone does not', async () => {
  const w = await ready({ world: { D: false } });
  const sheet = await withDraft(w);
  await confirmSheet(w.db, confirmArgs(w, sheet));
  await rejects(addLine(w.db, argsA(w.projectNo, { productId: 'p2', size: 'OS', qty: 1 })), 'NOT_DRAFT');
  await rejects(updateLine(w.db, argsA(w.projectNo, { lineNo: 1, qty: 9 })), 'NOT_DRAFT');
  assert.doesNotThrow(() => w.sqlite.prepare('UPDATE selection_sheet_lines SET qty = 99').run(), 'no trigger installed: SQL gets through (hence D)');
});

// =====================================================================================================
// Step 1: project fields
// =====================================================================================================
test('validateProjectFields: types, lengths, ranges, dates, categories; both key styles; control characters removed', () => {
  const ok = validateProjectFields({
    title: '  Autumn kit  ', brief: 'line1\nline2', categories: ['apparel', 'drink'], qtyEstimate: 500, neededBy: '2026-12-01',
    budgetNote: '  about 10k  ', deliveryCity: 'Austin',
  });
  assert.deepEqual(ok, { title: 'Autumn kit', brief: 'line1\nline2', categories: ['apparel', 'drink'], qtyEstimate: 500, neededBy: '2026-12-01', budgetNote: 'about 10k', deliveryCity: 'Austin' });
  assert.deepEqual(validateProjectFields({ title: 'T', qty_estimate: '25', needed_by: '2027-01-31', budget_note: 'b', delivery_city: 'c', categories_json: ['apparel'] }),
    { title: 'T', brief: '', categories: ['apparel'], qtyEstimate: 25, neededBy: '2027-01-31', budgetNote: 'b', deliveryCity: 'c' });
  assert.deepEqual(validateProjectFields({ title: 'Only title' }), { title: 'Only title', brief: '', categories: [], qtyEstimate: null, neededBy: null, budgetNote: '', deliveryCity: '' });
  assert.equal(validateProjectFields({ title: 'a\u0000b\u0007c' }).title, 'abc');
  const bad = (input, field, reason) => {
    try { validateProjectFields(input); } catch (e) {
      assert.ok(e instanceof SelectionError); assert.equal(e.code, 'INVALID_INPUT'); assert.equal(e.status, 400);
      assert.equal(e.details.field, field, JSON.stringify(input).slice(0, 80));
      if (reason) assert.equal(e.details.reason, reason);
      seen.add(e.code);
      return;
    }
    assert.fail(`accepted ${JSON.stringify(input).slice(0, 80)}`);
  };
  bad(null, 'fields'); bad('x', 'fields'); bad([], 'fields');
  bad({}, 'title', 'required'); bad({ title: '   ' }, 'title', 'required'); bad({ title: 5 }, 'title', 'type');
  bad({ title: 'x'.repeat(161) }, 'title', 'too_long');
  assert.equal(validateProjectFields({ title: 'x'.repeat(160) }).title.length, 160);
  bad({ title: 'T', brief: 'x'.repeat(2001) }, 'brief', 'too_long'); bad({ title: 'T', brief: 7 }, 'brief', 'type');
  bad({ title: 'T', budgetNote: 'x'.repeat(201) }, 'budgetNote', 'too_long');
  bad({ title: 'T', deliveryCity: 'x'.repeat(121) }, 'deliveryCity', 'too_long');
  bad({ title: 'T', categories: 'apparel' }, 'categories', 'type');
  bad({ title: 'T', categories: Array.from({ length: 11 }, (_, i) => `c${i}`) }, 'categories', 'too_many');
  assert.equal(validateProjectFields({ title: 'T', categories: Array.from({ length: 10 }, (_, i) => `c${i}`) }).categories.length, 10);
  bad({ title: 'T', categories: ['a', 'a'] }, 'categories', 'duplicate');
  bad({ title: 'T', categories: [5] }, 'categories', 'format'); bad({ title: 'T', categories: ["x'; drop"] }, 'categories', 'format');
  for (const q of [0, -1, 1.5, 'abc', 1000001, NaN, {}]) bad({ title: 'T', qtyEstimate: q }, 'qtyEstimate', 'range');
  assert.equal(validateProjectFields({ title: 'T', qtyEstimate: 1000000 }).qtyEstimate, 1000000);
  assert.equal(validateProjectFields({ title: 'T', qtyEstimate: null }).qtyEstimate, null);
  for (const d of ['2026-13-01', '2026-02-30', '26-01-01', '2026/01/01', 'tomorrow', 20260101, '1999-12-31', '2101-01-01']) {
    bad({ title: 'T', neededBy: d }, 'neededBy');
  }
  assert.equal(validateProjectFields({ title: 'T', neededBy: '2028-02-29' }).neededBy, '2028-02-29', 'leap day');
  assert.equal(validateProjectFields({ title: 'T', neededBy: '' }).neededBy, null);
});
test('createProject: phase BRIEF, client from the caller, year in the number, categories of the client only, audit row', async () => {
  const { sqlite, db } = selWorld();
  const a = await createProject(db, {
    clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', now: '2027-02-03T10:00:00.000Z',
    fields: { title: 'Spring', brief: 'b', categories: ['apparel', 'drink'], qtyEstimate: 300, neededBy: '2027-05-01', budgetNote: '10k', deliveryCity: 'Austin', clientId: 999 },
  });
  assert.equal(a.projectNo, 'PRJ-27-001', 'the year of the call, not a fixed 26');
  const row = one(sqlite, 'SELECT * FROM client_projects WHERE project_no = ?', a.projectNo);
  assert.equal(row.client_id, CLIENT_A, 'client_id is the caller\'s, a clientId inside the fields is ignored');
  assert.equal(row.phase, 'BRIEF'); assert.equal(row.stage, 1); assert.equal(row.status, 'active');
  assert.equal(row.categories_json, '["apparel","drink"]'); assert.equal(row.qty_estimate, 300); assert.equal(row.needed_by, '2027-05-01');
  assert.equal(row.budget_note, '10k'); assert.equal(row.delivery_city, 'Austin'); assert.equal(row.brief, 'b'); assert.equal(row.created_for, null);
  assert.equal(row.user_id, '6');
  const b = await createProject(db, { clientId: CLIENT_B, userId: '10', createdBy: 'Admin B', now: '2027-02-04T10:00:00.000Z', fields: { title: 'B project' } });
  assert.equal(b.projectNo, 'PRJ-27-002');
  const other = await createProject(db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', now: '2028-01-01T00:00:00.000Z', fields: { title: 'Next year' } });
  assert.equal(other.projectNo, 'PRJ-28-001');
  const forClient = await createProject(db, { clientId: CLIENT_A, userId: '6', createdBy: 'Cyndi', createdFor: 'cyndi-test', actor: CYNDI, fields: { title: 'By Cyndi' } });
  assert.equal(one(sqlite, 'SELECT created_for FROM client_projects WHERE project_no = ?', forClient.projectNo).created_for, 'cyndi-test');
  const audit = rows(sqlite, "SELECT * FROM audit_log WHERE action = 'project.create' ORDER BY id");
  assert.equal(audit.length, 4);
  assert.equal(audit[0].client_id, CLIENT_A); assert.equal(audit[0].entity_id, 'PRJ-27-001'); assert.equal(audit[0].actor_kind, 'client_user');
  assert.equal(audit[3].actor_kind, 'cyndi_admin');
  await rejects(createProject(db, { clientId: CLIENT_A, userId: '6', createdBy: 'x', fields: { title: 'Bad cat', categories: ['other-cat'] } }), 'UNKNOWN_CATEGORY', (e) => assert.deepEqual(e.details.ids, ['other-cat']));
  await rejects(createProject(db, { clientId: CLIENT_A, userId: '6', createdBy: 'x', fields: { title: 'Bad cat', categories: ['missing'] } }), 'UNKNOWN_CATEGORY');
  await rejects(createProject(db, { userId: '6', createdBy: 'x', fields: { title: 'No client' } }), 'INVALID_INPUT');
  await rejects(createProject(db, { clientId: 0, userId: '6', createdBy: 'x', fields: { title: 'No client' } }), 'INVALID_INPUT');
  await rejects(createProject(db, { clientId: CLIENT_A, createdBy: 'x', fields: { title: 'No user' } }), 'INVALID_INPUT');
  await rejects(createProject(db, { clientId: CLIENT_A, userId: '6', createdBy: 'x', fields: { title: '' } }), 'INVALID_INPUT');
  assert.equal(count(sqlite, 'client_projects'), 4, 'rejected calls wrote nothing');
});
test('createProject: a lost number race is retried; five losses end in CONFLICT; a missing table is SCHEMA_MISSING', async () => {
  const { sqlite, db } = selWorld();
  let attempts = 0;
  const losing = new Proxy(db, { get: (t, p) => (p === 'batch' ? async (s) => { attempts += 1; if (attempts <= 2) throw new Error('UNIQUE constraint failed: client_projects.project_no'); return t.batch(s); } : t[p]) });
  const ok = await createProject(losing, { clientId: CLIENT_A, userId: '6', createdBy: 'A', fields: { title: 'Race' } });
  assert.equal(attempts, 3); assert.match(ok.projectNo, /^PRJ-\d\d-001$/);
  let tries = 0;
  const always = new Proxy(db, { get: (t, p) => (p === 'batch' ? async () => { tries += 1; throw new Error('UNIQUE constraint failed: client_projects.project_no'); } : t[p]) });
  await rejects(createProject(always, { clientId: CLIENT_A, userId: '6', createdBy: 'A', fields: { title: 'Race' } }), 'CONFLICT');
  assert.equal(tries, 5);
  const noTable = new Proxy(db, { get: (t, p) => (p === 'batch' ? async () => { throw new Error('no such table: audit_log'); } : t[p]) });
  await rejects(createProject(noTable, { clientId: CLIENT_A, userId: '6', createdBy: 'A', fields: { title: 'x' } }), 'SCHEMA_MISSING', (e) => assert.equal(e.status, 503));
  assert.equal(count(sqlite, 'client_projects'), 1);
});

// =====================================================================================================
// Step 2: Showcase versions
// =====================================================================================================
test('Showcase: one list per project, draft until published; edits are live at once; unpublish; BRIEF -> SHOWCASE; audit', async () => {
  const { sqlite, db } = selWorld();
  const p = await createProject(db, { clientId: CLIENT_A, userId: '6', createdBy: 'A', fields: { title: 'P' } });
  const no = p.projectNo;
  // no Showcase yet: Cyndi reads an empty draft, the client reads nothing
  const empty = await getShowcase(db, { projectNo: no });
  assert.deepEqual(empty, { showcase: { projectNo: no, status: 'draft', publishedAt: null, updatedAt: null, updatedBy: null }, items: [] });
  assert.deepEqual(await getPublishedShowcase(db, { clientId: CLIENT_A, projectNo: no }), { showcase: null, items: [] });
  await rejects(publishShowcase(db, { projectNo: no, actor: CYNDI }), 'EMPTY_SHOWCASE');
  assert.equal(count(sqlite, 'project_showcases'), 0, 'a refused publish creates nothing');
  // the first edit creates the draft row
  const set = await setShowcaseItems(db, { projectNo: no, actor: CYNDI, now: '2026-04-01T00:00:00.000Z', items: [{ productId: 'p2', note: 'cap' }, { productId: 'p1' }] });
  assert.equal(set.showcase.status, 'draft'); assert.equal(set.showcase.updatedBy, 'cyndi-test');
  assert.deepEqual(set.items.map((i) => [i.productId, i.note, i.sort]), [['p2', 'cap', 0], ['p1', '', 1]], 'the order given is kept');
  assert.deepEqual(await getPublishedShowcase(db, { clientId: CLIENT_A, projectNo: no }), { showcase: null, items: [] }, 'a draft is hidden from the client');
  assert.equal(phaseOf(sqlite, no).phase, 'BRIEF', 'editing a draft does not move the project');
  const replaced = await setShowcaseItems(db, { projectNo: no, actor: CYNDI, items: [{ productId: 'p1' }] });
  assert.deepEqual(replaced.items.map((i) => i.productId), ['p1'], 'items are replaced, not merged');
  const added = await addShowcaseItem(db, { projectNo: no, actor: CYNDI, productId: 'p3', note: 'tote' });
  assert.equal(added.added, true); assert.deepEqual(added.items.map((i) => i.productId), ['p1', 'p3']);
  assert.equal((await addShowcaseItem(db, { projectNo: no, actor: CYNDI, productId: 'p3' })).added, false, 'adding twice is a no-op');
  // publish
  const pub = await publishShowcase(db, { projectNo: no, actor: CYNDI, now: '2026-04-02T00:00:00.000Z' });
  assert.equal(pub.showcase.status, 'published'); assert.equal(pub.showcase.publishedAt, '2026-04-02T00:00:00.000Z');
  assert.deepEqual(phaseOf(sqlite, no), { phase: 'SHOWCASE', stage: 1 });
  assert.deepEqual((await getPublishedShowcase(db, { clientId: CLIENT_A, projectNo: no })).items.map((i) => i.productId), ['p1', 'p3']);
  const again = await publishShowcase(db, { projectNo: no, actor: CYNDI, now: '2026-04-09T00:00:00.000Z' });
  assert.equal(again.showcase.publishedAt, '2026-04-02T00:00:00.000Z', 'publishing a published Showcase changes nothing');
  // edits while published are live immediately: no version, no new row
  await addShowcaseItem(db, { projectNo: no, actor: CYNDI, productId: 'p5' });
  assert.deepEqual((await getPublishedShowcase(db, { clientId: CLIENT_A, projectNo: no })).items.map((i) => i.productId), ['p1', 'p3', 'p5']);
  const removed = await removeShowcaseItem(db, { projectNo: no, actor: CYNDI, productId: 'p3' });
  assert.equal(removed.removed, true);
  assert.deepEqual((await getPublishedShowcase(db, { clientId: CLIENT_A, projectNo: no })).items.map((i) => i.productId), ['p1', 'p5']);
  assert.equal((await removeShowcaseItem(db, { projectNo: no, actor: CYNDI, productId: 'p3' })).removed, false, 'removing twice is a no-op');
  await setShowcaseItems(db, { projectNo: no, actor: CYNDI, items: [{ productId: 'p5' }, { productId: 'p1' }] });
  assert.deepEqual((await getPublishedShowcase(db, { clientId: CLIENT_A, projectNo: no })).items.map((i) => i.productId), ['p5', 'p1']);
  assert.equal((await getShowcase(db, { projectNo: no })).showcase.status, 'published', 'edits do not change the status');
  assert.equal(count(sqlite, 'project_showcases'), 1, 'still ONE row for the project');
  // unpublish: hidden again, the list is kept
  const unpub = await unpublishShowcase(db, { projectNo: no, actor: CYNDI });
  assert.equal(unpub.showcase.status, 'draft'); assert.equal(unpub.items.length, 2);
  assert.deepEqual(await getPublishedShowcase(db, { clientId: CLIENT_A, projectNo: no }), { showcase: null, items: [] });
  assert.equal(phaseOf(sqlite, no).phase, 'SHOWCASE', 'unpublishing does not move the project back');
  assert.equal((await unpublishShowcase(db, { projectNo: no, actor: CYNDI })).showcase.status, 'draft', 'unpublishing a draft is a no-op');
  const republished = await publishShowcase(db, { projectNo: no, actor: CYNDI, now: '2026-04-20T00:00:00.000Z' });
  assert.equal(republished.showcase.publishedAt, '2026-04-20T00:00:00.000Z');
  assert.equal(count(sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%SHOWCASE%'"), 1, 'the phase moved once');
  const audit = rows(sqlite, "SELECT action, entity_id FROM audit_log WHERE entity = 'showcase' ORDER BY id").map((r) => `${r.action} ${r.entity_id}`);
  assert.deepEqual(audit.map((a) => a.split(' ')[0]), [
    'showcase.items_set', 'showcase.items_set', 'showcase.item_add', 'showcase.publish', 'showcase.item_add', 'showcase.item_remove',
    'showcase.items_set', 'showcase.unpublish', 'showcase.publish',
  ]);
  assert.ok(audit.every((a) => a.endsWith(` ${no}`)), 'entity id is the project number: no version suffix');
  assert.equal(count(sqlite, 'audit_log', "entity = 'showcase' AND (before_json LIKE '%version%' OR after_json LIKE '%version%' OR after_json LIKE '%superseded%')"), 0);
});
test('Showcase: error cases (no client, closed project, unknown and foreign products, limits, wrong input, actor)', async () => {
  const { sqlite, db } = selWorld();
  insertProject(sqlite, { project_no: 'PRJ-26-831', client_id: null });
  await rejects(setShowcaseItems(db, { projectNo: 'PRJ-26-831', actor: CYNDI, items: [] }), 'PROJECT_NO_CLIENT');
  await rejects(getShowcase(db, { projectNo: 'PRJ-26-831' }), 'PROJECT_NO_CLIENT');
  await rejects(publishShowcase(db, { projectNo: 'PRJ-26-899', actor: CYNDI }), 'NOT_FOUND');
  await rejects(setShowcaseItems(db, { projectNo: 'bad', actor: CYNDI, items: [] }), 'INVALID_INPUT');
  await rejects(setShowcaseItems(db, { projectNo: 'PRJ-26-831', actor: A_ADMIN, items: [] }), 'INVALID_INPUT', (e) => assert.equal(e.details.field, 'actor'));
  await rejects(addShowcaseItem(db, { projectNo: 'PRJ-26-831', actor: { kind: 'system', id: 'x' }, productId: 'p1' }), 'INVALID_INPUT');
  insertProject(sqlite, { project_no: 'PRJ-26-832' });
  const set = (extra) => setShowcaseItems(db, { projectNo: 'PRJ-26-832', actor: CYNDI, ...extra });
  await rejects(set({ items: [{ productId: 'q1' }] }), 'UNKNOWN_PRODUCT', (e) => assert.deepEqual(e.details.productIds, ['q1']));
  await rejects(set({ items: [{ productId: 'nope' }] }), 'UNKNOWN_PRODUCT');
  await rejects(set({ items: [{ productId: 'p1' }, { productId: 'p1' }] }), 'INVALID_INPUT');
  await rejects(set({ items: 'p1' }), 'INVALID_INPUT');
  await rejects(set({}), 'INVALID_INPUT');
  await rejects(set({ items: [{ note: 'x' }] }), 'INVALID_INPUT');
  await rejects(set({ items: [{ productId: 'p1', note: 'n'.repeat(301) }] }), 'INVALID_INPUT');
  await rejects(set({ items: Array.from({ length: LIMITS.MAX_SHOWCASE_ITEMS + 1 }, (_, i) => ({ productId: `x${i}` })) }), 'LIMIT_EXCEEDED');
  await rejects(addShowcaseItem(db, { projectNo: 'PRJ-26-832', actor: CYNDI, productId: 'q1' }), 'UNKNOWN_PRODUCT');
  await rejects(addShowcaseItem(db, { projectNo: 'PRJ-26-832', actor: CYNDI }), 'INVALID_INPUT');
  await rejects(removeShowcaseItem(db, { projectNo: 'PRJ-26-832', actor: CYNDI }), 'INVALID_INPUT');
  assert.equal(count(sqlite, 'project_showcase_items'), 0);
  assert.equal(count(sqlite, 'project_showcases'), 0, 'every rejected call left no row behind');
  assert.equal(count(sqlite, 'audit_log', "entity = 'showcase'"), 0);
  // the 200-product limit also holds for addShowcaseItem
  for (let i = 0; i < LIMITS.MAX_SHOWCASE_ITEMS; i++) {
    sqlite.prepare("INSERT OR IGNORE INTO showcase_products (id, category_id, sku, name, image, colors_json, sizes_json, pricing_json, sort, updated_at, client_id) VALUES (?, 'apparel', ?, 'bulk', '', '[]', '[]', '[]', 9, 'x', 7)").run(`bulk${i}`, `B-${i}`);
  }
  await setShowcaseItems(db, { projectNo: 'PRJ-26-832', actor: CYNDI, items: Array.from({ length: LIMITS.MAX_SHOWCASE_ITEMS }, (_, i) => ({ productId: `bulk${i}` })) });
  await rejects(addShowcaseItem(db, { projectNo: 'PRJ-26-832', actor: CYNDI, productId: 'p1' }), 'LIMIT_EXCEEDED');
  await setShowcaseItems(db, { projectNo: 'PRJ-26-832', actor: CYNDI, items: [{ productId: 'p1' }] });
  // a closed project: nothing can be edited, published or unpublished
  await publishShowcase(db, { projectNo: 'PRJ-26-832', actor: CYNDI });
  sqlite.prepare("UPDATE client_projects SET phase = 'ORDER_CONFIRMED' WHERE project_no = 'PRJ-26-832'").run();
  await rejects(setShowcaseItems(db, { projectNo: 'PRJ-26-832', actor: CYNDI, items: [] }), 'PROJECT_CLOSED');
  await rejects(addShowcaseItem(db, { projectNo: 'PRJ-26-832', actor: CYNDI, productId: 'p2' }), 'PROJECT_CLOSED');
  await rejects(removeShowcaseItem(db, { projectNo: 'PRJ-26-832', actor: CYNDI, productId: 'p1' }), 'PROJECT_CLOSED');
  await rejects(unpublishShowcase(db, { projectNo: 'PRJ-26-832', actor: CYNDI }), 'PROJECT_CLOSED');
  assert.equal((await getShowcase(db, { projectNo: 'PRJ-26-832' })).showcase.status, 'published', 'reading a closed project is fine');
  assert.deepEqual((await getShowcase(db, { projectNo: 'PRJ-26-832' })).items.map((i) => i.productId), ['p1']);
  // publish of a draft whose product left the client's catalogue
  insertProject(sqlite, { project_no: 'PRJ-26-833' });
  await setShowcaseItems(db, { projectNo: 'PRJ-26-833', actor: CYNDI, items: [{ productId: 'p2' }] });
  sqlite.prepare("UPDATE showcase_products SET client_id = 8 WHERE id = 'p2'").run();
  await rejects(publishShowcase(db, { projectNo: 'PRJ-26-833', actor: CYNDI }), 'UNKNOWN_PRODUCT');
  assert.equal(one(sqlite, "SELECT status FROM project_showcases WHERE project_no = 'PRJ-26-833'").status, 'draft');
  assert.equal(phaseOf(sqlite, 'PRJ-26-833').phase, 'BRIEF');
});
test('Showcase: every write is atomic (a condition that breaks between the read and the batch changes nothing)', async () => {
  const w = await ready({ items: ['p1', 'p2'] });
  // the project is closed between the read and the write
  const closeIt = () => w.sqlite.prepare("UPDATE client_projects SET phase = 'CANCELLED' WHERE project_no = ?").run(w.projectNo);
  await rejects(setShowcaseItems(hooked(w.db, closeIt), { projectNo: w.projectNo, actor: CYNDI, items: [{ productId: 'p3' }] }), 'CONFLICT');
  w.sqlite.prepare("UPDATE client_projects SET phase = 'SHOWCASE' WHERE project_no = ?").run(w.projectNo);
  assert.equal(count(w.sqlite, 'project_showcase_items', "product_id = 'p3'"), 0, 'nothing from the failed set was written');
  assert.equal(count(w.sqlite, 'audit_log', "action = 'showcase.items_set'"), 1, 'only the audit row of the successful ready() set exists');
  assert.deepEqual((await getShowcase(w.db, { projectNo: w.projectNo })).items.map((i) => i.productId), ['p1', 'p2']);
  await rejects(addShowcaseItem(hooked(w.db, closeIt), { projectNo: w.projectNo, actor: CYNDI, productId: 'p3' }), 'CONFLICT');
  w.sqlite.prepare("UPDATE client_projects SET phase = 'SHOWCASE' WHERE project_no = ?").run(w.projectNo);
  assert.equal(count(w.sqlite, 'project_showcase_items', "product_id = 'p3'"), 0);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'showcase.item_add'"), 0);
  closeIt();
  await rejects(publishShowcase(w.db, { projectNo: w.projectNo, actor: CYNDI }), 'PROJECT_CLOSED');
  w.sqlite.prepare("UPDATE client_projects SET phase = 'SHOWCASE' WHERE project_no = ?").run(w.projectNo);
  // a concurrent writer removes the product between our read and our write: the remove becomes a no-op, not an error
  const gone = () => w.sqlite.prepare("DELETE FROM project_showcase_items WHERE product_id = 'p2'").run();
  const res = await removeShowcaseItem(hooked(w.db, gone), { projectNo: w.projectNo, actor: CYNDI, productId: 'p2' });
  assert.equal(res.removed, false);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'showcase.item_remove'"), 0, 'no audit row for a remove that did not happen');
});
test('Showcase: the client view and the Cyndi view; price tiers only with the flag; products that left the catalogue', async () => {
  const w = await ready({ items: ['p1', 'p3'], withB: true });
  const plain = await getPublishedShowcase(w.db, { clientId: CLIENT_A, projectNo: w.projectNo });
  assert.equal(plain.showcase.status, 'published');
  assert.deepEqual(Object.keys(plain.showcase).sort(), ['projectNo', 'publishedAt', 'status', 'updatedAt', 'updatedBy']);
  assert.deepEqual(plain.items.map((i) => i.productId), ['p1', 'p3']);
  assert.deepEqual(plain.items[0].colors, [{ id: 'blk', name: 'Black', hex: '#000000' }]);
  assert.deepEqual(plain.items[0].sizes, ['S', 'M']);
  assert.equal([...keysOf(plain)].some((k) => PRICE_KEY_RE.test(k) || STOCK_KEY_RE.test(k)), false, 'no price or stock keys without flags');
  const priced = await getPublishedShowcase(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, canViewPrice: true });
  assert.deepEqual(priced.items[0].priceTiers.map((t) => t.price), [38, 30]);
  assert.equal(JSON.stringify(plain).includes('priceTiers'), false);
  assert.equal(JSON.stringify(await getPublishedShowcase(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, canViewPrice: 'yes' })).includes('priceTiers'), false, 'only a literal true counts');
  assert.equal(JSON.stringify(await getShowcase(w.db, { projectNo: w.projectNo })).includes('priceTiers'), false, 'Cyndi view: same rule');
  await rejects(getPublishedShowcase(w.db, { clientId: CLIENT_B, projectNo: w.projectNo }), 'NOT_FOUND');
  await rejects(getPublishedShowcase(w.db, { projectNo: w.projectNo }), 'INVALID_INPUT');
  insertProject(w.sqlite, { project_no: 'PRJ-26-841' });
  assert.deepEqual(await getPublishedShowcase(w.db, { clientId: CLIENT_A, projectNo: 'PRJ-26-841' }), { showcase: null, items: [] });
  // a product deleted from the catalogue: the client does not see it, Cyndi sees it (name null) and can remove it
  w.sqlite.prepare("DELETE FROM showcase_products WHERE id = 'p3'").run();
  assert.deepEqual((await getPublishedShowcase(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).items.map((i) => i.productId), ['p1']);
  const admin = await getShowcase(w.db, { projectNo: w.projectNo });
  assert.deepEqual(admin.items.map((i) => [i.productId, i.name]), [['p1', 'Hoodie'], ['p3', null]]);
  assert.equal((await removeShowcaseItem(w.db, { projectNo: w.projectNo, actor: CYNDI, productId: 'p3' })).removed, true);
});
test('Showcase: unpublish hides the list and blocks NEW sheet lines; the sheet and its lines are not touched; republish restores', async () => {
  const w = await ready();
  await withDraft(w);
  const sheetBefore = JSON.stringify(rows(w.sqlite, 'SELECT * FROM selection_sheet_lines ORDER BY line_no'));
  await unpublishShowcase(w.db, { projectNo: w.projectNo, actor: CYNDI });
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM selection_sheet_lines ORDER BY line_no')), sheetBefore, 'no line was touched');
  const g = await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo });
  assert.equal(g.showcase, null, 'the client sees no Showcase');
  assert.equal(g.sheet.status, 'draft');
  assert.deepEqual(g.sheet.lines.map((l) => l.notOffered), [false, false], 'unpublishing alone flags nothing');
  assert.equal(g.sheet.notOfferedCount, 0);
  // blocking new lines: NO_PUBLISHED_SHOWCASE, also for the old shortlist adapter
  await rejects(addLine(w.db, argsA(w.projectNo, { productId: 'p2', size: 'OS', qty: 1 })), 'NO_PUBLISHED_SHOWCASE');
  await rejects(legacyAddToDraft(w.db, argsA(w.projectNo, { productId: 'p2' })), 'NO_PUBLISHED_SHOWCASE');
  // existing lines can still be edited and removed, and the sheet can still be confirmed (every product is still on the list)
  assert.equal((await updateLine(w.db, argsA(w.projectNo, { lineNo: 2, qty: 6 }))).line.qty, 6);
  const fresh = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  assert.equal((await confirmSheet(w.db, confirmArgs(w, fresh))).sheet.status, 'confirmed');
  // republish: new lines are possible again (after a reopen)
  await publishShowcase(w.db, { projectNo: w.projectNo, actor: CYNDI });
  await reopenSheet(w.db, argsA(w.projectNo));
  assert.equal((await addLine(w.db, argsA(w.projectNo, { productId: 'p2', size: 'OS', qty: 1 }))).line.productId, 'p2');
});
test('Showcase: cross-client isolation of every Showcase function (another client\'s project looks like it does not exist)', async () => {
  const w = await ready({ withB: true });
  const A = w.projectNo; const B = w.projectNoB;
  const snapB = JSON.stringify(rows(w.sqlite, 'SELECT * FROM project_showcases WHERE project_no = ?', B)) + JSON.stringify(rows(w.sqlite, 'SELECT * FROM project_showcase_items WHERE project_no = ?', B));
  const snapA = JSON.stringify(rows(w.sqlite, 'SELECT * FROM project_showcases WHERE project_no = ?', A)) + JSON.stringify(rows(w.sqlite, 'SELECT * FROM project_showcase_items WHERE project_no = ?', A));
  // client B scoping on client A's project
  await rejects(getShowcase(w.db, { projectNo: A, clientId: CLIENT_B }), 'NOT_FOUND');
  await rejects(getPublishedShowcase(w.db, { projectNo: A, clientId: CLIENT_B }), 'NOT_FOUND');
  await rejects(setShowcaseItems(w.db, { projectNo: A, clientId: CLIENT_B, actor: CYNDI, items: [{ productId: 'q1' }] }), 'NOT_FOUND');
  await rejects(addShowcaseItem(w.db, { projectNo: A, clientId: CLIENT_B, actor: CYNDI, productId: 'q1' }), 'NOT_FOUND');
  await rejects(removeShowcaseItem(w.db, { projectNo: A, clientId: CLIENT_B, actor: CYNDI, productId: 'p1' }), 'NOT_FOUND');
  await rejects(publishShowcase(w.db, { projectNo: A, clientId: CLIENT_B, actor: CYNDI }), 'NOT_FOUND');
  await rejects(unpublishShowcase(w.db, { projectNo: A, clientId: CLIENT_B, actor: CYNDI }), 'NOT_FOUND');
  // products of the other client cannot be put on a Showcase, in any direction
  await rejects(addShowcaseItem(w.db, { projectNo: A, actor: CYNDI, productId: 'q1' }), 'UNKNOWN_PRODUCT');
  await rejects(addShowcaseItem(w.db, { projectNo: B, actor: CYNDI, productId: 'p1' }), 'UNKNOWN_PRODUCT');
  await rejects(setShowcaseItems(w.db, { projectNo: B, actor: CYNDI, items: [{ productId: 'q1' }, { productId: 'p2' }] }), 'UNKNOWN_PRODUCT');
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM project_showcases WHERE project_no = ?', B)) + JSON.stringify(rows(w.sqlite, 'SELECT * FROM project_showcase_items WHERE project_no = ?', B)), snapB);
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM project_showcases WHERE project_no = ?', A)) + JSON.stringify(rows(w.sqlite, 'SELECT * FROM project_showcase_items WHERE project_no = ?', A)), snapA, 'nothing of client A changed');
  // each client edits its own Showcase; the rows carry their own client id
  await addShowcaseItem(w.db, { projectNo: B, clientId: CLIENT_B, actor: CYNDI, productId: 'q1' });
  assert.deepEqual(rows(w.sqlite, 'SELECT DISTINCT client_id FROM project_showcase_items WHERE project_no = ?', A).map((r) => r.client_id), [7]);
  assert.deepEqual(rows(w.sqlite, 'SELECT DISTINCT client_id FROM project_showcase_items WHERE project_no = ?', B).map((r) => r.client_id), [8]);
  // a project without a client: no Showcase function reaches it
  insertProject(w.sqlite, { project_no: 'PRJ-26-842', client_id: null });
  await rejects(getPublishedShowcase(w.db, { projectNo: 'PRJ-26-842', clientId: CLIENT_A }), 'NOT_FOUND');
  await rejects(addShowcaseItem(w.db, { projectNo: 'PRJ-26-842', actor: CYNDI, productId: 'p1' }), 'PROJECT_NO_CLIENT');
  assert.equal(count(w.sqlite, 'project_showcases', "project_no = 'PRJ-26-842'"), 0);
});
test('Showcase: a draft line whose product Cyndi removes is flagged notOffered; confirm says LINE_NOT_OFFERED until it is removed or offered again', async () => {
  const w = await ready();
  const sheet = await withDraft(w);                    // p1 (hoodie) and p3 (tote)
  const lineOf = (g, id) => g.sheet.lines.find((l) => l.productId === id);
  assert.deepEqual((await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet.lines.map((l) => l.notOffered), [false, false]);
  // Cyndi removes the tote while the Showcase is published
  await removeShowcaseItem(w.db, { projectNo: w.projectNo, actor: CYNDI, productId: 'p3' });
  assert.equal(count(w.sqlite, 'selection_sheet_lines'), 2, 'the draft line is NOT deleted');
  const g = await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo });
  assert.equal(lineOf(g, 'p1').notOffered, false);
  assert.equal(lineOf(g, 'p3').notOffered, true);
  assert.equal(g.sheet.notOfferedCount, 1);
  assert.equal(g.sheet.lines.some((l) => 'inLatestShowcase' in l), false, 'the old key is gone');
  assert.equal(await columnCount(w.sqlite, 'selection_sheet_lines'), 7, 'computed on read: no extra column');
  const listed = await listShortlist(w.db, { clientId: CLIENT_A });
  assert.equal(listed.groups[0].sheet.lines.find((l) => l.productId === 'p3').notOffered, true);
  // confirm refuses and names the lines (the hash still matches: the content did not change)
  const fresh = g.sheet;
  assert.equal(fresh.contentHash, sheet.contentHash);
  const e = await rejects(confirmSheet(w.db, confirmArgs(w, fresh)), 'LINE_NOT_OFFERED');
  assert.equal(e.status, 409);
  assert.deepEqual(e.details, { lineNos: [2], productIds: ['p3'] });
  assert.equal(one(w.sqlite, 'SELECT status FROM selection_sheets').status, 'draft');
  assert.equal(phaseOf(w.sqlite, w.projectNo).phase, 'SHOWCASE');
  assert.equal(count(w.sqlite, 'audit_log', "action = 'selection.confirm'"), 0);
  // the client may keep editing the flagged line, then removes it knowingly
  assert.equal((await updateLine(w.db, argsA(w.projectNo, { lineNo: 2, qty: 7 }))).line.qty, 7);
  // Cyndi offers it again: flag gone, confirm works (the client "keeps it knowingly" only while it is listed)
  await addShowcaseItem(w.db, { projectNo: w.projectNo, actor: CYNDI, productId: 'p3' });
  const back = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  assert.equal(back.notOfferedCount, 0);
  await removeShowcaseItem(w.db, { projectNo: w.projectNo, actor: CYNDI, productId: 'p3' });
  await removeLine(w.db, argsA(w.projectNo, { lineNo: 2 }));
  const clean = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  assert.equal(clean.notOfferedCount, 0);
  assert.equal((await confirmSheet(w.db, confirmArgs(w, clean))).sheet.status, 'confirmed');
  // adding the removed product again is refused with NOT_IN_SHOWCASE (the product is off the list)
  await reopenSheet(w.db, argsA(w.projectNo));
  await rejects(addLine(w.db, argsA(w.projectNo, { productId: 'p3', qty: 1 })), 'NOT_IN_SHOWCASE');
});
test('Showcase: a race between a confirm and Cyndi removing a product never confirms a line that is not offered', async () => {
  const w = await ready();
  const sheet = await withDraft(w);
  const removeP3 = () => w.sqlite.prepare("DELETE FROM project_showcase_items WHERE product_id = 'p3'").run();
  await rejects(confirmSheet(hooked(w.db, removeP3), confirmArgs(w, sheet)), 'LINE_NOT_OFFERED', (e) => assert.deepEqual(e.details.productIds, ['p3']));
  assert.equal(one(w.sqlite, 'SELECT status FROM selection_sheets').status, 'draft', 'the confirm rolled back');
  assert.equal(phaseOf(w.sqlite, w.projectNo).phase, 'SHOWCASE');
  assert.equal(count(w.sqlite, 'audit_log', "action = 'selection.confirm'"), 0);
});
test('Showcase: a confirmed sheet is never affected or re-validated when the Showcase changes; after a reopen the draft lines are flagged', async () => {
  const w = await ready();
  const sheet = await withDraft(w);
  const done = await confirmSheet(w.db, confirmArgs(w, sheet));
  const frozen = () => JSON.stringify({
    sheet: rows(w.sqlite, 'SELECT * FROM selection_sheets ORDER BY project_no'), lines: rows(w.sqlite, 'SELECT * FROM selection_sheet_lines ORDER BY project_no, line_no'),
  });
  const before = frozen();
  // every kind of Showcase change
  await removeShowcaseItem(w.db, { projectNo: w.projectNo, actor: CYNDI, productId: 'p1' });
  await removeShowcaseItem(w.db, { projectNo: w.projectNo, actor: CYNDI, productId: 'p3' });
  await unpublishShowcase(w.db, { projectNo: w.projectNo, actor: CYNDI });
  await setShowcaseItems(w.db, { projectNo: w.projectNo, actor: CYNDI, items: [] });
  assert.equal(frozen(), before, 'the confirmed sheet and its lines are byte-identical');
  assert.equal(done.sheet.contentHash, one(w.sqlite, 'SELECT content_hash FROM selection_sheets').content_hash);
  const g = await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo });
  assert.equal(g.sheet.status, 'confirmed');
  assert.equal(g.sheet.lines.some((l) => 'notOffered' in l), false, 'a confirmed line carries no notOffered key at all');
  assert.equal('notOfferedCount' in g.sheet, false);
  assert.equal(g.sheet.contentHash, done.sheet.contentHash);
  assert.equal((await assertGate1(w.db, w.projectNo)).ok, true, 'Gate 1 does not look at the Showcase');
  // reopen keeps the lines in place even though the Showcase is empty and unpublished; the draft lines are flagged
  const d = await reopenSheet(w.db, argsA(w.projectNo));
  assert.equal(d.revision, 3); assert.equal(d.status, 'draft');
  const g2 = await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo });
  assert.deepEqual([g2.sheet.revision, g2.sheet.status], [3, 'draft']);
  assert.deepEqual(g2.sheet.lines.map((l) => l.notOffered), [true, true], 'the draft lines are flagged');
  assert.equal(count(w.sqlite, 'selection_sheets'), 1, 'still the one row');
  assert.equal((await assertGate1(w.db, w.projectNo)).ok, false, 'a draft closes Gate 1');
  await rejects(confirmSheet(w.db, confirmArgs(w, g2.sheet)), 'LINE_NOT_OFFERED');
  // the client removes both lines: the draft is empty (EMPTY_SHEET)
  await removeLine(w.db, argsA(w.projectNo, { lineNo: 1 }));
  await removeLine(w.db, argsA(w.projectNo, { lineNo: 2 }));
  await rejects(confirmSheet(w.db, confirmArgs(w, (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet)), 'EMPTY_SHEET');
});
const columnCount = async (sqlite, table) => rows(sqlite, `SELECT name FROM pragma_table_info('${table}')`).length;

// =====================================================================================================
// Step 3: the draft sheet and its lines
// =====================================================================================================
test('draft sheet: created once (revision 1, one row per project), reuse by ensureDraftSheet; errors by phase', async () => {
  const { sqlite, db } = selWorld();
  insertProject(sqlite, { project_no: 'PRJ-26-851' });   // BRIEF
  await rejects(createDraftSheet(db, argsA('PRJ-26-851')), 'NO_PUBLISHED_SHOWCASE');
  await rejects(ensureDraftSheet(db, argsA('PRJ-26-851')), 'NO_PUBLISHED_SHOWCASE');
  assert.equal(count(sqlite, 'selection_sheets'), 0, 'a refused call does not leave an empty draft');
  const w = await ready();
  const s1 = await createDraftSheet(db === w.db ? w.db : w.db, argsA(w.projectNo));
  assert.equal(s1.revision, 1); assert.equal(s1.projectNo, w.projectNo); assert.equal(s1.status, 'draft'); assert.equal(s1.lineCount, 0);
  assert.equal(s1.contentHash, await computeContentHash([]));
  await rejects(createDraftSheet(w.db, argsA(w.projectNo)), 'DRAFT_EXISTS', (e) => assert.equal(e.details.projectNo, w.projectNo));
  assert.deepEqual(await ensureDraftSheet(w.db, argsA(w.projectNo)), s1, 'ensure returns the existing draft');
  assert.equal(count(w.sqlite, 'selection_sheets'), 1);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'selection.create'"), 1);
  await rejects(createDraftSheet(w.db, argsA(w.projectNo, { actor: { kind: 'x', id: 1 } })), 'INVALID_INPUT');
  // confirmed -> create refused, use reopen
  await addLine(w.db, argsA(w.projectNo, { productId: 'p3', qty: 1 }));
  const sheet = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  await confirmSheet(w.db, confirmArgs(w, sheet));
  await rejects(createDraftSheet(w.db, argsA(w.projectNo)), 'ALREADY_CONFIRMED');
  await rejects(ensureDraftSheet(w.db, argsA(w.projectNo)), 'ALREADY_CONFIRMED');
  w.sqlite.prepare("UPDATE client_projects SET phase = 'ORDER_CONFIRMED' WHERE project_no = ?").run(w.projectNo);
  await rejects(createDraftSheet(w.db, argsA(w.projectNo)), 'WRONG_PHASE');
  assert.equal(count(w.sqlite, 'selection_sheets'), 1, 'never a second sheet row for the project');
});
test('addLine: validation of quantity, note, colour and size, defaults for products without any, and the stored values', async () => {
  const w = await ready();
  const add = (extra) => addLine(w.db, argsA(w.projectNo, extra));
  await ensureDraftSheet(w.db, argsA(w.projectNo));
  // products without colours / sizes: omitted values default to ''
  const tote = await add({ productId: 'p3', qty: 4 });
  assert.deepEqual(one(w.sqlite, "SELECT color_id, size, qty, note FROM selection_sheet_lines WHERE product_id = 'p3'"), { __proto__: null, color_id: '', size: '', qty: 4, note: '' });
  assert.equal(tote.line.lineNo, 1);
  await add({ productId: 'p2', qty: 2, colorId: '', size: 'OS' });
  await rejects(add({ productId: 'p2', qty: 2, size: 'OS' }), 'DUPLICATE_LINE'); // '' and omitted are the same variant
  // quantity
  for (const q of [0, -3, 1.5, 'abc', 100001, null, undefined, {}, NaN]) await rejects(add({ productId: 'p5', colorId: 'red', qty: q }), 'INVALID_INPUT', (e) => assert.equal(e.details.field, 'qty'));
  assert.equal((await add({ productId: 'p5', colorId: 'red', qty: 100000 })).line.qty, 100000);
  assert.equal((await add({ productId: 'p5', colorId: 'blu', qty: '12' })).line.qty, 12, 'digit strings from forms are accepted');
  // note cap
  await rejects(add({ productId: 'p1', colorId: 'blk', size: 'S', qty: 1, note: 'n'.repeat(301) }), 'INVALID_INPUT', (e) => assert.equal(e.details.reason, 'too_long'));
  await rejects(add({ productId: 'p1', colorId: 'blk', size: 'S', qty: 1, note: 5 }), 'INVALID_INPUT');
  assert.equal((await add({ productId: 'p1', colorId: 'blk', size: 'S', qty: 1, note: `  ${'n'.repeat(300)}  ` })).line.note.length, 300);
  // colour and size against the product
  await rejects(add({ productId: 'p1', size: 'S', qty: 1 }), 'INVALID_COLOUR', (e) => assert.equal(e.details.reason, 'required'));
  await rejects(add({ productId: 'p1', colorId: 'zzz', size: 'S', qty: 1 }), 'INVALID_COLOUR', (e) => assert.equal(e.details.reason, 'unknown'));
  await rejects(add({ productId: 'p1', colorId: 'BLK', size: 'S', qty: 1 }), 'INVALID_COLOUR');
  await rejects(add({ productId: 'p1', colorId: '', size: 'S', qty: 1 }), 'INVALID_COLOUR');
  await rejects(add({ productId: 'p1', colorId: 'blk', qty: 1 }), 'INVALID_SIZE', (e) => assert.equal(e.details.reason, 'required'));
  await rejects(add({ productId: 'p1', colorId: 'blk', size: 'XXL', qty: 1 }), 'INVALID_SIZE', (e) => assert.equal(e.details.reason, 'unknown'));
  await rejects(add({ productId: 'p1', colorId: 'blk', size: 's', qty: 1 }), 'INVALID_SIZE');
  await rejects(add({ productId: 'p3', colorId: 'blk', qty: 1 }), 'INVALID_COLOUR', (e) => assert.equal(e.details.reason, 'none'));
  await rejects(add({ productId: 'p3', size: 'M', qty: 1 }), 'INVALID_SIZE', (e) => assert.equal(e.details.reason, 'none'));
  await rejects(add({ productId: 'p6', colorId: 'any', qty: 1 }), 'INVALID_COLOUR', (e) => assert.equal(e.details.reason, 'unknown'));
  await rejects(add({ productId: 'p1', colorId: 5, size: 'S', qty: 1 }), 'INVALID_INPUT');
  await rejects(add({ productId: 'p1', colorId: 'x'.repeat(25), size: 'S', qty: 1 }), 'INVALID_INPUT');
  await rejects(add({ productId: 'p1', colorId: 'blk', size: 'S'.repeat(41), qty: 1 }), 'INVALID_INPUT');
  await rejects(add({ productId: '', qty: 1 }), 'INVALID_INPUT');
  await rejects(add({ productId: 7, qty: 1 }), 'INVALID_INPUT');
  // product must be in the latest published Showcase, of this client
  await rejects(add({ productId: 'p7', qty: 1 }), 'NOT_IN_SHOWCASE');      // in the catalogue, not in the Showcase
  await rejects(add({ productId: 'q1', size: 'OS', qty: 1 }), 'NOT_IN_SHOWCASE'); // other client's product
  await rejects(add({ productId: 'nope', qty: 1 }), 'NOT_IN_SHOWCASE');   // unknown id looks the same
  // duplicates and the variant index
  await add({ productId: 'p1', colorId: 'blk', size: 'M', qty: 1 });
  await rejects(add({ productId: 'p1', colorId: 'blk', size: 'M', qty: 9 }), 'DUPLICATE_LINE');
  // expected version
  await rejects(add({ productId: 'p3', qty: 1, expectedRevision: 7 }), 'STALE_VERSION', (e) => assert.equal(e.details.currentRevision, 1));
  await rejects(add({ productId: 'p3', qty: 1, expectedRevision: 'x' }), 'INVALID_INPUT');
  assert.ok(count(w.sqlite, 'selection_sheet_lines') >= 5);
});
test('addLine: a sheet without a draft says NOT_DRAFT; unknown project NOT_FOUND', async () => {
  const w = await ready();
  await rejects(addLine(w.db, argsA(w.projectNo, { productId: 'p3', qty: 1 })), 'NOT_DRAFT', (e) => assert.equal(e.details.latestStatus, null));
  await rejects(addLine(w.db, argsA('PRJ-26-998', { productId: 'p3', qty: 1 })), 'NOT_FOUND');
  await rejects(addLine(w.db, { ...argsA(w.projectNo), productId: 'p3', qty: 1, clientId: undefined }), 'INVALID_INPUT');
  await rejects(addLine(w.db, argsA('PRJ-26-99', { productId: 'p3', qty: 1 })), 'INVALID_INPUT');
});
test('addLine: at most 100 lines (LINE_LIMIT), also at the SQL guard; the Showcase may hold 200 products', async () => {
  const w = await ready();
  const many = Array.from({ length: 105 }, (_, i) => `m${String(i).padStart(3, '0')}`);
  const ins = w.sqlite.prepare("INSERT INTO showcase_products (id, category_id, sku, name, colors_json, sizes_json, pricing_json, sort, updated_at, client_id) VALUES (?, 'apparel', ?, ?, '[]', '[]', '[]', 9, '2026-01-01', 7)");
  for (const id of many) ins.run(id, id.toUpperCase(), id);
  await ensureDraftSheet(w.db, argsA(w.projectNo));
  const now = await getShowcase(w.db, { projectNo: w.projectNo });
  await setShowcaseItems(w.db, { projectNo: w.projectNo, actor: CYNDI, items: [...now.items.map((i) => ({ productId: i.productId })), ...many.map((productId) => ({ productId }))] });
  for (const id of many.slice(0, LIMITS.MAX_LINES)) await addLine(w.db, argsA(w.projectNo, { productId: id, qty: 1 }));
  await rejects(addLine(w.db, argsA(w.projectNo, { productId: many[100], qty: 1 })), 'LINE_LIMIT');
  assert.equal(count(w.sqlite, 'selection_sheet_lines'), 100);
  // the SQL guard itself (a caller that read a stale count): fill by SQL to 100, then the guard refuses
  w.sqlite.prepare('DELETE FROM selection_sheet_lines WHERE line_no > 99').run();
  const racing = new Proxy(w.db, { get: (t, p) => (p === 'batch' ? async (s) => {
    w.sqlite.prepare("INSERT INTO selection_sheet_lines (project_no, line_no, product_id, color_id, size, qty, note) VALUES (?, 100, ?, '', '', 1, '')").run(w.projectNo, many[102]);
    return t.batch(s);
  } : t[p]) });
  await rejects(addLine(racing, argsA(w.projectNo, { productId: many[101], qty: 1 })), 'LINE_LIMIT');
  assert.equal(count(w.sqlite, 'selection_sheet_lines'), 100, 'the guard stopped the insert');
});
test('updateLine / removeLine: partial changes, validation, duplicate variant, not found, stale version', async () => {
  const w = await ready();
  await ensureDraftSheet(w.db, argsA(w.projectNo));
  const a = await addLine(w.db, argsA(w.projectNo, { productId: 'p1', colorId: 'blk', size: 'S', qty: 5 }));
  await addLine(w.db, argsA(w.projectNo, { productId: 'p1', colorId: 'blk', size: 'M', qty: 6 }));
  const u1 = await updateLine(w.db, argsA(w.projectNo, { lineNo: a.line.lineNo, qty: 50 }));
  assert.equal(u1.line.qty, 50); assert.equal(u1.line.size, 'S'); assert.equal(u1.line.note, '');
  assert.notEqual(u1.sheet.contentHash, a.sheet.contentHash, 'the draft hash follows the content');
  assert.equal((await updateLine(w.db, argsA(w.projectNo, { lineNo: 1, note: 'rush' }))).line.note, 'rush');
  assert.equal((await updateLine(w.db, argsA(w.projectNo, { lineNo: 1, note: '' }))).line.note, '', 'a note can be cleared');
  await rejects(updateLine(w.db, argsA(w.projectNo, { lineNo: 1, size: 'M' })), 'DUPLICATE_LINE'); // line 2 is already black / M
  assert.equal(one(w.sqlite, 'SELECT size FROM selection_sheet_lines WHERE line_no = 1').size, 'S', 'a refused update changed nothing');
  await removeLine(w.db, argsA(w.projectNo, { lineNo: 2 }));
  assert.equal((await updateLine(w.db, argsA(w.projectNo, { lineNo: 1, size: 'M' }))).line.size, 'M', 'free again after the other line is removed');
  await rejects(updateLine(w.db, argsA(w.projectNo, { lineNo: 1, colorId: 'zzz' })), 'INVALID_COLOUR');
  await rejects(updateLine(w.db, argsA(w.projectNo, { lineNo: 1, size: 'XXL' })), 'INVALID_SIZE');
  await rejects(updateLine(w.db, argsA(w.projectNo, { lineNo: 1, qty: 0 })), 'INVALID_INPUT');
  await rejects(updateLine(w.db, argsA(w.projectNo, { lineNo: 1, note: 'n'.repeat(301) })), 'INVALID_INPUT');
  await rejects(updateLine(w.db, argsA(w.projectNo, { lineNo: 1 })), 'INVALID_INPUT', (e) => assert.equal(e.details.field, 'fields'));
  await rejects(updateLine(w.db, argsA(w.projectNo, { lineNo: 0, qty: 1 })), 'INVALID_INPUT');
  await rejects(updateLine(w.db, argsA(w.projectNo, { lineNo: 99, qty: 1 })), 'NOT_FOUND');
  await rejects(updateLine(w.db, argsA(w.projectNo, { lineNo: 1, qty: 1, expectedRevision: 4 })), 'STALE_VERSION');
  await rejects(removeLine(w.db, argsA(w.projectNo, { lineNo: 99 })), 'NOT_FOUND');
  await rejects(removeLine(w.db, argsA(w.projectNo, { lineNo: 1, expectedRevision: 4 })), 'STALE_VERSION');
  await rejects(removeLine(w.db, argsA(w.projectNo, { lineNo: 'x' })), 'INVALID_INPUT');
  assert.equal(count(w.sqlite, 'selection_sheet_lines'), 1);
  // the product left the catalogue: colour or size cannot be changed any more, qty and note still can
  w.sqlite.prepare("UPDATE showcase_products SET client_id = 8 WHERE id = 'p1'").run();
  await rejects(updateLine(w.db, argsA(w.projectNo, { lineNo: 1, size: 'S' })), 'NOT_IN_SHOWCASE');
  assert.equal((await updateLine(w.db, argsA(w.projectNo, { lineNo: 1, qty: 3 }))).line.qty, 3);
  // a line that disappears under a running call: NOT_FOUND, not a crash
  const gone = new Proxy(w.db, { get: (t, p) => (p === 'batch' ? async (s) => { w.sqlite.prepare('DELETE FROM selection_sheet_lines').run(); return t.batch(s); } : t[p]) });
  await rejects(updateLine(gone, argsA(w.projectNo, { lineNo: 1, qty: 4 })), 'NOT_FOUND');
  w.sqlite.exec("INSERT INTO selection_sheet_lines VALUES ((SELECT project_no FROM selection_sheets), 1, 'p3', '', '', 1, '')");
  await rejects(removeLine(gone, argsA(w.projectNo, { lineNo: 1 })), 'NOT_FOUND');
});
// =====================================================================================================
// Content hash
// =====================================================================================================
test('content hash: pinned format, independent of order and line numbers, changes with every field', async () => {
  const base = [
    { productId: 'p1', colorId: 'blk', size: 'S', qty: 10, note: 'a' },
    { productId: 'p3', colorId: '', size: '', qty: 5, note: '' },
  ];
  const h = await computeContentHash(base);
  assert.match(h, /^[a-f0-9]{64}$/);
  const pinned = createHash('sha256').update(JSON.stringify(['sel1', [['p1', 'blk', 'S', 10, 'a'], ['p3', '', '', 5, '']]])).digest('hex');
  assert.equal(h, pinned, 'the documented canonical form');
  assert.equal(await computeContentHash([...base].reverse()), h, 'order of the lines does not matter');
  assert.equal(await computeContentHash(base.map((l, i) => ({ product_id: l.productId, color_id: l.colorId, size: l.size, qty: l.qty, note: l.note, line_no: 9 - i }))), h, 'snake_case rows and line numbers do not matter');
  assert.equal(await computeContentHash(base), h, 'stable');
  const variants = [
    [{ ...base[0], productId: 'p2' }, base[1]], [{ ...base[0], colorId: 'red' }, base[1]], [{ ...base[0], size: 'M' }, base[1]],
    [{ ...base[0], qty: 11 }, base[1]], [{ ...base[0], note: 'b' }, base[1]], [{ ...base[0], note: 'a ' }, base[1]], [base[0]], [...base, { productId: 'p2', colorId: '', size: 'OS', qty: 1, note: '' }],
    [{ ...base[0], productId: 'p1b', colorId: 'lk' }, base[1]], // the fields cannot be shifted into each other
  ];
  const all = new Set([h]);
  for (const v of variants) all.add(await computeContentHash(v));
  assert.equal(all.size, variants.length + 1, 'every change gives a different hash');
  assert.notEqual(await computeContentHash([]), h);
  await assert.rejects(computeContentHash('x'), (e) => e.code === 'INVALID_INPUT');
  seen.add('INVALID_INPUT');
});
test('content hash: the hash shown for a draft equals the hash stored at confirm; editing changes it', async () => {
  const w = await ready();
  const sheet = await withDraft(w);
  const h0 = sheet.contentHash;
  assert.equal(h0, await computeContentHash(rows(w.sqlite, 'SELECT * FROM selection_sheet_lines')));
  await updateLine(w.db, argsA(w.projectNo, { lineNo: 1, qty: 11 }));
  const h1 = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet.contentHash;
  assert.notEqual(h1, h0);
  await updateLine(w.db, argsA(w.projectNo, { lineNo: 1, qty: 10 }));
  assert.equal((await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet.contentHash, h0, 'back to the same content, same hash');
  const done = await confirmSheet(w.db, confirmArgs(w, sheet));
  assert.equal(done.sheet.contentHash, h0);
  assert.equal(one(w.sqlite, 'SELECT content_hash FROM selection_sheets').content_hash, h0);
});

// =====================================================================================================
// Confirm (Gate 1)
// =====================================================================================================
test('confirm: sheet frozen, hash, who and when, project phase and legacy stage, audit rows, Gate 1 opens', async () => {
  const w = await ready();
  const sheet = await withDraft(w);
  assert.equal((await assertGate1(w.db, w.projectNo)).ok, false, 'closed while only a draft exists');
  const done = await confirmSheet(w.db, confirmArgs(w, sheet, { ipHash: 'f'.repeat(64), now: '2026-05-05T05:05:05.000Z' }));
  assert.equal(done.sheet.status, 'confirmed'); assert.equal(done.sheet.confirmedAt, '2026-05-05T05:05:05.000Z');
  assert.deepEqual(done.project, { projectNo: w.projectNo, phase: 'SELECTION_CONFIRMED' }); assert.equal('supersededSheetId' in done, false, 'nothing is superseded in the one-sheet model'); assert.equal(done.sheet.revision, 2, 'the draft was revision 1; the confirm makes it 2');
  assert.equal(done.sheet.lineCount, 2); assert.equal(done.sheet.unitCount, 15);
  const row = { ...one(w.sqlite, 'SELECT status, revision, content_hash, confirmed_by, confirmed_at, confirmed_ip_hash FROM selection_sheets') };
  assert.deepEqual(row, { status: 'confirmed', revision: 2, content_hash: sheet.contentHash, confirmed_by: 6, confirmed_at: '2026-05-05T05:05:05.000Z', confirmed_ip_hash: 'f'.repeat(64) });
  assert.deepEqual(phaseOf(w.sqlite, w.projectNo), { phase: 'SELECTION_CONFIRMED', stage: 2 });
  assert.deepEqual(await assertGate1(w.db, w.projectNo), { ok: true, revision: 2, contentHash: sheet.contentHash });
  const audit = rows(w.sqlite, "SELECT actor_kind, actor_id, client_id, entity, entity_id, action, before_json, after_json, ip_hash FROM audit_log WHERE action IN ('selection.confirm') OR (action = 'project.phase' AND after_json LIKE '%SELECTION_CONFIRMED%')");
  assert.equal(audit.length, 2);
  const c = audit.find((r) => r.action === 'selection.confirm');
  assert.deepEqual({ ...c }, { actor_kind: 'client_user', actor_id: '6', client_id: CLIENT_A, entity: 'selection_sheet', entity_id: w.projectNo, action: 'selection.confirm',
    before_json: '{"status":"draft","revision":1}', after_json: `{"status":"confirmed","revision":2,"hash":"${sheet.contentHash}","count":2,"units":15}`, ip_hash: 'f'.repeat(64) });
  const timeline = rows(w.sqlite, "SELECT action FROM client_project_activity WHERE project_no = ?", w.projectNo).map((r) => r.action);
  assert.ok(timeline.includes('selection_confirmed') && timeline.includes('showcase_published'));
});
test('confirm: STALE_VERSION (version or hash), EMPTY_SHEET, NOT_DRAFT, input checks, Cyndi cannot confirm', async () => {
  const w = await ready();
  await rejects(confirmSheet(w.db, argsA(w.projectNo, { expectedRevision: 1, expectedHash: 'a'.repeat(64) })), 'NOT_DRAFT', (e) => assert.equal(e.details.latestStatus, null));
  await ensureDraftSheet(w.db, argsA(w.projectNo));
  const empty = await computeContentHash([]);
  await rejects(confirmSheet(w.db, argsA(w.projectNo, { expectedRevision: 1, expectedHash: empty })), 'EMPTY_SHEET');
  const sheet = await withDraft(w);
  await rejects(confirmSheet(w.db, confirmArgs(w, sheet, { expectedRevision: 2 })), 'STALE_VERSION', (e) => assert.equal(e.details.currentRevision, 1));
  await rejects(confirmSheet(w.db, confirmArgs(w, sheet, { expectedHash: 'b'.repeat(64) })), 'STALE_VERSION');
  await rejects(confirmSheet(w.db, confirmArgs(w, sheet, { expectedHash: 'xyz' })), 'INVALID_INPUT', (e) => assert.equal(e.details.field, 'expectedHash'));
  await rejects(confirmSheet(w.db, confirmArgs(w, sheet, { expectedHash: undefined })), 'INVALID_INPUT');
  await rejects(confirmSheet(w.db, confirmArgs(w, sheet, { expectedRevision: 0 })), 'INVALID_INPUT');
  await rejects(confirmSheet(w.db, confirmArgs(w, sheet, { expectedRevision: undefined })), 'INVALID_INPUT');
  await rejects(confirmSheet(w.db, confirmArgs(w, sheet, { actor: CYNDI })), 'INVALID_INPUT', (e) => assert.equal(e.details.field, 'actor'));
  await rejects(confirmSheet(w.db, confirmArgs(w, sheet, { actor: { kind: 'client_user', id: 'abc' } })), 'INVALID_INPUT');
  // the client edited after the page loaded: the old hash no longer matches
  await updateLine(w.db, argsA(w.projectNo, { lineNo: 1, qty: 99 }));
  await rejects(confirmSheet(w.db, confirmArgs(w, sheet)), 'STALE_VERSION');
  assert.equal(one(w.sqlite, 'SELECT status FROM selection_sheets').status, 'draft', 'nothing was frozen by a refused confirm');
  assert.equal(count(w.sqlite, 'audit_log', "action = 'selection.confirm'"), 0);
  assert.equal(phaseOf(w.sqlite, w.projectNo).phase, 'SHOWCASE');
  const fresh = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  await confirmSheet(w.db, confirmArgs(w, fresh));
  await rejects(confirmSheet(w.db, confirmArgs(w, fresh)), 'NOT_DRAFT', (e) => assert.equal(e.details.latestStatus, 'confirmed'));
});
test('confirm: a product that left the Showcase blocks the confirm (LINE_NOT_OFFERED) until the line is removed; the sheet keeps no Showcase reference', async () => {
  const w = await ready();
  await ensureDraftSheet(w.db, argsA(w.projectNo));
  await addLine(w.db, argsA(w.projectNo, { productId: 'p2', size: 'OS', qty: 3 }));
  await addLine(w.db, argsA(w.projectNo, { productId: 'p3', qty: 2 }));
  await setShowcaseItems(w.db, { projectNo: w.projectNo, actor: CYNDI, items: [{ productId: 'p3' }, { productId: 'p1' }] });
  const g = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  assert.deepEqual(g.lines.map((l) => [l.productId, l.notOffered]), [['p2', true], ['p3', false]]);
  assert.equal('showcaseVersion' in g, false);
  await rejects(confirmSheet(w.db, confirmArgs(w, g)), 'LINE_NOT_OFFERED', (e) => assert.deepEqual(e.details, { lineNos: [1], productIds: ['p2'] }));
  await rejects(addLine(w.db, argsA(w.projectNo, { productId: 'p2', size: 'OS', qty: 1 })), 'NOT_IN_SHOWCASE');
  await removeLine(w.db, argsA(w.projectNo, { lineNo: 1 }));
  const g2 = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  await confirmSheet(w.db, confirmArgs(w, g2));
  assert.equal(one(w.sqlite, 'SELECT status FROM selection_sheets').status, 'confirmed');
});
test('confirm: a project that is not at the selection step gives WRONG_PHASE (an unpublished Showcase alone does not block a confirm)', async () => {
  const w = await ready();
  const sheet = await withDraft(w);
  w.sqlite.prepare("UPDATE client_projects SET phase = 'CANCELLED'").run();
  await rejects(confirmSheet(w.db, confirmArgs(w, sheet)), 'WRONG_PHASE');
  w.sqlite.prepare("UPDATE client_projects SET phase = 'SHOWCASE'").run();
  await unpublishShowcase(w.db, { projectNo: w.projectNo, actor: CYNDI });
  assert.equal((await confirmSheet(w.db, confirmArgs(w, sheet))).sheet.status, 'confirmed', 'every line is still on the list, so Cyndi pulling it back does not stop the client');
});
/** Run `before` once, right before the first batch of the wrapped db (what a concurrent request could do). */
const hooked = (db, before) => { let done = false; return new Proxy(db, { get: (t, p) => (p === 'batch' ? async (s) => { if (!done) { done = true; before(); } return t.batch(s); } : t[p]) }); };
for (const withTriggers of [true, false]) {
  test(`confirm is atomic: content or phase moved between read and write -> nothing changes (${withTriggers ? 'with' : 'without'} 0021b triggers)`, async () => {
    const w = await ready({ world: { D: withTriggers } });
    const sheet = await withDraft(w);
    const snap = () => JSON.stringify([rows(w.sqlite, 'SELECT * FROM selection_sheets'), rows(w.sqlite, 'SELECT * FROM selection_sheet_lines'), phaseOf(w.sqlite, w.projectNo), count(w.sqlite, 'audit_log')]);
    // 1. a line edited by someone else after we read
    let before = snap();
    await rejects(confirmSheet(hooked(w.db, () => w.sqlite.prepare('UPDATE selection_sheet_lines SET qty = qty + 1 WHERE line_no = 1').run()), confirmArgs(w, sheet)), 'STALE_VERSION');
    w.sqlite.prepare('UPDATE selection_sheet_lines SET qty = qty - 1 WHERE line_no = 1').run();
    assert.equal(snap(), before, 'sheet, lines, project and audit are all as before');
    // 2. a line added / removed
    await rejects(confirmSheet(hooked(w.db, () => w.sqlite.prepare("INSERT INTO selection_sheet_lines VALUES (?, 9, 'p2', '', 'OS', 1, '')").run(w.projectNo)), confirmArgs(w, sheet)), 'STALE_VERSION');
    w.sqlite.prepare('DELETE FROM selection_sheet_lines WHERE line_no = 9').run();
    await rejects(confirmSheet(hooked(w.db, () => w.sqlite.prepare('DELETE FROM selection_sheet_lines WHERE line_no = 2').run()), confirmArgs(w, sheet)), 'STALE_VERSION');
    w.sqlite.prepare("INSERT INTO selection_sheet_lines VALUES (?, 2, 'p3', '', '', 5, '')").run(w.projectNo);
    assert.equal(snap(), before);
    // 3. the project moved on (cancelled) after the read
    await rejects(confirmSheet(hooked(w.db, () => w.sqlite.prepare("UPDATE client_projects SET phase = 'CANCELLED'").run()), confirmArgs(w, sheet)), 'STALE_VERSION');
    w.sqlite.prepare("UPDATE client_projects SET phase = 'SHOWCASE'").run();
    assert.equal(snap(), before);
    // and the untouched sheet still confirms (a fresh copy of the world for step 4, below)
    assert.equal((await confirmSheet(w.db, confirmArgs(w, sheet))).sheet.status, 'confirmed');
    const w2 = await ready({ world: { D: withTriggers } });
    const sheet2 = await withDraft(w2);
    // 4. Cyndi removed a product from the Showcase after the read (the product set changed under us)
    await rejects(confirmSheet(hooked(w2.db, () => w2.sqlite.prepare("DELETE FROM project_showcase_items WHERE product_id = 'p3'").run()), confirmArgs(w2, sheet2)), 'LINE_NOT_OFFERED');
    assert.equal(one(w2.sqlite, 'SELECT status FROM selection_sheets').status, 'draft');
    assert.equal(count(w2.sqlite, 'audit_log', "action = 'selection.confirm'"), 0);
  });
}
test('confirm race: two confirms with the same hash at the same moment, exactly one wins', async () => {
  const w = await ready();
  const sheet = await withDraft(w);
  let waiting = [];
  const barrier = new Proxy(w.db, { get: (t, p) => (p === 'batch' ? (s) => new Promise((resolve, reject) => {
    waiting.push(() => t.batch(s).then(resolve, reject));
    if (waiting.length === 2) { const run = waiting; waiting = []; run.forEach((f) => f()); } // both have read, now both write
  }) : t[p]) });
  const results = await Promise.allSettled([confirmSheet(barrier, confirmArgs(w, sheet)), confirmSheet(barrier, confirmArgs(w, sheet))]);
  const won = results.filter((r) => r.status === 'fulfilled');
  const lost = results.filter((r) => r.status === 'rejected');
  assert.equal(won.length, 1, 'exactly one confirm succeeds');
  assert.equal(lost.length, 1);
  assert.equal(lost[0].reason.code, 'NOT_DRAFT');
  seen.add('NOT_DRAFT');
  assert.equal(count(w.sqlite, 'selection_sheets', "status = 'confirmed'"), 1);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'selection.confirm'"), 1, 'one audit row, not two');
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%SELECTION_CONFIRMED%'"), 1);
  assert.deepEqual(phaseOf(w.sqlite, w.projectNo), { phase: 'SELECTION_CONFIRMED', stage: 2 });
});
for (const confirmFirst of [true, false]) {
  test(`confirm race: a confirm and an edit at the same moment (${confirmFirst ? 'confirm' : 'edit'} lands first) never confirm content the client did not see`, async () => {
    const w = await ready();
    const sheet = await withDraft(w);
    let waiting = [];
    const isConfirm = (stmts) => stmts.some((x) => x.sql.includes("SET status = 'confirmed'"));
    const barrier = new Proxy(w.db, { get: (t, p) => (p === 'batch' ? (s) => new Promise((resolve, reject) => {
      waiting.push({ confirm: isConfirm(s), run: () => t.batch(s).then(resolve, reject) });
      if (waiting.length === 2) { const run = waiting.sort((x, y) => (confirmFirst ? Number(y.confirm) - Number(x.confirm) : Number(x.confirm) - Number(y.confirm))); waiting = []; run.forEach((x) => x.run()); }
    }) : t[p]) });
    const [c, e] = await Promise.allSettled([confirmSheet(barrier, confirmArgs(w, sheet)), updateLine(barrier, argsA(w.projectNo, { lineNo: 1, qty: 77 }))]);
    if (confirmFirst) {
      assert.equal(c.status, 'fulfilled'); assert.equal(e.status, 'rejected'); assert.equal(e.reason.code, 'NOT_DRAFT');
      assert.equal(one(w.sqlite, 'SELECT qty FROM selection_sheet_lines WHERE line_no = 1').qty, 10, 'the frozen line kept the confirmed quantity');
      assert.equal(one(w.sqlite, 'SELECT content_hash FROM selection_sheets').content_hash, sheet.contentHash);
    } else {
      assert.equal(e.status, 'fulfilled'); assert.equal(c.status, 'rejected'); assert.equal(c.reason.code, 'STALE_VERSION');
      assert.equal(one(w.sqlite, 'SELECT status FROM selection_sheets').status, 'draft');
      assert.equal(one(w.sqlite, 'SELECT qty FROM selection_sheet_lines WHERE line_no = 1').qty, 77);
    }
    seen.add('NOT_DRAFT');
  });
}

// =====================================================================================================
// Reopen
// =====================================================================================================
test('reopen in place: the same row goes confirmed -> draft (revision + 1, hash cleared), the lines stay and are editable, no second row, Gate 1 closes and reopens; legacy stage follows', async () => {
  const w = await ready();
  const no = w.projectNo;
  const d1 = await withDraft(w);                                   // draft, revision 1
  assert.equal(d1.revision, 1);
  await confirmSheet(w.db, confirmArgs(w, d1, { now: '2026-05-05T05:05:05.000Z' })); // confirmed, revision 2
  assert.equal(phaseOf(w.sqlite, no).stage, 2);
  const linesBefore = JSON.stringify(rows(w.sqlite, 'SELECT * FROM selection_sheet_lines ORDER BY line_no'));
  const d2 = await reopenSheet(w.db, argsA(no, { now: '2026-06-01T00:00:00.000Z' }));
  assert.equal(d2.revision, 3); assert.equal(d2.status, 'draft'); assert.equal(d2.lineCount, 2); assert.equal(d2.projectNo, no);
  assert.equal(d2.contentHash, d1.contentHash, 'same lines, same hash (recomputed for a draft)');
  assert.deepEqual({ ...one(w.sqlite, 'SELECT status, revision, content_hash, confirmed_by, confirmed_at, confirmed_ip_hash, updated_at FROM selection_sheets') },
    { status: 'draft', revision: 3, content_hash: null, confirmed_by: null, confirmed_at: null, confirmed_ip_hash: null, updated_at: '2026-06-01T00:00:00.000Z' },
    'the same row, confirmation cleared');
  assert.equal(count(w.sqlite, 'selection_sheets'), 1, 'no second sheet row');
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM selection_sheet_lines ORDER BY line_no')), linesBefore, 'the lines were not copied or touched');
  assert.deepEqual(phaseOf(w.sqlite, no), { phase: 'SHOWCASE', stage: 1 });
  const closed = await assertGate1(w.db, no);
  assert.deepEqual(closed, { ok: false, code: 'GATE1_NOT_CONFIRMED', status: 409, message: closed.message });
  const re = one(w.sqlite, "SELECT actor_kind, actor_id, entity_id, before_json, after_json FROM audit_log WHERE action = 'selection.reopen'");
  assert.deepEqual({ ...re }, { actor_kind: 'client_user', actor_id: '6', entity_id: no,
    before_json: `{"status":"confirmed","revision":2,"hash":"${d1.contentHash}","count":2}`, after_json: '{"status":"draft","revision":3}' });
  await rejects(reopenSheet(w.db, argsA(no)), 'DRAFT_EXISTS');
  // editing works again; a tab that still shows revision 1 is stale for the line edits and the confirm
  await rejects(updateLine(w.db, argsA(no, { lineNo: 1, qty: 13, expectedRevision: 1 })), 'STALE_VERSION', (e) => assert.equal(e.details.currentRevision, 3));
  assert.equal((await updateLine(w.db, argsA(no, { lineNo: 1, qty: 12, expectedRevision: 3 }))).line.qty, 12);
  const cur = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: no })).sheet;
  assert.equal(cur.status, 'draft'); assert.notEqual(cur.contentHash, d1.contentHash, 'the hash follows the content');
  await rejects(confirmSheet(w.db, confirmArgs(w, d1)), 'STALE_VERSION', (e) => assert.equal(e.details.currentRevision, 3));
  await rejects(confirmSheet(w.db, confirmArgs(w, cur, { expectedHash: d1.contentHash })), 'STALE_VERSION');
  const done = await confirmSheet(w.db, confirmArgs(w, cur, { now: '2026-06-02T00:00:00.000Z' }));
  assert.equal(done.sheet.revision, 4); assert.equal(done.sheet.contentHash, cur.contentHash);
  assert.deepEqual({ ...one(w.sqlite, 'SELECT status, revision, content_hash, confirmed_at FROM selection_sheets') },
    { status: 'confirmed', revision: 4, content_hash: cur.contentHash, confirmed_at: '2026-06-02T00:00:00.000Z' }, 'hash recomputed at the next confirm');
  assert.equal(count(w.sqlite, 'selection_sheets'), 1);
  assert.deepEqual(await assertGate1(w.db, no), { ok: true, revision: 4, contentHash: cur.contentHash });
  assert.equal((await assertGate1(w.db, no, { revision: 2, contentHash: d1.contentHash })).ok, false, 'a document built on the first confirmation no longer matches');
  assert.equal((await assertGate1(w.db, no, { revision: 4, contentHash: cur.contentHash })).ok, true);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'selection.confirm'"), 2);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'selection.reopen'"), 1);
  // the earlier confirmed content cannot be shown any more: only the audit rows (revision, hash, count) remain (D27)
  const grp = await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: no });
  assert.equal(grp.sheet.lines.find((l) => l.lineNo === 1).qty, 12);
  assert.equal('sheets' in grp, false, 'no history in the list');
});
test('reopen: mockups are NOT touched (D35); open quotes are superseded in the same batch and the project returns to SHOWCASE (MOCKUP_APPROVED included)', async () => {
  const w = await ready();
  const no = w.projectNo;
  const v1 = await withDraft(w);
  await confirmSheet(w.db, confirmArgs(w, v1));                    // revision 2: two todo mockups (p1, p3), created in the same batch
  assert.deepEqual(rows(w.sqlite, 'SELECT product_id, status FROM mockups ORDER BY product_id').map((r) => `${r.product_id}:${r.status}`), ['p1:todo', 'p3:todo']);
  // give them a history: one approved (round 1), one returned (round 2)
  w.sqlite.prepare("UPDATE mockups SET status = 'approved', round = 1, content_hash = ?, submitted_at = ?, decided_by = 6, decided_at = ? WHERE product_id = 'p1'").run('c'.repeat(64), T0, T0);
  w.sqlite.prepare("UPDATE mockups SET status = 'returned', round = 2, content_hash = ?, submitted_at = ?, decided_by = 6, decided_at = ?, decision_note = 'redo' WHERE product_id = 'p3'").run('d'.repeat(64), T0, T0);
  w.sqlite.prepare("UPDATE client_projects SET phase = 'MOCKUP_APPROVED', stage = 3").run();
  w.sqlite.exec(`CREATE TABLE quotes (id INTEGER PRIMARY KEY, quote_no TEXT, project_no TEXT, client_id INTEGER, status TEXT, confirmed_at TEXT);
    INSERT INTO quotes VALUES (1, 'QT-1', '${no}', 7, 'sent', NULL), (2, 'QT-2', '${no}', 7, 'draft', NULL), (3, 'QT-3', '${no}', 7, 'declined', NULL);`);
  const mockupsBefore = JSON.stringify(rows(w.sqlite, 'SELECT * FROM mockups ORDER BY id'));
  await reopenSheet(w.db, argsA(no));
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM mockups ORDER BY id')), mockupsBefore, 'every column of every mockup is unchanged by a reopen (D35)');
  assert.deepEqual(rows(w.sqlite, 'SELECT quote_no, status FROM quotes ORDER BY id').map((r) => r.status), ['superseded', 'superseded', 'declined']);
  assert.deepEqual(phaseOf(w.sqlite, no), { phase: 'SHOWCASE', stage: 1 });
  // while the sheet is a draft the Gate 1 trigger refuses a mockup row for it, and after the next confirm only the NEW (revision, hash) works
  const ins = (rev, hash, productId = 'p3') => w.sqlite.prepare("INSERT INTO mockups (project_no, client_id, product_id, status, round, selection_revision, selection_hash, created_by, created_at, updated_at) VALUES (?, 7, ?, 'todo', 0, ?, ?, 'cyndi', ?, ?)")
    .run(no, productId, rev, hash, T0, T0);
  const freed = () => w.sqlite.prepare("DELETE FROM mockups WHERE product_id = 'p3'").run();  // 0021c (no delete) is not installed in this world
  freed();
  assert.throws(() => ins(2, v1.contentHash), /GATE1_NOT_CONFIRMED/);
  await updateLine(w.db, argsA(no, { lineNo: 1, qty: 11 }));
  const cur = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: no })).sheet;
  await confirmSheet(w.db, confirmArgs(w, cur));                   // revision 4, new hash; the old mockups move to it (D35)
  assert.deepEqual(rows(w.sqlite, 'SELECT product_id, status, selection_revision, selection_hash FROM mockups ORDER BY product_id').map((r) => ({ ...r })), [
    { product_id: 'p1', status: 'approved', selection_revision: 4, selection_hash: cur.contentHash },
    { product_id: 'p3', status: 'todo', selection_revision: 4, selection_hash: cur.contentHash },
  ], 'p1 keeps its status, p3 (deleted by hand above) is created again as a todo');
  freed();
  assert.throws(() => ins(2, v1.contentHash), /GATE1_NOT_CONFIRMED/, 'the old binding is dead');
  assert.throws(() => ins(4, v1.contentHash), /GATE1_NOT_CONFIRMED/, 'right revision, wrong hash');
  assert.throws(() => ins(4, cur.contentHash, 'p5'), /GATE1_NOT_CONFIRMED/, 'right binding, but the product is not on the sheet');
  assert.doesNotThrow(() => ins(4, cur.contentHash));
});
test('reopen: refused once an order or a confirmed quote exists (ORDER_EXISTS); other refusals', async () => {
  const w = await ready();
  await rejects(reopenSheet(w.db, argsA(w.projectNo)), 'NOT_CONFIRMED');
  const v1 = await withDraft(w);
  await rejects(reopenSheet(w.db, argsA(w.projectNo)), 'DRAFT_EXISTS');
  await confirmSheet(w.db, confirmArgs(w, v1));
  await rejects(reopenSheet(w.db, { ...argsA(w.projectNo), actor: CYNDI }), 'INVALID_INPUT');
  await rejects(reopenSheet(w.db, argsA(w.projectNo, { expectedRevision: 1 })), 'STALE_VERSION', (e) => assert.equal(e.details.currentRevision, 2));
  // a cancelled order does not block, a live one does
  w.sqlite.prepare("INSERT INTO orders (order_no, customer_id, status, project_no, items_json, item_count, total, created_at, status_updated_at) VALUES ('ORD-26-001-01', 6, 'cancelled', ?, '[]', 0, 0, ?, ?)").run(w.projectNo, T0, T0);
  w.sqlite.prepare("INSERT INTO orders (order_no, customer_id, status, project_no, items_json, item_count, total, created_at, status_updated_at) VALUES ('RDM-00001', 6, 'processing', ?, '[]', 0, 0, ?, ?)").run(w.projectNo, T0, T0);
  w.sqlite.prepare("INSERT INTO orders (order_no, customer_id, status, project_no, items_json, item_count, total, created_at, status_updated_at) VALUES ('ORD-26-001-02', 6, 'processing', 'PRJ-26-555', '[]', 0, 0, ?, ?)").run(T0, T0);
  w.sqlite.exec(`CREATE TABLE quotes (id INTEGER PRIMARY KEY, quote_no TEXT, project_no TEXT, client_id INTEGER, status TEXT)`);
  w.sqlite.prepare("INSERT INTO quotes VALUES (1, 'QT-1', ?, 7, 'sent')").run(w.projectNo);
  const probe = await reopenSheet(w.db, argsA(w.projectNo));
  assert.equal(probe.revision, 3, 'cancelled order, other kinds of order, another project\'s order and an unconfirmed quote do not block');
  await confirmSheet(w.db, confirmArgs(w, (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet)); // revision 4
  w.sqlite.prepare("UPDATE orders SET status = 'processing' WHERE order_no = 'ORD-26-001-01'").run();
  const snap = () => JSON.stringify([rows(w.sqlite, 'SELECT * FROM selection_sheets'), rows(w.sqlite, 'SELECT * FROM selection_sheet_lines'), phaseOf(w.sqlite, w.projectNo)]);
  const before = snap();
  await rejects(reopenSheet(w.db, argsA(w.projectNo)), 'ORDER_EXISTS');
  assert.equal(snap(), before, 'a refused reopen changed nothing: still confirmed, same revision');
  w.sqlite.prepare("UPDATE orders SET status = 'cancelled' WHERE order_no = 'ORD-26-001-01'").run();
  w.sqlite.prepare("UPDATE quotes SET status = 'confirmed'").run();
  await rejects(reopenSheet(w.db, argsA(w.projectNo)), 'ORDER_EXISTS');
  w.sqlite.exec('DROP TABLE quotes');
  w.sqlite.prepare("UPDATE client_projects SET phase = 'ORDER_CONFIRMED'").run();
  await rejects(reopenSheet(w.db, argsA(w.projectNo)), 'ORDER_EXISTS');
  w.sqlite.prepare("UPDATE client_projects SET phase = 'CANCELLED'").run();
  await rejects(reopenSheet(w.db, argsA(w.projectNo)), 'WRONG_PHASE');
  w.sqlite.prepare("UPDATE client_projects SET phase = 'SELECTION_CONFIRMED'").run();
  // an unpublished Showcase does not stop a reopen: the lines already exist and nothing new is added
  w.sqlite.prepare("UPDATE project_showcases SET status = 'draft'").run();
  assert.equal((await reopenSheet(w.db, argsA(w.projectNo))).revision, 5);
  assert.equal(count(w.sqlite, 'selection_sheets'), 1);
});
test('reopen race: two reopens at the same moment, exactly one wins; a reopen racing an order is refused and changes nothing', async () => {
  const w = await ready();
  const v1 = await withDraft(w);
  await confirmSheet(w.db, confirmArgs(w, v1));
  let waiting = [];
  const barrier = new Proxy(w.db, { get: (t, p) => (p === 'batch' ? (s) => new Promise((resolve, reject) => {
    waiting.push(() => t.batch(s).then(resolve, reject));
    if (waiting.length === 2) { const run = waiting; waiting = []; run.forEach((f) => f()); }
  }) : t[p]) });
  const results = await Promise.allSettled([reopenSheet(barrier, argsA(w.projectNo)), reopenSheet(barrier, argsA(w.projectNo))]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'exactly one reopen succeeds');
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'DRAFT_EXISTS');
  assert.equal(one(w.sqlite, 'SELECT revision FROM selection_sheets').revision, 3, 'revision went up once, not twice');
  assert.equal(count(w.sqlite, 'audit_log', "action = 'selection.reopen'"), 1);
  // an order that appears between the read and the write
  const w2 = await ready();
  await confirmSheet(w2.db, confirmArgs(w2, await withDraft(w2)));
  const order = () => w2.sqlite.prepare("INSERT INTO orders (order_no, customer_id, status, project_no, items_json, item_count, total, created_at, status_updated_at) VALUES ('ORD-26-002-01', 6, 'processing', ?, '[]', 0, 0, ?, ?)").run(w2.projectNo, T0, T0);
  await assert.rejects(reopenSheet(hooked(w2.db, order), argsA(w2.projectNo)), (e) => e instanceof SelectionError && ['CONFLICT', 'ORDER_EXISTS'].includes(e.code));
  assert.deepEqual({ ...one(w2.sqlite, 'SELECT status, revision FROM selection_sheets') }, { status: 'confirmed', revision: 2 });
  assert.equal(phaseOf(w2.sqlite, w2.projectNo).phase, 'SELECTION_CONFIRMED');
});

test('one sheet row per project for the whole life of the project: revision goes 1, 2, 3, 4, 5, 6 over confirm / reopen cycles, never a second row', async () => {
  const w = await ready({ withB: true });
  const no = w.projectNo;
  const rev = () => Number(one(w.sqlite, 'SELECT revision FROM selection_sheets WHERE project_no = ?', no).revision);
  const hashes = [];
  assert.equal((await ensureDraftSheet(w.db, argsA(no))).revision, 1);
  await addLine(w.db, argsA(no, { productId: 'p3', qty: 1 }));
  for (let cycle = 0; cycle < 3; cycle += 1) {
    const cur = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: no })).sheet;
    assert.equal(cur.revision, cycle * 2 + 1);
    const done = await confirmSheet(w.db, confirmArgs({ projectNo: no }, cur));
    hashes.push(done.sheet.contentHash);
    assert.equal(rev(), cycle * 2 + 2);
    assert.equal(count(w.sqlite, 'selection_sheets', 'project_no = ?', no), 1);
    await reopenSheet(w.db, argsA(no));
    assert.equal(rev(), cycle * 2 + 3);
    assert.equal(count(w.sqlite, 'selection_sheets', 'project_no = ?', no), 1);
    await updateLine(w.db, argsA(no, { lineNo: 1, qty: cycle + 2 }));        // a different content every cycle
  }
  assert.equal(new Set(hashes).size, 3, 'every confirmation has its own hash');
  assert.deepEqual(rows(w.sqlite, "SELECT action FROM audit_log WHERE entity = 'selection_sheet' ORDER BY id").map((r) => r.action),
    ['selection.create', 'selection.confirm', 'selection.reopen', 'selection.confirm', 'selection.reopen', 'selection.confirm', 'selection.reopen']);
  assert.deepEqual(rows(w.sqlite, "SELECT json_extract(after_json, '$.revision') AS r FROM audit_log WHERE entity = 'selection_sheet' ORDER BY id").map((r) => r.r), [1, 2, 3, 4, 5, 6, 7]);
  // a second sheet row for the project is impossible by SQL as well
  sqlThrows(w.sqlite, "INSERT INTO selection_sheets (project_no, client_id, status, revision, created_by, created_at, updated_at) VALUES (?, 7, 'draft', 1, 'x', 'x', 'x')", /UNIQUE|PRIMARY KEY/, no);
  // another project of the same client or another client starts at revision 1 on its own row
  assert.equal((await ensureDraftSheet(w.db, argsB(w.projectNoB))).revision, 1);
  assert.equal(count(w.sqlite, 'selection_sheets'), 2);
});

// =====================================================================================================
// Gate 1 truth table and trigger agreement
// =====================================================================================================
test('Gate 1: truth table over (project, revision, hash); the function, the SQL fragment and trg_gate1_mockup always agree', async () => {
  const w = await ready();
  const no = w.projectNo;
  const insMock = (rev, hash, productId) => w.sqlite.prepare("INSERT INTO mockups (project_no, client_id, product_id, status, round, selection_revision, selection_hash, created_by, created_at, updated_at) VALUES (?, 7, ?, 'todo', 0, ?, ?, 'cyndi', ?, ?)").run(no, productId, rev, hash, T0, T0);
  // the trigger fires BEFORE the unique check; the todo that confirmSheet made for the product is removed inside the savepoint so "allowed" is visible
  const trigger = (rev, hash, productId = 'p3') => {
    w.sqlite.exec('SAVEPOINT g');
    try { w.sqlite.prepare('DELETE FROM mockups WHERE product_id = ?').run(productId); insMock(rev, hash, productId); return true; } catch (e) { assert.match(e.message, /GATE1_NOT_CONFIRMED/); return false; } finally { w.sqlite.exec('ROLLBACK TO g; RELEASE g'); }
  };
  const fragment = (rev, hash) => !!one(w.sqlite, `SELECT ${gate1ConditionSql('?1', '?2', '?3')} AS ok`, no, rev, hash).ok;
  const check = async (label, rev, hash, expectOk) => {
    const fn = await assertGate1(w.db, no, { revision: rev, contentHash: hash });
    assert.equal(fn.ok, expectOk, `${label}: function`);
    if (!expectOk) { assert.equal(fn.code, 'GATE1_NOT_CONFIRMED'); seen.add(fn.code); }
    assert.equal(trigger(rev, hash), expectOk, `${label}: trigger`);
    assert.equal(fragment(rev, hash), expectOk, `${label}: SQL fragment`);
  };
  const other = 'e'.repeat(64);
  await check('no sheet at all', 1, other, false);
  assert.equal((await assertGate1(w.db, no)).ok, false);
  const v1 = await withDraft(w);
  await check('draft (revision 1)', 1, v1.contentHash, false);
  await confirmSheet(w.db, confirmArgs(w, v1));                      // revision 2
  await check('confirmed revision 2 with its hash', 2, v1.contentHash, true);
  await check('confirmed, wrong revision', 1, v1.contentHash, false);
  await check('confirmed, wrong revision (3)', 3, v1.contentHash, false);
  await check('confirmed, wrong hash', 2, other, false);
  assert.equal(trigger(2, v1.contentHash, 'p5'), false, 'the product must be on the sheet (trigger only: it is not part of the function)');
  assert.equal(trigger(2, v1.contentHash, 'p1'), true);
  assert.deepEqual(await assertGate1(w.db, no), { ok: true, revision: 2, contentHash: v1.contentHash });
  assert.equal((await assertGate1(w.db, no, { clientId: CLIENT_A })).ok, true);
  assert.equal((await assertGate1(w.db, no, { clientId: CLIENT_B })).ok, false, 'another client does not open the gate');
  assert.equal((await assertGate1(w.db, no, { revision: 2 })).ok, true);
  assert.equal((await assertGate1(w.db, no, { contentHash: other })).ok, false);
  await reopenSheet(w.db, argsA(no));                                // draft, revision 3
  await check('reopened: the old confirmation is gone', 2, v1.contentHash, false);
  await check('reopened: and the draft revision does not open it', 3, v1.contentHash, false);
  await updateLine(w.db, argsA(no, { lineNo: 1, qty: 11 }));
  const cur = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: no })).sheet;
  await confirmSheet(w.db, confirmArgs(w, cur));                     // revision 4
  await check('confirmed again: the new revision and hash', 4, cur.contentHash, true);
  await check('confirmed again: the first confirmation is dead', 2, v1.contentHash, false);
  await check('confirmed again: right revision, old hash', 4, v1.contentHash, false);
  // other projects and malformed input
  assert.equal((await assertGate1(w.db, 'PRJ-26-998')).ok, false);
  assert.equal((await assertGate1(w.db, 'nonsense')).ok, false);
  assert.equal((await assertGate1(w.db, undefined)).ok, false);
  assert.throws(() => gate1ConditionSql('1; DROP TABLE x', '?2', '?3'), /placeholders only/);
  assert.throws(() => gate1ConditionSql('?1', '?2', "'x'"), /placeholders only/);
  // a mockup of another project cannot use this project's confirmed sheet
  insertProject(w.sqlite, { project_no: 'PRJ-26-902' });
  assert.throws(() => w.sqlite.prepare("INSERT INTO mockups (project_no, client_id, product_id, status, round, selection_revision, selection_hash, created_by, created_at, updated_at) VALUES ('PRJ-26-902', 7, 'p3', 'todo', 0, 4, ?, 'c', ?, ?)").run(cur.contentHash, T0, T0), /GATE1_NOT_CONFIRMED/);
});

// =====================================================================================================
// Isolation between clients
// =====================================================================================================
test('isolation: client B cannot read, list or touch client A\'s project or sheet (NOT_FOUND), and sees only its own data', async () => {
  const w = await ready({ withB: true });
  const sheet = await withDraft(w);
  const A = w.projectNo;
  for (const call of [
    () => listShortlist(w.db, { clientId: CLIENT_B, projectNo: A }),
    () => getProjectSelection(w.db, { clientId: CLIENT_B, projectNo: A }),
    () => getPublishedShowcase(w.db, { clientId: CLIENT_B, projectNo: A }),
    () => getShowcase(w.db, { clientId: CLIENT_B, projectNo: A }),
    () => createDraftSheet(w.db, argsB(A)),
    () => ensureDraftSheet(w.db, argsB(A)),
    () => addLine(w.db, argsB(A, { productId: 'p3', qty: 1 })),
    () => addLine(w.db, argsB(A, { productId: 'q1', size: 'OS', qty: 1 })),
    () => updateLine(w.db, argsB(A, { lineNo: 1, qty: 1 })),
    () => removeLine(w.db, argsB(A, { lineNo: 1 })),
    () => confirmSheet(w.db, argsB(A, { expectedRevision: sheet.revision, expectedHash: sheet.contentHash })),
    () => reopenSheet(w.db, argsB(A)),
    () => legacyAddToDraft(w.db, argsB(A, { productId: 'p3' })),
    () => legacyShortlistToDraft(w.db, A, { clientId: CLIENT_B, actor: B_ADMIN }),
  ]) await rejects(call(), 'NOT_FOUND');
  assert.equal(one(w.sqlite, 'SELECT status FROM selection_sheets WHERE project_no = ?', A).status, 'draft');
  assert.equal(count(w.sqlite, 'selection_sheet_lines'), 2, 'A\'s lines are untouched');
  // B's own list contains nothing of A
  const listB = await listShortlist(w.db, { clientId: CLIENT_B, canViewPrice: true, canViewStock: true });
  assert.deepEqual(listB.groups.map((g) => g.project.projectNo), []);
  const listBp = await listShortlist(w.db, { clientId: CLIENT_B, projectNo: w.projectNoB });
  assert.equal(listBp.groups.length, 1);
  const text = JSON.stringify(listBp);
  for (const needle of [A, 'Autumn kit', 'Hoodie', 'HD-01', 'for the team']) assert.equal(text.includes(needle), false, needle);
  // A's list holds only A's project
  const listA = await listShortlist(w.db, { clientId: CLIENT_A });
  assert.deepEqual(listA.groups.map((g) => g.project.projectNo), [A]);
  assert.equal(JSON.stringify(listA).includes('Other kit'), false);
  // B cannot build on A's catalogue or Showcase
  await ensureDraftSheet(w.db, argsB(w.projectNoB));
  await rejects(addLine(w.db, argsB(w.projectNoB, { productId: 'p3', qty: 1 })), 'NOT_IN_SHOWCASE');
  await rejects(addLine(w.db, argsB(w.projectNoB, { productId: 'p1', colorId: 'blk', size: 'S', qty: 1 })), 'NOT_IN_SHOWCASE');
  await rejects(setShowcaseItems(w.db, { projectNo: w.projectNoB, actor: CYNDI, items: [{ productId: 'p1' }] }), 'UNKNOWN_PRODUCT');
  // admin side scoped by client: B's key on A's project is not found (the full matrix is in the Showcase isolation test)
  await rejects(setShowcaseItems(w.db, { projectNo: A, clientId: CLIENT_B, actor: CYNDI, items: [] }), 'NOT_FOUND');
  await rejects(publishShowcase(w.db, { projectNo: A, clientId: CLIENT_B, actor: CYNDI }), 'NOT_FOUND');
  assert.equal(await adminProjectClientId(w.db, A), CLIENT_A);
  assert.equal(await adminProjectClientId(w.db, w.projectNoB), CLIENT_B);
  assert.equal(await adminProjectClientId(w.db, 'PRJ-26-998'), null);
  // clientId must come from the caller: missing or odd values never fall back to "all"
  for (const bad of [undefined, null, 0, -1, '7; DROP', 1.5, {}, []]) await rejects(listShortlist(w.db, { clientId: bad }), 'INVALID_INPUT');
});
test('isolation: a project without a client is invisible to every client', async () => {
  const w = await ready();
  insertProject(w.sqlite, { project_no: 'PRJ-26-903', client_id: null, stage: 2, shortlist_json: '[["Hoodie","HD-01",38,""]]' });
  for (const clientId of [CLIENT_A, CLIENT_B]) {
    const l = await listShortlist(w.db, { clientId });
    assert.equal(JSON.stringify(l).includes('PRJ-26-903'), false);
    await rejects(getProjectSelection(w.db, { clientId, projectNo: 'PRJ-26-903' }), 'NOT_FOUND');
  }
});

// =====================================================================================================
// Field omission without flags
// =====================================================================================================
test('lists: price and stock keys are ABSENT without the flags, present with them; incoming and reserved never appear', async () => {
  const w = await ready({ withB: true });
  const sheet = await withDraft(w);
  const priceKeys = (v) => [...keysOf(v)].filter((k) => PRICE_KEY_RE.test(k));
  const stockKeys = (v) => [...keysOf(v)].filter((k) => STOCK_KEY_RE.test(k));
  const draft = await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo });
  const outputs = [
    await listShortlist(w.db, { clientId: CLIENT_A }),
    await listShortlist(w.db, { clientId: CLIENT_A, canViewPrice: false, canViewStock: false }),
    await listShortlist(w.db, { clientId: CLIENT_A, canViewPrice: 'yes', canViewStock: 1 }),   // only literal true counts
    draft,
    await addLine(w.db, argsA(w.projectNo, { productId: 'p2', size: 'OS', qty: 1 })),
    await getPublishedShowcase(w.db, { clientId: CLIENT_A, projectNo: w.projectNo }),
  ];
  for (const out of outputs) {
    assert.deepEqual(priceKeys(out), [], `no price keys: ${JSON.stringify(priceKeys(out))}`);
    assert.deepEqual(stockKeys(out), [], 'no stock keys');
  }
  assert.equal(JSON.stringify(outputs).includes('"unitPrice"'), false);
  // price only
  const p = await listShortlist(w.db, { clientId: CLIENT_A, canViewPrice: true });
  assert.ok(priceKeys(p).includes('unitPrice') && priceKeys(p).includes('lineTotal') && priceKeys(p).includes('priceSubtotal'));
  assert.deepEqual(stockKeys(p), []);
  const line = p.groups[0].sheet.lines.find((l) => l.productId === 'p1');
  assert.equal(line.unitPrice, 38); assert.equal(line.lineTotal, 380);
  const big = (await updateLine(w.db, argsA(w.projectNo, { lineNo: 1, qty: 120 }))).line;
  assert.equal(big.qty, 120);
  const tier = (await listShortlist(w.db, { clientId: CLIENT_A, canViewPrice: true })).groups[0].sheet.lines.find((l) => l.productId === 'p1');
  assert.equal(tier.unitPrice, 30, 'tier price at 100+');
  assert.equal(tier.lineTotal, 3600);
  // stock only
  const s = await listShortlist(w.db, { clientId: CLIENT_A, canViewStock: true });
  assert.deepEqual(priceKeys(s), []);
  assert.deepEqual([...new Set(stockKeys(s))], ['available']);
  const lines = s.groups[0].sheet.lines;
  assert.equal(lines.find((l) => l.productId === 'p1').available, 5, 'available only (reserved 1 and incoming 40 are not shown)');
  assert.equal(lines.find((l) => l.productId === 'p3').available, null, 'untracked variant');
  const all = JSON.stringify(await listShortlist(w.db, { clientId: CLIENT_A, canViewPrice: true, canViewStock: true }));
  assert.doesNotMatch(all, /incoming|reserved|damaged|threshold|onHand/i);
  assert.equal(JSON.stringify(await getPublishedShowcase(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, canViewPrice: true })).includes('priceTiers'), true);
  assert.equal(sheet.revision, 1);
});

// =====================================================================================================
// List contract
// =====================================================================================================
test('listShortlist: grouping, filters, validation, ordering, one sheet per project (no history), legacy shortlist for projects without sheets', async () => {
  const w = await ready();
  const a1 = w.projectNo;
  const s1 = await withDraft(w);
  await confirmSheet(w.db, confirmArgs(w, s1));
  await reopenSheet(w.db, argsA(a1));
  // a second project with a draft, a third with only the old shortlist, a fourth empty
  const mk = async (title) => (await createProject(w.db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', fields: { title } })).projectNo;
  const a2 = await mk('Second');
  await setShowcaseItems(w.db, { projectNo: a2, actor: CYNDI, items: [{ productId: 'p2' }] });
  await publishShowcase(w.db, { projectNo: a2, actor: CYNDI });
  await ensureDraftSheet(w.db, argsA(a2));
  await addLine(w.db, argsA(a2, { productId: 'p2', size: 'OS', qty: 8 }));
  insertProject(w.sqlite, { project_no: 'PRJ-26-950', title: 'Legacy', stage: 2, shortlist_json: '[["Hoodie","HD-01",38,"hd.png"],["Cap","CP-02",14,""]]' });
  insertProject(w.sqlite, { project_no: 'PRJ-26-951', title: 'Empty' });
  const all = await listShortlist(w.db, { clientId: CLIENT_A });
  assert.deepEqual(all.groups.map((g) => g.project.projectNo).sort(), [a1, a2, 'PRJ-26-950', 'PRJ-26-951'].sort(), 'projects without a sheet appear with legacy content or while they wait for the Showcase list');
  assert.equal(all.groups.find((g) => g.project.projectNo === 'PRJ-26-951').awaitingShowcase, true, 'no sheet, no published list: waiting for Cyndi');
  assert.equal(all.groups.find((g) => g.project.projectNo === 'PRJ-26-950').awaitingShowcase, true);
  assert.equal(all.groups.find((g) => g.project.projectNo === a1).awaitingShowcase, false, 'a project with a sheet is never waiting');
  assert.equal(all.truncated, false);
  const g1 = all.groups.find((g) => g.project.projectNo === a1);
  assert.deepEqual([g1.sheet.revision, g1.sheet.status], [3, 'draft'], 'reopened in place: one sheet, revision 3');
  assert.equal(all.groups.every((g) => !('sheets' in g)), true, 'a group has `sheet`, never a list of versions');
  assert.equal(g1.project.phase, 'SHOWCASE'); assert.equal(g1.project.createdBy, 'Admin A'); assert.equal(g1.showcase.status, 'published'); assert.equal('version' in g1.showcase, false);
  assert.equal(g1.sheet.lines.length, 2); assert.equal(g1.sheet.confirmedByName, null, 'a reopened draft carries no confirmation');
  assert.equal(g1.sheet.confirmedAt, null);
  assert.equal(g1.sheet.contentHash, s1.contentHash, 'a draft shows the hash of its current lines');
  const legacy = all.groups.find((g) => g.project.projectNo === 'PRJ-26-950');
  assert.equal(legacy.sheet, null);
  assert.deepEqual(legacy.legacyShortlist, [{ name: 'Hoodie', sku: 'HD-01', image: 'hd.png' }, { name: 'Cap', sku: 'CP-02', image: '' }], 'legacy list has no price');
  assert.equal(g1.legacyShortlist, undefined);
  assert.deepEqual(all.groups.map((g) => g.project.projectNo).slice(0, 2).sort(), [a1, a2].sort(), 'projects with a draft come first');
  // filters
  assert.deepEqual((await listShortlist(w.db, { clientId: CLIENT_A, status: 'draft' })).groups.map((g) => g.project.projectNo).sort(), [a1, a2].sort());
  const conf = await listShortlist(w.db, { clientId: CLIENT_A, status: 'confirmed' });
  assert.deepEqual(conf.groups.map((g) => g.project.projectNo), [], 'the only confirmed sheet was reopened: nothing is confirmed');
  await rejects(listShortlist(w.db, { clientId: CLIENT_A, status: 'superseded' }), 'INVALID_INPUT', (e) => assert.equal(e.details.field, 'status'));
  const one1 = await listShortlist(w.db, { clientId: CLIENT_A, projectNo: 'PRJ-26-951' });
  assert.equal(one1.groups.length, 1); assert.equal(one1.groups[0].sheet, null);
  assert.equal((await listShortlist(w.db, { clientId: CLIENT_A, projectNo: a2, status: 'draft' })).groups[0].sheet.lines[0].qty, 8);
  // validation
  await rejects(listShortlist(w.db, { clientId: CLIENT_A, status: 'bogus' }), 'INVALID_INPUT', (e) => assert.equal(e.details.field, 'status'));
  for (const bad of ['PRJ-1', 'prj-26-001', 'PRJ-26-001; x', 5, {}]) await rejects(listShortlist(w.db, { clientId: CLIENT_A, projectNo: bad }), 'INVALID_INPUT');
  await rejects(listShortlist(w.db, { clientId: CLIENT_A, projectNo: 'PRJ-26-990' }), 'NOT_FOUND');
  assert.equal((await listShortlist(w.db, { clientId: CLIENT_A, projectNo: '', status: '' })).groups.length, 4, 'empty filters mean no filter');
  // confirm again: the same row, revision 4, and the status filter finds it
  const s2 = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: a1 })).sheet;
  assert.ok(Array.isArray(s2.lines), 'a single project shows its sheet with its lines');
  await confirmSheet(w.db, confirmArgs(w, s2));
  const confirmedList = await listShortlist(w.db, { clientId: CLIENT_A, status: 'confirmed' });
  assert.deepEqual(confirmedList.groups.map((g) => [g.project.projectNo, g.sheet.revision, g.sheet.status, g.sheet.confirmedByName]), [[a1, 4, 'confirmed', 'admin-a']]);
  assert.equal(confirmedList.groups[0].sheet.lines.length, 2);
  assert.equal(confirmedList.groups[0].sheet.contentHash, s2.contentHash);
  assert.equal(count(w.sqlite, 'selection_sheets', 'project_no = ?', a1), 1);
  await rejects(getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: 'PRJ-26-990' }), 'NOT_FOUND');
});
test('listShortlist: at most 100 project groups, flagged as truncated', async () => {
  const w = selWorld();
  for (let i = 0; i < 105; i += 1) insertProject(w.sqlite, { project_no: `PRJ-26-${String(100 + i).padStart(3, '0')}`, shortlist_json: '[["x","HD-01",1,""]]' });
  const res = await listShortlist(w.db, { clientId: CLIENT_A });
  assert.equal(res.groups.length, 100); assert.equal(res.truncated, true);
});
test('listShortlist: a product that was deleted from the catalogue still lists (name null); the confirmed sheet is untouched', async () => {
  const w = await ready();
  const sheet = await withDraft(w);
  await confirmSheet(w.db, confirmArgs(w, sheet));
  w.sqlite.prepare("DELETE FROM showcase_products WHERE id = 'p3'").run();
  const line = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet.lines.find((l) => l.productId === 'p3');
  assert.equal(line.name, null); assert.equal(line.qty, 5);
});

// =====================================================================================================
// Legacy adapter and phase mapping
// =====================================================================================================
const LEGACY = JSON.stringify([
  ['Hoodie', 'HD-01', 38, 'hd.png'], ['Cap', 'CP-02', 14, ''], ['Tote', 'TB-03', 9, ''], ['Mug', 'MG-07', 8, ''], ['Ghost', 'NOPE', 1, ''],
  ['Hoodie again', 'HD-01', 38, ''], ['Badge', 'BD-06', 3, ''], ['By id', 'p5', 20, ''], 'junk', [], ['No sku'],
]);
async function legacyWorld(items = ['p1', 'p2', 'p3', 'p5', 'p6']) {
  const w = await ready({ items });
  w.sqlite.prepare('UPDATE client_projects SET shortlist_json = ? WHERE project_no = ?').run(LEGACY, w.projectNo);
  return w;
}
test('legacy adapter: qty 1, first colour id and first size (or empty), NOT_IN_SHOWCASE and unknown products are skipped without a placeholder row', async () => {
  const w = await legacyWorld();
  const res = await legacyShortlistToDraft(w.db, w.projectNo, { clientId: CLIENT_A, actor: A_ADMIN });
  assert.deepEqual(res.added.map((a) => a.key), ['HD-01', 'CP-02', 'TB-03', 'p5']);
  assert.deepEqual(res.skipped, [
    { key: 'MG-07', reason: 'NOT_IN_SHOWCASE' }, { key: 'NOPE', reason: 'UNKNOWN_PRODUCT' }, { key: 'HD-01', reason: 'DUPLICATE' },
    { key: 'BD-06', reason: 'NO_COLOUR_ID' }, { key: '', reason: 'BAD_ITEM' }, { key: '', reason: 'BAD_ITEM' }, { key: '', reason: 'BAD_ITEM' },
  ]);
  assert.equal(res.ok, false); assert.equal(res.code, 'NOT_IN_SHOWCASE');
  const lines = rows(w.sqlite, 'SELECT product_id, color_id, size, qty, note FROM selection_sheet_lines ORDER BY line_no').map((r) => ({ ...r }));
  assert.deepEqual(lines, [
    { product_id: 'p1', color_id: 'blk', size: 'S', qty: 1, note: '' },   // first colour id and first size
    { product_id: 'p2', color_id: '', size: 'OS', qty: 1, note: '' },     // no colour: empty string
    { product_id: 'p3', color_id: '', size: '', qty: 1, note: '' },       // no colour, no size: both empty
    { product_id: 'p5', color_id: 'red', size: '', qty: 1, note: '' },    // matched by product id, first of two colours
  ]);
  assert.equal(count(w.sqlite, 'selection_sheet_lines', "product_id IN ('p7', 'p6')"), 0, 'no placeholder row for a skipped product');
  assert.equal(one(w.sqlite, 'SELECT shortlist_json FROM client_projects WHERE project_no = ?', w.projectNo).shortlist_json, LEGACY, 'the legacy column is not changed');
  assert.equal(one(w.sqlite, 'SELECT status FROM selection_sheets').status, 'draft');
  // running it again adds nothing
  const again = await legacyShortlistToDraft(w.db, w.projectNo, { clientId: CLIENT_A, actor: A_ADMIN });
  assert.deepEqual(again.added, []);
  assert.equal(count(w.sqlite, 'selection_sheet_lines'), 4);
  assert.equal(count(w.sqlite, 'selection_sheets'), 1);
  // the lines are real lines: they confirm
  const sheet = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  assert.equal((await confirmSheet(w.db, confirmArgs(w, sheet))).sheet.lineCount, 4);
});
test('legacy adapter with the one-list Showcase: a product Cyndi removed is skipped (NOT_IN_SHOWCASE), an unpublished Showcase blocks it (NO_PUBLISHED_SHOWCASE)', async () => {
  const w = await legacyWorld();
  await removeShowcaseItem(w.db, { projectNo: w.projectNo, actor: CYNDI, productId: 'p2' });
  const res = await legacyShortlistToDraft(w.db, w.projectNo, { clientId: CLIENT_A, actor: A_ADMIN });
  assert.deepEqual(res.added.map((a) => a.key), ['HD-01', 'TB-03', 'p5']);
  assert.ok(res.skipped.some((x) => x.key === 'CP-02' && x.reason === 'NOT_IN_SHOWCASE'), 'the removed product is skipped like any product outside the list');
  assert.equal(count(w.sqlite, 'selection_sheet_lines', "product_id = 'p2'"), 0);
  // Cyndi offers it again: the adapter picks it up on the next run (nothing else is added twice)
  await addShowcaseItem(w.db, { projectNo: w.projectNo, actor: CYNDI, productId: 'p2' });
  const second = await legacyShortlistToDraft(w.db, w.projectNo, { clientId: CLIENT_A, actor: A_ADMIN });
  assert.deepEqual(second.added.map((a) => a.key), ['CP-02']);
  // unpublished: nothing is written, no new draft
  const w2 = await legacyWorld();
  await unpublishShowcase(w2.db, { projectNo: w2.projectNo, actor: CYNDI });
  await rejects(legacyShortlistToDraft(w2.db, w2.projectNo, { clientId: CLIENT_A, actor: A_ADMIN }), 'NO_PUBLISHED_SHOWCASE');
  assert.equal(count(w2.sqlite, 'selection_sheets'), 0);
});
test('legacy adapter: a product already on the draft with another colour or size counts as a duplicate; nothing is written for an all-skipped list', async () => {
  const w = await legacyWorld();
  await ensureDraftSheet(w.db, argsA(w.projectNo));
  await addLine(w.db, argsA(w.projectNo, { productId: 'p1', colorId: 'blk', size: 'M', qty: 40 }));
  const res = await legacyShortlistToDraft(w.db, w.projectNo, { clientId: CLIENT_A, actor: A_ADMIN });
  assert.ok(!res.added.some((a) => a.key === 'HD-01'));
  assert.equal(count(w.sqlite, 'selection_sheet_lines', "product_id = 'p1'"), 1);
  assert.equal(one(w.sqlite, "SELECT qty FROM selection_sheet_lines WHERE product_id = 'p1'").qty, 40, 'the client\'s own line is not touched');
  const w2 = await ready({ items: ['p1'] });
  w2.sqlite.prepare('UPDATE client_projects SET shortlist_json = ? WHERE project_no = ?').run('[["Mug","MG-07",8,""]]', w2.projectNo);
  const only = await legacyShortlistToDraft(w2.db, w2.projectNo, { clientId: CLIENT_A, actor: A_ADMIN });
  assert.equal(only.code, 'NOT_IN_SHOWCASE'); assert.deepEqual(only.added, []);
  assert.equal(count(w2.sqlite, 'selection_sheet_lines'), 0);
  // an empty legacy list creates no draft; the admin form (no clientId, system actor by default) works for a project with a client
  const w3 = await ready();
  const none = await legacyShortlistToDraft(w3.db, w3.projectNo);
  assert.deepEqual({ ok: none.ok, draft: none.draft, added: none.added }, { ok: true, draft: false, added: [] });
  assert.equal(count(w3.sqlite, 'selection_sheets'), 0);
  w3.sqlite.prepare('UPDATE client_projects SET shortlist_json = ? WHERE project_no = ?').run('[["Cap","CP-02",14,""]]', w3.projectNo);
  assert.equal((await legacyShortlistToDraft(w3.db, w3.projectNo)).added.length, 1);
  assert.equal(one(w3.sqlite, 'SELECT created_by FROM selection_sheets').created_by, 'legacy');
});
test('legacy adapter: a project without a published Showcase throws NO_PUBLISHED_SHOWCASE and creates no draft; after confirm ALREADY_CONFIRMED', async () => {
  const w = selWorld();
  insertProject(w.sqlite, { project_no: 'PRJ-26-960', stage: 2, shortlist_json: '[["Cap","CP-02",14,""]]' });
  w.sqlite.prepare("UPDATE client_projects SET phase = 'SHOWCASE'").run(); // what 0021 C does to a rolled-back project
  await rejects(legacyShortlistToDraft(w.db, 'PRJ-26-960', { clientId: CLIENT_A, actor: A_ADMIN }), 'NO_PUBLISHED_SHOWCASE');
  assert.equal(count(w.sqlite, 'selection_sheets'), 0);
  await rejects(legacyShortlistToDraft(w.db, 'PRJ-26-960', { clientId: CLIENT_B }), 'NOT_FOUND');
  insertProject(w.sqlite, { project_no: 'PRJ-26-961', client_id: null, shortlist_json: '[["Cap","CP-02",14,""]]' });
  await rejects(legacyShortlistToDraft(w.db, 'PRJ-26-961'), 'PROJECT_NO_CLIENT');
  const r = await ready();
  r.sqlite.prepare('UPDATE client_projects SET shortlist_json = ? WHERE project_no = ?').run('[["Cap","CP-02",14,""]]', r.projectNo);
  await legacyShortlistToDraft(r.db, r.projectNo);
  await confirmSheet(r.db, confirmArgs(r, (await getProjectSelection(r.db, { clientId: CLIENT_A, projectNo: r.projectNo })).sheet));
  await rejects(legacyShortlistToDraft(r.db, r.projectNo), 'ALREADY_CONFIRMED');
});
test('legacyAddToDraft (old addShortlist): defaults, duplicate is a no-op, NOT_IN_SHOWCASE writes nothing and creates no draft', async () => {
  const w = await ready();
  const miss = await rejects(legacyAddToDraft(w.db, argsA(w.projectNo, { productId: 'p7' })), 'NOT_IN_SHOWCASE');
  assert.ok(miss);
  assert.equal(count(w.sqlite, 'selection_sheets'), 0, 'a refused add leaves no empty draft behind');
  const a = await legacyAddToDraft(w.db, argsA(w.projectNo, { productId: 'p1' }));
  assert.equal(a.added, true); assert.deepEqual({ c: a.line.colorId, s: a.line.size, q: a.line.qty }, { c: 'blk', s: 'S', q: 1 });
  assert.deepEqual(await legacyAddToDraft(w.db, argsA(w.projectNo, { productId: 'p1' })).then((r) => ({ added: r.added, reason: r.reason })), { added: false, reason: 'DUPLICATE' });
  assert.equal((await legacyAddToDraft(w.db, argsA(w.projectNo, { productId: 'p3' }))).line.colorId, '');
  await rejects(legacyAddToDraft(w.db, argsA(w.projectNo, { productId: 'p6' })), 'INVALID_COLOUR');
  await rejects(legacyAddToDraft(w.db, argsA(w.projectNo, { productId: '' })), 'INVALID_INPUT');
  assert.equal(count(w.sqlite, 'selection_sheet_lines'), 2);
  const none = selWorld();
  insertProject(none.sqlite, { project_no: 'PRJ-26-970' });
  await rejects(legacyAddToDraft(none.db, argsA('PRJ-26-970', { productId: 'p1' })), 'NO_PUBLISHED_SHOWCASE');
});
test('syncLegacyStage: the single phase -> stage mapping of the transitional table; the phase paths keep it in step', async () => {
  const expected = { BRIEF: 1, SHOWCASE: 1, SELECTION_CONFIRMED: 2, MOCKUP_APPROVED: 3, ORDER_CONFIRMED: 3, COMPLETED: 3, CANCELLED: null };
  assert.deepEqual(Object.fromEntries(PROJECT_PHASES.map((p) => [p, legacyStageForPhase(p)])), expected);
  assert.equal(legacyStageForPhase('nope'), null);
  assert.equal(Object.keys(LEGACY_STAGE_BY_PHASE).length, 6);
  const { sqlite, db } = selWorld();
  insertProject(sqlite, { project_no: 'PRJ-26-980', stage: 3 });
  for (const phase of PROJECT_PHASES) {
    sqlite.prepare('UPDATE client_projects SET phase = ?, stage = 9 WHERE project_no = ?').run(phase, 'PRJ-26-980');
    const res = await syncLegacyStage(db, 'PRJ-26-980');
    assert.equal(res.phase, phase);
    assert.equal(one(sqlite, 'SELECT stage FROM client_projects WHERE project_no = ?', 'PRJ-26-980').stage, expected[phase] ?? 9, `${phase}: CANCELLED leaves the old stage alone`);
  }
  await rejects(syncLegacyStage(db, 'PRJ-26-999'), 'NOT_FOUND');
  await rejects(syncLegacyStage(db, 'x'), 'INVALID_INPUT');
  // the domain paths write the same numbers
  const w = await ready();
  assert.equal(phaseOf(w.sqlite, w.projectNo).stage, 1);
  await confirmSheet(w.db, confirmArgs(w, await withDraft(w)));
  assert.equal(phaseOf(w.sqlite, w.projectNo).stage, legacyStageForPhase('SELECTION_CONFIRMED'));
  await reopenSheet(w.db, argsA(w.projectNo));
  assert.equal(phaseOf(w.sqlite, w.projectNo).stage, legacyStageForPhase('SHOWCASE'));
});

// =====================================================================================================
// A database that still has the earlier versioned-Showcase shape (local scratch copies only)
// =====================================================================================================
const OLD_SHAPE_SQL = `
  CREATE TABLE project_showcases (id INTEGER PRIMARY KEY AUTOINCREMENT, project_no TEXT NOT NULL REFERENCES client_projects(project_no),
    client_id INTEGER NOT NULL REFERENCES clients(id), version INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','superseded')), note TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_at TEXT NOT NULL,
    published_at TEXT, UNIQUE (project_no, version));
  CREATE UNIQUE INDEX ux_project_showcases_published ON project_showcases(project_no) WHERE status = 'published';
  CREATE TABLE project_showcase_items (showcase_id INTEGER NOT NULL REFERENCES project_showcases(id), product_id TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', reused_from_quote_no TEXT, PRIMARY KEY (showcase_id, product_id));
  CREATE TABLE selection_sheets (id INTEGER PRIMARY KEY AUTOINCREMENT, project_no TEXT NOT NULL, client_id INTEGER NOT NULL, version INTEGER NOT NULL,
    showcase_id INTEGER NOT NULL REFERENCES project_showcases(id), status TEXT NOT NULL DEFAULT 'draft', content_hash TEXT, confirmed_by INTEGER,
    confirmed_at TEXT, confirmed_ip_hash TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (project_no, version));
  CREATE TABLE selection_sheet_lines (sheet_id INTEGER NOT NULL REFERENCES selection_sheets(id), line_no INTEGER NOT NULL, product_id TEXT NOT NULL,
    color_id TEXT NOT NULL DEFAULT '', size TEXT NOT NULL DEFAULT '', qty INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', PRIMARY KEY (sheet_id, line_no));
  CREATE UNIQUE INDEX ux_selection_lines_variant ON selection_sheet_lines(sheet_id, product_id, color_id, size); -- the old A created it under the same name
  INSERT INTO project_showcases (project_no, client_id, version, status, created_by, created_at, published_at) VALUES ('PRJ-26-777', 7, 1, 'superseded', 'x', 'y', 'z');`;
test('an older local database with the versioned Showcase and versioned sheets: the helper refuses with SCHEMA_OUTDATED, the reset SQL fixes it, A and D then work', async () => {
  const sqlite = selSqlite({ A: false, B: true, C: false, D: false });
  insertProject(sqlite, { project_no: 'PRJ-26-777' });
  sqlite.exec(OLD_SHAPE_SQL);
  // the run-time helper does not alter or drop anything: it names the problem
  const err = await ensureSelectionSchema(d1(sqlite)).then(() => null, (e) => e);
  assert.equal(err?.code, 'SCHEMA_OUTDATED');
  assert.deepEqual(err.columns.sort(), ['project_showcase_items.reused_from_quote_no', 'project_showcase_items.showcase_id', 'project_showcases.id', 'project_showcases.version', 'selection_sheets.showcase_id',
    'selection_sheets.id', 'selection_sheets.version', 'selection_sheet_lines.sheet_id'].sort());
  assert.match(err.message, /reset-local-showcase-tables\.sql/);
  await rejects(listShortlist(d1(sqlite), { clientId: CLIENT_A }), 'SCHEMA_OUTDATED', (e) => { assert.equal(e.status, 503); assert.ok(e.details.columns.length >= 8); });
  await rejects(setShowcaseItems(d1(sqlite), { projectNo: 'PRJ-26-777', actor: CYNDI, items: [] }), 'SCHEMA_OUTDATED');
  assert.equal(count(sqlite, 'project_showcases'), 1, 'nothing was dropped or deleted by the helper');
  // pasting A on the old shape changes nothing and the verification query says so
  applyWhole(sqlite, MIGRATIONS_0021.A);
  const bad = verificationRows(sqlite, MIGRATIONS_0021.A).filter((r) => r.found !== r.expected).map((r) => r.check_name);
  assert.ok(bad.some((n) => /leftover old-shape/.test(n)), JSON.stringify(bad));
  assert.ok(bad.some((n) => /new shape/.test(n)));
  // the reset SQL (local only), then A and D
  const reset = readFileSync(new URL('../scripts/reset-local-showcase-tables.sql', import.meta.url), 'utf8');
  assert.match(reset, /LOCAL DATABASES ONLY/);
  assert.doesNotMatch(reset.split('\n').filter((l) => !l.startsWith('--')).join('\n'), /client_projects|orders|audit_log|customers|inventory/, 'the reset touches only the document tables');
  sqlite.exec(reset);
  assert.equal(count(sqlite, 'sqlite_master', "name IN ('project_showcases', 'project_showcase_items', 'selection_sheets', 'selection_sheet_lines', 'mockups', 'mockup_versions', 'mockup_files', 'mockup_comments')"), 0);
  assert.equal(count(sqlite, 'sqlite_master', "type = 'trigger' AND name LIKE 'trg_selection%'"), 0, 'the triggers went with their tables');
  assert.equal(count(sqlite, 'sqlite_master', "name = 'project_assets'"), 1, 'project_assets is not touched');
  applyWhole(sqlite, MIGRATIONS_0021.A);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0021.A)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0021.A)));
  applyWhole(sqlite, MIGRATIONS_0021.C);
  applyWhole(sqlite, MIGRATIONS_0021.D);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0021.D)));
  // the reset can be run twice, and the whole flow works afterwards
  sqlite.exec(reset); applyWhole(sqlite, MIGRATIONS_0021.A); applyWhole(sqlite, MIGRATIONS_0021.D);
  const db = d1(sqlite);
  const p = await createProject(db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', fields: { title: 'After reset' } });
  await setShowcaseItems(db, { projectNo: p.projectNo, actor: CYNDI, items: [{ productId: 'p3' }] });
  await publishShowcase(db, { projectNo: p.projectNo, actor: CYNDI });
  await ensureDraftSheet(db, argsA(p.projectNo));
  await addLine(db, argsA(p.projectNo, { productId: 'p3', qty: 4 }));
  const sheet = (await getProjectSelection(db, { clientId: CLIENT_A, projectNo: p.projectNo })).sheet;
  assert.equal((await confirmSheet(db, confirmArgs({ projectNo: p.projectNo }, sheet))).sheet.status, 'confirmed');
});

test('a local database that has the one-list Showcase but the versioned selection sheets (2026-11-26 shape): SCHEMA_OUTDATED, the reset SQL fixes it', async () => {
  const sqlite = selSqlite({ D: false });                                  // the new A: one-sheet-per-project tables
  insertProject(sqlite, { project_no: 'PRJ-26-778' });
  // put the previous (D26) selection tables in place of the new ones: several rows per project, version, 'superseded', sheet_id lines
  sqlite.exec(`DROP TABLE selection_sheet_lines; DROP TABLE selection_sheets;
    CREATE TABLE selection_sheets (id INTEGER PRIMARY KEY AUTOINCREMENT, project_no TEXT NOT NULL, client_id INTEGER NOT NULL, version INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed','superseded')), content_hash TEXT, confirmed_by INTEGER, confirmed_at TEXT,
      confirmed_ip_hash TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (project_no, version));
    CREATE TABLE selection_sheet_lines (sheet_id INTEGER NOT NULL REFERENCES selection_sheets(id), line_no INTEGER NOT NULL, product_id TEXT NOT NULL,
      color_id TEXT NOT NULL DEFAULT '', size TEXT NOT NULL DEFAULT '', qty INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', PRIMARY KEY (sheet_id, line_no));
    INSERT INTO selection_sheets (project_no, client_id, version, status, created_by, created_at) VALUES ('PRJ-26-778', 7, 1, 'superseded', 'x', 'y');`);
  const err = await ensureSelectionSchema(d1(sqlite)).then(() => null, (e) => e);
  assert.equal(err?.code, 'SCHEMA_OUTDATED');
  assert.deepEqual(err.columns.sort(), ['selection_sheet_lines.sheet_id', 'selection_sheets.id', 'selection_sheets.version']);
  await rejects(confirmSheet(d1(sqlite), { clientId: CLIENT_A, projectNo: 'PRJ-26-778', actor: A_ADMIN, expectedRevision: 1, expectedHash: 'a'.repeat(64) }), 'SCHEMA_OUTDATED');
  assert.equal(count(sqlite, 'selection_sheets'), 1, 'the helper dropped and deleted nothing');
  const reset = readFileSync(new URL('../scripts/reset-local-showcase-tables.sql', import.meta.url), 'utf8');
  sqlite.exec(reset);
  applyWhole(sqlite, MIGRATIONS_0021.A);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0021.A)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0021.A)));
  applyWhole(sqlite, MIGRATIONS_0021.D);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0021.D)));
  const db = d1(sqlite);
  const p = await createProject(db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', fields: { title: 'After the second reset' } });
  await setShowcaseItems(db, { projectNo: p.projectNo, actor: CYNDI, items: [{ productId: 'p3' }] });
  await publishShowcase(db, { projectNo: p.projectNo, actor: CYNDI });
  await ensureDraftSheet(db, argsA(p.projectNo));
  await addLine(db, argsA(p.projectNo, { productId: 'p3', qty: 4 }));
  const sheet = (await getProjectSelection(db, { clientId: CLIENT_A, projectNo: p.projectNo })).sheet;
  assert.equal((await confirmSheet(db, confirmArgs({ projectNo: p.projectNo }, sheet))).sheet.revision, 2);
});

// =====================================================================================================
// Audit content and error code coverage
// =====================================================================================================
test('audit rows hold ids, revisions, hashes, counts and states only: no names, no e-mail addresses, no free text', async () => {
  const w = await ready();
  const sheet = await withDraft(w);
  await confirmSheet(w.db, confirmArgs(w, sheet, { ipHash: 'a'.repeat(64) }));
  await reopenSheet(w.db, argsA(w.projectNo));
  await removeShowcaseItem(w.db, { projectNo: w.projectNo, actor: CYNDI, productId: 'p6', now: '2026-06-01T00:00:00.000Z' });
  await addShowcaseItem(w.db, { projectNo: w.projectNo, actor: CYNDI, productId: 'p6', note: 'Free text note of Cyndi' });
  await unpublishShowcase(w.db, { projectNo: w.projectNo, actor: CYNDI });
  const all = rows(w.sqlite, 'SELECT * FROM audit_log');
  assert.ok(all.length >= 12);
  const text = JSON.stringify(all);
  for (const needle of ['@', 'Admin A', 'admin-a', 'Autumn kit', 'for the team', 'Hoodie', 'cyndi-test@', 'Free text note']) assert.equal(text.includes(needle), false, `audit holds "${needle}"`);
  for (const r of all) {
    for (const col of ['before_json', 'after_json']) if (r[col]) assert.match(r[col], /^\{("[A-Za-z]+":("[A-Za-z0-9_-]+"|\d+|null|true|false),?)+\}$/, `${r.action} ${col}`);
    assert.equal(r.note, null);
    assert.ok(['client_user', 'cyndi_admin'].includes(r.actor_kind));
    assert.equal(r.client_id, CLIENT_A);
  }
  assert.deepEqual([...new Set(all.map((r) => r.action))].sort(), [
    'mockups.sync', 'project.create', 'project.phase', 'selection.confirm', 'selection.create', 'selection.reopen', 'showcase.item_add', 'showcase.item_remove',
    'showcase.items_set', 'showcase.publish', 'showcase.unpublish',
  ]);
  sqlThrows(w.sqlite, "UPDATE audit_log SET action = 'x'", /./); // the S1 trigger keeps the log append-only
});
test('every error code of the library was reached by a test above', () => {
  const missing = SELECTION_ERROR_CODES.filter((c) => !seen.has(c));
  assert.deepEqual(missing, [], `codes without a test: ${missing.join(', ')}`);
  assert.equal(new Set(SELECTION_ERROR_CODES).size, SELECTION_ERROR_CODES.length);
  for (const e of [new SelectionError('NOT_FOUND'), new SelectionError('STALE_VERSION'), new SelectionError('SCHEMA_MISSING')]) assert.ok([404, 409, 503].includes(e.status));
  assert.equal(new SelectionError('NOT_FOUND').status, 404);
  assert.equal(new SelectionError('X', 'm', { status: 418 }).status, 418);
});
