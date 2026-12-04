// DELETE /api/admin/projects/:projectNo/showcase/items/:key
// Remove one product from the project's Showcase list; :key is the SKU shown in the editor or the product id (a product that
// already left the catalogue is removed by id). 404 when the key is not on the list. A draft sheet line of the client that holds this
// product stays and shows "No longer offered"; a confirmed sheet is never touched (D26). Admin cookie only, same origin, rate limited.
import { json } from '../../../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../../../_lib/client-auth.js';
import { resolveItemKey } from '../../../../../../_lib/selection-admin.js';
import {
  ADMIN_NO_STORE, SEL_RATE, crossOriginResponse, notFoundResponse, projectNoFrom, selectionErrorResponse, selectionThrottle,
} from '../../../../../../_lib/selection-http.js';
import { removeShowcaseItem } from '../../../../../../_lib/selection.js';
import { sameOriginOk } from '../../../../../../_lib/public-guard.js';

export async function onRequestDelete({ request, env, params }) {
  let admin;
  try {
    admin = await requireCyndiAdmin(request, env);
  } catch (e) {
    return authErrorResponse(e, ADMIN_NO_STORE);
  }
  if (!sameOriginOk(request)) return crossOriginResponse(ADMIN_NO_STORE);
  const projectNo = projectNoFrom(params);
  const key = typeof params?.key === 'string' ? params.key : '';
  if (!projectNo || !key) return notFoundResponse(ADMIN_NO_STORE);
  const limited = await selectionThrottle(env, request, 'selection-admin-write', SEL_RATE.adminWrite, admin.username, ADMIN_NO_STORE);
  if (limited) return limited;
  try {
    const productId = await resolveItemKey(env.DB, { projectNo, key });
    const out = await removeShowcaseItem(env.DB, { projectNo, actor: { kind: 'cyndi_admin', id: admin.username }, productId });
    return json({ ok: true, removed: out.removed, showcase: out.showcase, items: out.items }, 200, ADMIN_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e, ADMIN_NO_STORE);
  }
}
