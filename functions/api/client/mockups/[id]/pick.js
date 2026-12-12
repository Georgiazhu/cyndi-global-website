// POST /api/client/mockups/:id/pick  { round, optionId, contentHash? }  — the client SELECTS one design option ("Pick this"). A pick is not an
// approval: the mockup stays submitted (Action needed) and the pick can be changed any number of times. On an approved mockup it takes the
// approval back and picks the new option (Gate 2 no longer met). Capability mockup.approve (design team: client_designer, and client_admin); 409 ORDER_EXISTS once a
// purchase order exists. Same origin, JSON only, <= 4 KB, rate limited per member.
import { json } from '../../../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../../_lib/client-auth.js';
import { JSON_BODY_BYTES, MOCKUP_RATE, mockupErrorResponse, mockupThrottle, notFoundResponse, parseId } from '../../../../_lib/mockup-http.js';
import { pickMockup } from '../../../../_lib/mockups.js';
import { readCappedJson, sameOriginOk } from '../../../../_lib/public-guard.js';
import { withDbTiming } from '../../../../_lib/db-timing.js';

export async function onRequestPost(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, params }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'mockup.approve');
  } catch (e) {
    return authErrorResponse(e);
  }
  if (!sameOriginOk(request)) return json({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403, CLIENT_NO_STORE);
  const mockupId = parseId(params?.id);
  if (!mockupId) return notFoundResponse();
  const limited = await mockupThrottle(env, request, 'mockup-client-write', MOCKUP_RATE.clientWrite, ctx.customer.id);
  if (limited) return limited;
  const parsed = await readCappedJson(request, JSON_BODY_BYTES.small);
  if (parsed.error) return json({ error: parsed.error }, parsed.status, CLIENT_NO_STORE);
  try {
    const out = await pickMockup(env.DB, {
      actor: { kind: 'client_user', id: ctx.customer.id }, clientId: ctx.clientId, caps: ctx.caps, mockupId,
      round: parsed.body.round, contentHash: parsed.body.contentHash, optionId: parsed.body.optionId,
    });
    return json({ ok: true, ...out }, 200, CLIENT_NO_STORE);
  } catch (e) {
    return mockupErrorResponse(e);
  }
  });
}
