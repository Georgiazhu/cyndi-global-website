-- 0030_personal_links_columns.sql — PART B of 2 (ALTER TABLE ... ADD COLUMN only). There is no part A: no new table.
--
-- *** NOT RE-RUNNABLE AS A WHOLE FILE ***
-- SQLite has no ADD COLUMN IF NOT EXISTS. Paste ONE STATEMENT AT A TIME into D1 Studio.
-- If a statement reports "duplicate column name", that column already exists (the deployed code or an earlier run added it):
-- SKIP it and continue with the next one. After B run the verification, then paste C (0030_personal_links_finish.sql).
-- Never use `wrangler d1 ... --remote` or `migrations apply`.
-- Existing rows are not rewritten: the new columns stay NULL, and remind_count stays 0.
-- 1/6  the last day the personal links of this campaign work (end of that day, UTC, as an ISO timestamp; NULL = no deadline)
ALTER TABLE redemption_portals ADD COLUMN ends_at TEXT;
-- 2/6  the short plain-text message of the client that is quoted in the invitation e-mail (300 characters, no links)
ALTER TABLE redemption_portals ADD COLUMN invite_note TEXT;
-- 3/6  the most units one person may order in total across all products (NULL = only the per-product limits apply)
ALTER TABLE redemption_portals ADD COLUMN max_units_per_person INTEGER;
-- 4/6  when the client revoked this person's link (NULL = not revoked)
ALTER TABLE redemption_invites ADD COLUMN revoked_at TEXT;
-- 5/6  when the last reminder was sent to this person (NULL = no reminder yet)
ALTER TABLE redemption_invites ADD COLUMN reminded_at TEXT;
-- 6/6  how many reminders were sent to this person (at most 2)
ALTER TABLE redemption_invites ADD COLUMN remind_count INTEGER NOT NULL DEFAULT 0;
-- VERIFICATION (read-only). Run after the six statements. found must equal expected.
SELECT 'B new columns' AS check_name, COUNT(*) AS found, 6 AS expected
  FROM (SELECT name FROM pragma_table_info('redemption_portals') WHERE name IN ('ends_at', 'invite_note', 'max_units_per_person')
        UNION ALL SELECT name FROM pragma_table_info('redemption_invites') WHERE name IN ('revoked_at', 'reminded_at', 'remind_count'))
UNION ALL
SELECT 'B invites already revoked or reminded', COUNT(*), 0
  FROM redemption_invites WHERE revoked_at IS NOT NULL OR reminded_at IS NOT NULL OR remind_count <> 0;
