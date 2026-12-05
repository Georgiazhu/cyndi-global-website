// POST /api/client/projects/:projectNo/selection/reopen  { revision? }
// Step 3: the SAME sheet goes back from confirmed to draft (revision + 1, lines stay, the confirmation record is cleared). Capability
// selection.edit (client_admin only). Mockups are not touched (D35); draft/sent quotes become superseded and the project goes back to
// SHOWCASE. 409 ORDER_EXISTS when an order or a confirmed quote exists (D6), 409 NOT_CONFIRMED when the sheet is a draft, 409
// STALE_VERSION when `revision` is given and is not the current one. Same origin, JSON only, rate limited per member.
import { json } from '../../../../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../../../_lib/client-auth.js';
import { hasPrice } from '../../../../../_lib/client-scope.js';
import { sameOriginOk } from '../../../../../_lib/public-guard.js';
import {
  BODY_BYTES, SEL_RATE, crossOriginResponse, notFoundResponse, projectNoFrom, readJsonBody, selectionErrorResponse, selectionThrottle,
} from '../../../../../_lib/selection-http.js';
import { SelectionError, getProjectSelection, reopenSheet } from '../../../../../_lib/selection.js';
import { withDbTiming } from '../../../../../_lib/db-timing.js';

export async function onRequestPost(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, params }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'selection.edit');
  } catch (e) {
    return authErrorResponse(e);
  }
  if (!sameOriginOk(request)) return crossOriginResponse();
  const projectNo = projectNoFrom(params);
  if (!projectNo) return notFoundResponse();
  const limited = await selectionThrottle(env, request, 'selection-client-write', SEL_RATE.clientWrite, ctx.customer.id);
  if (limited) return limited;
  const parsed = await readJsonBody(request, BODY_BYTES.small);
  if (parsed.response) return parsed.response;
  const { revision, ...rest } = parsed.body;
  const invalid = (field) => json({ error: `Invalid ${field}`, code: 'INVALID_INPUT', field }, 400, CLIENT_NO_STORE);
  if (Object.keys(rest).length) return invalid(Object.keys(rest)[0].slice(0, 40));
  if (revision !== undefined && (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1 || revision > 2147483647)) return invalid('revision');
  let reopened;
  try {
    reopened = await reopenSheet(env.DB, {
      clientId: ctx.clientId, projectNo, actor: { kind: 'client_user', id: ctx.customer.id }, expectedRevision: revision,
    });
  } catch (e) {
    return selectionErrorResponse(e);
  }
  try {
    const group = await getProjectSelection(env.DB, { clientId: ctx.clientId, projectNo, canViewPrice: hasPrice(ctx.caps), canViewStock: false });
    return json({ ok: true, project: group.project, showcase: group.showcase, sheet: group.sheet }, 200, CLIENT_NO_STORE);
  } catch (e) {
    console.error('selection reopen read-back:', e instanceof SelectionError ? e.code : String(e?.message || e).slice(0, 120));
    return json({ ok: true, sheet: reopened }, 200, CLIENT_NO_STORE);
  }
  });
}
