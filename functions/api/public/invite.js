// /api/public/invite — the invited person, no login (user-permission-design.md §4.5 points 4-5). Anonymous by design: do NOT add
// a session check. Hardened instead:
//   GET  ?t=<64 hex>   -> { valid, kind, company, email (masked), expiresAt } or 410. Changes nothing, so a mail scanner that
//                         opens the link does not use it up.
//   POST { token, password, displayName? } -> sets the password, creates or re-uses the account, makes the person a member,
//                         starts a session. Same origin only, JSON only, 4 KB cap, per-address limits (429), fail closed
//                         without a caller address (503). Single use: a second POST with the same token gets 410.
// Unknown, used, revoked, expired and disabled-company tokens all give the same 410 answer. The token is never echoed.
import { json } from '../../_lib/auth.js';
import { throttleResponse } from '../../_lib/auth-throttle.js';
import { acceptInvite, inviteThrottle, previewInvite, userErrorBody } from '../../_lib/client-users.js';
import { NOT_CONFIGURED_ERROR, customerSessionsConfigured, jsonWithCookies } from '../../_lib/customer-auth.js';
import { readCappedJson, sameOriginOk } from '../../_lib/public-guard.js';

const MAX_BODY_BYTES = 4 * 1024;
const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const reply = (data, status = 200, extra = {}) => json(data, status, { ...HEADERS, ...extra });

export async function onRequestGet({ request, env }) {
  if (!env.DB) return reply({ error: 'Service unavailable' }, 503);
  const verdict = await inviteThrottle(env, request, true);
  if (verdict) return throttleResponse(json, verdict, HEADERS);
  try {
    const token = String(new URL(request.url).searchParams.get('t') || '');
    return reply(await previewInvite(env.DB, token));
  } catch (e) {
    const { status, body, headers } = userErrorBody(e);
    return reply(status === 410 ? { valid: false, ...body } : body, status, headers);
  }
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return reply({ error: 'Service unavailable' }, 503);
  if (!sameOriginOk(request)) return reply({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403);
  const verdict = await inviteThrottle(env, request, false);
  if (verdict) return throttleResponse(json, verdict, HEADERS);
  if (!customerSessionsConfigured(env)) return reply({ error: NOT_CONFIGURED_ERROR }, 503);
  const parsed = await readCappedJson(request, MAX_BODY_BYTES);
  if (parsed.error) return reply({ error: parsed.error }, parsed.status);
  const { token, password, displayName } = parsed.body;
  if (typeof token !== 'string' || typeof password !== 'string') return reply({ error: 'token and password are required', code: 'INVALID_INPUT' }, 400);
  if (displayName !== undefined && displayName !== null && typeof displayName !== 'string') return reply({ error: 'displayName must be text', code: 'INVALID_NAME' }, 400);
  try {
    const done = await acceptInvite(env, request, { token, password, displayName });
    return jsonWithCookies({ ok: true, company: done.clientName, redirect: '/portal/dashboard/' }, 200, HEADERS, [done.setCookie]);
  } catch (e) {
    const { status, body, headers } = userErrorBody(e);
    return reply(body, status, headers);
  }
}
