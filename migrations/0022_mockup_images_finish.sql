-- 0022_mockup_images_finish.sql — PART C of 4 (backfill + verification).
-- Paste ONLY after part B succeeded (its verification returns found = expected).
-- RE-RUNNABLE: the UPDATE only touches files that still have the column default position = 0, so a second run changes no row.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
--
-- The ONE trigger in this file: 0021c froze every mockup file (a stamped file may not be UPDATEd, which the backfill below needs). So the
-- backfill is wrapped: DROP the file-update trigger, backfill, CREATE it again in its 0022 version (the same text as in 0022b / part D: it
-- additionally allows a position change on a file still in preparation). The code that is live keeps working with it: it only stamps the round.
-- A database without 0021c gets this one trigger early; 0021c later leaves it in place (CREATE TRIGGER IF NOT EXISTS).
--
-- Backfill: the existing design file of every mockup becomes image 1 of its set. When a mockup has several files in one round
-- (the old limit was 20), they keep their id order as positions 1, 2, 3 ...
DROP TRIGGER IF EXISTS trg_mockup_files_frozen_upd;
UPDATE mockup_files SET position = (
  SELECT COUNT(*) FROM mockup_files o WHERE o.mockup_id = mockup_files.mockup_id AND o.round IS mockup_files.round AND o.id <= mockup_files.id)
WHERE position = 0;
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
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'C files without a position' AS check_name, COUNT(*) AS found, 0 AS expected
  FROM mockup_files WHERE position < 1
UNION ALL
SELECT 'C duplicate position inside one round of a mockup', COUNT(*), 0
  FROM (SELECT mockup_id, COALESCE(round, 0) AS r, position FROM mockup_files GROUP BY mockup_id, COALESCE(round, 0), position HAVING COUNT(*) > 1)
UNION ALL
SELECT 'C comments with an unknown kind', COUNT(*), 0
  FROM mockup_comments WHERE kind NOT IN ('comment', 'return')
UNION ALL
SELECT 'C file trigger is the 0022 version', COUNT(*), 1
  FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_mockup_files_frozen_upd' AND sql LIKE '%NEW.position <> OLD.position%'
UNION ALL
SELECT 'C new objects (table, position, kind)',
  (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'mockup_comment_images')
  + (SELECT COUNT(*) FROM pragma_table_info('mockup_files') WHERE name = 'position')
  + (SELECT COUNT(*) FROM pragma_table_info('mockup_comments') WHERE name = 'kind'), 3;
