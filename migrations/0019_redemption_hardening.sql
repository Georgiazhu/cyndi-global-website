-- 0019_redemption_hardening.sql — PART A of 4 (tables and their own indexes).
-- S1: M3/M4 hardening (claims, throttle, email outbox, audit log, batch guard).
-- Paste order (workflow-redesign.md §13.3):  A  ->  B (ONE STATEMENT AT A TIME)  ->  C  ->  deploy code  ->  D.
-- Mirrors functions/_lib/redemption-schema.js (RDX_TABLES_DDL); the functions create the same
-- tables defensively, so pasting this is safe either way.
--
-- RE-RUNNABLE: every statement is CREATE ... IF NOT EXISTS. Paste the whole file into D1 Studio.
-- Contains NO triggers, so the code that is live today keeps working after this part.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.

-- Always-empty sentinel table. A batch statement
--   INSERT INTO batch_guard(ok) SELECT 0 WHERE NOT COALESCE((<condition>), 0)
-- fails the CHECK when <condition> is false or NULL, which rolls the whole D1 batch back.
CREATE TABLE IF NOT EXISTS batch_guard (
  ok INTEGER NOT NULL CONSTRAINT batch_guard_ok CHECK (ok = 1)
);

-- One row per redemption order: races, idempotency, one-order-per-link / per-email, total cap.
-- No FK to orders on purpose: the claim is written before the order row inside one batch.
CREATE TABLE IF NOT EXISTS redemption_claims (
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
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_claims_idem
  ON redemption_claims(portal_id, idem_key);
CREATE UNIQUE INDEX IF NOT EXISTS ux_claims_invite
  ON redemption_claims(invite_id) WHERE counts = 1 AND invite_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_claims_email
  ON redemption_claims(portal_id, email_norm) WHERE counts = 1 AND invite_id IS NULL AND email_norm IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_claims_portal
  ON redemption_claims(portal_id, counts);

-- Fixed-window counters for public endpoints (per IP hash, per portal, per day mail caps).
CREATE TABLE IF NOT EXISTS redemption_throttle (
  key          TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL,
  PRIMARY KEY (key, window_start)
);
CREATE INDEX IF NOT EXISTS idx_throttle_window
  ON redemption_throttle(window_start);

-- One row per recipient notice (receipt / approved / rejected / shipped); UNIQUE stops duplicates.
CREATE TABLE IF NOT EXISTS email_outbox (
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
);
CREATE INDEX IF NOT EXISTS idx_outbox_status
  ON email_outbox(status, created_at);

-- Authoritative audit trail (workflow-redesign.md §11.1). No emails or addresses in the JSON columns.
CREATE TABLE IF NOT EXISTS audit_log (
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
);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id, at);
CREATE INDEX IF NOT EXISTS idx_audit_client ON audit_log(client_id, at);

-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'A tables' AS check_name, COUNT(*) AS found, 5 AS expected
  FROM sqlite_master
  WHERE type = 'table' AND name IN ('batch_guard', 'redemption_claims', 'redemption_throttle', 'email_outbox', 'audit_log')
UNION ALL
SELECT 'A indexes', COUNT(*), 8
  FROM sqlite_master
  WHERE type = 'index' AND name IN ('ux_claims_idem', 'ux_claims_invite', 'ux_claims_email', 'idx_claims_portal',
    'idx_throttle_window', 'idx_outbox_status', 'idx_audit_entity', 'idx_audit_client');
