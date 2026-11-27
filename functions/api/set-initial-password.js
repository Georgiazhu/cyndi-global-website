// POST /api/set-initial-password { newPassword } — 首次登录后客户自设密码。
// 前提：当前会话客户 must_change_password=1（管理员建号时标记）。没有这个标记的会话一律 403：
// 否则任何已登录的会话（包括被盗的 cookie）都能不输入旧密码直接改密码。
// 设置成功后：清除标记，customers.sessions_valid_after = 现在（别处的旧 cookie 立刻失效），并给本次请求发一个新 cookie。
import { corsHeaders, json } from '../_lib/auth.js';
import { AUTH_LIMITS, authThrottle, throttleResponse } from '../_lib/auth-throttle.js';
import {
  NOT_CONFIGURED_ERROR,
  createCustomerSession,
  hashPassword,
  jsonWithCookies,
  readCustomerSession,
  customerSessionsConfigured,
  sessionCookie,
} from '../_lib/customer-auth.js';
const PW_RE_UPPER = /[A-Z]/;
const PW_RE_NUM = /[0-9]/;
export async function onRequestPost({ request, env }) {
  const cors = { ...corsHeaders(request), 'Cache-Control': 'no-store', Vary: 'Cookie' };
  if (!env.DB) return json({ error: 'Database binding is not configured' }, 503, cors);
  if (!customerSessionsConfigured(env)) return json({ error: NOT_CONFIGURED_ERROR }, 503, cors);
  const session = await readCustomerSession(request, env);
  if (!session.configured) return json({ error: NOT_CONFIGURED_ERROR }, 503, cors);
  if (!session.customer) return json({ error: 'Not signed in' }, 401, cors);
  // The precondition comes from the database row, before any body is read or any hashing is done.
  if (Number(session.customer.must_change_password) !== 1) {
    return json({ error: 'A password change is not required for this account', code: 'NOT_REQUIRED' }, 403, cors);
  }
  const verdict = await authThrottle(env, request, 'password', [['ip', AUTH_LIMITS.passwordIp]]);
  if (verdict) return throttleResponse(json, verdict, cors);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON body' }, 400, cors); }
  const pw = body?.newPassword;
  if (typeof pw !== 'string') return json({ error: 'newPassword is required' }, 400, cors);
  if (pw.length < 8 || pw.length > 128) return json({ error: 'Password must be 8–128 characters' }, 400, cors);
  if (!PW_RE_UPPER.test(pw)) return json({ error: 'Password must include an uppercase letter' }, 400, cors);
  if (!PW_RE_NUM.test(pw)) return json({ error: 'Password must include a number' }, 400, cors);
  const rec = await hashPassword(pw, env);
  const at = Date.now();
  // One conditional UPDATE: it only applies while the flag is still set, so two parallel requests cannot both win.
  const res = await env.DB.prepare(
    `UPDATE customers SET password_hash = ?2, password_salt = ?3, must_change_password = 0, sessions_valid_after = ?4
     WHERE id = ?1 AND must_change_password = 1`
  ).bind(session.customer.id, rec.hash, rec.salt, at).run();
  if (!Number(res?.meta?.changes)) {
    return json({ error: 'A password change is not required for this account', code: 'NOT_REQUIRED' }, 403, cors);
  }
  // Every older cookie is dead now; this browser gets a fresh one (its iat is not before `at`).
  const token = await createCustomerSession(env, session.customer.id);
  return jsonWithCookies({ ok: true }, 200, cors, [sessionCookie(token, request)]);
}
export async function onRequestOptions({ request }) {
  return new Response(null, { status: 204, headers: { ...corsHeaders(request), 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } });
}
