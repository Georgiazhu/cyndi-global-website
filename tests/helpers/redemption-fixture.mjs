// Shared fixture for the redemption tests: in-memory D1 (node:sqlite, Node >= 22.5) with the tables the
// engine reads, two tracked products, and helpers to bring a channel live without going through Turnstile.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { d1 } from './d1.mjs';
import { ensureDashboardSchema } from '../../functions/_lib/dashboard.js';
import {
  createPortal, ensureRedemptionSchema, importInvites, getInviteTokens, setPortalItems, submitRedemption as submitRedemptionLib,
} from '../../functions/_lib/redemption.js';
import { emailCheckKey, hashCode, hashTicketSecret } from '../../functions/_lib/redemption-verify.js';
import { ensureTenancyColumns, ensureTenancySchema } from '../../functions/_lib/tenancy-schema.js';

export function baseSchemaSql() {
  return `
    CREATE TABLE clients (id INTEGER PRIMARY KEY, code TEXT, name TEXT, status TEXT);
    CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT, display_name TEXT, username TEXT, status TEXT, client_id INTEGER,
      showcase_access INTEGER DEFAULT 0, password_hash TEXT, password_salt TEXT,
      portal_role TEXT NOT NULL DEFAULT 'viewer', must_change_password INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE orders (order_no TEXT PRIMARY KEY, customer_id INTEGER, customer_name TEXT, customer_email TEXT,
      customer_phone TEXT, company TEXT, notes TEXT, items_json TEXT, item_count INTEGER, total REAL,
      status TEXT, created_at TEXT, status_updated_at TEXT);
    CREATE TABLE showcase_categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER DEFAULT 0, updated_at TEXT NOT NULL);
    CREATE TABLE showcase_products (id TEXT PRIMARY KEY, category_id TEXT NOT NULL, sku TEXT, name TEXT,
      image TEXT, colors_json TEXT, sizes_json TEXT, pricing_json TEXT, sort INTEGER DEFAULT 0, updated_at TEXT NOT NULL);
    CREATE TABLE inventory (
      sku TEXT PRIMARY KEY, product_id TEXT NOT NULL, color_id TEXT NOT NULL DEFAULT '', size TEXT NOT NULL DEFAULT '',
      available INTEGER NOT NULL DEFAULT 0 CONSTRAINT inv_available_nonneg CHECK (available >= 0),
      reserved INTEGER NOT NULL DEFAULT 0 CONSTRAINT inv_reserved_nonneg CHECK (reserved >= 0),
      incoming INTEGER NOT NULL DEFAULT 0 CONSTRAINT inv_incoming_nonneg CHECK (incoming >= 0),
      damaged INTEGER NOT NULL DEFAULT 0 CONSTRAINT inv_damaged_nonneg CHECK (damaged >= 0),
      low_stock_threshold INTEGER, created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE (product_id, color_id, size));
    CREATE TABLE order_stock_lines (
      order_no TEXT NOT NULL REFERENCES orders(order_no) ON UPDATE CASCADE ON DELETE CASCADE,
      sku TEXT NOT NULL REFERENCES inventory(sku) ON UPDATE CASCADE ON DELETE CASCADE,
      qty INTEGER NOT NULL CONSTRAINT osl_qty_pos CHECK (qty > 0),
      state TEXT NOT NULL DEFAULT 'reserved' CONSTRAINT osl_state CHECK (state IN ('reserved','shipped','released')),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (order_no, sku));
    CREATE TABLE inventory_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT NOT NULL, type TEXT NOT NULL,
      d_available INTEGER NOT NULL DEFAULT 0, d_reserved INTEGER NOT NULL DEFAULT 0,
      d_incoming INTEGER NOT NULL DEFAULT 0, d_damaged INTEGER NOT NULL DEFAULT 0,
      available_after INTEGER, reserved_after INTEGER, incoming_after INTEGER, damaged_after INTEGER,
      reason TEXT, ref_order_no TEXT, actor TEXT NOT NULL, created_at TEXT NOT NULL);
    INSERT INTO clients VALUES (7,'HRT','HRT','active'), (8,'OTH','Other','active');
    INSERT INTO customers (id,email,display_name,username,status,client_id,showcase_access) VALUES (1,'hrt@example.com','HRT','hrt','active',7,1);
    INSERT INTO customers (id,email,display_name,username,status,client_id,showcase_access) VALUES (2,'other@example.com','Other','other','active',8,1);
    INSERT INTO showcase_categories VALUES ('apparel','Apparel',10,'2026-01-01');
    INSERT INTO showcase_products VALUES
      ('p1','apparel','HD-01','Hoodie','','[{"id":"blk","name":"Black"}]','["S","M"]','[{"quantity":1,"price":38}]',10,'2026-01-01'),
      ('p2','apparel','CP-02','Cap','','[]','["OS"]','[{"quantity":1,"price":14}]',20,'2026-01-01'),
      ('p3','apparel','TB-03','Tote (no stock row)','','[]','["OS"]','[{"quantity":1,"price":9}]',30,'2026-01-01');
    INSERT INTO inventory VALUES
      ('HD-01-BLK-S','p1','blk','S',5,0,0,0,NULL,'admin','2026-01-01','2026-01-01'),
      ('HD-01-BLK-M','p1','blk','M',2,0,0,0,NULL,'admin','2026-01-01','2026-01-01'),
      ('CP-02-OS','p2','','OS',10,0,0,0,NULL,'admin','2026-01-01','2026-01-01');
  `;
}

export async function fixture({ shipments = false } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(baseSchemaSql());
  if (shipments) sqlite.exec(readFileSync(new URL('../../migrations/0012_shipments.sql', import.meta.url), 'utf8'));
  const db = d1(sqlite);
  await ensureDashboardSchema(db);
  await ensureRedemptionSchema(db);
  const customer = { id: 1, email: 'hrt@example.com', displayName: 'HRT' };
  const other = { id: 2, email: 'other@example.com', displayName: 'Other' };
  return { db, sqlite, customer, other };
}

/**
 * P2: put a redemption fixture into the client tier. Both accounts become client_admin members of their own
 * client (customer 1 -> client 7, customer 2 -> client 8), the seed catalogue belongs to client 7, client 8 gets
 * one product of its own (p9), and the customer objects carry clientId (what the endpoints pass to the library).
 */
export async function withTenancy(fx) {
  const { db, sqlite } = fx;
  await ensureTenancySchema(db);
  await ensureTenancyColumns(db);
  sqlite.exec(`
    UPDATE showcase_categories SET client_id = 7;
    UPDATE showcase_products SET client_id = 7;
    INSERT INTO showcase_categories (id, name, sort, updated_at, client_id) VALUES ('other-cat', 'Other', 10, '2026-01-01', 8);
    INSERT INTO showcase_products (id, category_id, sku, name, image, colors_json, sizes_json, pricing_json, sort, updated_at, client_id)
      VALUES ('p9', 'other-cat', 'OT-09', 'Other cap', '', '[]', '["OS"]', '[{"quantity":1,"price":5}]', 10, '2026-01-01', 8);
    INSERT INTO inventory VALUES ('OT-09-OS','p9','','OS',10,0,0,0,NULL,'admin','2026-01-01','2026-01-01');
    INSERT INTO client_users (customer_id, client_id, role, status, invited_by, created_at, updated_at)
      VALUES (1, 7, 'client_admin', 'active', 'test', '2026-01-01', '2026-01-01'), (2, 8, 'client_admin', 'active', 'test', '2026-01-01', '2026-01-01');
  `);
  return { ...fx, customer: { ...fx.customer, clientId: 7 }, other: { ...fx.other, clientId: 8 } };
}
export function addr(over = {}) {
  return {
    name: 'Jane Doe', email: 'jane@example.com', phone: '+1 212 555 0100',
    countryCode: 'US', state: 'NY', city: 'New York', postalCode: '10001',
    address1: '1 Broadway', address2: '', ...over,
  };
}

let seq = 0;
/** A 22-char idempotency key (matches IDEM_KEY_RE). */
export const idem = () => `idem-${String(++seq).padStart(6, '0')}-abcdefghij`;

/** Put a channel live by SQL (what the Turnstile/stock checks of updatePortal would do). */
export async function activate(db, portalId, { status = 'ACTIVE', captcha = false } = {}) {
  await db.prepare('UPDATE redemption_portals SET status = ?2, captcha_required = ?3 WHERE id = ?1')
    .bind(portalId, status, captcha ? 1 : 0).run();
}

/**
 * Create a live channel with items. Returns { portalId, openToken, invites? } (invites for M3).
 * opts: { type, items, maxTotalOrders, requiresApproval, countries, status, captcha, invites }
 */
export async function makeChannel(db, customer, opts = {}) {
  const type = opts.type || 'OPEN_PORTAL';
  const created = await createPortal(db, customer, {
    type, name: opts.name || type, customTitle: 'Gift',
    maxTotalOrders: opts.maxTotalOrders, requiresApproval: opts.requiresApproval, countries: opts.countries,
  }, 'admin');
  await setPortalItems(db, customer, created.portalId, opts.items || [{ productId: 'p1', maxQty: null }, { productId: 'p2', maxQty: null }]);
  let invites = [];
  if (type === 'PERSONAL_LINK') {
    await importInvites(db, customer, created.portalId, opts.invites || [
      { name: 'Jane', email: 'jane@example.com' }, { name: 'John', email: 'john@example.com' },
    ], 'admin');
    invites = await getInviteTokens(db, customer, created.portalId);
  }
  await activate(db, created.portalId, { status: opts.status || 'ACTIVE', captcha: opts.captcha });
  return { portalId: created.portalId, openToken: created.openToken, invites };
}

export const stockOf = (db, sku) => db.prepare('SELECT available, reserved FROM inventory WHERE sku = ?1').bind(sku).first();
export const count = async (db, table, where = '1=1', ...binds) =>
  Number((await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).bind(...binds).first()).n);

let ticketSeq = 0;
/**
 * A verified ticket for one address of one Public link, written the way verifyCode would leave it (no mail, no captcha).
 * `env` must be the one the submit uses (the keyed hash depends on AUDIT_IP_SECRET). opts: { expiresInMs, consume }.
 */
export async function issueTicket(db, env, open, email, opts = {}) {
  const portal = await db.prepare('SELECT id FROM redemption_portals WHERE open_token = ?1').bind(open).first();
  if (!portal) throw new Error('no such open link in the fixture');
  const id = `EC-${String(++ticketSeq).padStart(24, '0')}`;
  const secret = `${String(ticketSeq).padStart(48, 'a')}`.slice(-48).replace(/[^a-f0-9]/g, 'a');
  const salt = 'ab'.repeat(8);
  const now = Date.now();
  await db.prepare(`INSERT INTO redemption_email_checks
    (id, portal_id, email_key, code_hash, salt, expires_at, tries, resend_at, ticket_hash, ticket_expires_at, consumed_at, created_at)
    VALUES (?1,?2,?3,?4,?5,?6,1,NULL,?7,?8,?9,?10)`).bind(
    id, portal.id, await emailCheckKey(env, portal.id, email), await hashCode(salt, '000000'), salt,
    new Date(now + 900000).toISOString(), await hashTicketSecret(secret), new Date(now + (opts.expiresInMs ?? 3600000)).toISOString(),
    opts.consume ? new Date(now).toISOString() : null, new Date(now - 1000).toISOString()).run();
  return `${id}.${secret}`;
}
/**
 * submitRedemption for the tests: a Public-link submit with no `ticket` key gets a fresh verified ticket for the typed address;
 * pass `ticket: null` (or a string) to test the refusal. Personal-link calls are untouched.
 */
export async function submitRedemption(db, env, params) {
  if (params?.open && params.ticket === undefined) {
    const ticket = await issueTicket(db, env, params.open, String(params?.contact?.email || '').trim().toLowerCase());
    return submitRedemptionLib(db, env, { ...params, ticket });
  }
  return submitRedemptionLib(db, env, params);
}
