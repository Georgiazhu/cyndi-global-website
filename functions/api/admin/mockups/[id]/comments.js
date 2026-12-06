// POST /api/admin/mockups/:id/comments  { body }  — Cyndi writes a comment on a mockup (any live mockup, also a todo one).
// JSON (text only) or multipart/form-data (field body + up to 10 `images`, PNG / JPEG / WebP, 10 MB each). Admin cookie only,
// same origin, rate limited. The comment text never goes into the audit row. No e-mail is sent.
import { json } from '../../../../_lib/auth.js';
import { authErrorResponse, requireCyndiAdmin } from '../../../../_lib/client-auth.js';
import { ADMIN_NO_STORE, MOCKUP_RATE, mockupErrorResponse, mockupThrottle, notFoundResponse, parseId, readCommentInput } from '../../../../_lib/mockup-http.js';
import { addComment } from '../../../../_lib/mockups.js';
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
    const read = await readCommentInput(request, ADMIN_NO_STORE);
    if (read.error) return read.error;
    try {
      const out = await addComment(env.DB, {
        actor: { kind: 'cyndi_admin', id: admin.username }, mockupId, body: read.input.body, images: read.images, bucket: env.MEDIA,
      });
      return json({ ok: true, ...out }, 200, ADMIN_NO_STORE);
    } catch (e) {
      return mockupErrorResponse(e, ADMIN_NO_STORE);
    }
  });
}
