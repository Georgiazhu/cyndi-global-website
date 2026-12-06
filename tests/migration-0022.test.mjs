// Migration 0022 (multi-image designs, images in comments): files A / B / C / D (0022b), the full chain on a fresh database, replays, the backfill of
// an existing single design file, the replaced file trigger, and the run-time schema (ensureMockupSchema) on three database shapes.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/migration-0022.test.mjs   Every name and id is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOneByOne, applyWhole, readMigration, snapshot, verificationRows } from './helpers/apply-migration.mjs';
import { MIGRATIONS_0021, MIGRATIONS_0022, applyNewFlow, d1, insertProject, selSqlite } from './helpers/selection-fixture.mjs';
import { count, mockupIds, mockupWorld, rows } from './helpers/mockup-fixture.mjs';
import { ensureMockupSchema, MOCKUP_COLUMNS, MOCKUP_IMAGES_DDL } from '../functions/_lib/selection-schema.js';

const allOk = (r) => r.length > 0 && r.every((x) => x.found === x.expected);
const cols = (sqlite, table) => sqlite.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS d FROM pragma_table_info('${table}') ORDER BY name`).all().map((r) => ({ ...r }));
const sqlThrows = (sqlite, sql, re, ...binds) => assert.throws(() => sqlite.prepare(sql).run(...binds), re, sql);
const file = (mockupId, n, round, position) => ({ mockupId, key: `mockups/7/PRJ-26-001/${mockupId}/${n}.png`, round, position });
function insertFile(sqlite, f) {
  const hasPosition = sqlite.prepare("SELECT 1 FROM pragma_table_info('mockup_files') WHERE name = 'position'").get();
  sqlite.prepare(`INSERT INTO mockup_files (mockup_id, label, r2_key, content_type, size_bytes, sha256, round, uploaded_by, created_at${hasPosition ? ', position' : ''})
    VALUES (?, '', ?, 'image/png', 10, ?, ?, 'cyndi', '2026-03-01T10:00:00.000Z'${hasPosition ? ', ?' : ''})`)
    .run(...[f.mockupId, f.key, String(f.key.length).padStart(64, 'a'), f.round, ...(hasPosition ? [f.position] : [])]);
}

test('0022: A -> B (one by one) -> C -> D succeed in order after 0019..0021 and every verification row matches', () => {
  const sqlite = selSqlite({ E: true });
  applyWhole(sqlite, MIGRATIONS_0022.A);
  const a = verificationRows(sqlite, MIGRATIONS_0022.A);
  assert.ok(allOk(a), JSON.stringify(a));
  assert.equal(applyOneByOne(sqlite, MIGRATIONS_0022.B).filter((r) => r.error).length, 0);
  const b = verificationRows(sqlite, MIGRATIONS_0022.B);
  assert.ok(allOk(b), JSON.stringify(b));
  applyWhole(sqlite, MIGRATIONS_0022.C);
  const c = verificationRows(sqlite, MIGRATIONS_0022.C);
  assert.ok(allOk(c), JSON.stringify(c)); assert.equal(c.length, 5);
  applyWhole(sqlite, MIGRATIONS_0022.D);
  const d = verificationRows(sqlite, MIGRATIONS_0022.D);
  assert.ok(allOk(d), JSON.stringify(d));
  assert.equal(count(sqlite, 'sqlite_master', "type = 'trigger' AND name LIKE 'trg_mockup%'"), 13, 'ten triggers of 0021c + the three of the comment images');
});
test('0022: replaying A, C and D changes nothing; B only reports duplicate column name', () => {
  const sqlite = selSqlite({ E: true, F: true, G: true, P: false });
  const before = snapshot(sqlite);
  for (let i = 0; i < 2; i += 1) {
    applyWhole(sqlite, MIGRATIONS_0022.A); applyWhole(sqlite, MIGRATIONS_0022.C); applyWhole(sqlite, MIGRATIONS_0022.D);
    assert.ok(snapshot(sqlite) === before, `replay #${i + 1}`);
  }
  for (const r of applyOneByOne(sqlite, MIGRATIONS_0022.B)) assert.match(r.error || '', /duplicate column name/i, r.sql);
  assert.ok(snapshot(sqlite) === before);
});
test('0022: the files say what they are (paste order, no --remote, one ALTER per line, IF NOT EXISTS, rollback block)', () => {
  for (const f of Object.values(MIGRATIONS_0022)) {
    const sql = readMigration(f);
    for (const line of sql.split('\n').filter((l) => l.includes('--remote'))) assert.match(line, /Never use/, f);
    assert.match(sql, /VERIFICATION/, f);
  }
  const a = readMigration(MIGRATIONS_0022.A);
  assert.match(a, /Paste order: A[\s\S]*-> B[\s\S]*-> C[\s\S]*-> deploy[\s\S]*-> D/); assert.match(a, /RE-RUNNABLE/);
  assert.equal((a.match(/CREATE TABLE IF NOT EXISTS/g) || []).length, 1);
  const b = readMigration(MIGRATIONS_0022.B).split('\n').filter((l) => /^ALTER TABLE/.test(l));
  assert.equal(b.length, 2); assert.match(readMigration(MIGRATIONS_0022.B), /NOT RE-RUNNABLE AS A WHOLE FILE/);
  const d = readMigration(MIGRATIONS_0022.D);
  assert.match(d, /RE-RUNNABLE/); assert.equal((d.match(/^--   DROP TRIGGER IF EXISTS/gm) || []).length, 4, 'rollback block');
  const code = d.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.equal((code.match(/CREATE TRIGGER/g) || []).length, 4);
  assert.equal((code.match(/CREATE TRIGGER IF NOT EXISTS/g) || []).length, 3, 'only the replaced trigger is created without IF NOT EXISTS (after its DROP)');
  assert.ok(code.includes('DROP TRIGGER IF EXISTS trg_mockup_files_frozen_upd;'));
});
test('0022 C: the existing single design file of each mockup becomes image 1 of its set; several old files keep their id order; the round in preparation counts apart', () => {
  // the shape before 0022: 0021 A-D + 0021c, files inserted without a position
  const sqlite = selSqlite({ E: true });
  sqlite.exec("DROP TRIGGER trg_mockup_files_frozen_ins; DROP TRIGGER trg_mockups_edges; DROP TRIGGER trg_gate1_mockup;"); // seed rows by hand
  insertProject(sqlite, { project_no: 'PRJ-26-001' });
  const m = (n) => sqlite.prepare(`INSERT INTO mockups (project_no, client_id, product_id, status, round, selection_revision, selection_hash, created_by, created_at, updated_at, note, content_hash, submitted_at)
    VALUES ('PRJ-26-001', 7, ?, 'submitted', 2, 1, 'h', 'system', 'x', 'x', '', 'ch', 'x')`).run(`px${n}`).lastInsertRowid;
  const [m1, m2, m3] = [Number(m(1)), Number(m(2)), Number(m(3))];
  for (const [id, n, round] of [[m1, 1, 1], [m2, 2, 1], [m2, 3, 1], [m2, 4, 2], [m2, 5, null], [m3, 6, null]]) insertFile(sqlite, file(id, n, round, 0));
  applyWhole(sqlite, MIGRATIONS_0022.A); applyOneByOne(sqlite, MIGRATIONS_0022.B);
  assert.equal(count(sqlite, 'mockup_files', 'position = 0'), 6, 'B adds the column with the default 0');
  assert.equal(allOk(verificationRows(sqlite, MIGRATIONS_0022.C)), false, 'before the backfill the check reports the files');
  applyWhole(sqlite, MIGRATIONS_0022.C);
  assert.deepEqual(rows(sqlite, 'SELECT mockup_id, round, position FROM mockup_files ORDER BY id').map((r) => [r.mockup_id === m1 ? 'm1' : r.mockup_id === m2 ? 'm2' : 'm3', r.round, r.position]),
    [['m1', 1, 1], ['m2', 1, 1], ['m2', 1, 2], ['m2', 2, 1], ['m2', null, 1], ['m3', null, 1]]);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0022.C)));
  assert.match(rows(sqlite, "SELECT sql FROM sqlite_master WHERE name = 'trg_mockup_files_frozen_upd'")[0].sql, /NEW\.position <> OLD\.position/, 'C leaves the 0022 version of the file trigger (the backfill had to pass the 0021c freeze)');
  const snap = snapshot(sqlite);
  applyWhole(sqlite, MIGRATIONS_0022.C);
  assert.ok(snapshot(sqlite) === snap, 'a second run changes no row');
  // the same backfill on a database WITHOUT 0021c (no freeze trigger yet) also works and installs the one trigger early; 0021c leaves it alone
  const bare = selSqlite({});
  applyWhole(bare, MIGRATIONS_0022.A); applyOneByOne(bare, MIGRATIONS_0022.B); applyWhole(bare, MIGRATIONS_0022.C);
  applyWhole(bare, MIGRATIONS_0021.E);
  assert.match(rows(bare, "SELECT sql FROM sqlite_master WHERE name = 'trg_mockup_files_frozen_upd'")[0].sql, /NEW\.position <> OLD\.position/);
  assert.ok(allOk(verificationRows(bare, MIGRATIONS_0021.E)));
});
test('0022 D: the replaced trigger allows a position change on a file still in preparation only; a stamped file stays frozen and is never deleted', async () => {
  const w = await mockupWorld({ world: { E: true } });
  const m = mockupIds(w).p1;
  const { submitMockup, uploadMockupFile } = await import('../functions/_lib/mockups.js');
  const { asCyndi, png } = await import('./helpers/mockup-fixture.mjs');
  for (const n of [1, 2]) await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId: m, bytes: png(n) });
  const [f1, f2] = rows(w.sqlite, 'SELECT id FROM mockup_files WHERE mockup_id = ? ORDER BY id', m).map((r) => r.id);
  w.sqlite.prepare('UPDATE mockup_files SET position = 2 WHERE id = ?').run(f1);
  w.sqlite.prepare('UPDATE mockup_files SET position = 1 WHERE id = ?').run(f2);
  sqlThrows(w.sqlite, 'UPDATE mockup_files SET label = ? WHERE id = ?', /MOCKUP_FILE_LOCKED/, 'x', f1);
  sqlThrows(w.sqlite, 'UPDATE mockup_files SET position = 2, label = ? WHERE id = ?', /MOCKUP_FILE_LOCKED/, 'x', f2);
  sqlThrows(w.sqlite, 'UPDATE mockup_files SET round = 3 WHERE id = ?', /MOCKUP_FILE_LOCKED/, f1);
  await submitMockup(w.db, { ...asCyndi(), mockupId: m });
  assert.deepEqual(rows(w.sqlite, 'SELECT position, round FROM mockup_files ORDER BY id').map((r) => [r.position, r.round]), [[2, 1], [1, 1]], 'the round stamp still works');
  sqlThrows(w.sqlite, 'UPDATE mockup_files SET position = 5 WHERE id = ?', /MOCKUP_FILE_LOCKED/, f1);
  sqlThrows(w.sqlite, 'DELETE FROM mockup_files WHERE id = ?', /MOCKUP_FILE_LOCKED/, f1);
  // the comment-image triggers: append-only, and only for an existing comment of the same mockup and client
  sqlThrows(w.sqlite, `INSERT INTO mockup_comment_images (comment_id, mockup_id, client_id, position, r2_key, content_type, size_bytes, sha256, created_at)
    VALUES (999, ?, 7, 1, 'mockups/7/x/1/c/z.png', 'image/png', 1, ?, 'x')`, /MOCKUP_NOT_FOUND/, m, 'a'.repeat(64));
  w.sqlite.prepare(`INSERT INTO mockup_comments (mockup_id, client_id, author_kind, author_id, body, created_at) VALUES (?, 7, 'cyndi_admin', 'c', 'hi', 'x')`).run(m);
  const cid = rows(w.sqlite, 'SELECT id FROM mockup_comments')[0].id;
  sqlThrows(w.sqlite, `INSERT INTO mockup_comment_images (comment_id, mockup_id, client_id, position, r2_key, content_type, size_bytes, sha256, created_at)
    VALUES (?, ?, 8, 1, 'mockups/8/x/1/c/z.png', 'image/png', 1, ?, 'x')`, /MOCKUP_NOT_FOUND/, cid, m, 'a'.repeat(64));
  w.sqlite.prepare(`INSERT INTO mockup_comment_images (comment_id, mockup_id, client_id, position, r2_key, content_type, size_bytes, sha256, created_at)
    VALUES (?, ?, 7, 1, 'mockups/7/x/1/c/ok.png', 'image/png', 1, ?, 'x')`).run(cid, m, 'a'.repeat(64));
  sqlThrows(w.sqlite, "UPDATE mockup_comment_images SET position = 2", /DOCUMENT_IMMUTABLE/);
  sqlThrows(w.sqlite, 'DELETE FROM mockup_comment_images', /DOCUMENT_IMMUTABLE/);
  // the table checks: position 1..10 (0023 / 0022 A), type, size, one image per (comment, position)
  sqlThrows(w.sqlite, `INSERT INTO mockup_comment_images (comment_id, mockup_id, client_id, position, r2_key, content_type, size_bytes, sha256, created_at)
    VALUES (?, ?, 7, 11, 'k11', 'image/png', 1, ?, 'x')`, /CHECK/, cid, m, 'a'.repeat(64));
  sqlThrows(w.sqlite, `INSERT INTO mockup_comment_images (comment_id, mockup_id, client_id, position, r2_key, content_type, size_bytes, sha256, created_at)
    VALUES (?, ?, 7, 2, 'k5', 'image/gif', 1, ?, 'x')`, /CHECK/, cid, m, 'a'.repeat(64));
  sqlThrows(w.sqlite, `INSERT INTO mockup_comment_images (comment_id, mockup_id, client_id, position, r2_key, content_type, size_bytes, sha256, created_at)
    VALUES (?, ?, 7, 1, 'k6', 'image/png', 1, ?, 'x')`, /UNIQUE/, cid, m, 'a'.repeat(64));
});
test('0022 D rollback block: pasting it restores the 0021c version of the file trigger (no reorder edge)', () => {
  const sqlite = selSqlite({ E: true, F: true, G: true });
  const rollback = readMigration(MIGRATIONS_0022.D).split('-- ROLLBACK')[1].split('\n').filter((l) => /^--   /.test(l)).map((l) => l.replace(/^--   /, '')).join('\n');
  sqlite.exec(rollback);
  assert.equal(count(sqlite, 'sqlite_master', "type = 'trigger' AND name LIKE 'trg_mockup_comment_images%'"), 0);
  assert.doesNotMatch(rows(sqlite, "SELECT sql FROM sqlite_master WHERE name = 'trg_mockup_files_frozen_upd'")[0].sql, /position/);
  applyWhole(sqlite, MIGRATIONS_0022.D); // and D puts the new version back
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0022.D)));
});
test('run-time schema: ensureMockupSchema works on an empty database, after 0021 only, and after 0021 + 0022, with the same result as the files', async () => {
  const fresh = selSqlite({ A: false, B: false, C: false, D: false });
  const only0021 = selSqlite({ E: true });
  const both = selSqlite({ E: true, F: true, G: true });
  for (const sqlite of [fresh, only0021, both]) await ensureMockupSchema(d1(sqlite));
  for (const sqlite of [fresh, only0021, both]) {
    assert.ok(sqlite.prepare("SELECT 1 FROM pragma_table_info('mockup_files') WHERE name = 'position'").get());
    assert.ok(sqlite.prepare("SELECT 1 FROM pragma_table_info('mockup_comments') WHERE name = 'kind'").get());
    assert.ok(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = 'mockup_comment_images'").get());
  }
  assert.deepEqual(cols(fresh, 'mockup_files'), cols(both, 'mockup_files'));
  assert.deepEqual(cols(only0021, 'mockup_comments'), cols(both, 'mockup_comments'));
  assert.deepEqual(cols(fresh, 'mockup_comment_images'), cols(both, 'mockup_comment_images'));
  // pasting the files over a database the code already upgraded changes nothing but reports the duplicate columns
  const snap = snapshot(only0021);
  applyWhole(only0021, MIGRATIONS_0022.A);
  assert.ok(snapshot(only0021) === snap);
  applyWhole(only0021, MIGRATIONS_0022.C); // the only change: C swaps the file trigger of 0021c for its 0022 version
  assert.match(rows(only0021, "SELECT sql FROM sqlite_master WHERE name = 'trg_mockup_files_frozen_upd'")[0].sql, /NEW\.position <> OLD\.position/);
  for (const r of applyOneByOne(only0021, MIGRATIONS_0022.B)) assert.match(r.error || '', /duplicate column name/i);
  // the constants and the files name the same objects
  const a = readMigration(MIGRATIONS_0022.A).replace(/\s+/g, '');
  for (const sql of MOCKUP_IMAGES_DDL) assert.ok(a.includes(sql.replace(/\s+/g, '')), sql.slice(0, 60));
  const b = readMigration(MIGRATIONS_0022.B);
  for (const [t, c] of MOCKUP_COLUMNS) assert.match(b, new RegExp(`ALTER TABLE ${t} ADD COLUMN ${c}\\b`));
});
test('the full chain from a fresh local database: 0019, 0020, 0021 A-D, 0021c, 0022 A-D, in this order, then the domain code runs on it', async () => {
  const sqlite = selSqlite({ A: true, B: true, C: true, D: true, E: true, F: true, G: true, P: false });
  for (const f of [MIGRATIONS_0021.A, MIGRATIONS_0021.C, MIGRATIONS_0021.D, MIGRATIONS_0021.E, MIGRATIONS_0022.A, MIGRATIONS_0022.C, MIGRATIONS_0022.D]) {
    assert.ok(allOk(verificationRows(sqlite, f)), `${f}: ${JSON.stringify(verificationRows(sqlite, f))}`);
  }
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0022.B)));
  applyNewFlow(sqlite); // 0025 + 0026: product-level Shortlist, price offers
  await ensureMockupSchema(d1(sqlite)); // no error, nothing to add
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS_0022.C)));
});
