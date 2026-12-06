-- 0027_mockup_options_after_deploy.sql — PART D of 4 (triggers of the design options).
-- Paste ONLY after the new code is deployed and part C was pasted again (its verification shows found = expected).
-- RE-RUNNABLE: every trigger is CREATE TRIGGER IF NOT EXISTS. The code works without these triggers; they are the back-stop.
-- After D, part C can no longer insert stamped options (not needed any more).
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- An option is added only to a mockup that is new or returned, and only to the round in preparation.
CREATE TRIGGER IF NOT EXISTS trg_mockup_options_ins
BEFORE INSERT ON mockup_options
WHEN NEW.round IS NOT NULL OR NOT EXISTS (SELECT 1 FROM mockups m WHERE m.id = NEW.mockup_id AND m.status IN ('todo', 'returned'))
BEGIN SELECT RAISE(ABORT, 'MOCKUP_OPTION_LOCKED'); END;
-- A stamped option is frozen. An option in preparation may change its description and position, or get the round of the mockup
-- (the submit); it never moves to another mockup and its label never changes.
CREATE TRIGGER IF NOT EXISTS trg_mockup_options_upd
BEFORE UPDATE ON mockup_options
WHEN OLD.round IS NOT NULL OR NEW.mockup_id IS NOT OLD.mockup_id OR NEW.label IS NOT OLD.label
  OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
  OR (NEW.round IS NOT NULL AND NEW.round IS NOT (SELECT m.round FROM mockups m WHERE m.id = OLD.mockup_id))
BEGIN SELECT RAISE(ABORT, 'MOCKUP_OPTION_LOCKED'); END;
-- Only an option in preparation of a new or returned mockup can be deleted.
CREATE TRIGGER IF NOT EXISTS trg_mockup_options_del
BEFORE DELETE ON mockup_options
WHEN OLD.round IS NOT NULL OR NOT EXISTS (SELECT 1 FROM mockups m WHERE m.id = OLD.mockup_id AND m.status IN ('todo', 'returned'))
BEGIN SELECT RAISE(ABORT, 'MOCKUP_OPTION_LOCKED'); END;
-- A file's option belongs to the same mockup.
CREATE TRIGGER IF NOT EXISTS trg_mockup_files_option
BEFORE INSERT ON mockup_files
WHEN NEW.option_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mockup_options o WHERE o.id = NEW.option_id AND o.mockup_id = NEW.mockup_id AND o.round IS NULL)
BEGIN SELECT RAISE(ABORT, 'MOCKUP_OPTION_MISMATCH'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockup_files_option_upd
BEFORE UPDATE OF option_id ON mockup_files
WHEN NEW.option_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mockup_options o WHERE o.id = NEW.option_id AND o.mockup_id = NEW.mockup_id)
BEGIN SELECT RAISE(ABORT, 'MOCKUP_OPTION_MISMATCH'); END;
-- The pick is an option of this mockup and of its current round.
CREATE TRIGGER IF NOT EXISTS trg_mockups_pick_valid
BEFORE UPDATE OF picked_option_id ON mockups
WHEN NEW.picked_option_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mockup_options o WHERE o.id = NEW.picked_option_id AND o.mockup_id = NEW.id AND o.round = NEW.round)
BEGIN SELECT RAISE(ABORT, 'MOCKUP_PICK_INVALID'); END;
-- "approved" needs a pick when the round has options.
CREATE TRIGGER IF NOT EXISTS trg_mockups_pick_required
BEFORE UPDATE OF status ON mockups
WHEN NEW.status = 'approved' AND OLD.status <> 'approved' AND NEW.picked_option_id IS NULL
  AND EXISTS (SELECT 1 FROM mockup_options o WHERE o.mockup_id = NEW.id AND o.round = NEW.round)
BEGIN SELECT RAISE(ABORT, 'MOCKUP_PICK_REQUIRED'); END;
-- VERIFICATION (read-only). found must equal expected.
SELECT 'D option triggers' AS check_name, COUNT(*) AS found, 7 AS expected
  FROM sqlite_master WHERE type = 'trigger' AND name IN ('trg_mockup_options_ins', 'trg_mockup_options_upd', 'trg_mockup_options_del',
    'trg_mockup_files_option', 'trg_mockup_files_option_upd', 'trg_mockups_pick_valid', 'trg_mockups_pick_required');
-- ROLLBACK: paste this BEFORE rolling the code back (A, B, C are additive).
--   DROP TRIGGER IF EXISTS trg_mockup_options_ins;
--   DROP TRIGGER IF EXISTS trg_mockup_options_upd;
--   DROP TRIGGER IF EXISTS trg_mockup_options_del;
--   DROP TRIGGER IF EXISTS trg_mockup_files_option;
--   DROP TRIGGER IF EXISTS trg_mockup_files_option_upd;
--   DROP TRIGGER IF EXISTS trg_mockups_pick_valid;
--   DROP TRIGGER IF EXISTS trg_mockups_pick_required;
