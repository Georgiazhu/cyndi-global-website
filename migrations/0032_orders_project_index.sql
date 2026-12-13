-- 0032_orders_project_index.sql — ONE part (an index only; no table, column, trigger or backfill).
-- Why: the project pages read the orders of one project (client_id + project_no on the Portal, project_no alone on the admin side).
-- Only orders.client_id is indexed today, so those reads scan every order of the company (or of everyone). This index lets them go straight to the project.
-- Paste order: after 0031 (all three parts). Paste this whole file once. It is safe before or after the matching code deploy: the code does not need the index to be correct, only to be fast.
-- RE-RUNNABLE: IF NOT EXISTS; a second run changes nothing. It reads no row and writes only the index.
-- ROLLBACK (only if ever needed): DROP INDEX IF EXISTS idx_orders_project;  Nothing else depends on it.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
CREATE INDEX IF NOT EXISTS idx_orders_project ON orders(project_no, client_id);
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'orders project index' AS check_name, COUNT(*) AS found, 1 AS expected
  FROM sqlite_master WHERE type = 'index' AND name = 'idx_orders_project' AND tbl_name = 'orders';
