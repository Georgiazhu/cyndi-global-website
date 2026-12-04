// GET /api/admin/mockup-todos[?countOnly=1][&clientId=N][&projectNo=PRJ-..]
// Cyndi's mockup to do list: `todo` (new, made when the client confirmed a selection) and `returned` (needs rework) mockups across
// the clients, oldest first (at most 200), and counts {mockups, projects} for the nav badge. countOnly=1 returns just the counts.
// Admin cookie only (requireCyndiAdmin); a customer session is 401. No personal data: names of clients, projects and products.
import { json } from '../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { ADMIN_NO_STORE, mockupErrorResponse } from '../../_lib/mockup-http.js';
import { listMockupTodos } from '../../_lib/mockups.js';

export async function onRequestGet({ request, env }) {
  try {
    await requireCyndiAdmin(request, env);
  } catch (e) {
    return authErrorResponse(e, ADMIN_NO_STORE);
  }
  const query = new URL(request.url).searchParams;
  try {
    const out = await listMockupTodos(env.DB, { clientId: query.get('clientId') ?? undefined, projectNo: query.get('projectNo') ?? undefined });
    return json(query.get('countOnly') === '1' ? { counts: out.counts } : out, 200, ADMIN_NO_STORE);
  } catch (e) {
    return mockupErrorResponse(e, ADMIN_NO_STORE);
  }
}
