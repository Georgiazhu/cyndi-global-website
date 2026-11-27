import { json } from '../../_lib/auth.js';
import { AUTH_LIMITS, authThrottle, throttleResponse } from '../../_lib/auth-throttle.js';
import { clientContextOrNull } from '../../_lib/client-auth.js';
import { noteSharedLogin } from '../../_lib/client-users.js';
import { ROLE_LABELS } from '../../_lib/capabilities.js';
import {
  NOT_CONFIGURED_ERROR,
  authenticateCustomer,
  clearCookie,
  clearLegacyShowcaseCookie,
  createCustomerSession,
  customerSessionsConfigured,
  jsonWithCookies,
  publicUser,
  readCustomerSession,
  sessionCookie,
} from '../../_lib/customer-auth.js';

/**
 * /api/showcase/auth — Showcase sign-in, backed by the same customer accounts as the Portal.
 *  POST   { username | email | identifier, password } -> same login as /api/login.
 *  GET    -> { authenticated, user, showcaseAccess, member, role, capabilities }  (summary of /api/client/me)
 *  DELETE -> clears the customer cookie (and the legacy showcase_gate_session cookie).
 *
 * The Showcase is for company members: the catalogue endpoints need a live client_users row
 * (capability catalog.view). Signing in alone grants nothing.
 */

const PRIVATE = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ error: 'Database binding is not configured' }, 503, PRIVATE);
  if (!customerSessionsConfigured(env)) return json({ error: NOT_CONFIGURED_ERROR }, 503, PRIVATE);

  const body = await request.json().catch(() => ({}));
  const identifier = String((body && (body.identifier || body.username || body.email)) || '').trim();
  const password = body && typeof body.password === 'string' ? body.password : '';
  const verdict = await authThrottle(env, request, 'login', [['ip', AUTH_LIMITS.loginIp], ['id', AUTH_LIMITS.loginId, identifier]]);
  if (verdict) return throttleResponse(json, verdict, PRIVATE);

  const result = await authenticateCustomer(env, identifier, password);
  // Wrong credentials (whether or not the account exists) always look the same.
  if (result.status === 'invalid') return json({ error: 'Incorrect email/username or password' }, 401, PRIVATE);
  if (result.status === 'disabled') return json({ error: 'Account is disabled' }, 403, PRIVATE);

  await noteSharedLogin(env, request, result.customer.id); // shared.login audit row for the transitional shared account
  const token = await createCustomerSession(env, result.customer.id);
  return jsonWithCookies(
    { ok: true, user: publicUser(result.customer) },
    200,
    PRIVATE,
    [sessionCookie(token, request), clearLegacyShowcaseCookie(request)]
  );
}

export async function onRequestGet({ request, env }) {
  if (!env.DB) return json({ authenticated: false, error: 'Database binding is not configured' }, 503, PRIVATE);
  const session = await readCustomerSession(request, env);
  if (!session.configured) return json({ authenticated: false, error: NOT_CONFIGURED_ERROR }, 503, PRIVATE);
  if (!session.customer) return json({ authenticated: false, showcaseAccess: false }, 200, PRIVATE);
  // Signed in, but the Showcase is for company members only: an account without a live membership (every
  // public sign-up) gets member:false and no capability. The answer never depends on customers.showcase_access.
  const ctx = await clientContextOrNull(request, env);
  return json({
    authenticated: true,
    user: publicUser(session.customer),
    showcaseAccess: !!ctx && ctx.caps.has('catalog.view'),
    member: !!ctx,
    role: ctx ? ctx.role : null,
    roleLabel: ctx ? ROLE_LABELS[ctx.role] : null,
    capabilities: ctx ? [...ctx.caps].sort() : [],
  }, 200, PRIVATE);
}
export async function onRequestDelete({ request }) {
  return jsonWithCookies({ ok: true }, 200, PRIVATE, [clearCookie(request), clearLegacyShowcaseCookie(request)]);
}
