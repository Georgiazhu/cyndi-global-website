// POST /api/client/mockups/:id/return  { round, reason, contentHash? }  — the client sends ONE mockup back to Cyndi.
// Capability mockup.approve (client_admin only). `reason` is required (<= 600 characters). The mockup goes back on Cyndi's to do list
// and the other mockups stay approvable (D34). Same origin, JSON only, <= 16 KB, rate limited per member.
import { json } from '../../../../_lib/auth.js';
import { requestIpHash } from '../../../../_lib/client-audit.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../../_lib/client-auth.js';
import { JSON_BODY_BYTES, MOCKUP_RATE, mockupErrorResponse, mockupThrottle, notFoundResponse, parseId } from '../../../../_lib/mockup-http.js';
import { returnMockup } from '../../../../_lib/mockups.js';
import { readCappedJson, sameOriginOk } from '../../../../_lib/public-guard.js';

export async function onRequestPost({ request, env, params }) {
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
  const parsed = await readCappedJson(request, JSON_BODY_BYTES.text);
  if (parsed.error) return json({ error: parsed.error }, parsed.status, CLIENT_NO_STORE);
  const input = parsed.body;
  try {
    const out = await returnMockup(env.DB, {
      actor: { kind: 'client_user', id: ctx.customer.id }, clientId: ctx.clientId, caps: ctx.caps, mockupId,
      round: input.round, reason: input.reason, ...(Object.hasOwn(input, 'contentHash') ? { contentHash: input.contentHash } : {}),
      ipHash: await requestIpHash(env, request),
    });
    return json({ ok: true, ...out }, 200, CLIENT_NO_STORE);
  } catch (e) {
    return mockupErrorResponse(e);
  }
}
