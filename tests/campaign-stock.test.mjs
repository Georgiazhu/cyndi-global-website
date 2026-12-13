// Per-colour / per-size stock on the campaign form product cards: the numbers come from GET /api/client/inventory (inventory.view) and must be the same
// "available" the Shipping order picker shows (stock minus what is reserved). A member without inventory.view gets no numbers from the server.
// Run: SHOWCASE_DIR=... ~/.nvm/versions/node/v24.15.0/bin/node --test tests/campaign-stock.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAP, HOODIE_M, HOODIE_S, jsonOf, req, shippingWorld } from './helpers/shipping-world.mjs';
import * as inventoryRoute from '../functions/api/client/inventory.js';
const inventory = (w, who) => inventoryRoute.onRequestGet({ request: req('/api/client/inventory', { cookie: w.cookies[who] }), env: w.env, waitUntil: () => {} });
const key = (productId, colorId, size) => JSON.stringify([productId, colorId || '', size || '']);
test('the per-variant numbers equal the Shipping order picker available values, also after a reservation', async () => {
  const w = await shippingWorld();
  const made = await w.create([{ ...HOODIE_S, quantity: 5 }, { ...CAP, quantity: 2 }]);
  assert.equal(made.status, 200);
  const ship = (await jsonOf(await w.list())).stock;
  const shipAvail = new Map();
  for (const p of ship) for (const v of p.variants) shipAvail.set(key(p.productId, v.colorId, v.size), v.available);
  assert.ok(shipAvail.size >= 3);
  const res = await inventory(w, 'admin');
  assert.equal(res.status, 200);
  const inv = new Map();
  for (const r of (await jsonOf(res)).stock) inv.set(key(r.productId, r.colorId, r.size), r.inStock);
  for (const [k, available] of shipAvail) assert.equal(inv.get(k), available, k);
  assert.equal(inv.get(key(HOODIE_S.productId, HOODIE_S.colorId, HOODIE_S.size)), 45, 'stock minus the 5 reserved');
  assert.equal(inv.get(key(HOODIE_M.productId, HOODIE_M.colorId, HOODIE_M.size)), shipAvail.get(key(HOODIE_M.productId, HOODIE_M.colorId, HOODIE_M.size)));
});
test('a member without inventory.view gets no per-variant numbers from the server', async () => {
  const w = await shippingWorld();
  for (const who of ['viewer', 'viewerB']) {
    const res = await inventory(w, who);
    assert.equal(res.status, 403, who);
    const text = JSON.stringify(await jsonOf(res));
    assert.ok(!/inStock|colorId|"stock"|"size"/.test(text), `${who}: no stock fields in the refusal`);
  }
  assert.equal((await inventory(w, 'admin')).status, 200);
});
