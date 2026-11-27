-- 0020_tenancy.sql — PART A of 4 (tables and their own indexes).
-- S2 / P1: the client tier (user-permission-design.md §4.2, §4.3).
-- Paste order (workflow-redesign.md §13.3):  A  ->  B (ONE STATEMENT AT A TIME)  ->  C  ->  deploy code  ->  D (0020b).
-- Mirrors functions/_lib/tenancy-schema.js (TEN_TABLES_DDL, TEN_RUNTIME_TABLES_DDL); the functions create the
-- same tables defensively, so pasting this is safe either way.
--
-- RE-RUNNABLE: every statement is CREATE ... IF NOT EXISTS. Paste the whole file into D1 Studio.
-- Contains NO triggers, so the code that is live today keeps working after this part.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- One row per client account. The account belongs to exactly one client. A customer account with NO row
-- here (every public sign-up) has no capability at all.
CREATE TABLE IF NOT EXISTS client_users (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
  client_id   INTEGER NOT NULL REFERENCES clients(id),
  role        TEXT NOT NULL CHECK (role IN ('client_admin','client_buyer','client_designer','client_viewer','client_shared')),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  expires_at  TEXT,
  invited_by  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_client_users_client ON client_users(client_id, status);
-- Invitations and access resets. Only the SHA-256 of the 32-byte token is stored.
-- 'client_shared' is not allowed in role: an invitation can never hand out the transitional role.
CREATE TABLE IF NOT EXISTS client_user_invites (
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
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_cui_pending
  ON client_user_invites(client_id, email_norm, kind) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_cui_client ON client_user_invites(client_id, status, created_at);
-- Tables that exist today only because runtime code creates them (dashboard.js, project-activity.js,
-- client-showcase.js). Same final shape, so a fresh database has the tables part B alters.
-- On production they already exist and these statements change nothing.
CREATE TABLE IF NOT EXISTS client_projects (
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
);
CREATE INDEX IF NOT EXISTS idx_client_projects_user ON client_projects(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS client_project_activity (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  project_no    TEXT NOT NULL,
  actor         TEXT NOT NULL,
  actor_role    TEXT NOT NULL DEFAULT 'admin',
  action        TEXT NOT NULL,
  detail        TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cpa_project ON client_project_activity(project_no, id DESC);
CREATE TABLE IF NOT EXISTS client_showcase_pools (
  customer_id TEXT PRIMARY KEY,
  product_ids_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
-- The old single-row page settings (migration 0010; unchanged here) and their per-client replacement: the
-- Showcase page title, project name, date and recipients are filtered by client_id (spec §5.4). Part C copies
-- the old row to HRT.
CREATE TABLE IF NOT EXISTS showcase_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1), data_json TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS showcase_meta_client (
  client_id  INTEGER PRIMARY KEY REFERENCES clients(id),
  data_json  TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'A tables' AS check_name, COUNT(*) AS found, 7 AS expected
  FROM sqlite_master
  WHERE type = 'table' AND name IN ('client_users', 'client_user_invites', 'client_projects',
    'client_project_activity', 'client_showcase_pools', 'showcase_meta', 'showcase_meta_client')
UNION ALL
SELECT 'A indexes', COUNT(*), 5
  FROM sqlite_master
  WHERE type = 'index' AND name IN ('idx_client_users_client', 'ux_cui_pending', 'idx_cui_client',
    'idx_client_projects_user', 'idx_cpa_project');
