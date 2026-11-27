// /api/admin/client-users — Cyndi admin management of the client tier (user-permission-design.md §4.5, §5.4, §6.2).
//   GET  [?clientId=N]            -> { clients, members (with e-mail, effective state, capability list), invites, shared, capabilityCatalog, roles }
//   GET  ?history=1[&clientId=N]  -> { events } the recent user-management audit rows (Cyndi user names included)
//   POST { action: invite | resendInvite | revokeInvite | setRole | setStatus | resetAccess | extendShared | closeShared, ... }
// Admin cookie only (logistics_admin, requireCyndiAdmin). A customer session is nothing here: 401. Same origin, JSON only,
// small body, never cached. Cyndi admin is bound by the same last-administrator rule as a client_admin.
import { json } from '../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../_lib/client-auth.js';
import {
  UserError, adminCaller, adminOverview, closeShared, extendShared, inviteUser, listUserHistory, resendInvite, resetAccess, revokeInvite,
  setRole, setStatus, userErrorBody,
} from '../../_lib/client-users.js';
import { readCappedJson, sameOriginOk } from '../../_lib/public-guard.js';

const NO_STORE = { 'Cache-Control': 'no-store', Vary: 'Cookie' };
const MAX_BODY_BYTES = 4 * 1024;
const confirmed = (fn) => (env, caller, input) => {
  if (input.confirm !== true) throw new UserError(400, 'CONFIRM_REQUIRED', 'confirm: true is required');
  return fn(env, caller, input);
};
const ACTIONS = {
  invite: inviteUser, resendInvite, revokeInvite, setRole, setStatus, resetAccess, extendShared, closeShared: confirmed(closeShared),
};
const fail = (e) => {
  const { status, body, headers } = userErrorBody(e);
  return json(body, status, { ...NO_STORE, ...headers });
};

export async function onRequestGet({ request, env }) {
  try {
    await requireCyndiAdmin(request, env);
  } catch (e) {
    return authErrorResponse(e, NO_STORE);
  }
  try {
    const params = new URL(request.url).searchParams;
    let clientId = null;
    if (params.get('clientId') !== null) {
      clientId = Number(params.get('clientId'));
      if (!Number.isInteger(clientId) || clientId < 1) return json({ error: 'Invalid clientId', code: 'INVALID_ID' }, 400, NO_STORE);
    }
    if (params.get('history') === '1') return json({ events: await listUserHistory(env.DB, clientId, { forAdmin: true }) }, 200, NO_STORE);
    return json(await adminOverview(env.DB, clientId), 200, NO_STORE);
  } catch (e) {
    return fail(e);
  }
}

export async function onRequestPost({ request, env }) {
  let admin;
  try {
    admin = await requireCyndiAdmin(request, env);
  } catch (e) {
    return authErrorResponse(e, NO_STORE);
  }
  if (!sameOriginOk(request)) return json({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403, NO_STORE);
  const parsed = await readCappedJson(request, MAX_BODY_BYTES);
  if (parsed.error) return json({ error: parsed.error }, parsed.status, NO_STORE);
  const { body } = parsed;
  const handler = typeof body.action === 'string' && Object.hasOwn(ACTIONS, body.action) ? ACTIONS[body.action] : null;
  if (!handler) return json({ error: 'Unknown action', code: 'UNKNOWN_ACTION' }, 400, NO_STORE);
  try {
    const out = await handler(env, adminCaller(admin, request, env), body);
    console.log(`admin client-users: ${admin.username} ${body.action}`);
    return json({ ok: true, ...out }, 200, NO_STORE);
  } catch (e) {
    return fail(e);
  }
}
