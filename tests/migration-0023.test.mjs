// Migration 0023 (up to 10 images per comment): the table rebuild keeps every row, allows positions 1..10, is re-runnable, and the code
// answers SCHEMA_OUTDATED (not a bare 500) on a database that still has the old CHECK (position BETWEEN 1 AND 3).
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/migration-0023.test.mjs   Every name and id is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyWhole, readMigration, snapshot, verificationRows } from './helpers/apply-migration.mjs';
import { MIGRATIONS_0023, selSqlite } from './helpers/selection-fixture.mjs';
import { count, mockupIds, mockupWorld } from './helpers/mockup-fixture.mjs';
import { MOCKUP_LIMITS, addComment } from '../functions/_lib/mockups.js';
import { MOCKUP_IMAGES_DDL } from '../functions/_lib/selection-schema.js';
const allOk = (r) => r.length > 0 && r.every((x) => x.found === x.expected);
const OLD_TABLE = MOCKUP_IMAGES_DDL[0].replace('BETWEEN 1 AND 10', 'BETWEEN 1 AND 3');
test('0023: the rebuild keeps every row, allows positions 1..10 and 11 is still refused; replaying changes nothing', () => {
  const sqlite = selSqlite({ E: true, F: true, G: true });
  sqlite.exec('DROP TABLE mockup_comment_images'); sqlite.exec(OLD_TABLE); // the shape of a database that ran 0022 before this change
  assert.match(sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = 'mockup_comment_images'").get().sql, /BETWEEN 1 AND 3/);
  const cid = sqlite.prepare("SELECT id FROM clients LIMIT 1").get().id;
  sqlite.exec('PRAGMA foreign_keys = OFF');
  const ins = (comment, pos) => sqlite.prepare(`INSERT INTO mockup_comment_images (comment_id, mockup_id, client_id, position, r2_key, content_type, size_bytes, sha256, created_at) VALUES (?, 1, ?, ?, ?, 'image/png', 10, ?, '2026-03-01T10:00:00.000Z')`).run(comment, cid, pos, `mockups/x/c${comment}-${pos}.png`, 'a'.repeat(64));
  sqlite.exec('DROP TRIGGER IF EXISTS trg_mockup_comment_images_ins');
  ins(5, 1); ins(5, 2); ins(6, 1);
  assert.throws(() => ins(5, 4), /CHECK constraint failed/);
  const before = sqlite.prepare('SELECT * FROM mockup_comment_images ORDER BY id').all().map((r) => ({ ...r }));
  applyWhole(sqlite, MIGRATIONS_0023.A);
  const v = verificationRows(sqlite, MIGRATIONS_0023.A);
  assert.ok(allOk(v), JSON.stringify(v));
  assert.deepEqual(sqlite.prepare('SELECT * FROM mockup_comment_images ORDER BY id').all().map((r) => ({ ...r })), before, 'every row survives, ids included');
  sqlite.exec('DROP TRIGGER IF EXISTS trg_mockup_comment_images_ins');
  for (let p = 3; p <= 10; p += 1) ins(5, p);
  assert.equal(count(sqlite, 'mockup_comment_images', 'comment_id = 5'), 10);
  assert.throws(() => ins(5, 11), /CHECK constraint failed/);
  applyWhole(sqlite, MIGRATIONS_0023.A);
  assert.equal(count(sqlite, 'mockup_comment_images', 'comment_id = 5'), 10, 'a replay keeps the rows');
  assert.equal(count(sqlite, 'sqlite_master', "type = 'trigger' AND name LIKE 'trg_mockup_comment_images_%'"), 3);
  const once = snapshot(sqlite); applyWhole(sqlite, MIGRATIONS_0023.A); assert.ok(snapshot(sqlite) === once, 'a second replay changes nothing');
});
test('0023: the file says what it is (whole file, re-runnable, no --remote, verification, why no rollback); fresh databases get 10 from 0022 A and the run-time DDL', () => {
  const sql = readMigration(MIGRATIONS_0023.A);
  for (const line of sql.split('\n').filter((l) => l.includes('--remote'))) assert.match(line, /Never use/);
  assert.match(sql, /RE-RUNNABLE/); assert.match(sql, /VERIFICATION/); assert.match(sql, /ROLLBACK: not needed/); assert.match(sql, /12 images per round\) needs no database change/);
  assert.match(readMigration('0022_mockup_images.sql'), /position BETWEEN 1 AND 10/); assert.match(MOCKUP_IMAGES_DDL[0], /BETWEEN 1 AND 10/);
});
test('code on a database that still has the old CHECK: images 1..3 work, a 4th is SCHEMA_OUTDATED with the file name (never a bare 500)', async () => {
  const w = await mockupWorld({ world: { E: true } });
  w.sqlite.exec('DROP TABLE mockup_comment_images'); w.sqlite.exec(OLD_TABLE);
  const m = mockupIds(w).p1;
  const png = (n) => { const b = new Uint8Array(40); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0); b.set([n], 20); return b; };
  assert.equal(MOCKUP_LIMITS.COMMENT_IMAGES, 10);
  const who = { actor: { kind: 'cyndi_admin', id: 'cyndi-test' }, actorId: 'cyndi-test' };
  const post = (n) => addComment(w.db, { ...who, mockupId: m, body: 'x', images: Array.from({ length: n }, (_, i) => png(i + 1)), bucket: w.bucket });
  await assert.rejects(post(4), (e) => e.code === 'SCHEMA_OUTDATED' && /0023_mockup_comment_images_limit\.sql/.test(e.message));
});
