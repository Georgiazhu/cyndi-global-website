// POST /api/admin/projects/:projectNo/product-requests/:id  { action: 'add' | 'dismiss' }
// 'add' puts the requested product on the project's Showcase list (same rules as the Showcase tab: the company's own, visible products, an open
// project) and marks the request added; 'dismiss' marks it dismissed. A request that is no longer pending is 409 REQUEST_NOT_PENDING.
// Admin cookie only, same origin, JSON only, rate limited per Cyndi user. No e-mail (D31).
import { json } from '../../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../../_lib/client-auth.js';
import { sameOriginOk } from '../../../../../_lib/public-guard.js';
import { adminResolveRequest } from '../../../../../_lib/product-requests.js';
import {
  ADMIN_NO_STORE, BODY_BYTES, SEL_RATE, crossOriginResponse, notFoundResponse, projectNoFrom, readJsonBody, selectionErrorResponse, selectionThrottle,
} from '../../../../../_lib/selection-http.js';
export async function onRequestPost({ request, env, params }) {
  let admin;
  try {
    admin = await requireCyndiAdmin(request, env);
  } catch (e) {
    return authErrorResponse(e, ADMIN_NO_STORE);
  }
  const projectNo = projectNoFrom(params);
  const id = /^\d{1,12}$/.test(String(params?.id || '')) ? Number(params.id) : 0;
  if (!projectNo || !id) return notFoundResponse(ADMIN_NO_STORE);
  if (!sameOriginOk(request)) return crossOriginResponse(ADMIN_NO_STORE);
  const limited = await selectionThrottle(env, request, 'selection-admin-write', SEL_RATE.adminWrite, admin.username, ADMIN_NO_STORE);
  if (limited) return limited;
  const parsed = await readJsonBody(request, BODY_BYTES.small, ADMIN_NO_STORE);
  if (parsed.response) return parsed.response;
  try {
    const out = await adminResolveRequest(env.DB, { projectNo, id, action: parsed.body.action, admin: admin.username });
    return json({ ok: true, ...out }, 200, ADMIN_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e, ADMIN_NO_STORE);
  }
}
