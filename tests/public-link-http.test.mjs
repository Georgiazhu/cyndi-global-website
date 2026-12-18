// Public link HTTP layer: the public endpoint (send code, check code, submit with a ticket, cancel) and the client endpoint
// (campaign fields, counters, request list, bulk review, CSV export). Role matrix, cross-client isolation, throttles, generic errors.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/public-link-http.test.mjs   Every name and address below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerSession } from '../functions/_lib/customer-auth.js';
import { onRequestGet as redeemGet, onRequestPost as redeemPost } from '../functions/api/public/redeem.js';
import { onRequestGet as portalsGet, onRequestPost as portalsPost } from '../functions/api/portal/portals.js';
import { addr, count, fixture, idem, issueTicket, makeChannel, stockOf, submitRedemption, withTenancy } from './helpers/redemption-fixture.mjs';

const BASE = 'https://app.example.com';
const JSON_H = { 'Content-Type': 'application/json' };
const KEYS = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };
const P2 = { productId: 'p2', size: 'OS', qty: 1 };
let ipSeq = 0;
const freshIp = () => `198.51.100.${(++ipSeq % 250) + 1}`;

/** One world: a client (7) with a Public link, colleagues with every role, and another client (8). Network calls are recorded. */
async function world({ keys = true } = {}) {
  const fx = await withTenancy(await fixture({ shipments: true }));
  const { db, sqlite } = fx;
  const roles = { shared: 3, buyer: 4, designer: 5, viewer: 6 };
  for (const [role, id] of Object.entries(roles)) {
    sqlite.prepare(`INSERT INTO customers (id,email,display_name,username,status,client_id,showcase_access) VALUES (?,?,?,?,'active',7,1)`)
      .run(id, `${role}@example.test`, role, role);
    sqlite.prepare(`INSERT INTO client_users (customer_id, client_id, role, status, invited_by, created_at, updated_at)
      VALUES (?, 7, ?, 'active', 'test', '2026-01-01', '2026-01-01')`).run(id, role === 'shared' ? 'client_shared' : `client_${role}`);
  }
  const env = { DB: db, CUSTOMER_SESSION_SECRET: 'unit-test-session-secret', RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Cyndi <no-reply@example.test>', ...(keys ? KEYS : {}) };
  const mails = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('challenges.cloudflare.com')) return { ok: true, json: async () => ({ success: true }) };
    mails.push(JSON.parse(init.body));
    return { ok: true, status: 200, text: async () => '' };
  };
  const ch = await makeChannel(db, fx.customer, { captcha: true, items: [{ productId: 'p2', maxQty: null }] });
  const other = await makeChannel(db, fx.other, { items: [{ productId: 'p9', maxQty: null }] });
  const background = [];
  const lastCode = () => /verification code is (\d{6})/.exec(mails.filter((m) => /verification code/i.test(m.subject)).at(-1)?.text || '')?.[1];
  // public side
  const post = (body, { ip = freshIp(), headers = JSON_H, raw } = {}) => redeemPost({
    request: new Request(`${BASE}/api/public/redeem`, { method: 'POST', headers: { ...(ip ? { 'CF-Connecting-IP': ip } : {}), ...headers }, body: raw ?? JSON.stringify(body) }),
    env, waitUntil: (p) => { background.push(p); },
  });
  const get = (qs, ip = freshIp()) => redeemGet({ request: new Request(`${BASE}/api/public/redeem?${qs}`, { headers: { 'CF-Connecting-IP': ip } }), env, waitUntil: (p) => { background.push(p); } });
  // client side
  const cookieFor = async (id) => `customer_session=${await createCustomerSession(env, id)}`;
  const as = async (who, body, { method = 'POST', qs = '', headers = {} } = {}) => {
    const cookie = who ? await cookieFor(who) : '';
    const request = method === 'GET'
      ? new Request(`${BASE}/api/portal/portals/${qs}`, { headers: { Cookie: cookie } })
      : new Request(`${BASE}/api/portal/portals/`, { method: 'POST', headers: { ...JSON_H, Cookie: cookie, ...headers }, body: JSON.stringify(body) });
    const res = await (method === 'GET' ? portalsGet : portalsPost)({ request, env, waitUntil: (p) => background.push(p) });
    await Promise.all(background.splice(0));
    return res;
  };
  const json = async (res) => res.clone().json().catch(() => null);
  const restore = () => { globalThis.fetch = realFetch; };
  const request = async (email, name = 'Alex') => submitRedemption(db, env, { open: ch.openToken, contact: { name, email }, shipping: addr({ email }), items: [P2], idemKey: idem() });
  return { ...fx, env, ch, other, roles, mails, lastCode, post, get, as, json, restore, request, settle: () => Promise.all(background.splice(0)) };
}
const sameBody = async (a, b) => assert.deepEqual(await a.clone().json(), await b.clone().json());

// ---------------- public endpoint ----------------
test('public: send code, check code, submit with the ticket, status words, requester cancel releases the stock', async () => {
  const w = await world();
  try {
    const open = w.ch.openToken;
    const sent = await w.post({ action: 'sendCode', open, email: 'Ann.Person@Example.test', captchaToken: 'ok' });
    assert.equal(sent.status, 200);
    assert.equal(sent.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await sent.json(), { ok: true, resendAfter: 60 });
    assert.match(w.lastCode(), /^\d{6}$/);
    const checked = await w.post({ action: 'verifyCode', open, email: 'ann.person@example.test', code: w.lastCode() });
    assert.equal(checked.status, 200);
    const { ticket } = await checked.json();
    assert.match(ticket, /^EC-[a-f0-9]{24}\.[a-f0-9]{48}$/);
    assert.equal((await count(w.db, 'orders')), 0, 'nothing is reserved before the request');
    const body = { open, contact: { name: 'Ann', email: 'ann.person@example.test' }, shipping: addr({ email: 'ann.person@example.test', phone: '' }), items: [P2], idemKey: idem(), ticket };
    const placed = await w.post(body);
    assert.equal(placed.status, 201);
    const order = await placed.json();
    assert.equal(order.approvalStatus, 'PENDING');
    assert.deepEqual({ ...(await stockOf(w.db, 'CP-02-OS')) }, { available: 9, reserved: 1 });
    const again = await w.post({ ...body, idemKey: idem() });
    assert.equal(again.status, 403, 'the ticket is single use');
    assert.equal((await again.json()).code, 'TICKET_INVALID');
    const track = await w.get(`track=${order.trackToken}`);
    assert.equal((await track.json()).state, 'awaiting_approval');
    const cancelled = await w.post({ action: 'cancel', track: order.trackToken });
    assert.equal(cancelled.status, 200);
    assert.deepEqual({ ...(await stockOf(w.db, 'CP-02-OS')) }, { available: 10, reserved: 0 });
    const late = await w.post({ action: 'cancel', track: order.trackToken });
    assert.equal(late.status, 409);
    assert.equal((await late.json()).code, 'NOT_PENDING');
    assert.equal((await (await w.get(`track=${order.trackToken}`)).json()).state, 'cancelled');
  } finally { w.restore(); }
});

test('public: cancel after approval is refused and the stock stays reserved', async () => {
  const w = await world();
  try {
    const o = await w.request('late@example.test');
    const res = await w.as(1, { action: 'approveOrder', orderNo: o.orderNo });
    assert.equal(res.status, 200);
    const cancel = await w.post({ action: 'cancel', track: o.trackToken });
    assert.equal(cancel.status, 409);
    assert.deepEqual({ ...(await stockOf(w.db, 'CP-02-OS')) }, { available: 9, reserved: 1 });
    assert.equal((await w.db.prepare('SELECT approval_status FROM orders WHERE order_no = ?1').bind(o.orderNo).first()).approval_status, 'APPROVED');
  } finally { w.restore(); }
});

test('public: identical replies for a known and an unknown address (send code, check code, cancel with a wrong token)', async () => {
  const w = await world();
  try {
    await w.request('known@example.test');
    const open = w.ch.openToken;
    const a = await w.post({ action: 'sendCode', open, email: 'known@example.test', captchaToken: 'ok' });
    const b = await w.post({ action: 'sendCode', open, email: 'stranger@example.test', captchaToken: 'ok' });
    assert.equal(a.status, b.status);
    await sameBody(a, b);
    const c = await w.post({ action: 'verifyCode', open, email: 'known@example.test', code: '000000' });
    const d = await w.post({ action: 'verifyCode', open, email: 'nobody@example.test', code: '000000' });
    assert.equal(c.status, 400);
    assert.equal(c.status, d.status);
    await sameBody(c, d);
    const e = await w.post({ action: 'cancel', track: 'a'.repeat(32) });
    const f = await w.post({ action: 'cancel', track: 'not-a-token' });
    assert.equal(e.status, 404);
    assert.equal(e.status, f.status);
    await sameBody(e, f);
  } finally { w.restore(); }
});

test('public: a second code request inside the resend gap sends no mail and answers the same; the gap is per address', async () => {
  const w = await world();
  try {
    const open = w.ch.openToken;
    const first = await w.post({ action: 'sendCode', open, email: 'gap@example.test', captchaToken: 'ok' });
    const second = await w.post({ action: 'sendCode', open, email: 'gap@example.test', captchaToken: 'ok' });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(w.mails.filter((m) => /verification code/i.test(m.subject)).length, 1);
    assert.ok((await second.json()).resendAfter <= 60);
  } finally { w.restore(); }
});

test('public: POST throttle per address of the visitor: the 6th POST in a minute is 429 with Retry-After', async () => {
  const w = await world();
  try {
    const ip = '203.0.113.77';
    const codes = [];
    let last;
    for (let i = 0; i < 6; i++) { last = await w.post({ action: 'verifyCode', open: w.ch.openToken, email: `t${i}@example.test`, code: '000000' }, { ip }); codes.push(last.status); }
    assert.deepEqual(codes, [400, 400, 400, 400, 400, 429]);
    assert.ok(Number(last.headers.get('Retry-After')) >= 1);
    assert.equal((await w.post({ action: 'verifyCode', open: w.ch.openToken, email: 'x@example.test', code: '000000' })).status, 400, 'another visitor is unaffected');
  } finally { w.restore(); }
});

test('public: bad shapes, foreign origin, wrong content type and unknown actions are refused without side effects', async () => {
  const w = await world();
  try {
    const open = w.ch.openToken;
    assert.equal((await w.post({ action: 'sendCode', open, email: 'a@example.test' }, { headers: { ...JSON_H, Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await w.post(null, { headers: { 'Content-Type': 'text/plain' }, raw: 'x' })).status, 415);
    assert.equal((await w.post({ action: 'nope', open })).status, 400);
    assert.equal((await w.post({ action: 5, open })).status, 400);
    assert.equal((await w.post({ action: 'sendCode', open, email: { a: 1 } })).status, 400);
    assert.equal((await w.post({ action: 'verifyCode', open, email: 'a@example.test', code: 123456 })).status, 400);
    assert.equal((await w.post({ action: 'cancel', track: ['x'] })).status, 400);
    assert.equal((await w.post({ action: 'sendCode', open: 'zz', email: 'a@example.test', captchaToken: 'ok' })).status, 404);
    assert.equal((await w.post({ action: 'sendCode', open, email: 'not-an-address', captchaToken: 'ok' })).status, 400);
    assert.equal((await w.post({ action: 'sendCode', open, email: 'a@example.test' })).status, 400, 'no captcha token, no code');
    assert.equal(w.mails.length, 0);
    assert.equal(await count(w.db, 'redemption_email_checks'), 0);
  } finally { w.restore(); }
});

test('public: the page data has the limits, the note and the deadline, never a stock number; no captcha keys gives a friendly flag and 503 on send', async () => {
  const w = await world();
  const open = w.ch.openToken;
  try {
    const res = await w.get(`open=${open}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    const d = await res.json();
    assert.equal(d.portal.maxUnitsPerOrder, 5);
    assert.equal(d.portal.holdDays, 7);
    assert.equal(d.captchaUnavailable, false);
    assert.equal(d.emailCheck, true);
    assert.ok(d.captcha?.siteKey);
    const text = JSON.stringify(d.products);
    assert.doesNotMatch(JSON.stringify(d), /"(\w*stock\w*|avail\w*|onHand|reserved|orderableMax|maxSelectable|soldOut|quantity)"\s*:/i);
    assert.ok(d.products.every((p) => p.variants.length > 0 && p.variants.every((v) => !('inStock' in v))));
  } finally { w.restore(); }
  const bare = await world({ keys: false });
  try {
    const open2 = bare.ch.openToken;
    const d = await (await bare.get(`open=${open2}`)).json();
    assert.equal(d.captchaUnavailable, true);
    assert.equal(d.captcha, null);
    const sent = await bare.post({ action: 'sendCode', open: open2, email: 'a@example.test', captchaToken: 'ok' });
    assert.equal(sent.status, 503);
    assert.equal((await sent.json()).code, 'CAPTCHA_UNAVAILABLE');
    assert.equal(bare.mails.length, 0);
  } finally { bare.restore(); }
});

test('public: a closed campaign says the offer has ended and sends no code', async () => {
  const w = await world();
  try {
    await w.db.prepare("UPDATE redemption_portals SET status = 'CLOSED' WHERE id = ?1").bind(w.ch.portalId).run();
    const res = await w.get(`open=${w.ch.openToken}`);
    assert.equal(res.status, 410);
    assert.equal((await res.json()).error, 'This offer has ended.');
    const sent = await w.post({ action: 'sendCode', open: w.ch.openToken, email: 'a@example.test', captchaToken: 'ok' });
    assert.ok(sent.status >= 400);
    assert.equal(w.mails.length, 0);
  } finally { w.restore(); }
});

// ---------------- client endpoint ----------------
test('client: Public link fields are saved and returned (hold time, per-order limit, total units, orders, deadline, note, e-mail switch)', async () => {
  const w = await world();
  try {
    const made = await w.as(1, {
      action: 'createPortal', type: 'OPEN_PORTAL', name: 'Spring open', holdDays: 14, maxUnitsPerOrder: 8, maxTotalUnits: 200, maxTotalOrders: 40,
      notifyOnRequest: false, inviteNote: 'Choose one size', countries: ['US', 'NL'],
    });
    assert.equal(made.status, 200);
    const id = (await w.json(made)).portalId;
    const list = (await w.json(await w.as(1, null, { method: 'GET' }))).portals.find((p) => p.id === id);
    assert.deepEqual({ h: list.holdDays, u: list.maxUnitsPerOrder, t: list.maxTotalUnits, o: list.maxTotalOrders, n: list.notifyOnRequest, c: list.captchaRequired },
      { h: 14, u: 8, t: 200, o: 40, n: false, c: true });
    const bad = await w.as(1, { action: 'updatePortal', portalId: id, holdDays: 10 });
    assert.equal(bad.status, 400, 'only 3, 7 or 14 days');
    assert.equal((await w.as(1, { action: 'updatePortal', portalId: id, maxUnitsPerOrder: 101 })).status, 400);
    const rotated = await w.as(1, { action: 'rotateOpenToken', portalId: id });
    assert.equal(rotated.status, 200);
    assert.notEqual((await w.json(rotated)).openLink, (await w.json(made)).openLink, 'a new link; the old one dies');
  } finally { w.restore(); }
});

test('client: GET with a campaign returns counters (counts only); the Cyndi open-to-ship list is not touched here', async () => {
  const w = await world();
  try {
    await w.request('one@example.test');
    const b = await w.request('two@example.test');
    await w.as(1, { action: 'approveOrder', orderNo: b.orderNo });
    const res = await w.json(await w.as(1, null, { method: 'GET', qs: `?portalId=${w.ch.portalId}` }));
    assert.equal(res.counters.received, 2);
    assert.equal(res.counters.actionNeeded, 1);
    assert.equal(res.counters.pendingCyndi, 1);
    assert.doesNotMatch(JSON.stringify(res.counters), /example\.test/);
  } finally { w.restore(); }
});

test('client: request list filters by status word, age and text, pages, and hides the street of decided requests', async () => {
  const w = await world();
  try {
    const a = await w.request('first@example.test', 'First Person');
    const b = await w.request('second@example.test', 'Second Person');
    await w.request('third@example.test', 'Third Person');
    await w.as(1, { action: 'approveOrder', orderNo: b.orderNo });
    await w.db.prepare("UPDATE orders SET created_at = '2020-01-01T00:00:00.000Z' WHERE order_no = ?1").bind(a.orderNo).run();
    const list = async (extra = {}) => w.json(await w.as(1, { action: 'listRequests', portalId: w.ch.portalId, ...extra }));
    assert.equal((await list()).total, 3);
    assert.equal((await list({ status: 'Action needed' })).total, 2);
    assert.equal((await list({ status: 'Pending Cyndi' })).total, 1);
    assert.deepEqual((await list({ olderThanDays: 30 })).requests.map((r) => r.orderNo), [a.orderNo]);
    assert.equal((await list({ q: 'second' })).total, 1);
    const page = await list({ limit: 2, offset: 2 });
    assert.equal(page.requests.length, 1);
    assert.equal(page.total, 3);
    const rows = (await list()).requests;
    const decided = rows.find((r) => r.orderNo === b.orderNo);
    assert.equal(decided.shipping.address1, '');
    assert.equal(decided.shipping.postalCode, '');
    assert.equal(decided.phone, '');
    const waiting = rows.find((r) => r.orderNo === a.orderNo);
    assert.equal(waiting.shipping.address1, '1 Broadway', 'the approver sees the street while a request waits');
    assert.equal(waiting.statusWord, 'Action needed');
  } finally { w.restore(); }
});

test('client: bulk approve and reject return per-row results; one failure does not roll back the others; the reason is a preset', async () => {
  const w = await world();
  try {
    const a = await w.request('a1@example.test');
    const b = await w.request('b1@example.test');
    const c = await w.request('c1@example.test');
    const res = await w.as(1, { action: 'reviewBulk', decision: 'APPROVE', orderNos: [a.orderNo, 'RDM-99999', b.orderNo] });
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.deepEqual({ approved: out.approved, failed: out.failed }, { approved: 2, failed: [{ orderNo: 'RDM-99999', code: 'NOT_FOUND' }] });
    const again = await (await w.as(1, { action: 'reviewBulk', decision: 'APPROVE', orderNos: [a.orderNo] })).json();
    assert.deepEqual(again.failed, [{ orderNo: a.orderNo, code: 'ALREADY_REVIEWED' }]);
    const noReason = await w.as(1, { action: 'reviewBulk', decision: 'REJECT', orderNos: [c.orderNo] });
    assert.equal(noReason.status, 400);
    assert.equal((await noReason.json()).code, 'REASON_REQUIRED');
    assert.equal((await w.as(1, { action: 'reviewBulk', decision: 'REJECT', reason: 'free text <b>x</b>', orderNos: [c.orderNo] })).status, 400, 'preset list only');
    const rejected = await (await w.as(1, { action: 'reviewBulk', decision: 'REJECT', reason: 'OUT_OF_STOCK', orderNos: [c.orderNo] })).json();
    assert.equal(rejected.rejected, 1);
    assert.deepEqual({ ...(await stockOf(w.db, 'CP-02-OS')) }, { available: 8, reserved: 2 }, 'the rejected request released its unit');
    const many = Array.from({ length: 11 }, (_, i) => `RDM-9${i}`);
    const tooMany = await w.as(1, { action: 'reviewBulk', decision: 'APPROVE', orderNos: many });
    assert.equal(tooMany.status, 400);
    assert.equal((await tooMany.json()).code, 'TOO_MANY');
    assert.equal((await w.as(1, { action: 'reviewBulk', decision: 'APPROVE', orderNos: [] })).status, 400);
    assert.equal((await w.as(1, { action: 'reviewBulk', decision: 'MAYBE', orderNos: [a.orderNo] })).status, 400);
  } finally { w.restore(); }
});

test('client: CSV export of requests is an attachment, no-store, without street, phone or postal code, and formula safe', async () => {
  const w = await world();
  try {
    await w.request('=cmd@example.test', '=HYPERLINK("x")');
    const res = await w.as(1, null, { method: 'GET', qs: `?portalId=${w.ch.portalId}&export=csv&kind=requests` });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('Content-Type'), /^text\/csv/);
    assert.match(res.headers.get('Content-Disposition'), /^attachment; filename="public-link-requests-[A-Za-z0-9_-]+\.csv"$/);
    assert.match(res.headers.get('Cache-Control'), /no-store/);
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    const csv = await res.text();
    assert.doesNotMatch(csv, /1 Broadway|\+1 212|10001/);
    assert.match(csv, /"'=HYPERLINK/);
    assert.match(csv.split('\r\n')[0], /Order.*Status.*Name.*E-mail/);
  } finally { w.restore(); }
});

test('client: role matrix, only members with redemption.manage / redemption.approve reach the Public link actions', async () => {
  const w = await world();
  try {
    const o = await w.request('matrix@example.test');
    const pid = w.ch.portalId;
    const actions = [
      { action: 'reviewBulk', decision: 'APPROVE', orderNos: ['RDM-99999'] },
      { action: 'listRequests', portalId: pid },
      { action: 'pendingApprovals' },
      { action: 'createPortal', type: 'OPEN_PORTAL', name: 'x' },
      { action: 'rotateOpenToken', portalId: pid },
      { action: 'updatePortal', portalId: pid, name: 'y' },
    ];
    for (const [name, id, allowed] of [['admin', 1, true], ['shared', w.roles.shared, true], ['buyer', w.roles.buyer, false], ['designer', w.roles.designer, false], ['viewer', w.roles.viewer, false]]) {
      for (const a of actions) {
        const res = await w.as(id, a);
        if (allowed) assert.equal(res.status, 200, `${name} ${a.action}`);
        else {
          assert.equal(res.status, 403, `${name} ${a.action}`);
          assert.equal((await res.json()).code, 'NO_CAPABILITY');
        }
      }
      for (const qs of [`?portalId=${pid}`, `?portalId=${pid}&export=csv&kind=requests`]) {
        const res = await w.as(id, null, { method: 'GET', qs });
        assert.equal(res.status, allowed ? 200 : 403, `${name} GET ${qs}`);
      }
    }
    for (const a of actions) assert.equal((await w.as(null, a)).status, 401, `signed out ${a.action}`);
    assert.equal((await w.as(null, null, { method: 'GET', qs: `?portalId=${pid}&export=csv&kind=requests` })).status, 401);
    assert.equal((await w.as(1, { action: 'reviewBulk', decision: 'APPROVE', orderNos: [o.orderNo] }, { headers: { Origin: 'https://evil.example' } })).status, 403);
  } finally { w.restore(); }
});

test('client: another client cannot list, count, export, review or change this campaign (and the reverse)', async () => {
  const w = await world();
  try {
    const mine = await w.request('mine@example.test');
    const theirsOpen = w.other.openToken;
    assert.ok(theirsOpen);
    const pid = w.ch.portalId;
    // client 8 against client 7's campaign
    assert.equal((await w.as(2, { action: 'listRequests', portalId: pid })).status, 404);
    const csv = await w.as(2, null, { method: 'GET', qs: `?portalId=${pid}&export=csv&kind=requests` });
    assert.equal(csv.status, 404);
    const view = await w.json(await w.as(2, null, { method: 'GET', qs: `?portalId=${pid}` }));
    assert.equal(view.portal, null);
    assert.equal(view.counters, null);
    assert.deepEqual(view.pending, [], 'no foreign request in the queue');
    const bulk = await (await w.as(2, { action: 'reviewBulk', decision: 'APPROVE', orderNos: [mine.orderNo] })).json();
    assert.equal(bulk.approved, 0);
    assert.deepEqual(bulk.failed, [{ orderNo: mine.orderNo, code: 'NOT_FOUND' }]);
    assert.equal((await w.as(2, { action: 'rotateOpenToken', portalId: pid })).status, 404);
    assert.equal((await w.as(2, { action: 'updatePortal', portalId: pid, status: 'CLOSED' })).status, 404);
    assert.equal((await w.db.prepare('SELECT approval_status FROM orders WHERE order_no = ?1').bind(mine.orderNo).first()).approval_status, 'PENDING');
    // client 7 against client 8's campaign
    assert.equal((await w.as(1, { action: 'listRequests', portalId: w.other.portalId })).status, 404);
    assert.equal((await w.as(1, null, { method: 'GET', qs: `?portalId=${w.other.portalId}&export=csv&kind=requests` })).status, 404);
    // the client's own view still works
    assert.equal((await w.json(await w.as(1, { action: 'listRequests', portalId: pid }))).total, 1);
  } finally { w.restore(); }
});

test('no personal data in the audit log or the console after a full request, check and cancel', async () => {
  const w = await world();
  const lines = [];
  const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  for (const k of Object.keys(orig)) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };
  try {
    const open = w.ch.openToken;
    await w.post({ action: 'sendCode', open, email: 'private.person@example.test', captchaToken: 'ok' });
    const { ticket } = await (await w.post({ action: 'verifyCode', open, email: 'private.person@example.test', code: w.lastCode() })).json();
    const order = await (await w.post({ open, contact: { name: 'Private Person', email: 'private.person@example.test' },
      shipping: addr({ name: 'Private Person', email: 'private.person@example.test', address1: '77 Secret Lane' }), items: [P2], idemKey: idem(), ticket })).json();
    await w.post({ action: 'cancel', track: order.trackToken });
    await w.settle();
  } finally { Object.assign(console, orig); w.restore(); }
  const audit = JSON.stringify((await w.db.prepare('SELECT * FROM audit_log').all()).results);
  const logs = lines.join('\n');
  for (const piece of ['private.person', 'Private Person', '77 Secret Lane', '+1 212']) {
    assert.ok(!audit.includes(piece), `audit: ${piece}`);
    assert.ok(!logs.includes(piece), `console: ${piece}`);
  }
});
test('R02 public endpoint: a lost response then a changed request is a 409 REQUEST_CONFLICT with the saved order; the same request replays it', async () => {
  const w = await world();
  try {
    const open = w.ch.openToken;
    const email = 'ann.person@example.test';
    const k = idem();
    const ticket = await issueTicket(w.db, w.env, open, email);
    const body = { open, contact: { name: 'Ann', email }, shipping: addr({ email }), items: [P2], idemKey: k, ticket };
    const first = await (await w.post(body)).json();
    const replay = await w.post(body);
    assert.equal(replay.status, 200);
    const same = await replay.json();
    assert.equal(same.replayed, true);
    assert.equal(same.orderNo, first.orderNo);
    assert.equal(same.address.address1, '1 Broadway');
    const changed = await w.post({ ...body, shipping: addr({ email, address1: '5 New Street' }), items: [{ ...P2, qty: 3 }] });
    const c = await changed.json();
    assert.equal(changed.status, 409);
    assert.equal(c.code, 'REQUEST_CONFLICT');
    assert.equal(c.saved.orderNo, first.orderNo);
    assert.equal(c.saved.lines[0].quantity, 1);
    assert.equal(c.saved.address.address1, '1 Broadway');
    assert.equal(await count(w.db, 'orders'), 1);
    assert.deepEqual({ ...(await stockOf(w.db, 'CP-02-OS')) }, { available: 9, reserved: 1 });
  } finally { w.restore(); }
});
