// GET /api/admin/dashboard                 the "Needs Cyndi" cards: { counts, cards[10], waiting, truncated, unavailable }
// GET /api/admin/dashboard?countOnly=1     just { counts: { total, projects, actionProjects, requests } } for the nav badges
// Admin cookie only (a customer session is 401, like no cookie). Read only; no prices; names of clients, projects and products and
// the first 120 characters of a return reason or comment. The statement count does not depend on the number of projects.
import { json } from '../../_lib/auth.js';
import { getAdminDashboard } from '../../_lib/admin-dashboard.js';
import { authErrorResponse, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { withDbTiming } from '../../_lib/db-timing.js';
import { ADMIN_NO_STORE, selectionErrorResponse } from '../../_lib/selection-http.js';

export async function onRequestGet(ctx) {
  return withDbTiming(ctx, async ({ request, env }) => {
    try {
      await requireCyndiAdmin(request, env);
    } catch (e) {
      return authErrorResponse(e, ADMIN_NO_STORE);
    }
    try {
      const countOnly = new URL(request.url).searchParams.get('countOnly') === '1';
      const out = await getAdminDashboard(env.DB, { countOnly });
      return json(countOnly ? { counts: out.counts } : out, 200, ADMIN_NO_STORE);
    } catch (e) {
      return selectionErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
