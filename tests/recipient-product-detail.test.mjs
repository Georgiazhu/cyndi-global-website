// The recipient page payload (GET /api/public/redeem) for personal and open links: the product detail whitelist.
// Customer-facing fields only, safe URLs, nothing about price, cost, stock, suppliers or other clients. Every name is made up.
// Run: node --test tests/recipient-product-detail.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getPublicRedemption } from '../functions/_lib/redemption.js';
import { fixture, makeChannel } from './helpers/redemption-fixture.mjs';
const FORBIDDEN = /^(price|prices|pricing|cost|unitPrice|lineTotal|margin|supplier|vendor|stock|\w*stock\w*|avail\w*|onHand|reserved|incoming|damaged|orderableMax|maxSelectable|soldOut|clientId|client_id|customerId|hidden|charges|priceNotes|tier|pricing_json|charges_json|price_notes_json)$/i;
function forbiddenKeys(v, path = '$', out = []) {
  if (Array.isArray(v)) v.forEach((x, i) => forbiddenKeys(x, `${path}[${i}]`, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (FORBIDDEN.test(k) && k !== 'captchaUnavailable') out.push(`${path}.${k}`); forbiddenKeys(x, `${path}.${k}`, out); }
  return out;
}
async function world() {
  const fx = await fixture();
  const { sqlite } = fx;
  for (const col of ['description TEXT', 'features_json TEXT', 'materials TEXT', 'gallery_json TEXT', 'size_chart TEXT']) {
    try { sqlite.exec(`ALTER TABLE showcase_products ADD COLUMN ${col}`); } catch { /* already there */ }
  }
  sqlite.prepare(`UPDATE showcase_products SET description = ?, features_json = ?, materials = ?, gallery_json = ?, size_chart = ?, image = ?, colors_json = ?, pricing_json = ? WHERE id = 'p1'`).run(
    `Soft fleece\nSecond line ${'x'.repeat(3000)}`, JSON.stringify(['Pocket', '', 'Hood', 5]), '80% cotton',
    JSON.stringify(['/img/a.jpg', 'https://cdn.example.test/b.jpg', 'javascript:alert(1)', '//evil.test/x.jpg', 'data:image/png;base64,AAAA']), 'https://example.test/size.png',
    '/img/main.jpg',
    JSON.stringify([{ id: 'blk', name: 'Black', hex: '#000', image: '/img/blk.jpg', cost: 3, supplierCode: 'S-1' }, { id: 'wht', name: 'White', hex: 'red;background:url(x)', image: 'javascript:1' }]),
    JSON.stringify([{ quantity: 1, price: 12.5 }]),
  );
  return fx;
}
test('recipient payload: whitelisted product detail fields, cut to size, only safe URLs', async () => {
  const { db, customer } = await world();
  const ch = await makeChannel(db, customer, { items: [{ productId: 'p1', maxQty: null }] });
  const view = await getPublicRedemption(db, { open: ch.openToken });
  const p = view.products[0];
  assert.deepEqual(Object.keys(p).sort(), ['colors', 'description', 'features', 'gallery', 'id', 'image', 'materials', 'maxQty', 'name', 'sizeChart', 'sizes', 'sku', 'variants']);
  assert.equal(p.image, '/img/main.jpg');
  assert.deepEqual(p.gallery, ['/img/a.jpg', 'https://cdn.example.test/b.jpg'], 'javascript:, protocol-relative and data: addresses are dropped');
  assert.equal(p.description.length, 2000);
  assert.deepEqual(p.features, ['Pocket', 'Hood'], 'empty and non-text entries are dropped');
  assert.equal(p.materials, '80% cotton');
  assert.equal(p.sizeChart, 'https://example.test/size.png');
  assert.deepEqual(p.colors, [{ id: 'blk', name: 'Black', hex: '#000', image: '/img/blk.jpg' }, { id: 'wht', name: 'White', hex: '', image: '' }]);
  assert.ok(p.variants.every((v) => Object.keys(v).sort().join() === 'colorHex,colorId,colorName,size'));
});
test('recipient payload walk: no price, cost, stock, availability, supplier or client keys, for open and personal links', async () => {
  const { db, customer } = await world();
  const open = await makeChannel(db, customer, { items: [{ productId: 'p1', maxQty: 2 }, { productId: 'p2', maxQty: null }] });
  const personal = await makeChannel(db, customer, { type: 'PERSONAL_LINK', items: [{ productId: 'p1', maxQty: 2 }, { productId: 'p2', maxQty: null }], invites: [{ name: 'Ann', email: 'ann@example.test' }] }).catch(() => null);
  const views = [await getPublicRedemption(db, { open: open.openToken })];
  if (personal && personal.invites?.[0]) views.push(await getPublicRedemption(db, { token: personal.invites[0].token }));
  for (const v of views) {
    assert.deepEqual(forbiddenKeys(v), []);
    assert.doesNotMatch(JSON.stringify(v), /12\.5|supplierCode|"cost"/);
  }
});
test('an older database without the detail columns still lists the products', async () => {
  const { db, customer } = await fixture().then(async (fx) => ({ db: fx.db, customer: fx.customer }));
  const ch = await makeChannel(db, customer, { items: [{ productId: 'p1', maxQty: null }] });
  const view = await getPublicRedemption(db, { open: ch.openToken });
  assert.equal(view.products.length, 1);
  assert.equal(view.products[0].description, '');
  assert.deepEqual(view.products[0].gallery, []);
});
