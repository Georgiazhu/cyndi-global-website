// audit_log writers (migration 0019 part A). The table is append-only once the part D triggers exist.
// Never put emails, names, addresses, tokens or IPs into before/after/note: ids, counts and states only.
import { rdxBind } from './batch-guard.js';

export const AUDIT_ACTOR_KINDS = ['cyndi_admin', 'client_user', 'recipient', 'system'];

const cut = (v, max) => (v == null ? null : String(v).slice(0, max));
const jsonOrNull = (v) => (v == null ? null : JSON.stringify(v).slice(0, 2000));

export function auditArgs(entry) {
  const kind = AUDIT_ACTOR_KINDS.includes(entry.actorKind) ? entry.actorKind : 'system';
  return [
    entry.at || new Date().toISOString(), kind, cut(entry.actorId, 120),
    entry.clientId == null ? null : Number(entry.clientId),
    cut(entry.entity, 40), cut(entry.entityId, 120), cut(entry.action, 80),
    jsonOrNull(entry.before), jsonOrNull(entry.after), cut(entry.ipHash, 64), cut(entry.note, 300),
  ];
}

export const AUDIT_COLS = '(at, actor_kind, actor_id, client_id, entity, entity_id, action, before_json, after_json, ip_hash, note)';

/**
 * Prepared statement for use inside a db.batch(). The row is written only while `whereSql`
 * (a trusted fragment using ?12, ?13, ... for `whereBinds`) is true, so it vanishes with a failed
 * precondition instead of describing an action that did not happen.
 */
export function auditStatement(db, entry, whereSql = '1 = 1', whereBinds = []) {
  return rdxBind(db, `INSERT INTO audit_log ${AUDIT_COLS}
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11 WHERE ${whereSql}`, [...auditArgs(entry), ...whereBinds]);
}

/** Best-effort single write (outside a batch). A failure is logged without personal data. */
export async function auditWrite(db, entry) {
  try {
    await rdxBind(db, `INSERT INTO audit_log ${AUDIT_COLS} VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
      auditArgs(entry)).run();
  } catch (e) {
    console.error('audit write failed:', cut(e?.message, 120));
  }
}

/** client_id of the account that owns a portal (customers.client_id); NULL when it cannot be resolved. */
export async function auditClientIdForCustomer(db, customerId) {
  try {
    const row = await db.prepare('SELECT client_id FROM customers WHERE id = ?1').bind(Number(customerId)).first();
    return row?.client_id == null ? null : Number(row.client_id);
  } catch { return null; }
}
