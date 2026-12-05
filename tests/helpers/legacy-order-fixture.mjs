// Test helper: an ORD- purchase order row in the shape the old dashboard writer produced, inserted by SQL.
// The old confirmOrder / adminCreateOrder paths are closed (Gate 1 and Gate 2, tests/legacy-gates.test.mjs); tests of the readers
// (dashboard orders, inventory netting, repricing) still need such rows, so they put them in directly. Every name here is made up.
import { CHANNELS, ensureOrderChannelSchema } from '../../functions/_lib/order-channels.js';
export async function insertLegacyOrder(db, { orderNo, projectNo, user, items, channel = 'M1', clientId = null, ts = '2026-03-01T10:00:00.000Z' }) {
  await ensureOrderChannelSchema(db);
  const meta = CHANNELS[channel];
  const snapshot = items.map((it) => ({
    name: it.name, sku: it.sku, size: it.size || 'OS', quantity: it.quantity, color: it.color || '',
    unitPrice: it.unitPrice || 0, lineTotal: (it.unitPrice || 0) * it.quantity, setupFee: 0, printFee: 0, decoration: '',
  }));
  const pieces = snapshot.reduce((n, it) => n + it.quantity, 0);
  const total = snapshot.reduce((n, it) => n + it.lineTotal, 0);
  await db.prepare(`INSERT INTO orders
    (order_no,customer_id,customer_name,customer_email,items_json,item_count,total,status,created_at,status_updated_at,project_no,
     source_type,approval_status,fulfilment_status,order_channel,origin_type)
    VALUES (?1,?2,?3,?4,?5,?6,?7,'confirmed',?8,?8,?9,?10,'NOT_REQUIRED','READY_FOR_DISPATCH',?11,?12)`).bind(
    orderNo, Number(user.id), user.displayName || 'Client', user.email, JSON.stringify(snapshot), pieces, total, ts, projectNo,
    meta.sourceType, channel, meta.origin).run();
  if (clientId != null) await db.prepare('UPDATE orders SET client_id = ?2 WHERE order_no = ?1').bind(orderNo, clientId).run();
  return { orderNo, total, pieces };
}
