import { json } from '../../_lib/auth.js';
import { authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { ensureTenancyColumns } from '../../_lib/tenancy-schema.js';
// GET /api/showcase/media?id=xxx — read a product image stored in D1 (fallback when R2 is off)
// Capability catalog.view, and only an image of the caller's own client: it sits in a category of that
// client or one of that client's products points at it. Anything else is a plain 404 (no existence leak).
const PRIVATE = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
export async function onRequestGet({ request, env }) {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'catalog.view');
  } catch (e) {
    return authErrorResponse(e, PRIVATE);
  }
  const id = new URL(request.url).searchParams.get('id');
  if (!id) return json({ error: 'id is required' }, 400, PRIVATE);
  if (!ID_RE.test(id)) return new Response('Not found', { status: 404, headers: PRIVATE });
  try {
    await ensureTenancyColumns(env.DB);
    // The id is validated above (letters, digits, dash), so it is safe inside the LIKE pattern.
    const like = `%/api/showcase/media?id=${id}%`;
    const row = await env.DB.prepare(
      `SELECT m.content_type, m.image_data FROM showcase_media m
       WHERE m.id = ?1 AND (
         EXISTS (SELECT 1 FROM showcase_categories cat WHERE cat.id = m.category_id AND cat.client_id = ?2)
         OR EXISTS (SELECT 1 FROM showcase_products p WHERE p.client_id = ?2
           AND (p.image LIKE ?3 OR p.gallery_json LIKE ?3 OR p.colors_json LIKE ?3 OR p.size_chart LIKE ?3)))`
    ).bind(id, ctx.clientId, like).first();
    if (!row?.image_data) return new Response('Not found', { status: 404, headers: PRIVATE });
    const binary = atob(row.image_data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Response(bytes, {
      headers: {
        'Content-Type': row.content_type || 'image/jpeg',
        // Access-controlled content: never store it in shared caches.
        'Cache-Control': 'private, max-age=86400',
        Vary: 'Cookie',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (e) {
    console.error('showcase media:', String(e?.message || e).slice(0, 160));
    return new Response('Not found', { status: 404, headers: PRIVATE });
  }
}
