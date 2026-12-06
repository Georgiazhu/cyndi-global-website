// POST /api/admin/mockups/:id/options  { description? }  — Cyndi adds a design option to the round in preparation of ONE mockup.
// The label is automatic (A, B, ... per round); the description is optional (<= 300). Images are added with POST .../files and the
// optionId. Admin cookie only, same origin, JSON only, <= 4 KB, rate limited. -> 201 { ok, option }
import { json } from '../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../_lib/client-auth.js';
import { ADMIN_NO_STORE, JSON_BODY_BYTES, MOCKUP_RATE, mockupErrorResponse, mockupThrottle, notFoundResponse, parseId } from '../../../../_lib/mockup-http.js';
import { addMockupOption } from '../../../../_lib/mockups.js';
import { readCappedJson, sameOriginOk } from '../../../../_lib/public-guard.js';
import { withDbTiming } from '../../../../_lib/db-timing.js';
export async function onRequestPost(ctx) {
  return withDbTiming(ctx, async ({ request, env, params }) => {
    let admin;
    try {
      admin = await requireCyndiAdmin(request, env);
    } catch (e) {
      return authErrorResponse(e, ADMIN_NO_STORE);
    }
    if (!sameOriginOk(request)) return json({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403, ADMIN_NO_STORE);
    const mockupId = parseId(params?.id);
    if (!mockupId) return notFoundResponse(ADMIN_NO_STORE);
    const limited = await mockupThrottle(env, request, 'mockup-admin-write', MOCKUP_RATE.adminWrite, admin.username, ADMIN_NO_STORE);
    if (limited) return limited;
    const parsed = await readCappedJson(request, JSON_BODY_BYTES.small);
    if (parsed.error) return json({ error: parsed.error }, parsed.status, ADMIN_NO_STORE);
    try {
      const out = await addMockupOption(env.DB, { actor: { kind: 'cyndi_admin', id: admin.username }, mockupId, description: parsed.body?.description });
      return json({ ok: true, ...out }, 201, ADMIN_NO_STORE);
    } catch (e) {
      return mockupErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
