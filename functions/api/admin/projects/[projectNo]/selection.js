// GET /api/admin/projects/:projectNo/selection
// Step 3, READ ONLY for Cyndi: the project's ONE selection sheet with every line, prices (Cyndi always sees them), the confirmation
// record (who, when, content hash of the confirmed revision) and `notOfferedCount` of a draft. { project, showcase, sheet|null,
// legacyShortlist? }. There is no write route: Cyndi cannot edit, confirm or reopen for the client (D2). Admin cookie only.
import { json } from '../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../_lib/client-auth.js';
import { ADMIN_NO_STORE, notFoundResponse, projectNoFrom, selectionErrorResponse } from '../../../../_lib/selection-http.js';
import { adminProjectClientId, getProjectSelection } from '../../../../_lib/selection.js';

export async function onRequestGet({ request, env, params }) {
  try {
    await requireCyndiAdmin(request, env);
  } catch (e) {
    return authErrorResponse(e, ADMIN_NO_STORE);
  }
  const projectNo = projectNoFrom(params);
  if (!projectNo) return notFoundResponse(ADMIN_NO_STORE);
  try {
    const clientId = await adminProjectClientId(env.DB, projectNo);
    if (clientId == null) return notFoundResponse(ADMIN_NO_STORE);
    const group = await getProjectSelection(env.DB, { clientId, projectNo, canViewPrice: true, canViewStock: false });
    return json({ project: group.project, showcase: group.showcase, sheet: group.sheet, ...(group.legacyShortlist ? { legacyShortlist: group.legacyShortlist } : {}) }, 200, ADMIN_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e, ADMIN_NO_STORE);
  }
}
