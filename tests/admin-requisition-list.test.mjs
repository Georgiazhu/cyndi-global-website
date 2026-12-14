// Cyndi's list of everything to ship (shipping orders, personal link orders, open link orders): Type filter, Client column, open count,
// ship / print / cancel for personal link orders with an empty phone, destination edit limited to shipping orders, client name in the old
// "Personal requests" list. Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-requisition-list.test.mjs  Every name is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shippingWorld, jsonOf, DEST, HOODIE_S, CAP } from './helpers/shipping-world.mjs';
import {
  createPortal, getInviteTokens, importInvites, listRedemptionOrders, setPortalItems, updatePortal,
} from '../functions/_lib/redemption.js';
import { submitRedemption } from './helpers/redemption-fixture.mjs';
import * as adminRedemptions from '../functions/api/admin/redemptions.js';
import { req } from './helpers/tenancy-fixture.mjs';
const ADMIN = { id: 6, email: 'admin-a@example.com', displayName: 'admin-a', clientId: 7 };
const OTHER = { id: 10, email: 'admin-b@example.com', displayName: 'admin-b', clientId: 8 };
const SHIP = (over = {}) => ({ name: 'Rita Recipient', phone: '', countryCode: 'US', state: 'CA', city: 'Springfield', postalCode: '90001', address1: '12 Example Street', address2: '', ...over });
let seq = 0;
const idem = () => `idem-${String(++seq).padStart(6, '0')}-abcdefghij`;
const L = (v, quantity) => ({ ...v, quantity });
async function personalOrder(w, { approval = false, person = { name: 'Ann Person', email: 'ann@example.test' }, customer = ADMIN, product = 'pa2', status = 'ACTIVE' } = {}) {
  const c = await createPortal(w.db, customer, { type: 'PERSONAL_LINK', name: 'Gifts', requiresApproval: approval }, 'x');
  await setPortalItems(w.db, customer, c.portalId, [{ productId: product, maxQty: null }]);
  await importInvites(w.db, customer, c.portalId, [person], 'x');
  await updatePortal(w.db, customer, c.portalId, { status }, 'x', {});
  const [t] = await getInviteTokens(w.db, customer, c.portalId);
  const res = await submitRedemption(w.db, w.env, { token: t.token, contact: { name: 'Ann Person', email: person.email }, shipping: SHIP(), items: [{ productId: product, size: 'OS', qty: 1 }], idemKey: idem() });
  return { portalId: c.portalId, orderNo: res.orderNo, token: t.token };
}
async function shippingOrder(w) {
  const res = await w.create([L(HOODIE_S, 2)]);
  return (await jsonOf(res)).order?.orderNo || (await jsonOf(res)).orderNo;
}
async function openOrder(w) {
  const c = await createPortal(w.db, ADMIN, { type: 'OPEN_PORTAL', name: 'Open gifts' }, 'x');
  await setPortalItems(w.db, ADMIN, c.portalId, [{ productId: 'pa2', maxQty: null }]);
  // the production trigger wants captcha keys before an open link goes live; this test only needs an open link order
  for (const t of w.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'redemption_portals'").all()) w.sqlite.exec(`DROP TRIGGER ${t.name}`);
  w.sqlite.prepare("UPDATE redemption_portals SET status = 'ACTIVE', captcha_required = 0 WHERE id = ?").run(c.portalId);
  const res = await submitRedemption(w.db, w.env, { open: c.openToken, contact: { name: 'Olive Open', email: 'olive@example.test' }, shipping: SHIP({ phone: '+1 555 0111', email: 'olive@example.test' }), items: [{ productId: 'pa2', size: 'OS', qty: 1 }], idemKey: idem() });
  // an open link order waits for approval; approve it so it is a "processing" order
  w.sqlite.prepare("UPDATE orders SET approval_status = 'APPROVED', status = 'processing' WHERE order_no = ?").run(res.orderNo);
  return res.orderNo;
}
test('the list holds all three kinds, the Type filter narrows it, the Client column and the open count are there, test and waiting orders are not', async () => {
  const w = await shippingWorld();
  const ship = await shippingOrder(w);
  const personal = (await personalOrder(w)).orderNo;
  const open = await openOrder(w);
  const waiting = (await personalOrder(w, { approval: true, person: { name: 'Wanda Wait', email: 'wanda@example.test' } })).orderNo;
  // An old test order (a row from the retired test mode: nothing creates these any more).
  const test = (await personalOrder(w, { person: { name: 'Tess Test', email: 'tess@example.test' } })).orderNo;
  w.sqlite.prepare('UPDATE orders SET is_test = 1 WHERE order_no = ?').run(test);
  assert.equal(w.order(waiting).approval_status, 'PENDING');
  assert.equal(w.order(test).is_test, 1);
  const all = await jsonOf(await w.adminList('?type=all'));
  assert.deepEqual(all.orders.map((o) => o.orderNo).sort(), [open, personal, ship].sort());
  assert.ok(!all.orders.some((o) => [waiting, test].includes(o.orderNo)), 'a request that waits for approval and a test order are not for Cyndi');
  assert.deepEqual(Object.fromEntries(all.orders.map((o) => [o.orderNo, [o.type, o.typeLabel, o.clientName]])), {
    [ship]: ['shipping', 'Shipping order', 'HRT'], [personal]: ['personal', 'Personal link', 'HRT'], [open]: ['open', 'Open link', 'HRT'],
  });
  assert.equal(all.openCount, 3);
  assert.deepEqual(all.openByType, { shipping: 1, personal: 1, open: 1 });
  assert.deepEqual(all.counts, { open: 3, shipped: 0, delivered: 0, cancelled: 0 });
  assert.deepEqual((await jsonOf(await w.adminList('?type=personal'))).orders.map((o) => o.orderNo), [personal]);
  assert.deepEqual((await jsonOf(await w.adminList('?type=open'))).orders.map((o) => o.orderNo), [open]);
  const onlyShip = await jsonOf(await w.adminList('?type=shipping'));
  assert.deepEqual(onlyShip.orders.map((o) => o.orderNo), [ship]);
  assert.equal(onlyShip.openCount, 3, 'the header number covers every type');
  assert.deepEqual(onlyShip.counts, { open: 1, shipped: 0, delivered: 0, cancelled: 0 });
  assert.deepEqual((await jsonOf(await w.adminList(''))).orders.map((o) => o.orderNo), [ship], 'no type: shipping orders only, as before');
  assert.deepEqual((await jsonOf(await w.adminList('?type=nonsense'))).orders.map((o) => o.orderNo), [ship]);
  assert.deepEqual((await jsonOf(await w.adminList(`?type=all&q=${personal}`))).orders.map((o) => o.orderNo), [personal]);
  assert.deepEqual((await jsonOf(await w.adminList('?type=all&q=rita'))).orders.map((o) => o.orderNo).sort(), [open, personal, ship].sort(), 'the search matches the contact name');
  assert.deepEqual((await jsonOf(await w.adminList('?type=personal&q=rita'))).orders.map((o) => o.orderNo), [personal]);
  assert.deepEqual((await jsonOf(await w.adminList('?type=all&q=nobody'))).orders, []);
  w.sqlite.prepare("UPDATE orders SET status = 'shipped' WHERE order_no = ?").run(personal);
  w.sqlite.prepare("UPDATE orders SET status = 'delivered' WHERE order_no = ?").run(open);
  const sh = await jsonOf(await w.adminList('?type=all&status=shipped'));
  assert.deepEqual(sh.orders.map((o) => o.orderNo), [personal]);
  assert.deepEqual(sh.counts, { open: 1, shipped: 1, delivered: 1, cancelled: 0 });
  assert.deepEqual((await jsonOf(await w.adminList('?type=all&status=delivered'))).orders.map((o) => o.orderNo), [open]);
  assert.deepEqual((await jsonOf(await w.adminList('?type=personal&status=delivered'))).orders, []);
  assert.deepEqual((await jsonOf(await w.adminList('?type=open&status=delivered'))).orders.map((o) => o.orderNo), [open]);
  assert.equal((await jsonOf(await w.adminList('?type=shipping&status=open'))).openCount, 1, 'the header number counts open orders only');
  assert.ok(!JSON.stringify(all).includes('12 Example Street'), 'the list has no street address');
  assert.equal((await w.adminList('?type=all', null)).status, 401);
  assert.equal((await w.adminList('?type=all', w.cookies.admin)).status, 401);
});
test('the client column shows the other company for its orders', async () => {
  const w = await shippingWorld();
  w.sqlite.prepare("UPDATE inventory SET available = 5 WHERE sku = 'OT-01-OS'").run();
  const mine = (await personalOrder(w)).orderNo;
  const theirs = (await personalOrder(w, { customer: OTHER, product: 'pb1', person: { name: 'Bo Person', email: 'bo@example.test' } })).orderNo;
  const all = await jsonOf(await w.adminList('?type=all'));
  assert.equal(all.orders.find((o) => o.orderNo === mine).clientName, 'HRT');
  assert.equal(all.orders.find((o) => o.orderNo === theirs).clientName, 'Other');
  assert.deepEqual((await jsonOf(await w.adminList('?type=all&client=8'))).orders.map((o) => o.orderNo), [theirs]);
});
test('a personal link order with an empty phone: detail, print data and ship work; the address cannot be edited; cancelling releases the stock', async () => {
  const w = await shippingWorld();
  const { orderNo } = await personalOrder(w);
  const detail = (await jsonOf(await w.adminList(`?orderNo=${orderNo}`))).order;
  assert.equal(detail.type, 'personal');
  assert.equal(detail.editable, false);
  assert.equal(detail.destination.phone, '');
  assert.equal(detail.destination.address1, '12 Example Street');
  assert.deepEqual([detail.destination.note, detail.destination.reference], ['', ''], 'the internal marker is not shown as a note');
  assert.deepEqual(detail.lines.map(({ image, colorHex, ...l }) => l), [{ name: 'Cap', sku: 'CP-02', colorName: '', size: 'OS', quantity: 1 }]);
  assert.ok('image' in detail.lines[0], 'the thumbnail field is there for every kind');
  const print = await jsonOf(await w.adminList(`?orderNos=${orderNo}`));
  assert.equal(print.orders[0].typeLabel, 'Personal link');
  const refused = await w.edit(orderNo, DEST({ city: 'Elsewhere' }));
  assert.equal(refused.status, 409);
  assert.equal((await jsonOf(refused)).code, 'NOT_EDITABLE');
  assert.equal(w.order(orderNo).shipping_city, 'Springfield');
  assert.equal(w.stock('CP-02-OS').reserved, 1);
  const shipped = await w.ship(orderNo);
  assert.equal(shipped.status, 200);
  assert.deepEqual(w.stock('CP-02-OS'), { available: 9, reserved: 0 });
  assert.equal(w.order(orderNo).status, 'shipped');
  const done = await jsonOf(await w.adminList('?type=all&status=shipped'));
  assert.equal(done.orders[0].shipment.carrier, 'TestCarrier');
  assert.equal(done.counts.shipped, 1);
  // cancelling a second one through the existing admin path
  const second = await personalOrder(w, { person: { name: 'Cy Person', email: 'cy@example.test' } });
  const cancel = await w.adminStatus(second.orderNo, 'cancelled', 'processing');
  assert.equal(cancel.status, 200, JSON.stringify(await jsonOf(cancel)));
  assert.equal(w.order(second.orderNo).status, 'cancelled');
  assert.deepEqual(w.stock('CP-02-OS'), { available: 9, reserved: 0 }, 'one shipped, the cancelled one went back');
});
test('a shipping order is still editable by Cyndi and an unknown order is a 404', async () => {
  const w = await shippingWorld();
  const orderNo = await shippingOrder(w);
  const ok = await w.edit(orderNo, DEST({ city: 'Shelbyville' }));
  assert.equal(ok.status, 200);
  assert.equal((await jsonOf(await w.adminList(`?orderNo=${orderNo}`))).order.editable, true);
  assert.equal((await w.edit('RDM-77777', DEST())).status, 404);
});
test('the old "Personal requests" list and the admin channel list carry the client name', async () => {
  const w = await shippingWorld();
  await personalOrder(w, { approval: true });
  const orders = await listRedemptionOrders(w.db);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].clientName, 'HRT');
  const res = await adminRedemptions.onRequestGet({ request: req('/api/admin/redemptions', { cookie: w.cookies.cyndi }), env: w.env, waitUntil: () => {} });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.orders[0].clientName, 'HRT');
  assert.equal(body.pending[0].clientName, 'HRT');
  assert.ok(body.portals.every((p) => typeof p.clientName === 'string'));
  assert.ok(body.portals.some((p) => p.clientName === 'HRT' && 'endsAt' in p));
});
