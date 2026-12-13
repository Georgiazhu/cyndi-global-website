// Migration 0031 (public link): A one table, B six columns (one statement at a time), C index and verification.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/migration-0031.test.mjs   Every name and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { MIGRATIONS, applyOneByOne, applyWhole, readMigration, snapshot, verificationRows } from './helpers/apply-migration.mjs';
import { baseSchemaSql } from './helpers/redemption-fixture.mjs';
import { d1 } from './helpers/d1.mjs';
import { RDX_COLUMNS, RDX_TABLES_DDL, ensureRedemptionHardeningSchema } from '../functions/_lib/redemption-schema.js';
const A = '0031_public_link_tables.sql';
const B = '0031_public_link_columns.sql';
const C = '0031_public_link_finish.sql';
const NEW = [['redemption_portals', 'max_total_units'], ['redemption_portals', 'hold_hours'], ['redemption_portals', 'notify_on_request'],
  ['redemption_claims', 'verified_at'], ['redemption_claims', 'email_key'], ['redemption_portals', 'signoff']];
const file = (n) => readFileSync(new URL(`../migrations/${n}`, import.meta.url), 'utf8');
const allOk = (r) => r.length > 0 && r.every((x) => x.found === x.expected);
// A database as it is after 0030: the real 0017, 0018, 0019 and 0030 files, one campaign with one claim.
function before0031() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(baseSchemaSql());
  sqlite.exec(file('0017_redemption_portals.sql'));
  sqlite.exec(file('0018_order_channels.sql'));
  applyWhole(sqlite, MIGRATIONS.A);
  applyOneByOne(sqlite, MIGRATIONS.B);
  applyWhole(sqlite, MIGRATIONS.C);
  applyOneByOne(sqlite, '0030_personal_links_columns.sql');
  const ts = '2026-01-01T00:00:00.000Z';
  sqlite.prepare(`INSERT INTO redemption_portals (id,customer_id,name,type,slug,status,custom_title,custom_description,created_by,created_at,updated_at)
    VALUES ('PT-M4','1','Open','OPEN_PORTAL','o1','ACTIVE','Gift','','admin',?,?)`).run(ts, ts);
  sqlite.prepare(`INSERT INTO redemption_claims (order_no,portal_id,client_id,email_norm,idem_key,counts,track_token,submitted_at)
    VALUES ('RDM-1','PT-M4',1,'jane@example.test','k1',1,?,?)`).run('c'.repeat(32), ts);
  return sqlite;
}
const strip = (r) => Object.fromEntries(Object.entries(r).filter(([k]) => !NEW.some((n) => n[1] === k)));
test('0031: A, B (one by one) then C on a database with data; old rows are untouched; replay changes nothing', () => {
  const sqlite = before0031();
  const rowsBefore = JSON.stringify([sqlite.prepare('SELECT * FROM redemption_portals').all(), sqlite.prepare('SELECT * FROM redemption_claims').all()]);
  applyWhole(sqlite, A);
  assert.ok(allOk(verificationRows(sqlite, A)), JSON.stringify(verificationRows(sqlite, A)));
  const b = applyOneByOne(sqlite, B);
  assert.equal(b.length, 6);
  assert.deepEqual(b.filter((r) => r.error), []);
  assert.ok(allOk(verificationRows(sqlite, B)), JSON.stringify(verificationRows(sqlite, B)));
  applyWhole(sqlite, C);
  assert.ok(allOk(verificationRows(sqlite, C)), JSON.stringify(verificationRows(sqlite, C)));
  const rowsAfter = JSON.stringify([sqlite.prepare('SELECT * FROM redemption_portals').all().map(strip), sqlite.prepare('SELECT * FROM redemption_claims').all().map(strip)]);
  assert.equal(rowsAfter, rowsBefore, 'old rows are identical apart from the new columns');
  const p = sqlite.prepare("SELECT max_total_units, hold_hours, notify_on_request, signoff FROM redemption_portals WHERE id = 'PT-M4'").get();
  assert.deepEqual({ ...p }, { max_total_units: null, hold_hours: null, notify_on_request: 1, signoff: null });
  const done = snapshot(sqlite);
  applyWhole(sqlite, A);
  applyWhole(sqlite, C);
  for (const r of applyOneByOne(sqlite, B)) assert.match(r.error || '', /duplicate column name/i);
  assert.equal(snapshot(sqlite), done, 'A and C replay, B only reports duplicates');
});
test('0031: the unique index allows one counting claim per key and campaign, and frees it when the claim stops counting', () => {
  const sqlite = before0031();
  applyWhole(sqlite, A); applyOneByOne(sqlite, B); applyWhole(sqlite, C);
  const ins = (no, key, counts) => sqlite.prepare(`INSERT INTO redemption_claims (order_no,portal_id,client_id,email_norm,idem_key,counts,track_token,submitted_at,email_key)
    VALUES (?,'PT-M4',1,?,?,?,?,'2026-01-02T00:00:00.000Z',?)`).run(no, `${no}@example.test`, `i-${no}`, counts, no.padEnd(32, 'x'), key);
  ins('RDM-2', 'abc', 1);
  assert.throws(() => ins('RDM-3', 'abc', 1), /UNIQUE/i);
  ins('RDM-4', 'abc', 0);
  ins('RDM-5', null, 1);
  ins('RDM-6', null, 1);
});
test('0031: the run-time schema adds the same table, columns and index as the files, and RDX_COLUMNS lists exactly them', async () => {
  const viaCode = before0031();
  await ensureRedemptionHardeningSchema(d1(viaCode));
  const viaFile = before0031();
  applyWhole(viaFile, A); applyOneByOne(viaFile, B); applyWhole(viaFile, C);
  const cols = (db, t) => db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS d FROM pragma_table_info('${t}') ORDER BY name`).all();
  for (const t of ['redemption_portals', 'redemption_claims', 'redemption_email_checks']) assert.deepEqual(cols(viaCode, t), cols(viaFile, t), t);
  for (const n of ['ux_claims_email_key', 'idx_email_checks_portal_key']) {
    assert.ok(viaCode.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(n), `${n} is created at run time`);
  }
  assert.ok(RDX_TABLES_DDL.some((s) => /redemption_email_checks/.test(s)));
  const b = readMigration(B);
  for (const [t, c] of NEW) {
    const def = RDX_COLUMNS.find((x) => x[0] === t && x[1] === c);
    assert.ok(def, `${t}.${c} is in RDX_COLUMNS`);
    assert.ok(b.includes(`ALTER TABLE ${t} ADD COLUMN ${c} ${def[2]};`), c);
  }
});
test('0031: the files are well formed (one statement per line, no drops, no LIKE, no e-mail column, never migrations apply)', () => {
  const b = readMigration(B);
  assert.equal(b.split('\n').filter((l) => /^\s*ALTER TABLE/i.test(l)).length, 6, 'one statement per line');
  assert.match(b, /ONE STATEMENT AT A TIME/);
  assert.match(readMigration(C), /ROLLBACK/);
  for (const f of [A, B, C]) {
    const text = readMigration(f);
    assert.match(text, /Never use `wrangler d1 \.\.\. --remote` or `migrations apply`/, f);
    const code = text.replace(/--.*$/gm, '');
    assert.ok(!/\b(DROP TABLE|ALTER TABLE \w+ (RENAME|DROP))/i.test(code), `${f}: nothing is dropped or renamed`);
    assert.ok(!/\b(LIKE|GLOB)\b/i.test(code), `${f}: no LIKE or GLOB pattern at all`);
  }
  const cols = new DatabaseSync(':memory:');
  cols.exec(readMigration(A).split('-- VERIFICATION')[0]);
  const names = cols.prepare("SELECT name FROM pragma_table_info('redemption_email_checks')").all().map((r) => r.name);
  assert.ok(!names.some((n) => /mail|plain|^code$/i.test(n.replace('email_key', ''))), `no address or plain code column: ${names}`);
});
