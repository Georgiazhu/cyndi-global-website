// Campaign preview links (migration 0033). A preview link lets a member of the client open the recipient page of their own
// campaign (Personal links or Public link) before it goes live. The token is random (256 bits, the same generator style as the
// invite tokens); only a SHA-256 hash is stored, with the campaign, the member who issued it and a 7-day expiry.
// A preview NEVER creates an order, a claim, an invite change, a stock reservation or a recipient e-mail: the public endpoint decides
// "preview" from the token type found in this table, never from a flag sent by the browser. The only rows a preview request writes
// are the anti-abuse throttle counters (redemption_throttle) that every anonymous request to /api/public/redeem counts in.
import { INVITE_TOKEN_RE, sha256Hex } from './public-guard.js';
import { capsForRole } from './capabilities.js';
import { membershipIsLive } from './client-auth.js';

export const PREVIEW_TTL_MS = 7 * 86400000;
export const PREVIEW_MAIL_LIMIT = { limit: 5, windowSec: 3600 };
// Making a preview link (Open preview) is limited per member and campaign too, higher than the e-mail.
export const PREVIEW_ISSUE_LIMIT = { limit: 20, windowSec: 3600 };
export const PREVIEW_TOKEN_RE = INVITE_TOKEN_RE; // 64 hex characters = 256 bits
export const PREVIEW_SAMPLE_NAME = 'Alex Sample';
// Shown in place of a recipient address on a Personal links preview. Never a real recipient's address.
export const PREVIEW_SAMPLE_EMAIL = 'preview@example.com';
export const PREVIEW_PORTAL_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED'];

const randomHex = (bytes) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Hash that is stored (and compared) instead of the token. The prefix keeps it apart from other SHA-256 uses. */
export const hashPreviewToken = (token) => sha256Hex(`preview:${token}`);

export const previewPath = (token) => `/redeem/?preview=${token}`;

/** Make and store a new preview token for a portal row the caller is already allowed to manage. Returns { token, expiresAt, id }. */
export async function createPreviewToken(db, portal, memberId, nowMs = Date.now()) {
  const token = randomHex(32);
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + PREVIEW_TTL_MS).toISOString();
  const id = `PV-${randomHex(12)}`;
  await db.prepare(`INSERT INTO redemption_previews (id, portal_id, token_hash, issued_by, client_id, created_at, expires_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`).bind(
    id, portal.id, await hashPreviewToken(token), String(memberId ?? ''),
    portal.client_id == null ? null : Number(portal.client_id), createdAt, expiresAt).run();
  // Rows that expired more than a day ago are of no use to anyone; remove them lazily.
  await db.prepare('DELETE FROM redemption_previews WHERE expires_at < ?1')
    .bind(new Date(nowMs - 86400000).toISOString()).run().catch(() => {});
  return { token, expiresAt, id };
}

/**
 * The portal row for a valid, unexpired preview token, or null (unknown, malformed, expired, and a token whose issuing member has
 * since lost access all look the same). The member who made the link must still be an active member of the campaign's company
 * with redemption.manage (checked now, from the stored issued_by and client_id), so removing a member also ends their links.
 */
export async function findPreviewPortal(db, token, nowMs = Date.now()) {
  if (!PREVIEW_TOKEN_RE.test(String(token || ''))) return null;
  const row = await db.prepare(`SELECT p.*, v.issued_by AS pv_issued_by, v.client_id AS pv_client_id
    FROM redemption_previews v JOIN redemption_portals p ON p.id = v.portal_id
    WHERE v.token_hash = ?1 AND v.expires_at > ?2`).bind(await hashPreviewToken(token), new Date(nowMs).toISOString()).first();
  if (!row) return null;
  const { pv_issued_by: issuedBy, pv_client_id: clientId, ...portal } = row;
  if (!(await issuerMayManage(db, portal, issuedBy, clientId, nowMs))) return null;
  return portal;
}
async function issuerMayManage(db, portal, issuedBy, clientId, nowMs) {
  try {
    if (clientId == null) {
      // A campaign of the owner account tier (no company): the account that issued the link must still own it and be active.
      const own = await db.prepare("SELECT 1 AS ok FROM customers WHERE CAST(id AS TEXT) = ?1 AND status = 'active'").bind(String(issuedBy)).first();
      return !!own && String(portal.customer_id ?? '') === String(issuedBy) && portal.client_id == null;
    }
    if (portal.client_id == null || Number(portal.client_id) !== Number(clientId)) return false;
    const m = await db.prepare(`SELECT m.role, m.status, m.expires_at, c.status AS client_status, u.status AS customer_status
      FROM client_users m JOIN clients c ON c.id = m.client_id JOIN customers u ON u.id = m.customer_id
      WHERE CAST(m.customer_id AS TEXT) = ?1 AND m.client_id = ?2`).bind(String(issuedBy), Number(clientId)).first();
    if (!m || m.customer_status !== 'active' || !membershipIsLive(m, nowMs)) return false;
    return capsForRole(m.role).has('redemption.manage');
  } catch { return false; } // fail closed
}
/** The first recipient who is not revoked (the one the preview greets and submits as), or null. */
export async function previewRecipient(db, portal) {
  if (portal.type !== 'PERSONAL_LINK') return null;
  return (await db.prepare(`SELECT id, recipient_name, recipient_email, is_redeemed, revoked_at FROM redemption_invites
    WHERE portal_id = ?1 AND revoked_at IS NULL AND is_test = 0 ORDER BY rowid LIMIT 1`).bind(portal.id).first()) || null;
}
/** First name of the first recipient who is not revoked, or 'Alex Sample'. Nothing else about any recipient is read. */
export async function previewGreetingName(db, portal) {
  const r = await previewRecipient(db, portal);
  const first = String(r?.recipient_name || '').trim().split(/\s+/)[0] || '';
  return first ? first.slice(0, 60) : PREVIEW_SAMPLE_NAME;
}
