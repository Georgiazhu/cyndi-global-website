import { getAdminSecret, json, readSession } from '../../_lib/auth.js';
import { ORDER_STATUSES, allowedNext, statusLabel, transitionError } from '../../_lib/order-status.js';
import {
  REDEMPTION_ORDER_NO_RE, SHOWCASE_ORDERS_WHERE, SHOWCASE_ORDER_NO_RE, isProjectOrderNo, isRedemptionOrderNo, isShowcaseOrderNo,
} from '../../_lib/orders.js';
import { orderHasReceipts } from '../../_lib/stock-receipts.js';
import { withDbTiming } from '../../_lib/db-timing.js';
import { logActivity } from '../../_lib/project-activity.js';
import { invClassifyError, invStockEffect, invTransitionStatements } from '../../_lib/inventory.js';
import { auditClientIdForCustomer, auditStatement } from '../../_lib/audit.js';
import { rdxBind } from '../../_lib/batch-guard.js';
import { ensureRedemptionSchema } from '../../_lib/redemption.js';
import { ensureOrderPricingSchema } from '../../_lib/order-pricing-schema.js';
import {
  CHANNELS, allowedNextStatuses, ensureOrderChannelSchema, isPersonalChannel, isShippingChannel,
  normalizeChannel, channelLabel,
} from '../../_lib/order-channels.js';

/**
 * /api/admin/orders — admin view of every order in the `orders` table
 * (shop SW- orders from /api/orders and showcase SHOWCASE- / legacy SC- orders from
 * /api/showcase/orders).
 *
 *  GET  /api/admin/orders?type=&status=&q=&page=&pageSize=  -> paged list
 *  GET  /api/admin/orders?orderNo=SW-...                     -> one order with items + allowedNext
 *  POST /api/admin/orders {orderNo, status, expectedStatus}   -> change status
 *  POST /api/admin/orders {op:'migrateShowcaseOrderNumbers'}  -> rename legacy SC- numbers
 *  POST /api/admin/orders {op:'deleteCancelledOrders', orderNos:[...]} -> delete cancelled only
 *
 * Security: admin session required on every method; same-origin only (no CORS);
 * responses are no-store; parameterized queries only.
 */

const NO_STORE = { 'Cache-Control': 'no-store', Vary: 'Cookie' };
const SW_ORDER_NO_RE = /^SW-\d{8}-[A-Z0-9]{1,12}$/;
const PROJECT_ORDER_NO_RE = /^ORD-\d{2,4}-\d+-\d{2,}$/;
const isValidOrderNo = (no) => SW_ORDER_NO_RE.test(no) || SHOWCASE_ORDER_NO_RE.test(no)
  || REDEMPTION_ORDER_NO_RE.test(no) || PROJECT_ORDER_NO_RE.test(no);
const MAX_BODY_BYTES = 4 * 1024;
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_Q = 100;

const reply = (data, status = 200) => json(data, status, NO_STORE);

// Returns { username } for a valid admin session, else null.
async function requireAdmin(request, env) {
  return readSession(request, await getAdminSecret(env));
}

const parseItems = (raw) => {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

function orderType(orderNo, row = null) {
  const s = String(orderNo || '');
  if (s.startsWith('SW-')) return 'SW';
  if (isShowcaseOrderNo(s)) return 'SC';
  if (s.startsWith('RDM-')) return row && String(row.order_channel || '') === 'M5' ? 'Shipping order' : 'M3/M4';
  if (s.startsWith('ORD-')) return 'M1/M2';
  return null;
}

function channelOfRow(row) {
  return normalizeChannel(row?.order_channel, row?.source_type === 'REWARDS_STORE' ? 'M2' : 'M1');
}

function channelFields(row) {
  const channel = channelOfRow(row);
  const meta = CHANNELS[channel];
  const approvalStatus = row?.approval_status || meta.approval;
  const status = row?.status || '';
  const next = allowedNextStatuses({ orderChannel: channel, approvalStatus, status });
  const allowed = next === null
    ? allowedNext(status).map((s) => ({ value: s, label: statusLabel(s) }))
    : next.map((s) => ({ value: s, label: statusLabel(s) }));
  return {
    channel,
    channelLabel: channelLabel(channel),
    sourceType: row?.source_type || meta.sourceType,
    origin: row?.origin_type || meta.origin,
    approvalStatus,
    fulfilmentStatus: row?.fulfilment_status || 'READY_FOR_DISPATCH',
    isTest: Number(row?.is_test) === 1,
    reviewedBy: row?.reviewed_by || '',
    reviewedAt: row?.reviewed_at || '',
    reviewNote: row?.review_note || '',
    shipping: row?.shipping_name ? {
      name: row.shipping_name, email: row.shipping_email || '', phone: row.shipping_phone || '',
      countryCode: row.shipping_country_code || '', state: row.shipping_state || '',
      city: row.shipping_city || '', postalCode: row.shipping_postal_code || '',
      address1: row.shipping_address_line1 || '', address2: row.shipping_address_line2 || '',
    } : null,
    allowedNext: allowed,
  };
}

function itemsCurrency(items) {
  const set = new Set(items.map((i) => (i && i.currency) || null));
  if (set.size !== 1) return null;
  const [only] = [...set];
  return only || null;
}

// Showcase orders store who placed them as a "[showcase:<username>]" notes prefix.
function splitNotes(notes) {
  const m = /^\[showcase:([^\]]*)\]\s?/.exec(notes || '');
  if (!m) return { placedBy: null, notes: notes || '' };
  return { placedBy: m[1] || null, notes: (notes || '').slice(m[0].length) };
}

function rowToDetail(row) {
  const items = parseItems(row.items_json);
  const { placedBy, notes } = splitNotes(row.notes);
  return {
    orderNo: row.order_no,
    type: orderType(row.order_no, row),
    status: row.status,
    statusLabel: statusLabel(row.status),
    ...channelFields(row),
    createdAt: row.created_at,
    statusUpdatedAt: row.status_updated_at,
    customerId: row.customer_id ?? null,
    account: row.customer_id != null && row.account_email
      ? {
          id: row.customer_id,
          email: row.account_email,
          username: row.account_username || null,
          displayName: row.account_display_name || null,
          status: row.account_status || null,
          clientCode: row.client_code || null,
          clientName: row.client_name || null,
        }
      : null,
    placedBy,
    contact: {
      name: row.customer_name,
      email: row.customer_email,
      phone: row.customer_phone,
      company: row.company,
    },
    notes,
    rawNotes: row.notes,
    items,
    lineCount: items.length,
    itemCount: row.item_count,
    total: row.total,
    currency: itemsCurrency(items),
    // project orders of the new flow: the client accepts Cyndi's final price; 'fixed' = an older order or another flow
    priceState: row.price_state || 'fixed',
  };
}

// LEFT JOIN customers/clients so the detail shows which account (and client) placed the order.
// Requires migration 0011 (clients table, customers.username/client_id).
const DETAIL_SQL = `SELECT o.order_no, o.customer_name, o.customer_email, o.customer_phone, o.company, o.notes,
                           o.items_json, o.item_count, o.total, o.status, o.created_at, o.status_updated_at, o.customer_id,
                           o.source_type, o.order_channel, o.origin_type, o.approval_status, o.fulfilment_status,
                           o.reviewed_by, o.reviewed_at, o.review_note, o.is_test, o.pending_expires_at,
                           o.shipping_name, o.shipping_email, o.shipping_phone, o.shipping_country_code,
                           o.shipping_state, o.shipping_city, o.shipping_postal_code,
                           o.shipping_address_line1, o.shipping_address_line2, o.price_state,
                           c.email AS account_email, c.username AS account_username, c.display_name AS account_display_name,
                           c.status AS account_status, cl.code AS client_code, cl.name AS client_name
                    FROM orders o
                    LEFT JOIN customers c ON c.id = o.customer_id
                    LEFT JOIN clients cl ON cl.id = c.client_id
                    WHERE o.order_no = ?1`;

function escapeLike(s) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function toInt(raw, fallback) {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

async function handleGet({ request, env }) {
  if (!env.DB) return reply({ error: 'Database binding is not configured' }, 503);
  if (!await requireAdmin(request, env)) return reply({ error: 'Unauthorized' }, 401);

  await ensureOrderChannelSchema(env.DB);
  await ensureOrderPricingSchema(env.DB);
  const params = new URL(request.url).searchParams;

  // ---- One order ----
  const orderNo = params.get('orderNo');
  if (orderNo !== null) {
    const no = orderNo.trim();
    if (!isValidOrderNo(no)) return reply({ error: 'Invalid order number' }, 400);
    try {
      const row = await env.DB.prepare(DETAIL_SQL).bind(no).first();
      if (!row) return reply({ error: 'Order not found' }, 404);
      const detail = rowToDetail(row);
      // project purchase orders: the project number for the "Open in project" link
      if (isProjectOrderNo(no)) {
        const p = await env.DB.prepare('SELECT project_no FROM orders WHERE order_no = ?1').bind(no).first().catch(() => null);
        if (p?.project_no) detail.projectNo = String(p.project_no);
      }
      return reply({ order: detail });
    } catch (e) {
      console.error('admin orders: detail', e?.message);
      return reply({ error: 'Could not load order' }, 500);
    }
  }

  // ---- List ----
  const type = (params.get('type') || 'all').trim().toUpperCase();
  if (!['all', 'SW', 'SC', 'M1', 'M2', 'M3', 'M4'].includes(type)) {
    return reply({ error: 'type must be all, SW, SC, M1, M2, M3 or M4' }, 400);
  }
  const status = (params.get('status') || '').trim();
  if (status.length > 40) return reply({ error: 'Invalid status filter' }, 400);
  const q = (params.get('q') || '').trim();
  if (q.length > MAX_Q) return reply({ error: `Search is too long (max ${MAX_Q} characters)` }, 400);
  const page = Math.max(1, toInt(params.get('page'), 1));
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, toInt(params.get('pageSize'), DEFAULT_PAGE_SIZE)));

  // Base filter (type + search) — used for statusCounts so the status dropdown shows
  // counts for the current tab/search regardless of the selected status.
  const where = [];
  const binds = [];
  const bind = (v) => { binds.push(v); return `?${binds.length}`; };
  if (type === 'SW') where.push(`order_no LIKE 'SW-%'`);
  else if (type === 'SC') where.push(SHOWCASE_ORDERS_WHERE);
  else if (['M1', 'M2', 'M3', 'M4', 'M5'].includes(type)) where.push(`order_channel = ${bind(type)}`);
  if (q) {
    const p = bind(`%${escapeLike(q)}%`);
    where.push(`(order_no LIKE ${p} ESCAPE '\\' OR customer_name LIKE ${p} ESCAPE '\\'`
      + ` OR customer_email LIKE ${p} ESCAPE '\\' OR company LIKE ${p} ESCAPE '\\')`);
  }
  const baseWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const baseBinds = [...binds];

  if (status) where.push(`status = ${bind(status)}`);
  const listWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';

  try {
    const countsRes = await env.DB.prepare(
      `SELECT status, COUNT(*) AS n FROM orders ${baseWhere} GROUP BY status`
    ).bind(...baseBinds).all();
    const statusCounts = {};
    for (const s of ORDER_STATUSES) statusCounts[s] = 0;
    for (const r of countsRes.results || []) statusCounts[r.status] = Number(r.n) || 0;

    const totalRow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders ${listWhere}`).bind(...binds).first();
    const total = Number(totalRow?.n || 0);

    const limitP = bind(pageSize);
    const offsetP = bind((page - 1) * pageSize);
    const res = await env.DB.prepare(
      `SELECT order_no, customer_name, customer_email, company, items_json, item_count, total,
              status, created_at, status_updated_at, source_type, order_channel, origin_type,
              approval_status, fulfilment_status, is_test
       FROM orders ${listWhere}
       ORDER BY created_at DESC, order_no DESC
       LIMIT ${limitP} OFFSET ${offsetP}`
    ).bind(...binds).all();

    const orders = (res.results || []).map((r) => ({
      orderNo: r.order_no,
      type: orderType(r.order_no, r),
      status: r.status,
      statusLabel: statusLabel(r.status),
      ...channelFields(r),
      createdAt: r.created_at,
      statusUpdatedAt: r.status_updated_at,
      customerName: r.customer_name,
      customerEmail: r.customer_email,
      company: r.company,
      itemCount: r.item_count,
      total: r.total,
      currency: itemsCurrency(parseItems(r.items_json)),
    }));

    return reply({ orders, total, page, pageSize, statusCounts });
  } catch (e) {
    console.error('admin orders: list', e?.message);
    return reply({ error: 'Could not load orders' }, 500);
  }
}

async function readJsonBody(request) {
  const type = request.headers.get('Content-Type') || '';
  if (!type.toLowerCase().startsWith('application/json')) return { error: 'Content-Type must be application/json', status: 415 };
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BODY_BYTES) return { error: 'Request body too large', status: 413 };
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return { error: 'Request body too large', status: 413 };
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Invalid JSON body', status: 400 };
    return { body };
  } catch {
    return { error: 'Invalid JSON body', status: 400 };
  }
}

// One-off maintenance: rename legacy SC-YYYYMMDD-XXXXXX rows to
// SHOWCASE-YYYYMMDD-NNN. Idempotent — a second call finds no SC- rows.
async function adminMigrateOrderNumbers(db, admin) {
  try {
    const legacy = await db.prepare(
      "SELECT order_no, created_at FROM orders WHERE order_no LIKE 'SC-%' ORDER BY created_at ASC"
    ).all();
    const renamed = [];
    for (const row of legacy.results || []) {
      const from = String(row.order_no);
      const day = String(row.created_at || '').slice(0, 10).replace(/-/g, '');
      const ymd = /^\d{8}$/.test(day) ? day : '19700101';
      const prefix = `SHOWCASE-${ymd}-`;
      const existing = await db.prepare(
        'SELECT order_no FROM orders WHERE order_no LIKE ?1'
      ).bind(`${prefix}%`).all();
      let seq = 0;
      for (const r of existing.results || []) {
        const n = Number.parseInt(String(r.order_no).slice(prefix.length), 10);
        if (Number.isFinite(n) && n > seq) seq = n;
      }
      let to = prefix + String(seq + 1).padStart(3, '0');
      while (await db.prepare('SELECT 1 FROM orders WHERE order_no = ?1').bind(to).first()) {
        seq += 1;
        to = prefix + String(seq + 1).padStart(3, '0');
      }
      await db.prepare('UPDATE orders SET order_no = ?1 WHERE order_no = ?2').bind(to, from).run();
      renamed.push({ from, to });
    }
    console.log(`admin orders: ${admin.username} migrated ${renamed.length} legacy order number(s)`);
    return reply({ ok: true, renamed, count: renamed.length });
  } catch (e) {
    console.error('admin orders: migrate', e?.message);
    return reply({ error: 'Could not migrate order numbers' }, 500);
  }
}

// Delete cancelled orders only. Every other status is refused so a live order
// can never be removed by accident. Requires an admin session (checked by caller).
// Shipment rows go with the order through ON DELETE CASCADE (migration 0012); their R2 photo
// objects do not, so the keys are read first and deleted best-effort after the row is gone.
async function adminDeleteCancelledOrders(db, media, orderNos, admin) {
  const list = Array.isArray(orderNos) ? orderNos.map((v) => String(v).trim()) : [];
  if (!list.length || list.length > 50) {
    return reply({ error: 'orderNos must be a non-empty array (max 50)' }, 400);
  }
  const deleted = [];
  const skipped = [];
  try {
    for (const no of list) {
      if (!/^[A-Za-z0-9-]{6,64}$/.test(no)) {
        skipped.push({ orderNo: no, reason: 'invalid number' });
        continue;
      }
      const row = await db.prepare('SELECT status FROM orders WHERE order_no = ?1').bind(no).first();
      if (!row) {
        skipped.push({ orderNo: no, reason: 'not found' });
        continue;
      }
      if (String(row.status).toLowerCase() !== 'cancelled') {
        skipped.push({ orderNo: no, reason: 'not cancelled' });
        continue;
      }
      let photos = [];
      try {
        const keys = await db.prepare(
          `SELECT p.id, p.r2_key FROM shipment_photos p JOIN shipments s ON s.id = p.shipment_id
           WHERE s.order_no = ?1`
        ).bind(no).all();
        photos = keys.results || [];
      } catch (e) {
        console.warn('admin orders: shipment photo lookup failed', no, e?.message);
        photos = [];
      }
      // The claim goes with the order (same batch, guarded), so its order number can never clash later.
      const results = await db.batch([
        db.prepare(`DELETE FROM redemption_claims WHERE order_no = ?1
          AND EXISTS (SELECT 1 FROM orders WHERE order_no = ?1 AND status = ?2)`).bind(no, row.status),
        db.prepare('DELETE FROM orders WHERE order_no = ?1 AND status = ?2').bind(no, row.status),
      ]);
      const res = results[results.length - 1];
      if (res?.meta?.changes) {
        for (const p of photos) {
          try {
            await media?.delete(p.r2_key);
          } catch (e) {
            console.warn('shipments: r2 delete failed', 'photo', p.id, e?.message);
          }
        }
      }
      deleted.push(no);
    }
    console.log(`admin orders: ${admin.username} deleted ${deleted.length} cancelled order(s)`);
    return reply({ ok: true, deleted, skipped });
  } catch (e) {
    console.error('admin orders: delete', e?.message);
    return reply({ error: 'Could not delete orders', deleted }, 500);
  }
}

// POST /api/admin/orders — change one order's status, or run a maintenance op.
async function handlePost({ request, env }) {
  if (!env.DB) return reply({ error: 'Database binding is not configured' }, 503);
  const admin = await requireAdmin(request, env);
  if (!admin) return reply({ error: 'Unauthorized' }, 401);
  await ensureOrderChannelSchema(env.DB);
  await ensureOrderPricingSchema(env.DB);
  await ensureRedemptionSchema(env.DB); // claims / audit_log / batch_guard (0019), created if missing

  const parsed = await readJsonBody(request);
  if (parsed.error) return reply({ error: parsed.error }, parsed.status);
  const op = typeof parsed.body.op === 'string' ? parsed.body.op.trim() : '';
  if (op === 'migrateShowcaseOrderNumbers') return adminMigrateOrderNumbers(env.DB, admin);
  if (op === 'deleteCancelledOrders') return adminDeleteCancelledOrders(env.DB, env.MEDIA, parsed.body.orderNos, admin);
  const { orderNo, status, expectedStatus } = parsed.body;

  if (typeof orderNo !== 'string' || !isValidOrderNo(orderNo.trim())) return reply({ error: 'Invalid order number' }, 400);
  if (typeof status !== 'string' || !status.trim()) return reply({ error: 'status is required' }, 400);
  if (typeof expectedStatus !== 'string' || !expectedStatus.trim()) return reply({ error: 'expectedStatus is required' }, 400);
  const no = orderNo.trim();
  const to = status.trim();
  const expected = expectedStatus.trim();

  try {
    const row = await env.DB.prepare(DETAIL_SQL).bind(no).first();
    if (!row) return reply({ error: 'Order not found' }, 404);

    const channel = channelOfRow(row);
    const approval = String(row.approval_status || CHANNELS[channel].approval).toUpperCase();
    if (isPersonalChannel(channel)) {
      if (approval === 'PENDING') {
        return reply({
          error: 'Individual order is waiting for approval. Use Approve / Reject in the Personal requests panel first.',
          order: rowToDetail(row),
        }, 409);
      }
      if (approval === 'REJECTED') {
        return reply({ error: 'This individual order was rejected and its stock was released.', order: rowToDetail(row) }, 409);
      }
      const personalNext = allowedNextStatuses({ orderChannel: channel, approvalStatus: approval, status: row.status });
      if (!personalNext.includes(to)) {
        return reply({
          error: `Individual orders may only move to: ${personalNext.length ? personalNext.map(statusLabel).join(', ') : 'no further status'}.`,
          order: rowToDetail(row),
        }, 409);
      }
    }

    if (isShippingChannel(channel)) {
      const shippingNext = allowedNextStatuses({ orderChannel: channel, approvalStatus: approval, status: row.status });
      if (!shippingNext.includes(to)) {
        return reply({
          error: `Shipping orders may only move to: ${shippingNext.length ? shippingNext.map(statusLabel).join(', ') : 'no further status'}.`,
          order: rowToDetail(row),
        }, 409);
      }
    }
    const from = row.status;
    if (expected !== from) {
      return reply({
        error: `Order status has changed to ${statusLabel(from)} since you loaded it. Refresh and try again.`,
        order: rowToDetail(row),
      }, 409);
    }

    const invalid = transitionError(from, to);
    if (invalid) return reply({ error: invalid }, 400);
    // Goods already counted into stock: the order cannot be rolled back or cancelled; the rest is closed as short on the receive form.
    if ((to === 'processing' || to === 'cancelled') && await orderHasReceipts(env.DB, no)) {
      return reply({
        code: 'HAS_RECEIPTS',
        error: 'Goods of this order are already received into stock, so it cannot be moved back or cancelled. Close the rest as short on the receive form instead.',
        order: rowToDetail(row),
      }, 409);
    }
    // TEST orders never reserved stock and must never ship.
    if (Number(row.is_test) === 1 && ['shipped', 'in_transit', 'delivered'].includes(to)) {
      return reply({ error: 'This is a TEST order. It cannot be shipped.', order: rowToDetail(row) }, 409);
    }

    const now = new Date().toISOString();
    const fulfilment = to === 'shipped' || to === 'in_transit' ? 'ON_THE_WAY'
      : to === 'delivered' ? 'DELIVERED' : to === 'cancelled' ? 'CANCELLED' : null;
    const update = (isPersonalChannel(channel) || isShippingChannel(channel)) && fulfilment
      ? env.DB.prepare(
        'UPDATE orders SET status=?3, status_updated_at=?4, fulfilment_status=?5 WHERE order_no=?1 AND status=?2'
      ).bind(no, from, to, now, fulfilment)
      : env.DB.prepare(
        'UPDATE orders SET status = ?3, status_updated_at = ?4 WHERE order_no = ?1 AND status = ?2'
      ).bind(no, from, to, now);
    // Showcase orders only: release / ship / unship reserved stock in the same batch, with
    // the order UPDATE last (its meta.changes stays the optimistic lock). Shop orders and
    // transitions without a stock effect keep the single UPDATE.
    // Every outbound (RDM-) order, whichever channel created it, has reserved stock to release / ship.
    const isRdm = isRedemptionOrderNo(no);
    const effect = (isShowcaseOrderNo(no) || isPersonalChannel(channel) || isRdm) ? invStockEffect(from, to) : null;
    // RDM- orders also free their claim (one order per link / e-mail / total cap) when cancelled, and
    // write an audit row, both guarded by the same status check and placed before the order UPDATE.
    const statusGuard = 'EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?1 AND o.status = ?4)';
    const rdmExtras = [];
    if (isRdm) {
      if (to === 'cancelled') {
        rdmExtras.push(rdxBind(env.DB, `UPDATE redemption_claims SET counts = 0 WHERE order_no = ?1 AND ${statusGuard}`,
          [no, now, `admin:${admin.username}`, from]));
      }
      rdmExtras.push(auditStatement(env.DB, {
        at: now, actorKind: 'cyndi_admin', actorId: admin.username, clientId: await auditClientIdForCustomer(env.DB, row.customer_id),
        entity: 'redemption_order', entityId: no, action: 'order.status', before: { status: from }, after: { status: to },
      }, 'EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?12 AND o.status = ?13)', [no, from]));
    }
    // Project purchase orders (ORD-): the status change leaves one audit row, written only while the order still has the status the page showed.
    let projectInfo = null;
    if (isProjectOrderNo(no)) {
      projectInfo = await env.DB.prepare('SELECT client_id, project_no FROM orders WHERE order_no = ?1').bind(no).first().catch(() => null);
      // Cancelling closes the open price offer in the same batch (an offer cannot be accepted or questioned on a cancelled order).
      if (to === 'cancelled') {
        rdmExtras.push(rdxBind(env.DB, `UPDATE order_price_offers SET status = 'superseded' WHERE order_no = ?1 AND status = 'offered' AND ${statusGuard}`,
          [no, now, `admin:${admin.username}`, from]));
      }
      rdmExtras.push(auditStatement(env.DB, {
        at: now, actorKind: 'cyndi_admin', actorId: admin.username, clientId: projectInfo?.client_id == null ? null : Number(projectInfo.client_id),
        entity: 'order', entityId: no, action: 'order.status', before: { status: from }, after: { status: to, priceState: row.price_state || 'fixed' },
      }, 'EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?12 AND o.status = ?13)', [no, from]));
    }
    let res;
    if (effect) {
      try {
        const results = await env.DB.batch([
          ...invTransitionStatements(env.DB, {
            effect,
            orderNo: no,
            now,
            actor: `admin:${admin.username}`,
            guardSql: statusGuard,
            guardBinds: [from],
          }),
          ...rdmExtras,
          update,
        ]);
        res = results[results.length - 1];
      } catch (e) {
        const kind = invClassifyError(e);
        if (kind === 'missing_table') {
          const results = await env.DB.batch([...rdmExtras, update]); // inventory not migrated: behave as before
          res = results[results.length - 1];
        } else if (kind === 'inconsistent' || kind === 'insufficient') {
          console.error('admin orders: stock inconsistent', no, from, to, e?.message);
          return reply({ error: 'Inventory is inconsistent for this order, so the status was not changed. Check the inventory page and try again.' }, 500);
        } else {
          throw e;
        }
      }
    } else if (rdmExtras.length) {
      const results = await env.DB.batch([...rdmExtras, update]);
      res = results[results.length - 1];
    } else {
      res = await update.run();
    }

    const updated = await env.DB.prepare(DETAIL_SQL).bind(no).first();
    if (!res?.meta?.changes) {
      return reply({
        error: 'Order status was changed by someone else. Refresh and try again.',
        order: updated ? rowToDetail(updated) : null,
      }, 409);
    }

    if (projectInfo?.project_no) await logActivity(env.DB, projectInfo.project_no, 'Cyndi Global', 'order_status', `${no} is now ${statusLabel(to)}`, 'admin');
    console.log(`admin orders: ${admin.username} changed ${no} ${from} -> ${to}${effect ? ` (stock: ${effect})` : ''}`);
    // the page warns before moving a project order to processing while the client has not accepted the final price; it never blocks
    return reply({ ok: true, order: rowToDetail(updated), priceState: updated?.price_state || 'fixed' });
  } catch (e) {
    console.error('admin orders: update', e?.message);
    return reply({ error: 'Could not update order' }, 500);
  }
}

export const onRequestGet = (ctx) => withDbTiming(ctx, handleGet);
export const onRequestPost = (ctx) => withDbTiming(ctx, handlePost);
