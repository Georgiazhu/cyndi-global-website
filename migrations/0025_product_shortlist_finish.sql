-- 0025_product_shortlist_finish.sql — PART C of 3 (swap: the line table gets the product-level shape).
-- Paste ONLY after: A, the copy file (run it once more right after the deploy), and the deploy of the new code.
-- Paste this file ONCE, then run the verification. If it reports found = expected, do not paste it again.
-- The FIRST statement is a guard; when it fails the rest is not executed and nothing is changed:
--   "no such table: selection_sheet_lines_v2" / "no such column: l0.qty"   already migrated (stop, do not paste again), or the
--                                         copy file was not pasted (run it, then C); "no such table: selection_line_archive": paste A first
--   "CHECK constraint failed: batch_guard" the copy is out of date (a draft was edited after it ran): paste the copy file again, then C
-- It checks that the archive holds every old row and the temporary table one line per (project, product).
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
INSERT INTO batch_guard (ok) SELECT 0
  WHERE (SELECT COUNT(l0.qty) FROM selection_sheet_lines l0) <> (SELECT COUNT(*) FROM selection_line_archive)
    OR (SELECT COUNT(*) FROM selection_sheet_lines_v2) <> (SELECT COUNT(*) FROM (SELECT DISTINCT project_no, product_id FROM selection_sheet_lines))
    OR EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE NOT EXISTS (SELECT 1 FROM selection_line_archive a
      WHERE a.project_no = l.project_no AND a.line_no = l.line_no AND a.product_id = l.product_id AND a.color_id = l.color_id
        AND a.size = l.size AND a.qty = l.qty AND a.note = l.note))
    OR EXISTS (SELECT 1 FROM selection_sheet_lines_v2 v WHERE v.line_no IS NOT (SELECT MIN(l.line_no) FROM selection_sheet_lines l
        WHERE l.project_no = v.project_no AND l.product_id = v.product_id)
      OR v.note IS NOT COALESCE((SELECT n.note FROM selection_sheet_lines n WHERE n.project_no = v.project_no AND n.product_id = v.product_id
        AND n.note <> '' ORDER BY n.line_no LIMIT 1), ''));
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
