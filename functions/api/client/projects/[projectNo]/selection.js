// PUT /api/client/projects/:projectNo/selection  { revision?, lines: [ {op:'add'|'update'|'remove', ...} ] }
// Step 3: edit the project's ONE draft selection sheet. Capability selection.edit (client_admin only).
//   add     {productId, note?}   the product must be on the project's PUBLISHED Showcase (409 NOT_IN_SHOWCASE /
//                                NO_PUBLISHED_SHOWCASE); the first add creates the draft sheet; no-op when the product is already on
//                                the sheet. Colour, size and quantity are chosen at order time; an older app may still send
//                                qty / colorId / size / useDefaults and they are ignored.
//   update  {lineNo, note}
//   remove  {lineNo}
// `baseHash` (optional) = the content hash of the draft the page loaded: when the draft has other content now (someone else saved
// first) nothing is written and the answer is 409 STALE_VERSION with `currentLines` (lineNo, productId, note).
// `revision` = the revision of the draft the page showed (409 STALE_VERSION + currentRevision when it moved). The operations run in
// order, each is its own atomic write; the first failure stops the run and the answer says how many were applied (`applied`,
// `failedIndex`). A confirmed sheet is never edited (409 NOT_DRAFT: reopen it first). The answer carries the project group
// (sheet with lines, `notOffered` marks, `notOfferedCount`). The company comes from the membership row. Same origin, JSON only.
import { json } from '../../../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../../_lib/client-auth.js';
import { hasPrice } from '../../../../_lib/client-scope.js';
import { sameOriginOk } from '../../../../_lib/public-guard.js';
import {
  BODY_BYTES, SEL_RATE, crossOriginResponse, notFoundResponse, parseLineOps, projectNoFrom, readJsonBody, selectionErrorResponse, selectionThrottle,
} from '../../../../_lib/selection-http.js';
import {
  SelectionError, addLine, assertDraftBase, ensureDraftSheet, getProjectSelection, removeLine, updateLine,
} from '../../../../_lib/selection.js';
import { withDbTiming } from '../../../../_lib/db-timing.js';

export async function onRequestPut(reqCtx) {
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
  const parsed = await readJsonBody(request, BODY_BYTES.ops);
  if (parsed.response) return parsed.response;
  let plan;
  try {
    plan = parseLineOps(parsed.body);
  } catch (e) {
    return selectionErrorResponse(e);
  }
  const base = { clientId: ctx.clientId, projectNo, actor: { kind: 'client_user', id: ctx.customer.id }, expectedRevision: plan.expectedRevision };
  let applied = 0;
  try {
    if (plan.expectedHash !== undefined) await assertDraftBase(env.DB, { clientId: base.clientId, projectNo, expectedHash: plan.expectedHash });
    if (plan.ops.some((o) => o.op === 'add')) {
      try {
        await ensureDraftSheet(env.DB, { clientId: base.clientId, projectNo, actor: base.actor });
      } catch (e) {
        // A confirmed sheet: the stable answer for "not editable now" is NOT_DRAFT (reopen first), the same as for update and remove.
        if (e instanceof SelectionError && e.code === 'ALREADY_CONFIRMED') throw new SelectionError('NOT_DRAFT', 'The selection is confirmed; reopen it to change it', { details: { latestStatus: 'confirmed' } });
        throw e;
      }
    }
    for (const op of plan.ops) {
      if (op.op === 'add') {
        const { op: _op, ...rest } = op;
        await addLine(env.DB, { ...base, ...rest });
      } else if (op.op === 'update') {
        const { op: _op, ...rest } = op;
        await updateLine(env.DB, { ...base, ...rest });
      } else {
        await removeLine(env.DB, { ...base, lineNo: op.lineNo });
      }
      applied += 1;
    }
  } catch (e) {
    const extra = applied > 0 ? { applied, failedIndex: applied } : {};
    if (e instanceof SelectionError && Array.isArray(e.currentLines)) extra.currentLines = e.currentLines;
    return selectionErrorResponse(e, CLIENT_NO_STORE, extra);
  }
  try {
    const group = await getProjectSelection(env.DB, { clientId: ctx.clientId, projectNo, canViewPrice: hasPrice(ctx.caps), canViewStock: false });
    return json({ ok: true, applied, project: group.project, showcase: group.showcase, sheet: group.sheet }, 200, CLIENT_NO_STORE);
  } catch (e) {
    // The writes are done; only the read-back failed. The page reloads the list.
    console.error('selection PUT read-back:', e instanceof SelectionError ? e.code : String(e?.message || e).slice(0, 120));
    return json({ ok: true, applied }, 200, CLIENT_NO_STORE);
  }
  });
}
