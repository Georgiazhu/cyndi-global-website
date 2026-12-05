// GET /api/client/order-history
// The user menu's "Order history": the company's legacy Catalog orders (SHOWCASE- / SC-), read only. Capability order.view (client_admin);
// amounts also need price.view. Never cached. The project orders live in their project (GET /api/client/projects/:no/orders).
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { getOrderHistory } from '../../_lib/order-history.js';
import { withDbTiming } from '../../_lib/db-timing.js';
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
    let ctx;
    try {
      ctx = await requireClientCapability(request, env, 'order.view');
    } catch (e) {
      return authErrorResponse(e);
    }
    try {
      const out = await getOrderHistory(env.DB, { clientId: ctx.clientId, caps: ctx.caps });
      return json(out || { access: { money: false }, orders: [], limit: 0 }, 200, CLIENT_NO_STORE);
    } catch (e) {
      console.error('client order history:', String(e?.message || e).slice(0, 160));
      return json({ error: 'Could not load the order history', code: 'SERVER_ERROR' }, 500, CLIENT_NO_STORE);
    }
  });
}
