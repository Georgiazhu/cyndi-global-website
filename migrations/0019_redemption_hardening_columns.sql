-- 0019_redemption_hardening_columns.sql — PART B of 4 (ALTER TABLE ... ADD COLUMN only).
--
-- *** NOT RE-RUNNABLE AS A WHOLE FILE ***
-- SQLite has no ADD COLUMN IF NOT EXISTS. Paste ONE STATEMENT AT A TIME into D1 Studio.
-- If a statement reports "duplicate column name", that column already exists
-- (the deployed code adds missing columns itself): SKIP it and continue with the next one.
-- This is the only part of migration 0019 that cannot be replayed.
-- Paste A first (0019_redemption_hardening.sql); after B run the verification query at the end,
-- then paste C. Never use `wrangler d1 ... --remote` or `migrations apply`.

-- 1/12  orders: marks TEST-channel orders (no stock, no shipping, removed by "clear test data")
ALTER TABLE orders ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;
-- 2/12  orders: when a PENDING approval expires and its stock is released
ALTER TABLE orders ADD COLUMN pending_expires_at TEXT;

-- 3/12  redemption_portals: M3 may switch approval on; M4 is always on (trigger in part D)
ALTER TABLE redemption_portals ADD COLUMN requires_approval INTEGER NOT NULL DEFAULT 0;
-- 4/12  redemption_portals: random public link token (48 hex chars) that replaces the guessable slug
ALTER TABLE redemption_portals ADD COLUMN open_token TEXT;
-- 5/12  redemption_portals: JSON array of allowed ISO country codes; NULL = the built-in list
ALTER TABLE redemption_portals ADD COLUMN countries_json TEXT;
-- 6/12  redemption_portals: cap on live orders for the whole channel; NULL = no cap
ALTER TABLE redemption_portals ADD COLUMN max_total_orders INTEGER;
-- 7/12  redemption_portals: 1 = Turnstile captcha required on the public form
ALTER TABLE redemption_portals ADD COLUMN captcha_required INTEGER NOT NULL DEFAULT 0;

-- 8/12  redemption_invites: lower(trim(recipient_email))
ALTER TABLE redemption_invites ADD COLUMN email_norm TEXT;
-- 9/12  redemption_invites: how many times a send was claimed (part of the mail idempotency key)
ALTER TABLE redemption_invites ADD COLUMN send_count INTEGER NOT NULL DEFAULT 0;
-- 10/12 redemption_invites: claim marker while email_status = 'SENDING'
ALTER TABLE redemption_invites ADD COLUMN sending_at TEXT;
-- 11/12 redemption_invites: first time the recipient opened the link
ALTER TABLE redemption_invites ADD COLUMN first_opened_at TEXT;
-- 12/12 redemption_invites: 1 = imported while the channel was in TEST
ALTER TABLE redemption_invites ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;

-- VERIFICATION (read-only). Run after all 12 statements. Every row must have found = expected.
SELECT 'B orders columns' AS check_name, COUNT(*) AS found, 2 AS expected
  FROM pragma_table_info('orders') WHERE name IN ('is_test', 'pending_expires_at')
UNION ALL
SELECT 'B redemption_portals columns', COUNT(*), 5
  FROM pragma_table_info('redemption_portals')
  WHERE name IN ('requires_approval', 'open_token', 'countries_json', 'max_total_orders', 'captcha_required')
UNION ALL
SELECT 'B redemption_invites columns', COUNT(*), 5
  FROM pragma_table_info('redemption_invites')
  WHERE name IN ('email_norm', 'send_count', 'sending_at', 'first_opened_at', 'is_test');
