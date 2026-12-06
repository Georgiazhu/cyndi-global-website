-- 0026_order_price_offers.sql — PART A of 3 (new table for the price offers of an order).
-- New ordering flow: the amount at order time is an ESTIMATE. Cyndi sends a frozen final price (an offer); the client admin
-- accepts it or questions it. Every offer is kept (append-only, only the decision columns and status can change).
-- Paste order: A -> B (0026_order_price_offers_columns.sql, ONE STATEMENT AT A TIME) -> C (0026_order_price_offers_finish.sql).
-- RE-RUNNABLE: CREATE ... IF NOT EXISTS. Additive: the code that is live today keeps working.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- Mirrors functions/_lib/order-pricing-schema.js; tests/migration-0026.test.mjs compares both.
CREATE TABLE IF NOT EXISTS order_price_offers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no       TEXT NOT NULL,
  version        INTEGER NOT NULL CHECK (version >= 1),
  items_json     TEXT NOT NULL,
  goods          REAL NOT NULL,
  fees           REAL NOT NULL,
  shipping       REAL NOT NULL,
  total          REAL NOT NULL,
  status         TEXT NOT NULL DEFAULT 'offered' CHECK (status IN ('offered','accepted','questioned','superseded')),
  estimate_total REAL NOT NULL,
  offered_by     TEXT NOT NULL,
  offered_at     TEXT NOT NULL,
  decided_by     TEXT,
  decided_at     TEXT,
  reason         TEXT CHECK (reason IS NULL OR length(reason) <= 600),
  UNIQUE (order_no, version)
);
CREATE INDEX IF NOT EXISTS idx_price_offers_order ON order_price_offers(order_no, version);
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'A table' AS check_name, COUNT(*) AS found, 1 AS expected
  FROM sqlite_master WHERE type = 'table' AND name = 'order_price_offers'
UNION ALL
SELECT 'A index', COUNT(*), 1
  FROM sqlite_master WHERE type = 'index' AND name = 'idx_price_offers_order'
UNION ALL
SELECT 'A columns', COUNT(*), 15
  FROM pragma_table_info('order_price_offers');
