// POST /api/client/projects  { title, brief?, categories?, qtyEstimate?, neededBy?, budgetNote?, deliveryCity? }
// Step 1: create a project (phase BRIEF). Capability project.create (client_admin only). The company comes from the membership row;
// a client id in the body is an unknown key and refused. Number PRJ-YY-NNN of the current year. 201 { ok, projectNo, phase, fields }.
// 400 INVALID_INPUT (+ field), 400 UNKNOWN_CATEGORY (a category that is not the company's). No e-mail (D31). Same origin, JSON only,
// <= 8 KB, rate limited per member. The older POST /api/portal/dashboard {action:'createProject'} keeps working until the pages use this.
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { sameOriginOk } from '../../_lib/public-guard.js';
import { BODY_BYTES, SEL_RATE, crossOriginResponse, readJsonBody, selectionErrorResponse, selectionThrottle } from '../../_lib/selection-http.js';
import { createProject } from '../../_lib/selection.js';
import { withDbTiming } from '../../_lib/db-timing.js';

const FIELD_KEYS = ['title', 'brief', 'categories', 'qtyEstimate', 'neededBy', 'budgetNote', 'deliveryCity'];

export async function onRequestPost(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'project.create');
  } catch (e) {
    return authErrorResponse(e);
  }
  if (!sameOriginOk(request)) return crossOriginResponse();
  const limited = await selectionThrottle(env, request, 'project-client-create', SEL_RATE.clientCreate, ctx.customer.id);
  if (limited) return limited;
  const parsed = await readJsonBody(request, BODY_BYTES.fields);
  if (parsed.response) return parsed.response;
  const unknown = Object.keys(parsed.body).find((k) => !FIELD_KEYS.includes(k));
  if (unknown) return json({ error: 'Unknown field', code: 'INVALID_INPUT', field: unknown.slice(0, 40) }, 400, CLIENT_NO_STORE);
  const name = String(ctx.customer.display_name || ctx.customer.username || '').trim().slice(0, 120) || 'Client';
  try {
    const out = await createProject(env.DB, {
      clientId: ctx.clientId, userId: String(ctx.customer.id), createdBy: name,
      fields: parsed.body, actor: { kind: 'client_user', id: ctx.customer.id },
    });
    return json({ ok: true, projectNo: out.projectNo, phase: out.phase, fields: out.fields }, 201, CLIENT_NO_STORE);
  } catch (e) {
    return selectionErrorResponse(e);
  }
  });
}
