-- 0023_mockup_comment_images_limit.sql — a comment or a return reason may carry up to 10 images (was 3).
-- The only database rule behind the old limit is the CHECK (position BETWEEN 1 AND 3) of mockup_comment_images. SQLite cannot change a CHECK,
-- so this file rebuilds the table with BETWEEN 1 AND 10 and keeps every row (ids, positions, keys, hashes). Nothing else refers to the table.
-- The design set (12 images per round) needs no database change: mockup_files.position has no upper bound.
-- Paste order: after 0022 (A, B, C and D). Paste the WHOLE file once; it is RE-RUNNABLE (it starts by dropping its own scratch table).
-- Dropping the old table also drops its three triggers; they are created again at the end (the same ones as 0022b part D).
-- The code works on both shapes: a database that still has the old CHECK refuses an image number 4 with SCHEMA_OUTDATED (503) and says to paste this file.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
DROP TABLE IF EXISTS mockup_comment_images_v23;
CREATE TABLE mockup_comment_images_v23 (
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
INSERT INTO mockup_comment_images_v23 (id, comment_id, mockup_id, client_id, position, r2_key, content_type, size_bytes, sha256, created_at)
  SELECT id, comment_id, mockup_id, client_id, position, r2_key, content_type, size_bytes, sha256, created_at FROM mockup_comment_images;
DROP TABLE mockup_comment_images;
ALTER TABLE mockup_comment_images_v23 RENAME TO mockup_comment_images;
CREATE INDEX IF NOT EXISTS idx_mockup_comment_images_comment ON mockup_comment_images(comment_id, position);
CREATE TRIGGER IF NOT EXISTS trg_mockup_comment_images_ins
BEFORE INSERT ON mockup_comment_images
WHEN NOT EXISTS (
  SELECT 1 FROM mockup_comments c JOIN mockups m ON m.id = c.mockup_id AND m.client_id = c.client_id
  WHERE c.id = NEW.comment_id AND c.mockup_id = NEW.mockup_id AND c.client_id = NEW.client_id AND m.status <> 'void')
BEGIN SELECT RAISE(ABORT, 'MOCKUP_NOT_FOUND'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockup_comment_images_upd
BEFORE UPDATE ON mockup_comment_images
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_mockup_comment_images_del
BEFORE DELETE ON mockup_comment_images
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_IMMUTABLE'); END;
-- VERIFICATION (read-only). found must equal expected.
SELECT '0023 table allows 10 images per comment' AS check_name, COUNT(*) AS found, 1 AS expected
  FROM sqlite_master WHERE type = 'table' AND name = 'mockup_comment_images' AND sql LIKE '%BETWEEN 1 AND 10%'
UNION ALL
SELECT '0023 index and scratch table', (SELECT COUNT(*) FROM sqlite_master WHERE name = 'idx_mockup_comment_images_comment') + (SELECT COUNT(*) FROM sqlite_master WHERE name = 'mockup_comment_images_v23'), 1
UNION ALL
SELECT '0023 comment-image triggers', COUNT(*), 3
  FROM sqlite_master WHERE type = 'trigger' AND name IN ('trg_mockup_comment_images_ins', 'trg_mockup_comment_images_upd', 'trg_mockup_comment_images_del');
-- ROLLBACK: not needed. A table that allows 10 positions works with the old code (it never writes more than 3). Do NOT shrink it again once comments with more than 3 images exist.
