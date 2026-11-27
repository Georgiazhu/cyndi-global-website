// Tests for the S0a hot-fixes (workflow-redesign §16 row S0a), one block per fix.
// Run: node --test tests/s0a-hotfixes.test.mjs   (needs Node >= 22.5 for node:sqlite)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1 } from './helpers/d1.mjs';
import {
  ensureRedemptionSchema, createPortal, setPortalItems, getPublicRedemption, submitRedemption,
  CREATABLE_PORTAL_TYPES,
} from '../functions/_lib/redemption.js';
import {
  ensureDashboardSchema, mutateDashboard, adminUpdateOrderPricing, adminDeleteProject,
} from '../functions/_lib/dashboard.js';
import { createCustomerSession } from '../functions/_lib/customer-auth.js';
import { capsForRole } from '../functions/_lib/capabilities.js';
import { ensureTenancyColumns, ensureTenancySchema } from '../functions/_lib/tenancy-schema.js';
import { sniffImageType } from '../functions/_lib/upload-sniff.js';
import { onRequestGet as redeemGet, onRequestPost as redeemPost } from '../functions/api/public/redeem.js';
import { onRequestPost as uploadPost } from '../functions/api/portal/mockup-upload.js';

async function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE clients (id INTEGER PRIMARY KEY, code TEXT, name TEXT, status TEXT);
    CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT, display_name TEXT, username TEXT, status TEXT,
      client_id INTEGER, showcase_access INTEGER DEFAULT 0, portal_role TEXT NOT NULL DEFAULT 'viewer',
      must_change_password INTEGER NOT NULL DEFAULT 0, password_hash TEXT, password_salt TEXT);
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
    -- project-activity.js caches its "table ready" promise per process, so each in-memory DB creates it here.
    CREATE TABLE client_project_activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_no TEXT NOT NULL, actor TEXT NOT NULL,
      actor_role TEXT NOT NULL DEFAULT 'admin', action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
    INSERT INTO customers (id,email,display_name,username,status) VALUES
      (1,'hrt@example.com','HRT','hrt','active'), (2,'other@example.com','Other','other','active');
    INSERT INTO showcase_categories VALUES ('apparel','Apparel',10,'2026-01-01');
    INSERT INTO showcase_products VALUES
      ('p1','apparel','HD-01','Hoodie','','[{"id":"blk","name":"Black"}]','["S","M"]','[{"quantity":1,"price":38}]',10,'2026-01-01'),
      ('p2','apparel','CP-02','Cap','','[]','["OS"]','[{"quantity":1,"price":14}]',20,'2026-01-01');
    INSERT INTO inventory VALUES
      ('HD-01-BLK-S','p1','blk','S',50,0,0,0,NULL,'admin','2026-01-01','2026-01-01'),
      ('HD-01-BLK-M','p1','blk','M',20,0,0,0,NULL,'admin','2026-01-01','2026-01-01');
  `);
  const db = d1(sqlite);
  await ensureDashboardSchema(db);
  await ensureRedemptionSchema(db);
  const customer = { id: 1, email: 'hrt@example.com', displayName: 'HRT' };
  return { db, sqlite, customer };
}

const addr = () => ({
  name: 'Jane Doe', email: 'jane@example.com', phone: '+1 212 555 0100',
  countryCode: 'US', state: 'NY', city: 'New York', postalCode: '10001', address1: '1 Broadway', address2: '',
});

function insertOrder(sqlite, orderNo, sourceType, extra = {}) {
  sqlite.prepare(`INSERT INTO orders
    (order_no,customer_id,customer_name,customer_email,items_json,item_count,total,status,created_at,status_updated_at,source_type,project_no)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    orderNo, 1, 'X', 'x@example.com',
    JSON.stringify([{ name: 'Hoodie', sku: 'HD-01', size: 'S', quantity: 2, color: 'Black', unitPrice: 10, lineTotal: 20 }]),
    2, 20, 'processing', '2026-01-01', '2026-01-01', sourceType, extra.projectNo ?? null,
  );
}

// ---------------- Fix 1: Referrer-Policy header name ----------------
test('S0a-1: /api/public/redeem answers with a real Referrer-Policy header', async () => {
  for (const res of [
    await redeemGet({ request: new Request(`http://localhost/api/public/redeem?token=${'0'.repeat(64)}`), env: {} }),
    await redeemPost({ request: new Request('http://localhost/api/public/redeem', { method: 'POST', body: '{}' }), env: {} }),
  ]) {
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
  }
  // The same headers go out on a handled error with a database present.
  const { db } = await fixture();
  const res = await redeemGet({ request: new Request(`http://localhost/api/public/redeem?open=${'0'.repeat(48)}`), env: { DB: db } });
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
});

// ---------------- Fix 2: mockup upload ----------------
test('S0a-2: sniffImageType accepts PNG/JPEG/WebP only, by leading bytes', () => {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];
  const jpg = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10];
  const webp = [...Buffer.from('RIFF'), 1, 2, 3, 4, ...Buffer.from('WEBP')];
  assert.deepEqual(sniffImageType(new Uint8Array(png)), { type: 'image/png', ext: 'png' });
  assert.deepEqual(sniffImageType(new Uint8Array(jpg)), { type: 'image/jpeg', ext: 'jpg' });
  assert.deepEqual(sniffImageType(new Uint8Array(webp)), { type: 'image/webp', ext: 'webp' });
  for (const bad of [
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), Buffer.from('<?xml version="1.0"?><svg/>'),
    Buffer.from('GIF89a....'), Buffer.from('<html><script>alert(1)</script>'), Buffer.from('just text, named .png'),
    Buffer.from('RIFF....WAVE'), Buffer.from([0x89, 0x50, 0x4e]), Buffer.from([0xff, 0xd8]), Buffer.alloc(0),
  ]) {
    assert.equal(sniffImageType(new Uint8Array(bad)), null);
  }
});

async function uploadFixture({ withMedia = true } = {}) {
  const { db, sqlite, customer } = await fixture();
  const env = { DB: db, CUSTOMER_SESSION_SECRET: 'test-secret' };
  const puts = [];
  if (withMedia) env.MEDIA = { async put(key, body, opts) { puts.push({ key, opts }); } };
  // P2: the upload endpoint needs a company membership with asset.upload and finds the project by client_id.
  await ensureTenancySchema(db);
  await ensureTenancyColumns(db);
  sqlite.exec(`INSERT INTO clients VALUES (7,'HRT','HRT','active'), (8,'OTH','Other','active');
    INSERT INTO client_users (customer_id, client_id, role, status, invited_by, created_at, updated_at)
      VALUES (1, 7, 'client_admin', 'active', 'test', '2026-01-01', '2026-01-01'), (2, 8, 'client_admin', 'active', 'test', '2026-01-01', '2026-01-01')`);
  const created = await mutateDashboard(db, customer, { action: 'createProject', title: 'Mine' },
    { clientId: 7, caps: capsForRole('client_admin') });
  const cookie = `customer_session=${await createCustomerSession(env, 1)}`;
  const send = (file, projectNo = created.projectNo, cookieHeader = cookie) => {
    const form = new FormData();
    form.set('projectNo', projectNo);
    if (file) form.set('file', file);
    return uploadPost({
      request: new Request('http://localhost/api/portal/mockup-upload', { method: 'POST', body: form, headers: { Cookie: cookieHeader } }),
      env,
    });
  };
  return { db, sqlite, env, puts, send, projectNo: created.projectNo, customer };
}
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

test('S0a-2: SVG upload is rejected even when declared as image/png or image/svg+xml', async () => {
  const { send, puts } = await uploadFixture();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
  let res = await send(new File([svg], 'logo.svg', { type: 'image/svg+xml' }));
  assert.equal(res.status, 400);
  res = await send(new File([svg], 'logo.png', { type: 'image/png' }));
  assert.equal(res.status, 400, 'declared type does not matter');
  res = await send(new File(['not an image at all'], 'x.png', { type: 'image/png' }));
  assert.equal(res.status, 400, 'text file with an image name is refused');
  assert.equal(puts.length, 0, 'nothing reached R2');
});

test('S0a-2: a real PNG is stored in R2 with the sniffed content type and extension', async () => {
  const { send, puts, projectNo } = await uploadFixture();
  // Declared as JPEG with a .jpg name: the bytes (PNG) decide.
  const res = await send(new File([PNG_BYTES], 'photo.jpg', { type: 'image/jpeg' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(puts.length, 1);
  assert.equal(puts[0].opts.httpMetadata.contentType, 'image/png');
  assert.match(puts[0].key, new RegExp(`^warehouse/${projectNo}/[0-9a-f-]{36}\\.png$`));
  assert.equal(body.url, `/api/media?key=${encodeURIComponent(puts[0].key)}`);
});

test('S0a-2: without an R2 binding the upload is refused and nothing goes into D1', async () => {
  const { send, sqlite } = await uploadFixture({ withMedia: false });
  const res = await send(new File([PNG_BYTES], 'a.png', { type: 'image/png' }));
  assert.equal(res.status, 503);
  const table = sqlite.prepare("SELECT name FROM sqlite_master WHERE name='logistics_media'").get();
  assert.ok(!table || sqlite.prepare('SELECT COUNT(*) AS n FROM logistics_media').get().n === 0);
});

test('S0a-2: upload needs a session, an owned project and a file', async () => {
  const { send } = await uploadFixture();
  assert.equal((await send(new File([PNG_BYTES], 'a.png', { type: 'image/png' }), undefined, '')).status, 401);
  assert.equal((await send(new File([PNG_BYTES], 'a.png', { type: 'image/png' }), 'PRJ-99-999')).status, 404);
  assert.equal((await send(null)).status, 400);
});

test('S0a-2: another customer cannot upload into my project', async () => {
  const { send, env } = await uploadFixture();
  const other = `customer_session=${await createCustomerSession(env, 2)}`;
  const res = await send(new File([PNG_BYTES], 'a.png', { type: 'image/png' }), undefined, other);
  assert.equal(res.status, 404);
});

test('S0a-2: uploadMockup stores only /api/media URLs (no javascript: or foreign URLs)', async () => {
  const { db, customer, projectNo } = await uploadFixture();
  for (const imageUrl of ['javascript:alert(1)', 'https://evil.example/x.png', 'data:text/html,x', '//evil.example/a']) {
    await assert.rejects(
      () => mutateDashboard(db, customer, { action: 'uploadMockup', projectNo, fileName: 'x.png', imageUrl }),
      (e) => e.status === 400,
    );
  }
  const ok = await mutateDashboard(db, customer, {
    action: 'uploadMockup', projectNo, fileName: 'x.png', imageUrl: '/api/media?key=warehouse%2FPRJ%2Fa.png',
  });
  assert.equal(ok.ok, true);
});

// ---------------- Fix 3 lives in tests/portal-dashboard-xss.test.mjs ----------------

// ---------------- Fix 4: RDM numbers do not collide ----------------
test('S0a-4: nextOrderNo scans every RDM- number, whatever the source type', async () => {
  const { db, sqlite, customer } = await fixture();
  insertOrder(sqlite, 'RDM-00007', 'REWARDS_STORE');
  insertOrder(sqlite, 'RDM-PL-00009', 'INTERNAL_TEAM');
  insertOrder(sqlite, 'ORD-26-001-01', 'PROJECT');
  const { portalId, openToken } = await createPortal(db, customer, { type: 'OPEN_PORTAL', name: 'Open' }, 'admin');
  await setPortalItems(db, customer, portalId, [{ productId: 'p1', maxQty: null }]);
  sqlite.prepare("UPDATE redemption_portals SET status = 'ACTIVE' WHERE id = ?").run(portalId);
  const submit = (email) => submitRedemption(db, {}, {
    open: openToken, contact: { name: 'A', email }, shipping: { ...addr(), email },
    items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 1 }],
  });
  const first = await submit('a@example.com');
  const second = await submit('b@example.com');
  assert.equal(first.orderNo, 'RDM-00010');
  assert.equal(second.orderNo, 'RDM-00011');
});

// ---------------- Fix 5: M1/M2 shells closed ----------------
test('S0a-5: createPortal only allows PERSONAL_LINK and OPEN_PORTAL', async () => {
  const { db, customer } = await fixture();
  assert.deepEqual(CREATABLE_PORTAL_TYPES, ['PERSONAL_LINK', 'OPEN_PORTAL']);
  for (const type of ['BULK_SHIPMENT', 'REWARDS_STORE', 'bulk_shipment', 'NOPE']) {
    await assert.rejects(() => createPortal(db, customer, { type, name: 'x' }, 'admin'), (e) => e.status === 400);
  }
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM redemption_portals').first()).n, 0);
  assert.ok((await createPortal(db, customer, { type: 'PERSONAL_LINK', name: 'p' }, 'admin')).portalId);
  assert.ok((await createPortal(db, customer, { type: 'open_portal', name: 'o' }, 'admin')).portalId);
});

test('S0a-5: the public link lookup resolves OPEN_PORTAL only (S1: by open_token, the slug is gone)', async () => {
  const { db, sqlite, customer } = await fixture();
  const ts = '2026-01-01T00:00:00.000Z';
  for (const [id, type, n] of [['PT-B', 'BULK_SHIPMENT', 1], ['PT-R', 'REWARDS_STORE', 2], ['PT-P', 'PERSONAL_LINK', 3]]) {
    const open = String(n).repeat(48);
    sqlite.prepare(`INSERT INTO redemption_portals
      (id,customer_id,name,type,slug,status,custom_title,custom_description,created_by,created_at,updated_at,open_token)
      VALUES (?,?,?,?,?,'ACTIVE',?,?,?,?,?,?)`).run(id, '1', id, type, `slug-${id.toLowerCase()}`, id, '', 'legacy', ts, ts, open);
    await assert.rejects(() => getPublicRedemption(db, { open }), (e) => e.status === 404);
    await assert.rejects(() => getPublicRedemption(db, { open: `slug-${id.toLowerCase()}` }), (e) => e.status === 404, 'a slug is not a link');
    await assert.rejects(() => submitRedemption(db, {}, {
      open, contact: { name: 'A', email: 'a@example.com' }, shipping: addr(), items: [],
    }), (e) => e.status === 404);
  }
  const { openToken, portalId } = await createPortal(db, customer, { type: 'OPEN_PORTAL', name: 'Open' }, 'admin');
  await assert.rejects(() => getPublicRedemption(db, { open: openToken }), (e) => e.status === 404, 'a DRAFT channel is not public');
  sqlite.prepare("UPDATE redemption_portals SET status = 'ACTIVE' WHERE id = ?").run(portalId);
  assert.equal((await getPublicRedemption(db, { open: openToken })).portal.type, 'OPEN_PORTAL');
});

test('S0a-5: a personal-link token on a non-PERSONAL_LINK portal is not honoured', async () => {
  const { db, sqlite, customer } = await fixture();
  const { portalId } = await createPortal(db, customer, { type: 'OPEN_PORTAL', name: 'Open' }, 'admin');
  sqlite.prepare("UPDATE redemption_portals SET status = 'ACTIVE' WHERE id = ?").run(portalId);
  const token = 'a'.repeat(64);
  sqlite.prepare(`INSERT INTO redemption_invites (id,portal_id,recipient_name,recipient_email,token,created_at)
    VALUES ('IN-1',?,'Jane','jane@example.com',?,'2026-01-01')`).run(portalId, token);
  await assert.rejects(() => getPublicRedemption(db, { token }), (e) => e.status === 404);
});

// ---------------- Fix 6: repricing and project deletion ----------------
test('S0a-6: only ORD- orders can be repriced', async () => {
  const { db, sqlite } = await fixture();
  for (const orderNo of ['SHOWCASE-26-0001', 'SW-26-0001', 'RDM-00001', 'RDM-PL-00002']) {
    insertOrder(sqlite, orderNo, 'PROJECT');
    await assert.rejects(
      () => adminUpdateOrderPricing(db, orderNo, [{ index: 0, setupFee: 50, printFee: 2 }], 'admin'),
      (e) => e.status === 403,
    );
    const row = sqlite.prepare('SELECT total, items_json FROM orders WHERE order_no=?').get(orderNo);
    assert.equal(row.total, 20, `${orderNo} total unchanged`);
    assert.equal(JSON.parse(row.items_json)[0].setupFee, undefined, `${orderNo} items unchanged`);
  }
  await assert.rejects(() => adminUpdateOrderPricing(db, 'ORD-NOPE', [], 'admin'), (e) => e.status === 404);
  insertOrder(sqlite, 'ORD-26-001-01', 'PROJECT');
  const out = await adminUpdateOrderPricing(db, 'ORD-26-001-01', [{ index: 0, setupFee: 50, printFee: 1 }], 'admin');
  assert.equal(out.ok, true);
  assert.equal(sqlite.prepare("SELECT total FROM orders WHERE order_no='ORD-26-001-01'").get().total, 20 + 50 + 2);
});

test('S0a-6: a project with orders cannot be deleted; one without can', async () => {
  const { db, sqlite, customer } = await fixture();
  const withOrder = (await mutateDashboard(db, customer, { action: 'createProject', title: 'Has orders' })).projectNo;
  const empty = (await mutateDashboard(db, customer, { action: 'createProject', title: 'Empty' })).projectNo;
  insertOrder(sqlite, 'ORD-26-001-01', 'PROJECT', { projectNo: withOrder });

  await assert.rejects(() => adminDeleteProject(db, withOrder, 'admin'), (e) => e.status === 409);
  assert.ok(sqlite.prepare('SELECT 1 FROM client_projects WHERE project_no=?').get(withOrder), 'project kept');
  assert.ok(sqlite.prepare('SELECT COUNT(*) AS n FROM client_project_activity WHERE project_no=?').get(withOrder).n > 0, 'activity kept');
  assert.ok(sqlite.prepare("SELECT 1 FROM orders WHERE order_no='ORD-26-001-01'").get(), 'order kept');

  assert.deepEqual(await adminDeleteProject(db, empty, 'admin'), { ok: true });
  assert.equal(sqlite.prepare('SELECT 1 FROM client_projects WHERE project_no=?').get(empty), undefined);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM client_project_activity WHERE project_no=?').get(empty).n, 0);

  // Unknown project: no throw, as before.
  assert.deepEqual(await adminDeleteProject(db, 'PRJ-00-000', 'admin'), { ok: true });
});
