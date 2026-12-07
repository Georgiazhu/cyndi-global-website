-- 0028_stock_receipts_columns.sql — PART B of 3 (ALTER TABLE ... ADD COLUMN only).
--
-- *** NOT RE-RUNNABLE AS A WHOLE FILE ***
-- SQLite has no ADD COLUMN IF NOT EXISTS. Paste ONE STATEMENT AT A TIME into D1 Studio.
-- If a statement reports "duplicate column name", that column already exists (the deployed code or an earlier run added it):
-- SKIP it and continue with the next one. Paste A first (0028_stock_receipts.sql); after B run the verification, then paste C.
-- Never use `wrangler d1 ... --remote` or `migrations apply`.
-- Existing rows are not rewritten: every old movement keeps receipt_id NULL, every old stock row gets catalog_hidden = 0.
-- 1/2  the receipt a stock movement belongs to (NULL for every movement that is not a receipt)
ALTER TABLE inventory_movements ADD COLUMN receipt_id INTEGER;
-- 2/2  1 = this stock row was created by a receipt: its stock is not shown in the Catalog or Showcase. Every existing row stays 0.
ALTER TABLE inventory ADD COLUMN catalog_hidden INTEGER NOT NULL DEFAULT 0;
-- VERIFICATION (read-only). Run after the two statements. found must equal expected.
SELECT 'B new columns' AS check_name, COUNT(*) AS found, 2 AS expected
  FROM (SELECT name FROM pragma_table_info('inventory_movements') WHERE name = 'receipt_id'
        UNION ALL SELECT name FROM pragma_table_info('inventory') WHERE name = 'catalog_hidden')
UNION ALL
SELECT 'B stock rows already hidden', COUNT(*), 0
  FROM inventory WHERE catalog_hidden <> 0;
