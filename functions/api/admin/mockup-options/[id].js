// /api/admin/mockup-options/:id — one design option of the round in preparation (a submitted option is read-only: 409 WRONG_STATUS).
//   PUT     { description }   change the description (<= 300)
//   DELETE                    remove the option and its images (also from storage)
// Admin cookie only, same origin, JSON only, <= 4 KB, rate limited.
import { json } from '../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../_lib/client-auth.js';
import { ADMIN_NO_STORE, JSON_BODY_BYTES, MOCKUP_RATE, mockupErrorResponse, mockupThrottle, notFoundResponse, parseId } from '../../../_lib/mockup-http.js';
import { deleteMockupOption, updateMockupOption } from '../../../_lib/mockups.js';
import { readCappedJson, sameOriginOk } from '../../../_lib/public-guard.js';
import { withDbTiming } from '../../../_lib/db-timing.js';
async function gate(request, env, params) {
  let admin;
  try {
    admin = await requireCyndiAdmin(request, env);
  } catch (e) {
    return { response: authErrorResponse(e, ADMIN_NO_STORE) };
  }
  if (!sameOriginOk(request)) return { response: json({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403, ADMIN_NO_STORE) };
  const optionId = parseId(params?.id);
  if (!optionId) return { response: notFoundResponse(ADMIN_NO_STORE) };
  const limited = await mockupThrottle(env, request, 'mockup-admin-write', MOCKUP_RATE.adminWrite, admin.username, ADMIN_NO_STORE);
  if (limited) return { response: limited };
  return { admin, optionId };
}
export async function onRequestPut(ctx) {
  return withDbTiming(ctx, async ({ request, env, params }) => {
    const g = await gate(request, env, params);
    if (g.response) return g.response;
    const parsed = await readCappedJson(request, JSON_BODY_BYTES.small);
    if (parsed.error) return json({ error: parsed.error }, parsed.status, ADMIN_NO_STORE);
    try {
      const out = await updateMockupOption(env.DB, { actor: { kind: 'cyndi_admin', id: g.admin.username }, optionId: g.optionId, description: parsed.body?.description });
      return json({ ok: true, ...out }, 200, ADMIN_NO_STORE);
    } catch (e) {
      return mockupErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
export async function onRequestDelete(ctx) {
  return withDbTiming(ctx, async ({ request, env, params }) => {
    const g = await gate(request, env, params);
    if (g.response) return g.response;
    try {
      const out = await deleteMockupOption(env.DB, { actor: { kind: 'cyndi_admin', id: g.admin.username }, optionId: g.optionId, bucket: env.MEDIA });
      return json({ ok: true, ...out }, 200, ADMIN_NO_STORE);
    } catch (e) {
      return mockupErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
