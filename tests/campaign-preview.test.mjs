// Campaign preview (migration 0033): the preview link, the public read and submit by preview token, the preview e-mail, and the
// guarantee that a preview never writes an order, a claim, an invite change, a stock reservation or a recipient e-mail.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/campaign-preview.test.mjs   Every name and address is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerSession } from '../functions/_lib/customer-auth.js';
import { onRequestGet as redeemGet, onRequestPost as redeemPost } from '../functions/api/public/redeem.js';
import { onRequestGet as portalsGet, onRequestPost as portalsPost } from '../functions/api/portal/portals.js';
import { hashPreviewToken, PREVIEW_TTL_MS } from '../functions/_lib/redemption-preview.js';
import { addr, count, fixture, idem, makeChannel, stockOf, submitRedemption, withTenancy } from './helpers/redemption-fixture.mjs';
const BASE = 'https://app.example.com';
const JSON_H = { 'Content-Type': 'application/json' };
const KEYS = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };
const P2 = { productId: 'p2', size: 'OS', qty: 1 };
const PEOPLE = [{ name: 'Rita Revoked', email: 'rita@example.test' }, { name: 'Jane Doe', email: 'jane@example.test' }, { name: 'John Roe', email: 'john@example.test' }];
let ipSeq = 0;
const freshIp = () => `198.51.100.${(++ipSeq % 250) + 1}`;
/** Client 7 with an admin (1), a shared account (3) and viewer/buyer/designer colleagues; client 8 with its own admin (2). */
async function world({ mail = true } = {}) {
  const fx = await withTenancy(await fixture({ shipments: true }));
  const { db, sqlite } = fx;
  const roles = { shared: 3, buyer: 4, designer: 5, viewer: 6 };
  for (const [role, id] of Object.entries(roles)) {
    sqlite.prepare("INSERT INTO customers (id,email,display_name,username,status,client_id,showcase_access) VALUES (?,?,?,?,'active',7,1)").run(id, `${role}@example.test`, role, role);
    sqlite.prepare("INSERT INTO client_users (customer_id, client_id, role, status, invited_by, created_at, updated_at) VALUES (?, 7, ?, 'active', 'test', '2026-01-01', '2026-01-01')")
      .run(id, role === 'shared' ? 'client_shared' : `client_${role}`);
  }
  const env = { DB: db, CUSTOMER_SESSION_SECRET: 'unit-test-session-secret', ...(mail ? { RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Cyndi <no-reply@example.test>' } : {}), ...KEYS };
  const mails = [];
  const mailState = { fail: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('challenges.cloudflare.com')) return { ok: true, json: async () => ({ success: true }) };
    if (mailState.fail) return { ok: false, status: 500, text: async () => 'provider down' };
    mails.push(JSON.parse(init.body));
    return { ok: true, status: 200, text: async () => '' };
  };
  const background = [];
  const personal = await makeChannel(db, fx.customer, { type: 'PERSONAL_LINK', status: 'DRAFT', items: [{ productId: 'p2', maxQty: null }], invites: PEOPLE });
  const open = await makeChannel(db, fx.customer, { type: 'OPEN_PORTAL', status: 'DRAFT', captcha: true, items: [{ productId: 'p2', maxQty: null }] });
  const theirs = await makeChannel(db, fx.other, { type: 'OPEN_PORTAL', status: 'DRAFT', items: [{ productId: 'p9', maxQty: null }] });
  const cookieFor = async (id) => `customer_session=${await createCustomerSession(env, id)}`;
  const as = async (who, body, { method = 'POST' } = {}) => {
    const cookie = who ? await cookieFor(who) : '';
    const request = method === 'GET'
      ? new Request(`${BASE}/api/portal/portals/`, { headers: { Cookie: cookie } })
      : new Request(`${BASE}/api/portal/portals/`, { method: 'POST', headers: { ...JSON_H, Cookie: cookie }, body: JSON.stringify(body) });
    const res = await (method === 'GET' ? portalsGet : portalsPost)({ request, env, waitUntil: (p) => background.push(p) });
    await Promise.all(background.splice(0));
    return res;
  };
  const get = (qs, ip = freshIp()) => redeemGet({ request: new Request(`${BASE}/api/public/redeem?${qs}`, { headers: { 'CF-Connecting-IP': ip } }), env, waitUntil: (p) => background.push(p) });
  const post = (body, ip = freshIp()) => redeemPost({
    request: new Request(`${BASE}/api/public/redeem`, { method: 'POST', headers: { ...JSON_H, 'CF-Connecting-IP': ip }, body: JSON.stringify(body) }), env, waitUntil: (p) => background.push(p),
  });
  const issue = async (portalId, who = 1) => {
    const res = await as(who, { action: 'issuePreview', portalId });
    return { res, json: await res.clone().json(), token: (/preview=([a-f0-9]{64})/.exec((await res.clone().json()).previewLink || '') || [])[1] };
  };
  const setStatus = (id, status) => sqlite.prepare('UPDATE redemption_portals SET status = ? WHERE id = ?').run(status, id);
  // Everything a preview must leave untouched. The ONE exception: the anti-abuse counters of /api/public/redeem (redemption_throttle keys
  // post-burst, post-hour, get, track and fail), which every anonymous request writes. Every other throttle key stays in the snapshot.
  const COUNTER_KEYS = "key LIKE 'post-burst:%' OR key LIKE 'post-hour:%' OR key LIKE 'get:%' OR key LIKE 'track:%' OR key LIKE 'fail:%'";
  const TABLES = ['orders', 'redemption_claims', 'redemption_invites', 'order_stock_lines', 'inventory', 'inventory_movements', 'email_outbox', 'audit_log', 'redemption_email_checks', 'redemption_previews', 'redemption_portals'];
  const snapshot = () => JSON.stringify([...TABLES.map((t) => sqlite.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()),
    sqlite.prepare(`SELECT * FROM redemption_throttle WHERE NOT (${COUNTER_KEYS}) ORDER BY rowid`).all()]);
  const counterKeys = () => sqlite.prepare(`SELECT key FROM redemption_throttle WHERE ${COUNTER_KEYS} ORDER BY key`).all().map((r) => r.key);
  const restore = () => { globalThis.fetch = realFetch; };
  return { ...fx, env, personal, open, theirs, roles, mails, mailState, as, get, post, issue, setStatus, snapshot, counterKeys, restore };
}
const submitBody = (preview, over = {}) => ({ preview, contact: { name: 'Pat Preview', email: 'pat@example.test' }, shipping: addr({ email: 'pat@example.test' }), items: [P2], idemKey: idem(), ...over });

// ---------------- issuing a preview link ----------------
test('issue: no session is 401, another company is 404, a member without redemption.manage is 403; the client scope comes from the session', async () => {
  const w = await world();
  try {
    assert.equal((await w.as(null, { action: 'issuePreview', portalId: w.personal.portalId })).status, 401);
    assert.equal((await w.as(2, { action: 'issuePreview', portalId: w.personal.portalId })).status, 404, 'client B cannot reach client A');
    assert.equal((await w.as(1, { action: 'issuePreview', portalId: w.theirs.portalId })).status, 404, 'client A cannot reach client B');
    for (const [who, role] of [[4, 'buyer'], [5, 'designer'], [6, 'viewer']]) {
      const r = await w.as(who, { action: 'issuePreview', portalId: w.personal.portalId });
      assert.equal(r.status, 403, role);
      assert.equal((await r.json()).code, 'NO_CAPABILITY');
      assert.equal((await w.as(who, { action: 'sendPreview', portalId: w.personal.portalId })).status, 403, role);
    }
    assert.equal((await w.as(1, { action: 'issuePreview', portalId: 'PT-nope' })).status, 404);
    assert.equal(await count(w.db, 'redemption_previews'), 0, 'no refusal made a token');
    assert.equal(w.mails.length, 0);
    // A client_id in the body is ignored: client B stays out even when it names client A.
    assert.equal((await w.as(2, { action: 'issuePreview', portalId: w.personal.portalId, clientId: 7 })).status, 404);
    assert.equal((await w.as(1, { action: 'issuePreview', portalId: w.personal.portalId })).status, 200);
    assert.equal((await w.as(3, { action: 'issuePreview', portalId: w.personal.portalId })).status, 200, 'the shared account manages campaigns too');
  } finally { w.restore(); }
});
test('issue: a random 256-bit token, stored only as a SHA-256 hash with the campaign, the member and a 7-day expiry; each call makes a new one', async () => {
  const w = await world();
  try {
    const before = Date.now();
    const a = await w.issue(w.personal.portalId);
    const b = await w.issue(w.personal.portalId);
    assert.equal(a.res.status, 200);
    assert.match(a.json.previewLink, /^\/redeem\/\?preview=[a-f0-9]{64}$/);
    assert.notEqual(a.token, b.token);
    const rows = w.sqlite.prepare('SELECT * FROM redemption_previews ORDER BY rowid').all();
    assert.equal(rows.length, 2);
    assert.equal(rows[0].token_hash, await hashPreviewToken(a.token));
    assert.notEqual(rows[0].token_hash, a.token);
    assert.ok(!JSON.stringify(rows).includes(a.token), 'the token itself is not stored anywhere in the row');
    assert.deepEqual([rows[0].portal_id, rows[0].issued_by, rows[0].client_id], [w.personal.portalId, '1', 7]);
    const ttl = Date.parse(rows[0].expires_at) - Date.parse(rows[0].created_at);
    assert.equal(ttl, PREVIEW_TTL_MS);
    assert.equal(PREVIEW_TTL_MS, 7 * 86400000);
    assert.ok(Date.parse(rows[0].created_at) >= before - 5 && Date.parse(a.json.expiresAt) === Date.parse(rows[0].expires_at));
    // ACTIVE and PAUSED can be previewed; a closed campaign cannot.
    w.setStatus(w.personal.portalId, 'ACTIVE'); assert.equal((await w.as(1, { action: 'issuePreview', portalId: w.personal.portalId })).status, 200);
    w.setStatus(w.personal.portalId, 'PAUSED'); assert.equal((await w.as(1, { action: 'issuePreview', portalId: w.personal.portalId })).status, 200);
    w.setStatus(w.personal.portalId, 'CLOSED');
    const closed = await w.as(1, { action: 'issuePreview', portalId: w.personal.portalId });
    assert.equal(closed.status, 409);
    assert.equal((await closed.json()).code, 'NOT_PREVIEWABLE');
    assert.equal((await w.as(1, null, { method: 'GET' })).status, 200);
    assert.equal((await (await w.as(1, null, { method: 'GET' })).json()).memberEmail, 'hrt@example.com', 'the page learns the signed-in address from the server');
  } finally { w.restore(); }
});

// ---------------- reading a preview ----------------
test('read: the same page payload plus preview:true; a draft is readable only by preview; unknown and expired tokens get one identical answer', async () => {
  const w = await world();
  try {
    const { token } = await w.issue(w.open.portalId);
    const real = await w.get(`open=${w.open.openToken}`);
    assert.equal(real.status, 404, 'a draft is not live for the real link');
    const res = await w.get(`preview=${token}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    const page = await res.json();
    assert.equal(page.preview, true);
    assert.equal(page.portal.type, 'OPEN_PORTAL');
    assert.equal(page.captcha, null, 'no captcha for a preview');
    assert.equal(page.captchaUnavailable, false);
    assert.equal(page.recipient, null);
    assert.deepEqual(page.products.map((p) => p.id), ['p2']);
    assert.doesNotMatch(JSON.stringify(page), /"(\w*stock\w*|avail\w*|price\w*)"\s*:/i, 'no stock and no prices');
    // Unknown, malformed and expired all look the same.
    const stranger = await w.get(`preview=${'d'.repeat(64)}`);
    const malformed = await w.get('preview=short');
    w.sqlite.prepare('UPDATE redemption_previews SET expires_at = ? WHERE token_hash = ?').run(new Date(Date.now() - 1000).toISOString(), await hashPreviewToken(token));
    const expired = await w.get(`preview=${token}`);
    for (const r of [stranger, malformed, expired]) assert.equal(r.status, 404);
    const bodies = await Promise.all([stranger, malformed, expired].map((r) => r.json()));
    assert.deepEqual(bodies[0], bodies[1]);
    assert.deepEqual(bodies[0], bodies[2]);
    assert.equal(bodies[0].error, 'This page is not available.');
    // Closed campaign: no preview, even with a valid token.
    const fresh = await w.issue(w.open.portalId);
    w.setStatus(w.open.portalId, 'CLOSED');
    assert.equal((await w.get(`preview=${fresh.token}`)).status, 404);
    // More than one kind of link in one request is refused.
    assert.equal((await w.get(`preview=${fresh.token}&open=${w.open.openToken}`)).status, 400);
  } finally { w.restore(); }
});
test('read (personal): the greeting is the first name of the first recipient who is not revoked; no e-mail, no list, nothing else about any recipient', async () => {
  const w = await world();
  try {
    const first = w.sqlite.prepare('SELECT id FROM redemption_invites WHERE portal_id = ? ORDER BY rowid LIMIT 1').get(w.personal.portalId);
    w.sqlite.prepare("UPDATE redemption_invites SET revoked_at = '2026-01-02' WHERE id = ?").run(first.id);
    const { token } = await w.issue(w.personal.portalId);
    const page = await (await w.get(`preview=${token}`)).json();
    assert.equal(page.preview, true);
    assert.deepEqual(page.recipient, { name: 'Jane', email: 'preview@example.com' });
    const wire = JSON.stringify(page);
    for (const secret of ['rita', 'Rita', 'Revoked', 'jane@', 'john', 'John', 'Roe', 'Doe', 'example.test']) assert.ok(!wire.includes(secret), `no recipient data on the wire: ${secret}`);
    assert.ok(!Object.keys(page).some((k) => /invite|people|recipients/i.test(k)));
    // No recipients at all: the sample name.
    w.sqlite.prepare('DELETE FROM redemption_invites WHERE portal_id = ?').run(w.personal.portalId);
    const empty = await (await w.get(`preview=${token}`)).json();
    assert.equal(empty.recipient.name, 'Alex Sample');
    // A preview read leaves no trace on the recipients (no first-opened mark).
    assert.equal(await count(w.db, 'redemption_invites', 'first_opened_at IS NOT NULL'), 0);
  } finally { w.restore(); }
});

// ---------------- submitting a preview ----------------
for (const status of ['DRAFT', 'ACTIVE', 'PAUSED']) {
  for (const kind of ['personal', 'open']) {
    test(`submit (${kind}, ${status}): the checks run, the answer says preview, and NOTHING is written, reserved or mailed`, async () => {
      const w = await world();
      try {
        const ch = w[kind];
        w.setStatus(ch.portalId, status);
        const { token } = await w.issue(ch.portalId);
        w.mails.length = 0;
        const stock = await stockOf(w.db, 'CP-02-OS');
        const snap = w.snapshot();
        const res = await w.post(submitBody(token));
        assert.equal(res.status, 200);
        const out = await res.json();
        assert.equal(out.ok, true);
        assert.equal(out.preview, true);
        assert.equal(out.orderNo, '');
        assert.equal(out.trackToken, '');
        assert.equal(out.message, 'Preview: this request was not saved. No stock was used, nothing will be shipped.');
        assert.equal(w.snapshot(), snap, 'every table is exactly as before');
        for (const t of ['orders', 'redemption_claims', 'order_stock_lines', 'inventory_movements', 'email_outbox', 'redemption_email_checks']) assert.equal(await count(w.db, t), 0, t);
        assert.equal(await count(w.db, 'redemption_invites', 'is_redeemed = 1'), 0);
        assert.deepEqual(await stockOf(w.db, 'CP-02-OS'), stock, 'no stock reservation');
        assert.equal(w.mails.length, 0, 'no receipt, no approval mail, no notice');
        // The same request twice is two previews, never a replay and never a conflict.
        const again = await w.post(submitBody(token, { idemKey: submitBody(token).idemKey }));
        assert.equal(again.status, 200);
        assert.equal(w.snapshot(), snap);
      } finally { w.restore(); }
    });
  }
}
test('submit (preview): the same validation as a real request, so the same errors; the errors write nothing either', async () => {
  const w = await world();
  try {
    const { token } = await w.issue(w.open.portalId);
    const { token: pToken } = await w.issue(w.personal.portalId);
    const snap = w.snapshot();
    const cases = [
      [{ shipping: addr({ countryCode: 'ZZ' }) }, 400, /valid delivery country/],
      [{ shipping: addr({ city: '' }) }, 400, /City and street address/],
      [{ shipping: addr({ address1: 'x'.repeat(201) }) }, 400, /Address line 1: at most 200/],
      [{ contact: { name: '', email: 'pat@example.test' } }, 400, /valid name and email/],
      [{ items: [] }, 400, /Choose at least one product/],
      [{ items: [{ ...P2, qty: 0 }] }, 400, /quantity must be a whole number/],
      [{ items: [{ ...P2, qty: 6 }] }, 400, /at most 5 items/],
      [{ items: [{ productId: 'p1', size: 'S', qty: 1 }] }, 403, /not available in this portal/],
      [{ items: [{ ...P2, qty: 11 }, ] }, 400, /./],
      [{ idemKey: 'short' }, 400, /Invalid request key/],
    ];
    for (const [over, status, msg] of cases) {
      const res = await w.post(submitBody(token, over));
      assert.equal(res.status, status, JSON.stringify(over).slice(0, 80));
      assert.match((await res.json()).error, msg);
    }
    // Personal preview: the e-mail is fixed, the typed one is not used.
    const personal = await w.post(submitBody(pToken, { contact: { name: 'Pat', email: 'not-an-email' } }));
    assert.equal(personal.status, 200, 'a personal link ignores the typed address, like the real link');
    assert.equal(w.snapshot(), snap, 'none of the refusals and none of the previews changed anything');
    // The same answers a real link gives for the same input.
    w.setStatus(w.open.portalId, 'ACTIVE');
    const real = await w.post({ ...submitBody(undefined, { shipping: addr({ countryCode: 'ZZ' }) }), preview: undefined, open: w.open.openToken, ticket: 'EC-x' });
    assert.equal(real.status, 403, 'a real Public link asks for the ticket before anything else (the preview skips that step by design)');
  } finally { w.restore(); }
});
test('submit (preview): the Public link needs no ticket and no captcha; the real Public link still needs both', async () => {
  const w = await world();
  try {
    const { token } = await w.issue(w.open.portalId);
    const ok = await w.post(submitBody(token, { ticket: undefined, captchaToken: undefined }));
    assert.equal(ok.status, 200);
    assert.equal(await count(w.db, 'redemption_email_checks'), 0, 'no ticket was asked for, made or consumed');
    w.setStatus(w.open.portalId, 'ACTIVE');
    const real = await w.post({ ...submitBody(undefined), preview: undefined, open: w.open.openToken });
    assert.equal(real.status, 403);
    assert.equal((await real.json()).code, 'TICKET_INVALID');
    assert.equal(await count(w.db, 'orders'), 0);
  } finally { w.restore(); }
});
test('submit (preview): "preview" is decided by the token on the server, never by a flag; two kinds of link in one body are refused', async () => {
  const w = await world();
  try {
    w.setStatus(w.personal.portalId, 'ACTIVE');
    const invite = w.sqlite.prepare("SELECT token FROM redemption_invites WHERE portal_id = ? AND recipient_name = 'Jane Doe'").get(w.personal.portalId);
    // A real invite token with preview-looking extras is a real order.
    const real = await w.post({ token: invite.token, isPreview: true, previewMode: true, contact: { name: 'Jane' }, shipping: addr(), items: [P2], idemKey: idem() });
    assert.equal(real.status, 201);
    const order = await real.json();
    assert.match(order.orderNo, /^RDM-/);
    assert.equal(order.preview, undefined);
    assert.equal(await count(w.db, 'orders'), 1);
    assert.equal((await stockOf(w.db, 'CP-02-OS')).reserved, 1, 'a real token reserves stock exactly as before');
    // preview: true (a boolean) is not a token.
    assert.equal((await w.post({ preview: true, token: invite.token, contact: { name: 'x' }, shipping: addr(), items: [P2] })).status, 400);
    const { token } = await w.issue(w.personal.portalId);
    assert.equal((await w.post({ ...submitBody(token), token: invite.token })).status, 400, 'a preview token and an invite token in one body');
    assert.equal((await w.post({ ...submitBody(token), open: w.open.openToken })).status, 400);
    assert.equal((await w.post({ ...submitBody(token), preview: 5 })).status, 400);
    assert.equal(await count(w.db, 'orders'), 1);
    // A real open link keeps working as before.
    w.setStatus(w.open.portalId, 'ACTIVE');
    assert.equal((await w.get(`open=${w.open.openToken}`)).status, 200);
    assert.equal((await w.get(`token=${invite.token}`)).status, 200);
  } finally { w.restore(); }
});

// ---------------- the preview e-mail ----------------
test('mail: one e-mail to the signed-in member only (never a typed address), [Preview] subject, yellow note on top, a button to a fresh preview link', async () => {
  const w = await world();
  try {
    const r = await w.as(1, { action: 'sendPreview', portalId: w.personal.portalId, email: 'evil@example.test', to: 'evil@example.test', recipient: 'jane@example.test' });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, sent: true, sentTo: 'hrt@example.com' });
    assert.equal(w.mails.length, 1);
    const m = w.mails[0];
    assert.deepEqual(m.to, ['hrt@example.com'], 'only the member\'s own login address');
    assert.match(m.subject, /^\[Preview\] Your personal gift link .+ Gift$/);
    assert.match(m.text, /^Preview only\. Recipients get this e-mail after you activate the campaign\./);
    assert.match(m.html, /background:#FFF4DE[^>]*>Preview only\. Recipients get this e-mail after you activate the campaign\./);
    const link = /(https:\/\/app\.example\.com\/redeem\/\?preview=([a-f0-9]{64}))/.exec(m.text);
    assert.ok(link, 'the button links to the preview page');
    assert.ok(m.html.includes(`href="${link[1]}"`));
    assert.match(m.text, /Hi Rita,/, 'the greeting uses the first recipient\'s first name');
    // The link works and is a new token for each mail.
    assert.equal((await w.get(`preview=${link[2]}`)).status, 200);
    await w.as(1, { action: 'sendPreview', portalId: w.personal.portalId });
    const second = /preview=([a-f0-9]{64})/.exec(w.mails[1].text)[1];
    assert.notEqual(second, link[2]);
    assert.equal(await count(w.db, 'redemption_previews'), 2);
    for (const recipient of w.mails.flatMap((x) => x.to)) assert.equal(recipient, 'hrt@example.com');
    // Nothing about the campaign changed and no recipient was marked as mailed.
    assert.equal(await count(w.db, 'redemption_invites', "email_status <> 'PENDING'"), 0);
    // Another member gets the mail at their own address.
    await w.as(3, { action: 'sendPreview', portalId: w.personal.portalId });
    assert.deepEqual(w.mails.at(-1).to, ['shared@example.test']);
  } finally { w.restore(); }
});
test('mail (public link): refused with 409; nothing is sent, no token is made, no allowance is used', async () => {
  const w = await world();
  try {
    const r = await w.as(1, { action: 'sendPreview', portalId: w.open.portalId });
    assert.equal(r.status, 409);
    const body = await r.json();
    assert.equal(body.error, 'Preview e-mails are for Personal links only.');
    assert.equal(body.code, 'PERSONAL_ONLY');
    assert.equal(w.mails.length, 0);
    assert.equal(await count(w.db, 'redemption_previews'), 0);
    assert.equal(await count(w.db, 'redemption_throttle', "key LIKE 'preview-mail:%'"), 0);
    assert.equal((await w.as(1, { action: 'issuePreview', portalId: w.open.portalId })).status, 200, 'Open preview still works for a public link');
  } finally { w.restore(); }
});
test('mail: at most 5 per member and campaign per hour, with a clear message; other members and campaigns are not affected', async () => {
  const w = await world();
  try {
    for (let i = 1; i <= 5; i++) assert.equal((await w.as(1, { action: 'sendPreview', portalId: w.personal.portalId })).status, 200, `mail ${i}`);
    assert.equal(w.mails.length, 5);
    const sixth = await w.as(1, { action: 'sendPreview', portalId: w.personal.portalId });
    assert.equal(sixth.status, 429);
    const body = await sixth.json();
    assert.equal(body.code, 'PREVIEW_MAIL_LIMIT');
    assert.match(body.error, /You can send 5 preview e-mails per campaign per hour\. Try again in \d+ minutes?\./);
    assert.equal(w.mails.length, 5, 'the sixth sent nothing');
    assert.equal(await count(w.db, 'redemption_previews'), 5, 'and made no token');
    assert.equal((await w.as(3, { action: 'sendPreview', portalId: w.personal.portalId })).status, 200, 'another member');
    // Opening the preview (no e-mail) is not limited by the mail limit.
    assert.equal((await w.as(1, { action: 'issuePreview', portalId: w.personal.portalId })).status, 200);
  } finally { w.restore(); }
});
test('mail: refused cleanly when mail is not set up, for a closed campaign, and across companies; nothing is sent or counted', async () => {
  const w = await world({ mail: false });
  try {
    const off = await w.as(1, { action: 'sendPreview', portalId: w.personal.portalId });
    assert.equal(off.status, 503);
    assert.equal((await off.json()).code, 'MAIL_UNAVAILABLE');
    assert.equal(await count(w.db, 'redemption_previews'), 0);
    assert.equal(await count(w.db, 'redemption_throttle', "key LIKE 'preview-mail:%'"), 0, 'an unconfigured mailer does not use up the hourly allowance');
  } finally { w.restore(); }
  const v = await world();
  try {
    assert.equal((await v.as(2, { action: 'sendPreview', portalId: v.personal.portalId })).status, 404);
    v.setStatus(v.personal.portalId, 'CLOSED');
    assert.equal((await v.as(1, { action: 'sendPreview', portalId: v.personal.portalId })).status, 409);
    assert.equal(v.mails.length, 0);
  } finally { v.restore(); }
});
test('sending invitations to recipients is not possible on a draft any more; Activate first', async () => {
  const w = await world();
  try {
    const r = await w.as(1, { action: 'sendInvites', portalId: w.personal.portalId });
    assert.equal(r.status, 409);
    assert.equal(w.mails.length, 0);
    assert.equal((await w.as(1, { action: 'clearTestData', portalId: w.personal.portalId })).status, 400, 'the clear-test-data action is gone');
    assert.equal((await w.as(1, { action: 'updatePortal', portalId: w.personal.portalId, status: 'TEST' })).status, 400);
  } finally { w.restore(); }
});

// ---------------- the same limits and duplicate checks as a real request ----------------
const realRefusal = async (w, params) => {
  try { await submitRedemption(w.db, w.env, { ...params, shipping: addr(), items: [P2], idemKey: idem() }); return null; } catch (e) { return { status: e.status, code: e.code, error: e.message }; }
};
const previewRefusal = async (w, token, over = {}) => {
  const res = await w.post(submitBody(token, over));
  if (res.status < 400) return null;
  const j = await res.json();
  return { status: res.status, code: j.code, error: j.error };
};
test('submit (preview, Public link): order cap, unit cap and an address already used give the same status, code and message as a real submit; nothing is written', async () => {
  const w = await world();
  try {
    w.setStatus(w.open.portalId, 'ACTIVE');
    const real = await submitRedemption(w.db, w.env, { open: w.open.openToken, contact: { name: 'First', email: 'first@example.test' }, shipping: addr(), items: [P2], idemKey: idem() });
    assert.equal(real.ok, true);
    const { token } = await w.issue(w.open.portalId);
    const snap = w.snapshot();
    const typed = { contact: { name: 'Pat', email: 'pat@example.test' } };
    assert.equal(await previewRefusal(w, token, typed), null, 'no limit is reached yet: the preview succeeds');
    // The address of the first request is used (also with a +tag, like the real path).
    for (const email of ['first@example.test', 'First+gift@example.test']) {
      const r = await previewRefusal(w, token, { contact: { name: 'Pat', email } });
      const rr = await realRefusal(w, { open: w.open.openToken, contact: { name: 'Pat', email } });
      assert.equal(r?.code, 'EMAIL_USED', email);
      assert.deepEqual(r, rr, `preview and real agree for ${email}`);
    }
    // Order cap.
    w.sqlite.prepare('UPDATE redemption_portals SET max_total_orders = 1 WHERE id = ?').run(w.open.portalId);
    const capP = await previewRefusal(w, token, typed);
    assert.deepEqual(capP, await realRefusal(w, { open: w.open.openToken, contact: typed.contact }));
    assert.deepEqual([capP.status, capP.code], [409, 'CAP_REACHED']);
    // Unit cap: one unit is used, one more would pass the cap of 1.
    w.sqlite.prepare('UPDATE redemption_portals SET max_total_orders = NULL, max_total_units = 1 WHERE id = ?').run(w.open.portalId);
    const unitP = await previewRefusal(w, token, typed);
    assert.deepEqual(unitP, await realRefusal(w, { open: w.open.openToken, contact: typed.contact }));
    assert.deepEqual([unitP.status, unitP.code], [409, 'CAP_REACHED']);
    // Room left: the preview passes again.
    w.sqlite.prepare('UPDATE redemption_portals SET max_total_units = 5 WHERE id = ?').run(w.open.portalId);
    assert.equal(await previewRefusal(w, token, typed), null);
    // The previews wrote nothing: only the one real order exists and it is the only one that reserved stock.
    assert.equal(await count(w.db, 'orders'), 1);
    assert.equal(await count(w.db, 'redemption_claims'), 1);
    assert.equal((await stockOf(w.db, 'CP-02-OS')).reserved, 1);
    assert.ok(snap.length > 0);
  } finally { w.restore(); }
});
test('submit (preview, Personal links): the order cap and the greeted recipient\'s used link give the same refusal as a real submit', async () => {
  const w = await world();
  try {
    w.setStatus(w.personal.portalId, 'ACTIVE');
    const tokenOf = (name) => w.sqlite.prepare('SELECT token FROM redemption_invites WHERE portal_id = ? AND recipient_name = ?').get(w.personal.portalId, name).token;
    const { token } = await w.issue(w.personal.portalId);
    assert.equal(await previewRefusal(w, token), null);
    // Order cap: Jane orders for real, the cap of 1 is full. John gets CAP_REACHED, and so does the preview.
    w.sqlite.prepare('UPDATE redemption_portals SET max_total_orders = 1 WHERE id = ?').run(w.personal.portalId);
    assert.equal((await w.post({ token: tokenOf('Jane Doe'), contact: { name: 'Jane' }, shipping: addr(), items: [P2], idemKey: idem() })).status, 201);
    const real = await realRefusal(w, { token: tokenOf('John Roe'), contact: { name: 'John' } });
    const prev = await previewRefusal(w, token);
    assert.deepEqual(prev, real);
    assert.deepEqual([prev.status, prev.code], [409, 'CAP_REACHED']);
    // Unit cap.
    w.sqlite.prepare('UPDATE redemption_portals SET max_total_orders = NULL, max_total_units = 1 WHERE id = ?').run(w.personal.portalId);
    const unitReal = await realRefusal(w, { token: tokenOf('John Roe'), contact: { name: 'John' } });
    assert.deepEqual(await previewRefusal(w, token), unitReal);
    assert.equal(unitReal.code, 'CAP_REACHED');
    w.sqlite.prepare('UPDATE redemption_portals SET max_total_units = NULL WHERE id = ?').run(w.personal.portalId);
    // The preview submits as the first recipient who is not revoked (Rita). Once Rita has redeemed for real, it says what Rita's link says.
    assert.equal((await w.post({ token: tokenOf('Rita Revoked'), contact: { name: 'Rita' }, shipping: addr(), items: [P2], idemKey: idem() })).status, 201);
    const ritaReal = await realRefusal(w, { token: tokenOf('Rita Revoked'), contact: { name: 'Rita' } });
    const ritaPreview = await previewRefusal(w, token);
    assert.deepEqual(ritaPreview, ritaReal);
    assert.deepEqual([ritaPreview.status, ritaPreview.code], [409, 'ALREADY_REDEEMED']);
    // A revoked first recipient is skipped (the preview moves on to Jane, who has ordered too).
    w.sqlite.prepare("UPDATE redemption_invites SET revoked_at = '2026-01-02' WHERE recipient_name = 'Rita Revoked'").run();
    assert.equal((await previewRefusal(w, token)).code, 'ALREADY_REDEEMED');
    assert.equal(await count(w.db, 'orders'), 2, 'only the two real orders exist');
  } finally { w.restore(); }
});

// ---------------- the deadline ----------------
test('deadline: a preview read and submit of a campaign past its end date are refused like the real link (410 ENDED); issuing and e-mailing a preview are refused with a clear message', async () => {
  const w = await world();
  try {
    for (const kind of ['personal', 'open']) {
      const ch = w[kind];
      w.setStatus(ch.portalId, 'ACTIVE');
      const { token } = await w.issue(ch.portalId);
      assert.equal((await w.get(`preview=${token}`)).status, 200, `${kind}: before the deadline the preview opens`);
      w.sqlite.prepare("UPDATE redemption_portals SET ends_at = '2020-01-31T23:59:59.999Z' WHERE id = ?").run(ch.portalId);
      const read = await w.get(`preview=${token}`);
      assert.equal(read.status, 410, kind);
      assert.deepEqual(await read.json(), { error: 'This offer has ended.', code: 'ENDED' });
      const realLink = kind === 'open' ? `open=${ch.openToken}` : `token=${w.sqlite.prepare('SELECT token FROM redemption_invites WHERE portal_id = ? LIMIT 1').get(ch.portalId).token}`;
      const real = await w.get(realLink);
      assert.equal(real.status, 410, 'the real link agrees');
      assert.equal((await real.json()).code, 'ENDED');
      const snap = w.snapshot();
      const sub = await w.post(submitBody(token));
      assert.equal(sub.status, 410);
      assert.equal((await sub.json()).code, 'ENDED');
      assert.equal(w.snapshot(), snap);
      const issued = await w.as(1, { action: 'issuePreview', portalId: ch.portalId });
      assert.equal(issued.status, 409);
      const body = await issued.json();
      assert.equal(body.code, 'ENDED');
      assert.match(body.error, /This campaign has ended, so it has no preview\./);
      w.mails.length = 0;
      const sent = await w.as(1, { action: 'sendPreview', portalId: ch.portalId });
      assert.equal(sent.status, 409);
      assert.equal((await sent.json()).code, kind === 'open' ? 'PERSONAL_ONLY' : 'ENDED');
      assert.equal(w.mails.length, 0, 'nothing was sent');
    }
    assert.equal(await count(w.db, 'redemption_previews'), 2, 'the two links made before the deadline; the refused calls made none');
    assert.equal(await count(w.db, 'redemption_throttle', "key LIKE 'preview-mail:%'"), 0, 'a refused e-mail does not use the allowance');
    // A date in the future is fine.
    w.sqlite.prepare("UPDATE redemption_portals SET ends_at = '2099-01-01T23:59:59.999Z' WHERE id = ?").run(w.open.portalId);
    assert.equal((await w.as(1, { action: 'issuePreview', portalId: w.open.portalId })).status, 200);
  } finally { w.restore(); }
});

// ---------------- the only writes of a preview submit ----------------
test('submit (preview): the only rows a preview request writes are the anti-abuse throttle counters of the anonymous endpoint', async () => {
  const w = await world();
  try {
    const { token } = await w.issue(w.open.portalId);
    const snap = w.snapshot();
    assert.deepEqual(w.counterKeys(), []);
    assert.equal((await w.post(submitBody(token))).status, 200);
    assert.equal((await w.get(`preview=${token}`)).status, 200);
    assert.equal(w.snapshot(), snap, 'every table, and every throttle key apart from the counters, is as before');
    const keys = w.counterKeys().map((k) => k.split(':')[0]);
    assert.deepEqual([...new Set(keys)].sort(), ['get', 'post-burst', 'post-hour'], 'the counters are written (anti-abuse is kept) and they are the only writes');
  } finally { w.restore(); }
});

// ---------------- issuing is limited, and a link follows the member who made it ----------------
test('issue: at most 20 preview links per member and campaign per hour, with a clear message; other members, campaigns and the e-mail limit are separate', async () => {
  const w = await world();
  try {
    for (let i = 1; i <= 20; i++) assert.equal((await w.as(1, { action: 'issuePreview', portalId: w.personal.portalId })).status, 200, `link ${i}`);
    const extra = await w.as(1, { action: 'issuePreview', portalId: w.personal.portalId });
    assert.equal(extra.status, 429);
    const body = await extra.json();
    assert.equal(body.code, 'PREVIEW_LINK_LIMIT');
    assert.match(body.error, /You can open 20 previews per campaign per hour\. Try again in \d+ minutes?\./);
    assert.equal(await count(w.db, 'redemption_previews'), 20, 'the refused call made no row');
    assert.equal(await count(w.db, 'audit_log', "action = 'campaign.preview_link'"), 20, 'and no audit entry');
    assert.equal((await w.as(1, { action: 'issuePreview', portalId: w.open.portalId })).status, 200, 'another campaign');
    assert.equal((await w.as(3, { action: 'issuePreview', portalId: w.personal.portalId })).status, 200, 'another member');
    assert.equal((await w.as(1, { action: 'sendPreview', portalId: w.personal.portalId })).status, 200, 'the e-mail has its own allowance');
  } finally { w.restore(); }
});
test('read and submit: a link stops working when its member is no longer an active member with redemption.manage; it then looks like an unknown link', async () => {
  const cases = [
    ['membership disabled', "UPDATE client_users SET status = 'disabled' WHERE customer_id = ?"],
    ['membership removed', 'DELETE FROM client_users WHERE customer_id = ?'],
    ['role without redemption.manage', "UPDATE client_users SET role = 'client_viewer' WHERE customer_id = ?"],
    ['membership expired', "UPDATE client_users SET expires_at = '2020-01-01T00:00:00.000Z' WHERE customer_id = ?"],
    ['account disabled', "UPDATE customers SET status = 'disabled' WHERE id = ?"],
    ['company disabled', "UPDATE clients SET status = 'disabled' WHERE id = (SELECT client_id FROM client_users WHERE customer_id = ?)"],
  ];
  for (const [label, sql] of cases) {
    const v = await world();
    try {
      const unknown = await (await v.get(`preview=${'e'.repeat(64)}`)).json();
      const member = await v.issue(v.open.portalId, 3);
      const admin = await v.issue(v.open.portalId, 1);
      assert.equal((await v.get(`preview=${member.token}`)).status, 200, `${label}: before`);
      v.sqlite.prepare(sql).run(3);
      const read = await v.get(`preview=${member.token}`);
      assert.equal(read.status, 404, label);
      assert.deepEqual(await read.json(), unknown, `${label}: the same answer as an unknown link`);
      const snap = v.snapshot();
      assert.equal((await v.post(submitBody(member.token))).status, 404, `${label}: submit`);
      assert.equal(v.snapshot(), snap);
      if (label !== 'company disabled') assert.equal((await v.get(`preview=${admin.token}`)).status, 200, `${label}: another member's link is not affected`);
    } finally { v.restore(); }
  }
  // The company on the link must be the campaign's company.
  const x = await world();
  try {
    const { token } = await x.issue(x.open.portalId, 1);
    x.sqlite.prepare('UPDATE redemption_previews SET client_id = 8').run();
    assert.equal((await x.get(`preview=${token}`)).status, 404);
    x.sqlite.prepare('UPDATE redemption_previews SET client_id = NULL').run();
    assert.equal((await x.get(`preview=${token}`)).status, 404, 'a campaign of a company is not previewed by a link without a company');
  } finally { x.restore(); }
});

// ---------------- a failed e-mail uses nothing up ----------------
test('mail: when the provider refuses the e-mail (502) the preview link is deleted and the hourly allowance is not used', async () => {
  const w = await world();
  try {
    w.mailState.fail = true;
    for (let i = 1; i <= 6; i++) {
      const r = await w.as(1, { action: 'sendPreview', portalId: w.personal.portalId });
      assert.equal(r.status, 502, `failure ${i}`);
      assert.equal((await r.json()).code, 'MAIL_FAILED');
    }
    assert.equal(await count(w.db, 'redemption_previews'), 0, 'no live token is left behind');
    const used = w.sqlite.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM redemption_throttle WHERE key LIKE 'preview-mail:%'").get().n;
    assert.equal(used, 0, 'six failures used no allowance');
    assert.equal(await count(w.db, 'audit_log', "action = 'campaign.preview_mail'"), 0);
    w.mailState.fail = false;
    for (let i = 1; i <= 5; i++) assert.equal((await w.as(1, { action: 'sendPreview', portalId: w.personal.portalId })).status, 200, `mail ${i}`);
    assert.equal(await count(w.db, 'redemption_previews'), 5, 'one live link per delivered mail');
    assert.equal((await w.as(1, { action: 'sendPreview', portalId: w.personal.portalId })).status, 429, 'the five delivered mails use the allowance');
  } finally { w.restore(); }
});
// ---------------- the e-mail preview inside the Personal links form (previewInviteEmail) ----------------
const FIELDS = { name: 'Autumn gifts', customTitle: 'Pick a gift', inviteNote: 'Thank you for your work.', signoff: 'The Team', endsAt: '2099-03-31' };
test('form preview: no session is 401, a member without redemption.manage is 403, another company\'s campaign is 404; nothing is created', async () => {
  const w = await world();
  try {
    const before = w.snapshot();
    assert.equal((await w.as(null, { action: 'previewInviteEmail', ...FIELDS })).status, 401);
    for (const who of [4, 5, 6]) {
      const r = await w.as(who, { action: 'previewInviteEmail', ...FIELDS });
      assert.equal(r.status, 403, `role of member ${who}`);
      assert.equal((await r.json()).code, 'NO_CAPABILITY');
    }
    assert.equal((await w.as(2, { action: 'previewInviteEmail', portalId: w.personal.portalId, ...FIELDS })).status, 404, 'client B cannot reach client A');
    assert.equal((await w.as(1, { action: 'previewInviteEmail', portalId: w.theirs.portalId, ...FIELDS })).status, 404, 'client A cannot reach client B');
    assert.equal((await w.as(1, { action: 'previewInviteEmail', portalId: 'PT-nope', ...FIELDS })).status, 404);
    assert.equal((await w.as(2, { action: 'previewInviteEmail', portalId: w.personal.portalId, clientId: 7, ...FIELDS })).status, 404, 'a client id in the body is ignored');
    assert.equal(w.snapshot(), before, 'refusals wrote nothing');
  } finally { w.restore(); }
});
test('form preview: renders the invitation, greets the first recipient who is not revoked (or Alex Sample), makes no mail, outbox row, token or other row', async () => {
  const w = await world();
  try {
    const before = w.snapshot();
    const fresh = await (await w.as(1, { action: 'previewInviteEmail', ...FIELDS })).json();
    assert.equal(fresh.toName, 'Alex Sample');
    assert.equal(fresh.subject, 'Your personal gift link \u2014 Pick a gift');
    assert.match(fresh.html, /Hi Alex Sample,/);
    assert.match(fresh.html, /Thank you for your work\./);
    assert.match(fresh.html, /<b>The Team<\/b>/);
    assert.match(fresh.html, /31 March 2099/);
    assert.ok(fresh.html.includes('href="#"') && !/https?:\/\//.test(fresh.html), 'the button is inert and no link is shown');
    assert.ok(!/redeem|preview=/.test(fresh.html + fresh.text), 'no token or link of any kind');
    assert.ok(!fresh.html.includes('[Preview]') && !fresh.html.includes('Preview only'), 'it is the recipient\'s e-mail, not the member\'s preview mail');
    const editing = await (await w.as(1, { action: 'previewInviteEmail', portalId: w.personal.portalId, ...FIELDS })).json();
    assert.equal(editing.toName, 'Rita', 'the first recipient\'s first name');
    w.sqlite.prepare("UPDATE redemption_invites SET revoked_at = '2026-01-02' WHERE recipient_name = 'Rita Revoked'").run();
    assert.equal((await (await w.as(1, { action: 'previewInviteEmail', portalId: w.personal.portalId, ...FIELDS })).json()).toName, 'Jane', 'a revoked recipient is skipped');
    assert.equal(w.mails.length, 0, 'nothing was sent');
    assert.equal(await count(w.db, 'email_outbox'), 0);
    assert.equal(await count(w.db, 'redemption_previews'), 0, 'no preview token');
    const after = JSON.parse(w.snapshot());
    const was = JSON.parse(before);
    const idx = ['orders', 'redemption_claims', 'redemption_invites', 'order_stock_lines', 'inventory', 'inventory_movements', 'email_outbox', 'audit_log', 'redemption_email_checks', 'redemption_previews', 'redemption_portals'];
    idx.forEach((t, i) => { if (t !== 'redemption_invites') assert.deepEqual(after[i], was[i], `${t} untouched`); });
    assert.equal(after[idx.length].length - was[idx.length].length, 1, 'only the rate-limit counter is written');
  } finally { w.restore(); }
});
test('form preview: message and sign-off are escaped; the server limits are the real ones', async () => {
  const w = await world();
  try {
    const ok = await (await w.as(1, { action: 'previewInviteEmail', name: 'N', customTitle: '<script>alert(1)</script>', inviteNote: '<script>alert(1)</script>', signoff: '<img src=x onerror=alert(1)>', endsAt: null })).json();
    for (const bad of ['<script>', '<img', 'onerror=alert(1)>']) assert.ok(!ok.html.includes(bad), `${bad} is escaped in the HTML`);
    assert.ok(ok.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(ok.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!ok.subject.includes('\n'));
    const tooLong = async (over) => w.as(1, { action: 'previewInviteEmail', name: 'N', ...over });
    let r1 = await tooLong({ name: 'n'.repeat(121) }); assert.equal(r1.status, 400); const j1 = await r1.json(); assert.equal(j1.code, 'TOO_LONG'); assert.equal(j1.field, 'name'); assert.match(j1.error, /at most 120 characters \(you entered 121\)/);
    r1 = await tooLong({ customTitle: 't'.repeat(201) }); assert.equal((await r1.json()).field, 'customTitle');
    assert.equal((await tooLong({ inviteNote: 'n'.repeat(301) })).status, 400);
    assert.equal((await tooLong({ signoff: 's'.repeat(81) })).status, 400);
    assert.equal((await tooLong({ signoff: 'see www.example.test' })).status, 400);
    assert.equal((await tooLong({ endsAt: 'tomorrow' })).status, 400);
    assert.equal(w.mails.length, 0);
  } finally { w.restore(); }
});
test('form preview: the HTML and text are the same render as a real send of the same values', async () => {
  const w = await world();
  try {
    const { sendRedemptionInviteEmail, renderRedemptionInviteEmail } = await import('../functions/_lib/mailer.js');
    const note = 'Thank you for your work.';
    const pv = await (await w.as(1, { action: 'previewInviteEmail', portalId: w.personal.portalId, ...FIELDS })).json();
    const sent = [];
    const link = 'https://app.example.com/redeem/?token=' + 'a'.repeat(64);
    await sendRedemptionInviteEmail(w.env, 'rita@example.test', 'Rita', link, 'Pick a gift', {
      clientName: 'HRT', endsAt: '2099-03-31T23:59:59.999Z', note, signoff: 'The Team', privacyEmail: '', fetchImpl: async (u, init) => { sent.push(JSON.parse(init.body)); return { ok: true }; },
    });
    assert.equal(sent.length, 1);
    const unlink = (x) => x.split(link).join('#');
    const strip = (html) => html.replace(/\s*<p style="font-size:12px;color:#8C7B66">Or copy this URL: [^<]*<\/p>/, '');
    // Compare after taking out the one thing a preview must not have: the personal link.
    const norm = (html) => strip(unlink(html)).replace(/\s+/g, ' ');
    const clientName = (await (await w.as(1, { action: 'previewInviteEmail', portalId: w.personal.portalId, ...FIELDS })).json()).html.match(/A message from ([^:]*):/)[1];
    assert.equal(norm(pv.html.replace(/Hi Rita,/, 'Hi Rita,')), norm(sent[0].html).replace(`A message from HRT:`, `A message from ${clientName}:`));
    assert.equal(pv.subject, sent[0].subject);
    assert.equal(pv.text.replace(/\s+/g, ' '), unlink(sent[0].text).split('\n').filter((l) => l !== '#').join('\n').replace('HRT', clientName).replace(/\s+/g, ' '));
    // And it is literally the function the sender calls.
    const direct = renderRedemptionInviteEmail('Rita', link, 'Pick a gift', { clientName, endsAt: '2099-03-31T23:59:59.999Z', note, signoff: 'The Team', privacyEmail: '' });
    assert.equal(direct.subject, pv.subject);
    assert.equal(direct.kind, 'redeem.invite');
  } finally { w.restore(); }
});
test('form preview: 30 per member per hour; the 31st is 429; another member has their own allowance', async () => {
  const w = await world();
  try {
    for (let i = 1; i <= 30; i++) assert.equal((await w.as(1, { action: 'previewInviteEmail', ...FIELDS })).status, 200, `call ${i}`);
    const r = await w.as(1, { action: 'previewInviteEmail', ...FIELDS });
    assert.equal(r.status, 429);
    assert.equal((await r.json()).code, 'INVITE_PREVIEW_LIMIT');
    assert.equal((await w.as(3, { action: 'previewInviteEmail', ...FIELDS })).status, 200);
    assert.equal(w.mails.length, 0);
  } finally { w.restore(); }
});
