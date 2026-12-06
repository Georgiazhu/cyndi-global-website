-- 0027_mockup_options.sql — PART A of 4 (new table only).
-- Mockup design options (owner addition 2026-12-05): Cyndi prepares SEVERAL options per product and round; the client admin picks
-- one ("Pick this"), or asks for changes (the existing return). An option has an automatic label (A, B, ... Z, AA, AB ... per
-- mockup and round), an optional description (max 300) and its own images (mockup_files.option_id, part B).
-- round NULL = the option is still being prepared (only Cyndi sees it); submitting stamps the round, like mockup_files.round.
-- Paste order: A -> B (0027_mockup_options_columns.sql, ONE STATEMENT AT A TIME) -> C (0027_mockup_options_finish.sql)
--              -> deploy the code -> C again -> D (0027_mockup_options_after_deploy.sql).
-- RE-RUNNABLE: CREATE ... IF NOT EXISTS. Additive: the code that is live today keeps working.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- Mirrors functions/_lib/selection-schema.js (MOCKUP_OPTIONS_DDL); tests/migration-0027.test.mjs compares both.
--
-- PRE-CHECK (read-only, run each ALONE and keep the result):
--   SELECT project_no, status, COUNT(*) FROM mockups GROUP BY project_no, status;
--   SELECT round, COUNT(*) FROM mockup_files GROUP BY round;
CREATE TABLE IF NOT EXISTS mockup_options (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  mockup_id   INTEGER NOT NULL REFERENCES mockups(id),
  round       INTEGER CHECK (round IS NULL OR round >= 1),
  label       TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 4),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  position    INTEGER NOT NULL DEFAULT 0,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mockup_options_mockup ON mockup_options(mockup_id, round, position);
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'A table' AS check_name, COUNT(*) AS found, 1 AS expected
  FROM sqlite_master WHERE type = 'table' AND name = 'mockup_options'
UNION ALL
SELECT 'A index', COUNT(*), 1
  FROM sqlite_master WHERE type = 'index' AND name = 'idx_mockup_options_mockup'
UNION ALL
SELECT 'A columns', COUNT(*), 8
  FROM pragma_table_info('mockup_options');
