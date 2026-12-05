-- 0024_product_requests.sql — "Ask Cyndi to add to a project": requests from the Catalog (new table only, ONE part).
-- Paste order: after 0023. Paste the WHOLE file once. It is RE-RUNNABLE: CREATE ... IF NOT EXISTS only, no trigger, no data change.
-- The code (functions/_lib/product-requests.js) creates the same table and indexes when it first runs, so the order of deploy and paste does not matter.
-- A pending request is unique per project and product (partial unique index). Status: pending -> added (Cyndi put the product on the Showcase list) or dismissed.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
CREATE TABLE IF NOT EXISTS project_product_requests (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project_no   TEXT NOT NULL REFERENCES client_projects(project_no),
  client_id    INTEGER NOT NULL REFERENCES clients(id),
  product_id   TEXT NOT NULL,
  product_name TEXT NOT NULL DEFAULT '',
  requested_by INTEGER REFERENCES customers(id),
  requester    TEXT NOT NULL DEFAULT '',
  note         TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','added','dismissed')),
  created_at   TEXT NOT NULL,
  resolved_at  TEXT,
  resolved_by  TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_product_requests_pending ON project_product_requests(project_no, product_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_product_requests_client ON project_product_requests(client_id, status, id);
-- VERIFICATION (read-only). found must equal expected.
SELECT '0024 table and indexes' AS check_name, COUNT(*) AS found, 3 AS expected
  FROM sqlite_master WHERE name IN ('project_product_requests', 'ux_product_requests_pending', 'idx_product_requests_client');
-- ROLLBACK: not needed (the code works without rows). To undo: DROP TABLE project_product_requests; (it holds only requests, nothing else refers to it).
