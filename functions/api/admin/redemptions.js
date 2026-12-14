// /api/admin/redemptions — Cyndi admin oversight of all redemption portals.
//  GET  -> { portals, pending, countries }
//  POST -> { action, ... }
//     approveOrder  { orderNo, note? }
//     rejectOrder   { orderNo, note? }
//     setStatus     { portalId, status }   status: PAUSED | CLOSED only (only the client can activate)
import { getAdminSecret, isAuthenticated, json, readSession } from '../../_lib/auth.js';
import {
  adminSetPortalStatus, ensureRedemptionSchema, listPendingApprovals, listRedemptionOrders, reviewRedemptionOrder,
} from '../../_lib/redemption.js';
import { mailBaseUrl } from '../../_lib/redemption-mail.js';
import { sameOriginOk } from '../../_lib/public-guard.js';

const NO_STORE = { 'Cache-Control': 'no-store', Vary: 'Cookie' };
const reply = (data, status = 200) => json(data, status, NO_STORE);
// ARCHIVED is read as CLOSED and the retired TEST status as DRAFT, the same as every client-facing path.
const normalisedStatus = (status) => {
  const v = String(status || '').toUpperCase();
  return v === 'ARCHIVED' ? 'CLOSED' : (v === 'TEST' ? 'DRAFT' : status);
};

async function gate(request, env) {
  if (!env.DB) return { error: reply({ error: 'Database binding is not configured' }, 503) };
  const secret = await getAdminSecret(env);
  if (!await isAuthenticated(request, secret)) return { error: reply({ error: 'Unauthorized' }, 401) };
  return {};
}

export async function onRequestGet({ request, env, waitUntil }) {
  const g = await gate(request, env);
  if (g.error) return g.error;
  try {
    await ensureRedemptionSchema(env.DB);
    const portalsRes = await env.DB.prepare(`
      SELECT p.*, c.email AS customer_email, c.display_name AS customer_name, cl.name AS client_name,
        (SELECT COUNT(*) FROM redemption_invites i WHERE i.portal_id=p.id) AS invite_count,
        (SELECT COUNT(*) FROM redemption_invites i WHERE i.portal_id=p.id AND i.is_redeemed=1) AS redeemed_count,
        (SELECT COUNT(*) FROM orders o WHERE o.portal_id=p.id AND o.is_test=0 AND o.approval_status='PENDING') AS pending_count
      FROM redemption_portals p LEFT JOIN customers c ON CAST(c.id AS TEXT)=p.customer_id
      LEFT JOIN clients cl ON cl.id = p.client_id
      ORDER BY p.created_at DESC LIMIT 500`).all();
    const portals = (portalsRes.results || []).map((r) => ({
      id: r.id, name: r.name, type: r.type, status: normalisedStatus(r.status),
      requiresApproval: r.type === 'OPEN_PORTAL' || Number(r.requires_approval) === 1,
      captchaRequired: Number(r.captcha_required) === 1,
      maxTotalOrders: r.max_total_orders == null ? null : Number(r.max_total_orders),
      customerEmail: r.customer_email || '', customerName: r.customer_name || '', clientName: r.client_name || '',
      endsAt: r.ends_at || null, maxUnitsPerPerson: r.max_units_per_person == null ? null : Number(r.max_units_per_person),
      customTitle: r.custom_title || '', customDescription: r.custom_description || '',
      created: String(r.created_at || '').slice(0, 10),
      inviteCount: Number(r.invite_count) || 0, redeemedCount: Number(r.redeemed_count) || 0,
      pendingCount: Number(r.pending_count) || 0,
    }));
    const ctx = { env, baseUrl: mailBaseUrl(env, request.url), waitUntil };
    const [pending, orders] = await Promise.all([
      listPendingApprovals(env.DB, undefined, ctx),
      listRedemptionOrders(env.DB, undefined, ctx),
    ]);
    return reply({ portals, pending, orders });
  } catch (e) {
    console.error('admin redemptions GET:', e?.message);
    return reply({ error: 'Could not load redemption portals' }, 500);
  }
}

export async function onRequestPost({ request, env, waitUntil }) {
  const g = await gate(request, env);
  if (g.error) return g.error;
  if (!sameOriginOk(request)) return reply({ error: 'Cross-origin requests are not allowed' }, 403);
  if (Number(request.headers.get('Content-Length') || 0) > 16 * 1024) return reply({ error: 'Request body too large' }, 413);
  let body;
  try { body = await request.json(); } catch { return reply({ error: 'Invalid JSON body' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ error: 'Invalid JSON body' }, 400);
  const secret = await getAdminSecret(env);
  const adminUser = (await readSession(request, secret))?.username || 'admin';
  const opts = { role: 'admin', adminUser, env, baseUrl: mailBaseUrl(env, request.url), waitUntil };
  try {
    let result;
    switch (String(body?.action || '')) {
      case 'approveOrder':
        result = await reviewRedemptionOrder(env.DB, body.orderNo, 'APPROVE', adminUser, body.note || '', opts);
        break;
      case 'rejectOrder':
        result = await reviewRedemptionOrder(env.DB, body.orderNo, 'REJECT', adminUser, body.note || '', opts);
        break;
      case 'setStatus':
        // Cyndi can pause or close a channel in an emergency; going live stays with the client.
        result = await adminSetPortalStatus(env.DB, body.portalId, body.status, adminUser);
        break;
      default:
        return reply({ error: 'Unknown action' }, 400);
    }
    return reply(result);
  } catch (e) {
    const status = Number(e?.status) || 500;
    if (status >= 500) console.error('admin redemptions POST:', String(e?.message || e).slice(0, 160));
    return reply({ error: status >= 500 ? 'Could not save change' : (e?.message || 'Could not save change') }, status);
  }
}
