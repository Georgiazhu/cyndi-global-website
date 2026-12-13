// User management for the client tier (user-permission-design.md §4.5, §5.3, §7.2): invitations, role changes,
// deactivation, access resets, the transitional shared account, and acceptance of an invitation.
//
// Callers (all check authorization FIRST, then call in here):
//   /api/client/users          client_admin (users.manage), scope = their own client_id from requireClientCapability
//   /api/admin/client-users    Cyndi admin (requireCyndiAdmin), any client
//   /api/public/invite         the invited person, authorized only by the one-time token
//
// Rules this file enforces:
//   - Tokens: 32 random bytes; only SHA-256(token) is stored; the plain token exists in the e-mail link and, in
//     REDEEM_MAIL_MODE=log (local only), in one console line. It is never returned by an API, never put in an
//     audit row, never logged elsewhere. Lookup is by hash and the hash is compared again in constant time.
//   - Every change is ONE db.batch(): the conditional UPDATE, guardStmt(changes() > 0) (a lost race or a failed
//     precondition rolls everything back), the side effects (sessions_valid_after) and the audit row. A change
//     that did not happen leaves no audit row.
//   - Last client_admin: the UPDATE itself carries "another active admin exists" (one conditional statement);
//     trigger 0020b is the back-stop and its error is mapped to the same LAST_ADMIN answer.
//   - client_id of every query comes from the caller's membership (client callers) and a row of another client
//     is NOT_FOUND (404), never 403.
//   - No personal data in audit rows (ids, roles, states only; invitations only as ids).
import { runOnce } from './ready-once.js';
import { ddlObjectNames, schemaPresent } from './schema-probe.js';
import { AUTH_LIMITS, authThrottle } from './auth-throttle.js';
import { guardStmt, isBatchGuardError, rdxBind } from './batch-guard.js';
import { ASSIGNABLE_ROLES, CAPABILITIES, ROLE_LABELS, capsForRole, isAssignableRole } from './capabilities.js';
import {
  INVITE_AUDIT_ENTITY, maskEmail, requestIpHash, userAuditStatement, userAuditSubqueryStatement, userAuditWrite,
} from './client-audit.js';
import {
  EMAIL_RE, UNUSABLE_PASSWORD, createCustomerSession, hashPassword, revokeSessionsStatement, sessionCookie,
} from './customer-auth.js';
import { mailSend } from './mailer.js';
import { ipKey, sha256Hex, throttleHit } from './public-guard.js';
import { RDX_TABLES_DDL } from './redemption-schema.js';
import { ensureTenancySchema } from './tenancy-schema.js';
import { tooLongMessage } from './text-limits.js';

export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;
export const SHARED_MAX_DAYS = 730;
export const INVITE_TOKEN_HEX = /^[a-f0-9]{64}$/;
const SAFE_MAIL_ADDR = /^[^@\s<>,;"'\r\n]+@[^@\s<>,;"'\r\n]+\.[^@\s<>,;"'\r\n]+$/;

export class UserError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code);
    this.name = 'UserError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
/** JSON body + status for an error thrown by this file; anything else is a generic 500 (message logged, cut). */
export function userErrorBody(e) {
  if (e instanceof UserError) {
    const headers = e.extra?.retryAfter ? { 'Retry-After': String(Math.max(1, Number(e.extra.retryAfter) || 60)) } : {};
    return { status: e.status, body: { error: e.message, code: e.code, ...(e.extra?.details || {}) }, headers };
  }
  console.error('client users failure:', String(e?.message || e).slice(0, 160));
  return { status: 500, body: { error: 'Could not complete the request', code: 'SERVER_ERROR' }, headers: {} };
}

const nowIso = (ms = Date.now()) => new Date(ms).toISOString();
const randomHex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
/** Constant-time comparison of two equal-length strings (hex digests). */
export function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---- schema support: audit_log, batch_guard, redemption_throttle come from 0019 A; created defensively ----------
const SUPPORT_DDL = RDX_TABLES_DDL.filter((sql) => /\b(batch_guard|audit_log|redemption_throttle|idx_audit_entity|idx_audit_client|idx_throttle_window)\b/.test(sql));
const supportDone = new WeakSet();
export function ensureUserSupport(db) {
  return runOnce(supportDone, db, async () => {
      await ensureTenancySchema(db);
      if (await schemaPresent(db, { objects: ddlObjectNames(SUPPORT_DDL) })) return; // one read, no DDL
      for (const sql of SUPPORT_DDL) await db.prepare(sql).run();
  });
}

// ---- input --------------------------------------------------------------------------------------------------------
export function normalizeEmail(raw) {
  if (typeof raw !== 'string') throw new UserError(400, 'INVALID_EMAIL', 'A valid email is required');
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email) || !SAFE_MAIL_ADDR.test(email)) throw new UserError(400, 'INVALID_EMAIL', 'A valid email is required');
  return email;
}
export function normalizeName(raw, label = 'Name') {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string') throw new UserError(400, 'INVALID_NAME', `${label} must be text`);
  const v = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (v.length > 60) throw new UserError(400, 'INVALID_NAME', tooLongMessage(label, 60, v.length));
  return v || null;
}
export function normalizeRole(raw) {
  if (!isAssignableRole(raw)) throw new UserError(400, 'INVALID_ROLE', `role must be one of ${ASSIGNABLE_ROLES.join(', ')}`);
  return raw;
}
export function normalizeId(raw, label = 'id') {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 2 ** 40) throw new UserError(400, 'INVALID_ID', `${label} is invalid`);
  return n;
}
/** null when the password is acceptable, else the message (same rules as set-initial-password: 8-128, one capital, one digit). */
export function passwordProblem(pw) {
  if (typeof pw !== 'string') return 'Password is required';
  if (pw.length < 8 || pw.length > 128) return 'Password must be 8-128 characters';
  if (!/[A-Z]/.test(pw)) return 'Password must include an uppercase letter';
  if (!/[0-9]/.test(pw)) return 'Password must include a number';
  return null;
}

// ---- links and mail -----------------------------------------------------------------------------------------------
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
/**
 * Origin for the link in the e-mail: REDEEM_PUBLIC_BASE_URL (a fixed site address from the environment, https
 * unless loopback). Without it only a loopback request (local development) gets a link; any other request is
 * refused rather than building a link from a request header an attacker could influence.
 */
export function inviteBaseUrl(env, request) {
  const configured = String(env?.REDEEM_PUBLIC_BASE_URL || '').trim();
  if (configured) {
    try {
      const u = new URL(configured);
      if (u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname))) return u.origin;
    } catch { /* fall through */ }
    return null;
  }
  try {
    const u = new URL(request.url);
    return LOOPBACK.has(u.hostname) ? u.origin : null;
  } catch { return null; }
}
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function inviteMessage(kind, company, link) {
  const reset = kind === 'reset';
  const subject = reset ? `Reset your access to ${company}` : `You are invited to ${company} on Cyndi Global`;
  const intro = reset
    ? `A password reset was requested for your Cyndi Global portal account at ${company}.`
    : `You have been invited to join ${company} on the Cyndi Global client portal.`;
  const text = [
    intro, '', 'Open this link to choose a password. It works once and expires in 7 days:', link, '',
    'If you were not expecting this, ignore this e-mail: nothing changes until the link is used.', '', 'Cyndi Global',
  ].join('\n');
  const html = `<div style="font-family:Arial,sans-serif;color:#1c1917;line-height:1.6;max-width:560px">
    <p>${esc(intro)}</p>
    <p style="margin:22px 0"><a href="${esc(link)}" style="background:#e07a3a;color:#fff;padding:11px 20px;border-radius:8px;text-decoration:none;display:inline-block">Choose my password</a></p>
    <p style="font-size:12px;color:#8C7B66">The link works once and expires in 7 days. If you were not expecting this, ignore this e-mail: nothing changes until the link is used.</p>
    <p style="color:#8C7B66;font-size:12px">Cyndi Global</p></div>`;
  return { subject, text, html };
}
/** Sends the invitation mail. Returns true when handed to the provider (or the local log mode). Never throws. */
async function deliverInvite(env, { to, kind, company, token, base }) {
  try {
    const link = `${base}/portal/accept-invite/?t=${token}`;
    // The one place a token may be printed: local development without a mail provider. Production must not set this.
    if (env?.REDEEM_MAIL_MODE === 'log') console.log(`invite[log] kind=${kind} link=${link}`);
    const msg = inviteMessage(kind, company, link);
    const res = await mailSend(env, { to, subject: msg.subject, text: msg.text, html: msg.html, kind: kind === 'reset' ? 'client.reset' : 'client.invite' });
    return !!res.sent;
  } catch { return false; }
}
/** Tells every active client_admin of the company that another administrator was added (spec U2). Best effort. */
async function notifyAdminAdded(env, db, clientId, company) {
  try {
    const rows = (await db.prepare(`SELECT c.email FROM client_users u JOIN customers c ON c.id = u.customer_id
      WHERE u.client_id = ?1 AND u.role = 'client_admin' AND u.status = 'active' AND c.status = 'active' LIMIT 20`).bind(clientId).all()).results || [];
    const text = `A new administrator was added to ${company} on the Cyndi Global client portal.\n\nIf you did not expect this, contact Cyndi Global.\n\nCyndi Global`;
    await Promise.allSettled(rows.map((r) => mailSend(env, {
      to: r.email, subject: `A new administrator was added to ${company}`, text,
      html: `<p>${esc(text).replace(/\n/g, '<br>')}</p>`, kind: 'client.admin_added',
    })));
  } catch { /* a missing notice must not undo the change */ }
}

// ---- who is acting ------------------------------------------------------------------------------------------------
/** Actor of a client_admin call: scoped to their client. `ctx` is what requireClientCapability returned. */
export function clientCaller(ctx, request, env) {
  return {
    kind: 'client', scopeClientId: ctx.clientId, selfId: ctx.customer.id,
    actor: { actorKind: 'client_user', actorId: String(ctx.customer.id) },
    createdBy: ['client_user', String(ctx.customer.id)], invitedBy: `client_user:${ctx.customer.id}`, request, env,
  };
}
/** Actor of a Cyndi admin call (the object requireCyndiAdmin returns): any client. */
export function adminCaller(admin, request, env) {
  return {
    kind: 'cyndi', scopeClientId: null, selfId: null,
    actor: { actorKind: 'cyndi_admin', actorId: String(admin.username) },
    createdBy: ['cyndi_admin', String(admin.username)], invitedBy: `cyndi_admin:${admin.username}`, request, env,
  };
}

// ---- helpers over rows --------------------------------------------------------------------------------------------
const OTHER_ADMIN_SQL = `EXISTS (SELECT 1 FROM client_users o JOIN customers oc ON oc.id = o.customer_id
  WHERE o.client_id = client_users.client_id AND o.role = 'client_admin' AND o.status = 'active' AND oc.status = 'active'
    AND o.customer_id <> client_users.customer_id)`;
async function loadMember(db, customerId, scopeClientId) {
  return db.prepare(`SELECT u.customer_id, u.client_id, u.role, u.status, u.expires_at, cl.name AS client_name, cl.code AS client_code,
      cl.status AS client_status, c.email, c.status AS account_status, c.display_name
    FROM client_users u JOIN clients cl ON cl.id = u.client_id JOIN customers c ON c.id = u.customer_id
    WHERE u.customer_id = ?1 AND (?2 IS NULL OR u.client_id = ?2)`).bind(customerId, scopeClientId ?? null).first();
}
async function loadClient(db, clientId) {
  const row = await db.prepare('SELECT id, code, name, status FROM clients WHERE id = ?1').bind(clientId).first();
  if (!row) throw new UserError(404, 'NOT_FOUND', 'Client not found');
  return row;
}
async function isLastActiveAdmin(db, row) {
  if (row.role !== 'client_admin' || row.status !== 'active') return false;
  const other = await db.prepare(`SELECT 1 AS x FROM client_users o JOIN customers oc ON oc.id = o.customer_id
    WHERE o.client_id = ?1 AND o.role = 'client_admin' AND o.status = 'active' AND oc.status = 'active' AND o.customer_id <> ?2 LIMIT 1`)
    .bind(row.client_id, row.customer_id).first();
  return !other;
}
/** What a failed batch means. 'guard' = a precondition (or a lost race) rolled it back; 'last_admin' = trigger 0020b. */
function failureKind(e) {
  const msg = `${String(e?.message || e || '')} ${String(e?.cause?.message || '')}`;
  if (/LAST_CLIENT_ADMIN/.test(msg)) return 'last_admin';
  if (isBatchGuardError(e)) return 'guard';
  if (/UNIQUE|PRIMARY KEY/i.test(msg)) return 'unique';
  return 'other';
}
const lastAdminError = () => new UserError(409, 'LAST_ADMIN', 'A company must keep at least one active administrator');

export function livenessOf(row, nowMs = Date.now()) {
  if (row.client_status && row.client_status !== 'active') return 'client_disabled';
  if (row.account_status && row.account_status !== 'active') return 'account_disabled';
  if (row.status !== 'active') return 'member_disabled';
  if (row.expires_at) {
    const t = Date.parse(row.expires_at);
    if (!Number.isFinite(t) || t <= nowMs) return 'expired';
  }
  return 'active';
}

// ---- reading -------------------------------------------------------------------------------------------------------
/**
 * Members and pending invitations of one client. `full` (Cyndi admin) adds e-mail addresses and the effective state;
 * a client_admin sees names and masked addresses only.
 */
export async function listClientUsers(db, clientId, { full = false } = {}) {
  await ensureUserSupport(db);
  const client = await loadClient(db, clientId);
  const rows = (await db.prepare(`SELECT u.customer_id, u.client_id, u.role, u.status, u.expires_at, u.invited_by, u.created_at,
      c.display_name, c.email, c.status AS account_status
    FROM client_users u JOIN customers c ON c.id = u.customer_id WHERE u.client_id = ?1 ORDER BY u.created_at, u.customer_id LIMIT 500`).bind(clientId).all()).results || [];
  const activeAdmins = rows.filter((r) => r.role === 'client_admin' && r.status === 'active' && r.account_status === 'active');
  const nowMs = Date.now();
  const members = rows.map((r) => {
    const shared = r.role === 'client_shared';
    const m = {
      customerId: r.customer_id, displayName: r.display_name || '', role: r.role, roleLabel: ROLE_LABELS[r.role] || r.role,
      status: r.status, shared, expiresAt: shared ? (r.expires_at || null) : null,
      lastAdmin: activeAdmins.length === 1 && activeAdmins[0].customer_id === r.customer_id,
      createdAt: r.created_at,
    };
    if (full) {
      m.email = r.email;
      m.state = livenessOf({ ...r, client_status: client.status }, nowMs);
      m.invitedBy = r.invited_by || null;
      m.capabilities = [...capsForRole(r.role)].sort();
    }
    return m;
  });
  const inv = (await db.prepare(`SELECT id, kind, email_norm, customer_id, role, display_name, status, expires_at, created_at, send_count
    FROM client_user_invites WHERE client_id = ?1 AND status = 'pending' ORDER BY id DESC LIMIT 200`).bind(clientId).all()).results || [];
  const invites = inv.map((r) => ({
    id: r.id, kind: r.kind, email: full ? r.email_norm : maskEmail(r.email_norm), displayName: r.display_name || '', role: r.role,
    roleLabel: ROLE_LABELS[r.role] || r.role, status: Date.parse(r.expires_at) <= nowMs ? 'expired' : 'pending',
    expiresAt: r.expires_at, createdAt: r.created_at, sendCount: r.send_count, customerId: r.customer_id ?? null,
  }));
  // No active, unexpired designer: mockups can then only be approved by a client admin (the Team tab says so).
  const noDesigner = !rows.some((r) => r.role === 'client_designer' && livenessOf({ ...r, client_status: client.status }, nowMs) === 'active');
  return { client: { id: client.id, code: client.code, name: client.name, status: client.status }, members, invites, noDesigner };
}
/**
 * Cyndi admin overview: every client, the members (with e-mail, effective state and capability list) and the pending
 * invitations of one client or of all. `capabilityCatalog` is the full list, so the page can show what a role is missing.
 */
export async function adminOverview(db, clientId = null) {
  await ensureUserSupport(db);
  const clients = (await db.prepare('SELECT id, code, name, status FROM clients ORDER BY code').all()).results || [];
  const rows = (await db.prepare(`SELECT u.customer_id, u.client_id, cl.code AS client_code, cl.name AS client_name, cl.status AS client_status,
      u.role, u.status, u.expires_at, u.invited_by, u.created_at, c.display_name, c.email, c.status AS account_status
    FROM client_users u JOIN clients cl ON cl.id = u.client_id LEFT JOIN customers c ON c.id = u.customer_id
    WHERE (?1 IS NULL OR u.client_id = ?1) ORDER BY u.client_id, u.customer_id LIMIT 1000`).bind(clientId ?? null).all()).results || [];
  const adminsOf = new Map();
  for (const r of rows) {
    if (r.role === 'client_admin' && r.status === 'active' && r.account_status === 'active') {
      adminsOf.set(r.client_id, [...(adminsOf.get(r.client_id) || []), r.customer_id]);
    }
  }
  const nowMs = Date.now();
  const members = rows.map((r) => ({
    customerId: r.customer_id, clientId: r.client_id, clientCode: r.client_code, clientName: r.client_name,
    displayName: r.display_name || '', email: r.email || '', role: r.role, roleLabel: ROLE_LABELS[r.role] || r.role,
    status: r.status, shared: r.role === 'client_shared', expiresAt: r.expires_at || null, invitedBy: r.invited_by || null,
    createdAt: r.created_at, state: livenessOf(r, nowMs), capabilities: [...capsForRole(r.role)].sort(),
    lastAdmin: (adminsOf.get(r.client_id) || []).length === 1 && adminsOf.get(r.client_id)[0] === r.customer_id,
  }));
  const inv = (await db.prepare(`SELECT i.id, i.client_id, cl.code AS client_code, i.kind, i.email_norm, i.customer_id, i.role, i.display_name,
      i.expires_at, i.created_at, i.send_count, i.created_by_kind, i.created_by_id
    FROM client_user_invites i JOIN clients cl ON cl.id = i.client_id
    WHERE i.status = 'pending' AND (?1 IS NULL OR i.client_id = ?1) ORDER BY i.id DESC LIMIT 300`).bind(clientId ?? null).all()).results || [];
  const invites = inv.map((r) => ({
    id: r.id, clientId: r.client_id, clientCode: r.client_code, kind: r.kind, email: r.email_norm, displayName: r.display_name || '',
    role: r.role, roleLabel: ROLE_LABELS[r.role] || r.role, status: Date.parse(r.expires_at) <= nowMs ? 'expired' : 'pending',
    expiresAt: r.expires_at, createdAt: r.created_at, sendCount: r.send_count, createdBy: `${r.created_by_kind}`,
  }));
  const shared = [];
  for (const cid of new Set(members.filter((m) => m.shared).map((m) => m.clientId))) {
    shared.push({ clientId: cid, ...(await sharedShutdownFacts(db, cid)) });
  }
  // Active companies with no active, unexpired client_designer (only a client admin can approve their mockups). Only judged for the
  // companies whose rows were read (all of them, or the one asked for).
  const withDesigner = new Set(members.filter((m) => m.role === 'client_designer' && m.state === 'active').map((m) => m.clientId));
  const noDesigner = clients.filter((c) => c.status === 'active' && (clientId == null || Number(c.id) === Number(clientId)) && !withDesigner.has(c.id)).map((c) => c.id);
  return { clients, members, invites, shared, noDesigner, capabilityCatalog: [...CAPABILITIES], roles: [...ASSIGNABLE_ROLES] };
}
/** Recent user-management audit rows of a client. Client admins see names, never e-mail addresses or admin user names. */
export async function listUserHistory(db, clientId, { forAdmin = false, limit = 50 } = {}) {
  await ensureUserSupport(db);
  const rows = (await db.prepare(`SELECT a.id, a.at, a.actor_kind, a.actor_id, a.entity, a.entity_id, a.action, a.before_json, a.after_json, a.note,
      ac.display_name AS actor_name, sc.display_name AS subject_name
    FROM audit_log a
    LEFT JOIN customers ac ON a.actor_kind = 'client_user' AND CAST(ac.id AS TEXT) = a.actor_id
    LEFT JOIN customers sc ON a.entity = 'client_user' AND CAST(sc.id AS TEXT) = a.entity_id
    WHERE (?1 IS NULL OR a.client_id = ?1) AND a.entity IN ('client_user', 'client_user_invite')
    ORDER BY a.id DESC LIMIT ?2`).bind(clientId ?? null, Math.min(200, Math.max(1, limit))).all()).results || [];
  const parse = (j) => { try { return j ? JSON.parse(j) : null; } catch { return null; } };
  return rows.map((r) => ({
    id: r.id, at: r.at, action: r.action,
    actor: r.actor_kind === 'cyndi_admin' ? (forAdmin ? `Cyndi: ${r.actor_id}` : 'Cyndi Global')
      : r.actor_kind === 'client_user' ? (r.actor_name || `User ${r.actor_id}`) : r.actor_kind,
    subject: r.entity === INVITE_AUDIT_ENTITY ? 'invitation' : (r.subject_name || `User ${r.entity_id}`),
    before: parse(r.before_json), after: parse(r.after_json),
  }));
}

// ---- invitations and resets ----------------------------------------------------------------------------------------
async function inviteQuota(env, clientId, email) {
  try {
    await ensureUserSupport(env.DB);
    const emailKey = await ipKey(env, `subject:invite-mail-email:${email}`);
    const clientKey = await ipKey(env, `subject:invite-mail-client:${clientId}`);
    const byClient = await throttleHit(env.DB, `inv:client:${clientKey}`, AUTH_LIMITS.inviteClientDay);
    if (byClient.limited) throw new UserError(429, 'INVITE_QUOTA', 'Too many invitations were sent today. Please try again tomorrow.', { retryAfter: byClient.retryAfter });
    const byEmail = await throttleHit(env.DB, `inv:email:${emailKey}`, AUTH_LIMITS.inviteEmailDay);
    if (byEmail.limited) throw new UserError(429, 'INVITE_QUOTA', 'Too many e-mails were sent to this address today. Please try again tomorrow.', { retryAfter: byEmail.retryAfter });
  } catch (e) {
    if (e instanceof UserError) throw e;
    console.error('invite quota unavailable:', String(e?.message || e).slice(0, 120));
    throw new UserError(503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable');
  }
}
function requireBase(env, request) {
  const base = inviteBaseUrl(env, request);
  if (!base) throw new UserError(503, 'NOT_CONFIGURED', 'Invitation links are not configured (set REDEEM_PUBLIC_BASE_URL)');
  return base;
}
function publicInvite(row, full) {
  return {
    id: row.id, kind: row.kind, email: full ? row.email_norm : maskEmail(row.email_norm), role: row.role, displayName: row.display_name || '',
    status: row.status, expiresAt: row.expires_at, sendCount: row.send_count,
  };
}
function inviteAudit(db, caller, clientId, action, whereSql, binds, before, after, ipHash) {
  return userAuditSubqueryStatement(db, { actor: caller.actor, clientId, action, before, after, ipHash, entity: INVITE_AUDIT_ENTITY }, {
    subjectSql: 'CAST(i.id AS TEXT)', fromSql: 'FROM client_user_invites i', whereSql, binds,
  });
}

/** Invite a person to a client. client_admin: own client only. Role is one of the four assignable roles. */
export async function inviteUser(env, caller, input) {
  const db = env.DB;
  await ensureUserSupport(db);
  const clientId = caller.kind === 'client' ? caller.scopeClientId : normalizeId(input.clientId, 'clientId');
  const email = normalizeEmail(input.email);
  const role = normalizeRole(input.role);
  const displayName = normalizeName(input.displayName);
  const client = await loadClient(db, clientId);
  if (client.status !== 'active') throw new UserError(409, 'CLIENT_DISABLED', 'This company is disabled');
  const base = requireBase(env, caller.request);
  const existing = await db.prepare(`SELECT c.id, u.client_id AS member_client, cl.code AS member_code FROM customers c
    LEFT JOIN client_users u ON u.customer_id = c.id LEFT JOIN clients cl ON cl.id = u.client_id WHERE lower(c.email) = ?1 LIMIT 1`).bind(email).first();
  if (existing?.member_client != null) {
    if (Number(existing.member_client) === clientId) throw new UserError(409, 'ALREADY_MEMBER', 'This person is already a member of this company');
    // The inviter only learns that the address cannot be invited; Cyndi admin sees the reason (spec §4.5, R11).
    if (caller.kind === 'client') throw new UserError(409, 'CANNOT_INVITE', 'This person cannot be invited. Please contact Cyndi Global.');
    throw new UserError(409, 'MEMBER_OF_OTHER_CLIENT', `This address already belongs to another company (${existing.member_code})`);
  }
  const ts = nowIso();
  const pending = await db.prepare(`SELECT id FROM client_user_invites WHERE client_id = ?1 AND email_norm = ?2 AND kind = 'invite' AND status = 'pending' AND expires_at > ?3`)
    .bind(clientId, email, ts).first();
  if (pending) throw new UserError(409, 'INVITE_PENDING', 'An invitation to this address is already pending. Resend it instead.', { details: { inviteId: pending.id } });
  await inviteQuota(env, clientId, email);
  const token = randomHex(32);
  const hash = await sha256Hex(token);
  const ipHash = await requestIpHash(env, caller.request);
  try {
    await db.batch([
      rdxBind(db, `UPDATE client_user_invites SET status = 'expired' WHERE client_id = ?1 AND email_norm = ?2 AND kind = 'invite' AND status = 'pending' AND expires_at <= ?3`, [clientId, email, ts]),
      rdxBind(db, `INSERT INTO client_user_invites (client_id, kind, email_norm, customer_id, role, display_name, token_hash, status, expires_at,
          created_by_kind, created_by_id, created_at, send_count)
        VALUES (?1, 'invite', ?2, NULL, ?3, ?4, ?5, 'pending', ?6, ?7, ?8, ?9, 1)`,
      [clientId, email, role, displayName, hash, nowIso(Date.now() + INVITE_TTL_MS), caller.createdBy[0], caller.createdBy[1], ts]),
      inviteAudit(db, caller, clientId, 'invite.create', 'i.token_hash = ?12', [hash], null, { role, status: 'pending' }, ipHash),
    ]);
  } catch (e) {
    if (failureKind(e) === 'unique') throw new UserError(409, 'INVITE_PENDING', 'An invitation to this address is already pending. Resend it instead.');
    throw e;
  }
  const mailSent = await deliverInvite(env, { to: email, kind: 'invite', company: client.name, token, base });
  if (role === 'client_admin') await notifyAdminAdded(env, db, clientId, client.name);
  const row = await db.prepare('SELECT * FROM client_user_invites WHERE token_hash = ?1').bind(hash).first();
  return { invite: publicInvite(row, caller.kind === 'cyndi'), mailSent };
}

async function loadInvite(db, inviteId, scopeClientId) {
  return db.prepare(`SELECT i.*, cl.name AS client_name, cl.status AS client_status FROM client_user_invites i JOIN clients cl ON cl.id = i.client_id
    WHERE i.id = ?1 AND (?2 IS NULL OR i.client_id = ?2)`).bind(inviteId, scopeClientId ?? null).first();
}
/** New token for a pending invitation or reset. The old link stops working at once. */
export async function resendInvite(env, caller, input) {
  const db = env.DB;
  await ensureUserSupport(db);
  const id = normalizeId(input.inviteId ?? input.id, 'inviteId');
  const row = await loadInvite(db, id, caller.scopeClientId);
  if (!row) throw new UserError(404, 'NOT_FOUND', 'Invitation not found');
  if (row.status !== 'pending') throw new UserError(409, 'NOT_PENDING', 'This invitation is no longer pending');
  if (row.client_status !== 'active') throw new UserError(409, 'CLIENT_DISABLED', 'This company is disabled');
  const base = requireBase(env, caller.request);
  await inviteQuota(env, row.client_id, row.email_norm);
  const token = randomHex(32);
  const hash = await sha256Hex(token);
  const ipHash = await requestIpHash(env, caller.request);
  try {
    await db.batch([
      rdxBind(db, `UPDATE client_user_invites SET token_hash = ?2, expires_at = ?3, send_count = send_count + 1
        WHERE id = ?1 AND status = 'pending' AND token_hash = ?4`, [id, hash, nowIso(Date.now() + INVITE_TTL_MS), row.token_hash]),
      guardStmt(db, 'changes() > 0'),
      inviteAudit(db, caller, row.client_id, 'invite.resend', 'i.id = ?12', [id], null, { status: 'pending' }, ipHash),
    ]);
  } catch (e) {
    if (['guard', 'unique'].includes(failureKind(e))) throw new UserError(409, 'CONFLICT', 'The invitation changed in the meantime. Reload and try again.');
    throw e;
  }
  const mailSent = await deliverInvite(env, { to: row.email_norm, kind: row.kind, company: row.client_name, token, base });
  const fresh = await loadInvite(db, id, null);
  return { invite: publicInvite(fresh, caller.kind === 'cyndi'), mailSent };
}
export async function revokeInvite(env, caller, input) {
  const db = env.DB;
  await ensureUserSupport(db);
  const id = normalizeId(input.inviteId ?? input.id, 'inviteId');
  const row = await loadInvite(db, id, caller.scopeClientId);
  if (!row) throw new UserError(404, 'NOT_FOUND', 'Invitation not found');
  if (row.status !== 'pending') throw new UserError(409, 'NOT_PENDING', 'This invitation is no longer pending');
  const ipHash = await requestIpHash(env, caller.request);
  try {
    await db.batch([
      rdxBind(db, `UPDATE client_user_invites SET status = 'revoked' WHERE id = ?1 AND status = 'pending'`, [id]),
      guardStmt(db, 'changes() > 0'),
      inviteAudit(db, caller, row.client_id, 'invite.revoke', 'i.id = ?12', [id], { status: 'pending' }, { status: 'revoked' }, ipHash),
    ]);
  } catch (e) {
    if (failureKind(e) === 'guard') throw new UserError(409, 'CONFLICT', 'The invitation changed in the meantime. Reload and try again.');
    throw e;
  }
  return { ok: true };
}

/** Sends a password-reset link to a member's own address (replaces the old plain-text temporary password). */
export async function resetAccess(env, caller, input) {
  const db = env.DB;
  await ensureUserSupport(db);
  const customerId = normalizeId(input.customerId, 'customerId');
  const member = await loadMember(db, customerId, caller.scopeClientId);
  if (!member) throw new UserError(404, 'NOT_FOUND', 'User not found');
  if (member.role === 'client_shared') throw new UserError(403, 'SHARED_ACCOUNT', 'The shared account cannot be reset by e-mail');
  if (member.client_status !== 'active') throw new UserError(409, 'CLIENT_DISABLED', 'This company is disabled');
  if (member.status !== 'active' || member.account_status !== 'active') throw new UserError(409, 'MEMBER_DISABLED', 'This user is disabled');
  const email = String(member.email || '').toLowerCase();
  normalizeEmail(email);
  const base = requireBase(env, caller.request);
  const ts = nowIso();
  const pending = await db.prepare(`SELECT id FROM client_user_invites WHERE client_id = ?1 AND email_norm = ?2 AND kind = 'reset' AND status = 'pending' AND expires_at > ?3`)
    .bind(member.client_id, email, ts).first();
  if (pending) {
    // A second click while a link is pending: the current sessions must still end now.
    const resent = await resendInvite(env, caller, { inviteId: pending.id });
    await revokeSessionsStatement(db, customerId, Date.now()).run();
    return resent;
  }
  await inviteQuota(env, member.client_id, email);
  const token = randomHex(32);
  const hash = await sha256Hex(token);
  const ipHash = await requestIpHash(env, caller.request);
  try {
    await db.batch([
      rdxBind(db, `UPDATE client_user_invites SET status = 'expired' WHERE client_id = ?1 AND email_norm = ?2 AND kind = 'reset' AND status = 'pending' AND expires_at <= ?3`, [member.client_id, email, ts]),
      rdxBind(db, `INSERT INTO client_user_invites (client_id, kind, email_norm, customer_id, role, display_name, token_hash, status, expires_at,
          created_by_kind, created_by_id, created_at, send_count)
        VALUES (?1, 'reset', ?2, ?3, ?4, NULL, ?5, 'pending', ?6, ?7, ?8, ?9, 1)`,
      [member.client_id, email, customerId, member.role, hash, nowIso(Date.now() + INVITE_TTL_MS), caller.createdBy[0], caller.createdBy[1], ts]),
      revokeSessionsStatement(db, customerId, Date.now()), // the member's current sessions end now, not when the link is used
      userAuditStatement(db, { actor: caller.actor, clientId: member.client_id, customerId, action: 'access.reset', before: { role: member.role, status: 'active' },
        after: { kind: 'reset' }, ipHash, note: 'reset link requested' }),
    ]);
  } catch (e) {
    if (failureKind(e) === 'unique') throw new UserError(409, 'INVITE_PENDING', 'A reset is already pending for this user.');
    throw e;
  }
  const mailSent = await deliverInvite(env, { to: email, kind: 'reset', company: member.client_name, token, base });
  return { ok: true, mailSent };
}

// ---- members --------------------------------------------------------------------------------------------------------
export async function setRole(env, caller, input) {
  const db = env.DB;
  await ensureUserSupport(db);
  const customerId = normalizeId(input.customerId, 'customerId');
  const role = normalizeRole(input.role);
  const member = await loadMember(db, customerId, caller.scopeClientId);
  if (!member) throw new UserError(404, 'NOT_FOUND', 'User not found');
  if (member.role === 'client_shared') throw new UserError(403, 'SHARED_ACCOUNT', 'The shared account has no editable role');
  if (member.role === role) return { ok: true, unchanged: true };
  const ipHash = await requestIpHash(env, caller.request);
  try {
    await db.batch([
      rdxBind(db, `UPDATE client_users SET role = ?2, updated_at = ?3
        WHERE customer_id = ?1 AND role = ?4 AND role <> 'client_shared' AND (?5 IS NULL OR client_id = ?5)
          AND (?2 = 'client_admin' OR role <> 'client_admin' OR status <> 'active' OR ${OTHER_ADMIN_SQL})`,
      [customerId, role, nowIso(), member.role, caller.scopeClientId ?? null]),
      guardStmt(db, 'changes() > 0'),
      userAuditStatement(db, { actor: caller.actor, clientId: member.client_id, customerId, action: 'role.change',
        before: { role: member.role, status: member.status }, after: { role, status: member.status }, ipHash }),
    ]);
  } catch (e) {
    const kind = failureKind(e);
    if (kind === 'last_admin') throw lastAdminError();
    if (kind !== 'guard') throw e;
    const now = await loadMember(db, customerId, caller.scopeClientId);
    if (!now) throw new UserError(404, 'NOT_FOUND', 'User not found');
    if (now.role !== member.role) throw new UserError(409, 'CONFLICT', 'The role changed in the meantime. Reload and try again.');
    if (await isLastActiveAdmin(db, now)) throw lastAdminError();
    throw new UserError(409, 'CONFLICT', 'The change could not be applied. Reload and try again.');
  }
  if (role === 'client_admin') await notifyAdminAdded(env, db, member.client_id, member.client_name);
  return { ok: true };
}

/** Deactivate or re-activate a member (their shop account is untouched). Deactivation revokes their sessions. */
export async function setStatus(env, caller, input) {
  const db = env.DB;
  await ensureUserSupport(db);
  const customerId = normalizeId(input.customerId, 'customerId');
  const status = input.status;
  if (status !== 'active' && status !== 'disabled') throw new UserError(400, 'INVALID_STATUS', 'status must be active or disabled');
  const member = await loadMember(db, customerId, caller.scopeClientId);
  if (!member) throw new UserError(404, 'NOT_FOUND', 'User not found');
  if (member.role === 'client_shared') throw new UserError(403, 'SHARED_ACCOUNT', 'Use the shared account controls');
  if (member.status === status) return { ok: true, unchanged: true };
  const ipHash = await requestIpHash(env, caller.request);
  const atMs = Date.now();
  const disabling = status === 'disabled';
  try {
    await db.batch([
      rdxBind(db, `UPDATE client_users SET status = ?2, updated_at = ?3
        WHERE customer_id = ?1 AND status = ?4 AND role <> 'client_shared' AND (?5 IS NULL OR client_id = ?5)
          AND (?2 = 'active' OR role <> 'client_admin' OR ${OTHER_ADMIN_SQL})`,
      [customerId, status, nowIso(atMs), member.status, caller.scopeClientId ?? null]),
      guardStmt(db, 'changes() > 0'),
      ...(disabling ? [revokeSessionsStatement(db, customerId, atMs)] : []),
      userAuditStatement(db, { actor: caller.actor, clientId: member.client_id, customerId, action: disabling ? 'member.disable' : 'member.enable',
        before: { role: member.role, status: member.status }, after: { role: member.role, status: status, sessionsRevoked: disabling }, ipHash }),
    ]);
  } catch (e) {
    const kind = failureKind(e);
    if (kind === 'last_admin') throw lastAdminError();
    if (kind !== 'guard') throw e;
    const now = await loadMember(db, customerId, caller.scopeClientId);
    if (!now) throw new UserError(404, 'NOT_FOUND', 'User not found');
    if (now.status !== member.status) throw new UserError(409, 'CONFLICT', 'The status changed in the meantime. Reload and try again.');
    if (disabling && await isLastActiveAdmin(db, now)) throw lastAdminError();
    throw new UserError(409, 'CONFLICT', 'The change could not be applied. Reload and try again.');
  }
  return { ok: true };
}

// ---- the transitional shared account (Cyndi admin only) -------------------------------------------------------------
export function parseSharedExpiry(input, nowMs = Date.now()) {
  let t;
  if (input.days !== undefined) {
    const d = Number(input.days);
    if (!Number.isInteger(d) || d < 1 || d > SHARED_MAX_DAYS) throw new UserError(400, 'INVALID_EXPIRY', `days must be 1-${SHARED_MAX_DAYS}`);
    t = nowMs + d * 86400000;
  } else {
    if (typeof input.expiresAt !== 'string' || input.expiresAt.length > 40) throw new UserError(400, 'INVALID_EXPIRY', 'expiresAt must be a date');
    t = Date.parse(input.expiresAt);
    if (!Number.isFinite(t)) throw new UserError(400, 'INVALID_EXPIRY', 'expiresAt must be a date');
    if (t <= nowMs) throw new UserError(400, 'INVALID_EXPIRY', 'The new expiry must be in the future. Use "shut down" to end access now.');
    if (t > nowMs + SHARED_MAX_DAYS * 86400000) throw new UserError(400, 'INVALID_EXPIRY', `The expiry cannot be more than ${SHARED_MAX_DAYS} days away`);
  }
  return nowIso(t);
}
async function loadShared(db, customerId) {
  const member = await loadMember(db, customerId, null);
  if (!member || member.role !== 'client_shared') throw new UserError(404, 'NOT_FOUND', 'Shared account not found');
  return member;
}
export async function extendShared(env, caller, input) {
  const db = env.DB;
  await ensureUserSupport(db);
  const customerId = normalizeId(input.customerId, 'customerId');
  const expiresAt = parseSharedExpiry(input);
  const member = await loadShared(db, customerId);
  if (member.status !== 'active') throw new UserError(409, 'SHARED_CLOSED', 'The shared account was shut down');
  const ipHash = await requestIpHash(env, caller.request);
  try {
    await db.batch([
      rdxBind(db, `UPDATE client_users SET expires_at = ?2, updated_at = ?3 WHERE customer_id = ?1 AND role = 'client_shared' AND status = 'active'`, [customerId, expiresAt, nowIso()]),
      guardStmt(db, 'changes() > 0'),
      userAuditStatement(db, { actor: caller.actor, clientId: member.client_id, customerId, action: 'shared.extend',
        before: { role: member.role, status: member.status, expiresAt: member.expires_at }, after: { role: member.role, status: 'active', expiresAt }, ipHash }),
    ]);
  } catch (e) {
    if (failureKind(e) === 'guard') throw new UserError(409, 'CONFLICT', 'The shared account changed in the meantime. Reload and try again.');
    throw e;
  }
  return { ok: true, expiresAt };
}
/** Shut the shared account down: membership off, shop account off, password unusable, every old cookie dead. The row stays (order history). */
export async function closeShared(env, caller, input) {
  const db = env.DB;
  await ensureUserSupport(db);
  const customerId = normalizeId(input.customerId, 'customerId');
  const member = await loadShared(db, customerId);
  if (member.status !== 'active') throw new UserError(409, 'SHARED_CLOSED', 'The shared account was already shut down');
  const ipHash = await requestIpHash(env, caller.request);
  const atMs = Date.now();
  try {
    await db.batch([
      rdxBind(db, `UPDATE client_users SET status = 'disabled', updated_at = ?2 WHERE customer_id = ?1 AND role = 'client_shared' AND status = 'active'`, [customerId, nowIso(atMs)]),
      guardStmt(db, 'changes() > 0'),
      rdxBind(db, `UPDATE customers SET status = 'disabled', password_hash = ?2, password_salt = ?2, sessions_valid_after = ?3 WHERE id = ?1`, [customerId, UNUSABLE_PASSWORD, atMs]),
      userAuditStatement(db, { actor: caller.actor, clientId: member.client_id, customerId, action: 'shared.close',
        before: { role: member.role, status: 'active', expiresAt: member.expires_at }, after: { role: member.role, status: 'disabled', sessionsRevoked: true }, ipHash }),
    ]);
  } catch (e) {
    if (failureKind(e) === 'guard') throw new UserError(409, 'CONFLICT', 'The shared account changed in the meantime. Reload and try again.');
    throw e;
  }
  return { ok: true };
}
/** For the shut-down checklist (spec §4.5 step 6): accepted admins, and when the shared account last signed in. */
export async function sharedShutdownFacts(db, clientId) {
  await ensureUserSupport(db);
  const admins = await db.prepare(`SELECT COUNT(*) AS n FROM client_users u JOIN customers c ON c.id = u.customer_id
    WHERE u.client_id = ?1 AND u.role = 'client_admin' AND u.status = 'active' AND c.status = 'active'`).bind(clientId).first();
  const last = await db.prepare(`SELECT MAX(a.at) AS at FROM audit_log a WHERE a.client_id = ?1 AND a.entity = 'client_user' AND a.action = 'shared.login'`).bind(clientId).first();
  return { activeAdmins: Number(admins?.n) || 0, lastSharedLoginAt: last?.at || null };
}

/** shared.login (spec §7.2): every successful sign-in of a client_shared account. Best effort, never throws. */
export async function noteSharedLogin(env, request, customerId) {
  try {
    await ensureUserSupport(env.DB);
    const row = await env.DB.prepare(`SELECT client_id, role FROM client_users WHERE customer_id = ?1`).bind(Number(customerId)).first();
    if (!row || row.role !== 'client_shared') return;
    await userAuditWrite(env.DB, {
      actor: { actorKind: 'client_user', actorId: String(customerId) }, clientId: row.client_id, customerId,
      action: 'shared.login', ipHash: await requestIpHash(env, request),
    });
  } catch { /* the sign-in itself is not affected */ }
}

// ---- accepting an invitation (public) -------------------------------------------------------------------------------
const INVALID = () => new UserError(410, 'INVITE_INVALID', 'This invitation is no longer valid. Please contact the person who invited you.');
const CANNOT_ACCEPT = () => new UserError(409, 'CANNOT_ACCEPT', 'This invitation cannot be accepted. Please contact the person who invited you.');
async function findUsableInvite(db, token) {
  if (typeof token !== 'string' || !INVITE_TOKEN_HEX.test(token)) throw INVALID();
  const hash = await sha256Hex(token);
  const row = await db.prepare(`SELECT i.*, cl.name AS client_name, cl.status AS client_status FROM client_user_invites i
    JOIN clients cl ON cl.id = i.client_id WHERE i.token_hash = ?1`).bind(hash).first();
  // Same answer for unknown, used, revoked, expired and disabled-company: nothing to learn from the difference.
  if (!row || !timingSafeEqualHex(row.token_hash, hash) || row.status !== 'pending' || row.client_status !== 'active') throw INVALID();
  const exp = Date.parse(row.expires_at);
  if (!Number.isFinite(exp) || exp <= Date.now()) {
    db.prepare(`UPDATE client_user_invites SET status = 'expired' WHERE id = ?1 AND status = 'pending'`).bind(row.id).run().catch(() => {});
    throw INVALID();
  }
  return { row, hash };
}
/** GET: what the page may show. Changes nothing (a mail scanner opening the link must not use it up). */
export async function previewInvite(db, token) {
  await ensureUserSupport(db);
  const { row } = await findUsableInvite(db, token);
  return { valid: true, kind: row.kind, company: row.client_name, email: maskEmail(row.email_norm), expiresAt: row.expires_at };
}
/**
 * POST: set the password and become a member (or reset the password of an existing member). Single use: the first
 * statement of the batch flips the invitation from pending to accepted, a second use finds nothing and rolls back.
 * Returns { customerId, setCookie }.
 */
export async function acceptInvite(env, request, { token, password, displayName }) {
  const db = env.DB;
  await ensureUserSupport(db);
  const problem = passwordProblem(password);
  if (problem) throw new UserError(400, 'WEAK_PASSWORD', problem);
  const name = normalizeName(displayName);
  const { row: inv, hash } = await findUsableInvite(db, token);
  const email = inv.email_norm;
  const rec = await hashPassword(password, env);
  const atMs = Date.now();
  const ts = nowIso(atMs);
  const ipHash = await requestIpHash(env, request);
  const flip = rdxBind(db, `UPDATE client_user_invites SET status = 'accepted', accepted_at = ?2
    WHERE id = ?1 AND token_hash = ?3 AND status = 'pending' AND expires_at > ?2`, [inv.id, ts, hash]);
  const flipGuard = guardStmt(db, 'changes() > 0');
  const existing = await db.prepare(`SELECT c.id, c.status, u.client_id AS member_client, u.status AS member_status, lower(c.email) AS email
    FROM customers c LEFT JOIN client_users u ON u.customer_id = c.id WHERE lower(c.email) = ?1 LIMIT 1`).bind(email).first();
  let customerId = null;
  const batch = [flip, flipGuard];
  if (inv.kind === 'reset') {
    const target = inv.customer_id == null ? null : await db.prepare(`SELECT c.id, c.status, lower(c.email) AS email, u.client_id AS member_client, u.status AS member_status
      FROM customers c JOIN client_users u ON u.customer_id = c.id WHERE c.id = ?1`).bind(inv.customer_id).first();
    if (!target || target.email !== email || Number(target.member_client) !== Number(inv.client_id) || target.status !== 'active' || target.member_status !== 'active') throw CANNOT_ACCEPT();
    customerId = target.id;
    batch.push(
      rdxBind(db, `UPDATE customers SET password_hash = ?2, password_salt = ?3, must_change_password = 0, sessions_valid_after = ?4 WHERE id = ?1 AND status = 'active'`,
        [customerId, rec.hash, rec.salt, atMs]),
      guardStmt(db, 'changes() > 0'),
      rdxBind(db, `UPDATE client_user_invites SET accepted_customer_id = ?2 WHERE id = ?1`, [inv.id, customerId]),
      userAuditStatement(db, { actor: { actorKind: 'client_user', actorId: String(customerId) }, clientId: inv.client_id, customerId, action: 'access.reset',
        before: { kind: 'reset' }, after: { kind: 'reset', status: 'active', sessionsRevoked: true }, ipHash, note: 'reset link used' }),
    );
  } else if (existing) {
    if (existing.member_client != null || existing.status !== 'active') {
      // A second request that arrived together with the one that used the link finds the new member here: that is
      // "used", not a conflict. Look at the invitation again before choosing the answer.
      const fresh = await db.prepare('SELECT status FROM client_user_invites WHERE id = ?1').bind(inv.id).first();
      if (fresh?.status !== 'pending') throw INVALID();
      if (existing.member_client != null && Number(existing.member_client) === Number(inv.client_id)) {
        throw new UserError(409, 'ALREADY_MEMBER', 'You are already a member of this company. Sign in instead.');
      }
      throw CANNOT_ACCEPT();
    }
    customerId = existing.id;
    // An account that exists without a membership (a public sign-up, or someone who registered this address first):
    // reuse it, but trust none of its old credentials. New password, every old session revoked.
    batch.push(
      rdxBind(db, `UPDATE customers SET password_hash = ?2, password_salt = ?3, must_change_password = 0, sessions_valid_after = ?4,
          display_name = COALESCE(?5, display_name), client_id = ?6
        WHERE id = ?1 AND status = 'active' AND NOT EXISTS (SELECT 1 FROM client_users WHERE customer_id = ?1)`,
      [customerId, rec.hash, rec.salt, atMs, name ?? inv.display_name ?? null, inv.client_id]),
      guardStmt(db, 'changes() > 0'),
      rdxBind(db, `INSERT INTO client_users (customer_id, client_id, role, status, expires_at, invited_by, created_at, updated_at)
        VALUES (?1, ?2, ?3, 'active', NULL, ?4, ?5, ?5)`, [customerId, inv.client_id, inv.role, `${inv.created_by_kind}:${inv.created_by_id}`, ts]),
      rdxBind(db, `UPDATE client_user_invites SET accepted_customer_id = ?2 WHERE id = ?1`, [inv.id, customerId]),
      userAuditStatement(db, { actor: { actorKind: 'client_user', actorId: String(customerId) }, clientId: inv.client_id, customerId, action: 'invite.accept',
        before: { status: 'pending' }, after: { role: inv.role, status: 'active', sessionsRevoked: true }, ipHash, note: 'existing account reused' }),
    );
  } else {
    batch.push(
      rdxBind(db, `INSERT INTO customers (email, password_hash, password_salt, display_name, status, created_at, client_id, showcase_access, sessions_valid_after)
        VALUES (?1, ?2, ?3, ?4, 'active', ?5, ?6, 0, ?7)`,
      [email, rec.hash, rec.salt, name ?? inv.display_name ?? email.split('@')[0].slice(0, 60), ts, inv.client_id, atMs]),
      rdxBind(db, `INSERT INTO client_users (customer_id, client_id, role, status, expires_at, invited_by, created_at, updated_at)
        SELECT c.id, ?2, ?3, 'active', NULL, ?4, ?5, ?5 FROM customers c WHERE lower(c.email) = ?1`,
      [email, inv.client_id, inv.role, `${inv.created_by_kind}:${inv.created_by_id}`, ts]),
      guardStmt(db, 'EXISTS (SELECT 1 FROM client_users u JOIN customers c ON c.id = u.customer_id WHERE lower(c.email) = ?1 AND u.client_id = ?2)', [email, inv.client_id]),
      rdxBind(db, `UPDATE client_user_invites SET accepted_customer_id = (SELECT id FROM customers WHERE lower(email) = ?2) WHERE id = ?1`, [inv.id, email]),
      userAuditSubqueryStatement(db, { actor: { actorKind: 'client_user', actorId: '' }, clientId: inv.client_id, action: 'invite.accept',
        before: { status: 'pending' }, after: { role: inv.role, status: 'active' }, ipHash, note: 'new account' }, {
        subjectSql: 'CAST(c.id AS TEXT)', fromSql: 'FROM customers c', whereSql: 'lower(c.email) = ?12', binds: [email], actorIsSubject: true,
      }),
    );
  }
  try {
    await db.batch(batch);
  } catch (e) {
    const kind = failureKind(e);
    if (kind === 'guard' || kind === 'unique') {
      // The invitation was used (or the address registered) while we were working: the batch rolled back. Same
      // answer as a used link; nothing was written.
      throw INVALID();
    }
    throw e;
  }
  if (customerId == null) {
    const created = await db.prepare('SELECT id FROM customers WHERE lower(email) = ?1').bind(email).first();
    customerId = created?.id;
  }
  const sessionToken = await createCustomerSession(env, customerId);
  return { customerId, setCookie: sessionCookie(sessionToken, request), clientName: inv.client_name };
}

/** Throttle for the public endpoint: burst and hourly cap per address, fail closed. Returns null or { status, retryAfter }. */
export async function inviteThrottle(env, request, view = false) {
  return authThrottle(env, request, view ? 'invite-view' : 'invite', view
    ? [['ip', AUTH_LIMITS.inviteViewIp]]
    : [['burst', AUTH_LIMITS.inviteBurst], ['ip', AUTH_LIMITS.inviteIp]]);
}
