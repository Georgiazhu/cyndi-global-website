// POST /api/admin/orders/<RDM-order-no>/ship — create the shipment AND mark the outbound order shipped
// AND deduct the reserved stock in ONE guarded batch (before, these were two separate admin actions,
// so an order could be shipped without the stock being deducted).
//
// Body (JSON, <= 16 KB): { expectedStatus:'processing', carrier?, trackingNo?, trackingUrl?, status? ('shipped'),
//   origin?, destination?, packages?, shippedAt?, eta?, deliveredAt?, note?, internalNote? }
// Security: admin session required, same-origin only, no-store, parameterized queries. TEST orders and orders
// that are not approved yet are refused (also in the SQL guard, not only before it).
import { getAdminSecret, json, readSession } from '../../../../_lib/auth.js';
import { isRedemptionOrderNo } from '../../../../_lib/orders.js';
import { ensureOrderChannelSchema } from '../../../../_lib/order-channels.js';
import { ensureRedemptionSchema } from '../../../../_lib/redemption.js';
import { invClassifyError, invTransitionStatements } from '../../../../_lib/inventory.js';
import { shpParseShipmentFields } from '../../../../_lib/shipments.js';
import { auditClientIdForCustomer, auditStatement } from '../../../../_lib/audit.js';
import { guardStmt, isBatchGuardError, rdxBind } from '../../../../_lib/batch-guard.js';
import { mailBaseUrl, notifyOrder, notifyShippingShipped, runAfterResponse } from '../../../../_lib/redemption-mail.js';
import { readCappedJson, sameOriginOk } from '../../../../_lib/public-guard.js';

const NO_STORE = { 'Cache-Control': 'no-store', Vary: 'Cookie' };
const reply = (data, status = 200) => json(data, status, NO_STORE);
const MAX_BODY_BYTES = 16 * 1024;

// The order must be a live, approved, non-test outbound order that is still "processing".
const READY = `EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?1 AND o.status = 'processing' AND o.is_test = 0
  AND o.approval_status IN ('NOT_REQUIRED','APPROVED'))`;

export async function onRequestPost({ request, env, params, waitUntil }) {
  if (!env.DB) return reply({ error: 'Database binding is not configured' }, 503);
  const admin = await readSession(request, await getAdminSecret(env));
  if (!admin) return reply({ error: 'Unauthorized' }, 401);
  if (!sameOriginOk(request)) return reply({ error: 'Cross-origin requests are not allowed' }, 403);

  const raw = Array.isArray(params?.orderNo) ? params.orderNo[0] : params?.orderNo;
  const no = typeof raw === 'string' ? raw.trim() : '';
  if (!isRedemptionOrderNo(no)) return reply({ error: 'Only outbound (RDM-) orders can be shipped here' }, 400);

  const parsed = await readCappedJson(request, MAX_BODY_BYTES);
  if (parsed.error) return reply({ error: parsed.error }, parsed.status);
  const body = parsed.body;
  if (typeof body.expectedStatus !== 'string' || body.expectedStatus.trim() !== 'processing') {
    return reply({ error: 'expectedStatus must be "processing"' }, 400);
  }
  const f = shpParseShipmentFields({ ...body, status: typeof body.status === 'string' && body.status.trim() ? body.status : 'shipped' });
  if (f.error) return reply({ error: f.error }, 400);
  const v = f.values;

  try {
    await ensureOrderChannelSchema(env.DB);
    await ensureRedemptionSchema(env.DB);
    const order = await env.DB.prepare(
      'SELECT order_no, status, is_test, approval_status, customer_id, source_type FROM orders WHERE order_no = ?1'
    ).bind(no).first();
    if (!order) return reply({ error: 'Order not found' }, 404);
    if (Number(order.is_test) === 1) return reply({ error: 'This is a TEST order. It cannot be shipped.' }, 409);
    if (!['NOT_REQUIRED', 'APPROVED'].includes(String(order.approval_status))) {
      return reply({ error: 'This order is not approved, so it cannot be shipped.' }, 409);
    }
    if (order.status !== 'processing') {
      return reply({ error: `Order status is ${order.status}. Only processing orders can be shipped.` }, 409);
    }

    const now = new Date().toISOString();
    const clientId = await auditClientIdForCustomer(env.DB, order.customer_id);
    const stockActor = `admin:${admin.username}`.slice(0, 80);
    const core = [
      guardStmt(env.DB, READY, [no]),
      rdxBind(env.DB, `INSERT INTO shipments (order_no, carrier, tracking_no, tracking_url, status, origin, destination,
          packages, shipped_at, eta, delivered_at, note, internal_note, created_by, created_at, updated_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15 WHERE ${READY}`,
      [no, v.carrier, v.trackingNo, v.trackingUrl, v.status, v.origin, v.destination, v.packages,
        v.shippedAt || now, v.eta, v.deliveredAt, v.note, v.internalNote, admin.username || null, now]),
    ];
    const tail = [
      auditStatement(env.DB, {
        at: now, actorKind: 'cyndi_admin', actorId: admin.username, clientId, entity: 'redemption_order', entityId: no,
        action: 'order.ship', before: { status: 'processing' }, after: { status: 'shipped' },
      }, `EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?12 AND o.status = 'processing')`, [no]),
      // The order UPDATE is last among the writes: the stock and shipment statements above ran under the same guard.
      rdxBind(env.DB, `UPDATE orders SET status = 'shipped', fulfilment_status = 'ON_THE_WAY', status_updated_at = ?2
        WHERE order_no = ?1 AND status = 'processing' AND is_test = 0 AND approval_status IN ('NOT_REQUIRED','APPROVED')`, [no, now]),
      guardStmt(env.DB, `EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?1 AND o.status = 'shipped' AND o.status_updated_at = ?2)
        AND EXISTS (SELECT 1 FROM shipments s WHERE s.order_no = ?1 AND s.created_at = ?2)`, [no, now]),
    ];
    const stock = invTransitionStatements(env.DB, { effect: 'ship', orderNo: no, now, actor: stockActor, guardSql: READY });
    try {
      try {
        await env.DB.batch([...core, ...stock, ...tail]);
      } catch (e) {
        if (invClassifyError(e) === 'missing_table') await env.DB.batch([...core, ...tail]); // inventory not migrated
        else throw e;
      }
    } catch (e) {
      if (isBatchGuardError(e)) return reply({ error: 'The order changed in the meantime. Reload and try again.' }, 409);
      const kind = invClassifyError(e);
      if (kind === 'inconsistent' || kind === 'insufficient') {
        console.error('admin ship: stock inconsistent', no);
        return reply({ error: 'Inventory is inconsistent for this order, so nothing was changed. Check the inventory page.' }, 500);
      }
      throw e;
    }
    const ship = await env.DB.prepare('SELECT id FROM shipments WHERE order_no = ?1 AND created_at = ?2 ORDER BY id DESC LIMIT 1')
      .bind(no, now).first();
    await runAfterResponse(waitUntil, notifyOrder(env.DB, env, no, 'redeem.shipped', {
      baseUrl: mailBaseUrl(env, request.url),
      extra: { shipmentId: ship?.id, carrier: v.carrier || '', trackingNo: v.trackingNo || '' },
    }));
    // Shipping orders only: tell the member who created the order. Other orders are unchanged.
    if (order.source_type === 'SHIPPING_ORDER') {
      await runAfterResponse(waitUntil, notifyShippingShipped(env.DB, env, no, {
        baseUrl: mailBaseUrl(env, request.url), carrier: v.carrier || '', trackingNo: v.trackingNo || '', trackingUrl: v.trackingUrl || '',
      }));
    }
    console.log(`admin ship: ${admin.username} shipped ${no}`);
    return reply({ ok: true, orderNo: no, status: 'shipped', shipmentId: ship?.id ?? null });
  } catch (e) {
    console.error('admin ship:', String(e?.message || e).slice(0, 160));
    return reply({ error: 'Could not ship the order' }, 500);
  }
}
