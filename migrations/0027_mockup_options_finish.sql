-- 0027_mockup_options_finish.sql — PART C of 4 (backfill: every existing design becomes option "A").
-- Paste ONLY after part B succeeded. Paste it again right after the deploy (it picks up what the old code wrote meanwhile).
-- RE-RUNNABLE until part D is pasted: every insert / update only touches rows that have no option or no pick yet.
-- (After D the option triggers refuse a stamped option insert; C is then not needed any more.)
-- What it does, per mockup and round that has files: ONE option "A" (description '', created_by 'system', the round of the files);
-- files still in preparation (round NULL) become option "A" of the preparation round; each file gets its option_id; every
-- `approved` mockup gets picked_option_id = its option A of the current round, picked_by = decided_by, picked_at = decided_at.
-- No file, status, round, hash or decision is changed except option_id and the pick.
-- The file freeze trigger forbids any change to a stamped file, so it is dropped and created again in this file, with one more
-- edge: while a file is in preparation its option_id (and position) may change. Same trick as 0022 C.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- ROLLBACK: options and picks are additive; rolling the code back leaves option A in place. The 0022 file trigger text is in 0022b.
DROP TRIGGER IF EXISTS trg_mockup_files_frozen_upd;
INSERT INTO mockup_options (mockup_id, round, label, description, position, created_by, created_at)
  SELECT f.mockup_id, f.round, 'A', '', 1, 'system', MIN(f.created_at) FROM mockup_files f
  WHERE f.option_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM mockup_options o WHERE o.mockup_id = f.mockup_id AND o.round IS f.round)
  GROUP BY f.mockup_id, f.round;
UPDATE mockup_files SET option_id = (SELECT o.id FROM mockup_options o WHERE o.mockup_id = mockup_files.mockup_id AND o.round IS mockup_files.round
    ORDER BY o.position, o.id LIMIT 1)
  WHERE option_id IS NULL;
UPDATE mockups SET picked_option_id = (SELECT o.id FROM mockup_options o WHERE o.mockup_id = mockups.id AND o.round = mockups.round ORDER BY o.position, o.id LIMIT 1),
    picked_by = decided_by, picked_at = decided_at
  WHERE status = 'approved' AND picked_option_id IS NULL
    AND EXISTS (SELECT 1 FROM mockup_options o WHERE o.mockup_id = mockups.id AND o.round = mockups.round);
CREATE TRIGGER trg_mockup_files_frozen_upd
BEFORE UPDATE ON mockup_files
WHEN NOT (
  (OLD.round IS NULL AND NEW.round IS NOT NULL AND NEW.round = (SELECT m.round FROM mockups m WHERE m.id = OLD.mockup_id)
    AND NEW.mockup_id = OLD.mockup_id AND NEW.label = OLD.label AND NEW.r2_key = OLD.r2_key AND NEW.content_type = OLD.content_type
    AND NEW.size_bytes = OLD.size_bytes AND NEW.sha256 = OLD.sha256 AND NEW.uploaded_by = OLD.uploaded_by AND NEW.created_at = OLD.created_at
    AND NEW.position = OLD.position AND NEW.option_id IS OLD.option_id)
  OR (OLD.round IS NULL AND NEW.round IS NULL AND (NEW.position <> OLD.position OR NEW.option_id IS NOT OLD.option_id)
    AND EXISTS (SELECT 1 FROM mockups m WHERE m.id = OLD.mockup_id AND m.status IN ('todo', 'returned'))
    AND NEW.mockup_id = OLD.mockup_id AND NEW.label = OLD.label AND NEW.r2_key = OLD.r2_key AND NEW.content_type = OLD.content_type
    AND NEW.size_bytes = OLD.size_bytes AND NEW.sha256 = OLD.sha256 AND NEW.uploaded_by = OLD.uploaded_by AND NEW.created_at = OLD.created_at)
)
BEGIN SELECT RAISE(ABORT, 'MOCKUP_FILE_LOCKED'); END;
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'C files without an option of the same mockup and round' AS check_name, COUNT(*) AS found, 0 AS expected
  FROM mockup_files f
  WHERE NOT EXISTS (SELECT 1 FROM mockup_options o WHERE o.id = f.option_id AND o.mockup_id = f.mockup_id AND o.round IS f.round)
UNION ALL
SELECT 'C approved mockups without a valid pick', COUNT(*), 0
  FROM mockups m
  WHERE m.status = 'approved' AND EXISTS (SELECT 1 FROM mockup_files f WHERE f.mockup_id = m.id AND f.round = m.round)
    AND NOT EXISTS (SELECT 1 FROM mockup_options o WHERE o.id = m.picked_option_id AND o.mockup_id = m.id AND o.round = m.round)
UNION ALL
SELECT 'C stamped options without files', COUNT(*), 0
  FROM mockup_options o
  WHERE o.round IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mockup_files f WHERE f.option_id = o.id)
UNION ALL
SELECT 'C file trigger (with the option edge)', COUNT(*), 1
  FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_mockup_files_frozen_upd' AND sql LIKE '%NEW.option_id IS NOT OLD.option_id%';
