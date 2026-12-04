-- Showcase: allow individual products to be hidden from the live showcase page.
-- Runtime ensureSchema() in functions/api/{admin/,}showcase.js applies the same
-- column automatically; this migration is for explicit local/production runs.
ALTER TABLE showcase_products ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
