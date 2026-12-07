-- 0028_stock_receipts_finish.sql — PART C of 3 (index, append-only triggers, go-live date, verification).
-- Paste ONLY after part B succeeded (both columns exist). RE-RUNNABLE: IF NOT EXISTS / INSERT OR IGNORE.
-- A receipt is never edited or deleted; a mistake is corrected with a stock Adjust (reason required) and a note.
-- The code does not need the triggers; they protect the record.
-- The setting receipts_tracking_from is the go-live moment ("from now on", no back-fill): delivered orders older than it, with no
-- receipt, get no receipt tag. Edit it with one UPDATE if needed.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- ROLLBACK: DROP TRIGGER IF EXISTS trg_receipts_no_delete; DROP TRIGGER IF EXISTS trg_receipts_frozen;
--           DROP TRIGGER IF EXISTS trg_receipt_lines_no_delete; DROP TRIGGER IF EXISTS trg_receipt_lines_frozen;
CREATE INDEX IF NOT EXISTS idx_inv_mov_receipt ON inventory_movements(receipt_id);
CREATE TRIGGER IF NOT EXISTS trg_receipts_no_delete
BEFORE DELETE ON stock_receipts
BEGIN SELECT RAISE(ABORT, 'RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_receipts_frozen
BEFORE UPDATE ON stock_receipts
BEGIN SELECT RAISE(ABORT, 'RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_receipt_lines_no_delete
BEFORE DELETE ON stock_receipt_lines
BEGIN SELECT RAISE(ABORT, 'RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_receipt_lines_frozen
BEFORE UPDATE ON stock_receipt_lines
BEGIN SELECT RAISE(ABORT, 'RECEIPT_IMMUTABLE'); END;
INSERT OR IGNORE INTO stock_settings (key, value, updated_at)
VALUES ('receipts_tracking_from', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'C triggers' AS check_name, COUNT(*) AS found, 4 AS expected
  FROM sqlite_master WHERE type = 'trigger'
  AND name IN ('trg_receipts_no_delete', 'trg_receipts_frozen', 'trg_receipt_lines_no_delete', 'trg_receipt_lines_frozen')
UNION ALL
SELECT 'C tracking date', COUNT(*), 1 FROM stock_settings WHERE key = 'receipts_tracking_from'
UNION ALL
SELECT 'C movement index', COUNT(*), 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_inv_mov_receipt'
UNION ALL
SELECT 'C hidden stock rows without a receipt line', COUNT(*), 0
  FROM inventory i WHERE i.catalog_hidden = 1 AND NOT EXISTS (SELECT 1 FROM stock_receipt_lines l WHERE l.sku = i.sku)
UNION ALL
SELECT 'C movements with a receipt but no such receipt', COUNT(*), 0
  FROM inventory_movements m WHERE m.receipt_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM stock_receipts r WHERE r.id = m.receipt_id);
