-- 0028_stock_receipts.sql — PART A of 3 (new tables for stock receipts: goods counted into the warehouse).
-- A Cyndi admin confirms a receipt on a purchase order (ORD-). One receipt = one delivery; an order can have several (partial receipts).
-- Paste order: A -> B (0028_stock_receipts_columns.sql, ONE STATEMENT AT A TIME) -> C (0028_stock_receipts_finish.sql).
-- RE-RUNNABLE: CREATE ... IF NOT EXISTS. Additive: nothing is dropped, renamed or rewritten; the code that is live today keeps working.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- Mirrors functions/_lib/stock-receipt-schema.js; tests/migration-0028.test.mjs compares both.
CREATE TABLE IF NOT EXISTS stock_receipts (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_no      TEXT NOT NULL UNIQUE,
  request_key     TEXT NOT NULL UNIQUE,
  order_no        TEXT NOT NULL,
  client_id       INTEGER NOT NULL,
  project_no      TEXT,
  shipment_id     INTEGER,
  received_on     TEXT NOT NULL,
  received_by     TEXT NOT NULL,
  closes_short    INTEGER NOT NULL DEFAULT 0 CHECK (closes_short IN (0, 1)),
  has_discrepancy INTEGER NOT NULL DEFAULT 0 CHECK (has_discrepancy IN (0, 1)),
  note            TEXT CHECK (note IS NULL OR length(note) <= 500),
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stock_receipts_order ON stock_receipts(order_no, id);
CREATE INDEX IF NOT EXISTS idx_stock_receipts_client ON stock_receipts(client_id, id);
CREATE TABLE IF NOT EXISTS stock_receipt_lines (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_id  INTEGER NOT NULL REFERENCES stock_receipts(id),
  order_no    TEXT NOT NULL,
  product_id  TEXT NOT NULL,
  color_id    TEXT NOT NULL DEFAULT '',
  size        TEXT NOT NULL DEFAULT '',
  sku         TEXT NOT NULL,
  ordered_qty INTEGER NOT NULL CHECK (ordered_qty >= 0),
  good_qty    INTEGER NOT NULL CHECK (good_qty >= 0),
  damaged_qty INTEGER NOT NULL CHECK (damaged_qty >= 0),
  over_ok     INTEGER NOT NULL DEFAULT 0 CHECK (over_ok IN (0, 1)),
  CHECK (good_qty + damaged_qty > 0),
  UNIQUE (receipt_id, product_id, color_id, size)
);
CREATE INDEX IF NOT EXISTS idx_receipt_lines_key ON stock_receipt_lines(order_no, product_id, color_id, size);
CREATE TABLE IF NOT EXISTS stock_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'A tables' AS check_name, COUNT(*) AS found, 3 AS expected
  FROM sqlite_master WHERE type = 'table' AND name IN ('stock_receipts', 'stock_receipt_lines', 'stock_settings')
UNION ALL
SELECT 'A indexes', COUNT(*), 3
  FROM sqlite_master WHERE type = 'index' AND name IN ('idx_stock_receipts_order', 'idx_stock_receipts_client', 'idx_receipt_lines_key')
UNION ALL
SELECT 'A stock_receipts columns', COUNT(*), 13 FROM pragma_table_info('stock_receipts')
UNION ALL
SELECT 'A stock_receipt_lines columns', COUNT(*), 11 FROM pragma_table_info('stock_receipt_lines')
UNION ALL
SELECT 'A stock_settings columns', COUNT(*), 3 FROM pragma_table_info('stock_settings');
