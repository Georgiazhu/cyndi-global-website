// GET /api/admin/product-requests
//   (no query)   ->  { total, projects:[{projectNo,count}] }  pending "Ask Cyndi to add to a project" requests per project (count badges).
//   ?list=1 (or any of client, project, status, limit, offset)  ->  the same plus the newest pending requests across all clients:
//     { total (filtered), requests:[{ id, projectNo, projectTitle, clientId, clientName, productId, productName, sku, requester, note, status, createdAt }],
//       clients:[{id,name}], hasMore }.  Filters: client (id), project (number), status=pending; limit 1..100 (default 20), offset.
// Admin cookie only.
import { json } from '../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { withDbTiming } from '../../_lib/db-timing.js';
import { adminListPendingRequests, adminRequestCounts } from '../../_lib/product-requests.js';
import { ADMIN_NO_STORE, selectionErrorResponse } from '../../_lib/selection-http.js';
const LIST_KEYS = ['list', 'client', 'project', 'status', 'limit', 'offset'];
export async function onRequestGet(ctx) {
  return withDbTiming(ctx, async ({ request, env }) => {
    try {
      await requireCyndiAdmin(request, env);
    } catch (e) {
      return authErrorResponse(e, ADMIN_NO_STORE);
    }
    try {
      const q = new URL(request.url).searchParams;
      const counts = await adminRequestCounts(env.DB);
      if (!LIST_KEYS.some((k) => q.has(k))) return json(counts, 200, ADMIN_NO_STORE);
      const list = await adminListPendingRequests(env.DB, {
        clientId: q.get('client'), projectNo: q.get('project'), status: q.get('status'), limit: q.get('limit'), offset: q.get('offset'),
      });
      return json({ ...counts, ...list, total: list.total, pendingTotal: counts.total }, 200, ADMIN_NO_STORE);
    } catch (e) {
      return selectionErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
