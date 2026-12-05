// GET /api/admin/product-requests  ->  { total, projects:[{projectNo,count}] }  pending "Ask Cyndi to add to a project" requests per project
// (for the count badge in the project list and the to-do area). Admin cookie only; counts only, no personal data.
import { json } from '../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { adminRequestCounts } from '../../_lib/product-requests.js';
import { ADMIN_NO_STORE, selectionErrorResponse } from '../../_lib/selection-http.js';
export async function onRequestGet({ request, env }) {
  try {
    await requireCyndiAdmin(request, env);
  } catch (e) {
    return authErrorResponse(e, ADMIN_NO_STORE);
  }
  try {
    return json(await adminRequestCounts(env.DB), 200, ADMIN_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e, ADMIN_NO_STORE);
  }
}
