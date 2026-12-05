-- 0022_mockup_images.sql — PART A of 4 (new table only): images attached to a mockup comment (comments and return reasons).
-- Paste order: A (this file) -> B (0022_mockup_images_columns.sql, ONE STATEMENT AT A TIME) -> C (0022_mockup_images_finish.sql)
--   -> deploy the code -> D (0022b_mockup_images_after_deploy.sql).
-- RE-RUNNABLE: CREATE ... IF NOT EXISTS only. No trigger, no data change.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- The code (functions/_lib/selection-schema.js) creates the same table and adds the part B columns when it first runs, so a
-- database that only has 0021 keeps working; pasting these files gives the same result.
-- Multi-image designs need no new table: mockup_files already holds many files per round; part B adds their order (position).
CREATE TABLE IF NOT EXISTS mockup_comment_images (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  comment_id   INTEGER NOT NULL REFERENCES mockup_comments(id),
  mockup_id    INTEGER NOT NULL REFERENCES mockups(id),
  client_id    INTEGER NOT NULL REFERENCES clients(id),
  position     INTEGER NOT NULL CHECK (position BETWEEN 1 AND 10),
  r2_key       TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/png','image/jpeg','image/webp')),
  size_bytes   INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  sha256       TEXT NOT NULL CHECK (length(sha256) = 64),
  created_at   TEXT NOT NULL,
  UNIQUE (comment_id, position)
);
CREATE INDEX IF NOT EXISTS idx_mockup_comment_images_comment ON mockup_comment_images(comment_id, position);
-- VERIFICATION (read-only). found must equal expected.
SELECT 'A mockup_comment_images table and index' AS check_name, COUNT(*) AS found, 2 AS expected
  FROM sqlite_master
  WHERE name IN ('mockup_comment_images', 'idx_mockup_comment_images_comment');
