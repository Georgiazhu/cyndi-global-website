-- 0021b_workflow_documents_after_deploy.sql — PART D of 4 (triggers). PASTE AFTER THE NEW CODE IS LIVE.
-- Order: A -> B (one statement at a time) -> C -> deploy the S3a code and check it -> D (this file).
-- RE-RUNNABLE: every statement is CREATE TRIGGER IF NOT EXISTS. Paste the whole file into D1 Studio.
-- The functions never create triggers (functions/_lib/selection-schema.js); only this file does.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
--
-- These triggers are the back-stop of workflow-redesign.md §5 and §6. The code (functions/_lib/selection.js)
-- already enforces every rule in SQL conditions and guard statements, so it does not depend on them; they
-- catch the other ways in (D1 Studio, a later endpoint that forgets a check). Error texts are stable codes.
-- LOCAL database that ran an earlier copy of this file: trg_gate1_mockup used to sit on the table mockup_versions. Dropping that
-- table (scripts/reset-local-mockup-tables.sql) drops the old trigger with it, so the new one below can be created.
--
-- Gate 1 (§5): `mockups` is created by 0021 A and confirmSheet (selection.js) writes it from S3a on: in the same batch that
-- confirms the sheet it creates one `todo` mockup per product (D33). Same predicate as gate1ConditionSql() in selection.js.
-- Selection sheet model (D27): ONE row per project, states draft and confirmed, revision + content_hash.
-- The mockup state-machine and freeze triggers (S3b) are NOT in this file: they are in 0021c_mockups_after_deploy.sql.
-- ---------------------------------------------------------------------------------------------
-- Gate 1: a mockup can only exist for a project whose selection sheet is CONFIRMED, bound to exactly the revision and
-- content hash it records (D27: one sheet per project), and only for a product that is on the sheet (D32, D33).
-- The auto-created `todo` rows of confirmSheet are inserted AFTER the sheet row became 'confirmed' in the same batch,
-- so this trigger sees the confirmed state (an INSERT placed before the UPDATE would be refused).
CREATE TRIGGER IF NOT EXISTS trg_gate1_mockup
BEFORE INSERT ON mockups
WHEN NOT EXISTS (
  SELECT 1 FROM selection_sheets s
  WHERE s.project_no = NEW.project_no AND s.status = 'confirmed'
    AND s.revision = NEW.selection_revision AND s.content_hash = NEW.selection_hash
    AND EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = NEW.project_no AND l.product_id = NEW.product_id))
BEGIN SELECT RAISE(ABORT, 'GATE1_NOT_CONFIRMED'); END;
-- Selection sheets (one row per project, D27): identity never changes.
CREATE TRIGGER IF NOT EXISTS trg_selection_sheets_identity
BEFORE UPDATE OF project_no, client_id, created_by, created_at ON selection_sheets
WHEN NEW.project_no IS NOT OLD.project_no OR NEW.client_id IS NOT OLD.client_id
  OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IDENTITY_IMMUTABLE'); END;
-- Selection sheets: the only edges are draft -> draft (same revision: editing, touching updated_at), draft -> confirmed
-- (revision + 1) and confirmed -> draft (the reopen: revision + 1, confirmation fields cleared). A confirmed row can
-- change nothing else, and the revision never goes down or skips.
CREATE TRIGGER IF NOT EXISTS trg_selection_sheets_edges
BEFORE UPDATE ON selection_sheets
WHEN NOT (
  (OLD.status = 'draft' AND NEW.status = 'draft' AND NEW.revision IS OLD.revision)
  OR (OLD.status = 'draft' AND NEW.status = 'confirmed' AND NEW.revision = OLD.revision + 1)
  OR (OLD.status = 'confirmed' AND NEW.status = 'draft' AND NEW.revision = OLD.revision + 1
    AND NEW.content_hash IS NULL AND NEW.confirmed_by IS NULL AND NEW.confirmed_at IS NULL AND NEW.confirmed_ip_hash IS NULL)
)
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IMMUTABLE'); END;
-- Selection sheets: an empty sheet cannot be confirmed.
CREATE TRIGGER IF NOT EXISTS trg_selection_sheets_confirm_needs_lines
BEFORE UPDATE OF status ON selection_sheets
WHEN OLD.status = 'draft' AND NEW.status = 'confirmed'
  AND NOT EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = OLD.project_no)
BEGIN SELECT RAISE(ABORT, 'EMPTY_SHEET'); END;
-- Selection sheets: only a draft can be deleted.
CREATE TRIGGER IF NOT EXISTS trg_selection_sheets_no_delete
BEFORE DELETE ON selection_sheets
WHEN OLD.status <> 'draft'
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IMMUTABLE'); END;
-- Selection sheet lines: frozen while the sheet is not a draft (insert, update, delete). A reopen changes the status
-- first (same batch), so editing becomes possible only once the row really is a draft.
-- UPDATE and DELETE compare with <>, so a line that disappears together with its draft sheet is allowed.
CREATE TRIGGER IF NOT EXISTS trg_selection_lines_frozen_ins
BEFORE INSERT ON selection_sheet_lines
WHEN (SELECT status FROM selection_sheets WHERE project_no = NEW.project_no) IS NOT 'draft'
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_selection_lines_frozen_upd
BEFORE UPDATE ON selection_sheet_lines
WHEN (SELECT status FROM selection_sheets WHERE project_no = OLD.project_no) <> 'draft'
  OR (SELECT status FROM selection_sheets WHERE project_no = NEW.project_no) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_selection_lines_frozen_del
BEFORE DELETE ON selection_sheet_lines
WHEN (SELECT status FROM selection_sheets WHERE project_no = OLD.project_no) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IMMUTABLE'); END;
-- Showcase (D26: one row per project, NO versions, NOT frozen: Cyndi may add or remove products at any time,
-- also while published). Only three small guards, so none of the freeze triggers of the selection sheet apply.
-- Showcase: the project and the client of a Showcase never change.
CREATE TRIGGER IF NOT EXISTS trg_project_showcases_identity
BEFORE UPDATE OF project_no, client_id ON project_showcases
WHEN NEW.project_no IS NOT OLD.project_no OR NEW.client_id IS NOT OLD.client_id
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IDENTITY_IMMUTABLE'); END;
-- Showcase: an empty Showcase cannot be published (it can become empty afterwards: Cyndi removed every product).
CREATE TRIGGER IF NOT EXISTS trg_project_showcases_publish_needs_items
BEFORE UPDATE OF status ON project_showcases
WHEN OLD.status = 'draft' AND NEW.status = 'published'
  AND NOT EXISTS (SELECT 1 FROM project_showcase_items i WHERE i.project_no = OLD.project_no)
BEGIN SELECT RAISE(ABORT, 'EMPTY_SHOWCASE'); END;
-- Showcase items: only products of the same client (needs 0020 showcase_products.client_id).
CREATE TRIGGER IF NOT EXISTS trg_showcase_items_client
BEFORE INSERT ON project_showcase_items
WHEN NOT EXISTS (
  SELECT 1 FROM showcase_products p JOIN project_showcases s ON s.project_no = NEW.project_no
  WHERE p.id = NEW.product_id AND p.client_id = s.client_id AND s.client_id = NEW.client_id)
BEGIN SELECT RAISE(ABORT, 'PRODUCT_NOT_IN_CLIENT_CATALOG'); END;
-- VERIFICATION (read-only). found must equal expected.
SELECT 'D triggers' AS check_name, COUNT(*) AS found, 11 AS expected
  FROM sqlite_master
  WHERE type = 'trigger' AND name IN ('trg_gate1_mockup', 'trg_selection_sheets_identity', 'trg_selection_sheets_edges',
    'trg_selection_sheets_confirm_needs_lines', 'trg_selection_sheets_no_delete', 'trg_selection_lines_frozen_ins',
    'trg_selection_lines_frozen_upd', 'trg_selection_lines_frozen_del', 'trg_project_showcases_identity',
    'trg_project_showcases_publish_needs_items', 'trg_showcase_items_client');
-- ROLLBACK: paste this BEFORE rolling the code back (A, B and C never need a rollback).
--   DROP TRIGGER IF EXISTS trg_gate1_mockup;
--   DROP TRIGGER IF EXISTS trg_selection_sheets_identity;
--   DROP TRIGGER IF EXISTS trg_selection_sheets_edges;
--   DROP TRIGGER IF EXISTS trg_selection_sheets_confirm_needs_lines;
--   DROP TRIGGER IF EXISTS trg_selection_sheets_no_delete;
--   DROP TRIGGER IF EXISTS trg_selection_lines_frozen_ins;
--   DROP TRIGGER IF EXISTS trg_selection_lines_frozen_upd;
--   DROP TRIGGER IF EXISTS trg_selection_lines_frozen_del;
--   DROP TRIGGER IF EXISTS trg_project_showcases_identity;
--   DROP TRIGGER IF EXISTS trg_project_showcases_publish_needs_items;
--   DROP TRIGGER IF EXISTS trg_showcase_items_client;
--   -- Only if an EARLIER copy of this file (versioned Showcase, or versioned selection sheets) was pasted on a local
--   -- database: its old triggers are dropped together with their tables by scripts/reset-local-showcase-tables.sql.
