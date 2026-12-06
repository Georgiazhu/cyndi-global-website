// Shared fixture for the phase D server tests: the mockup world of client A with every design approved and ONE purchase order placed by the client
// admin (an estimate: goods only), the shipment tables of migration 0012 and handy callers for the admin routes. Every name and id is made up.
import { readFileSync } from 'node:fs';
import * as dash from '../../functions/api/portal/dashboard.js';
import * as adminProjects from '../../functions/api/admin/projects.js';
import * as adminOrders from '../../functions/api/admin/orders.js';
import * as adminShipments from '../../functions/api/admin/shipments.js';
import * as adminUpload from '../../functions/api/admin/shipments/upload.js';
import * as projectOrders from '../../functions/api/admin/projects/[projectNo]/orders.js';
import * as cApprove from '../../functions/api/client/mockups/[id]/approve.js';
import * as aFiles from '../../functions/api/admin/mockups/[id]/files.js';
import * as aSubmit from '../../functions/api/admin/mockups/[id]/submit.js';
import { count, mockupIds, png, rows } from './mockup-fixture.mjs';
import { formOf, httpWorld, jsonOf } from './mockup-http-fixture.mjs';
export { count, png, rows, formOf, jsonOf };
const DASH = '/api/portal/dashboard/';
export const ITEMS = [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 10 }, { productId: 'p3', qty: 5 }];
export const ESTIMATE = 10 * 38 + 5 * 9;
export async function ordersWorld({ placeOrder = true } = {}) {
  const w = await httpWorld();
  w.sqlite.exec(readFileSync(new URL('../../migrations/0012_shipments.sql', import.meta.url), 'utf8'));
  const cy = w.cookies.cyndi;
  w.client = (who, body) => w.call(dash.onRequestPost, DASH, { cookie: w.cookies[who], method: 'POST', body: { projectNo: w.projectNo, ...body } });
  w.admin = (body) => w.call(adminProjects.onRequestPost, '/api/admin/projects', { cookie: cy, method: 'POST', body: { projectNo: w.projectNo, ...body } });
  w.status = (orderNo, status, expectedStatus) => w.call(adminOrders.onRequestPost, '/api/admin/orders', { cookie: cy, method: 'POST', body: { orderNo, status, expectedStatus } });
  w.ship = (body) => w.call(adminShipments.onRequestPost, '/api/admin/shipments', { cookie: cy, method: 'POST', body });
  w.shipList = (orderNo) => w.call(adminShipments.onRequestGet, `/api/admin/shipments?orderNo=${orderNo}`, { cookie: cy });
  w.upload = (orderNo, shipmentId, n = 1, name = 'photo.png') => {
    const form = formOf(png(n), { name });
    form.delete('file'); form.append('file', new File([png(n)], name, { type: 'image/png' }));
    form.append('orderNo', orderNo); form.append('shipmentId', String(shipmentId));
    return w.call(adminUpload.onRequestPost, '/api/admin/shipments/upload', { cookie: cy, method: 'POST', form });
  };
  w.orders = (cookie = cy, no = w.projectNo) => w.call(projectOrders.onRequestGet, `/api/admin/projects/${no}/orders`, { cookie: cookie === null ? undefined : cookie, params: { projectNo: no } });
  w.payload = async () => jsonOf(await w.orders());
  w.audit = (action, where = '1 = 1') => count(w.sqlite, 'audit_log', `action = '${action}' AND ${where}`);
  w.row = (orderNo = w.orderNo) => w.sqlite.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  for (const id of Object.values(mockupIds(w))) {
    await w.call(aFiles.onRequestPost, `/api/admin/mockups/${id}/files`, { cookie: cy, method: 'POST', params: { id: String(id) }, form: formOf(png(id)) });
    const { mockup } = await jsonOf(await w.call(aSubmit.onRequestPost, `/api/admin/mockups/${id}/submit`, { cookie: cy, method: 'POST', params: { id: String(id) } }));
    const ok = await w.call(cApprove.onRequestPost, `/api/client/mockups/${id}/approve`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(id) }, body: { round: mockup.round, contentHash: mockup.contentHash } });
    if (ok.status !== 200) throw new Error('approve failed');
  }
  if (placeOrder) {
    const placed = await jsonOf(await w.client('admin', { action: 'confirmOrder', items: ITEMS }));
    w.orderNo = placed.orderNo;
  }
  return w;
}
