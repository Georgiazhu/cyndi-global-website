-- Showcase: render an individual product with the compact card
-- (image, MOQ, lead time, colours, sizes, quantity price only).
-- Runtime ensureSchema() in functions/api/{admin/,}showcase.js applies the same
-- column automatically; this migration is for explicit local/production runs.
ALTER TABLE showcase_products ADD COLUMN compact INTEGER NOT NULL DEFAULT 0;
