// Private Showcase artwork. Only Cyndi staff may import. Customer reads use
// the existing catalog.view + media ownership checks on /api/showcase/media.
import { json } from '../../../_lib/auth.js';
import { requireCyndiAdmin, authErrorResponse, CLIENT_NO_STORE } from '../../../_lib/client-auth.js';

const reply = (value, status = 200) => json(value, status, CLIENT_NO_STORE);
const scope = `FROM showcase_products p
  JOIN showcase_categories c ON c.id = p.category_id AND c.client_id = p.client_id
  JOIN clients a ON a.id = p.client_id
  WHERE a.code = 'HRT' AND a.status = 'active' AND COALESCE(p.hidden, 0) = 0`;

export async function onRequestGet({ request, env }) {
  try {
    await requireCyndiAdmin(request, env);
    const media = new URL(request.url).searchParams.get('media');
    if (media !== null) {
      if (!/^cv-[a-f0-9-]{36}$/.test(media)) return reply({ error: 'Invalid media' }, 400);
      const row = await env.DB.prepare(
        `SELECT content_type, image_data FROM showcase_media WHERE id = ?1 AND EXISTS
         (SELECT 1 ${scope} AND (p.image = ?2 OR instr(p.gallery_json, ?2) > 0))`
      ).bind(media, '/api/showcase/media?id=' + media).first();
      if (!row || !/^image\/(webp|jpeg|png|gif|avif)$/.test(row.content_type)) return reply({ error: 'Not found' }, 404);
      const binary = atob(row.image_data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Response(bytes, {
        headers: { ...CLIENT_NO_STORE, 'Content-Type': row.content_type, 'X-Content-Type-Options': 'nosniff' }
      });
    }
    const { results } = await env.DB.prepare(
      `SELECT p.id, p.sku, p.name, p.image, p.updated_at, c.name AS category,
              p.colors_json, p.gallery_json, (SELECT m.image_data FROM showcase_media m
                 WHERE m.id = 'thumb:' || p.image AND m.content_type = 'image/webp') AS cover_preview ${scope} ORDER BY c.sort, c.name, p.sort, p.name`
    ).all();
    const products = results.map(({ colors_json, gallery_json, cover_preview, ...p }) => {
      let colors = [], gallery = [];
      try { colors = JSON.parse(colors_json || '[]').map(c => c.name).filter(Boolean); } catch {}
      try { gallery = JSON.parse(gallery_json || '[]').filter(v => typeof v === 'string'); } catch {}
      return { ...p, colors, gallery, coverPreview: cover_preview ? 'data:image/webp;base64,' + cover_preview : undefined };
    });
    return reply({ client: 'HRT', products });
  } catch (err) { return authErrorResponse(err); }
}

// Accept only flattened WebP artwork of the expected dimensions.
function validCover(s, { width = 1200, height = 900 } = {}) {
  if (typeof s !== 'string' || s.length > 700000 || s.length % 4 || /[^a-zA-Z0-9+/=]/.test(s)) return false;
  let bytes;
  try { bytes = atob(s); } catch { return false; }
  const u16 = i => bytes.charCodeAt(i) + 256 * bytes.charCodeAt(i + 1);
  return bytes.startsWith('RIFF') && bytes.slice(8, 16) === 'WEBPVP8 ' &&
    u16(4) + 65536 * u16(6) === bytes.length - 8 &&
    bytes.slice(23, 26) === '\x9d\x01\x2a' && u16(26) === width && u16(28) === height;
}

// Store small derivatives under a separate, non-addressable key. Only
// current, visible covers from this catalog qualify, even on a stale import.
async function savePreviews(db, previews) {
  if (!previews.length || previews.length > 80 || new Set(previews.map(x => x?.id)).size !== previews.length ||
      !previews.every(x => /^cv-[a-f0-9-]{36}$/.test(x?.id) && x?.webp?.length <= 65536 &&
        validCover(x.webp, { width: 400, height: 300 }))) return reply({ error: 'Invalid previews' }, 400);
  const ts = new Date().toISOString();
  const statements = [];
  for (let i = 0; i < previews.length; i += 10) {
    const rows = previews.slice(i, i + 10).map(x => ({ url: '/api/showcase/media?id=' + x.id, data: x.webp }));
    statements.push(db.prepare(
      `INSERT OR REPLACE INTO showcase_media (id, category_id, file_name, content_type, image_data, created_at)
       SELECT 'thumb:' || json_extract(j.value, '$.url'), NULL, 'preview.webp', 'image/webp',
              json_extract(j.value, '$.data'), ?2 FROM json_each(?1) j
       WHERE EXISTS (SELECT 1 ${scope} AND p.image = json_extract(j.value, '$.url'))`
    ).bind(JSON.stringify(rows), ts));
  }
  const saved = await db.batch(statements);
  return reply({ saved: saved.reduce((sum, r) => sum + r.meta.changes, 0) });
}

export async function onRequestPost({ request, env }) {
  try {
    await requireCyndiAdmin(request, env);
    if (request.headers.get('Origin') !== new URL(request.url).origin ||
        request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') {
      return reply({ error: 'Same-origin JSON required' }, 403);
    }
    if (Number(request.headers.get('Content-Length')) > 6000000) return reply({ error: 'Too large' }, 413);
    const body = await request.json().catch(() => null);
    if (Array.isArray(body?.previews)) return await savePreviews(env.DB, body.previews);
    const { id, version, covers } = body || {};
    if (typeof id !== 'string' || typeof version !== 'string' ||
        !Array.isArray(covers) || !covers.length || covers.length > 8 || !covers.every(s => validCover(s))) {
      return reply({ error: 'Invalid product or artwork' }, 400);
    }
    const db = env.DB;
    const current = await db.prepare(
      `SELECT p.image, p.gallery_json, p.client_id, p.category_id, p.updated_at ${scope} AND p.id = ?1`
    ).bind(id).first();
    if (!current) return reply({ error: 'Product not in this catalog' }, 404);
    const conflict = () => reply({ error: 'The product changed. Reload before saving.' }, 409);
    if (current.updated_at !== version) return conflict();
    let gallery;
    try { gallery = JSON.parse(current.gallery_json || '[]'); } catch { return conflict(); }
    if (!Array.isArray(gallery) || gallery.some(v => typeof v !== 'string')) return conflict();

    const ts = new Date().toISOString();
    const unique = [...new Set(covers)];
    const keys = unique.map(() => 'cv-' + crypto.randomUUID());
    const urls = keys.map(k => '/api/showcase/media?id=' + k);
    // A reframed thumbnail represents the first high-resolution photo, so
    // zoom opens that original and the carousel doesn't show it twice.
    const reframed = body.frameOf != null;
    if (reframed && (!current.image || body.frameOf !== current.image || covers.length !== 1)) return conflict();
    const next = [...new Set([...(reframed ? [] : urls), current.image, ...gallery].filter(Boolean))];
    // One D1 transaction per product. Media inserts only run if the guarded
    // update won, so concurrent edits cannot overwrite a gallery or leak files.
    const update = db.prepare(
      `UPDATE showcase_products SET image = ?1, gallery_json = ?2, updated_at = ?3
       WHERE id = ?4 AND updated_at = ?5 AND client_id = ?6 AND category_id = ?7
       AND id IN (SELECT p.id ${scope} AND p.id = ?4)`
    ).bind(urls[0], JSON.stringify(next), ts, id, version, current.client_id, current.category_id);
    const inserts = keys.map((k, i) => db.prepare(
      `INSERT INTO showcase_media (id, category_id, file_name, content_type, image_data, created_at)
         SELECT ?1, NULL, ?2, 'image/webp', ?3, ?4 FROM showcase_products
         WHERE id = ?5 AND image = ?6 AND client_id = ?7`
    ).bind(k, k + '.webp', unique[i], ts, id, urls[0], current.client_id));
    const [saved] = await db.batch([update, ...inserts]);
    if (saved.meta.changes !== 1) return conflict();
    return reply({ id, image: urls[0], version: ts, gallery: next });
  } catch (err) { return authErrorResponse(err); }
}
