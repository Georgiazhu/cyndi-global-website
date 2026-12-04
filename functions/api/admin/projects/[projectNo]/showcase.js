// GET /api/admin/projects/:projectNo/showcase
// Step 2, Cyndi's view of the project's ONE Showcase list (any status, no versions, D26): { project, showcase:{status,publishedAt,
// updatedAt,updatedBy}, items:[{productId, sku, name, image, note, sort, colors, sizes, priceTiers}], hasLegacyShortlist, sheet }.
// A product that left the catalogue has name null so it can be removed. Admin cookie only (a customer session is 401).
import { json } from '../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../_lib/client-auth.js';
import { adminShowcaseView } from '../../../../_lib/selection-admin.js';
import { ADMIN_NO_STORE, notFoundResponse, projectNoFrom, selectionErrorResponse } from '../../../../_lib/selection-http.js';

export async function onRequestGet({ request, env, params }) {
  try {
    await requireCyndiAdmin(request, env);
  } catch (e) {
    return authErrorResponse(e, ADMIN_NO_STORE);
  }
  const projectNo = projectNoFrom(params);
  if (!projectNo) return notFoundResponse(ADMIN_NO_STORE);
  try {
    return json(await adminShowcaseView(env.DB, { projectNo }), 200, ADMIN_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e, ADMIN_NO_STORE);
  }
}
