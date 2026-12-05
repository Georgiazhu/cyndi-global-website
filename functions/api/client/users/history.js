// GET /api/client/users/history — recent user-management events of the caller's own company (Team tab footer, spec §7.4).
// Capability users.manage. Names only: no e-mail addresses, no Cyndi staff user names, no hashes.
import { json } from '../../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../_lib/client-auth.js';
import { listUserHistory, userErrorBody } from '../../../_lib/client-users.js';
import { withDbTiming } from '../../../_lib/db-timing.js';

export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'users.manage');
  } catch (e) {
    return authErrorResponse(e);
  }
  try {
    return json({ events: await listUserHistory(env.DB, ctx.clientId, { forAdmin: false }) }, 200, CLIENT_NO_STORE);
  } catch (e) {
    const { status, body } = userErrorBody(e);
    return json(body, status, CLIENT_NO_STORE);
  }
  });
}
