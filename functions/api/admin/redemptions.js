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
import { auditWrite } from '../../_lib/audit.js';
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
        (SELECT COUNT(*) FROM orders o WHERE o.portal_id=p.id AND o.is_test=0 AND o.approval_status='PENDING') AS pending_count,
        (SELECT COUNT(*) FROM orders o WHERE o.portal_id=p.id) AS order_count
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
      orderCount: Number(r.order_count) || 0,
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
      case 'deleteDraft': {
        const id = String(body.portalId || '').trim();
        if (!/^PT-[A-Za-z0-9_-]{8,80}$/.test(id)) return reply({ error: 'Invalid campaign ID' }, 400);
        const portal = await env.DB.prepare('SELECT id, name, type, status FROM redemption_portals WHERE id = ?1').bind(id).first();
        if (!portal) return reply({ error: 'Campaign not found' }, 404);
        if (normalisedStatus(portal.status) !== 'DRAFT') return reply({ error: 'Only Draft campaigns can be deleted. Pause or close a live campaign instead.' }, 409);
        const [inviteCount, orderCount] = await Promise.all([
          env.DB.prepare('SELECT COUNT(*) AS n FROM redemption_invites WHERE portal_id = ?1').bind(id).first(),
          env.DB.prepare('SELECT COUNT(*) AS n FROM orders WHERE portal_id = ?1').bind(id).first(),
        ]);
        if (Number(inviteCount?.n) > 0 || Number(orderCount?.n) > 0) return reply({ error: 'This draft has invitations or orders. It cannot be deleted; close it to preserve its history.' }, 409);
        const del = await env.DB.batch([
          env.DB.prepare('DELETE FROM redemption_portal_items WHERE portal_id = ?1').bind(id),
          env.DB.prepare("DELETE FROM redemption_portals WHERE id = ?1 AND status IN ('DRAFT','TEST') AND NOT EXISTS (SELECT 1 FROM redemption_invites WHERE portal_id = ?1) AND NOT EXISTS (SELECT 1 FROM orders WHERE portal_id = ?1)").bind(id),
        ]);
        if (!Number(del?.[1]?.meta?.changes)) return reply({ error: 'The campaign changed or gained activity. Refresh and try again.' }, 409);
        await auditWrite(env.DB, { at: new Date().toISOString(), actorKind: 'cyndi_admin', actorId: adminUser, entity: 'channel', entityId: id, action: 'channel.delete_draft', before: { type: portal.type, status: 'DRAFT' }, after: { deleted: true }, note: 'Draft deleted; no invites or orders existed.' });
        result = { ok: true, deleted: true, name: portal.name };
        break;
      }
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
