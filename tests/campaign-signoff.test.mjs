// Per-campaign e-mail sign-off: validation (80 characters, controls stripped, no links), storage, every recipient mail with and without it,
// the fixed last line "Sent via Cyndi Global". Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/campaign-signoff.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPortal, getPortal, listPortals, updatePortal } from '../functions/_lib/redemption.js';
import { sendRedemptionInviteEmail } from '../functions/_lib/mailer.js';
import { notifyOrder, renderRecipientMail, sendCodeMail } from '../functions/_lib/redemption-mail.js';
import { addr, fixture, makeChannel, submitRedemption } from './helpers/redemption-fixture.mjs';
const RESEND = { RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Cyndi <no-reply@example.com>' };
const SO = 'The HRT People Team';
const recorder = () => {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => { calls.push({ body: JSON.parse(init.body) }); return { ok: true, status: 200, text: async () => '' }; } };
};
const RECIPIENT = ['redeem.receipt', 'redeem.approved', 'redeem.rejected', 'redeem.shipped', 'redeem.code', 'redeem.cancelled'];
const INTERNAL = ['client.pending', 'client.request', 'client.reminder', 'client.expiring'];
test('validation: 80 characters pass, 81 fail, controls are removed, links are refused, empty means none', async () => {
  const { db, customer } = await fixture();
  const mk = (signoff) => createPortal(db, customer, { type: 'PERSONAL_LINK', name: 'S', signoff }, 'x');
  const ok80 = 'a'.repeat(80);
  assert.equal((await getPortal(db, customer, (await mk(ok80)).portalId)).signoff, ok80);
  await assert.rejects(() => mk('a'.repeat(81)), /at most 80/);
  assert.equal((await getPortal(db, customer, (await mk('  The\u0007 HRT\r\nTeam\u0000 ')).portalId)).signoff, 'The HRT Team');
  for (const bad of ['see https://x.example', 'http://x', 'www.example', 'visit example.com', 'a@b.example.com mailto:a@b', 'go to ftp://x']) {
    await assert.rejects(() => mk(bad), /cannot contain links/, bad);
  }
  for (const empty of ['', '   ', '\u0007\u0000', null, undefined]) assert.equal((await getPortal(db, customer, (await mk(empty)).portalId)).signoff, '', JSON.stringify(empty));
  const raw = await db.prepare('SELECT signoff FROM redemption_portals WHERE name = ?1 AND signoff IS NULL').bind('S').first();
  assert.ok(raw, 'empty is stored as NULL');
});
test('storage: update sets, changes and clears the sign-off; the list payload carries it; a bad value changes nothing', async () => {
  const { db, customer } = await fixture();
  const { portalId } = await createPortal(db, customer, { type: 'OPEN_PORTAL', name: 'Open', signoff: 'First' }, 'x');
  await updatePortal(db, customer, portalId, { signoff: SO }, 'x');
  assert.equal((await listPortals(db, customer)).find((p) => p.id === portalId).signoff, SO);
  await assert.rejects(() => updatePortal(db, customer, portalId, { signoff: 'https://x.example' }, 'x'), /links/);
  assert.equal((await getPortal(db, customer, portalId)).signoff, SO);
  await updatePortal(db, customer, portalId, { name: 'Renamed' }, 'x');
  assert.equal((await getPortal(db, customer, portalId)).signoff, SO, 'not sent = unchanged');
  await updatePortal(db, customer, portalId, { signoff: '' }, 'x');
  assert.equal((await getPortal(db, customer, portalId)).signoff, '');
  assert.equal((await db.prepare('SELECT signoff FROM redemption_portals WHERE id = ?1').bind(portalId).first()).signoff, null);
});
test('recipient mails: the sign-off line sits before the footer, bold and escaped in HTML, plain in text; none when empty', () => {
  const p = { orderNo: 'RDM-1', name: 'Eve', portalTitle: 'Welcome gifts 2027', code: '123456', carrier: 'DHL', trackingNo: 'J1', trackUrl: 'https://a.example.test/redeem/?track=abc', privacyEmail: 'privacy@example.test' };
  const nasty = 'A <b>&</b> "Q" \'s';
  for (const kind of RECIPIENT) {
    const w = renderRecipientMail(kind, { ...p, signoff: SO });
    assert.ok(w.text.includes(`\n${SO}\n`), kind);
    assert.ok(w.html.includes(`<b>${SO}</b>`), kind);
    assert.ok(w.text.indexOf(SO) < w.text.indexOf('Questions about your data'), `${kind}: before the footer text`);
    assert.ok(w.html.indexOf(SO) < w.html.indexOf('Questions about your data'), kind);
    const n = renderRecipientMail(kind, { ...p, signoff: nasty });
    assert.ok(n.html.includes('<b>A &lt;b&gt;&amp;&lt;/b&gt; &quot;Q&quot; &#39;s</b>'), kind);
    assert.ok(!n.html.includes('<b>&</b>'), kind);
    assert.ok(n.text.includes(nasty), kind);
    for (const none of [undefined, '', '   ']) {
      const e = renderRecipientMail(kind, { ...p, signoff: none });
      assert.ok(!/<b>/.test(e.html.replace(/<b>(RDM-1)<\/b>/, '')), `${kind}: no bold sign-off line`);
      assert.equal(e.text.split('\n').filter((l) => l === SO).length, 0);
    }
    const plain = renderRecipientMail(kind, p);
    assert.equal(plain.text.split('\n').length + 2, w.text.split('\n').length, `${kind}: exactly one extra line group (blank + sign-off)`);
  }
});
test('"Sent via Cyndi Global" ends every recipient mail, in HTML and text, and the bare line is gone', () => {
  for (const kind of [...RECIPIENT, ...INTERNAL, 'shipping.shipped']) {
    const m = renderRecipientMail(kind, { orderNo: 'RDM-1', name: 'Eve', portalTitle: 'Gift', code: '1', units: 1 });
    assert.equal(m.text.split('\n').at(-1), 'Sent via Cyndi Global', kind);
    assert.ok(m.text.split('\n').every((l) => l !== 'Cyndi Global'), kind);
    assert.match(m.html, />Sent via Cyndi Global<\/td><\/tr><\/table>\s*<\/td><\/tr><\/table>\s*<\/body><\/html>$/, kind);
  }
});
test('internal mails to approvers never carry a campaign sign-off', () => {
  for (const kind of INTERNAL) {
    const m = renderRecipientMail(kind, { orderNo: 'RDM-1', portalTitle: 'Gift', holdDays: 7 });
    assert.ok(!m.text.includes(SO) && !m.html.includes(SO), kind);
  }
});
test('invite and reminder: sign-off after the client message, before the "unique" line; none when empty; last line fixed', async () => {
  for (const reminder of [false, true]) {
    const { calls, fetchImpl } = recorder();
    const opts = { fetchImpl, reminder, clientName: 'HRT', note: 'Enjoy', endsAt: '2027-03-31T23:59:59.999Z', privacyEmail: 'privacy@example.test' };
    await sendRedemptionInviteEmail(RESEND, 'jane@example.test', 'Jane', 'https://app.example.test/redeem/?token=t', 'Welcome gifts 2027', { ...opts, signoff: 'A <b>&</b> "Team"' });
    await sendRedemptionInviteEmail(RESEND, 'jane@example.test', 'Jane', 'https://app.example.test/redeem/?token=t', 'Welcome gifts 2027', opts);
    const [withSo, without] = calls.map((c) => c.body);
    const line = 'A <b>&</b> "Team"';
    assert.ok(withSo.text.indexOf('Enjoy') < withSo.text.indexOf(line) && withSo.text.indexOf(line) < withSo.text.indexOf('This link is unique'));
    assert.ok(withSo.html.includes('<b>A &lt;b&gt;&amp;&lt;/b&gt; &quot;Team&quot;</b></p>'));
    assert.ok(withSo.html.indexOf('<b>A &lt;b&gt;') < withSo.html.indexOf('This link is unique'));
    assert.equal(without.html.split('<b>').length - 1, reminder ? 1 : 0, 'only the reminder line is bold');
    assert.equal(withSo.html.split('<b>').length - 1, reminder ? 2 : 1);
    assert.equal(without.text.split('\n').length + 2, withSo.text.split('\n').length);
    for (const m of [withSo, without]) {
      assert.equal(m.text.split('\n').at(-1), 'Sent via Cyndi Global');
      assert.ok(m.html.includes('>Sent via Cyndi Global</td>'));
      assert.ok(m.text.split('\n').every((l) => l !== 'Cyndi Global'));
    }
  }
});
test('code mail and order notices read the sign-off of the campaign', async () => {
  const { calls, fetchImpl } = recorder();
  await sendCodeMail({ prepare: () => { throw new Error('unused'); } }, RESEND, { to: 'a@example.test', code: '123456', signoff: SO, fetchImpl }).catch(() => {});
  const m = renderRecipientMail('redeem.code', { code: '123456', signoff: SO });
  assert.ok(m.text.includes(SO) && m.html.includes(`<b>${SO}</b>`));
  const { db, customer } = await fixture();
  const rec = recorder();
  const ch = await makeChannel(db, customer, { name: 'Open', items: [{ productId: 'p2', maxQty: null }] });
  await updatePortal(db, customer, ch.portalId, { signoff: SO }, 'x');
  const o = await submitRedemption(db, RESEND, { open: ch.openToken, contact: { name: 'Al', email: 'al@example.com' }, shipping: addr(), items: [{ productId: 'p2', size: 'OS', qty: 1 }], fetchImpl: rec.fetchImpl, baseUrl: 'https://app.example.com' });
  await notifyOrder(db, RESEND, o.orderNo, 'redeem.approved', { fetchImpl: rec.fetchImpl, baseUrl: 'https://app.example.com' });
  const toAl = rec.calls.map((c) => c.body).filter((b) => b.to[0] === 'al@example.com');
  assert.ok(toAl.length >= 1);
  for (const b of toAl) { assert.ok(b.text.includes(SO), b.subject); assert.ok(b.html.includes(`<b>${SO}</b>`)); }
  const toApprover = rec.calls.map((c) => c.body).filter((b) => b.to[0] !== 'al@example.com');
  for (const b of toApprover) assert.ok(!b.text.includes(SO), 'approver mail has no sign-off');
});
