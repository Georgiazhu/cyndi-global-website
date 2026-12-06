-- LOCAL DEMO ONLY (a copy of the local state, never a real database). Re-runnable.
-- Adds demo data for the product-only Shortlist / design options / price states flow on top of the earlier demo projects:
--   PRJ-26-009  products-only Shortlist draft          PRJ-26-005  submitted Shortlist, mockups in progress (two options on one)
--   PRJ-26-014  approved, no order yet                 PRJ-26-012  three orders: accepted, estimate, final price ready
--   PRJ-26-013  shipped order with tracking (accepted) + a questioned price
-- Order of use: apply migrations 0025..0027 first, run this file, then re-run 0027_mockup_options_after_deploy.sql
-- (this file drops the option insert / update triggers for its own inserts; the after-deploy file recreates them).
DROP TRIGGER IF EXISTS trg_mockup_options_ins;
DROP TRIGGER IF EXISTS trg_mockup_options_upd;
DROP TRIGGER IF EXISTS trg_mockup_options_del;

-- legacy approved demo mockups: option A, picked
INSERT INTO mockup_options (mockup_id, round, label, description, position, created_by, created_at)
SELECT m.id, m.round, 'A', 'Front chest logo, 8 cm', 0, 'system', m.created_at FROM mockups m
WHERE m.status = 'approved' AND NOT EXISTS (SELECT 1 FROM mockup_options o WHERE o.mockup_id = m.id);
UPDATE mockups SET picked_option_id = (SELECT o.id FROM mockup_options o WHERE o.mockup_id = mockups.id AND o.round = mockups.round ORDER BY o.id LIMIT 1),
  picked_by = decided_by, picked_at = decided_at
WHERE status = 'approved' AND picked_option_id IS NULL;

-- a second design option on the submitted mockup of PRJ-26-005
INSERT INTO mockup_options (mockup_id, round, label, description, position, created_by, created_at)
SELECT 1, 1, 'B', 'Tone-on-tone print, 6 cm', 1, 'system', '2026-11-27T07:42:00.000Z'
WHERE EXISTS (SELECT 1 FROM mockups WHERE id = 1) AND NOT EXISTS (SELECT 1 FROM mockup_options WHERE mockup_id = 1 AND label = 'B');

-- PRJ-26-012: ORD-26-012-01 accepted (offer v1), -02 estimate, -03 final price ready
INSERT OR IGNORE INTO orders (order_no, customer_name, customer_email, customer_phone, company, notes, items_json, item_count, total, status, created_at, status_updated_at,
  customer_id, project_no, source_type, order_channel, origin_type, approval_status, fulfilment_status, shipping_name, shipping_email, shipping_phone, shipping_country_code,
  shipping_state, shipping_city, shipping_postal_code, shipping_address_line1, shipping_address_line2, is_test, client_id, price_state, price_version)
SELECT 'ORD-26-012-0' || n, customer_name, customer_email, customer_phone, company, notes, items_json, item_count, total, 'confirmed', '2026-12-0' || (n + 3) || 'T09:00:00.000Z', '2026-12-0' || (n + 3) || 'T09:00:00.000Z',
  customer_id, project_no, source_type, order_channel, origin_type, approval_status, fulfilment_status, shipping_name, shipping_email, shipping_phone, shipping_country_code,
  shipping_state, shipping_city, shipping_postal_code, shipping_address_line1, shipping_address_line2, is_test, client_id, 'estimate', 0
FROM orders, (SELECT 2 AS n UNION SELECT 3) WHERE order_no = 'ORD-26-012-01';
INSERT OR IGNORE INTO order_price_offers (order_no, version, items_json, goods, fees, shipping, total, status, estimate_total, offered_by, offered_at, decided_by, decided_at)
-- Offer amounts come from the lines (offers are frozen by a trigger, so they are inserted right): Products = sum of quantity x unit price (goods only),
-- Fees = setup + print x pieces + additional of every line (a stored lineTotal is all-in), Final price = Products + Fees + Shipping, estimate = Products.
SELECT o.order_no, 1, o.items_json, x.goods, x.fees, 450, ROUND(x.goods + x.fees + 450, 2), 'accepted', x.goods, 'admin', '2026-12-02T10:00:00.000Z', 'Demo client admin', '2026-12-03T10:00:00.000Z'
FROM orders o JOIN (SELECT order_no AS no,
    ROUND(SUM(json_extract(j.value, '$.quantity') * json_extract(j.value, '$.unitPrice')), 2) AS goods,
    ROUND(SUM(COALESCE(json_extract(j.value, '$.setupFee'), 0) + json_extract(j.value, '$.quantity') * COALESCE(json_extract(j.value, '$.printFee'), 0) + COALESCE(json_extract(j.value, '$.additionalFee'), 0)), 2) AS fees
  FROM orders, json_each(orders.items_json) j WHERE order_no = 'ORD-26-012-01' GROUP BY order_no) x ON x.no = o.order_no;
UPDATE orders SET price_state = 'accepted', price_version = 1, shipping_charge = 450, total = (SELECT total FROM order_price_offers WHERE order_no = 'ORD-26-012-01' AND version = 1)
WHERE order_no = 'ORD-26-012-01' AND price_state <> 'accepted';
INSERT OR IGNORE INTO order_price_offers (order_no, version, items_json, goods, fees, shipping, total, status, estimate_total, offered_by, offered_at)
SELECT o.order_no, 1, o.items_json, x.goods, x.fees, 380, ROUND(x.goods + x.fees + 380, 2), 'offered', x.goods, 'admin', '2026-12-06T10:00:00.000Z'
FROM orders o JOIN (SELECT order_no AS no,
    ROUND(SUM(json_extract(j.value, '$.quantity') * json_extract(j.value, '$.unitPrice')), 2) AS goods,
    ROUND(SUM(COALESCE(json_extract(j.value, '$.setupFee'), 0) + json_extract(j.value, '$.quantity') * COALESCE(json_extract(j.value, '$.printFee'), 0) + COALESCE(json_extract(j.value, '$.additionalFee'), 0)), 2) AS fees
  FROM orders, json_each(orders.items_json) j WHERE order_no = 'ORD-26-012-03' GROUP BY order_no) x ON x.no = o.order_no;
UPDATE orders SET price_state = 'offered', price_version = 1, shipping_charge = 380 WHERE order_no = 'ORD-26-012-03' AND price_state = 'estimate';
UPDATE orders SET total = (SELECT goods FROM order_price_offers o WHERE o.order_no = 'ORD-26-012-03' AND o.version = 1) WHERE order_no IN ('ORD-26-012-02', 'ORD-26-012-03') AND price_state IN ('estimate', 'offered');

-- PRJ-26-013: the shipped order (with the existing tracked shipment) is accepted, the other has a questioned price
INSERT OR IGNORE INTO order_price_offers (order_no, version, items_json, goods, fees, shipping, total, status, estimate_total, offered_by, offered_at, decided_by, decided_at)
SELECT order_no, 1, items_json, total, 0, 300, total + 300, 'accepted', total, 'admin', '2026-12-01T10:00:00.000Z', 'Demo client admin', '2026-12-02T10:00:00.000Z' FROM orders WHERE order_no = 'ORD-26-013-01';
UPDATE orders SET price_state = 'accepted', price_version = 1, shipping_charge = 300, total = total + 300 WHERE order_no = 'ORD-26-013-01' AND price_state = 'fixed';
INSERT OR IGNORE INTO order_price_offers (order_no, version, items_json, goods, fees, shipping, total, status, estimate_total, offered_by, offered_at, decided_by, decided_at, reason)
SELECT order_no, 1, items_json, total, 0, 500, total + 500, 'questioned', total, 'admin', '2026-12-04T10:00:00.000Z', 'Demo client admin', '2026-12-05T10:00:00.000Z', 'Shipping looks high for this quantity, please re-check.' FROM orders WHERE order_no = 'ORD-26-013-02';
UPDATE orders SET price_state = 'questioned', price_version = 1, shipping_charge = 500 WHERE order_no = 'ORD-26-013-02' AND price_state = 'fixed';
