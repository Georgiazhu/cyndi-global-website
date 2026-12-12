// Redemption e-mail: M3 invite state machine and the recipient notice outbox.
// Mail text is fixed (no prices, no address, no free text from users); every variable is escaped.
// Nothing here logs addresses, names, links or tokens: only counts and reason codes.
import { mailConfigured, mailSend, sendRedemptionInviteEmail } from './mailer.js';
import { sha256Hex, throttleAdd, throttleHit, throttlePeek } from './public-guard.js';
import { auditClientIdForCustomer, auditWrite } from './audit.js';
import { rdxBind } from './batch-guard.js';

export const MAIL_DAILY_LIMIT_DEFAULT = 500;
export const MAIL_PER_ADDRESS_DAILY = 3;
export const INVITE_SEND_BATCH = 10;           // Cloudflare Pages subrequest budget per request
export const SENDING_STALE_MS = 10 * 60 * 1000; // a SENDING claim older than this counts as failed

// Reminders (manual button only): a person is reminded when the last mail to them is at least 3 days old, at most twice.
export const REMIND_AFTER_DAYS = 3;
export const REMIND_AFTER_MS = REMIND_AFTER_DAYS * 86400000;
export const REMIND_MAX = 2;
// A single "Resend" of one person waits a few minutes after the previous mail so the button cannot be used to flood one inbox.
export const RESEND_MIN_GAP_MS = 5 * 60 * 1000;
// Binds: ?2 = ISO cut-off (now - 3 days), ?3 = REMIND_MAX. Used with the alias `i`.
export const REMIND_ELIGIBLE_SQL = `i.is_redeemed = 0 AND i.revoked_at IS NULL AND i.email_status = 'SENT'
  AND i.email_sent_at < ?2 AND COALESCE(i.remind_count, 0) < ?3`;

const DAY_SEC = 86400;
const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const randHex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
const dayKey = () => new Date().toISOString().slice(0, 10).replace(/-/g, '');

/** Origin used in e-mailed links: REDEEM_PUBLIC_BASE_URL (http/https origin only) or the request origin. */
export function mailBaseUrl(env, requestUrl) {
  const configured = String(env?.REDEEM_PUBLIC_BASE_URL || '').trim();
  if (configured) {
    try {
      const u = new URL(configured);
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin;
    } catch { /* fall through to the request origin */ }
  }
  try { return new URL(requestUrl).origin; } catch { return ''; }
}

export const dailyMailLimit = (env) => {
  const n = Number.parseInt(env?.REDEEM_MAIL_DAILY_LIMIT, 10);
  return Number.isFinite(n) && n > 0 ? n : MAIL_DAILY_LIMIT_DEFAULT;
};

// ---------------- Recipient notices ----------------

const WORDING = {
  'redeem.receipt': {
    subject: (p) => `We received your request ${p.orderNo}`,
    lines: (p) => [p.approval
      ? 'Your request was received and is waiting for approval.'
      : 'Your order was received and is being prepared for dispatch.'],
  },
  'redeem.approved': {
    subject: (p) => `Your request ${p.orderNo} was approved`,
    lines: () => ['Your request was approved and is being prepared for dispatch.'],
  },
  'redeem.rejected': {
    subject: (p) => `Your request ${p.orderNo} was not approved`,
    lines: () => ['Your request was not approved, so no gift will be sent for it. Please contact the person who shared the link if you have questions.'],
  },
  'redeem.shipped': {
    subject: (p) => `Your order ${p.orderNo} is on its way`,
    lines: (p) => ['Your order has been shipped.', ...(p.carrier ? [`Carrier: ${p.carrier}`] : []), ...(p.trackingNo ? [`Tracking number: ${p.trackingNo}`] : [])],
  },
  // Shipping orders (a client member sends stock from the Cyndi warehouse to one address). Neither mail carries an address, phone or contact name.
  'shipping.shipped': {
    subject: (p) => `Your shipping order ${p.orderNo} has shipped`,
    lines: (p) => ['Your shipping order has left the Cyndi warehouse.', ...(p.carrier ? [`Carrier: ${p.carrier}`] : []),
      ...(p.trackingNo ? [`Tracking number: ${p.trackingNo}`] : []), ...(p.trackingUrl ? [`Tracking link: ${p.trackingUrl}`] : []),
      `Units: ${Number(p.units) || 0}`],
  },
  'shipping.created': {
    subject: (p) => `New shipping order ${p.orderNo}`,
    lines: (p) => [`${p.clientName || 'A client'} created a shipping order.`, `Units: ${Number(p.units) || 0}`,
      `Destination: ${[p.city, p.country].filter(Boolean).join(', ') || 'not given'}`],
  },
};
// Notice to the campaign owner when a personal-links request waits for approval. No recipient name, address or items.
WORDING['client.pending'] = {
  subject: () => 'A request is waiting for your approval',
  lines: (p) => [`At least one request in "${p.portalTitle || 'your campaign'}" is waiting for your approval.`,
    'Open the Requisitions tab of your Portal to approve or reject it.'],
};
export const RECIPIENT_MAIL_KINDS = Object.keys(WORDING);

export function renderRecipientMail(kind, p) {
  const w = WORDING[kind];
  if (!w) throw new Error('unknown mail kind');
  const lines = w.lines(p);
  const title = p.portalTitle || 'Cyndi Global gifts';
  const text = [`Hi ${p.name || 'there'},`, '', ...lines, '', `Order number: ${p.orderNo}`,
    ...(p.trackUrl ? ['', `Check the status here: ${p.trackUrl}`] : []), '', title, 'Cyndi Global'].join('\n');
  const html = `<div style="font-family:Arial,sans-serif;color:#1c1917;line-height:1.6;max-width:560px">
    <p>Hi ${escapeHtml(p.name || 'there')},</p>
    ${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('')}
    <p>Order number: <b>${escapeHtml(p.orderNo)}</b></p>
    ${p.trackUrl ? `<p><a href="${escapeHtml(p.trackUrl)}" style="color:#C4763B">Check the status of your order</a></p>` : ''}
    <p style="color:#8C7B66;font-size:12px">${escapeHtml(title)} · Cyndi Global</p></div>`;
  return { subject: w.subject(p), text, html };
}

/**
 * Queue and send one recipient notice. UNIQUE(kind, ref, to_email_norm) makes it exactly-once:
 * a repeat call finds the row already claimed and does nothing. A failed send is NOT retried
 * automatically. Never throws; returns {status:'sent'|'failed'|'skipped', reason?}.
 */
export async function sendRecipientNotice(db, env, {
  kind, ref, to, clientId = null, params, fetchImpl, exemptAddressCap = false,
}) {
  try {
    const email = String(to || '').trim().toLowerCase();
    if (!WORDING[kind] || !email) return { status: 'skipped', reason: 'invalid' };
    const now = new Date().toISOString();
    await db.prepare(`INSERT OR IGNORE INTO email_outbox (client_id, kind, ref, to_email_norm, status, created_at)
      VALUES (?1, ?2, ?3, ?4, 'queued', ?5)`).bind(clientId, kind, ref, email, now).run();
    const row = await db.prepare('SELECT id FROM email_outbox WHERE kind = ?1 AND ref = ?2 AND to_email_norm = ?3')
      .bind(kind, ref, email).first();
    if (!row) return { status: 'skipped', reason: 'no_row' };
    const claim = await db.prepare(`UPDATE email_outbox SET status = 'sending', attempts = attempts + 1, idem_key = ?2
      WHERE id = ?1 AND status = 'queued'`).bind(row.id, `rdm-${kind}-${row.id}`).run();
    if (!Number(claim?.meta?.changes)) return { status: 'skipped', reason: 'already_handled' };
    const finish = (status, error) => db.prepare(`UPDATE email_outbox SET status = ?2, last_error = ?3, sent_at = ?4 WHERE id = ?1`)
      .bind(row.id, status, error ? String(error).slice(0, 200) : null, status === 'sent' ? new Date().toISOString() : null).run();
    if (!mailConfigured(env)) { await finish('failed', 'not_configured'); return { status: 'failed', reason: 'not_configured' }; }
    if (exemptAddressCap) {
      // Cyndi's own notices skip the per-address cap but still count against the daily total of the whole service.
      const dayKeyAll = `mail-day:all:${dayKey()}`;
      if (await throttlePeek(db, dayKeyAll, DAY_SEC) >= dailyMailLimit(env)) {
        await finish('failed', 'daily_limit');
        return { status: 'failed', reason: 'daily_limit' };
      }
      await throttleAdd(db, dayKeyAll, DAY_SEC, 1);
    } else {
      const hit = await throttleHit(db, `mail-to:${(await sha256Hex(email)).slice(0, 32)}`,
        { limit: MAIL_PER_ADDRESS_DAILY, windowSec: DAY_SEC });
      if (hit.limited) { await finish('failed', 'address_limit'); return { status: 'failed', reason: 'address_limit' }; }
    }
    const msg = renderRecipientMail(kind, params);
    const res = await mailSend(env, { to: email, ...msg, kind, idempotencyKey: `rdm-${kind}-${row.id}` }, fetchImpl || fetch);
    await finish(res.sent ? 'sent' : 'failed', res.sent ? null : res.reason);
    return { status: res.sent ? 'sent' : 'failed', reason: res.reason };
  } catch (e) {
    console.error('recipient notice failed:', String(e?.message || e).slice(0, 120));
    return { status: 'failed', reason: 'error' };
  }
}

/**
 * Mail for an order: loads the order and its portal, picks the right address (M3: the invite's
 * imported address; M4: the address typed on the form), skips test orders and orders without a
 * claim. Never throws.
 */
export async function notifyOrder(db, env, orderNo, kind, { baseUrl = '', extra = {}, fetchImpl } = {}) {
  try {
    const o = await db.prepare(`SELECT o.order_no, o.customer_name, o.customer_email, o.is_test, o.invite_id,
        p.type AS portal_type, p.custom_title, p.name AS portal_name, p.customer_id AS portal_customer,
        c.track_token, c.client_id AS claim_client
      FROM orders o JOIN redemption_portals p ON p.id = o.portal_id
      LEFT JOIN redemption_claims c ON c.order_no = o.order_no
      WHERE o.order_no = ?1`).bind(orderNo).first();
    if (!o || Number(o.is_test) === 1) return { status: 'skipped', reason: 'test_or_missing' };
    let to = o.customer_email;
    let name = o.customer_name;
    if (o.portal_type === 'PERSONAL_LINK' && o.invite_id) {
      const inv = await db.prepare('SELECT recipient_email, recipient_name FROM redemption_invites WHERE id = ?1').bind(o.invite_id).first();
      if (inv?.recipient_email) { to = inv.recipient_email; name = inv.recipient_name || name; }
    }
    const trackUrl = o.track_token && baseUrl ? `${baseUrl}/redeem/?track=${o.track_token}` : '';
    const ref = extra.shipmentId ? `${orderNo}:${extra.shipmentId}` : orderNo;
    return await sendRecipientNotice(db, env, {
      kind, ref, to, clientId: o.claim_client ?? null, fetchImpl,
      params: {
        orderNo, name, trackUrl, portalTitle: o.custom_title || o.portal_name || '',
        approval: !!extra.approval, carrier: extra.carrier || '', trackingNo: extra.trackingNo || '',
      },
    });
  } catch (e) {
    console.error('order notice failed:', String(e?.message || e).slice(0, 120));
    return { status: 'failed', reason: 'error' };
  }
}

/**
 * Tell the campaign owner (the account that created the campaign) that a request waits for approval. One mail per campaign and
 * day (the outbox key repeats), so a busy campaign cannot flood the owner. Never throws.
 */
export async function notifyClientPending(db, env, portal, orderNo, { baseUrl = '', fetchImpl } = {}) {
  try {
    const owner = await db.prepare('SELECT email FROM customers WHERE id = ?1').bind(Number(portal.customer_id)).first();
    if (!owner?.email) return { status: 'skipped', reason: 'no_owner' };
    return await sendRecipientNotice(db, env, {
      kind: 'client.pending', ref: `${portal.id}:${dayKey()}`, to: owner.email, clientId: portal.client_id ?? null, fetchImpl,
      params: {
        orderNo, name: '', portalTitle: portal.custom_title || portal.name || '',
        trackUrl: baseUrl ? `${baseUrl}/portal/dashboard/` : '',
      },
    });
  } catch (e) {
    console.error('client pending notice failed:', String(e?.message || e).slice(0, 120));
    return { status: 'failed', reason: 'error' };
  }
}

const NOTIFY_EMAIL_RE = /^[^@\s<>,;"'\r\n]+@[^@\s<>,;"'\r\n]+\.[^@\s<>,;"'\r\n]+$/;
const httpOnly = (v) => { try { const u = new URL(String(v || '')); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : ''; } catch { return ''; } };

/**
 * Mail to the member who created a shipping order, once it has shipped. Goes to orders.customer_email (the creator's account address;
 * the destination contact lives in shipping_*). Skips other kinds of order. Never throws; a missing mail setup leaves a failed outbox row.
 */
export async function notifyShippingShipped(db, env, orderNo, { baseUrl = '', carrier = '', trackingNo = '', trackingUrl = '', fetchImpl } = {}) {
  try {
    const o = await db.prepare(`SELECT order_no, customer_email, item_count, is_test, source_type, client_id FROM orders WHERE order_no = ?1`).bind(orderNo).first();
    if (!o || o.source_type !== 'SHIPPING_ORDER' || Number(o.is_test) === 1) return { status: 'skipped', reason: 'not_shipping_order' };
    return await sendRecipientNotice(db, env, {
      kind: 'shipping.shipped', ref: orderNo, to: o.customer_email, clientId: o.client_id ?? null, fetchImpl,
      params: {
        orderNo, name: '', carrier: String(carrier || '').slice(0, 80), trackingNo: String(trackingNo || '').slice(0, 80),
        trackingUrl: httpOnly(trackingUrl), units: Number(o.item_count) || 0,
        trackUrl: baseUrl ? `${baseUrl}/portal/dashboard/` : '', portalTitle: 'Shipping order',
      },
    });
  } catch (e) {
    console.error('shipping shipped notice failed:', String(e?.message || e).slice(0, 120));
    return { status: 'failed', reason: 'error' };
  }
}

/**
 * Mail to Cyndi when a shipping order is created. The address comes from the optional variable CYNDI_NOTIFY_EMAIL; unset or invalid
 * sends nothing and writes no outbox row. No street, phone or contact name. Never throws.
 */
export async function notifyShippingCreated(db, env, orderNo, { baseUrl = '', fetchImpl } = {}) {
  try {
    const to = String(env?.CYNDI_NOTIFY_EMAIL || '').trim();
    if (!to || to.length > 254 || !NOTIFY_EMAIL_RE.test(to)) return { status: 'skipped', reason: 'not_configured' };
    const o = await db.prepare(`SELECT o.order_no, o.item_count, o.is_test, o.source_type, o.client_id, o.shipping_country_code, o.shipping_city, c.name AS client_name
      FROM orders o LEFT JOIN clients c ON c.id = o.client_id WHERE o.order_no = ?1`).bind(orderNo).first();
    if (!o || o.source_type !== 'SHIPPING_ORDER' || Number(o.is_test) === 1) return { status: 'skipped', reason: 'not_shipping_order' };
    return await sendRecipientNotice(db, env, {
      kind: 'shipping.created', ref: orderNo, to, clientId: o.client_id ?? null, fetchImpl, exemptAddressCap: true,
      params: {
        orderNo, name: 'Cyndi team', clientName: o.client_name || '', units: Number(o.item_count) || 0,
        country: o.shipping_country_code || '', city: o.shipping_city || '',
        trackUrl: baseUrl ? `${baseUrl}/admin/shipping-orders.html` : '', portalTitle: 'Shipping orders',
      },
    });
  } catch (e) {
    console.error('shipping created notice failed:', String(e?.message || e).slice(0, 120));
    return { status: 'failed', reason: 'error' };
  }
}

/** Run mail work after the response when the platform offers waitUntil, else wait for it. */
export async function runAfterResponse(waitUntil, promise) {
  const safe = Promise.resolve(promise).catch(() => {});
  if (typeof waitUntil === 'function') { waitUntil(safe); return; }
  await safe;
}

// ---------------- M3 invite state machine ----------------

/**
 * Claim and send up to INVITE_SEND_BATCH invitations. Each call moves rows
 * PENDING|FAILED|stale SENDING -> SENDING (one conditional UPDATE) -> SENT|FAILED.
 * A second click claims nothing that is already SENT or freshly SENDING. The caller repeats the
 * call while `remaining > 0`.
 *
 * mode 'send'   (default) the people who were not mailed yet or whose mail failed;
 * mode 'resend' one person (ids = [id]) whose last mail is at least 5 minutes old;
 * mode 'remind' the people last mailed at least 3 days ago, at most 2 reminders each.
 * Revoked and redeemed people are never mailed. Every mode counts against the daily cap of the client.
 */
export async function sendPortalInvites(db, env, customer, portalId, {
  ids = null, requestUrl = '', fetchImpl, mode = 'send',
} = {}) {
  const customerId = String(customer?.id ?? '');
  // Client tier (P2): the portal is found by the caller's company (customer.clientId); otherwise by owner account.
  const portal = customer?.clientId != null
    ? await db.prepare('SELECT * FROM redemption_portals WHERE id = ?1 AND client_id = ?2')
      .bind(String(portalId || ''), Number(customer.clientId)).first()
    : await db.prepare('SELECT * FROM redemption_portals WHERE id = ?1 AND customer_id = ?2')
      .bind(String(portalId || ''), customerId).first();
  if (!portal) throw Object.assign(new Error('Portal not found'), { status: 404 });
  if (portal.type !== 'PERSONAL_LINK') throw Object.assign(new Error('Invitations are only for Personal links'), { status: 409 });
  if (!['ACTIVE', 'TEST'].includes(portal.status)) {
    throw Object.assign(new Error('Start the test or activate this channel before sending invitations'), { status: 409 });
  }
  if (!['send', 'resend', 'remind'].includes(mode)) throw Object.assign(new Error('Unknown mail mode'), { status: 400 });
  if (portal.ends_at && Date.parse(portal.ends_at) < Date.now()) {
    throw Object.assign(new Error('The deadline of this campaign has passed, so nothing can be sent.'), { status: 409, code: 'ENDED' });
  }
  const idList = Array.isArray(ids) && ids.length ? ids.slice(0, 1000).map(String) : null;
  if (mode === 'resend' && (!idList || idList.length !== 1)) throw Object.assign(new Error('Choose one person to resend to'), { status: 400 });
  if (mode !== 'send' && portal.status === 'TEST') {
    throw Object.assign(new Error('Resend and reminders work on a live campaign only'), { status: 409 });
  }
  const base = mailBaseUrl(env, requestUrl);
  const title = portal.custom_title || portal.name;
  const clientName = await clientNameFor(db, portal);
  const mailOptions = { clientName, endsAt: portal.ends_at, note: portal.invite_note, privacyEmail: privacyEmailOf(env) };
  const remindCutoff = new Date(Date.now() - REMIND_AFTER_MS).toISOString();
  const pendingSql = `SELECT COUNT(*) AS n FROM redemption_invites WHERE portal_id = ?1 AND is_redeemed = 0 AND revoked_at IS NULL AND email_status = 'PENDING'`;
  const remindSql = `SELECT COUNT(*) AS n FROM redemption_invites i WHERE i.portal_id = ?1 AND ${REMIND_ELIGIBLE_SQL}`;
  const remaining = async () => Number((mode === 'remind'
    ? await db.prepare(remindSql).bind(portal.id, remindCutoff, REMIND_MAX).first()
    : await db.prepare(pendingSql).bind(portal.id).first())?.n) || 0;

  if (!mailConfigured(env)) {
    return { ok: true, sent: 0, failed: 0, remaining: await remaining(), reason: 'not_configured' };
  }

  if (portal.status === 'TEST') {
    // TEST: no recipient is ever mailed. At most 5 [TEST] mails go to the acting user's own address.
    const rows = (await db.prepare(`SELECT id, recipient_name, token FROM redemption_invites
      WHERE portal_id = ?1 AND is_redeemed = 0 AND revoked_at IS NULL ORDER BY rowid LIMIT 5`).bind(portal.id).all()).results || [];
    let sent = 0, failed = 0;
    for (const r of rows) {
      const res = await sendRedemptionInviteEmail(env, customer.email, r.recipient_name,
        `${base}/redeem/?token=${r.token}`, title, { test: true, fetchImpl, ...mailOptions });
      if (res.sent) sent++; else failed++;
    }
    return { ok: true, sent, failed, remaining: 0, reason: 'test_mode' };
  }

  const clientId = customer?.clientId ?? await auditClientIdForCustomer(db, customerId);
  const capKey = `mail-day:${clientId != null ? `c${clientId}` : `u${customerId}`}:${dayKey()}`;
  const limit = dailyMailLimit(env);
  const room = limit - await throttlePeek(db, capKey, DAY_SEC);
  if (room <= 0) return { ok: true, sent: 0, failed: 0, remaining: await remaining(), reason: 'daily_limit' };

  const marker = `${new Date().toISOString()}#${randHex(2)}`;
  const cutoff = new Date(Date.now() - SENDING_STALE_MS).toISOString();
  const batch = Math.min(mode === 'resend' ? 1 : INVITE_SEND_BATCH, room);
  const live = `portal_id = ?2 AND is_redeemed = 0 AND revoked_at IS NULL`;
  const stale = `(email_status = 'SENDING' AND (sending_at IS NULL OR sending_at < ?3))`;
  let claimable, extraBinds = [], remindBump = '';
  if (mode === 'send') claimable = `${live} AND (email_status IN ('PENDING','FAILED') OR ${stale})`;
  else if (mode === 'resend') {
    claimable = `${live} AND (email_status IN ('PENDING','FAILED') OR ${stale} OR (email_status = 'SENT' AND email_sent_at < ?6))`;
    extraBinds = [new Date(Date.now() - RESEND_MIN_GAP_MS).toISOString()];
  } else {
    claimable = `${live} AND ${REMIND_ELIGIBLE_SQL.replace(/\bi\./g, '').replace('?2', '?6').replace('?3', '?7')}`;
    extraBinds = [remindCutoff, REMIND_MAX];
    remindBump = ', reminded_at = substr(?1, 1, 24), remind_count = COALESCE(remind_count, 0) + 1';
  }
  const idFilter = idList ? ' AND id IN (SELECT value FROM json_each(?5))' : '';
  // SQL numbering: ?1 marker, ?2 portal, ?3 stale cut-off, ?4 batch, ?5 ids (or unused), ?6 and ?7 mode-specific.
  const sql = `UPDATE redemption_invites SET email_status = 'SENDING', sending_at = ?1, send_count = send_count + 1${remindBump}
    WHERE id IN (SELECT id FROM redemption_invites WHERE ${claimable}${idFilter}
      ORDER BY CASE email_status WHEN 'PENDING' THEN 0 ELSE 1 END, rowid LIMIT ?4)`;
  const binds = [marker, portal.id, cutoff, batch, idList ? JSON.stringify(idList) : null, ...extraBinds];
  await rdxBind(db, sql, binds).run();
  const claimed = (await db.prepare(`SELECT id, recipient_name, recipient_email, token, send_count FROM redemption_invites
    WHERE portal_id = ?1 AND sending_at = ?2 AND email_status = 'SENDING'`).bind(portal.id, marker).all()).results || [];
  if (claimed.length) await throttleAdd(db, capKey, DAY_SEC, claimed.length);

  let sent = 0, failed = 0;
  for (const r of claimed) {
    const res = await sendRedemptionInviteEmail(env, r.recipient_email, r.recipient_name,
      `${base}/redeem/?token=${r.token}`, title,
      { idempotencyKey: `rdm-invite-${r.id}-${r.send_count}`, fetchImpl, reminder: mode === 'remind', ...mailOptions });
    if (res.sent) {
      await db.prepare(`UPDATE redemption_invites SET email_status = 'SENT', email_sent_at = ?3, email_error = NULL
        WHERE id = ?1 AND sending_at = ?2`).bind(r.id, marker, new Date().toISOString()).run();
      sent++;
    } else if (mode === 'remind') {
      // The invitation itself was delivered earlier: keep the person "Sent" and give the reminder back.
      await db.prepare(`UPDATE redemption_invites SET email_status = 'SENT', email_error = ?3, sending_at = NULL,
          remind_count = MAX(COALESCE(remind_count, 1) - 1, 0)
        WHERE id = ?1 AND sending_at = ?2`).bind(r.id, marker, String(res.reason || 'send_failed').slice(0, 40)).run();
      failed++;
    } else {
      await db.prepare(`UPDATE redemption_invites SET email_status = 'FAILED', email_error = ?3
        WHERE id = ?1 AND sending_at = ?2`).bind(r.id, marker, String(res.reason || 'send_failed').slice(0, 40)).run();
      failed++;
    }
  }
  if (claimed.length) {
    await auditWrite(db, {
      actorKind: 'client_user', actorId: customerId, clientId, entity: 'channel', entityId: portal.id,
      action: mode === 'remind' ? 'invites.remind' : (mode === 'resend' ? 'invite.resend' : 'invites.send'), after: { sent, failed },
    });
  }
  return { ok: true, sent, failed, remaining: await remaining(), reason: undefined };
}

async function clientNameFor(db, portal) {
  if (portal?.client_id == null) return '';
  try { return (await db.prepare('SELECT name FROM clients WHERE id = ?1').bind(Number(portal.client_id)).first())?.name || ''; } catch { return ''; }
}
const privacyEmailOf = (env) => {
  const v = String(env?.PRIVACY_CONTACT_EMAIL || '').trim();
  return v.length <= 254 && /^[^@\s<>,;"'\\]+@[^@\s<>,;"'\\]+\.[^@\s<>,;"'\\]+$/.test(v) ? v : '';
};
