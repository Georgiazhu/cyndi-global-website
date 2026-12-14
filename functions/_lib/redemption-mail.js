// Redemption e-mail: M3 invite state machine and the recipient notice outbox.
// Mail text is fixed (no prices, no address, no free text from users); every variable is escaped.
// Nothing here logs addresses, names, links or tokens: only counts and reason codes.
import { emailBox, emailButton, emailLayout, emailParagraph, emailSmall, emailStatus, escapeHtml, EMAIL_COLORS } from './email-layout.js';
import { mailConfigured, mailSend, renderRedemptionInviteEmail, sendRedemptionInviteEmail } from './mailer.js';
import { sha256Hex, throttleAdd, throttleHit, throttlePeek } from './public-guard.js';
import { auditClientIdForCustomer, auditWrite } from './audit.js';
import { rdxBind } from './batch-guard.js';
import { capsForRole, ROLES } from './capabilities.js';
import {
  PREVIEW_MAIL_LIMIT, PREVIEW_PORTAL_STATUSES, PREVIEW_SAMPLE_NAME, createPreviewToken, previewGreetingName, previewPath,
} from './redemption-preview.js';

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
export const REMIND_ELIGIBLE_SQL = `i.is_test = 0 AND i.is_redeemed = 0 AND i.revoked_at IS NULL AND i.email_status = 'SENT'
  AND i.email_sent_at < ?2 AND COALESCE(i.remind_count, 0) < ?3`;

const DAY_SEC = 86400;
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
    lines: (p) => ['Your request was not approved, so no gift will be sent for it.',
      ...(p.reason ? [p.reason] : []),
      'Please contact the person who shared the link if you have questions.'],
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
// The reasons a client can give when it does not approve a request. A fixed list: the code is stored in orders.review_note and the
// requester gets the fixed sentence, never free text.
export const PRESET_REASONS = Object.freeze({
  OUT_OF_STOCK: 'The items you asked for are out of stock.',
  NOT_ELIGIBLE: 'This offer is not available for your request.',
  OVER_LIMIT: 'Your request was over the limit of this offer.',
  DUPLICATE: 'We already have a request from you.',
  OTHER: '',
});
export const isPresetReason = (v) => Object.prototype.hasOwnProperty.call(PRESET_REASONS, String(v || ''));
// Public-link notices. The code mail carries the code only (no name, no order, no address); the others carry no address or phone.
WORDING['redeem.code'] = {
  subject: () => 'Your verification code',
  lines: (p) => [`Your verification code is ${p.code}.`, 'It is valid for 15 minutes. If you did not ask for it, you can ignore this e-mail.'],
};
WORDING['redeem.cancelled'] = {
  subject: (p) => `Your request ${p.orderNo} was cancelled`,
  lines: () => ['Your request was cancelled as you asked, and nothing will be sent for it.'],
};
WORDING['client.request'] = {
  subject: () => 'A new request is waiting for your approval',
  lines: (p) => [`A verified request in "${p.portalTitle || 'your campaign'}" is waiting for your approval.`,
    `If nobody reviews it, it is released automatically after ${Number(p.holdDays) || 7} days.`,
    'Open the Requisitions tab of your Portal to approve or reject it.'],
};
WORDING['client.reminder'] = {
  subject: () => 'A request has been waiting for 3 days',
  lines: (p) => [`A request in "${p.portalTitle || 'your campaign'}" has been waiting for your approval for 3 days.`,
    'Open the Requisitions tab of your Portal to approve or reject it.'],
};
WORDING['client.expiring'] = {
  subject: () => 'A request will expire in 3 days',
  lines: (p) => [`A request in "${p.portalTitle || 'your campaign'}" will be released in 3 days if nobody reviews it.`,
    'Open the Requisitions tab of your Portal to approve or reject it.'],
};
const SENT_VIA = 'Sent via Cyndi Global';
// Status label at the top of each notice: [word the site uses, tone].
const STATUS_LABEL = {
  'redeem.receipt': (p) => (p.approval ? ['Waiting for approval', 'grey'] : ['Received', 'grey']),
  'redeem.approved': ['Approved', 'green'],
  'redeem.rejected': ['Not approved', 'red'],
  'redeem.cancelled': ['Cancelled', 'grey'],
  'redeem.shipped': ['Shipped', 'blue'],
  'shipping.shipped': ['Shipped', 'blue'],
  'shipping.created': ['Received', 'grey'],
  'client.pending': ['Action needed', 'orange'],
  'client.request': ['Action needed', 'orange'],
  'client.reminder': ['Action needed', 'orange'],
  'client.expiring': ['Action needed', 'orange'],
};
export const RECIPIENT_MAIL_KINDS = Object.keys(WORDING);

export function renderRecipientMail(kind, p) {
  const w = WORDING[kind];
  if (!w) throw new Error('unknown mail kind');
  const lines = w.lines(p);
  const title = p.portalTitle || 'Cyndi Global gifts';
  const privacy = p.privacyEmail ? `Questions about your data: ${p.privacyEmail}` : '';
  const signoff = String(p.signoff || '').trim();
  const text = [`Hi ${p.name || 'there'},`, '', ...lines, ...(p.orderNo ? ['', `Order number: ${p.orderNo}`] : []),
    ...(p.trackUrl ? ['', `Check the status here: ${p.trackUrl}`] : []), ...(signoff ? ['', signoff] : []), ...(privacy ? ['', privacy] : []), '', title, SENT_VIA].join('\n');
  const st = STATUS_LABEL[kind];
  const label = typeof st === 'function' ? st(p) : st;
  const codeBox = kind === 'redeem.code' && p.code
    ? emailBox(`<span style="display:block;text-align:center;font-size:32px;font-weight:700;letter-spacing:8px;color:${EMAIL_COLORS.heading}">${escapeHtml(p.code)}</span>`) : '';
  const html = emailLayout([
    label ? emailStatus(label[0], label[1]) : '',
    emailParagraph(`Hi ${escapeHtml(p.name || 'there')},`),
    lines.map((l) => emailParagraph(escapeHtml(l))).join(''),
    codeBox,
    p.orderNo ? emailParagraph(`Order number: <b>${escapeHtml(p.orderNo)}</b>`) : '',
    p.trackUrl ? emailButton(p.trackUrl, 'Check the status of your order') : '',
    signoff ? emailParagraph(`<b>${escapeHtml(signoff)}</b>`, `color:${EMAIL_COLORS.heading}`) : '',
    privacy ? emailSmall(escapeHtml(privacy)) : '',
    emailSmall(escapeHtml(title)),
  ].join(''));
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
    const o = await db.prepare(`SELECT o.order_no, o.customer_name, o.customer_email, o.is_test, o.invite_id, o.review_note,
        p.type AS portal_type, p.signoff AS portal_signoff, p.custom_title, p.name AS portal_name, p.customer_id AS portal_customer,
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
        orderNo, name, trackUrl, portalTitle: o.custom_title || o.portal_name || '', signoff: o.portal_signoff || '',
        approval: !!extra.approval, carrier: extra.carrier || '', trackingNo: extra.trackingNo || '',
        reason: kind === 'redeem.rejected' && isPresetReason(o.review_note) ? PRESET_REASONS[o.review_note] : '',
        privacyEmail: o.portal_type === 'OPEN_PORTAL' ? privacyEmailOf(env) : '',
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


// ---------------- Public link: code mail, request notices, reminders ----------------

const CODE_MAIL_DAILY_DEFAULT = 500;
const codeMailLimit = (env) => {
  const n = Number.parseInt(env?.REDEEM_CODE_MAIL_DAILY_LIMIT, 10);
  return Number.isFinite(n) && n > 0 ? n : CODE_MAIL_DAILY_DEFAULT;
};

/**
 * Mail one verification code. No outbox row (the address is not kept), its own daily bucket (a flood of codes cannot use up the
 * budget of the approval and shipping notices), no name, no order number. Never throws; returns { status: 'sent'|'failed' }.
 */
export async function sendCodeMail(db, env, { to, code, signoff = '', fetchImpl }) {
  try {
    if (!mailConfigured(env)) return { status: 'failed', reason: 'not_configured' };
    const dayAll = `mail-code-day:all:${dayKey()}`;
    if (await throttlePeek(db, dayAll, DAY_SEC) >= codeMailLimit(env)) return { status: 'failed', reason: 'daily_limit' };
    await throttleAdd(db, dayAll, DAY_SEC, 1);
    const msg = renderRecipientMail('redeem.code', { code, name: '', orderNo: '', portalTitle: '', signoff, privacyEmail: privacyEmailOf(env) });
    // Local demo only: with REDEEM_MAIL_MODE=log nothing is sent, so the code goes to the console. Never reached when the mode is unset.
    if (env?.REDEEM_MAIL_MODE === 'log') console.log(`code[log] ${String(code)}`);
    const res = await mailSend(env, { to, ...msg, kind: 'redeem.code', idempotencyKey: `rdm-code-${randHex(12)}` }, fetchImpl || fetch);
    return { status: res.sent ? 'sent' : 'failed', reason: res.reason };
  } catch (e) {
    console.error('code mail failed:', String(e?.message || e).slice(0, 80));
    return { status: 'failed', reason: 'error' };
  }
}

/** Addresses of the members of a client who may approve requests (role table, active members), or the campaign owner without tenancy. */
async function approverAddresses(db, portal) {
  const roles = ROLES.filter((r) => capsForRole(r).has('redemption.approve'));
  const out = new Set();
  try {
    if (portal.client_id != null) {
      const res = await db.prepare(`SELECT c.email AS email FROM client_users cu JOIN customers c ON c.id = cu.customer_id
        WHERE cu.client_id = ?1 AND cu.status = 'active' AND cu.role IN (SELECT value FROM json_each(?2))
          AND COALESCE(c.status, 'active') = 'active'`).bind(Number(portal.client_id), JSON.stringify(roles)).all();
      for (const r of res.results || []) if (r.email) out.add(String(r.email).trim().toLowerCase());
    }
    if (!out.size) {
      const owner = await db.prepare('SELECT email FROM customers WHERE id = ?1').bind(Number(portal.customer_id)).first();
      if (owner?.email) out.add(String(owner.email).trim().toLowerCase());
    }
  } catch { /* no tenancy tables: the owner below */ }
  return [...out];
}

function holdDaysOf(portal) {
  const h = Number(portal?.hold_hours);
  return Number.isFinite(h) && h > 0 ? Math.round(h / 24) : 7;
}

async function mailApprovers(db, env, portal, kind, orderNo, { baseUrl = '', fetchImpl } = {}) {
  const to = await approverAddresses(db, portal);
  const results = [];
  for (const address of to) {
    results.push(await sendRecipientNotice(db, env, {
      kind, ref: orderNo, to: address, clientId: portal.client_id ?? null, fetchImpl, exemptAddressCap: true,
      params: {
        orderNo, name: '', portalTitle: portal.custom_title || portal.name || '', holdDays: holdDaysOf(portal),
        trackUrl: baseUrl ? `${baseUrl}/portal/dashboard/` : '',
      },
    }));
  }
  return results;
}

/**
 * A verified request arrived: tell every member who may approve, once per order and address (the outbox key repeats).
 * Switched off per campaign by notify_on_request = 0. No name, address, phone or item in the mail. Never throws.
 */
export async function notifyClientRequest(db, env, portal, orderNo, opts = {}) {
  try {
    if (Number(portal?.notify_on_request ?? 1) === 0) return { status: 'skipped', reason: 'switched_off' };
    const results = await mailApprovers(db, env, portal, 'client.request', orderNo, opts);
    return { status: results.some((r) => r.status === 'sent') ? 'sent' : 'skipped', count: results.length };
  } catch (e) {
    console.error('client request notice failed:', String(e?.message || e).slice(0, 120));
    return { status: 'failed', reason: 'error' };
  }
}

export const REQUEST_REMIND_AFTER_MS = 3 * 86400000;
export const REQUEST_EXPIRY_NOTICE_MS = 3 * 86400000;
const REMINDER_BATCH = 10;

/**
 * Lazy reminders (no scheduler exists): requests of live Public links that waited 3 days, and requests that will be released
 * within 3 days. At most 10 requests per run; the outbox key (kind, order, address) makes every notice go out once.
 * options: { portalId, clientId, limit, baseUrl, fetchImpl, nowMs }. Never throws; returns { reminded, expiring }.
 */
export async function sendDueReminders(db, env, options = {}) {
  const out = { reminded: 0, expiring: 0 };
  try {
    if (!mailConfigured(env)) return out;
    const nowMs = options.nowMs ?? Date.now();
    const limit = Math.min(REMINDER_BATCH, Math.max(1, Number(options.limit) || REMINDER_BATCH));
    const scope = [];
    const binds = [new Date(nowMs - REQUEST_REMIND_AFTER_MS).toISOString(), new Date(nowMs + REQUEST_EXPIRY_NOTICE_MS).toISOString(),
      new Date(nowMs - 86400000).toISOString(), new Date(nowMs).toISOString()];
    if (options.portalId) { binds.push(String(options.portalId)); scope.push(`AND o.portal_id = ?${binds.length}`); }
    if (options.clientId != null) { binds.push(Number(options.clientId)); scope.push(`AND p.client_id = ?${binds.length}`); }
    binds.push(limit);
    const rows = (await db.prepare(`SELECT o.order_no, o.created_at, o.pending_expires_at, p.id AS portal_id
      FROM orders o JOIN redemption_portals p ON p.id = o.portal_id
      WHERE o.approval_status = 'PENDING' AND o.is_test = 0 AND p.type = 'OPEN_PORTAL' AND COALESCE(p.notify_on_request, 1) = 1
        AND p.status IN ('ACTIVE', 'PAUSED', 'CLOSED') AND o.pending_expires_at IS NOT NULL AND o.pending_expires_at > ?4
        AND ((o.pending_expires_at <= ?2 AND o.created_at <= ?3
              AND NOT EXISTS (SELECT 1 FROM email_outbox x WHERE x.kind = 'client.expiring' AND x.ref = o.order_no))
          OR (o.pending_expires_at > ?2 AND o.created_at <= ?1
              AND NOT EXISTS (SELECT 1 FROM email_outbox x WHERE x.kind = 'client.reminder' AND x.ref = o.order_no)))
        ${scope.join(' ')}
      ORDER BY o.created_at ASC LIMIT ?${binds.length}`).bind(...binds).all()).results || [];
    for (const r of rows) {
      const portal = await db.prepare('SELECT * FROM redemption_portals WHERE id = ?1').bind(r.portal_id).first();
      if (!portal) continue;
      const expiring = Date.parse(r.pending_expires_at) <= nowMs + REQUEST_EXPIRY_NOTICE_MS;
      await mailApprovers(db, env, portal, expiring ? 'client.expiring' : 'client.reminder', r.order_no, options);
      if (expiring) out.expiring++; else out.reminded++;
    }
  } catch (e) {
    console.error('due reminders failed:', String(e?.message || e).slice(0, 120));
  }
  return out;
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
  if (portal.status !== 'ACTIVE') {
    throw Object.assign(new Error('Activate this campaign before sending invitations'), { status: 409 });
  }
  if (!['send', 'resend', 'remind'].includes(mode)) throw Object.assign(new Error('Unknown mail mode'), { status: 400 });
  if (portal.ends_at && Date.parse(portal.ends_at) < Date.now()) {
    throw Object.assign(new Error('The deadline of this campaign has passed, so nothing can be sent.'), { status: 409, code: 'ENDED' });
  }
  const idList = Array.isArray(ids) && ids.length ? ids.slice(0, 1000).map(String) : null;
  if (mode === 'resend' && (!idList || idList.length !== 1)) throw Object.assign(new Error('Choose one person to resend to'), { status: 400 });
  const base = mailBaseUrl(env, requestUrl);
  const title = portal.custom_title || portal.name;
  const clientName = await clientNameFor(db, portal);
  const mailOptions = { clientName, endsAt: portal.ends_at, note: portal.invite_note, signoff: portal.signoff, privacyEmail: privacyEmailOf(env) };
  const remindCutoff = new Date(Date.now() - REMIND_AFTER_MS).toISOString();
  const pendingSql = `SELECT COUNT(*) AS n FROM redemption_invites WHERE portal_id = ?1 AND is_test = 0 AND is_redeemed = 0 AND revoked_at IS NULL AND email_status = 'PENDING'`;
  const remindSql = `SELECT COUNT(*) AS n FROM redemption_invites i WHERE i.portal_id = ?1 AND ${REMIND_ELIGIBLE_SQL}`;
  const remaining = async () => Number((mode === 'remind'
    ? await db.prepare(remindSql).bind(portal.id, remindCutoff, REMIND_MAX).first()
    : await db.prepare(pendingSql).bind(portal.id).first())?.n) || 0;

  if (!mailConfigured(env)) {
    return { ok: true, sent: 0, failed: 0, remaining: await remaining(), reason: 'not_configured' };
  }

  const clientId = customer?.clientId ?? await auditClientIdForCustomer(db, customerId);
  const capKey = `mail-day:${clientId != null ? `c${clientId}` : `u${customerId}`}:${dayKey()}`;
  const limit = dailyMailLimit(env);
  const room = limit - await throttlePeek(db, capKey, DAY_SEC);
  if (room <= 0) return { ok: true, sent: 0, failed: 0, remaining: await remaining(), reason: 'daily_limit' };

  const marker = `${new Date().toISOString()}#${randHex(2)}`;
  const cutoff = new Date(Date.now() - SENDING_STALE_MS).toISOString();
  const batch = Math.min(mode === 'resend' ? 1 : INVITE_SEND_BATCH, room);
  const live = `portal_id = ?2 AND is_test = 0 AND is_redeemed = 0 AND revoked_at IS NULL`;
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

// ---------------- Campaign preview e-mail ----------------

const PREVIEW_ADDR_RE = /^[^@\s<>,;"'\r\n]+@[^@\s<>,;"'\r\n]+\.[^@\s<>,;"'\r\n]+$/;

/**
 * One preview e-mail to the signed-in member's OWN address (the session address; no address is ever taken from the request).
 * `fields` come from parseInviteEmailFields (redemption.js). The campaign is found through the member's company. At most 5 preview e-mails per member and campaign per hour.
 * Each mail carries a new preview link (7 days). Nothing is sent to any recipient and nothing is ordered.
 */
export async function sendPreviewMail(db, env, customer, portalId, { requestUrl = '', fetchImpl } = {}) {
  const customerId = String(customer?.id ?? '');
  const portal = customer?.clientId != null
    ? await db.prepare('SELECT * FROM redemption_portals WHERE id = ?1 AND client_id = ?2')
      .bind(String(portalId || ''), Number(customer.clientId)).first()
    : await db.prepare('SELECT * FROM redemption_portals WHERE id = ?1 AND customer_id = ?2')
      .bind(String(portalId || ''), customerId).first();
  if (!portal) throw Object.assign(new Error('Portal not found'), { status: 404 });
  if (portal.type === 'OPEN_PORTAL') {
    throw Object.assign(new Error('Preview e-mails are for Personal links only.'), { status: 409, code: 'PERSONAL_ONLY' });
  }
  const status = String(portal.status || '').toUpperCase() === 'TEST' ? 'DRAFT' : String(portal.status || '').toUpperCase();
  if (!PREVIEW_PORTAL_STATUSES.includes(status)) {
    throw Object.assign(new Error('A closed campaign has no preview.'), { status: 409, code: 'NOT_PREVIEWABLE' });
  }
  const to = String(customer?.email || '').trim().toLowerCase();
  if (portal.ends_at && Date.parse(portal.ends_at) < Date.now()) {
    throw Object.assign(new Error('This campaign has ended, so it has no preview.'), { status: 409, code: 'ENDED' });
  }
  if (!to || to.length > 254 || !PREVIEW_ADDR_RE.test(to)) {
    throw Object.assign(new Error('Your account has no valid e-mail address.'), { status: 409, code: 'NO_OWN_EMAIL' });
  }
  if (!mailConfigured(env)) {
    throw Object.assign(new Error('The mail service is not configured yet, so the preview cannot be e-mailed. Use Open preview instead.'), { status: 503, code: 'MAIL_UNAVAILABLE' });
  }
  let hit;
  try { hit = await throttleHit(db, `preview-mail:${portal.id}:${customerId}`, PREVIEW_MAIL_LIMIT); } catch {
    throw Object.assign(new Error('Service temporarily unavailable'), { status: 503, code: 'THROTTLE_UNAVAILABLE' }); // fail closed
  }
  if (hit.limited) {
    const mins = Math.max(1, Math.ceil((Number(hit.retryAfter) || 60) / 60));
    throw Object.assign(new Error(`You can send 5 preview e-mails per campaign per hour. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`),
      { status: 429, code: 'PREVIEW_MAIL_LIMIT', retryAfter: hit.retryAfter });
  }
  // The hit above holds a place for this mail. If the provider refuses it, the place is given back and the link is deleted,
  // so a failed send neither uses up the hourly allowance nor leaves a live token behind.
  const { token, id: previewId } = await createPreviewToken(db, portal, customerId);
  const link = `${mailBaseUrl(env, requestUrl)}${previewPath(token)}`;
  const isPublic = portal.type === 'OPEN_PORTAL';
  let res = { sent: false };
  try {
    res = await sendRedemptionInviteEmail(env, to, await previewGreetingName(db, portal), link, portal.custom_title || portal.name, {
      preview: true, publicLink: isPublic, fetchImpl, clientName: await clientNameFor(db, portal),
      endsAt: portal.ends_at, note: portal.invite_note, signoff: portal.signoff,
    });
  } catch { res = { sent: false }; }
  if (!res.sent) {
    await db.prepare('DELETE FROM redemption_previews WHERE id = ?1').bind(previewId).run().catch(() => {});
    await throttleAdd(db, `preview-mail:${portal.id}:${customerId}`, PREVIEW_MAIL_LIMIT.windowSec, -1).catch(() => {});
    throw Object.assign(new Error('The preview e-mail could not be sent. Please try again later.'), { status: 502, code: 'MAIL_FAILED' });
  }
  await auditWrite(db, {
    actorKind: 'client_user', actorId: customerId, clientId: customer?.clientId ?? await auditClientIdForCustomer(db, customerId),
    entity: 'channel', entityId: portal.id, action: 'campaign.preview_mail', after: { sent: 1 },
  });
  return { ok: true, sent: true, sentTo: to };
}

// ---------------- E-mail preview inside the campaign form ----------------
export const INVITE_EMAIL_PREVIEW_LIMIT = { limit: 30, windowSec: 3600 };
/**
 * The invitation e-mail as the form values would send it, for the Personal links form. Nothing is saved, sent or queued, and no
 * preview token is made. The greeting is the first recipient's first name (editing a campaign that has recipients) or 'Alex Sample'.
 * `fields` come from parseInviteEmailFields (redemption.js). The campaign is found through the member's company; another company's id is a 404. 30 calls per member per hour.
 */
export async function previewInviteEmail(db, env, customer, portalId, fields) {
  const wanted = portalId == null || portalId === '' ? '' : String(portalId);
  let portal = null;
  if (wanted) {
    portal = customer?.clientId != null
      ? await db.prepare('SELECT * FROM redemption_portals WHERE id = ?1 AND client_id = ?2').bind(wanted, Number(customer.clientId)).first()
      : await db.prepare('SELECT * FROM redemption_portals WHERE id = ?1 AND customer_id = ?2').bind(wanted, String(customer?.id ?? '')).first();
    if (!portal || portal.type !== 'PERSONAL_LINK') throw Object.assign(new Error('Portal not found'), { status: 404 });
  }
  let hit;
  try { hit = await throttleHit(db, `invite-preview:${String(customer?.id ?? '')}`, INVITE_EMAIL_PREVIEW_LIMIT); } catch {
    throw Object.assign(new Error('Service temporarily unavailable'), { status: 503, code: 'THROTTLE_UNAVAILABLE' }); // fail closed
  }
  if (hit.limited) {
    const mins = Math.max(1, Math.ceil((Number(hit.retryAfter) || 60) / 60));
    throw Object.assign(new Error(`You can preview 30 times per hour. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`),
      { status: 429, code: 'INVITE_PREVIEW_LIMIT', retryAfter: hit.retryAfter });
  }
  const toName = portal ? await previewGreetingName(db, portal) : PREVIEW_SAMPLE_NAME;
  const clientName = portal ? await clientNameFor(db, portal) : await clientNameById(db, customer?.clientId);
  const mail = renderRedemptionInviteEmail(toName, '#', fields.title, {
    clientName, endsAt: fields.endsAt, note: fields.note, signoff: fields.signoff, privacyEmail: privacyEmailOf(env), inertLink: true,
  });
  return { ok: true, subject: mail.subject, html: mail.html, text: mail.text, toName };
}
async function clientNameById(db, clientId) {
  return clientId == null ? '' : clientNameFor(db, { client_id: clientId });
}
