-- 0026_order_price_offers_columns.sql — PART B of 3 (ALTER TABLE ... ADD COLUMN only).
--
-- *** NOT RE-RUNNABLE AS A WHOLE FILE ***
-- SQLite has no ADD COLUMN IF NOT EXISTS. Paste ONE STATEMENT AT A TIME into D1 Studio.
-- If a statement reports "duplicate column name", that column already exists (the deployed code or an earlier run added it):
-- SKIP it and continue with the next one. Paste A first (0026_order_price_offers.sql); after B run the verification, then paste C.
-- Never use `wrangler d1 ... --remote` or `migrations apply`.
-- 1/3  price state: fixed (orders placed before this flow, price is final as it is) | estimate | offered | questioned | accepted
ALTER TABLE orders ADD COLUMN price_state TEXT NOT NULL DEFAULT 'fixed';
-- 2/3  shipping charge set by Cyndi; NULL = to be confirmed
ALTER TABLE orders ADD COLUMN shipping_charge REAL;
-- 3/3  number of the latest offer (0 = none yet)
ALTER TABLE orders ADD COLUMN price_version INTEGER NOT NULL DEFAULT 0;
-- VERIFICATION (read-only). Run after the three statements. found must equal expected.
SELECT 'B new columns' AS check_name, COUNT(*) AS found, 3 AS expected
  FROM pragma_table_info('orders') WHERE name IN ('price_state', 'shipping_charge', 'price_version');
