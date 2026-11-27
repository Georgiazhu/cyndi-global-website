-- 0020_tenancy_finish.sql — PART C of 4 (indexes on the new columns + backfills).
-- Paste ONLY after part B succeeded (the verification query of B returns found = expected).
-- RE-RUNNABLE: indexes are IF NOT EXISTS; every backfill is guarded (NOT EXISTS / IS NULL / state checks),
-- so a second run changes no row. Contains NO triggers: the code that is live today keeps working, and the
-- audit_log backfill below also works when the 0019b trigger is already installed (it only fills a NULL client_id).
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
--
-- BEFORE PASTING (run this read-only query ALONE in D1 Studio and keep the result; the owner confirms it):
--   SELECT id, username, display_name, portal_role, showcase_access, status,
--          (lower(email) LIKE '%.invalid') AS is_placeholder_email
--   FROM customers WHERE client_id IS NOT NULL ORDER BY id;
-- What this part does to those accounts:
--   * placeholder-email account bound to a client (the shared HRT storefront login) -> role client_shared,
--     expires_at = 365 days from the moment you paste;
--   * every other ACTIVE account bound to a client -> role client_viewer (least privilege). Promotion to
--     client_admin happens through the invitation flow in the admin page, with an audit row;
--   * the single legacy page-settings row (showcase_meta) is copied to HRT in showcase_meta_client (title, project name,
--     date, recipients: each client reads only its own row);
--   * public sign-ups (client_id IS NULL) get NO row and therefore no capability. They are never auto-created.
-- Indexes on the part B columns
CREATE INDEX IF NOT EXISTS idx_orders_client ON orders(client_id);
CREATE INDEX IF NOT EXISTS idx_redemption_portals_client ON redemption_portals(client_id);
CREATE INDEX IF NOT EXISTS idx_showcase_products_client ON showcase_products(client_id);
CREATE INDEX IF NOT EXISTS idx_client_projects_client ON client_projects(client_id);
-- 1. Shared HRT storefront account: placeholder address ends in .invalid. 365 days (owner decision U5).
INSERT INTO client_users (customer_id, client_id, role, status, expires_at, invited_by, created_at, updated_at)
SELECT c.id, c.client_id, 'client_shared', 'active',
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+365 days'), 'migration:0020',
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM customers c
WHERE c.client_id IS NOT NULL AND c.status = 'active' AND lower(c.email) LIKE '%.invalid'
  AND NOT EXISTS (SELECT 1 FROM client_users u WHERE u.customer_id = c.id);
-- 2. Other active accounts bound to a client: least privilege.
INSERT INTO client_users (customer_id, client_id, role, status, invited_by, created_at, updated_at)
SELECT c.id, c.client_id, 'client_viewer', 'active', 'migration:0020',
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM customers c
WHERE c.client_id IS NOT NULL AND c.status = 'active' AND lower(c.email) NOT LIKE '%.invalid'
  AND NOT EXISTS (SELECT 1 FROM client_users u WHERE u.customer_id = c.id);
-- 3. The old Showcase user table is closed for good (removes the lazy-migration back door).
UPDATE showcase_users SET status = 'migrated' WHERE status = 'active';
-- 3b. Page settings (title, project name, date, recipients): the one legacy row belongs to HRT.
INSERT INTO showcase_meta_client (client_id, data_json, updated_at)
SELECT h.id, m.data_json, m.updated_at
FROM showcase_meta m JOIN clients h ON h.code = 'HRT'
WHERE m.id = 1
  AND NOT EXISTS (SELECT 1 FROM showcase_meta_client x WHERE x.client_id = h.id);
-- 4. client_id on business rows. Rows that cannot be resolved stay NULL (not deleted, not guessed): the
--    report at the end lists them for Cyndi to assign by hand.
-- The catalogue belongs to HRT today (single-tenant data).
UPDATE showcase_products SET client_id = (SELECT id FROM clients WHERE code = 'HRT')
  WHERE client_id IS NULL AND EXISTS (SELECT 1 FROM clients WHERE code = 'HRT');
UPDATE showcase_categories SET client_id = (SELECT id FROM clients WHERE code = 'HRT')
  WHERE client_id IS NULL AND EXISTS (SELECT 1 FROM clients WHERE code = 'HRT');
UPDATE orders SET client_id = (SELECT c.client_id FROM customers c WHERE c.id = orders.customer_id)
  WHERE client_id IS NULL AND customer_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM customers c WHERE c.id = orders.customer_id AND c.client_id IS NOT NULL);
UPDATE client_projects SET client_id = (SELECT c.client_id FROM customers c WHERE CAST(c.id AS TEXT) = client_projects.user_id)
  WHERE client_id IS NULL
    AND EXISTS (SELECT 1 FROM customers c WHERE CAST(c.id AS TEXT) = client_projects.user_id AND c.client_id IS NOT NULL);
UPDATE client_showcase_pools SET client_id = (SELECT c.client_id FROM customers c WHERE CAST(c.id AS TEXT) = client_showcase_pools.customer_id)
  WHERE client_id IS NULL
    AND EXISTS (SELECT 1 FROM customers c WHERE CAST(c.id AS TEXT) = client_showcase_pools.customer_id AND c.client_id IS NOT NULL);
UPDATE redemption_portals SET client_id = (SELECT c.client_id FROM customers c WHERE CAST(c.id AS TEXT) = redemption_portals.customer_id)
  WHERE client_id IS NULL
    AND EXISTS (SELECT 1 FROM customers c WHERE CAST(c.id AS TEXT) = redemption_portals.customer_id AND c.client_id IS NOT NULL);
UPDATE redemption_invites SET client_id = (SELECT p.client_id FROM redemption_portals p WHERE p.id = redemption_invites.portal_id)
  WHERE client_id IS NULL
    AND EXISTS (SELECT 1 FROM redemption_portals p WHERE p.id = redemption_invites.portal_id AND p.client_id IS NOT NULL);
-- 5. Tables created by 0019 (S1): fill an empty client_id from the channel or the order.
UPDATE redemption_claims SET client_id = (SELECT p.client_id FROM redemption_portals p WHERE p.id = redemption_claims.portal_id)
  WHERE client_id IS NULL
    AND EXISTS (SELECT 1 FROM redemption_portals p WHERE p.id = redemption_claims.portal_id AND p.client_id IS NOT NULL);
UPDATE email_outbox SET client_id = (SELECT o.client_id FROM orders o
    WHERE o.order_no = substr(email_outbox.ref, 1, instr(email_outbox.ref || ':', ':') - 1))
  WHERE client_id IS NULL
    AND EXISTS (SELECT 1 FROM orders o
      WHERE o.order_no = substr(email_outbox.ref, 1, instr(email_outbox.ref || ':', ':') - 1) AND o.client_id IS NOT NULL);
-- 6. audit_log. Only rows whose client can be resolved are touched: an unconditional "SET client_id = (subquery)"
--    would write NULL over NULL when the subquery is empty, and the narrow 0019b trigger refuses every update
--    except NULL -> value. The EXISTS guard keeps each statement inside that one allowed change, so this
--    works with or without the trigger and a second run touches nothing.
UPDATE audit_log SET client_id = (SELECT p.client_id FROM redemption_portals p WHERE p.id = audit_log.entity_id)
  WHERE client_id IS NULL AND entity = 'channel'
    AND EXISTS (SELECT 1 FROM redemption_portals p WHERE p.id = audit_log.entity_id AND p.client_id IS NOT NULL);
UPDATE audit_log SET client_id = (SELECT o.client_id FROM orders o WHERE o.order_no = audit_log.entity_id)
  WHERE client_id IS NULL AND entity IN ('order', 'redemption_order')
    AND EXISTS (SELECT 1 FROM orders o WHERE o.order_no = audit_log.entity_id AND o.client_id IS NOT NULL);
UPDATE audit_log SET client_id = (SELECT p.client_id FROM client_projects p WHERE p.project_no = audit_log.entity_id)
  WHERE client_id IS NULL AND entity = 'project'
    AND EXISTS (SELECT 1 FROM client_projects p WHERE p.project_no = audit_log.entity_id AND p.client_id IS NOT NULL);
-- VERIFICATION (read-only). Every row must have found = expected.
-- (D1 allows at most 5 terms in one compound SELECT, so the checks are grouped.)
SELECT 'C bound active accounts without a membership row' AS check_name, COUNT(*) AS found, 0 AS expected
  FROM customers c
  WHERE c.client_id IS NOT NULL AND c.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM client_users u WHERE u.customer_id = c.id)
UNION ALL
SELECT 'C membership rows that break the backfill rules', (
    SELECT COUNT(*) FROM client_users WHERE role = 'client_shared' AND expires_at IS NULL
  ) + (
    SELECT COUNT(*) FROM client_users u JOIN customers c ON c.id = u.customer_id
    WHERE u.invited_by = 'migration:0020' AND c.client_id IS NULL
  ) + (
    SELECT COUNT(*) FROM client_users WHERE invited_by = 'migration:0020' AND role NOT IN ('client_viewer', 'client_shared')
  ), 0
UNION ALL
SELECT 'C showcase_users still active, or HRT page settings not copied', (
    SELECT COUNT(*) FROM showcase_users WHERE status = 'active'
  ) + (
    SELECT COUNT(*) FROM showcase_meta m JOIN clients h ON h.code = 'HRT'
    WHERE m.id = 1 AND NOT EXISTS (SELECT 1 FROM showcase_meta_client x WHERE x.client_id = h.id)
  ), 0
UNION ALL
SELECT 'C audit_log rows that could be assigned but are not', COUNT(*), 0
  FROM audit_log a
  WHERE a.client_id IS NULL AND (
    (a.entity = 'channel' AND EXISTS (SELECT 1 FROM redemption_portals p WHERE p.id = a.entity_id AND p.client_id IS NOT NULL))
    OR (a.entity IN ('order', 'redemption_order') AND EXISTS (SELECT 1 FROM orders o WHERE o.order_no = a.entity_id AND o.client_id IS NOT NULL))
    OR (a.entity = 'project' AND EXISTS (SELECT 1 FROM client_projects p WHERE p.project_no = a.entity_id AND p.client_id IS NOT NULL)))
UNION ALL
SELECT 'C indexes', COUNT(*), 4
  FROM sqlite_master
  WHERE type = 'index' AND name IN ('idx_orders_client', 'idx_redemption_portals_client',
    'idx_showcase_products_client', 'idx_client_projects_client');
-- REPORT (read-only, information only, no expected value): rows that still have no client and need a manual
-- decision by Cyndi. Run it ALONE after the verification query:
--   SELECT 'orders' AS t, COUNT(*) AS n FROM orders WHERE client_id IS NULL
--   UNION ALL SELECT 'client_projects', COUNT(*) FROM client_projects WHERE client_id IS NULL
--   UNION ALL SELECT 'redemption_portals', COUNT(*) FROM redemption_portals WHERE client_id IS NULL
--   UNION ALL SELECT 'showcase_products', COUNT(*) FROM showcase_products WHERE client_id IS NULL;
-- And the role split, to compare with the pre-check:
--   SELECT role, COUNT(*) FROM client_users GROUP BY role;
