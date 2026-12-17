import { json } from '../../_lib/auth.js';
import { authErrorResponse, CLIENT_NO_STORE, requireClientCapability, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { hasCustomerCookie } from '../../_lib/customer-auth.js';
import { readOfflineFile } from '../../_lib/offline-files.js';

export async function onRequestGet({ request, env }) {
  let access;
  try {
    // Never escalate a denied, disabled, expired or cross-company customer to
    // a concurrent staff session. The admin UI has its own explicit endpoint.
    if (hasCustomerCookie(request)) {
      const { clientId, caps } = await requireClientCapability(request, env, 'shortlist.view');
      access = { clientId, caps };
    } else {
      await requireCyndiAdmin(request, env);
      access = { admin: true };
    }
  } catch (e) { return authErrorResponse(e); }
  try {
    return await readOfflineFile(env, new URL(request.url).searchParams.get('id'), access);
  } catch {
    return json({ error: 'Could not retrieve this file' }, 500, CLIENT_NO_STORE);
  }
}
