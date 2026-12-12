// Migration 0019 (S1): A -> B (one statement at a time) -> C -> deploy -> D, replays, and the
// agreement between the ensure*Schema code path, the SQL files and the triggers.
// Run: node --test tests/migration-0019.test.mjs   (Node >= 22.5)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import {
  MIGRATIONS, applyOneByOne, applyWhole, readMigration, snapshot, statementsOf, verificationRows,
} from './helpers/apply-migration.mjs';
import { baseSchemaSql, fixture, makeChannel } from './helpers/redemption-fixture.mjs';
import { createPortal, setPortalItems, updatePortal } from '../functions/_lib/redemption.js';

const migrationFile = (n) => readFileSync(new URL(`../migrations/${n}`, import.meta.url), 'utf8');

// A database shaped like production before S1: the base tables plus the real 0017 and 0018 files.
function legacyDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(baseSchemaSql());
  sqlite.exec(migrationFile('0017_redemption_portals.sql'));
  sqlite.exec(migrationFile('0018_order_channels.sql'));
  const ts = '2026-01-01T00:00:00.000Z';
  // HRT's live open portal (slug link, no S1 columns yet) and an invite with a mixed-case address.
  sqlite.prepare(`INSERT INTO redemption_portals
    (id,customer_id,name,type,slug,status,custom_title,custom_description,created_by,created_at,updated_at)
    VALUES ('PT-LIVE','1','HRT open','OPEN_PORTAL','hrt-open-portal','ACTIVE','Gift','','admin',?,?)`).run(ts, ts);
  sqlite.prepare(`INSERT INTO redemption_portals
    (id,customer_id,name,type,slug,status,custom_title,custom_description,created_by,created_at,updated_at)
    VALUES ('PT-M3','1','HRT personal','PERSONAL_LINK','hrt-personal','ACTIVE','Gift','','admin',?,?)`).run(ts, ts);
  sqlite.prepare(`INSERT INTO redemption_invites (id,portal_id,recipient_name,recipient_email,token,created_at)
    VALUES ('IN-1','PT-M3','Jane','  Jane@Example.COM ',?,?)`).run('b'.repeat(64), ts);
  sqlite.prepare(`INSERT INTO orders (order_no,customer_id,customer_name,customer_email,items_json,item_count,total,status,
    created_at,status_updated_at,portal_id,approval_status) VALUES ('RDM-00001',1,'A','a@example.com','[]',1,0,'pending',?,?,'PT-LIVE','PENDING')`).run(ts, ts);
  return sqlite;
}

const allOk = (rows) => rows.every((r) => r.found === r.expected);

test('0019: A -> B (statement by statement) -> C -> D succeed on a pre-S1 database and every verification row matches', () => {
  const sqlite = legacyDb();
  applyWhole(sqlite, MIGRATIONS.A);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS.A)), JSON.stringify(verificationRows(sqlite, MIGRATIONS.A)));
  const b = applyOneByOne(sqlite, MIGRATIONS.B);
  assert.equal(b.length, 12, 'twelve ALTER statements');
  assert.deepEqual(b.filter((r) => r.error), []);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS.B)), JSON.stringify(verificationRows(sqlite, MIGRATIONS.B)));
  applyWhole(sqlite, MIGRATIONS.C);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS.C)), JSON.stringify(verificationRows(sqlite, MIGRATIONS.C)));
  applyWhole(sqlite, MIGRATIONS.D);
  assert.ok(allOk(verificationRows(sqlite, MIGRATIONS.D)), JSON.stringify(verificationRows(sqlite, MIGRATIONS.D)));

  // Backfills did what the header says.
  const live = sqlite.prepare("SELECT requires_approval, open_token, captcha_required, status FROM redemption_portals WHERE id='PT-LIVE'").get();
  assert.equal(live.requires_approval, 1);
  assert.match(live.open_token, /^[a-f0-9]{48}$/);
  assert.equal(live.captcha_required, 0, 'captcha is not forced on a live portal');
  assert.equal(live.status, 'ACTIVE');
  assert.equal(sqlite.prepare("SELECT open_token FROM redemption_portals WHERE id='PT-M3'").get().open_token, null, 'personal links get no open token');
  assert.equal(sqlite.prepare("SELECT email_norm FROM redemption_invites WHERE id='IN-1'").get().email_norm, 'jane@example.com');
  const expiry = sqlite.prepare("SELECT pending_expires_at FROM orders WHERE order_no='RDM-00001'").get().pending_expires_at;
  assert.ok(Date.parse(expiry) > Date.now() + 13 * 86400000, 'waiting approvals get a 14 day grace period');
  assert.equal(sqlite.prepare("SELECT is_test FROM orders WHERE order_no='RDM-00001'").get().is_test, 0);
});

test('0019: replaying A, C and D changes nothing; replaying B only reports duplicate column name', () => {
  const sqlite = legacyDb();
  applyWhole(sqlite, MIGRATIONS.A);
  applyOneByOne(sqlite, MIGRATIONS.B);
  applyWhole(sqlite, MIGRATIONS.C);
  applyWhole(sqlite, MIGRATIONS.D);
  const before = snapshot(sqlite);
  for (let i = 0; i < 2; i++) {
    applyWhole(sqlite, MIGRATIONS.A);
    applyWhole(sqlite, MIGRATIONS.C);
    applyWhole(sqlite, MIGRATIONS.D);
    assert.equal(snapshot(sqlite), before, `replay #${i + 1} must change no row and no schema object`);
  }
  const replayB = applyOneByOne(sqlite, MIGRATIONS.B);
  assert.equal(replayB.length, 12);
  for (const r of replayB) assert.match(r.error || '', /duplicate column name/i, r.sql);
  assert.equal(snapshot(sqlite), before, 'a failed B replay changes nothing');
});

test('0019: the files carry the warnings and verification queries the owner relies on', () => {
  for (const f of Object.values(MIGRATIONS)) assert.match(readMigration(f), /VERIFICATION/, f);
  assert.match(readMigration(MIGRATIONS.B), /NOT RE-RUNNABLE/);
  assert.match(readMigration(MIGRATIONS.B), /ONE STATEMENT AT A TIME/);
  for (const f of [MIGRATIONS.A, MIGRATIONS.B, MIGRATIONS.C]) {
    assert.doesNotMatch(readMigration(f), /CREATE TRIGGER/i, `${f} has no triggers (they only come in part D)`);
  }
  assert.doesNotMatch(readMigration(MIGRATIONS.A) + readMigration(MIGRATIONS.C), /ALTER TABLE/i, 'ALTERs live only in part B');
  assert.match(readMigration(MIGRATIONS.D), /-- ROLLBACK/);
  assert.equal(statementsOf(MIGRATIONS.B).every((s) => /^ALTER TABLE \w+ ADD COLUMN /.test(s)), true);
  // The only UPDATE that forces captcha on is commented out.
  const c = readMigration(MIGRATIONS.C);
  assert.match(c, /^-- UPDATE redemption_portals SET captcha_required = 1/m);
  assert.doesNotMatch(c.replace(/^--.*$/gm, ''), /captcha_required\s*=\s*1/);
  // 0010_price_backup.sql is never part of this.
  assert.doesNotMatch(Object.values(MIGRATIONS).join(' '), /price_backup/);
});

function describeSchema(sqlite) {
  const out = {};
  const tables = ['batch_guard', 'redemption_claims', 'redemption_throttle', 'email_outbox', 'audit_log',
    'orders', 'redemption_portals', 'redemption_invites'];
  for (const t of tables) {
    // project_no on orders is added by the dashboard code (not part of 0019).
    out[t] = sqlite.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS d, pk FROM pragma_table_info('${t}') ORDER BY name`).all()
      .filter((c) => c.name !== 'project_no')
      .map((c) => `${c.name}|${c.type}|${c.nn}|${c.d}|${c.pk}`);
  }
  out.indexes = sqlite.prepare(`SELECT name, tbl_name, sql FROM sqlite_master
    WHERE type = 'index' AND sql IS NOT NULL AND tbl_name IN (${tables.map((t) => `'${t}'`).join(',')})
      AND name IN ('ux_claims_idem','ux_claims_invite','ux_claims_email','idx_claims_portal','idx_throttle_window',
        'idx_outbox_status','idx_audit_entity','idx_audit_client','idx_redemption_portals_open_token','idx_orders_pending_expiry')
    ORDER BY name`).all().map((i) => `${i.name}|${i.tbl_name}|${i.sql.replace(/\s+/g, ' ').replace(/IF NOT EXISTS /i, '')}`);
  return out;
}

test('0019: what the functions create (ensure*Schema) equals what A + B + C create', async () => {
  const viaSql = legacyDb();
  applyWhole(viaSql, MIGRATIONS.A);
  applyOneByOne(viaSql, MIGRATIONS.B);
  applyWhole(viaSql, MIGRATIONS.C);
  // the dashboard schema also adds the price columns of 0026 B to orders (new ordering flow)
  applyOneByOne(viaSql, '0026_order_price_offers_columns.sql');
  // the redemption schema also adds the personal links columns of 0030 B to the campaign and invite tables
  applyOneByOne(viaSql, '0030_personal_links_columns.sql');
  // ... and the public link table, columns and index of 0031 (A, B one by one, C)
  applyWhole(viaSql, '0031_public_link_tables.sql');
  applyOneByOne(viaSql, '0031_public_link_columns.sql');
  applyWhole(viaSql, '0031_public_link_finish.sql');
  const { sqlite: viaCode } = await fixture();
  const a = describeSchema(viaSql), b = describeSchema(viaCode);
  for (const key of Object.keys(a)) assert.deepEqual(b[key], a[key], `schema of ${key} differs between code and SQL`);
  // The code path never creates triggers.
  assert.equal(viaCode.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger'").get().n, 0);
});

test('0019 D: triggers keep M4 approval on, check captcha only on first activation, and make audit_log append-only', () => {
  const sqlite = legacyDb();
  applyWhole(sqlite, MIGRATIONS.A);
  applyOneByOne(sqlite, MIGRATIONS.B);
  applyWhole(sqlite, MIGRATIONS.C);
  applyWhole(sqlite, MIGRATIONS.D);
  const ts = '2026-02-01T00:00:00.000Z';
  const insertPortal = (id, type, status, { approval = 1, captcha = 0 } = {}) => sqlite.prepare(`INSERT INTO redemption_portals
    (id,customer_id,name,type,status,custom_title,custom_description,created_by,created_at,updated_at,requires_approval,captcha_required)
    VALUES (?,?,?,?,?,'','','t',?,?,?,?)`).run(id, '1', id, type, status, ts, ts, approval, captcha);
  const setStatus = (id, s) => sqlite.prepare('UPDATE redemption_portals SET status = ? WHERE id = ?').run(s, id);

  // 1. The portal that is already live (captcha_required = 0) can pause and resume.
  setStatus('PT-LIVE', 'PAUSED');
  setStatus('PT-LIVE', 'ACTIVE');
  assert.equal(sqlite.prepare("SELECT status FROM redemption_portals WHERE id='PT-LIVE'").get().status, 'ACTIVE');
  setStatus('PT-LIVE', 'CLOSED');

  // 2. A new open portal cannot first go live without captcha ...
  insertPortal('PT-N1', 'OPEN_PORTAL', 'DRAFT');
  assert.throws(() => setStatus('PT-N1', 'ACTIVE'), /OPEN_PORTAL_REQUIRES_CAPTCHA/);
  assert.throws(() => setStatus('PT-N1', 'TEST'), /OPEN_PORTAL_REQUIRES_CAPTCHA/);
  sqlite.prepare("UPDATE redemption_portals SET captcha_required = 1 WHERE id = 'PT-N1'").run();
  setStatus('PT-N1', 'TEST');
  setStatus('PT-N1', 'ACTIVE'); // TEST -> ACTIVE is not checked again
  // ... and cannot be inserted already live without it.
  assert.throws(() => insertPortal('PT-N2', 'OPEN_PORTAL', 'ACTIVE'), /OPEN_PORTAL_REQUIRES_CAPTCHA/);
  assert.throws(() => insertPortal('PT-N3', 'OPEN_PORTAL', 'TEST'), /OPEN_PORTAL_REQUIRES_CAPTCHA/);
  insertPortal('PT-N4', 'OPEN_PORTAL', 'ACTIVE', { captcha: 1 });
  insertPortal('PT-N5', 'PERSONAL_LINK', 'ACTIVE', { approval: 0, captcha: 0 }); // M3 is unaffected

  // 3. M4 approval cannot be turned off, on insert or update; status-only updates are fine.
  assert.throws(() => insertPortal('PT-N6', 'OPEN_PORTAL', 'DRAFT', { approval: 0 }), /OPEN_PORTAL_REQUIRES_APPROVAL/);
  assert.throws(() => sqlite.prepare("UPDATE redemption_portals SET requires_approval = 0 WHERE id = 'PT-N4'").run(), /OPEN_PORTAL_REQUIRES_APPROVAL/);
  assert.throws(() => sqlite.prepare("UPDATE redemption_portals SET type = 'OPEN_PORTAL' WHERE id = 'PT-N5'").run(), /OPEN_PORTAL_REQUIRES_APPROVAL/);
  setStatus('PT-N4', 'PAUSED');

  // 4. audit_log is append-only; only an empty client_id may be filled in.
  const log = sqlite.prepare(`INSERT INTO audit_log (at, actor_kind, entity, entity_id, action) VALUES (?, 'system', 'channel', 'PT-N4', 'x')`);
  log.run(ts); log.run(ts);
  assert.throws(() => sqlite.prepare("UPDATE audit_log SET note = 'tamper' WHERE id = 1").run(), /AUDIT_LOG_APPEND_ONLY/);
  assert.throws(() => sqlite.prepare("UPDATE audit_log SET action = 'other' WHERE id = 1").run(), /AUDIT_LOG_APPEND_ONLY/);
  assert.throws(() => sqlite.prepare('DELETE FROM audit_log WHERE id = 1').run(), /AUDIT_LOG_APPEND_ONLY/);
  sqlite.prepare('UPDATE audit_log SET client_id = 7 WHERE id = 1').run();
  assert.throws(() => sqlite.prepare('UPDATE audit_log SET client_id = 8 WHERE id = 1').run(), /AUDIT_LOG_APPEND_ONLY/, 'a filled client_id is final');
  assert.throws(() => sqlite.prepare('UPDATE audit_log SET client_id = 7, note = ? WHERE id = 2').run('also changed'), /AUDIT_LOG_APPEND_ONLY/);

  // 5. Replaying C (and A and D) after D, with audit rows present, does not trip any trigger.
  applyWhole(sqlite, MIGRATIONS.A);
  applyWhole(sqlite, MIGRATIONS.C);
  applyWhole(sqlite, MIGRATIONS.D);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n, 2);
});

test('0019 D vs code: the engine and the triggers agree on captcha and approval (no trigger ever fires on engine writes)', async () => {
  const { db, sqlite, customer } = await fixture();
  applyWhole(sqlite, MIGRATIONS.A);
  applyWhole(sqlite, MIGRATIONS.C);
  applyWhole(sqlite, MIGRATIONS.D);
  const items = [{ productId: 'p1', maxQty: null }];

  // New open portal: created as DRAFT with approval on; first activation needs keys (code) and sets captcha_required.
  const created = await createPortal(db, customer, { type: 'OPEN_PORTAL', name: 'Open' }, 'admin');
  await setPortalItems(db, customer, created.portalId, items);
  await assert.rejects(() => updatePortal(db, customer, created.portalId, { status: 'ACTIVE' }, 'admin', {}),
    (e) => e.code === 'CAPTCHA_NOT_CONFIGURED' && e.status === 409);
  assert.equal(sqlite.prepare('SELECT status FROM redemption_portals WHERE id=?').get(created.portalId).status, 'DRAFT');
  const keys = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };
  await updatePortal(db, customer, created.portalId, { status: 'TEST' }, 'admin', keys);
  assert.equal(sqlite.prepare('SELECT captcha_required FROM redemption_portals WHERE id=?').get(created.portalId).captcha_required, 1);
  // TEST -> ACTIVE needs the keys too: a Public link never goes live without its captcha configured (changed with the e-mail check).
  await assert.rejects(() => updatePortal(db, customer, created.portalId, { status: 'ACTIVE' }, 'admin', {}), (e) => e.code === 'CAPTCHA_NOT_CONFIGURED');
  await updatePortal(db, customer, created.portalId, { status: 'ACTIVE' }, 'admin', keys);
  await updatePortal(db, customer, created.portalId, { status: 'PAUSED' }, 'admin', {});
  await updatePortal(db, customer, created.portalId, { status: 'ACTIVE' }, 'admin', {}); // resume needs no keys
  await updatePortal(db, customer, created.portalId, { requiresApproval: false }, 'admin', {}); // ignored, never reaches the trigger
  assert.equal(sqlite.prepare('SELECT requires_approval FROM redemption_portals WHERE id=?').get(created.portalId).requires_approval, 1);

  // A portal that is already live without captcha (HRT today) can be paused and resumed with no keys configured.
  const ts = '2026-02-01T00:00:00.000Z';
  sqlite.prepare(`INSERT INTO redemption_portals (id,customer_id,name,type,status,custom_title,custom_description,created_by,created_at,updated_at,
    requires_approval,captcha_required,open_token) VALUES ('PT-OLD','1','old','OPEN_PORTAL','PAUSED','','','t',?,?,1,0,?)`).run(ts, ts, 'c'.repeat(48));
  // (stored as PAUSED: the live row already existed before the triggers did; a new ACTIVE insert is rejected by design)
  sqlite.prepare("INSERT INTO redemption_portal_items (portal_id, product_id) VALUES ('PT-OLD','p1')").run();
  await updatePortal(db, customer, 'PT-OLD', { status: 'ACTIVE' }, 'admin', {});
  await updatePortal(db, customer, 'PT-OLD', { status: 'PAUSED' }, 'admin', {});
  await updatePortal(db, customer, 'PT-OLD', { status: 'ACTIVE' }, 'admin', {});

  // M3 is unaffected by both triggers; the audit rows the engine wrote are in place and untouched.
  const m3 = await createPortal(db, customer, { type: 'PERSONAL_LINK', name: 'M3' }, 'admin');
  await setPortalItems(db, customer, m3.portalId, items);
  await updatePortal(db, customer, m3.portalId, { status: 'ACTIVE' }, 'admin', {});
  assert.ok(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'channel.status'").get().n >= 6);
});
