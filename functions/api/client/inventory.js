// GET /api/client/inventory -> { stock[], onTheWay[], history[], truncated }  the caller's own goods at the Cyndi warehouse.
// Capability inventory.view; the company comes from the membership row, never from the request (there are no parameters).
// Read only. No damaged, incoming, threshold, discrepancy, receiver, reason text or money: see clientInventory in functions/_lib/stock-receipts.js.
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { withDbTiming } from '../../_lib/db-timing.js';
import { clientInventory } from '../../_lib/stock-receipts.js';
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
    let ctx;
    try {
      ctx = await requireClientCapability(request, env, 'inventory.view');
    } catch (e) {
      return authErrorResponse(e);
    }
    try {
      return json(await clientInventory(env.DB, ctx.clientId), 200, CLIENT_NO_STORE);
    } catch (e) {
      console.error('client inventory:', String(e?.message || e).slice(0, 160));
      return json({ error: 'Could not load your inventory', code: 'SERVER_ERROR' }, 500, CLIENT_NO_STORE);
    }
  });
}
