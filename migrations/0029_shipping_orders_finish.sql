-- 0029_shipping_orders_finish.sql — PART C of 2 (the unique index and the verification).
-- Paste ONLY after part B succeeded (both columns exist). RE-RUNNABLE: IF NOT EXISTS.
-- One request key per company: a second click with the same key cannot create a second order.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- ROLLBACK: DROP INDEX IF EXISTS ux_orders_request_key;
CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_request_key ON orders(client_id, request_key) WHERE request_key IS NOT NULL;
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'C unique index' AS check_name, COUNT(*) AS found, 1 AS expected
  FROM sqlite_master WHERE type = 'index' AND name = 'ux_orders_request_key'
UNION ALL
SELECT 'C orders with a key but no company', COUNT(*), 0
  FROM orders WHERE request_key IS NOT NULL AND client_id IS NULL;
