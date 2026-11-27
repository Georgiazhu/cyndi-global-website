// Authorization for the client tier (user-permission-design.md §5.1) and the Cyndi admin entry point.
//
//   requireClientCapability(request, env, cap)  -> { customer, clientId, role, caps, shared, membership }
//   requireCyndiAdmin(request, env)             -> { username }
//
// Both throw AuthError (status, code) on failure; endpoints turn it into a response with authErrorResponse().
//   401 UNAUTHENTICATED  no session, bad signature, expired, wrong audience, account disabled, or a cookie
//                        issued before customers.sessions_valid_after
//   403 NO_MEMBERSHIP    no client_users row (every public sign-up lands here)
//   403 MEMBER_DISABLED  member disabled, client_shared past expires_at, or clients.status <> 'active'
//   403 NO_CAPABILITY    the role does not have the capability
//
// The membership row is read from the database on EVERY request: the cookie carries no role, so a role
// change or a deactivation applies to the very next request. clientId comes from that row, never from the
// request body, query string or cookie. Customer endpoints read only customer_session; admin endpoints
// read only logistics_admin.
import { getAdminSecret, json, readSession } from './auth.js';
import { ANY_MEMBER, capsForRole, isCapability, isRole } from './capabilities.js';
import { userExpiryAuditWrite } from './client-audit.js';
import { NOT_CONFIGURED_ERROR, customerSessionsConfigured, readCustomerSession } from './customer-auth.js';
import { ensureTenancyColumns, ensureTenancySchema } from './tenancy-schema.js';
export class AuthError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
  }
}
const MESSAGES = {
  UNAUTHENTICATED: 'Please sign in',
  NO_MEMBERSHIP: 'This account is not linked to a company yet',
  MEMBER_DISABLED: 'Access has been disabled',
  NO_CAPABILITY: 'You do not have permission to do this',
  NOT_CONFIGURED: NOT_CONFIGURED_ERROR,
  NO_DATABASE: 'Database binding is not configured',
};
const fail = (status, code) => new AuthError(status, code, MESSAGES[code]);
/** Headers for every client-tier response: private, never cached, same origin only (no CORS). */
export const CLIENT_NO_STORE = Object.freeze({ 'Cache-Control': 'private, no-store', Vary: 'Cookie' });
/** Turn a thrown AuthError into a JSON response. Anything else is logged (no details to the caller) as a 500. */
export function authErrorResponse(e, headers = CLIENT_NO_STORE) {
  if (!(e instanceof AuthError)) {
    console.error('client auth failure:', String(e?.message || e).slice(0, 160));
    return json({ error: 'Service error', code: 'SERVER_ERROR' }, 500, headers);
  }
  return json({ error: e.message, code: e.code }, e.status, headers);
}
const MEMBERSHIP_SQL = `SELECT u.customer_id, u.client_id, u.role, u.status, u.expires_at,
    cl.code AS client_code, cl.name AS client_name, cl.status AS client_status
  FROM client_users u JOIN clients cl ON cl.id = u.client_id
  WHERE u.customer_id = ?1`;
/** True when a membership row may act right now (active, not expired, client active, known role). */
export function membershipIsLive(row, nowMs = Date.now()) {
  if (!row || row.status !== 'active' || row.client_status !== 'active' || !isRole(row.role)) return false;
  if (row.expires_at != null && row.expires_at !== '') {
    const t = Date.parse(row.expires_at);
    if (!Number.isFinite(t) || t <= nowMs) return false; // an unreadable expiry fails closed
  }
  return true;
}
/**
 * First line of every client-tier endpoint. `cap` is a capability name, or ANY_MEMBER for endpoints that
 * every active member may call. An unknown capability name is a programming error and denies everything.
 */
export async function requireClientCapability(request, env, cap) {
  if (cap !== ANY_MEMBER && !isCapability(cap)) throw new Error(`requireClientCapability: unknown capability ${String(cap)}`);
  if (!env || !env.DB) throw fail(503, 'NO_DATABASE');
  if (!customerSessionsConfigured(env)) throw fail(503, 'NOT_CONFIGURED');
  const session = await readCustomerSession(request, env);
  if (!session.customer) throw fail(401, 'UNAUTHENTICATED');
  const customer = session.customer;
  await ensureTenancySchema(env.DB);
  await ensureTenancyColumns(env.DB);
  const row = await env.DB.prepare(MEMBERSHIP_SQL).bind(customer.id).first();
  if (!row) throw fail(403, 'NO_MEMBERSHIP');
  if (!membershipIsLive(row)) {
    await userExpiryAuditWrite(env.DB, row); // member.expire, once per expiry date (best effort)
    throw fail(403, 'MEMBER_DISABLED');
  }
  const caps = capsForRole(row.role);
  if (cap !== ANY_MEMBER && !caps.has(cap)) throw fail(403, 'NO_CAPABILITY');
  return {
    customer,
    clientId: Number(row.client_id),
    role: row.role,
    caps,
    shared: row.role === 'client_shared',
    membership: {
      clientCode: row.client_code,
      clientName: row.client_name,
      expiresAt: row.expires_at || null,
    },
  };
}
/**
 * For the few endpoints that serve both anonymous or non-member shop customers and company members
 * (/api/orders*): the member context when the caller is a live member, otherwise null (never throws for
 * 401 / 403). Authorization decisions are still made from ctx.caps and ctx.clientId by the caller.
 */
export async function clientContextOrNull(request, env) {
  try {
    return await requireClientCapability(request, env, ANY_MEMBER);
  } catch (e) {
    if (e instanceof AuthError && (e.status === 401 || e.status === 403)) return null;
    throw e;
  }
}
/**
 * Cyndi admin identity. Reads only the logistics_admin cookie. When active admin_users rows exist the
 * user named in the cookie must still exist and be active (a disabled admin loses access on the next
 * request, not after the 8 hour cookie); without admin_users rows the legacy single-password mode is kept.
 * Tiering (owner / staff / warehouse) would be added here, as one more column read.
 */
export async function requireCyndiAdmin(request, env) {
  if (!env || !env.DB) throw fail(503, 'NO_DATABASE');
  const session = await readSession(request, await getAdminSecret(env));
  if (!session) throw fail(401, 'UNAUTHENTICATED');
  const username = String(session.username || 'admin');
  let active = 0;
  try {
    const cnt = await env.DB.prepare("SELECT COUNT(*) AS n FROM admin_users WHERE status = 'active'").first();
    active = Number(cnt?.n) || 0;
  } catch { active = 0; } // no admin_users table: legacy mode
  if (active > 0) {
    const row = await env.DB.prepare("SELECT username FROM admin_users WHERE username = ?1 AND status = 'active'").bind(username).first();
    if (!row) throw fail(401, 'UNAUTHENTICATED');
  }
  return { username };
}
