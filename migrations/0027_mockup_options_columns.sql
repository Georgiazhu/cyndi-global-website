-- 0027_mockup_options_columns.sql — PART B of 4 (ALTER TABLE ... ADD COLUMN only).
--
-- *** NOT RE-RUNNABLE AS A WHOLE FILE ***
-- SQLite has no ADD COLUMN IF NOT EXISTS. Paste ONE STATEMENT AT A TIME into D1 Studio.
-- If a statement reports "duplicate column name", that column already exists (the deployed code or an earlier run added it):
-- SKIP it and continue with the next one. Paste A first; after B run the verification query, then paste C.
-- Never use `wrangler d1 ... --remote` or `migrations apply`.
-- 1/4  the option a design image belongs to (NULL only for files written before this migration; part C fills it)
ALTER TABLE mockup_files ADD COLUMN option_id INTEGER;
-- 2/4  the option the client picked ("approved" now means: an option is picked)
ALTER TABLE mockups ADD COLUMN picked_option_id INTEGER;
-- 3/4  who picked it (customers.id)
ALTER TABLE mockups ADD COLUMN picked_by INTEGER;
-- 4/4  when
ALTER TABLE mockups ADD COLUMN picked_at TEXT;
-- VERIFICATION (read-only). Run after the four statements. found must equal expected.
SELECT 'B new columns' AS check_name,
  (SELECT COUNT(*) FROM pragma_table_info('mockup_files') WHERE name = 'option_id')
  + (SELECT COUNT(*) FROM pragma_table_info('mockups') WHERE name IN ('picked_option_id', 'picked_by', 'picked_at')) AS found, 4 AS expected;
