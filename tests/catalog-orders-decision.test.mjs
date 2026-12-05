// Order endpoints after the Catalog became browse-only (owner decision: the cart goes ONLY from the Portal Catalog app; every server order
// endpoint stays). Pins: the Catalog app no longer places orders (no cart, no POST with items), it can still read and cancel the orders placed
// earlier; the public website shop keeps its own cart and POST /api/orders; the server endpoints are unchanged (no 410). The behaviour of
// /api/showcase/orders, /api/orders* and the admin order pages is covered by tests/user-permission.test.mjs (T17 and the order list tests).
// Run: SHOWCASE_DIR=/path/to/showcase ~/.nvm/versions/node/v24.15.0/bin/node --test tests/catalog-orders-decision.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as scOrders from '../functions/api/showcase/orders.js';
import * as shopOrders from '../functions/api/orders.js';
const SHOWCASE = process.env.SHOWCASE_DIR ? pathToFileURL(resolve(process.env.SHOWCASE_DIR) + sep) : new URL('../showcase/', import.meta.url);
const haveApp = existsSync(new URL('src/data/orders.js', SHOWCASE));
const app = (rel) => readFileSync(new URL(rel, SHOWCASE), 'utf8');
const main = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
test('server: the order endpoints are kept as they are (no retirement)', () => {
  for (const m of ['onRequestGet', 'onRequestPost']) assert.equal(typeof scOrders[m], 'function', `showcase orders ${m}`);
  assert.equal(typeof shopOrders.onRequestPost, 'function');
  assert.doesNotMatch(main('functions/api/showcase/orders.js'), /410/, 'no 410 on the Catalog order endpoint');
  assert.match(main('functions/api/showcase/orders.js'), /requireClientCapability\(request, env, 'order\.place'\)/);
});
test('Catalog app: no order placement left; reading and cancelling earlier orders stays', { skip: !haveApp }, () => {
  const orders = app('src/data/orders.js');
  assert.ok(!/placeOrder|items: \[|JSON\.stringify\(\{ contact/.test(orders), 'no order is placed from the Catalog');
  assert.match(orders, /op: 'cancel'/); assert.match(orders, /export async function listOrders/); assert.match(orders, /export async function fetchOrder/);
  assert.ok(!existsSync(new URL('src/data/cart.js', SHOWCASE)) && !existsSync(new URL('src/components/CartView.jsx', SHOWCASE)) && !existsSync(new URL('src/components/AddToCartDialog.jsx', SHOWCASE)));
  assert.match(app('src/App.jsx'), /const canSeeOrders = can\('order\.place'\) && !projectNo/);
  assert.match(app('src/components/ShowcaseNav.jsx'), /Your orders/);
});
test('public website shop: its cart and checkout are untouched (it is a different app and posts to /api/orders)', () => {
  assert.match(main('product-showcase/src/components/OrderReview.jsx'), /fetch\('\/api\/orders', \{/);
});
