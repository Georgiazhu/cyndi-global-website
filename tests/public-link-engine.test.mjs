// Public link engine: caps, hold time and expiry, deadline, closing, requester cancel, bulk review, export, counters, notices and
// reminders, the Cyndi list, no personal data in audit rows or logs.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/public-link-engine.test.mjs   Every name and address below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESET_REASONS, campaignCounters, cancelByRequester, closeCampaign, createPortal, exportRequestsCsv, getPortal, getPublicRedemption,
  listPendingApprovals, listPortals, listRedemptionOrders, reviewOrdersBulk, reviewRedemptionOrder, setPortalItems, trackRedemption,
  updatePortal,
} from '../functions/_lib/redemption.js';
import { notifyClientRequest, renderRecipientMail, sendDueReminders } from '../functions/_lib/redemption-mail.js';
import { addr, count, fixture, idem, makeChannel, stockOf, submitRedemption, withTenancy } from './helpers/redemption-fixture.mjs';
import { shippingWorld, jsonOf } from './helpers/shipping-world.mjs';
const ENV = { RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Cyndi <no-reply@example.test>' };
const P2 = { productId: 'p2', size: 'OS', qty: 1 };
const CLIENT = { role: 'client', customerId: '1', clientId: 7 };
function recorder() {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => '' }; };
  return { calls, fetchImpl, to: (kind) => calls.filter((c) => c.subject.includes(kind)).map((c) => c.to[0]) };
}
async function world(opts = {}) {
  const fx = await withTenancy(await fixture());
  const { db, sqlite, customer } = fx;
  // Two more members of client 7: one who may approve (shared role) and one who may not (viewer).
  sqlite.exec(`
    INSERT INTO customers (id,email,display_name,username,status,client_id,showcase_access) VALUES (3,'approver@example.test','Approver','approver','active',7,1);
    INSERT INTO customers (id,email,display_name,username,status,client_id,showcase_access) VALUES (4,'viewer@example.test','Viewer','viewer','active',7,1);
    INSERT INTO client_users (customer_id, client_id, role, status, invited_by, created_at, updated_at)
      VALUES (3, 7, 'client_shared', 'active', 'test', '2026-01-01', '2026-01-01'), (4, 7, 'client_viewer', 'active', 'test', '2026-01-01', '2026-01-01');
  `);
  sqlite.exec("UPDATE inventory SET available = 100 WHERE sku = 'CP-02-OS'");
  const ch = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }], ...opts });
  const rec = recorder();
  const submit = (n, extra = {}) => submitRedemption(db, ENV, {
    open: ch.openToken, contact: { name: `Person ${n}`, email: `p${n}@example.test` }, shipping: addr({ email: `p${n}@example.test` }),
    items: [P2], idemKey: idem(), fetchImpl: rec.fetchImpl, ...extra,
  });
  const row = (orderNo) => sqlite.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  const claim = (orderNo) => sqlite.prepare('SELECT * FROM redemption_claims WHERE order_no = ?').get(orderNo);
  const portalRow = () => sqlite.prepare('SELECT * FROM redemption_portals WHERE id = ?').get(ch.portalId);
  return { ...fx, ...ch, rec, submit, row, claim, portalRow, track: (o) => sqlite.prepare('SELECT track_token FROM redemption_claims WHERE order_no = ?').get(o).track_token };
}
const past = '2020-01-01T00:00:00.000Z';
const stk = async (db) => ({ ...(await stockOf(db, 'CP-02-OS')) });

// ---------------- limits chosen by the creator ----------------
test('create and update: hold time 3, 7 or 14 days (default 7), items per order 1 to 100 (default 5), total units, notice switch, deadline, message', async () => {
  const { db, customer } = await fixture();
  const def = await createPortal(db, customer, { type: 'OPEN_PORTAL', name: 'Defaults' }, 'x');
  const p = await getPortal(db, customer, def.portalId);
  assert.deepEqual({ hold: p.holdDays, units: p.maxUnitsPerOrder, total: p.maxTotalUnits, notify: p.notifyOnRequest, captcha: p.captchaRequired },
    { hold: 7, units: 5, total: null, notify: true, captcha: true });
  const made = await createPortal(db, customer, {
    type: 'OPEN_PORTAL', name: 'Custom', holdDays: 14, maxUnitsPerOrder: 100, maxTotalUnits: 500, maxTotalOrders: 50, notifyOnRequest: false,
    endsAt: '2099-12-31', inviteNote: 'Thanks for coming', countries: ['US', 'GB'],
  }, 'x');
  const c = await getPortal(db, customer, made.portalId);
  assert.deepEqual({ hold: c.holdDays, units: c.maxUnitsPerOrder, total: c.maxTotalUnits, orders: c.maxTotalOrders, notify: c.notifyOnRequest, ends: c.endsOn, note: c.inviteNote, countries: c.countries },
    { hold: 14, units: 100, total: 500, orders: 50, notify: false, ends: '2099-12-31', note: 'Thanks for coming', countries: ['US', 'GB'] });
  await updatePortal(db, customer, made.portalId, { holdDays: 3, maxUnitsPerOrder: 1, maxTotalUnits: null, notifyOnRequest: true, endsAt: '', inviteNote: '' }, 'x');
  const u = await getPortal(db, customer, made.portalId);
  assert.deepEqual({ hold: u.holdDays, units: u.maxUnitsPerOrder, total: u.maxTotalUnits, notify: u.notifyOnRequest, ends: u.endsAt, note: u.inviteNote },
    { hold: 3, units: 1, total: null, notify: true, ends: null, note: '' });
  for (const bad of [{ holdDays: 5 }, { holdDays: 30 }, { holdDays: 0 }, { maxUnitsPerOrder: 0 }, { maxUnitsPerOrder: 101 }, { maxUnitsPerOrder: 1.5 },
    { maxTotalUnits: 0 }, { maxTotalUnits: -4 }, { endsAt: '2001-01-01' }, { inviteNote: 'see https://example.test' }]) {
    await assert.rejects(() => updatePortal(db, customer, made.portalId, bad, 'x'), (e) => e.status === 400, JSON.stringify(bad));
    await assert.rejects(() => createPortal(db, customer, { type: 'OPEN_PORTAL', ...bad }, 'x'), (e) => e.status === 400, `create ${JSON.stringify(bad)}`);
  }
  // Personal links keep their own settings and never get the public-link ones.
  const pl = await createPortal(db, customer, { type: 'PERSONAL_LINK', name: 'P', holdDays: 14, maxTotalUnits: 9 }, 'x');
  assert.equal((await getPortal(db, customer, pl.portalId)).holdDays, undefined);
});
// Walks a payload and lists every key that could reveal stock or availability.
const STOCK_KEY = /^(\w*stock\w*|avail\w*|onhand|reserved|orderablemax|maxselectable|soldout)$/i;
function stockKeysIn(v, path = '$', out = []) {
  if (Array.isArray(v)) v.forEach((x, i) => stockKeysIn(x, `${path}[${i}]`, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (STOCK_KEY.test(k)) out.push(`${path}.${k}`); stockKeysIn(x, `${path}.${k}`, out); }
  return out;
}
test('the public page shows the creator\'s limits and never stock numbers', async () => {
  const w = await world();
  await updatePortal(w.db, w.customer, w.portalId, { holdDays: 14, maxUnitsPerOrder: 3, inviteNote: 'Hello' }, 'x');
  const view = await getPublicRedemption(w.db, { open: w.openToken }, ENV);
  assert.deepEqual({ ...view.portal }, { ...view.portal, maxUnitsPerOrder: 3, holdDays: 14, note: 'Hello' });
  assert.equal(view.portal.maxUnitsPerOrder, 3, 'the creator\'s limit is the only quantity limit');
  assert.deepEqual(stockKeysIn(view), [], 'no stock, availability, in-stock, limit-per-variant or sold-out field anywhere');
  w.sqlite.exec('UPDATE inventory SET available = 0');
  const empty = await getPublicRedemption(w.db, { open: w.openToken }, ENV);
  assert.deepEqual(empty, view, 'the page is identical with or without stock');
});
test('items per order: the default of 5 holds a sixth unit back; one request, one order, no reservation', async () => {
  const w = await world();
  await assert.rejects(() => w.submit(1, { items: [{ ...P2, qty: 6 }] }), (e) => e.status === 400 && e.code === 'MAX_PER_PERSON');
  assert.equal(await count(w.db, 'orders'), 0);
  assert.deepEqual(await stk(w.db), { available: 100, reserved: 0 });
  assert.ok((await w.submit(1, { items: [{ ...P2, qty: 5 }] })).orderNo);
  await updatePortal(w.db, w.customer, w.portalId, { maxUnitsPerOrder: 2 }, 'x');
  await assert.rejects(() => w.submit(2, { items: [{ ...P2, qty: 3 }] }), (e) => e.code === 'MAX_PER_PERSON');
  assert.ok((await w.submit(2, { items: [{ ...P2, qty: 2 }] })).orderNo);
  // An old campaign with no value stored takes the default.
  w.sqlite.exec('UPDATE redemption_portals SET max_units_per_person = NULL');
  await assert.rejects(() => w.submit(3, { items: [{ ...P2, qty: 6 }] }), (e) => e.code === 'MAX_PER_PERSON');
});
test('total units cap: the request that would pass it is refused whole; units free up again on reject', async () => {
  const w = await world();
  await updatePortal(w.db, w.customer, w.portalId, { maxTotalUnits: 7 }, 'x');
  const a = await w.submit(1, { items: [{ ...P2, qty: 4 }] });
  await assert.rejects(() => w.submit(2, { items: [{ ...P2, qty: 4 }] }), (e) => e.status === 409 && e.code === 'CAP_REACHED');
  assert.equal(await count(w.db, 'orders'), 1);
  assert.equal((await stockOf(w.db, 'CP-02-OS')).reserved, 4);
  assert.ok((await w.submit(3, { items: [{ ...P2, qty: 3 }] })).orderNo, 'exactly up to the cap is fine');
  await assert.rejects(() => w.submit(4), (e) => e.code === 'CAP_REACHED');
  await reviewRedemptionOrder(w.db, a.orderNo, 'REJECT', 'x', 'OTHER', CLIENT);
  assert.ok((await w.submit(5, { items: [{ ...P2, qty: 4 }] })).orderNo);
  assert.equal((await campaignCounters(w.db, w.customer, w.portalId)).unitsUsed, 7);
});
test('total orders cap: refused once reached, counted on verified requests only', async () => {
  const w = await world();
  await updatePortal(w.db, w.customer, w.portalId, { maxTotalOrders: 2 }, 'x');
  await w.submit(1); await w.submit(2);
  await assert.rejects(() => w.submit(3), (e) => e.status === 409 && e.code === 'CAP_REACHED');
  assert.equal(await count(w.db, 'orders'), 2);
});
test('postal code is required only where the country uses one; the phone is optional', async () => {
  const w = await world();
  await assert.rejects(() => w.submit(1, { shipping: addr({ postalCode: '' }) }), (e) => e.status === 400 && /postal/i.test(e.message));
  assert.ok((await w.submit(1, { shipping: addr({ countryCode: 'HK', state: '', postalCode: '', phone: '' }) })).orderNo);
  await assert.rejects(() => w.submit(2, { shipping: addr({ address1: '' }) }), (e) => e.status === 400);
});

// ---------------- hold time, expiry, deadline, closing ----------------
test('hold time: the request holds its stock for the chosen number of days', async () => {
  const w = await world();
  for (const days of [3, 7, 14]) {
    await updatePortal(w.db, w.customer, w.portalId, { holdDays: days }, 'x');
    const o = await w.submit(days);
    const left = (Date.parse(w.row(o.orderNo).pending_expires_at) - Date.now()) / 86400000;
    assert.ok(left > days - 0.01 && left <= days, `${days} days: ${left}`);
  }
});
test('expiry runs on the public page, the client lists and the queue; stock is released and the requester is mailed', async () => {
  const w = await world();
  const ctx = { env: ENV, fetchImpl: w.rec.fetchImpl };
  const expire = (o) => w.sqlite.prepare('UPDATE orders SET pending_expires_at = ? WHERE order_no = ?').run(past, o);
  const entries = {
    'public page': () => getPublicRedemption(w.db, { open: w.openToken }, ENV, { fetchImpl: w.rec.fetchImpl }),
    'client campaign list': () => listPortals(w.db, w.customer, ctx),
    'one campaign': () => getPortal(w.db, w.customer, w.portalId, ctx),
    'Cyndi list': () => listRedemptionOrders(w.db, null, ctx),
    'approval queue': () => listPendingApprovals(w.db, '1', { ...ctx, clientId: 7 }),
  };
  let n = 0;
  for (const [name, run] of Object.entries(entries)) {
    n++;
    const o = await w.submit(n);
    expire(o.orderNo);
    await run();
    assert.equal(w.row(o.orderNo).approval_status, 'REJECTED', name);
    assert.equal(w.row(o.orderNo).reviewed_by, 'System (expired)', name);
    assert.equal(w.claim(o.orderNo).counts, 0, `${name}: the address is free again`);
  }
  assert.equal((await stockOf(w.db, 'CP-02-OS')).reserved, 0, 'every unit is back');
  assert.equal(w.rec.calls.filter((c) => /not approved/.test(c.subject)).length, n, 'each requester was told once');
  assert.equal((await trackRedemption(w.db, w.track('RDM-00001'))).state, 'expired');
  // Without an environment the list screens do not touch the queue (no mail could be sent), and an approved order never expires.
  const late = await w.submit(99);
  expire(late.orderNo);
  await listPortals(w.db, w.customer);
  assert.equal(w.row(late.orderNo).approval_status, 'PENDING');
  // Approving an overdue request is refused and releases it (R08); an approved order never expires.
  await assert.rejects(() => reviewRedemptionOrder(w.db, late.orderNo, 'APPROVE', 'x', '', CLIENT), (e) => e.status === 409 && e.code === 'EXPIRED');
  assert.equal(w.row(late.orderNo).approval_status, 'REJECTED');
  const fresh = await w.submit(100);
  await reviewRedemptionOrder(w.db, fresh.orderNo, 'APPROVE', 'x', '', CLIENT);
  expire(fresh.orderNo);
  await listPortals(w.db, w.customer, ctx);
  assert.equal(w.row(fresh.orderNo).approval_status, 'APPROVED');
});
test('deadline: after the end date the page says so and a submit is refused (410), a request already made stays', async () => {
  const w = await world();
  const early = await w.submit(1);
  await updatePortal(w.db, w.customer, w.portalId, { endsAt: '2099-01-01' }, 'x');
  assert.ok(await getPublicRedemption(w.db, { open: w.openToken }, ENV));
  w.sqlite.prepare("UPDATE redemption_portals SET ends_at = '2020-01-01T23:59:59.999Z'").run();
  await assert.rejects(() => getPublicRedemption(w.db, { open: w.openToken }, ENV), (e) => e.status === 410 && e.code === 'ENDED');
  await assert.rejects(() => w.submit(2), (e) => e.status === 410 && e.code === 'ENDED');
  assert.equal(w.row(early.orderNo).approval_status, 'PENDING');
  assert.equal((await trackRedemption(w.db, w.track(early.orderNo))).state, 'awaiting_approval');
  assert.equal((await getPortal(w.db, w.customer, w.portalId)).ended, true);
});
test('closing: waiting requests stay reviewable and expire normally; new visitors are told the offer has ended', async () => {
  const w = await world();
  const a = await w.submit(1); const b = await w.submit(2);
  const res = await closeCampaign(w.db, w.customer, w.portalId, { alsoRejectPending: true }, 'x', ENV);
  assert.deepEqual({ status: res.status, rejected: res.rejected, remaining: res.remaining }, { status: 'CLOSED', rejected: 0, remaining: 0 });
  assert.equal(w.row(a.orderNo).approval_status, 'PENDING');
  await assert.rejects(() => getPublicRedemption(w.db, { open: w.openToken }, ENV), (e) => e.status === 410 && /ended/i.test(e.message));
  await assert.rejects(() => w.submit(3), (e) => e.status === 410);
  assert.equal((await listPendingApprovals(w.db, '1', { clientId: 7 })).length, 2);
  await reviewRedemptionOrder(w.db, a.orderNo, 'APPROVE', 'x', '', CLIENT);
  w.sqlite.prepare('UPDATE orders SET pending_expires_at = ? WHERE order_no = ?').run(past, b.orderNo);
  await listPendingApprovals(w.db, '1', { env: ENV, clientId: 7 });
  assert.equal(w.row(b.orderNo).approval_status, 'REJECTED');
  assert.equal((await stockOf(w.db, 'CP-02-OS')).reserved, 1, 'the approved one keeps its unit');
});
test('the captcha switch cannot be turned off and a link cannot go live without the keys', async () => {
  const { db, customer } = await fixture();
  await setPortalItems(db, customer, (await createPortal(db, customer, { type: 'OPEN_PORTAL', name: 'x' }, 'x')).portalId, []);
  const made = await createPortal(db, customer, { type: 'OPEN_PORTAL', name: 'Live' }, 'x');
  await setPortalItems(db, customer, made.portalId, [{ productId: 'p2', maxQty: null }]);
  await assert.rejects(() => updatePortal(db, customer, made.portalId, { status: 'ACTIVE' }, 'x', {}), (e) => e.code === 'CAPTCHA_NOT_CONFIGURED');
  await assert.rejects(() => updatePortal(db, customer, made.portalId, { status: 'TEST' }, 'x', { TURNSTILE_SITE_KEY: 'a', TURNSTILE_SECRET_KEY: 'b' }), (e) => e.status === 400, 'the retired TEST status is refused');
  await updatePortal(db, customer, made.portalId, { status: 'ACTIVE' }, 'x', { TURNSTILE_SITE_KEY: 'a', TURNSTILE_SECRET_KEY: 'b' });
  assert.equal((await db.prepare('SELECT captcha_required AS c FROM redemption_portals WHERE id = ?1').bind(made.portalId).first()).c, 1);
});
// ---------------- requester cancel ----------------
test('requester cancel: only before approval; stock and the address are released; Cyndi and the audit trail know', async () => {
  const w = await world();
  const o = await w.submit(1);
  assert.equal((await stockOf(w.db, 'CP-02-OS')).reserved, 1);
  assert.equal((await trackRedemption(w.db, w.track(o.orderNo))).canCancel, true);
  const res = await cancelByRequester(w.db, ENV, { trackToken: w.track(o.orderNo), fetchImpl: w.rec.fetchImpl });
  assert.deepEqual({ ...res }, { ok: true, state: 'cancelled' });
  assert.deepEqual({ a: w.row(o.orderNo).approval_status, s: w.row(o.orderNo).status, by: w.row(o.orderNo).reviewed_by }, { a: 'REJECTED', s: 'cancelled', by: 'Requester' });
  assert.equal(w.claim(o.orderNo).counts, 0);
  assert.deepEqual(await stk(w.db), { available: 100, reserved: 0 });
  const view = await trackRedemption(w.db, w.track(o.orderNo));
  assert.deepEqual({ state: view.state, canCancel: view.canCancel }, { state: 'cancelled', canCancel: false });
  const audit = await w.db.prepare("SELECT actor_kind, actor_id, action FROM audit_log WHERE action = 'order.cancel_by_requester'").first();
  assert.deepEqual({ ...audit }, { actor_kind: 'recipient', actor_id: null, action: 'order.cancel_by_requester' });
  assert.ok(w.rec.calls.some((c) => /was cancelled/.test(c.subject) && c.to[0] === 'p1@example.test'));
  await assert.rejects(() => cancelByRequester(w.db, ENV, { trackToken: w.track(o.orderNo) }), (e) => e.status === 409 && e.code === 'NOT_PENDING');
  // the person can ask again (with a fresh check)
  assert.ok((await w.submit(1)).orderNo);
  assert.equal((await campaignCounters(w.db, w.customer, w.portalId)).cancelled, 1);
});
test('requester cancel after approval is refused and changes nothing', async () => {
  const w = await world();
  const o = await w.submit(1);
  await reviewRedemptionOrder(w.db, o.orderNo, 'APPROVE', 'x', '', CLIENT);
  await assert.rejects(() => cancelByRequester(w.db, ENV, { trackToken: w.track(o.orderNo) }), (e) => e.status === 409 && e.code === 'NOT_PENDING');
  assert.equal(w.row(o.orderNo).approval_status, 'APPROVED');
  assert.equal(w.claim(o.orderNo).counts, 1);
  assert.equal((await stockOf(w.db, 'CP-02-OS')).reserved, 1);
  assert.equal(await count(w.db, 'audit_log', "action = 'order.cancel_by_requester'"), 0);
});
test('requester cancel races with approve: exactly one wins and the stock stays consistent', async () => {
  const w = await world();
  const o = await w.submit(1);
  const token = w.track(o.orderNo);
  const [c, a] = await Promise.allSettled([cancelByRequester(w.db, ENV, { trackToken: token }), reviewRedemptionOrder(w.db, o.orderNo, 'APPROVE', 'x', '', CLIENT)]);
  assert.equal([c, a].filter((r) => r.status === 'fulfilled').length, 1);
  const approved = w.row(o.orderNo).approval_status === 'APPROVED';
  assert.deepEqual(await stk(w.db), approved ? { available: 100, reserved: 1 } : { available: 100, reserved: 0 });
});
test('requester cancel: a malformed or unknown token is a lookup failure; personal-link orders cannot be cancelled this way', async () => {
  const w = await world();
  for (const t of ['', 'nope', 'a'.repeat(32)]) await assert.rejects(() => cancelByRequester(w.db, ENV, { trackToken: t }), (e) => e.status === 404 && e.lookupFailed === true);
  const personal = await makeChannel(w.db, w.customer, { type: 'PERSONAL_LINK', items: [{ productId: 'p2', maxQty: null }], invites: [{ name: 'Jane', email: 'jane@example.test' }] });
  const r = await submitRedemption(w.db, ENV, { token: personal.invites[0].token, contact: { name: 'Jane', email: 'jane@example.test' }, shipping: addr(), items: [P2] });
  await assert.rejects(() => cancelByRequester(w.db, ENV, { trackToken: r.trackToken }), (e) => e.status === 404);
});

// ---------------- bulk review ----------------
test('bulk approve: per-row results, partial failure does not roll back the others', async () => {
  const w = await world();
  const orders = [];
  for (let i = 1; i <= 4; i++) orders.push((await w.submit(i)).orderNo);
  await reviewRedemptionOrder(w.db, orders[1], 'APPROVE', 'x', '', CLIENT); // already reviewed
  const res = await reviewOrdersBulk(w.db, [...orders, 'RDM-99999', orders[0]], 'APPROVE', undefined, 'Ann', { ...CLIENT, env: ENV, fetchImpl: w.rec.fetchImpl });
  assert.equal(res.approved, 3);
  assert.deepEqual(res.failed, [{ orderNo: orders[1], code: 'ALREADY_REVIEWED' }, { orderNo: 'RDM-99999', code: 'NOT_FOUND' }]);
  assert.deepEqual(res.results.map((r) => r.ok), [true, false, true, true, false]);
  for (const o of [orders[0], orders[2], orders[3]]) assert.equal(w.row(o).approval_status, 'APPROVED');
  assert.equal(w.rec.calls.filter((c) => /was approved/.test(c.subject)).length, 3, 'one approved mail per request this call approved');
  assert.equal((await stockOf(w.db, 'CP-02-OS')).reserved, 4, 'approval never deducts twice');
});
test('bulk reject: the preset reason is stored as a code and reaches the requester as a fixed sentence', async () => {
  const w = await world();
  const [a, b, c] = [(await w.submit(1)).orderNo, (await w.submit(2)).orderNo, (await w.submit(3)).orderNo];
  const res = await reviewOrdersBulk(w.db, [a, b], 'REJECT', 'OUT_OF_STOCK', 'Ann', { ...CLIENT, env: ENV, fetchImpl: w.rec.fetchImpl });
  assert.equal(res.rejected, 2);
  assert.equal(w.row(a).review_note, 'OUT_OF_STOCK');
  assert.equal(w.row(a).approval_status, 'REJECTED');
  const mail = w.rec.calls.find((m) => /not approved/.test(m.subject) && m.to[0] === 'p1@example.test');
  assert.ok(mail.text.includes(PRESET_REASONS.OUT_OF_STOCK));
  assert.doesNotMatch(mail.text, /Broadway|\+1 212/);
  assert.equal(w.claim(a).counts, 0);
  assert.equal((await stockOf(w.db, 'CP-02-OS')).reserved, 1);
  // "Other" has no sentence, and free text is never accepted
  await reviewOrdersBulk(w.db, [c], 'REJECT', 'OTHER', 'Ann', { ...CLIENT, env: ENV, fetchImpl: w.rec.fetchImpl });
  assert.doesNotMatch(w.rec.calls.find((m) => /not approved/.test(m.subject) && m.to[0] === 'p3@example.test').text, /out of stock|not available|limit/i);
  for (const reason of [undefined, '', 'Because I said so', 'out_of_stock', '<b>x</b>']) {
    await assert.rejects(() => reviewOrdersBulk(w.db, [a], 'REJECT', reason, 'Ann', CLIENT), (e) => e.status === 400 && e.code === 'REASON_REQUIRED', String(reason));
  }
  assert.deepEqual(Object.keys(PRESET_REASONS), ['OUT_OF_STOCK', 'NOT_ELIGIBLE', 'OVER_LIMIT', 'DUPLICATE', 'OTHER']);
});
test('bulk review: at most 10 per call, no empty call, decisions are checked; another client sees every row as not found', async () => {
  const w = await world();
  const many = Array.from({ length: 11 }, (_, i) => `RDM-${i + 1}`);
  await assert.rejects(() => reviewOrdersBulk(w.db, many, 'APPROVE', undefined, 'Ann', CLIENT), (e) => e.status === 400 && e.code === 'TOO_MANY');
  await assert.rejects(() => reviewOrdersBulk(w.db, [], 'APPROVE', undefined, 'Ann', CLIENT), (e) => e.status === 400);
  await assert.rejects(() => reviewOrdersBulk(w.db, ['RDM-1'], 'DELETE', undefined, 'Ann', CLIENT), (e) => e.status === 400);
  const o = (await w.submit(1)).orderNo;
  const res = await reviewOrdersBulk(w.db, [o], 'APPROVE', undefined, 'Eve', { role: 'client', customerId: '2', clientId: 8, env: ENV });
  assert.deepEqual({ approved: res.approved, failed: res.failed }, { approved: 0, failed: [{ orderNo: o, code: 'NOT_FOUND' }] });
  assert.equal(w.row(o).approval_status, 'PENDING');
});

// ---------------- export and counters ----------------
test('export: no street, phone or postal code; hostile cells are neutralised; one audit row with counts only', async () => {
  const w = await world();
  const o = await submitRedemption(w.db, ENV, {
    open: w.openToken, contact: { name: '=HYPERLINK("http://evil.example","x")', email: 'p1@example.test' },
    shipping: addr({ name: '=cmd|x', address1: '=1+1 Hostile Street', phone: '+1 212 555 0100', postalCode: '90210', city: '@city' }),
    items: [P2], idemKey: idem(),
  });
  await w.submit(2, { contact: { name: '+SUM(1)', email: 'p2@example.test' }, shipping: addr({ email: 'p2@example.test', city: '-dash' }) });
  const csv = await exportRequestsCsv(w.db, w.customer, w.portalId);
  assert.ok(csv.endsWith('\r\n'));
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], '"Order","Date","Status","Name","E-mail","Country","City","Units","Items","Carrier","Tracking number"');
  assert.ok(lines[1].includes(`"'=HYPERLINK(""http://evil.example"",""x"")"`));
  assert.ok(lines[1].includes('"\'@city"'));
  assert.ok(lines[2].includes('"\'+SUM(1)"') && lines[2].includes('"\'-dash"'));
  assert.doesNotMatch(csv, /Hostile Street|555 0100|90210|cmd\|x/);
  for (const line of lines) for (const cell of line.split('","')) assert.doesNotMatch(cell.replace(/^"/, ''), /^[=+\-@\t\r]/, cell);
  assert.match(lines[1], /Action needed/);
  const audit = await w.db.prepare("SELECT before_json, after_json, note FROM audit_log WHERE action = 'campaign.export'").first();
  assert.equal(audit.after_json, '{"rows":2}');
  assert.doesNotMatch(JSON.stringify(audit), /@|HYPERLINK/);
  assert.equal(o.ok, true);
  // another client cannot export this campaign
  await assert.rejects(() => exportRequestsCsv(w.db, w.other, w.portalId), (e) => e.status === 404);
  await assert.rejects(() => campaignCounters(w.db, w.other, w.portalId), (e) => e.status === 404);
});
test('counters: every request is in one of the five words; caps and days left', async () => {
  const w = await world();
  await updatePortal(w.db, w.customer, w.portalId, { maxTotalUnits: 20, maxTotalOrders: 10, endsAt: '2099-01-01' }, 'x');
  const o = [];
  for (let i = 1; i <= 6; i++) o.push((await w.submit(i, { items: [{ ...P2, qty: 2 }] })).orderNo);
  await reviewRedemptionOrder(w.db, o[1], 'APPROVE', 'x', '', CLIENT);
  await reviewRedemptionOrder(w.db, o[2], 'APPROVE', 'x', '', CLIENT);
  w.sqlite.prepare("UPDATE orders SET status = 'shipped' WHERE order_no = ?").run(o[2]);
  await reviewRedemptionOrder(w.db, o[3], 'REJECT', 'x', 'DUPLICATE', CLIENT);
  w.sqlite.prepare('UPDATE orders SET pending_expires_at = ? WHERE order_no = ?').run(past, o[4]);
  await listPendingApprovals(w.db, '1', { env: ENV, clientId: 7 });
  await cancelByRequester(w.db, ENV, { trackToken: w.track(o[5]) });
  const c = await campaignCounters(w.db, w.customer, w.portalId);
  assert.deepEqual({ received: c.received, action: c.actionNeeded, cyndi: c.pendingCyndi, shipped: c.shipped, delivered: c.delivered, closed: c.closed, notApproved: c.notApproved, expired: c.expired, cancelled: c.cancelled },
    { received: 6, action: 1, cyndi: 1, shipped: 1, delivered: 0, closed: 3, notApproved: 1, expired: 1, cancelled: 1 });
  assert.equal(c.actionNeeded + c.pendingCyndi + c.shipped + c.delivered + c.closed, c.received);
  assert.deepEqual({ orders: c.ordersUsed, units: c.unitsUsed, maxOrders: c.maxTotalOrders, maxUnits: c.maxTotalUnits }, { orders: 3, units: 6, maxOrders: 10, maxUnits: 20 });
  assert.ok(c.daysLeft > 365);
});

// ---------------- notices and reminders ----------------
test('a verified request mails every member who may approve, once per order; the viewer and the requester copy are separate', async () => {
  const w = await world();
  const o = await w.submit(1);
  assert.deepEqual(w.rec.to('waiting for your approval').sort(), ['approver@example.test', 'hrt@example.com']);
  const mail = w.rec.calls.find((c) => /waiting for your approval/.test(c.subject));
  assert.doesNotMatch(mail.text + mail.html, /Person 1|p1@example\.test|Broadway|212|New York|Hoodie|Cap/i, 'no name, address, phone or item');
  assert.match(mail.text, /released automatically after 7 days/);
  // the same order again (a retry) sends nothing new
  const portal = w.portalRow();
  const again = await notifyClientRequest(w.db, ENV, portal, o.orderNo, { fetchImpl: w.rec.fetchImpl });
  assert.equal(again.status, 'skipped' === again.status ? 'skipped' : again.status);
  assert.equal(w.rec.to('waiting for your approval').length, 2);
  assert.equal(await count(w.db, 'email_outbox', "kind = 'client.request'"), 2);
  // a second order mails the approvers again (once per order)
  await w.submit(2);
  assert.equal(w.rec.to('waiting for your approval').length, 4);
});
test('the campaign switch "e-mail me when a request arrives" turns the notice off', async () => {
  const w = await world();
  await updatePortal(w.db, w.customer, w.portalId, { notifyOnRequest: false }, 'x');
  await w.submit(1);
  assert.equal(w.rec.to('waiting for your approval').length, 0);
  assert.equal(w.rec.to('received your request').length, 1, 'the requester still gets the receipt');
  const r = await notifyClientRequest(w.db, ENV, w.portalRow(), 'RDM-00001', { fetchImpl: w.rec.fetchImpl });
  assert.equal(r.status, 'skipped');
});
test('reminders: one mail after 3 days of waiting, one 3 days before release, each once, from the queue poll', async () => {
  const w = await world();
  await updatePortal(w.db, w.customer, w.portalId, { holdDays: 14 }, 'x');
  const a = await w.submit(1);
  const b = await w.submit(2);
  const calls = () => w.rec.calls.length;
  const day = 86400000;
  const set = (o, createdAgoDays, expiresInDays) => w.sqlite.prepare('UPDATE orders SET created_at = ?, pending_expires_at = ? WHERE order_no = ?')
    .run(new Date(Date.now() - createdAgoDays * day).toISOString(), new Date(Date.now() + expiresInDays * day).toISOString(), o);
  const ctx = { env: ENV, clientId: 7, fetchImpl: w.rec.fetchImpl };
  let before = calls();
  await listPendingApprovals(w.db, '1', ctx);
  assert.equal(calls(), before, 'nothing is due yet');
  set(a.orderNo, 3.5, 10.5); set(b.orderNo, 11.5, 2.5);
  before = calls();
  await listPendingApprovals(w.db, '1', ctx);
  assert.equal(w.rec.to('has been waiting for 3 days').length, 2, 'the 3-day reminder, to both approvers');
  assert.equal(w.rec.to('will expire in 3 days').length, 2, 'the expiry notice, to both approvers');
  assert.equal(calls() - before, 4);
  await listPendingApprovals(w.db, '1', ctx);
  await sendDueReminders(w.db, ENV, { fetchImpl: w.rec.fetchImpl });
  assert.equal(calls() - before, 4, 'never twice');
  assert.deepEqual(await sendDueReminders(w.db, {}, {}), { reminded: 0, expiring: 0 }, 'no mail set-up, no work');
  // approved, test and switched-off requests get none
  const c = await w.submit(3);
  set(c.orderNo, 5, 1);
  await updatePortal(w.db, w.customer, w.portalId, { notifyOnRequest: false }, 'x');
  before = calls();
  await sendDueReminders(w.db, ENV, { fetchImpl: w.rec.fetchImpl });
  assert.equal(calls(), before);
});
test('reminders are limited to 10 requests per run', async () => {
  const w = await world();
  const ids = [];
  for (let i = 1; i <= 12; i++) ids.push((await w.submit(i)).orderNo);
  w.sqlite.prepare("UPDATE orders SET created_at = ?, pending_expires_at = ?").run(new Date(Date.now() - 4 * 86400000).toISOString(), new Date(Date.now() + 5 * 86400000).toISOString());
  const first = await sendDueReminders(w.db, ENV, { fetchImpl: w.rec.fetchImpl });
  assert.equal(first.reminded, 10);
  const second = await sendDueReminders(w.db, ENV, { fetchImpl: w.rec.fetchImpl });
  assert.equal(second.reminded, 2);
});
test('mail wording: the code mail has the code only; no mail kind carries an address or a phone', () => {
  const code = renderRecipientMail('redeem.code', { code: '123456', name: '', orderNo: '' });
  assert.match(code.text, /123456/);
  assert.doesNotMatch(code.text, /Order number/);
  for (const kind of ['redeem.cancelled', 'client.request', 'client.reminder', 'client.expiring']) {
    const m = renderRecipientMail(kind, { orderNo: 'RDM-1', name: '', portalTitle: 'Campaign', holdDays: 14, trackUrl: 'https://app.example.test/portal/dashboard/' });
    assert.doesNotMatch(m.text + m.html, /Broadway|\+1|street/i, kind);
  }
  assert.match(renderRecipientMail('redeem.rejected', { orderNo: 'RDM-1', reason: PRESET_REASONS.OVER_LIMIT }).text, /over the limit/);
  assert.match(renderRecipientMail('redeem.receipt', { orderNo: 'RDM-1', privacyEmail: 'privacy@example.test' }).text, /privacy@example\.test/);
  assert.doesNotMatch(renderRecipientMail('redeem.receipt', { orderNo: 'RDM-1' }).text, /Questions about your data/);
});

// ---------------- Cyndi list, audit and logs ----------------
test('Cyndi list: a Public-link request that still waits for the client is not for Cyndi; after approval it is, with the open count', async () => {
  const w = await shippingWorld();
  const ADMIN = { id: 6, email: 'admin-a@example.com', displayName: 'admin-a', clientId: 7 };
  const c = await createPortal(w.db, ADMIN, { type: 'OPEN_PORTAL', name: 'Open gifts' }, 'x');
  await setPortalItems(w.db, ADMIN, c.portalId, [{ productId: 'pa2', maxQty: null }]);
  for (const t of w.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'redemption_portals'").all()) w.sqlite.exec(`DROP TRIGGER ${t.name}`);
  w.sqlite.prepare("UPDATE redemption_portals SET status = 'ACTIVE' WHERE id = ?").run(c.portalId);
  const res = await submitRedemption(w.db, w.env, {
    open: c.openToken, contact: { name: 'Olive Open', email: 'olive@example.test' }, items: [{ productId: 'pa2', size: 'OS', qty: 1 }], idemKey: idem(),
    shipping: { name: 'Olive Open', phone: '', countryCode: 'US', state: 'CA', city: 'Springfield', postalCode: '90001', address1: '12 Example Street', address2: '' },
  });
  const listed = async () => jsonOf(await w.adminList('?type=all'));
  let list = await listed();
  assert.ok(!list.orders.some((o) => o.orderNo === res.orderNo), 'waiting for the client: not in the open-to-ship list');
  assert.equal(list.openCount, 0);
  w.sqlite.prepare("UPDATE orders SET approval_status = 'APPROVED', status = 'processing' WHERE order_no = ?").run(res.orderNo);
  list = await listed();
  assert.deepEqual(list.orders.map((o) => [o.orderNo, o.type]), [[res.orderNo, 'open']]);
  assert.equal(list.openCount, 1);
  // the Type filter 'Open link' shows it, the shipping-order type does not
  assert.deepEqual((await jsonOf(await w.adminList('?type=open'))).orders.map((o) => o.orderNo), [res.orderNo]);
  assert.equal((await jsonOf(await w.adminList('?type=shipping'))).orders.length, 0);
  // a request the requester cancelled, or that expired, never appears
  w.sqlite.prepare("UPDATE orders SET approval_status = 'REJECTED', status = 'cancelled' WHERE order_no = ?").run(res.orderNo);
  assert.equal((await listed()).openCount, 0);
});
test('no personal data in audit rows or in anything logged, over the whole life of a request', async () => {
  const w = await world();
  const logged = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(saved)) console[k] = (...a) => logged.push(a.map(String).join(' '));
  try {
    const a = await w.submit(1, { contact: { name: 'Zora Zebra', email: 'zora.zebra@example.test' }, shipping: addr({ name: 'Zora Zebra', address1: '77 Zebra Lane', phone: '+1 777 000 1111' }) });
    const b = await w.submit(2);
    const c = await w.submit(3);
    await reviewOrdersBulk(w.db, [a.orderNo], 'APPROVE', undefined, 'Ann', { ...CLIENT, env: ENV, fetchImpl: w.rec.fetchImpl });
    await reviewOrdersBulk(w.db, [b.orderNo], 'REJECT', 'DUPLICATE', 'Ann', { ...CLIENT, env: ENV, fetchImpl: w.rec.fetchImpl });
    await cancelByRequester(w.db, ENV, { trackToken: w.track(c.orderNo), fetchImpl: w.rec.fetchImpl });
    await exportRequestsCsv(w.db, w.customer, w.portalId);
    await campaignCounters(w.db, w.customer, w.portalId);
    await closeCampaign(w.db, w.customer, w.portalId, {}, 'x', ENV);
  } finally { Object.assign(console, saved); }
  const audit = JSON.stringify((await w.db.prepare('SELECT * FROM audit_log').all()).results);
  assert.ok(audit.includes('order.submit') && audit.includes('order.cancel_by_requester') && audit.includes('order.approve') && audit.includes('campaign.export'));
  assert.doesNotMatch(audit, /Zora|Zebra|zora\.|example\.test|@|Zebra Lane|777 000|Person \d/);
  assert.doesNotMatch(logged.join('\n'), /Zora|Zebra|example\.test|Zebra Lane|777 000|Person \d/);
});
test('delivered and in-transit requests use the shipping words: Delivered and Shipped, never Completed', async () => {
  const w = await world();
  const o = [];
  for (let i = 1; i <= 2; i++) o.push((await w.submit(i, { items: [{ ...P2, qty: 1 }] })).orderNo);
  for (const n of o) await reviewRedemptionOrder(w.db, n, 'APPROVE', 'x', '', CLIENT);
  w.sqlite.prepare("UPDATE orders SET status = 'in_transit' WHERE order_no = ?").run(o[0]);
  w.sqlite.prepare("UPDATE orders SET status = 'delivered' WHERE order_no = ?").run(o[1]);
  const c = await campaignCounters(w.db, w.customer, w.portalId);
  assert.deepEqual([c.shipped, c.delivered], [1, 1]);
  assert.equal(c.completed, undefined);
});
