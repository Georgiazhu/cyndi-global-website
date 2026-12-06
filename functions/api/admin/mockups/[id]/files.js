// /api/admin/mockups/:id/files — Cyndi's design files of ONE mockup (a mockup in `todo` or `returned`; the round in preparation).
//   POST    multipart/form-data: file (exactly one), label? (<= 80), optionId? (the design option; omitted: the only option in
//           preparation, or a new option A when there is none; several options: 400 OPTION_REQUIRED)  -> { ok, file, option, mockup }
//   DELETE  ?fileId=N   remove a file of the round in preparation (a submitted round is read-only)
// PNG / JPEG / WebP recognised by their leading bytes, <= 10 MB, R2 only (503 without the MEDIA bucket, nothing in D1). Admin cookie
// only, same origin, rate limited. The client sees the files only after POST .../submit.
import { json } from '../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../_lib/client-auth.js';
import { ADMIN_NO_STORE, MOCKUP_RATE, mockupErrorResponse, mockupThrottle, notFoundResponse, parseId, readUpload } from '../../../../_lib/mockup-http.js';
import { deleteMockupFile, uploadMockupFile } from '../../../../_lib/mockups.js';
import { sameOriginOk } from '../../../../_lib/public-guard.js';
import { withDbTiming } from '../../../../_lib/db-timing.js';

export async function onRequestPost(ctx) {
  return withDbTiming(ctx, async ({ request, env, params }) => {
    let admin;
    try {
      admin = await requireCyndiAdmin(request, env);
    } catch (e) {
      return authErrorResponse(e, ADMIN_NO_STORE);
    }
    if (!sameOriginOk(request)) return json({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403, ADMIN_NO_STORE);
    const mockupId = parseId(params?.id);
    if (!mockupId) return notFoundResponse(ADMIN_NO_STORE);
    const limited = await mockupThrottle(env, request, 'mockup-admin-upload', MOCKUP_RATE.adminUpload, admin.username, ADMIN_NO_STORE);
    if (limited) return limited;
    const upload = await readUpload(request, ADMIN_NO_STORE);
    if (upload.error) return upload.error;
    try {
      const out = await uploadMockupFile(env.DB, {
        actor: { kind: 'cyndi_admin', id: admin.username }, bucket: env.MEDIA, mockupId, bytes: upload.bytes, label: upload.label,
        optionId: upload.optionId || undefined,
      });
      return json({ ok: true, ...out }, 201, ADMIN_NO_STORE);
    } catch (e) {
      return mockupErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}

export async function onRequestDelete(ctx) {
  return withDbTiming(ctx, async ({ request, env, params }) => {
    let admin;
    try {
      admin = await requireCyndiAdmin(request, env);
    } catch (e) {
      return authErrorResponse(e, ADMIN_NO_STORE);
    }
    if (!sameOriginOk(request)) return json({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403, ADMIN_NO_STORE);
    const mockupId = parseId(params?.id);
    const fileId = parseId(new URL(request.url).searchParams.get('fileId') || '');
    if (!mockupId || !fileId) return notFoundResponse(ADMIN_NO_STORE);
    const limited = await mockupThrottle(env, request, 'mockup-admin-write', MOCKUP_RATE.adminWrite, admin.username, ADMIN_NO_STORE);
    if (limited) return limited;
    try {
      const out = await deleteMockupFile(env.DB, { actor: { kind: 'cyndi_admin', id: admin.username }, bucket: env.MEDIA, mockupId, fileId });
      return json({ ok: true, ...out }, 200, ADMIN_NO_STORE);
    } catch (e) {
      return mockupErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
