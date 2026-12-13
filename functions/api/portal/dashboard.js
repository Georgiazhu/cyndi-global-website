// GET  /api/portal/dashboard/  — projects and orders from the real D1 database (stock: /api/client/inventory).
// POST /api/portal/dashboard/  — shortlist / mockup / order actions, written back to D1.
// Uses the same customer session as /api/me and /api/login (cookie: customer_session).
//
// P2: a live company membership is required. GET needs an active membership only (each section is built from the member's own capabilities); every POST action needs its own
// capability (DASHBOARD_ACTION_CAPS in _lib/dashboard.js, enforced there too). Projects and orders are read by
// the member's client_id; another company's project number is a 404. Without the matching capability the
// price and order sections are not generated.
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { ANY_MEMBER } from '../../_lib/capabilities.js';
import { sameOriginOk } from '../../_lib/public-guard.js';
import { DASHBOARD_ACTION_CAPS, loadDashboard, mutateDashboard, retiredActionError } from '../../_lib/dashboard.js';
import { withDbTiming } from '../../_lib/db-timing.js';
const MAX_BODY_BYTES = 128 * 1024;
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, ANY_MEMBER);
  } catch (e) {
    return authErrorResponse(e, CLIENT_NO_STORE);
  }
  try {
    return json(await loadDashboard(env.DB, ctx.customer, { clientId: ctx.clientId, caps: ctx.caps }), 200, CLIENT_NO_STORE);
  } catch (e) {
    console.error('portal dashboard GET:', String(e?.message || e).slice(0, 160));
    return json({ error: 'Could not load dashboard data' }, 500, CLIENT_NO_STORE);
  }
  });
}
export async function onRequestPost(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    // Membership first; the capability depends on the action in the body and is checked right after it is read.
    ctx = await requireClientCapability(request, env, ANY_MEMBER);
  } catch (e) {
    return authErrorResponse(e, CLIENT_NO_STORE);
  }
  if (!sameOriginOk(request)) return json({ error: 'Cross-origin requests are not allowed' }, 403, CLIENT_NO_STORE);
  if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) {
    return json({ error: 'Content-Type must be application/json' }, 415, CLIENT_NO_STORE);
  }
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return json({ error: 'Request body too large' }, 413, CLIENT_NO_STORE);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'Invalid JSON body' }, 400, CLIENT_NO_STORE); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid JSON body' }, 400, CLIENT_NO_STORE);
  // Retired actions answer 410 to every member before any capability or project lookup; nothing is written.
  const gone = retiredActionError(String(body.action || ''));
  if (gone) return json({ error: gone.message, code: gone.code }, 410, CLIENT_NO_STORE);
  const need = DASHBOARD_ACTION_CAPS[String(body.action || '')];
  if (!need) return json({ error: 'Unknown action' }, 400, CLIENT_NO_STORE);
  if (!ctx.caps.has(need)) return json({ error: 'You do not have permission to do this', code: 'NO_CAPABILITY' }, 403, CLIENT_NO_STORE);
  try {
    return json(await mutateDashboard(env.DB, ctx.customer, body, { clientId: ctx.clientId, caps: ctx.caps }), 200, CLIENT_NO_STORE);
  } catch (e) {
    const status = Number(e?.status) || 500;
    if (status >= 500) console.error('portal dashboard POST:', String(e?.message || e).slice(0, 160));
    return json({ error: status >= 500 ? 'Could not save change' : (e?.message || 'Could not save change'), code: e?.code || undefined, ...(e?.code === 'TOO_LONG' ? { field: e.field } : {}), ...(e?.code === 'ALREADY_CONFIRMED' && e?.orderNo ? { orderNo: e.orderNo } : {}) }, status, CLIENT_NO_STORE);
  }
  });
}
