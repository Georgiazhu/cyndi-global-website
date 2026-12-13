-- 0031_public_link_columns.sql — PART B of 3 (ALTER TABLE ... ADD COLUMN only).
--
-- *** NOT RE-RUNNABLE AS A WHOLE FILE ***
-- SQLite has no ADD COLUMN IF NOT EXISTS. Paste ONE STATEMENT AT A TIME into D1 Studio, after part A (0031_public_link_tables.sql).
-- If a statement reports "duplicate column name", that column already exists (the deployed code or an earlier run added it):
-- SKIP it and continue with the next one. After B run the verification, then paste C (0031_public_link_finish.sql).
-- Never use `wrangler d1 ... --remote` or `migrations apply`.
-- Existing rows are not rewritten: the new columns stay NULL (notify_on_request stays 1).
-- 1/6  the most units the whole campaign may reserve (NULL = no cap on units)
ALTER TABLE redemption_portals ADD COLUMN max_total_units INTEGER;
-- 2/6  how many hours a waiting request holds its stock (72, 168 or 336; NULL = the old default)
ALTER TABLE redemption_portals ADD COLUMN hold_hours INTEGER;
-- 3/6  1 = e-mail the members who may approve when a request arrives, 0 = do not
ALTER TABLE redemption_portals ADD COLUMN notify_on_request INTEGER NOT NULL DEFAULT 1;
-- 4/6  when the requester proved the e-mail address (NULL = not verified, e.g. requests made before this change)
ALTER TABLE redemption_claims ADD COLUMN verified_at TEXT;
-- 5/6  the normalised duplicate key of the address (lowercase, no +tag, no dots for gmail); NULL on old rows
ALTER TABLE redemption_claims ADD COLUMN email_key TEXT;
-- 6/6  the campaign's e-mail sign-off (plain text, up to 80 characters; NULL = no sign-off line)
ALTER TABLE redemption_portals ADD COLUMN signoff TEXT;
-- VERIFICATION (read-only). Run after the six statements. found must equal expected.
SELECT 'B new columns' AS check_name, COUNT(*) AS found, 6 AS expected
  FROM (SELECT name FROM pragma_table_info('redemption_portals') WHERE name IN ('max_total_units', 'hold_hours', 'notify_on_request', 'signoff')
        UNION ALL SELECT name FROM pragma_table_info('redemption_claims') WHERE name IN ('verified_at', 'email_key'));
