// /api/client/projects
//  GET  -> { projects[], tasks[], truncated }  the caller's company projects, each with its six steps, who it waits on and its next action
//          (functions/_lib/project-steps.js), plus the Dashboard tasks the caller may act on. Capability shortlist.view; the company comes from
//          the membership row; at most 200 newest projects (truncated flag). Never cached.
//  POST -> retired: projects are set up by Cyndi in the admin. Answers 410 PROJECT_CREATE_RETIRED to every caller before reading the body.
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { listClientProjects } from '../../_lib/project-overview.js';
import { withDbTiming } from '../../_lib/db-timing.js';
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'shortlist.view');
  } catch (e) {
    return authErrorResponse(e);
  }
  try {
    const out = await listClientProjects(env.DB, { clientId: ctx.clientId, caps: ctx.caps, companyName: ctx.membership?.clientName });
    return json(out, 200, CLIENT_NO_STORE);
  } catch (e) {
    console.error('client projects list:', String(e?.message || e).slice(0, 160));
    return json({ error: 'Could not load your projects', code: 'SERVER_ERROR' }, 500, CLIENT_NO_STORE);
  }
  });
}
export async function onRequestPost() {
  return json({ error: 'Projects are set up by Cyndi Global', code: 'PROJECT_CREATE_RETIRED' }, 410, CLIENT_NO_STORE);
}
