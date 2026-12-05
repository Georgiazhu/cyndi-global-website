// /api/client/users — a client_admin manages the people of their own company (user-permission-design.md §5.3, §5.4).
//   GET   -> { client, members[], invites[] }       members: names and roles, no e-mail; invites: masked address
//   POST  { action: invite | resendInvite | revokeInvite | setRole | setStatus | resetAccess, ... }
// Capability users.manage (client_admin only). The company is the caller's own (from the membership row, never from the
// request); a user or invitation of another company is a 404. Same origin, JSON only, small body, never cached.
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import {
  clientCaller, inviteUser, listClientUsers, resendInvite, resetAccess, revokeInvite, setRole, setStatus, userErrorBody,
} from '../../_lib/client-users.js';
import { readCappedJson, sameOriginOk } from '../../_lib/public-guard.js';
import { withDbTiming } from '../../_lib/db-timing.js';

const MAX_BODY_BYTES = 4 * 1024;
const ACTIONS = { invite: inviteUser, resendInvite, revokeInvite, setRole, setStatus, resetAccess };
const fail = (e) => {
  const { status, body, headers } = userErrorBody(e);
  return json(body, status, { ...CLIENT_NO_STORE, ...headers });
};

export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'users.manage');
  } catch (e) {
    return authErrorResponse(e);
  }
  try {
    return json(await listClientUsers(env.DB, ctx.clientId, { full: false }), 200, CLIENT_NO_STORE);
  } catch (e) {
    return fail(e);
  }
  });
}

export async function onRequestPost(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'users.manage');
  } catch (e) {
    return authErrorResponse(e);
  }
  if (!sameOriginOk(request)) return json({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403, CLIENT_NO_STORE);
  const parsed = await readCappedJson(request, MAX_BODY_BYTES);
  if (parsed.error) return json({ error: parsed.error }, parsed.status, CLIENT_NO_STORE);
  const { body } = parsed;
  const handler = typeof body.action === 'string' && Object.hasOwn(ACTIONS, body.action) ? ACTIONS[body.action] : null;
  if (!handler) return json({ error: 'Unknown action', code: 'UNKNOWN_ACTION' }, 400, CLIENT_NO_STORE);
  try {
    const out = await handler(env, clientCaller(ctx, request, env), body);
    return json({ ok: true, ...out }, 200, CLIENT_NO_STORE);
  } catch (e) {
    return fail(e);
  }
  });
}
