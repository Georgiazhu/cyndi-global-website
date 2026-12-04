-- 0021_workflow_documents_columns.sql — PART B of 4 (ALTER TABLE ... ADD COLUMN only).
--
-- *** NOT RE-RUNNABLE AS A WHOLE FILE ***
-- SQLite has no ADD COLUMN IF NOT EXISTS. Paste ONE STATEMENT AT A TIME into D1 Studio.
-- If a statement reports "duplicate column name", that column already exists
-- (the deployed code or an earlier run added it): SKIP it and continue with the next one.
-- This is the only part of migration 0021 that cannot be replayed.
-- Paste A first (0021_workflow_documents.sql); after B run the verification query at the end, then paste C.
-- client_projects.client_id is NOT here: migration 0020 B already added it.
-- Never use `wrangler d1 ... --remote` or `migrations apply`.
-- 1/6  phase of the project: BRIEF, SHOWCASE, SELECTION_CONFIRMED, MOCKUP_APPROVED, ORDER_CONFIRMED, COMPLETED, CANCELLED (checked in code)
ALTER TABLE client_projects ADD COLUMN phase TEXT NOT NULL DEFAULT 'BRIEF';
-- 2/6  step 1: product categories the client asked for (JSON array of showcase_categories ids)
ALTER TABLE client_projects ADD COLUMN categories_json TEXT NOT NULL DEFAULT '[]';
-- 3/6  step 1: expected quantity (whole pieces), optional
ALTER TABLE client_projects ADD COLUMN qty_estimate INTEGER;
-- 4/6  step 1: needed-by date (YYYY-MM-DD), optional
ALTER TABLE client_projects ADD COLUMN needed_by TEXT;
-- 5/6  step 1: free-text budget note
ALTER TABLE client_projects ADD COLUMN budget_note TEXT NOT NULL DEFAULT '';
-- 6/6  set when Cyndi creates the project on behalf of a client (admin user name)
ALTER TABLE client_projects ADD COLUMN created_for TEXT;
-- VERIFICATION (read-only). Run after all 6 statements. found must equal expected.
SELECT 'B client_projects columns' AS check_name, COUNT(*) AS found, 6 AS expected
  FROM pragma_table_info('client_projects')
  WHERE name IN ('phase', 'categories_json', 'qty_estimate', 'needed_by', 'budget_note', 'created_for');
