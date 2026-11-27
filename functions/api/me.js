import { corsHeaders, json } from '../_lib/auth.js';
import { ROLE_LABELS } from '../_lib/capabilities.js';
import { clientContextOrNull } from '../_lib/client-auth.js';
import { NOT_CONFIGURED_ERROR, publicUser, readCustomerSession } from '../_lib/customer-auth.js';
// GET /api/me — the signed-in account, for the shop header and the Portal login redirect.
// P2: no `role: senior|viewer` and no `showcaseAccess` flag any more. `member` summarises the company
// membership (role label, capability list) and is null for every account that has none (public sign-ups);
// the full answer, with the 403 codes, is GET /api/client/me.
export async function onRequestGet({ request, env }) {
  const cors = { ...corsHeaders(request), 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
  if (!env.DB) return json({ error: 'Database binding is not configured' }, 503, cors);
  const session = await readCustomerSession(request, env);
  if (!session.configured) return json({ error: NOT_CONFIGURED_ERROR }, 503, cors);
  // 无会话 / 签名不对 / 账号被禁用 / 会话已被撤销 -> 未登录
  if (!session.customer) return json({ user: null }, 200, cors);
  const ctx = await clientContextOrNull(request, env);
  const member = ctx ? {
    role: ctx.role,
    roleLabel: ROLE_LABELS[ctx.role],
    capabilities: [...ctx.caps].sort(),
    client: { code: ctx.membership.clientCode, name: ctx.membership.clientName },
    shared: ctx.shared,
  } : null;
  return json({ user: publicUser(session.customer), member }, 200, cors);
}
