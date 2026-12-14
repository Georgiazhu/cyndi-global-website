// Every outgoing HTML e-mail uses the shared layout (functions/_lib/email-layout.js): no images, no external assets, escaped client text.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/email-layout.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderRedemptionInviteEmail, sendPortalCodeEmail } from '../functions/_lib/mailer.js';
import { RECIPIENT_MAIL_KINDS, renderRecipientMail } from '../functions/_lib/redemption-mail.js';
import { adminAddedHtml, inviteMessage } from '../functions/_lib/client-users.js';

const LINK = 'https://app.example.test/redeem/?token=abc';
const TRACK = 'https://app.example.test/redeem/?track=xyz';
const TRACKING = 'https://carrier.example.test/t/1';
const ALLOWED = new Set([LINK, TRACK, TRACKING, 'https://app.example.test/portal/accept-invite/?t=tok']);
const BAD = '<script>alert(1)</script>';

const noticeParams = { orderNo: 'RDM-1', name: 'Eve', portalTitle: 'Gift', code: '123456', units: 2, carrier: 'DHL', trackingNo: 'J1', trackUrl: TRACK, trackingUrl: TRACKING, holdDays: 7, signoff: 'Team', privacyEmail: 'privacy@example.test' };
const invite = (o = {}) => renderRedemptionInviteEmail('Jane', LINK, 'Welcome gifts', { clientName: 'HRT', note: 'Enjoy', signoff: 'The Team', endsAt: '2099-03-31T23:59:59.999Z', privacyEmail: 'privacy@example.test', ...o }).html;

async function portalCode(purpose) {
  const real = globalThis.fetch;
  let body;
  globalThis.fetch = async (u, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, text: async () => '' }; };
  try { await sendPortalCodeEmail({ RESEND_API_KEY: 'k', EMAIL_FROM: 'a <a@example.test>' }, 'u@example.test', '654321', purpose); } finally { globalThis.fetch = real; }
  return body.html;
}

async function allEmails() {
  const out = {
    invite: invite(),
    'invite-preview': invite({ preview: true, inertLink: true }),
    remind: invite({ reminder: true }),
    'invite-public': invite({ publicLink: true, preview: true, inertLink: true }),
    'team-invite': inviteMessage('invite', 'Acme', 'https://app.example.test/portal/accept-invite/?t=tok').html,
    'team-reset': inviteMessage('reset', 'Acme', 'https://app.example.test/portal/accept-invite/?t=tok').html,
    'admin-added': adminAddedHtml('Acme'),
    'portal-code-register': await portalCode('register'),
    'portal-code-reset': await portalCode('reset'),
  };
  for (const k of RECIPIENT_MAIL_KINDS) out[k] = renderRecipientMail(k, noticeParams).html;
  out['redeem.receipt.approval'] = renderRecipientMail('redeem.receipt', { ...noticeParams, approval: true }).html;
  return out;
}

test('every e-mail kind uses the shared layout: card, wordmark, footer line, no images, no external assets', async () => {
  const all = await allEmails();
  assert.ok(Object.keys(all).length >= 20);
  for (const [name, html] of Object.entries(all)) {
    assert.ok(html.includes('data-cyndi-email="1"'), `${name}: shared layout`);
    assert.ok(html.includes('background:#f4f5f7'), name);
    assert.ok(html.includes('max-width:560px') && html.includes('border-radius:12px') && html.includes('border:1px solid #e5e7eb'), `${name}: card`);
    assert.ok(/>Cyndiglobal<\/td>/.test(html), `${name}: text wordmark`);
    assert.ok(/color:#9ca3af">Sent via Cyndi Global<\/td>/.test(html), `${name}: footer under the card`);
    assert.equal(html.split('Sent via Cyndi Global').length - 1, 1, name);
    assert.ok(!/<img\b/i.test(html), `${name}: no image`);
    assert.ok(!/\bsrc\s*=|url\(|@import|<link\b|<script\b/i.test(html), `${name}: no external asset or script`);
    for (const url of html.match(/https?:\/\/[^\s"'<>]+/g) || []) assert.ok(ALLOWED.has(url.replace(/&amp;/g, '&')), `${name}: unexpected URL ${url}`);
    for (const href of html.match(/href="[^"]*"/g) || []) assert.ok(/^href="(#|https:\/\/app\.example\.test)/.test(href), `${name}: ${href}`);
    assert.ok(!/#e07a3a|#C4763B|#8C7B66|Arial,sans-serif;color:#1c1917/.test(html), `${name}: old style gone`);
  }
});

test('buttons are dark bulletproof table buttons', () => {
  for (const html of [invite(), inviteMessage('invite', 'Acme', LINK).html, renderRecipientMail('redeem.approved', noticeParams).html]) {
    assert.match(html, /<td align="center" bgcolor="#111111" style="background:#111111;border-radius:8px"><a href="[^"]+" style="display:inline-block;padding:12px 24px;[^"]*color:#ffffff;text-decoration:none/);
    assert.ok(/font-weight:700/.test(html));
  }
});

test('notice status labels use the site words and colours', () => {
  const label = (kind, extra = {}) => renderRecipientMail(kind, { ...noticeParams, ...extra }).html;
  const blue = 'background:#e6f0fb;color:#1f5fbf';
  assert.ok(label('redeem.shipped').includes(`${blue};`) && label('redeem.shipped').includes('>Shipped<'));
  assert.ok(label('shipping.shipped').includes(blue) && label('shipping.shipped').includes('>Shipped<'));
  assert.ok(label('redeem.approved').includes('>Approved<') && label('redeem.approved').includes('background:#e7f6ec'));
  assert.ok(label('redeem.rejected').includes('>Not approved<') && label('redeem.rejected').includes('background:#fdeaea'));
  assert.ok(label('redeem.cancelled').includes('>Cancelled<') && label('redeem.cancelled').includes('background:#f1f2f4'));
  assert.ok(label('redeem.receipt').includes('>Received<'));
  assert.ok(label('redeem.receipt', { approval: true }).includes('>Waiting for approval<'));
  for (const k of ['client.pending', 'client.request', 'client.reminder', 'client.expiring']) {
    assert.ok(label(k).includes('>Action needed<') && label(k).includes('background:#fdf0e1'), k);
  }
  assert.ok(!label('redeem.code').includes('border-radius:999px'), 'the code mail has no status label');
});

test('verification code mails show the code large and spaced in a light box', async () => {
  for (const html of [renderRecipientMail('redeem.code', noticeParams).html, await portalCode('reset')]) {
    assert.match(html, /background:#f7f9fc;border:1px solid #e5e7eb[^>]*><span style="display:block;text-align:center;font-size:32px;font-weight:700;letter-spacing:8px;[^"]*">\d{6}<\/span>/);
  }
});

test('client-provided fields are escaped in the invite, the reminder and the preview', () => {
  for (const o of [{}, { reminder: true }, { preview: true, inertLink: true }]) {
    const html = renderRedemptionInviteEmail(BAD, LINK, BAD, { clientName: BAD, note: BAD, signoff: BAD, endsAt: '2099-03-31', ...o }).html;
    assert.ok(!html.includes('<script'), JSON.stringify(o));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  }
  for (const k of RECIPIENT_MAIL_KINDS) {
    const html = renderRecipientMail(k, { ...noticeParams, name: BAD, portalTitle: BAD, signoff: BAD, orderNo: BAD, carrier: BAD, trackingNo: BAD, reason: BAD }).html;
    assert.ok(!html.includes('<script'), k);
  }
  assert.ok(!inviteMessage('invite', BAD, LINK).html.includes('<script'));
  assert.ok(!adminAddedHtml(BAD).includes('<script'));
});

test('invite: green "GIFT FROM" line, title heading, message box, button, then the deadline sentence under the button', () => {
  const html = invite();
  assert.match(html, /text-transform:uppercase;color:#1e7a3c">Gift from HRT<\/p>/);
  assert.match(html, /<h1 [^>]*>Welcome gifts<\/h1>/);
  assert.match(html, /background:#f7f9fc;border:1px solid #e5e7eb[^>]*><div [^>]*>A message from HRT<\/div>/);
  const iBox = html.indexOf('A message from HRT');
  const iBtn = html.indexOf('Open my gift link</a>');
  const iDeadline = html.indexOf('The link works until the end of 31 March 2099 (UTC).');
  const iCopy = html.indexOf('Or copy this URL');
  assert.ok(iBox > 0 && iBox < iBtn && iBtn < iDeadline && iDeadline < iCopy, 'box, button, deadline, copy line');
  // The deadline is the very next element after the button: nothing but the button's own table close in between.
  assert.match(html.slice(iBtn, iDeadline), /^Open my gift link<\/a><\/td><\/tr><\/table><p [^>]*>$/);
  assert.ok(!/Choose by/i.test(html));
  assert.ok(html.indexOf('The Team') > iDeadline && html.indexOf('border-top:1px solid #e5e7eb') > html.indexOf('The Team'), 'sign-off, divider, footer');
  assert.ok(html.indexOf('This link is unique to you') > html.indexOf('border-top:1px solid #e5e7eb'));
});

test('invite preview keeps the yellow note on top of the card and the inert button; no copy-URL line', () => {
  const html = invite({ preview: true, inertLink: true });
  assert.ok(html.indexOf('Preview only.') > html.indexOf('border-radius:12px') && html.indexOf('Preview only.') < html.indexOf('Gift from HRT'));
  assert.ok(html.includes('background:#FFF4DE'));
  assert.ok(html.includes('<a href="#"'));
  assert.ok(!html.includes('Or copy this URL'));
});
