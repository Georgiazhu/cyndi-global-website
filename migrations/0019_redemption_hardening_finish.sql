-- 0019_redemption_hardening_finish.sql — PART C of 4 (indexes on the new columns + backfills).
-- Paste ONLY after part B succeeded (verification query of B returns found = expected).
-- RE-RUNNABLE: indexes are IF NOT EXISTS; every backfill is guarded (IS NULL / state checks), so a
-- second run changes no rows. Contains NO triggers; the code that is live today keeps working.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.

CREATE UNIQUE INDEX IF NOT EXISTS idx_redemption_portals_open_token
  ON redemption_portals(open_token) WHERE open_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_pending_expiry
  ON orders(pending_expires_at) WHERE approval_status = 'PENDING' AND pending_expires_at IS NOT NULL;

-- Already-live open portals must keep requiring approval (the code also derives this from the type).
UPDATE redemption_portals SET requires_approval = 1
  WHERE type = 'OPEN_PORTAL' AND requires_approval = 0;
-- Random 192-bit link token for every open portal that has none. The old slug link stops working:
-- the owner has to re-share the new link (shown in the Portal dashboard).
UPDATE redemption_portals SET open_token = lower(hex(randomblob(24)))
  WHERE type = 'OPEN_PORTAL' AND open_token IS NULL;
UPDATE redemption_invites SET email_norm = lower(trim(recipient_email))
  WHERE email_norm IS NULL;
-- Grace period for approvals that are already waiting: 14 days from now (no surprise mass-cancel).
UPDATE orders SET pending_expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+14 days')
  WHERE approval_status = 'PENDING' AND portal_id IS NOT NULL AND pending_expires_at IS NULL;

-- ---- NOT PART OF THIS RUN: only after TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are set in
-- ---- Cloudflare and the new code is live. Leave it commented until then.
-- UPDATE redemption_portals SET captcha_required = 1 WHERE type = 'OPEN_PORTAL';

-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'C open portals without approval/token' AS check_name, COUNT(*) AS found, 0 AS expected
  FROM redemption_portals WHERE type = 'OPEN_PORTAL' AND (requires_approval <> 1 OR open_token IS NULL)
UNION ALL
SELECT 'C invites without email_norm', COUNT(*), 0
  FROM redemption_invites WHERE email_norm IS NULL
UNION ALL
SELECT 'C pending orders without expiry', COUNT(*), 0
  FROM orders WHERE approval_status = 'PENDING' AND portal_id IS NOT NULL AND pending_expires_at IS NULL
UNION ALL
SELECT 'C indexes', COUNT(*), 2
  FROM sqlite_master
  WHERE type = 'index' AND name IN ('idx_redemption_portals_open_token', 'idx_orders_pending_expiry');
