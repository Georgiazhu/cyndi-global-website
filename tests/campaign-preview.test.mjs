// Campaign preview (migration 0033): the preview link, the public read and submit by preview token, the preview e-mail, and the
// guarantee that a preview never writes an order, a claim, an invite change, a stock reservation or a recipient e-mail.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/campaign-preview.test.mjs   Every name and address is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerSession } from '../functions/_lib/customer-auth.js';
import { onRequestGet as redeemGet, onRequestPost as redeemPost } from '../functions/api/public/redeem.js';
import { onRequestGet as portalsGet, onRequestPost as portalsPost } from '../functions/api/portal/portals.js';
import { hashPreviewToken, PREVIEW_TTL_MS } from '../functions/_lib/redemption-preview.js';
import { addr, count, fixture, idem, makeChannel, stockOf, withTenancy } from './helpers/redemption-fixture.mjs';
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
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('challenges.cloudflare.com')) return { ok: true, json: async () => ({ success: true }) };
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
  // Everything a preview must leave untouched.
  const TABLES = ['orders', 'redemption_claims', 'redemption_invites', 'order_stock_lines', 'inventory', 'inventory_movements', 'email_outbox', 'audit_log', 'redemption_email_checks', 'redemption_previews', 'redemption_portals'];
  const snapshot = () => JSON.stringify(TABLES.map((t) => sqlite.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()));
  const restore = () => { globalThis.fetch = realFetch; };
  return { ...fx, env, personal, open, theirs, roles, mails, as, get, post, issue, setStatus, snapshot, restore };
}
const submitBody = (preview, over = {}) => ({ preview, contact: { name: 'Pat Preview', email: 'pat@example.test' }, shipping: addr({ email: 'pat@example.test' }), items: [P2], idemKey: idem(), ...over });

// ---------------- the migration ----------------
import { DatabaseSync } from 'node:sqlite';
import { RDX_TABLES_DDL } from '../functions/_lib/redemption-schema.js';
import { applyWhole, readMigration, snapshot as dbSnapshot, verificationRows } from './helpers/apply-migration.mjs';
const F = '0033_campaign_preview.sql';
function before0033() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE redemption_portals (id TEXT PRIMARY KEY, name TEXT, type TEXT, status TEXT NOT NULL DEFAULT 'ACTIVE');
    INSERT INTO redemption_portals VALUES ('A','a','PERSONAL_LINK','TEST'), ('B','b','OPEN_PORTAL','TEST'), ('C','c','PERSONAL_LINK','ACTIVE'), ('D','d','OPEN_PORTAL','PAUSED'), ('E','e','OPEN_PORTAL','CLOSED'), ('F','f','PERSONAL_LINK','DRAFT');
    CREATE TABLE orders (order_no TEXT PRIMARY KEY, is_test INTEGER); INSERT INTO orders VALUES ('RDM-1', 1), ('RDM-2', 0);`);
  return db;
}
test('0033: TEST campaigns become DRAFT, every other status and every order row stays, the preview table exists, a replay changes nothing', () => {
  const db = before0033();
  const orders = JSON.stringify(db.prepare('SELECT * FROM orders ORDER BY order_no').all());
  assert.deepEqual(verificationRows(db, F).map((r) => [r.check_name, r.found, r.expected]), [['preview table', 0, 1], ['preview index', 0, 1], ['campaigns still in TEST', 2, 0]]);
  applyWhole(db, F);
  assert.deepEqual(verificationRows(db, F).map((r) => r.found === r.expected), [true, true, true]);
  assert.deepEqual(db.prepare('SELECT id, status FROM redemption_portals ORDER BY id').all().map((r) => [r.id, r.status]),
    [['A', 'DRAFT'], ['B', 'DRAFT'], ['C', 'ACTIVE'], ['D', 'PAUSED'], ['E', 'CLOSED'], ['F', 'DRAFT']]);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM orders ORDER BY order_no').all()), orders, 'old test orders are not touched (is_test stays)');
  const done = dbSnapshot(db);
  applyWhole(db, F);
  assert.equal(dbSnapshot(db), done, 'idempotent');
});
test('0033: the file is data-only apart from the new table (no DROP, no DELETE, no column change) and mirrors the code schema', () => {
  const text = readMigration(F);
  const code = text.replace(/--.*$/gm, '');
  assert.ok(!/\b(DROP\s+TABLE|ALTER\s+TABLE|DELETE\s+FROM|INSERT\s+INTO)\b/i.test(code));
  assert.equal((code.match(/\bUPDATE\b/gi) || []).length, 1);
  assert.match(text, /Never use `wrangler d1 \.\.\. --remote` or `migrations apply`/);
  assert.match(text, /ROLLBACK/);
  const ddl = RDX_TABLES_DDL.find((s) => /redemption_previews/.test(s) && /CREATE TABLE/.test(s));
  assert.ok(ddl, 'the runtime schema creates the same table');
  const cols = (sql) => [...sql.matchAll(/^\s*(\w+)\s+(TEXT|INTEGER)/gm)].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(cols(ddl), cols(code.slice(code.indexOf('CREATE TABLE'), code.indexOf(');') + 2)));
  assert.ok(RDX_TABLES_DDL.some((s) => /idx_previews_portal/.test(s)));
});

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
test('mail (public link): the e-mail describes the public link and holds the preview link', async () => {
  const w = await world();
  try {
    assert.equal((await w.as(1, { action: 'sendPreview', portalId: w.open.portalId })).status, 200);
    const m = w.mails[0];
    assert.deepEqual(m.to, ['hrt@example.com']);
    assert.match(m.subject, /^\[Preview\] Public link .+ Gift$/);
    assert.match(m.text, /public link for Gift/);
    assert.match(m.text, /^Preview only\./);
    assert.match(m.text, /\/redeem\/\?preview=[a-f0-9]{64}/);
    assert.doesNotMatch(m.text + m.html, /open=[a-f0-9]{48}/, 'the real public link is never in a preview e-mail');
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
    assert.equal((await w.as(1, { action: 'sendPreview', portalId: w.open.portalId })).status, 200, 'another campaign');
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
