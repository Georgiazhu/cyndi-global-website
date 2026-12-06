-- reset-local-showcase-tables.sql
-- LOCAL DATABASES ONLY (the owner's local D1 under .wrangler, or a scratch copy). NEVER paste this into production:
-- production never had these tables (migration 0021 was never applied there).
--
-- Why: an earlier draft of migration 0021 created project_showcases WITH versions (id, version, superseded...) and
-- selection_sheets WITH a showcase_id column. The next draft (2026-11-26) kept selection_sheets versioned (id, version,
-- 'superseded', lines keyed by sheet_id). Since D27 (2026-11-27) there is ONE selection sheet row per project (primary key
-- project_no, revision, no versions) and lines are keyed by project_no. Since D32 (2026-11-27) the mockups are ONE row per product
-- (`mockups`, which also binds to (selection_revision, selection_hash)) and mockup_versions no longer exists. The same reset fixes every
-- one of those old shapes. CREATE TABLE IF NOT EXISTS does not change a table that already exists,
-- so a local database that ran that draft keeps the old shape and the new code reports SCHEMA_OUTDATED.
--
-- What it does: drops the tables of the old shape and everything that hangs on them (their indexes and their 0021b / 0021c
-- triggers go with them). It DOES delete the local test rows of: project_showcase_items, project_showcases,
-- selection_sheet_lines, selection_sheets, mockups, mockup_files, mockup_comments (and the old mockup_versions). It does NOT touch
-- client_projects (its 0021 B columns stay), project_assets, products, customers, orders, inventory or audit_log.
-- (To reset ONLY the mockup tables and keep the Showcases and selection sheets: scripts/reset-local-mockup-tables.sql.)
--
-- After it, in this order: paste migrations/0021_workflow_documents.sql (A, whole file), then
-- migrations/0021b_workflow_documents_after_deploy.sql (D, whole file), then migrations/0021c_mockups_after_deploy.sql,
-- then the product-level Shortlist: 0025_product_shortlist.sql, 0025_product_shortlist_copy.sql, 0025_product_shortlist_finish.sql.
-- B and C do not need to run again.
-- Run with the local D1 only, for example:
--   ~/.nvm/versions/node/v20.19.3/bin/wrangler d1 execute <your-database-name> --local --file scripts/reset-local-showcase-tables.sql
-- (children first, so no foreign key is violated)
DROP TRIGGER IF EXISTS trg_gate1_mockup;
DROP TABLE IF EXISTS mockup_files;
DROP TABLE IF EXISTS mockup_comments;
DROP TABLE IF EXISTS mockups;
DROP TABLE IF EXISTS mockup_versions;
DROP TABLE IF EXISTS selection_sheet_lines;
DROP TABLE IF EXISTS selection_sheet_lines_v2;
DROP TABLE IF EXISTS selection_line_archive;
DROP TABLE IF EXISTS selection_sheets;
DROP TABLE IF EXISTS project_showcase_items;
DROP TABLE IF EXISTS project_showcases;
