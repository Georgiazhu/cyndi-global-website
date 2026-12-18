// Fixture for the shipping order tests: the P2 world (client 7 with admin, designer, viewer, buyer and shared accounts, client 8 with admin-b and
// viewer-b; products pa1 Hoodie with 50 + 20 in stock, pa2 Cap with 10, pb1 of client 8 with 5) plus migration 0029 applied the way the owner
// pastes it (B one statement at a time, then C), the Portal and admin routes as callers, and a Cyndi admin cookie. Every name and id is made up.
import { readFileSync } from 'node:fs';
import { applyOneByOne, applyWhole } from './apply-migration.mjs';
import { adminCookie, p2World, req } from './tenancy-fixture.mjs';
import * as portal from '../../functions/api/portal/shipping-orders.js';
import * as adminRoute from '../../functions/api/admin/shipping-orders.js';
import * as shipRoute from '../../functions/api/admin/orders/[orderNo]/ship.js';
import * as adminOrders from '../../functions/api/admin/orders.js';
export { req };
export const MIGRATIONS_0029 = { B: '0029_shipping_orders_columns.sql', C: '0029_shipping_orders_finish.sql' };
export const HOODIE_S = { productId: 'pa1', colorId: 'blk', size: 'S' };
export const HOODIE_M = { productId: 'pa1', colorId: 'blk', size: 'M' };
export const CAP = { productId: 'pa2', colorId: '', size: 'OS' };
export const OTHER_TOTE = { productId: 'pb1', colorId: '', size: 'OS' };
export const DEST = (over = {}) => ({
  name: 'Rita Recipient', phone: '+1 555 0100', countryCode: 'US', state: 'CA', city: 'Springfield', postalCode: '90001',
  address1: '12 Example Street', address2: 'Suite 4', reference: 'GIFT-7', note: 'Please call first', ...over,
});
let seq = 0;
export const key = () => `key-${String(++seq).padStart(6, '0')}-abcdefghij`;
export const jsonOf = async (res) => res.clone().json().catch(() => null);

export async function shippingWorld({ migrate = true, extraEnv = {} } = {}) {
  const w = await p2World();
  Object.assign(w.env, extraEnv);
  if (migrate) {
    applyOneByOne(w.sqlite, MIGRATIONS_0029.B);
    applyWhole(w.sqlite, MIGRATIONS_0029.C);
  }
  try { w.sqlite.exec(readFileSync(new URL('../../migrations/0012_shipments.sql', import.meta.url), 'utf8')); } catch { /* already there */ }
  w.cookies.cyndi = await adminCookie('ops-a');
  w.waits = [];
  w.settle = async () => { while (w.waits.length) await Promise.all(w.waits.splice(0)); };
  const run = (handler, path, { cookie, method = 'GET', body, headers, params = {}, waitUntil = (p) => w.waits.push(p) } = {}) => handler({
    request: req(path, { method, cookie, body, headers }), env: w.env, params, waitUntil,
  });
  w.run = run;
  w.list = (who = 'admin', query = '') => run(portal.onRequestGet, `/api/portal/shipping-orders${query}`, { cookie: w.cookies[who] });
  w.detail = (orderNo, who = 'admin') => run(portal.onRequestGet, `/api/portal/shipping-orders?orderNo=${orderNo}`, { cookie: w.cookies[who] });
  w.post = (body, who = 'admin', opts = {}) => run(portal.onRequestPost, '/api/portal/shipping-orders', { cookie: w.cookies[who], method: 'POST', body, ...opts });
  w.body = (lines, over = {}) => ({ action: 'create', requestKey: key(), destination: DEST(), lines, ...over });
  w.create = (lines, who = 'admin', over = {}) => w.post(w.body(lines, over), who);
  w.preview = (lines, who = 'admin', over = {}) => w.post({ ...w.body(lines, over), action: 'preview' }, who);
  w.cancel = (orderNo, who = 'admin') => w.post({ action: 'cancel', orderNo }, who);
  w.adminList = (query = '', cookie = w.cookies.cyndi) => run(adminRoute.onRequestGet, `/api/admin/shipping-orders${query}`, { cookie });
  w.adminPost = (body, cookie = w.cookies.cyndi) => run(adminRoute.onRequestPost, '/api/admin/shipping-orders', { cookie, method: 'POST', body });
  w.edit = (orderNo, fields, cookie = w.cookies.cyndi) => w.adminPost({ action: 'updateDestination', orderNo, expectedStatus: 'processing', fields }, cookie);
  w.ship = (orderNo, body = {}, cookie = w.cookies.cyndi) => run(shipRoute.onRequestPost, `/api/admin/orders/${orderNo}/ship`,
    { cookie, method: 'POST', body: { expectedStatus: 'processing', carrier: 'TestCarrier', trackingNo: 'TRK123', trackingUrl: 'https://track.example.test/TRK123', ...body }, params: { orderNo } });
  w.adminStatus = (orderNo, status, expectedStatus, cookie = w.cookies.cyndi) => run(adminOrders.onRequestPost, '/api/admin/orders',
    { cookie, method: 'POST', body: { orderNo, status, expectedStatus } });
  w.stock = (sku) => ({ ...w.sqlite.prepare('SELECT available, reserved FROM inventory WHERE sku = ?').get(sku) });
  w.count = (table, where = '1=1') => w.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get().n;
  w.order = (orderNo) => w.sqlite.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  return w;
}
