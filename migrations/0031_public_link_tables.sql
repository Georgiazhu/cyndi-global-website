-- 0031_public_link_tables.sql — PART A of 3 (new table for the e-mail check of the Public link).
-- Paste order: A -> B (0031_public_link_columns.sql, ONE STATEMENT AT A TIME) -> C (0031_public_link_finish.sql).
-- RE-RUNNABLE: CREATE ... IF NOT EXISTS. Additive: nothing is dropped, renamed or rewritten; the code that is live today keeps working.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- Data minimisation: the table holds NO e-mail address and NO plain code. email_key is a keyed hash of the normalised address and the
-- campaign; code_hash and ticket_hash are salted hashes. Rows are deleted lazily after two days.
-- Mirrors functions/_lib/redemption-schema.js; tests/migration-0031.test.mjs compares both.
CREATE TABLE IF NOT EXISTS redemption_email_checks (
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
);
CREATE INDEX IF NOT EXISTS idx_email_checks_portal_key ON redemption_email_checks(portal_id, email_key);
-- VERIFICATION (read-only). found must equal expected.
SELECT 'A table' AS check_name, COUNT(*) AS found, 1 AS expected
  FROM sqlite_master WHERE type = 'table' AND name = 'redemption_email_checks'
UNION ALL
SELECT 'A index', COUNT(*), 1
  FROM sqlite_master WHERE type = 'index' AND name = 'idx_email_checks_portal_key';
