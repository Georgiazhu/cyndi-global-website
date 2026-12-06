// POST /api/admin/mockups/:id/submit  { note? }  — Cyndi submits the round in preparation: todo|returned -> submitted, round + 1.
// Needs at least one file in the round (409 NO_FILES) and a confirmed selection the mockup is bound to (Gate 1). From then on the
// client sees the files and can approve or return. Cyndi has NO approve / return endpoint. No e-mail is sent (D31).
// Admin cookie only, same origin, JSON only, <= 16 KB, rate limited.
import { json } from '../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../_lib/client-auth.js';
import { ADMIN_NO_STORE, JSON_BODY_BYTES, MOCKUP_RATE, mockupErrorResponse, mockupThrottle, notFoundResponse, parseId } from '../../../../_lib/mockup-http.js';
import { submitMockup } from '../../../../_lib/mockups.js';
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
    // an empty body is fine (no note); anything else must be a JSON object
    const hasBody = Number(request.headers.get('Content-Length') || 0) > 0 || /application\/json/i.test(request.headers.get('Content-Type') || '');
    let note;
    if (hasBody) {
      const parsed = await readCappedJson(request, JSON_BODY_BYTES.text);
      if (parsed.error) return json({ error: parsed.error }, parsed.status, ADMIN_NO_STORE);
      note = parsed.body.note;
    }
    try {
      const out = await submitMockup(env.DB, { actor: { kind: 'cyndi_admin', id: admin.username }, mockupId, note });
      return json({ ok: true, ...out }, 200, ADMIN_NO_STORE);
    } catch (e) {
      return mockupErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
