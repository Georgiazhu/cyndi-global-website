// POST /api/client/mockups/:id/approve  { round, contentHash, optionId? }  — the client picks ONE design option of ONE mockup ("Pick this";
// Gate 2 input). optionId may be left out when the round has one option. The same call on an approved mockup with another option
// changes the pick (409 ORDER_EXISTS once a purchase order exists).
// Capability mockup.approve (client_admin only). The body names the round and the file-set hash the person looked at: a different
// round, hash or selection version is 409 STALE_VERSION. In the same batch Gate 2 (D34) is recomputed: when this was the last live
// mockup to approve, the project moves to MOCKUP_APPROVED (`gate2.ok`). A returned mockup does not block approving the others.
// Same origin, JSON only, <= 4 KB, rate limited per member. The client company comes from the membership row.
import { json } from '../../../../_lib/auth.js';
import { requestIpHash } from '../../../../_lib/client-audit.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../../_lib/client-auth.js';
import { JSON_BODY_BYTES, MOCKUP_RATE, mockupErrorResponse, mockupThrottle, notFoundResponse, parseId } from '../../../../_lib/mockup-http.js';
import { approveMockup } from '../../../../_lib/mockups.js';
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
    const out = await approveMockup(env.DB, {
      actor: { kind: 'client_user', id: ctx.customer.id }, clientId: ctx.clientId, caps: ctx.caps, mockupId,
      round: parsed.body.round, contentHash: parsed.body.contentHash, optionId: parsed.body.optionId, ipHash: await requestIpHash(env, request),
    });
    return json({ ok: true, ...out }, 200, CLIENT_NO_STORE);
  } catch (e) {
    return mockupErrorResponse(e);
  }
  });
}
