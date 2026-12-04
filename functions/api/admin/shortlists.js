// GET /api/admin/shortlists?clientId=N[&projectNo=PRJ-YY-NNN][&status=draft|confirmed]
// Step 3, READ ONLY for Cyndi: the selection sheets of one company grouped by project (the "All projects of this client" switch of the
// project page). `clientId` is required unless `projectNo` is given (then the project's own company is used); an unknown clientId is 404,
// a bad projectNo / status is 400. Prices are included (Cyndi always sees them), stock is not. { projects:[{projectNo,title,phase,
// showcase,sheet,legacyShortlist?}], truncated }. Admin cookie only; there is no write route.
import { json } from '../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { ADMIN_NO_STORE, notFoundResponse, parseIdParam, selectionErrorResponse } from '../../_lib/selection-http.js';
import { PROJECT_NO_RE, adminProjectClientId, listShortlist } from '../../_lib/selection.js';

export async function onRequestGet({ request, env }) {
  try {
    await requireCyndiAdmin(request, env);
  } catch (e) {
    return authErrorResponse(e, ADMIN_NO_STORE);
  }
  const query = new URL(request.url).searchParams;
  const projectNo = query.get('projectNo') || undefined;
  const status = query.get('status') || undefined;
  const asked = parseIdParam(query.get('clientId'));
  if (asked.invalid) return json({ error: 'Invalid clientId', code: 'INVALID_INPUT', field: 'clientId' }, 400, ADMIN_NO_STORE);
  if (projectNo !== undefined && !PROJECT_NO_RE.test(projectNo)) return json({ error: 'Invalid projectNo', code: 'INVALID_INPUT', field: 'projectNo' }, 400, ADMIN_NO_STORE);
  try {
    let clientId = asked.value;
    if (clientId === null) {
      if (!projectNo) return json({ error: 'Give clientId or projectNo', code: 'INVALID_INPUT', field: 'clientId' }, 400, ADMIN_NO_STORE);
      clientId = await adminProjectClientId(env.DB, projectNo);
      if (clientId == null) return notFoundResponse(ADMIN_NO_STORE);
    } else {
      const row = await env.DB.prepare('SELECT id FROM clients WHERE id = ?1').bind(clientId).first();
      if (!row) return json({ error: 'Client not found', code: 'NOT_FOUND' }, 404, ADMIN_NO_STORE);
    }
    const out = await listShortlist(env.DB, { clientId, projectNo, status, canViewPrice: true, canViewStock: false });
    const projects = out.groups.map((g) => ({ ...g.project, showcase: g.showcase, sheet: g.sheet, ...(g.legacyShortlist ? { legacyShortlist: g.legacyShortlist } : {}) }));
    return json({ projects, truncated: out.truncated }, 200, ADMIN_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e, ADMIN_NO_STORE);
  }
}
