// PATCH /api/admin/projects/:projectNo  { title?, brief?, categories?, qtyEstimate?, neededBy?, budgetNote?, deliveryCity? }
// Step 1: Cyndi edits the project fields. Only the keys sent change; the merged record is validated like a new project (title 1-160,
// brief <= 2000, <= 10 categories of the project's company, quantity 1..1000000 or null, date YYYY-MM-DD or null, budget note <= 200,
// city <= 120). Unknown keys and an empty body are 400. One atomic write with an audit row that names the changed fields only.
// Admin cookie only, same origin, JSON only, <= 8 KB, rate limited per Cyndi user.
import { json } from '../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../_lib/client-auth.js';
import { sameOriginOk } from '../../../_lib/public-guard.js';
import { updateProjectFields } from '../../../_lib/selection-admin.js';
import {
  ADMIN_NO_STORE, BODY_BYTES, SEL_RATE, crossOriginResponse, notFoundResponse, projectNoFrom, readJsonBody, selectionErrorResponse, selectionThrottle,
} from '../../../_lib/selection-http.js';

export async function onRequestPatch({ request, env, params }) {
  let admin;
  try {
    admin = await requireCyndiAdmin(request, env);
  } catch (e) {
    return authErrorResponse(e, ADMIN_NO_STORE);
  }
  const projectNo = projectNoFrom(params);
  if (!projectNo) return notFoundResponse(ADMIN_NO_STORE);
  if (!sameOriginOk(request)) return crossOriginResponse(ADMIN_NO_STORE);
  const limited = await selectionThrottle(env, request, 'selection-admin-write', SEL_RATE.adminWrite, admin.username, ADMIN_NO_STORE);
  if (limited) return limited;
  const parsed = await readJsonBody(request, BODY_BYTES.fields, ADMIN_NO_STORE);
  if (parsed.response) return parsed.response;
  try {
    const out = await updateProjectFields(env.DB, { projectNo, patch: parsed.body, actor: { kind: 'cyndi_admin', id: admin.username } });
    return json({ ok: true, projectNo: out.projectNo, fields: out.fields, changed: out.changed }, 200, ADMIN_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e, ADMIN_NO_STORE);
  }
}
