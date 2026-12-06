-- 0025_product_shortlist_copy.sql — PART B of 3 (data copy: old variant lines -> archive + product-level lines).
-- Paste ONLY after part A. Paste the whole file; run it again right after the deploy (it picks up drafts that were edited
-- meanwhile). It writes only the two new tables; selection_sheet_lines, sheets, mockups and orders are not changed.
-- RE-RUNNABLE until part C. After part C the old columns are gone: the FIRST statement then fails with "no such column"
-- and nothing is written (that is the expected answer; do not paste this file after C).
-- It creates the temporary table selection_sheet_lines_v2 (the product-level lines); part C swaps it in and drops it.
-- Rules: one product line per (project, product); line_no = the smallest old line_no of that product; the note is the note of
-- the first non-empty old line (by line_no), else ''; every old row (with its colour, size, qty) goes to the archive.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
DELETE FROM selection_line_archive WHERE (SELECT COUNT(l0.qty) FROM selection_sheet_lines l0) >= 0;
CREATE TABLE IF NOT EXISTS selection_sheet_lines_v2 (
  project_no TEXT NOT NULL REFERENCES selection_sheets(project_no) ON DELETE CASCADE,
  line_no    INTEGER NOT NULL CHECK (line_no >= 1),
  product_id TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '' CONSTRAINT sel_line_note CHECK (length(note) <= 300),
  PRIMARY KEY (project_no, line_no),
  UNIQUE (project_no, product_id)
);
DELETE FROM selection_sheet_lines_v2;
INSERT INTO selection_line_archive (project_no, line_no, product_id, color_id, size, qty, note, archived_at)
  SELECT project_no, line_no, product_id, color_id, size, qty, note, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM selection_sheet_lines;
INSERT INTO selection_sheet_lines_v2 (project_no, line_no, product_id, note)
  SELECT l.project_no, MIN(l.line_no), l.product_id,
    COALESCE((SELECT n.note FROM selection_sheet_lines n
      WHERE n.project_no = l.project_no AND n.product_id = l.product_id AND n.note <> '' ORDER BY n.line_no LIMIT 1), '')
  FROM selection_sheet_lines l GROUP BY l.project_no, l.product_id;
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'B archive rows = old rows' AS check_name, (SELECT COUNT(*) FROM selection_line_archive) AS found, (SELECT COUNT(*) FROM selection_sheet_lines) AS expected
UNION ALL
SELECT 'B archived pieces = old pieces', (SELECT COALESCE(SUM(qty), 0) FROM selection_line_archive), (SELECT COALESCE(SUM(qty), 0) FROM selection_sheet_lines)
UNION ALL
SELECT 'B product lines = distinct (project, product)', (SELECT COUNT(*) FROM selection_sheet_lines_v2),
  (SELECT COUNT(*) FROM (SELECT DISTINCT project_no, product_id FROM selection_sheet_lines))
UNION ALL
SELECT 'B projects that lost every line', COUNT(*), 0
  FROM (SELECT DISTINCT project_no FROM selection_sheet_lines) o
  WHERE NOT EXISTS (SELECT 1 FROM selection_sheet_lines_v2 v WHERE v.project_no = o.project_no)
UNION ALL
SELECT 'B live mockups without a product line', COUNT(*), 0
  FROM mockups m
  WHERE m.status <> 'void' AND NOT EXISTS (SELECT 1 FROM selection_sheet_lines_v2 v WHERE v.project_no = m.project_no AND v.product_id = m.product_id);
