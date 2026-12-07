// Schema for stock receipts: migration 0028 (A: tables, B: two columns, C: append-only triggers, index and the go-live setting).
// The SQL files in migrations/ mirror these constants; tests/migration-0028.test.mjs compares both.
// Like order-pricing-schema.js: the function creates the tables and adds the missing columns defensively, so the code keeps working
// before the owner pastes the migration. It never creates triggers (part C), never deletes or backfills.
import { runOnce } from './ready-once.js';
import { tenAddMissingColumns } from './tenancy-schema.js';
import { ddlObjectNames, schemaPresent } from './schema-probe.js';
export const RECEIPT_TABLES_DDL = [
  `CREATE TABLE IF NOT EXISTS stock_receipts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_no      TEXT NOT NULL UNIQUE,
    request_key     TEXT NOT NULL UNIQUE,
    order_no        TEXT NOT NULL,
    client_id       INTEGER NOT NULL,
    project_no      TEXT,
    shipment_id     INTEGER,
    received_on     TEXT NOT NULL,
    received_by     TEXT NOT NULL,
    closes_short    INTEGER NOT NULL DEFAULT 0 CHECK (closes_short IN (0, 1)),
    has_discrepancy INTEGER NOT NULL DEFAULT 0 CHECK (has_discrepancy IN (0, 1)),
    note            TEXT CHECK (note IS NULL OR length(note) <= 500),
    created_at      TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_stock_receipts_order ON stock_receipts(order_no, id)',
  'CREATE INDEX IF NOT EXISTS idx_stock_receipts_client ON stock_receipts(client_id, id)',
  `CREATE TABLE IF NOT EXISTS stock_receipt_lines (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_id  INTEGER NOT NULL REFERENCES stock_receipts(id),
    order_no    TEXT NOT NULL,
    product_id  TEXT NOT NULL,
    color_id    TEXT NOT NULL DEFAULT '',
    size        TEXT NOT NULL DEFAULT '',
    sku         TEXT NOT NULL,
    ordered_qty INTEGER NOT NULL CHECK (ordered_qty >= 0),
    good_qty    INTEGER NOT NULL CHECK (good_qty >= 0),
    damaged_qty INTEGER NOT NULL CHECK (damaged_qty >= 0),
    over_ok     INTEGER NOT NULL DEFAULT 0 CHECK (over_ok IN (0, 1)),
    CHECK (good_qty + damaged_qty > 0),
    UNIQUE (receipt_id, product_id, color_id, size)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_receipt_lines_key ON stock_receipt_lines(order_no, product_id, color_id, size)',
  `CREATE TABLE IF NOT EXISTS stock_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
];
// Part B: [table, column, definition]. Fixed literals, never user input.
export const RECEIPT_COLUMNS = [
  ['inventory_movements', 'receipt_id', 'INTEGER'],
  ['inventory', 'catalog_hidden', 'INTEGER NOT NULL DEFAULT 0'],
];
export const RECEIPT_PROBE = {
  objects: ddlObjectNames(RECEIPT_TABLES_DDL),
  columns: RECEIPT_COLUMNS.map(([t, c]) => `${t}.${c}`),
};
export const TRACKING_FROM_KEY = 'receipts_tracking_from';
const done = new WeakSet();
/** Tables and columns of 0028 A/B, and the go-live setting (part C inserts the same row). The inventory tables come from 0013. */
export function ensureStockReceiptSchema(db) {
  return runOnce(done, db, async () => {
    if (!await schemaPresent(db, RECEIPT_PROBE)) {
      for (const sql of RECEIPT_TABLES_DDL) await db.prepare(sql).run();
      await tenAddMissingColumns(db, RECEIPT_COLUMNS);
    }
    const now = new Date().toISOString();
    await db.prepare('INSERT OR IGNORE INTO stock_settings (key, value, updated_at) VALUES (?1, ?2, ?2)').bind(TRACKING_FROM_KEY, now).run();
  });
}
