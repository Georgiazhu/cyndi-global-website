// Campaign preview links (migration 0033). A preview link lets a member of the client open the recipient page of their own
// campaign (Personal links or Public link) before it goes live. The token is random (256 bits, the same generator style as the
// invite tokens); only a SHA-256 hash is stored, with the campaign, the member who issued it and a 7-day expiry.
// A preview NEVER creates an order, a claim, an invite change, a stock reservation or a recipient e-mail: the public endpoint decides
// "preview" from the token type found in this table, never from a flag sent by the browser.
import { INVITE_TOKEN_RE, sha256Hex } from './public-guard.js';

export const PREVIEW_TTL_MS = 7 * 86400000;
export const PREVIEW_MAIL_LIMIT = { limit: 5, windowSec: 3600 };
export const PREVIEW_TOKEN_RE = INVITE_TOKEN_RE; // 64 hex characters = 256 bits
export const PREVIEW_SAMPLE_NAME = 'Alex Sample';
// Shown in place of a recipient address on a Personal links preview. Never a real recipient's address.
export const PREVIEW_SAMPLE_EMAIL = 'preview@example.com';
export const PREVIEW_PORTAL_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED'];

const randomHex = (bytes) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Hash that is stored (and compared) instead of the token. The prefix keeps it apart from other SHA-256 uses. */
export const hashPreviewToken = (token) => sha256Hex(`preview:${token}`);

export const previewPath = (token) => `/redeem/?preview=${token}`;

/** Make and store a new preview token for a portal row the caller is already allowed to manage. Returns { token, expiresAt }. */
export async function createPreviewToken(db, portal, memberId, nowMs = Date.now()) {
  const token = randomHex(32);
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + PREVIEW_TTL_MS).toISOString();
  await db.prepare(`INSERT INTO redemption_previews (id, portal_id, token_hash, issued_by, client_id, created_at, expires_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`).bind(
    `PV-${randomHex(12)}`, portal.id, await hashPreviewToken(token), String(memberId ?? ''),
    portal.client_id == null ? null : Number(portal.client_id), createdAt, expiresAt).run();
  // Rows that expired more than a day ago are of no use to anyone; remove them lazily.
  await db.prepare('DELETE FROM redemption_previews WHERE expires_at < ?1')
    .bind(new Date(nowMs - 86400000).toISOString()).run().catch(() => {});
  return { token, expiresAt };
}

/** The portal row for a valid, unexpired preview token, or null (unknown, malformed and expired all look the same). */
export async function findPreviewPortal(db, token, nowMs = Date.now()) {
  if (!PREVIEW_TOKEN_RE.test(String(token || ''))) return null;
  const row = await db.prepare(`SELECT p.* FROM redemption_previews v JOIN redemption_portals p ON p.id = v.portal_id
    WHERE v.token_hash = ?1 AND v.expires_at > ?2`).bind(await hashPreviewToken(token), new Date(nowMs).toISOString()).first();
  return row || null;
}

/** First name of the first recipient who is not revoked, or 'Alex Sample'. Nothing else about any recipient is read. */
export async function previewGreetingName(db, portal) {
  if (portal.type !== 'PERSONAL_LINK') return PREVIEW_SAMPLE_NAME;
  const r = await db.prepare(`SELECT recipient_name FROM redemption_invites
    WHERE portal_id = ?1 AND revoked_at IS NULL ORDER BY rowid LIMIT 1`).bind(portal.id).first();
  const first = String(r?.recipient_name || '').trim().split(/\s+/)[0] || '';
  return first ? first.slice(0, 60) : PREVIEW_SAMPLE_NAME;
}
