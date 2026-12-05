// /api/client/projects/:projectNo/assets — the client's brand files (logo, colours, ...) for one of its projects.
//   GET   -> { assets: [{ id, projectNo, name, contentType, size, at, by }] }   read a file with GET /api/client/mockup-files/:id?kind=asset
//   POST  multipart/form-data: file (exactly one), fileName? (display name; defaults to the file's name)  -> { ok, asset }
// Capability asset.upload (client_admin, client_designer). Same rules as the design files: PNG / JPEG / WebP recognised by their leading
// bytes (never by the declared type or the name), <= 10 MB, R2 only (no bucket = 503, nothing goes into D1), random private keys. A project
// of another company is 404. POST: same origin, rate limited per member.
import { json } from '../../../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../../../_lib/client-auth.js';
import { MOCKUP_RATE, mockupErrorResponse, mockupThrottle, readUpload } from '../../../../_lib/mockup-http.js';
import { listAssets, uploadAsset } from '../../../../_lib/mockups.js';
import { sameOriginOk } from '../../../../_lib/public-guard.js';
import { withDbTiming } from '../../../../_lib/db-timing.js';

const actorOf = (ctx) => ({ kind: 'client_user', id: ctx.customer.id });

export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, params }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'asset.upload');
  } catch (e) {
    return authErrorResponse(e);
  }
  try {
    return json(await listAssets(env.DB, { actor: actorOf(ctx), clientId: ctx.clientId, caps: ctx.caps, projectNo: params?.projectNo }), 200, CLIENT_NO_STORE);
  } catch (e) {
    return mockupErrorResponse(e);
  }
  });
}

export async function onRequestPost(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env, params }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'asset.upload');
  } catch (e) {
    return authErrorResponse(e);
  }
  if (!sameOriginOk(request)) return json({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403, CLIENT_NO_STORE);
  const limited = await mockupThrottle(env, request, 'mockup-client-upload', MOCKUP_RATE.clientUpload, ctx.customer.id);
  if (limited) return limited;
  const upload = await readUpload(request);
  if (upload.error) return upload.error;
  try {
    const out = await uploadAsset(env.DB, {
      actor: actorOf(ctx), clientId: ctx.clientId, caps: ctx.caps, bucket: env.MEDIA, projectNo: params?.projectNo,
      bytes: upload.bytes, fileName: upload.fileName,
    });
    return json({ ok: true, ...out }, 201, CLIENT_NO_STORE);
  } catch (e) {
    return mockupErrorResponse(e);
  }
  });
}
