// GET /api/admin/projects/:projectNo/product-requests
// Cyndi's list of the "Ask Cyndi to add to a project" requests of one project: { requests:[pending, oldest first], handled:[last 20] }.
// Each: { id, projectNo, productId, productName, requester, note, status, createdAt, resolvedAt, resolvedBy }. Admin cookie only.
import { json } from '../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../_lib/client-auth.js';
import { adminListProjectRequests } from '../../../../_lib/product-requests.js';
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
    return json(await adminListProjectRequests(env.DB, { projectNo }), 200, ADMIN_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e, ADMIN_NO_STORE);
  }
}
