-- 0026_order_price_offers_finish.sql — PART C of 3 (append-only triggers for the offers + verification).
-- Paste ONLY after part B succeeded (all three columns exist). RE-RUNNABLE: CREATE TRIGGER IF NOT EXISTS.
-- Existing orders keep price_state = 'fixed' (the column default): they show exactly as before, no estimate, no acceptance.
-- The code does not need these triggers; they only protect the history of offers.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- ROLLBACK: DROP TRIGGER IF EXISTS trg_price_offers_no_delete; DROP TRIGGER IF EXISTS trg_price_offers_frozen;
CREATE TRIGGER IF NOT EXISTS trg_price_offers_no_delete
BEFORE DELETE ON order_price_offers
BEGIN SELECT RAISE(ABORT, 'OFFER_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_price_offers_frozen
BEFORE UPDATE ON order_price_offers
WHEN NEW.order_no IS NOT OLD.order_no OR NEW.version IS NOT OLD.version OR NEW.items_json IS NOT OLD.items_json
  OR NEW.goods IS NOT OLD.goods OR NEW.fees IS NOT OLD.fees OR NEW.shipping IS NOT OLD.shipping OR NEW.total IS NOT OLD.total
  OR NEW.estimate_total IS NOT OLD.estimate_total OR NEW.offered_by IS NOT OLD.offered_by OR NEW.offered_at IS NOT OLD.offered_at
BEGIN SELECT RAISE(ABORT, 'OFFER_IMMUTABLE'); END;
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'C triggers' AS check_name, COUNT(*) AS found, 2 AS expected
  FROM sqlite_master WHERE type = 'trigger' AND name IN ('trg_price_offers_no_delete', 'trg_price_offers_frozen')
UNION ALL
SELECT 'C order columns', COUNT(*), 3
  FROM pragma_table_info('orders') WHERE name IN ('price_state', 'shipping_charge', 'price_version')
UNION ALL
SELECT 'C orders with an unknown price state', COUNT(*), 0
  FROM orders WHERE price_state NOT IN ('fixed', 'estimate', 'offered', 'questioned', 'accepted');
