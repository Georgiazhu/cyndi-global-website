// Minimal password-reset email sender for Cloudflare Pages Functions.
// Preferred provider: Resend (RESEND_API_KEY + EMAIL_FROM).
// A generic JSON mail endpoint can also be used via MAIL_API_URL + MAIL_API_KEY.
// If neither is configured, the code is never exposed in production; set
// ALLOW_RESET_CODE_IN_RESPONSE=1 only for local/staging testing.

import { emailBox, emailButton, emailDivider, emailHeading, emailLayout, emailParagraph, emailSmall, escapeHtml, EMAIL_COLORS } from './email-layout.js';
const DEFAULT_FROM = 'Cyndi Global <no-reply@cyndiglobal.com>';

function buildMessage(to, code, purpose) {
  const isRegister = purpose === 'register';
  const subject = isRegister
    ? 'Verify your Cyndi Global portal email'
    : 'Your Cyndi Global portal verification code';
  const action = isRegister ? 'create your portal account' : 'reset your portal password';
  const text = [
    `Your Cyndi Global portal verification code is ${code}.`,
    '',
    `Use this code to ${action}. It expires in 15 minutes. If you did not request this, you can ignore this email.`,
    '',
    'Cyndi Global',
  ].join('\n');
  const html = emailLayout([
    emailParagraph('Your Cyndi Global portal verification code is:'),
    emailBox(`<span style="display:block;text-align:center;font-size:32px;font-weight:700;letter-spacing:8px;color:${EMAIL_COLORS.heading}">${escapeHtml(code)}</span>`),
    emailParagraph(escapeHtml(`Use this code to ${action}. It expires in 15 minutes. If you did not request this, you can ignore this email.`)),
    emailSmall('Cyndi Global'),
  ].join(''));
  return { to, subject, text, html };
}

export async function sendPortalCodeEmail(env, to, code, purpose = 'reset') {
  const from = env?.EMAIL_FROM || DEFAULT_FROM;
  const { to: recipient, subject, text, html } = buildMessage(to, code, purpose);
  const devCode = env?.ALLOW_RESET_CODE_IN_RESPONSE === '1' ? code : undefined;
  const apiKey = env?.RESEND_API_KEY || env?.MAIL_API_KEY;
  const apiUrl = env?.MAIL_API_URL;

  if (!apiKey && !apiUrl) {
    console.error('portal code email: no mail provider configured (set RESEND_API_KEY or MAIL_API_URL)');
    return { sent: false, reason: 'not_configured', devCode };
  }

  try {
    let res;
    if (apiUrl) {
      res = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({ from, to: recipient, subject, text, html }),
      });
    } else {
      res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ from, to: [recipient], subject, text, html }),
      });
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.error(`portal code email: provider returned ${res.status}`, detail.slice(0, 500));
      return { sent: false, reason: 'provider_error', devCode };
    }
    return { sent: true, devCode };
  } catch (e) {
    console.error('portal code email: send failed', e?.message);
    return { sent: false, reason: 'send_failed', devCode };
  }
}

export async function sendPasswordResetEmail(env, to, code) {
  return sendPortalCodeEmail(env, to, code, 'reset');
}

// Generic transactional send used by the redemption flow (invites, receipts, approvals, shipping).
//  - REDEEM_MAIL_MODE=log  prints "kind + recipient domain" to the console and sends nothing (local
//    testing only: leave it UNSET in production, it silently stops real mail).
//  - otherwise Resend (RESEND_API_KEY + EMAIL_FROM) or a JSON endpoint (MAIL_API_URL [+ MAIL_API_KEY]).
// Resend gets an Idempotency-Key header (valid 24 h), so a retried send does not deliver twice.
// Nothing here logs the recipient address, the subject or the body.
const MAIL_ADDR_RE = /^[^@\s<>,;"'\r\n]+@[^@\s<>,;"'\r\n]+\.[^@\s<>,;"'\r\n]+$/;

export function mailConfigured(env) {
  return env?.REDEEM_MAIL_MODE === 'log' || !!(env?.RESEND_API_KEY || env?.MAIL_API_KEY || env?.MAIL_API_URL);
}

export async function mailSend(env, msg, fetchImpl = fetch) {
  const to = String(msg?.to || '').trim();
  if (!MAIL_ADDR_RE.test(to) || to.length > 254) return { sent: false, reason: 'invalid_recipient' };
  const subject = String(msg?.subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  const kind = String(msg?.kind || 'mail').replace(/[^a-z0-9._-]/gi, '').slice(0, 40);
  if (env?.REDEEM_MAIL_MODE === 'log') {
    console.log(`mail[log] kind=${kind} to=@${to.split('@')[1]}`);
    return { sent: true, mode: 'log' };
  }
  const apiKey = env?.RESEND_API_KEY || env?.MAIL_API_KEY;
  const apiUrl = env?.MAIL_API_URL;
  if (!apiKey && !apiUrl) return { sent: false, reason: 'not_configured' };
  const from = env?.EMAIL_FROM || DEFAULT_FROM;
  const idem = msg?.idempotencyKey ? String(msg.idempotencyKey).slice(0, 256) : '';
  try {
    let res;
    if (apiUrl) {
      res = await fetchImpl(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({ from, to, subject, text: msg.text, html: msg.html }),
      });
    } else {
      res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...(idem ? { 'Idempotency-Key': idem } : {}),
        },
        body: JSON.stringify({ from, to: [to], subject, text: msg.text, html: msg.html }),
      });
    }
    if (!res.ok) {
      console.error(`mail ${kind}: provider returned ${res.status}`);
      return { sent: false, reason: 'provider_error' };
    }
    return { sent: true };
  } catch {
    console.error(`mail ${kind}: send failed`);
    return { sent: false, reason: 'send_failed' };
  }
}

// Personal-link invitation email (M3 redemption portal). The link is unique per recipient.
// All wording of this mail lives in INVITE_TEXT so a second language is a text change.
export const INVITE_TEXT = {
  subject: (o) => `${o.preview ? '[Preview] ' : ''}${o.reminder ? 'Reminder: ' : ''}${o.publicLink ? 'Public link' : 'Your personal gift link'} \u2014 ${o.title}`,
  previewNote: 'Preview only. Recipients get this e-mail after you activate the campaign.',
  previewFoot: 'This preview link works for 7 days. Nothing is ordered and no recipient is e-mailed when you use it.',
  publicIntro: (o) => `This is the public link for ${o.title}. Anyone who has it can open it, confirm their e-mail address, choose items and enter a delivery address. Open the preview to see what they will see:`,
  previewButton: 'Open the preview',
  intro: (o) => (o.clientName
    ? `${o.clientName} has a personal gift link for you for ${o.title}. Open it to choose your items and enter your delivery address:`
    : `You have a personal gift link for ${o.title}. Open it to choose your items and enter your delivery address:`),
  reminderLine: 'This is a reminder: your link has not been used yet.',
  deadline: (d) => `The link works until the end of ${d} (UTC).`,
  noteHead: (clientName) => (clientName ? `A message from ${clientName}:` : 'A message from the sender:'),
  unique: 'This link is unique to you and can be used once. If you were not expecting this, you can ignore this email.',
  privacy: 'Your name and delivery details are used only to send your gift. They are shared with the company that sent you this link, Cyndi Global (packing) and the carrier.',
  privacyContact: (a) => `Questions or requests about your data: ${a}`,
  button: 'Open my gift link',
};
const longDate = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
};
/**
 * The invitation as data: { subject, text, html, kind }. Pure (no I/O). Sending and the in-form preview both use it, so the preview
 * shows exactly what a recipient gets. options.inertLink (preview only) puts '#' behind the button and hides the copy-the-URL line.
 */
export function renderRedemptionInviteEmail(recipientName, link, portalTitle, options = {}) {
  const title = portalTitle || 'Your Cyndi Global gift portal';
  const o = {
    title, preview: !!options.preview, publicLink: !!options.publicLink, reminder: !!options.reminder, clientName: String(options.clientName || '').trim(),
  };
  const inert = !!options.inertLink;
  const href = inert ? '#' : link;
  const intro = o.publicLink ? INVITE_TEXT.publicIntro(o) : INVITE_TEXT.intro(o);
  const buttonText = o.preview ? INVITE_TEXT.previewButton : INVITE_TEXT.button;
  const until = longDate(options.endsAt);
  const note = String(options.note || '').trim();
  const signoff = String(options.signoff || '').trim();
  const privacyEmail = String(options.privacyEmail || '').trim();
  const subject = INVITE_TEXT.subject(o);
  const text = [
    ...(o.preview ? [INVITE_TEXT.previewNote, ''] : []),
    `Hi ${recipientName || 'there'},`,
    '',
    ...(o.reminder ? [INVITE_TEXT.reminderLine, ''] : []),
    intro,
    ...(inert ? [] : [link]),
    ...(until ? ['', INVITE_TEXT.deadline(until)] : []),
    ...(note ? ['', INVITE_TEXT.noteHead(o.clientName), note] : []),
    ...(signoff ? ['', signoff] : []),
    '',
    ...(o.preview ? [INVITE_TEXT.previewFoot] : [INVITE_TEXT.unique, '', INVITE_TEXT.privacy, ...(privacyEmail ? [INVITE_TEXT.privacyContact(privacyEmail)] : [])]),
    '',
    'Sent via Cyndi Global',
  ].join('\n');
  const noteHeading = INVITE_TEXT.noteHead(o.clientName).replace(/:$/, '');
  const top = o.preview
    ? `<p style="margin:0 0 18px;background:#FFF4DE;border:1px solid #F5D8A8;color:#A15C00;padding:9px 14px;border-radius:8px;font-size:14px;font-weight:700;line-height:1.5">${escapeHtml(INVITE_TEXT.previewNote)}</p>`
    : '';
  const html = emailLayout([
    o.clientName ? `<p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${EMAIL_COLORS.green}">${escapeHtml(`Gift from ${o.clientName}`)}</p>` : '',
    emailHeading(title),
    emailParagraph(`Hi ${escapeHtml(recipientName || 'there')},`),
    o.reminder ? emailParagraph(`<b>${escapeHtml(INVITE_TEXT.reminderLine)}</b>`) : '',
    emailParagraph(escapeHtml(intro)),
    note ? emailBox(`<div style="font-size:13px;font-weight:700;color:${EMAIL_COLORS.heading};margin:0 0 6px">${escapeHtml(noteHeading)}</div><div style="white-space:pre-wrap">${escapeHtml(note)}</div>`) : '',
    emailButton(href, buttonText),
    until ? emailParagraph(escapeHtml(INVITE_TEXT.deadline(until)), 'font-size:13px;color:#6b7280;margin:0 0 14px') : '',
    signoff ? emailParagraph(`<b>${escapeHtml(signoff)}</b>`, `color:${EMAIL_COLORS.heading}`) : '',
    emailDivider(),
    o.preview
      ? emailSmall(escapeHtml(INVITE_TEXT.previewFoot))
      : `${emailSmall(escapeHtml(INVITE_TEXT.unique))}${emailSmall(`${escapeHtml(INVITE_TEXT.privacy)}${privacyEmail ? ` ${escapeHtml(INVITE_TEXT.privacyContact(privacyEmail))}` : ''}`)}`,
    inert ? '' : emailSmall(`Or copy this URL: ${escapeHtml(link)}`, 'word-break:break-all'),
  ].join(''), { top });
  return { subject, text, html, kind: o.preview ? 'redeem.preview' : (o.reminder ? 'redeem.remind' : 'redeem.invite') };
}
export async function sendRedemptionInviteEmail(env, to, recipientName, link, portalTitle, options = {}) {
  const { subject, text, html, kind } = renderRedemptionInviteEmail(recipientName, link, portalTitle, options);
  return mailSend(env, { to, subject, text, html, kind, idempotencyKey: options.idempotencyKey }, options.fetchImpl || fetch);
}
