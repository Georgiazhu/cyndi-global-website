// Schema for the price offers of an order: migration 0026 (A: table, B: orders columns, C: append-only triggers).
// The SQL files in migrations/ mirror these constants; tests/migration-0026.test.mjs compares both.
// Like selection-schema.js: the function creates the table and adds the missing columns defensively, so the code keeps working
// before the owner pastes the migration. It NEVER creates triggers (part C), never deletes or backfills.
import { runOnce } from './ready-once.js';
import { tenAddMissingColumns } from './tenancy-schema.js';
import { ddlObjectNames, schemaPresent } from './schema-probe.js';

export const PRICE_TABLES_DDL = [
  `CREATE TABLE IF NOT EXISTS order_price_offers (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    order_no       TEXT NOT NULL,
    version        INTEGER NOT NULL CHECK (version >= 1),
    items_json     TEXT NOT NULL,
    goods          REAL NOT NULL,
    fees           REAL NOT NULL,
    shipping       REAL NOT NULL,
    total          REAL NOT NULL,
    status         TEXT NOT NULL DEFAULT 'offered' CHECK (status IN ('offered','accepted','questioned','superseded')),
    estimate_total REAL NOT NULL,
    offered_by     TEXT NOT NULL,
    offered_at     TEXT NOT NULL,
    decided_by     TEXT,
    decided_at     TEXT,
    reason         TEXT CHECK (reason IS NULL OR length(reason) <= 600),
    UNIQUE (order_no, version)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_price_offers_order ON order_price_offers(order_no, version)',
];
// Part B: [table, column, definition]. Fixed literals, never user input.
export const PRICE_COLUMNS = [
  ['orders', 'price_state', "TEXT NOT NULL DEFAULT 'fixed'"],
  ['orders', 'shipping_charge', 'REAL'],
  ['orders', 'price_version', 'INTEGER NOT NULL DEFAULT 0'],
];
export const PRICE_STATES = Object.freeze(['fixed', 'estimate', 'offered', 'questioned', 'accepted']);

export const PRICE_PROBE = {
  objects: ddlObjectNames(PRICE_TABLES_DDL),
  columns: PRICE_COLUMNS.map(([t, c]) => `${t}.${c}`),
};
const done = new WeakSet();
/** Table and columns of 0026 A/B. The orders table itself comes from 0005 and the dashboard schema. */
export function ensureOrderPricingSchema(db) {
  return runOnce(done, db, async () => {
    if (await schemaPresent(db, PRICE_PROBE)) return;
    for (const sql of PRICE_TABLES_DDL) await db.prepare(sql).run();
    await tenAddMissingColumns(db, PRICE_COLUMNS);
  });
}
