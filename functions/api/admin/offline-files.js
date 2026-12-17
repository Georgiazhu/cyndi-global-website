// Stage one file, check a staged digest, or read a committed file as staff.
import { json } from '../../_lib/auth.js';
import { authErrorResponse, CLIENT_NO_STORE, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { findStagedFile, readOfflineFile, stageFile } from '../../_lib/offline-files.js';
import { sameOriginOk } from '../../_lib/public-guard.js';

export async function onRequestGet({ request, env }) {
  try { await requireCyndiAdmin(request, env); } catch (e) { return authErrorResponse(e); }
  try {
    const params = new URL(request.url).searchParams;
    if (params.has('id')) return await readOfflineFile(env, params.get('id'), { admin: true });
    return await findStagedFile(env.DB, params);
  } catch {
    return json({ error: 'Could not retrieve this file' }, 500, CLIENT_NO_STORE);
  }
}

export async function onRequestPost({ request, env }) {
  let staff;
  try { staff = await requireCyndiAdmin(request, env); } catch (e) { return authErrorResponse(e); }
  if (!sameOriginOk(request) || !request.headers.has('Origin')) {
    return json({ error: 'Upload from the admin site' }, 403, CLIENT_NO_STORE);
  }
  try {
    return await stageFile(request, env, staff.username);
  } catch {
    return json({ error: 'Could not store this file' }, 500, CLIENT_NO_STORE);
  }
}
