-- 0020_tenancy_columns.sql — PART B of 4 (ALTER TABLE ... ADD COLUMN only).
--
-- *** NOT RE-RUNNABLE AS A WHOLE FILE ***
-- SQLite has no ADD COLUMN IF NOT EXISTS. Paste ONE STATEMENT AT A TIME into D1 Studio.
-- If a statement reports "duplicate column name", that column already exists
-- (the deployed code or an earlier run added it): SKIP it and continue with the next one.
-- This is the only part of migration 0020 that cannot be replayed.
-- Paste A first (0020_tenancy.sql); after B run the verification query at the end, then paste C.
-- Never use `wrangler d1 ... --remote` or `migrations apply`.
-- 1/12  customers: session revocation. Sessions issued before this millisecond timestamp stop working.
ALTER TABLE customers ADD COLUMN sessions_valid_after INTEGER;
-- 2/12  showcase_products: which client owns the product (NULL until part C assigns HRT)
ALTER TABLE showcase_products ADD COLUMN client_id INTEGER;
-- 3/12  showcase_categories
ALTER TABLE showcase_categories ADD COLUMN client_id INTEGER;
-- 4/12  client_projects
ALTER TABLE client_projects ADD COLUMN client_id INTEGER;
-- 5/12  client_showcase_pools
ALTER TABLE client_showcase_pools ADD COLUMN client_id INTEGER;
-- 6/12  orders
ALTER TABLE orders ADD COLUMN client_id INTEGER;
-- 7/12  redemption_portals
ALTER TABLE redemption_portals ADD COLUMN client_id INTEGER;
-- 8/12  redemption_invites
ALTER TABLE redemption_invites ADD COLUMN client_id INTEGER;
-- 9/12  orders.project_no: today only added by runtime code (dashboard.js); usually "duplicate column name" = skip
ALTER TABLE orders ADD COLUMN project_no TEXT;
-- 10/12 showcase_products.spec: today only added by runtime code (api/showcase.js); usually "duplicate column name" = skip
ALTER TABLE showcase_products ADD COLUMN spec TEXT;
-- 11/12 showcase_products.moq: same
ALTER TABLE showcase_products ADD COLUMN moq INTEGER;
-- 12/12 showcase_products.lead_time: same
ALTER TABLE showcase_products ADD COLUMN lead_time INTEGER;
-- VERIFICATION (read-only). Run after all 12 statements. Every row must have found = expected.
-- (D1 allows at most 5 terms in one compound SELECT, so the checks are grouped.)
SELECT 'B customers columns' AS check_name, COUNT(*) AS found, 1 AS expected
  FROM pragma_table_info('customers') WHERE name = 'sessions_valid_after'
UNION ALL
SELECT 'B showcase_products and showcase_categories columns', (
    SELECT COUNT(*) FROM pragma_table_info('showcase_products') WHERE name IN ('client_id', 'spec', 'moq', 'lead_time')
  ) + (
    SELECT COUNT(*) FROM pragma_table_info('showcase_categories') WHERE name = 'client_id'
  ), 5
UNION ALL
SELECT 'B client_projects and client_showcase_pools columns', (
    SELECT COUNT(*) FROM pragma_table_info('client_projects') WHERE name = 'client_id'
  ) + (
    SELECT COUNT(*) FROM pragma_table_info('client_showcase_pools') WHERE name = 'client_id'
  ), 2
UNION ALL
SELECT 'B orders columns', COUNT(*), 2
  FROM pragma_table_info('orders') WHERE name IN ('client_id', 'project_no')
UNION ALL
SELECT 'B redemption_portals and redemption_invites columns', (
    SELECT COUNT(*) FROM pragma_table_info('redemption_portals') WHERE name = 'client_id'
  ) + (
    SELECT COUNT(*) FROM pragma_table_info('redemption_invites') WHERE name = 'client_id'
  ), 2;
