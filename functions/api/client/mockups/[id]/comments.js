// POST /api/client/mockups/:id/comments  { body }  — one comment on a mockup of the caller's company. Capability mockup.comment
// (client_admin, client_designer). Needs Gate 1; a todo, void or foreign mockup is 404 / 409 as in the domain layer. JSON (text only)
// or multipart/form-data (field body + up to 10 `images`, PNG / JPEG / WebP, 10 MB each), same origin, rate limited per member.
// The comment text never goes into the audit row.
import { json } from '../../../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../../_lib/client-auth.js';
import { MOCKUP_RATE, mockupErrorResponse, mockupThrottle, notFoundResponse, parseId, readCommentInput } from '../../../../_lib/mockup-http.js';
import { addComment } from '../../../../_lib/mockups.js';
import { sameOriginOk } from '../../../../_lib/public-guard.js';
import { withDbTiming } from '../../../../_lib/db-timing.js';

export async function onRequestPost(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, params }) => {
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
  const read = await readCommentInput(request);
  if (read.error) return read.error;
  try {
    const out = await addComment(env.DB, {
      actor: { kind: 'client_user', id: ctx.customer.id }, clientId: ctx.clientId, caps: ctx.caps, mockupId, body: read.input.body,
      images: read.images, bucket: env.MEDIA,
    });
    return json({ ok: true, ...out }, 200, CLIENT_NO_STORE);
  } catch (e) {
    return mockupErrorResponse(e);
  }
  });
}
