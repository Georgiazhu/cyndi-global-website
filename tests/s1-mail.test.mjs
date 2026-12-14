// S1 mail: invite state machine, recipient notice outbox, mail modes. Run: node --test tests/s1-mail.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addr, count, fixture, makeChannel, submitRedemption } from './helpers/redemption-fixture.mjs';
import { mailConfigured, mailSend, sendRedemptionInviteEmail } from '../functions/_lib/mailer.js';
import {
  INVITE_SEND_BATCH, SENDING_STALE_MS, mailBaseUrl, notifyOrder, renderRecipientMail, sendPortalInvites,
  sendRecipientNotice,
} from '../functions/_lib/redemption-mail.js';
import {
  getInviteTokens, listInvites, markInvitesSent, reviewRedemptionOrder, updatePortal,
} from '../functions/_lib/redemption.js';

const RESEND = { RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Cyndi <no-reply@example.com>' };
function recorder(failFor = () => false) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    return failFor(body) ? { ok: false, status: 500, text: async () => '' } : { ok: true, status: 200, text: async () => '' };
  };
  return { calls, fetchImpl };
}
const names = (n) => Array.from({ length: n }, (_, i) => ({ name: `Person ${i}`, email: `p${i}@example.com` }));
const statusOf = async (db, portalId) => {
  const rows = (await db.prepare('SELECT email_status AS s, COUNT(*) AS n FROM redemption_invites WHERE portal_id = ?1 GROUP BY email_status').bind(portalId).all()).results;
  return Object.fromEntries(rows.map((r) => [r.s, r.n]));
};
const REQ = 'https://app.example.com/api/portal/portals/';

test('invites: a double click sends each invitation once, with an idempotency key; 10 per call, caller loops on remaining', async () => {
  const { db, customer } = await fixture();
  const { portalId } = await makeChannel(db, customer, { type: 'PERSONAL_LINK', invites: names(23) });
  const { calls, fetchImpl } = recorder();
  const run = () => sendPortalInvites(db, RESEND, customer, portalId, { requestUrl: REQ, fetchImpl });
  const [a, b] = await Promise.all([run(), run()]);
  assert.equal(a.sent + b.sent, 20, 'two overlapping clicks together claimed 2 x 10, never the same row twice');
  assert.equal(new Set(calls.map((c) => c.body.to[0])).size, 20, 'no address mailed twice');
  assert.equal(Math.max(a.sent, b.sent), INVITE_SEND_BATCH);
  let last;
  for (let i = 0; i < 5 && (last = await run()).remaining > 0; i++);
  assert.deepEqual(await statusOf(db, portalId), { SENT: 23 });
  assert.equal(calls.length, 23, 'exactly one mail per invitation');
  const again = await run();
  assert.deepEqual({ sent: again.sent, failed: again.failed, remaining: again.remaining }, { sent: 0, failed: 0, remaining: 0 });
  assert.equal(calls.length, 23, 'a later click sends nothing');
  const keys = calls.map((c) => c.headers['Idempotency-Key']);
  assert.ok(keys.every((k) => /^rdm-invite-IN-[0-9a-f]+-1$/.test(k)), keys[0]);
  assert.equal(new Set(keys).size, 23);
  assert.ok(calls[0].body.html.includes('https://app.example.com/redeem/?token='));
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  const inv = (await listInvites(db, customer, portalId))[0];
  assert.equal(inv.emailStatus, 'SENT');
  assert.equal(inv.sendCount, 1);
});

test('invites: a stale SENDING claim (> 10 min) is re-claimed, a fresh one is not', async () => {
  const { db, sqlite, customer } = await fixture();
  const { portalId } = await makeChannel(db, customer, { type: 'PERSONAL_LINK', invites: names(2) });
  const [first, second] = (await getInviteTokens(db, customer, portalId)).map((t) => t.id);
  const old = new Date(Date.now() - SENDING_STALE_MS - 60_000).toISOString();
  const fresh = new Date().toISOString();
  sqlite.prepare("UPDATE redemption_invites SET email_status='SENDING', sending_at=?, send_count=1 WHERE id=?").run(`${old}#ab12`, first);
  sqlite.prepare("UPDATE redemption_invites SET email_status='SENDING', sending_at=?, send_count=1 WHERE id=?").run(`${fresh}#cd34`, second);
  const { calls, fetchImpl } = recorder();
  const res = await sendPortalInvites(db, RESEND, customer, portalId, { requestUrl: REQ, fetchImpl });
  assert.equal(res.sent, 1);
  assert.equal(calls.length, 1);
  const rows = Object.fromEntries(sqlite.prepare('SELECT id, email_status, send_count FROM redemption_invites').all().map((r) => [r.id, r]));
  assert.equal(rows[first].email_status, 'SENT');
  assert.equal(rows[first].send_count, 2, 're-claim bumps send_count, so the provider idempotency key changes');
  assert.equal(rows[second].email_status, 'SENDING', 'someone else is sending that one right now');
});

test('invites: daily cap stops at the limit and leaves the rest PENDING; the cap is per client', async () => {
  const { db, customer } = await fixture();
  const { portalId } = await makeChannel(db, customer, { type: 'PERSONAL_LINK', invites: names(5) });
  const { calls, fetchImpl } = recorder();
  const env = { ...RESEND, REDEEM_MAIL_DAILY_LIMIT: '3' };
  const res = await sendPortalInvites(db, env, customer, portalId, { requestUrl: REQ, fetchImpl });
  assert.equal(res.sent, 3);
  assert.equal(res.remaining, 2);
  const next = await sendPortalInvites(db, env, customer, portalId, { requestUrl: REQ, fetchImpl });
  assert.deepEqual({ sent: next.sent, reason: next.reason, remaining: next.remaining }, { sent: 0, reason: 'daily_limit', remaining: 2 });
  assert.equal(calls.length, 3);
  assert.deepEqual(await statusOf(db, portalId), { SENT: 3, PENDING: 2 });
});

test('invites: with no mail provider nothing is claimed; failures keep only a reason code and are retried later', async () => {
  const { db, customer } = await fixture();
  const { portalId } = await makeChannel(db, customer, { type: 'PERSONAL_LINK', invites: names(3) });
  const res = await sendPortalInvites(db, {}, customer, portalId, { requestUrl: REQ });
  assert.deepEqual({ sent: res.sent, failed: res.failed, reason: res.reason, remaining: res.remaining }, { sent: 0, failed: 0, reason: 'not_configured', remaining: 3 });
  assert.deepEqual(await statusOf(db, portalId), { PENDING: 3 }, 'nothing moved to SENDING');
  const failing = recorder((b) => b.to[0] === 'p1@example.com');
  const r2 = await sendPortalInvites(db, RESEND, customer, portalId, { requestUrl: REQ, fetchImpl: failing.fetchImpl });
  assert.deepEqual({ sent: r2.sent, failed: r2.failed, remaining: r2.remaining }, { sent: 2, failed: 1, remaining: 0 });
  const failed = (await listInvites(db, customer, portalId)).find((i) => i.emailStatus === 'FAILED');
  assert.equal(failed.emailError, 'provider_error', 'a reason code, never provider text');
  const ok = recorder();
  const r3 = await sendPortalInvites(db, RESEND, customer, portalId, { requestUrl: REQ, fetchImpl: ok.fetchImpl });
  assert.equal(r3.sent, 1, 'only the FAILED one is retried');
  assert.equal(ok.calls.length, 1);
  assert.equal(ok.calls[0].body.to[0], 'p1@example.com');
  assert.deepEqual(await statusOf(db, portalId), { SENT: 3 });
});

test('invites: only ACTIVE personal-link channels of the caller; selected ids only; markSent never downgrades', async () => {
  const { db, sqlite, customer, other } = await fixture();
  const draft = await makeChannel(db, customer, { type: 'PERSONAL_LINK', invites: names(2), status: 'DRAFT' });
  await assert.rejects(() => sendPortalInvites(db, RESEND, customer, draft.portalId, { requestUrl: REQ }), (e) => e.status === 409);
  const open = await makeChannel(db, customer, { type: 'OPEN_PORTAL' });
  await assert.rejects(() => sendPortalInvites(db, RESEND, customer, open.portalId, { requestUrl: REQ }), (e) => e.status === 409);
  await assert.rejects(() => sendPortalInvites(db, RESEND, other, draft.portalId, { requestUrl: REQ }), (e) => e.status === 404);
  const live = await makeChannel(db, customer, { type: 'PERSONAL_LINK', invites: names(4) });
  const ids = (await getInviteTokens(db, customer, live.portalId)).map((t) => t.id);
  const { calls, fetchImpl } = recorder();
  const res = await sendPortalInvites(db, RESEND, customer, live.portalId, { ids: [ids[0], ids[2], 'IN-not-mine'], requestUrl: REQ, fetchImpl });
  assert.equal(res.sent, 2);
  assert.equal(calls.length, 2);
  // Manual "I sent these myself": PENDING -> SENT only; SENDING and SENT rows are untouched.
  sqlite.prepare("UPDATE redemption_invites SET email_status='SENDING', sending_at='x' WHERE id=?").run(ids[1]);
  const m = await markInvitesSent(db, customer, live.portalId, ids);
  assert.equal(m.updated, 1, 'only the PENDING row moved');
  assert.equal(sqlite.prepare('SELECT email_status FROM redemption_invites WHERE id=?').get(ids[1]).email_status, 'SENDING');
  // A paused channel cannot send either.
  await updatePortal(db, customer, live.portalId, { status: 'PAUSED' }, 'admin', {});
  await assert.rejects(() => sendPortalInvites(db, RESEND, customer, live.portalId, { requestUrl: REQ }), (e) => e.status === 409);
});

test('invites on a draft campaign: nothing is mailed to anybody (preview e-mails are a separate action to the member)', async () => {
  const { db, customer } = await fixture();
  const { portalId } = await makeChannel(db, customer, { type: 'PERSONAL_LINK', invites: names(8), status: 'DRAFT' });
  const { calls, fetchImpl } = recorder();
  await assert.rejects(() => sendPortalInvites(db, RESEND, customer, portalId, { requestUrl: REQ, fetchImpl }), (e) => e.status === 409 && /Activate/.test(e.message));
  assert.equal(calls.length, 0);
  assert.deepEqual(await statusOf(db, portalId), { PENDING: 8 });
});
test('mailSend: Resend headers, escaped HTML, CR/LF stripped from the subject, bad recipients refused, log mode prints the domain only', async () => {
  const { calls, fetchImpl } = recorder();
  const res = await sendRedemptionInviteEmail(RESEND, 'jane@example.com', '<img src=x onerror=alert(1)>', 'https://app.example.com/redeem/?token=abc"onmouseover="x', 'Title\r\nBcc: evil@example.com',
    { fetchImpl, idempotencyKey: 'rdm-invite-IN-1-1' });
  assert.equal(res.sent, true);
  const [c] = calls;
  assert.equal(c.headers.Authorization, 'Bearer re_test_key');
  assert.equal(c.headers['Idempotency-Key'], 'rdm-invite-IN-1-1');
  assert.doesNotMatch(c.body.subject, /[\r\n]/);
  assert.doesNotMatch(c.body.html, /<img src=x/);
  assert.match(c.body.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(c.body.html, /token=abc"onmouseover/);
  assert.equal(c.body.from, 'Cyndi <no-reply@example.com>');
  for (const bad of ['', 'nope', 'a@b', 'a b@example.com', 'a@example.com,b@example.com', 'a@example.com\r\nBcc: x@example.com', '<a@example.com>']) {
    assert.deepEqual(await mailSend(RESEND, { to: bad, subject: 's', text: 't', html: 'h' }, fetchImpl), { sent: false, reason: 'invalid_recipient' }, JSON.stringify(bad));
  }
  assert.equal(calls.length, 1);
  assert.deepEqual(await mailSend({}, { to: 'a@example.com', subject: 's' }, fetchImpl), { sent: false, reason: 'not_configured' });
  const logs = [];
  const orig = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  try {
    const r = await mailSend({ REDEEM_MAIL_MODE: 'log' }, { to: 'jane.private@corp.example.org', subject: 'secret subject', text: 'https://x/redeem/?token=abcdef', kind: 'redeem.invite' }, fetchImpl);
    assert.deepEqual(r, { sent: true, mode: 'log' });
  } finally { console.log = orig; }
  assert.deepEqual(logs, ['mail[log] kind=redeem.invite to=@corp.example.org']);
  assert.equal(mailConfigured({ REDEEM_MAIL_MODE: 'log' }), true);
  assert.equal(mailConfigured({}), false);
  assert.equal(mailBaseUrl({}, 'https://a.example.com/x/y'), 'https://a.example.com');
  assert.equal(mailBaseUrl({ REDEEM_PUBLIC_BASE_URL: 'https://www.cyndiglobal.com/' }, 'https://a.example.com/x'), 'https://www.cyndiglobal.com');
  assert.equal(mailBaseUrl({ REDEEM_PUBLIC_BASE_URL: 'javascript:alert(1)' }, 'https://a.example.com/x'), 'https://a.example.com');
});

test('recipient notices: exactly once per (kind, ref, address); never retried automatically; per-address daily cap', async () => {
  const { db, customer } = await fixture();
  const { calls, fetchImpl } = recorder();
  const params = { orderNo: 'RDM-00001', name: 'Jane', trackUrl: 'https://a.example.com/redeem/?track=abc', portalTitle: 'Gift' };
  const send = (kind, ref, to = 'jane@example.com', f = fetchImpl) => sendRecipientNotice(db, RESEND, { kind, ref, to, params, fetchImpl: f });
  assert.equal((await send('redeem.receipt', 'RDM-00001')).status, 'sent');
  assert.equal((await send('redeem.receipt', 'RDM-00001')).status, 'skipped');
  assert.equal((await send('redeem.receipt', 'RDM-00001', 'JANE@example.com ')).status, 'skipped', 'address is normalised');
  assert.equal(calls.length, 1);
  assert.equal((await send('redeem.approved', 'RDM-00001')).status, 'sent');
  assert.equal((await send('redeem.shipped', 'RDM-00001:7')).status, 'sent');
  assert.equal((await send('redeem.shipped', 'RDM-00001:8')).status, 'failed', 'fourth mail to one address today hits the cap');
  assert.equal((await db.prepare("SELECT last_error FROM email_outbox WHERE ref = 'RDM-00001:8'").first()).last_error, 'address_limit');
  // A failed send stays failed: no automatic retry.
  const down = recorder(() => true);
  assert.equal((await send('redeem.rejected', 'RDM-00002', 'new@example.com', down.fetchImpl)).status, 'failed');
  assert.equal((await send('redeem.rejected', 'RDM-00002', 'new@example.com', fetchImpl)).status, 'skipped');
  const row = await db.prepare("SELECT status, attempts, last_error FROM email_outbox WHERE ref = 'RDM-00002'").first();
  assert.deepEqual({ ...row }, { status: 'failed', attempts: 1, last_error: 'provider_error' });
  assert.equal(await count(db, 'email_outbox', "status = 'sending'"), 0);
  assert.ok(customer);
});

test('recipient mail content: fixed text, no prices, no address, escaped, with the tracking link', () => {
  for (const kind of ['redeem.receipt', 'redeem.approved', 'redeem.rejected', 'redeem.shipped']) {
    const m = renderRecipientMail(kind, {
      orderNo: 'RDM-00001', name: '<b>Eve</b>', trackUrl: 'https://a.example.com/redeem/?track=abc', portalTitle: 'Gift <script>',
      carrier: 'DHL', trackingNo: 'JD01', approval: true,
    });
    assert.doesNotMatch(m.html, /<b>Eve|<script>/, kind);
    assert.doesNotMatch(m.text + m.html, /\$|price|total|Broadway|address/i, kind);
    assert.match(m.text, /track=abc/);
    assert.match(m.subject, /RDM-00001/);
  }
  assert.match(renderRecipientMail('redeem.shipped', { orderNo: 'RDM-1', carrier: 'DHL', trackingNo: 'JD01' }).text, /Tracking number: JD01/);
});

test('order notices: M3 mail goes to the invite address (not the typed one); M4 to the typed address; old test orders send nothing', async () => {
  const { db, customer } = await fixture();
  const { calls, fetchImpl } = recorder();
  const m3 = await makeChannel(db, customer, { type: 'PERSONAL_LINK', items: [{ productId: 'p2', maxQty: null }], invites: [{ name: 'Jane', email: 'jane@example.com' }] });
  const o3 = await submitRedemption(db, RESEND, {
    token: m3.invites[0].token, contact: { name: 'Jane', email: 'someone.else@example.com' }, shipping: addr({ email: 'someone.else@example.com' }),
    items: [{ productId: 'p2', size: 'OS', qty: 1 }], fetchImpl, baseUrl: 'https://app.example.com',
  });
  assert.deepEqual(calls.map((c) => c.body.to[0]), ['jane@example.com'], 'a free-text address cannot make us mail a stranger');
  assert.match(calls[0].body.text, new RegExp(`/redeem/\\?track=${o3.trackToken}`));
  const m4 = await makeChannel(db, customer, { name: 'Open', items: [{ productId: 'p2', maxQty: null }] });
  const o4 = await submitRedemption(db, RESEND, {
    open: m4.openToken, contact: { name: 'Al', email: 'al@example.com' }, shipping: addr(), items: [{ productId: 'p2', size: 'OS', qty: 1 }],
    fetchImpl, baseUrl: 'https://app.example.com',
  });
  // A verified Public-link request also tells the member who may approve it (a second mail, to the client's own address).
  const lastTo = (a) => calls.filter((c) => c.body.to[0] === a).at(-1);
  assert.match(lastTo('al@example.com').body.text, /waiting for approval/);
  assert.match(lastTo('hrt@example.com').body.subject, /waiting for your approval/);
  assert.doesNotMatch(lastTo('hrt@example.com').body.text, /Broadway|\+1 212|Al\b/, 'no name, address or phone in the approver notice');
  await reviewRedemptionOrder(db, o4.orderNo, 'APPROVE', 'x', '', { env: RESEND, fetchImpl, baseUrl: 'https://app.example.com' });
  assert.match(calls.at(-1).body.subject, /approved/);
  // waitUntil gets the work instead of the request waiting for it.
  const queued = [];
  await submitRedemption(db, RESEND, {
    open: m4.openToken, contact: { name: 'Bo', email: 'bo@example.com' }, shipping: addr(), items: [{ productId: 'p2', size: 'OS', qty: 1 }],
    fetchImpl, waitUntil: (p) => queued.push(p), baseUrl: 'https://a.example.com',
  });
  assert.equal(queued.length, 2, 'the requester receipt and the approver notice');
  await Promise.all(queued);
  assert.ok(lastTo('bo@example.com'));
  // An old test order (is_test = 1, a row of the retired test mode) never mails anyone.
  const t = await makeChannel(db, customer, { name: 'T', items: [{ productId: 'p2', maxQty: null }] });
  const ot = await submitRedemption(db, RESEND, {
    open: t.openToken, contact: { name: 'T', email: 't@example.com' }, shipping: addr(), items: [{ productId: 'p2', size: 'OS', qty: 1 }], fetchImpl: async () => ({ ok: true }),
  });
  await db.prepare('UPDATE orders SET is_test = 1 WHERE order_no = ?1').bind(ot.orderNo).run();
  assert.equal((await notifyOrder(db, RESEND, ot.orderNo, 'redeem.approved', { fetchImpl })).status, 'skipped');
  assert.equal((await notifyOrder(db, RESEND, 'RDM-NOPE', 'redeem.approved', { fetchImpl })).status, 'skipped');
});
