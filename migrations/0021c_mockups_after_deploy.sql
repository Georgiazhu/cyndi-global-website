-- 0021c_mockups_after_deploy.sql — a second PART-D file of 0021 (triggers of the mockup tables, S3b).
-- PASTE AFTER THE NEW CODE IS LIVE and after 0021b. Order: A -> B (one statement at a time) -> C -> deploy -> D (0021b) -> 0021c.
-- RE-RUNNABLE: every trigger is CREATE TRIGGER IF NOT EXISTS and the one data statement only touches rows that are wrong.
-- The functions never create triggers (functions/_lib/selection-schema.js); only the 0021 D files do.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
--
-- Why a separate file and not more lines in 0021b (workflow-redesign.md §13.2, §16 S3b row): 0021b is installed as soon as the
-- S3a code is live and carries the Gate 1 trigger the confirm batch relies on. These triggers forbid writes that only the S3b code
-- performs correctly (state machine, frozen files, comments), so they go in after THAT code is live, and they have their own
-- ROLLBACK block. The code (functions/_lib/mockups.js) enforces every rule in SQL conditions and guard statements, so it does
-- not depend on these triggers; they catch the other ways in (D1 Studio, a later endpoint that forgets a check).
--
-- State machine of a mockup (D32; who does what is the code's job, the triggers only know which edges exist):
--   todo | returned  -> submitted   round + 1, bound to the CONFIRMED selection (Gate 1), decided_* cleared
--   submitted        -> approved | returned   same round, same binding, Gate 1
--   any not void     -> void        round unchanged (the product left the selection, re-confirmation)
--   void             -> todo        round unchanged (the product came back)
--   same status      -> same status only when nothing but note / updated_at / the selection binding changes
--                      (an approved mockup keeps its note). selection_revision / selection_hash may only move to the values
--                      of the CURRENT confirmed sheet (trg_mockups_binding). A mockup row is never deleted.
-- Files (mockup_files): only INSERTed while the mockup is todo / returned and bound to the confirmed sheet, with round NULL;
-- the only UPDATE is stamping the round of the mockup at submit; a stamped file is never changed or deleted.
-- Comments: append-only, only for a mockup of the same client that is not void.
-- ---------------------------------------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS trg_mockups_identity
BEFORE UPDATE OF project_no, client_id, product_id, created_by, created_at ON mockups
WHEN NEW.project_no IS NOT OLD.project_no OR NEW.client_id IS NOT OLD.client_id OR NEW.product_id IS NOT OLD.product_id
  OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IDENTITY_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockups_edges
BEFORE UPDATE ON mockups
WHEN NOT (
  (NEW.status = OLD.status AND NEW.round = OLD.round AND NEW.content_hash IS OLD.content_hash AND NEW.lines_hash IS OLD.lines_hash
    AND NEW.submitted_at IS OLD.submitted_at AND NEW.decided_by IS OLD.decided_by AND NEW.decided_at IS OLD.decided_at
    AND NEW.decided_ip_hash IS OLD.decided_ip_hash AND NEW.decision_note IS OLD.decision_note
    AND (OLD.status <> 'approved' OR NEW.note = OLD.note))
  OR (OLD.status IN ('todo', 'returned') AND NEW.status = 'submitted' AND NEW.round = OLD.round + 1
    AND NEW.selection_revision = OLD.selection_revision AND NEW.selection_hash = OLD.selection_hash
    AND EXISTS (SELECT 1 FROM selection_sheets s WHERE s.project_no = OLD.project_no AND s.status = 'confirmed'
      AND s.revision = OLD.selection_revision AND s.content_hash = OLD.selection_hash))
  OR (OLD.status = 'submitted' AND NEW.status IN ('approved', 'returned') AND NEW.round = OLD.round
    AND NEW.content_hash IS OLD.content_hash AND NEW.selection_revision = OLD.selection_revision AND NEW.selection_hash = OLD.selection_hash
    AND EXISTS (SELECT 1 FROM selection_sheets s WHERE s.project_no = OLD.project_no AND s.status = 'confirmed'
      AND s.revision = OLD.selection_revision AND s.content_hash = OLD.selection_hash))
  OR (OLD.status <> 'void' AND NEW.status = 'void' AND NEW.round = OLD.round)
  OR (OLD.status = 'void' AND NEW.status = 'todo' AND NEW.round = OLD.round)
)
BEGIN SELECT RAISE(ABORT, 'MOCKUP_EDGE_NOT_ALLOWED'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockups_binding
BEFORE UPDATE OF selection_revision, selection_hash ON mockups
WHEN (NEW.selection_revision IS NOT OLD.selection_revision OR NEW.selection_hash IS NOT OLD.selection_hash)
  AND NOT EXISTS (SELECT 1 FROM selection_sheets s WHERE s.project_no = NEW.project_no AND s.status = 'confirmed'
    AND s.revision = NEW.selection_revision AND s.content_hash = NEW.selection_hash)
BEGIN SELECT RAISE(ABORT, 'GATE1_NOT_CONFIRMED'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockups_no_delete
BEFORE DELETE ON mockups
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockup_files_frozen_ins
BEFORE INSERT ON mockup_files
WHEN NEW.round IS NOT NULL OR NOT EXISTS (
  SELECT 1 FROM mockups m JOIN selection_sheets s ON s.project_no = m.project_no AND s.status = 'confirmed'
    AND s.revision = m.selection_revision AND s.content_hash = m.selection_hash
  WHERE m.id = NEW.mockup_id AND m.status IN ('todo', 'returned'))
BEGIN SELECT RAISE(ABORT, 'MOCKUP_FILE_LOCKED'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockup_files_frozen_upd
BEFORE UPDATE ON mockup_files
WHEN NOT (
  OLD.round IS NULL AND NEW.round IS NOT NULL AND NEW.round = (SELECT m.round FROM mockups m WHERE m.id = OLD.mockup_id)
  AND NEW.mockup_id = OLD.mockup_id AND NEW.label = OLD.label AND NEW.r2_key = OLD.r2_key AND NEW.content_type = OLD.content_type
  AND NEW.size_bytes = OLD.size_bytes AND NEW.sha256 = OLD.sha256 AND NEW.uploaded_by = OLD.uploaded_by AND NEW.created_at = OLD.created_at)
BEGIN SELECT RAISE(ABORT, 'MOCKUP_FILE_LOCKED'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockup_files_frozen_del
BEFORE DELETE ON mockup_files
WHEN OLD.round IS NOT NULL
  OR NOT EXISTS (SELECT 1 FROM mockups m WHERE m.id = OLD.mockup_id AND m.status IN ('todo', 'returned'))
BEGIN SELECT RAISE(ABORT, 'MOCKUP_FILE_LOCKED'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockup_comments_ins
BEFORE INSERT ON mockup_comments
WHEN NOT EXISTS (
  SELECT 1 FROM mockups m JOIN selection_sheets s ON s.project_no = m.project_no AND s.status = 'confirmed'
    AND s.revision = m.selection_revision AND s.content_hash = m.selection_hash
  WHERE m.id = NEW.mockup_id AND m.client_id = NEW.client_id AND m.status <> 'void')
BEGIN SELECT RAISE(ABORT, 'MOCKUP_NOT_FOUND'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockup_comments_upd
BEFORE UPDATE ON mockup_comments
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockup_comments_del
BEFORE DELETE ON mockup_comments
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IMMUTABLE'); END;
-- One-time, repeatable check (S3b row of §16): the OLD client confirmMockup could move a project to MOCKUP_APPROVED while the
-- new mockups are still todo. Gate 2 (D34) must hold for every project in that phase. First count them, read-only:
--   SELECT p.project_no FROM client_projects p WHERE p.phase = 'MOCKUP_APPROVED' AND <the NOT EXISTS of the verification query below>;
UPDATE client_projects SET phase = 'SELECTION_CONFIRMED', stage = 2
WHERE phase = 'MOCKUP_APPROVED'
  AND EXISTS (SELECT 1 FROM selection_sheets s WHERE s.project_no = client_projects.project_no AND s.status = 'confirmed')
  AND NOT EXISTS (
    SELECT 1 FROM selection_sheets s
    WHERE s.project_no = client_projects.project_no AND s.status = 'confirmed'
      AND EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = s.project_no AND m.status <> 'void')
      AND NOT EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = s.project_no AND m.status <> 'void'
        AND (m.status <> 'approved' OR m.selection_revision <> s.revision OR m.selection_hash <> s.content_hash))
      AND NOT EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = s.project_no
        AND NOT EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = s.project_no AND m.product_id = l.product_id AND m.status <> 'void')));
-- VERIFICATION (read-only). found must equal expected. (3 terms; D1 allows at most 5 in a compound select.)
SELECT 'D mockup triggers' AS check_name, COUNT(*) AS found, 10 AS expected
  FROM sqlite_master
  WHERE type = 'trigger' AND name IN ('trg_mockups_identity', 'trg_mockups_edges', 'trg_mockups_binding', 'trg_mockups_no_delete',
    'trg_mockup_files_frozen_ins', 'trg_mockup_files_frozen_upd', 'trg_mockup_files_frozen_del', 'trg_mockup_comments_ins',
    'trg_mockup_comments_upd', 'trg_mockup_comments_del')
UNION ALL
SELECT 'D projects at MOCKUP_APPROVED although Gate 2 does not hold', COUNT(*), 0
  FROM client_projects p
  WHERE p.phase = 'MOCKUP_APPROVED'
    AND EXISTS (SELECT 1 FROM selection_sheets s WHERE s.project_no = p.project_no AND s.status = 'confirmed')
    AND NOT EXISTS (
      SELECT 1 FROM selection_sheets s
      WHERE s.project_no = p.project_no AND s.status = 'confirmed'
        AND EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = s.project_no AND m.status <> 'void')
        AND NOT EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = s.project_no AND m.status <> 'void'
          AND (m.status <> 'approved' OR m.selection_revision <> s.revision OR m.selection_hash <> s.content_hash))
        AND NOT EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = s.project_no
          AND NOT EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = s.project_no AND m.product_id = l.product_id AND m.status <> 'void')))
UNION ALL
SELECT 'D old-shape mockup objects (table mockup_versions, column mockup_version_id)',
  (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'mockup_versions')
  + (SELECT COUNT(*) FROM pragma_table_info('mockup_files') WHERE name = 'mockup_version_id')
  + (SELECT COUNT(*) FROM pragma_table_info('mockup_comments') WHERE name = 'mockup_version_id'), 0;
-- ROLLBACK: paste this BEFORE rolling the S3b code back (A, B, C and 0021b are not affected). The one-time phase check above is not undone.
--   DROP TRIGGER IF EXISTS trg_mockups_identity;
--   DROP TRIGGER IF EXISTS trg_mockups_edges;
--   DROP TRIGGER IF EXISTS trg_mockups_binding;
--   DROP TRIGGER IF EXISTS trg_mockups_no_delete;
--   DROP TRIGGER IF EXISTS trg_mockup_files_frozen_ins;
--   DROP TRIGGER IF EXISTS trg_mockup_files_frozen_upd;
--   DROP TRIGGER IF EXISTS trg_mockup_files_frozen_del;
--   DROP TRIGGER IF EXISTS trg_mockup_comments_ins;
--   DROP TRIGGER IF EXISTS trg_mockup_comments_upd;
--   DROP TRIGGER IF EXISTS trg_mockup_comments_del;
