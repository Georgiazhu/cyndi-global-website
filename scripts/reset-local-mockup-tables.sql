-- reset-local-mockup-tables.sql
-- LOCAL DATABASES ONLY (your local D1 under .wrangler, or a scratch copy). NEVER paste this into production:
-- production never had the mockup tables (migration 0021 was never applied there).
--
-- Why: migration 0021 A was changed in place on 2026-11-27 (D32, D33). The earlier copy created `mockup_versions` (one row per
-- project and version), and `mockup_files` / `mockup_comments` pointing at it with a column `mockup_version_id`. The new shape is
-- ONE `mockups` row per (project, product), `mockup_files.mockup_id`, `mockup_comments.mockup_id`. CREATE TABLE IF NOT EXISTS does not
-- change a table that already exists, so a local database that ran the earlier copy keeps the old tables: the mockup functions
-- (functions/_lib/mockups.js) answer SCHEMA_OUTDATED, and the verification query of 0021 A reports "leftover old-shape" (must be 0).
--
-- What it does: drops ONLY the mockup tables and everything that hangs on them (their indexes and triggers go with the tables):
-- mockup_files, mockup_comments, mockups, mockup_versions. It DOES delete their local rows. It does NOT touch the Showcases,
-- selection sheets and lines, client_projects, project_assets (same shape as before), products, customers, orders, inventory or audit_log.
-- The old trigger trg_gate1_mockup (it sat on mockup_versions) is dropped explicitly as well, so the new one can be created.
--
-- Run it with the LOCAL database only (your wrangler binary; never --remote):
--   ~/.nvm/versions/node/v20.19.3/bin/wrangler d1 execute <your-database-name> --local --file scripts/reset-local-mockup-tables.sql
-- Then, in this order (all LOCAL):
--   1. migrations/0021_workflow_documents.sql            (A, whole file; creates the new mockup tables; the verification rows must all match)
--   2. migrations/0021b_workflow_documents_after_deploy.sql  (whole file; installs trg_gate1_mockup on `mockups`; found = 11)
--   3. migrations/0021c_mockups_after_deploy.sql          (whole file; the state-machine and file triggers; found = 10)
--   4. scripts/backfill-local-mockup-todos.sql  (optional: a `todo` mockup for every product of the selection sheets that
--      were confirmed BEFORE this change, so the demo data has something for Cyndi to design)
-- B and C do not need to run again. Running this file twice is harmless.
DROP TRIGGER IF EXISTS trg_gate1_mockup;
DROP TABLE IF EXISTS mockup_files;
DROP TABLE IF EXISTS mockup_comments;
DROP TABLE IF EXISTS mockups;
DROP TABLE IF EXISTS mockup_versions;
