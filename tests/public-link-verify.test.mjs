// Public link e-mail check: code, tries, expiry, resend, ticket (single use, bound to address and campaign), no reservation before the
// check, duplicate key, throttles, no personal data in the check table or the logs.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/public-link-verify.test.mjs   Every name and address below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmEmailCode, getPortal, requestEmailCode, reviewRedemptionOrder, submitRedemption as submitLib } from '../functions/_lib/redemption.js';
import { CODE_MAX_TRIES, CODE_TTL_MS, TICKET_TTL_MS, normaliseEmailKey, timingSafeHex } from '../functions/_lib/redemption-verify.js';
import { addr, count, fixture, idem, issueTicket, makeChannel, stockOf } from './helpers/redemption-fixture.mjs';
const KEYS = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };
const ENV = { ...KEYS, RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Cyndi <no-reply@example.test>', AUDIT_IP_SECRET: 'unit-test-secret' };
const P2 = { productId: 'p2', size: 'OS', qty: 1 };
// One fetch for both the captcha provider (always passes) and the mail provider (recorded).
function net() {
  const mails = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes('challenges.cloudflare.com')) return { ok: true, json: async () => ({ success: true }) };
    mails.push(JSON.parse(init.body));
    return { ok: true, status: 200, text: async () => '' };
  };
  const lastCode = () => /verification code is (\d{6})/.exec(mails.at(-1)?.text || '')?.[1];
  return { mails, fetchImpl, lastCode };
}
async function world() {
  const fx = await fixture();
  const ch = await makeChannel(fx.db, fx.customer, { captcha: true, items: [{ productId: 'p2', maxQty: null }] });
  const n = net();
  let ipSeq = 0;
  const send = (email, extra = {}) => requestEmailCode(fx.db, ENV, { open: ch.openToken, email, captchaToken: 'ok', ip: `203.0.113.${++ipSeq}`, fetchImpl: n.fetchImpl, ...extra });
  const check = (email, code, extra = {}) => confirmEmailCode(fx.db, ENV, { open: ch.openToken, email, code, ip: `198.51.100.${++ipSeq}`, ...extra });
  const submit = (email, ticket, extra = {}) => submitLib(fx.db, ENV, {
    open: ch.openToken, contact: { name: 'Alex', email }, shipping: addr({ email }), items: [P2], ticket, idemKey: idem(), ...extra,
  });
  // the full path: code mailed, code typed, ticket back
  const verified = async (email) => { await send(email); return (await check(email, n.lastCode())).ticket; };
  return { ...fx, ...ch, ...n, send, check, submit, verified };
}
const wrong = (code) => (code === '000000' ? '000001' : '000000');
const invalid = (e) => e.status === 400 && e.code === 'CODE_INVALID';

test('happy path: code by e-mail, ticket back, one request; the code mail carries the code only', async () => {
  const w = await world();
  assert.deepEqual({ ...(await w.send('Ann.Person@Example.test')) }, { ok: true, resendAfter: 60 });
  assert.equal(w.mails.length, 1);
  const mail = w.mails[0];
  assert.match(mail.subject, /^Your verification code$/);
  assert.match(w.lastCode(), /^\d{6}$/);
  assert.doesNotMatch(mail.subject + mail.text + mail.html, /Ann|Person|RDM-|Order number/i, 'no name, no order number in the code mail');
  assert.equal(mail.to[0], 'ann.person@example.test');
  const { ticket, expiresInMinutes } = await w.check('ann.person@example.test', w.lastCode());
  assert.match(ticket, /^EC-[a-f0-9]{24}\.[a-f0-9]{48}$/);
  assert.equal(expiresInMinutes, 60);
  const order = await w.submit('ann.person@example.test', ticket);
  assert.equal(order.approvalStatus, 'PENDING');
  const claim = await w.db.prepare('SELECT verified_at, email_key FROM redemption_claims WHERE order_no = ?1').bind(order.orderNo).first();
  assert.ok(claim.verified_at && claim.email_key === 'ann.person@example.test');
  assert.ok(await w.db.prepare('SELECT consumed_at FROM redemption_email_checks').first().then((r) => r.consumed_at), 'the ticket is consumed');
});
test('the check table holds no address, no plain code and no ticket secret', async () => {
  const w = await world();
  const ticket = await w.verified('secret.person@example.test');
  const code = w.mails[0].text.match(/\d{6}/)[0];
  const rows = JSON.stringify((await w.db.prepare('SELECT * FROM redemption_email_checks').all()).results);
  assert.doesNotMatch(rows, /secret\.person|example\.test|@/);
  assert.ok(!rows.includes(code), 'the code is stored only as a salted hash');
  assert.ok(!rows.includes(ticket.split('.')[1]), 'the ticket secret is stored only as a hash');
  const r = (await w.db.prepare('SELECT email_key, code_hash, salt FROM redemption_email_checks').first());
  assert.match(r.email_key, /^[a-f0-9]{48}$/);
  assert.match(r.code_hash, /^[a-f0-9]{64}$/);
});
test('wrong codes: five tries, then even the right code is refused; every refusal reads the same', async () => {
  const w = await world();
  await w.send('a@example.test');
  const code = w.lastCode();
  const messages = new Set();
  for (let i = 0; i < CODE_MAX_TRIES; i++) {
    await assert.rejects(() => w.check('a@example.test', wrong(code)), (e) => { messages.add(e.message); return invalid(e); });
  }
  await assert.rejects(() => w.check('a@example.test', code), (e) => { messages.add(e.message); return invalid(e); });
  assert.equal(messages.size, 1, 'one generic message');
  // unknown address, malformed code and no code at all read the same
  await assert.rejects(() => w.check('nobody@example.test', '123456'), (e) => { messages.add(e.message); return invalid(e); });
  await assert.rejects(() => w.check('a@example.test', 'abc'), (e) => { messages.add(e.message); return invalid(e); });
  assert.equal(messages.size, 1);
  assert.equal(await count(w.db, 'orders'), 0);
});
test('parallel guesses cannot beat the try limit', async () => {
  const w = await world();
  await w.send('a@example.test');
  const code = w.lastCode();
  const guesses = Array.from({ length: 12 }, (_, i) => String(100000 + i)).filter((g) => g !== code);
  await Promise.allSettled(guesses.map((g) => w.check('a@example.test', g)));
  assert.equal((await w.db.prepare('SELECT tries FROM redemption_email_checks').first()).tries, CODE_MAX_TRIES);
  await assert.rejects(() => w.check('a@example.test', code), invalid);
});
test('an expired code is refused; a code is valid for 15 minutes', async () => {
  const w = await world();
  await w.send('a@example.test');
  const code = w.lastCode();
  await assert.rejects(() => w.check('a@example.test', code, { now: Date.now() + CODE_TTL_MS + 1000 }), invalid);
  await w.send('b@example.test');
  assert.ok((await w.check('b@example.test', w.lastCode(), { now: Date.now() + CODE_TTL_MS - 60000 })).ticket);
});
test('resend: nothing new is sent within 60 seconds and the reply is the same; a new code replaces the old one; 3 codes a day per address', async () => {
  const w = await world();
  const first = await w.send('a@example.test');
  const code1 = w.lastCode();
  const again = await w.send('a@example.test');
  assert.equal(first.ok && again.ok, true);
  assert.deepEqual(Object.keys(first), Object.keys(again), 'the same shape of reply');
  assert.ok(again.resendAfter >= 1 && again.resendAfter <= 60);
  assert.equal(w.mails.length, 1, 'no second mail inside the gap');
  const later = Date.now() + 61000;
  await w.send('a@example.test', { now: later });
  assert.equal(w.mails.length, 2);
  const code2 = w.lastCode();
  if (code2 !== code1) await assert.rejects(() => w.check('a@example.test', code1), invalid, 'the old code died with the new one');
  await w.send('a@example.test', { now: later + 61000 });
  assert.equal(w.mails.length, 3);
  // the fourth request of the day hits the per-address limit (429, generic)
  await assert.rejects(() => w.send('a@example.test', { now: later + 130000 }), (e) => e.status === 429 && e.code === 'RATE_LIMITED');
  assert.equal(w.mails.length, 3);
});
test('the same reply whether the address already has a request or never asked', async () => {
  const w = await world();
  const t = await w.verified('known@example.test');
  await w.submit('known@example.test', t);
  const known = await w.send('known@example.test');
  const unknown = await w.send('stranger@example.test');
  assert.deepEqual({ ...known }, { ...unknown });
  assert.equal(w.mails.at(-1).to[0], 'stranger@example.test');
});
test('per-IP, per-campaign and per-address limits on codes; per-IP limit on checks; throttle failure fails closed', async () => {
  const w = await world();
  const ip = '203.0.113.200';
  for (let i = 0; i < 5; i++) await w.send(`p${i}@example.test`, { ip });
  await assert.rejects(() => w.send('p9@example.test', { ip }), (e) => e.status === 429 && e.code === 'RATE_LIMITED');
  assert.equal(w.mails.length, 5);
  const chk = '198.51.100.222';
  for (let i = 0; i < 30; i++) await assert.rejects(() => w.check('p0@example.test', wrong('123456'), { ip: chk }), (e) => e.status === 400 || e.status === 429);
  await assert.rejects(() => w.check('p0@example.test', '123456', { ip: chk }), (e) => e.status === 429 && e.code === 'RATE_LIMITED');
  w.sqlite.exec('DROP TABLE redemption_throttle');
  await assert.rejects(() => w.send('q@example.test'), (e) => e.status === 503 && e.code === 'THROTTLE_UNAVAILABLE');
});
test('a bad address, a missing captcha or an unconfigured mailer sends nothing and stores nothing', async () => {
  const w = await world();
  await assert.rejects(() => w.send('not-an-address'), (e) => e.status === 400 && e.code === 'EMAIL_INVALID');
  await assert.rejects(() => w.send('a@example.test', { captchaToken: '' }), (e) => e.code === 'CAPTCHA_REQUIRED');
  await assert.rejects(() => requestEmailCode(w.db, { ...KEYS }, { open: w.openToken, email: 'a@example.test', captchaToken: 'ok', ip: '203.0.113.5', fetchImpl: w.fetchImpl }),
    (e) => e.status === 503 && e.code === 'MAIL_UNAVAILABLE');
  assert.equal(await count(w.db, 'redemption_email_checks'), 0);
  assert.equal(w.mails.length, 0);
});
test('a failed mail leaves no usable row behind', async () => {
  const w = await world();
  const fetchImpl = async (url) => (String(url).includes('challenges') ? { ok: true, json: async () => ({ success: true }) } : { ok: false, status: 500, text: async () => '' });
  await assert.rejects(() => w.send('a@example.test', { fetchImpl }), (e) => e.status === 503 && e.code === 'MAIL_UNAVAILABLE');
  assert.equal(await count(w.db, 'redemption_email_checks'), 0);
});
test('no ticket, no request: no order, no claim, no reserved stock, no verification burnt', async () => {
  const w = await world();
  const before = await stockOf(w.db, 'CP-02-OS');
  for (const ticket of [undefined, null, '', 'nonsense', 'EC-000000000000000000000000.' + 'a'.repeat(48)]) {
    await assert.rejects(() => w.submit('a@example.test', ticket), (e) => e.status === 403 && e.code === 'TICKET_INVALID', String(ticket));
  }
  assert.equal(await count(w.db, 'orders'), 0);
  assert.equal(await count(w.db, 'redemption_claims'), 0);
  assert.equal(await count(w.db, 'order_stock_lines'), 0);
  assert.deepEqual(await stockOf(w.db, 'CP-02-OS'), before);
});
test('asking for a code and checking it reserves nothing', async () => {
  const w = await world();
  const before = await stockOf(w.db, 'CP-02-OS');
  await w.verified('a@example.test');
  assert.equal(await count(w.db, 'orders'), 0);
  assert.equal(await count(w.db, 'redemption_claims'), 0);
  assert.deepEqual(await stockOf(w.db, 'CP-02-OS'), before);
});
test('a ticket is used once; the second submit with it is refused with no new order', async () => {
  const w = await world();
  const ticket = await w.verified('a@example.test');
  await w.submit('a@example.test', ticket);
  await assert.rejects(() => w.submit('a@example.test', ticket), (e) => e.status === 403 && e.code === 'TICKET_INVALID');
  assert.equal(await count(w.db, 'orders'), 1);
  assert.equal((await stockOf(w.db, 'CP-02-OS')).reserved, 1);
});
test('a refused submit does not burn the ticket (the batch rolls back)', async () => {
  const w = await world();
  const ticket = await w.verified('a@example.test');
  await assert.rejects(() => w.submit('a@example.test', ticket, { items: [{ ...P2, qty: 6 }] }), (e) => e.code === 'MAX_PER_PERSON');
  await assert.rejects(() => w.submit('a@example.test', ticket, { items: [{ ...P2, qty: 5 }], shipping: addr({ city: '' }) }), (e) => e.status === 400);
  assert.equal(await count(w.db, 'orders'), 0);
  assert.equal((await w.submit('a@example.test', ticket)).ok, true, 'the same ticket still works for a valid request');
});
test('a ticket is tied to its address and its campaign', async () => {
  const w = await world();
  const other = await makeChannel(w.db, w.customer, { name: 'Second', captcha: true, items: [{ productId: 'p2', maxQty: null }] });
  const ticket = await w.verified('a@example.test');
  await assert.rejects(() => w.submit('b@example.test', ticket), (e) => e.status === 403 && e.code === 'TICKET_INVALID', 'another address');
  await assert.rejects(() => submitLib(w.db, ENV, {
    open: other.openToken, contact: { name: 'A', email: 'a@example.test' }, shipping: addr(), items: [P2], ticket,
  }), (e) => e.status === 403 && e.code === 'TICKET_INVALID', 'another campaign');
  assert.equal(await count(w.db, 'orders'), 0);
  assert.ok((await w.submit('a@example.test', ticket)).orderNo, 'its own address and campaign: fine');
});
test('a ticket expires after 60 minutes', async () => {
  const w = await world();
  await w.send('a@example.test');
  const { ticket } = await w.check('a@example.test', w.lastCode(), { now: Date.now() - TICKET_TTL_MS + 120000 });
  // issued "58 minutes ago": still valid now; two minutes later it is not
  assert.ok((await w.submit('a@example.test', ticket)).orderNo);
  await w.send('b@example.test');
  const old = await w.check('b@example.test', w.lastCode(), { now: Date.now() - TICKET_TTL_MS - 1000 });
  await assert.rejects(() => w.submit('b@example.test', old.ticket), (e) => e.status === 403 && e.code === 'TICKET_INVALID');
});
test('one code gives one ticket: checking the same code twice returns a ticket once', async () => {
  const w = await world();
  await w.send('a@example.test');
  const code = w.lastCode();
  const results = await Promise.allSettled([w.check('a@example.test', code), w.check('a@example.test', code)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  await assert.rejects(() => w.check('a@example.test', code), invalid);
});
test('concurrent submits with one ticket create one request and one reservation', async () => {
  const w = await world();
  const ticket = await w.verified('a@example.test');
  const results = await Promise.allSettled([w.submit('a@example.test', ticket), w.submit('a@example.test', ticket), w.submit('a@example.test', ticket)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  for (const r of results.filter((x) => x.status === 'rejected')) assert.ok([403, 409].includes(r.reason.status), String(r.reason.message));
  assert.equal(await count(w.db, 'orders'), 1);
  assert.equal(await count(w.db, 'redemption_claims'), 1);
  assert.equal((await stockOf(w.db, 'CP-02-OS')).reserved, 1);
  assert.equal(await count(w.db, 'batch_guard'), 0);
});
test('the same idempotency key replays the first result without a ticket', async () => {
  const w = await world();
  const ticket = await w.verified('a@example.test');
  const key = idem();
  const first = await w.submit('a@example.test', ticket, { idemKey: key });
  const replay = await w.submit('a@example.test', null, { idemKey: key });
  assert.equal(replay.replayed, true);
  assert.equal(replay.orderNo, first.orderNo);
});
test('duplicate key: lowercase, +tag removed, gmail dots removed; one active request per person, freed again when closed', async () => {
  assert.equal(normaliseEmailKey(' Jane.Doe+gifts@Gmail.com '), 'janedoe@gmail.com');
  assert.equal(normaliseEmailKey('j.a.n.e@googlemail.com'), 'jane@gmail.com');
  assert.equal(normaliseEmailKey('jane.doe+x@example.test'), 'jane.doe@example.test', 'dots stay for other providers');
  assert.equal(normaliseEmailKey('+odd@example.test'), '+odd@example.test', 'a leading plus is not a tag');
  assert.equal(normaliseEmailKey('not an address'), 'not an address');
  const w = await world();
  const first = await w.submit('jane.doe@gmail.com', await w.verified('jane.doe@gmail.com'));
  // (the variants share one code allowance with the address, so their tickets are written directly here)
  for (const variant of ['janedoe@gmail.com', 'Jane.Doe+promo@gmail.com', 'j.a.n.e.d.o.e@googlemail.com']) {
    const t = await issueTicket(w.db, ENV, w.openToken, variant);
    await assert.rejects(() => w.submit(variant, t), (e) => e.status === 409 && e.code === 'EMAIL_USED', variant);
  }
  assert.equal(await count(w.db, 'orders'), 1);
  // Another provider keeps its dots: a.b@ and ab@ are different people there.
  await w.submit('a.b@example.test', await w.verified('a.b@example.test'));
  await w.submit('ab@example.test', await w.verified('ab@example.test'));
  // Freed when the request is rejected: the same person can ask again with a fresh check.
  await reviewRedemptionOrder(w.db, first.orderNo, 'REJECT', 'x', 'OTHER', { role: 'client', customerId: '1' });
  assert.ok((await w.submit('janedoe+again@gmail.com', await issueTicket(w.db, ENV, w.openToken, 'janedoe+again@gmail.com'))).orderNo);
});
test('the old e-mail unique index and the new key index both exist on the migrated database', async () => {
  const w = await world();
  const names = (await w.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all()).results.map((r) => r.name);
  assert.ok(names.includes('ux_claims_email') && names.includes('ux_claims_email_key'));
  assert.equal((await getPortal(w.db, w.customer, w.portalId)).captchaRequired, true);
});
test('nothing the check writes to the console contains an address, a code or a ticket', async () => {
  const w = await world();
  const logged = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(saved)) console[k] = (...a) => logged.push(a.map(String).join(' '));
  try {
    const ticket = await w.verified('tracked.person@example.test');
    await assert.rejects(() => w.check('tracked.person@example.test', '999999'));
    await w.submit('tracked.person@example.test', ticket);
    await assert.rejects(() => w.submit('tracked.person@example.test', ticket));
  } finally { Object.assign(console, saved); }
  const out = logged.join('\n');
  assert.doesNotMatch(out, /tracked\.person|example\.test|EC-|\b\d{6}\b/);
});
test('timingSafeHex compares equal-length strings and refuses different lengths', () => {
  assert.equal(timingSafeHex('abcd', 'abcd'), true);
  assert.equal(timingSafeHex('abcd', 'abce'), false);
  assert.equal(timingSafeHex('abcd', 'abc'), false);
  assert.equal(timingSafeHex('', ''), true);
  assert.equal(timingSafeHex(null, 'a'), false);
});
