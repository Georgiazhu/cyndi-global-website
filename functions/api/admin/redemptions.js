// /api/admin/redemptions — Cyndi admin oversight of all redemption portals.
//  GET  -> { portals, pending, countries }
//  POST -> { action, ... }
//     approveOrder  { orderNo, note? }
//     rejectOrder   { orderNo, note? }
//     setStatus     { portalId, status }   status: PAUSED | CLOSED only (only the client can activate)
import { getAdminSecret, isAuthenticated, json, readSession } from '../../_lib/auth.js';
import {
  adminSetPortalStatus, createPortal, ensureRedemptionSchema, listPendingApprovals, listRedemptionOrders, reviewRedemptionOrder, updatePortal,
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
    const clientsRes = await env.DB.prepare("SELECT id, code, name, status FROM clients ORDER BY code ASC").all();
    const customersRes = await env.DB.prepare("SELECT id, email, display_name, client_id, status FROM customers WHERE client_id IS NOT NULL ORDER BY email ASC LIMIT 500").all();
    const activityRes = await env.DB.prepare("SELECT id, at, actor_kind, actor_id, client_id, entity, entity_id, action, before_json, after_json, note FROM audit_log WHERE entity = 'channel' ORDER BY at DESC LIMIT 200").all().catch(() => ({ results: [] }));
    const clients = (clientsRes.results || []).map(r => ({ id: Number(r.id), code: r.code || '', name: r.name || '', status: r.status || '' }));
    const customers = (customersRes.results || []).map(r => ({ id: String(r.id), email: r.email || '', displayName: r.display_name || '', clientId: Number(r.client_id), status: r.status || '' }));
    const activity = (activityRes.results || []).map(r => ({ id: r.id, at: r.at, actor: r.actor_id || r.actor_kind, clientId: r.client_id, entityId: r.entity_id, action: r.action, before: r.before_json || '', after: r.after_json || '', note: r.note || '' }));
    const ctx = { env, baseUrl: mailBaseUrl(env, request.url), waitUntil };
    const [pending, orders] = await Promise.all([
      listPendingApprovals(env.DB, undefined, ctx),
      listRedemptionOrders(env.DB, undefined, ctx),
    ]);
    return reply({ portals, pending, orders, clients, customers, activity });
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
      case 'createDraft': {
        const clientId = Number(body.clientId);
        const customerId = String(body.customerId || '');
        const type = String(body.type || '').toUpperCase();
        const name = String(body.name || '').trim();
        if (!Number.isSafeInteger(clientId) || clientId < 1 || !/^\d+$/.test(customerId) || !['PERSONAL_LINK','OPEN_PORTAL'].includes(type) || !name || name.length > 120) {
          return reply({ error: 'Choose a client, an account, a link type and a campaign name (max 120 characters).' }, 400);
        }
        const customer = await env.DB.prepare("SELECT id, email, client_id FROM customers WHERE id = ?1 AND client_id = ?2 AND status = 'active'").bind(Number(customerId), clientId).first();
        const client = await env.DB.prepare("SELECT id FROM clients WHERE id = ?1 AND status = 'active'").bind(clientId).first();
        if (!customer || !client) return reply({ error: 'The selected client account is not active or does not belong to this client.' }, 409);
        result = await createPortal(env.DB, { id: String(customer.id), email: customer.email, clientId }, { type, name }, adminUser);
        await auditWrite(env.DB, { at: new Date().toISOString(), actorKind: 'cyndi_admin', actorId: adminUser, clientId, entity: 'channel', entityId: result.portalId, action: 'channel.admin_create', after: { type, status: 'DRAFT' }, note: 'Created by Cyndi Admin.' });
        break;
      }
      case 'approveOrder':
        result = await reviewRedemptionOrder(env.DB, body.orderNo, 'APPROVE', adminUser, body.note || '', opts);
        break;
      case 'rejectOrder':
        result = await reviewRedemptionOrder(env.DB, body.orderNo, 'REJECT', adminUser, body.note || '', opts);
        break;
      case 'setStatus': {
        const targetStatus = String(body.status || '').toUpperCase();
        if (targetStatus === 'ACTIVE') {
          const portal = await env.DB.prepare('SELECT p.id, p.customer_id, p.client_id, p.status, c.email FROM redemption_portals p JOIN customers c ON c.id = CAST(p.customer_id AS INTEGER) WHERE p.id = ?1').bind(String(body.portalId || '')).first();
          if (!portal) return reply({ error: 'Campaign not found' }, 404);
          if (normalisedStatus(portal.status) !== 'PAUSED') return reply({ error: 'Only a paused campaign can be reactivated.' }, 409);
          // Reuse the normal client activation path so stock, deadline and Public Link security checks still run.
          result = await updatePortal(env.DB, { id: String(portal.customer_id), email: portal.email, clientId: portal.client_id }, portal.id, { status: 'ACTIVE' }, adminUser, env);
          await auditWrite(env.DB, { at: new Date().toISOString(), actorKind: 'cyndi_admin', actorId: adminUser, clientId: portal.client_id, entity: 'channel', entityId: portal.id, action: 'channel.admin_reactivate', before: { status: 'PAUSED' }, after: { status: 'ACTIVE' }, note: 'Reactivated through the standard campaign activation checks.' });
        } else {
          result = await adminSetPortalStatus(env.DB, body.portalId, targetStatus, adminUser);
        }
        break;
      }
      case 'updateName': {
        const id = String(body.portalId || '').trim();
        const name = String(body.name || '').trim();
        if (!id || !name || name.length > 120) return reply({ error: 'Enter a campaign name (1–120 characters).' }, 400);
        const portal = await env.DB.prepare('SELECT p.id, p.customer_id, p.client_id, p.status, c.email FROM redemption_portals p JOIN customers c ON c.id = CAST(p.customer_id AS INTEGER) WHERE p.id = ?1').bind(id).first();
        if (!portal) return reply({ error: 'Campaign not found' }, 404);
        if (!['DRAFT','PAUSED'].includes(normalisedStatus(portal.status))) return reply({ error: 'Only Draft or Paused campaigns can be renamed.' }, 409);
        result = await updatePortal(env.DB, { id: String(portal.customer_id), email: portal.email, clientId: portal.client_id }, id, { name }, adminUser, env);
        await auditWrite(env.DB, { at: new Date().toISOString(), actorKind: 'cyndi_admin', actorId: adminUser, clientId: portal.client_id, entity: 'channel', entityId: id, action: 'channel.admin_rename', before: { status: portal.status }, after: { name }, note: 'Campaign renamed by Cyndi Admin.' });
        break;
      }
      case 'deleteDraft': {
        const id = String(body.portalId || '').trim();
        if (!/^PT-[A-Za-z0-9_-]{8,80}$/.test(id)) return reply({ error: 'Invalid campaign ID' }, 400);
        const portal = await env.DB.prepare('SELECT id, name, type, status FROM redemption_portals WHERE id = ?1').bind(id).first();
        if (!portal) return reply({ error: 'Campaign not found' }, 404);
        if (!['DRAFT','CLOSED'].includes(normalisedStatus(portal.status))) return reply({ error: 'Only Draft or Closed campaigns can be deleted. Pause or close an active campaign first.' }, 409);
        const [inviteCount, orderCount] = await Promise.all([
          env.DB.prepare('SELECT COUNT(*) AS n FROM redemption_invites WHERE portal_id = ?1').bind(id).first(),
          env.DB.prepare('SELECT COUNT(*) AS n FROM orders WHERE portal_id = ?1').bind(id).first(),
        ]);
        if (Number(inviteCount?.n) > 0 || Number(orderCount?.n) > 0) return reply({ error: 'This campaign has invitations or orders. It cannot be deleted; its history must be preserved.' }, 409);
        const del = await env.DB.batch([
          env.DB.prepare('DELETE FROM redemption_portal_items WHERE portal_id = ?1').bind(id),
          env.DB.prepare("DELETE FROM redemption_portals WHERE id = ?1 AND status IN ('DRAFT','TEST','CLOSED','ARCHIVED') AND NOT EXISTS (SELECT 1 FROM redemption_invites WHERE portal_id = ?1) AND NOT EXISTS (SELECT 1 FROM orders WHERE portal_id = ?1)").bind(id),
        ]);
        if (!Number(del?.[1]?.meta?.changes)) return reply({ error: 'The campaign changed or gained activity. Refresh and try again.' }, 409);
        await auditWrite(env.DB, { at: new Date().toISOString(), actorKind: 'cyndi_admin', actorId: adminUser, entity: 'channel', entityId: id, action: 'channel.delete_draft', before: { type: portal.type, status: 'DRAFT' }, after: { deleted: true }, note: 'Empty Draft/Closed campaign deleted; no invites or orders existed.' });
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
