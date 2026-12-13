// order-lines.js: the product x colour x size x quantity rules of a purchase order (new ordering flow), on the confirmed Shortlist.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/order-lines.test.mjs   Every name and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORDER_LIMITS, buildOrderLines, orderableProducts } from '../functions/_lib/order-lines.js';
import { CLIENT_A, mockupWorld } from './helpers/mockup-fixture.mjs';

async function world() {
  const w = await mockupWorld(); // confirmed Shortlist: p1 hoodie (Black, S/M, tiers 38 / 30 at 100), p3 tote (no colour, no size), p5 tee (Red/Blue)
  w.build = (items, unitPrices) => buildOrderLines(w.db, { projectNo: w.projectNo, clientId: CLIENT_A, items, unitPrices });
  return w;
}
const fails = async (p, code) => assert.rejects(p, (e) => e.code === code, code);

test('the table of the rules: product on the Shortlist, colour and size of the product, qty 1..100000, zero dropped, duplicates summed, at most 200 lines', async () => {
  const w = await world();
  await fails(w.build([]), 'BAD_ITEMS');
  await fails(w.build(null), 'BAD_ITEMS');
  await fails(w.build([{ lineNo: 1, qty: 2 }]), 'BAD_ITEMS');
  await fails(w.build([{ productId: 'p2', qty: 1 }]), 'UNKNOWN_PRODUCT');
  await fails(w.build([{ productId: 'p1', size: 'S', qty: 1 }]), 'INVALID_COLOUR');
  await fails(w.build([{ productId: 'p1', colorId: 'blk', qty: 1 }]), 'INVALID_SIZE');
  await fails(w.build([{ productId: 'p3', colorId: 'blk', qty: 1 }]), 'INVALID_COLOUR');
  await fails(w.build([{ productId: 'p3', size: 'M', qty: 1 }]), 'INVALID_SIZE');
  for (const qty of [-1, 1.5, '2', ORDER_LIMITS.QTY + 1]) await fails(w.build([{ productId: 'p3', qty }]), 'BAD_QUANTITY');
  await fails(w.build([{ productId: 'p3', qty: 0 }]), 'BAD_QUANTITY');
  await fails(w.build([{ productId: 'p3', qty: 60000 }, { productId: 'p3', qty: 60000 }]), 'BAD_QUANTITY');
  await fails(w.build([{ productId: 'p3', qty: 1, note: 'n'.repeat(ORDER_LIMITS.NOTE + 1) }]), 'TOO_LONG');
  assert.equal((await w.build([{ productId: 'p3', qty: 1, note: 'n'.repeat(ORDER_LIMITS.NOTE) }])).snapshot[0].note.length, ORDER_LIMITS.NOTE);
  const out = await w.build([
    { productId: 'p5', colorId: 'red', qty: 2 }, { productId: 'p5', colorId: 'blu', qty: 0 }, { productId: 'p5', colorId: 'red', qty: 3, note: 'chest logo' },
    { productId: 'p3', qty: 4, colorId: null, size: null },
  ]);
  assert.deepEqual(out.snapshot.map((l) => [l.productId, l.colorId, l.color, l.size, l.quantity, l.unitPrice, l.lineTotal, l.note]),
    [['p5', 'red', 'Red', '', 5, 20, 100, 'chest logo'], ['p3', '', '', '', 4, 9, 36, undefined]]);
  assert.deepEqual([out.pieces, out.goods, out.productIds], [9, 136, ['p5', 'p3']]);
});

test('the unit price is the tier of the total quantity of the product; Cyndi may set it per product', async () => {
  const w = await world();
  const out = await w.build([{ productId: 'p1', colorId: 'blk', size: 'S', qty: 50 }, { productId: 'p1', colorId: 'blk', size: 'M', qty: 50 }]);
  assert.deepEqual(out.snapshot.map((l) => l.unitPrice), [30, 30], '100 hoodies in all: the 100+ tier');
  const priced = await w.build([{ productId: 'p1', colorId: 'blk', size: 'S', qty: 1 }], [{ productId: 'p1', unitPrice: 12.345 }]);
  assert.equal(priced.snapshot[0].unitPrice, 12.35);
  await fails(w.build([{ productId: 'p1', colorId: 'blk', size: 'S', qty: 1 }], [{ productId: 'p3', unitPrice: 5 }]), 'UNKNOWN_PRODUCT');
});

test('orderableProducts: the confirmed Shortlist products with colours, sizes and tiers (tiers only with the price flag), hidden products left out', async () => {
  const w = await world();
  const list = await orderableProducts(w.db, w.projectNo, CLIENT_A);
  assert.deepEqual(list.map((p) => [p.productId, p.colors.length, p.sizes.length, p.moq]), [['p1', 1, 2, 1], ['p3', 0, 0, 1], ['p5', 2, 0, 1]]);
  assert.equal(list[0].note, 'for the team');
  const noPrice = await orderableProducts(w.db, w.projectNo, CLIENT_A, { withPrice: false });
  assert.ok(noPrice.every((p) => !('tiers' in p) && !('tierUnitPrice' in p)));
  w.sqlite.prepare("UPDATE showcase_products SET hidden = 1 WHERE id = 'p3'").run();
  assert.deepEqual((await orderableProducts(w.db, w.projectNo, CLIENT_A)).map((p) => p.productId), ['p1', 'p5']);
  await fails(w.build([{ productId: 'p3', qty: 1 }]), 'PRODUCT_UNAVAILABLE');
});
