// POST /api/client/projects/:projectNo/selection/confirm  { revision, contentHash }   (Gate 1)
// Capability selection.confirm (client_admin only; Cyndi cannot sign for a client: there is no admin route for this and the
// customer cookie is required). The body names the draft `revision` and `contentHash` the person looked at: a sheet that changed
// since is 409 STALE_VERSION (+ currentRevision), two confirms at once: one wins and the other gets 409 NOT_DRAFT, a draft that
// still holds a product Cyndi removed from the Showcase is 409 LINE_NOT_OFFERED (+ lineNos, productIds), an empty sheet 409
// EMPTY_SHEET. Confirming is allowed while the Showcase is unpublished (D27). In the same atomic write the mockup to-dos are made
// (D33) and Gate 2 is recomputed. No e-mail (D31). Same origin, JSON only, rate limited per member.
import { json } from '../../../../../_lib/auth.js';
import { requestIpHash } from '../../../../../_lib/client-audit.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../../../_lib/client-auth.js';
import { hasPrice } from '../../../../../_lib/client-scope.js';
import { sameOriginOk } from '../../../../../_lib/public-guard.js';
import {
  BODY_BYTES, SEL_RATE, crossOriginResponse, notFoundResponse, projectNoFrom, readJsonBody, selectionErrorResponse, selectionThrottle,
} from '../../../../../_lib/selection-http.js';
import { SelectionError, confirmSheet, getProjectSelection } from '../../../../../_lib/selection.js';
import { withDbTiming } from '../../../../../_lib/db-timing.js';

const HASH_RE = /^[a-f0-9]{64}$/;

export async function onRequestPost(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, params }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'selection.confirm');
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
  const { revision, contentHash, ...rest } = parsed.body;
  const invalid = (field) => json({ error: `Invalid ${field}`, code: 'INVALID_INPUT', field }, 400, CLIENT_NO_STORE);
  if (Object.keys(rest).length) return invalid(Object.keys(rest)[0].slice(0, 40));
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1 || revision > 2147483647) return invalid('revision');
  if (typeof contentHash !== 'string' || !HASH_RE.test(contentHash)) return invalid('contentHash');
  let confirmed;
  try {
    confirmed = await confirmSheet(env.DB, {
      clientId: ctx.clientId, projectNo, actor: { kind: 'client_user', id: ctx.customer.id },
      expectedRevision: revision, expectedHash: contentHash, ipHash: await requestIpHash(env, request),
    });
  } catch (e) {
    return selectionErrorResponse(e);
  }
  try {
    const group = await getProjectSelection(env.DB, { clientId: ctx.clientId, projectNo, canViewPrice: hasPrice(ctx.caps), canViewStock: false });
    return json({ ok: true, project: group.project, showcase: group.showcase, sheet: group.sheet, mockups: confirmed.mockups }, 200, CLIENT_NO_STORE);
  } catch (e) {
    // The confirmation is committed; only the read-back failed. The page reloads the list.
    console.error('selection confirm read-back:', e instanceof SelectionError ? e.code : String(e?.message || e).slice(0, 120));
    return json({ ok: true, project: confirmed.project, sheet: confirmed.sheet, mockups: confirmed.mockups }, 200, CLIENT_NO_STORE);
  }
  });
}
