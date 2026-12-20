// Personal links campaign (Option B): people import and limits, deadline, per-person limits, activation with partial stock rows,
// revoke / replace / resend / remind, close with release, no client cancel, export, dashboard address leak, audit without personal data,
// roles and company isolation. Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/redemption-campaign.test.mjs
// Every name, address and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixture, makeChannel, submitRedemption } from './helpers/redemption-fixture.mjs';
import { p2World, req, rolesWith, adminCookie, MEMBERS } from './helpers/tenancy-fixture.mjs';
import * as portalsRoute from '../functions/api/portal/portals.js';
import * as dashboardRoute from '../functions/api/portal/dashboard.js';
import * as adminDashboardRoute from '../functions/api/admin/dashboard.js';
import * as publicRoute from '../functions/api/public/redeem.js';
import * as inventoryRoute from '../functions/api/client/inventory.js';
import * as shippingRoute from '../functions/api/portal/shipping-orders.js';
import {
  MAX_PEOPLE_PER_CAMPAIGN, closeCampaign, createPortal, getInviteTokens, getPortal, getPublicRedemption, importInvites, listInvites,
  listInvitesPage, peopleSummary, replaceInviteEmail, revokeInvite, setPortalItems, updatePortal, exportInvitesCsv,
  reviewRedemptionOrder,
} from '../functions/_lib/redemption.js';
import { REMIND_MAX, sendPortalInvites } from '../functions/_lib/redemption-mail.js';
const ADMIN = { id: 6, email: 'admin-a@example.com', displayName: 'admin-a', clientId: 7 };
const OTHER = { id: 10, email: 'admin-b@example.com', displayName: 'admin-b', clientId: 8 };
const MAIL_ENV = { RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Cyndi <no-reply@example.com>' };
const REQ = 'https://app.example.com/api/portal/portals/';
const SHIP = (over = {}) => ({ name: 'Rita Recipient', phone: '', countryCode: 'US', state: 'CA', city: 'Springfield', postalCode: '90001', address1: '12 Example Street', address2: '', ...over });
const HOODIE_S = { productId: 'pa1', colorId: 'blk', size: 'S', qty: 1 };
const HOODIE_M = { productId: 'pa1', colorId: 'blk', size: 'M', qty: 1 };
let seq = 0;
const idem = () => `idem-${String(++seq).padStart(6, '0')}-abcdefghij`;
const people = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ name: `Person ${from + i}`, email: `p${from + i}@example.test` }));
function recorder(failFor = () => false) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    return failFor(body) ? { ok: false, status: 500, text: async () => '' } : { ok: true, status: 200, text: async () => '' };
  };
  return { calls, fetchImpl };
}
/** A world with the shipments table, one live Personal links campaign of client 7 over the hoodie (S 50, M 20) and the cap. */
async function campaignWorld({ people: list = people(3), approval = false, items = [{ productId: 'pa1', maxQty: null }, { productId: 'pa2', maxQty: null }], extraEnv = {}, ...opts } = {}) {
  const w = await p2World({ extraEnv: { REDEEM_MAIL_MODE: 'log', ...extraEnv } });
  try { w.sqlite.exec(readFileSync(new URL('../migrations/0012_shipments.sql', import.meta.url), 'utf8')); } catch { /* already there */ }
  w.waits = [];
  w.settle = async () => { while (w.waits.length) await Promise.all(w.waits.splice(0)); };
  const created = await createPortal(w.db, ADMIN, { type: 'PERSONAL_LINK', name: 'Spring gifts', customTitle: 'Spring gifts', requiresApproval: approval, ...opts }, 'admin-a');
  w.portalId = created.portalId;
  await setPortalItems(w.db, ADMIN, w.portalId, items);
  if (list.length) await importInvites(w.db, ADMIN, w.portalId, list, 'admin-a');
  await updatePortal(w.db, ADMIN, w.portalId, { status: 'ACTIVE' }, 'admin-a', {});
  w.tokens = list.length ? await getInviteTokens(w.db, ADMIN, w.portalId) : [];
  w.stock = (sku) => ({ ...w.sqlite.prepare('SELECT available, reserved FROM inventory WHERE sku = ?').get(sku) });
  w.count = (table, where = '1=1') => w.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get().n;
  w.submit = (token, over = {}) => submitRedemption(w.db, w.env, {
    token, contact: { name: 'Rita Recipient', email: 'ignored@example.test' }, shipping: SHIP(), items: [HOODIE_S], idemKey: idem(), ...over,
  });
  w.call = async (body, who = 'admin', { method = 'POST', qs = '' } = {}) => {
    const cookie = who ? w.cookies[who] : undefined;
    const request = method === 'GET' ? req(`/api/portal/portals${qs}`, { cookie }) : req('/api/portal/portals', { method: 'POST', cookie, body });
    const res = await (method === 'GET' ? portalsRoute.onRequestGet : portalsRoute.onRequestPost)({ request, env: w.env, waitUntil: (p) => w.waits.push(p) });
    await w.settle();
    return { status: res.status, json: await res.clone().json().catch(() => null), res };
  };
  w.audit = () => JSON.stringify(w.sqlite.prepare('SELECT * FROM audit_log').all());
  return w;
}
const order = (w, token) => w.sqlite.prepare(`SELECT o.* FROM orders o JOIN redemption_invites i ON i.order_id = o.order_no WHERE i.token = ?`).get(token);

// ---------------- people: preview, validation, limits ----------------
test('import preview: line numbers and reasons, duplicates inside the file and against the campaign, nothing stored by a dry run', async () => {
  const w = await campaignWorld({ people: [{ name: 'Existing', email: 'exists@example.test' }] });
  const list = [
    { line: 2, name: 'Ann', email: 'ann@example.test' },
    { line: 3, name: '', email: 'noname@example.test' },
    { line: 4, name: 'Bad', email: 'no-at-sign' },
    { line: 5, name: 'Ann Again', email: 'ANN@example.test' },
    { line: 6, name: 'Existing Again', email: 'Exists@Example.test' },
    { line: 8, name: 'Ctl\u0007', email: 'ctl@example.test' },
    { line: 9, name: 'X'.repeat(121), email: 'long@example.test' },
    { line: 10, name: 'Cy', email: 'cy@example.test' },
    { line: 11, name: 'Quote', email: 'a"b@example.test' },
  ];
  const before = w.count('redemption_invites');
  const preview = await importInvites(w.db, ADMIN, w.portalId, list, 'admin-a', true, { dryRun: true });
  assert.equal(preview.dryRun, true);
  assert.deepEqual({ ready: preview.ready, invalid: preview.invalid, duplicates: preview.duplicates, added: preview.added }, { ready: 2, invalid: 5, duplicates: 2, added: 0 });
  assert.deepEqual(preview.problems.map((p) => p.line), [3, 4, 5, 6, 8, 9, 11]);
  assert.match(preview.problems.find((p) => p.line === 3).reason, /name is missing/);
  assert.match(preview.problems.find((p) => p.line === 4).reason, /e-mail is not valid/);
  assert.match(preview.problems.find((p) => p.line === 5).reason, /already on line 2/);
  assert.match(preview.problems.find((p) => p.line === 6).reason, /already in the campaign/);
  assert.equal(w.count('redemption_invites'), before, 'a dry run stores nothing');
  assert.equal(w.count('audit_log', "action = 'invites.import'"), 1, 'and writes no audit row (only the setup import did)');
  const real = await importInvites(w.db, ADMIN, w.portalId, list, 'admin-a', true, { confirmed: true });
  assert.deepEqual({ added: real.added, skipped: real.skipped }, { added: 2, skipped: 7 });
  assert.equal(w.count('redemption_invites'), before + 2);
});
test('import preview shows only the first 50 problems but counts all of them', async () => {
  const w = await campaignWorld({ people: [] });
  const bad = Array.from({ length: 120 }, (_, i) => ({ name: `N${i}`, email: 'broken' }));
  const preview = await importInvites(w.db, ADMIN, w.portalId, bad, 'admin-a', true, { dryRun: true });
  assert.equal(preview.invalid, 120);
  assert.equal(preview.problems.length, 50);
  assert.equal(preview.ready, 0);
});
test('2000 people: two files of 1000 go in through batches of at most 50, a third person is refused, 1001 in one call is refused', async () => {
  const w = await campaignWorld({ people: [] });
  const sizes = [];
  const batch = w.db.batch.bind(w.db);
  w.db.batch = async (stmts) => { sizes.push(stmts.length); return batch(stmts); };
  await assert.rejects(() => importInvites(w.db, ADMIN, w.portalId, people(1001), 'admin-a'), (e) => e.status === 400 && e.code === 'IMPORT_TOO_LARGE');
  assert.equal(w.count('redemption_invites'), 0);
  const first = await importInvites(w.db, ADMIN, w.portalId, people(1000), 'admin-a');
  const second = await importInvites(w.db, ADMIN, w.portalId, people(1000, 1000), 'admin-a');
  assert.equal(first.added + second.added, 2000);
  assert.equal(MAX_PEOPLE_PER_CAMPAIGN, 2000);
  assert.equal(w.count('redemption_invites'), 2000);
  assert.ok(sizes.length >= 40 && Math.max(...sizes) <= 50, `chunks of at most 50 (saw ${Math.max(...sizes)} in ${sizes.length} batches)`);
  await assert.rejects(() => importInvites(w.db, ADMIN, w.portalId, [{ name: 'One too many', email: 'extra@example.test' }], 'admin-a'),
    (e) => e.status === 409 && e.code === 'PEOPLE_LIMIT');
  assert.equal(w.count('redemption_invites'), 2000);
  // Paging: nobody is cut off silently.
  const seen = new Set();
  let total = 0;
  for (let offset = 0; offset < 2000; offset += 500) {
    const page = await listInvitesPage(w.db, ADMIN, w.portalId, { limit: 500, offset });
    total = page.total;
    assert.equal(page.invites.length, 500);
    page.invites.forEach((p) => seen.add(p.id));
  }
  assert.equal(total, 2000);
  assert.equal(seen.size, 2000);
  assert.equal((await listInvites(w.db, ADMIN, w.portalId)).length, 2000, 'listInvites returns every person');
  assert.equal((await getInviteTokens(w.db, ADMIN, w.portalId)).length, 2000);
  assert.equal((await listInvitesPage(w.db, ADMIN, w.portalId, { limit: 5000 })).limit, 500, 'a page is capped at 500');
  assert.equal((await listInvitesPage(w.db, ADMIN, w.portalId, { q: 'person 1999' })).total, 1);
  const summary = await peopleSummary(w.db, ADMIN, w.portalId);
  assert.deepEqual({ people: summary.people, notSent: summary.notSent }, { people: 2000, notSent: 2000 });
});

// ---------------- activation, public page ----------------
test('activation: one variant with a stock row is enough; none is refused; an open link keeps the every-variant rule', async () => {
  const w = await p2World();
  const cust = ADMIN;
  const m3 = await createPortal(w.db, cust, { type: 'PERSONAL_LINK', name: 'Partial' }, 'admin-a');
  await setPortalItems(w.db, cust, m3.portalId, [{ productId: 'pa1', maxQty: null }]);
  w.sqlite.exec("DELETE FROM inventory WHERE sku = 'HD-01-BLK-M'");
  await updatePortal(w.db, cust, m3.portalId, { status: 'ACTIVE' }, 'admin-a', {});
  assert.equal((await getPortal(w.db, cust, m3.portalId)).status, 'ACTIVE', 'S has a row, M has none');
  const none = await createPortal(w.db, cust, { type: 'PERSONAL_LINK', name: 'None' }, 'admin-a');
  await setPortalItems(w.db, cust, none.portalId, [{ productId: 'pa1', maxQty: null }]);
  w.sqlite.exec("DELETE FROM inventory WHERE product_id = 'pa1'");
  await assert.rejects(() => updatePortal(w.db, cust, none.portalId, { status: 'ACTIVE' }, 'admin-a', {}), (e) => e.status === 409 && e.code === 'NO_STOCK_ROWS');
  await assert.rejects(() => updatePortal(w.db, cust, none.portalId, { status: 'TEST' }, 'admin-a', {}), (e) => e.status === 400, 'the retired TEST status is refused');
  const open = await createPortal(w.db, cust, { type: 'OPEN_PORTAL', name: 'Open' }, 'admin-a');
  await setPortalItems(w.db, cust, open.portalId, [{ productId: 'pa1', maxQty: null }, { productId: 'pa2', maxQty: null }]);
  await assert.rejects(() => updatePortal(w.db, cust, open.portalId, { status: 'ACTIVE' }, 'admin-a', { TURNSTILE_SITE_KEY: 'a', TURNSTILE_SECRET_KEY: 'b' }),
    (e) => e.code === 'MISSING_STOCK_ROWS');
});
test('recipient payload: no availability of any kind, no stock numbers, e-mail and deadline shown', async () => {
  const w = await campaignWorld({ people: [{ name: 'Ann', email: 'ann@example.test' }], items: [{ productId: 'pa1', maxQty: 3 }], endsAt: '2099-01-31', maxUnitsPerPerson: 2 });
  w.sqlite.exec("UPDATE inventory SET available = 0 WHERE sku = 'HD-01-BLK-M'");
  const token = w.tokens[0].token;
  const view = await getPublicRedemption(w.db, { token }, { PRIVACY_CONTACT_EMAIL: 'privacy@example.test' });
  const variants = view.products[0].variants;
  assert.deepEqual(variants.map((v) => v.size), ['S', 'M'], 'a variant without stock is listed like any other');
  assert.ok(variants.every((v) => !('inStock' in v) && !('maxSelectable' in v)));
  const json = JSON.stringify(view);
  assert.ok(!/orderableMax|"available"|"reserved"|"stock"/.test(json), 'no stock fields');
  assert.ok(!json.includes('"50"') && !json.includes(':50,') && !json.includes(':20,'), 'neither 50 nor 20 units of stock appear');
  assert.equal(view.recipient.email, 'ann@example.test');
  assert.equal(view.portal.clientName, 'HRT');
  assert.equal(view.portal.theme, 'hrt-a1');
  assert.equal(view.portal.endsAt, '2099-01-31T23:59:59.999Z');
  assert.equal(view.portal.maxUnitsPerPerson, 2);
  assert.equal(view.privacy.contactEmail, 'privacy@example.test');
  assert.equal((await getPublicRedemption(w.db, { token }, {})).privacy.contactEmail, '', 'unset variable: no contact line');
  assert.equal((await getPublicRedemption(w.db, { token }, { PRIVACY_CONTACT_EMAIL: 'not an address' })).privacy.contactEmail, '');
});

// ---------------- deadline, limits, phone, read-only e-mail ----------------
test('deadline: end of the chosen day UTC, enforced on every read, submit and send; a past day is refused; people who ordered still see their order', async () => {
  const w = await campaignWorld({ people: people(2), approval: false });
  const [a, b] = w.tokens;
  await assert.rejects(() => updatePortal(w.db, ADMIN, w.portalId, { endsAt: '2020-01-01' }, 'admin-a', {}), (e) => e.status === 400);
  await assert.rejects(() => updatePortal(w.db, ADMIN, w.portalId, { endsAt: '31/01/2030' }, 'admin-a', {}), (e) => e.status === 400);
  await assert.rejects(() => updatePortal(w.db, ADMIN, w.portalId, { endsAt: '2030-02-30' }, 'admin-a', {}), (e) => e.status === 400);
  const today = new Date().toISOString().slice(0, 10);
  await updatePortal(w.db, ADMIN, w.portalId, { endsAt: today }, 'admin-a', {});
  assert.equal((await getPortal(w.db, ADMIN, w.portalId)).endsAt, `${today}T23:59:59.999Z`);
  assert.equal((await getPublicRedemption(w.db, { token: a.token }, {})).redeemed, false, 'still open today');
  await w.submit(b.token);
  w.sqlite.prepare('UPDATE redemption_portals SET ends_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), w.portalId);
  await assert.rejects(() => getPublicRedemption(w.db, { token: a.token }, {}), (e) => e.status === 410 && e.code === 'ENDED' && /ended/.test(e.message));
  await assert.rejects(() => w.submit(a.token), (e) => e.status === 410 && e.code === 'ENDED');
  assert.equal(w.count('orders', "source_type = 'PERSONAL_LINK'"), 1);
  assert.equal((await getPublicRedemption(w.db, { token: b.token }, {})).redeemed, true, 'a redeemed person still sees the status');
  await assert.rejects(() => sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { requestUrl: REQ, fetchImpl: recorder().fetchImpl }), (e) => e.status === 409 && e.code === 'ENDED');
  const http = await publicRoute.onRequestGet({ request: new Request(`https://app.example.com/api/public/redeem?token=${a.token}`, { headers: { 'CF-Connecting-IP': '198.51.100.9' } }), env: w.env });
  assert.equal(http.status, 410);
  const summary = await peopleSummary(w.db, ADMIN, w.portalId);
  assert.deepEqual({ closed: summary.closed, pending: summary.pendingCyndi }, { closed: 1, pending: 1 }, 'the unused link counts as Closed, the order as Pending Cyndi');
  await updatePortal(w.db, ADMIN, w.portalId, { endsAt: '' }, 'admin-a', {});
  assert.equal((await getPortal(w.db, ADMIN, w.portalId)).endsAt, null, 'the deadline can be removed');
});
test('max items per person: all lines together are limited; the per-product limit still applies', async () => {
  const w = await campaignWorld({ people: people(3), maxUnitsPerPerson: 2, items: [{ productId: 'pa1', maxQty: 2 }, { productId: 'pa2', maxQty: null }] });
  const [a, b, c] = w.tokens;
  await assert.rejects(() => w.submit(a.token, { items: [{ ...HOODIE_S, qty: 2 }, { productId: 'pa2', size: 'OS', qty: 1 }] }), (e) => e.status === 400 && e.code === 'MAX_PER_PERSON');
  assert.equal(w.count('orders', "source_type = 'PERSONAL_LINK'"), 0);
  assert.equal(w.stock('HD-01-BLK-S').reserved, 0);
  await w.submit(a.token, { items: [{ ...HOODIE_S, qty: 1 }, { ...HOODIE_M, qty: 1 }] });
  assert.equal(order(w, a.token).item_count, 2, 'two sizes of one shirt are allowed');
  await assert.rejects(() => w.submit(b.token, { items: [{ ...HOODIE_S, qty: 3 }] }), (e) => e.status === 400, 'over the per-product limit and the total');
  await assert.rejects(() => updatePortal(w.db, ADMIN, w.portalId, { maxUnitsPerPerson: 0 }, 'admin-a', {}), (e) => e.status === 400);
  await updatePortal(w.db, ADMIN, w.portalId, { maxUnitsPerPerson: null }, 'admin-a', {});
  await w.submit(c.token, { items: [{ ...HOODIE_S, qty: 2 }, { productId: 'pa2', size: 'OS', qty: 5 }] });
  assert.equal(order(w, c.token).item_count, 7, 'no total limit once removed');
});
test('phone is optional for a personal link (stored empty), the invited e-mail is used whatever the form sends, an open link still needs a phone', async () => {
  const w = await campaignWorld({ people: [{ name: 'Ann', email: 'ann@example.test' }] });
  const res = await w.submit(w.tokens[0].token, { contact: { name: 'Ann A', email: 'someone-else@example.test' }, shipping: SHIP({ phone: '', email: 'other@example.test' }) });
  assert.equal(res.ok, true);
  const o = order(w, w.tokens[0].token);
  assert.equal(o.shipping_phone, '');
  assert.equal(o.customer_phone, '');
  assert.equal(o.customer_email, 'ann@example.test');
  assert.equal(o.shipping_email, 'ann@example.test');
  assert.equal(o.customer_name, 'Ann A');
  await assert.rejects(() => w.submit(w.tokens[0].token), (e) => e.code === 'ALREADY_REDEEMED');
});
test('an open link takes a request without a phone number, like a personal link', async () => {
  const fx = await fixture();
  const { openToken } = await makeChannel(fx.db, fx.customer, { items: [{ productId: 'p2', maxQty: null }] });
  const ok = await submitRedemption(fx.db, {}, { open: openToken, contact: { name: 'Zed', email: 'zed@example.test' },
    shipping: SHIP({ phone: '', email: 'zed@example.test' }), items: [{ productId: 'p2', size: 'OS', qty: 1 }] });
  assert.equal(ok.ok, true);
  assert.equal((await fx.db.prepare('SELECT shipping_phone FROM orders WHERE order_no = ?1').bind(ok.orderNo).first()).shipping_phone, '');
  await assert.rejects(() => submitRedemption(fx.db, {}, { open: openToken, contact: { name: 'Yan', email: 'yan@example.test' },
    shipping: SHIP({ email: 'yan@example.test', city: '' }), items: [{ productId: 'p2', size: 'OS', qty: 1 }] }), (e) => e.status === 400 && /City/.test(e.message));
});
test('campaign message: plain text up to 300 characters, links refused', async () => {
  const w = await campaignWorld({ people: [] });
  for (const bad of ['see https://example.test', 'visit www.example.test', 'go to example.com now', 'x'.repeat(301), 'bell\u0007']) {
    await assert.rejects(() => updatePortal(w.db, ADMIN, w.portalId, { inviteNote: bad }, 'admin-a', {}), (e) => e.status === 400, bad.slice(0, 20));
  }
  await updatePortal(w.db, ADMIN, w.portalId, { inviteNote: 'Thanks for a great year!\nEnjoy.' }, 'admin-a', {});
  assert.equal((await getPortal(w.db, ADMIN, w.portalId)).inviteNote, 'Thanks for a great year!\nEnjoy.');
  await updatePortal(w.db, ADMIN, w.portalId, { inviteNote: 'x'.repeat(300) }, 'admin-a', {});
  await updatePortal(w.db, ADMIN, w.portalId, { inviteNote: '' }, 'admin-a', {});
  assert.equal((await getPortal(w.db, ADMIN, w.portalId)).inviteNote, '');
});

// ---------------- revoke, replace e-mail ----------------
test('revoke: the link stops working, a second revoke and a revoke after redemption are refused, mails skip the person', async () => {
  const w = await campaignWorld({ people: people(3) });
  const [a, b, c] = w.tokens;
  await w.submit(c.token);
  await revokeInvite(w.db, ADMIN, w.portalId, a.id);
  await assert.rejects(() => getPublicRedemption(w.db, { token: a.token }, {}), (e) => e.status === 410 && e.code === 'REVOKED');
  await assert.rejects(() => w.submit(a.token), (e) => e.status === 410 && e.code === 'REVOKED');
  assert.equal(w.count('orders', "source_type = 'PERSONAL_LINK'"), 1);
  await assert.rejects(() => revokeInvite(w.db, ADMIN, w.portalId, a.id), (e) => e.status === 409);
  await assert.rejects(() => revokeInvite(w.db, ADMIN, w.portalId, c.id), (e) => e.status === 409, 'already redeemed');
  await assert.rejects(() => revokeInvite(w.db, ADMIN, w.portalId, 'IN-nobody'), (e) => e.status === 404);
  const { calls, fetchImpl } = recorder();
  const sent = await sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { requestUrl: REQ, fetchImpl });
  assert.equal(sent.sent, 1, 'only the person who is neither revoked nor redeemed... and still unsent');
  assert.deepEqual(calls.map((x) => x.body.to[0]), [b.email]);
  assert.equal(w.count('audit_log', "action = 'invite.revoke'"), 1);
  const rows = Object.fromEntries((await listInvites(w.db, ADMIN, w.portalId)).map((p) => [p.id, p]));
  assert.deepEqual([rows[a.id].word, rows[a.id].linkState], ['Closed', 'revoked']);
  assert.deepEqual([rows[b.id].word, rows[c.id].word], ['Waiting for recipient', 'Pending Cyndi']);
});
test('replace e-mail: new link, back to Not sent, duplicates and redeemed people refused, no address in the audit log', async () => {
  const w = await campaignWorld({ people: people(2) });
  const [a, b] = w.tokens;
  const { fetchImpl } = recorder();
  await sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { requestUrl: REQ, fetchImpl });
  await replaceInviteEmail(w.db, ADMIN, w.portalId, a.id, 'New.Address@Example.test');
  const row = w.sqlite.prepare('SELECT * FROM redemption_invites WHERE id = ?').get(a.id);
  assert.equal(row.recipient_email, 'new.address@example.test');
  assert.equal(row.email_norm, 'new.address@example.test');
  assert.equal(row.email_status, 'PENDING');
  assert.equal(row.email_sent_at, null);
  assert.equal(row.remind_count, 0);
  assert.notEqual(row.token, a.token, 'the token rotates');
  await assert.rejects(() => getPublicRedemption(w.db, { token: a.token }, {}), (e) => e.status === 404 && e.lookupFailed, 'the old link is dead');
  assert.equal((await getPublicRedemption(w.db, { token: row.token }, {})).recipient.email, 'new.address@example.test');
  await assert.rejects(() => replaceInviteEmail(w.db, ADMIN, w.portalId, a.id, b.email), (e) => e.status === 409 && e.code === 'DUPLICATE');
  await assert.rejects(() => replaceInviteEmail(w.db, ADMIN, w.portalId, a.id, 'not-an-address'), (e) => e.status === 400);
  await w.submit(b.token);
  await assert.rejects(() => replaceInviteEmail(w.db, ADMIN, w.portalId, b.id, 'late@example.test'), (e) => e.status === 409);
  await revokeInvite(w.db, ADMIN, w.portalId, a.id);
  await assert.rejects(() => replaceInviteEmail(w.db, ADMIN, w.portalId, a.id, 'revoked@example.test'), (e) => e.status === 409);
  const audit = w.audit();
  assert.ok(!audit.includes('example.test') && !audit.includes('new.address'), 'no address in the audit log');
  assert.equal(w.count('audit_log', "action = 'invite.replace_email'"), 1);
  const again = await sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { requestUrl: REQ, fetchImpl });
  assert.equal(again.sent, 0, 'the revoked person is not mailed, the redeemed one neither');
});

// ---------------- resend, remind ----------------
const ago = (ms) => new Date(Date.now() - ms).toISOString();
test('resend: one person, not within 5 minutes of the last mail, never revoked or redeemed, uses a new idempotency key', async () => {
  const w = await campaignWorld({ people: people(3) });
  const [a, b, c] = w.tokens;
  const { calls, fetchImpl } = recorder();
  await sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { requestUrl: REQ, fetchImpl });
  assert.equal(calls.length, 3);
  const none = await sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { ids: [a.id], mode: 'resend', requestUrl: REQ, fetchImpl });
  assert.equal(none.sent, 0, 'sent a moment ago');
  w.sqlite.prepare('UPDATE redemption_invites SET email_sent_at = ?').run(ago(10 * 60 * 1000));
  const one = await sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { ids: [a.id], mode: 'resend', requestUrl: REQ, fetchImpl });
  assert.equal(one.sent, 1);
  assert.equal(calls.length, 4);
  assert.equal(calls[3].body.to[0], a.email);
  assert.equal(calls[3].headers['Idempotency-Key'], `rdm-invite-${a.id}-2`);
  assert.ok(!/Reminder/.test(calls[3].body.subject), 'a resend is the invitation again, not a reminder');
  await assert.rejects(() => sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { mode: 'resend', requestUrl: REQ, fetchImpl }), (e) => e.status === 400);
  await assert.rejects(() => sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { ids: [a.id, b.id], mode: 'resend', requestUrl: REQ, fetchImpl }), (e) => e.status === 400);
  await revokeInvite(w.db, ADMIN, w.portalId, b.id);
  await w.submit(c.token);
  w.sqlite.prepare('UPDATE redemption_invites SET email_sent_at = ?').run(ago(10 * 60 * 1000));
  for (const id of [b.id, c.id]) assert.equal((await sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { ids: [id], mode: 'resend', requestUrl: REQ, fetchImpl })).sent, 0);
  assert.equal(calls.length, 4);
});
test('remind: only people mailed 3+ days ago, at most 2 reminders each, never revoked, redeemed or unsent, counted against the daily cap', async () => {
  const w = await campaignWorld({ people: people(5) });
  const [a, b, c, d, e] = w.tokens;
  const { calls, fetchImpl } = recorder();
  const remind = (env = MAIL_ENV) => sendPortalInvites(w.db, env, ADMIN, w.portalId, { requestUrl: REQ, fetchImpl, mode: 'remind' });
  await sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { ids: [a.id, b.id, c.id, d.id], requestUrl: REQ, fetchImpl }); // e stays unsent
  assert.equal(calls.length, 4);
  assert.equal((await remind()).sent, 0, 'sent a moment ago');
  w.sqlite.prepare('UPDATE redemption_invites SET email_sent_at = ? WHERE email_status = ?').run(ago(2 * 86400000), 'SENT');
  assert.equal((await remind()).sent, 0, 'two days is too early');
  w.sqlite.prepare('UPDATE redemption_invites SET email_sent_at = ? WHERE email_status = ?').run(ago(4 * 86400000), 'SENT');
  await w.submit(c.token);
  await revokeInvite(w.db, ADMIN, w.portalId, d.id);
  assert.equal((await peopleSummary(w.db, ADMIN, w.portalId)).canRemind, 2);
  const first = await remind();
  assert.deepEqual({ sent: first.sent, remaining: first.remaining }, { sent: 2, remaining: 0 });
  assert.deepEqual(calls.slice(4).map((x) => x.body.to[0]).sort(), [a.email, b.email].sort());
  assert.ok(calls.slice(4).every((x) => /Reminder/.test(x.body.subject) && /reminder/i.test(x.body.text)));
  const rowA = w.sqlite.prepare('SELECT remind_count, reminded_at, email_status FROM redemption_invites WHERE id = ?').get(a.id);
  assert.equal(rowA.remind_count, 1);
  assert.equal(rowA.email_status, 'SENT');
  assert.match(rowA.reminded_at, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
  assert.equal((await remind()).sent, 0, 'the second reminder waits another 3 days');
  w.sqlite.prepare('UPDATE redemption_invites SET email_sent_at = ? WHERE email_status = ?').run(ago(4 * 86400000), 'SENT');
  assert.equal((await remind()).sent, 2);
  w.sqlite.prepare('UPDATE redemption_invites SET email_sent_at = ? WHERE email_status = ?').run(ago(4 * 86400000), 'SENT');
  assert.equal(REMIND_MAX, 2);
  assert.equal((await remind()).sent, 0, 'at most two reminders per person');
  assert.equal(w.sqlite.prepare('SELECT remind_count FROM redemption_invites WHERE id = ?').get(a.id).remind_count, 2);
  assert.equal(w.sqlite.prepare('SELECT email_status FROM redemption_invites WHERE id = ?').get(e.id).email_status, 'PENDING', 'never mailed people are not reminded');
  assert.equal(calls.length, 8);
});
test('remind: counts against the daily mail cap, and a failed reminder is given back', async () => {
  const w = await campaignWorld({ people: people(4) });
  const { fetchImpl } = recorder();
  await sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { requestUrl: REQ, fetchImpl });
  w.sqlite.prepare('UPDATE redemption_invites SET email_sent_at = ?').run(ago(4 * 86400000));
  const capped = { ...MAIL_ENV, REDEEM_MAIL_DAILY_LIMIT: '6' }; // 4 invitations already used 4 of 6
  const one = await sendPortalInvites(w.db, capped, ADMIN, w.portalId, { requestUrl: REQ, fetchImpl, mode: 'remind' });
  assert.equal(one.sent, 2, 'only the room that is left');
  const stop = await sendPortalInvites(w.db, capped, ADMIN, w.portalId, { requestUrl: REQ, fetchImpl, mode: 'remind' });
  assert.deepEqual({ sent: stop.sent, reason: stop.reason }, { sent: 0, reason: 'daily_limit' });
  const w2 = await campaignWorld({ people: people(2) });
  await sendPortalInvites(w2.db, MAIL_ENV, ADMIN, w2.portalId, { requestUrl: REQ, fetchImpl });
  w2.sqlite.prepare('UPDATE redemption_invites SET email_sent_at = ?').run(ago(4 * 86400000));
  const failing = recorder(() => true);
  const bad = await sendPortalInvites(w2.db, MAIL_ENV, ADMIN, w2.portalId, { requestUrl: REQ, fetchImpl: failing.fetchImpl, mode: 'remind' });
  assert.equal(bad.failed, 2);
  const rows = w2.sqlite.prepare('SELECT email_status, remind_count FROM redemption_invites').all();
  assert.deepEqual(rows.map((r) => [r.email_status, r.remind_count]), [['SENT', 0], ['SENT', 0]], 'still Sent, reminder not used up');
});
test('invitation mail: client name, deadline, escaped message, privacy contact only when configured', async () => {
  const w = await campaignWorld({ people: [{ name: 'Ann <b>', email: 'ann@example.test' }], endsAt: '2099-01-31', inviteNote: 'Thanks <script>alert(1)</script> & enjoy' });
  const one = recorder();
  await sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { requestUrl: REQ, fetchImpl: one.fetchImpl });
  const mail = one.calls[0].body;
  assert.match(mail.text, /HRT has a personal gift link/);
  assert.match(mail.text, /31 January 2099 \(UTC\)/);
  assert.match(mail.text, /Thanks <script>alert\(1\)<\/script> & enjoy/);
  assert.ok(!mail.html.includes('<script>') && mail.html.includes('&lt;script&gt;'), 'the message is escaped in the HTML');
  assert.ok(!mail.html.includes('Ann <b>') && mail.html.includes('Ann &lt;b&gt;'));
  assert.ok(!/Questions or requests about your data/.test(mail.text), 'no contact line without PRIVACY_CONTACT_EMAIL');
  assert.match(mail.text, /used only to send your gift/);
  const w2 = await campaignWorld({ people: [{ name: 'Ann', email: 'ann@example.test' }] });
  const two = recorder();
  await sendPortalInvites(w2.db, { ...MAIL_ENV, PRIVACY_CONTACT_EMAIL: 'privacy@example.test' }, ADMIN, w2.portalId, { requestUrl: REQ, fetchImpl: two.fetchImpl });
  assert.match(two.calls[0].body.text, /Questions or requests about your data: privacy@example\.test/);
  assert.match(two.calls[0].body.html, /privacy@example\.test/);
});

// ---------------- close with release, approval ----------------
test('close with release: waiting requests are rejected and their stock released, approved orders stay, unredeemed links stop', async () => {
  const w = await campaignWorld({ people: people(4), approval: true });
  const [a, b, c, d] = w.tokens;
  await w.submit(a.token, { items: [{ ...HOODIE_S, qty: 2 }] });
  await w.submit(b.token);
  await w.submit(c.token);
  assert.equal(w.stock('HD-01-BLK-S').reserved, 4);
  const approvedNo = order(w, c.token).order_no;
  await reviewRedemptionOrder(w.db, approvedNo, 'APPROVE', 'admin-a', '', { role: 'client', customerId: '6', clientId: 7 });
  const res = await closeCampaign(w.db, ADMIN, w.portalId, { alsoRejectPending: true }, 'admin-a', w.env, { clientId: 7 });
  assert.deepEqual({ status: res.status, rejected: res.rejected, remaining: res.remaining }, { status: 'CLOSED', rejected: 2, remaining: 0 });
  assert.deepEqual(w.stock('HD-01-BLK-S'), { available: 49, reserved: 1 }, 'only the approved order keeps its reservation');
  assert.equal(order(w, a.token).approval_status, 'REJECTED');
  assert.equal(order(w, c.token).approval_status, 'APPROVED');
  assert.equal(w.count('redemption_claims', 'counts = 1'), 1);
  await assert.rejects(() => getPublicRedemption(w.db, { token: d.token }, {}), (e) => e.status === 410);
  assert.equal((await getPortal(w.db, ADMIN, w.portalId)).status, 'CLOSED');
  const again = await closeCampaign(w.db, ADMIN, w.portalId, { alsoRejectPending: true }, 'admin-a', w.env, { clientId: 7 });
  assert.equal(again.rejected, 0, 'closing twice does nothing more');
  const audit = w.audit();
  assert.ok(audit.includes('channel.close') && audit.includes('order.reject'));
});
test('close without the option leaves waiting requests waiting; a large queue is finished over several calls', async () => {
  const w = await campaignWorld({ people: people(30), approval: true, items: [{ productId: 'pa2', maxQty: null }] });
  for (const t of w.tokens) await w.submit(t.token, { items: [{ productId: 'pa2', size: 'OS', qty: 0 + 0 || 1 }] }).catch(() => {});
  const waiting = w.count('orders', "approval_status = 'PENDING'");
  assert.equal(waiting, 10, 'the cap has only 10 units');
  const keep = await closeCampaign(w.db, ADMIN, w.portalId, { alsoRejectPending: false }, 'admin-a', w.env, { clientId: 7 });
  assert.equal(keep.rejected, 0);
  assert.equal(w.count('orders', "approval_status = 'PENDING'"), 10);
  const done = await closeCampaign(w.db, ADMIN, w.portalId, { alsoRejectPending: true }, 'admin-a', w.env, { clientId: 7 });
  assert.equal(done.rejected, 10);
  assert.equal(w.stock('CP-02-OS').reserved, 0);
});
test('the client has no cancel and no reopen: unknown actions are refused, an approved order cannot be rejected by the client', async () => {
  const w = await campaignWorld({ people: people(2), approval: true });
  const [a, b] = w.tokens;
  await w.submit(a.token);
  await w.submit(b.token);
  const orderNo = order(w, a.token).order_no;
  for (const action of ['cancelOrder', 'cancelRequest', 'cancel', 'reopenInvite', 'reopenLink', 'letThemChooseAgain']) {
    const r = await w.call({ action, orderNo, portalId: w.portalId, inviteId: 'x' });
    assert.equal(r.status, 400, action);
    assert.equal(r.json.error, 'Unknown action');
  }
  assert.equal((await w.call({ action: 'approveOrder', orderNo })).status, 200);
  const after = await w.call({ action: 'rejectOrder', orderNo });
  assert.equal(after.status, 404, 'once approved, the client can no longer reject or cancel');
  assert.equal(order(w, a.token).approval_status, 'APPROVED');
  assert.equal(w.stock('HD-01-BLK-S').reserved, 2);
  const waiting = await w.call({ action: 'rejectOrder', orderNo: order(w, b.token).order_no });
  assert.equal(waiting.status, 200, 'rejecting a request that waits for approval still works');
  assert.equal(w.stock('HD-01-BLK-S').reserved, 1);
});
test('a request waiting for approval notifies the campaign owner once per campaign and day, without recipient data', async () => {
  const w = await campaignWorld({ people: people(3), approval: true, extraEnv: { RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Cyndi <no-reply@example.com>', REDEEM_MAIL_MODE: undefined } });
  const { calls, fetchImpl } = recorder();
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    for (const t of w.tokens) await w.submit(t.token);
    await new Promise((r) => setTimeout(r, 20));
  } finally { globalThis.fetch = realFetch; }
  const pending = calls.filter((c) => /waiting for your approval/.test(c.body.subject));
  assert.equal(pending.length, 1, 'three requests, one notice');
  assert.deepEqual(pending[0].body.to, ['admin-a@example.com'], 'the campaign owner only');
  assert.ok(!/example\.test|Rita|Springfield|Example Street/.test(JSON.stringify(pending[0].body)), 'no recipient data in the notice');
  assert.equal(w.count('email_outbox', "kind = 'client.pending'"), 1);
});
test('overdue approvals are released by the Cyndi admin dashboard poll (no scheduler)', async () => {
  const w = await campaignWorld({ people: people(2), approval: true });
  await w.submit(w.tokens[0].token);
  await w.submit(w.tokens[1].token);
  w.sqlite.prepare('UPDATE orders SET pending_expires_at = ? WHERE order_no = ?').run(ago(86400000), order(w, w.tokens[0].token).order_no);
  assert.equal(w.stock('HD-01-BLK-S').reserved, 2);
  const cookie = await adminCookie('ops-a');
  const res = await adminDashboardRoute.onRequestGet({ request: req('/api/admin/dashboard?countOnly=1', { cookie }), env: w.env, waitUntil: (p) => w.waits.push(p) });
  await w.settle();
  assert.equal(res.status, 200);
  assert.equal(order(w, w.tokens[0].token).approval_status, 'REJECTED');
  assert.equal(order(w, w.tokens[1].token).approval_status, 'PENDING');
  assert.equal(w.stock('HD-01-BLK-S').reserved, 1);
  assert.equal(w.count('audit_log', "action = 'order.expire'"), 1);
});

// ---------------- export, dashboard leak, audit ----------------
test('export CSV: every cell quoted, formulas defused, no street, phone or postal code, attachment, no-store', async () => {
  const evil = [{ name: '=HYPERLINK("http://x.example.test","click")', email: 'evil@example.test' }, { name: '@SUM(1)', email: 'at@example.test' },
    { name: '-2+3', email: 'minus@example.test' }, { name: '+1', email: 'plus@example.test' }, { name: 'Plain, "quoted" name', email: 'plain@example.test' }];
  const w = await campaignWorld({ people: evil });
  await w.submit(w.tokens[0].token, { shipping: SHIP({ phone: '+1 555 0199', address1: '77 Secret Lane', postalCode: '99999' }) });
  const csv = await exportInvitesCsv(w.db, ADMIN, w.portalId);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 6);
  assert.match(lines[0], /^"Name","E-mail","Link","Sent","Ordered","Order","Status","Units","Carrier","Tracking number","Tracking link"$/);
  for (const l of lines) assert.match(l, /^"([^"]|"")*"(,"([^"]|"")*")*$/, 'every cell is quoted');
  assert.ok(csv.includes(`"'=HYPERLINK(""http://x.example.test"",""click"")"`), 'a formula starts with an apostrophe');
  for (const lead of ["'@SUM(1)", "'-2+3", "'+1"]) assert.ok(csv.includes(`"${lead}"`), lead);
  assert.ok(csv.includes('"Plain, ""quoted"" name"'));
  assert.ok(!/Secret Lane|555 0199|99999|Springfield/.test(csv), 'no street, phone, postal code or city');
  assert.ok(lines[1].includes('"Pending Cyndi"') && lines[1].includes('"RDM-'));
  const http = await w.call(null, 'admin', { method: 'GET', qs: `?portalId=${w.portalId}&export=csv` });
  assert.equal(http.status, 200);
  assert.match(http.res.headers.get('Content-Type'), /^text\/csv/);
  assert.match(http.res.headers.get('Content-Disposition'), /^attachment; filename="personal-links-PT-[A-Za-z0-9]+\.csv"$/);
  assert.match(http.res.headers.get('Cache-Control'), /no-store/);
  for (const who of ['viewer', 'buyer', 'designer']) assert.equal((await w.call(null, who, { method: 'GET', qs: `?portalId=${w.portalId}&export=csv` })).status, 403, who);
  assert.equal((await w.call(null, 'adminB', { method: 'GET', qs: `?portalId=${w.portalId}&export=csv` })).status, 404, 'another company gets a 404, never the file');
});
test('person status words: Not sent, Waiting for recipient, Action needed, Pending Cyndi, Shipped, Delivered, Closed (tracking only for http links)', async () => {
  const w = await campaignWorld({ people: people(6), approval: true });
  const [a, b, c, d, e] = w.tokens;
  const { fetchImpl } = recorder();
  await sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { ids: [a.id, b.id, c.id, d.id, e.id], requestUrl: REQ, fetchImpl });
  await w.submit(b.token);
  await w.submit(c.token);
  await w.submit(d.token);
  await reviewRedemptionOrder(w.db, order(w, c.token).order_no, 'APPROVE', 'admin-a', '', { role: 'client', customerId: '6', clientId: 7 });
  await reviewRedemptionOrder(w.db, order(w, d.token).order_no, 'REJECT', 'admin-a', '', { role: 'client', customerId: '6', clientId: 7 });
  const byEmail = async () => Object.fromEntries((await listInvites(w.db, ADMIN, w.portalId)).map((p) => [p.email, p]));
  let rows = await byEmail();
  assert.deepEqual([rows[a.email].word, rows[b.email].word, rows[c.email].word, rows[d.email].word, rows[e.email].word, rows[w.tokens[5].email].word],
    ['Waiting for recipient', 'Action needed', 'Pending Cyndi', 'Closed', 'Waiting for recipient', 'Not sent']);
  const cNo = order(w, c.token).order_no;
  w.sqlite.prepare("UPDATE orders SET status = 'shipped' WHERE order_no = ?").run(cNo);
  w.sqlite.prepare("INSERT INTO shipments (order_no, carrier, tracking_no, tracking_url, status, created_at, updated_at) VALUES (?, 'TestCarrier', 'TRK1', 'javascript:alert(1)', 'shipped', ?, ?)").run(cNo, ago(1000), ago(1000));
  rows = await byEmail();
  assert.equal(rows[c.email].word, 'Shipped');
  assert.deepEqual({ carrier: rows[c.email].order.carrier, no: rows[c.email].order.trackingNo, url: rows[c.email].order.trackingUrl },
    { carrier: 'TestCarrier', no: 'TRK1', url: '' }, 'a script link is dropped');
  const s = await peopleSummary(w.db, ADMIN, w.portalId);
  assert.deepEqual([s.people, s.notSent, s.waiting, s.actionNeeded, s.pendingCyndi, s.shipped, s.delivered, s.closed], [6, 1, 2, 1, 0, 1, 0, 1]);
  assert.deepEqual([s.ordered, s.notOrdered], [3, 3], 'ordered = redeemed links; not ordered yet = not sent + waiting');
  // Filter chips: the server filters, counts the total and keeps the search working together with the filter.
  const page = (filter, q = '') => listInvitesPage(w.db, ADMIN, w.portalId, { filter, q });
  assert.deepEqual([(await page('')).total, (await page('notsent')).total, (await page('notordered')).total, (await page('needs')).total, (await page('ordered')).total], [6, 1, 3, 1, 3]);
  assert.deepEqual((await page('needs')).invites.map((p) => p.email), [b.email]);
  assert.equal((await page('notordered', a.email)).total, 1, 'search and filter work together');
  assert.equal((await page('ordered', a.email)).total, 0);
  assert.equal((await page('nonsense')).total, 6, 'an unknown filter is ignored');
  assert.equal((await page('ordered', 'zzz-nobody')).total, 0);
});
test('client dashboard payload: orders from personal links, open links and shipping orders carry only city and country', async () => {
  const w = await campaignWorld({ people: [{ name: 'Ann', email: 'ann@example.test' }] });
  await w.submit(w.tokens[0].token, { shipping: SHIP({ phone: '+1 555 0123', address1: '9 Hidden Road', address2: 'Flat 9', postalCode: '55555', state: 'TX', city: 'Austin' }) });
  w.sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at,
      client_id, source_type, order_channel, shipping_name, shipping_email, shipping_phone, shipping_country_code, shipping_state, shipping_city, shipping_postal_code,
      shipping_address_line1, shipping_address_line2)
    VALUES ('RDM-00099', 6, 'N', 'n@example.test', '[]', 1, 0, 'processing', ?1, ?1, 7, 'SHIPPING_ORDER', 'M5', 'Sam Shipping', 'sam@example.test', '+1 555 0456', 'US', 'WA', 'Seattle', '98101', '1 Dock Street', 'Dock 2')`).run(ago(5000));
  const res = await dashboardRoute.onRequestGet({ request: req('/api/portal/dashboard', { cookie: w.cookies.admin }), env: w.env, waitUntil: () => {} });
  assert.equal(res.status, 200);
  const body = await res.json();
  const text = JSON.stringify(body);
  for (const secret of ['9 Hidden Road', 'Flat 9', '55555', '555 0123', 'Rita Recipient', 'ann@example.test', 'Dock Street', 'Dock 2', '98101', '555 0456', 'sam@example.test']) {
    assert.ok(!text.includes(secret), `${secret} must not be in the dashboard payload`);
  }
  const req1 = body.orders.find((o) => o.sourceType === 'PERSONAL_LINK');
  assert.deepEqual(req1.shipping, { countryCode: 'US', city: 'Austin' });
  const ship = body.orders.find((o) => o.id === 'RDM-00099');
  if (ship) assert.deepEqual(ship.shipping, { countryCode: 'US', city: 'Seattle' });
});
test('no personal data in audit_log or in the console, whatever the client and the person do', async () => {
  const logs = [];
  const keep = { log: console.log, error: console.error, warn: console.warn };
  console.log = (...a) => logs.push(a.join(' ')); console.error = (...a) => logs.push(a.join(' ')); console.warn = (...a) => logs.push(a.join(' '));
  try {
    const w = await campaignWorld({ people: [{ name: 'Zelda Zeroday', email: 'zelda.zeroday@example.test' }, { name: 'Yuri Yesterday', email: 'yuri.yesterday@example.test' },
      { name: 'Xena Xylo', email: 'xena.xylo@example.test' }], approval: true, inviteNote: 'Private note Marmalade' });
    const [z, y, x] = w.tokens;
    const { fetchImpl } = recorder();
    await sendPortalInvites(w.db, MAIL_ENV, ADMIN, w.portalId, { requestUrl: REQ, fetchImpl });
    await w.submit(z.token, { contact: { name: 'Zelda Zeroday', email: 'z@example.test' }, shipping: SHIP({ address1: '42 Wallaby Way', phone: '+61 400 111 222', postalCode: '2000', city: 'Sydney' }) });
    await w.submit(y.token, { shipping: SHIP({ address1: '8 Secret Crescent', city: 'Leeds' }) });
    await reviewRedemptionOrder(w.db, order(w, z.token).order_no, 'APPROVE', 'admin-a', 'looks fine Marmalade', { role: 'client', customerId: '6', clientId: 7 });
    await revokeInvite(w.db, ADMIN, w.portalId, x.id);
    await replaceInviteEmail(w.db, ADMIN, w.portalId, y.id, 'new.yuri@example.test').catch(() => {});
    await closeCampaign(w.db, ADMIN, w.portalId, { alsoRejectPending: true }, 'admin-a', w.env, { clientId: 7 });
    await importInvites(w.db, ADMIN, w.portalId, [{ name: 'Late Larry', email: 'larry@example.test' }], 'admin-a').catch(() => {});
    const audit = w.audit();
    for (const secret of ['Zelda', 'Zeroday', 'zelda', 'Yuri', 'yuri', 'Xena', 'example.test', 'Wallaby', 'Secret Crescent', '+61', 'Sydney', 'Leeds', 'Marmalade', 'Rita', '@']) {
      assert.ok(!audit.includes(secret), `audit_log contains "${secret}"`);
    }
    const out = logs.join('\n');
    for (const secret of ['Zelda', 'zelda', 'yuri', 'Yuri', 'xena', 'Wallaby', 'Marmalade', 'zeroday']) assert.ok(!out.includes(secret), `console output contains "${secret}"`);
    assert.ok(w.count('audit_log') >= 8, 'the actions were audited');
  } finally { Object.assign(console, keep); }
});

// ---------------- roles and company isolation ----------------
test('role matrix: only members with redemption.manage / redemption.approve can use the campaign actions', async () => {
  const w = await campaignWorld({ people: people(2), approval: true });
  const [a, b] = w.tokens;
  await w.submit(a.token);
  const orderNo = order(w, a.token).order_no;
  const manage = rolesWith('redemption.manage');
  const approve = rolesWith('redemption.approve');
  assert.deepEqual([...manage].sort(), ['admin', 'adminB', 'shared'], 'client administrators and the shared storefront; adminB belongs to another company');
  assert.deepEqual([...approve].sort(), ['admin', 'adminB', 'shared']);
  const mutating = [
    { action: 'importInvites', portalId: w.portalId, invites: [{ name: 'New', email: 'new@example.test' }], dryRun: true },
    { action: 'listInvites', portalId: w.portalId },
    { action: 'resendInvite', portalId: w.portalId, inviteId: b.id },
    { action: 'remindInvites', portalId: w.portalId },
    { action: 'revokeInvite', portalId: w.portalId, inviteId: 'IN-none' },
    { action: 'replaceInviteEmail', portalId: w.portalId, inviteId: 'IN-none', email: 'x@example.test' },
    { action: 'closeCampaign', portalId: w.portalId, alsoRejectPending: false },
    { action: 'updatePortal', portalId: w.portalId, endsAt: '2099-01-01' },
  ];
  for (const who of Object.keys(MEMBERS)) {
    for (const body of mutating) {
      const r = await w.call(body, who);
      if (manage.includes(who)) assert.notEqual(r.status, 403, `${who} ${body.action}`);
      else assert.equal(r.status, 403, `${who} ${body.action}`);
    }
    const approveRes = await w.call({ action: 'approveOrder', orderNo: 'RDM-00000' }, who);
    if (approve.includes(who)) assert.notEqual(approveRes.status, 403, `${who} approve`);
    else assert.equal(approveRes.status, 403, `${who} approve`);
  }
  assert.equal((await w.call({ action: 'closeCampaign', portalId: w.portalId, alsoRejectPending: true }, 'viewer')).status, 403);
  assert.equal(w.count('redemption_portals', "status = 'CLOSED'"), 1, 'only the allowed closeCampaign ran, once');
  assert.equal((await w.call({ action: 'listInvites', portalId: w.portalId }, null)).status, 401);
});
test('company isolation: another client cannot read, change, mail, export or close this campaign', async () => {
  const w = await campaignWorld({ people: people(2), approval: true });
  const [a] = w.tokens;
  await w.submit(a.token);
  const orderNo = order(w, a.token).order_no;
  const probes = [
    { action: 'listInvites', portalId: w.portalId },
    { action: 'importInvites', portalId: w.portalId, invites: [{ name: 'Mallory', email: 'm@example.test' }] },
    { action: 'resendInvite', portalId: w.portalId, inviteId: a.id },
    { action: 'remindInvites', portalId: w.portalId },
    { action: 'revokeInvite', portalId: w.portalId, inviteId: a.id },
    { action: 'replaceInviteEmail', portalId: w.portalId, inviteId: a.id, email: 'm@example.test' },
    { action: 'closeCampaign', portalId: w.portalId, alsoRejectPending: true },
    { action: 'updatePortal', portalId: w.portalId, inviteNote: 'hijack' },
    { action: 'getInviteTokens', portalId: w.portalId },
  ];
  for (const body of probes) {
    const r = await w.call(body, 'adminB');
    assert.equal(r.status, 404, `${body.action}: ${JSON.stringify(r.json)}`);
  }
  assert.equal((await w.call({ action: 'rejectOrder', orderNo }, 'adminB')).status, 404);
  const list = await w.call(null, 'adminB', { method: 'GET', qs: `?portalId=${w.portalId}` });
  assert.ok(!JSON.stringify(list.json).includes(a.email), 'no person of the other company in a list');
  assert.equal(list.json.invites, null);
  assert.ok(!list.json.portals.some((p) => p.id === w.portalId));
  const state = await getPortal(w.db, ADMIN, w.portalId);
  assert.equal(state.status, 'ACTIVE');
  assert.equal(state.inviteNote, '');
  assert.equal(w.count('redemption_invites', 'revoked_at IS NOT NULL'), 0);
  assert.equal(w.count('orders', "approval_status = 'PENDING'"), 1);
  // the library refuses too
  await assert.rejects(() => closeCampaign(w.db, OTHER, w.portalId, {}, 'x', {}, {}), (e) => e.status === 404);
});
test('HTTP: dry-run import, import, list with paging and summary, resend, remind, revoke, replace and close work for the client admin', async () => {
  const w = await campaignWorld({ people: [] });
  const dry = await w.call({ action: 'importInvites', portalId: w.portalId, dryRun: true, invites: [{ line: 2, name: 'Ann', email: 'ann@example.test' }, { line: 3, name: 'Bad', email: 'bad' }] });
  assert.equal(dry.status, 200);
  assert.deepEqual({ ready: dry.json.ready, invalid: dry.json.invalid, line: dry.json.problems[0].line }, { ready: 1, invalid: 1, line: 3 });
  const imp = await w.call({ action: 'importInvites', portalId: w.portalId, confirmed: true, invites: people(120) });
  assert.equal(imp.json.added, 120);
  const page = await w.call({ action: 'listInvites', portalId: w.portalId, offset: 100, limit: 50 });
  assert.deepEqual({ n: page.json.invites.length, total: page.json.total, offset: page.json.offset, people: page.json.summary.people }, { n: 20, total: 120, offset: 100, people: 120 });
  const get = await w.call(null, 'admin', { method: 'GET', qs: `?portalId=${w.portalId}` });
  assert.equal(get.json.invitesTotal, 120);
  assert.equal(get.json.invites.length, 100);
  assert.equal(get.json.summary.notSent, 120);
  const id = page.json.invites[0].id;
  const rev = await w.call({ action: 'revokeInvite', portalId: w.portalId, inviteId: id });
  assert.equal(rev.status, 200);
  assert.equal((await w.call({ action: 'revokeInvite', portalId: w.portalId, inviteId: id })).status, 409);
  const rep = await w.call({ action: 'replaceInviteEmail', portalId: w.portalId, inviteId: page.json.invites[1].id, email: 'brand.new@example.test' });
  assert.equal(rep.status, 200);
  const rem = await w.call({ action: 'remindInvites', portalId: w.portalId });
  assert.equal(rem.status, 200);
  assert.equal(rem.json.sent, 0);
  const closed = await w.call({ action: 'closeCampaign', portalId: w.portalId });
  assert.deepEqual({ s: closed.json.status, r: closed.json.rejected }, { s: 'CLOSED', r: 0 });
});
test('the campaign page payload: stock check with counts only, canApprove, people page with the order status words', async () => {
  const w = await campaignWorld({ people: people(2), approval: true });
  w.sqlite.exec("DELETE FROM inventory WHERE sku = 'HD-01-BLK-M'");
  await w.submit(w.tokens[0].token);
  const r = await w.call(null, 'admin', { method: 'GET', qs: `?portalId=${w.portalId}` });
  assert.equal(r.status, 200);
  assert.equal(r.json.canApprove, true);
  const hood = r.json.stockCheck.find((s) => s.productId === 'pa1');
  assert.deepEqual({ variants: hood.variants, withRow: hood.withStockRow, inStock: hood.inStock, units: hood.units }, { variants: 2, withRow: 1, inStock: 1, units: 49 });
  const cap = r.json.stockCheck.find((s) => s.productId === 'pa2');
  assert.equal(cap.units, 10);
  assert.ok(!JSON.stringify(r.json.stockCheck).includes('reserved'));
  assert.deepEqual(r.json.summary, { people: 2, notSent: 1, waiting: 0, actionNeeded: 1, pendingCyndi: 0, shipped: 0, delivered: 0, closed: 0, ordered: 1, notOrdered: 1, canRemind: 0 });
  assert.equal(r.json.invites.find((p) => p.order).word, 'Action needed');
  assert.equal(r.json.pending.length, 1);
  assert.equal((await w.call(null, 'viewer', { method: 'GET' })).status, 403);
});

// ---------------- expiry before stock reads and approvals (I11, R13, R08, R07) ----------------
const PAST = '2020-01-01T00:00:00.000Z';
const expireOrder = (w, token) => w.sqlite.prepare('UPDATE orders SET pending_expires_at = ? WHERE order_no = ?').run(PAST, order(w, token).order_no);
const inventoryOf = async (w, who = 'admin') => (await (await inventoryRoute.onRequestGet({ request: req('/api/client/inventory', { cookie: w.cookies[who] }), env: w.env, waitUntil: () => {} })).json()).stock;
test('I11: the client inventory releases an overdue reservation first (5 available, 0 reserved)', async () => {
  const w = await campaignWorld({ people: people(1), approval: true });
  await w.submit(w.tokens[0].token);
  expireOrder(w, w.tokens[0].token);
  const row = (await inventoryOf(w)).find((r) => r.sku === 'HD-01-BLK-S');
  assert.deepEqual([row.inStock, row.reserved], [50, 0]);
  assert.equal(order(w, w.tokens[0].token).approval_status, 'REJECTED');
});
test('I11: a direct shipping order of the full stock succeeds without opening the campaign page', async () => {
  const w = await campaignWorld({ people: people(1), approval: true });
  await w.submit(w.tokens[0].token);
  expireOrder(w, w.tokens[0].token);
  const body = { action: 'create', requestKey: 'key-i11-000001-abcdefghij', destination: { name: 'Rita Recipient', phone: '+1 555 0100', countryCode: 'US', state: 'CA', city: 'Springfield', postalCode: '90001', address1: '12 Example Street', address2: '' },
    lines: [{ productId: 'pa1', colorId: 'blk', size: 'S', quantity: 50 }] };
  const res = await shippingRoute.onRequestPost({ request: req('/api/portal/shipping-orders', { method: 'POST', cookie: w.cookies.admin, body }), env: w.env, waitUntil: (p) => w.waits.push(p) });
  await w.settle();
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.deepEqual(w.stock('HD-01-BLK-S'), { available: 0, reserved: 50 });
});
test('I11: an expiry run for one company never touches another company\'s requests', async () => {
  const w = await campaignWorld({ people: people(1), approval: true });
  await w.submit(w.tokens[0].token);
  expireOrder(w, w.tokens[0].token);
  await inventoryOf(w, 'adminB');
  assert.equal(order(w, w.tokens[0].token).approval_status, 'PENDING', 'company B reading its stock leaves company A alone');
  assert.equal(w.stock('HD-01-BLK-S').reserved, 1);
  await inventoryOf(w, 'admin');
  assert.equal(order(w, w.tokens[0].token).approval_status, 'REJECTED');
});
test('I11: a submit with more than 25 overdue requests in the campaign releases all of them before the stock check', async () => {
  const w = await campaignWorld({ people: people(31), approval: true });
  for (let i = 0; i < 30; i++) await w.submit(w.tokens[i].token);
  w.sqlite.prepare('UPDATE orders SET pending_expires_at = ? WHERE approval_status = ?').run(PAST, 'PENDING');
  assert.equal(w.stock('HD-01-BLK-S').reserved, 30);
  await w.submit(w.tokens[30].token, { items: [{ ...HOODIE_S, qty: 50 }] });
  assert.equal(w.count('orders', "approval_status = 'REJECTED'"), 30, 'every overdue request was released, not only the first 25');
  assert.equal(w.stock('HD-01-BLK-S').reserved, 50);
});
test('R13: the first detail read already shows pending 0, used 0, ordered 0, expired 1', async () => {
  const w = await campaignWorld({ people: people(1), approval: true });
  await w.submit(w.tokens[0].token);
  expireOrder(w, w.tokens[0].token);
  const { status, json } = await w.call(null, 'admin', { method: 'GET', qs: `?portalId=${w.portalId}` });
  assert.equal(status, 200);
  assert.equal(json.pending.length, 0);
  assert.equal(json.portal.pendingCount, 0);
  assert.equal(json.portal.liveOrderCount, 0);
  assert.equal(json.portal.unitsUsed, 0);
  assert.equal(json.counters.actionNeeded, 0);
  assert.equal(json.counters.ordersUsed, 0);
  assert.equal(json.counters.unitsUsed, 0);
  assert.equal(json.counters.expired, 1);
});
test('R08: approving an overdue request is refused with 409 EXPIRED and the request is expired (single and bulk)', async () => {
  const w = await campaignWorld({ people: people(2), approval: true });
  await w.submit(w.tokens[0].token);
  await w.submit(w.tokens[1].token);
  expireOrder(w, w.tokens[0].token);
  expireOrder(w, w.tokens[1].token);
  const [a, b] = [order(w, w.tokens[0].token).order_no, order(w, w.tokens[1].token).order_no];
  await assert.rejects(() => reviewRedemptionOrder(w.db, a, 'APPROVE', 'admin-a', '', { role: 'client', customerId: '6', clientId: 7 }),
    (e) => e.status === 409 && e.code === 'EXPIRED' && /refresh/i.test(e.message));
  assert.equal(order(w, w.tokens[0].token).approval_status, 'REJECTED');
  const bulk = await w.call({ action: 'reviewBulk', orderNos: [b], decision: 'APPROVE' });
  assert.equal(bulk.status, 200);
  assert.equal(bulk.json.approved, 0);
  assert.deepEqual(bulk.json.failed, [{ orderNo: b, code: 'EXPIRED' }]);
  assert.equal(order(w, w.tokens[1].token).approval_status, 'REJECTED');
  assert.equal(w.stock('HD-01-BLK-S').reserved, 0);
});
test('R08: a request that is not overdue is still approved, and another company cannot expire or approve it', async () => {
  const w = await campaignWorld({ people: people(2), approval: true });
  await w.submit(w.tokens[0].token);
  await w.submit(w.tokens[1].token);
  expireOrder(w, w.tokens[1].token);
  const [a, b] = [order(w, w.tokens[0].token).order_no, order(w, w.tokens[1].token).order_no];
  await reviewRedemptionOrder(w.db, a, 'APPROVE', 'admin-a', '', { role: 'client', customerId: '6', clientId: 7 });
  assert.equal(order(w, w.tokens[0].token).approval_status, 'APPROVED');
  await assert.rejects(() => reviewRedemptionOrder(w.db, b, 'APPROVE', 'admin-b', '', { role: 'client', customerId: '10', clientId: 8 }), (e) => e.status === 404);
  assert.equal(order(w, w.tokens[1].token).approval_status, 'PENDING', 'a refused foreign approval does not expire the request');
});
test('R07: a campaign whose every product is out of stock cannot be activated (409 naming the products)', async () => {
  const w = await campaignWorld({ people: people(1) });
  await updatePortal(w.db, ADMIN, w.portalId, { status: 'PAUSED' }, 'admin-a', {});
  w.sqlite.prepare("UPDATE inventory SET available = 0 WHERE product_id IN ('pa1','pa2')").run();
  await assert.rejects(() => updatePortal(w.db, ADMIN, w.portalId, { status: 'ACTIVE' }, 'admin-a', {}),
    (e) => e.status === 409 && e.code === 'OUT_OF_STOCK' && /Hoodie/.test(e.message));
  assert.equal((await getPortal(w.db, ADMIN, w.portalId)).status, 'PAUSED');
  w.sqlite.prepare("UPDATE inventory SET available = 3 WHERE sku = 'HD-01-BLK-S'").run();
  await updatePortal(w.db, ADMIN, w.portalId, { status: 'ACTIVE' }, 'admin-a', {});
  assert.equal((await getPortal(w.db, ADMIN, w.portalId)).status, 'ACTIVE');
});
test('R07: the stock check note does not claim that out-of-stock sizes are flagged to recipients', () => {
  const src = readFileSync(new URL('../product-showcase/public/portal/dashboard/personal-links-tab.js', import.meta.url), 'utf8');
  assert.ok(!/show as Out of stock/.test(src));
});

test('redemption branding follows client code, not the display name or campaign title', async () => {
  const w = await campaignWorld({ people: [{ name: 'Ann', email: 'ann@example.test' }], items: [{ productId: 'pa1', maxQty: 1 }] });
  const token = w.tokens[0].token;
  w.sqlite.exec("UPDATE clients SET code='CYT',name='HRT' WHERE id=7");
  const other = await getPublicRedemption(w.db, { token });
  assert.equal(other.portal.clientName, 'HRT');
  assert.equal(other.portal.theme, undefined);
  w.sqlite.exec("UPDATE clients SET code='HRT',name='Hudson River Trading' WHERE id=7");
  assert.equal((await getPublicRedemption(w.db, { token })).portal.theme, 'hrt-a1');
});
