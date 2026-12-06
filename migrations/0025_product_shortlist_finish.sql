-- 0025_product_shortlist_finish.sql — PART C of 3 (swap: the line table gets the product-level shape).
-- Paste ONLY after: A, the copy file (run it once more right after the deploy), and the deploy of the new code.
-- Paste this file ONCE, then run the verification. If it reports found = expected, do not paste it again.
-- The FIRST statement is a guard: on a database that is already migrated it fails with "no such column" and the rest is
-- not executed (stop there, nothing was changed). It also fails when part A was not pasted (no archive table).
-- No RENAME: SQLite refuses ALTER TABLE ... RENAME while trg_gate1_mockup points at a table that is momentarily missing.
-- The old table is dropped together with its three freeze triggers (recreated below, same text as 0021b); the sheets'
-- revision and content_hash are NOT touched, so confirmed sheets keep their mockup binding (Gate 1, Gate 2).
-- Hash note: stored hashes of confirmed sheets are equality tokens between the sheet and its mockups and stay as they are;
-- a draft and every later confirm use the product-level definition 'sel2' (computed by the code).
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- ROLLBACK after this part (the archive still holds every old row): to get the old shape back
--   DROP TABLE selection_sheet_lines;   then paste the table + index text of 0021_workflow_documents.sql,   then
--   INSERT INTO selection_sheet_lines (project_no, line_no, product_id, color_id, size, qty, note)
--     SELECT project_no, line_no, product_id, color_id, size, qty, note FROM selection_line_archive;
--   (and the three trg_selection_lines_frozen_* triggers of 0021b); products added after the swap have no archive row.
INSERT INTO selection_line_archive (project_no, line_no, product_id, color_id, size, qty, note, archived_at)
  SELECT project_no, line_no, product_id, color_id, size, qty, note, archived_at FROM selection_line_archive
  WHERE (SELECT COUNT(qty) FROM selection_sheet_lines) < 0;
DROP TABLE selection_sheet_lines;
CREATE TABLE selection_sheet_lines (
  project_no TEXT NOT NULL REFERENCES selection_sheets(project_no) ON DELETE CASCADE,
  line_no    INTEGER NOT NULL CHECK (line_no >= 1),
  product_id TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '' CONSTRAINT sel_line_note CHECK (length(note) <= 300),
  PRIMARY KEY (project_no, line_no),
  UNIQUE (project_no, product_id)
);
INSERT INTO selection_sheet_lines (project_no, line_no, product_id, note)
  SELECT project_no, line_no, product_id, note FROM selection_sheet_lines_v2;
DROP TABLE selection_sheet_lines_v2;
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
-- The archive is read-only from now on.
CREATE TRIGGER IF NOT EXISTS trg_selection_archive_no_update
BEFORE UPDATE ON selection_line_archive
BEGIN SELECT RAISE(ABORT, 'ARCHIVE_READ_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS trg_selection_archive_no_delete
BEFORE DELETE ON selection_line_archive
BEGIN SELECT RAISE(ABORT, 'ARCHIVE_READ_ONLY'); END;
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'C line columns are exactly (project_no, line_no, product_id, note)' AS check_name,
  (SELECT COUNT(*) FROM pragma_table_info('selection_sheet_lines') WHERE name IN ('project_no', 'line_no', 'product_id', 'note'))
  * 10 + (SELECT COUNT(*) FROM pragma_table_info('selection_sheet_lines')) AS found, 44 AS expected
UNION ALL
SELECT 'C triggers (3 freeze + 2 archive)', COUNT(*), 5
  FROM sqlite_master WHERE type = 'trigger'
  AND name IN ('trg_selection_lines_frozen_ins', 'trg_selection_lines_frozen_upd', 'trg_selection_lines_frozen_del',
    'trg_selection_archive_no_update', 'trg_selection_archive_no_delete')
UNION ALL
SELECT 'C temporary table gone', COUNT(*), 0
  FROM sqlite_master WHERE type = 'table' AND name = 'selection_sheet_lines_v2'
UNION ALL
SELECT 'C lines = distinct archived (project, product)', (SELECT COUNT(*) FROM selection_sheet_lines),
  (SELECT COUNT(*) FROM (SELECT DISTINCT project_no, product_id FROM selection_line_archive))
UNION ALL
SELECT 'C confirmed sheets without lines', COUNT(*), 0
  FROM selection_sheets s
  WHERE s.status <> 'draft' AND NOT EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = s.project_no);
