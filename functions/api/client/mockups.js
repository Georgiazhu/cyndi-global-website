// GET /api/client/mockups[?projectNo=PRJ-..][&status=submitted|approved|returned|void]
// Step 4-5 list for the client's own company: per project the submitted / approved / returned mockups (never a `todo`, never a file of a
// round still in preparation), `progress` {ready,total} for "Cyndi is preparing your designs (N of M ready)", the project's brand
// assets and counts.toReview (only for a role that may approve). Capability mockup.view (viewers get 403). The company comes from the
// membership row, never from the request. Never cached.
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { mockupErrorResponse } from '../../_lib/mockup-http.js';
import { listMockups } from '../../_lib/mockups.js';
import { withDbTiming } from '../../_lib/db-timing.js';

export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'mockup.view');
  } catch (e) {
    return authErrorResponse(e);
  }
  const query = new URL(request.url).searchParams;
  try {
    const out = await listMockups(env.DB, {
      actor: { kind: 'client_user', id: ctx.customer.id }, clientId: ctx.clientId, caps: ctx.caps,
      projectNo: query.get('projectNo') || undefined, status: query.get('status') || undefined,
    });
    return json(out, 200, CLIENT_NO_STORE);
  } catch (e) {
    return mockupErrorResponse(e);
  }
  });
}
