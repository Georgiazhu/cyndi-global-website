// Minimal password-reset email sender for Cloudflare Pages Functions.
// Preferred provider: Resend (RESEND_API_KEY + EMAIL_FROM).
// A generic JSON mail endpoint can also be used via MAIL_API_URL + MAIL_API_KEY.
// If neither is configured, the code is never exposed in production; set
// ALLOW_RESET_CODE_IN_RESPONSE=1 only for local/staging testing.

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
  const html = `
    <div style="font-family:Arial,sans-serif;color:#1c1917;line-height:1.6">
      <p>Your Cyndi Global portal verification code is:</p>
      <p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:18px 0">${code}</p>
      <p>Use this code to ${action}. It expires in 15 minutes. If you did not request this, you can ignore this email.</p>
      <p style="color:#8C7B66;font-size:12px">Cyndi Global</p>
    </div>`;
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
export async function sendRedemptionInviteEmail(env, to, recipientName, link, portalTitle, options = {}) {
  const title = portalTitle || 'Your Cyndi Global gift portal';
  const subject = `${options.test ? '[TEST] ' : ''}Your personal gift link — ${title}`;
  const text = [
    `Hi ${recipientName || 'there'},`,
    '',
    `You have a personal gift link for ${title}. Open it to choose your items and enter your delivery address:`,
    link,
    '',
    'This link is unique to you and can be used once. If you were not expecting this, you can ignore this email.',
    '',
    'Cyndi Global',
  ].join('\n');
  const html = `
    <div style="font-family:Arial,sans-serif;color:#1c1917;line-height:1.6;max-width:560px">
      <p>Hi ${escapeHtml(recipientName || 'there')},</p>
      <p>You have a personal gift link for <b>${escapeHtml(title)}</b>. Open it to choose your items and enter your delivery address:</p>
      <p style="margin:22px 0"><a href="${escapeHtml(link)}" style="background:#e07a3a;color:#fff;padding:11px 20px;border-radius:8px;text-decoration:none;display:inline-block">Open my gift link</a></p>
      <p style="font-size:12px;color:#8C7B66">Or copy this URL: ${escapeHtml(link)}</p>
      <p style="font-size:12px;color:#8C7B66">This link is unique to you and can be used once.</p>
      <p style="color:#8C7B66;font-size:12px">Cyndi Global</p>
    </div>`;
  return mailSend(env, {
    to, subject, text, html, kind: 'redeem.invite', idempotencyKey: options.idempotencyKey,
  }, options.fetchImpl || fetch);
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
