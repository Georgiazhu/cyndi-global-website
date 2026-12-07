// Fixture for the stock receipt tests: the purchase-order world of client A (tests/helpers/admin-orders-world.mjs: one ORD- order for 10 Hoodie
// black S and 5 Tote), migration 0028 applied as the owner pastes it (A, B one statement at a time, C), and callers for the receipt routes
// and the Portal Inventory route. Products: p1 Hoodie (client 7, tracked in the fixture: 5 available, 1 reserved), p3 Tote (client 7, not tracked),
// q1 (client 8). Every name and id is made up.
import { randomUUID } from 'node:crypto';
import * as receipts from '../../functions/api/admin/receipts.js';
import * as clientInventory from '../../functions/api/client/inventory.js';
import { applyOneByOne, applyWhole } from './apply-migration.mjs';
import { MIGRATIONS_0028 } from './selection-fixture.mjs';
import { jsonOf, ordersWorld } from './admin-orders-world.mjs';
export { jsonOf };
export const HOODIE = { productId: 'p1', colorId: 'blk', size: 'S' };
export const TOTE = { productId: 'p3', colorId: '', size: '' };
export const applyReceiptMigration = (sqlite) => {
  applyWhole(sqlite, MIGRATIONS_0028.A);
  applyOneByOne(sqlite, MIGRATIONS_0028.B);
  applyWhole(sqlite, MIGRATIONS_0028.C);
};
export async function receiptsWorld({ status = 'shipped', priceState = null } = {}) {
  const w = await ordersWorld();
  applyReceiptMigration(w.sqlite);
  const cy = w.cookies.cyndi;
  w.setStatus = (to, orderNo = w.orderNo, at = new Date().toISOString()) => w.sqlite.prepare('UPDATE orders SET status = ?, status_updated_at = ? WHERE order_no = ?').run(to, at, orderNo);
  if (status) w.setStatus(status);
  if (priceState) w.sqlite.prepare('UPDATE orders SET price_state = ? WHERE order_no = ?').run(priceState, w.orderNo);
  w.line = (base, good, damaged = 0, extra = {}) => ({ ...base, good, ...(damaged ? { damaged } : {}), ...extra });
  w.body = (lines, extra = {}) => ({ orderNo: w.orderNo, requestKey: randomUUID(), lines, ...extra });
  w.receive = (body, cookie = cy, opts = {}) => w.call(receipts.onRequestPost, '/api/admin/receipts', { cookie, method: 'POST', body, ...opts });
  w.form = (orderNo = w.orderNo, cookie = cy) => w.call(receipts.onRequestGet, `/api/admin/receipts?orderNo=${orderNo}`, { cookie });
  w.view = (query, cookie = cy) => w.call(receipts.onRequestGet, `/api/admin/receipts?${query}`, { cookie });
  w.portal = (who = 'admin') => w.call(clientInventory.onRequestGet, '/api/client/inventory', { cookie: who === null ? undefined : w.cookies[who] });
  w.stock = (sku) => w.sqlite.prepare('SELECT * FROM inventory WHERE sku = ?').get(sku);
  w.variantRow = (v) => w.sqlite.prepare('SELECT * FROM inventory WHERE product_id = ? AND color_id = ? AND size = ?').get(v.productId, v.colorId, v.size);
  w.count = (table, where = '1=1') => w.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get().n;
  return w;
}
