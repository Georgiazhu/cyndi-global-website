// GET /api/admin/mockups?projectNo=PRJ-..[&status=todo|submitted|approved|returned|void]
// Cyndi's view of ONE project's mockups: every status (also `todo` and the files of the round in preparation), the selection state,
// progress {ready,total}, removed (void) products and the client's brand assets. Admin cookie only. No approve / return exists on
// the Cyndi side: only the client decides (Gate 2).
import { json } from '../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { ADMIN_NO_STORE, mockupErrorResponse } from '../../_lib/mockup-http.js';
import { listMockups } from '../../_lib/mockups.js';
import { withDbTiming } from '../../_lib/db-timing.js';

export async function onRequestGet(ctx) {
  return withDbTiming(ctx, async ({ request, env }) => {
    let admin;
    try {
      admin = await requireCyndiAdmin(request, env);
    } catch (e) {
      return authErrorResponse(e, ADMIN_NO_STORE);
    }
    const query = new URL(request.url).searchParams;
    const projectNo = query.get('projectNo');
    if (!projectNo) return json({ error: 'projectNo is required', code: 'INVALID_INPUT', field: 'projectNo' }, 400, ADMIN_NO_STORE);
    try {
      return json(await listMockups(env.DB, { actor: { kind: 'cyndi_admin', id: admin.username }, projectNo, status: query.get('status') || undefined }), 200, ADMIN_NO_STORE);
    } catch (e) {
      return mockupErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
