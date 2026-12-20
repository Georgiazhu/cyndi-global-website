// Redemption portals data layer — M3 Personal links and M4 Open portal.
// Shared engine: per-recipient high-entropy tokens (M3), a random open_token link (M4), a claims table
// with partial unique indexes (one order per link / per e-mail / idempotency / total cap), atomic stock
// reserve on submit, release on reject / cancel / expiry, campaign preview links, approval and audit.
//
// Atomicity rule (workflow-redesign.md §3): every batch writes its preconditions into SQL (guardStmt or a
// conditional INSERT/UPDATE); nothing is checked after the commit.
//
// Runtime self-migration (same pattern as dashboard.js / inventory.js): tables and columns are created
// defensively on first use (tables, columns, indexes only; never triggers or data changes), so the code
// also works before migration 0019 is pasted.

import { runOnce } from './ready-once.js';
import {
  INV_ORDER_NO_BURST_ATTEMPTS,
  invClassifyError,
  invLoadForProducts,
  invOrderNoPause,
  invProductMatrix,
  invResolveOrderLines,
  invReserveStatements,
  invTransitionStatements,
  invVariantKey,
} from './inventory.js';
import {
  CHANNELS, ensureOrderChannelSchema, normalizeChannel, canReviewOrder,
} from './order-channels.js';
import { RDX_PROBE, ensureRedemptionHardeningSchema } from './redemption-schema.js';
import { schemaPresent } from './schema-probe.js';
import { forgetTenancyColumns } from './tenancy-schema.js';
import { guardStmt, isBatchGuardError, rdxBind } from './batch-guard.js';
import { auditClientIdForCustomer, auditStatement, auditWrite } from './audit.js';
import {
  INVITE_TOKEN_RE, OPEN_TOKEN_RE, THROTTLE_LIMITS, TRACK_TOKEN_RE, IDEM_KEY_RE,
  throttleHit, turnstileConfigured,
} from './public-guard.js';
import {
  PRESET_REASONS, REMIND_AFTER_MS, REMIND_ELIGIBLE_SQL, REMIND_MAX, isPresetReason, notifyClientPending, notifyClientRequest, notifyOrder,
  runAfterResponse, sendDueReminders,
} from './redemption-mail.js';
import { checkTicket, normaliseEmailKey, sendCode, ticketStatements, verifyCode } from './redemption-verify.js';
import {
  PREVIEW_ISSUE_LIMIT, PREVIEW_PORTAL_STATUSES, PREVIEW_SAMPLE_EMAIL, createPreviewToken, findPreviewPortal, previewGreetingName, previewPath, previewRecipient,
} from './redemption-preview.js';
import { boundedText, tooLongMessage } from './text-limits.js';
export { PRESET_REASONS, normaliseEmailKey };

export const PORTAL_TYPES = ['BULK_SHIPMENT', 'REWARDS_STORE', 'PERSONAL_LINK', 'OPEN_PORTAL'];
// Only these two can be created for now (M1/M2 shells closed; workflow-redesign §16 S0a).
export const CREATABLE_PORTAL_TYPES = ['PERSONAL_LINK', 'OPEN_PORTAL'];
// ARCHIVED (old value) is read as CLOSED; no data rewrite, so a code rollback stays safe.
// A leftover 'TEST' value of the retired test mode is read as DRAFT (migration 0033 rewrites it).
export const PORTAL_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'CLOSED'];
// Allowed edges. DRAFT -> PAUSED is deliberately absent: it would let a channel reach ACTIVE through "resume"
// without the first-activation checks. CLOSED is terminal.
export const PORTAL_TRANSITIONS = {
  DRAFT: ['ACTIVE', 'CLOSED'],
  ACTIVE: ['PAUSED', 'CLOSED'],
  PAUSED: ['ACTIVE', 'CLOSED'],
  CLOSED: [],
};
export const ORDER_SOURCES = ['INTERNAL_TEAM', 'REWARDS_STORE', 'PERSONAL_LINK', 'OPEN_PORTAL'];
export const APPROVAL_STATUSES = ['NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED'];
export const FULFILMENT_STATUSES = ['READY_FOR_DISPATCH', 'ON_THE_WAY', 'DELIVERED', 'CANCELLED', 'REJECTED'];
export const MAX_TOTAL_ORDERS_LIMIT = 100000;
export const PENDING_DAYS_DEFAULT = 14;
// Personal links campaign limits (owner answers): people per campaign and per paste or file, insert chunk size, message length.
export const MAX_PEOPLE_PER_CAMPAIGN = 2000;
export const MAX_PEOPLE_PER_IMPORT = 1000;
export const IMPORT_CHUNK = 50;
export const MAX_UNITS_PER_PERSON_LIMIT = 1000;
export const INVITE_NOTE_MAX = 300;
export const PROBLEMS_SHOWN = 50;
export const PEOPLE_PAGE_DEFAULT = 100;
export const PEOPLE_PAGE_MAX = 500;
// The words the client sees for a person (the four order words, plus two for people who have not submitted).
export const PERSON_WORDS = ['Not sent', 'Waiting for recipient', 'Action needed', 'Pending Cyndi', 'Shipped', 'Delivered', 'Closed'];
export const CLIENT_ADMIN_LABEL = 'Cyndi Global (admin)';
// Public link (owner answers): the creator chooses the hold time (3, 7 or 14 days) and the units one request may hold (1 to 100).
export const HOLD_DAYS_CHOICES = [3, 7, 14];
export const HOLD_DAYS_DEFAULT = 7;
export const UNITS_PER_ORDER_DEFAULT = 5;
export const UNITS_PER_ORDER_MAX = 100;
export const MAX_TOTAL_UNITS_LIMIT = 1000000;
export const BULK_REVIEW_MAX = 10;
export const REQUESTER_LABEL = 'Requester';
export const REQUESTER_CANCEL_NOTE = 'Cancelled by the requester';
export const EXPIRED_LABEL = 'System (expired)';
// Countries whose address needs a postal code (the same list as the recipient page).
const NEEDS_POSTAL = new Set(['US', 'CA', 'GB', 'AU', 'DE', 'FR', 'NL', 'ES', 'IT', 'JP']);

const now = () => new Date().toISOString();
const day = (v) => String(v || '').slice(0, 10);
const int = (v, fallback = 0) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
};
const text = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
// Text a person typed: trimmed and REFUSED (400 TOO_LONG, field and limit named) when longer than its limit; never cut.
const tooLong = (label, max, length, field) => err(tooLongMessage(label, max, length), 400, { code: 'TOO_LONG', field: field || label, max });
const textMax = (v, max, label, field) => boundedText(v, max, label, { field, make: tooLong });
const trimmed = (v) => (typeof v === 'string' ? v.trim() : '');
const parseJson = (raw, fallback) => {
  try {
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch { return fallback; }
};
const arrayOf = (v) => (Array.isArray(v) ? v : []);
const err = (message, status, extra = {}) => Object.assign(new Error(message), { status }, extra);
const normStatus = (s) => {
  const v = String(s || '').toUpperCase();
  if (v === 'ARCHIVED') return 'CLOSED';
  return v === 'TEST' ? 'DRAFT' : v;
};
const approvalRequired = (portal) => portal?.type === 'OPEN_PORTAL' || int(portal?.requires_approval, 0) === 1;
const oneOrderPerEmail = (env) => String(env?.REDEEM_ONE_ORDER_PER_EMAIL ?? '1').trim() !== '0';
const pendingDays = (env) => Math.min(365, Math.max(1, int(env?.REDEEM_PENDING_DAYS, PENDING_DAYS_DEFAULT)));

// ISO 3166-1 alpha-2 whitelist used by the public address form. Kept as a flat
// list in code (no external dependency) — the public API exposes GET countries.
const COUNTRIES = [
  ['AU', 'Australia'], ['AT', 'Austria'], ['BE', 'Belgium'], ['BR', 'Brazil'],
  ['CA', 'Canada'], ['CL', 'Chile'], ['CN', 'China'], ['CO', 'Colombia'],
  ['CZ', 'Czechia'], ['DK', 'Denmark'], ['EG', 'Egypt'], ['FI', 'Finland'],
  ['FR', 'France'], ['DE', 'Germany'], ['GR', 'Greece'], ['HK', 'Hong Kong, China'],
  ['HU', 'Hungary'], ['IN', 'India'], ['ID', 'Indonesia'], ['IE', 'Ireland'],
  ['IL', 'Israel'], ['IT', 'Italy'], ['JP', 'Japan'], ['KE', 'Kenya'],
  ['KR', 'South Korea'], ['MY', 'Malaysia'], ['MX', 'Mexico'], ['NL', 'Netherlands'],
  ['NZ', 'New Zealand'], ['NG', 'Nigeria'], ['NO', 'Norway'], ['PH', 'Philippines'],
  ['PL', 'Poland'], ['PT', 'Portugal'], ['QA', 'Qatar'], ['SA', 'Saudi Arabia'],
  ['SG', 'Singapore'], ['ZA', 'South Africa'], ['ES', 'Spain'], ['SE', 'Sweden'],
  ['CH', 'Switzerland'], ['TW', 'Taiwan, China'], ['TH', 'Thailand'], ['TR', 'Türkiye'],
  ['AE', 'United Arab Emirates'], ['GB', 'United Kingdom'], ['US', 'United States'],
  ['VN', 'Vietnam'],
];
export function shippingCountries() {
  return COUNTRIES.map(([code, name]) => ({ code, name }));
}
const COUNTRY_CODES = new Set(COUNTRIES.map(([c]) => c));

// Per-binding cache so multiple DBs (tests, previews) each migrate themselves.
const schemaDone = new WeakSet();
// What the fast path below looks for (the objects and orders columns that ensureRedemptionSchema creates itself).
const PROBE_OBJECTS = ['redemption_portals', 'idx_redemption_portals_slug', 'idx_redemption_portals_customer', 'redemption_portal_items',
  'redemption_invites', 'idx_redemption_invites_portal', 'idx_orders_source', 'idx_orders_portal', 'idx_orders_channel'];
const PROBE_ORDER_COLUMNS = ['source_type', 'portal_id', 'invite_id', 'approval_status', 'fulfilment_status', 'reviewed_by', 'reviewed_at',
  'review_note', 'shipping_name', 'shipping_email', 'shipping_phone', 'shipping_country_code', 'shipping_state', 'shipping_city',
  'shipping_postal_code', 'shipping_address_line1', 'shipping_address_line2', 'order_channel', 'origin_type'];
export async function ensureRedemptionSchema(db) {
  return runOnce(schemaDone, db, async () => {
      // Fast path (one read): every table, index and column of this file, of the order channels and of 0019 exists.
      if (await schemaPresent(db, {
        objects: [...PROBE_OBJECTS, ...RDX_PROBE.objects],
        columns: [...PROBE_ORDER_COLUMNS.map((c) => `orders.${c}`), ...RDX_PROBE.columns],
      })) return;
      await db.prepare(`CREATE TABLE IF NOT EXISTS redemption_portals (
        id             TEXT PRIMARY KEY,
        customer_id    TEXT NOT NULL,
        name           TEXT NOT NULL,
        type           TEXT NOT NULL,
        slug           TEXT,
        status         TEXT NOT NULL DEFAULT 'ACTIVE',
        custom_title   TEXT NOT NULL DEFAULT '',
        custom_description TEXT NOT NULL DEFAULT '',
        created_by     TEXT NOT NULL,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL
      )`).run();
      await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_redemption_portals_slug
        ON redemption_portals(slug) WHERE slug IS NOT NULL`).run();
      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_redemption_portals_customer
        ON redemption_portals(customer_id, created_at DESC)`).run();

      await db.prepare(`CREATE TABLE IF NOT EXISTS redemption_portal_items (
        portal_id    TEXT NOT NULL,
        product_id   TEXT NOT NULL,
        max_qty_per_order INTEGER,
        sort_order   INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (portal_id, product_id)
      )`).run();

      await db.prepare(`CREATE TABLE IF NOT EXISTS redemption_invites (
        id             TEXT PRIMARY KEY,
        portal_id      TEXT NOT NULL,
        recipient_name TEXT NOT NULL,
        recipient_email TEXT NOT NULL,
        token          TEXT NOT NULL UNIQUE,
        email_status   TEXT NOT NULL DEFAULT 'PENDING',
        email_sent_at  TEXT,
        email_error    TEXT,
        is_redeemed    INTEGER NOT NULL DEFAULT 0,
        redeemed_at    TEXT,
        order_id       TEXT,
        created_at     TEXT NOT NULL
      )`).run();
      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_redemption_invites_portal
        ON redemption_invites(portal_id, id DESC)`).run();

      // orders extensions. ALTER TABLE ADD COLUMN cannot use IF NOT EXISTS — swallow duplicates.
      const orderCols = [
        "ALTER TABLE orders ADD COLUMN source_type TEXT NOT NULL DEFAULT 'INTERNAL_TEAM'",
        'ALTER TABLE orders ADD COLUMN portal_id TEXT',
        'ALTER TABLE orders ADD COLUMN invite_id TEXT',
        "ALTER TABLE orders ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'NOT_REQUIRED'",
        "ALTER TABLE orders ADD COLUMN fulfilment_status TEXT NOT NULL DEFAULT 'READY_FOR_DISPATCH'",
        'ALTER TABLE orders ADD COLUMN reviewed_by TEXT',
        'ALTER TABLE orders ADD COLUMN reviewed_at TEXT',
        'ALTER TABLE orders ADD COLUMN review_note TEXT',
        'ALTER TABLE orders ADD COLUMN shipping_name TEXT',
        'ALTER TABLE orders ADD COLUMN shipping_email TEXT',
        'ALTER TABLE orders ADD COLUMN shipping_phone TEXT',
        'ALTER TABLE orders ADD COLUMN shipping_country_code TEXT',
        'ALTER TABLE orders ADD COLUMN shipping_state TEXT',
        'ALTER TABLE orders ADD COLUMN shipping_city TEXT',
        'ALTER TABLE orders ADD COLUMN shipping_postal_code TEXT',
        'ALTER TABLE orders ADD COLUMN shipping_address_line1 TEXT',
        'ALTER TABLE orders ADD COLUMN shipping_address_line2 TEXT',
      ];
      for (const sql of orderCols) {
        try { await db.prepare(sql).run(); } catch (e) {
          if (!/duplicate column|already exists/i.test(e?.message || '')) {
            console.error('redemption schema (orders):', e?.message);
          }
        }
      }
      await db.prepare("CREATE INDEX IF NOT EXISTS idx_orders_source ON orders(source_type, status)").run().catch(() => {});
      await db.prepare("CREATE INDEX IF NOT EXISTS idx_orders_portal ON orders(portal_id, created_at DESC)").run().catch(() => {});
      await ensureOrderChannelSchema(db);
      // 0019 A/B/C: claims, throttle, outbox, audit, batch guard, new columns and their indexes.
      await ensureRedemptionHardeningSchema(db);
      // The redemption tables were just created or completed: let the next tenancy column check look at them again.
      forgetTenancyColumns(db);
  });
}

function randomHex(bytes) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}
function randomId(prefix) {
  return prefix + randomHex(16).slice(0, 24);
}
// 32 bytes = 256 bits of entropy (spec: >= 128 bit).
function inviteToken() { return randomHex(32); }
// 24 bytes = 192 bits; 48 hex chars. Replaces the guessable slug of open portals.
function newOpenToken() { return randomHex(24); }
const normEmail = (v) => String(v || '').trim().toLowerCase();
// A person's address: no spaces, quotes, angle brackets or separators (the mail sender refuses them anyway).
const PERSON_EMAIL_RE = /^[^@\s<>,;"'\\]+@[^@\s<>,;"'\\]+\.[^@\s<>,;"'\\]+$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
// A link in the client's message would let the Cyndi mail domain carry any URL: reject web addresses and common domain endings.
const LINK_IN_TEXT_RE = /https?|www\.|ftp:|:\/\/|\b[a-z0-9-]+\.(?:com|net|org|io|co|cn|dev|app|info|biz|xyz|me|ly|gl)\b/i;

/** 'YYYY-MM-DD' -> the last millisecond of that day (UTC) as an ISO timestamp, or null for an empty value. */
export function endOfDayUtc(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).trim());
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999)) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== m[0]) throw err('The deadline must be a date like 2026-01-31', 400);
  return d.toISOString();
}
const portalEnded = (portal, at = Date.now()) => {
  const t = portal?.ends_at ? Date.parse(portal.ends_at) : NaN;
  return Number.isFinite(t) && t < at;
};
function parseInviteNote(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\r\n?/g, '\n').trim();
  if (!s) return null;
  if (s.length > INVITE_NOTE_MAX) throw err(`The message can have at most ${INVITE_NOTE_MAX} characters`, 400);
  if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(s)) throw err('The message can only contain plain text', 400);
  if (LINK_IN_TEXT_RE.test(s)) throw err('The message cannot contain links', 400);
  return s;
}
export const SIGNOFF_MAX = 80;
// The campaign's e-mail sign-off: one line of plain text. Control characters are removed, links are refused. Empty = none.
function parseSignoff(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (s.length > SIGNOFF_MAX) throw err(`The e-mail sign-off can have at most ${SIGNOFF_MAX} characters`, 400);
  if (LINK_IN_TEXT_RE.test(s) || /mailto:|\bwww\b/i.test(s)) throw err('The e-mail sign-off cannot contain links', 400);
  return s;
}
/** The text fields of the invitation for the in-form e-mail preview: the same checks as create and save (nothing is stored). */
export function parseInviteEmailFields(data) {
  const name = textMax(data?.name, 120, 'Campaign name', 'name');
  const title = textMax(data?.customTitle, 200, 'Campaign title', 'customTitle') || name;
  return { title, note: parseInviteNote(data?.inviteNote) || '', signoff: parseSignoff(data?.signoff) || '', endsAt: endOfDayUtc(data?.endsAt) };
}
function parseMaxUnits(v) {
  if (v === null || v === '' || v === undefined) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > MAX_UNITS_PER_PERSON_LIMIT) {
    throw err(`Max items per person must be a whole number from 1 to ${MAX_UNITS_PER_PERSON_LIMIT}`, 400);
  }
  return n;
}

function parseHoldDays(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!HOLD_DAYS_CHOICES.includes(n)) throw err('The hold time must be 3, 7 or 14 days', 400);
  return n * 24;
}
function parseUnitsPerOrder(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > UNITS_PER_ORDER_MAX) throw err(`Items per order must be a whole number from 1 to ${UNITS_PER_ORDER_MAX}`, 400);
  return n;
}
function parseMaxTotalUnits(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > MAX_TOTAL_UNITS_LIMIT) throw err(`Total units must be a whole number from 1 to ${MAX_TOTAL_UNITS_LIMIT}`, 400);
  return n;
}
const parseSwitch = (v) => (v === false || v === 0 || v === '0' ? 0 : 1);
// Hours a waiting request of this campaign holds its stock. Public link: the creator's choice; old rows keep REDEEM_PENDING_DAYS.
const holdHoursOf = (portal, env) => {
  if (portal?.type !== 'OPEN_PORTAL') return pendingDays(env) * 24;
  const h = int(portal.hold_hours, 0);
  if (h > 0) return Math.min(h, 336);
  return env?.REDEEM_PENDING_DAYS ? Math.min(pendingDays(env), 14) * 24 : HOLD_DAYS_DEFAULT * 24;
};
// The units one Public-link request may hold in total (the stored per-person column is reused for it).
const unitsPerOrderOf = (portal) => (portal?.max_units_per_person == null ? UNITS_PER_ORDER_DEFAULT : int(portal.max_units_per_person, UNITS_PER_ORDER_DEFAULT));

function portalCountries(portal) {
  const list = arrayOf(parseJson(portal?.countries_json, null)).map((c) => String(c).toUpperCase());
  const valid = [...new Set(list.filter((c) => COUNTRY_CODES.has(c)))];
  return valid.length ? valid : null; // null = the built-in list
}
function allowedCountries(portal) {
  const subset = portalCountries(portal);
  return COUNTRIES.filter(([c]) => !subset || subset.includes(c)).map(([code, name]) => ({ code, name }));
}

function shapePortal(r, counts = {}, { withToken = false } = {}) {
  const status = normStatus(r.status || 'ACTIVE');
  return {
    id: r.id,
    customerId: r.customer_id,
    name: r.name || '',
    type: r.type || 'PERSONAL_LINK',
    status,
    customTitle: r.custom_title || '',
    customDescription: r.custom_description || '',
    createdBy: r.created_by || '',
    created: day(r.created_at),
    updated: day(r.updated_at),
    requiresApproval: approvalRequired(r),
    approvalLocked: r.type === 'OPEN_PORTAL',
    captchaRequired: r.type === 'OPEN_PORTAL' || int(r.captcha_required, 0) === 1,
    maxTotalOrders: r.max_total_orders == null ? null : int(r.max_total_orders, 0),
    endsAt: r.ends_at || null,
    endsOn: r.ends_at ? day(r.ends_at) : '',
    ended: portalEnded(r),
    inviteNote: r.invite_note || '',
    signoff: r.signoff || '',
    maxUnitsPerPerson: r.max_units_per_person == null ? null : int(r.max_units_per_person, 0),
    ...(r.type === 'OPEN_PORTAL' ? {
      maxUnitsPerOrder: unitsPerOrderOf(r), maxTotalUnits: r.max_total_units == null ? null : int(r.max_total_units, 0),
      holdDays: Math.round(holdHoursOf(r, {}) / 24), notifyOnRequest: int(r.notify_on_request, 1) !== 0,
    } : {}),
    countries: portalCountries(r),
    openToken: withToken && r.type === 'OPEN_PORTAL' ? (r.open_token || '') : undefined,
    openLink: withToken && r.type === 'OPEN_PORTAL' && r.open_token ? `/redeem/?open=${r.open_token}` : undefined,
    inviteCount: int(counts.invite_count, 0),
    redeemedCount: int(counts.redeemed_count, 0),
    pendingCount: int(counts.pending_count, 0),
    liveOrderCount: int(counts.live_order_count, 0),
    // Progress numbers for the campaign cards (old test orders, is_test = 1, are not counted).
    sentCount: int(counts.sent_count, 0),
    failedCount: int(counts.failed_count, 0),
    requestCount: int(counts.request_count, 0),
    withCyndiCount: int(counts.with_cyndi_count, 0),
    shippedCount: int(counts.shipped_count, 0),
    deliveredCount: int(counts.delivered_count, 0),
    unitsUsed: int(counts.units_used, 0),
  };
}

const COUNT_COLUMNS = `
      (SELECT COUNT(*) FROM redemption_invites i WHERE i.portal_id = p.id AND i.is_test = 0) AS invite_count,
      (SELECT COUNT(*) FROM redemption_invites i WHERE i.portal_id = p.id AND i.is_test = 0 AND i.is_redeemed = 1) AS redeemed_count,
      (SELECT COUNT(*) FROM orders o WHERE o.portal_id = p.id AND o.is_test = 0 AND o.approval_status = 'PENDING') AS pending_count,
      (SELECT COUNT(*) FROM redemption_claims c WHERE c.portal_id = p.id AND c.counts = 1) AS live_order_count,
      (SELECT COUNT(*) FROM redemption_invites i WHERE i.portal_id = p.id AND i.is_test = 0 AND i.email_status = 'SENT') AS sent_count,
      (SELECT COUNT(*) FROM redemption_invites i WHERE i.portal_id = p.id AND i.is_test = 0 AND i.is_redeemed = 0 AND i.revoked_at IS NULL AND i.email_status = 'FAILED') AS failed_count,
      (SELECT COUNT(*) FROM orders o WHERE o.portal_id = p.id AND o.is_test = 0) AS request_count,
      (SELECT COUNT(*) FROM orders o WHERE o.portal_id = p.id AND o.is_test = 0 AND COALESCE(o.approval_status, '') NOT IN ('PENDING', 'REJECTED')
        AND COALESCE(o.status, '') NOT IN ('cancelled', 'shipped', 'in_transit', 'delivered')) AS with_cyndi_count,
      (SELECT COUNT(*) FROM orders o WHERE o.portal_id = p.id AND o.is_test = 0 AND COALESCE(o.approval_status, '') NOT IN ('PENDING', 'REJECTED')
        AND COALESCE(o.status, '') IN ('shipped', 'in_transit')) AS shipped_count,
      (SELECT COUNT(*) FROM orders o WHERE o.portal_id = p.id AND o.is_test = 0 AND COALESCE(o.approval_status, '') NOT IN ('PENDING', 'REJECTED')
        AND COALESCE(o.status, '') = 'delivered') AS delivered_count,
      (SELECT COALESCE(SUM(o.item_count), 0) FROM redemption_claims c JOIN orders o ON o.order_no = c.order_no WHERE c.portal_id = p.id AND c.counts = 1 AND o.is_test = 0) AS units_used`;

// Client tier (P2): a caller that carries customer.clientId (taken from its client_users row by the endpoint) is
// scoped to its company: redemption_portals.client_id, so every member sees the channels of every colleague and a
// portal of another company is a 404. A caller without clientId (admin tooling, the S1 tests) keeps the old
// per-account rule: customer_id, which is the narrower of the two.
async function ownedPortal(db, customer, portalId) {
  const r = customer?.clientId != null
    ? await db.prepare('SELECT * FROM redemption_portals WHERE id = ?1 AND client_id = ?2')
      .bind(String(portalId || ''), Number(customer.clientId)).first()
    : await db.prepare('SELECT * FROM redemption_portals WHERE id = ?1 AND customer_id = ?2')
      .bind(String(portalId || ''), String(customer?.id ?? '')).first();
  if (!r) throw err('Portal not found', 404);
  return r;
}

// Owner comparison always uses the session row, never a request value (authorization comes from a trusted source, the session, never from the request).
async function withOpenToken(db, row) {
  if (row.type !== 'OPEN_PORTAL' || row.open_token) return row;
  await db.prepare('UPDATE redemption_portals SET open_token = ?2 WHERE id = ?1 AND open_token IS NULL')
    .bind(row.id, newOpenToken()).run();
  return (await db.prepare('SELECT * FROM redemption_portals WHERE id = ?1').bind(row.id).first()) || row;
}

async function portalAudit(db, customer, portal, action, before, after) {
  await auditWrite(db, {
    actorKind: 'client_user', actorId: String(customer?.id ?? ''),
    clientId: (customer?.clientId ?? await auditClientIdForCustomer(db, customer?.id)), entity: 'channel', entityId: portal.id,
    action, before, after,
  });
}

function parseCountriesInput(v) {
  if (v === null || v === '') return null;
  if (!Array.isArray(v)) throw err('countries must be a list of country codes', 400);
  const codes = [...new Set(v.map((c) => trimmed(String(c)).toUpperCase()).filter(Boolean))];
  const bad = codes.find((c) => !COUNTRY_CODES.has(c));
  if (bad) throw err(`Unknown country code ${bad}`, 400);
  return codes.length ? codes : null;
}
function parseMaxTotal(v) {
  if (v === null || v === '' || v === undefined) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > MAX_TOTAL_ORDERS_LIMIT) {
    throw err(`Total order cap must be a whole number from 1 to ${MAX_TOTAL_ORDERS_LIMIT}`, 400);
  }
  return n;
}

// ---------------- Customer-side portal management ----------------

export async function createPortal(db, customer, data, actor) {
  await ensureRedemptionSchema(db);
  const type = trimmed(data?.type).toUpperCase();
  if (!PORTAL_TYPES.includes(type)) throw err('Unknown portal type', 400);
  if (!CREATABLE_PORTAL_TYPES.includes(type)) throw err('This delivery method is not available yet', 400);
  const name = textMax(data?.name, 120, 'Campaign name', 'name') || `${type.replace(/_/g, ' ')} Portal`;
  const customerId = String(customer?.id ?? '');
  // M4 always needs approval (no switch); M3 defaults to off and can be switched on.
  const requiresApproval = type === 'OPEN_PORTAL' ? 1 : (data?.requiresApproval === true || data?.requiresApproval === 1 ? 1 : 0);
  const countries = parseCountriesInput(data?.countries === undefined ? null : data.countries);
  const maxTotal = parseMaxTotal(data?.maxTotalOrders);
  // Deadline and message exist for both links. Total items per person is a Personal links setting; the Public link has its own
  // limits: items per order (stored in the same column), total units, hold time and the "e-mail me" switch.
  const personal = type === 'PERSONAL_LINK';
  const endsAt = endOfDayUtc(data?.endsAt);
  if (endsAt && Date.parse(endsAt) < Date.now()) throw err('The deadline cannot be in the past', 400);
  const inviteNote = parseInviteNote(data?.inviteNote);
  const signoff = parseSignoff(data?.signoff);
  const maxUnits = personal ? parseMaxUnits(data?.maxUnitsPerPerson) : (parseUnitsPerOrder(data?.maxUnitsPerOrder) ?? UNITS_PER_ORDER_DEFAULT);
  const maxTotalUnits = personal ? null : parseMaxTotalUnits(data?.maxTotalUnits);
  const holdHours = personal ? null : (parseHoldDays(data?.holdDays) ?? HOLD_DAYS_DEFAULT * 24);
  const notifyOnRequest = personal ? 1 : parseSwitch(data?.notifyOnRequest);
  const id = randomId('PT-');
  const ts = now();
  const openToken = type === 'OPEN_PORTAL' ? newOpenToken() : null;
  // New channels always start as DRAFT: first activation runs the stock / captcha checks.
  const scoped = customer?.clientId != null;
  await db.prepare(`INSERT INTO redemption_portals
    (id,customer_id,name,type,slug,status,custom_title,custom_description,created_by,created_at,updated_at,
     requires_approval,open_token,countries_json,max_total_orders,captcha_required,ends_at,invite_note,max_units_per_person,
     max_total_units,hold_hours,notify_on_request,signoff${scoped ? ',client_id' : ''})
    VALUES (?1,?2,?3,?4,NULL,'DRAFT',?5,?6,?7,?8,?8,?9,?10,?11,?12,?17,?13,?14,?15,?18,?19,?20,?21${scoped ? ',?16' : ''})`).bind(
    id, customerId, name, type,
    textMax(data?.customTitle, 200, 'Campaign title', 'customTitle') || name,
    textMax(data?.customDescription, 1000, 'Campaign description', 'customDescription'),
    actor || customer?.email || 'client', ts,
    requiresApproval, openToken, countries ? JSON.stringify(countries) : null, maxTotal, endsAt, inviteNote, maxUnits,
    scoped ? Number(customer.clientId) : null, type === 'OPEN_PORTAL' ? 1 : 0, maxTotalUnits, holdHours, notifyOnRequest, signoff
  ).run();

  const items = Array.isArray(data?.items) ? data.items : [];
  if (items.length) await setPortalItems(db, customer, id, items, actor);
  await portalAudit(db, customer, { id }, 'channel.create', null,
    { type, requiresApproval: !!requiresApproval, maxTotalOrders: maxTotal, countries: countries?.length || 0,
      deadline: !!endsAt, note: !!inviteNote, signoff: !!signoff, maxUnitsPerPerson: maxUnits,
      ...(personal ? {} : { maxTotalUnits, holdDays: holdHours / 24, notifyOnRequest: !!notifyOnRequest }) });

  return { ok: true, portalId: id, type, status: 'DRAFT', openToken: openToken || undefined, openLink: openToken ? `/redeem/?open=${openToken}` : undefined };
}

// Lazy expiry for a screen load (no scheduler exists). Needs ctx.env so the requester notice can go out; without it nothing runs.
async function lazyExpiry(db, ctx, scope) {
  if (!ctx?.env) return;
  try {
    await expireDueReservations(db, ctx.env, scope, ctx);
  } catch (e) { console.error('screen expiry:', String(e?.message || e).slice(0, 120)); }
}

/**
 * Release every overdue pending reservation of one scope ({ clientId } | { customerId } | { portalId }) before stock is read or allocated.
 * Loops expirePending (25 per pass) until a pass finds nothing, with a cap; one indexed SELECT when nothing is due.
 */
export const EXPIRE_PASS_LIMIT = 25;
export const EXPIRE_PASS_CAP = 8;
export async function expireDueReservations(db, env, scope = {}, ctx = {}) {
  let total = 0;
  for (let pass = 0; pass < EXPIRE_PASS_CAP; pass++) {
    let res;
    try {
      res = await expirePending(db, env || {}, { ...scope, limit: EXPIRE_PASS_LIMIT, baseUrl: ctx.baseUrl, fetchImpl: ctx.fetchImpl, waitUntil: ctx.waitUntil });
    } catch (e) {
      console.error('expire due reservations:', String(e?.message || e).slice(0, 120));
      break;
    }
    total += res.expired;
    if (res.expired < EXPIRE_PASS_LIMIT) break;
  }
  return { expired: total };
}
export async function listPortals(db, customer, ctx = {}) {
  await ensureRedemptionSchema(db);
  const scoped = customer?.clientId != null;
  await lazyExpiry(db, ctx, scoped ? { clientId: Number(customer.clientId) } : { customerId: String(customer?.id ?? '') });
  const res = await db.prepare(`
    SELECT p.*, ${COUNT_COLUMNS}
    FROM redemption_portals p WHERE p.${scoped ? 'client_id' : 'customer_id'} = ?1 ORDER BY p.created_at DESC`)
    .bind(scoped ? Number(customer.clientId) : String(customer?.id ?? '')).all();
  const out = [];
  for (const r of res.results || []) out.push(shapePortal(await withOpenToken(db, r), r, { withToken: true }));
  return out;
}

export async function getPortal(db, customer, portalId, ctx = {}) {
  await ensureRedemptionSchema(db);
  const r = await withOpenToken(db, await ownedPortal(db, customer, portalId));
  await lazyExpiry(db, ctx, { portalId: r.id });
  const counts = await db.prepare(`SELECT ${COUNT_COLUMNS} FROM redemption_portals p WHERE p.id = ?1`).bind(r.id).first();
  const items = await db.prepare(
    'SELECT product_id, max_qty_per_order, sort_order FROM redemption_portal_items WHERE portal_id = ?1 ORDER BY sort_order ASC'
  ).bind(portalId).all();
  return { ...shapePortal(r, counts || {}, { withToken: true }), items: (items.results || []).map((it) => ({
    productId: it.product_id,
    maxQty: it.max_qty_per_order,
    sortOrder: int(it.sort_order, 0),
  })) };
}

/** Variants of the channel's products that have no inventory row (an open link needs none missing; a personal-links campaign needs one with a row). */
export async function missingStockRows(db, portalId) {
  const items = await portalItems(db, portalId);
  const rows = items.length ? await invLoadForProducts(db, items.map((r) => String(r.id))) : [];
  const have = new Set(rows.map((r) => invVariantKey(r.product_id, r.color_id, r.size)));
  const missing = [];
  let variants = 0;
  for (const p of items) {
    for (const cell of invProductMatrix(p)) {
      variants++;
      if (cell.colorId === null || !have.has(invVariantKey(String(p.id), cell.colorId, cell.size))) {
        missing.push({ productId: String(p.id), name: p.name || '', colorName: cell.colorName || '', size: cell.size || '' });
      }
    }
  }
  return { itemCount: items.length, missing, variants, withRows: variants - missing.length };
}

/**
 * Per product of a campaign: how many variants there are, how many have stock and how many units. Counts only (the client sees
 * its own stock on the Inventory tab). Used by the stock check card of the campaign page.
 */
export async function campaignStockCheck(db, customer, portalId) {
  await ensureRedemptionSchema(db);
  await ownedPortal(db, customer, portalId);
  const items = await portalItems(db, portalId);
  const rows = items.length ? await invLoadForProducts(db, items.map((r) => String(r.id))) : [];
  const byKey = new Map(rows.map((r) => [invVariantKey(r.product_id, r.color_id, r.size), int(r.available, 0)]));
  return items.map((p) => {
    let variants = 0, withRow = 0, inStock = 0, units = 0;
    for (const cell of invProductMatrix(p)) {
      variants++;
      const key = cell.colorId === null ? null : invVariantKey(String(p.id), cell.colorId, cell.size);
      if (key !== null && byKey.has(key)) {
        withRow++;
        const a = byKey.get(key);
        if (a > 0) { inStock++; units += a; }
      }
    }
    return { productId: String(p.id), name: p.name || '', variants, withStockRow: withRow, inStock, units };
  });
}

/** Names of the chosen products when NO variant of the whole campaign has stock left (empty list when anything can still be ordered). */
async function outOfStockProducts(db, portalId) {
  const items = await portalItems(db, portalId);
  if (!items.length) return [];
  const rows = await invLoadForProducts(db, items.map((r) => String(r.id)));
  if (rows.some((r) => int(r.available, 0) > 0)) return [];
  return items.map((p) => String(p.name || p.id));
}
// DRAFT -> ACTIVE and PAUSED -> ACTIVE need stock rows; first activation of an open portal also needs Turnstile keys.
async function changePortalStatus(db, customer, current, to, actor, env) {
  const from = normStatus(current.status);
  if (to === from) return;
  if (!PORTAL_STATUSES.includes(to)) throw err('Unknown status', 400);
  if (!(PORTAL_TRANSITIONS[from] || []).includes(to)) {
    throw err(`A ${from.toLowerCase()} channel cannot be changed to ${to.toLowerCase()}`, 409, { code: 'INVALID_TRANSITION' });
  }
  let captcha = false;
  if (to === 'ACTIVE') {
    const stock = await missingStockRows(db, current.id);
    if (!stock.itemCount) throw err('Add at least one product first', 409, { code: 'NO_ITEMS' });
    if (current.type === 'PERSONAL_LINK') {
      // A campaign may go live as soon as one variant has a stock row; the others show as out of stock to the people.
      if (stock.withRows < 1) {
        throw err('None of the chosen variants has a stock record yet. Ask Cyndi to add stock for at least one of them first.', 409,
          { code: 'NO_STOCK_ROWS', details: stock.missing.slice(0, 20) });
      }
    } else if (stock.missing.length) {
      throw err('Some products have no stock record yet. Ask Cyndi to add stock rows for them first.', 409,
        { code: 'MISSING_STOCK_ROWS', details: stock.missing.slice(0, 20) });
    }
    const dry = await outOfStockProducts(db, current.id);
    if (dry.length) {
      throw err(`Every chosen variant is out of stock (${dry.slice(0, 5).join(', ')}${dry.length > 5 ? ', ...' : ''}). Ask Cyndi to add stock before this goes live.`, 409,
        { code: 'OUT_OF_STOCK', details: dry.slice(0, 20) });
    }
    if (from === 'DRAFT' && current.type === 'OPEN_PORTAL') {
      if (!turnstileConfigured(env)) {
        throw err('The captcha keys are not configured yet, so this open link cannot go live.', 409, { code: 'CAPTCHA_NOT_CONFIGURED' });
      }
      captcha = true;
    }
  }
  const ts = now();
  const update = rdxBind(db, `UPDATE redemption_portals
    SET status = ?3, updated_at = ?4${captcha ? ', captcha_required = 1' : ''}
    WHERE id = ?1 AND customer_id = ?2 AND status = ?5`,
  [current.id, String(current.customer_id ?? ''), to, ts, current.status]);
  const clientId = (customer?.clientId ?? await auditClientIdForCustomer(db, customer?.id));
  const audit = auditStatement(db, {
    at: ts, actorKind: 'client_user', actorId: String(customer?.id ?? ''), clientId, entity: 'channel', entityId: current.id,
    action: 'channel.status', before: { status: from }, after: { status: to },
  }, 'changes() > 0 AND EXISTS (SELECT 1 FROM redemption_portals p WHERE p.id = ?12 AND p.status = ?13 AND p.updated_at = ?14)', [current.id, to, ts]);
  const results = await db.batch([update, audit]);
  if (!int(results[0]?.meta?.changes, 0)) throw err('The channel changed in the meantime. Reload and try again.', 409);
}

export async function updatePortal(db, customer, portalId, data, actor, env = {}) {
  await ensureRedemptionSchema(db);
  const current = await ownedPortal(db, customer, portalId);
  const sets = [], binds = [];
  for (const [key, col, max, label] of [
    ['name', 'name', 120, 'Campaign name'], ['customTitle', 'custom_title', 200, 'Campaign title'],
    ['customDescription', 'custom_description', 1000, 'Campaign description'],
  ]) {
    if (data?.[key] !== undefined) {
      const v = textMax(data[key], max, label, key);
      if (v) { sets.push(`${col}=?`); binds.push(v); }
    }
  }
  const audited = {};
  // M4 approval can never be switched off (the input is ignored, not trusted); M3 may switch it on or off.
  if (data?.requiresApproval !== undefined && current.type === 'PERSONAL_LINK') {
    const v = data.requiresApproval === true || data.requiresApproval === 1 ? 1 : 0;
    sets.push('requires_approval=?'); binds.push(v); audited.requiresApproval = !!v;
  } else if (current.type === 'OPEN_PORTAL' && int(current.requires_approval, 0) !== 1) {
    sets.push('requires_approval=?'); binds.push(1); // legacy open portal without the column value
  }
  if (data?.countries !== undefined) {
    const c = parseCountriesInput(data.countries);
    sets.push('countries_json=?'); binds.push(c ? JSON.stringify(c) : null); audited.countries = c ? c.length : 'all';
  }
  if (data?.maxTotalOrders !== undefined) {
    const m = parseMaxTotal(data.maxTotalOrders);
    sets.push('max_total_orders=?'); binds.push(m); audited.maxTotalOrders = m;
  }
  if (data?.endsAt !== undefined) {
    const ends = endOfDayUtc(data.endsAt);
    // Re-saving the stored day is always fine; a new day must not be in the past.
    if (ends && ends !== current.ends_at && Date.parse(ends) < Date.now()) throw err('The deadline cannot be in the past', 400);
    sets.push('ends_at=?'); binds.push(ends); audited.deadline = !!ends;
  }
  if (data?.inviteNote !== undefined) {
    const note = parseInviteNote(data.inviteNote);
    sets.push('invite_note=?'); binds.push(note); audited.note = !!note;
  }
  if (data?.signoff !== undefined) {
    const so = parseSignoff(data.signoff);
    sets.push('signoff=?'); binds.push(so); audited.signoff = !!so;
  }
  if (current.type === 'PERSONAL_LINK' && data?.maxUnitsPerPerson !== undefined) {
    const m = parseMaxUnits(data.maxUnitsPerPerson);
    sets.push('max_units_per_person=?'); binds.push(m); audited.maxUnitsPerPerson = m;
  }
  if (current.type === 'OPEN_PORTAL') {
    if (data?.maxUnitsPerOrder !== undefined) {
      const m = parseUnitsPerOrder(data.maxUnitsPerOrder) ?? UNITS_PER_ORDER_DEFAULT;
      sets.push('max_units_per_person=?'); binds.push(m); audited.maxUnitsPerOrder = m;
    }
    if (data?.maxTotalUnits !== undefined) {
      const m = parseMaxTotalUnits(data.maxTotalUnits);
      sets.push('max_total_units=?'); binds.push(m); audited.maxTotalUnits = m;
    }
    if (data?.holdDays !== undefined) {
      const h = parseHoldDays(data.holdDays) ?? HOLD_DAYS_DEFAULT * 24;
      sets.push('hold_hours=?'); binds.push(h); audited.holdDays = h / 24;
    }
    if (data?.notifyOnRequest !== undefined) {
      const v = parseSwitch(data.notifyOnRequest);
      sets.push('notify_on_request=?'); binds.push(v); audited.notifyOnRequest = !!v;
    }
  }
  if (sets.length) {
    sets.push('updated_at=?'); binds.push(now());
    binds.push(portalId, String(current.customer_id ?? ''));
    await db.prepare(`UPDATE redemption_portals SET ${sets.join(',')} WHERE id=? AND customer_id=?`).bind(...binds).run();
    if (Object.keys(audited).length) await portalAudit(db, customer, current, 'channel.settings', null, audited);
  }
  if (data?.status !== undefined) {
    // The retired TEST status is refused like any unknown value (a leftover TEST row is only ever READ as DRAFT).
    if (trimmed(data.status).toUpperCase() === 'TEST') throw err('Unknown status', 400);
    const to = normStatus(trimmed(data.status));
    if (!PORTAL_STATUSES.includes(to)) throw err('Unknown status', 400);
    await changePortalStatus(db, customer, current, to, actor, env);
  }
  if (Array.isArray(data?.items)) await setPortalItems(db, customer, portalId, data.items, actor);
  return { ok: true };
}

/** Replace the secret open link. The old link stops working immediately. */
export async function rotateOpenToken(db, customer, portalId, actor) {
  await ensureRedemptionSchema(db);
  const current = await ownedPortal(db, customer, portalId);
  if (current.type !== 'OPEN_PORTAL') throw err('Only an open portal has a shared link', 409);
  const token = newOpenToken();
  const res = await db.prepare(`UPDATE redemption_portals SET open_token = ?3, updated_at = ?4
    WHERE id = ?1 AND customer_id = ?2`).bind(current.id, String(current.customer_id ?? ''), token, now()).run();
  if (!int(res?.meta?.changes, 0)) throw err('Portal not found', 404);
  await portalAudit(db, customer, current, 'channel.rotate_link', null, null);
  return { ok: true, openToken: token, openLink: `/redeem/?open=${token}` };
}

/**
 * A new preview link for one campaign of the caller's company (DRAFT, ACTIVE or PAUSED). Each call makes a new token valid for 7 days.
 * The campaign is found through the session member (client scope), never through a value of the request: another company's id is a 404.
 */
export async function issuePreviewLink(db, customer, portalId) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  if (!PREVIEW_PORTAL_STATUSES.includes(normStatus(portal.status))) {
    throw err('A closed campaign has no preview.', 409, { code: 'NOT_PREVIEWABLE' });
  }
  if (portalEnded(portal)) throw err('This campaign has ended, so it has no preview.', 409, { code: 'ENDED' });
  // At most 20 preview links per member and campaign per hour (the e-mail has its own, lower limit).
  let hit;
  try { hit = await throttleHit(db, `preview-issue:${portal.id}:${String(customer?.id ?? '')}`, PREVIEW_ISSUE_LIMIT); } catch {
    throw err('Service temporarily unavailable', 503, { code: 'THROTTLE_UNAVAILABLE' }); // fail closed
  }
  if (hit.limited) {
    const mins = Math.max(1, Math.ceil((Number(hit.retryAfter) || 60) / 60));
    throw err(`You can open ${PREVIEW_ISSUE_LIMIT.limit} previews per campaign per hour. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, 429,
      { code: 'PREVIEW_LINK_LIMIT', retryAfter: hit.retryAfter });
  }
  const { token, expiresAt } = await createPreviewToken(db, portal, customer?.id);
  await portalAudit(db, customer, portal, 'campaign.preview_link', null, null);
  return { ok: true, previewLink: previewPath(token), expiresAt };
}

export async function setPortalItems(db, customer, portalId, items, actor) {
  await ensureRedemptionSchema(db);
  await ownedPortal(db, customer, portalId);
  const allowed = new Set();
  // Client tier: only products of the caller's own client. The old per-account showcase pool is retired (D30): it is not read.
  // Hidden products are never offered to a client; a database without the `hidden` column has nothing hidden.
  let rows;
  if (customer?.clientId != null) {
    try {
      rows = await db.prepare('SELECT id FROM showcase_products WHERE client_id = ?1 AND COALESCE(hidden, 0) = 0').bind(Number(customer.clientId)).all();
    } catch (e) {
      if (!/no such column: hidden/i.test(e?.message || '')) throw e;
      rows = await db.prepare('SELECT id FROM showcase_products WHERE client_id = ?1').bind(Number(customer.clientId)).all();
    }
  } else {
    rows = await db.prepare('SELECT id FROM showcase_products').all();
  }
  for (const r of rows.results || []) allowed.add(String(r.id));
  const list = items.slice(0, 200).map((it, i) => {
    const productId = String(it?.productId || it?.id || '').trim();
    if (!productId || !allowed.has(productId)) {
      throw err(`Product ${productId || '(empty)'} is not in the catalogue`, 400);
    }
    const rawMax = it?.maxQty;
    let maxQty = null;
    if (rawMax !== null && rawMax !== undefined && String(rawMax).trim() !== '') {
      maxQty = Math.max(1, Math.min(10000, int(rawMax, 1)));
    }
    return { productId, maxQty, sortOrder: i };
  });
  await db.prepare('DELETE FROM redemption_portal_items WHERE portal_id = ?1').bind(portalId).run();
  for (const it of list) {
    await db.prepare(`INSERT OR REPLACE INTO redemption_portal_items
      (portal_id,product_id,max_qty_per_order,sort_order) VALUES (?1,?2,?3,?4)`).bind(
      portalId, it.productId, it.maxQty, it.sortOrder
    ).run();
  }
  await portalAudit(db, customer, { id: portalId }, 'channel.items', null, { count: list.length });
  return { ok: true, count: list.length };
}

/**
 * Check a pasted or uploaded list without storing anything: per-line reasons (line numbers as typed), duplicates inside the
 * list and against the people already in the campaign. Each entry is { name, email, line? }; `line` is the line number the
 * client saw (header and blank lines included), otherwise the position in the list.
 */
function checkPeople(list, existing, dedupe) {
  const seen = new Map();
  const ready = [];
  const problems = [];
  let invalid = 0, duplicates = 0;
  const problem = (line, reason, kind) => {
    if (kind === 'duplicate') duplicates++; else invalid++;
    if (problems.length < PROBLEMS_SHOWN) problems.push({ line, reason });
  };
  list.forEach((inv, i) => {
    const line = Number.isInteger(inv?.line) && inv.line > 0 ? inv.line : i + 1;
    const rawName = typeof (inv?.name ?? inv?.recipientName) === 'string' ? (inv?.name ?? inv?.recipientName) : '';
    const rawEmail = typeof (inv?.email ?? inv?.recipientEmail) === 'string' ? (inv?.email ?? inv?.recipientEmail) : '';
    const name = rawName.trim();
    const email = normEmail(rawEmail);
    if (!name) return problem(line, 'The name is missing', 'invalid');
    if (name.length > 120) return problem(line, tooLongMessage('Name', 120, name.length), 'invalid');
    if (CONTROL_RE.test(name) || CONTROL_RE.test(rawEmail.trim())) return problem(line, 'The line contains control characters', 'invalid');
    if (!email) return problem(line, 'The e-mail is missing', 'invalid');
    if (email.length > 254) return problem(line, 'The e-mail is longer than 254 characters', 'invalid');
    if (!PERSON_EMAIL_RE.test(email)) return problem(line, 'The e-mail is not valid', 'invalid');
    if (dedupe && existing.has(email)) return problem(line, 'This e-mail is already in the campaign', 'duplicate');
    if (dedupe && seen.has(email)) return problem(line, `This e-mail is already on line ${seen.get(email)}`, 'duplicate');
    seen.set(email, line);
    ready.push({ name, email });
  });
  return { ready, problems, invalid, duplicates };
}

/**
 * Add people to a Personal links campaign. options: { dryRun, confirmed }.
 * A dry run returns the same counts and the first 50 problems and stores nothing. Limits: 1000 per call, 2000 per campaign;
 * rows go in through db.batch in chunks of 50.
 */
export async function importInvites(db, customer, portalId, invites, actor, dedupe = true, options = {}) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  if (portal.type !== 'PERSONAL_LINK') throw err('Invites are only for Personal links', 409);
  if (normStatus(portal.status) === 'CLOSED') throw err('This channel is closed', 409);
  const list = Array.isArray(invites) ? invites : [];
  if (!list.length) throw err('No recipients provided', 400);
  if (list.length > MAX_PEOPLE_PER_IMPORT) {
    throw err(`A paste or file can hold at most ${MAX_PEOPLE_PER_IMPORT} recipients. Split it into smaller parts.`, 400, { code: 'IMPORT_TOO_LARGE' });
  }
  const dryRun = options?.dryRun === true;
  const rows = (await db.prepare('SELECT recipient_email FROM redemption_invites WHERE portal_id = ?1').bind(portalId).all()).results || [];
  const existing = new Set(rows.map((r) => normEmail(r.recipient_email)));
  const checked = checkPeople(list, existing, dedupe);
  if (rows.length + checked.ready.length > MAX_PEOPLE_PER_CAMPAIGN) {
    throw err(`A campaign can hold ${MAX_PEOPLE_PER_CAMPAIGN} recipients. This one has ${rows.length} and you are adding ${checked.ready.length}.`, 409,
      { code: 'PEOPLE_LIMIT' });
  }
  const summary = {
    ok: true, dryRun, total: list.length, ready: checked.ready.length, invalid: checked.invalid, duplicates: checked.duplicates,
    skipped: checked.invalid + checked.duplicates, problems: checked.problems,
    problemsShown: checked.problems.length, existing: rows.length, limit: MAX_PEOPLE_PER_CAMPAIGN,
  };
  if (dryRun) return { ...summary, added: 0 };
  const withClient = portal.client_id != null;
  const ts = now();
  const stmts = checked.ready.map((p) => db.prepare(`INSERT INTO redemption_invites
      (id,portal_id,recipient_name,recipient_email,token,email_status,created_at,email_norm,is_test${withClient ? ',client_id' : ''})
      VALUES (?1,?2,?3,?4,?5,'PENDING',?6,?7,0${withClient ? ',?8' : ''})`).bind(
    randomId('IN-'), portalId, p.name, p.email, inviteToken(), ts, p.email, ...(withClient ? [Number(portal.client_id)] : [])));
  for (let i = 0; i < stmts.length; i += IMPORT_CHUNK) await db.batch(stmts.slice(i, i + IMPORT_CHUNK));
  const added = stmts.length;
  await portalAudit(db, customer, portal, 'invites.import', null,
    { added, skipped: summary.skipped, confirmed: options?.confirmed === true });
  return { ...summary, added };
}

const PERSON_WORD_SQL = `CASE
    WHEN i.is_redeemed = 1 THEN CASE
      WHEN o.approval_status = 'PENDING' THEN 'Action needed'
      WHEN o.approval_status = 'REJECTED' OR o.status = 'cancelled' THEN 'Closed'
      WHEN o.status IN ('shipped', 'in_transit') THEN 'Shipped'
      WHEN o.status = 'delivered' THEN 'Delivered'
      ELSE 'Pending Cyndi' END
    WHEN i.revoked_at IS NOT NULL THEN 'Closed'
    WHEN ?2 = 1 THEN 'Closed'
    WHEN i.email_status IN ('PENDING', 'FAILED') THEN 'Not sent'
    ELSE 'Waiting for recipient' END`;
const SHIP_SELECT_ON = `,
    (SELECT s.carrier FROM shipments s WHERE s.order_no = o.order_no ORDER BY s.id LIMIT 1) AS carrier,
    (SELECT s.tracking_no FROM shipments s WHERE s.order_no = o.order_no ORDER BY s.id LIMIT 1) AS tracking_no,
    (SELECT s.tracking_url FROM shipments s WHERE s.order_no = o.order_no ORDER BY s.id LIMIT 1) AS tracking_url`;
const SHIP_SELECT_OFF = ", NULL AS carrier, NULL AS tracking_no, NULL AS tracking_url";
const httpUrlOnly = (v) => { try { const u = new URL(String(v || '')); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : ''; } catch { return ''; } };

function linkState(r, ended) {
  if (Number(r.is_redeemed) === 1) return 'redeemed';
  if (r.revoked_at) return 'revoked';
  if (ended) return 'expired';
  if (r.email_status === 'FAILED') return 'failed';
  if (r.email_status === 'PENDING') return 'not_sent';
  if (r.email_status === 'SENDING') return 'sending';
  return 'sent';
}
function shapePerson(r, ended) {
  return {
    id: r.id, name: r.recipient_name, email: r.recipient_email,
    word: r.word, linkState: linkState(r, ended),
    emailStatus: r.email_status, emailSentAt: r.email_sent_at, emailError: r.email_error || '',
    sendCount: int(r.send_count, 0), remindCount: int(r.remind_count, 0), remindedAt: r.reminded_at || null,
    revokedAt: r.revoked_at || null, firstOpenedAt: r.first_opened_at || null, isTest: int(r.is_test, 0) === 1,
    redeemed: Number(r.is_redeemed) === 1, redeemedAt: r.redeemed_at, orderId: r.order_id || '',
    order: r.order_id && r.o_status != null ? {
      orderNo: r.order_id, status: r.o_status, approvalStatus: r.o_approval || '', units: int(r.o_units, 0), country: r.o_country || '', city: r.o_city || '',
      carrier: r.carrier || '', trackingNo: r.tracking_no || '', trackingUrl: httpUrlOnly(r.tracking_url),
    } : null,
    created: day(r.created_at),
  };
}
// Filter chips of the Recipients table. Words are fixed literals (never user text).
const FILTER_SQL = {
  notsent: ` AND ${PERSON_WORD_SQL} = 'Not sent'`,
  notordered: ` AND ${PERSON_WORD_SQL} IN ('Not sent', 'Waiting for recipient')`,
  needs: ` AND ${PERSON_WORD_SQL} = 'Action needed'`,
  ordered: ' AND i.is_redeemed = 1',
};
const filterSql = (f) => FILTER_SQL[String(f || '')] || '';
async function peopleRows(db, portal, { limit, offset, q = '', all = false, filter = '' }) {
  const ended = portalEnded(portal) ? 1 : 0;
  const needle = text(q, 40).toLowerCase();
  const build = (ship) => `SELECT i.id, i.recipient_name, i.recipient_email, i.email_status, i.email_sent_at, i.email_error, i.send_count,
      i.remind_count, i.reminded_at, i.revoked_at, i.first_opened_at, i.is_test, i.is_redeemed, i.redeemed_at, i.order_id, i.created_at,
      o.status AS o_status, o.approval_status AS o_approval, o.item_count AS o_units, o.shipping_country_code AS o_country, o.shipping_city AS o_city, ${PERSON_WORD_SQL} AS word${ship}
    FROM redemption_invites i LEFT JOIN orders o ON o.order_no = i.order_id
    WHERE i.portal_id = ?1${needle ? " AND (instr(lower(i.recipient_name), ?3) > 0 OR instr(i.email_norm, ?3) > 0)" : ''}${filterSql(filter)}
    ORDER BY i.rowid ASC${all ? '' : ` LIMIT ${limit} OFFSET ${offset}`}`;
  const binds = needle ? [portal.id, ended, needle] : [portal.id, ended];
  let res;
  try { res = await db.prepare(build(SHIP_SELECT_ON)).bind(...binds).all(); } catch (e) {
    if (!/no such table|no such column/i.test(e?.message || '')) throw e;
    res = await db.prepare(build(SHIP_SELECT_OFF)).bind(...binds).all();
  }
  return (res.results || []).map((r) => shapePerson(r, ended === 1));
}

/** One page of people (default 100, at most 500) with the total, so nobody is cut off silently. */
export async function listInvitesPage(db, customer, portalId, { limit = PEOPLE_PAGE_DEFAULT, offset = 0, q = '', filter = '' } = {}) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  const lim = Math.min(PEOPLE_PAGE_MAX, Math.max(1, int(limit, PEOPLE_PAGE_DEFAULT)));
  const off = Math.max(0, int(offset, 0));
  const needle = text(q, 40).toLowerCase();
  const ended = portalEnded(portal) ? 1 : 0;
  const total = int((await db.prepare(`SELECT COUNT(*) AS n FROM redemption_invites i LEFT JOIN orders o ON o.order_no = i.order_id WHERE i.portal_id = ?1 AND ?2 IN (0, 1)${needle
    ? ' AND (instr(lower(i.recipient_name), ?3) > 0 OR instr(i.email_norm, ?3) > 0)' : ''}${filterSql(filter)}`)
    .bind(...(needle ? [portal.id, ended, needle] : [portal.id, ended])).first())?.n, 0);
  return { invites: await peopleRows(db, portal, { limit: lim, offset: off, q, filter }), total, limit: lim, offset: off };
}

/** Every person of the campaign (at most 2000), for the callers that need the whole list. */
export async function listInvites(db, customer, portalId) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  return peopleRows(db, portal, { all: true });
}

/** Counters over all people of one campaign: each person is counted in exactly one state. */
export async function peopleSummary(db, customer, portalId) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  const ended = portalEnded(portal) ? 1 : 0;
  const res = await db.prepare(`SELECT ${PERSON_WORD_SQL} AS word, COUNT(*) AS n, SUM(CASE WHEN i.is_redeemed = 1 THEN 1 ELSE 0 END) AS ord
    FROM redemption_invites i LEFT JOIN orders o ON o.order_no = i.order_id WHERE i.portal_id = ?1 GROUP BY word`).bind(portal.id, ended).all();
  const by = Object.fromEntries((res.results || []).map((r) => [r.word, int(r.n, 0)]));
  const ordered = (res.results || []).reduce((a, r) => a + int(r.ord, 0), 0);
  const remind = await db.prepare(`SELECT COUNT(*) AS n FROM redemption_invites i WHERE i.portal_id = ?1 AND ${REMIND_ELIGIBLE_SQL}`)
    .bind(portal.id, new Date(Date.now() - REMIND_AFTER_MS).toISOString(), REMIND_MAX).first().catch(() => null);
  return {
    people: Object.values(by).reduce((a, b) => a + b, 0),
    notSent: by['Not sent'] || 0, waiting: by['Waiting for recipient'] || 0, actionNeeded: by['Action needed'] || 0,
    pendingCyndi: by['Pending Cyndi'] || 0, shipped: by.Shipped || 0, delivered: by.Delivered || 0, closed: by.Closed || 0,
    ordered, notOrdered: (by['Not sent'] || 0) + (by['Waiting for recipient'] || 0),
    canRemind: ended ? 0 : int(remind?.n, 0),
  };
}

function csvCell(v) {
  let t = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return `"${t.replace(/"/g, '""')}"`;
}
/** CSV of the people with their status. No street, phone or postal code; every cell quoted, formulas defused. */
export async function exportInvitesCsv(db, customer, portalId) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  const people = await peopleRows(db, portal, { all: true });
  const head = ['Name', 'E-mail', 'Link', 'Sent', 'Ordered', 'Order', 'Status', 'Units', 'Carrier', 'Tracking number', 'Tracking link'];
  const lines = [head.map(csvCell).join(',')];
  for (const p of people) {
    lines.push([p.name, p.email, p.linkState, p.emailSentAt ? day(p.emailSentAt) : '', p.redeemedAt ? day(p.redeemedAt) : '',
      p.order?.orderNo || '', p.word, p.order ? p.order.units : '', p.order?.carrier || '', p.order?.trackingNo || '', p.order?.trackingUrl || '']
      .map(csvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** The client withdraws one person's link before it was used. Returns 409 when the person already redeemed or was revoked. */
export async function revokeInvite(db, customer, portalId, inviteId) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  const ts = now();
  const clientId = customer?.clientId ?? await auditClientIdForCustomer(db, customer?.id);
  const results = await db.batch([
    rdxBind(db, `UPDATE redemption_invites SET revoked_at = ?3, sending_at = NULL
      WHERE id = ?1 AND portal_id = ?2 AND is_redeemed = 0 AND revoked_at IS NULL`, [String(inviteId || ''), portal.id, ts]),
    auditStatement(db, {
      at: ts, actorKind: 'client_user', actorId: String(customer?.id ?? ''), clientId, entity: 'channel', entityId: portal.id,
      action: 'invite.revoke', after: { invite: String(inviteId || '') },
    }, 'changes() > 0', []),
  ]);
  if (!int(results[0]?.meta?.changes, 0)) {
    const exists = await db.prepare('SELECT 1 AS n FROM redemption_invites WHERE id = ?1 AND portal_id = ?2').bind(String(inviteId || ''), portal.id).first();
    throw err(exists ? 'This person already used the link or the link was already revoked' : 'Person not found', exists ? 409 : 404);
  }
  return { ok: true };
}

/** Replace a person's address before they redeem: new link (the old one stops working), back to "Not sent". */
export async function replaceInviteEmail(db, customer, portalId, inviteId, newEmail) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  if (normStatus(portal.status) === 'CLOSED') throw err('This channel is closed', 409);
  const email = normEmail(textMax(newEmail, 254, 'E-mail', 'email'));
  if (CONTROL_RE.test(String(newEmail || '')) || !PERSON_EMAIL_RE.test(email)) throw err('The e-mail is not valid', 400);
  const dup = await db.prepare('SELECT 1 AS n FROM redemption_invites WHERE portal_id = ?1 AND email_norm = ?2 AND id <> ?3')
    .bind(portal.id, email, String(inviteId || '')).first();
  if (dup) throw err('This e-mail is already in the campaign', 409, { code: 'DUPLICATE' });
  const ts = now();
  const clientId = customer?.clientId ?? await auditClientIdForCustomer(db, customer?.id);
  // send_count is kept: it is part of the mail idempotency key, so a new address never reuses an old key.
  const results = await db.batch([
    rdxBind(db, `UPDATE redemption_invites SET recipient_email = ?3, email_norm = ?3, token = ?4, email_status = 'PENDING',
        email_sent_at = NULL, email_error = NULL, sending_at = NULL, first_opened_at = NULL, reminded_at = NULL, remind_count = 0
      WHERE id = ?1 AND portal_id = ?2 AND is_redeemed = 0 AND revoked_at IS NULL`,
    [String(inviteId || ''), portal.id, email, inviteToken()]),
    auditStatement(db, {
      at: ts, actorKind: 'client_user', actorId: String(customer?.id ?? ''), clientId, entity: 'channel', entityId: portal.id,
      action: 'invite.replace_email', after: { invite: String(inviteId || '') },
    }, 'changes() > 0', []),
  ]);
  if (!int(results[0]?.meta?.changes, 0)) {
    const exists = await db.prepare('SELECT 1 AS n FROM redemption_invites WHERE id = ?1 AND portal_id = ?2').bind(String(inviteId || ''), portal.id).first();
    throw err(exists ? 'The address can only be replaced before the person redeems and while the link is not revoked' : 'Person not found', exists ? 409 : 404);
  }
  return { ok: true };
}

/**
 * Close a campaign. With alsoRejectPending (default) the requests still waiting for approval are rejected and their stock
 * released, 25 per call: call again while `remaining > 0` (a closed campaign accepts the call to finish). Orders already
 * approved or pre-approved are not touched.
 */
export async function closeCampaign(db, customer, portalId, { alsoRejectPending = true } = {}, actor, env = {}, ctx = {}) {
  await ensureRedemptionSchema(db);
  const current = await ownedPortal(db, customer, portalId);
  if (normStatus(current.status) !== 'CLOSED') await changePortalStatus(db, customer, current, 'CLOSED', actor, env);
  // A closed Public link keeps its waiting requests: the client can still review them and they expire normally.
  if (current.type === 'OPEN_PORTAL') alsoRejectPending = false;
  let rejected = 0, remaining = 0;
  if (alsoRejectPending) {
    const rows = (await db.prepare(`SELECT order_no FROM orders WHERE portal_id = ?1 AND approval_status = 'PENDING' AND is_test = 0
      ORDER BY created_at ASC LIMIT 26`).bind(current.id).all()).results || [];
    for (const row of rows.slice(0, 25)) {
      try {
        await reviewRedemptionOrder(db, row.order_no, 'REJECT', actor, 'The campaign was closed', {
          role: 'client', customerId: String(customer?.id ?? ''), clientId: customer?.clientId, env, ...ctx,
        });
        rejected++;
      } catch (e) {
        if (e?.status !== 409) console.error('close campaign reject:', String(e?.message || e).slice(0, 120));
      }
    }
    remaining = Math.max(0, rows.length - 25);
  }
  await portalAudit(db, customer, current, 'channel.close', null, { alsoRejectPending: !!alsoRejectPending, rejected });
  return { ok: true, status: 'CLOSED', rejected, remaining };
}

/** Manual "I sent these myself": only PENDING or FAILED rows move to SENT; nothing else is touched. */
export async function markInvitesSent(db, customer, portalId, ids) {
  await ensureRedemptionSchema(db);
  await ownedPortal(db, customer, portalId);
  const list = Array.isArray(ids) ? ids.slice(0, 1000).map(String) : [];
  if (!list.length) return { ok: true, updated: 0 };
  const res = await db.prepare(`UPDATE redemption_invites
    SET email_status = 'SENT', email_sent_at = ?3, email_error = NULL, sending_at = NULL
    WHERE portal_id = ?1 AND is_redeemed = 0 AND email_status IN ('PENDING','FAILED')
      AND id IN (SELECT value FROM json_each(?2))`).bind(portalId, JSON.stringify(list), now()).run();
  return { ok: true, updated: int(res?.meta?.changes, 0) };
}

export async function getInviteTokens(db, customer, portalId) {
  await ensureRedemptionSchema(db);
  await ownedPortal(db, customer, portalId);
  const res = await db.prepare(
    'SELECT id,recipient_name,recipient_email,token,is_redeemed FROM redemption_invites WHERE portal_id = ?1 AND revoked_at IS NULL ORDER BY rowid ASC LIMIT 2000'
  ).bind(portalId).all();
  return (res.results || []).map((r) => ({
    id: r.id, name: r.recipient_name, email: r.recipient_email, token: r.token,
    redeemed: Number(r.is_redeemed) === 1,
  }));
}

// ---------------- Public redemption (no login) ----------------

async function portalItems(db, portalId) {
  // Hidden products are never offered. A database that has no `hidden` column yet has nothing hidden.
  // The customer-facing detail columns are optional: an older database without them still lists the products.
  const sql = (extra, hiddenFilter) => `
    SELECT p.id, p.sku, p.name, p.image, p.colors_json, p.sizes_json${extra},
           i.max_qty_per_order, i.sort_order
    FROM redemption_portal_items i JOIN showcase_products p ON p.id = i.product_id
    WHERE i.portal_id = ?1${hiddenFilter} ORDER BY i.sort_order ASC`;
  const DETAIL = ', p.description, p.features_json, p.materials, p.gallery_json, p.size_chart';
  for (const [extra, hidden] of [[DETAIL, ' AND COALESCE(p.hidden, 0) = 0'], [DETAIL, ''], ['', ' AND COALESCE(p.hidden, 0) = 0'], ['', '']]) {
    try {
      return (await db.prepare(sql(extra, hidden)).bind(portalId).all()).results || [];
    } catch (e) {
      if (!/no such column/i.test(e?.message || '')) throw e;
    }
  }
  return [];
}


// The recipient page (personal and open links) gets no stock information at all: every variant is listed as selectable and the
// server decides at submit.
// Only what a recipient may see about a product. Every value is cut to size and every URL must be http(s) or a same-origin path.
const safeUrl = (u) => {
  const v = typeof u === 'string' ? u.trim() : '';
  return v.length <= 1000 && (/^https?:\/\/[^\s]+$/i.test(v) || /^\/(?!\/)[^\s]*$/.test(v)) ? v : '';
};
const cutText = (v, max) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, max) : '');
const safeHex = (v) => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v.trim()) ? v.trim() : '');
function publicProduct(r) {
  const colors = arrayOf(parseJson(r.colors_json, []));
  const sizes = arrayOf(parseJson(r.sizes_json, [])).filter((s) => typeof s === 'string');
  const maxQty = r.max_qty_per_order === null || r.max_qty_per_order === undefined ? null : int(r.max_qty_per_order, 1);
  const variants = [];
  for (const c of colors.length ? colors : [null]) {
    const colorId = c && typeof c.id === 'string' ? c.id : '';
    for (const size of sizes.length ? sizes : ['']) {
      variants.push({ colorId, colorName: c?.name || '', colorHex: safeHex(c?.hex), size: size || 'OS' });
    }
  }
  return {
    id: String(r.id), sku: r.sku || String(r.id), name: r.name || 'Product',
    image: safeUrl(r.image),
    gallery: arrayOf(parseJson(r.gallery_json, [])).map(safeUrl).filter(Boolean).slice(0, 8),
    description: cutText(r.description, 2000),
    features: arrayOf(parseJson(r.features_json, [])).map((f) => cutText(f, 200)).filter(Boolean).slice(0, 12),
    materials: cutText(r.materials, 300),
    sizeChart: safeUrl(r.size_chart),
    colors: colors.filter((c) => c && typeof c === 'object').map((c) => ({ id: String(c.id || ''), name: cutText(c.name, 60), hex: safeHex(c.hex), image: safeUrl(c.image) })),
    sizes, variants, maxQty,
  };
}

/** The optional contact address for the privacy notice (Pages variable PRIVACY_CONTACT_EMAIL); '' when unset or not an address. */
export function privacyContact(env) {
  const v = String(env?.PRIVACY_CONTACT_EMAIL || '').trim();
  return v.length <= 254 && PERSON_EMAIL_RE.test(v) ? v : '';
}
async function redemptionBrand(db, portal) {
  const fallback = { clientName: '' };
  if (portal?.client_id == null) return fallback;
  try {
    const r = await db.prepare('SELECT name, code FROM clients WHERE id = ?1').bind(Number(portal.client_id)).first();
    // Resolve branding from the owner of the validated link, never a campaign title or a URL parameter.
    return { clientName: r?.name || '', ...(r?.code === 'HRT' ? { theme: 'hrt-a1' } : {}) };
  } catch { return fallback; }
}

function lookupFailed(message) {
  return err(message, 404, { lookupFailed: true });
}

async function loadPublicPortal(db, { token, open, preview }) {
  await ensureRedemptionSchema(db);
  let invite = null, portal;
  if (preview) {
    // A preview token is resolved by its hash. Unknown, malformed and expired tokens get the same answer; a closed campaign has no preview.
    portal = await findPreviewPortal(db, String(preview));
    if (!portal) throw lookupFailed('This page is not available.');
    const pStatus = normStatus(portal.status);
    if (!PREVIEW_PORTAL_STATUSES.includes(pStatus)) throw lookupFailed('This page is not available.');
    // The same deadline rule as the real link: a campaign past its end date shows the ended page (410 ENDED) in a preview too.
    if (portalEnded(portal)) throw err('This offer has ended.', 410, { code: 'ENDED' });
    return { portal, invite: null, status: pStatus, preview: true };
  }
  if (token) {
    if (!INVITE_TOKEN_RE.test(String(token))) throw lookupFailed('This link is invalid');
    invite = await db.prepare('SELECT * FROM redemption_invites WHERE token = ?1').bind(token).first();
    if (!invite) throw lookupFailed('This link is invalid');
    portal = await db.prepare("SELECT * FROM redemption_portals WHERE id = ?1 AND type = 'PERSONAL_LINK'")
      .bind(invite.portal_id).first();
  } else {
    if (!OPEN_TOKEN_RE.test(String(open || ''))) throw lookupFailed('This link is invalid');
    portal = await db.prepare("SELECT * FROM redemption_portals WHERE open_token = ?1 AND type = 'OPEN_PORTAL'")
      .bind(open).first();
  }
  if (!portal) throw lookupFailed('This portal is not available');
  const status = normStatus(portal.status);
  if (status === 'PAUSED') throw err('This portal is currently paused', 410);
  if (status === 'CLOSED') {
    if (portal.type === 'OPEN_PORTAL') throw err('This offer has ended.', 410, { code: 'ENDED' });
    throw err('This portal is closed', 410);
  }
  if (status !== 'ACTIVE') throw err('This portal is not available', 404); // DRAFT, or an unknown value: never live
  if (invite?.revoked_at && Number(invite.is_redeemed) !== 1) {
    throw err('This link is no longer valid. Please ask the person who sent it to you.', 410, { code: 'REVOKED' });
  }
  // The deadline is checked on every read. A person who already ordered can still see the status of the order.
  if (portalEnded(portal) && !(invite && Number(invite.is_redeemed) === 1)) {
    throw err('This offer has ended.', 410, { code: 'ENDED' });
  }
  return { portal, invite, status, preview: false };
}

const TRACK_LABELS = {
  awaiting_approval: 'Waiting for approval',
  preparing: 'Being prepared for dispatch',
  shipped: 'Shipped',
  in_transit: 'In transit',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  rejected: 'Not approved',
  expired: 'Expired',
};

/** Status only: carrier / tracking info, never a name, address or e-mail. */
async function orderTrackView(db, orderNo) {
  const o = await db.prepare(`SELECT order_no, status, approval_status, fulfilment_status, is_test, reviewed_by, review_note
    FROM orders WHERE order_no = ?1`).bind(orderNo).first();
  if (!o) return null;
  let state;
  if (o.approval_status === 'REJECTED') {
    state = o.reviewed_by === REQUESTER_LABEL ? 'cancelled' : (o.reviewed_by === EXPIRED_LABEL ? 'expired' : 'rejected');
  } else if (o.status === 'cancelled') state = 'cancelled';
  else if (o.approval_status === 'PENDING') state = 'awaiting_approval';
  else if (['shipped', 'in_transit', 'delivered'].includes(o.status)) state = o.status;
  else state = 'preparing';
  let shipments = [];
  try {
    const res = await db.prepare(`SELECT carrier, tracking_no, tracking_url, status, eta FROM shipments
      WHERE order_no = ?1 ORDER BY id LIMIT 10`).bind(orderNo).all();
    shipments = (res.results || []).map((s) => ({
      carrier: s.carrier || '', trackingNo: s.tracking_no || '', trackingUrl: s.tracking_url || '',
      status: s.status || '', eta: s.eta || '',
    }));
  } catch { shipments = []; }
  return { orderNo: o.order_no, state, label: TRACK_LABELS[state], isTest: int(o.is_test, 0) === 1, shipments, canCancel: state === 'awaiting_approval' };
}

export async function trackRedemption(db, trackToken) {
  await ensureRedemptionSchema(db);
  if (!TRACK_TOKEN_RE.test(String(trackToken || ''))) throw lookupFailed('This tracking link is invalid');
  const c = await db.prepare('SELECT order_no FROM redemption_claims WHERE track_token = ?1').bind(trackToken).first();
  const view = c ? await orderTrackView(db, c.order_no) : null;
  if (!view) throw lookupFailed('This tracking link is invalid');
  return view;
}

export async function getPublicRedemption(db, { token, open, preview }, env = {}, ctx = {}) {
  const { portal, invite, preview: isPreview } = await loadPublicPortal(db, { token, open, preview });
  // No scheduler exists: a visit to the page of a Public link also releases its overdue requests. A preview writes nothing.
  if (portal.type === 'OPEN_PORTAL' && !isPreview) {
    try { await expireDueReservations(db, env, { portalId: portal.id }, ctx); } catch (e) {
      console.error('page expiry:', String(e?.message || e).slice(0, 120));
    }
  }
  const isOpen = portal.type === 'OPEN_PORTAL';
  const header = {
    title: portal.custom_title || portal.name,
    description: portal.custom_description || '',
    type: portal.type,
    requiresApproval: approvalRequired(portal),
    ...await redemptionBrand(db, portal),
    endsAt: portal.ends_at || null,
    maxUnitsPerPerson: portal.type === 'PERSONAL_LINK' && portal.max_units_per_person != null ? int(portal.max_units_per_person, 0) : null,
    ...(isOpen ? { maxUnitsPerOrder: unitsPerOrderOf(portal), holdDays: Math.round(holdHoursOf(portal, env) / 24), note: portal.invite_note || '' } : {}),
  };
  const privacy = { contactEmail: privacyContact(env) };
  if (isPreview) {
    // Same payload as the real page. The greeting is the first name of the first recipient (or a sample name); no e-mail, no list.
    const products = (await portalItems(db, portal.id)).map((r) => publicProduct(r));
    return {
      portal: header, redeemed: false, preview: true,
      recipient: portal.type === 'PERSONAL_LINK' ? { name: await previewGreetingName(db, portal), email: PREVIEW_SAMPLE_EMAIL } : null,
      products, countries: allowedCountries(portal), captcha: null,
      ...(isOpen ? { captchaUnavailable: false, emailCheck: false } : {}),
      privacy,
    };
  }
  if (invite && Number(invite.is_redeemed) === 1) {
    // Privacy: redeemed links only return a redacted status, never the address.
    const track = invite.order_id ? await orderTrackView(db, invite.order_id) : null;
    return {
      portal: header, redeemed: true, orderId: invite.order_id || '',
      recipientName: invite.recipient_name || '', track, privacy,
    };
  }
  if (invite && !invite.first_opened_at) {
    await db.prepare('UPDATE redemption_invites SET first_opened_at = ?2 WHERE id = ?1 AND first_opened_at IS NULL')
      .bind(invite.id, now()).run().catch(() => {});
  }
  const items = await portalItems(db, portal.id);
  // The captcha is mandatory for every Public link, whatever the stored flag says (old campaigns included).
  const captcha = isOpen && turnstileConfigured(env) ? { siteKey: env.TURNSTILE_SITE_KEY } : null;
  const products = items.map((r) => publicProduct(r));
  return {
    portal: header,
    redeemed: false,
    recipient: invite ? { name: invite.recipient_name, email: invite.recipient_email } : null,
    products,
    countries: allowedCountries(portal),
    captcha,
    ...(isOpen ? {
      captchaUnavailable: !captcha,
      emailCheck: true,
    } : {}),
    privacy,
  };
}

function nextOrderNo(db) {
  return (async () => {
    const rows = await db.prepare(`SELECT order_no FROM orders WHERE order_no LIKE 'RDM-%'
      UNION SELECT order_no FROM redemption_claims WHERE order_no LIKE 'RDM-%'`).all();
    let max = 0;
    for (const r of rows.results || []) {
      const m = /^RDM-(?:PL-|OP-)?(\d+)$/.exec(String(r.order_no || ''));
      if (m) max = Math.max(max, int(m[1], 0));
    }
    return `RDM-${String(max + 1).padStart(5, '0')}`;
  })();
}

// What the recipient sees of a saved order: the lines and the delivery address they submitted. Nothing else (no stock, no e-mail).
function savedOrderView(row) {
  const lines = arrayOf(parseJson(row.items_json, [])).map((l) => ({
    name: String(l?.name || ''), colorName: String(l?.colorName || ''), size: String(l?.size || ''), quantity: int(l?.quantity, 0),
  }));
  const address = {
    name: row.shipping_name || '', address1: row.shipping_address_line1 || '', address2: row.shipping_address_line2 || '',
    city: row.shipping_city || '', state: row.shipping_state || '', postalCode: row.shipping_postal_code || '', countryCode: row.shipping_country_code || '',
  };
  return { lines, address };
}
function replayResult(row) {
  const pending = row.approval_status === 'PENDING';
  return {
    ok: true, replayed: true, orderNo: row.order_no, status: row.status, approvalStatus: row.approval_status,
    fulfilmentStatus: row.fulfilment_status, trackToken: row.track_token, isTest: int(row.is_test, 0) === 1,
    message: pending ? 'Your request is submitted and waiting for admin approval.' : 'Your order is submitted and will be prepared for dispatch.',
    ...savedOrderView(row),
  };
}
async function findReplay(db, portalId, idemKey) {
  if (!idemKey) return null;
  return db.prepare(`SELECT c.order_no, c.track_token, o.status, o.approval_status, o.fulfilment_status, o.is_test, o.items_json,
      o.shipping_name, o.shipping_phone, o.shipping_country_code, o.shipping_state, o.shipping_city, o.shipping_postal_code,
      o.shipping_address_line1, o.shipping_address_line2
    FROM redemption_claims c JOIN orders o ON o.order_no = c.order_no
    WHERE c.portal_id = ?1 AND c.idem_key = ?2`).bind(portalId, idemKey).first();
}
/**
 * The key was used before on this portal. Same choice and address: the saved order is the answer. Anything different is a 409
 * REQUEST_CONFLICT that carries the saved order (so the page shows what is really booked) and writes nothing.
 */
async function replayAnswer(db, portal, row, { contact, shipping, items }) {
  const allowed = new Map((await portalItems(db, portal.id)).map((r) => [String(r.id), r]));
  const sent = arrayOf(items).map((l) => {
    const src = allowed.get(trimmed(l?.productId));
    if (!src) return 'x';
    const colors = arrayOf(parseJson(src.colors_json, []));
    const sizes = arrayOf(parseJson(src.sizes_json, [])).filter((x) => typeof x === 'string');
    const colorIndex = colors.findIndex((c) => String(c?.id || '') === trimmed(l?.colorId));
    return JSON.stringify([src.id, colorIndex >= 0 ? colorIndex : null, trimmed(l?.size) || (sizes[0] || 'OS'), l?.qty]);
  }).sort();
  const saved = arrayOf(parseJson(row.items_json, [])).map((l) => JSON.stringify([l?.productId, l?.colorIndex ?? null, l?.size, l?.quantity])).sort();
  const t = (k) => trimmed(shipping?.[k]);
  const sameAddress = (trimmed(shipping?.name) || trimmed(contact?.name)) === String(row.shipping_name || '')
    && t('phone') === String(row.shipping_phone || '') && t('countryCode').toUpperCase() === String(row.shipping_country_code || '')
    && t('state') === String(row.shipping_state || '') && t('city') === String(row.shipping_city || '')
    && t('postalCode') === String(row.shipping_postal_code || '') && t('address1') === String(row.shipping_address_line1 || '')
    && t('address2') === String(row.shipping_address_line2 || '');
  if (!sameAddress || JSON.stringify(sent) !== JSON.stringify(saved)) {
    throw err(`This request was already saved as ${row.order_no}. Start a new request for different details.`, 409, {
      code: 'REQUEST_CONFLICT', saved: { orderNo: row.order_no, trackToken: row.track_token, approvalStatus: row.approval_status, ...savedOrderView(row) },
    });
  }
  return replayResult(row);
}
// Why did the claim / guard statements refuse? Priority: link used, e-mail used, cap reached, channel not live.
async function diagnoseRefusal(db, { portal, invite, emailNorm, emailKey, itemCount = 0, resolvedStatus, fallback = true }) {
  if (invite) {
    const inv = await db.prepare('SELECT is_redeemed, revoked_at FROM redemption_invites WHERE id = ?1').bind(invite.id).first();
    if (!inv || Number(inv.is_redeemed) === 1) return err('This link has already been redeemed', 409, { code: 'ALREADY_REDEEMED' });
    if (inv.revoked_at) return err('This link is no longer valid. Please ask the person who sent it to you.', 410, { code: 'REVOKED' });
  }
  if (emailNorm) {
    const c = await db.prepare(`SELECT 1 AS n FROM redemption_claims WHERE portal_id = ?1 AND (email_norm = ?2 OR (?3 IS NOT NULL AND email_key = ?3))
      AND counts = 1 AND invite_id IS NULL`).bind(portal.id, emailNorm, emailKey || null).first();
    if (c) return err('There is already an open request for this email address.', 409, { code: 'EMAIL_USED' });
  }
  const cur = await db.prepare('SELECT status, max_total_orders, max_total_units FROM redemption_portals WHERE id = ?1').bind(portal.id).first();
  if (!cur || normStatus(cur.status) !== resolvedStatus) return err('This portal is no longer available', 410, { code: 'NOT_AVAILABLE' });
  if (cur.max_total_orders != null) {
    const n = await db.prepare('SELECT COUNT(*) AS n FROM redemption_claims WHERE portal_id = ?1 AND counts = 1').bind(portal.id).first();
    if (int(n?.n, 0) >= int(cur.max_total_orders, 0)) return err('This portal has reached its order limit.', 409, { code: 'CAP_REACHED' });
  }
  if (cur.max_total_units != null) {
    const u = await db.prepare(`SELECT COALESCE(SUM(o.item_count), 0) AS n FROM redemption_claims c JOIN orders o ON o.order_no = c.order_no
      WHERE c.portal_id = ?1 AND c.counts = 1`).bind(portal.id).first();
    if (int(u?.n, 0) + itemCount > int(cur.max_total_units, 0)) return err('This portal has reached its limit.', 409, { code: 'CAP_REACHED' });
  }
  return fallback ? err('Could not submit your order. Please try again.', 409, { code: 'CONFLICT' }) : null;
}

function classifyClaimError(e) {
  const msg = `${String(e?.message || e || '')} ${String(e?.cause?.message || '')}`;
  if (/UNIQUE constraint failed: redemption_claims\.(order_no|track_token)/.test(msg)) return 'order_no';
  if (/UNIQUE constraint failed: redemption_claims\./.test(msg)) return 'claim';
  if (isBatchGuardError(e)) return 'claim';
  return null;
}

/**
 * Submit an external redemption. Returns {ok, orderNo, status, approvalStatus, trackToken, ...}.
 * Throws errors with .status (and .code) for the API layer.
 * params: { token | open | preview, contact, shipping, items, idemKey, captchaToken, ip, ipHash, fetchImpl, waitUntil, baseUrl }
 * A preview token goes through the same checks, then returns { ok, preview: true } and writes nothing at all.
 */
export async function submitRedemption(db, env, params) {
  const {
    token, open, preview, contact, shipping, items, idemKey, captchaToken, ticket, ip, ipHash, fetchImpl, waitUntil, baseUrl,
  } = params || {};
  await ensureRedemptionSchema(db);
  const { portal, invite, status: portalStatus, preview: isPreview } = await loadPublicPortal(db, { token, open, preview });
  const isPersonal = portal.type === 'PERSONAL_LINK' && (!!invite || isPreview);
  // A Personal links preview submits as the first recipient who is not revoked (the one the page greets); read only, never changed.
  const previewInvite = isPreview ? await previewRecipient(db, portal) : null;
  const idem = idemKey && IDEM_KEY_RE.test(String(idemKey)) ? String(idemKey) : null;
  if (idemKey && !idem) throw err('Invalid request key', 400);

  // Overdue approvals release their stock first, so a freed unit can be ordered right away.
  if (approvalRequired(portal) && !isPreview) await expireDueReservations(db, env, { portalId: portal.id }, { baseUrl, fetchImpl, waitUntil });

  // A retry of the same submission (double click, lost response) returns the first result.
  const replay = isPreview ? null : await findReplay(db, portal.id, idem);
  if (replay) return replayAnswer(db, portal, replay, { contact, shipping, items });

  const usedLink = invite || previewInvite;
  if (usedLink && Number(usedLink.is_redeemed) === 1) throw err('This link has already been redeemed', 409, { code: 'ALREADY_REDEEMED' });

  // Public link: the e-mail check comes first. No unused ticket for this address and campaign, no request, no reservation.
  // (The captcha is solved at the code step, which is the only way to get a ticket.) Then the per-portal throttle.
  let ticketInfo = null;
  if (portal.type === 'OPEN_PORTAL' && !isPreview) {
    ticketInfo = await checkTicket(db, env, { portal, email: normEmail(textMax(contact?.email, 254, 'Email', 'email')), ticket });
    let hit;
    try { hit = await throttleHit(db, `portal:${portal.id}`, THROTTLE_LIMITS.portalHour); } catch {
      throw err('Service temporarily unavailable', 503, { code: 'THROTTLE_UNAVAILABLE' }); // fail closed
    }
    if (hit.limited) throw err('This portal is busy. Please try again later.', 429, { code: 'RATE_LIMITED', retryAfter: hit.retryAfter });
  }

  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
  const name = textMax(contact?.name, 120, 'Name', 'name');
  // A personal link always uses the invited address (the field is read-only on the page); an open link takes the typed one.
  const email = isPersonal ? normEmail(invite ? invite.recipient_email : PREVIEW_SAMPLE_EMAIL) : normEmail(textMax(contact?.email, 254, 'Email', 'email'));
  if (!name || !EMAIL_RE.test(email)) throw err('A valid name and email are required', 400);
  const ship = {
    name: textMax(shipping?.name, 120, 'Delivery name', 'shipping.name') || name,
    email: isPersonal ? email : (textMax(shipping?.email, 254, 'Delivery email', 'shipping.email') || email),
    phone: textMax(shipping?.phone, 40, 'Phone', 'shipping.phone'),
    countryCode: trimmed(shipping?.countryCode).toUpperCase(),
    state: textMax(shipping?.state, 80, 'State / province', 'shipping.state'),
    city: textMax(shipping?.city, 120, 'City', 'shipping.city'),
    postalCode: textMax(shipping?.postalCode, 40, 'Postal code', 'shipping.postalCode'),
    address1: textMax(shipping?.address1, 200, 'Address line 1', 'shipping.address1'),
    address2: textMax(shipping?.address2, 200, 'Address line 2', 'shipping.address2'),
  };
  if (!allowedCountries(portal).some((c) => c.code === ship.countryCode)) {
    throw err('Choose a valid delivery country', 400);
  }
  // The phone is optional for both links. An open link needs a postal code where the country uses one.
  if (!ship.city || !ship.address1) throw err('City and street address are required', 400);
  if (portal.type === 'OPEN_PORTAL' && NEEDS_POSTAL.has(ship.countryCode) && !ship.postalCode) throw err('A postal code is required for this country', 400);

  const allowed = await portalItems(db, portal.id);
  const allowedById = new Map(allowed.map((r) => [String(r.id), r]));
  const lines = Array.isArray(items) ? items : [];
  if (!lines.length) throw err('Choose at least one product', 400);
  if (lines.length > 50) throw err('Too many items', 400);

  // SPU-level limit: sum all variants of the same product (spec §2.3).
  const byProduct = new Map();
  const parsedLines = [];
  for (const [i, l] of lines.entries()) {
    const productId = String(l?.productId || '').trim();
    const src = allowedById.get(productId);
    if (!src) throw err(`Line ${i + 1}: product is not available in this portal`, 403);
    // The quantity is validated, not clamped: 0, negative, decimal, text or missing is refused (nothing reserved, link not used up).
    const qty = l?.qty;
    if (!Number.isSafeInteger(qty) || qty < 1) throw err(`Line ${i + 1}: quantity must be a whole number of at least 1`, 400);
    if (qty > 10000) throw err(`Line ${i + 1}: invalid quantity`, 400);
    const colors = arrayOf(parseJson(src.colors_json, []));
    const sizes = arrayOf(parseJson(src.sizes_json, [])).filter((s) => typeof s === 'string');
    const colorId = trimmed(l?.colorId);
    const color = colors.find((c) => String(c?.id || '') === colorId);
    if (colors.length && !color) throw err(`Line ${i + 1}: choose a colour`, 400);
    const size = trimmed(l?.size) || (sizes[0] || 'OS');
    if (sizes.length && !sizes.includes(size)) throw err(`Line ${i + 1}: invalid size`, 400);
    parsedLines.push({
      n: i + 1, productId, colorIndex: color ? colors.indexOf(color) : null,
      colorName: color?.name || '', colorHex: color?.hex || '', size, quantity: qty, src,
    });
    byProduct.set(productId, int(byProduct.get(productId), 0) + qty);
  }
  const maxTotal = isPersonal && portal.max_units_per_person != null ? int(portal.max_units_per_person, 0)
    : (portal.type === 'OPEN_PORTAL' ? unitsPerOrderOf(portal) : null);
  if (maxTotal != null && parsedLines.reduce((n, l) => n + l.quantity, 0) > maxTotal) {
    throw err(`You can choose at most ${maxTotal} item${maxTotal === 1 ? '' : 's'} in total`, 400, { code: 'MAX_PER_PERSON' });
  }
  for (const [productId, qty] of byProduct) {
    const maxQty = allowedById.get(productId)?.max_qty_per_order;
    if (maxQty !== null && maxQty !== undefined && qty > int(maxQty, 1)) {
      throw err(`${allowedById.get(productId).name}: limit is ${maxQty} per order`, 400);
    }
  }

  const products = {};
  for (const r of allowed) products[String(r.id)] = r;
  const stockRows = await invLoadForProducts(db, [...new Set(parsedLines.map((l) => l.productId))]);
  const stock = invResolveOrderLines(products, parsedLines.map((l) => ({
    n: l.n, productId: l.productId, colorIndex: l.colorIndex, size: l.size, quantity: l.quantity,
  })), stockRows);
  if (stock.error) throw err(stock.error, 400);
  const shortageBody = (list) => list.map((s) => ({ name: s.name || '', colorName: s.colorName || '', size: s.size || '' }));
  // Every recipient page answers a shortage the same way: no counts, no reason, the names of the affected variants only.
  const shortage = (list) => err('Some items are not available right now. Please review your choice.', 409, { code: 'UNAVAILABLE', shortages: shortageBody(list) });
  if (stock.shortages.length) throw shortage(stock.shortages);
  // A line with no stock record cannot be reserved, so it cannot be ordered.
  const untracked = parsedLines.filter((_, i) => !stock.lineSkus[i]);
  if (untracked.length) {
    throw shortage(untracked.map((l) => ({ name: l.src.name || '', colorName: l.colorName || '', size: l.size || '' })));
  }

  // A preview stops here: every check above ran exactly as for a real request, and nothing was written, reserved or mailed.
  if (isPreview) {
    // Read-only equivalents of what the claim INSERT enforces: the recipient's link already used, the address already used (Public
    // link), and the campaign-wide order and unit limits. Same code and message as a real submit; nothing is written.
    const emailNormPreview = isPersonal ? null : (oneOrderPerEmail(env) ? email : null);
    const refusal = await diagnoseRefusal(db, {
      portal, invite: previewInvite, emailNorm: emailNormPreview,
      emailKey: emailNormPreview ? normaliseEmailKey(email) : null,
      itemCount: parsedLines.reduce((n, l) => n + l.quantity, 0), resolvedStatus: portalStatus, fallback: false,
    });
    if (refusal) throw refusal;
    const waitingPreview = approvalRequired(portal);
    return {
      ok: true, preview: true, orderNo: '', status: 'preview', approvalStatus: waitingPreview ? 'PENDING' : 'NOT_REQUIRED',
      fulfilmentStatus: '', trackToken: '',
      message: 'Preview: this request was not saved. No stock was used, nothing will be shipped.',
    };
  }

  // No prices are shown or stored: the purchase order already covered the goods (D11, owner to confirm).
  const snapshot = parsedLines.map((l, i) => ({
    productId: l.productId, sku: l.src.sku || null, name: l.src.name,
    colorIndex: l.colorIndex, colorName: l.colorName, colorHex: l.colorHex,
    size: l.size, quantity: l.quantity, unitPrice: 0, lineTotal: 0,
    image: l.src.image || null, stockSku: stock.lineSkus[i] || null,
  }));
  const itemCount = parsedLines.reduce((n, l) => n + l.quantity, 0);

  // Channel is derived from the portal type server-side — never from the public request.
  const channel = normalizeChannel({ PERSONAL_LINK: 'M3', OPEN_PORTAL: 'M4' }[portal.type] || 'M4');
  const ch = CHANNELS[channel];
  const needsApproval = approvalRequired(portal);
  const approvalStatus = needsApproval ? 'PENDING' : 'NOT_REQUIRED';
  const orderStatus = needsApproval ? 'pending' : 'processing';
  const fulfilmentStatus = needsApproval ? 'PENDING_APPROVAL' : 'READY_FOR_DISPATCH';
  const customerId = Number(portal.customer_id);
  const notes = `[redemption:${channel}:${portal.id}] ${invite ? invite.recipient_name : name}`;
  const actor = invite ? `invite:${invite.id}` : 'public';
  const emailNorm = oneOrderPerEmail(env) ? email : null;
  // Public link: one active request per normalised address (no +tag, no gmail dots), checked by the unique index ux_claims_email_key.
  const emailKey = ticketInfo && emailNorm ? normaliseEmailKey(email) : null;
  const counts = 1;
  const cap = portal.max_total_orders == null ? null : int(portal.max_total_orders, 0);
  const unitCap = portal.max_total_units == null ? null : int(portal.max_total_units, 0);
  const expires = needsApproval ? new Date(Date.now() + holdHoursOf(portal, env) * 3600000).toISOString() : null;
  // The portal's own client (migration 0020) wins; the owner account's client is the fallback.
  const clientId = portal.client_id != null ? Number(portal.client_id) : await auditClientIdForCustomer(db, portal.customer_id);
  // orders.client_id is written whenever the channel itself carries a client (then the column exists too).
  const orderClient = portal.client_id != null ? Number(portal.client_id) : null;
  let orderNo, createdAt, trackToken;
  const needs = stock.needs;
  for (let attempt = 1; ; attempt++) {
    try {
      orderNo = await nextOrderNo(db);
      createdAt = now();
      trackToken = randomHex(16);
      const batch = [
        // 0. Public link: the ticket is checked and consumed first; any later failure rolls the whole batch back.
        ...(ticketInfo ? ticketStatements(db, { id: ticketInfo.id, ticketHash: ticketInfo.ticketHash, key: ticketInfo.key, portalId: portal.id, now: createdAt }) : []),
        // 1. The channel must still be live in the state we resolved it in (and the link unused).
        guardStmt(db, `EXISTS (SELECT 1 FROM redemption_portals WHERE id = ?1 AND status = ?2)
          AND (?3 IS NULL OR EXISTS (SELECT 1 FROM redemption_invites WHERE id = ?3 AND is_redeemed = 0 AND revoked_at IS NULL))`,
        [portal.id, portal.status, invite?.id || null]),
        // 2. The claim: partial unique indexes make the second concurrent submit fail here, the total
        //    cap is part of the INSERT, and a refused INSERT (0 rows) is caught by the guard below.
        rdxBind(db, `INSERT INTO redemption_claims
          (order_no, portal_id, client_id, invite_id, email_norm, idem_key, counts, track_token, ip_hash, submitted_at, verified_at, email_key)
          SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?12, ?13
          WHERE (?11 IS NULL OR ?7 = 0
            OR (SELECT COUNT(*) FROM redemption_claims c WHERE c.portal_id = ?2 AND c.counts = 1) < ?11)
            AND (?14 IS NULL OR ?7 = 0
            OR (SELECT COALESCE(SUM(o.item_count), 0) FROM redemption_claims c JOIN orders o ON o.order_no = c.order_no
                WHERE c.portal_id = ?2 AND c.counts = 1) + ?15 <= ?14)`,
        [orderNo, portal.id, clientId, invite?.id || null, emailNorm, idem, counts, trackToken, ipHash || null, createdAt, cap,
          ticketInfo ? ticketInfo.verifiedAt : null, emailKey, unitCap, itemCount]),
        guardStmt(db, 'EXISTS (SELECT 1 FROM redemption_claims WHERE order_no = ?1)', [orderNo]),
        db.prepare(`INSERT INTO orders
          (order_no,customer_id,customer_name,customer_email,customer_phone,company,notes,items_json,item_count,total,
           status,created_at,status_updated_at,source_type,portal_id,invite_id,approval_status,fulfilment_status,
           order_channel,origin_type,
           shipping_name,shipping_email,shipping_phone,shipping_country_code,shipping_state,shipping_city,
           shipping_postal_code,shipping_address_line1,shipping_address_line2,is_test,pending_expires_at${orderClient != null ? ',client_id' : ''})
          VALUES (?1,?2,?3,?4,?5,NULL,?6,?7,?8,0,?9,?10,?10,?11,?12,?13,?14,?15,?16,?17,
                  ?18,?19,?20,?21,?22,?23,?24,?25,?26,?27,?28${orderClient != null ? ',?29' : ''})`).bind(
          orderNo, Number.isFinite(customerId) ? customerId : null,
          name, email, ship.phone, notes, JSON.stringify(snapshot), itemCount,
          orderStatus, createdAt, ch.sourceType, portal.id, invite?.id || null, approvalStatus, fulfilmentStatus,
          channel, ch.origin,
          ship.name, ship.email, ship.phone, ship.countryCode, ship.state, ship.city,
          ship.postalCode, ship.address1, ship.address2, 0, expires,
          ...(orderClient != null ? [orderClient] : [])
        ),
      ];
      // Real orders reserve stock in the same batch.
      if (needs.size) batch.push(...invReserveStatements(db, { orderNo, now: createdAt, actor, needs }));
      if (invite) {
        batch.push(rdxBind(db, `UPDATE redemption_invites SET is_redeemed = 1, redeemed_at = ?2, order_id = ?3
          WHERE id = ?1 AND is_redeemed = 0 AND revoked_at IS NULL`, [invite.id, createdAt, orderNo]));
      }
      batch.push(auditStatement(db, {
        at: createdAt, actorKind: 'recipient', actorId: invite ? invite.id : null, clientId, entity: 'redemption_order',
        entityId: orderNo, action: 'order.submit', ipHash,
        after: { channel, approval: approvalStatus, lines: parsedLines.length, units: itemCount },
      }, 'EXISTS (SELECT 1 FROM orders WHERE order_no = ?12)', [orderNo]));
      // Final sentinel: claim and order exist and the invite really points at this order.
      batch.push(guardStmt(db, `EXISTS (SELECT 1 FROM redemption_claims WHERE order_no = ?1)
        AND EXISTS (SELECT 1 FROM orders WHERE order_no = ?1)
        AND (?2 IS NULL OR EXISTS (SELECT 1 FROM redemption_invites WHERE id = ?2 AND order_id = ?1 AND is_redeemed = 1))`,
      [orderNo, invite?.id || null]));
      await db.batch(batch);
      break;
    } catch (e) {
      const kind = invClassifyError(e);
      const claimKind = classifyClaimError(e);
      if (kind === 'order_no_taken' || claimKind === 'order_no') {
        if (attempt < INV_ORDER_NO_BURST_ATTEMPTS) { await invOrderNoPause(attempt); continue; }
        throw err('Please try again.', 409, { code: 'TRY_AGAIN' });
      }
      if (kind === 'insufficient') {
        throw err('Some items are not available right now. Please review your choice.', 409, { code: 'UNAVAILABLE' });
      }
      if (claimKind === 'claim') {
        const again = await findReplay(db, portal.id, idem);
        if (again) return replayAnswer(db, portal, again, { contact, shipping, items });
        if (ticketInfo) {
          // A ticket that was used or expired between the check and the batch: the same generic answer as no ticket.
          await checkTicket(db, env, { portal, email, ticket });
        }
        throw await diagnoseRefusal(db, { portal, invite, emailNorm: isPersonal ? null : emailNorm, emailKey, itemCount, resolvedStatus: portalStatus });
      }
      if (e?.status) throw e;
      console.error('redemption submit:', String(e?.message || e).slice(0, 160));
      throw err('Could not submit your order', 500);
    }
  }

  await runAfterResponse(waitUntil, notifyOrder(db, env, orderNo, 'redeem.receipt', {
    baseUrl, extra: { approval: needsApproval }, fetchImpl,
  }));
  // A personal-links request that waits for approval: one notice per campaign and day to the campaign owner.
  if (needsApproval && isPersonal) {
    await runAfterResponse(waitUntil, notifyClientPending(db, env, portal, orderNo, { baseUrl, fetchImpl }));
  }
  // A verified Public-link request: one notice per order to every member who may approve (the campaign switch decides).
  if (ticketInfo) {
    await runAfterResponse(waitUntil, notifyClientRequest(db, env, portal, orderNo, { baseUrl, fetchImpl }));
  }

  return {
    ok: true, orderNo, status: orderStatus, approvalStatus, fulfilmentStatus, trackToken, isTest: false,
    ...savedOrderView({
      items_json: JSON.stringify(snapshot), shipping_name: ship.name, shipping_address_line1: ship.address1, shipping_address_line2: ship.address2,
      shipping_city: ship.city, shipping_state: ship.state, shipping_postal_code: ship.postalCode, shipping_country_code: ship.countryCode,
    }),
    message: needsApproval
      ? 'Your request is submitted and waiting for admin approval.'
      : 'Your order is submitted and will be prepared for dispatch.',
  };
}

// ---------------- Approval queue (M3 with approval on / M4) ----------------

function shapeApprovalRow(r) {
  return {
    orderNo: r.order_no,
    created: day(r.created_at),
    name: r.customer_name, email: r.customer_email, phone: r.customer_phone || '',
    portalId: r.portal_id, portalName: r.portal_name || r.portal_title || '', clientName: r.client_name || '',
    portalType: r.portal_type || '',
    channel: String(r.order_channel || (r.source_type === 'PERSONAL_LINK' ? 'M3' : 'M4')).toUpperCase(),
    sourceType: r.source_type || '',
    origin: r.origin_type || 'INDIVIDUAL',
    fulfilmentStatus: r.fulfilment_status || '',
    reviewedBy: r.reviewed_by || '', reviewedAt: r.reviewed_at ? day(r.reviewed_at) : '',
    reviewNote: r.review_note || '',
    isTest: int(r.is_test, 0) === 1,
    expiresAt: r.pending_expires_at || '',
    shipping: {
      name: r.shipping_name || '', email: r.shipping_email || '', phone: r.shipping_phone || '',
      countryCode: r.shipping_country_code || '', state: r.shipping_state || '',
      city: r.shipping_city || '', postalCode: r.shipping_postal_code || '',
      address1: r.shipping_address_line1 || '', address2: r.shipping_address_line2 || '',
    },
    items: arrayOf(parseJson(r.items_json, [])).map((it) => ({
      name: it?.name || 'Product', sku: it?.sku || '', color: it?.colorName || '',
      size: it?.size || 'OS', qty: int(it?.quantity, 1), unitPrice: 0, lineTotal: 0,
    })),
    itemCount: int(r.item_count, 0), total: 0,
    status: r.status, approvalStatus: r.approval_status,
  };
}

const APPROVAL_SELECT = `
    SELECT o.*, p.name AS portal_name, p.customer_id AS portal_customer,
           p.custom_title AS portal_title, p.type AS portal_type
    FROM orders o JOIN redemption_portals p ON p.id = o.portal_id`;
// The same rows with the client's name (G16). A database without the tenancy columns has no clients to join: the plain query is used.
const APPROVAL_SELECT_CLIENT = `
    SELECT o.*, p.name AS portal_name, p.customer_id AS portal_customer,
           p.custom_title AS portal_title, p.type AS portal_type, cl.name AS client_name
    FROM orders o JOIN redemption_portals p ON p.id = o.portal_id LEFT JOIN clients cl ON cl.id = p.client_id`;
async function approvalRows(db, build, binds) {
  try { return await db.prepare(build(APPROVAL_SELECT_CLIENT)).bind(...binds).all(); } catch (e) {
    if (!/no such (column|table)/i.test(e?.message || '')) throw e;
    return db.prepare(build(APPROVAL_SELECT)).bind(...binds).all();
  }
}
// Every row of a list, read page by page (D1 answers are kept small; no silent cut-off). `build(sel)` must end in a total order.
const READ_PAGE = 500;
async function approvalRowsAll(db, build, binds) {
  const results = [];
  for (let offset = 0; ; offset += READ_PAGE) {
    const res = await approvalRows(db, (sel) => `${build(sel)} LIMIT ${READ_PAGE} OFFSET ${offset}`, binds);
    const part = res.results || [];
    results.push(...part);
    if (part.length < READ_PAGE) break;
  }
  return { results };
}
export async function listPendingApprovals(db, customerId, ctx = {}) {
  await ensureRedemptionSchema(db);
  // Lazy expiry (Pages Functions have no scheduler): opening the queue releases overdue approvals first.
  await expireDueReservations(db, ctx.env, ctx.clientId != null ? { clientId: Number(ctx.clientId) } : { customerId }, ctx);
  // Client tier: ctx.clientId scopes the queue to the company (every member sees the whole queue).
  const byClient = ctx.clientId != null;
  const where = byClient ? 'AND p.client_id = ?1' : (customerId ? 'AND p.customer_id = ?1' : '');
  const binds = byClient ? [Number(ctx.clientId)] : (customerId ? [String(customerId)] : []);
  // Public-link reminders (waiting 3 days, 3 days before release) go out lazily from here too, once per request.
  if (ctx.env) {
    await runAfterResponse(ctx.waitUntil, sendDueReminders(db, ctx.env, {
      clientId: byClient ? Number(ctx.clientId) : undefined, baseUrl: ctx.baseUrl, fetchImpl: ctx.fetchImpl,
    }));
  }
  const res = await approvalRowsAll(db, (sel) => `${sel}
    WHERE o.approval_status = 'PENDING' AND o.is_test = 0 ${where}
    ORDER BY o.created_at ASC, o.order_no ASC`, binds);
  return (res.results || []).map(shapeApprovalRow);
}

// Full M3/M4 order list for the admin Orders screen: pending, approved and rejected.
export async function listRedemptionOrders(db, customerId, ctx = {}) {
  await ensureRedemptionSchema(db);
  await lazyExpiry(db, ctx, customerId ? { customerId: String(customerId) } : {});
  const where = customerId ? 'AND p.customer_id = ?1' : '';
  const binds = customerId ? [String(customerId)] : [];
  const res = await approvalRowsAll(db, (sel) => `${sel}
    WHERE o.source_type IN ('PERSONAL_LINK','OPEN_PORTAL') ${where}
    ORDER BY o.created_at DESC, o.order_no DESC`, binds);
  return (res.results || []).map(shapeApprovalRow);
}

const PENDING_GUARD = "EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?1 AND o.approval_status = 'PENDING')";

/**
 * Reject / expire one PENDING order in one guarded batch: release stock, free the claim (counts = 0),
 * write the audit row, and only then flip the order (last statement). Whoever reaches the guard
 * second (a concurrent approve or reject) changes nothing.
 */
async function rejectPendingBatch(db, order, { reviewedBy, actorId, actorKind, note, auditAction }) {
  const orderNo = order.order_no;
  const ts = now();
  const clientId = await auditClientIdForCustomer(db, order.portal_customer);
  const update = rdxBind(db, `UPDATE orders
    SET approval_status = 'REJECTED', fulfilment_status = 'REJECTED', status = 'cancelled',
        reviewed_by = ?2, reviewed_at = ?3, review_note = ?4, status_updated_at = ?3
    WHERE order_no = ?1 AND approval_status = 'PENDING'`, [orderNo, reviewedBy, ts, note]);
  const core = [
    rdxBind(db, `UPDATE redemption_claims SET counts = 0 WHERE order_no = ?1 AND ${PENDING_GUARD}`, [orderNo]),
    auditStatement(db, {
      at: ts, actorKind, actorId, clientId, entity: 'redemption_order', entityId: orderNo, action: auditAction,
      before: { approval: 'PENDING' }, after: { approval: 'REJECTED' },
    }, "EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?12 AND o.approval_status = 'PENDING')", [orderNo]),
    update,
  ];
  const release = invTransitionStatements(db, {
    effect: 'release', orderNo, now: ts, actor: `${actorKind}:${actorId || reviewedBy}`.slice(0, 80), guardSql: PENDING_GUARD,
  });
  let results;
  try {
    results = await db.batch([...release, ...core]);
  } catch (e) {
    if (invClassifyError(e) === 'missing_table') results = await db.batch(core);
    else throw e;
  }
  if (!int(results[results.length - 1]?.meta?.changes, 0)) throw err('Order was already reviewed', 409);
}

/**
 * Approve or reject a pending redemption order.
 * options: { role: 'client'|'admin', customerId, adminUser, env, baseUrl, waitUntil, fetchImpl }
 * A Cyndi admin action is stored with the client-visible label CLIENT_ADMIN_LABEL; the real admin
 * user name goes only to audit_log.actor_id.
 */
export async function reviewRedemptionOrder(db, orderNo, decision, actor, note = '', options = {}) {
  await ensureRedemptionSchema(db);
  const role = String(options?.role || 'admin').toLowerCase();
  if (!['client', 'admin'].includes(role)) throw err('This account cannot approve orders', 403);
  const noteText = textMax(note, 500, 'Note', 'note');
  const order = await db.prepare(`
    SELECT o.*, p.customer_id AS portal_customer
    FROM orders o JOIN redemption_portals p ON p.id = o.portal_id
    WHERE o.order_no = ?1 AND o.approval_status = 'PENDING'
      AND o.source_type IN ('PERSONAL_LINK','OPEN_PORTAL')`
  ).bind(String(orderNo || '')).first();
  if (!order) throw err('Pending redemption order not found', 404);
  if (!canReviewOrder({ orderChannel: order.order_channel, approvalStatus: order.approval_status }, role)) {
    throw err('This account cannot approve this order', 403);
  }
  // Client tier: options.clientId = the caller's company; otherwise the account that owns the channel.
  if (options?.clientId != null) {
    const owner = await db.prepare('SELECT client_id FROM redemption_portals WHERE id = ?1').bind(String(order.portal_id)).first();
    if (owner?.client_id == null || Number(options.clientId) !== Number(owner.client_id)) {
      throw err('This order belongs to another customer', 404);
    }
  } else if (options?.customerId != null && String(options.customerId) !== String(order.portal_customer)) {
    throw err('This order belongs to another customer', 404);
  }
  const reviewedBy = role === 'admin' ? CLIENT_ADMIN_LABEL : text(actor, 120) || 'client';
  const actorKind = role === 'admin' ? 'cyndi_admin' : 'client_user';
  const actorId = role === 'admin' ? text(options?.adminUser || actor, 120) : String(options?.customerId ?? actor);
  const ctx = { baseUrl: options.baseUrl, fetchImpl: options.fetchImpl };
  const ts = now();
  if (decision === 'APPROVE' && order.pending_expires_at && Date.parse(order.pending_expires_at) < Date.parse(ts)) {
    // An overdue request is released first (system actor, stock back); the approver is told to refresh. Ownership was checked above.
    await expirePending(db, options.env || {}, { portalId: order.portal_id, orderNo: order.order_no, limit: 1, baseUrl: options.baseUrl, fetchImpl: options.fetchImpl, waitUntil: options.waitUntil });
    throw err('This request has expired and was released. Refresh the list.', 409, { code: 'EXPIRED' });
  }
  if (decision === 'APPROVE') {
    // Stock was already reserved on submit: approval must NOT deduct again.
    const clientId = await auditClientIdForCustomer(db, order.portal_customer);
    const results = await db.batch([
      rdxBind(db, `UPDATE orders
        SET approval_status='APPROVED', fulfilment_status='READY_FOR_DISPATCH',
            status='processing', reviewed_by=?2, reviewed_at=?3, review_note=?4, status_updated_at=?3
        WHERE order_no=?1 AND approval_status='PENDING'`, [order.order_no, reviewedBy, ts, noteText]),
      auditStatement(db, {
        at: ts, actorKind, actorId, clientId, entity: 'redemption_order', entityId: order.order_no, action: 'order.approve',
        before: { approval: 'PENDING' }, after: { approval: 'APPROVED' },
      }, "changes() > 0 AND EXISTS (SELECT 1 FROM orders o WHERE o.order_no = ?12 AND o.approval_status = 'APPROVED' AND o.reviewed_at = ?13)", [order.order_no, ts]),
    ]);
    if (!int(results[0]?.meta?.changes, 0)) throw err('Order was already reviewed', 409);
    await runAfterResponse(options.waitUntil, notifyOrder(db, options.env || {}, order.order_no, 'redeem.approved', ctx));
    return { ok: true, approvalStatus: 'APPROVED', fulfilmentStatus: 'READY_FOR_DISPATCH' };
  }
  if (decision === 'REJECT' || decision === 'CANCEL') {
    await rejectPendingBatch(db, order, { reviewedBy, actorId, actorKind, note: noteText, auditAction: 'order.reject' });
    await runAfterResponse(options.waitUntil, notifyOrder(db, options.env || {}, order.order_no, 'redeem.rejected', ctx));
    return { ok: true, approvalStatus: 'REJECTED', fulfilmentStatus: 'REJECTED' };
  }
  throw err('Unknown decision', 400);
}

/**
 * Reject approvals whose pending_expires_at has passed (system actor, stock released, claim freed).
 * Rows with a NULL expiry never expire. options: { portalId, customerId, limit }.
 */
export async function expirePending(db, env, options = {}) {
  await ensureRedemptionSchema(db);
  const limit = Math.min(100, Math.max(1, int(options.limit, 25)));
  const binds = [now()];
  let scope = '';
  if (options.portalId) { binds.push(options.portalId); scope += ` AND o.portal_id = ?${binds.length}`; }
  if (options.orderNo) { binds.push(String(options.orderNo)); scope += ` AND o.order_no = ?${binds.length}`; }
  if (options.clientId != null) { binds.push(Number(options.clientId)); scope += ` AND p.client_id = ?${binds.length}`; }
  else if (options.customerId) { binds.push(String(options.customerId)); scope += ` AND p.customer_id = ?${binds.length}`; }
  binds.push(limit);
  const rows = (await db.prepare(`
    SELECT o.*, p.customer_id AS portal_customer FROM orders o JOIN redemption_portals p ON p.id = o.portal_id
    WHERE o.approval_status = 'PENDING' AND o.pending_expires_at IS NOT NULL AND o.pending_expires_at < ?1${scope}
    ORDER BY o.pending_expires_at ASC LIMIT ?${binds.length}`).bind(...binds).all()).results || [];
  let expired = 0;
  for (const order of rows) {
    try {
      await rejectPendingBatch(db, order, {
        reviewedBy: EXPIRED_LABEL, actorId: 'expiry', actorKind: 'system', note: 'Expired without approval',
        auditAction: 'order.expire',
      });
      expired++;
      await runAfterResponse(options.waitUntil, notifyOrder(db, env || {}, order.order_no, 'redeem.rejected', {
        baseUrl: options.baseUrl, fetchImpl: options.fetchImpl,
      }));
    } catch (e) {
      if (e?.status !== 409) console.error('expire pending:', String(e?.message || e).slice(0, 120));
    }
  }
  return { expired };
}

/**
 * Cyndi admin: pause or close a channel (never activate; only the client can go live).
 * One conditional UPDATE + audit in a batch; 409 when the channel is not in a state that allows it.
 */
export async function adminSetPortalStatus(db, portalId, status, adminUser) {
  await ensureRedemptionSchema(db);
  const to = normStatus(status);
  if (!['PAUSED', 'CLOSED'].includes(to)) throw err('Cyndi can only pause or close a channel', 400);
  const from = to === 'PAUSED' ? ['ACTIVE'] : ['DRAFT', 'TEST', 'ACTIVE', 'PAUSED', 'ARCHIVED'];
  const ts = now();
  const marks = from.map((_, i) => `?${i + 4}`).join(',');
  const results = await db.batch([
    rdxBind(db, `UPDATE redemption_portals SET status = ?2, updated_at = ?3 WHERE id = ?1 AND status IN (${marks})`,
      [String(portalId || ''), to, ts, ...from]),
    auditStatement(db, {
      at: ts, actorKind: 'cyndi_admin', actorId: text(adminUser, 120), entity: 'channel', entityId: String(portalId || ''),
      action: 'channel.status', after: { status: to },
    }, 'changes() > 0 AND EXISTS (SELECT 1 FROM redemption_portals p WHERE p.id = ?12 AND p.status = ?13 AND p.updated_at = ?14)', [String(portalId || ''), to, ts]),
  ]);
  if (!int(results[0]?.meta?.changes, 0)) {
    const exists = await db.prepare('SELECT 1 AS n FROM redemption_portals WHERE id = ?1').bind(String(portalId || '')).first();
    throw err(exists ? 'This channel cannot be changed to that status from its current status' : 'Portal not found', exists ? 409 : 404);
  }
  return { ok: true, status: to };
}

// ---------------- Public link: e-mail check, cancel, bulk review, export, counters ----------------

/** Step 1 of a Public-link request: mail a 6-digit code (captcha required). params: { open, email, captchaToken, ip, fetchImpl }. */
export async function requestEmailCode(db, env, params) {
  const { portal } = await loadPublicPortal(db, { open: params?.open });
  if (portal.type !== 'OPEN_PORTAL') throw lookupFailed('This link is invalid');
  return sendCode(db, env, { ...params, portal });
}

/** Step 2: check the code. Returns the single-use ticket the submit needs. params: { open, email, code, ip }. */
export async function confirmEmailCode(db, env, params) {
  const { portal } = await loadPublicPortal(db, { open: params?.open });
  if (portal.type !== 'OPEN_PORTAL') throw lookupFailed('This link is invalid');
  return verifyCode(db, env, { ...params, portal });
}

/**
 * The words the client sees for one request (one mapping for the whole product) plus the detail state.
 * Needs: approval_status, status, reviewed_by.
 */
export function requestStatus(o) {
  if (o.approval_status === 'PENDING') return { word: 'Action needed', state: 'awaiting_approval' };
  if (o.approval_status === 'REJECTED' || o.status === 'cancelled') {
    const state = o.reviewed_by === REQUESTER_LABEL ? 'cancelled' : (o.reviewed_by === EXPIRED_LABEL ? 'expired' : (o.status === 'cancelled' && o.approval_status !== 'REJECTED' ? 'cancelled' : 'rejected'));
    return { word: 'Closed', state };
  }
  if (['shipped', 'in_transit'].includes(o.status)) return { word: 'Shipped', state: o.status };
  if (o.status === 'delivered') return { word: 'Delivered', state: o.status };
  return { word: 'Pending Cyndi', state: 'preparing' };
}

/**
 * The requester withdraws their own request with the secret tracking token. Possible only while the request waits for approval
 * (the PENDING guard of the batch makes it a no-op once it was approved). Releases the stock and frees the e-mail claim.
 */
export async function cancelByRequester(db, env, { trackToken, waitUntil, baseUrl, fetchImpl } = {}) {
  await ensureRedemptionSchema(db);
  if (!TRACK_TOKEN_RE.test(String(trackToken || ''))) throw lookupFailed('This tracking link is invalid');
  const order = await db.prepare(`SELECT o.*, p.customer_id AS portal_customer, p.type AS portal_type
    FROM redemption_claims c JOIN orders o ON o.order_no = c.order_no JOIN redemption_portals p ON p.id = o.portal_id
    WHERE c.track_token = ?1`).bind(trackToken).first();
  if (!order || order.portal_type !== 'OPEN_PORTAL') throw lookupFailed('This tracking link is invalid');
  if (order.approval_status !== 'PENDING') {
    throw err('This request can no longer be cancelled here. Please contact the person who shared the link.', 409, { code: 'NOT_PENDING' });
  }
  try {
    await rejectPendingBatch(db, order, {
      reviewedBy: REQUESTER_LABEL, actorId: null, actorKind: 'recipient', note: REQUESTER_CANCEL_NOTE, auditAction: 'order.cancel_by_requester',
    });
  } catch (e) {
    if (e?.status === 409) throw err('This request can no longer be cancelled here. Please contact the person who shared the link.', 409, { code: 'NOT_PENDING' });
    throw e;
  }
  await runAfterResponse(waitUntil, notifyOrder(db, env || {}, order.order_no, 'redeem.cancelled', { baseUrl, fetchImpl }));
  return { ok: true, state: 'cancelled' };
}

async function ownsReviewedOrder(db, orderNo, options) {
  try {
    const r = await db.prepare(`SELECT p.client_id, p.customer_id FROM orders o JOIN redemption_portals p ON p.id = o.portal_id
      WHERE o.order_no = ?1 AND o.approval_status <> 'PENDING' AND o.source_type IN ('PERSONAL_LINK','OPEN_PORTAL')`).bind(orderNo).first();
    if (!r) return false;
    if (options?.clientId != null) return r.client_id != null && Number(r.client_id) === Number(options.clientId);
    if (options?.customerId != null) return String(r.customer_id) === String(options.customerId);
    return String(options?.role) === 'admin';
  } catch { return false; }
}

/**
 * Approve or reject up to 10 requests, one guarded batch per row, so one failure never rolls back the others.
 * `reason` is one of PRESET_REASONS (rejections only). options: as reviewRedemptionOrder.
 * Returns { approved, rejected, failed: [{ orderNo, code }], results: [{ orderNo, ok, code? }] }.
 */
export async function reviewOrdersBulk(db, orderNos, decision, reason, actor, options = {}) {
  const dec = String(decision || '').toUpperCase();
  if (!['APPROVE', 'REJECT'].includes(dec)) throw err('Unknown decision', 400);
  const list = [...new Set((Array.isArray(orderNos) ? orderNos : []).map((n) => String(n || '').trim()).filter(Boolean))];
  if (!list.length) throw err('Choose at least one request', 400);
  if (list.length > BULK_REVIEW_MAX) throw err(`Choose at most ${BULK_REVIEW_MAX} requests at a time`, 400, { code: 'TOO_MANY' });
  let note = '';
  if (dec === 'REJECT') {
    if (!isPresetReason(reason)) throw err('Choose one of the listed reasons', 400, { code: 'REASON_REQUIRED' });
    note = String(reason);
  }
  const results = [];
  for (const orderNo of list) {
    try {
      await reviewRedemptionOrder(db, orderNo, dec, actor, note, options);
      results.push({ orderNo, ok: true });
    } catch (e) {
      let code = e?.status === 404 ? 'NOT_FOUND' : e?.status === 403 ? 'FORBIDDEN' : e?.status === 409 ? (e.code === 'EXPIRED' ? 'EXPIRED' : 'ALREADY_REVIEWED') : 'ERROR';
      // A row someone else already decided is not "missing" for the client that owns it (another client still sees "not found").
      if (code === 'NOT_FOUND' && await ownsReviewedOrder(db, orderNo, options)) code = 'ALREADY_REVIEWED';
      if (code === 'ERROR') console.error('bulk review:', String(e?.message || e).slice(0, 120));
      results.push({ orderNo, ok: false, code });
    }
  }
  const done = results.filter((r) => r.ok).length;
  return {
    ok: true, approved: dec === 'APPROVE' ? done : 0, rejected: dec === 'REJECT' ? done : 0,
    failed: results.filter((r) => !r.ok).map((r) => ({ orderNo: r.orderNo, code: r.code })), results,
  };
}

/**
 * CSV of the requests of one Public link for the client. No street, phone or postal code; every cell is quoted and a leading
 * = + - @ tab or CR gets an apostrophe. One audit row with counts only.
 */
export async function exportRequestsCsv(db, customer, portalId) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  // Keyset pages (created_at, order_no) until the campaign is exhausted: the file holds every request, however many there are.
  const build = (ship, keyset) => `SELECT o.order_no, o.created_at, o.customer_name, o.customer_email, o.shipping_country_code, o.shipping_city,
      o.item_count, o.items_json, o.status, o.approval_status, o.reviewed_by${ship}
    FROM orders o WHERE o.portal_id = ?1 AND o.is_test = 0${keyset ? ' AND (o.created_at > ?2 OR (o.created_at = ?2 AND o.order_no > ?3))' : ''}
    ORDER BY o.created_at ASC, o.order_no ASC LIMIT ${READ_PAGE}`;
  const rows = [];
  let ship = SHIP_SELECT_ON;
  for (let after = null; ;) {
    const binds = after ? [portal.id, after.created_at, after.order_no] : [portal.id];
    let part;
    try { part = (await db.prepare(build(ship, !!after)).bind(...binds).all()).results || []; } catch (e) {
      if (ship === SHIP_SELECT_OFF || !/no such table|no such column/i.test(e?.message || '')) throw e;
      ship = SHIP_SELECT_OFF;
      continue;
    }
    rows.push(...part);
    if (part.length < READ_PAGE) break;
    after = part[part.length - 1];
  }
  const head = ['Order', 'Date', 'Status', 'Name', 'E-mail', 'Country', 'City', 'Units', 'Items', 'Carrier', 'Tracking number'];
  const lines = [head.map(csvCell).join(',')];
  for (const r of rows) {
    const items = arrayOf(parseJson(r.items_json, [])).map((it) => `${it?.name || 'Product'}${it?.colorName ? ` ${it.colorName}` : ''} ${it?.size || 'OS'} x${int(it?.quantity, 1)}`).join('; ');
    const st = requestStatus(r);
    lines.push([r.order_no, day(r.created_at), `${st.word}${st.state === 'awaiting_approval' || st.state === st.word.toLowerCase() ? '' : ` (${st.state.replace(/_/g, ' ')})`}`, r.customer_name, r.customer_email,
      r.shipping_country_code || '', r.shipping_city || '', int(r.item_count, 0), items, r.carrier || '', r.tracking_no || ''].map(csvCell).join(','));
  }
  await portalAudit(db, customer, portal, 'campaign.export', null, { rows: rows.length });
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * "Ordered items" of one campaign (personal links and Public link): what has been asked for, per product, colour and size,
 * in three columns. One SQL aggregation over the order lines (json_each), scoped by the owned portal, no personal data.
 *   waiting  = still waiting for the client's approval (Action needed)
 *   approved = approved, with Cyndi (Pending Cyndi)
 *   shipped  = shipped, in transit or delivered
 * Rejected, cancelled and expired requests and test orders are not counted; people who have not asked are not in the table.
 */
export async function orderedItemsSummary(db, customer, portalId) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  const rows = (await db.prepare(`SELECT
      COALESCE(json_extract(j.value, '$.productId'), '') AS product_id,
      COALESCE(json_extract(j.value, '$.colorName'), '') AS color_name,
      COALESCE(json_extract(j.value, '$.colorHex'), '') AS color_hex,
      COALESCE(json_extract(j.value, '$.size'), '') AS size,
      MAX(COALESCE(json_extract(j.value, '$.name'), '')) AS name,
      MAX(COALESCE(json_extract(j.value, '$.sku'), '')) AS sku,
      MAX(COALESCE(json_extract(j.value, '$.image'), '')) AS image,
      COALESCE(SUM(CASE WHEN o.approval_status = 'PENDING' THEN CAST(json_extract(j.value, '$.quantity') AS INTEGER) END), 0) AS waiting,
      COALESCE(SUM(CASE WHEN COALESCE(o.approval_status, '') <> 'PENDING' AND COALESCE(o.status, '') NOT IN ('shipped', 'in_transit', 'delivered')
        THEN CAST(json_extract(j.value, '$.quantity') AS INTEGER) END), 0) AS approved,
      COALESCE(SUM(CASE WHEN COALESCE(o.approval_status, '') <> 'PENDING' AND COALESCE(o.status, '') IN ('shipped', 'in_transit', 'delivered')
        THEN CAST(json_extract(j.value, '$.quantity') AS INTEGER) END), 0) AS shipped
    FROM orders o, json_each(o.items_json) j
    WHERE o.portal_id = ?1 AND o.is_test = 0 AND COALESCE(o.approval_status, '') <> 'REJECTED' AND COALESCE(o.status, '') <> 'cancelled'
    GROUP BY product_id, color_name, color_hex, size
    ORDER BY name COLLATE NOCASE, product_id, color_name COLLATE NOCASE, size`).bind(portal.id).all()).results || [];
  const products = [];
  const byId = new Map();
  const totals = { waiting: 0, approved: 0, shipped: 0, total: 0 };
  for (const r of rows) {
    let p = byId.get(r.product_id);
    if (!p) {
      p = { productId: String(r.product_id), name: r.name || 'Product', sku: r.sku || '', image: r.image || '', rows: [], totals: { waiting: 0, approved: 0, shipped: 0, total: 0 } };
      byId.set(r.product_id, p);
      products.push(p);
    }
    const row = { colorName: r.color_name || '', colorHex: /^#[0-9a-f]{3,8}$/i.test(r.color_hex || '') ? r.color_hex : '', size: r.size || 'OS',
      waiting: int(r.waiting, 0), approved: int(r.approved, 0), shipped: int(r.shipped, 0) };
    row.total = row.waiting + row.approved + row.shipped;
    p.rows.push(row);
    for (const k of ['waiting', 'approved', 'shipped', 'total']) { p.totals[k] += row[k]; totals[k] += row[k]; }
  }
  return { approvalRequired: approvalRequired(portal), products, totals };
}
/** The same summary as CSV: one row per product, colour and size. No stock, no price; every cell quoted, formulas defused. */
export async function exportOrderedItemsCsv(db, customer, portalId) {
  const sum = await orderedItemsSummary(db, customer, portalId);
  const head = ['product', 'sku', 'colour', 'size', 'waiting_for_approval', 'approved', 'shipped', 'total'];
  const lines = [head.map(csvCell).join(',')];
  for (const p of sum.products) {
    for (const r of p.rows) lines.push([p.name, p.sku, r.colorName, r.size, r.waiting, r.approved, r.shipped, r.total].map(csvCell).join(','));
  }
  const t = sum.totals;
  lines.push(['Total', '', '', '', t.waiting, t.approved, t.shipped, t.total].map(csvCell).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
/**
 * The shipped orders behind the "Shipped" numbers of the Ordered items table: one line per order and item, for the whole campaign in ONE query
 * (json_each over the order lines, the first shipment per order by a correlated subquery; no per-row reads). Scoped by the owned portal (so by the
 * client), test orders, rejected and cancelled orders excluded. Only name, city and country of the recipient: no street, phone or e-mail.
 */
export async function shippedItemLines(db, customer, portalId) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  const build = (ship, offset) => `SELECT o.order_no, o.customer_name, o.shipping_city, o.shipping_country_code, o.status,
      COALESCE(json_extract(j.value, '$.productId'), '') AS product_id, COALESCE(json_extract(j.value, '$.name'), '') AS name,
      COALESCE(json_extract(j.value, '$.sku'), '') AS sku, COALESCE(json_extract(j.value, '$.colorName'), '') AS color_name,
      COALESCE(json_extract(j.value, '$.size'), '') AS size, CAST(json_extract(j.value, '$.quantity') AS INTEGER) AS quantity${ship}
    FROM orders o, json_each(o.items_json) j
    WHERE o.portal_id = ?1 AND o.is_test = 0 AND COALESCE(o.approval_status, '') NOT IN ('PENDING', 'REJECTED')
      AND COALESCE(o.status, '') IN ('shipped', 'in_transit', 'delivered')
    ORDER BY product_id, color_name COLLATE NOCASE, size, o.order_no, j.key LIMIT ${READ_PAGE} OFFSET ${offset}`;
  const on = `${SHIP_SELECT_ON},
    (SELECT s.shipped_at FROM shipments s WHERE s.order_no = o.order_no ORDER BY s.id LIMIT 1) AS shipped_at`;
  const off = `${SHIP_SELECT_OFF}, NULL AS shipped_at`;
  // Page by page over one total order (the line index breaks ties inside an order) until the campaign is exhausted: every line, no cut-off.
  const rows = [];
  let ship = on;
  for (let offset = 0; ;) {
    let part;
    try { part = (await db.prepare(build(ship, offset)).bind(portal.id).all()).results || []; } catch (e) {
      if (ship === off || !/no such table|no such column/i.test(e?.message || '')) throw e;
      ship = off;
      continue;
    }
    rows.push(...part);
    if (part.length < READ_PAGE) break;
    offset += READ_PAGE;
  }
  return rows.map((r) => ({
    productId: String(r.product_id), name: r.name || '', sku: r.sku || '', colorName: r.color_name || '', size: r.size || 'OS',
    orderNo: r.order_no, recipient: r.customer_name || '', city: r.shipping_city || '', country: r.shipping_country_code || '',
    quantity: int(r.quantity, 0), carrier: r.carrier || '', trackingNo: r.tracking_no || '', trackingUrl: httpUrlOnly(r.tracking_url),
    status: r.status === 'delivered' ? 'Delivered' : 'Shipped', shippedAt: r.shipped_at || '',
  }));
}
/** The shipped lines as CSV: one row per order and item, with tracking. Every cell quoted, formulas defused, UTF-8 BOM, CRLF. */
export async function exportShippedItemsCsv(db, customer, portalId) {
  const lines = await shippedItemLines(db, customer, portalId);
  const head = ['order_no', 'recipient_name', 'city', 'country', 'product', 'sku', 'colour', 'size', 'quantity', 'carrier', 'tracking_no', 'tracking_url', 'status', 'shipped_at'];
  const out = [head.map(csvCell).join(',')];
  for (const l of lines) {
    out.push([l.orderNo, l.recipient, l.city, l.country, l.name, l.sku, l.colorName, l.size, l.quantity, l.carrier, l.trackingNo, l.trackingUrl, l.status, l.shippedAt].map(csvCell).join(','));
  }
  return `\uFEFF${out.join('\r\n')}\r\n`;
}
/**
 * Progress counters of one Public link: every request is in exactly one of the four client states, plus what is used of the caps
 * and the days left. Test orders are not counted.
 */
export async function campaignCounters(db, customer, portalId) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  const rows = (await db.prepare(`SELECT approval_status, status, reviewed_by, COUNT(*) AS n FROM orders
    WHERE portal_id = ?1 AND is_test = 0 GROUP BY approval_status, status, reviewed_by`).bind(portal.id).all()).results || [];
  const out = { received: 0, actionNeeded: 0, pendingCyndi: 0, shipped: 0, delivered: 0, closed: 0, notApproved: 0, expired: 0, cancelled: 0 };
  for (const r of rows) {
    const n = int(r.n, 0);
    const st = requestStatus(r);
    out.received += n;
    if (st.word === 'Action needed') out.actionNeeded += n;
    else if (st.word === 'Pending Cyndi') out.pendingCyndi += n;
    else if (st.word === 'Shipped') out.shipped += n;
    else if (st.word === 'Delivered') out.delivered += n;
    else {
      out.closed += n;
      if (st.state === 'rejected') out.notApproved += n; else if (st.state === 'expired') out.expired += n; else out.cancelled += n;
    }
  }
  const used = await db.prepare(`SELECT COUNT(*) AS orders, COALESCE(SUM(o.item_count), 0) AS units FROM redemption_claims c
    JOIN orders o ON o.order_no = c.order_no WHERE c.portal_id = ?1 AND c.counts = 1`).bind(portal.id).first();
  const ends = portal.ends_at ? Date.parse(portal.ends_at) : NaN;
  return {
    ...out,
    ordersUsed: int(used?.orders, 0), maxTotalOrders: portal.max_total_orders == null ? null : int(portal.max_total_orders, 0),
    unitsUsed: int(used?.units, 0), maxTotalUnits: portal.max_total_units == null ? null : int(portal.max_total_units, 0),
    daysLeft: Number.isFinite(ends) ? Math.max(0, Math.ceil((ends - Date.now()) / 86400000)) : null,
  };
}
/**
 * One page of the requests of one Public link for the client's approval list, newest first.
 * filters: { status: 'Action needed' | 'Pending Cyndi' | 'Shipped' | 'Delivered' | 'Closed', olderThanDays, q }. Street, phone and postal code
 * are returned only for requests that still wait for a decision (the approver needs them), never for decided ones.
 */
export const REQUEST_PAGE_MAX = 100;
export async function listRequestsPage(db, customer, portalId, { status = '', olderThanDays = 0, q = '', offset = 0, limit = 50 } = {}) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  const res = await approvalRowsAll(db, (sel) => `${sel} WHERE o.portal_id = ?1 AND o.is_test = 0 ORDER BY o.created_at DESC, o.order_no DESC`, [portal.id]);
  const want = String(status || '');
  const cutoff = int(olderThanDays, 0) > 0 ? Date.now() - int(olderThanDays, 0) * 86400000 : 0;
  const needle = String(q || '').trim().toLowerCase().slice(0, 80);
  const rows = [];
  for (const r of res.results || []) {
    const st = requestStatus(r);
    if (want && st.word !== want) continue;
    if (cutoff && !(Date.parse(r.created_at) <= cutoff)) continue;
    if (needle && !`${r.customer_name || ''} ${r.customer_email || ''} ${r.order_no}`.toLowerCase().includes(needle)) continue;
    const row = shapeApprovalRow(r);
    row.statusWord = st.word;
    row.state = st.state;
    if (st.state !== 'awaiting_approval') {
      // Decided requests: name, country and city, units, status and tracking only (no street, phone or e-mail).
      row.phone = '';
      row.email = '';
      row.shipping = { ...row.shipping, email: '', phone: '', address1: '', address2: '', postalCode: '', state: '' };
    }
    rows.push(row);
  }
  const lim = Math.min(REQUEST_PAGE_MAX, Math.max(1, int(limit, 50)));
  const off = Math.max(0, int(offset, 0));
  const page = rows.slice(off, off + lim);
  // Tracking of the shipped ones: one query for this page only.
  const shipped = page.filter((r) => ['shipped', 'in_transit', 'delivered'].includes(r.status));
  if (shipped.length) {
    try {
      const marks = shipped.map((_, i) => `?${i + 1}`).join(',');
      const sh = (await db.prepare(`SELECT order_no, carrier, tracking_no, tracking_url FROM shipments WHERE order_no IN (${marks}) ORDER BY id`)
        .bind(...shipped.map((r) => r.orderNo)).all()).results || [];
      const first = new Map();
      for (const x of sh) if (!first.has(x.order_no)) first.set(x.order_no, x);
      for (const r of shipped) {
        const x = first.get(r.orderNo);
        if (x) { r.carrier = x.carrier || ''; r.trackingNo = x.tracking_no || ''; r.trackingUrl = httpUrlOnly(x.tracking_url); }
      }
    } catch (e) { if (!/no such (table|column)/i.test(e?.message || '')) throw e; }
  }
  return { requests: page, total: rows.length, offset: off, limit: lim };
}
