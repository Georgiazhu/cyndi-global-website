// POST /api/admin/mockups/ensure  { projectNo }  — make the project's mockup to-dos exactly right (idempotent repair): one `todo` per
// product of the confirmed selection, products that left are void, a returning product is a todo again on the same row, then Gate 2 is
// recomputed in both directions. confirmSheet already does this inside the confirm batch; this is for projects confirmed before.
// 409 GATE1_NOT_CONFIRMED when the selection is not confirmed. Admin cookie only, same origin, JSON only, <= 4 KB.
import { json } from '../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../_lib/client-auth.js';
import { ADMIN_NO_STORE, JSON_BODY_BYTES, MOCKUP_RATE, mockupErrorResponse, mockupThrottle } from '../../../_lib/mockup-http.js';
import { ensureMockupTodos } from '../../../_lib/mockups.js';
import { readCappedJson, sameOriginOk } from '../../../_lib/public-guard.js';
import { PROJECT_NO_RE } from '../../../_lib/selection.js';
import { withDbTiming } from '../../../_lib/db-timing.js';

export async function onRequestPost(ctx) {
  return withDbTiming(ctx, async ({ request, env }) => {
    let admin;
    try {
      admin = await requireCyndiAdmin(request, env);
    } catch (e) {
      return authErrorResponse(e, ADMIN_NO_STORE);
    }
    if (!sameOriginOk(request)) return json({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403, ADMIN_NO_STORE);
    const limited = await mockupThrottle(env, request, 'mockup-admin-write', MOCKUP_RATE.adminWrite, admin.username, ADMIN_NO_STORE);
    if (limited) return limited;
    const parsed = await readCappedJson(request, JSON_BODY_BYTES.small);
    if (parsed.error) return json({ error: parsed.error }, parsed.status, ADMIN_NO_STORE);
    const projectNo = parsed.body.projectNo;
    if (typeof projectNo !== 'string' || !PROJECT_NO_RE.test(projectNo)) return json({ error: 'Invalid project number', code: 'INVALID_INPUT', field: 'projectNo' }, 400, ADMIN_NO_STORE);
    try {
      // The project's own company (an admin works across companies; the project decides which one).
      const project = await env.DB.prepare('SELECT client_id FROM client_projects WHERE project_no = ?1').bind(projectNo).first();
      if (!project || project.client_id == null) return json({ error: 'Project not found', code: 'NOT_FOUND' }, 404, ADMIN_NO_STORE);
      const out = await ensureMockupTodos(env.DB, { projectNo, clientId: Number(project.client_id), actor: { kind: 'cyndi_admin', id: admin.username } });
      return json({ ok: true, ...out }, 200, ADMIN_NO_STORE);
    } catch (e) {
      return mockupErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
