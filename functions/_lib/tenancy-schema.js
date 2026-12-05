// Schema for the client tier: migration 0020 (A: tables, B: columns, C: indexes and backfill).
// The SQL files in migrations/ mirror these constants; tests/user-permission.test.mjs compares both.
//
// Like redemption-schema.js: the functions create tables, add missing columns and create indexes
// defensively, so the code keeps working before the owner pastes the migration. They NEVER create
// triggers (0020b is pasted by the owner after deploy), never DELETE or UPDATE business rows and
// never backfill (the backfill is the owner's part C).
export const TEN_TABLES_DDL = [
  // One row per client account; the account belongs to exactly one client. No row = no capability.
  `CREATE TABLE IF NOT EXISTS client_users (
    customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
    client_id   INTEGER NOT NULL REFERENCES clients(id),
    role        TEXT NOT NULL CHECK (role IN ('client_admin','client_buyer','client_designer','client_viewer','client_shared')),
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
    expires_at  TEXT,
    invited_by  TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_client_users_client ON client_users(client_id, status)',
  // Invitations and access resets. Only the SHA-256 of the token is stored.
  `CREATE TABLE IF NOT EXISTS client_user_invites (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id            INTEGER NOT NULL REFERENCES clients(id),
    kind                 TEXT NOT NULL DEFAULT 'invite' CHECK (kind IN ('invite','reset')),
    email_norm           TEXT NOT NULL,
    customer_id          INTEGER,
    role                 TEXT NOT NULL CHECK (role IN ('client_admin','client_buyer','client_designer','client_viewer')),
    display_name         TEXT,
    token_hash           TEXT NOT NULL UNIQUE,
    status               TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
    expires_at           TEXT NOT NULL,
    created_by_kind      TEXT NOT NULL CHECK (created_by_kind IN ('cyndi_admin','client_user')),
    created_by_id        TEXT NOT NULL,
    created_at           TEXT NOT NULL,
    accepted_at          TEXT,
    accepted_customer_id INTEGER,
    send_count           INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_cui_pending
    ON client_user_invites(client_id, email_norm, kind) WHERE status = 'pending'`,
  'CREATE INDEX IF NOT EXISTS idx_cui_client ON client_user_invites(client_id, status, created_at)',
];
// Page settings per client (spec §5.4: settings are filtered by client_id). showcase_meta is one global row
// (CHECK id = 1), so it cannot hold a second client's settings: this table does. Part C copies the old row to HRT.
export const TEN_META_CLIENT_DDL = `CREATE TABLE IF NOT EXISTS showcase_meta_client (
    client_id  INTEGER PRIMARY KEY REFERENCES clients(id),
    data_json  TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
// Part A, second group: tables that exist today only because runtime code creates them. Copied from
// functions/_lib/dashboard.js, project-activity.js and client-showcase.js (final runtime shape) so a
// fresh database has the tables part B alters.
export const TEN_RUNTIME_TABLES_DDL = [
  `CREATE TABLE IF NOT EXISTS client_projects (
    project_no      TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL,
    title           TEXT NOT NULL,
    created_by      TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    stage           INTEGER NOT NULL DEFAULT 1,
    status          TEXT NOT NULL DEFAULT 'active',
    shortlist_json  TEXT NOT NULL DEFAULT '[]',
    mockups_json    TEXT NOT NULL DEFAULT '[]',
    brief           TEXT NOT NULL DEFAULT '',
    delivery_city   TEXT NOT NULL DEFAULT '',
    updated_at      TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_client_projects_user ON client_projects(user_id, created_at DESC)',
  `CREATE TABLE IF NOT EXISTS client_project_activity (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    project_no    TEXT NOT NULL,
    actor         TEXT NOT NULL,
    actor_role    TEXT NOT NULL DEFAULT 'admin',
    action        TEXT NOT NULL,
    detail        TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_cpa_project ON client_project_activity(project_no, id DESC)',
  `CREATE TABLE IF NOT EXISTS client_showcase_pools (
    customer_id TEXT PRIMARY KEY,
    product_ids_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  )`,
  // The legacy single-row page settings (title, recipients, ...). Created by migration 0010; listed here so a
  // fresh database has the table that part C copies from.
  `CREATE TABLE IF NOT EXISTS showcase_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1), data_json TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  TEN_META_CLIENT_DDL,
];
// Part B: [table, column, definition]. Names and definitions are fixed literals (never user input).
// ensureTenancySchema() adds only the first entry (the session code reads it on every request);
// ensureTenancyColumns() (P2, below) adds the rest for the endpoints that filter on client_id.
export const TEN_COLUMNS = [
  ['customers', 'sessions_valid_after', 'INTEGER'],
  ['showcase_products', 'client_id', 'INTEGER'],
  ['showcase_categories', 'client_id', 'INTEGER'],
  ['client_projects', 'client_id', 'INTEGER'],
  ['client_showcase_pools', 'client_id', 'INTEGER'],
  ['orders', 'client_id', 'INTEGER'],
  ['redemption_portals', 'client_id', 'INTEGER'],
  ['redemption_invites', 'client_id', 'INTEGER'],
  ['orders', 'project_no', 'TEXT'],
  ['showcase_products', 'spec', 'TEXT'],
  ['showcase_products', 'moq', 'INTEGER'],
  ['showcase_products', 'lead_time', 'INTEGER'],
];
// Run-time-only showcase flags (published migrations 0019_showcase_hidden.sql and 0020_showcase_compact.sql add the same
// columns). Kept out of TEN_COLUMNS because that list mirrors migration 0020_tenancy; the client endpoints filter on hidden.
const SHOWCASE_FLAG_COLUMNS = [
  ['showcase_products', 'hidden', 'INTEGER NOT NULL DEFAULT 0'],
  ['showcase_products', 'compact', 'INTEGER NOT NULL DEFAULT 0'],
];
// Part C indexes (they sit on part B columns, so they are created after the columns).
export const TEN_INDEXES_AFTER_COLUMNS = [
  'CREATE INDEX IF NOT EXISTS idx_orders_client ON orders(client_id)',
  'CREATE INDEX IF NOT EXISTS idx_redemption_portals_client ON redemption_portals(client_id)',
  'CREATE INDEX IF NOT EXISTS idx_showcase_products_client ON showcase_products(client_id)',
  'CREATE INDEX IF NOT EXISTS idx_client_projects_client ON client_projects(client_id)',
];
// Columns that the P1 session and membership code reads on every request.
const RUNTIME_COLUMNS = TEN_COLUMNS.filter((c) => c[0] === 'customers');
import { runOnce } from './ready-once.js';
import { RAW_DB } from './db-timing.js';
import { ddlObjectNames, schemaPresent } from './schema-probe.js';
export async function tenAddMissingColumns(db, columns = TEN_COLUMNS) {
  const tables = [...new Set(columns.map((c) => c[0]))];
  for (const table of tables) {
    let have = null;
    try {
      const res = await db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all();
      have = new Set((res.results || []).map((r) => r.name));
      if (!have.size) have = null; // table missing: let ALTER report it
    } catch { have = null; }
    for (const [, name, def] of columns.filter((c) => c[0] === table)) {
      if (have && have.has(name)) continue;
      try { await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`).run(); } catch (e) {
        if (!/duplicate column|already exists/i.test(e?.message || '')) {
          console.error(`tenancy schema (${table}.${name}):`, e?.message);
        }
      }
    }
  }
}
// P2: the tenancy columns that the switched endpoints filter on (client_id on seven tables, plus the
// run-time-only columns). Same defensive pattern as above; tables that do not exist yet (the lazily
// created showcase and redemption tables on a brand-new database) are skipped and retried on the next
// call, so the answer is only cached once every table was present.
const columnsDone = new WeakSet();
/** Forget that the tenancy columns were complete (ensureRedemptionSchema created tables that were absent when they were checked). */
export function forgetTenancyColumns(db) { columnsDone.delete((db && db[RAW_DB]) || db); }
const OPTIONAL_TABLES = new Set(['redemption_portals', 'redemption_invites']);
async function addColumnsWhereTableExists(db) {
  let complete = true;
  const columns = [...TEN_COLUMNS.filter((c) => c[0] !== 'customers'), ...SHOWCASE_FLAG_COLUMNS];
  for (const table of [...new Set(columns.map((c) => c[0]))]) {
    let have = null;
    try {
      const res = await db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all();
      have = new Set((res.results || []).map((r) => r.name));
    } catch { have = null; }
    if (!have || !have.size) { // table not there yet
      // The redemption tables are created by ensureRedemptionSchema (which adds their client_id itself). On a database
      // that never had them, their absence must not keep this check from being cached: it would re-run on every request.
      if (!OPTIONAL_TABLES.has(table)) complete = false;
      continue;
    }
    for (const [, name, def] of columns.filter((c) => c[0] === table)) {
      if (have.has(name)) continue;
      try { await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`).run(); } catch (e) {
        if (!/duplicate column|already exists/i.test(e?.message || '')) {
          console.error(`tenancy schema (${table}.${name}):`, e?.message);
          complete = false;
        }
      }
    }
  }
  return complete;
}
/**
 * client_id (and the run-time-only) columns of migration 0020 part B, plus the three tables that today
 * exist only because run-time code creates them. No triggers, no data changes, never a backfill.
 */
export function ensureTenancyColumns(db) {
  return runOnce(columnsDone, db, async () => {
      // Fast path: one read when every table, index and column is already there (the normal case in production).
      const cols = [...TEN_COLUMNS.filter((c) => c[0] !== 'customers'), ...SHOWCASE_FLAG_COLUMNS].map((c) => `${c[0]}.${c[1]}`);
      if (await schemaPresent(db, { objects: ddlObjectNames(TEN_RUNTIME_TABLES_DDL), columns: cols })) return true;
      for (const sql of TEN_RUNTIME_TABLES_DDL) await db.prepare(sql).run();
      return addColumnsWhereTableExists(db);
  });
}
// Per-binding cache: previews and tests use several D1 bindings in one isolate.
const schemaDone = new WeakSet();
/** client_users, client_user_invites and customers.sessions_valid_after. No triggers, no data changes. */
export function ensureTenancySchema(db) {
  return runOnce(schemaDone, db, async () => {
      if (await schemaPresent(db, { objects: ddlObjectNames(TEN_TABLES_DDL), columns: RUNTIME_COLUMNS.map((c) => `${c[0]}.${c[1]}`) })) return;
      for (const sql of TEN_TABLES_DDL) await db.prepare(sql).run();
      await tenAddMissingColumns(db, RUNTIME_COLUMNS);
  });
}
