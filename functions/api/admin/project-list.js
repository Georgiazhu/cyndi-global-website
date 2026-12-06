// GET /api/admin/project-list
//   -> { projects: [{ projectNo, title, clientId, clientName, noClient, phase, stage, steps[6], waitingOn, badge, needs[], nextText, closed,
//        progress, neededBy, deliveryCity, createdAt, updatedAt }], clients: [{ id, name }], counts, truncated }
// Every project of every client (newest 500), with the six steps and "Waiting on" from the one function the Dashboard uses. Filtering,
// sorting and the List / Board switch run in the browser. Admin cookie only; read only; no prices.
import { json } from '../../_lib/auth.js';
import { loadAdminOverview, shapeListRow } from '../../_lib/admin-project-overview.js';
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
      const overview = await loadAdminOverview(env.DB);
      const projects = overview.projects.map(shapeListRow);
      const seen = new Map();
      for (const p of projects) if (p.clientId !== null && !seen.has(p.clientId)) seen.set(p.clientId, p.clientName);
      const clients = [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
      const counts = { all: 0, cyndi: 0, client: 0, completed: 0, closed: 0 };
      for (const p of projects) { counts[p.waitingOn] += 1; if (p.waitingOn === 'cyndi' || p.waitingOn === 'client') counts.all += 1; }
      return json({ projects, clients, counts, truncated: overview.truncated }, 200, ADMIN_NO_STORE);
    } catch (e) {
      return selectionErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
