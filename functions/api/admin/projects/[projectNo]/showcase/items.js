// PUT  /api/admin/projects/:projectNo/showcase/items  { items: [ {sku | productId, note?} ] }   replace the whole list (order = position)
// POST /api/admin/projects/:projectNo/showcase/items  { sku | productId, note? }                  add one product (already there = added:false)
// Step 2 (D26): edits are live at once, also while the Showcase is published. Products come ONLY from the project's own company
// catalogue: a sku or id of another company is 400 UNKNOWN_PRODUCT (the same as an unknown one), and so is a hidden product that is not
// already on the list (a hidden product is never offered; Cyndi can still remove one). At most 200 products.
// Admin cookie only, same origin, JSON only, rate limited per Cyndi user. Never confirms or edits anything for the client.
import { json } from '../../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../../_lib/client-auth.js';
import { sameOriginOk } from '../../../../../_lib/public-guard.js';
import { resolveItems } from '../../../../../_lib/selection-admin.js';
import {
  ADMIN_NO_STORE, BODY_BYTES, SEL_RATE, crossOriginResponse, notFoundResponse, projectNoFrom, readJsonBody, selectionErrorResponse, selectionThrottle,
} from '../../../../../_lib/selection-http.js';
import { addShowcaseItem, setShowcaseItems } from '../../../../../_lib/selection.js';

async function enter(request, env, params, maxBytes) {
  let admin;
  try {
    admin = await requireCyndiAdmin(request, env);
  } catch (e) {
    return { response: authErrorResponse(e, ADMIN_NO_STORE) };
  }
  const projectNo = projectNoFrom(params);
  if (!projectNo) return { response: notFoundResponse(ADMIN_NO_STORE) };
  if (!sameOriginOk(request)) return { response: crossOriginResponse(ADMIN_NO_STORE) };
  const limited = await selectionThrottle(env, request, 'selection-admin-write', SEL_RATE.adminWrite, admin.username, ADMIN_NO_STORE);
  if (limited) return { response: limited };
  const parsed = await readJsonBody(request, maxBytes, ADMIN_NO_STORE);
  if (parsed.response) return parsed;
  return { admin, projectNo, body: parsed.body };
}

export async function onRequestPut({ request, env, params }) {
  const g = await enter(request, env, params, BODY_BYTES.items);
  if (g.response) return g.response;
  const { admin, projectNo, body } = g;
  if (Object.keys(body).some((k) => k !== 'items')) return json({ error: 'Unknown field', code: 'INVALID_INPUT', field: 'body' }, 400, ADMIN_NO_STORE);
  try {
    const items = await resolveItems(env.DB, { projectNo, items: body.items });
    const out = await setShowcaseItems(env.DB, { projectNo, actor: { kind: 'cyndi_admin', id: admin.username }, items });
    return json({ ok: true, showcase: out.showcase, items: out.items }, 200, ADMIN_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e, ADMIN_NO_STORE);
  }
}

export async function onRequestPost({ request, env, params }) {
  const g = await enter(request, env, params, BODY_BYTES.small);
  if (g.response) return g.response;
  const { admin, projectNo, body } = g;
  try {
    const [item] = await resolveItems(env.DB, { projectNo, items: [body] });
    const out = await addShowcaseItem(env.DB, { projectNo, actor: { kind: 'cyndi_admin', id: admin.username }, productId: item.productId, note: item.note });
    return json({ ok: true, added: out.added, showcase: out.showcase, items: out.items }, 200, ADMIN_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e, ADMIN_NO_STORE);
  }
}
