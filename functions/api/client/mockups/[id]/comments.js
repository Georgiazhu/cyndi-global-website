// POST /api/client/mockups/:id/comments  { body }  — one comment on a mockup of the caller's company. Capability mockup.comment
// (client_admin, client_designer). Needs Gate 1; a todo, void or foreign mockup is 404 / 409 as in the domain layer. JSON only,
// same origin, <= 16 KB, rate limited per member. The comment text never goes into the audit row.
import { json } from '../../../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../../_lib/client-auth.js';
import { JSON_BODY_BYTES, MOCKUP_RATE, mockupErrorResponse, mockupThrottle, notFoundResponse, parseId } from '../../../../_lib/mockup-http.js';
import { addComment } from '../../../../_lib/mockups.js';
import { readCappedJson, sameOriginOk } from '../../../../_lib/public-guard.js';

export async function onRequestPost({ request, env, params }) {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'mockup.comment');
  } catch (e) {
    return authErrorResponse(e);
  }
  if (!sameOriginOk(request)) return json({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403, CLIENT_NO_STORE);
  const mockupId = parseId(params?.id);
  if (!mockupId) return notFoundResponse();
  const limited = await mockupThrottle(env, request, 'mockup-client-write', MOCKUP_RATE.clientWrite, ctx.customer.id);
  if (limited) return limited;
  const parsed = await readCappedJson(request, JSON_BODY_BYTES.text);
  if (parsed.error) return json({ error: parsed.error }, parsed.status, CLIENT_NO_STORE);
  try {
    const out = await addComment(env.DB, {
      actor: { kind: 'client_user', id: ctx.customer.id }, clientId: ctx.clientId, caps: ctx.caps, mockupId, body: parsed.body.body,
    });
    return json({ ok: true, ...out }, 200, CLIENT_NO_STORE);
  } catch (e) {
    return mockupErrorResponse(e);
  }
}
