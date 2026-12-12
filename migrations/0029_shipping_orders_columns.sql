-- 0029_shipping_orders_columns.sql — PART B of 2 (ALTER TABLE ... ADD COLUMN only). There is no part A: no new table.
--
-- *** NOT RE-RUNNABLE AS A WHOLE FILE ***
-- SQLite has no ADD COLUMN IF NOT EXISTS. Paste ONE STATEMENT AT A TIME into D1 Studio.
-- If a statement reports "duplicate column name", that column already exists (the deployed code or an earlier run added it):
-- SKIP it and continue with the next one. After B run the verification, then paste C (0029_shipping_orders_finish.sql).
-- Never use `wrangler d1 ... --remote` or `migrations apply`.
-- Existing rows are not rewritten: both columns stay NULL (NULL = "not created through the Shipping order page").
-- 1/2  the idempotency key of one "Generate shipping order" click (a repeat with the same key returns the first order)
ALTER TABLE orders ADD COLUMN request_key TEXT;
-- 2/2  the client's own reference for the shipping order (optional, 60 characters)
ALTER TABLE orders ADD COLUMN client_ref TEXT;
-- VERIFICATION (read-only). Run after the two statements. found must equal expected.
SELECT 'B new columns' AS check_name, COUNT(*) AS found, 2 AS expected
  FROM (SELECT name FROM pragma_table_info('orders') WHERE name IN ('request_key', 'client_ref'));
