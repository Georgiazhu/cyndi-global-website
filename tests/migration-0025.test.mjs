// Migration 0025 (product-level Shortlist): A (archive), the copy file (B), C (swap). Fresh chain, replay, a production-like
// confirmed Shortlist with colour / size / quantity lines and mockups, and the run-time schema of the code.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/migration-0025.test.mjs   Every name and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOneByOne, applyWhole, readMigration, snapshot, verificationRows } from './helpers/apply-migration.mjs';
import { CLIENT_A, MIGRATIONS_0021, MIGRATIONS_0025, MIGRATIONS_0027, T0, count, d1, insertProject, one, rows, selSqlite } from './helpers/selection-fixture.mjs';
import { SEL_TABLES_DDL, ensureSelectionSchema } from '../functions/_lib/selection-schema.js';
import {
  addLine, computeContentHash, computeLegacyContentHash, confirmSheet, getProjectSelection, listShortlist, reopenSheet,
} from '../functions/_lib/selection.js';
import { gate2ConditionSql } from '../functions/_lib/mockup-sql.js';
import { assertGate2, listMockups } from '../functions/_lib/mockups.js';
import { asAdminA } from './helpers/mockup-fixture.mjs';
const allOk = (r) => r.length > 0 && r.every((x) => x.found === x.expected);
const ADMIN_A = { kind: 'client_user', id: '6' };
const PRJ = 'PRJ-26-008';
// The variant rows of a confirmed production Shortlist: 3 products with 2-4 colour x size lines each, notes on some.
const OLD_LINES = [
  [1, 'p1', 'blk', 'S', 20, ''], [2, 'p1', 'blk', 'M', 30, 'names on the back'], [3, 'p1', 'blk', 'S', 0, ''],
  [4, 'p5', 'red', '', 12, ''], [5, 'p5', 'blu', '', 8, 'logo left'], [6, 'p3', '', '', 40, ''], [7, 'p3', '', '', 0, ''],
].filter((l) => l[4] > 0);
/** The database of production before 0025: 0021 A-D, 0021c, 0022 A-D, a confirmed sheet with variant lines, 3 mockups, an order. */
async function prodBefore0025() {
  const sqlite = selSqlite({ E: true, F: true, G: true, P: false });
  insertProject(sqlite, { project_no: PRJ, title: 'Team kit' });
  insertProject(sqlite, { project_no: 'PRJ-26-009', title: 'Draft kit' });
  sqlite.exec(`UPDATE client_projects SET phase = 'SELECTION_CONFIRMED' WHERE project_no = '${PRJ}';
    UPDATE client_projects SET phase = 'SHOWCASE' WHERE project_no = 'PRJ-26-009'`);
  const lineRows = OLD_LINES.map(([n, p, c, s, q, note]) => ({ line_no: n, product_id: p, color_id: c, size: s, qty: q, note }));
  const hash = await computeLegacyContentHash(lineRows);
  sqlite.prepare(`INSERT INTO selection_sheets (project_no, client_id, status, revision, content_hash, confirmed_by, confirmed_at, created_by, created_at, updated_at)
    VALUES (?, 7, 'draft', 1, NULL, NULL, NULL, 'x', ?, ?)`).run(PRJ, T0, T0);
  const ins = sqlite.prepare('INSERT INTO selection_sheet_lines (project_no, line_no, product_id, color_id, size, qty, note) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const l of lineRows) ins.run(PRJ, l.line_no, l.product_id, l.color_id, l.size, l.qty, l.note);
  sqlite.prepare("UPDATE selection_sheets SET status = 'confirmed', revision = 2, content_hash = ?, confirmed_by = 6, confirmed_at = ? WHERE project_no = ?").run(hash, T0, PRJ);
  // a draft of another project with two lines of one product
  sqlite.prepare("INSERT INTO selection_sheets (project_no, client_id, status, revision, created_by, created_at, updated_at) VALUES ('PRJ-26-009', 7, 'draft', 1, 'x', ?, ?)").run(T0, T0);
  ins.run('PRJ-26-009', 1, 'p1', 'blk', 'S', 5, ''); ins.run('PRJ-26-009', 2, 'p1', 'blk', 'M', 5, 'second note'); ins.run('PRJ-26-009', 3, 'p2', '', 'OS', 1, '');
  // three mockups bound to the confirmed sheet: approved / submitted / todo; lines_hash = the sel1 hash of the product's variant rows
  const mk = sqlite.prepare(`INSERT INTO mockups (project_no, client_id, product_id, status, round, selection_revision, selection_hash, lines_hash, content_hash, submitted_at,
    decided_by, decided_at, created_by, created_at, updated_at) VALUES (?, 7, ?, ?, ?, 2, ?, ?, ?, ?, ?, ?, 'system', ?, ?)`);
  const lh = async (pid) => computeLegacyContentHash(lineRows.filter((l) => l.product_id === pid));
  // inserted as todo (the 0021c state machine allows only todo on insert), then moved along its legal edges
  for (const pid of ['p1', 'p3', 'p5']) mk.run(PRJ, pid, 'todo', 0, hash, null, null, null, null, null, T0, T0);
  sqlite.prepare("UPDATE mockups SET status = 'submitted', round = 1, content_hash = ?, lines_hash = ?, submitted_at = ? WHERE product_id = 'p1'").run('c'.repeat(64), await lh('p1'), T0);
  sqlite.prepare("UPDATE mockups SET status = 'approved', decided_by = 6, decided_at = ? WHERE product_id = 'p1'").run(T0);
  sqlite.prepare("UPDATE mockups SET status = 'submitted', round = 1, content_hash = ?, lines_hash = ?, submitted_at = ? WHERE product_id = 'p3'").run('d'.repeat(64), await lh('p3'), T0);
  // production pastes 0027 A and B before the deploy as well (the Gate 2 SQL of the new code reads the picks)
  applyWhole(sqlite, MIGRATIONS_0027.A); applyOneByOne(sqlite, MIGRATIONS_0027.B);
  sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, project_no, client_id)
    VALUES ('ORD-26-007-01', 6, 'N', 'n@example.com', '[{"name":"Hoodie","quantity":10,"unitPrice":38,"lineTotal":380}]', 10, 380, 'shipped', 't', 't', 'PRJ-26-007', 7)`).run();
  return { sqlite, hash };
}
function apply25(sqlite) {
  applyWhole(sqlite, MIGRATIONS_0025.A);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0025.A)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0025.A)));
  applyWhole(sqlite, MIGRATIONS_0025.B);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0025.B)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0025.B)));
  applyWhole(sqlite, MIGRATIONS_0025.C);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0025.C)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0025.C)));
}

test('0025 on a fresh chain (0019 .. 0022 b): A, copy, C succeed and every verification row matches; A and the copy are re-runnable before C', () => {
  const sqlite = selSqlite({ E: true, F: true, G: true, P: false });
  applyWhole(sqlite, MIGRATIONS_0025.A);
  const afterA = snapshot(sqlite);
  applyWhole(sqlite, MIGRATIONS_0025.A);
  assert.equal(snapshot(sqlite), afterA, 'A replay changes nothing');
  applyWhole(sqlite, MIGRATIONS_0025.B);
  applyWhole(sqlite, MIGRATIONS_0025.B);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0025.B)));
  applyWhole(sqlite, MIGRATIONS_0025.C);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0025.C)), JSON.stringify(verificationRows(sqlite, MIGRATIONS_0025.C)));
  assert.deepEqual(rows(sqlite, "SELECT name FROM pragma_table_info('selection_sheet_lines') ORDER BY cid").map((r) => r.name), ['project_no', 'line_no', 'product_id', 'note']);
});

test('0025 C is guarded: a second paste, a copy after C and a C without a fresh copy change nothing', async () => {
  const { sqlite } = await prodBefore0025();
  applyWhole(sqlite, MIGRATIONS_0025.A);
  applyWhole(sqlite, MIGRATIONS_0025.B);
  // a draft is edited after the copy ran: C refuses (the copy is out of date) and nothing is dropped
  sqlite.prepare("UPDATE selection_sheet_lines SET note = 'late' WHERE project_no = 'PRJ-26-009' AND line_no = 1").run();
  const stale = snapshot(sqlite);
  assert.throws(() => applyWhole(sqlite, MIGRATIONS_0025.C), /batch_guard/);
  assert.equal(snapshot(sqlite), stale, 'the refused C changed nothing');
  // without the copy table at all
  const fresh = (await prodBefore0025()).sqlite;
  applyWhole(fresh, MIGRATIONS_0025.A);
  const before = snapshot(fresh);
  assert.throws(() => applyWhole(fresh, MIGRATIONS_0025.C), /no such table/);
  assert.equal(snapshot(fresh), before);
  // the copy again, then C
  applyWhole(sqlite, MIGRATIONS_0025.B);
  applyWhole(sqlite, MIGRATIONS_0025.C);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0025.C)));
  const done = snapshot(sqlite);
  assert.throws(() => applyWhole(sqlite, MIGRATIONS_0025.C), /no such (column|table)/);
  assert.throws(() => applyWhole(sqlite, MIGRATIONS_0025.B), /no such column/);
  assert.equal(snapshot(sqlite), done, 'C twice or the copy after C: no change');
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0025.C)));
});

test('0025 on a production-like Shortlist: one line per product, same revision and hash, mockups bound, Gate 2 SQL unchanged, archive complete, orders untouched', async () => {
  const { sqlite, hash } = await prodBefore0025();
  // approve the last two by hand so Gate 2 is true before the migration
  sqlite.prepare("UPDATE mockups SET status = 'approved', decided_by = 6, decided_at = ? WHERE product_id = 'p3'").run(T0);
  sqlite.prepare("UPDATE mockups SET status = 'submitted', round = 1, content_hash = ?, submitted_at = ? WHERE product_id = 'p5'").run('e'.repeat(64), T0);
  sqlite.prepare("UPDATE mockups SET status = 'approved', decided_by = 6, decided_at = ? WHERE product_id = 'p5'").run(T0);
  const gate2 = () => one(sqlite, `SELECT ${gate2ConditionSql('?1', '?2', '?3')} AS ok`, PRJ, 2, hash).ok;
  assert.equal(gate2(), 1);
  const ordersBefore = JSON.stringify(rows(sqlite, 'SELECT * FROM orders'));
  const mockupsBefore = JSON.stringify(rows(sqlite, 'SELECT * FROM mockups ORDER BY id'));
  const sheetsBefore = JSON.stringify(rows(sqlite, 'SELECT * FROM selection_sheets ORDER BY project_no'));
  const piecesBefore = one(sqlite, 'SELECT SUM(qty) AS n FROM selection_sheet_lines').n;
  apply25(sqlite);
  assert.deepEqual(rows(sqlite, 'SELECT project_no, line_no, product_id, note FROM selection_sheet_lines ORDER BY project_no, line_no').map((r) => ({ ...r })), [
    { project_no: PRJ, line_no: 1, product_id: 'p1', note: 'names on the back' },
    { project_no: PRJ, line_no: 4, product_id: 'p5', note: 'logo left' },
    { project_no: PRJ, line_no: 6, product_id: 'p3', note: '' },
    { project_no: 'PRJ-26-009', line_no: 1, product_id: 'p1', note: 'second note' },
    { project_no: 'PRJ-26-009', line_no: 3, product_id: 'p2', note: '' },
  ], 'smallest line number, first non-empty note');
  assert.equal(JSON.stringify(rows(sqlite, 'SELECT * FROM selection_sheets ORDER BY project_no')), sheetsBefore, 'revision and content hash untouched');
  assert.equal(JSON.stringify(rows(sqlite, 'SELECT * FROM mockups ORDER BY id')), mockupsBefore, 'no mockup row is written');
  assert.equal(JSON.stringify(rows(sqlite, 'SELECT * FROM orders')), ordersBefore, 'orders are byte-identical');
  assert.equal(gate2(), 1, 'Gate 2 still holds');
  assert.equal(count(sqlite, 'selection_line_archive'), OLD_LINES.length + 3);
  assert.equal(one(sqlite, 'SELECT SUM(qty) AS n FROM selection_line_archive').n, piecesBefore);
  // the archive is read only, the confirmed sheet still frozen, Gate 1 still guards mockups
  assert.throws(() => sqlite.prepare('DELETE FROM selection_line_archive').run(), /ARCHIVE_READ_ONLY/);
  assert.throws(() => sqlite.prepare('UPDATE selection_line_archive SET qty = 1').run(), /ARCHIVE_READ_ONLY/);
  assert.throws(() => sqlite.prepare("INSERT INTO selection_sheet_lines VALUES (?, 9, 'p2', '')").run(PRJ), /DOCUMENT_IMMUTABLE/);
  assert.throws(() => sqlite.prepare("INSERT INTO mockups (project_no, client_id, product_id, status, round, selection_revision, selection_hash, created_by, created_at, updated_at) VALUES (?, 7, 'p2', 'todo', 0, 2, ?, 'x', 'y', 'z')").run(PRJ, hash), /GATE1_NOT_CONFIRMED/);
  assert.equal(count(sqlite, 'sqlite_master', "type = 'trigger' AND name = 'trg_gate1_mockup'"), 1);
  // the code reads the migrated data: products only, an "earlier quantities" note for Cyndi, mockups still bound and not flagged as changed
  const db = d1(sqlite);
  const g = await getProjectSelection(db, { clientId: CLIENT_A, projectNo: PRJ });
  assert.deepEqual(g.sheet.lines.map((l) => [l.productId, l.note]), [['p1', 'names on the back'], ['p5', 'logo left'], ['p3', '']]);
  assert.equal(g.sheet.contentHash, hash); assert.equal(g.sheet.revision, 2);
  assert.equal(g.sheet.earlierQuantities, undefined, 'the client never sees the archive');
  const admin = (await listShortlist(db, { clientId: CLIENT_A, projectNo: PRJ, includeArchive: true })).groups[0].sheet;
  assert.equal(admin.earlierQuantities.length, OLD_LINES.length);
  assert.deepEqual(admin.earlierQuantities[1], { productId: 'p1', colorId: 'blk', size: 'M', qty: 30, note: 'names on the back' });
  assert.equal((await assertGate2(db, PRJ)).ok, true);
  const cards = (await listMockups(db, asAdminA())).groups.find((x) => x.project.projectNo === PRJ).mockups;
  assert.deepEqual(cards.map((m) => [m.productId, m.linesChanged]).sort(), [['p1', false], ['p3', false], ['p5', false]], 'a pre-migration mockup is not flagged as changed');
  // the draft is still editable; reopen + add + confirm on the migrated sheet gives a sel2 hash and moves the mockups
  sqlite.prepare("UPDATE client_projects SET phase = 'MOCKUP_APPROVED' WHERE project_no = ?").run(PRJ);
  await reopenSheet(db, { clientId: CLIENT_A, projectNo: PRJ, actor: ADMIN_A });
  sqlite.prepare("INSERT INTO project_showcases (project_no, client_id, status, published_at, updated_at, updated_by) VALUES (?, 7, 'published', 't', 't', 'x')").run(PRJ);
  for (const p of ['p1', 'p2', 'p3', 'p5']) sqlite.prepare("INSERT INTO project_showcase_items (project_no, client_id, product_id, created_at) VALUES (?, 7, ?, 't')").run(PRJ, p);
  await addLine(db, { clientId: CLIENT_A, projectNo: PRJ, actor: ADMIN_A, productId: 'p2' });
  const draft = (await getProjectSelection(db, { clientId: CLIENT_A, projectNo: PRJ })).sheet;
  assert.equal(draft.contentHash, await computeContentHash(rows(sqlite, 'SELECT product_id, note FROM selection_sheet_lines WHERE project_no = ?', PRJ)));
  const done = await confirmSheet(db, { clientId: CLIENT_A, projectNo: PRJ, actor: ADMIN_A, expectedRevision: draft.revision, expectedHash: draft.contentHash });
  assert.equal(done.sheet.revision, 4);
  assert.deepEqual(done.mockups, { created: 1, revived: 0, voided: 0, kept: 3 });
  assert.equal(count(sqlite, 'mockups', 'project_no = ? AND selection_revision = 4 AND selection_hash = ?', PRJ, draft.contentHash), 4);
});

test('0025: the run-time schema creates the product-level line table and the archive directly; the constants match the files', async () => {
  const viaCode = selSqlite({ A: false, B: false, C: false, D: false });
  await ensureSelectionSchema(d1(viaCode));
  const cols = (db, t) => db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS d, pk FROM pragma_table_info('${t}') ORDER BY name`).all();
  const viaFiles = selSqlite({ D: false });
  for (const t of ['selection_sheet_lines', 'selection_line_archive']) assert.deepEqual(cols(viaCode, t), cols(viaFiles, t), t);
  assert.equal(count(viaCode, 'sqlite_master', "type = 'table' AND name = 'selection_sheet_lines_v2'"), 0);
  const squash = (x) => x.replace(/\s+/g, '').replace(/IFNOTEXISTS/g, '');
  const files = squash(readMigration(MIGRATIONS_0025.A) + readMigration(MIGRATIONS_0025.C));
  for (const name of ['selection_sheet_lines', 'selection_line_archive']) {
    const ddl = SEL_TABLES_DDL.find((x) => x.includes(`EXISTS ${name} (`));
    assert.ok(files.includes(squash(ddl)), `${name}: the code DDL is the text of the migration`);
  }
  // a database without lines (no confirmed sheet): every C check matches
  assert.ok(allOk(verificationRows(selSqlite(), MIGRATIONS_0025.C)));
});

test('0025: the files say what they are (header, paste order, no --remote, rollback, at most 5 verification terms)', () => {
  for (const f of Object.values(MIGRATIONS_0025)) {
    const sql = readMigration(f);
    for (const line of sql.split('\n').filter((l) => l.includes('--remote'))) assert.match(line, /Never use/, f);
    const query = sql.slice(sql.indexOf('-- VERIFICATION')).split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    assert.ok((query.match(/\bUNION ALL\b/g) || []).length + 1 <= 5, `${f}: D1 compound limit`);
  }
  assert.match(readMigration(MIGRATIONS_0025.A), /PRE-CHECK/);
  assert.match(readMigration(MIGRATIONS_0025.C), /ROLLBACK/);
  assert.match(readMigration(MIGRATIONS_0025.C), /INSERT INTO selection_sheet_lines \(project_no, line_no, product_id, color_id, size, qty, note\)/);
  assert.match(readMigration(MIGRATIONS_0021.A), /AFTER MIGRATION 0025 C/);
});
