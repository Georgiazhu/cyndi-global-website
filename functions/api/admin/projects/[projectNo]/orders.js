// GET /api/admin/projects/:projectNo/orders  -> the purchase orders of one project for the staff Order step: lines with per-line fees, price state,
// offers and the client's question, allowed next statuses with the "price not accepted" warning, shipment summary, and whether Cyndi can create an
// order for the client now. Read only. Admin cookie only; every other order action keeps using the existing routes
// (POST /api/admin/projects, /api/admin/orders, /api/admin/shipments).
import { json } from '../../../../_lib/auth.js';
import { getAdminProjectOrders } from '../../../../_lib/admin-project-orders.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../_lib/client-auth.js';
import { withDbTiming } from '../../../../_lib/db-timing.js';
import { ADMIN_NO_STORE, notFoundResponse, projectNoFrom, selectionErrorResponse } from '../../../../_lib/selection-http.js';

export async function onRequestGet(ctx) {
  return withDbTiming(ctx, async ({ request, env, params }) => {
    try {
      await requireCyndiAdmin(request, env);
    } catch (e) {
      return authErrorResponse(e, ADMIN_NO_STORE);
    }
    const projectNo = projectNoFrom(params);
    if (!projectNo) return notFoundResponse(ADMIN_NO_STORE);
    try {
      const out = await getAdminProjectOrders(env.DB, projectNo);
      if (!out) return notFoundResponse(ADMIN_NO_STORE);
      return json(out, 200, ADMIN_NO_STORE);
    } catch (e) {
      return selectionErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
