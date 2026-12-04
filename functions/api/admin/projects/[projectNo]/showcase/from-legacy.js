// POST /api/admin/projects/:projectNo/showcase/from-legacy  {}
// Step 2 for a project that only has the old shortlist (shortlist_json, D12 option B): its products are added to the Showcase list
// (existing items stay). Only products of the project's own company catalogue match; the answer lists what was skipped:
// { added, skipped:[{key, reason: UNKNOWN_PRODUCT | HIDDEN_PRODUCT | ALREADY_ON_LIST | LIMIT_EXCEEDED | BAD_ITEM}], showcase, items }.
// Nothing is published and the old column is not changed. Admin cookie only, same origin, JSON only, rate limited.
import { json } from '../../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../../_lib/client-auth.js';
import { sameOriginOk } from '../../../../../_lib/public-guard.js';
import { showcaseFromLegacy } from '../../../../../_lib/selection-admin.js';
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
  if (!projectNo) return notFoundResponse(ADMIN_NO_STORE);
  if (!sameOriginOk(request)) return crossOriginResponse(ADMIN_NO_STORE);
  const limited = await selectionThrottle(env, request, 'selection-admin-write', SEL_RATE.adminWrite, admin.username, ADMIN_NO_STORE);
  if (limited) return limited;
  const parsed = await readJsonBody(request, BODY_BYTES.small, ADMIN_NO_STORE);
  if (parsed.response) return parsed.response;
  if (Object.keys(parsed.body).length) return json({ error: 'Unknown field', code: 'INVALID_INPUT', field: 'body' }, 400, ADMIN_NO_STORE);
  try {
    const out = await showcaseFromLegacy(env.DB, { projectNo, actor: { kind: 'cyndi_admin', id: admin.username } });
    return json({ ok: true, ...out }, 200, ADMIN_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e, ADMIN_NO_STORE);
  }
}
