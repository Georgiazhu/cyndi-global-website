// POST /api/portal/mockup-upload — client uploads their own design for a project.
// Uses the same customer session as the dashboard. Only PNG/JPEG/WebP (checked by file
// signature, never SVG) are accepted, and only into R2: no R2 binding means the upload is refused.
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { sniffImageType } from '../../_lib/upload-sniff.js';
// P2: capability asset.upload, and the project must belong to the member's client (client_id); another
// company's project number is a 404. The membership row, not a request field, decides the client.
async function session(request, env) {
  try {
    const ctx = await requireClientCapability(request, env, 'asset.upload');
    return { customer: ctx.customer, clientId: ctx.clientId, cors: CLIENT_NO_STORE };
  } catch (e) {
    return { error: authErrorResponse(e, CLIENT_NO_STORE) };
  }
}

const MAX_BYTES = 10 * 1024 * 1024;
export async function onRequestPost({ request, env }) {
  const s = await session(request, env);
  if (s.error) return s.error;
  if (!env.MEDIA) return json({ error: 'Image storage is not available' }, 503, s.cors);
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BYTES + 1024 * 1024) return json({ error: 'Image must be smaller than 10MB' }, 413, s.cors);
  let form;
  try { form = await request.formData(); } catch { return json({ error: 'Invalid upload' }, 400, s.cors); }
  const projectNo = String(form.get('projectNo') || '').trim().toUpperCase();
  const file = form.get('file');
  if (!projectNo || !(file instanceof File)) {
    return json({ error: 'projectNo and one image file are required' }, 400, s.cors);
  }
  if (file.size > MAX_BYTES) return json({ error: 'Image must be smaller than 10MB' }, 400, s.cors);
  // The declared file.type and the file name are ignored: the leading bytes decide.
  const sniffed = sniffImageType(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  if (!sniffed) return json({ error: 'Only PNG, JPEG or WebP images are allowed' }, 400, s.cors);
  const owned = await env.DB.prepare(
    'SELECT project_no FROM client_projects WHERE project_no = ?1 AND client_id = ?2'
  ).bind(projectNo, s.clientId).first();
  if (!owned) return json({ error: 'Project not found' }, 404, s.cors);
  const safe = projectNo.replace(/[^A-Z0-9_-]/g, '');
  const key = `warehouse/${safe}/${crypto.randomUUID()}.${sniffed.ext}`;
  await env.MEDIA.put(key, file.stream(), { httpMetadata: { contentType: sniffed.type } });
  return json({ ok: true, storage: 'r2', url: `/api/media?key=${encodeURIComponent(key)}` }, 200, s.cors);
}
