// /api/admin/receipts: stock receipts of purchase orders (ORD-). Cyndi admin only (decision 2): there is no client route and no warehouse role.
//   GET  ?orderNo=ORD-..        the Receive form data of one order (lines, arrived, remaining, past receipts)
//   GET  ?view=waiting[&clientId=]   orders still to receive, delivered first
//   GET  ?view=history[&clientId=][&q=]   the newest receipts
//   POST { orderNo, requestKey, receivedOn?, note?, closeShort?, shipmentId?, lines: [{ productId, colorId, size, good, damaged, overOk? }] }
//        201 { receipt, order }; 200 with replayed: true when the same requestKey was already saved. One D1 batch, nothing is half written.
// Admin cookie only, same origin, JSON only, rate limited per Cyndi user, no-store. Errors carry a stable code (functions/_lib/stock-receipts.js).
import { json } from '../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { withDbTiming } from '../../_lib/db-timing.js';
import { ReceiptError, getReceiveForm, receiptHistory, receiveStock, waitingReceipts, RECEIPT_ORDER_NO_RE } from '../../_lib/stock-receipts.js';
import {
  ADMIN_NO_STORE, BODY_BYTES, SEL_RATE, notFoundResponse, parseIdParam, readJsonBody, selectionThrottle,
} from '../../_lib/selection-http.js';

const MAX_BODY = BODY_BYTES.ops;
function errorResponse(e) {
  if (e instanceof ReceiptError) {
    const body = { error: e.message, code: e.code };
    const d = e.details || {};
    if (Array.isArray(d.lines)) body.lines = d.lines.slice(0, 100);
    if (Array.isArray(d.productIds)) body.productIds = d.productIds.slice(0, 20).map((v) => String(v).slice(0, 100));
    return json(body, e.status, ADMIN_NO_STORE);
  }
  console.error('admin receipts:', String(e?.message || e).slice(0, 160));
  return json({ error: 'Service error', code: 'SERVER_ERROR' }, 500, ADMIN_NO_STORE);
}
async function enter(request, env) {
  try {
    return { admin: await requireCyndiAdmin(request, env) };
  } catch (e) {
    return { response: authErrorResponse(e, ADMIN_NO_STORE) };
  }
}
export async function onRequestGet(ctx) {
  return withDbTiming(ctx, async ({ request, env }) => {
    const gate = await enter(request, env);
    if (gate.response) return gate.response;
    const params = new URL(request.url).searchParams;
    try {
      const orderNo = (params.get('orderNo') || '').trim();
      if (orderNo) {
        if (!RECEIPT_ORDER_NO_RE.test(orderNo)) return json({ error: 'Invalid order number', code: 'BAD_ORDER_NO' }, 400, ADMIN_NO_STORE);
        const out = await getReceiveForm(env.DB, orderNo);
        return out ? json(out, 200, ADMIN_NO_STORE) : notFoundResponse(ADMIN_NO_STORE);
      }
      const client = parseIdParam(params.get('clientId'));
      if (client.invalid) return json({ error: 'Invalid client', code: 'BAD_CLIENT' }, 400, ADMIN_NO_STORE);
      const view = params.get('view');
      if (view === 'waiting') return json(await waitingReceipts(env.DB, { clientId: client.value }), 200, ADMIN_NO_STORE);
      if (view === 'history') return json(await receiptHistory(env.DB, { clientId: client.value, q: params.get('q') || '' }), 200, ADMIN_NO_STORE);
      return json({ error: 'Give orderNo or view=waiting|history', code: 'BAD_QUERY' }, 400, ADMIN_NO_STORE);
    } catch (e) {
      return errorResponse(e);
    }
  });
}
export async function onRequestPost(ctx) {
  return withDbTiming(ctx, async ({ request, env }) => {
    const gate = await enter(request, env);
    if (gate.response) return gate.response;
    const limited = await selectionThrottle(env, request, 'receipts-admin-write', SEL_RATE.adminWrite, gate.admin.username, ADMIN_NO_STORE);
    if (limited) return limited;
    const parsed = await readJsonBody(request, MAX_BODY, ADMIN_NO_STORE);
    if (parsed.response) return parsed.response;
    try {
      const out = await receiveStock(env.DB, { username: gate.admin.username, body: parsed.body });
      const { status, replayed, ...rest } = out;
      return json({ ...rest, ...(replayed ? { replayed: true } : {}) }, status, ADMIN_NO_STORE);
    } catch (e) {
      return errorResponse(e);
    }
  });
}
