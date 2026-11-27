// Audit rows for user-management events (user-permission-design.md §7), on top of S1's audit.js.
//
// One row per event, written in the SAME db.batch() as the change (userAuditStatement) so a change that
// did not happen leaves no row. before/after carry role, status and expiry only. An e-mail address, a
// name, a token or an IP never goes into the log: invitations are recorded with maskEmail(), the IP only
// as an HMAC (AUDIT_IP_SECRET; without it ip_hash stays NULL and one warning is logged).
import { AUDIT_COLS, auditArgs, auditStatement, auditWrite } from './audit.js';
import { rdxBind } from './batch-guard.js';
import { clientIp, ipAuditHash } from './public-guard.js';
export const USER_AUDIT_ENTITY = 'client_user';
// Invitations that have no account yet are their own subject: entity_id is the invitation id (P3).
export const INVITE_AUDIT_ENTITY = 'client_user_invite';
const ENTITIES = new Set([USER_AUDIT_ENTITY, INVITE_AUDIT_ENTITY]);
// §7.2. Only actions in this list can be written, so a typo cannot silently create a new kind of row.
export const USER_AUDIT_ACTIONS = Object.freeze([
  'invite.create', 'invite.resend', 'invite.revoke', 'invite.accept',
  'role.change',
  'member.disable', 'member.enable', 'member.expire',
  'access.reset',
  'shared.login', 'shared.extend', 'shared.close',
  'export.price', 'export.inventory',
]);
const ACTION_SET = new Set(USER_AUDIT_ACTIONS);
// What before/after may contain. Anything else is dropped.
const SNAPSHOT_KEYS = ['role', 'status', 'expiresAt', 'kind', 'sessionsRevoked', 'count'];
export function snapshotOf(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const out = {};
  for (const key of SNAPSHOT_KEYS) {
    if (obj[key] === undefined) continue;
    const v = obj[key];
    out[key] = typeof v === 'string' ? v.slice(0, 40) : (typeof v === 'number' || typeof v === 'boolean' || v === null ? v : undefined);
    if (out[key] === undefined) delete out[key];
  }
  return Object.keys(out).length ? out : null;
}
/** m***@example.com. Only for notes; the audit row never needs the full address. */
export function maskEmail(email) {
  const text = String(email || '').trim();
  const at = text.lastIndexOf('@');
  if (at < 1) return '***';
  return `${text[0]}***@${text.slice(at + 1).slice(0, 80)}`;
}
/** Actor of a client-tier call (the object requireClientCapability returns). */
export const clientActor = (ctx) => ({ actorKind: 'client_user', actorId: String(ctx.customer.id) });
/** Actor of a Cyndi admin call (the object requireCyndiAdmin returns). */
export const adminActor = (admin) => ({ actorKind: 'cyndi_admin', actorId: String(admin.username) });
let warnedNoIpSecret = false;
/** HMAC of the caller's CF-Connecting-IP, or null (no secret, no IP). */
export async function requestIpHash(env, request) {
  if (!env?.AUDIT_IP_SECRET) {
    if (!warnedNoIpSecret) { warnedNoIpSecret = true; console.warn('audit: AUDIT_IP_SECRET is not set, ip_hash stays empty'); }
    return null;
  }
  return ipAuditHash(env, request ? clientIp(request) : null);
}
/**
 * Build the audit entry for a user event.
 * @param {object} p { actor:{actorKind,actorId}, clientId, customerId, action, before, after, note, ipHash }
 *   customerId = the account the event is about (entity_id).
 */
export function userAuditEntry(p) {
  if (!ACTION_SET.has(p?.action)) throw new Error(`userAuditEntry: unknown action ${String(p?.action)}`);
  if ((p.customerId == null || p.customerId === '') && p.entityId == null) throw new Error('userAuditEntry: customerId is required');
  const entity = p.entity || USER_AUDIT_ENTITY;
  if (!ENTITIES.has(entity)) throw new Error(`userAuditEntry: unknown entity ${String(entity)}`);
  return {
    actorKind: p.actor?.actorKind, actorId: p.actor?.actorId,
    clientId: p.clientId == null ? null : Number(p.clientId),
    entity, entityId: String(p.entityId ?? p.customerId),
    action: p.action,
    before: snapshotOf(p.before), after: snapshotOf(p.after),
    ipHash: p.ipHash ?? null,
    note: p.note ? String(p.note).replace(/\s+/g, ' ').slice(0, 300) : null,
  };
}
/**
 * Statement for a db.batch(). The row exists only when `whereSql` is true (a trusted fragment using
 * ?12, ?13, ... for `whereBinds`), e.g. "changes() > 0" style preconditions written by the caller.
 */
export function userAuditStatement(db, params, whereSql = '1 = 1', whereBinds = []) {
  return auditStatement(db, userAuditEntry(params), whereSql, whereBinds);
}
/** Best-effort single write outside a batch (shared.login, member.expire). Never throws. */
export async function userAuditWrite(db, params) {
  await auditWrite(db, userAuditEntry(params));
}

/**
 * Statement for a db.batch() whose subject (and, with actorIsSubject, whose actor) does not exist before the
 * batch runs: a new account, a new invitation. The subject id is an SQL expression over rows that the batch
 * itself writes. All of `subjectSql`, `fromSql` and `whereSql` are TRUSTED fragments written in code; every
 * value goes through `binds` (?12, ?13, ...). The row exists only while `whereSql` is true.
 *   e.g. { entity: 'client_user_invite', subjectSql: 'CAST(i.id AS TEXT)', fromSql: 'FROM client_user_invites i',
 *          whereSql: 'i.token_hash = ?12', binds: [hash] }
 */
export function userAuditSubqueryStatement(db, params, { subjectSql, fromSql = '', whereSql = '1 = 1', binds = [], actorIsSubject = false }) {
  const entry = userAuditEntry({ ...params, entityId: 'pending' });
  const a = auditArgs(entry);
  // auditArgs order: at, actor_kind, actor_id, client_id, entity, entity_id, action, before, after, ip_hash, note
  const sql = `INSERT INTO audit_log ${AUDIT_COLS}
    SELECT ?1, ?2, ${actorIsSubject ? `COALESCE(${subjectSql}, ?3)` : '?3'}, ?4, ?5, ${subjectSql}, ?7, ?8, ?9, ?10, ?11 ${fromSql} WHERE ${whereSql}`;
  return rdxBind(db, sql, [...a, ...binds]);
}

/**
 * member.expire (spec §7.2): a client_shared account that is refused because expires_at has passed. Nothing
 * runs at the moment of expiry (no scheduled job), so the first refused request writes the row. One row per
 * expiry date: the NOT EXISTS makes repeats no-ops, and extending the date makes a later expiry a new event.
 * Best effort: never throws, never logs personal data.
 */
export async function userExpiryAuditWrite(db, row, nowMs = Date.now()) {
  try {
    if (!row || row.status !== 'active' || row.client_status !== 'active' || !row.expires_at) return;
    const t = Date.parse(row.expires_at);
    if (!Number.isFinite(t) || t > nowMs) return;
    const note = `expired ${String(row.expires_at).slice(0, 30)}`;
    const entry = userAuditEntry({
      actor: { actorKind: 'system', actorId: 'expiry' }, clientId: row.client_id, customerId: row.customer_id,
      action: 'member.expire', before: { role: row.role, status: 'active', expiresAt: row.expires_at }, after: { status: 'expired' }, note,
    });
    await auditStatement(db, entry,
      "NOT EXISTS (SELECT 1 FROM audit_log x WHERE x.entity = 'client_user' AND x.entity_id = ?12 AND x.action = 'member.expire' AND x.note = ?13)",
      [String(row.customer_id), note]).run();
  } catch { /* the denial itself is what matters */ }
}
