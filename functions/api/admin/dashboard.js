// GET /api/admin/dashboard                 the "Needs Cyndi" cards: { counts, cards[10], waiting, truncated, unavailable }
// GET /api/admin/dashboard?countOnly=1     just { counts: { total, projects, actionProjects, requests } } for the nav badges
// Admin cookie only (a customer session is 401, like no cookie). Read only; no prices; names of clients, projects and products and
// the first 120 characters of a return reason or comment. The statement count does not depend on the number of projects.
import { json } from '../../_lib/auth.js';
import { getAdminDashboard } from '../../_lib/admin-dashboard.js';
import { authErrorResponse, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { withDbTiming } from '../../_lib/db-timing.js';
import { ADMIN_NO_STORE, selectionErrorResponse } from '../../_lib/selection-http.js';
import { expirePending } from '../../_lib/redemption.js';
import { mailBaseUrl, sendDueReminders } from '../../_lib/redemption-mail.js';

export async function onRequestGet(ctx) {
  return withDbTiming(ctx, async ({ request, env, waitUntil }) => {
    try {
      await requireCyndiAdmin(request, env);
    } catch (e) {
      return authErrorResponse(e, ADMIN_NO_STORE);
    }
    try {
      const countOnly = new URL(request.url).searchParams.get('countOnly') === '1';
      // There is no scheduler: the badge poll (about once a minute while an admin page is visible) also releases overdue approvals,
      // at most 25 per call. A failure here never breaks the dashboard.
      if (countOnly) {
        try { await expirePending(env.DB, env, { limit: 25, baseUrl: mailBaseUrl(env, request.url), waitUntil }); } catch (e) {
          console.error('dashboard expiry:', String(e?.message || e).slice(0, 120));
        }
        // Lazy reminders for the clients of waiting Public-link requests (once per request, at most 10 per poll). Never throws.
        const reminders = sendDueReminders(env.DB, env, { baseUrl: mailBaseUrl(env, request.url) });
        if (typeof waitUntil === 'function') waitUntil(reminders); else await reminders;
      }
      const out = await getAdminDashboard(env.DB, { countOnly });
      return json(countOnly ? { counts: out.counts } : out, 200, ADMIN_NO_STORE);
    } catch (e) {
      return selectionErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
