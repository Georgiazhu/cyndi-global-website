// POST /api/admin/projects/:projectNo/status  { action: 'cancel' | 'reopen' | 'complete', expectedPhase, reason? }
// Project lifecycle for Cyndi: cancel (reason required, refused while a purchase order is active), reopen (a cancelled or completed project),
// complete. One guarded batch and one audit row per action (functions/_lib/admin-project-status.js). expectedPhase is the phase the page
// showed; when it moved meanwhile the answer is 409 STALE_VERSION. Admin cookie only, same origin, JSON only, <= 4 KB, rate limited per user.
import { json } from '../../../../_lib/auth.js';
import { adminProjectAction } from '../../../../_lib/admin-project-status.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../_lib/client-auth.js';
import { withDbTiming } from '../../../../_lib/db-timing.js';
import {
  ADMIN_NO_STORE, BODY_BYTES, SEL_RATE, notFoundResponse, projectNoFrom, readJsonBody, selectionErrorResponse, selectionThrottle,
} from '../../../../_lib/selection-http.js';

const KEYS = ['action', 'expectedPhase', 'reason'];

export async function onRequestPost(ctx) {
  return withDbTiming(ctx, async ({ request, env, params }) => {
    let admin;
    try {
      admin = await requireCyndiAdmin(request, env);
    } catch (e) {
      return authErrorResponse(e, ADMIN_NO_STORE);
    }
    const projectNo = projectNoFrom(params);
    if (!projectNo) return notFoundResponse(ADMIN_NO_STORE);
    const parsed = await readJsonBody(request, BODY_BYTES.small, ADMIN_NO_STORE);
    if (parsed.response) return parsed.response;
    const limited = await selectionThrottle(env, request, 'selection-admin-write', SEL_RATE.adminWrite, admin.username, ADMIN_NO_STORE);
    if (limited) return limited;
    const body = parsed.body;
    const unknown = Object.keys(body).find((k) => !KEYS.includes(k));
    if (unknown) return json({ error: 'Invalid input', code: 'INVALID_INPUT', field: unknown.slice(0, 40) }, 400, ADMIN_NO_STORE);
    try {
      const out = await adminProjectAction(env.DB, {
        projectNo, action: body.action, expectedPhase: body.expectedPhase, reason: body.reason, actor: { id: admin.username },
      });
      return json(out, 200, ADMIN_NO_STORE);
    } catch (e) {
      return selectionErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
