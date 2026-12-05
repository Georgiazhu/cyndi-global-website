// GET /api/client/picking[?productId=<id>]
// The projects the Showcase can pick for: the company's projects in phase SHOWCASE whose list is published and whose selection
// sheet is absent or still a draft, with the list size and the number of selected products. With productId only the projects whose
// list contains that visible product (the Showcase project picker). Capability selection.edit (client_admin). The company comes
// from the membership row. No price and no stock keys. Never cached.
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { selectionErrorResponse } from '../../_lib/selection-http.js';
import { listPickableProjects } from '../../_lib/selection.js';
import { withDbTiming } from '../../_lib/db-timing.js';
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'selection.edit');
  } catch (e) {
    return authErrorResponse(e);
  }
  const productId = new URL(request.url).searchParams.get('productId');
  try {
    const out = await listPickableProjects(env.DB, { clientId: ctx.clientId, productId: productId || undefined });
    return json({ projects: out.projects, truncated: out.truncated }, 200, CLIENT_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e);
  }
  });
}
