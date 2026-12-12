// Decision 3.7: stock created by a receipt (inventory.catalog_hidden = 1) shows no number and sets no limit in the Catalog or Showcase,
// but requisitions still draw from it. Variants that were tracked before keep today's behaviour.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/stock-catalog-hidden.test.mjs   Every name and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { p2World, req } from './helpers/tenancy-fixture.mjs';
import { onRequestGet as showcaseGet } from '../functions/api/showcase.js';
import { onRequestPost as scOrdersPost } from '../functions/api/showcase/orders.js';
import { invLoadForProducts, invTrackStatements } from '../functions/_lib/inventory.js';
import { reviewRedemptionOrder } from '../functions/_lib/redemption.js';
import { HOODIE, TOTE, jsonOf, receiptsWorld } from './helpers/receipts-world.mjs';
import { addr, fixture, makeChannel, stockOf, submitRedemption } from './helpers/redemption-fixture.mjs';
import { ensureThrottleTable } from '../functions/_lib/auth-throttle.js';
const COLUMN = 'ALTER TABLE inventory ADD COLUMN catalog_hidden INTEGER NOT NULL DEFAULT 0';
const getCatalog = async (w, who = 'admin') => {
  const res = await showcaseGet({ request: req('/api/showcase', { cookie: w.cookies[who] }), env: w.env, waitUntil: () => {} });
  assert.equal(res.status, 200);
  return res.json();
};
const productsOf = (body) => Object.fromEntries(body.categories.flatMap((c) => c.products).map((p) => [p.id, p]));
// The Showcase app rule (src/data/stock.js), copied as a pure function: a missing stock array or a missing variant is "unlimited" (null).
const variantStock = (product, colorId, size) => {
  if (!Array.isArray(product.stock)) return null;
  const row = product.stock.find((r) => r.colorId === colorId && r.size === size);
  return row ? row.available : null;
};
const productOutOfStock = (product) => Array.isArray(product.stock) && product.stock.length > 0
  && (product.sizes.length ? product.sizes : ['']).every((s) => variantStock(product, product.colors[0]?.id ?? '', s) === 0);

test('a receipt that creates a row sets catalog_hidden = 1; a receipt onto a tracked row leaves it 0; Track by hand gives 0', async () => {
  const w = await receiptsWorld();
  assert.equal((await w.receive(w.body([w.line(HOODIE, 2), w.line(TOTE, 3)]))).status, 201);
  assert.equal(w.variantRow(HOODIE).catalog_hidden, 0);
  assert.equal(w.variantRow(TOTE).catalog_hidden, 1);
  assert.equal(w.count('inventory', 'catalog_hidden = 1'), 1);
  await w.db.batch(invTrackStatements(w.db, { productId: 'p7', cells: [{ sku: 'MG-07-OS', colorId: '', size: '', available: 4 }], reason: 'start', actor: 'admin:ops', now: 't' }));
  assert.equal(w.sqlite.prepare("SELECT catalog_hidden AS h FROM inventory WHERE sku = 'MG-07-OS'").get().h, 0, 'a row tracked by hand is visible, as today');
});

test('GET /api/showcase: a product whose rows are all hidden has no stock key; a mixed product lists only the visible variants; the rest reads as unlimited', async () => {
  const w = await p2World();
  w.sqlite.exec(COLUMN);
  const plain = productsOf(await getCatalog(w));
  assert.equal(plain.pa1.stock.length, 2);
  w.sqlite.exec("UPDATE inventory SET catalog_hidden = 1 WHERE sku IN ('CP-02-OS', 'HD-01-BLK-M')");
  const body = await getCatalog(w);
  const p = productsOf(body);
  assert.ok(!('stock' in p.pa2), 'every row hidden: the product is not tracked');
  assert.deepEqual(p.pa1.stock, [{ colorId: 'blk', size: 'S', available: 50 }], 'only the visible variant');
  assert.equal(variantStock(p.pa2, '', 'OS'), null, 'unlimited, no badge');
  assert.equal(variantStock(p.pa1, 'blk', 'M'), null);
  assert.equal(variantStock(p.pa1, 'blk', 'S'), 50);
  assert.ok(!JSON.stringify(body).includes('HD-01-BLK-M') && !JSON.stringify(body).includes('catalog'), 'no sku and no flag in the response');
  // a hidden variant with 0 units never reads as out of stock; a visible one with 0 does
  w.sqlite.exec("UPDATE inventory SET available = 0 WHERE sku IN ('CP-02-OS', 'HD-01-BLK-M', 'HD-01-BLK-S')");
  const zero = productsOf(await getCatalog(w));
  assert.equal(productOutOfStock(zero.pa2), false);
  assert.equal(variantStock(zero.pa1, 'blk', 'M'), null);
  assert.equal(variantStock(zero.pa1, 'blk', 'S'), 0);
  w.sqlite.exec("UPDATE inventory SET catalog_hidden = 0, available = 0 WHERE sku = 'CP-02-OS'");
  assert.equal(productOutOfStock(productsOf(await getCatalog(w)).pa2), true, 'an old tracked variant keeps today\'s out-of-stock behaviour');
});

test('missing-column fallback: before migration 0028 B the catalogue and invLoadForProducts still work and return every row', async () => {
  const w = await p2World();
  const p = productsOf(await getCatalog(w));
  assert.equal(p.pa1.stock.length, 2);
  assert.equal(p.pa2.stock.length, 1);
  const rows = await invLoadForProducts(w.db, ['pa1', 'pa2'], { includeHidden: false });
  assert.deepEqual(rows.map((r) => r.sku).sort(), ['CP-02-OS', 'HD-01-BLK-M', 'HD-01-BLK-S']);
  assert.equal((await invLoadForProducts(w.db, ['pa1'])).length, 2, 'default still returns everything');
});

test('invLoadForProducts: the default keeps hidden rows (requisitions), includeHidden: false leaves them out', async () => {
  const w = await p2World();
  w.sqlite.exec(COLUMN);
  w.sqlite.exec("UPDATE inventory SET catalog_hidden = 1 WHERE sku = 'HD-01-BLK-M'");
  assert.deepEqual((await invLoadForProducts(w.db, ['pa1'])).map((r) => r.sku).sort(), ['HD-01-BLK-M', 'HD-01-BLK-S']);
  assert.deepEqual((await invLoadForProducts(w.db, ['pa1'], { includeHidden: false })).map((r) => r.sku), ['HD-01-BLK-S']);
});

test('POST /api/showcase/orders: a hidden row with 0 units does not block the order and is not reserved; a visible row with 0 units still refuses', async () => {
  const w = await p2World();
  w.sqlite.exec(COLUMN);
  await ensureThrottleTable(w.db).catch(() => {});
  const place = (productId, extra = {}) => scOrdersPost({ request: req('/api/showcase/orders', { cookie: w.cookies.admin, method: 'POST',
    body: { contact: { name: 'Buyer', email: 'buyer@example.com' }, items: [{ productId, size: 'OS', quantity: 1, ...extra }] } }), env: w.env, waitUntil: () => {} });
  w.sqlite.exec("UPDATE inventory SET catalog_hidden = 1, available = 0 WHERE sku = 'CP-02-OS'");
  const before = JSON.stringify(w.sqlite.prepare("SELECT * FROM inventory WHERE sku = 'CP-02-OS'").get());
  const ok = await place('pa2');
  assert.equal(ok.status, 200, JSON.stringify(await jsonOf(ok)));
  assert.equal(w.sqlite.prepare('SELECT COUNT(*) AS n FROM order_stock_lines').get().n, 0, 'no stock line');
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM inventory_movements WHERE sku = 'CP-02-OS'").get().n, 0, 'no movement');
  assert.equal(JSON.stringify(w.sqlite.prepare("SELECT * FROM inventory WHERE sku = 'CP-02-OS'").get()), before, 'the hidden row is unchanged');
  w.sqlite.exec("UPDATE inventory SET catalog_hidden = 0 WHERE sku = 'CP-02-OS'");
  const refused = await place('pa2');
  assert.equal(refused.status, 409);
  assert.equal((await jsonOf(refused)).code, 'INSUFFICIENT_STOCK');
});

test('requisitions still draw from hidden stock: reserve, refuse when short, release on reject; the activation check counts the hidden row', async () => {
  const fx = await fixture();
  const { db, sqlite, customer } = fx;
  sqlite.exec(COLUMN);
  sqlite.exec("UPDATE inventory SET catalog_hidden = 1 WHERE sku = 'HD-01-BLK-S'");
  const { openToken: open } = await makeChannel(db, customer, { items: [{ productId: 'p1', maxQty: 9 }] }); // activation needs a stock row: the hidden one counts
  sqlite.exec('UPDATE redemption_portals SET max_units_per_person = 100'); // the per-request limit is not what this test is about
  const sent = (qty) => submitRedemption(db, {}, { open, contact: { name: 'A', email: 'a@example.com' }, shipping: addr(), items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty }] });
  const first = await sent(2);
  assert.deepEqual([(await stockOf(db, 'HD-01-BLK-S')).available, (await stockOf(db, 'HD-01-BLK-S')).reserved], [3, 2]);
  await assert.rejects(() => sent(9), /stock|available|left/i);
  await reviewRedemptionOrder(db, first.orderNo, 'REJECT', 'admin', 'duplicate');
  assert.deepEqual([(await stockOf(db, 'HD-01-BLK-S')).available, (await stockOf(db, 'HD-01-BLK-S')).reserved], [5, 0], 'released back');
});
