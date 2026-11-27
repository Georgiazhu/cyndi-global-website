-- 0020b_tenancy_after_deploy.sql — PART D of 4 (triggers). PASTE AFTER THE NEW CODE IS LIVE.
-- Order: A -> B (one statement at a time) -> C -> deploy the S2 code and check it -> D (this file).
-- RE-RUNNABLE: every statement is CREATE TRIGGER IF NOT EXISTS. Paste the whole file into D1 Studio.
-- The functions never create triggers (functions/_lib/tenancy-schema.js); only this file does.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
--
-- Safety net for "a client always keeps one active client_admin" (user-permission-design.md §5.3). The main
-- protection is in the code (one conditional UPDATE); these triggers catch every other way to get there
-- (D1 Studio, a bug, a race). D1 serialises writes, so two admins demoting each other at the same moment
-- cannot both succeed: the second statement finds no other admin and fails with LAST_CLIENT_ADMIN.
-- "Another admin" means another client_users row of the same client with role client_admin, status active
-- and a customers row that is still active.
-- 1. Demote, disable or move the last active client_admin.
CREATE TRIGGER IF NOT EXISTS trg_client_admin_keep_upd
BEFORE UPDATE OF role, status, client_id ON client_users
WHEN OLD.role = 'client_admin' AND OLD.status = 'active'
  AND (NEW.role <> 'client_admin' OR NEW.status <> 'active' OR NEW.client_id <> OLD.client_id)
  AND NOT EXISTS (
    SELECT 1 FROM client_users o JOIN customers c ON c.id = o.customer_id
    WHERE o.client_id = OLD.client_id AND o.role = 'client_admin' AND o.status = 'active'
      AND c.status = 'active' AND o.customer_id <> OLD.customer_id)
BEGIN SELECT RAISE(ABORT, 'LAST_CLIENT_ADMIN'); END;
-- 2. Delete the last active client_admin.
CREATE TRIGGER IF NOT EXISTS trg_client_admin_keep_del
BEFORE DELETE ON client_users
WHEN OLD.role = 'client_admin' AND OLD.status = 'active'
  AND NOT EXISTS (
    SELECT 1 FROM client_users o JOIN customers c ON c.id = o.customer_id
    WHERE o.client_id = OLD.client_id AND o.role = 'client_admin' AND o.status = 'active'
      AND c.status = 'active' AND o.customer_id <> OLD.customer_id)
BEGIN SELECT RAISE(ABORT, 'LAST_CLIENT_ADMIN'); END;
-- 3. Disable the customer account of the last active client_admin. To switch a whole client off, set
--    clients.status = 'disabled' instead: every user of that client is refused at once.
CREATE TRIGGER IF NOT EXISTS trg_client_admin_keep_customer
BEFORE UPDATE OF status ON customers
WHEN OLD.status = 'active' AND NEW.status <> 'active'
  AND EXISTS (SELECT 1 FROM client_users m
    WHERE m.customer_id = OLD.id AND m.role = 'client_admin' AND m.status = 'active')
  AND NOT EXISTS (
    SELECT 1 FROM client_users o JOIN customers c ON c.id = o.customer_id
    WHERE o.client_id = (SELECT m2.client_id FROM client_users m2 WHERE m2.customer_id = OLD.id)
      AND o.role = 'client_admin' AND o.status = 'active' AND c.status = 'active' AND o.customer_id <> OLD.id)
BEGIN SELECT RAISE(ABORT, 'LAST_CLIENT_ADMIN'); END;
-- VERIFICATION (read-only). found must equal expected.
SELECT 'D triggers' AS check_name, COUNT(*) AS found, 3 AS expected
  FROM sqlite_master
  WHERE type = 'trigger' AND name IN ('trg_client_admin_keep_upd', 'trg_client_admin_keep_del', 'trg_client_admin_keep_customer');
-- ROLLBACK: paste this BEFORE rolling the code back (A, B and C never need a rollback).
--   DROP TRIGGER IF EXISTS trg_client_admin_keep_upd;
--   DROP TRIGGER IF EXISTS trg_client_admin_keep_del;
--   DROP TRIGGER IF EXISTS trg_client_admin_keep_customer;
