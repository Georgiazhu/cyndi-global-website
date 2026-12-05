// GET /api/client/mockup-files/:id[?kind=asset|comment] — the bytes of one design file (default) or one brand asset of the caller's company.
// Authenticated (customer session), capability mockup.view, scoped by the client of the membership: a file of another company, a file
// of a round still in preparation, a file of a `todo` mockup and an unknown id are all the same 404. The stored type (from the signature
// check at upload) must be png / jpeg / webp; nosniff, a sandboxing CSP and `private, no-store`. Never reachable through /api/media.
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../_lib/client-auth.js';
import { fileResponse, mockupErrorResponse, notFoundResponse, parseId } from '../../../_lib/mockup-http.js';
import { getFileForRead } from '../../../_lib/mockups.js';
import { withDbTiming } from '../../../_lib/db-timing.js';

export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, params }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'mockup.view');
  } catch (e) {
    return authErrorResponse(e);
  }
  const fileId = parseId(params?.id);
  if (!fileId) return notFoundResponse();
  const kind = new URL(request.url).searchParams.get('kind') || 'mockup';
  if (kind !== 'mockup' && kind !== 'asset' && kind !== 'comment') return notFoundResponse();
  try {
    const file = await getFileForRead(env.DB, {
      actor: { kind: 'client_user', id: ctx.customer.id }, clientId: ctx.clientId, caps: ctx.caps, kind, fileId,
    });
    return await fileResponse(env, file, CLIENT_NO_STORE);
  } catch (e) {
    return mockupErrorResponse(e);
  }
  });
}
