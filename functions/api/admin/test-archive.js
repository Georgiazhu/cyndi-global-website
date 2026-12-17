// Scoped, reversible test-data retirement. No cross-company bulk reset.
import { json } from '../../_lib/auth.js';
import { requireCyndiAdmin, authErrorResponse, CLIENT_NO_STORE } from '../../_lib/client-auth.js';
import { sameOriginOk, readCappedJson } from '../../_lib/public-guard.js';
import { listTestArchives, changeTestArchive, ArchiveError } from '../../_lib/test-archive.js';

const reply = (data, status = 200) => json(data, status, CLIENT_NO_STORE);
function failure(e) {
  if (e instanceof ArchiveError) return reply({ error: e.message }, e.status);
  // Do not expose statements, personal fields, or untrusted exception messages.
  const text = String(e?.message || '') + ' ' + String(e?.cause?.message || '');
  const missing = /no such (table|column): ([\w.]+)/i.exec(text);
  if (missing) return reply({ error: 'Archive requires database ' + missing[1] + ' ' + missing[2] }, 503);
  if (/constraint failed/i.test(text)) return reply({ error: 'A protected record or duplicate key blocked the operation. Refresh the review.' }, 409);
  return reply({ error: 'Could not verify the archive operation. Check archive history before retrying.' }, 500);
}
export async function onRequestGet({ request, env }) {
  try { await requireCyndiAdmin(request, env); } catch (e) { return authErrorResponse(e); }
  try { return reply(await listTestArchives(env.DB, new URL(request.url).searchParams.get('project'))); }
  catch (e) { return failure(e); }
}
export async function onRequestPost({ request, env }) {
  let staff;
  try { staff = await requireCyndiAdmin(request, env); } catch (e) { return authErrorResponse(e); }
  if (!request.headers.get('Origin') || !sameOriginOk(request)) return reply({ error: 'Use the admin site.' }, 403);
  try {
    const input = await readCappedJson(request, 65536);
    if (input.error) return reply({ error: input.error }, input.status);
    return reply(await changeTestArchive(env.DB, input.body, staff.username));
  } catch (e) { return failure(e); }
}
