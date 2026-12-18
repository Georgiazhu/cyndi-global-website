// /api/public/redeem — no-login redemption endpoints for M3 Personal links and M4 Open portal
// (HRT spec §5.2). Anonymous by design (do NOT add login); hardened instead:
//   same-origin POST only, JSON only, 16 KB cap, D1 throttles (per IP burst + hour, failed lookups,
//   page loads, per portal), Turnstile for open portals, idempotency key, no prices, no stock numbers.
//  GET  ?token=<64 hex> | ?open=<48 hex> | ?track=<32 hex> | ?preview=<64 hex>   (preview: a member's 7-day preview link; writes nothing)
//  POST { token | open | preview, contact:{name,email}, shipping:{...}, items:[{productId,colorId,size,qty}],
//         idemKey, ticket? }                      submit (a Public link needs the ticket from verifyCode)
//  POST { action:'sendCode', open, email, captchaToken }     e-mail a 6-digit code (same reply for any address)
//  POST { action:'verifyCode', open, email, code }           -> { ticket } (single use, tied to the address and campaign)
//  POST { action:'cancel', track }                           the requester withdraws a request that is still waiting
import { json } from '../../_lib/auth.js';
import {
  cancelByRequester, confirmEmailCode, ensureRedemptionSchema, getPublicRedemption, requestEmailCode, submitRedemption, trackRedemption,
} from '../../_lib/redemption.js';
import {
  INVITE_TOKEN_RE, OPEN_TOKEN_RE, TRACK_TOKEN_RE, THROTTLE_LIMITS,
  clientIp, ipAuditHash, ipKey, readCappedJson, sameOriginOk, throttleHit, throttlePeek,
} from '../../_lib/public-guard.js';
import { mailBaseUrl } from '../../_lib/redemption-mail.js';
import { PREVIEW_TOKEN_RE } from '../../_lib/redemption-preview.js';

const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const reply = (data, status = 200, extra = {}) => json(data, status, { ...HEADERS, ...extra });
const tooMany = (retryAfter = 60) => reply({ error: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' }, 429,
  { 'Retry-After': String(Math.max(1, Number(retryAfter) || 60)) });

// Only errors raised by the app itself (they carry .status) show their message and code; anything else
// (a database or runtime error) is reported as a generic failure so SQL text never reaches the public.
function errorReply(e, label) {
  const status = Number(e?.status) || 500;
  const app = Number.isFinite(Number(e?.status)) && !!e?.status;
  if (status >= 500) console.error(label, String(e?.message || e).slice(0, 160));
  const expose = app && (status < 500 || !!e.code);
  const extra = app && e?.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {};
  return reply({
    error: expose ? (e.message || 'Request failed') : 'Could not complete the request',
    code: app ? (e.code || undefined) : undefined,
    shortages: app ? (e.shortages || undefined) : undefined,
    saved: app && e.code === 'REQUEST_CONFLICT' ? e.saved : undefined,
    field: app && e.code === 'TOO_LONG' ? e.field : undefined,
  }, status, extra);
}

export async function onRequestGet({ request, env, waitUntil }) {
  if (!env.DB) return reply({ error: 'Service unavailable' }, 503);
  const ip = clientIp(request);
  if (!ip) return reply({ error: 'Service unavailable' }, 503);
  const url = new URL(request.url);
  const token = String(url.searchParams.get('token') || '');
  const open = String(url.searchParams.get('open') || '');
  const track = String(url.searchParams.get('track') || '');
  const preview = String(url.searchParams.get('preview') || '');
  if (!token && !open && !track && !preview) return reply({ error: 'A link is required' }, 400);
  if ([token, open, track, preview].filter(Boolean).length > 1) return reply({ error: 'Invalid request' }, 400);
  try {
    await ensureRedemptionSchema(env.DB);
    const key = await ipKey(env, ip);
    // Too many unknown links from one address: stop guessing (checked before any lookup).
    try {
      if (await throttlePeek(env.DB, `fail:${key}`, THROTTLE_LIMITS.failedLookup.windowSec) >= THROTTLE_LIMITS.failedLookup.limit) {
        return tooMany(THROTTLE_LIMITS.failedLookup.windowSec);
      }
      const cfg = track ? THROTTLE_LIMITS.track : THROTTLE_LIMITS.get;
      const hit = await throttleHit(env.DB, `${track ? 'track' : 'get'}:${key}`, cfg);
      if (hit.limited) return tooMany(hit.retryAfter);
    } catch { /* page loads fail open: the link itself is the secret */ }
    try {
      if (track) {
        if (!TRACK_TOKEN_RE.test(track)) throw Object.assign(new Error('This tracking link is invalid'), { status: 404, lookupFailed: true });
        return reply(await trackRedemption(env.DB, track));
      }
      if (preview && !PREVIEW_TOKEN_RE.test(preview)) throw Object.assign(new Error('This page is not available.'), { status: 404, lookupFailed: true });
      if (token && !INVITE_TOKEN_RE.test(token)) throw Object.assign(new Error('This link is invalid'), { status: 404, lookupFailed: true });
      if (!token && !preview && !OPEN_TOKEN_RE.test(open)) throw Object.assign(new Error('This link is invalid'), { status: 404, lookupFailed: true });
      return reply(await getPublicRedemption(env.DB, { token, open, preview }, env, { waitUntil, baseUrl: mailBaseUrl(env, request.url) }));
    } catch (e) {
      if (e?.lookupFailed) await throttleHit(env.DB, `fail:${key}`, THROTTLE_LIMITS.failedLookup).catch(() => {});
      throw e;
    }
  } catch (e) {
    return errorReply(e, 'public redeem GET:');
  }
}

export async function onRequestPost({ request, env, waitUntil }) {
  if (!env.DB) return reply({ error: 'Service unavailable' }, 503);
  if (!sameOriginOk(request)) return reply({ error: 'Cross-origin requests are not allowed' }, 403);
  const ip = clientIp(request);
  if (!ip) return reply({ error: 'Service unavailable' }, 503);
  try {
    await ensureRedemptionSchema(env.DB);
    const key = await ipKey(env, ip);
    // Throttle first (every POST counts, valid or not), then parse. A broken throttle table fails closed.
    // Anti-abuse is wanted for a preview POST too, so these counters are written before the body is read. They are the ONLY
    // thing a preview submit writes (no order, claim, invite, stock, audit or mail row): counts per address, no personal data.
    try {
      const burst = await throttleHit(env.DB, `post-burst:${key}`, THROTTLE_LIMITS.burst);
      if (burst.limited) return tooMany(burst.retryAfter);
      const hour = await throttleHit(env.DB, `post-hour:${key}`, THROTTLE_LIMITS.hour);
      if (hour.limited) return tooMany(hour.retryAfter);
      if (await throttlePeek(env.DB, `fail:${key}`, THROTTLE_LIMITS.failedLookup.windowSec) >= THROTTLE_LIMITS.failedLookup.limit) {
        return tooMany(THROTTLE_LIMITS.failedLookup.windowSec);
      }
    } catch {
      return reply({ error: 'Service temporarily unavailable' }, 503);
    }
    const parsed = await readCappedJson(request);
    if (parsed.error) return reply({ error: parsed.error }, parsed.status);
    const body = parsed.body;
    const action = body.action == null ? '' : body.action;
    if (typeof action !== 'string') return reply({ error: 'Invalid request' }, 400);
    if (action) {
      const str = (v) => v == null || typeof v === 'string';
      if (!['sendCode', 'verifyCode', 'cancel'].includes(action) || ![body.open, body.email, body.code, body.captchaToken, body.track].every(str)) {
        return reply({ error: 'Invalid request' }, 400);
      }
      try {
        let result;
        if (action === 'cancel') {
          result = await cancelByRequester(env.DB, env, { trackToken: body.track, waitUntil, baseUrl: mailBaseUrl(env, request.url) });
        } else {
          const open = body.open || '';
          if (!OPEN_TOKEN_RE.test(open)) throw Object.assign(new Error('This link is invalid'), { status: 404, lookupFailed: true });
          result = action === 'sendCode'
            ? await requestEmailCode(env.DB, env, { open, email: body.email, captchaToken: body.captchaToken, ip })
            : await confirmEmailCode(env.DB, env, { open, email: body.email, code: body.code, ip });
        }
        return reply(result);
      } catch (e) {
        if (e?.lookupFailed) await throttleHit(env.DB, `fail:${key}`, THROTTLE_LIMITS.failedLookup).catch(() => {});
        throw e;
      }
    }
    const token = typeof body.token === 'string' ? body.token : '';
    const open = typeof body.open === 'string' ? body.open : '';
    if (body.preview != null && typeof body.preview !== 'string') return reply({ error: 'Invalid request' }, 400);
    const preview = typeof body.preview === 'string' ? body.preview : '';
    if (!token && !open && !preview) return reply({ error: 'A link is required' }, 400);
    if ([token, open, preview].filter(Boolean).length > 1) return reply({ error: 'Invalid request' }, 400);
    const notObject = (v) => v != null && (typeof v !== 'object' || Array.isArray(v));
    if (notObject(body.contact) || notObject(body.shipping)) return reply({ error: 'Invalid request' }, 400);
    if (body.items != null && !Array.isArray(body.items)) return reply({ error: 'Invalid request' }, 400);
    if (body.idemKey != null && typeof body.idemKey !== 'string') return reply({ error: 'Invalid request' }, 400);
    if (body.captchaToken != null && typeof body.captchaToken !== 'string') return reply({ error: 'Invalid request' }, 400);
    if (body.ticket != null && typeof body.ticket !== 'string') return reply({ error: 'Invalid request' }, 400);
    try {
      const result = await submitRedemption(env.DB, env, {
        token, open, preview,
        contact: body.contact,
        shipping: body.shipping,
        items: body.items,
        idemKey: body.idemKey,
        captchaToken: body.captchaToken,
        ticket: body.ticket,
        ip,
        ipHash: await ipAuditHash(env, ip),
        waitUntil,
        baseUrl: mailBaseUrl(env, request.url),
      });
      return reply(result, result.preview ? 200 : (result.replayed ? 200 : 201));
    } catch (e) {
      if (e?.lookupFailed) await throttleHit(env.DB, `fail:${key}`, THROTTLE_LIMITS.failedLookup).catch(() => {});
      throw e;
    }
  } catch (e) {
    return errorReply(e, 'public redeem POST:');
  }
}
