// Shared HTML layout for every outgoing e-mail: table based, inline styles only, no images, no external assets.
// Pieces: emailLayout (page + card), emailButton, emailStatus, emailBox, emailParagraph. Every dynamic value goes through escapeHtml.
export const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
export const EMAIL_FONT = "-apple-system,'Segoe UI',Helvetica,Arial,sans-serif";
export const EMAIL_COLORS = { page: '#f4f5f7', border: '#e5e7eb', body: '#374151', heading: '#111111', muted: '#6b7280', faint: '#9ca3af', green: '#1e7a3c' };
// Status label tones, in the colours of the site's status pills.
export const STATUS_TONES = {
  blue: { bg: '#e6f0fb', fg: '#1f5fbf' },
  green: { bg: '#e7f6ec', fg: '#1e7a3c' },
  orange: { bg: '#fdf0e1', fg: '#b45f06' },
  grey: { bg: '#f1f2f4', fg: '#4b5563' },
  red: { bg: '#fdeaea', fg: '#b42318' },
};
/** Small coloured label at the top of a notice. tone: blue | green | orange | grey | red. */
export function emailStatus(label, tone = 'grey') {
  const t = STATUS_TONES[tone] || STATUS_TONES.grey;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px"><tr><td style="background:${t.bg};color:${t.fg};font-family:${EMAIL_FONT};font-size:12px;font-weight:700;line-height:16px;padding:4px 10px;border-radius:999px">${escapeHtml(label)}</td></tr></table>`;
}
/** Normal body paragraph. `inner` is already-escaped HTML. */
export const emailParagraph = (inner, style = '') => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${EMAIL_COLORS.body};${style}">${inner}</p>`;
/** Small print paragraph. `inner` is already-escaped HTML. */
export const emailSmall = (inner, style = '') => emailParagraph(inner, `font-size:12px;line-height:1.5;color:${EMAIL_COLORS.muted};${style}`);
export const emailHeading = (text) => `<h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;font-weight:700;color:${EMAIL_COLORS.heading}">${escapeHtml(text)}</h1>`;
export const emailDivider = () => `<div style="border-top:1px solid ${EMAIL_COLORS.border};margin:20px 0 16px;font-size:0;line-height:0">&nbsp;</div>`;
/** Light box. `inner` is already-escaped HTML. */
export const emailBox = (inner, style = '') => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px"><tr><td style="background:#f7f9fc;border:1px solid ${EMAIL_COLORS.border};border-radius:8px;padding:14px 16px;font-family:${EMAIL_FONT};font-size:15px;line-height:1.6;color:${EMAIL_COLORS.body};${style}">${inner}</td></tr></table>`;
/** Dark bulletproof button (table cell carries the background so Outlook renders it). */
export function emailButton(href, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 10px"><tr><td align="center" bgcolor="#111111" style="background:#111111;border-radius:8px"><a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 24px;font-family:${EMAIL_FONT};font-size:15px;font-weight:700;line-height:20px;color:#ffffff;text-decoration:none;border-radius:8px">${escapeHtml(label)}</a></td></tr></table>`;
}
/** The whole page. `body` is already-escaped HTML (built from the helpers above). `top` goes above the card content (preview note). */
export function emailLayout(body, { top = '' } = {}) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>Cyndi Global</title></head>
<body style="margin:0;padding:0;background:${EMAIL_COLORS.page}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" data-cyndi-email="1" style="background:${EMAIL_COLORS.page}"><tr><td align="center" style="padding:24px 12px;font-family:${EMAIL_FONT}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px"><tr><td style="padding:0 4px 14px;font-family:${EMAIL_FONT};font-size:20px;font-weight:700;color:${EMAIL_COLORS.heading};letter-spacing:-0.2px">Cyndiglobal</td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px"><tr><td style="background:#ffffff;border:1px solid ${EMAIL_COLORS.border};border-radius:12px;padding:28px 28px 20px;font-family:${EMAIL_FONT};font-size:15px;line-height:1.6;color:${EMAIL_COLORS.body}">${top}${body}</td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px"><tr><td align="center" style="padding:14px 0 0;font-family:${EMAIL_FONT};font-size:12px;color:${EMAIL_COLORS.faint}">Sent via Cyndi Global</td></tr></table>
</td></tr></table>
</body></html>`;
}
