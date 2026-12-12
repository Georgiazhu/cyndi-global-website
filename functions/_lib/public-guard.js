// Guards for the public, unauthenticated redemption endpoint: caller IP, same-origin check,
// capped JSON body, D1-backed throttling, Turnstile verification. No PII is ever logged here.

export const THROTTLE_LIMITS = {
  burst: { limit: 5, windowSec: 60 },            // POSTs per IP per minute (counted before parsing)
  hour: { limit: 30, windowSec: 3600 },          // POSTs per IP per hour
  portalHour: { limit: 60, windowSec: 3600 },    // submissions per open portal per hour
  failedLookup: { limit: 10, windowSec: 600 },   // unknown / malformed links per IP
  get: { limit: 120, windowSec: 600 },           // page loads per IP
  track: { limit: 60, windowSec: 3600 },         // tracking lookups per IP
  codeIpHour: { limit: 5, windowSec: 3600 },     // verification codes sent per IP per hour
  codeAddrDay: { limit: 3, windowSec: 86400 },   // verification codes per address and campaign per day
  codePortalHour: { limit: 100, windowSec: 3600 }, // verification codes per campaign per hour
  verifyIpHour: { limit: 30, windowSec: 3600 },  // code checks per IP per hour
};
export const PUBLIC_MAX_BODY_BYTES = 16 * 1024;
export const INVITE_TOKEN_RE = /^[a-f0-9]{64}$/;
export const OPEN_TOKEN_RE = /^[a-f0-9]{48}$/;
export const TRACK_TOKEN_RE = /^[a-f0-9]{32}$/;
export const IDEM_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const encoder = new TextEncoder();
const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(value) {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(String(value)))));
}

async function hmacHex(value, secret) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(String(value)))));
}

/**
 * The caller IP comes from Cloudflare's CF-Connecting-IP only (X-Forwarded-For is client controlled).
 * Without it the request is refused, except on loopback hosts used for local development.
 */
export function clientIp(request) {
  const cf = (request.headers.get('CF-Connecting-IP') || '').trim().slice(0, 64);
  if (cf) return cf;
  try {
    const host = new URL(request.url).hostname;
    if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]') return 'local';
  } catch { /* fall through */ }
  return null;
}

/** Keyed hash of the IP for throttle keys. With AUDIT_IP_SECRET it is an HMAC, else a truncated SHA-256. */
export async function ipKey(env, ip) {
  const secret = env?.AUDIT_IP_SECRET;
  const full = secret ? await hmacHex(`ip:${ip}`, secret) : await sha256Hex(`ip:${ip}`);
  return full.slice(0, 32);
}

/** Keyed hash for values that must not be stored readable (an e-mail check key). HMAC with AUDIT_IP_SECRET, else a plain SHA-256. */
export async function keyedHash(env, label, value) {
  const input = `${label}:${value}`;
  const secret = env?.AUDIT_IP_SECRET;
  return (secret ? await hmacHex(input, secret) : await sha256Hex(input)).slice(0, 48);
}

/** IP hash stored on claims/audit rows. NULL when AUDIT_IP_SECRET is not set (never an unkeyed hash). */
export async function ipAuditHash(env, ip) {
  if (!env?.AUDIT_IP_SECRET || !ip) return null;
  return (await hmacHex(`ip:${ip}`, env.AUDIT_IP_SECRET)).slice(0, 32);
}

/** Browsers always send Origin on cross-site POSTs. A present Origin must equal the request origin. */
export function sameOriginOk(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // non-browser client (curl, server side); JSON content type is still required
  try { return origin === new URL(request.url).origin; } catch { return false; }
}

/** Read a JSON object body with a hard size cap and a content-type check. */
export async function readCappedJson(request, maxBytes = PUBLIC_MAX_BODY_BYTES) {
  const type = (request.headers.get('Content-Type') || '').toLowerCase();
  if (!type.startsWith('application/json')) return { error: 'Content-Type must be application/json', status: 415 };
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > maxBytes) return { error: 'Request body too large', status: 413 };
  const raw = await request.text();
  if (raw.length > maxBytes || encoder.encode(raw).length > maxBytes) return { error: 'Request body too large', status: 413 };
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Invalid JSON body', status: 400 };
    return { body };
  } catch {
    return { error: 'Invalid JSON body', status: 400 };
  }
}

// ---- D1 fixed-window throttle ---------------------------------------------------------------

function windowStart(windowSec, nowMs = Date.now()) {
  return Math.floor(nowMs / 1000 / windowSec) * windowSec;
}

/**
 * Count one hit for `key` in the current window. Returns {count, limited, retryAfter}.
 * `limited` is true when the count (including this hit) exceeds `limit`.
 * Throws when the table is unavailable; callers decide whether to fail closed or open.
 */
export async function throttleHit(db, key, { limit, windowSec }, nowMs = Date.now()) {
  const ws = windowStart(windowSec, nowMs);
  const row = await db.prepare(`INSERT INTO redemption_throttle (key, window_start, count) VALUES (?1, ?2, 1)
    ON CONFLICT(key, window_start) DO UPDATE SET count = count + 1 RETURNING count`).bind(key, ws).first();
  const count = Number(row?.count) || 1;
  if (Math.random() < 0.01) {
    // Housekeeping: drop windows older than two days (counts only, no personal data).
    db.prepare('DELETE FROM redemption_throttle WHERE window_start < ?1').bind(ws - 172800).run().catch(() => {});
  }
  return { count, limited: count > limit, retryAfter: Math.max(1, ws + windowSec - Math.floor(nowMs / 1000)) };
}

/** Add `n` to a counter without enforcing a limit (daily mail caps). */
export async function throttleAdd(db, key, windowSec, n, nowMs = Date.now()) {
  const ws = windowStart(windowSec, nowMs);
  await db.prepare(`INSERT INTO redemption_throttle (key, window_start, count) VALUES (?1, ?2, ?3)
    ON CONFLICT(key, window_start) DO UPDATE SET count = count + ?3`).bind(key, ws, n).run();
}

/** Current count for `key` in the current window without counting a hit. */
export async function throttlePeek(db, key, windowSec, nowMs = Date.now()) {
  const row = await db.prepare('SELECT count FROM redemption_throttle WHERE key = ?1 AND window_start = ?2')
    .bind(key, windowStart(windowSec, nowMs)).first();
  return Number(row?.count) || 0;
}

// ---- Cloudflare Turnstile -----------------------------------------------------------------

export function turnstileConfigured(env) {
  return !!(env?.TURNSTILE_SITE_KEY && env?.TURNSTILE_SECRET_KEY);
}

/**
 * Verify a Turnstile token server side. Returns {ok:true} | {ok:false, reason:'missing'|'failed'|'unavailable'}.
 * An empty token never calls the network. The verify URL is a fixed constant.
 */
export async function verifyTurnstile(env, token, ip, fetchImpl = fetch) {
  if (!turnstileConfigured(env)) return { ok: false, reason: 'unavailable' };
  const t = typeof token === 'string' ? token.trim() : '';
  if (!t || t.length > 2048) return { ok: false, reason: 'missing' };
  try {
    const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: t });
    if (ip && ip !== 'local') form.set('remoteip', ip);
    const res = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    if (!res.ok) return { ok: false, reason: 'unavailable' };
    const data = await res.json().catch(() => null);
    return data && data.success === true ? { ok: true } : { ok: false, reason: 'failed' };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}
