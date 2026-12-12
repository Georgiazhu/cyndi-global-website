// /api/admin/shipping-orders: Cyndi's side of the shipping orders that clients create in the Portal.
//  GET ?status=open|shipped|delivered|cancelled|all &type=shipping|personal|open|all &client=<id> &q=<order no or contact name>  -> { orders, counts, openCount, openByType }
//      type: Shipping order, Personal link, Open link or all (omitted = shipping orders only). Test orders and requests still waiting
//      for the client's approval are never listed. openCount is the number of open orders of every type (the page header).
//  GET ?orderNo=RDM-00012                                                            -> { order } (full address, lines, shipment; any of the three kinds)
//  GET ?orderNos=RDM-00012,RDM-00013 (at most 25)                                    -> { orders } (the print page)
//  POST { action: 'updateDestination', orderNo, expectedStatus: 'processing', fields }
// Shipping, marking delivered and cancelling use the existing routes (/api/admin/orders/<no>/ship and /api/admin/orders).
// Admin session required, same-origin for POST, no-store. Audit rows carry field names only.
import { json } from '../../_lib/auth.js';
import { AuthError, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { readCappedJson, sameOriginOk } from '../../_lib/public-guard.js';
import { ShippingError, adminGetShippingOrder, adminListShippingOrders, adminUpdateDestination } from '../../_lib/shipping-orders.js';
import { shippingCountries } from '../../_lib/redemption.js';

const NO_STORE = { 'Cache-Control': 'no-store', Vary: 'Cookie' };
const reply = (data, status = 200) => json(data, status, NO_STORE);
const MAX_BODY_BYTES = 32 * 1024;
const MAX_PRINT = 25;

async function admin(request, env) {
  if (!env.DB) return { response: reply({ error: 'Database binding is not configured' }, 503) };
  try {
    return { admin: await requireCyndiAdmin(request, env) };
  } catch (e) {
    if (e instanceof AuthError) return { response: reply({ error: e.status === 401 ? 'Unauthorized' : 'Forbidden' }, e.status) };
    throw e;
  }
}

function failure(e, action) {
  if (e instanceof ShippingError) return reply({ error: e.message, code: e.code, details: e.details }, e.status);
  console.error('admin shipping-orders', action, String(e?.message || e).slice(0, 160));
  return reply({ error: 'Could not complete the request' }, 500);
}

export async function onRequestGet({ request, env }) {
  const a = await admin(request, env);
  if (a.response) return a.response;
  try {
    const q = new URL(request.url).searchParams;
    if (q.get('orderNos')) {
      const list = q.get('orderNos').split(',').map((s) => s.trim()).filter(Boolean).slice(0, MAX_PRINT);
      const orders = (await Promise.all(list.map((no) => adminGetShippingOrder(env.DB, no)))).filter(Boolean);
      return reply({ orders, countries: shippingCountries() });
    }
    if (q.get('orderNo')) {
      const order = await adminGetShippingOrder(env.DB, q.get('orderNo'));
      return order ? reply({ order, countries: shippingCountries() }) : reply({ error: 'Shipping order not found', code: 'NOT_FOUND' }, 404);
    }
    return reply({ ...(await adminListShippingOrders(env.DB, { status: q.get('status') || 'open', type: q.get('type') || undefined, client: q.get('client'), q: q.get('q') })), countries: shippingCountries() });
  } catch (e) {
    return failure(e, 'GET');
  }
}

export async function onRequestPost({ request, env }) {
  const a = await admin(request, env);
  if (a.response) return a.response;
  if (!sameOriginOk(request)) return reply({ error: 'Cross-origin requests are not allowed' }, 403);
  const parsed = await readCappedJson(request, MAX_BODY_BYTES);
  if (parsed.error) return reply({ error: parsed.error }, parsed.status);
  const body = parsed.body;
  try {
    if (body.action === 'updateDestination') {
      if (body.expectedStatus !== 'processing') return reply({ error: 'expectedStatus must be "processing"' }, 400);
      return reply(await adminUpdateDestination(env.DB, a.admin, body.orderNo, body.fields));
    }
    return reply({ error: 'Unknown action' }, 400);
  } catch (e) {
    return failure(e, String(body.action || ''));
  }
}
