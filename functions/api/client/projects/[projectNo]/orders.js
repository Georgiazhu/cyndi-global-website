// GET /api/client/projects/:projectNo/orders
// The "Purchase order" step of a project: the project's purchase orders (ORD-) of the caller's company, newest last.
// Capability shortlist.view (project access). What an order carries depends on the role, decided here and never by the page:
//   shortlist.view        order number, status, date, pieces, placed by the client or by Cyndi on the client's behalf
//   + order.view          lines (product, colour, size, quantity) and the delivery address
//   + order.view and price.view   unit prices, setup / print / additional fee per line, line and order totals
// ?offset= and ?limit= (at most 200) read a further page; orders with a final price waiting come first and { page, summary } carry the totals of all orders.
// 404 NOT_FOUND for a project of another company or an unknown number. Read only; never cached.
import { json } from '../../../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../../_lib/client-auth.js';
import { getProjectOrders } from '../../../../_lib/project-orders.js';
import { notFoundResponse, projectNoFrom } from '../../../../_lib/selection-http.js';
import { withDbTiming } from '../../../../_lib/db-timing.js';
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, params }) => {
    let ctx;
    try {
      ctx = await requireClientCapability(request, env, 'shortlist.view');
    } catch (e) {
      return authErrorResponse(e);
    }
    const projectNo = projectNoFrom(params);
    if (!projectNo) return notFoundResponse();
    try {
      const q = new URL(request.url).searchParams;
      const out = await getProjectOrders(env.DB, { clientId: ctx.clientId, caps: ctx.caps, projectNo, offset: q.get('offset'), limit: q.get('limit') });
      return out ? json(out, 200, CLIENT_NO_STORE) : notFoundResponse();
    } catch (e) {
      console.error('client project orders:', String(e?.message || e).slice(0, 160));
      return json({ error: 'Could not load the orders of this project', code: 'SERVER_ERROR' }, 500, CLIENT_NO_STORE);
    }
  });
}
