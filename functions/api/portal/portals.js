// /api/portal/portals — client-side management of redemption portals.
//  GET  -> { portals, catalog, invites? }
//  POST -> { action, ... }
//     createPortal      { type, name, customTitle?, customDescription?, requiresApproval? (M3 only),
//                         countries?, maxTotalOrders?, items? }   -> starts as DRAFT
//     updatePortal      { portalId, name?, customTitle?, customDescription?, status?, requiresApproval? (M3 only),
//                         countries?, maxTotalOrders?, items? }
//                       status: DRAFT -> TEST | ACTIVE | CLOSED, TEST -> ACTIVE | CLOSED,
//                               ACTIVE <-> PAUSED, any -> CLOSED
//     deletePortal      { portalId }                                -> CLOSED
//     clearTestData     { portalId }                                -> only while TEST or DRAFT
//     rotateOpenToken   { portalId }                                -> new secret open link (M4)
//     setItems          { portalId, items:[{productId,maxQty}] }
//     importInvites     { portalId, invites:[{name,email}], dedupe? }
//     listInvites       { portalId }
//     getInviteTokens   { portalId }
//     sendInvites       { portalId, ids? }   (call again while remaining > 0)
//     markSent          { portalId, ids }
//     approveOrder      { orderNo, note? }
//     rejectOrder       { orderNo, note? }
//     pendingApprovals
// Uses the same customer session as /api/portal/dashboard/.
//
// P2: needs a live company membership. Everything here needs redemption.manage, except approveOrder, rejectOrder and
// pendingApprovals, which need redemption.approve (the GET shows the queue only to a member who has it). Channels, invites and orders are scoped by the member's client_id
// (every colleague sees the same channels, another company's id is a 404); the product list is the client's own
// showcase pool and carries prices only with price.view.
import { json } from '../../_lib/auth.js';
import { ANY_MEMBER } from '../../_lib/capabilities.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { loadClientCatalog, priceOnly } from '../../_lib/client-scope.js';
import { mailConfigured } from '../../_lib/mailer.js';
import { mailBaseUrl, sendPortalInvites } from '../../_lib/redemption-mail.js';
import { sameOriginOk, turnstileConfigured } from '../../_lib/public-guard.js';
import {
  createPortal, listPortals, getPortal, updatePortal, setPortalItems,
  importInvites, listInvites, getInviteTokens, markInvitesSent,
  listPendingApprovals, reviewRedemptionOrder, shippingCountries, rotateOpenToken, clearTestData, ensureRedemptionSchema,
} from '../../_lib/redemption.js';
import { withDbTiming } from '../../_lib/db-timing.js';
// What the Portal needs about the signed-in member: the account row plus the company (clientId) from the membership.
const memberOf = (ctx) => ({ ...ctx.customer, clientId: ctx.clientId });
// The client's own showcase (client_id scope, pool applied). The price field exists only with price.view.
async function catalog(db, ctx) {
  try {
    const { categories, products } = await loadClientCatalog(db, ctx, 'id, category_id, sku, name, image, pricing_json');
    const names = new Map(categories.map((x) => [x.id, x.name]));
    return products.map((x) => {
      let price = 0;
      try { const a = JSON.parse(x.pricing_json || '[]'); if (a.length) price = Number(a[0].price) || 0; } catch {}
      return { id: String(x.id), sku: x.sku || String(x.id), name: x.name, image: x.image || '', category: names.get(x.category_id) || '',
        ...priceOnly(ctx.caps, { price }) };
    });
  } catch (e) {
    console.error('portal portals catalog:', e?.message);
    return [];
  }
}
// Actions that approve or reject recipients' orders need redemption.approve; every other action manage.
const APPROVE_ACTIONS = new Set(['approveOrder', 'rejectOrder', 'pendingApprovals']);
const MANAGE_ACTIONS = new Set(['createPortal', 'updatePortal', 'deletePortal', 'clearTestData', 'rotateOpenToken', 'setItems',
  'importInvites', 'listInvites', 'getInviteTokens', 'markSent', 'sendInvites']);

const MAX_BODY_BYTES = 256 * 1024;

export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, waitUntil }) => {
  let ctx0;
  try {
    ctx0 = await requireClientCapability(request, env, 'redemption.manage');
  } catch (e) {
    return authErrorResponse(e, CLIENT_NO_STORE);
  }
  const s = { customer: memberOf(ctx0), cors: CLIENT_NO_STORE };
  try {
    const url = new URL(request.url);
    const portalId = url.searchParams.get('portalId') || '';
    const ctx = { env, baseUrl: mailBaseUrl(env, request.url), waitUntil, clientId: ctx0.clientId };
    // once here, not once per branch below (the branches ran the same schema work side by side)
    await ensureRedemptionSchema(env.DB);
    const [portals, products, invites, pending, one] = await Promise.all([
      listPortals(env.DB, s.customer),
      catalog(env.DB, ctx0),
      portalId ? listInvites(env.DB, s.customer, portalId).catch(() => []) : Promise.resolve(null),
      // The approval queue is part of redemption.approve; a member without it gets an empty list, not the orders.
      ctx0.caps.has('redemption.approve') ? listPendingApprovals(env.DB, String(s.customer.id), ctx) : Promise.resolve([]),
      portalId ? getPortal(env.DB, s.customer, portalId).catch(() => null) : Promise.resolve(null),
    ]);
    return json({
      portals, products, invites, portal: one, pending,
      countries: shippingCountries(),
      captchaConfigured: turnstileConfigured(env),
      mailConfigured: mailConfigured(env),
    }, 200, s.cors);
  } catch (e) {
    console.error('portal portals GET:', String(e?.message || e).slice(0, 160));
    return json({ error: 'Could not load portals' }, 500, s.cors);
  }
  });
}

async function readBody(request) {
  if (!sameOriginOk(request)) return { error: 'Cross-origin requests are not allowed', status: 403 };
  if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) {
    return { error: 'Content-Type must be application/json', status: 415 };
  }
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BODY_BYTES) return { error: 'Request body too large', status: 413 };
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return { error: 'Request body too large', status: 413 };
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Invalid JSON body', status: 400 };
    return { body };
  } catch { return { error: 'Invalid JSON body', status: 400 }; }
}

export async function onRequestPost(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, waitUntil }) => {
  let ctx0;
  try {
    // Membership first; manage or approve is decided per action right after the body is read.
    ctx0 = await requireClientCapability(request, env, ANY_MEMBER);
  } catch (e) {
    return authErrorResponse(e, CLIENT_NO_STORE);
  }
  const s = { customer: memberOf(ctx0), cors: CLIENT_NO_STORE };
  const parsed = await readBody(request);
  if (parsed.error) return json({ error: parsed.error }, parsed.status, s.cors);
  const body = parsed.body;
  const action = String(body?.action || '');
  const need = APPROVE_ACTIONS.has(action) ? 'redemption.approve' : MANAGE_ACTIONS.has(action) ? 'redemption.manage' : null;
  if (!need) return json({ error: 'Unknown action' }, 400, s.cors);
  if (!ctx0.caps.has(need)) return json({ error: 'You do not have permission to do this', code: 'NO_CAPABILITY' }, 403, s.cors);
  const actor = s.customer.displayName || s.customer.email || 'client';
  const customerId = String(s.customer.id);
  const ctx = { env, baseUrl: mailBaseUrl(env, request.url), waitUntil, clientId: ctx0.clientId };
  try {
    // Every function below compares the portal owner with the SESSION customer, never a request value.
    let result;
    switch (action) {
      case 'createPortal':
        result = await createPortal(env.DB, s.customer, body, actor);
        break;
      case 'updatePortal':
        result = await updatePortal(env.DB, s.customer, body.portalId, body, actor, env);
        break;
      case 'deletePortal':
        result = await updatePortal(env.DB, s.customer, body.portalId, { status: 'CLOSED' }, actor, env);
        break;
      case 'clearTestData':
        result = await clearTestData(env.DB, s.customer, body.portalId, actor);
        break;
      case 'rotateOpenToken':
        result = await rotateOpenToken(env.DB, s.customer, body.portalId, actor);
        break;
      case 'setItems':
        result = await setPortalItems(env.DB, s.customer, body.portalId, body.items || [], actor);
        break;
      case 'importInvites':
        result = await importInvites(env.DB, s.customer, body.portalId, body.invites || [], actor, body.dedupe !== false);
        break;
      case 'listInvites':
        result = { invites: await listInvites(env.DB, s.customer, body.portalId) };
        break;
      case 'getInviteTokens':
        result = { invites: await getInviteTokens(env.DB, s.customer, body.portalId) };
        break;
      case 'markSent':
        result = await markInvitesSent(env.DB, s.customer, body.portalId, body.ids || []);
        break;
      case 'sendInvites':
        result = await sendPortalInvites(env.DB, env, s.customer, body.portalId, {
          ids: Array.isArray(body.ids) ? body.ids : null, requestUrl: request.url,
        });
        break;
      case 'approveOrder':
        result = await reviewRedemptionOrder(env.DB, body.orderNo, 'APPROVE', actor, body.note || '', {
          role: 'client', customerId, ...ctx,
        });
        break;
      case 'rejectOrder':
        result = await reviewRedemptionOrder(env.DB, body.orderNo, 'REJECT', actor, body.note || '', {
          role: 'client', customerId, ...ctx,
        });
        break;
      case 'pendingApprovals':
        result = { pending: await listPendingApprovals(env.DB, customerId, ctx) };
        break;
      default:
        return json({ error: 'Unknown action' }, 400, s.cors);
    }
    return json(result, 200, s.cors);
  } catch (e) {
    const status = Number(e?.status) || 500;
    const app = !!e?.status;
    if (status >= 500) console.error('portal portals POST:', action, String(e?.message || e).slice(0, 160));
    return json({
      error: app && (status < 500 || e.code) ? (e.message || 'Could not save change') : 'Could not save change',
      code: app ? (e.code || undefined) : undefined,
      details: app ? (e.details || undefined) : undefined,
    }, status, s.cors);
  }
  });
}
