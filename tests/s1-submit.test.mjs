// S1 engine behaviour: claims, races, idempotency, one order per e-mail, cap, TEST channels, expiry,
// captcha, throttle, state machine, activation checks, ownership. Run: node --test tests/s1-submit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearTestData, createPortal, requestEmailCode, expirePending, getPortal, getPublicRedemption, importInvites, getInviteTokens,
  listInvites, listPendingApprovals, markInvitesSent, reviewRedemptionOrder, rotateOpenToken, setPortalItems,
  trackRedemption, updatePortal, PORTAL_TRANSITIONS, adminSetPortalStatus,
} from '../functions/_lib/redemption.js';
import { throttleHit, THROTTLE_LIMITS } from '../functions/_lib/public-guard.js';
import { addr, count, fixture, idem, makeChannel, stockOf, submitRedemption } from './helpers/redemption-fixture.mjs';

const P1S = { productId: 'p1', colorId: 'blk', size: 'S', qty: 1 };
const P2 = { productId: 'p2', size: 'OS', qty: 1 };
const submitOpen = (db, env, open, email, items = [P2], extra = {}) => submitRedemption(db, env, {
  open, contact: { name: 'Alex', email }, shipping: addr({ email }), items, ...extra,
});
const submitLink = (db, token, extra = {}, items = [P1S]) => submitRedemption(db, {}, {
  token, contact: { name: 'Jane', email: 'jane@example.com' }, shipping: addr(), items, ...extra,
});
const KEYS = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };

// ---------------- claims, races, idempotency ----------------

test('race: two concurrent submits of one personal link produce exactly one order, one claim, one reservation', async () => {
  const { db, customer } = await fixture();
  const { invites } = await makeChannel(db, customer, { type: 'PERSONAL_LINK', items: [{ productId: 'p1', maxQty: null }] });
  const link = invites[0];
  const results = await Promise.allSettled([submitLink(db, link.token, { idemKey: idem() }), submitLink(db, link.token, { idemKey: idem() })]);
  const ok = results.filter((r) => r.status === 'fulfilled');
  const bad = results.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].reason.status, 409);
  assert.equal(bad[0].reason.code, 'ALREADY_REDEEMED');
  assert.equal(await count(db, 'orders', "source_type = 'PERSONAL_LINK'"), 1, 'no orphan order');
  assert.equal(await count(db, 'redemption_claims'), 1);
  assert.equal(await count(db, 'order_stock_lines'), 1);
  const stock = await stockOf(db, 'HD-01-BLK-S');
  assert.equal(stock.available, 4);
  assert.equal(stock.reserved, 1, 'stock reserved once, never twice');
  assert.equal(await count(db, 'batch_guard'), 0);
});

test('idempotency: the same idemKey returns the same order, replayed, stock reserved once (also concurrently)', async () => {
  const { db, customer } = await fixture();
  const { openToken } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const key = idem();
  const [a, b] = await Promise.all([submitOpen(db, {}, openToken, 'a@example.com', [P2], { idemKey: key }),
    submitOpen(db, {}, openToken, 'a@example.com', [P2], { idemKey: key })]);
  assert.equal(a.orderNo, b.orderNo);
  assert.equal([a, b].filter((r) => r.replayed).length, 1);
  assert.equal(a.trackToken, b.trackToken);
  const again = await submitOpen(db, {}, openToken, 'a@example.com', [P2], { idemKey: key });
  assert.equal(again.replayed, true);
  assert.equal(again.orderNo, a.orderNo);
  assert.equal((await stockOf(db, 'CP-02-OS')).reserved, 1);
  assert.equal(await count(db, 'orders'), 1);
  // A different key from a different person is a different request.
  await submitOpen(db, {}, openToken, 'b@example.com', [P2], { idemKey: idem() });
  assert.equal(await count(db, 'orders'), 2);
  await assert.rejects(() => submitOpen(db, {}, openToken, 'c@example.com', [P2], { idemKey: 'short' }), (e) => e.status === 400);
});

test('idempotency: a personal-link double click with the same key replays instead of failing', async () => {
  const { db, customer } = await fixture();
  const { invites } = await makeChannel(db, customer, { type: 'PERSONAL_LINK', items: [{ productId: 'p1', maxQty: null }] });
  const key = idem();
  const first = await submitLink(db, invites[0].token, { idemKey: key });
  const second = await submitLink(db, invites[0].token, { idemKey: key });
  assert.equal(second.replayed, true);
  assert.equal(second.orderNo, first.orderNo);
  await assert.rejects(() => submitLink(db, invites[0].token, { idemKey: idem() }), (e) => e.code === 'ALREADY_REDEEMED');
});

test('one order per e-mail on the open link; freed again after reject; env switch turns it off', async () => {
  const { db, customer } = await fixture();
  const { openToken } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const first = await submitOpen(db, {}, openToken, 'Alex@Example.com');
  await assert.rejects(() => submitOpen(db, {}, openToken, 'alex@example.com'), (e) => e.status === 409 && e.code === 'EMAIL_USED');
  await assert.rejects(() => submitOpen(db, {}, openToken, '  ALEX@EXAMPLE.COM '), (e) => e.code === 'EMAIL_USED');
  assert.equal(await count(db, 'orders'), 1, 'nothing was written by the refused submits');
  assert.equal((await stockOf(db, 'CP-02-OS')).reserved, 1);
  // Another address is fine.
  await submitOpen(db, {}, openToken, 'other@example.com');
  // Rejecting the first order frees the address in the same batch.
  await reviewRedemptionOrder(db, first.orderNo, 'REJECT', 'admin', 'no');
  assert.equal((await db.prepare('SELECT counts FROM redemption_claims WHERE order_no=?1').bind(first.orderNo).first()).counts, 0);
  const again = await submitOpen(db, {}, openToken, 'alex@example.com');
  assert.notEqual(again.orderNo, first.orderNo);
  // C-6 is open: the owner can switch the rule off with an env value.
  await submitOpen(db, { REDEEM_ONE_ORDER_PER_EMAIL: '0' }, openToken, 'alex@example.com');
  assert.equal(await count(db, 'redemption_claims', 'email_norm IS NULL'), 1);
});

test('approve and reject racing: only one wins, the claim stays consistent', async () => {
  const { db, customer } = await fixture();
  const { openToken } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const o = await submitOpen(db, {}, openToken, 'a@example.com');
  const res = await Promise.allSettled([
    reviewRedemptionOrder(db, o.orderNo, 'APPROVE', 'admin'),
    reviewRedemptionOrder(db, o.orderNo, 'REJECT', 'admin'),
  ]);
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
  const row = await db.prepare('SELECT approval_status FROM orders WHERE order_no=?1').bind(o.orderNo).first();
  const claim = await db.prepare('SELECT counts FROM redemption_claims WHERE order_no=?1').bind(o.orderNo).first();
  const stock = await stockOf(db, 'CP-02-OS');
  if (row.approval_status === 'APPROVED') {
    assert.equal(claim.counts, 1, 'an approved order keeps its claim');
    assert.equal(stock.reserved, 1);
  } else {
    assert.equal(row.approval_status, 'REJECTED');
    assert.equal(claim.counts, 0);
    assert.equal(stock.reserved, 0);
    assert.equal(stock.available, 10);
  }
  // The loser of a sequential race changes nothing either.
  await assert.rejects(() => reviewRedemptionOrder(db, o.orderNo, 'REJECT', 'admin'), (e) => e.status === 404);
});

test('total cap: the order over the cap is refused with no order, no claim, no stock movement', async () => {
  const { db, customer } = await fixture();
  const { portalId, openToken } = await makeChannel(db, customer, { maxTotalOrders: 2, items: [{ productId: 'p2', maxQty: null }] });
  const a = await submitOpen(db, {}, openToken, 'a@example.com');
  await submitOpen(db, {}, openToken, 'b@example.com');
  const before = await stockOf(db, 'CP-02-OS');
  await assert.rejects(() => submitOpen(db, {}, openToken, 'c@example.com'), (e) => e.status === 409 && e.code === 'CAP_REACHED');
  assert.deepEqual(await stockOf(db, 'CP-02-OS'), before);
  assert.equal(await count(db, 'orders'), 2);
  assert.equal(await count(db, 'redemption_claims'), 2);
  assert.equal(await count(db, 'inventory_movements', "type = 'reserve'"), 2);
  // A rejected order gives its place back.
  await reviewRedemptionOrder(db, a.orderNo, 'REJECT', 'admin');
  await submitOpen(db, {}, openToken, 'c@example.com');
  assert.equal((await getPortal(db, customer, portalId)).liveOrderCount, 2);
  // The cap is validated.
  for (const bad of [0, -1, 1.5, 'x', 1e9]) {
    await assert.rejects(() => updatePortal(db, customer, portalId, { maxTotalOrders: bad }, 'admin'), (e) => e.status === 400, String(bad));
  }
  await updatePortal(db, customer, portalId, { maxTotalOrders: null }, 'admin');
  assert.equal((await getPortal(db, customer, portalId)).maxTotalOrders, null);
});

test('stock: untracked lines and short stock refuse the order without moving anything; no stock numbers leak', async () => {
  const { db, customer } = await fixture();
  const { openToken, portalId } = await makeChannel(db, customer, {
    items: [{ productId: 'p1', maxQty: null }, { productId: 'p3', maxQty: null }],
  });
  // The Public link limits one request to 5 items by default; raise it so the stock check below is what refuses.
  await updatePortal(db, customer, portalId, { maxUnitsPerOrder: 100 }, 'admin');
  const view = await getPublicRedemption(db, { open: openToken });
  const p3 = view.products.find((p) => p.id === 'p3');
  assert.deepEqual(Object.keys(p3.variants[0]).sort(), ['colorHex', 'colorId', 'colorName', 'size'], 'a variant with no stock record looks like any other');
  const p1 = view.products.find((p) => p.id === 'p1');
  assert.deepEqual(p1.variants.map((v) => v.size), ['S', 'M']);
  assert.doesNotMatch(JSON.stringify(view), /"(\w*stock\w*|avail\w*|reserved|maxSelectable|orderableMax|soldOut)"\s*:/i);

  await assert.rejects(() => submitOpen(db, {}, openToken, 'a@example.com', [{ productId: 'p3', size: 'OS', qty: 1 }]),
    (e) => e.status === 409 && e.code === 'UNAVAILABLE' && !JSON.stringify(e.shortages).match(/\d/));
  let shortage;
  await assert.rejects(() => submitOpen(db, {}, openToken, 'a@example.com', [{ ...P1S, qty: 9 }]), (e) => { shortage = e; return e.status === 409 && e.code === 'UNAVAILABLE'; });
  assert.equal(shortage.message, 'Some items are not available right now. Please review your choice.');
  assert.deepEqual(Object.keys(shortage.shortages[0]).sort(), ['colorName', 'name', 'size'], 'names only, no numbers');
  assert.doesNotMatch(shortage.message, /\d/);
  assert.equal(await count(db, 'orders'), 0);
  assert.equal((await stockOf(db, 'HD-01-BLK-S')).reserved, 0);
});

test('no prices anywhere in the public payloads; order total is 0', async () => {
  const { db, customer } = await fixture();
  const { openToken } = await makeChannel(db, customer);
  const view = await getPublicRedemption(db, { open: openToken });
  assert.doesNotMatch(JSON.stringify(view), /price|tier|unitPrice|lineTotal|total/i);
  const o = await submitOpen(db, {}, openToken, 'a@example.com');
  const row = await db.prepare('SELECT total, items_json FROM orders WHERE order_no=?1').bind(o.orderNo).first();
  assert.equal(row.total, 0);
  const pending = await listPendingApprovals(db);
  assert.equal(pending[0].total, 0);
  assert.ok(pending[0].items.every((i) => i.unitPrice === 0 && i.lineTotal === 0));
});

// ---------------- TEST channel ----------------

test('TEST channel: orders are is_test, reserve nothing, free the e-mail rule, then clear-test-data and go live', async () => {
  const { db, sqlite, customer } = await fixture();
  const { portalId, openToken } = await makeChannel(db, customer, { status: 'TEST', items: [{ productId: 'p2', maxQty: null }] });
  await updatePortal(db, customer, portalId, { maxUnitsPerOrder: 100 }, 'admin');
  const view = await getPublicRedemption(db, { open: openToken });
  assert.equal(view.portal.test, true);
  const before = await stockOf(db, 'CP-02-OS');
  const t1 = await submitOpen(db, {}, openToken, 'tester@example.com');
  const t2 = await submitOpen(db, {}, openToken, 'tester@example.com'); // testers can reuse an address
  assert.equal(t1.isTest, true);
  assert.deepEqual(await stockOf(db, 'CP-02-OS'), before, 'TEST never touches stock');
  assert.equal(await count(db, 'order_stock_lines'), 0);
  assert.equal(await count(db, 'inventory_movements', "type = 'reserve'"), 0);
  assert.equal(await count(db, 'orders', 'is_test = 1'), 2);
  assert.equal(await count(db, 'redemption_claims', 'counts = 0'), 2, 'test claims never count against caps or e-mails');
  // Availability is still validated in TEST.
  await assert.rejects(() => submitOpen(db, {}, openToken, 'x@example.com', [{ ...P2, qty: 11 }]), (e) => e.code === 'UNAVAILABLE');
  // The approval flow can be practised, without any stock effect.
  assert.equal((await listPendingApprovals(db)).filter((p) => p.isTest).length, 2);
  await reviewRedemptionOrder(db, t1.orderNo, 'APPROVE', 'client', '', { role: 'client', customerId: '1' });
  await reviewRedemptionOrder(db, t2.orderNo, 'REJECT', 'client', '', { role: 'client', customerId: '1' });
  assert.deepEqual(await stockOf(db, 'CP-02-OS'), before);

  // Going live is blocked until the test data is gone.
  await assert.rejects(() => updatePortal(db, customer, portalId, { status: 'ACTIVE' }, 'admin', KEYS), (e) => e.code === 'TEST_DATA_PRESENT');
  const cleared = await clearTestData(db, customer, portalId, 'admin');
  assert.equal(cleared.removedOrders, 2);
  assert.equal(cleared.removedClaims, 2);
  assert.equal(await count(db, 'orders'), 0);
  assert.equal(await count(db, 'redemption_claims'), 0);
  await updatePortal(db, customer, portalId, { status: 'ACTIVE' }, 'admin', KEYS);
  assert.equal((await getPortal(db, customer, portalId)).status, 'ACTIVE');
  // Once live, test data can no longer be cleared (nothing to protect it from a real-order wipe).
  await assert.rejects(() => clearTestData(db, customer, portalId, 'admin'), (e) => e.code === 'NOT_IN_TEST');
  const real = await submitOpen(db, {}, openToken, 'tester@example.com');
  assert.equal(real.isTest, false);
  assert.equal((await stockOf(db, 'CP-02-OS')).reserved, 1);
  assert.ok(sqlite);
});

test('clear test data: only test rows go; real orders stay; a link used in a test gets a NEW token', async () => {
  const { db, sqlite, customer } = await fixture();
  const { portalId, invites } = await makeChannel(db, customer, {
    type: 'PERSONAL_LINK', status: 'TEST', items: [{ productId: 'p1', maxQty: null }],
    invites: [{ name: 'Jane', email: 'jane@example.com' }, { name: 'John', email: 'john@example.com' }],
  });
  const oldToken = invites[0].token;
  await submitLink(db, oldToken);
  // A test invite added while TEST.
  await importInvites(db, customer, portalId, [{ name: 'Tess', email: 'tess@example.com' }], 'admin');
  assert.equal((await listInvites(db, customer, portalId)).filter((i) => i.isTest).length, 1);
  // A real order on the same portal (forced by SQL: the channel went live and back is impossible, so simulate).
  sqlite.prepare(`INSERT INTO orders (order_no,customer_id,customer_name,customer_email,items_json,item_count,total,status,created_at,status_updated_at,portal_id,is_test)
    VALUES ('RDM-99999',1,'Real','real@example.com','[]',1,0,'processing','2026-01-01','2026-01-01',?1,0)`.replace('?1', `'${portalId}'`)).run();
  const res = await clearTestData(db, customer, portalId, 'admin');
  assert.equal(res.removedOrders, 1);
  assert.equal(res.resetInvites, 1);
  assert.equal(res.removedInvites, 1);
  assert.equal(await count(db, 'orders', "order_no = 'RDM-99999'"), 1, 'the real order is untouched');
  const tokens = await getInviteTokens(db, customer, portalId);
  assert.equal(tokens.length, 2);
  assert.ok(!tokens.some((t) => t.token === oldToken), 'the token used in the test is never reused');
  assert.ok(tokens.every((t) => !t.redeemed));
  await assert.rejects(() => getPublicRedemption(db, { token: oldToken }), (e) => e.status === 404);
  const reset = (await listInvites(db, customer, portalId)).find((i) => i.name === 'Jane');
  assert.equal(reset.emailStatus, 'PENDING');
  assert.equal(reset.orderId, '');
});

// ---------------- expiry ----------------

test('expiry: an overdue approval is rejected by the sweep, stock released, e-mail freed; NULL never expires', async () => {
  const { db, sqlite, customer } = await fixture();
  const { openToken } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const a = await submitOpen(db, {}, openToken, 'a@example.com');
  const b = await submitOpen(db, {}, openToken, 'b@example.com');
  const c = await submitOpen(db, {}, openToken, 'c@example.com');
  const d14 = await db.prepare('SELECT pending_expires_at FROM orders WHERE order_no=?1').bind(a.orderNo).first();
  assert.ok(Date.parse(d14.pending_expires_at) > Date.now() + 6 * 86400000 && Date.parse(d14.pending_expires_at) < Date.now() + 8 * 86400000, 'default 7 days');
  sqlite.prepare("UPDATE orders SET pending_expires_at = '2020-01-01T00:00:00.000Z' WHERE order_no = ?").run(a.orderNo);
  sqlite.prepare("UPDATE orders SET pending_expires_at = NULL WHERE order_no = ?").run(b.orderNo); // legacy row
  sqlite.prepare("UPDATE orders SET pending_expires_at = '2020-01-01T00:00:00.000Z', approval_status = 'APPROVED' WHERE order_no = ?").run(c.orderNo);
  const queue = await listPendingApprovals(db, '1');
  assert.deepEqual(queue.map((q) => q.orderNo), [b.orderNo]);
  const row = await db.prepare('SELECT status, approval_status, reviewed_by FROM orders WHERE order_no=?1').bind(a.orderNo).first();
  assert.equal(row.approval_status, 'REJECTED');
  assert.equal(row.status, 'cancelled');
  assert.equal(row.reviewed_by, 'System (expired)');
  assert.equal((await stockOf(db, 'CP-02-OS')).reserved, 2, 'only the expired order released its unit');
  assert.equal((await db.prepare('SELECT counts FROM redemption_claims WHERE order_no=?1').bind(a.orderNo).first()).counts, 0);
  const audit = await db.prepare("SELECT actor_kind, action, client_id FROM audit_log WHERE entity_id=?1 AND action='order.expire'").bind(a.orderNo).first();
  assert.deepEqual({ ...audit }, { actor_kind: 'system', action: 'order.expire', client_id: 7 });
  await submitOpen(db, {}, openToken, 'a@example.com'); // address is free again
  assert.deepEqual(await expirePending(db, {}, {}), { expired: 0 }, 'nothing left to expire');
  assert.equal((await db.prepare('SELECT approval_status FROM orders WHERE order_no=?1').bind(c.orderNo).first()).approval_status, 'APPROVED', 'approved orders never expire');
});

test('expiry also runs when a new submit reaches the portal, and honours REDEEM_PENDING_DAYS', async () => {
  const { db, sqlite, customer } = await fixture();
  const { openToken } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  // A campaign made before the hold time was chosen by its creator (no hold_hours) keeps REDEEM_PENDING_DAYS.
  sqlite.prepare('UPDATE redemption_portals SET hold_hours = NULL').run();
  const a = await submitOpen(db, { REDEEM_PENDING_DAYS: '2' }, openToken, 'a@example.com');
  const exp = await db.prepare('SELECT pending_expires_at FROM orders WHERE order_no=?1').bind(a.orderNo).first();
  const days = (Date.parse(exp.pending_expires_at) - Date.now()) / 86400000;
  assert.ok(days > 1.9 && days < 2.1);
  sqlite.prepare("UPDATE orders SET pending_expires_at = '2020-01-01T00:00:00.000Z' WHERE order_no = ?").run(a.orderNo);
  await submitOpen(db, {}, openToken, 'b@example.com');
  assert.equal((await db.prepare('SELECT approval_status FROM orders WHERE order_no=?1').bind(a.orderNo).first()).approval_status, 'REJECTED');
});

// ---------------- captcha and throttle ----------------

test('captcha: mandatory at the code step for every Public link (legacy ones too); a submit needs the ticket; replay skips both', async () => {
  const { db, customer } = await fixture();
  const { openToken, portalId } = await makeChannel(db, customer, { captcha: true, items: [{ productId: 'p2', maxQty: null }] });
  const ok = async () => ({ ok: true, json: async () => ({ success: true }) });
  const fail = async () => ({ ok: true, json: async () => ({ success: false }) });
  const down = async () => { throw new Error('offline'); };
  const MAIL = { ...KEYS, REDEEM_MAIL_MODE: 'log' };
  const code = (env, extra) => requestEmailCode(db, env, { open: openToken, email: 'a@example.com', ip: '203.0.113.9', ...extra });
  const view = await getPublicRedemption(db, { open: openToken }, KEYS);
  assert.deepEqual(view.captcha, { siteKey: KEYS.TURNSTILE_SITE_KEY });
  assert.equal(view.captchaUnavailable, false);
  const none = await getPublicRedemption(db, { open: openToken }, {});
  assert.equal(none.captcha, null, 'no keys -> no widget');
  assert.equal(none.captchaUnavailable, true, 'the page shows a friendly message instead of a broken form');
  await assert.rejects(() => code(MAIL, { fetchImpl: ok }), (e) => e.status === 400 && e.code === 'CAPTCHA_REQUIRED');
  await assert.rejects(() => code(MAIL, { captchaToken: 'bad', fetchImpl: fail }), (e) => e.status === 400 && e.code === 'CAPTCHA_FAILED');
  await assert.rejects(() => code(MAIL, { captchaToken: 'x', fetchImpl: down }), (e) => e.status === 503 && e.code === 'CAPTCHA_UNAVAILABLE');
  await assert.rejects(() => code({ REDEEM_MAIL_MODE: 'log' }, { captchaToken: 'x', fetchImpl: ok }), (e) => e.status === 503 && e.code === 'CAPTCHA_UNAVAILABLE');
  assert.equal(await count(db, 'redemption_email_checks'), 0, 'every refused attempt wrote nothing');
  assert.equal(await count(db, 'orders'), 0);
  await assert.rejects(() => submitOpen(db, KEYS, openToken, 'a@example.com', [P2], { ticket: null }), (e) => e.status === 403 && e.code === 'TICKET_INVALID');
  const key = idem();
  const first = await submitOpen(db, KEYS, openToken, 'a@example.com', [P2], { idemKey: key });
  assert.equal(first.replayed, undefined);
  const replay = await submitOpen(db, KEYS, openToken, 'a@example.com', [P2], { ticket: null, idemKey: key });
  assert.equal(replay.replayed, true, 'a replay needs neither a captcha nor a new ticket');
  // A legacy campaign with captcha_required = 0 still needs the captcha at the code step.
  await db.prepare('UPDATE redemption_portals SET captcha_required = 0 WHERE id = ?1').bind(portalId).run();
  assert.equal((await getPortal(db, customer, portalId)).captchaRequired, true, 'forced on read');
  await assert.rejects(() => code(MAIL, { email: 'z@example.com', fetchImpl: ok }), (e) => e.status === 400 && e.code === 'CAPTCHA_REQUIRED');
  assert.deepEqual({ ...(await code(MAIL, { email: 'z@example.com', captchaToken: 'good', fetchImpl: ok })) }, { ok: true, resendAfter: 60 });
});
test('per-portal throttle: the 61st submission in an hour is refused; a broken throttle table fails closed', async () => {
  const { db, sqlite, customer } = await fixture();
  const { portalId, openToken } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  for (let i = 0; i < THROTTLE_LIMITS.portalHour.limit; i++) await throttleHit(db, `portal:${portalId}`, THROTTLE_LIMITS.portalHour);
  await assert.rejects(() => submitOpen(db, {}, openToken, 'a@example.com'), (e) => e.status === 429 && e.code === 'RATE_LIMITED' && e.retryAfter >= 1);
  assert.equal(await count(db, 'orders'), 0);
  sqlite.exec('DROP TABLE redemption_throttle');
  await assert.rejects(() => submitOpen(db, {}, openToken, 'a@example.com'), (e) => e.status === 503 && e.code === 'THROTTLE_UNAVAILABLE');
  assert.equal(await count(db, 'orders'), 0);
});

test('countries: a per-portal subset is enforced on submit and listed on the page; unknown codes are refused', async () => {
  const { db, customer } = await fixture();
  const { openToken, portalId } = await makeChannel(db, customer, { countries: ['US', 'CA'], items: [{ productId: 'p2', maxQty: null }] });
  const view = await getPublicRedemption(db, { open: openToken });
  assert.deepEqual(view.countries.map((c) => c.code), ['CA', 'US']);
  await assert.rejects(() => submitRedemption(db, {}, {
    open: openToken, contact: { name: 'A', email: 'a@example.com' }, shipping: addr({ countryCode: 'DE' }), items: [P2],
  }), /valid delivery country/);
  await submitRedemption(db, {}, {
    open: openToken, contact: { name: 'A', email: 'a@example.com' }, shipping: addr({ countryCode: 'CA' }), items: [P2],
  });
  await assert.rejects(() => updatePortal(db, customer, portalId, { countries: ['XX'] }, 'admin'), (e) => e.status === 400);
  await updatePortal(db, customer, portalId, { countries: [] }, 'admin');
  assert.equal((await getPublicRedemption(db, { open: openToken })).countries.length, 48, 'empty = the built-in list');
  await assert.rejects(() => createPortal(db, customer, { type: 'OPEN_PORTAL', countries: 'US' }, 'admin'), (e) => e.status === 400);
});

// ---------------- state machine, activation, rotation, ownership ----------------

test('channel state machine: allowed edges only, each a conditional update; CLOSED is final; ARCHIVED reads as CLOSED', async () => {
  assert.deepEqual(PORTAL_TRANSITIONS.DRAFT, ['TEST', 'ACTIVE', 'CLOSED']);
  assert.ok(!PORTAL_TRANSITIONS.DRAFT.includes('PAUSED'));
  assert.ok(!PORTAL_TRANSITIONS.TEST.includes('PAUSED'));
  const { db, customer } = await fixture();
  const m3 = await createPortal(db, customer, { type: 'PERSONAL_LINK', name: 'm3' }, 'admin');
  await setPortalItems(db, customer, m3.portalId, [{ productId: 'p2', maxQty: null }]);
  const go = (to) => updatePortal(db, customer, m3.portalId, { status: to }, 'admin', {});
  const status = async () => (await getPortal(db, customer, m3.portalId)).status;
  await assert.rejects(() => go('PAUSED'), (e) => e.status === 409 && e.code === 'INVALID_TRANSITION', 'DRAFT -> PAUSED would skip the first-activation checks');
  await go('TEST');
  await assert.rejects(() => go('PAUSED'), (e) => e.code === 'INVALID_TRANSITION');
  await assert.rejects(() => go('DRAFT'), (e) => e.code === 'INVALID_TRANSITION');
  await go('ACTIVE');
  await go('PAUSED');
  await go('ACTIVE');
  await go('ACTIVE'); // same state: no-op
  assert.equal(await status(), 'ACTIVE');
  await go('CLOSED');
  await assert.rejects(() => go('ACTIVE'), (e) => e.code === 'INVALID_TRANSITION');
  await assert.rejects(() => go('NOPE'), (e) => e.status === 400);
  assert.equal(await status(), 'CLOSED');
  // The old value ARCHIVED is read as CLOSED, without rewriting the row.
  const old = await createPortal(db, customer, { type: 'PERSONAL_LINK', name: 'old' }, 'admin');
  await db.prepare("UPDATE redemption_portals SET status = 'ARCHIVED' WHERE id = ?1").bind(old.portalId).run();
  assert.equal((await getPortal(db, customer, old.portalId)).status, 'CLOSED');
  await assert.rejects(() => updatePortal(db, customer, old.portalId, { status: 'ACTIVE' }, 'admin', {}), (e) => e.code === 'INVALID_TRANSITION');
  // New channels are always DRAFT, never the old column default.
  assert.equal((await db.prepare('SELECT status FROM redemption_portals WHERE id=?1').bind(m3.portalId).first()).status, 'CLOSED');
});

test('activation checks: items, a stock row for every variant (listed), captcha keys for a new open link', async () => {
  const { db, sqlite, customer } = await fixture();
  const m4 = await createPortal(db, customer, { type: 'OPEN_PORTAL', name: 'Open' }, 'admin');
  const go = (to, env = {}) => updatePortal(db, customer, m4.portalId, { status: to }, 'admin', env);
  await assert.rejects(() => go('TEST', KEYS), (e) => e.code === 'NO_ITEMS');
  await setPortalItems(db, customer, m4.portalId, [{ productId: 'p1', maxQty: null }, { productId: 'p3', maxQty: null }]);
  await assert.rejects(() => go('ACTIVE', KEYS), (e) => {
    assert.equal(e.status, 409);
    assert.equal(e.code, 'MISSING_STOCK_ROWS');
    assert.deepEqual(e.details.map((d) => d.name), ['Tote (no stock row)']);
    return true;
  });
  await assert.rejects(() => go('TEST', KEYS), (e) => e.code === 'MISSING_STOCK_ROWS', 'TEST needs them too');
  sqlite.prepare("INSERT INTO inventory VALUES ('TB-03-OS','p3','','OS',3,0,0,0,NULL,'admin','2026-01-01','2026-01-01')").run();
  await assert.rejects(() => go('ACTIVE', {}), (e) => e.code === 'CAPTCHA_NOT_CONFIGURED');
  await assert.rejects(() => go('ACTIVE', { TURNSTILE_SITE_KEY: 'only-site-key' }), (e) => e.code === 'CAPTCHA_NOT_CONFIGURED');
  assert.equal((await getPortal(db, customer, m4.portalId)).status, 'DRAFT', 'every refusal left the channel in DRAFT');
  await go('ACTIVE', KEYS);
  const row = await db.prepare('SELECT status, captcha_required, requires_approval FROM redemption_portals WHERE id=?1').bind(m4.portalId).first();
  assert.deepEqual({ ...row }, { status: 'ACTIVE', captcha_required: 1, requires_approval: 1 });
  // A variant whose colour has no id can never have a stock row.
  sqlite.prepare(`INSERT INTO showcase_products VALUES ('p4','apparel','X-4','No colour id','','[{"name":"Red"}]','["S"]','[]',40,'2026-01-01')`).run();
  const m3 = await createPortal(db, customer, { type: 'PERSONAL_LINK', name: 'm3' }, 'admin');
  await setPortalItems(db, customer, m3.portalId, [{ productId: 'p4', maxQty: null }]);
  // A personal-links campaign needs at least one variant with a stock row (this one has none), an open link needs every variant.
  await assert.rejects(() => updatePortal(db, customer, m3.portalId, { status: 'ACTIVE' }, 'admin', {}), (e) => e.code === 'NO_STOCK_ROWS');
});

test('resume (PAUSED -> ACTIVE) needs stock rows only: a live open portal without captcha keys can pause and resume', async () => {
  const { db, customer } = await fixture();
  const { portalId } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] }); // ACTIVE, captcha_required 0, like HRT
  await updatePortal(db, customer, portalId, { status: 'PAUSED' }, 'admin', {});
  await updatePortal(db, customer, portalId, { status: 'ACTIVE' }, 'admin', {});
  assert.equal((await getPortal(db, customer, portalId)).status, 'ACTIVE');
  // ...but resume is refused when a variant lost its stock row meanwhile.
  await updatePortal(db, customer, portalId, { status: 'PAUSED' }, 'admin', {});
  await db.prepare("DELETE FROM inventory WHERE sku = 'CP-02-OS'").run();
  await assert.rejects(() => updatePortal(db, customer, portalId, { status: 'ACTIVE' }, 'admin', {}), (e) => e.code === 'MISSING_STOCK_ROWS');
});

test('open link: rotation kills the old link at once; a legacy portal without a token gets one lazily; slugs no longer resolve', async () => {
  const { db, sqlite, customer } = await fixture();
  const { portalId, openToken } = await makeChannel(db, customer);
  assert.ok(await getPublicRedemption(db, { open: openToken }));
  const rotated = await rotateOpenToken(db, customer, portalId, 'admin');
  assert.notEqual(rotated.openToken, openToken);
  await assert.rejects(() => getPublicRedemption(db, { open: openToken }), (e) => e.status === 404);
  assert.ok(await getPublicRedemption(db, { open: rotated.openToken }));
  const m3 = await createPortal(db, customer, { type: 'PERSONAL_LINK', name: 'm3' }, 'admin');
  await assert.rejects(() => rotateOpenToken(db, customer, m3.portalId, 'admin'), (e) => e.status === 409);
  // Legacy open portal: no token yet (migration part C not pasted) -> created on first read by the owner.
  const ts = '2026-01-01T00:00:00.000Z';
  sqlite.prepare(`INSERT INTO redemption_portals (id,customer_id,name,type,slug,status,created_by,created_at,updated_at)
    VALUES ('PT-LEG','1','legacy','OPEN_PORTAL','hrt-open-portal','ACTIVE','t',?,?)`).run(ts, ts);
  assert.equal(sqlite.prepare("SELECT open_token FROM redemption_portals WHERE id='PT-LEG'").get().open_token, null);
  const legacy = await getPortal(db, customer, 'PT-LEG');
  assert.match(legacy.openToken, /^[a-f0-9]{48}$/);
  assert.equal(legacy.requiresApproval, true, 'a legacy open portal is approval-required whatever the column says');
  await assert.rejects(() => getPublicRedemption(db, { open: 'hrt-open-portal' }), (e) => e.status === 404, 'the guessable slug link is dead');
  const bad = [undefined, '', 'x'.repeat(48), 'A'.repeat(48), '0'.repeat(47), '0'.repeat(49)];
  for (const open of bad) await assert.rejects(() => getPublicRedemption(db, { open }), (e) => e.status === 404 && e.lookupFailed === true, String(open));
  await assert.rejects(() => getPublicRedemption(db, { token: 'z'.repeat(64) }), (e) => e.lookupFailed === true);
});

test('ownership: another customer gets 404 from every management function, in both directions', async () => {
  const { db, customer, other } = await fixture();
  const mine = await makeChannel(db, customer, { name: 'mine', items: [{ productId: 'p2', maxQty: null }] });
  const mine3 = await makeChannel(db, customer, { type: 'PERSONAL_LINK', name: 'mine3', items: [{ productId: 'p2', maxQty: null }] });
  const theirs = await createPortal(db, other, { type: 'OPEN_PORTAL', name: 'theirs' }, 'admin');
  const sub = await submitOpen(db, {}, mine.openToken, 'a@example.com');
  const nf = (e) => e.status === 404;
  for (const [who, pid] of [[other, mine.portalId], [customer, theirs.portalId]]) {
    await assert.rejects(() => getPortal(db, who, pid), nf);
    await assert.rejects(() => updatePortal(db, who, pid, { name: 'x', status: 'CLOSED' }, 'admin', {}), nf);
    await assert.rejects(() => setPortalItems(db, who, pid, [{ productId: 'p2' }]), nf);
    await assert.rejects(() => importInvites(db, who, pid, [{ name: 'A', email: 'a@example.com' }], 'admin'), nf);
    await assert.rejects(() => listInvites(db, who, pid), nf);
    await assert.rejects(() => getInviteTokens(db, who, pid), nf);
    await assert.rejects(() => markInvitesSent(db, who, pid, ['IN-1']), nf);
    await assert.rejects(() => rotateOpenToken(db, who, pid, 'admin'), nf);
    await assert.rejects(() => clearTestData(db, who, pid, 'admin'), nf);
  }
  await assert.rejects(() => reviewRedemptionOrder(db, sub.orderNo, 'APPROVE', 'x', '', { role: 'client', customerId: '2' }), nf);
  await assert.rejects(() => reviewRedemptionOrder(db, sub.orderNo, 'REJECT', 'x', '', { role: 'client', customerId: '2' }), nf);
  assert.equal((await listPendingApprovals(db, '2')).length, 0);
  assert.equal((await listPendingApprovals(db, '1')).length, 1);
  assert.equal((await getPortal(db, customer, mine.portalId)).status, 'ACTIVE', 'nothing changed');
  assert.equal(mine3.invites.length, 2);
});

test('admin: Cyndi can pause or close but never activate; every change is audited as cyndi_admin', async () => {
  const { db, customer } = await fixture();
  const { portalId } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  await assert.rejects(() => adminSetPortalStatus(db, portalId, 'ACTIVE', 'ann'), (e) => e.status === 400);
  assert.deepEqual(await adminSetPortalStatus(db, portalId, 'PAUSED', 'ann'), { ok: true, status: 'PAUSED' });
  await assert.rejects(() => adminSetPortalStatus(db, portalId, 'PAUSED', 'ann'), (e) => e.status === 409, 'only ACTIVE can be paused');
  await assert.rejects(() => adminSetPortalStatus(db, 'PT-NOPE', 'CLOSED', 'ann'), (e) => e.status === 404);
  await adminSetPortalStatus(db, portalId, 'CLOSED', 'ann');
  const rows = await db.prepare("SELECT actor_kind, actor_id, action FROM audit_log WHERE entity_id = ?1 AND action = 'channel.status' ORDER BY id").bind(portalId).all();
  assert.deepEqual(rows.results.map((r) => `${r.actor_kind}:${r.actor_id}`), ['cyndi_admin:ann', 'cyndi_admin:ann']);
});

test('audit: events carry the client id of the portal owner and no personal data', async () => {
  const { db, customer } = await fixture();
  const { portalId, openToken } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const o = await submitOpen(db, {}, openToken, 'secret.person@example.com');
  await reviewRedemptionOrder(db, o.orderNo, 'APPROVE', 'Fei Wu', 'ok', { role: 'client', customerId: '1' });
  await reviewRedemptionOrder(db, 'RDM-NOPE', 'APPROVE', 'x', '', { role: 'admin' }).catch(() => {});
  const rows = (await db.prepare('SELECT * FROM audit_log ORDER BY id').all()).results;
  const actions = rows.map((r) => r.action);
  for (const a of ['channel.create', 'channel.items', 'order.submit', 'order.approve']) assert.ok(actions.includes(a), a);
  assert.ok(rows.every((r) => r.client_id === 7), 'every row is tied to the owner client');
  const dump = JSON.stringify(rows);
  assert.doesNotMatch(dump, /secret\.person|example\.com|Broadway|Jane Doe|New York/);
  assert.equal(rows.find((r) => r.action === 'order.submit').actor_kind, 'recipient');
  assert.equal(rows.find((r) => r.action === 'order.approve').actor_kind, 'client_user');
  assert.ok(portalId);
});

test('track: status and shipments only, never a name or address; unknown or malformed tokens are lookup failures', async () => {
  const { db, customer } = await fixture();
  const { openToken } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const o = await submitOpen(db, {}, openToken, 'a@example.com');
  const t = await trackRedemption(db, o.trackToken);
  assert.equal(t.orderNo, o.orderNo);
  assert.equal(t.state, 'awaiting_approval');
  assert.deepEqual(t.shipments, []);
  assert.doesNotMatch(JSON.stringify(t), /Broadway|Jane|a@example|New York/);
  await reviewRedemptionOrder(db, o.orderNo, 'APPROVE', 'x');
  assert.equal((await trackRedemption(db, o.trackToken)).state, 'preparing');
  await assert.rejects(() => trackRedemption(db, 'f'.repeat(32)), (e) => e.status === 404 && e.lookupFailed);
  await assert.rejects(() => trackRedemption(db, 'nope'), (e) => e.status === 404 && e.lookupFailed);
});
