// /api/portal/portals — client-side management of redemption portals.
//  GET  -> { portals, catalog, invites? }
//  POST -> { action, ... }
//     createPortal      { type, name, customTitle?, customDescription?, requiresApproval? (M3 only),
//                         countries?, maxTotalOrders?, items? }   -> starts as DRAFT
//     updatePortal      { portalId, name?, customTitle?, customDescription?, status?, requiresApproval? (M3 only),
//                         countries?, maxTotalOrders?, items? }
//                       status: DRAFT -> ACTIVE | CLOSED, ACTIVE <-> PAUSED, any -> CLOSED
//     deletePortal      { portalId }                                -> CLOSED
//     issuePreview      { portalId }                                -> { previewLink, expiresAt }  a new preview link (7 days; DRAFT, ACTIVE or PAUSED)
//     sendPreview       { portalId }                                -> one preview e-mail to the signed-in member's own address (5 per hour per campaign)
//     previewInviteEmail { portalId?, name, customTitle?, inviteNote?, signoff?, endsAt? } -> { subject, html, text, toName }  the invite e-mail as the form values would send it; nothing is saved or sent (30 per member per hour)
//     rotateOpenToken   { portalId }                                -> new secret open link (M4)
//     setItems          { portalId, items:[{productId,maxQty}] }
//     importInvites     { portalId, invites:[{name,email,line?}], dedupe?, dryRun?, confirmed? }   dryRun checks only (up to 1000 per call, 2000 per campaign)
//     listInvites       { portalId, offset?, limit?, q?, filter? }   one page of recipients + total (filter: notsent | notordered | needs | ordered)
//     getInviteTokens   { portalId }
//     sendInvites       { portalId, ids? }   (call again while remaining > 0)
//     resendInvite      { portalId, inviteId }                 one person, at least 5 minutes after the last mail
//     remindInvites     { portalId }                           people last mailed 3+ days ago, 2 reminders at most (call again while remaining > 0)
//     revokeInvite      { portalId, inviteId }
//     replaceInviteEmail { portalId, inviteId, email }         before the person redeems; new link
//     closeCampaign     { portalId, alsoRejectPending? (default true) }   call again while remaining > 0
//     markSent          { portalId, ids }
//  GET ?portalId=..&export=csv   the people as a CSV file (no street, phone or postal code)
//  There is deliberately no client action that cancels or reopens an order after it was submitted: only Cyndi can cancel.
//     approveOrder      { orderNo, note? }
//     rejectOrder       { orderNo, note? }
//     reviewBulk        { orderNos (10 at most), decision: APPROVE|REJECT, reason? (preset code, needed for REJECT) } -> per-row results
//     listRequests      { portalId, status?, olderThanDays?, q?, offset?, limit? }   Public link requests, one page
//     pendingApprovals
//  GET ?portalId=..&export=csv&kind=requests   the requests of a Public link as a CSV file (no street, phone or postal code)
//  GET ?portalId=..   also returns counters (Public link progress)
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
import { mailBaseUrl, previewInviteEmail, sendPortalInvites, sendPreviewMail } from '../../_lib/redemption-mail.js';
import { sameOriginOk, turnstileConfigured } from '../../_lib/public-guard.js';
import {
  expireDueReservations, createPortal, listPortals, getPortal, updatePortal, setPortalItems,
  importInvites, listInvitesPage, getInviteTokens, markInvitesSent, revokeInvite, replaceInviteEmail, closeCampaign,
  exportInvitesCsv, exportOrderedItemsCsv, exportShippedItemsCsv, shippedItemLines, orderedItemsSummary, peopleSummary, campaignStockCheck, exportRequestsCsv, campaignCounters, listRequestsPage, reviewOrdersBulk,
  listPendingApprovals, reviewRedemptionOrder, shippingCountries, rotateOpenToken, issuePreviewLink, ensureRedemptionSchema, parseInviteEmailFields,
} from '../../_lib/redemption.js';
import { withDbTiming } from '../../_lib/db-timing.js';
// What the Portal needs about the signed-in member: the account row plus the company (clientId) from the membership.
const memberOf = (ctx) => ({ ...ctx.customer, clientId: ctx.clientId });
// The client's own showcase (client_id scope, pool applied). The price field exists only with price.view.
async function catalog(db, ctx) {
  try {
    const { categories, products } = await loadClientCatalog(db, ctx, 'id, category_id, sku, name, image, pricing_json, colors_json, sizes_json');
    const names = new Map(categories.map((x) => [x.id, x.name]));
    return products.map((x) => {
      let price = 0;
      try { const a = JSON.parse(x.pricing_json || '[]'); if (a.length) price = Number(a[0].price) || 0; } catch {}
      // Colours (name and hex) and sizes of the product: only labels for the campaign form's product cards.
      const list = (v) => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
      const colors = list(x.colors_json).filter((c) => c && typeof c === 'object').map((c) => ({ id: String(c.id ?? ''), name: String(c.name ?? ''), hex: String(c.hex ?? '') }));
      const sizes = list(x.sizes_json).filter((c) => typeof c === 'string');
      return { id: String(x.id), sku: x.sku || String(x.id), name: x.name, image: x.image || '', category: names.get(x.category_id) || '', colors, sizes,
        ...priceOnly(ctx.caps, { price }) };
    });
  } catch (e) {
    console.error('portal portals catalog:', e?.message);
    return [];
  }
}
// Actions that approve or reject recipients' orders need redemption.approve; every other action manage.
const APPROVE_ACTIONS = new Set(['approveOrder', 'rejectOrder', 'pendingApprovals', 'reviewBulk', 'listRequests']);
const MANAGE_ACTIONS = new Set(['createPortal', 'updatePortal', 'deletePortal', 'issuePreview', 'sendPreview', 'previewInviteEmail', 'rotateOpenToken', 'setItems',
  'importInvites', 'listInvites', 'getInviteTokens', 'markSent', 'sendInvites', 'resendInvite', 'remindInvites', 'revokeInvite',
  'replaceInviteEmail', 'closeCampaign']);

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
    // Release overdue requests of this company once, before the list, counters and stock are read side by side.
    await expireDueReservations(env.DB, env, { clientId: Number(ctx0.clientId) }, ctx);
    if (portalId && url.searchParams.get('export') === 'items') {
      let csv;
      try { csv = await exportOrderedItemsCsv(env.DB, s.customer, portalId); } catch (e) {
        if (e?.status === 404) return json({ error: 'Portal not found' }, 404, s.cors);
        throw e;
      }
      return new Response(csv, { status: 200, headers: {
        ...CLIENT_NO_STORE, 'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="ordered-items-${portalId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)}.csv"`,
        'X-Content-Type-Options': 'nosniff',
      } });
    }
    if (portalId && url.searchParams.get('export') === 'shipped') {
      let csv;
      try { csv = await exportShippedItemsCsv(env.DB, s.customer, portalId); } catch (e) {
        if (e?.status === 404) return json({ error: 'Portal not found' }, 404, s.cors);
        throw e;
      }
      return new Response(csv, { status: 200, headers: {
        ...CLIENT_NO_STORE, 'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="shipped-items-${portalId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)}.csv"`,
        'X-Content-Type-Options': 'nosniff',
      } });
    }
    if (portalId && url.searchParams.get('shipped') === '1') {
      try { return json({ lines: await shippedItemLines(env.DB, s.customer, portalId) }, 200, s.cors); } catch (e) {
        if (e?.status === 404) return json({ error: 'Portal not found' }, 404, s.cors);
        throw e;
      }
    }
    if (portalId && url.searchParams.get('export') === 'csv') {
      let csv;
      const requests = url.searchParams.get('kind') === 'requests';
      try { csv = requests ? await exportRequestsCsv(env.DB, s.customer, portalId) : await exportInvitesCsv(env.DB, s.customer, portalId); } catch (e) {
        if (e?.status === 404) return json({ error: 'Portal not found' }, 404, s.cors);
        throw e;
      }
      return new Response(csv, { status: 200, headers: {
        ...CLIENT_NO_STORE, 'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${requests ? 'public-link-requests' : 'personal-links'}-${portalId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)}.csv"`,
        'X-Content-Type-Options': 'nosniff',
      } });
    }
    const [portals, products, page, pending, one, summary, stockCheck, counters, orderedItems] = await Promise.all([
      listPortals(env.DB, s.customer, ctx),
      catalog(env.DB, ctx0),
      portalId ? listInvitesPage(env.DB, s.customer, portalId, {
        offset: url.searchParams.get('offset'), limit: url.searchParams.get('limit'), q: url.searchParams.get('q') || '', filter: url.searchParams.get('filter') || '',
      }).catch(() => null) : Promise.resolve(null),
      // The approval queue is part of redemption.approve; a member without it gets an empty list, not the orders.
      ctx0.caps.has('redemption.approve') ? listPendingApprovals(env.DB, String(s.customer.id), ctx) : Promise.resolve([]),
      portalId ? getPortal(env.DB, s.customer, portalId, ctx).catch(() => null) : Promise.resolve(null),
      portalId ? peopleSummary(env.DB, s.customer, portalId).catch(() => null) : Promise.resolve(null),
      // The stock check shows the client's own stock: only for members who may see the inventory.
      portalId && ctx0.caps.has('inventory.view') ? campaignStockCheck(env.DB, s.customer, portalId).catch(() => null) : Promise.resolve(null),
      // Public link progress (counts only; no personal data).
      portalId ? campaignCounters(env.DB, s.customer, portalId).catch(() => null) : Promise.resolve(null),
      // Ordered items per product, colour and size (counts only, no personal data).
      portalId ? orderedItemsSummary(env.DB, s.customer, portalId).catch(() => null) : Promise.resolve(null),
    ]);
    return json({
      portals, products, invites: page ? page.invites : null, invitesTotal: page ? page.total : 0, summary, stockCheck, counters, orderedItems, portal: one, pending,
      canApprove: ctx0.caps.has('redemption.approve'),
      countries: shippingCountries(),
      captchaConfigured: turnstileConfigured(env),
      mailConfigured: mailConfigured(env),
      // The signed-in member's own address: where "Send me a preview" goes (shown in the hint; never taken from a request).
      memberEmail: String(s.customer.email || ''),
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
      case 'issuePreview':
        result = await issuePreviewLink(env.DB, s.customer, body.portalId);
        break;
      case 'sendPreview':
        result = await sendPreviewMail(env.DB, env, s.customer, body.portalId, { requestUrl: request.url });
        break;
      case 'previewInviteEmail':
        await ensureRedemptionSchema(env.DB);
        result = await previewInviteEmail(env.DB, env, s.customer, body.portalId, parseInviteEmailFields(body));
        break;
      case 'rotateOpenToken':
        result = await rotateOpenToken(env.DB, s.customer, body.portalId, actor);
        break;
      case 'setItems':
        result = await setPortalItems(env.DB, s.customer, body.portalId, body.items || [], actor);
        break;
      case 'importInvites':
        result = await importInvites(env.DB, s.customer, body.portalId, body.invites || [], actor, body.dedupe !== false,
          { dryRun: body.dryRun === true, confirmed: body.confirmed === true });
        break;
      case 'listInvites':
        result = await listInvitesPage(env.DB, s.customer, body.portalId, { offset: body.offset, limit: body.limit, q: body.q, filter: body.filter });
        result.summary = await peopleSummary(env.DB, s.customer, body.portalId);
        break;
      case 'resendInvite':
        result = await sendPortalInvites(env.DB, env, s.customer, body.portalId, {
          ids: body.inviteId ? [String(body.inviteId)] : null, requestUrl: request.url, mode: 'resend',
        });
        break;
      case 'remindInvites':
        result = await sendPortalInvites(env.DB, env, s.customer, body.portalId, { requestUrl: request.url, mode: 'remind' });
        break;
      case 'revokeInvite':
        result = await revokeInvite(env.DB, s.customer, body.portalId, body.inviteId);
        break;
      case 'replaceInviteEmail':
        result = await replaceInviteEmail(env.DB, s.customer, body.portalId, body.inviteId, body.email);
        break;
      case 'closeCampaign': {
        const alsoReject = body.alsoRejectPending !== false;
        // Rejecting waiting requests is an approval decision: it needs redemption.approve as well.
        if (alsoReject && !ctx0.caps.has('redemption.approve')) {
          return json({ error: 'You do not have permission to do this', code: 'NO_CAPABILITY' }, 403, s.cors);
        }
        result = await closeCampaign(env.DB, s.customer, body.portalId, { alsoRejectPending: alsoReject }, actor, env, ctx);
        break;
      }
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
      case 'reviewBulk':
        result = await reviewOrdersBulk(env.DB, body.orderNos, body.decision, body.reason, actor, { role: 'client', customerId, ...ctx });
        break;
      case 'listRequests':
        result = await listRequestsPage(env.DB, s.customer, body.portalId, {
          status: body.status, olderThanDays: body.olderThanDays, q: body.q, offset: body.offset, limit: body.limit,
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
      field: app && e.code === 'TOO_LONG' ? e.field : undefined,
    }, status, s.cors);
  }
  });
}
