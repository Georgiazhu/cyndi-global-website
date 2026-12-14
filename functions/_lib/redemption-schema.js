// Schema for the S1 redemption hardening (migration 0019, parts A, B and C).
// The SQL files in migrations/ mirror these constants; tests/migration-0019.test.mjs compares both.
//
// The functions create tables, add missing columns and create indexes defensively, so the code
// keeps working before the owner pastes the migration. They NEVER create triggers (part D is
// pasted by the owner after deploy), never DELETE or UPDATE business rows and never backfill.

import { runOnce } from './ready-once.js';
import { ddlObjectNames, schemaPresent } from './schema-probe.js';

export const RDX_TABLES_DDL = [
  `CREATE TABLE IF NOT EXISTS batch_guard (
    ok INTEGER NOT NULL CONSTRAINT batch_guard_ok CHECK (ok = 1)
  )`,
  `CREATE TABLE IF NOT EXISTS redemption_claims (
    order_no     TEXT PRIMARY KEY,
    portal_id    TEXT NOT NULL,
    client_id    INTEGER,
    invite_id    TEXT,
    email_norm   TEXT,
    idem_key     TEXT,
    counts       INTEGER NOT NULL DEFAULT 1 CHECK (counts IN (0, 1)),
    track_token  TEXT NOT NULL UNIQUE,
    ip_hash      TEXT,
    submitted_at TEXT NOT NULL
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS ux_claims_idem ON redemption_claims(portal_id, idem_key)',
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_claims_invite
    ON redemption_claims(invite_id) WHERE counts = 1 AND invite_id IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_claims_email
    ON redemption_claims(portal_id, email_norm) WHERE counts = 1 AND invite_id IS NULL AND email_norm IS NOT NULL`,
  'CREATE INDEX IF NOT EXISTS idx_claims_portal ON redemption_claims(portal_id, counts)',
  `CREATE TABLE IF NOT EXISTS redemption_throttle (
    key          TEXT NOT NULL,
    window_start INTEGER NOT NULL,
    count        INTEGER NOT NULL,
    PRIMARY KEY (key, window_start)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_throttle_window ON redemption_throttle(window_start)',
  `CREATE TABLE IF NOT EXISTS email_outbox (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id     INTEGER,
    kind          TEXT NOT NULL,
    ref           TEXT NOT NULL,
    to_email_norm TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'failed')),
    idem_key      TEXT,
    attempts      INTEGER NOT NULL DEFAULT 0,
    last_error    TEXT,
    created_at    TEXT NOT NULL,
    sent_at       TEXT,
    UNIQUE (kind, ref, to_email_norm)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_outbox_status ON email_outbox(status, created_at)',
  `CREATE TABLE IF NOT EXISTS audit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          TEXT NOT NULL,
    actor_kind  TEXT NOT NULL CHECK (actor_kind IN ('cyndi_admin', 'client_user', 'recipient', 'system')),
    actor_id    TEXT,
    client_id   INTEGER,
    entity      TEXT NOT NULL,
    entity_id   TEXT NOT NULL,
    action      TEXT NOT NULL,
    before_json TEXT,
    after_json  TEXT,
    ip_hash     TEXT,
    note        TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id, at)',
  'CREATE INDEX IF NOT EXISTS idx_audit_client ON audit_log(client_id, at)',
  // Migration 0031 (public link): e-mail check codes and tickets. No address and no plain code is stored.
  `CREATE TABLE IF NOT EXISTS redemption_email_checks (
    id                TEXT PRIMARY KEY,
    portal_id         TEXT NOT NULL,
    email_key         TEXT NOT NULL,
    code_hash         TEXT NOT NULL,
    salt              TEXT NOT NULL,
    expires_at        TEXT NOT NULL,
    tries             INTEGER NOT NULL DEFAULT 0,
    resend_at         TEXT,
    ticket_hash       TEXT,
    ticket_expires_at TEXT,
    consumed_at       TEXT,
    created_at        TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_email_checks_portal_key ON redemption_email_checks(portal_id, email_key)',
  // Migration 0033 (campaign preview): preview links. Only a SHA-256 hash of the token is stored.
  `CREATE TABLE IF NOT EXISTS redemption_previews (
    id         TEXT PRIMARY KEY,
    portal_id  TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    issued_by  TEXT NOT NULL,
    client_id  INTEGER,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_previews_portal ON redemption_previews(portal_id, expires_at)',
  'CREATE INDEX IF NOT EXISTS idx_previews_expires ON redemption_previews(expires_at)',
];

// Part B: [table, column, definition]. Names and definitions are fixed literals (never user input).
export const RDX_COLUMNS = [
  ['orders', 'is_test', 'INTEGER NOT NULL DEFAULT 0'],
  ['orders', 'pending_expires_at', 'TEXT'],
  ['redemption_portals', 'requires_approval', 'INTEGER NOT NULL DEFAULT 0'],
  ['redemption_portals', 'open_token', 'TEXT'],
  ['redemption_portals', 'countries_json', 'TEXT'],
  ['redemption_portals', 'max_total_orders', 'INTEGER'],
  ['redemption_portals', 'captcha_required', 'INTEGER NOT NULL DEFAULT 0'],
  ['redemption_invites', 'email_norm', 'TEXT'],
  ['redemption_invites', 'send_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['redemption_invites', 'sending_at', 'TEXT'],
  ['redemption_invites', 'first_opened_at', 'TEXT'],
  ['redemption_invites', 'is_test', 'INTEGER NOT NULL DEFAULT 0'],
  // Migration 0030 (personal links campaign): deadline, client message, total per person, revoke and reminders.
  ['redemption_portals', 'ends_at', 'TEXT'],
  ['redemption_portals', 'invite_note', 'TEXT'],
  ['redemption_portals', 'max_units_per_person', 'INTEGER'],
  ['redemption_invites', 'revoked_at', 'TEXT'],
  ['redemption_invites', 'reminded_at', 'TEXT'],
  ['redemption_invites', 'remind_count', 'INTEGER NOT NULL DEFAULT 0'],
  // Migration 0031 (public link): unit cap, hold time, request notice switch, verified e-mail and duplicate key.
  ['redemption_portals', 'max_total_units', 'INTEGER'],
  ['redemption_portals', 'hold_hours', 'INTEGER'],
  ['redemption_portals', 'notify_on_request', 'INTEGER NOT NULL DEFAULT 1'],
  ['redemption_portals', 'signoff', 'TEXT'],
  ['redemption_claims', 'verified_at', 'TEXT'],
  ['redemption_claims', 'email_key', 'TEXT'],
];

// Part C indexes (they sit on part B columns, so they are created after the columns).
export const RDX_INDEXES_AFTER_COLUMNS = [
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_redemption_portals_open_token
    ON redemption_portals(open_token) WHERE open_token IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_orders_pending_expiry
    ON orders(pending_expires_at) WHERE approval_status = 'PENDING' AND pending_expires_at IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_claims_email_key
    ON redemption_claims(portal_id, email_key) WHERE counts = 1 AND invite_id IS NULL AND email_key IS NOT NULL`,
];

/**
 * Add the part B columns of the given tables that are missing. Looks up pragma_table_info once
 * per table; when that lookup fails it falls back to ALTER and swallows "duplicate column".
 */
export async function rdxAddMissingColumns(db, tables) {
  for (const table of tables) {
    const wanted = RDX_COLUMNS.filter((c) => c[0] === table);
    let have = null;
    try {
      const res = await db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all();
      have = new Set((res.results || []).map((r) => r.name));
      if (!have.size) have = null; // table missing: let ALTER report it
    } catch { have = null; }
    for (const [, name, def] of wanted) {
      if (have && have.has(name)) continue;
      try { await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`).run(); } catch (e) {
        if (!/duplicate column|already exists/i.test(e?.message || '')) {
          console.error(`redemption schema (${table}.${name}):`, e?.message);
        }
      }
    }
  }
}

/** What schemaPresent() looks for: every 0019 A/B/C table, index and column. */
export const RDX_PROBE = {
  objects: [...ddlObjectNames(RDX_TABLES_DDL), ...ddlObjectNames(RDX_INDEXES_AFTER_COLUMNS)],
  columns: RDX_COLUMNS.map(([t, c]) => `${t}.${c}`),
};

const hardeningDone = new WeakSet();
/** Tables, portal/invite columns and indexes of 0019 A/B/C. No triggers, no data changes. */
export function ensureRedemptionHardeningSchema(db) {
  return runOnce(hardeningDone, db, async () => {
    // Fast path (one read): everything exists, so no DDL runs.
    if (await schemaPresent(db, RDX_PROBE)) return;
    for (const sql of RDX_TABLES_DDL) await db.prepare(sql).run();
    await rdxAddMissingColumns(db, ['orders', 'redemption_portals', 'redemption_invites', 'redemption_claims']);
    for (const sql of RDX_INDEXES_AFTER_COLUMNS) {
      try { await db.prepare(sql).run(); } catch (e) { console.error('redemption schema (index):', e?.message); }
    }
  });
}
