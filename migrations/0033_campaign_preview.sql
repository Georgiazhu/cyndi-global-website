-- 0033_campaign_preview.sql — ONE file, two small parts. Campaign PREVIEW replaces the old TEST status.
-- Part 1: new table redemption_previews (preview links of a campaign: only a SHA-256 hash of the token is stored, 7 days).
-- Part 2: data only. Every campaign that is still in the retired status 'TEST' goes back to 'DRAFT'. The orders.is_test and
--         redemption_invites.is_test columns stay (old test rows stay as they are and are still refused for shipping).
-- Paste order: after 0032. Paste this whole file once. It is safe before or after the matching code deploy: the code reads a
-- leftover 'TEST' status as DRAFT and creates the table itself when it is missing.
-- RE-RUNNABLE: CREATE ... IF NOT EXISTS, and the UPDATE only touches rows that are still 'TEST'; a second run changes nothing.
-- Mirrors functions/_lib/redemption-schema.js; tests/migration-0033.test.mjs compares both.
-- ROLLBACK (only if ever needed): DROP TABLE IF EXISTS redemption_previews;  The TEST -> DRAFT change is not reversed (no data was lost).
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
CREATE TABLE IF NOT EXISTS redemption_previews (
  id         TEXT PRIMARY KEY,
  portal_id  TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  issued_by  TEXT NOT NULL,
  client_id  INTEGER,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_previews_portal ON redemption_previews(portal_id, expires_at);
UPDATE redemption_portals SET status = 'DRAFT' WHERE status = 'TEST';
-- VERIFICATION (read-only). found must equal expected.
SELECT 'preview table' AS check_name, COUNT(*) AS found, 1 AS expected
  FROM sqlite_master WHERE type = 'table' AND name = 'redemption_previews'
UNION ALL
SELECT 'preview index', COUNT(*), 1
  FROM sqlite_master WHERE type = 'index' AND name = 'idx_previews_portal'
UNION ALL
SELECT 'campaigns still in TEST', COUNT(*), 0
  FROM redemption_portals WHERE status = 'TEST';
