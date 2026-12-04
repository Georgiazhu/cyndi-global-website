// POST /api/admin/projects/:projectNo/showcase/unpublish  {}
// Step 2: published -> draft: the list is hidden from the client and NEW lines are refused (409 NO_PUBLISHED_SHOWCASE); sheets are not touched and the client's draft can still be confirmed (D27). Already a draft = no-op.
// No e-mail (D31). Admin cookie only, same origin, JSON only, rate limited per Cyndi user.
import { json } from '../../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../../_lib/client-auth.js';
import { sameOriginOk } from '../../../../../_lib/public-guard.js';
import {
  ADMIN_NO_STORE, BODY_BYTES, SEL_RATE, crossOriginResponse, notFoundResponse, projectNoFrom, readJsonBody, selectionErrorResponse, selectionThrottle,
} from '../../../../../_lib/selection-http.js';
import { unpublishShowcase } from '../../../../../_lib/selection.js';

export async function onRequestPost({ request, env, params }) {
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
  const parsed = await readJsonBody(request, BODY_BYTES.small, ADMIN_NO_STORE);
  if (parsed.response) return parsed.response;
  if (Object.keys(parsed.body).length) return json({ error: 'Unknown field', code: 'INVALID_INPUT', field: 'body' }, 400, ADMIN_NO_STORE);
  try {
    const out = await unpublishShowcase(env.DB, { projectNo, actor: { kind: 'cyndi_admin', id: admin.username } });
    return json({ ok: true, showcase: out.showcase, items: out.items }, 200, ADMIN_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e, ADMIN_NO_STORE);
  }
}
