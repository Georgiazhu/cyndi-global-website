// /api/client/product-requests
//  GET  -> { projects:[{projectNo,title,phase}], requests:[{id,projectNo,productId,createdAt}] }  the company's open projects (any phase before
//          ORDER_CONFIRMED, not CANCELLED) and the pending "Ask Cyndi to add to a project" requests. Capability selection.edit.
//  POST { projectNo, productId, note? }  -> { ok, request }  asks Cyndi to add a Catalog product to a project's Showcase list. Capability
//          selection.edit; the company comes from the membership row; a hidden product, another company's project or product, a closed project,
//          a product already on the list and a second pending request for the same project and product are refused. No e-mail (D31).
// Same origin, JSON only, rate limited per member. Never cached.
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { createProductRequest, listRequestable } from '../../_lib/product-requests.js';
import { BODY_BYTES, SEL_RATE, readJsonBody, selectionErrorResponse, selectionThrottle } from '../../_lib/selection-http.js';
import { withDbTiming } from '../../_lib/db-timing.js';
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'selection.edit');
  } catch (e) {
    return authErrorResponse(e);
  }
  try {
    return json(await listRequestable(env.DB, { clientId: ctx.clientId }), 200, CLIENT_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e);
  }
  });
}
export async function onRequestPost(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'selection.edit');
  } catch (e) {
    return authErrorResponse(e);
  }
  const limited = await selectionThrottle(env, request, 'selection-client-write', SEL_RATE.clientWrite, ctx.customer.id);
  if (limited) return limited;
  const parsed = await readJsonBody(request, BODY_BYTES.small);
  if (parsed.response) return parsed.response;
  const { projectNo, productId, note, ...rest } = parsed.body;
  if (Object.keys(rest).length) return json({ error: 'Unknown field', code: 'INVALID_INPUT', field: Object.keys(rest)[0].slice(0, 40) }, 400, CLIENT_NO_STORE);
  try {
    const out = await createProductRequest(env.DB, {
      clientId: ctx.clientId, customerId: ctx.customer.id, requester: ctx.customer.displayName || ctx.customer.username || ctx.customer.email, projectNo, productId, note,
    });
    return json({ ok: true, request: out.request }, 200, CLIENT_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e);
  }
  });
}
