// Schema for shipping orders: migration 0029 (B: two columns on orders, C: one unique index). There is no new table.
// The SQL files in migrations/ mirror these constants; tests/migration-0029.test.mjs compares both.
// Like stock-receipt-schema.js: the function adds the missing columns and the index defensively, so the code keeps working before the owner
// pastes the migration. It never deletes and never backfills.
import { runOnce } from './ready-once.js';
import { ensureTenancyColumns, tenAddMissingColumns } from './tenancy-schema.js';
import { schemaPresent } from './schema-probe.js';
import { ensureOrderChannelSchema } from './order-channels.js';
import { ensureRedemptionSchema } from './redemption.js';

// Part B: [table, column, definition]. Fixed literals, never user input.
export const SHIPPING_COLUMNS = [
  ['orders', 'request_key', 'TEXT'],
  ['orders', 'client_ref', 'TEXT'],
];
export const SHIPPING_INDEX_DDL = 'CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_request_key ON orders(client_id, request_key) WHERE request_key IS NOT NULL';
export const SHIPPING_PROBE = {
  objects: ['ux_orders_request_key'],
  columns: SHIPPING_COLUMNS.map(([t, c]) => `${t}.${c}`),
};

const done = new WeakSet();

/** The orders columns the redemption code already needs, plus the two columns and the index of 0029 B and C. */
export function ensureShippingOrderSchema(db) {
  return runOnce(done, db, async () => {
    await ensureRedemptionSchema(db);
    await ensureOrderChannelSchema(db);
    await ensureTenancyColumns(db); // orders.client_id, the first column of the unique index
    if (await schemaPresent(db, SHIPPING_PROBE)) return;
    await tenAddMissingColumns(db, SHIPPING_COLUMNS);
    await db.prepare(SHIPPING_INDEX_DDL).run();
  });
}
