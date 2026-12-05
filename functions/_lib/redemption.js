// Redemption portals data layer — M3 Personal links and M4 Open portal.
// Shared engine: per-recipient high-entropy tokens (M3), a random open_token link (M4), a claims table
// with partial unique indexes (one order per link / per e-mail / idempotency / total cap), atomic stock
// reserve on submit, release on reject / cancel / expiry, TEST channels, approval and audit.
//
// Atomicity rule (workflow-redesign.md §3): every batch writes its preconditions into SQL (guardStmt or a
// conditional INSERT/UPDATE); nothing is checked after the commit.
//
// Runtime self-migration (same pattern as dashboard.js / inventory.js): tables and columns are created
// defensively on first use (tables, columns, indexes only; never triggers or data changes), so the code
// also works before migration 0019 is pasted.

import { runOnce } from './ready-once.js';
import {
  INV_ORDER_NO_ATTEMPTS,
  invClassifyError,
  invLoadForProducts,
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
  throttleHit, turnstileConfigured, verifyTurnstile,
} from './public-guard.js';
import { notifyOrder, runAfterResponse } from './redemption-mail.js';

export const PORTAL_TYPES = ['BULK_SHIPMENT', 'REWARDS_STORE', 'PERSONAL_LINK', 'OPEN_PORTAL'];
// Only these two can be created for now (M1/M2 shells closed; workflow-redesign §16 S0a).
export const CREATABLE_PORTAL_TYPES = ['PERSONAL_LINK', 'OPEN_PORTAL'];
// ARCHIVED (old value) is read as CLOSED; no data rewrite, so a code rollback stays safe.
export const PORTAL_STATUSES = ['DRAFT', 'TEST', 'ACTIVE', 'PAUSED', 'CLOSED'];
// Allowed edges. DRAFT -> PAUSED and TEST -> PAUSED are deliberately absent: either would let a channel
// reach ACTIVE through "resume" without the first-activation checks. CLOSED is terminal.
export const PORTAL_TRANSITIONS = {
  DRAFT: ['TEST', 'ACTIVE', 'CLOSED'],
  TEST: ['ACTIVE', 'CLOSED'],
  ACTIVE: ['PAUSED', 'CLOSED'],
  PAUSED: ['ACTIVE', 'CLOSED'],
  CLOSED: [],
};
export const ORDER_SOURCES = ['INTERNAL_TEAM', 'REWARDS_STORE', 'PERSONAL_LINK', 'OPEN_PORTAL'];
export const APPROVAL_STATUSES = ['NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED'];
export const FULFILMENT_STATUSES = ['READY_FOR_DISPATCH', 'ON_THE_WAY', 'DELIVERED', 'CANCELLED', 'REJECTED'];
export const MAX_TOTAL_ORDERS_LIMIT = 100000;
export const PENDING_DAYS_DEFAULT = 14;
export const CLIENT_ADMIN_LABEL = 'Cyndi Global (admin)';

const now = () => new Date().toISOString();
const day = (v) => String(v || '').slice(0, 10);
const int = (v, fallback = 0) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
};
const text = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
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
  return v === 'ARCHIVED' ? 'CLOSED' : v;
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
    captchaRequired: int(r.captcha_required, 0) === 1,
    maxTotalOrders: r.max_total_orders == null ? null : int(r.max_total_orders, 0),
    countries: portalCountries(r),
    openToken: withToken && r.type === 'OPEN_PORTAL' ? (r.open_token || '') : undefined,
    openLink: withToken && r.type === 'OPEN_PORTAL' && r.open_token ? `/redeem/?open=${r.open_token}` : undefined,
    inviteCount: int(counts.invite_count, 0),
    redeemedCount: int(counts.redeemed_count, 0),
    pendingCount: int(counts.pending_count, 0),
    testOrderCount: int(counts.test_order_count, 0),
    liveOrderCount: int(counts.live_order_count, 0),
  };
}

const COUNT_COLUMNS = `
      (SELECT COUNT(*) FROM redemption_invites i WHERE i.portal_id = p.id) AS invite_count,
      (SELECT COUNT(*) FROM redemption_invites i WHERE i.portal_id = p.id AND i.is_redeemed = 1) AS redeemed_count,
      (SELECT COUNT(*) FROM orders o WHERE o.portal_id = p.id AND o.approval_status = 'PENDING') AS pending_count,
      (SELECT COUNT(*) FROM orders o WHERE o.portal_id = p.id AND o.is_test = 1) AS test_order_count,
      (SELECT COUNT(*) FROM redemption_claims c WHERE c.portal_id = p.id AND c.counts = 1) AS live_order_count`;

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
  const codes = [...new Set(v.map((c) => text(String(c), 2).toUpperCase()).filter(Boolean))];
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
  const type = text(data?.type, 24).toUpperCase();
  if (!PORTAL_TYPES.includes(type)) throw err('Unknown portal type', 400);
  if (!CREATABLE_PORTAL_TYPES.includes(type)) throw err('This delivery method is not available yet', 400);
  const name = text(data?.name, 120) || `${type.replace(/_/g, ' ')} Portal`;
  const customerId = String(customer?.id ?? '');
  // M4 always needs approval (no switch); M3 defaults to off and can be switched on.
  const requiresApproval = type === 'OPEN_PORTAL' ? 1 : (data?.requiresApproval === true || data?.requiresApproval === 1 ? 1 : 0);
  const countries = parseCountriesInput(data?.countries === undefined ? null : data.countries);
  const maxTotal = parseMaxTotal(data?.maxTotalOrders);
  const id = randomId('PT-');
  const ts = now();
  const openToken = type === 'OPEN_PORTAL' ? newOpenToken() : null;
  // New channels always start as DRAFT: first activation runs the stock / captcha checks.
  const scoped = customer?.clientId != null;
  await db.prepare(`INSERT INTO redemption_portals
    (id,customer_id,name,type,slug,status,custom_title,custom_description,created_by,created_at,updated_at,
     requires_approval,open_token,countries_json,max_total_orders,captcha_required${scoped ? ',client_id' : ''})
    VALUES (?1,?2,?3,?4,NULL,'DRAFT',?5,?6,?7,?8,?8,?9,?10,?11,?12,0${scoped ? ',?13' : ''})`).bind(
    id, customerId, name, type,
    text(data?.customTitle, 200) || name,
    text(data?.customDescription, 1000),
    actor || customer?.email || 'client', ts,
    requiresApproval, openToken, countries ? JSON.stringify(countries) : null, maxTotal,
    ...(scoped ? [Number(customer.clientId)] : [])
  ).run();

  const items = Array.isArray(data?.items) ? data.items : [];
  if (items.length) await setPortalItems(db, customer, id, items, actor);
  await portalAudit(db, customer, { id }, 'channel.create', null,
    { type, requiresApproval: !!requiresApproval, maxTotalOrders: maxTotal, countries: countries?.length || 0 });

  return { ok: true, portalId: id, type, status: 'DRAFT', openToken: openToken || undefined, openLink: openToken ? `/redeem/?open=${openToken}` : undefined };
}

export async function listPortals(db, customer) {
  await ensureRedemptionSchema(db);
  const scoped = customer?.clientId != null;
  const res = await db.prepare(`
    SELECT p.*, ${COUNT_COLUMNS}
    FROM redemption_portals p WHERE p.${scoped ? 'client_id' : 'customer_id'} = ?1 ORDER BY p.created_at DESC`)
    .bind(scoped ? Number(customer.clientId) : String(customer?.id ?? '')).all();
  const out = [];
  for (const r of res.results || []) out.push(shapePortal(await withOpenToken(db, r), r, { withToken: true }));
  return out;
}

export async function getPortal(db, customer, portalId) {
  await ensureRedemptionSchema(db);
  const r = await withOpenToken(db, await ownedPortal(db, customer, portalId));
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

/** Variants of the channel's products that have no inventory row (activation needs none missing). */
export async function missingStockRows(db, portalId) {
  const items = await portalItems(db, portalId);
  const rows = items.length ? await invLoadForProducts(db, items.map((r) => String(r.id))) : [];
  const have = new Set(rows.map((r) => invVariantKey(r.product_id, r.color_id, r.size)));
  const missing = [];
  for (const p of items) {
    for (const cell of invProductMatrix(p)) {
      if (cell.colorId === null || !have.has(invVariantKey(String(p.id), cell.colorId, cell.size))) {
        missing.push({ productId: String(p.id), name: p.name || '', colorName: cell.colorName || '', size: cell.size || '' });
      }
    }
  }
  return { itemCount: items.length, missing };
}

async function testDataCounts(db, portalId) {
  const o = await db.prepare('SELECT COUNT(*) AS n FROM orders WHERE portal_id = ?1 AND is_test = 1').bind(portalId).first();
  const i = await db.prepare('SELECT COUNT(*) AS n FROM redemption_invites WHERE portal_id = ?1 AND is_test = 1').bind(portalId).first();
  return { orders: int(o?.n, 0), invites: int(i?.n, 0) };
}

// DRAFT -> TEST/ACTIVE, TEST -> ACTIVE, PAUSED -> ACTIVE need stock rows; first activation of an open
// portal also needs Turnstile keys; TEST -> ACTIVE needs the test data cleared.
async function changePortalStatus(db, customer, current, to, actor, env) {
  const from = normStatus(current.status);
  if (to === from) return;
  if (!PORTAL_STATUSES.includes(to)) throw err('Unknown status', 400);
  if (!(PORTAL_TRANSITIONS[from] || []).includes(to)) {
    throw err(`A ${from.toLowerCase()} channel cannot be changed to ${to.toLowerCase()}`, 409, { code: 'INVALID_TRANSITION' });
  }
  let captcha = false;
  if (to === 'TEST' || to === 'ACTIVE') {
    const stock = await missingStockRows(db, current.id);
    if (!stock.itemCount) throw err('Add at least one product first', 409, { code: 'NO_ITEMS' });
    if (stock.missing.length) {
      throw err('Some products have no stock record yet. Ask Cyndi to add stock rows for them first.', 409,
        { code: 'MISSING_STOCK_ROWS', details: stock.missing.slice(0, 20) });
    }
    if (from === 'DRAFT' && current.type === 'OPEN_PORTAL') {
      if (!turnstileConfigured(env)) {
        throw err('The captcha keys are not configured yet, so this open link cannot go live.', 409, { code: 'CAPTCHA_NOT_CONFIGURED' });
      }
      captcha = true;
    }
    if (from === 'TEST' && to === 'ACTIVE') {
      const t = await testDataCounts(db, current.id);
      if (t.orders || t.invites) {
        throw err('Clear the test data before going live.', 409, { code: 'TEST_DATA_PRESENT', details: t });
      }
    }
  }
  const ts = now();
  const testGuard = from === 'TEST' && to === 'ACTIVE'
    ? ` AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.portal_id = ?1 AND o.is_test = 1)
        AND NOT EXISTS (SELECT 1 FROM redemption_invites i WHERE i.portal_id = ?1 AND i.is_test = 1)` : '';
  const update = rdxBind(db, `UPDATE redemption_portals
    SET status = ?3, updated_at = ?4${captcha ? ', captcha_required = 1' : ''}
    WHERE id = ?1 AND customer_id = ?2 AND status = ?5${testGuard}`,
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
  for (const [key, col, max] of [
    ['name', 'name', 120], ['customTitle', 'custom_title', 200], ['customDescription', 'custom_description', 1000],
  ]) {
    if (data?.[key] !== undefined) {
      const v = text(data[key], max);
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
  if (sets.length) {
    sets.push('updated_at=?'); binds.push(now());
    binds.push(portalId, String(current.customer_id ?? ''));
    await db.prepare(`UPDATE redemption_portals SET ${sets.join(',')} WHERE id=? AND customer_id=?`).bind(...binds).run();
    if (Object.keys(audited).length) await portalAudit(db, customer, current, 'channel.settings', null, audited);
  }
  if (data?.status !== undefined) {
    const to = normStatus(text(data.status, 20));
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
 * Remove everything created while testing: test claims, test orders and test invites; non-test invites
 * a test order redeemed get a NEW token and are reset (a token used in a test is never reused).
 * One guarded batch; only runs while the channel is TEST or DRAFT and belongs to the caller.
 */
export async function clearTestData(db, customer, portalId, actor) {
  await ensureRedemptionSchema(db);
  const current = await ownedPortal(db, customer, portalId);
  const status = normStatus(current.status);
  if (!['TEST', 'DRAFT'].includes(status)) throw err('Test data can only be cleared while the channel is in test or draft', 409, { code: 'NOT_IN_TEST' });
  const guard = `EXISTS (SELECT 1 FROM redemption_portals p WHERE p.id = ?1 AND p.customer_id = ?2 AND p.status IN ('TEST','DRAFT'))`;
  const ids = [current.id, String(current.customer_id ?? '')];
  const ts = now();
  const clientId = (customer?.clientId ?? await auditClientIdForCustomer(db, customer?.id));
  const results = await db.batch([
    rdxBind(db, `DELETE FROM redemption_claims WHERE portal_id = ?1 AND ${guard}
      AND order_no IN (SELECT order_no FROM orders WHERE portal_id = ?1 AND is_test = 1)`, ids),
    // Non-test invites that a test order redeemed: new random token, back to "not sent".
    rdxBind(db, `UPDATE redemption_invites SET token = lower(hex(randomblob(32))), is_redeemed = 0, order_id = NULL,
        redeemed_at = NULL, email_status = 'PENDING', email_sent_at = NULL, email_error = NULL, sending_at = NULL,
        first_opened_at = NULL, send_count = 0
      WHERE portal_id = ?1 AND is_test = 0 AND ${guard}
        AND order_id IN (SELECT order_no FROM orders WHERE portal_id = ?1 AND is_test = 1)`, ids),
    rdxBind(db, `DELETE FROM redemption_invites WHERE portal_id = ?1 AND is_test = 1 AND ${guard}`, ids),
    rdxBind(db, `DELETE FROM orders WHERE portal_id = ?1 AND is_test = 1 AND ${guard}`, ids),
    auditStatement(db, {
      at: ts, actorKind: 'client_user', actorId: String(customer?.id ?? ''), clientId, entity: 'channel', entityId: current.id,
      action: 'channel.clear_test', note: 'test orders, claims and invites removed',
    }, `EXISTS (SELECT 1 FROM redemption_portals p WHERE p.id = ?12 AND p.customer_id = ?13 AND p.status IN ('TEST','DRAFT'))`, ids),
  ]);
  return {
    ok: true,
    removedClaims: int(results[0]?.meta?.changes, 0),
    resetInvites: int(results[1]?.meta?.changes, 0),
    removedInvites: int(results[2]?.meta?.changes, 0),
    removedOrders: int(results[3]?.meta?.changes, 0),
  };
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
    const productId = String(it?.productId || it?.id || '').trim().slice(0, 80);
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

export async function importInvites(db, customer, portalId, invites, actor, dedupe = true) {
  await ensureRedemptionSchema(db);
  const portal = await ownedPortal(db, customer, portalId);
  if (portal.type !== 'PERSONAL_LINK') throw err('Invites are only for Personal links', 409);
  if (normStatus(portal.status) === 'CLOSED') throw err('This channel is closed', 409);
  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
  const list = Array.isArray(invites) ? invites : [];
  if (!list.length) throw err('No recipients provided', 400);
  if (list.length > 1000) throw err('Maximum 1000 recipients per import', 400);
  const isTest = normStatus(portal.status) === 'TEST' ? 1 : 0;
  let existingEmails = new Set();
  if (dedupe) {
    const rows = await db.prepare('SELECT recipient_email FROM redemption_invites WHERE portal_id = ?1').bind(portalId).all();
    existingEmails = new Set((rows.results || []).map((r) => normEmail(r.recipient_email)));
  }
  let added = 0, skipped = 0;
  for (const inv of list) {
    const email = normEmail(text(inv?.email ?? inv?.recipientEmail, 254));
    const name = text(inv?.name ?? inv?.recipientName, 120);
    if (!EMAIL_RE.test(email) || !name) { skipped++; continue; }
    if (dedupe && existingEmails.has(email)) { skipped++; continue; }
    existingEmails.add(email);
    const withClient = portal.client_id != null;
    await db.prepare(`INSERT INTO redemption_invites
      (id,portal_id,recipient_name,recipient_email,token,email_status,created_at,email_norm,is_test${withClient ? ',client_id' : ''})
      VALUES (?1,?2,?3,?4,?5,'PENDING',?6,?7,?8${withClient ? ',?9' : ''})`).bind(
      randomId('IN-'), portalId, name, email, inviteToken(), now(), email, isTest, ...(withClient ? [Number(portal.client_id)] : [])
    ).run();
    added++;
  }
  await portalAudit(db, customer, portal, 'invites.import', null, { added, skipped });
  return { ok: true, added, skipped };
}

export async function listInvites(db, customer, portalId) {
  await ensureRedemptionSchema(db);
  await ownedPortal(db, customer, portalId);
  const res = await db.prepare(`
    SELECT id,recipient_name,recipient_email,email_status,email_sent_at,email_error,send_count,first_opened_at,is_test,
           is_redeemed,redeemed_at,order_id,created_at
    FROM redemption_invites WHERE portal_id = ?1 ORDER BY id DESC LIMIT 500`).bind(portalId).all();
  return (res.results || []).map((r) => ({
    id: r.id, name: r.recipient_name, email: r.recipient_email,
    emailStatus: r.email_status, emailSentAt: r.email_sent_at, emailError: r.email_error || '',
    sendCount: int(r.send_count, 0), firstOpenedAt: r.first_opened_at || null, isTest: int(r.is_test, 0) === 1,
    redeemed: Number(r.is_redeemed) === 1, redeemedAt: r.redeemed_at, orderId: r.order_id || '',
    created: day(r.created_at),
  }));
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
    'SELECT id,recipient_name,recipient_email,token,is_redeemed FROM redemption_invites WHERE portal_id = ?1 ORDER BY id DESC LIMIT 1000'
  ).bind(portalId).all();
  return (res.results || []).map((r) => ({
    id: r.id, name: r.recipient_name, email: r.recipient_email, token: r.token,
    redeemed: Number(r.is_redeemed) === 1,
  }));
}

// ---------------- Public redemption (no login) ----------------

async function portalItems(db, portalId) {
  // Hidden products are never offered. A database that has no `hidden` column yet has nothing hidden.
  const sql = (hiddenFilter) => `
    SELECT p.id, p.sku, p.name, p.image, p.colors_json, p.sizes_json,
           i.max_qty_per_order, i.sort_order
    FROM redemption_portal_items i JOIN showcase_products p ON p.id = i.product_id
    WHERE i.portal_id = ?1${hiddenFilter} ORDER BY i.sort_order ASC`;
  let res;
  try {
    res = await db.prepare(sql(' AND COALESCE(p.hidden, 0) = 0')).bind(portalId).all();
  } catch (e) {
    if (!/no such column/i.test(e?.message || '')) throw e;
    res = await db.prepare(sql('')).bind(portalId).all();
  }
  return res.results || [];
}

const ORDERABLE_CAP = 100;

// No prices, no stock numbers: a variant is in stock or not, plus how many the person may pick.
function publicProduct(r, stockRows) {
  const colors = arrayOf(parseJson(r.colors_json, []));
  const sizes = arrayOf(parseJson(r.sizes_json, [])).filter((s) => typeof s === 'string');
  const byVariant = new Map();
  for (const s of stockRows) if (s.product_id === r.id) byVariant.set(JSON.stringify([s.color_id, s.size]), s);
  const maxQty = r.max_qty_per_order === null || r.max_qty_per_order === undefined ? null : int(r.max_qty_per_order, 1);
  const variants = [];
  for (const c of colors.length ? colors : [null]) {
    const colorId = c && typeof c.id === 'string' ? c.id : '';
    for (const size of sizes.length ? sizes : ['']) {
      const row = byVariant.get(JSON.stringify([colorId, size]));
      const available = row ? int(row.available, 0) : 0; // a variant without a stock row cannot be ordered
      variants.push({
        colorId, colorName: c?.name || '', colorHex: c?.hex || '',
        size: size || 'OS',
        inStock: available > 0,
        orderableMax: Math.max(0, Math.min(available, maxQty ?? ORDERABLE_CAP, ORDERABLE_CAP)),
      });
    }
  }
  return {
    id: String(r.id), sku: r.sku || String(r.id), name: r.name || 'Product',
    image: r.image || '',
    colors: colors.filter((c) => c && typeof c === 'object').map((c) => ({ id: String(c.id || ''), name: c.name || '', hex: c.hex || '' })),
    sizes, variants, maxQty,
  };
}

function lookupFailed(message) {
  return err(message, 404, { lookupFailed: true });
}

async function loadPublicPortal(db, { token, open }) {
  await ensureRedemptionSchema(db);
  let invite = null, portal;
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
  if (status === 'CLOSED') throw err('This portal is closed', 410);
  if (status === 'DRAFT') throw err('This portal is not available', 404);
  return { portal, invite, status };
}

const TRACK_LABELS = {
  awaiting_approval: 'Waiting for approval',
  preparing: 'Being prepared for dispatch',
  shipped: 'Shipped',
  in_transit: 'In transit',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  rejected: 'Not approved',
};

/** Status only: carrier / tracking info, never a name, address or e-mail. */
async function orderTrackView(db, orderNo) {
  const o = await db.prepare(`SELECT order_no, status, approval_status, fulfilment_status, is_test
    FROM orders WHERE order_no = ?1`).bind(orderNo).first();
  if (!o) return null;
  let state;
  if (o.approval_status === 'REJECTED') state = 'rejected';
  else if (o.status === 'cancelled') state = 'cancelled';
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
  return { orderNo: o.order_no, state, label: TRACK_LABELS[state], isTest: int(o.is_test, 0) === 1, shipments };
}

export async function trackRedemption(db, trackToken) {
  await ensureRedemptionSchema(db);
  if (!TRACK_TOKEN_RE.test(String(trackToken || ''))) throw lookupFailed('This tracking link is invalid');
  const c = await db.prepare('SELECT order_no FROM redemption_claims WHERE track_token = ?1').bind(trackToken).first();
  const view = c ? await orderTrackView(db, c.order_no) : null;
  if (!view) throw lookupFailed('This tracking link is invalid');
  return view;
}

export async function getPublicRedemption(db, { token, open }, env = {}) {
  const { portal, invite, status } = await loadPublicPortal(db, { token, open });
  const header = {
    title: portal.custom_title || portal.name,
    description: portal.custom_description || '',
    type: portal.type,
    test: status === 'TEST',
    requiresApproval: approvalRequired(portal),
  };
  if (invite && Number(invite.is_redeemed) === 1) {
    // Privacy: redeemed links only return a redacted status, never the address.
    const track = invite.order_id ? await orderTrackView(db, invite.order_id) : null;
    return {
      portal: header, redeemed: true, orderId: invite.order_id || '',
      recipientName: invite.recipient_name || '', track,
    };
  }
  if (invite && !invite.first_opened_at) {
    await db.prepare('UPDATE redemption_invites SET first_opened_at = ?2 WHERE id = ?1 AND first_opened_at IS NULL')
      .bind(invite.id, now()).run().catch(() => {});
  }
  const items = await portalItems(db, portal.id);
  let stockRows = [];
  try { stockRows = await invLoadForProducts(db, items.map((r) => String(r.id))); } catch { /* shown as out of stock */ }
  const captcha = portal.type === 'OPEN_PORTAL' && int(portal.captcha_required, 0) === 1 && turnstileConfigured(env)
    ? { siteKey: env.TURNSTILE_SITE_KEY } : null;
  return {
    portal: header,
    redeemed: false,
    recipient: invite ? { name: invite.recipient_name, email: invite.recipient_email } : null,
    products: items.map((r) => publicProduct(r, stockRows)),
    countries: allowedCountries(portal),
    captcha,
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

function replayResult(row) {
  const pending = row.approval_status === 'PENDING';
  return {
    ok: true, replayed: true, orderNo: row.order_no, status: row.status, approvalStatus: row.approval_status,
    fulfilmentStatus: row.fulfilment_status, trackToken: row.track_token, isTest: int(row.is_test, 0) === 1,
    message: pending ? 'Your request is submitted and waiting for admin approval.' : 'Your order is submitted and will be prepared for dispatch.',
  };
}

async function findReplay(db, portalId, idemKey) {
  if (!idemKey) return null;
  return db.prepare(`SELECT c.order_no, c.track_token, o.status, o.approval_status, o.fulfilment_status, o.is_test
    FROM redemption_claims c JOIN orders o ON o.order_no = c.order_no
    WHERE c.portal_id = ?1 AND c.idem_key = ?2`).bind(portalId, idemKey).first();
}

// Why did the claim / guard statements refuse? Priority: link used, e-mail used, cap reached, channel not live.
async function diagnoseRefusal(db, { portal, invite, emailNorm, resolvedStatus }) {
  if (invite) {
    const inv = await db.prepare('SELECT is_redeemed FROM redemption_invites WHERE id = ?1').bind(invite.id).first();
    if (!inv || Number(inv.is_redeemed) === 1) return err('This link has already been redeemed', 409, { code: 'ALREADY_REDEEMED' });
  }
  if (emailNorm) {
    const c = await db.prepare(`SELECT 1 AS n FROM redemption_claims WHERE portal_id = ?1 AND email_norm = ?2
      AND counts = 1 AND invite_id IS NULL`).bind(portal.id, emailNorm).first();
    if (c) return err('There is already an open request for this email address.', 409, { code: 'EMAIL_USED' });
  }
  const cur = await db.prepare('SELECT status, max_total_orders FROM redemption_portals WHERE id = ?1').bind(portal.id).first();
  if (!cur || normStatus(cur.status) !== resolvedStatus) return err('This portal is no longer available', 410, { code: 'NOT_AVAILABLE' });
  if (cur.max_total_orders != null) {
    const n = await db.prepare('SELECT COUNT(*) AS n FROM redemption_claims WHERE portal_id = ?1 AND counts = 1').bind(portal.id).first();
    if (int(n?.n, 0) >= int(cur.max_total_orders, 0)) return err('This portal has reached its order limit.', 409, { code: 'CAP_REACHED' });
  }
  return err('Could not submit your order. Please try again.', 409, { code: 'CONFLICT' });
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
 * params: { token | open, contact, shipping, items, idemKey, captchaToken, ip, ipHash, fetchImpl, waitUntil, baseUrl }
 */
export async function submitRedemption(db, env, params) {
  const {
    token, open, contact, shipping, items, idemKey, captchaToken, ip, ipHash, fetchImpl, waitUntil, baseUrl,
  } = params || {};
  await ensureRedemptionSchema(db);
  const { portal, invite, status: portalStatus } = await loadPublicPortal(db, { token, open });
  const isPersonal = portal.type === 'PERSONAL_LINK' && !!invite;
  const isTest = portalStatus === 'TEST';
  const idem = idemKey && IDEM_KEY_RE.test(String(idemKey)) ? String(idemKey) : null;
  if (idemKey && !idem) throw err('Invalid request key', 400);

  // Overdue approvals release their stock first, so a freed unit can be ordered right away.
  if (approvalRequired(portal)) await expirePending(db, env, { portalId: portal.id, limit: 25, baseUrl, fetchImpl, waitUntil });

  // A retry of the same submission (double click, lost response) returns the first result.
  const replay = await findReplay(db, portal.id, idem);
  if (replay) return replayResult(replay);

  if (invite && Number(invite.is_redeemed) === 1) throw err('This link has already been redeemed', 409, { code: 'ALREADY_REDEEMED' });

  // Captcha for open portals that require it; then the per-portal throttle.
  if (portal.type === 'OPEN_PORTAL') {
    if (int(portal.captcha_required, 0) === 1) {
      const v = await verifyTurnstile(env, captchaToken, ip, fetchImpl || fetch);
      if (!v.ok) {
        if (v.reason === 'unavailable') throw err('Verification is temporarily unavailable. Please try again later.', 503, { code: 'CAPTCHA_UNAVAILABLE' });
        if (v.reason === 'missing') throw err('Please complete the verification.', 400, { code: 'CAPTCHA_REQUIRED' });
        throw err('Verification failed. Please try again.', 400, { code: 'CAPTCHA_FAILED' });
      }
    }
    let hit;
    try { hit = await throttleHit(db, `portal:${portal.id}`, THROTTLE_LIMITS.portalHour); } catch {
      throw err('Service temporarily unavailable', 503, { code: 'THROTTLE_UNAVAILABLE' }); // fail closed
    }
    if (hit.limited) throw err('This portal is busy. Please try again later.', 429, { code: 'RATE_LIMITED', retryAfter: hit.retryAfter });
  }

  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
  const name = text(contact?.name, 120);
  const email = normEmail(text(contact?.email, 254));
  if (!name || !EMAIL_RE.test(email)) throw err('A valid name and email are required', 400);
  const ship = {
    name: text(shipping?.name, 120) || name,
    email: text(shipping?.email, 254) || email,
    phone: text(shipping?.phone, 40),
    countryCode: text(shipping?.countryCode, 2).toUpperCase(),
    state: text(shipping?.state, 80),
    city: text(shipping?.city, 120),
    postalCode: text(shipping?.postalCode, 40),
    address1: text(shipping?.address1, 200),
    address2: text(shipping?.address2, 200),
  };
  if (!allowedCountries(portal).some((c) => c.code === ship.countryCode)) {
    throw err('Choose a valid delivery country', 400);
  }
  if (!ship.city || !ship.address1 || !ship.phone) throw err('Phone, city and street address are required', 400);

  const allowed = await portalItems(db, portal.id);
  const allowedById = new Map(allowed.map((r) => [String(r.id), r]));
  const lines = Array.isArray(items) ? items : [];
  if (!lines.length) throw err('Choose at least one product', 400);
  if (lines.length > 50) throw err('Too many items', 400);

  // SPU-level limit: sum all variants of the same product (spec §2.3).
  const byProduct = new Map();
  const parsedLines = [];
  for (const [i, l] of lines.entries()) {
    const productId = String(l?.productId || '').trim().slice(0, 80);
    const src = allowedById.get(productId);
    if (!src) throw err(`Line ${i + 1}: product is not available in this portal`, 403);
    const qty = Math.max(1, int(l?.qty, 0));
    if (!Number.isFinite(qty) || qty > 10000) throw err(`Line ${i + 1}: invalid quantity`, 400);
    const colors = arrayOf(parseJson(src.colors_json, []));
    const sizes = arrayOf(parseJson(src.sizes_json, [])).filter((s) => typeof s === 'string');
    const colorId = text(l?.colorId, 24);
    const color = colors.find((c) => String(c?.id || '') === colorId);
    if (colors.length && !color) throw err(`Line ${i + 1}: choose a colour`, 400);
    const size = text(l?.size, 20) || (sizes[0] || 'OS');
    if (sizes.length && !sizes.includes(size)) throw err(`Line ${i + 1}: invalid size`, 400);
    parsedLines.push({
      n: i + 1, productId, colorIndex: color ? colors.indexOf(color) : null,
      colorName: color?.name || '', colorHex: color?.hex || '', size, quantity: qty, src,
    });
    byProduct.set(productId, int(byProduct.get(productId), 0) + qty);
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
  if (stock.shortages.length) {
    throw err('Some items are out of stock. Please reduce the quantity or choose something else.', 409,
      { code: 'INSUFFICIENT_STOCK', shortages: shortageBody(stock.shortages) });
  }
  // A line with no stock record cannot be reserved, so it cannot be ordered (also in TEST).
  const untracked = parsedLines.filter((_, i) => !stock.lineSkus[i]);
  if (untracked.length) {
    throw err('Some items are not available right now.', 409, {
      code: 'UNAVAILABLE',
      shortages: untracked.map((l) => ({ name: l.src.name || '', colorName: l.colorName || '', size: l.size || '' })),
    });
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
  const counts = isTest ? 0 : 1;
  const cap = portal.max_total_orders == null ? null : int(portal.max_total_orders, 0);
  const expires = needsApproval ? new Date(Date.now() + pendingDays(env) * 86400000).toISOString() : null;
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
        // 1. The channel must still be live in the state we resolved it in (and the link unused).
        guardStmt(db, `EXISTS (SELECT 1 FROM redemption_portals WHERE id = ?1 AND status = ?2)
          AND (?3 IS NULL OR EXISTS (SELECT 1 FROM redemption_invites WHERE id = ?3 AND is_redeemed = 0))`,
        [portal.id, portal.status, invite?.id || null]),
        // 2. The claim: partial unique indexes make the second concurrent submit fail here, the total
        //    cap is part of the INSERT, and a refused INSERT (0 rows) is caught by the guard below.
        rdxBind(db, `INSERT INTO redemption_claims
          (order_no, portal_id, client_id, invite_id, email_norm, idem_key, counts, track_token, ip_hash, submitted_at)
          SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
          WHERE (?11 IS NULL OR ?7 = 0
            OR (SELECT COUNT(*) FROM redemption_claims c WHERE c.portal_id = ?2 AND c.counts = 1) < ?11)`,
        [orderNo, portal.id, clientId, invite?.id || null, emailNorm, idem, counts, trackToken, ipHash || null, createdAt, cap]),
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
          ship.postalCode, ship.address1, ship.address2, isTest ? 1 : 0, expires,
          ...(orderClient != null ? [orderClient] : [])
        ),
      ];
      // TEST orders never touch stock; real orders reserve it in the same batch.
      if (!isTest && needs.size) batch.push(...invReserveStatements(db, { orderNo, now: createdAt, actor, needs }));
      if (invite) {
        batch.push(rdxBind(db, `UPDATE redemption_invites SET is_redeemed = 1, redeemed_at = ?2, order_id = ?3
          WHERE id = ?1 AND is_redeemed = 0`, [invite.id, createdAt, orderNo]));
      }
      batch.push(auditStatement(db, {
        at: createdAt, actorKind: 'recipient', actorId: invite ? invite.id : null, clientId, entity: 'redemption_order',
        entityId: orderNo, action: 'order.submit', ipHash,
        after: { channel, approval: approvalStatus, test: isTest, lines: parsedLines.length, units: itemCount },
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
      if ((kind === 'order_no_taken' || claimKind === 'order_no') && attempt < INV_ORDER_NO_ATTEMPTS) continue;
      if (kind === 'insufficient') {
        throw err('Stock just changed. Please review your selection and try again.', 409, { code: 'INSUFFICIENT_STOCK' });
      }
      if (claimKind === 'claim') {
        const again = await findReplay(db, portal.id, idem);
        if (again) return replayResult(again);
        throw await diagnoseRefusal(db, { portal, invite, emailNorm: isPersonal ? null : emailNorm, resolvedStatus: portalStatus });
      }
      if (e?.status) throw e;
      console.error('redemption submit:', String(e?.message || e).slice(0, 160));
      throw err('Could not submit your order', 500);
    }
  }

  await runAfterResponse(waitUntil, notifyOrder(db, env, orderNo, 'redeem.receipt', {
    baseUrl, extra: { approval: needsApproval }, fetchImpl,
  }));

  return {
    ok: true, orderNo, status: orderStatus, approvalStatus, fulfilmentStatus, trackToken, isTest,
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
    portalId: r.portal_id, portalName: r.portal_name || r.portal_title || '',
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

export async function listPendingApprovals(db, customerId, ctx = {}) {
  await ensureRedemptionSchema(db);
  // Lazy expiry (Pages Functions have no scheduler): opening the queue releases overdue approvals first.
  await expirePending(db, ctx.env || {}, { customerId, limit: 25, ...ctx });
  // Client tier: ctx.clientId scopes the queue to the company (every member sees the whole queue).
  const byClient = ctx.clientId != null;
  const where = byClient ? 'AND p.client_id = ?1' : (customerId ? 'AND p.customer_id = ?1' : '');
  const binds = byClient ? [Number(ctx.clientId)] : (customerId ? [String(customerId)] : []);
  const res = await db.prepare(`${APPROVAL_SELECT}
    WHERE o.approval_status = 'PENDING' ${where}
    ORDER BY o.created_at ASC LIMIT 500`).bind(...binds).all();
  return (res.results || []).map(shapeApprovalRow);
}

// Full M3/M4 order list for the admin Orders screen: pending, approved and rejected.
export async function listRedemptionOrders(db, customerId) {
  await ensureRedemptionSchema(db);
  const where = customerId ? 'AND p.customer_id = ?1' : '';
  const binds = customerId ? [String(customerId)] : [];
  const res = await db.prepare(`${APPROVAL_SELECT}
    WHERE o.source_type IN ('PERSONAL_LINK','OPEN_PORTAL') ${where}
    ORDER BY o.created_at DESC LIMIT 500`).bind(...binds).all();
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
    WHERE order_no = ?1 AND approval_status = 'PENDING'`, [orderNo, reviewedBy, ts, text(note, 500)]);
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
  if (decision === 'APPROVE') {
    // Stock was already reserved on submit: approval must NOT deduct again.
    const clientId = await auditClientIdForCustomer(db, order.portal_customer);
    const results = await db.batch([
      rdxBind(db, `UPDATE orders
        SET approval_status='APPROVED', fulfilment_status='READY_FOR_DISPATCH',
            status='processing', reviewed_by=?2, reviewed_at=?3, review_note=?4, status_updated_at=?3
        WHERE order_no=?1 AND approval_status='PENDING'`, [order.order_no, reviewedBy, ts, text(note, 500)]),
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
    await rejectPendingBatch(db, order, { reviewedBy, actorId, actorKind, note, auditAction: 'order.reject' });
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
        reviewedBy: 'System (expired)', actorId: 'expiry', actorKind: 'system', note: 'Expired without approval',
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
