-- 0022b_mockup_images_after_deploy.sql — PART D of 0022 (triggers). PASTE AFTER THE NEW CODE IS LIVE and after 0021c.
-- Order: A -> B (one statement at a time) -> C -> deploy -> D (this file).
-- RE-RUNNABLE: the replaced trigger is DROP IF EXISTS + CREATE, the others are CREATE TRIGGER IF NOT EXISTS.
-- The functions never create triggers (functions/_lib/selection-schema.js); the code enforces every rule in SQL conditions itself.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
--
-- What changes:
--   * trg_mockup_files_frozen_upd (0021c) allowed one UPDATE: stamping the round at submit. Reordering the images of a design
--     needs one more edge: while the file is still in preparation (round NULL, mockup todo / returned) only `position` may change.
--     A stamped file stays frozen (round, position and everything else), and a stamped file is never deleted (0021c, unchanged).
--     Part C already installed this same trigger (its backfill needed it); it is repeated here so D alone leaves a correct database.
--   * mockup_comment_images is append-only, and an image only belongs to an existing comment of the same mockup and client.
-- ---------------------------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_mockup_files_frozen_upd;
CREATE TRIGGER trg_mockup_files_frozen_upd
BEFORE UPDATE ON mockup_files
WHEN NOT (
  (OLD.round IS NULL AND NEW.round IS NOT NULL AND NEW.round = (SELECT m.round FROM mockups m WHERE m.id = OLD.mockup_id)
    AND NEW.mockup_id = OLD.mockup_id AND NEW.label = OLD.label AND NEW.r2_key = OLD.r2_key AND NEW.content_type = OLD.content_type
    AND NEW.size_bytes = OLD.size_bytes AND NEW.sha256 = OLD.sha256 AND NEW.uploaded_by = OLD.uploaded_by AND NEW.created_at = OLD.created_at
    AND NEW.position = OLD.position)
  OR (OLD.round IS NULL AND NEW.round IS NULL AND NEW.position <> OLD.position
    AND EXISTS (SELECT 1 FROM mockups m WHERE m.id = OLD.mockup_id AND m.status IN ('todo', 'returned'))
    AND NEW.mockup_id = OLD.mockup_id AND NEW.label = OLD.label AND NEW.r2_key = OLD.r2_key AND NEW.content_type = OLD.content_type
    AND NEW.size_bytes = OLD.size_bytes AND NEW.sha256 = OLD.sha256 AND NEW.uploaded_by = OLD.uploaded_by AND NEW.created_at = OLD.created_at)
)
BEGIN SELECT RAISE(ABORT, 'MOCKUP_FILE_LOCKED'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockup_comment_images_ins
BEFORE INSERT ON mockup_comment_images
WHEN NOT EXISTS (
  SELECT 1 FROM mockup_comments c JOIN mockups m ON m.id = c.mockup_id AND m.client_id = c.client_id
  WHERE c.id = NEW.comment_id AND c.mockup_id = NEW.mockup_id AND c.client_id = NEW.client_id AND m.status <> 'void')
BEGIN SELECT RAISE(ABORT, 'MOCKUP_NOT_FOUND'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockup_comment_images_upd
BEFORE UPDATE ON mockup_comment_images
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockup_comment_images_del
BEFORE DELETE ON mockup_comment_images
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IMMUTABLE'); END;
-- VERIFICATION (read-only). found must equal expected.
SELECT 'D comment-image triggers' AS check_name, COUNT(*) AS found, 3 AS expected
  FROM sqlite_master
  WHERE type = 'trigger' AND name IN ('trg_mockup_comment_images_ins', 'trg_mockup_comment_images_upd', 'trg_mockup_comment_images_del')
UNION ALL
SELECT 'D file trigger allows the reorder edge', COUNT(*), 1
  FROM sqlite_master
  WHERE type = 'trigger' AND name = 'trg_mockup_files_frozen_upd' AND sql LIKE '%NEW.position <> OLD.position%';
-- ROLLBACK: paste this BEFORE rolling the 0022 code back (A, B, C are not affected). It restores the 0021c version of the file trigger.
--   DROP TRIGGER IF EXISTS trg_mockup_comment_images_ins;
--   DROP TRIGGER IF EXISTS trg_mockup_comment_images_upd;
--   DROP TRIGGER IF EXISTS trg_mockup_comment_images_del;
--   DROP TRIGGER IF EXISTS trg_mockup_files_frozen_upd;
--   CREATE TRIGGER trg_mockup_files_frozen_upd BEFORE UPDATE ON mockup_files
--   WHEN NOT (OLD.round IS NULL AND NEW.round IS NOT NULL AND NEW.round = (SELECT m.round FROM mockups m WHERE m.id = OLD.mockup_id)
--     AND NEW.mockup_id = OLD.mockup_id AND NEW.label = OLD.label AND NEW.r2_key = OLD.r2_key AND NEW.content_type = OLD.content_type
--     AND NEW.size_bytes = OLD.size_bytes AND NEW.sha256 = OLD.sha256 AND NEW.uploaded_by = OLD.uploaded_by AND NEW.created_at = OLD.created_at)
--   BEGIN SELECT RAISE(ABORT, 'MOCKUP_FILE_LOCKED'); END;
