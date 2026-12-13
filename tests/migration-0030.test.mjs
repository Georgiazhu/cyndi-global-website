// Migration 0030 (personal links campaign): B six columns (one statement at a time), C verification only. No new table, so no part A.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/migration-0030.test.mjs   Every name and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { MIGRATIONS, applyOneByOne, applyWhole, readMigration, snapshot, verificationRows } from './helpers/apply-migration.mjs';
import { baseSchemaSql } from './helpers/redemption-fixture.mjs';
import { d1 } from './helpers/d1.mjs';
import { RDX_COLUMNS, ensureRedemptionHardeningSchema } from '../functions/_lib/redemption-schema.js';
const B = '0030_personal_links_columns.sql';
const C = '0030_personal_links_finish.sql';
const NEW = [['redemption_portals', 'ends_at'], ['redemption_portals', 'invite_note'], ['redemption_portals', 'max_units_per_person'],
  ['redemption_invites', 'revoked_at'], ['redemption_invites', 'reminded_at'], ['redemption_invites', 'remind_count']];
const file = (n) => readFileSync(new URL(`../migrations/${n}`, import.meta.url), 'utf8');
const allOk = (r) => r.length > 0 && r.every((x) => x.found === x.expected);
// A database as it is in production after 0019: the real 0017, 0018 and 0019 A/B/C files, one campaign with one person.
function before0030() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(baseSchemaSql());
  sqlite.exec(file('0017_redemption_portals.sql'));
  sqlite.exec(file('0018_order_channels.sql'));
  applyWhole(sqlite, MIGRATIONS.A);
  applyOneByOne(sqlite, MIGRATIONS.B);
  applyWhole(sqlite, MIGRATIONS.C);
  const ts = '2026-01-01T00:00:00.000Z';
  sqlite.prepare(`INSERT INTO redemption_portals (id,customer_id,name,type,slug,status,custom_title,custom_description,created_by,created_at,updated_at)
    VALUES ('PT-M3','1','Campaign','PERSONAL_LINK','c1','ACTIVE','Gift','','admin',?,?)`).run(ts, ts);
  sqlite.prepare(`INSERT INTO redemption_invites (id,portal_id,recipient_name,recipient_email,token,created_at)
    VALUES ('IN-1','PT-M3','Jane','jane@example.test',?,?)`).run('b'.repeat(64), ts);
  return sqlite;
}
test('0030: B (one by one) then C on a database with data; old rows are untouched; replay changes nothing', () => {
  const sqlite = before0030();
  const rowsBefore = JSON.stringify([sqlite.prepare('SELECT * FROM redemption_portals').all(), sqlite.prepare('SELECT * FROM redemption_invites').all()]);
  const b = applyOneByOne(sqlite, B);
  assert.equal(b.length, 6);
  assert.deepEqual(b.filter((r) => r.error), []);
  assert.ok(allOk(verificationRows(sqlite, B)), JSON.stringify(verificationRows(sqlite, B)));
  applyWhole(sqlite, C);
  assert.ok(allOk(verificationRows(sqlite, C)), JSON.stringify(verificationRows(sqlite, C)));
  const newNames = new Set(NEW.map((n) => n[1]));
  const strip = (r) => Object.fromEntries(Object.entries(r).filter(([k]) => !newNames.has(k)));
  const rowsAfter = JSON.stringify([sqlite.prepare('SELECT * FROM redemption_portals').all().map(strip), sqlite.prepare('SELECT * FROM redemption_invites').all().map(strip)]);
  assert.equal(rowsAfter, rowsBefore, 'old rows are identical apart from the new columns');
  const inv = sqlite.prepare("SELECT revoked_at, reminded_at, remind_count FROM redemption_invites WHERE id = 'IN-1'").get();
  assert.deepEqual({ ...inv }, { revoked_at: null, reminded_at: null, remind_count: 0 });
  const done = snapshot(sqlite);
  applyWhole(sqlite, C);
  for (const r of applyOneByOne(sqlite, B)) assert.match(r.error || '', /duplicate column name/i);
  assert.equal(snapshot(sqlite), done, 'C replays, B only reports duplicates');
});
test('0030: the run-time schema adds the same columns as the file, and RDX_COLUMNS lists exactly them', async () => {
  const viaCode = before0030();
  await ensureRedemptionHardeningSchema(d1(viaCode));
  const viaFile = before0030();
  applyOneByOne(viaFile, B);
  // The run-time schema also adds the 0031 columns; this test compares only what 0030 owns.
  const later = new Set(['max_total_units', 'hold_hours', 'notify_on_request', 'signoff']);
  const cols = (db, t) => db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS d FROM pragma_table_info('${t}') ORDER BY name`).all().filter((c) => !later.has(c.name));
  for (const t of ['redemption_portals', 'redemption_invites']) assert.deepEqual(cols(viaCode, t), cols(viaFile, t), t);
  const b = readMigration(B);
  for (const [t, c] of NEW) {
    const def = RDX_COLUMNS.find((x) => x[0] === t && x[1] === c);
    assert.ok(def, `${t}.${c} is in RDX_COLUMNS`);
    assert.ok(b.includes(`ALTER TABLE ${t} ADD COLUMN ${c} ${def[2]};`), c);
  }
});
test('0030: the files are well formed (one statement per line, no drops, no LIKE, never migrations apply)', () => {
  const b = readMigration(B);
  assert.equal(b.split('\n').filter((l) => /^\s*ALTER TABLE/i.test(l)).length, 6, 'one statement per line');
  assert.match(b, /ONE STATEMENT AT A TIME/);
  assert.match(readMigration(C), /ROLLBACK/);
  for (const f of [B, C]) {
    const text = readMigration(f);
    assert.match(text, /Never use `wrangler d1 \.\.\. --remote` or `migrations apply`/, f);
    assert.ok(!/\b(DROP TABLE|ALTER TABLE \w+ (RENAME|DROP))/i.test(text.replace(/--.*$/gm, '')), `${f}: nothing is dropped or renamed`);
    assert.ok(!/\b(LIKE|GLOB)\b/i.test(text.replace(/--.*$/gm, '')), `${f}: no LIKE or GLOB pattern at all`);
    assert.ok(!/\b(scrub|closed_at)\b/i.test(text.replace(/--.*$/gm, '')), `${f}: no retention columns`);
  }
});
