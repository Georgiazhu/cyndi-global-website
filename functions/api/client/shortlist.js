// GET /api/client/shortlist[?projectNo=PRJ-YY-NNN][&status=draft|confirmed]
// Step 3 list for the client's own company: per project the ONE selection sheet (draft or confirmed, revision N, lines with colour,
// size, quantity, note and `notOffered` on draft lines), the project's Showcase state, and for a project that only has the old
// shortlist the read-only `legacyShortlist`. Capability shortlist.view (client_admin, client_designer, client_viewer: read only).
// The company comes from the membership row, never from the request; another company's project number is a 404. Price keys only
// with price.view; stock is never part of this list (the selection quantity is a purchase quantity, D18). Never cached.
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { hasPrice } from '../../_lib/client-scope.js';
import { selectionErrorResponse } from '../../_lib/selection-http.js';
import { listShortlist } from '../../_lib/selection.js';
import { withDbTiming } from '../../_lib/db-timing.js';

export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'shortlist.view');
  } catch (e) {
    return authErrorResponse(e);
  }
  const query = new URL(request.url).searchParams;
  try {
    const out = await listShortlist(env.DB, {
      clientId: ctx.clientId, projectNo: query.get('projectNo') || undefined, status: query.get('status') || undefined,
      canViewPrice: hasPrice(ctx.caps), canViewStock: false,
    });
    const projects = out.groups.map((g) => ({ ...g.project, showcase: g.showcase, sheet: g.sheet, awaitingShowcase: g.awaitingShowcase === true, ...(g.legacyShortlist ? { legacyShortlist: g.legacyShortlist } : {}) }));
    return json({ projects, truncated: out.truncated }, 200, CLIENT_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e);
  }
  });
}
