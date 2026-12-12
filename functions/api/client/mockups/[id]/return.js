// POST /api/client/mockups/:id/return  { round, reason, contentHash? }  — the client sends ONE mockup back to Cyndi.
// Capability mockup.approve (design team: client_designer, and client_admin). `reason` is required (<= 600 characters). The mockup goes back on Cyndi's to do list
// and the other mockups stay approvable (D34). Same origin, rate limited per member. Body: JSON, or multipart/form-data (fields round,
// reason, contentHash? + up to 10 `images` that go with the reason).
import { json } from '../../../../_lib/auth.js';
import { requestIpHash } from '../../../../_lib/client-audit.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../../_lib/client-auth.js';
import { MOCKUP_RATE, mockupErrorResponse, mockupThrottle, notFoundResponse, parseId, readCommentInput } from '../../../../_lib/mockup-http.js';
import { returnMockup } from '../../../../_lib/mockups.js';
import { sameOriginOk } from '../../../../_lib/public-guard.js';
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
  const read = await readCommentInput(request);
  if (read.error) return read.error;
  const input = read.input;
  try {
    const out = await returnMockup(env.DB, {
      actor: { kind: 'client_user', id: ctx.customer.id }, clientId: ctx.clientId, caps: ctx.caps, mockupId,
      round: input.round, reason: input.reason, images: read.images, bucket: env.MEDIA, ...(Object.hasOwn(input, 'contentHash') ? { contentHash: input.contentHash } : {}),
      ipHash: await requestIpHash(env, request),
    });
    return json({ ok: true, ...out }, 200, CLIENT_NO_STORE);
  } catch (e) {
    return mockupErrorResponse(e);
  }
  });
}
