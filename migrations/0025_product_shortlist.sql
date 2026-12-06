-- 0025_product_shortlist.sql — PART A of 3 (new tables only; the old line table is not touched).
-- New ordering flow: the Shortlist holds PRODUCTS only (optional note per product). Colours, sizes and quantities are
-- chosen later, when a purchase order is placed. The line table is rebuilt in part C; this part prepares two tables:
--   selection_line_archive    read-only copy of every old variant row (colour, size, qty, note): nothing is lost.
--   selection_sheet_lines_v2  the product-level lines, filled by 0025_product_shortlist_copy.sql, swapped in by part C.
-- Paste order:  A -> copy (B) -> deploy the code -> copy (B) again -> C (0025_product_shortlist_finish.sql).
-- RE-RUNNABLE: every statement is CREATE ... IF NOT EXISTS. Additive: the code that is live today keeps working.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- Mirrors functions/_lib/selection-schema.js (SEL_TABLES_DDL); tests/migration-0025.test.mjs compares both.
--
-- PRE-CHECK (read-only, run each ALONE before pasting anything, and keep the result):
--   SELECT project_no, COUNT(*) AS lines, COUNT(DISTINCT product_id) AS products, SUM(qty) AS pieces FROM selection_sheet_lines GROUP BY project_no;
--   SELECT project_no, status, revision FROM selection_sheets;
--   SELECT order_no, status FROM orders WHERE order_no LIKE 'ORD-%';
--   SELECT project_no, product_id, status FROM mockups ORDER BY project_no, product_id;
CREATE TABLE IF NOT EXISTS selection_line_archive (
  project_no  TEXT NOT NULL,
  line_no     INTEGER NOT NULL,
  product_id  TEXT NOT NULL,
  color_id    TEXT NOT NULL DEFAULT '',
  size        TEXT NOT NULL DEFAULT '',
  qty         INTEGER NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  archived_at TEXT NOT NULL,
  PRIMARY KEY (project_no, line_no)
);
CREATE TABLE IF NOT EXISTS selection_sheet_lines_v2 (
  project_no TEXT NOT NULL REFERENCES selection_sheets(project_no) ON DELETE CASCADE,
  line_no    INTEGER NOT NULL CHECK (line_no >= 1),
  product_id TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '' CONSTRAINT sel_line_note CHECK (length(note) <= 300),
  PRIMARY KEY (project_no, line_no),
  UNIQUE (project_no, product_id)
);
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'A tables' AS check_name, COUNT(*) AS found, 2 AS expected
  FROM sqlite_master WHERE type = 'table' AND name IN ('selection_line_archive', 'selection_sheet_lines_v2')
UNION ALL
SELECT 'A archive columns', COUNT(*), 8
  FROM pragma_table_info('selection_line_archive')
  WHERE name IN ('project_no', 'line_no', 'product_id', 'color_id', 'size', 'qty', 'note', 'archived_at')
UNION ALL
SELECT 'A product line columns', COUNT(*), 4
  FROM pragma_table_info('selection_sheet_lines_v2') WHERE name IN ('project_no', 'line_no', 'product_id', 'note');
