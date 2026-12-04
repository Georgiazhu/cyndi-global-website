-- 0022_mockup_images_columns.sql — PART B of 4 (ALTER TABLE ... ADD COLUMN only).
--
-- *** NOT RE-RUNNABLE AS A WHOLE FILE ***
-- SQLite has no ADD COLUMN IF NOT EXISTS. Paste ONE STATEMENT AT A TIME into D1 Studio.
-- If a statement reports "duplicate column name", that column already exists
-- (the deployed code or an earlier run added it): SKIP it and continue with the next one.
-- Paste A first (0022_mockup_images.sql); after B run the verification query at the end, then paste C.
-- Never use `wrangler d1 ... --remote` or `migrations apply`.
-- 1/2  order of a design's images inside one round (1 = main image). Backfilled by part C.
ALTER TABLE mockup_files ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
-- 2/2  'comment' (normal) or 'return' (the reason of a returned design); the value is checked in code
ALTER TABLE mockup_comments ADD COLUMN kind TEXT NOT NULL DEFAULT 'comment';
-- VERIFICATION (read-only). Run after both statements. found must equal expected.
SELECT 'B new columns' AS check_name,
  (SELECT COUNT(*) FROM pragma_table_info('mockup_files') WHERE name = 'position')
  + (SELECT COUNT(*) FROM pragma_table_info('mockup_comments') WHERE name = 'kind') AS found, 2 AS expected;
