// GET /api/client/projects/:projectNo/showcase
// Step 2, the client's view: the PUBLISHED Showcase list of the project (Cyndi's recommended products) with the colours and sizes
// the "Add to shortlist" dialog needs. Capability catalog.view, and the project data needs shortlist.view as well (a buyer or the
// shared storefront account has no business with a project). 404 NOT_FOUND for a project of another company or an unknown number,
// 404 NO_PUBLISHED_SHOWCASE while the list is a draft, was unpublished or does not exist (the client never sees a draft list).
// Items: { productId, sku, name, image, note, sort, colors, sizes, priceTiers? }; priceTiers only with price.view, stock never.
// `sheet` = { status, revision } of the project's selection (no lines, no hash) so the Showcase page can say "confirmed, reopen first".
// The server still checks every add (selection PUT); this answer is a hint for the page. Never cached.
import { json } from '../../../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../../_lib/client-auth.js';
import { hasPrice } from '../../../../_lib/client-scope.js';
import { notFoundResponse, projectNoFrom, selectionErrorResponse } from '../../../../_lib/selection-http.js';
import { getPublishedShowcase, getProjectSelection } from '../../../../_lib/selection.js';
import { withDbTiming } from '../../../../_lib/db-timing.js';

export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, params }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'catalog.view');
  } catch (e) {
    return authErrorResponse(e);
  }
  if (!ctx.caps.has('shortlist.view')) return json({ error: 'You do not have permission to do this', code: 'NO_CAPABILITY' }, 403, CLIENT_NO_STORE);
  const projectNo = projectNoFrom(params);
  if (!projectNo) return notFoundResponse();
  try {
    const out = await getPublishedShowcase(env.DB, { clientId: ctx.clientId, projectNo, canViewPrice: hasPrice(ctx.caps) });
    if (!out.showcase) return json({ error: 'Cyndi has not published a Showcase for this project yet', code: 'NO_PUBLISHED_SHOWCASE' }, 404, CLIENT_NO_STORE);
    const group = await getProjectSelection(env.DB, { clientId: ctx.clientId, projectNo, canViewPrice: false, canViewStock: false });
    const sheet = group.sheet ? { status: group.sheet.status, revision: group.sheet.revision } : null;
    return json({
      project: { projectNo: group.project.projectNo, title: group.project.title, phase: group.project.phase },
      // updatedBy (a Cyndi login) stays on the server.
      showcase: { status: out.showcase.status, publishedAt: out.showcase.publishedAt, updatedAt: out.showcase.updatedAt },
      items: out.items, sheet,
    }, 200, CLIENT_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e);
  }
  });
}
