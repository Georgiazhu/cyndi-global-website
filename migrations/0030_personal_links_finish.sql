-- 0030_personal_links_finish.sql — PART C of 2 (verification only; no index, trigger or backfill is needed).
-- Paste ONLY after part B succeeded (all six columns exist). RE-RUNNABLE: it only reads.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- ROLLBACK: none needed. The columns are additive and the previous code ignores them.
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'C portal columns' AS check_name, COUNT(*) AS found, 3 AS expected
  FROM pragma_table_info('redemption_portals') WHERE name IN ('ends_at', 'invite_note', 'max_units_per_person')
UNION ALL
SELECT 'C invite columns', COUNT(*), 3
  FROM pragma_table_info('redemption_invites') WHERE name IN ('revoked_at', 'reminded_at', 'remind_count')
UNION ALL
SELECT 'C invites with a negative reminder count', COUNT(*), 0
  FROM redemption_invites WHERE remind_count < 0;
