import { corsHeaders, json } from '../../_lib/auth.js';
import { clientContextOrNull } from '../../_lib/client-auth.js';
import { hasPrice } from '../../_lib/client-scope.js';
import { NOT_CONFIGURED_ERROR, readCustomerSession } from '../../_lib/customer-auth.js';
import { SHOWCASE_ORDERS_WHERE, isShowcaseOrderNo } from '../../_lib/orders.js';
import { ensureTenancyColumns } from '../../_lib/tenancy-schema.js';
function orderType(orderNo) {
  if (String(orderNo || '').startsWith('SW-')) return 'SW';
  return isShowcaseOrderNo(orderNo) ? 'SC' : null;
}
// 单一币种时返回该币种（SC 单的 currency 是 '$' / '¥' 之类符号），否则 null
function itemsCurrency(raw) {
  let items = [];
  try { items = JSON.parse(raw || '[]'); } catch {}
  if (!Array.isArray(items)) return null;
  const set = new Set(items.map((i) => (i && i.currency) || null));
  return set.size === 1 ? [...set][0] : null;
}
// GET /api/orders/mine —— 当前登录客户的订单。
//  - 商城 SW- 单：下单本人（customer_id），任何已登录账号，行为不变。
//  - Showcase SHOWCASE-/旧 SC- 单：只对公司成员返回，且只在成员自己的 client_id 内：
//    有 order.view 的角色看本客户全部，其余有 order.place 的角色只看自己下的；没有这两个能力就没有 SC 单。
//    金额（total、currency）只对有 price.view 的角色返回。
export async function onRequestGet({ request, env }) {
  const cors = { ...corsHeaders(request), 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
  if (!env.DB) return json({ error: 'Database binding is not configured' }, 503, cors);
  const session = await readCustomerSession(request, env);
  if (!session.configured) return json({ error: NOT_CONFIGURED_ERROR }, 503, cors);
  if (!session.customer) return json({ error: 'Please sign in to view your orders' }, 401, cors);
  const ctx = await clientContextOrNull(request, env);
  // SQL is assembled from fixed fragments only; every value is a bound parameter.
  let where = "(customer_id = ?1 AND order_no LIKE 'SW-%')";
  const binds = [session.customer.id];
  if (ctx && ctx.caps.has('order.view')) {
    where += ` OR (client_id = ?2 AND ${SHOWCASE_ORDERS_WHERE})`;
    binds.push(ctx.clientId);
  } else if (ctx && ctx.caps.has('order.place')) {
    where += ` OR (customer_id = ?1 AND client_id = ?2 AND ${SHOWCASE_ORDERS_WHERE})`;
    binds.push(ctx.clientId);
  }
  await ensureTenancyColumns(env.DB);
  const rows = await env.DB.prepare(
    `SELECT order_no, item_count, total, status, created_at, items_json
     FROM orders
     WHERE ${where}
     ORDER BY created_at DESC
     LIMIT 100`
  ).bind(...binds).all();
  const list = rows.results || [];
  // Shipment counts only for the orders this caller may see (fail-soft: no count on error).
  const counts = new Map();
  try {
    const res = await env.DB.prepare(
      `SELECT order_no, COUNT(*) AS n FROM shipments WHERE order_no IN (SELECT value FROM json_each(?1)) GROUP BY order_no`
    ).bind(JSON.stringify(list.map((r) => r.order_no))).all();
    for (const r of res?.results || []) counts.set(r.order_no, Number(r.n) || 0);
  } catch (e) {
    console.error('orders mine: shipment counts', String(e?.message || e).slice(0, 120));
  }
  const orders = list.map((r) => {
    const type = orderType(r.order_no);
    // Amounts follow price.view for every company member (the design team never gets one, not even for a shop order of its own);
    // a signed-in customer who is not a member keeps the amounts of their own retail shop orders.
    const showAmount = ctx ? hasPrice(ctx.caps) : type !== 'SC';
    return {
      orderNo: r.order_no,
      type,
      itemCount: r.item_count,
      ...(showAmount ? { total: r.total, currency: itemsCurrency(r.items_json) } : {}),
      status: r.status,
      createdAt: r.created_at,
      shipmentCount: counts.get(r.order_no) || 0,
    };
  });
  return json({ orders }, 200, cors);
}
export async function onRequestOptions({ request }) {
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(request),
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}
