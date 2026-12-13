// E-mail check for the Public link (migration 0031): a 6-digit code mailed to the requester, then a single-use ticket.
// No ticket, no request, no reservation. The table holds no address and no plain code: email_key is a keyed hash of the
// normalised address and the campaign; the code and the ticket are stored as salted or plain SHA-256 hashes only.
// Nothing here logs an address, a code or a ticket.
import { guardStmt, rdxBind } from './batch-guard.js';
import { mailConfigured } from './mailer.js';
import { sendCodeMail } from './redemption-mail.js';
import { THROTTLE_LIMITS, ipKey, keyedHash, sha256Hex, throttleHit, turnstileConfigured, verifyTurnstile } from './public-guard.js';

export const CODE_TTL_MS = 15 * 60 * 1000;
export const TICKET_TTL_MS = 60 * 60 * 1000;
export const CODE_MAX_TRIES = 5;
export const CODE_RESEND_MS = 60 * 1000;
const CLEANUP_AFTER_MS = 2 * 86400000;
const EMAIL_RE = /^[^@\s<>,;"'\\]+@[^@\s<>,;"'\\]+\.[^@\s<>,;"'\\]+$/;

const err = (message, status, extra = {}) => Object.assign(new Error(message), { status }, extra);
const randomHex = (bytes) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * The duplicate key of an address (not the address mails are sent to): lowercase, the part after a plus sign removed,
 * and for gmail.com / googlemail.com also the dots of the local part removed (both domains are the same mailbox).
 */
export function normaliseEmailKey(email) {
  const v = String(email || '').trim().toLowerCase();
  const at = v.lastIndexOf('@');
  if (at < 1) return v;
  let local = v.slice(0, at);
  let domain = v.slice(at + 1);
  const plus = local.indexOf('+');
  if (plus > 0) local = local.slice(0, plus);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
  }
  return `${local}@${domain}`;
}

/** What the check table stores instead of the address: a keyed hash of the normalised key and the campaign. */
export const emailCheckKey = (env, portalId, email) => keyedHash(env, `ek:${portalId}`, normaliseEmailKey(email));

/** Salted hash of a code (the salt is stored next to it). */
export const hashCode = (salt, code) => sha256Hex(`code:${salt}:${code}`);
export const hashTicketSecret = (secret) => sha256Hex(`ticket:${secret}`);

/** Constant-time comparison of two equal-length hex strings (different lengths are never equal). */
export function timingSafeHex(a, b) {
  const x = String(a || ''), y = String(b || '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function sixDigits() {
  // Rejection sampling: no modulo bias.
  const limit = 4294967296 - (4294967296 % 1000000);
  for (;;) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0];
    if (n < limit) return String(n % 1000000).padStart(6, '0');
  }
}

const GENERIC_CODE_ERROR = 'That code is not valid or has expired. Please request a new one.';
const TICKET_ERROR = 'Please verify your e-mail address first.';

async function hit(db, key, limit, message) {
  let h;
  try { h = await throttleHit(db, key, limit); } catch { throw err('Service temporarily unavailable', 503, { code: 'THROTTLE_UNAVAILABLE' }); } // fail closed
  if (h.limited) throw err(message, 429, { code: 'RATE_LIMITED', retryAfter: h.retryAfter });
}

/**
 * Send a verification code. Same reply for a known and an unknown address. Needs a solved captcha, always.
 * params: { portal, email, ip, ipHash, captchaToken, fetchImpl, now }. Returns { ok: true, resendAfter }.
 */
export async function sendCode(db, env, params) {
  const { portal, ip, captchaToken, fetchImpl } = params || {};
  const email = String(params?.email || '').trim().toLowerCase();
  if (!portal || portal.type !== 'OPEN_PORTAL') throw err('This link is invalid', 404, { lookupFailed: true });
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) throw err('Please enter a valid e-mail address.', 400, { code: 'EMAIL_INVALID' });
  if (!turnstileConfigured(env)) throw err('Requests are paused for maintenance. Please try again later.', 503, { code: 'CAPTCHA_UNAVAILABLE' });
  const v = await verifyTurnstile(env, captchaToken, ip, fetchImpl || fetch);
  if (!v.ok) {
    if (v.reason === 'unavailable') throw err('Requests are paused for maintenance. Please try again later.', 503, { code: 'CAPTCHA_UNAVAILABLE' });
    if (v.reason === 'missing') throw err('Please complete the verification.', 400, { code: 'CAPTCHA_REQUIRED' });
    throw err('Verification failed. Please try again.', 400, { code: 'CAPTCHA_FAILED' });
  }
  const key = await emailCheckKey(env, portal.id, email);
  const ipk = await ipKey(env, ip || 'none');
  const tooMany = 'Too many codes were requested. Please try again later.';
  await hit(db, `code-ip:${ipk}`, THROTTLE_LIMITS.codeIpHour, tooMany);
  await hit(db, `code-portal:${portal.id}`, THROTTLE_LIMITS.codePortalHour, tooMany);
  const nowMs = params?.now ?? Date.now();
  const ts = new Date(nowMs).toISOString();
  // Lazy clean-up of old rows (nothing is readable in them anyway).
  if (Math.random() < 0.05) {
    db.prepare('DELETE FROM redemption_email_checks WHERE created_at < ?1').bind(new Date(nowMs - CLEANUP_AFTER_MS).toISOString()).run().catch(() => {});
  }
  // Within the resend gap nothing new is sent; the answer is the same.
  const last = await db.prepare(`SELECT resend_at FROM redemption_email_checks WHERE portal_id = ?1 AND email_key = ?2
    ORDER BY created_at DESC LIMIT 1`).bind(portal.id, key).first();
  if (last?.resend_at && last.resend_at > ts) {
    return { ok: true, resendAfter: Math.max(1, Math.ceil((Date.parse(last.resend_at) - nowMs) / 1000)) };
  }
  // The per-address limit counts codes that are really sent (a click inside the resend gap sends nothing).
  await hit(db, `code-addr:${key}`, THROTTLE_LIMITS.codeAddrDay, tooMany);
  if (!mailConfigured(env)) throw err('We could not send the code right now. Please try again later.', 503, { code: 'MAIL_UNAVAILABLE' });
  const code = sixDigits();
  const salt = randomHex(16);
  const id = `EC-${randomHex(12)}`;
  // A new code replaces older codes that were never confirmed; a confirmed, unused ticket stays valid until it expires.
  await db.prepare('DELETE FROM redemption_email_checks WHERE portal_id = ?1 AND email_key = ?2 AND ticket_hash IS NULL').bind(portal.id, key).run();
  await db.prepare(`INSERT INTO redemption_email_checks
    (id, portal_id, email_key, code_hash, salt, expires_at, tries, resend_at, created_at) VALUES (?1,?2,?3,?4,?5,?6,0,?7,?8)`).bind(
    id, portal.id, key, await hashCode(salt, code), salt, new Date(nowMs + CODE_TTL_MS).toISOString(),
    new Date(nowMs + CODE_RESEND_MS).toISOString(), ts).run();
  const sent = await sendCodeMail(db, env, { to: email, code, signoff: portal.signoff || '', fetchImpl });
  if (sent.status !== 'sent') {
    await db.prepare('DELETE FROM redemption_email_checks WHERE id = ?1').bind(id).run();
    throw err('We could not send the code right now. Please try again later.', 503, { code: 'MAIL_UNAVAILABLE' });
  }
  return { ok: true, resendAfter: CODE_RESEND_MS / 1000 };
}

/**
 * Check a code. A right code returns a single-use ticket tied to this address and campaign (valid 60 minutes).
 * Every wrong, expired or exhausted attempt gets the same message.
 * params: { portal, email, code, ip, now }. Returns { ok: true, ticket, expiresInMinutes }.
 */
export async function verifyCode(db, env, params) {
  const { portal, ip } = params || {};
  const email = String(params?.email || '').trim().toLowerCase();
  const code = String(params?.code || '').trim();
  if (!portal || portal.type !== 'OPEN_PORTAL') throw err('This link is invalid', 404, { lookupFailed: true });
  await hit(db, `verify-ip:${await ipKey(env, ip || 'none')}`, THROTTLE_LIMITS.verifyIpHour, 'Too many attempts. Please try again later.');
  const invalid = () => err(GENERIC_CODE_ERROR, 400, { code: 'CODE_INVALID' });
  if (!EMAIL_RE.test(email) || email.length > 254 || !/^\d{6}$/.test(code)) throw invalid();
  const key = await emailCheckKey(env, portal.id, email);
  const nowMs = params?.now ?? Date.now();
  const ts = new Date(nowMs).toISOString();
  const row = await db.prepare(`SELECT id, code_hash, salt FROM redemption_email_checks
    WHERE portal_id = ?1 AND email_key = ?2 AND ticket_hash IS NULL AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1`).bind(portal.id, key).first();
  if (!row) throw invalid();
  // One try is spent before the comparison, so parallel guesses cannot exceed the limit.
  const spent = await rdxBind(db, `UPDATE redemption_email_checks SET tries = tries + 1
    WHERE id = ?1 AND tries < ?2 AND expires_at > ?3 AND ticket_hash IS NULL`, [row.id, CODE_MAX_TRIES, ts]).run();
  if (!Number(spent?.meta?.changes)) throw invalid();
  if (!timingSafeHex(await hashCode(row.salt, code), row.code_hash)) throw invalid();
  const secret = randomHex(24);
  const ticketExpires = new Date(nowMs + TICKET_TTL_MS).toISOString();
  const set = await rdxBind(db, `UPDATE redemption_email_checks SET ticket_hash = ?2, ticket_expires_at = ?3
    WHERE id = ?1 AND ticket_hash IS NULL`, [row.id, await hashTicketSecret(secret), ticketExpires]).run();
  if (!Number(set?.meta?.changes)) throw invalid();
  return { ok: true, ticket: `${row.id}.${secret}`, expiresInMinutes: TICKET_TTL_MS / 60000 };
}

/**
 * Look the ticket up before any stock work. The ticket must be unused, unexpired and tied to this campaign and address.
 * Returns { id, ticketHash, key, verifiedAt }; throws 403 with one generic message otherwise.
 */
export async function checkTicket(db, env, { portal, email, ticket, now }) {
  const bad = () => err(TICKET_ERROR, 403, { code: 'TICKET_INVALID' });
  const m = /^(EC-[a-f0-9]{24})\.([a-f0-9]{48})$/.exec(String(ticket || ''));
  if (!m) throw bad();
  const key = await emailCheckKey(env, portal.id, email);
  const ticketHash = await hashTicketSecret(m[2]);
  const ts = new Date(now ?? Date.now()).toISOString();
  const row = await db.prepare(`SELECT id, ticket_hash, ticket_expires_at FROM redemption_email_checks
    WHERE id = ?1 AND portal_id = ?2 AND email_key = ?3 AND consumed_at IS NULL AND ticket_expires_at > ?4`).bind(m[1], portal.id, key, ts).first();
  if (!row || !timingSafeHex(row.ticket_hash, ticketHash)) throw bad();
  return { id: row.id, ticketHash, key, verifiedAt: new Date(Date.parse(row.ticket_expires_at) - TICKET_TTL_MS).toISOString() };
}

/**
 * The two statements that go FIRST in the submit batch: a guard (the ticket is still valid for this campaign and address) and
 * the consumption. If a later statement fails the whole batch rolls back and the ticket stays usable.
 */
export function ticketStatements(db, { id, ticketHash, key, portalId, now }) {
  return [
    guardStmt(db, `EXISTS (SELECT 1 FROM redemption_email_checks WHERE id = ?1 AND portal_id = ?2 AND email_key = ?3
      AND ticket_hash = ?4 AND consumed_at IS NULL AND ticket_expires_at > ?5)`, [id, portalId, key, ticketHash, now]),
    rdxBind(db, 'UPDATE redemption_email_checks SET consumed_at = ?2 WHERE id = ?1 AND consumed_at IS NULL', [id, now]),
  ];
}
