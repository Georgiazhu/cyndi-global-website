// Fixture for the client-tier tests (tests/user-permission.test.mjs): a database shaped like production
// after S1, the 0020 migration helpers, accounts for every role, and handler / cookie helpers.
// Needs Node >= 22.5 (node:sqlite). Contains no real address, password or token: every value is made up.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { d1 } from './d1.mjs';
import { MIGRATIONS as M0019, applyOneByOne, applyWhole } from './apply-migration.mjs';
import { baseSchemaSql } from './redemption-fixture.mjs';
import { createCustomerSession } from '../../functions/_lib/customer-auth.js';
import { createSession } from '../../functions/_lib/auth.js';
import { TEN_META_CLIENT_DDL, TEN_RUNTIME_TABLES_DDL } from '../../functions/_lib/tenancy-schema.js';
export const MIGRATIONS_0020 = {
  A: '0020_tenancy.sql',
  B: '0020_tenancy_columns.sql',
  C: '0020_tenancy_finish.sql',
  D: '0020b_tenancy_after_deploy.sql',
};
export const BASE = 'https://app.example.com';
export const SECRET = 'unit-test-customer-secret';
export const ADMIN_SECRET = 'unit-test-admin-secret';
const file = (name) => readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8');
/**
 * Database as it is in production before 0020: base tables, 0017, 0018, and 0019 A, B, C (and D when asked).
 * `runtime` = the tables and columns that today exist only because run-time code created them
 * (client_projects, client_project_activity, client_showcase_pools, orders.project_no, showcase_products.spec/moq/lead_time).
 */
export function prodBefore0020({ with0019D = true, runtime = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(baseSchemaSql());
  sqlite.exec(file('0017_redemption_portals.sql'));
  sqlite.exec(file('0018_order_channels.sql'));
  sqlite.exec(`CREATE TABLE showcase_users (username TEXT PRIMARY KEY, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL,
    display_name TEXT, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  if (runtime) {
    // showcase_meta_client is new in 0020 A: production does not have it before the migration.
    for (const sql of TEN_RUNTIME_TABLES_DDL) if (sql !== TEN_META_CLIENT_DDL) sqlite.exec(sql);
    for (const sql of ['ALTER TABLE orders ADD COLUMN project_no TEXT', 'ALTER TABLE showcase_products ADD COLUMN spec TEXT',
      'ALTER TABLE showcase_products ADD COLUMN moq INTEGER', 'ALTER TABLE showcase_products ADD COLUMN lead_time INTEGER']) sqlite.exec(sql);
  }
  applyWhole(sqlite, M0019.A);
  applyOneByOne(sqlite, M0019.B);
  applyWhole(sqlite, M0019.C);
  if (with0019D) applyWhole(sqlite, M0019.D);
  return sqlite;
}
export function applyAll0020(sqlite, { withD = true } = {}) {
  applyWhole(sqlite, MIGRATIONS_0020.A);
  const b = applyOneByOne(sqlite, MIGRATIONS_0020.B);
  applyWhole(sqlite, MIGRATIONS_0020.C);
  if (withD) applyWhole(sqlite, MIGRATIONS_0020.D);
  return b;
}
const T = '2026-01-01T00:00:00.000Z';
/**
 * Accounts (customers.id): 1 HRT bound (backfills to viewer), 2 other client bound,
 * 3 shared storefront (.invalid), 4 public sign-up (no client), 5 disabled bound account.
 * Memberships are NOT created here; tests insert the ones they need.
 */
export function addAccounts(sqlite) {
  const ins = sqlite.prepare(`INSERT INTO customers (id, email, display_name, username, status, client_id, showcase_access, password_hash, password_salt)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '${'0'.repeat(64)}', 'y')`);
  ins.run(3, 'storefront@clients.example.invalid', 'Storefront', 'STORE', 'active', 7, 1);
  ins.run(4, 'signup@example.com', 'Sign Up', null, 'active', null, 0);
  ins.run(5, 'gone@example.com', 'Gone', null, 'disabled', 7, 0);
  for (const [id, who, client] of [[6, 'admin-a', 7], [7, 'designer-a', 7], [8, 'viewer-a', 7], [9, 'buyer-a', 7], [10, 'admin-b', 8], [11, 'viewer-b', 8]]) {
    ins.run(id, `${who}@example.com`, who, who, 'active', client, 0);
  }
}
export const MEMBERS = {
  admin: [6, 7, 'client_admin'],
  designer: [7, 7, 'client_designer'],
  viewer: [8, 7, 'client_viewer'],
  buyer: [9, 7, 'client_buyer'],
  shared: [3, 7, 'client_shared'],
  adminB: [10, 8, 'client_admin'],
  viewerB: [11, 8, 'client_viewer'],
};
export function addMemberships(sqlite, names = Object.keys(MEMBERS)) {
  const ins = sqlite.prepare(`INSERT INTO client_users (customer_id, client_id, role, status, expires_at, invited_by, created_at, updated_at)
    VALUES (?1, ?2, ?3, 'active', ?4, 'test', ?5, ?5)`);
  for (const name of names) {
    const [id, client, role] = MEMBERS[name];
    ins.run(id, client, role, role === 'client_shared' ? new Date(Date.now() + 86400000).toISOString() : null, T);
  }
}
/** A world with migration 0020 A, B and every account and membership. Handlers run against env. */
export async function world({ migrate = true, members = true, extraEnv = {} } = {}) {
  const sqlite = prodBefore0020();
  if (migrate) {
    applyWhole(sqlite, MIGRATIONS_0020.A);
    applyOneByOne(sqlite, MIGRATIONS_0020.B);
  }
  addAccounts(sqlite);
  if (members) addMemberships(sqlite);
  const db = d1(sqlite);
  const env = { DB: db, CUSTOMER_SESSION_SECRET: SECRET, LOGISTICS_SESSION_SECRET: ADMIN_SECRET, ...extraEnv };
  return { sqlite, db, env };
}
export const customerCookie = async (env, customerId) => `customer_session=${await createCustomerSession(env, customerId)}`;
export const adminCookie = async (username = 'root-admin') => `logistics_admin=${await createSession(ADMIN_SECRET, username)}`;
export const req = (path, { method = 'GET', cookie, headers = {}, body } = {}) => new Request(`${BASE}${path}`, {
  method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});
export const count = (sqlite, table, where = '1=1') => sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get().n;
export const b64urlDecode = (s) => JSON.parse(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
// ---------------------------------------------------------------------------------------------
// P2 fixture: the world above plus a production-shaped catalogue, projects, orders and channels for two clients.
//   client 7 (HRT):   accounts 6 admin-a, 7 designer-a, 8 viewer-a, 9 buyer-a, 3 shared storefront
//   client 8 (other): accounts 10 admin-b, 11 viewer-b
//   public sign-up: 4 (no membership row)
// ---------------------------------------------------------------------------------------------
import { capsForRole } from '../../functions/_lib/capabilities.js';
import { createPortal, ensureRedemptionSchema, setPortalItems } from '../../functions/_lib/redemption.js';
import { ensureDashboardSchema } from '../../functions/_lib/dashboard.js';
import { ensureSelectionSchema } from '../../functions/_lib/selection-schema.js';
const PRODUCTS_DDL = `CREATE TABLE showcase_products (id TEXT PRIMARY KEY, category_id TEXT NOT NULL, sku TEXT, name TEXT NOT NULL,
  description TEXT, features_json TEXT, materials TEXT, image TEXT, gallery_json TEXT, colors_json TEXT, sizes_json TEXT, pricing_json TEXT,
  price_includes TEXT, price_notes_json TEXT, charges_json TEXT, currency TEXT NOT NULL DEFAULT '$', spec TEXT, moq INTEGER, lead_time INTEGER,
  size_chart TEXT, hidden INTEGER NOT NULL DEFAULT 0, compact INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, client_id INTEGER)`;
const CATEGORIES_DDL = `CREATE TABLE showcase_categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL, client_id INTEGER)`;
export const ITEM = (extra = {}) => ({
  productId: 'pa1', sku: 'HD-01', name: 'Hoodie', colorIndex: 0, colorName: 'Black', size: 'S', quantity: 10,
  unitPrice: 38, lineTotal: 380, currency: '$', moq: 1, leadTime: 10, stockSku: 'HD-01-BLK-S', ...extra,
});
export async function p2World(opts = {}) {
  const w = await world(opts);
  const { sqlite, db } = w;
  sqlite.exec(`DROP TABLE showcase_products; DROP TABLE showcase_categories; ${CATEGORIES_DDL}; ${PRODUCTS_DDL};
    CREATE TABLE IF NOT EXISTS portal_projects (customer_id INTEGER PRIMARY KEY, title TEXT NOT NULL DEFAULT 'My SWAG Program',
      showcase_pct INTEGER NOT NULL DEFAULT 0, mockup_pct INTEGER NOT NULL DEFAULT 0, order_pct INTEGER NOT NULL DEFAULT 0,
      showcase_note TEXT, mockup_note TEXT, order_note TEXT, status TEXT NOT NULL DEFAULT 'active', updated_at TEXT NOT NULL, updated_by TEXT);
    CREATE TABLE IF NOT EXISTS showcase_meta (id INTEGER PRIMARY KEY CHECK (id = 1), data_json TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS showcase_media (id TEXT PRIMARY KEY, category_id TEXT, file_name TEXT, content_type TEXT, image_data TEXT NOT NULL, created_at TEXT NOT NULL);
    INSERT INTO showcase_categories VALUES ('cat-a', 'Apparel A', 10, '${T}', 7), ('cat-b', 'Apparel B', 10, '${T}', 8);`);
  const ins = sqlite.prepare(`INSERT INTO showcase_products
    (id, category_id, sku, name, description, features_json, image, gallery_json, colors_json, sizes_json, pricing_json, price_includes, price_notes_json,
     currency, moq, lead_time, sort, updated_at, client_id) VALUES (?1,?2,?3,?4,'d','[]',?5,'[]',?6,?7,?8,?9,?10,'$',1,10,?11,'${T}',?12)`);
  const colors = '[{"id":"blk","name":"Black","hex":"#000"}]';
  ins.run('pa1', 'cat-a', 'HD-01', 'Hoodie', '/img/h.jpg', colors, '["S","M"]', '[{"quantity":1,"price":38},{"quantity":100,"price":30}]', 'logo print', '["pre tax"]', 10, 7);
  ins.run('pa2', 'cat-a', 'CP-02', 'Cap', '/api/showcase/media?id=11111111-1111-4111-8111-111111111111', '[]', '["OS"]', '[{"quantity":1,"price":14}]', null, '[]', 20, 7);
  ins.run('pb1', 'cat-b', 'OT-01', 'Other tote', '', '[]', '["OS"]', '[{"quantity":1,"price":9}]', null, '[]', 10, 8);
  sqlite.exec(`DELETE FROM inventory; INSERT INTO inventory VALUES
      ('HD-01-BLK-S','pa1','blk','S',50,0,0,0,NULL,'admin','${T}','${T}'),
      ('HD-01-BLK-M','pa1','blk','M',20,0,0,0,NULL,'admin','${T}','${T}'),
      ('CP-02-OS','pa2','','OS',10,0,0,0,NULL,'admin','${T}','${T}'),
      ('OT-01-OS','pb1','','OS',5,0,0,0,NULL,'admin','${T}','${T}');
    INSERT INTO showcase_meta VALUES (1, '${JSON.stringify({ title: 'SHOWCASE', subtitle: 'Sub', projectName: 'Proj', date: '1/1/26',
      recipients: [{ name: 'Rita Example', company: 'Example Co', email: 'rita@example.com' }], disclaimer: 'All prices herein are pre-tax',
      jobs: [{ label: 'Job', value: 'J1' }] })}', '${T}');
    ${TEN_META_CLIENT_DDL};
    INSERT INTO showcase_meta_client VALUES (7, '${JSON.stringify({ title: 'SHOWCASE', subtitle: 'Sub', projectName: 'Proj', date: '1/1/26',
      recipients: [{ name: 'Rita Example', company: 'Example Co', email: 'rita@example.com' }], disclaimer: 'All prices herein are pre-tax',
      jobs: [{ label: 'Job', value: 'J1' }] })}', '${T}');
    INSERT INTO showcase_meta_client VALUES (8, '${JSON.stringify({ title: 'OTHERSHOW', subtitle: 'OtherSub', projectName: 'OtherProj', date: '2/2/26',
      recipients: [{ name: 'Otto Other', company: 'Other Co', email: 'otto@example.com' }], disclaimer: 'Other client prices' })}', '${T}');
    INSERT INTO showcase_media VALUES ('11111111-1111-4111-8111-111111111111', 'misc', 'a.png', 'image/png', 'iVBORw0KGgo=', '${T}'),
      ('22222222-2222-4222-8222-222222222222', 'cat-b', 'b.png', 'image/png', 'iVBORw0KGgo=', '${T}'),
      ('33333333-3333-4333-8333-333333333333', 'cat-a', 'c.png', 'image/png', 'iVBORw0KGgo=', '${T}');`);
  // Projects, orders (the dashboard and the order endpoints read these).
  await ensureDashboardSchema(db);
  // The S3a tables and columns (migration 0021) exist before the first read, as in production after the migration; a read never changes the schema.
  await ensureSelectionSchema(db);
  const proj = sqlite.prepare(`INSERT INTO client_projects (project_no, user_id, title, created_by, created_at, stage, status, shortlist_json, mockups_json, updated_at, client_id)
    VALUES (?1,?2,?3,'x','${T}',?4,'active',?5,?6,'${T}',?7)`);
  proj.run('PRJ-26-001', '6', 'HRT project', 1, JSON.stringify([['Hoodie', 'HD-01', 38, '']]), JSON.stringify([{ label: 'Mock 1', image: '/api/media?key=warehouse%2Fa.png' }]), 7);
  proj.run('PRJ-26-002', '10', 'Other project', 1, JSON.stringify([['Other tote', 'OT-01', 9, '']]), '[]', 8);
  proj.run('PRJ-26-003', '7', 'Designer made', 3, '[]', '[]', 7);
  const ord = sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, client_id, project_no)
    VALUES (?1,?2,'N','n@example.com',?3,10,380,'pending',?4,?4,?5,?6)`);
  ord.run('SHOWCASE-20260101-001', 6, JSON.stringify([ITEM()]), '2026-01-01T00:00:00.000Z', 7, null);
  ord.run('SHOWCASE-20260101-002', 9, JSON.stringify([ITEM()]), '2026-01-02T00:00:00.000Z', 7, null);
  ord.run('SHOWCASE-20260101-003', 10, JSON.stringify([ITEM({ productId: 'pb1', sku: 'OT-01', name: 'Other tote', stockSku: 'OT-01-OS', size: 'OS', colorIndex: null, colorName: null })]), '2026-01-03T00:00:00.000Z', 8, null);
  ord.run('SW-20260101-ABCDEF', 6, JSON.stringify([{ id: 'x', name: 'Shop item', price: 5, quantity: 1 }]), '2026-01-04T00:00:00.000Z', null, null);
  ord.run('ORD-26-001-01', 6, JSON.stringify([{ name: 'Hoodie', sku: 'HD-01', size: 'S', quantity: 10, color: 'Black', unitPrice: 38, lineTotal: 380 }]), '2026-01-05T00:00:00.000Z', 7, 'PRJ-26-001');
  // Channels: one per client, created through the library with the client-tier caller shape.
  await ensureRedemptionSchema(db);
  const a = await createPortal(db, { id: 6, email: 'admin-a@example.com', clientId: 7 }, { type: 'OPEN_PORTAL', name: 'HRT open' }, 'admin-a');
  const b = await createPortal(db, { id: 10, email: 'admin-b@example.com', clientId: 8 }, { type: 'OPEN_PORTAL', name: 'Other open' }, 'admin-b');
  await setPortalItems(db, { id: 6, clientId: 7 }, a.portalId, [{ productId: 'pa2', maxQty: null }]);
  const cookies = {};
  for (const [name, [id]] of Object.entries(MEMBERS)) cookies[name] = await customerCookie(w.env, id);
  cookies.signup = await customerCookie(w.env, 4);
  cookies.gone = await customerCookie(w.env, 5);
  return { ...w, cookies, portalA: a.portalId, portalB: b.portalId };
}
export const rolesWith = (cap) => Object.keys(MEMBERS).filter((n) => capsForRole(MEMBERS[n][2]).has(cap));
// ---------------------------------------------------------------------------------------------
// P3 fixture: the world above (client 7 = HRT with admin-a, designer-a, viewer-a, buyer-a and the shared storefront;
// client 8 = OTH with admin-b and viewer-b) plus the customers.created_at column that the lean fixture table lacks and
// a mailbox: the mail provider is replaced by a stub, so a test can read the e-mailed link (the only place a token lives).
// ---------------------------------------------------------------------------------------------
export async function p3World({ withD = false, extraEnv = {}, ...opts } = {}) {
  const w = await world({ extraEnv: {
    CUSTOMER_PBKDF2_ITERATIONS: '10000', REDEEM_PUBLIC_BASE_URL: BASE, RESEND_API_KEY: 'test-key-not-real', EMAIL_FROM: 'Test <no-reply@example.com>',
    AUDIT_IP_SECRET: 'unit-test-ip-secret', ...extraEnv,
  }, ...opts });
  w.sqlite.exec('ALTER TABLE customers ADD COLUMN created_at TEXT; ALTER TABLE clients ADD COLUMN created_at TEXT; ALTER TABLE clients ADD COLUMN updated_at TEXT');
  if (withD) applyWhole(w.sqlite, MIGRATIONS_0020.D);
  const cookies = {};
  for (const [name, [id]] of Object.entries(MEMBERS)) cookies[name] = await customerCookie(w.env, id);
  cookies.signup = await customerCookie(w.env, 4);
  cookies.admin_cyndi = await adminCookie('ops-a');
  return { ...w, cookies };
}
/** Replaces fetch with a recorder for the duration of a test: every mail the code sends ends up in `mails`. */
export function mailbox() {
  const real = globalThis.fetch;
  const mails = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('api.resend.com')) return real(url, init);
    mails.push(JSON.parse(init.body));
    return new Response('{"id":"x"}', { status: 200 });
  };
  const linkOf = (mail) => (mail.text.match(/https?:\/\/\S+accept-invite\/\?t=([a-f0-9]{64})/) || [])[1] || null;
  return { mails, restore: () => { globalThis.fetch = real; }, linkOf, last: () => mails[mails.length - 1] };
}
