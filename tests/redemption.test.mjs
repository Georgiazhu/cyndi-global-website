// Tests for the redemption portal engine (M3 Personal links / M4 Open portal).
// Run: node --test tests/redemption.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPortal, listPortals, getPortal, setPortalItems,
  importInvites, getInviteTokens, getPublicRedemption,
  listPendingApprovals, listRedemptionOrders, reviewRedemptionOrder, shippingCountries, updatePortal,
} from '../functions/_lib/redemption.js';
import { mutateDashboard, loadDashboard } from '../functions/_lib/dashboard.js';
import { insertLegacyOrder, insertLegacyProject } from './helpers/legacy-order-fixture.mjs';
import { allowedNextStatuses } from '../functions/_lib/order-channels.js';
import { fixture, addr, idem, makeChannel, stockOf, submitRedemption } from './helpers/redemption-fixture.mjs';


test('createPortal: only M3/M4 can be created, they start as DRAFT with a random open_token (no slug)', async () => {
  const { db, customer } = await fixture();
  for (const type of ['BULK_SHIPMENT', 'REWARDS_STORE']) {
    await assert.rejects(() => createPortal(db, customer, { type, name: type }, 'admin'), (e) => e.status === 400);
  }
  const m3 = await createPortal(db, customer, { type: 'PERSONAL_LINK', name: 'PERSONAL_LINK', customTitle: 'Gift' }, 'admin');
  const m4 = await createPortal(db, customer, { type: 'OPEN_PORTAL', name: 'OPEN_PORTAL', customTitle: 'Gift' }, 'admin');
  assert.equal(m3.status, 'DRAFT');
  assert.equal(m4.status, 'DRAFT');
  assert.equal(m3.openToken, undefined, 'personal links have no shared link');
  assert.match(m4.openToken, /^[a-f0-9]{48}$/);
  const list = await listPortals(db, customer);
  assert.deepEqual(list.map((p) => p.type).sort(), ['OPEN_PORTAL', 'PERSONAL_LINK']);
  const open = list.find((p) => p.type === 'OPEN_PORTAL');
  assert.equal(open.openLink, `/redeem/?open=${m4.openToken}`);
  assert.ok(list.every((p) => !('slug' in p)), 'the guessable slug is gone from the API');
  assert.equal((await db.prepare('SELECT slug FROM redemption_portals WHERE id=?1').bind(open.id).first()).slug, null);
  await setPortalItems(db, customer, open.id, [{ productId: 'p1', maxQty: 1 }, { productId: 'p2', maxQty: null }]);
  const detail = await getPortal(db, customer, open.id);
  assert.equal(detail.items.length, 2);
  assert.equal(detail.items[0].maxQty, 1);
  assert.equal(detail.items[1].maxQty, null);
  await assert.rejects(() => setPortalItems(db, customer, open.id, [{ productId: 'missing' }]), /not in the catalogue/);
});

test('M3 personal link: token is high entropy, one redemption, direct to dispatch, no prices', async () => {
  const { db, customer } = await fixture();
  const { portalId, invites } = await makeChannel(db, customer, {
    type: 'PERSONAL_LINK', name: 'Candidates', items: [{ productId: 'p1', maxQty: 1 }],
  });
  assert.equal(invites.length, 2);
  assert.ok(invites.every((t) => t.token.length === 64), '256-bit hex token');
  assert.notEqual(invites[0].token, invites[1].token);
  const jane = invites.find((t) => t.name === 'Jane');

  const view = await getPublicRedemption(db, { token: jane.token });
  assert.equal(view.redeemed, false);
  assert.equal(view.recipient.name, 'Jane');
  assert.equal(view.products.length, 1);
  assert.ok(!JSON.stringify(view).match(/price|tier|unitPrice/i), 'no prices in the public payload');

  const submit = await submitRedemption(db, {}, {
    token: jane.token,
    contact: { name: 'Jane', email: 'jane@example.com' },
    shipping: addr(),
    items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 1 }],
  });
  assert.equal(submit.approvalStatus, 'NOT_REQUIRED');
  assert.equal(submit.fulfilmentStatus, 'READY_FOR_DISPATCH');
  assert.equal(submit.status, 'processing');
  const order = await db.prepare('SELECT total FROM orders WHERE order_no=?1').bind(submit.orderNo).first();
  assert.equal(order.total, 0, 'recipient orders carry no amount');

  const after = await getPublicRedemption(db, { token: jane.token });
  assert.equal(after.redeemed, true, 'link becomes single-use');
  assert.equal(after.orderId, submit.orderNo);
  assert.equal(after.track.state, 'preparing');
  assert.ok(!JSON.stringify(after).includes('Broadway'), 'no address leaked after redemption');

  await assert.rejects(() => submitRedemption(db, {}, {
    token: jane.token,
    contact: { name: 'Jane', email: 'jane@example.com' }, shipping: addr(),
    items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 1 }],
  }), /already been redeemed/);

  const stock = await stockOf(db, 'HD-01-BLK-S');
  assert.equal(stock.available, 4);
  assert.equal(stock.reserved, 1);
  assert.ok(portalId);
});

test('M4 open portal: pending approval, SPU limit, atomic stock rollback on reject', async () => {
  const { db, customer } = await fixture();
  const { openToken: open } = await makeChannel(db, customer, { items: [{ productId: 'p1', maxQty: 2 }] });

  const view = await getPublicRedemption(db, { open });
  assert.equal(view.portal.title, 'Gift');
  const m = view.products[0].variants.find((v) => v.size === 'M');
  assert.deepEqual(Object.keys(m).sort(), ['colorHex', 'colorId', 'colorName', 'size'], 'no stock or availability field');

  // SPU limit: three units across two sizes exceed max 2 for the same product.
  await assert.rejects(() => submitRedemption(db, {}, {
    open, contact: { name: 'A', email: 'a@example.com' }, shipping: addr(),
    items: [
      { productId: 'p1', colorId: 'blk', size: 'S', qty: 2 },
      { productId: 'p1', colorId: 'blk', size: 'M', qty: 1 },
    ],
  }), /limit is 2 per order/);

  const submitted = await submitRedemption(db, {}, {
    open, contact: { name: 'A', email: 'a@example.com' }, shipping: addr(),
    items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 2 }],
  });
  assert.equal(submitted.approvalStatus, 'PENDING');
  assert.equal(submitted.fulfilmentStatus, 'PENDING_APPROVAL');
  assert.equal(submitted.status, 'pending');

  let stock = await stockOf(db, 'HD-01-BLK-S');
  assert.equal(stock.available, 3, 'stock deducted on submit');
  assert.equal(stock.reserved, 2);

  const queue = await listPendingApprovals(db);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].shipping.city, 'New York');
  assert.equal(queue[0].items[0].qty, 2);

  await reviewRedemptionOrder(db, submitted.orderNo, 'REJECT', 'admin', 'suspected duplicate');
  stock = await stockOf(db, 'HD-01-BLK-S');
  assert.equal(stock.available, 5, 'stock rolled back atomically');
  assert.equal(stock.reserved, 0);
  assert.equal((await listPendingApprovals(db)).length, 0);
});

test('M4 approve does not double-deduct stock; paused portals reject submissions', async () => {
  const { db, customer } = await fixture();
  const { portalId, openToken: open } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const submitted = await submitRedemption(db, {}, {
    open, contact: { name: 'B', email: 'b@example.com' }, shipping: addr(),
    items: [{ productId: 'p2', size: 'OS', qty: 1 }],
  });
  await reviewRedemptionOrder(db, submitted.orderNo, 'APPROVE', 'admin');
  const approved = await db.prepare('SELECT status,approval_status,fulfilment_status FROM orders WHERE order_no=?1').bind(submitted.orderNo).first();
  assert.equal(approved.approval_status, 'APPROVED');
  assert.equal(approved.fulfilment_status, 'READY_FOR_DISPATCH');
  assert.equal(approved.status, 'processing');
  assert.equal((await stockOf(db, 'CP-02-OS')).reserved, 1, 'approval does not reserve a second time');

  await updatePortal(db, customer, portalId, { status: 'PAUSED' }, 'admin');
  await assert.rejects(() => getPublicRedemption(db, { open }), /paused/);
  await assert.rejects(() => submitRedemption(db, {}, {
    open, contact: { name: 'C', email: 'c@example.com' }, shipping: addr(),
    items: [{ productId: 'p2', size: 'OS', qty: 1 }],
  }), /paused/);

  assert.ok(shippingCountries().some((c) => c.code === 'US'));
});

// The old confirmOrder / adminCreateOrder paths are closed (Gate 1 and Gate 2; the gated path is tested in tests/legacy-gates.test.mjs),
// so the tests of the dashboard readers put the ORD- rows in by SQL (tests/helpers/legacy-order-fixture.mjs).
test('company orders are M1/M2: pre-approved, no recipient approval', async () => {
  const { db, customer } = await fixture();
  const created = await insertLegacyProject(db, { user: customer, title: 'Channels' });
  const projectNo = created.projectNo;
  const first = await insertLegacyOrder(db, { orderNo: 'ORD-26-901-01', projectNo, user: customer, channel: 'M1', items: [{ name: 'Hoodie', sku: 'HD-01', quantity: 2, color: 'Black', size: 'S' }] });
  const second = await insertLegacyOrder(db, { orderNo: 'ORD-26-901-02', projectNo, user: customer, channel: 'M2', items: [{ name: 'Hoodie', sku: 'HD-01', quantity: 1, color: 'Black', size: 'M' }] });
  const rows = await db.prepare('SELECT order_no, order_channel, origin_type, source_type, approval_status FROM orders ORDER BY order_no').all();
  const byNo = new Map(rows.results.map((r) => [r.order_no, r]));
  assert.equal(byNo.get(first.orderNo).order_channel, 'M1');
  assert.equal(byNo.get(first.orderNo).source_type, 'INTERNAL_TEAM');
  assert.equal(byNo.get(second.orderNo).order_channel, 'M2');
  assert.equal(byNo.get(second.orderNo).source_type, 'REWARDS_STORE');
  for (const r of rows.results) {
    assert.equal(r.origin_type, 'COMPANY');
    assert.equal(r.approval_status, 'NOT_REQUIRED');
  }
  const dash = await loadDashboard(db, customer);
  assert.deepEqual(dash.orders.map((o) => o.channel).sort(), ['M1', 'M2']);
  assert.ok(dash.orders.every((o) => o.origin === 'COMPANY'));
  assert.equal((await listPendingApprovals(db)).length, 0, 'company orders never enter the approval queue');
});

test('individual M3/M4 orders carry channel, owner and different approval rights', async () => {
  const { db, customer } = await fixture();
  // M3: named personal link — pre-approved and immediately dispatchable.
  const m3 = await makeChannel(db, customer, {
    type: 'PERSONAL_LINK', name: 'Candidates', items: [{ productId: 'p2', maxQty: 1 }],
    invites: [{ name: 'Jane', email: 'jane@example.com' }],
  });
  const personal = await submitRedemption(db, {}, {
    token: m3.invites[0].token, contact: { name: 'Jane', email: 'jane@example.com' }, shipping: addr(),
    items: [{ productId: 'p2', size: 'OS', qty: 1 }],
  });
  // M4: shared open portal — pending client approval.
  const m4 = await makeChannel(db, customer, { name: 'Open', items: [{ productId: 'p2', maxQty: 1 }] });
  const open = await submitRedemption(db, {}, {
    open: m4.openToken, contact: { name: 'Alex', email: 'alex@example.com' }, shipping: addr(),
    items: [{ productId: 'p2', size: 'OS', qty: 1 }],
  });

  const rows = await db.prepare('SELECT order_no, order_channel, origin_type, customer_id, approval_status FROM orders').all();
  const byNo = new Map(rows.results.map((r) => [r.order_no, r]));
  assert.equal(byNo.get(personal.orderNo).order_channel, 'M3');
  assert.equal(byNo.get(open.orderNo).order_channel, 'M4');
  assert.ok(rows.results.every((r) => r.origin_type === 'INDIVIDUAL' && Number(r.customer_id) === 1));
  assert.equal(byNo.get(personal.orderNo).approval_status, 'NOT_REQUIRED');
  assert.equal(byNo.get(open.orderNo).approval_status, 'PENDING');

  const all = await listRedemptionOrders(db);
  assert.deepEqual(all.map((o) => o.channel).sort(), ['M3', 'M4']);
  const dash = await loadDashboard(db, customer);
  assert.deepEqual(dash.orders.map((o) => o.channel).sort(), ['M3', 'M4']);
  assert.ok(dash.orders.every((o) => o.origin === 'INDIVIDUAL' && o.shipping?.city === 'New York'));
  assert.equal((await listPendingApprovals(db)).length, 1, 'only M4 waits for approval');

  assert.deepEqual(allowedNextStatuses({ orderChannel: 'M3', approvalStatus: 'NOT_REQUIRED', status: 'processing' }), ['shipped', 'cancelled']);
  assert.deepEqual(allowedNextStatuses({ orderChannel: 'M4', approvalStatus: 'PENDING', status: 'pending' }), ['cancelled']);
  assert.deepEqual(allowedNextStatuses({ orderChannel: 'M3', approvalStatus: 'NOT_REQUIRED', status: 'shipped' }), ['in_transit', 'delivered'],
    'a dispatched order is not cancellable (dead rule removed)');

  // Client approval is scoped to their own portal and only to pending orders.
  await assert.rejects(() => reviewRedemptionOrder(db, open.orderNo, 'APPROVE', 'client', '', {
    role: 'client', customerId: '999',
  }), /another customer|not found/);
  await assert.rejects(() => reviewRedemptionOrder(db, personal.orderNo, 'APPROVE', 'client', '', {
    role: 'client', customerId: '1',
  }), /not found/);
  const approved = await reviewRedemptionOrder(db, open.orderNo, 'APPROVE', 'client', 'looks good', {
    role: 'client', customerId: '1',
  });
  assert.equal(approved.approvalStatus, 'APPROVED');
  const finalRow = await db.prepare('SELECT reviewed_by, review_note FROM orders WHERE order_no=?1').bind(open.orderNo).first();
  assert.equal(finalRow.reviewed_by, 'client');
  assert.equal(finalRow.review_note, 'looks good');
});

test('M3 approval can be switched on; M4 approval cannot be switched off', async () => {
  const { db, customer } = await fixture();
  const m3 = await makeChannel(db, customer, { type: 'PERSONAL_LINK', items: [{ productId: 'p2', maxQty: null }] });
  assert.equal((await getPortal(db, customer, m3.portalId)).requiresApproval, false, 'M3 default: no approval');
  await updatePortal(db, customer, m3.portalId, { requiresApproval: true }, 'admin');
  const s1 = await submitRedemption(db, {}, {
    token: m3.invites[0].token, contact: { name: 'Jane', email: 'jane@example.com' }, shipping: addr(),
    items: [{ productId: 'p2', size: 'OS', qty: 1 }],
  });
  assert.equal(s1.approvalStatus, 'PENDING', 'M3 with the switch on waits like M4');
  await updatePortal(db, customer, m3.portalId, { requiresApproval: false }, 'admin');
  assert.equal((await getPortal(db, customer, m3.portalId)).requiresApproval, false);

  const m4 = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  await updatePortal(db, customer, m4.portalId, { requiresApproval: false }, 'admin');
  assert.equal((await getPortal(db, customer, m4.portalId)).requiresApproval, true, 'input ignored for open portals');
  // A legacy row whose column still says 0 is treated as approval-required by the code.
  await db.prepare('UPDATE redemption_portals SET requires_approval = 0 WHERE id = ?1').bind(m4.portalId).run();
  const sub = await submitRedemption(db, {}, {
    open: m4.openToken, contact: { name: 'A', email: 'a@example.com' }, shipping: addr(),
    items: [{ productId: 'p2', size: 'OS', qty: 1 }],
  });
  assert.equal(sub.approvalStatus, 'PENDING');
  assert.ok(idem());
});

test('the dashboard no longer nets stock from orders (stock has its own endpoint); purchase orders and requisitions are still told apart', async () => {
  const { db, customer } = await fixture();
  const created = await insertLegacyProject(db, { user: customer, title: 'Stock flow' });
  const projectNo = created.projectNo;
  await insertLegacyOrder(db, { orderNo: 'ORD-26-902-01', projectNo, user: customer, channel: 'M1', items: [{ name: 'Hoodie', sku: 'HD-01', quantity: 2, color: 'Black', size: 'S' }] });

  const portal = await makeChannel(db, customer, { name: 'Req', items: [{ productId: 'p1', maxQty: 1 }] });
  await submitRedemption(db, {}, {
    open: portal.openToken, contact: { name: 'Jane', email: 'jane@example.com' }, shipping: addr(),
    items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 1 }],
  });

  const dash = await loadDashboard(db, customer);
  const po = dash.orders.filter((o) => o.kind === 'PURCHASE_ORDER');
  const req = dash.orders.filter((o) => o.kind === 'REQUISITION');
  assert.equal(po.length, 1);
  assert.equal(req.length, 1);
  assert.equal(Object.hasOwn(dash, 'inventory'), false, 'no stock view is built from the order rows any more');
});

test('list payload: progress counts for the campaign cards come with the list query', async () => {
  const { db, customer } = await fixture();
  const { portalId, invites } = await makeChannel(db, customer, { type: 'PERSONAL_LINK', name: 'Cards', items: [{ productId: 'p1', maxQty: 1 }] });
  await db.prepare("UPDATE redemption_invites SET email_status = 'SENT' WHERE id = ?1").bind(invites[0].id).run();
  await db.prepare("UPDATE redemption_invites SET email_status = 'FAILED' WHERE id = ?1").bind(invites[1].id).run();
  const p = (await listPortals(db, customer)).find((x) => x.id === portalId);
  assert.equal(p.inviteCount, 2);
  assert.equal(p.sentCount, 1);
  assert.equal(p.failedCount, 1);
  assert.equal(p.requestCount, 0);
  assert.equal(p.withCyndiCount, 0);
  assert.equal(p.shippedCount, 0);
  assert.equal(p.unitsUsed, 0);
});
test('F-04: a line quantity that is not a whole number of at least 1 is refused with 400 and a per-line message; nothing is reserved and the link is not used up', async () => {
  const { db, customer } = await fixture();
  const { invites } = await makeChannel(db, customer, { type: 'PERSONAL_LINK', name: 'Qty', items: [{ productId: 'p1', maxQty: 5 }] });
  const jane = invites.find((t) => t.name === 'Jane');
  const before = await stockOf(db, 'HD-01-BLK-S');
  const send = (qty, extra = {}) => submitRedemption(db, {}, {
    token: jane.token, contact: { name: 'Jane', email: 'jane@example.com' }, shipping: addr(),
    items: [{ productId: 'p1', colorId: 'blk', size: 'S', ...(qty === undefined ? {} : { qty }) }, ...(extra.more || [])],
  });
  for (const bad of [0, -4, 1.5, 'two', '2', null, undefined, NaN, Infinity, 1e9, true, [2]]) {
    await assert.rejects(() => send(bad), (e) => e.status === 400 && /Line 1: (quantity must be a whole number of at least 1|invalid quantity)/.test(e.message), String(bad));
  }
  await assert.rejects(() => send(1, { more: [{ productId: 'p1', colorId: 'blk', size: 'M', qty: 0 }] }), (e) => e.status === 400 && /Line 2: quantity/.test(e.message), 'the bad line is named');
  assert.deepEqual(await stockOf(db, 'HD-01-BLK-S'), before, 'nothing reserved');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM orders WHERE portal_id IS NOT NULL').first()).n, 0);
  assert.equal((await getPublicRedemption(db, { token: jane.token })).redeemed, false, 'the link is not used up');
  const ok = await send(2);
  assert.equal(ok.approvalStatus, 'NOT_REQUIRED');
  assert.equal((await stockOf(db, 'HD-01-BLK-S')).reserved, before.reserved + 2);
});
test('F-10: Personal / Public link orders retry an order-number collision with a fresh number, and answer 409 TRY_AGAIN when every try collides', async () => {
  const { db, customer } = await fixture();
  const { invites } = await makeChannel(db, customer, { type: 'PERSONAL_LINK', name: 'Burst', items: [{ productId: 'p1', maxQty: 5 }] });
  const realBatch = db.batch.bind(db);
  const collide = () => new Error('D1_ERROR: UNIQUE constraint failed: orders.order_no: SQLITE_CONSTRAINT');
  const input = (t) => ({ token: t.token, contact: { name: t.name, email: `${t.name}@example.com` }, shipping: addr(), items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 1 }] });
  let calls = 0;
  db.batch = async (stmts) => { if (++calls <= 8) throw collide(); return realBatch(stmts); };
  const ok = await submitRedemption(db, {}, input(invites[0]));
  assert.ok(ok.orderNo);
  assert.equal(calls, 9);
  db.batch = async () => { throw collide(); };
  await assert.rejects(() => submitRedemption(db, {}, input(invites[1])), (e) => e.status === 409 && e.code === 'TRY_AGAIN');
  db.batch = realBatch;
  assert.equal((await getPublicRedemption(db, { token: invites[1].token })).redeemed, false, 'the link is still usable');
});
test('R02 personal link: a retry with the same key and the same choice returns the saved order with its lines and address', async () => {
  const { db, customer } = await fixture();
  const ch = await makeChannel(db, customer, { type: 'PERSONAL_LINK' });
  const jane = ch.invites.find((i) => i.email === 'jane@example.com') || ch.invites[0];
  const k = idem();
  const body = { token: jane.token, contact: { name: 'Jane' }, shipping: addr(), items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 1 }], idemKey: k };
  const first = await submitRedemption(db, {}, body);
  const again = await submitRedemption(db, {}, body);
  assert.equal(again.replayed, true);
  assert.equal(again.orderNo, first.orderNo);
  assert.deepEqual(again.lines.map((l) => [l.name, l.colorName, l.size, l.quantity]), [['Hoodie', 'Black', 'S', 1]]);
  assert.equal(again.address.address1, '1 Broadway');
});
test('R02 personal link: the same key with another size, quantity or address is a 409 REQUEST_CONFLICT showing the saved order; nothing else is reserved', async () => {
  const { db, customer } = await fixture();
  const ch = await makeChannel(db, customer, { type: 'PERSONAL_LINK' });
  const jane = ch.invites[0];
  const k = idem();
  const first = await submitRedemption(db, {}, { token: jane.token, contact: { name: 'Jane' }, shipping: addr(), items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 1 }], idemKey: k });
  const retry = { token: jane.token, contact: { name: 'Jane' }, shipping: addr({ address1: '9 Elsewhere Lane', city: 'Boston', state: 'MA' }), items: [{ productId: 'p1', colorId: 'blk', size: 'M', qty: 2 }], idemKey: k };
  await assert.rejects(() => submitRedemption(db, {}, retry), (e) => {
    assert.equal(e.status, 409);
    assert.equal(e.code, 'REQUEST_CONFLICT');
    assert.equal(e.saved.orderNo, first.orderNo);
    assert.deepEqual(e.saved.lines.map((l) => [l.size, l.quantity]), [['S', 1]]);
    assert.equal(e.saved.address.address1, '1 Broadway');
    return true;
  });
  await assert.rejects(() => submitRedemption(db, {}, { ...retry, shipping: addr() }), (e) => e.code === 'REQUEST_CONFLICT', 'only the choice changed');
  await assert.rejects(() => submitRedemption(db, {}, { ...retry, items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 1 }] }), (e) => e.code === 'REQUEST_CONFLICT', 'only the address changed');
  assert.deepEqual({ ...(await stockOf(db, 'HD-01-BLK-S')) }, { available: 4, reserved: 1 });
  assert.deepEqual({ ...(await stockOf(db, 'HD-01-BLK-M')) }, { available: 2, reserved: 0 });
});
test('R02 public link: the same key with another choice is a 409 REQUEST_CONFLICT; another portal with that key finds nothing', async () => {
  const { db, customer } = await fixture();
  const a = await makeChannel(db, customer, { type: 'OPEN_PORTAL' });
  const b = await makeChannel(db, customer, { type: 'OPEN_PORTAL' });
  const k = idem();
  const mine = { open: a.openToken, contact: { name: 'Ann', email: 'ann@example.test' }, shipping: addr({ email: 'ann@example.test' }), items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 1 }], idemKey: k };
  const first = await submitRedemption(db, {}, mine);
  const same = await submitRedemption(db, {}, mine);
  assert.equal(same.replayed, true);
  assert.equal(same.lines[0].quantity, 1);
  await assert.rejects(() => submitRedemption(db, {}, { ...mine, items: [{ productId: 'p1', colorId: 'blk', size: 'M', qty: 2 }], shipping: addr({ email: 'ann@example.test', address1: '5 New Street' }) }),
    (e) => e.status === 409 && e.code === 'REQUEST_CONFLICT' && e.saved.orderNo === first.orderNo && e.saved.lines[0].size === 'S');
  assert.deepEqual({ ...(await stockOf(db, 'HD-01-BLK-M')) }, { available: 2, reserved: 0 });
  // the key of another portal is not a replay here: it makes its own order and shows nothing of the first one
  const other = await submitRedemption(db, {}, { ...mine, open: b.openToken, contact: { name: 'Bo', email: 'bo@example.test' }, shipping: addr({ email: 'bo@example.test', address1: '2 Other Road' }), items: [{ productId: 'p2', size: 'OS', qty: 1 }] });
  assert.notEqual(other.replayed, true);
  assert.notEqual(other.orderNo, first.orderNo);
  assert.equal(JSON.stringify(other).includes('1 Broadway'), false);
});
