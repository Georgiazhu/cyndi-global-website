// GET /api/admin/mockup-files/:id[?kind=asset|comment] — Cyndi reads a design file (also one still in preparation) or a client brand asset.
// Admin cookie only; same response rules as the client route (whitelisted image type, nosniff, sandboxing CSP, private no-store).
import { authErrorResponse, requireCyndiAdmin } from '../../../_lib/client-auth.js';
import { ADMIN_NO_STORE, fileResponse, mockupErrorResponse, notFoundResponse, parseId } from '../../../_lib/mockup-http.js';
import { getFileForRead } from '../../../_lib/mockups.js';
import { withDbTiming } from '../../../_lib/db-timing.js';

export async function onRequestGet(ctx) {
  return withDbTiming(ctx, async ({ request, env, params }) => {
    let admin;
    try {
      admin = await requireCyndiAdmin(request, env);
    } catch (e) {
      return authErrorResponse(e, ADMIN_NO_STORE);
    }
    const fileId = parseId(params?.id);
    if (!fileId) return notFoundResponse(ADMIN_NO_STORE);
    const kind = new URL(request.url).searchParams.get('kind') || 'mockup';
    if (kind !== 'mockup' && kind !== 'asset' && kind !== 'comment') return notFoundResponse(ADMIN_NO_STORE);
    try {
      const file = await getFileForRead(env.DB, { actor: { kind: 'cyndi_admin', id: admin.username }, kind, fileId });
      return await fileResponse(env, file, ADMIN_NO_STORE);
    } catch (e) {
      return mockupErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
