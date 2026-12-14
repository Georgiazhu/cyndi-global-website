-- 0033_campaign_preview.sql — ONE file, three small parts. Campaign PREVIEW replaces the old TEST status.
-- Part 1: new table redemption_previews (preview links of a campaign: only a SHA-256 hash of the token is stored, 7 days),
--         with the member who made the link and an index on expires_at for the lazy clean-up.
-- Part 2: clean-up of the old test data of every campaign that is still in the retired status 'TEST', the same way the old
--         "Clear test data" button did: delete the is_test = 1 claims, stock lines, orders and invites of those campaigns, and
--         give every real invite that a test order had redeemed a NEW token and its "not sent / not redeemed" state back.
--         Only campaigns in status 'TEST' are touched. Real (is_test = 0) orders, claims and invites are never deleted.
-- Part 3: every campaign that is still in 'TEST' goes back to 'DRAFT'. The orders.is_test and redemption_invites.is_test columns stay.
-- Paste order: after 0032. Paste this whole file once. It is safe before or after the matching code deploy: the code reads a
-- leftover 'TEST' status as DRAFT and creates the table itself when it is missing.
-- RE-RUNNABLE: CREATE ... IF NOT EXISTS; parts 2 and 3 only look at campaigns that are still 'TEST' and part 3 ends that, so a
--         second run changes nothing.
-- Mirrors functions/_lib/redemption-schema.js; tests/migration-0033.test.mjs compares both and runs the clean-up on sample data.
-- ROLLBACK (only if ever needed): DROP TABLE IF EXISTS redemption_previews;  The clean-up and the TEST -> DRAFT change are not
--         reversed (the deleted rows were test rows only).
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
CREATE TABLE IF NOT EXISTS redemption_previews (
  id         TEXT PRIMARY KEY,
  portal_id  TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  issued_by  TEXT NOT NULL,
  client_id  INTEGER,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_previews_portal ON redemption_previews(portal_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_previews_expires ON redemption_previews(expires_at);
-- Part 2a: real invites that a test order redeemed: new token, back to "not sent, not redeemed". (Before the orders are deleted.)
UPDATE redemption_invites SET token = lower(hex(randomblob(32))), is_redeemed = 0, redeemed_at = NULL, order_id = NULL,
    email_status = 'PENDING', email_sent_at = NULL, email_error = NULL, sending_at = NULL, first_opened_at = NULL, send_count = 0
  WHERE is_test = 0
    AND portal_id IN (SELECT id FROM redemption_portals WHERE status = 'TEST')
    AND order_id IN (SELECT order_no FROM orders WHERE is_test = 1 AND portal_id IN (SELECT id FROM redemption_portals WHERE status = 'TEST'));
-- Part 2b: test claims, stock lines, orders and invites.
DELETE FROM redemption_claims
  WHERE portal_id IN (SELECT id FROM redemption_portals WHERE status = 'TEST')
    AND (order_no IN (SELECT order_no FROM orders WHERE is_test = 1)
      OR invite_id IN (SELECT id FROM redemption_invites WHERE is_test = 1));
DELETE FROM order_stock_lines
  WHERE order_no IN (SELECT order_no FROM orders WHERE is_test = 1 AND portal_id IN (SELECT id FROM redemption_portals WHERE status = 'TEST'));
DELETE FROM orders
  WHERE is_test = 1 AND portal_id IN (SELECT id FROM redemption_portals WHERE status = 'TEST');
DELETE FROM redemption_invites
  WHERE is_test = 1 AND portal_id IN (SELECT id FROM redemption_portals WHERE status = 'TEST');
-- Part 3.
UPDATE redemption_portals SET status = 'DRAFT' WHERE status = 'TEST';
-- VERIFICATION (read-only). found must equal expected.
SELECT 'preview table' AS check_name, COUNT(*) AS found, 1 AS expected
  FROM sqlite_master WHERE type = 'table' AND name = 'redemption_previews'
UNION ALL
SELECT 'preview index', COUNT(*), 1
  FROM sqlite_master WHERE type = 'index' AND name = 'idx_previews_portal'
UNION ALL
SELECT 'preview expiry index', COUNT(*), 1
  FROM sqlite_master WHERE type = 'index' AND name = 'idx_previews_expires'
UNION ALL
SELECT 'campaigns still in TEST', COUNT(*), 0
  FROM redemption_portals WHERE status = 'TEST'
UNION ALL
SELECT 'test orders or invites left in draft campaigns', COUNT(*), 0
  FROM (SELECT o.order_no FROM orders o JOIN redemption_portals p ON p.id = o.portal_id WHERE o.is_test = 1 AND p.status = 'DRAFT'
        UNION ALL
        SELECT i.id FROM redemption_invites i JOIN redemption_portals p ON p.id = i.portal_id WHERE i.is_test = 1 AND p.status = 'DRAFT');
