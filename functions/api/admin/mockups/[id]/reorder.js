// POST /api/admin/mockups/:id/reorder  { fileIds: [N, ...], optionId? }  — Cyndi sets the order of the images of ONE option of the
// round in preparation (the list names every image of that option exactly once; the first one is the main image; optionId may be left
// out while there is only one option), or { optionIds: [N, ...] } — the order of the options of the round in preparation.
// Admin cookie only, same origin, JSON only, <= 4 KB, rate limited.
import { json } from '../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../_lib/client-auth.js';
import { ADMIN_NO_STORE, JSON_BODY_BYTES, MOCKUP_RATE, mockupErrorResponse, mockupThrottle, notFoundResponse, parseId } from '../../../../_lib/mockup-http.js';
import { reorderMockupFiles, reorderMockupOptions } from '../../../../_lib/mockups.js';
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
      const actor = { kind: 'cyndi_admin', id: admin.username };
      const out = parsed.body?.optionIds !== undefined
        ? await reorderMockupOptions(env.DB, { actor, mockupId, optionIds: parsed.body.optionIds })
        : await reorderMockupFiles(env.DB, { actor, mockupId, fileIds: parsed.body?.fileIds, optionId: parsed.body?.optionId });
      return json({ ok: true, ...out }, 200, ADMIN_NO_STORE);
    } catch (e) {
      return mockupErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
