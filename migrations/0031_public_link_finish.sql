-- 0031_public_link_finish.sql — PART C of 3 (one-address-per-campaign index on the new key, then verification).
-- Paste ONLY after part B succeeded (all six columns exist). RE-RUNNABLE: IF NOT EXISTS, and the checks only read.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- ROLLBACK: DROP INDEX IF EXISTS ux_claims_email_key;  (the old ux_claims_email index stays and still protects old rows)
CREATE UNIQUE INDEX IF NOT EXISTS ux_claims_email_key
  ON redemption_claims(portal_id, email_key) WHERE counts = 1 AND invite_id IS NULL AND email_key IS NOT NULL;
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'C portal columns' AS check_name, COUNT(*) AS found, 4 AS expected
  FROM pragma_table_info('redemption_portals') WHERE name IN ('max_total_units', 'hold_hours', 'notify_on_request', 'signoff')
UNION ALL
SELECT 'C claim columns', COUNT(*), 2
  FROM pragma_table_info('redemption_claims') WHERE name IN ('verified_at', 'email_key')
UNION ALL
SELECT 'C unique index', COUNT(*), 1
  FROM sqlite_master WHERE type = 'index' AND name = 'ux_claims_email_key'
UNION ALL
SELECT 'C check table', COUNT(*), 1
  FROM sqlite_master WHERE type = 'table' AND name = 'redemption_email_checks';
