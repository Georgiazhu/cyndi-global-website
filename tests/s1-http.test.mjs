// S1 HTTP layer: public redeem endpoint, portal endpoint, admin redemptions / orders / ship / shipments.
// Handlers are called with fabricated Request/env objects. Run: node --test tests/s1-http.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerSession } from '../functions/_lib/customer-auth.js';
import { createSession } from '../functions/_lib/auth.js';
import { onRequestGet as redeemGet, onRequestPost as redeemPost } from '../functions/api/public/redeem.js';
import { onRequestGet as portalsGet, onRequestPost as portalsPost } from '../functions/api/portal/portals.js';
import { onRequestGet as adminRedemptionsGet, onRequestPost as adminRedemptionsPost } from '../functions/api/admin/redemptions.js';
import { onRequestGet as adminOrdersGet, onRequestPost as adminOrdersPost } from '../functions/api/admin/orders.js';
import { onRequestPost as shipPost } from '../functions/api/admin/orders/[orderNo]/ship.js';
import { onRequestPost as shipmentsPost } from '../functions/api/admin/shipments.js';
import { reviewRedemptionOrder } from '../functions/_lib/redemption.js';
import { addr, count, fixture, idem, issueTicket, makeChannel, stockOf, submitRedemption, withTenancy } from './helpers/redemption-fixture.mjs';

const BASE = 'https://app.example.com';
let ipSeq = 0;
const freshIp = () => `198.51.100.${(++ipSeq % 250) + 1}`;
const JSON_H = { 'Content-Type': 'application/json' };

const pub = (db, env0 = {}) => {
  const env = { DB: db, ...env0 };
  const background = [];
  return {
    env,
    get: (qs, { ip = freshIp(), headers = {} } = {}) => redeemGet({
      request: new Request(`${BASE}/api/public/redeem?${qs}`, { headers: { ...(ip ? { 'CF-Connecting-IP': ip } : {}), ...headers } }), env,
    }),
    // A Public-link body without a `ticket` key gets a fresh verified ticket for its address (the e-mail check has its own tests).
    post: async (body, { ip = freshIp(), headers = JSON_H, raw } = {}) => {
      let sent = body;
      if (raw === undefined && body && typeof body.open === 'string' && body.ticket === undefined && typeof body.contact?.email === 'string') {
        sent = { ...body, ticket: await issueTicket(db, env, body.open, body.contact.email) };
      }
      return redeemPost({
        request: new Request(`${BASE}/api/public/redeem`, {
          method: 'POST', headers: { ...(ip ? { 'CF-Connecting-IP': ip } : {}), ...headers }, body: raw ?? JSON.stringify(sent),
        }), env, waitUntil: (p) => { background.push(p); },
      });
    },
    settle: () => Promise.all(background.splice(0)),
  };
};
const orderBody = (open, email = 'a@example.com', extra = {}) => ({
  open, contact: { name: 'Alex', email }, shipping: addr({ email }), items: [{ productId: 'p2', size: 'OS', qty: 1 }], ...extra,
});

// ---------------- public endpoint ----------------

test('public POST: foreign Origin 403, non-JSON 415, oversize 413, bad shapes 400, no CORS headers', async () => {
  const { db, customer } = await fixture();
  const { openToken } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const p = pub(db);
  let res = await p.post(orderBody(openToken), { headers: { ...JSON_H, Origin: 'https://evil.example' } });
  assert.equal(res.status, 403);
  assert.equal(await count(db, 'orders'), 0);
  res = await p.post(orderBody(openToken), { headers: { ...JSON_H, Origin: BASE } });
  assert.equal(res.status, 201);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null, 'no CORS for the public endpoint');
  assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal((await p.post(null, { headers: { 'Content-Type': 'text/plain' }, raw: 'x' })).status, 415);
  assert.equal((await p.post(null, { raw: JSON.stringify({ open: openToken, pad: 'x'.repeat(20000) }) })).status, 413);
  assert.equal((await p.post(null, { raw: '{broken' })).status, 400);
  assert.equal((await p.post(null, { raw: '[1,2]' })).status, 400);
  assert.equal((await p.post({})).status, 400);
  for (const bad of [{ contact: 'x' }, { shipping: [] }, { items: {} }, { idemKey: 5 }, { captchaToken: {} }]) {
    assert.equal((await p.post({ ...orderBody(openToken, 'b@example.com'), ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal(await count(db, 'orders'), 1);
});

test('public POST throttle: the 6th POST in a minute from one IP is 429 with Retry-After; other IPs are unaffected', async () => {
  const { db } = await fixture();
  const p = pub(db);
  const ip = '203.0.113.50';
  const codes = [];
  let last;
  for (let i = 0; i < 6; i++) { last = await p.post({}, { ip }); codes.push(last.status); }
  assert.deepEqual(codes, [400, 400, 400, 400, 400, 429]);
  assert.ok(Number(last.headers.get('Retry-After')) >= 1);
  assert.equal((await last.json()).code, 'RATE_LIMITED');
  assert.equal((await p.post({}, { ip: '203.0.113.51' })).status, 400);
});

test('public endpoint: no CF-Connecting-IP on a real host is 503; loopback hosts work; X-Forwarded-For is ignored', async () => {
  const { db } = await fixture();
  const p = pub(db);
  assert.equal((await p.get(`open=${'0'.repeat(48)}`, { ip: null })).status, 503);
  assert.equal((await p.post({}, { ip: null })).status, 503);
  assert.equal((await p.get(`open=${'0'.repeat(48)}`, { ip: null, headers: { 'X-Forwarded-For': '203.0.113.9' } })).status, 503);
  const local = await redeemGet({ request: new Request(`http://127.0.0.1:8788/api/public/redeem?open=${'0'.repeat(48)}`), env: { DB: db } });
  assert.equal(local.status, 404);
});

test('public GET: page data without prices or stock numbers; failed lookups are throttled per IP', async () => {
  const { db, customer } = await fixture();
  const { openToken } = await makeChannel(db, customer, { items: [{ productId: 'p1', maxQty: null }] });
  const p = pub(db, { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' });
  const ok = await p.get(`open=${openToken}`);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.deepEqual(body.captcha, { siteKey: '1x00000000000000000000AA' }, 'legacy portal (captcha_required = 0): the captcha is mandatory anyway');
  assert.equal(body.captchaUnavailable, false);
  assert.equal(body.countries.length, 48);
  assert.doesNotMatch(JSON.stringify(body), /price|tier|"available"|reserved|total/i);
  assert.equal((await p.get('')).status, 400);
  const ip = '203.0.113.77';
  for (let i = 0; i < 10; i++) assert.equal((await p.get(`open=${String(i).repeat(48)}`, { ip })).status, 404);
  const blocked = await p.get(`open=${openToken}`, { ip });
  assert.equal(blocked.status, 429, 'ten unknown links in a row: even a valid one waits');
  assert.equal((await p.get(`open=${openToken}`, { ip: '203.0.113.78' })).status, 200);
  assert.equal((await p.get('token=nothex', { ip: '203.0.113.79' })).status, 404);
  assert.equal((await p.get('track=short', { ip: '203.0.113.80' })).status, 404);
});

test('public flow: submit 201, replay 200 with the same order, tracking link shows status only', async () => {
  const { db, customer } = await fixture();
  const { openToken } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const p = pub(db);
  const key = idem();
  const ip = freshIp();
  const first = await p.post(orderBody(openToken, 'a@example.com', { idemKey: key }), { ip });
  assert.equal(first.status, 201);
  const a = await first.json();
  assert.match(a.trackToken, /^[a-f0-9]{32}$/);
  const second = await p.post(orderBody(openToken, 'a@example.com', { idemKey: key }), { ip });
  assert.equal(second.status, 200);
  const b = await second.json();
  assert.equal(b.replayed, true);
  assert.equal(b.orderNo, a.orderNo);
  assert.equal((await stockOf(db, 'CP-02-OS')).reserved, 1);
  const dup = await p.post(orderBody(openToken, 'a@example.com'), { ip: freshIp() });
  assert.equal(dup.status, 409);
  assert.equal((await dup.json()).code, 'EMAIL_USED');
  const track = await (await p.get(`track=${a.trackToken}`)).json();
  assert.equal(track.state, 'awaiting_approval');
  assert.doesNotMatch(JSON.stringify(track), /Broadway|Alex|a@example/);
  assert.equal((await db.prepare('SELECT ip_hash FROM redemption_claims').first()).ip_hash, null, 'no AUDIT_IP_SECRET: no IP hash stored');
  const withSecret = pub(db, { AUDIT_IP_SECRET: 'unit-test-secret' });
  await withSecret.post(orderBody(openToken, 'c@example.com'), { ip: '203.0.113.99' });
  const hashed = await db.prepare("SELECT ip_hash FROM redemption_claims WHERE email_norm = 'c@example.com'").first();
  assert.match(hashed.ip_hash, /^[a-f0-9]{32}$/);
  assert.notEqual(hashed.ip_hash, '203.0.113.99');
});

test('public captcha over HTTP: the page carries the widget; a submit without a ticket is 403, with one 201', async () => {
  const { db, customer } = await fixture();
  const { openToken } = await makeChannel(db, customer, { captcha: true, items: [{ productId: 'p2', maxQty: null }] });
  const keys = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };
  const p = pub(db, keys);
  const page = await (await p.get(`open=${openToken}`)).json();
  assert.deepEqual(page.captcha, { siteKey: keys.TURNSTILE_SITE_KEY });
  const noKeys = await (await pub(db).get(`open=${openToken}`)).json();
  assert.equal(noKeys.captcha, null);
  assert.equal(noKeys.captchaUnavailable, true, 'friendly flag instead of a bare 503');
  let res = await p.post(orderBody(openToken, 'a@example.com', { ticket: 'EC-nothing.nothing' }));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'TICKET_INVALID');
  assert.equal(await count(db, 'orders'), 0);
  assert.equal((await p.post(orderBody(openToken, 'a@example.com', { ticket: 5 }))).status, 400);
  res = await p.post(orderBody(openToken, 'a@example.com'));
  assert.equal(res.status, 201);
  assert.equal(await count(db, 'orders'), 1);
});
test('public errors: internal failures are generic (no SQL text), 4xx messages stay readable', async () => {
  const { db, sqlite, customer } = await fixture();
  const { openToken } = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const p = pub(db);
  sqlite.exec('DROP TABLE redemption_portal_items');
  const res = await p.get(`open=${openToken}`);
  assert.equal(res.status, 500);
  const text = await res.text();
  assert.doesNotMatch(text, /no such table|redemption_portal_items|SQLITE/i);
  assert.match(text, /Could not complete the request/);
});

// ---------------- portal endpoint (customer session) ----------------

async function portalFx() {
  // P2: the portal endpoint is a client-tier endpoint (membership + client_id scope), so the fixture is put in the client tier.
  const fx = await withTenancy(await fixture({ shipments: true }));
  const env = { DB: fx.db, CUSTOMER_SESSION_SECRET: 'unit-test-session-secret', REDEEM_MAIL_MODE: 'log' };
  const cookieFor = async (id) => `customer_session=${await createCustomerSession(env, id)}`;
  const call = async (body, { who = 1, headers = {}, method = 'POST', qs = '' } = {}) => {
    const cookie = who ? await cookieFor(who) : '';
    const request = method === 'GET'
      ? new Request(`${BASE}/api/portal/portals/${qs}`, { headers: { Cookie: cookie } })
      : new Request(`${BASE}/api/portal/portals/`, { method: 'POST', headers: { ...JSON_H, Cookie: cookie, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    const background = [];
    const res = await (method === 'GET' ? portalsGet : portalsPost)({ request, env, waitUntil: (p) => background.push(p) });
    await Promise.all(background); // mail work started after the response must finish inside the test
    return { status: res.status, json: await res.clone().json().catch(() => null), res };
  };
  return { ...fx, env, call };
}

test('portal endpoint: needs a session; same-origin and size caps; create -> DRAFT with a secret link and flags', async () => {
  const { call, env } = await portalFx();
  assert.equal((await call({}, { who: null })).status, 401);
  assert.equal((await call({ action: 'listInvites' }, { who: null, method: 'GET' })).status, 401);
  assert.equal((await call({ action: 'createPortal', type: 'OPEN_PORTAL' }, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call('x'.repeat(300 * 1024))).status, 413);
  assert.equal((await call('{nope')).status, 400);
  assert.equal((await call({ action: 'nope' })).status, 400);
  const created = await call({ action: 'createPortal', type: 'OPEN_PORTAL', name: 'HRT open', requiresApproval: false, maxTotalOrders: 50, countries: ['US'] });
  assert.equal(created.status, 200);
  assert.equal(created.json.status, 'DRAFT');
  assert.match(created.json.openLink, /^\/redeem\/\?open=[a-f0-9]{48}$/);
  const list = await call(null, { method: 'GET' });
  const p = list.json.portals[0];
  assert.deepEqual({ t: p.type, s: p.status, a: p.requiresApproval, lock: p.approvalLocked, cap: p.maxTotalOrders, c: p.countries }, { t: 'OPEN_PORTAL', s: 'DRAFT', a: true, lock: true, cap: 50, c: ['US'] });
  assert.equal(list.json.captchaConfigured, false);
  assert.equal(list.json.mailConfigured, true);
  assert.equal(JSON.stringify(list.json).includes('slug'), false);
  assert.ok(env);
});

test('portal endpoint: activation errors carry a code and details the page can show (missing stock rows, captcha)', async () => {
  const { call, env } = await portalFx();
  const created = await call({ action: 'createPortal', type: 'OPEN_PORTAL', name: 'Open', items: [{ productId: 'p1' }, { productId: 'p3' }] });
  const id = created.json.portalId;
  const r1 = await call({ action: 'updatePortal', portalId: id, status: 'ACTIVE' });
  assert.equal(r1.status, 409);
  assert.equal(r1.json.code, 'MISSING_STOCK_ROWS');
  assert.deepEqual(r1.json.details.map((d) => d.name), ['Tote (no stock row)']);
  await call({ action: 'setItems', portalId: id, items: [{ productId: 'p1' }] });
  const r2 = await call({ action: 'updatePortal', portalId: id, status: 'ACTIVE' });
  assert.equal(r2.json.code, 'CAPTCHA_NOT_CONFIGURED');
  env.TURNSTILE_SITE_KEY = '1x00000000000000000000AA';
  env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';
  assert.equal((await call({ action: 'updatePortal', portalId: id, status: 'TEST' })).status, 400, 'the retired TEST status is refused');
  assert.equal((await call({ action: 'updatePortal', portalId: id, status: 'ACTIVE' })).status, 200);
  const state = (await call(null, { method: 'GET' })).json.portals[0];
  assert.deepEqual({ s: state.status, c: state.captchaRequired }, { s: 'ACTIVE', c: true });
  assert.equal((await call({ action: 'updatePortal', portalId: id, status: 'DRAFT' })).json.code, 'INVALID_TRANSITION');
});

test('portal endpoint: client A cannot approve, reject, clear, rotate or send for client B (and the reverse)', async () => {
  const { call, db, customer, other } = await portalFx();
  const mine = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const theirs = await makeChannel(db, other, { type: 'PERSONAL_LINK', items: [{ productId: 'p9', maxQty: null }] });
  const pub1 = pub(db);
  const sub = await (await pub1.post(orderBody(mine.openToken))).json();
  for (const [who, pid, order] of [[2, mine.portalId, sub.orderNo], [1, theirs.portalId, 'RDM-00099']]) {
    for (const a of ['issuePreview', 'sendPreview', 'rotateOpenToken', 'sendInvites', 'listInvites', 'getInviteTokens', 'importInvites']) {
      const r = await call({ action: a, portalId: pid, invites: [{ name: 'A', email: 'a@example.com' }] }, { who });
      assert.equal(r.status, 404, `${a} as ${who}`);
    }
    assert.equal((await call({ action: 'updatePortal', portalId: pid, status: 'CLOSED' }, { who })).status, 404);
    assert.equal((await call({ action: 'approveOrder', orderNo: order }, { who })).status, 404);
    assert.equal((await call({ action: 'rejectOrder', orderNo: order }, { who })).status, 404);
  }
  assert.equal((await call({ action: 'pendingApprovals' }, { who: 2 })).json.pending.length, 0);
  assert.equal((await call({ action: 'pendingApprovals' }, { who: 1 })).json.pending.length, 1);
  // The owner can.
  assert.equal((await call({ action: 'approveOrder', orderNo: sub.orderNo, note: 'ok' }, { who: 1 })).status, 200);
  assert.equal((await db.prepare('SELECT approval_status FROM orders WHERE order_no=?1').bind(sub.orderNo).first()).approval_status, 'APPROVED');
});

test('portal endpoint: sendInvites loops on remaining; log mode prints only the recipient domain', async () => {
  const { call, db, customer } = await portalFx();
  const m3 = await makeChannel(db, customer, {
    type: 'PERSONAL_LINK', items: [{ productId: 'p2', maxQty: null }],
    invites: Array.from({ length: 12 }, (_, i) => ({ name: `P${i}`, email: `p${i}@private-corp.example` })),
  });
  const logs = [];
  const orig = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  let r1, r2, r3;
  try {
    r1 = await call({ action: 'sendInvites', portalId: m3.portalId });
    r2 = await call({ action: 'sendInvites', portalId: m3.portalId });
    r3 = await call({ action: 'sendInvites', portalId: m3.portalId });
  } finally { console.log = orig; }
  assert.deepEqual([r1.json.sent, r1.json.remaining, r2.json.sent, r2.json.remaining, r3.json.sent], [10, 2, 2, 0, 0]);
  assert.equal(logs.length, 12);
  assert.ok(logs.every((l) => l === 'mail[log] kind=redeem.invite to=@private-corp.example'), logs[0]);
  assert.ok(!logs.join('\n').match(/token|p\d+@|redeem\/\?/));
});

// ---------------- admin: redemptions, orders, ship, shipments ----------------

async function adminFx() {
  const fx = await portalFx();
  const env = { ...fx.env, LOGISTICS_SESSION_SECRET: 'unit-test-admin-secret' };
  const cookie = `logistics_admin=${await createSession('unit-test-admin-secret', 'ann')}`;
  const req = (path, body, { auth = true, method = 'POST', headers = {} } = {}) => new Request(`${BASE}${path}`, {
    method, headers: { ...JSON_H, ...(auth ? { Cookie: cookie } : {}), ...headers }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
  });
  const pending = [];
  const ctx = (request, params) => ({ request, env, params, waitUntil: (p) => pending.push(p) });
  const flush = () => Promise.all(pending.splice(0));
  return { ...fx, env, req, ctx, flush };
}

test('admin redemptions: a leftover TEST status reads as DRAFT and ARCHIVED as CLOSED, like every client-facing path', async () => {
  const { db, customer, req, ctx } = await adminFx();
  const a = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const b = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  await db.prepare("UPDATE redemption_portals SET status = 'TEST' WHERE id = ?1").bind(a.portalId).run();
  await db.prepare("UPDATE redemption_portals SET status = 'ARCHIVED' WHERE id = ?1").bind(b.portalId).run();
  const list = await (await adminRedemptionsGet(ctx(req('/api/admin/redemptions', null, { method: 'GET' })))).json();
  const status = (id) => list.portals.find((p) => p.id === id).status;
  assert.equal(status(a.portalId), 'DRAFT');
  assert.equal(status(b.portalId), 'CLOSED');
  assert.equal((await db.prepare('SELECT status FROM redemption_portals WHERE id = ?1').bind(a.portalId).first()).status, 'TEST', 'read only: the row is not rewritten');
});
test('admin redemptions: login required; Cyndi may pause/close but not activate; approval is labelled and audited', async () => {
  const { db, customer, req, ctx } = await adminFx();
  const ch = await makeChannel(db, customer, { items: [{ productId: 'p2', maxQty: null }] });
  const sub = await submitRedemption(db, {}, { open: ch.openToken, contact: { name: 'A', email: 'a@example.com' }, shipping: addr(), items: [{ productId: 'p2', size: 'OS', qty: 1 }] });
  assert.equal((await adminRedemptionsGet(ctx(req('/api/admin/redemptions', null, { auth: false, method: 'GET' })))).status, 401);
  assert.equal((await adminRedemptionsPost(ctx(req('/api/admin/redemptions', { action: 'approveOrder', orderNo: sub.orderNo }, { auth: false })))).status, 401);
  assert.equal((await adminRedemptionsPost(ctx(req('/api/admin/redemptions', { action: 'setStatus', portalId: ch.portalId, status: 'PAUSED' }, { auth: false })))).status, 401);
  assert.equal((await adminRedemptionsPost(ctx(req('/api/admin/redemptions', { action: 'setStatus', portalId: ch.portalId, status: 'ACTIVE' })))).status, 400);
  assert.equal((await adminRedemptionsPost(ctx(req('/api/admin/redemptions', { action: 'setStatus', portalId: ch.portalId, status: 'ACTIVE' }, { headers: { Origin: 'https://evil.example' } })))).status, 403);
  const paused = await adminRedemptionsPost(ctx(req('/api/admin/redemptions', { action: 'setStatus', portalId: ch.portalId, status: 'PAUSED' })));
  assert.equal(paused.status, 200);
  const list = await (await adminRedemptionsGet(ctx(req('/api/admin/redemptions', null, { method: 'GET' })))).json();
  assert.equal(list.portals[0].status, 'PAUSED');
  assert.ok(!JSON.stringify(list).includes(ch.openToken), 'the secret link is not shown to the admin list');
  assert.equal(list.pending.length, 1);
  const approve = await adminRedemptionsPost(ctx(req('/api/admin/redemptions', { action: 'approveOrder', orderNo: sub.orderNo, note: 'fine' })));
  assert.equal(approve.status, 200);
  const row = await db.prepare('SELECT reviewed_by FROM orders WHERE order_no=?1').bind(sub.orderNo).first();
  assert.equal(row.reviewed_by, 'Cyndi Global (admin)', 'the client sees a label, not the admin user name');
  const audit = await db.prepare("SELECT actor_kind, actor_id FROM audit_log WHERE action='order.approve'").first();
  assert.deepEqual({ ...audit }, { actor_kind: 'cyndi_admin', actor_id: 'ann' });
  const again = await adminRedemptionsPost(ctx(req('/api/admin/redemptions', { action: 'approveOrder', orderNo: sub.orderNo })));
  assert.equal(again.status, 404);
});

async function liveOrder(db, customer, { approve = true } = {}) {
  const m3 = await makeChannel(db, customer, { type: 'PERSONAL_LINK', items: [{ productId: 'p1', maxQty: null }], invites: [{ name: 'Jane', email: 'jane@example.com' }] });
  const sub = await submitRedemption(db, {}, {
    token: m3.invites[0].token, contact: { name: 'Jane', email: 'jane@example.com' }, shipping: addr(),
    items: [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 2 }],
  });
  if (!approve) { await db.prepare("UPDATE orders SET approval_status='PENDING', status='pending' WHERE order_no=?1").bind(sub.orderNo).run(); }
  return { ...sub, ...m3 };
}
const shipBody = (extra = {}) => ({ expectedStatus: 'processing', carrier: 'DHL', trackingNo: 'JD0146', trackingUrl: 'https://track.example.com/JD0146', ...extra });

test('ship endpoint: shipment + shipped + stock deduction in one batch; repeat, test, unapproved and non-RDM orders are refused', async () => {
  const { db, sqlite, customer, req, ctx, flush } = await adminFx();
  const o = await liveOrder(db, customer);
  assert.deepEqual({ ...(await stockOf(db, 'HD-01-BLK-S')) }, { available: 3, reserved: 2 });
  const url = `/api/admin/orders/${o.orderNo}/ship`;
  assert.equal((await shipPost({ ...ctx(req(url, shipBody(), { auth: false }), { orderNo: o.orderNo }) })).status, 401);
  assert.equal((await shipPost(ctx(req(url, shipBody(), { headers: { Origin: 'https://evil.example' } }), { orderNo: o.orderNo }))).status, 403);
  assert.equal((await shipPost(ctx(req(url, { carrier: 'DHL' }), { orderNo: o.orderNo }))).status, 400, 'expectedStatus is required');
  assert.equal((await shipPost(ctx(req(url, shipBody({ trackingUrl: 'javascript:alert(1)' })), { orderNo: o.orderNo }))).status, 400);
  assert.equal((await shipPost(ctx(req('/api/admin/orders/ORD-26-001-01/ship', shipBody()), { orderNo: 'ORD-26-001-01' }))).status, 400, 'purchase orders are not shipped here');
  assert.equal((await shipPost(ctx(req(url, shipBody()), { orderNo: 'RDM-77777' }))).status, 404);
  assert.equal(await count(db, 'shipments'), 0, 'refusals wrote nothing');

  const res = await shipPost(ctx(req(url, shipBody()), { orderNo: o.orderNo }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'shipped');
  assert.deepEqual({ ...(await stockOf(db, 'HD-01-BLK-S')) }, { available: 3, reserved: 0 }, 'reserved drops, available is unchanged');
  const order = await db.prepare('SELECT status, fulfilment_status FROM orders WHERE order_no=?1').bind(o.orderNo).first();
  assert.deepEqual({ ...order }, { status: 'shipped', fulfilment_status: 'ON_THE_WAY' });
  const ship = await db.prepare('SELECT carrier, tracking_no, status, order_no FROM shipments').first();
  assert.deepEqual({ ...ship }, { carrier: 'DHL', tracking_no: 'JD0146', status: 'shipped', order_no: o.orderNo });
  assert.equal(await count(db, 'inventory_movements', "type = 'ship'"), 1);
  assert.equal(await count(db, 'audit_log', "action = 'order.ship' AND actor_id = 'ann'"), 1);
  await flush();
  const mail = await db.prepare("SELECT kind, ref, status FROM email_outbox WHERE kind = 'redeem.shipped'").first();
  assert.deepEqual({ ...mail }, { kind: 'redeem.shipped', ref: `${o.orderNo}:${body.shipmentId}`, status: 'sent' }, 'queued and sent once (mail log mode)');

  const snap = JSON.stringify([sqlite.prepare('SELECT * FROM inventory').all(), sqlite.prepare('SELECT * FROM shipments').all()]);
  const again = await shipPost(ctx(req(url, shipBody()), { orderNo: o.orderNo }));
  assert.equal(again.status, 409);
  assert.equal(JSON.stringify([sqlite.prepare('SELECT * FROM inventory').all(), sqlite.prepare('SELECT * FROM shipments').all()]), snap, 'a second ship changes nothing');

  const pending = await liveOrder(db, customer, { approve: false });
  assert.equal((await shipPost(ctx(req(`/api/admin/orders/${pending.orderNo}/ship`, shipBody()), { orderNo: pending.orderNo }))).status, 409);
  await db.prepare("UPDATE orders SET approval_status='NOT_REQUIRED', status='processing', is_test=1 WHERE order_no=?1").bind(pending.orderNo).run();
  const testShip = await shipPost(ctx(req(`/api/admin/orders/${pending.orderNo}/ship`, shipBody()), { orderNo: pending.orderNo }));
  assert.equal(testShip.status, 409);
  assert.match((await testShip.json()).error, /TEST/);
  assert.equal(await count(db, 'shipments'), 1);
});

test('admin orders status route: any RDM- order releases/ships stock; cancel frees the claim; TEST orders cannot ship', async () => {
  const { db, sqlite, customer, req, ctx } = await adminFx();
  const post = (body) => adminOrdersPost(ctx(req('/api/admin/orders', body)));
  // 1. Cancel of a redemption order: stock released and the claim freed in the same batch.
  const a = await liveOrder(db, customer);
  assert.equal((await stockOf(db, 'HD-01-BLK-S')).reserved, 2);
  const cancelled = await post({ orderNo: a.orderNo, status: 'cancelled', expectedStatus: 'processing' });
  assert.equal(cancelled.status, 200);
  assert.deepEqual({ ...(await stockOf(db, 'HD-01-BLK-S')) }, { available: 5, reserved: 0 });
  assert.equal((await db.prepare('SELECT counts FROM redemption_claims WHERE order_no=?1').bind(a.orderNo).first()).counts, 0);
  assert.equal(await count(db, 'audit_log', "action = 'order.status' AND entity_id = ?1", a.orderNo), 1);
  assert.equal((await post({ orderNo: a.orderNo, status: 'cancelled', expectedStatus: 'processing' })).status, 409);
  assert.deepEqual({ ...(await stockOf(db, 'HD-01-BLK-S')) }, { available: 5, reserved: 0 }, 'a repeat releases nothing twice');

  // 2. A legacy RDM- order that came from the M2 channel (REWARDS_STORE) now ships and deducts like the others.
  sqlite.prepare(`INSERT INTO orders (order_no,customer_id,customer_name,customer_email,items_json,item_count,total,status,created_at,status_updated_at,
    source_type,order_channel,origin_type,approval_status,is_test) VALUES ('RDM-00050',1,'M2','m2@example.com','[]',3,0,'processing','2026-01-01','2026-01-01',
    'REWARDS_STORE','M2','COMPANY','NOT_REQUIRED',0)`).run();
  sqlite.prepare("INSERT INTO order_stock_lines (order_no, sku, qty, state, created_at, updated_at) VALUES ('RDM-00050','HD-01-BLK-M',2,'reserved','2026-01-01','2026-01-01')").run();
  sqlite.prepare("UPDATE inventory SET available = 0, reserved = 2 WHERE sku = 'HD-01-BLK-M'").run();
  assert.equal((await post({ orderNo: 'RDM-00050', status: 'shipped', expectedStatus: 'processing' })).status, 200);
  assert.deepEqual({ ...(await stockOf(db, 'HD-01-BLK-M')) }, { available: 0, reserved: 0 }, 'reserved stock was deducted for the M2-channel order');

  // 3. TEST orders can be listed and cancelled but never shipped.
  const t = await liveOrder(db, customer);
  sqlite.prepare("UPDATE orders SET is_test = 1 WHERE order_no = ?").run(t.orderNo);
  const refused = await post({ orderNo: t.orderNo, status: 'shipped', expectedStatus: 'processing' });
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).error, /TEST/);
  const detail = await (await adminOrdersGet(ctx(req(`/api/admin/orders?orderNo=${t.orderNo}`, null, { method: 'GET' })))).json();
  assert.equal(detail.order.isTest, true);
  assert.equal((await adminOrdersPost(ctx(req('/api/admin/orders', { orderNo: t.orderNo, status: 'cancelled', expectedStatus: 'processing' }, { auth: false })))).status, 401);
});

test('admin orders: deleting a cancelled RDM order also deletes its claim, so the number can never clash', async () => {
  const { db, customer, req, ctx } = await adminFx();
  const o = await liveOrder(db, customer);
  await adminOrdersPost(ctx(req('/api/admin/orders', { orderNo: o.orderNo, status: 'cancelled', expectedStatus: 'processing' })));
  assert.equal(await count(db, 'redemption_claims'), 1);
  const del = await adminOrdersPost(ctx(req('/api/admin/orders', { op: 'deleteCancelledOrders', orderNos: [o.orderNo] })));
  assert.equal((await del.json()).deleted[0], o.orderNo);
  assert.equal(await count(db, 'orders'), 0);
  assert.equal(await count(db, 'redemption_claims'), 0);
});

test('shipments admin route: accepts RDM- and ORD- orders, refuses malformed numbers, TEST orders and orders not approved', async () => {
  const { db, sqlite, customer, req, ctx } = await adminFx();
  const o = await liveOrder(db, customer);
  const create = (orderNo) => shipmentsPost(ctx(req('/api/admin/shipments', { op: 'create', orderNo, status: 'pending', carrier: 'DHL' })));
  assert.equal((await create(o.orderNo)).status, 200);
  assert.equal(await count(db, 'shipments'), 1);
  assert.equal((await create('ORD-bad')).status, 400, 'malformed purchase order numbers are refused');
  assert.equal((await create('ORD-26-001-01')).status, 404, 'a project order is accepted by the route (404 only because it is not in this test database)');
  sqlite.prepare("UPDATE orders SET is_test = 1 WHERE order_no = ?").run(o.orderNo);
  assert.equal((await create(o.orderNo)).status, 409);
  sqlite.prepare("UPDATE orders SET is_test = 0, approval_status = 'PENDING' WHERE order_no = ?").run(o.orderNo);
  assert.equal((await create(o.orderNo)).status, 409);
  assert.equal(await count(db, 'shipments'), 1);
  assert.ok(reviewRedemptionOrder);
});
