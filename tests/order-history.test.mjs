// Order history (user menu): GET /api/client/order-history and the menu / screen wiring of the Portal and the Catalog app.
// Real handler against the in-memory D1 stand-in with the real migrations. Run: SHOWCASE_DIR=... node --test tests/order-history.test.mjs
// Every name, address and number is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { PRICE_KEY_RE } from '../functions/_lib/client-scope.js';
import { capsForRole } from '../functions/_lib/capabilities.js';
import { getOrderHistory } from '../functions/_lib/order-history.js';
import * as history from '../functions/api/client/order-history.js';
import { CLIENT_A, CLIENT_B, jsonOf, keysOf, selHttpWorld } from './helpers/selection-http-fixture.mjs';
import { insertLegacyOrder } from './helpers/legacy-order-fixture.mjs';
const get = (w, who) => w.call(history.onRequestGet, '/api/client/order-history', { cookie: w.cookies[who] });
const USER = { id: 6, displayName: 'Mia Chen', email: 'mia@example.test' };
const OTHER = { id: 10, displayName: 'Ben Ode', email: 'ben@example.test' };
async function world() {
  const w = await selHttpWorld();
  await insertLegacyOrder(w.db, { orderNo: 'SHOWCASE-20260101-001', projectNo: null, user: USER, clientId: CLIENT_A, ts: '2026-01-01T10:00:00.000Z', items: [{ name: 'Mug', sku: 'MG', color: 'White', size: 'OS', quantity: 12, unitPrice: 3 }] });
  await insertLegacyOrder(w.db, { orderNo: 'SC-20260202-ABC123', projectNo: null, user: USER, clientId: CLIENT_A, ts: '2026-02-02T10:00:00.000Z', items: [{ name: 'Cap', sku: 'CP', quantity: 5, unitPrice: 8 }] });
  w.sqlite.prepare("UPDATE orders SET status = 'shipped' WHERE order_no = 'SC-20260202-ABC123'").run();
  // none of these belongs to the history: a project order, a requisition number, a public shop order, another company's Catalog order
  await insertLegacyOrder(w.db, { orderNo: 'ORD-26-001-01', projectNo: w.projectNo, user: USER, clientId: CLIENT_A, items: [{ name: 'Hoodie', sku: 'HD', quantity: 1, unitPrice: 1 }] });
  await insertLegacyOrder(w.db, { orderNo: 'RDM-00001', projectNo: null, user: USER, clientId: CLIENT_A, items: [{ name: 'Pen', sku: 'PN', quantity: 1, unitPrice: 1 }] });
  await insertLegacyOrder(w.db, { orderNo: 'SW-20260101-AAAAAA', projectNo: null, user: USER, clientId: CLIENT_A, items: [{ name: 'Sock', sku: 'SK', quantity: 1, unitPrice: 1 }] });
  await insertLegacyOrder(w.db, { orderNo: 'SHOWCASE-20260303-001', projectNo: null, user: OTHER, clientId: CLIENT_B, items: [{ name: 'Secret', sku: 'S', quantity: 1, unitPrice: 999 }] });
  return w;
}
test('admin: the company\'s SHOWCASE- / SC- orders, newest first, with lines, amounts and status; nothing else', async () => {
  const w = await world();
  const res = await get(w, 'admin');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  assert.match(res.headers.get('Server-Timing') || '', /db;desc="stmts=\d+ rt=\d+"/);
  const body = await jsonOf(res);
  assert.deepEqual(body.orders.map((o) => o.orderNo), ['SC-20260202-ABC123', 'SHOWCASE-20260101-001']);
  assert.deepEqual(body.access, { money: true });
  const [sc, cart] = body.orders;
  assert.equal(sc.status, 'shipped'); assert.equal(sc.statusLabel, 'Shipped'); assert.equal(sc.pieces, 5); assert.equal(sc.total, 40); assert.equal(sc.createdAt, '2026-02-02');
  assert.deepEqual(cart.lines, [{ name: 'Mug', sku: 'MG', color: 'White', size: 'OS', qty: 12, unitPrice: 3, lineTotal: 36 }]);
  assert.equal(cart.placedBy, 'Mia Chen');
  const text = JSON.stringify(body);
  for (const x of ['Hoodie', 'Pen', 'Sock', 'Secret']) assert.ok(!text.includes(x), `${x} is not part of the history`);
});
test('order.view is required: designer, viewer, shared and buyer get 403, no session 401; another company sees only its own', async () => {
  const w = await world();
  for (const who of ['designer', 'viewer', 'shared', 'buyer']) assert.equal((await get(w, who)).status, 403, who);
  assert.equal((await w.call(history.onRequestGet, '/x', {})).status, 401);
  const b = await jsonOf(await get(w, 'adminB'));
  assert.deepEqual(b.orders.map((o) => o.orderNo), ['SHOWCASE-20260303-001']);
});
test('without price.view the lines stay and every amount goes; no data and no write without the capability', async () => {
  const w = await world();
  const caps = new Set(capsForRole('client_admin')); caps.delete('price.view');
  const out = await getOrderHistory(w.db, { clientId: CLIENT_A, caps });
  assert.equal(out.orders.length, 2); assert.equal(out.access.money, false);
  assert.deepEqual([...keysOf(out)].filter((k) => PRICE_KEY_RE.test(k)), []);
  assert.equal(out.orders[0].total, undefined);
  assert.equal(await getOrderHistory(w.db, { clientId: CLIENT_A, caps: capsForRole('client_buyer') }), null);
  const src = readFileSync(new URL('../functions/api/client/order-history.js', import.meta.url), 'utf8');
  assert.ok(src.indexOf("requireClientCapability(request, env, 'order.view')") < src.indexOf('env.DB'));
  assert.match(src, /withDbTiming\(/);
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) n FROM orders").get().n, 6, 'read only');
});
// ---- the Portal page and the Catalog app ----
const SHOWCASE = new URL(`file://${(process.env.SHOWCASE_DIR || '').replace(/\/?$/, '/')}`);
const haveApp = !!process.env.SHOWCASE_DIR && existsSync(new URL('src/components/PortalNav.jsx', SHOWCASE));
const dash = (f) => readFileSync(new URL(`../product-showcase/public/portal/dashboard/${f}`, import.meta.url), 'utf8');
test('Portal page: user menu with avatar, name, e-mail, Order history (hidden until order.view is known) and Logout; the nav items are unchanged', () => {
  const page = dash('index.html');
  const menu = /<div class="right usermenu" id="userMenu">([\s\S]*?)\n  <\/div>\n<\/div>/.exec(page)[1];
  assert.match(menu, /class="avatar"/); assert.match(menu, /class="user-meta"[^>]*>[^<]*<small>/);
  assert.match(menu, /<a role="menuitem" href="\/portal\/dashboard\/\?view=order-history" data-menu="order-history" class="hidden"[^>]*>Order history<\/a>/);
  assert.match(menu, /id="lg" onclick="portalExit\(event\)">Logout<\/a>/);
  assert.match(page, /id="view-order-history"/);
  assert.match(page, /<script src="\/portal\/dashboard\/user-menu\.js\?v=\w+"><\/script>/);
  assert.doesNotMatch(page, /data-view="order-history"/, 'Order history is not a top nav item');
  const access = dash('access.js');
  assert.match(access, /var MENU_ITEMS = \[\s*\{ key: 'order-history', label: 'Order history', any: \['order\.view'\] \},\s*\];/);
  assert.match(access, /querySelector\('\.usermenu \[data-menu="'/);
});
test('Portal screen and routes: ?view=order-history opens it for order.view holders only; Catalog order links (SHOWCASE- / SC-) land there; no innerHTML in user-menu.js', () => {
  const pv = dash('project-views.js');
  assert.match(pv, /v === 'order-history' && S\.known && !can\('order\.view'\)\) \{ setView\('projects'\); return; \}/);
  assert.match(pv, /'order-history': 1 \}/);
  assert.match(pv, /\/\^\(SHOWCASE\|SC\)-\/i\.test\(String\(orderNo \|\| ''\)\)/);
  assert.match(pv, /setView\('order-history'\);\n\s+return;/);
  const um = dash('user-menu.js');
  assert.doesNotMatch(um.replace(/\/\*[\s\S]*?\*\//, ''), /innerHTML/);
  assert.match(um, /fetch\('\/api\/client\/order-history'/);
  assert.match(um, /x\.status === 403 \|\| x\.status === 401\) \{ if \(typeof global\.setView === 'function'\) global\.setView\('projects'\)/);
});
test('Catalog app: the same menu (Order history needs order.view, Logout always) and the same entry text and link as the Portal', { skip: !haveApp }, () => {
  const pn = readFileSync(new URL('src/components/PortalNav.jsx', SHOWCASE), 'utf8');
  assert.match(pn, /\{ key: 'order-history', label: 'Order history', href: '\/portal\/dashboard\/\?view=order-history', any: \['order\.view'\] \}/);
  assert.match(pn, /onClick=\{\(\) => \{ setOpen\(false\); onLogout\?\.\(\) \}\}>Logout<\/button>/);
  assert.match(pn, /visibleMenuItems\(caps\)/);
  assert.doesNotMatch(pn.match(/export const PORTAL_ITEMS = \[[\s\S]*?\n\]/)[0], /order-history/, 'not a nav item');
});
