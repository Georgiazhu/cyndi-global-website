// GET /api/client/projects/:projectNo
// The project page: header, the six steps, who the project waits on, the one next action, a short summary and the recent activity.
// Capability shortlist.view. The company comes from the membership row; a project of another company or an unknown number is a plain
// 404 NOT_FOUND. Prices are never part of it; mockup counts only with mockup.view. Never cached.
import { json } from '../../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../_lib/client-auth.js';
import { getClientProject } from '../../../_lib/project-overview.js';
import { notFoundResponse, projectNoFrom } from '../../../_lib/selection-http.js';
import { withDbTiming } from '../../../_lib/db-timing.js';
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, params }) => {
    let ctx;
    try {
      ctx = await requireClientCapability(request, env, 'shortlist.view');
    } catch (e) {
      return authErrorResponse(e);
    }
    const projectNo = projectNoFrom(params);
    if (!projectNo) return notFoundResponse();
    try {
      const out = await getClientProject(env.DB, { clientId: ctx.clientId, caps: ctx.caps, companyName: ctx.membership?.clientName, projectNo });
      return out ? json(out, 200, CLIENT_NO_STORE) : notFoundResponse();
    } catch (e) {
      console.error('client project detail:', String(e?.message || e).slice(0, 160));
      return json({ error: 'Could not load this project', code: 'SERVER_ERROR' }, 500, CLIENT_NO_STORE);
    }
  });
}
