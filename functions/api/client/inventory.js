// GET /api/client/inventory -> { stock[] }  the caller's own goods at the Cyndi warehouse.
// Capability inventory.view; the company comes from the membership row, never from the request. The only parameter is an optional ?order=ORD-..: it narrows
// the list to that order's variants, and only for an order of the caller's own company (another company's or an unknown number gives an empty list).
// Read only. No damaged, incoming, threshold, discrepancy, receiver, reason text or money: see clientInventory in functions/_lib/stock-receipts.js.
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { withDbTiming } from '../../_lib/db-timing.js';
import { mailBaseUrl } from '../../_lib/redemption-mail.js';
import { clientInventory } from '../../_lib/stock-receipts.js';
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, waitUntil }) => {
    let ctx;
    try {
      ctx = await requireClientCapability(request, env, 'inventory.view');
    } catch (e) {
      return authErrorResponse(e);
    }
    try {
      return json(await clientInventory(env.DB, ctx.clientId, new URL(request.url).searchParams.get('order') || '', { env, waitUntil, baseUrl: mailBaseUrl(env, request.url) }), 200, CLIENT_NO_STORE);
    } catch (e) {
      console.error('client inventory:', String(e?.message || e).slice(0, 160));
      return json({ error: 'Could not load your inventory', code: 'SERVER_ERROR' }, 500, CLIENT_NO_STORE);
    }
  });
}
