import { corsHeaders } from '../_lib/auth.js';
import { clearCookie, clearLegacyShowcaseCookie, jsonWithCookies, revokeCurrentSession } from '../_lib/customer-auth.js';

export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request);
  // End the session on the server too (a copied cookie stops working). The browser is signed out either way.
  try { await revokeCurrentSession(request, env); } catch (e) { console.error('logout: could not revoke the session', e?.message || e); }
  return jsonWithCookies({ ok: true }, 200, cors, [clearCookie(request), clearLegacyShowcaseCookie(request)]);
}

export async function onRequestOptions({ request }) {
  return new Response(null, { status: 204, headers: { ...corsHeaders(request), 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } });
}
