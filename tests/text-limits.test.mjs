// Over-long text is REFUSED (400, the field and the limit named, the length entered), never cut, and nothing is written.
// Per path: a value of exactly the limit is accepted, limit + 1 is refused with the message. Run:
//   ~/.nvm/versions/node/v24.15.0/bin/node --test tests/text-limits.test.mjs   Every name and address below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundedText, humanizeField, tooLongMessage } from '../functions/_lib/text-limits.js';
import {
  createPortal, getPortal, importInvites, replaceInviteEmail, reviewRedemptionOrder, updatePortal,
} from '../functions/_lib/redemption.js';
import { adminCreateProject, adminUpdateProject } from '../functions/_lib/dashboard.js';
import { saveProject } from '../functions/_lib/portal.js';
import { normalizeName } from '../functions/_lib/client-users.js';
import { validateProjectFields } from '../functions/_lib/selection.js';
import { addr, count, fixture, makeChannel, submitRedemption, withTenancy } from './helpers/redemption-fixture.mjs';
const X = (n) => 'x'.repeat(n);
const tooLong = (label, max, n) => new RegExp(`^${label.replace(/[()/]/g, '\\$&')}: at most ${max} characters \\(you entered ${n}\\)\\.$`);
const refused = (fn, label, max) => assert.rejects(fn, (e) => {
  assert.equal(e.status, 400);
  assert.match(e.message, tooLong(label, max, max + 1));
  return true;
});
test('helper: message wording, trimming keeps whitespace out of the count, non-strings give an empty text', () => {
  assert.equal(tooLongMessage('Campaign name', 120, 134), 'Campaign name: at most 120 characters (you entered 134).');
  assert.equal(humanizeField('deliveryCity'), 'Delivery city');
  assert.equal(humanizeField('items.note'), 'Note');
  assert.equal(boundedText(`  ${X(5)} `, 5, 'Name'), X(5));
  assert.equal(boundedText(7, 5, 'Name'), '');
  assert.throws(() => boundedText(X(6), 5, 'Name', { field: 'name' }), (e) => e.status === 400 && e.code === 'TOO_LONG' && e.field === 'name' && e.max === 5);
});
test('campaign: name 120, title 200, description 1000; create and update refuse limit + 1 and write nothing', async () => {
  const { db, customer } = await fixture();
  const rules = [['name', 'Campaign name', 120], ['customTitle', 'Campaign title', 200], ['customDescription', 'Campaign description', 1000]];
  for (const [key, label, max] of rules) {
    const ok = await createPortal(db, customer, { type: 'PERSONAL_LINK', name: 'N', [key]: X(max) }, 'x');
    const row = await getPortal(db, customer, ok.portalId);
    assert.ok(JSON.stringify(row).includes(X(max)), `${key} at the limit is stored whole`);
    const before = await count(db, 'redemption_portals');
    await refused(() => createPortal(db, customer, { type: 'PERSONAL_LINK', name: 'N', [key]: X(max + 1) }, 'x'), label, max);
    assert.equal(await count(db, 'redemption_portals'), before, `${key}: nothing written on create`);
    const { portalId } = await createPortal(db, customer, { type: 'OPEN_PORTAL', name: 'Keep', customTitle: 'Keep title', customDescription: 'Keep text' }, 'x');
    await updatePortal(db, customer, portalId, { [key]: X(max) }, 'x');
    await refused(() => updatePortal(db, customer, portalId, { [key]: X(max + 1) }, 'x'), label, max);
    const stored = await db.prepare('SELECT name, custom_title, custom_description FROM redemption_portals WHERE id = ?1').bind(portalId).first();
    assert.ok(Object.values(stored).some((v) => v === X(max)), `${key}: the update kept the accepted value`);
  }
  // a refused update changes none of the other fields of the same request
  const { portalId } = await createPortal(db, customer, { type: 'OPEN_PORTAL', name: 'Before' }, 'x');
  await refused(() => updatePortal(db, customer, portalId, { name: 'After', customTitle: X(201) }, 'x'), 'Campaign title', 200);
  assert.equal((await db.prepare('SELECT name FROM redemption_portals WHERE id = ?1').bind(portalId).first()).name, 'Before');
});
test('campaign: the error carries code, field and limit for the endpoints to pass on', async () => {
  const { db, customer } = await fixture();
  await assert.rejects(() => createPortal(db, customer, { type: 'PERSONAL_LINK', name: X(121) }, 'x'), (e) => e.code === 'TOO_LONG' && e.field === 'name' && e.max === 120);
});
test('recipients import: a name of 120 is accepted, 121 is listed as a problem with the limit and is not stored; update of an e-mail refuses 255', async () => {
  const { db, customer } = await fixture();
  const { portalId } = await makeChannel(db, customer, { type: 'PERSONAL_LINK', invites: [{ name: 'Jane', email: 'jane@example.com' }] });
  const dry = await importInvites(db, customer, portalId, [
    { name: X(120), email: 'a@example.com' }, { name: X(121), email: 'b@example.com' },
  ], 'x', true, { dryRun: true });
  assert.equal(dry.ready, 1);
  assert.equal(dry.invalid, 1);
  assert.match(dry.problems[0].reason, tooLong('Name', 120, 121));
  const before = await count(db, 'redemption_invites');
  const done = await importInvites(db, customer, portalId, [{ name: X(120), email: 'a@example.com' }, { name: X(121), email: 'b@example.com' }], 'x');
  assert.equal(done.added, 1);
  assert.equal(await count(db, 'redemption_invites'), before + 1);
  assert.equal(await count(db, 'redemption_invites', 'recipient_email = ?1', 'b@example.com'), 0);
  const first = await db.prepare('SELECT id FROM redemption_invites WHERE portal_id = ?1 LIMIT 1').bind(portalId).first();
  await refused(() => replaceInviteEmail(db, customer, portalId, first.id, `${X(243)}@example.com`), 'E-mail', 254);
});
test('recipient form (personal link): name 120, phone 40, state 80, city 120, postal code 40, address 200 are accepted at the limit and refused above it; no order, no claim', async () => {
  const { db, customer } = await fixture();
  const { invites } = await makeChannel(db, customer, {
    type: 'PERSONAL_LINK', invites: Array.from({ length: 12 }, (_, i) => ({ name: `P${i}`, email: `p${i}@example.com` })),
  });
  const item = { productId: 'p2', size: 'OS', qty: 1 };
  const fields = [
    ['contact', 'name', 'Name', 120], ['shipping', 'name', 'Delivery name', 120], ['shipping', 'phone', 'Phone', 40], ['shipping', 'state', 'State / province', 80],
    ['shipping', 'city', 'City', 120], ['shipping', 'postalCode', 'Postal code', 40], ['shipping', 'address1', 'Address line 1', 200], ['shipping', 'address2', 'Address line 2', 200],
  ];
  let i = 0;
  for (const [group, key, label, max] of fields) {
    const token = invites[i++].token;
    const build = (n) => {
      const contact = { name: 'Jane', email: 'jane@example.com' };
      const shipping = addr();
      (group === 'contact' ? contact : shipping)[key] = X(n);
      return { token, contact, shipping, items: [item] };
    };
    const orders = await count(db, 'orders');
    const claims = await count(db, 'redemption_claims');
    await refused(() => submitRedemption(db, {}, build(max + 1)), label, max);
    assert.equal(await count(db, 'orders'), orders, `${label}: no order`);
    assert.equal(await count(db, 'redemption_claims'), claims, `${label}: no claim`);
    const ok = await submitRedemption(db, {}, build(max));
    assert.ok(ok.orderNo, `${label} at the limit is accepted`);
    const row = await db.prepare('SELECT * FROM orders WHERE order_no = ?1').bind(ok.orderNo).first();
    assert.ok(Object.values(row).includes(X(max)), `${label} stored whole`);
  }
});
test('reject / approve note: 500 accepted, 501 refused before anything changes', async () => {
  const { db, customer } = await fixture();
  const { invites } = await makeChannel(db, customer, { type: 'PERSONAL_LINK', requiresApproval: true });
  const sent = await submitRedemption(db, {}, { token: invites[0].token, contact: { name: 'Jane', email: 'jane@example.com' }, shipping: addr(), items: [{ productId: 'p2', size: 'OS', qty: 1 }] });
  const opts = { role: 'client', customerId: customer.id };
  await refused(() => reviewRedemptionOrder(db, sent.orderNo, 'REJECT', 'x', X(501), opts), 'Note', 500);
  assert.equal((await db.prepare('SELECT approval_status FROM orders WHERE order_no = ?1').bind(sent.orderNo).first()).approval_status, 'PENDING');
  await reviewRedemptionOrder(db, sent.orderNo, 'REJECT', 'x', X(500), opts);
  const row = await db.prepare('SELECT approval_status, review_note FROM orders WHERE order_no = ?1').bind(sent.orderNo).first();
  assert.equal(row.approval_status, 'REJECTED');
  assert.equal(row.review_note.length, 500);
});
test('Cyndi creates / edits a project for a client: title 160, brief 2000, delivery city 120', async () => {
  const fx = await withTenancy(await fixture());
  const { db, sqlite, customer } = fx;
  const rules = [['title', 'Title', 160], ['brief', 'Brief', 2000], ['deliveryCity', 'Delivery city', 120]];
  for (const [key, label, max] of rules) {
    const before = await count(db, 'client_projects');
    await refused(() => adminCreateProject(db, customer, { title: 'T', [key]: X(max + 1) }, 'Cyndi Global'), label, max);
    assert.equal(await count(db, 'client_projects'), before, `${key}: nothing written`);
    const made = await adminCreateProject(db, customer, { title: 'T', [key]: X(max) }, 'Cyndi Global');
    assert.ok(made.projectNo);
    await refused(() => adminUpdateProject(db, made.projectNo, { [key]: X(max + 1) }, 'Cyndi Global'), label, max);
    await adminUpdateProject(db, made.projectNo, { [key]: X(max - 1) }, 'Cyndi Global');
    assert.ok(sqlite.prepare('SELECT * FROM client_projects WHERE project_no = ?').get(made.projectNo));
  }
});
test('Cyndi progress note on a customer project: title 120, each stage note 500', async () => {
  const { db, sqlite } = await fixture();
  const body = (over = {}, note = 'ok') => ({ customerId: 1, title: 'Program', stages: { showcase: { pct: 10, note }, mockup: { pct: 0 }, order: { pct: 0 } }, ...over });
  await saveProject(db, body({ title: X(120) }, X(500)), 'admin:a');
  const saved = () => sqlite.prepare('SELECT title, showcase_note FROM portal_projects WHERE customer_id = 1').get();
  assert.equal(saved().title.length, 120);
  assert.equal(saved().showcase_note.length, 500);
  await refused(() => saveProject(db, body({ title: X(121) }), 'admin:a'), 'Title', 120);
  await refused(() => saveProject(db, body({}, X(501)), 'admin:a'), 'Showcase note', 500);
  assert.equal(saved().title.length, 120, 'the refused save changed nothing');
});
test('team names (invite, accept, edit) 60; project and shortlist fields keep their refusal with the new wording', () => {
  assert.equal(normalizeName(X(60)), X(60));
  assert.throws(() => normalizeName(X(61)), (e) => e.status === 400 && tooLong('Name', 60, 61).test(e.message));
  assert.throws(() => validateProjectFields({ title: X(161) }), (e) => tooLong('Title', 160, 161).test(e.message));
  assert.throws(() => validateProjectFields({ title: 'T', brief: X(2001) }), (e) => tooLong('Brief', 2000, 2001).test(e.message));
  assert.throws(() => validateProjectFields({ title: 'T', budgetNote: X(201) }), (e) => tooLong('Budget note', 200, 201).test(e.message));
  assert.throws(() => validateProjectFields({ title: 'T', deliveryCity: X(121) }), (e) => tooLong('Delivery city', 120, 121).test(e.message));
  assert.equal(validateProjectFields({ title: X(160), brief: X(2000), deliveryCity: X(120) }).brief.length, 2000);
});
test('forms outside the Requisitions tabs carry the server limit as maxlength (page source)', async () => {
  const { readFileSync } = await import('node:fs');
  const rd = (p) => readFileSync(new URL(`../product-showcase/${p}`, import.meta.url), 'utf8');
  const need = (src, re, what) => assert.match(src, re, what);
  const np = rd('public/admin/admin-new-project.js');
  need(np, /id: 'np-title'[^}]*maxlength: '160'/, 'new project title 160');
  need(np, /id: 'np-brief'[^}]*maxlength: '2000'/, 'new project brief 2000');
  need(np, /id: 'np-city'[^}]*maxlength: '120'/, 'new project city 120');
  const pp = rd('public/admin/portal-projects.html');
  need(pp, /maxlength:'500'[^}]*'data-n':key/, 'progress note 500');
  need(pp, /maxlength:'120'[^}]*'data-title':'1'/, 'progress title 120');
  for (const f of ['Cart', 'OrderReview']) {
    const src = rd(`src/components/${f}.jsx`);
    for (const [k, max] of [['name', 120], ['email', 254], ['phone', 40], ['company', 160], ['notes', 2000]]) {
      need(src, new RegExp(`value=\\{\\w+\\.${k}\\} maxLength=\\{${max}\\}`), `${f} ${k} ${max}`);
    }
  }
  for (const page of ['register', 'forgot-password', 'reset-password']) need(rd(`public/portal/${page}/index.html`), /id="email"[^>]*maxlength="254"/, page);
  need(rd('public/portal/register/index.html'), /id="displayName"[^>]*maxlength="60"/, 'sign-up name 60');
  need(rd('public/portal/accept-invite/index.html'), /id="name"[^>]*maxlength="60"/, 'invite name 60');
});
