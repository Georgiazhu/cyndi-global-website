// GET /api/client/me — who am I inside my company, and what may I do.
//
// Any active member can call it. The Portal shows tabs from `capabilities` only (it never looks at the
// role name); the server forbids the same data to everyone else. No CORS, never cached.
//   200 { user, role, roleLabel, capabilities[], client:{code,name}, shared, expiresAt, mustChangePassword }
//   401 UNAUTHENTICATED | 403 NO_MEMBERSHIP | 403 MEMBER_DISABLED   (body: { error, code })
import { json } from '../../_lib/auth.js';
import { ANY_MEMBER, ROLE_LABELS } from '../../_lib/capabilities.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { passwordFormat } from '../../_lib/customer-auth.js';
import { withDbTiming } from '../../_lib/db-timing.js';
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, ANY_MEMBER);
  } catch (e) {
    return authErrorResponse(e);
  }
  const c = ctx.customer;
  return json({
    user: {
      displayName: c.display_name || c.username || String(c.email || '').split('@')[0],
      email: c.email,
    },
    role: ctx.role,
    roleLabel: ROLE_LABELS[ctx.role],
    capabilities: [...ctx.caps].sort(),
    client: { code: ctx.membership.clientCode, name: ctx.membership.clientName },
    shared: ctx.shared,
    expiresAt: ctx.shared ? ctx.membership.expiresAt : null,
    mustChangePassword: Number(c.must_change_password) === 1 || passwordFormat(c.password_hash) === 'none',
  }, 200, CLIENT_NO_STORE);
  });
}
