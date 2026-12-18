// /api/portal/shipping-orders: the client's "Shipping order" page (send goods from the Cyndi warehouse stock to one address).
//  GET                     -> { stock, orders, ordersTotal, countries, limits }   (orders: pending first, then newest; the first page)
//  GET ?offset=&limit=&q=  -> { orders, ordersTotal }   a further page, or a search over the whole company's list
//  GET ?orderNo=RDM-00012  -> { order }   (address, lines, shipment; the member's own company only)
//  POST { action: 'preview' | 'create' | 'cancel', ... }
//     preview { destination, lines }                       dry run, writes nothing
//     create  { destination, lines, requestKey }           reserves the stock and creates the order (same key = same order)
//     cancel  { orderNo }                                  while Pending Cyndi; returns the stock
// Capabilities: preview and create need redemption.manage and inventory.view; cancel needs redemption.approve. The company comes from
// the member's membership, never from the request. Unexpected errors are logged without the request body.
import { json } from '../../_lib/auth.js';
import { ANY_MEMBER } from '../../_lib/capabilities.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { withDbTiming } from '../../_lib/db-timing.js';
import { mailBaseUrl } from '../../_lib/redemption-mail.js';
import { readCappedJson, sameOriginOk } from '../../_lib/public-guard.js';
import { shippingCountries } from '../../_lib/redemption.js';
import {
  SHIPPING_LIMITS, ShippingError, cancelShippingOrder, createShippingOrder, getShippingOrder, listShippingOrders, listShippingStock,
  previewShippingOrder,
} from '../../_lib/shipping-orders.js';

const memberOf = (ctx) => ({ id: ctx.customer.id, email: ctx.customer.email, displayName: ctx.customer.displayName });
const NO_CAP = { error: 'You do not have permission to do this', code: 'NO_CAPABILITY' };

function errorReply(e, action) {
  if (e instanceof ShippingError) {
    return json({ error: e.message, code: e.code, details: e.details }, e.status, CLIENT_NO_STORE);
  }
  console.error('portal shipping-orders', action, String(e?.message || e).slice(0, 160));
  return json({ error: 'Could not complete the request' }, 500, CLIENT_NO_STORE);
}

export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, waitUntil }) => {
    let ctx;
    try {
      ctx = await requireClientCapability(request, env, 'redemption.manage');
    } catch (e) {
      return authErrorResponse(e, CLIENT_NO_STORE);
    }
    if (!ctx.caps.has('inventory.view')) return json(NO_CAP, 403, CLIENT_NO_STORE);
    try {
      const orderNo = new URL(request.url).searchParams.get('orderNo');
      if (orderNo) {
        const order = await getShippingOrder(env.DB, ctx.clientId, orderNo);
        return order ? json({ order }, 200, CLIENT_NO_STORE) : json({ error: 'Shipping order not found', code: 'NOT_FOUND' }, 404, CLIENT_NO_STORE);
      }
      const params = new URL(request.url).searchParams;
      const paging = { offset: Number.parseInt(params.get('offset') || '0', 10), limit: Number.parseInt(params.get('limit') || '', 10), q: params.get('q') || '' };
      // A page of the order list (more, or a search): only the orders and the total, no stock.
      if (params.has('offset') || params.has('limit') || params.has('q')) {
        const page = await listShippingOrders(env.DB, ctx.clientId, paging);
        return json({ orders: page.orders, ordersTotal: page.total }, 200, CLIENT_NO_STORE);
      }
      const [stock, page] = await Promise.all([listShippingStock(env.DB, ctx.clientId, env, { waitUntil, baseUrl: mailBaseUrl(env, request.url) }), listShippingOrders(env.DB, ctx.clientId)]);
      return json({
        stock, orders: page.orders, ordersTotal: page.total, countries: shippingCountries(),
        limits: { maxLines: SHIPPING_LIMITS.maxLines, maxUnits: SHIPPING_LIMITS.maxUnits },
        canCancel: ctx.caps.has('redemption.approve'),
      }, 200, CLIENT_NO_STORE);
    } catch (e) {
      return errorReply(e, 'GET');
    }
  });
}

export async function onRequestPost(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, waitUntil }) => {
    let ctx;
    try {
      ctx = await requireClientCapability(request, env, ANY_MEMBER);
    } catch (e) {
      return authErrorResponse(e, CLIENT_NO_STORE);
    }
    // A role with neither right (viewer, designer, public sign-up) is refused before the body is read, whatever the action says.
    if (!ctx.caps.has('redemption.manage') && !ctx.caps.has('redemption.approve')) return json(NO_CAP, 403, CLIENT_NO_STORE);
    if (!sameOriginOk(request)) return json({ error: 'Cross-origin requests are not allowed' }, 403, CLIENT_NO_STORE);
    const parsed = await readCappedJson(request, SHIPPING_LIMITS.maxBodyBytes);
    if (parsed.error) return json({ error: parsed.error }, parsed.status, CLIENT_NO_STORE);
    const body = parsed.body;
    const action = String(body.action || '');
    const member = memberOf(ctx);
    try {
      if (action === 'preview' || action === 'create') {
        if (!ctx.caps.has('redemption.manage') || !ctx.caps.has('inventory.view')) return json(NO_CAP, 403, CLIENT_NO_STORE);
        const c = { customer: member, clientId: ctx.clientId };
        const result = action === 'preview'
          ? await previewShippingOrder(env.DB, c, body)
          : await createShippingOrder(env.DB, env, c, body, { waitUntil, baseUrl: mailBaseUrl(env, request.url) });
        return json(result, 200, CLIENT_NO_STORE);
      }
      if (action === 'cancel') {
        if (!ctx.caps.has('redemption.approve')) return json(NO_CAP, 403, CLIENT_NO_STORE);
        return json(await cancelShippingOrder(env.DB, { customer: member, clientId: ctx.clientId }, body.orderNo), 200, CLIENT_NO_STORE);
      }
      return json({ error: 'Unknown action' }, 400, CLIENT_NO_STORE);
    } catch (e) {
      return errorReply(e, action);
    }
  });
}
