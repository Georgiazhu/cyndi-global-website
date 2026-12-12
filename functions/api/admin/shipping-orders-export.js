// /api/admin/shipping-orders-export: CSV download for Cyndi's Shipping orders page. Admin session only.
//  GET ?orderNos=RDM-00012,RDM-00013 (at most 200)                    -> those orders
//  GET ?status= &type= &client= &q=  (the same filters as the list)   -> every matching order, newest first, at most 1000 (header X-Export-Truncated: 1 when cut)
// One row per item line, no prices, test orders never. Content-Type text/csv, attachment shipping-orders-YYYY-MM-DD.csv, no-store.
// At most 20 exports per minute per admin (a click is one request; the limit only stops a runaway script). If the counter table is
// missing the export still works. The audit row carries counts only: never a name, phone or address.
import { json } from '../../_lib/auth.js';
import { auditWrite } from '../../_lib/audit.js';
import { AuthError, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { throttleHit } from '../../_lib/public-guard.js';
import { shpCsvBuild, shpCsvSelect } from '../../_lib/shipping-orders-csv.js';
import { ShippingError } from '../../_lib/shipping-orders.js';
const NO_STORE = { 'Cache-Control': 'no-store', Vary: 'Cookie' };
const reply = (data, status = 200, extra = {}) => json(data, status, { ...NO_STORE, ...extra });
const PER_MINUTE = 20;
export async function onRequestGet({ request, env }) {
  if (!env.DB) return reply({ error: 'Database binding is not configured' }, 503);
  let admin;
  try {
    admin = await requireCyndiAdmin(request, env);
  } catch (e) {
    if (e instanceof AuthError) return reply({ error: e.status === 401 ? 'Unauthorized' : 'Forbidden' }, e.status);
    throw e;
  }
  try {
    try {
      const hit = await throttleHit(env.DB, `ship-csv:${admin.username}`, { limit: PER_MINUTE, windowSec: 60 });
      if (hit.limited) return reply({ error: 'Too many exports. Please wait a minute.', code: 'RATE_LIMITED' }, 429, { 'Retry-After': String(hit.retryAfter) });
    } catch { /* counter table missing: not worth blocking an admin */ }
    const picked = await shpCsvSelect(env.DB, new URL(request.url).searchParams);
    if (picked.error) return reply({ error: picked.error.message, code: picked.error.code }, picked.error.status);
    const { csv, rows } = shpCsvBuild(picked.orders);
    await auditWrite(env.DB, {
      actorKind: 'cyndi_admin', actorId: admin.username, entity: 'shipping_export', entityId: 'csv', action: 'shipping.export',
      after: { orders: picked.orders.length, rows, mode: picked.mode, truncated: picked.truncated },
    });
    const day = new Date().toISOString().slice(0, 10);
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="shipping-orders-${day}.csv"`,
        'Cache-Control': 'no-store',
        Vary: 'Cookie',
        'X-Content-Type-Options': 'nosniff',
        'X-Export-Orders': String(picked.orders.length),
        'X-Export-Rows': String(rows),
        'X-Export-Truncated': picked.truncated ? '1' : '0',
      },
    });
  } catch (e) {
    if (e instanceof ShippingError) return reply({ error: e.message, code: e.code }, e.status);
    console.error('admin shipping-orders-export', String(e?.message || e).slice(0, 160));
    return reply({ error: 'Could not complete the request' }, 500);
  }
}
