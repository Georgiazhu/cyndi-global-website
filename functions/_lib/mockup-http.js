// HTTP helpers shared by the mockup endpoints (steps 4-5): error mapping, id parsing, capped multipart upload reading, rate limits
// and the authenticated file response. The domain rules live in mockups.js; nothing here decides who may do what.
//
// Files are served ONLY through the authenticated routes (/api/client/mockup-files/:id, /api/admin/mockup-files/:id): the stored
// content type comes from the signature check at upload time and must be on the png/jpeg/webp whitelist, the response carries
// `nosniff`, a sandboxing CSP and `private, no-store`. The public /api/media route never serves these keys.
import { json } from './auth.js';
import { authThrottle, throttleResponse } from './auth-throttle.js';
import { CLIENT_NO_STORE } from './client-auth.js';
import { MOCKUP_LIMITS } from './mockups.js';
import { readCappedJson } from './public-guard.js';
import { SelectionError } from './selection.js';

/** R2 key prefixes of everything this feature stores. /api/media serves `warehouse/` only and refuses these explicitly. */
export const PRIVATE_KEY_PREFIXES = Object.freeze(['mockups/', 'assets/']);
export const isPrivateKey = (key) => typeof key === 'string' && PRIVATE_KEY_PREFIXES.some((p) => key.toLowerCase().startsWith(p));
export const IMAGE_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp']);

export const ADMIN_NO_STORE = Object.freeze({ 'Cache-Control': 'no-store', Vary: 'Cookie' });
export const JSON_BODY_BYTES = Object.freeze({ small: 4 * 1024, text: 16 * 1024 });
// Per member / per Cyndi user, counted after authentication (the key is a keyed hash of the id, never the id itself).
export const MOCKUP_RATE = Object.freeze({
  clientWrite: { limit: 60, windowSec: 600 },
  clientUpload: { limit: 30, windowSec: 3600 },
  adminWrite: { limit: 120, windowSec: 600 },
  adminUpload: { limit: 200, windowSec: 3600 },
});
// A multipart body is the file plus a few small fields; the file itself is capped again by the domain (MOCKUP_LIMITS.FILE_BYTES).
const MULTIPART_OVERHEAD = 64 * 1024;
export const UPLOAD_BODY_BYTES = MOCKUP_LIMITS.FILE_BYTES + MULTIPART_OVERHEAD;

/** Path id -> positive integer, or null (the caller answers 404, the same as for an id that does not exist). */
export const parseId = (v) => (typeof v === 'string' && /^[1-9]\d{0,11}$/.test(v) ? Number(v) : null);
export const notFoundResponse = (headers = CLIENT_NO_STORE) => json({ error: 'Not found', code: 'NOT_FOUND' }, 404, headers);

/** Domain error -> response. Only the code, the message and a few safe details leave the server. */
export function mockupErrorResponse(e, headers = CLIENT_NO_STORE) {
  if (e instanceof SelectionError) {
    const body = { error: e.message, code: e.code };
    const d = e.details && typeof e.details === 'object' ? e.details : {};
    if (e.code === 'INVALID_INPUT' && typeof d.field === 'string') body.field = d.field;
    if (e.code === 'STALE_VERSION') {
      if (Number.isInteger(d.currentRound)) body.currentRound = d.currentRound;
      if (Number.isInteger(d.currentRevision)) body.currentRevision = d.currentRevision;
    }
    return json(body, e.status, headers);
  }
  console.error('mockup endpoint failure:', String(e?.message || e).slice(0, 160));
  return json({ error: 'Service error', code: 'SERVER_ERROR' }, 500, headers);
}

/** null when allowed, else the 429 / 503 response. `subject` (customer id or admin name) is hashed by authThrottle. */
export async function mockupThrottle(env, request, scope, cfg, subject, headers = CLIENT_NO_STORE) {
  const verdict = await authThrottle(env, request, scope, [['user', cfg, String(subject)]]);
  return verdict ? throttleResponse(json, verdict, headers) : null;
}

/** The whole request body, or a refusal: stops reading as soon as `maxBytes` is exceeded (the declared length is not trusted). */
async function readCappedBytes(request, maxBytes) {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > maxBytes) return { status: 413, code: 'FILE_TOO_LARGE' };
  if (!request.body) return { status: 400, code: 'INVALID_INPUT' };
  const reader = request.body.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { try { await reader.cancel(); } catch { /* already closed */ } return { status: 413, code: 'FILE_TOO_LARGE' }; }
    parts.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { bytes.set(p, at); at += p.byteLength; }
  return { bytes };
}

/**
 * One file from a multipart/form-data body: field `file` (exactly one), optional string fields `label` and `fileName` (the latter
 * defaults to the file's own name). Returns { bytes, label, fileName } or { error: Response }. Type and content are NOT judged
 * here: the domain recognises the image by its leading bytes and enforces the size limit again.
 */
export async function readUpload(request, headers = CLIENT_NO_STORE) {
  const type = request.headers.get('Content-Type') || '';
  if (!/^multipart\/form-data\s*;/i.test(type)) return { error: json({ error: 'Content-Type must be multipart/form-data', code: 'UNSUPPORTED_MEDIA_TYPE' }, 415, headers) };
  const raw = await readCappedBytes(request, UPLOAD_BODY_BYTES);
  if (raw.status) {
    return { error: json({ error: raw.status === 413 ? 'The file must be smaller than 10 MB' : 'A file is required', code: raw.code }, raw.status, headers) };
  }
  let form;
  try { form = await new Response(raw.bytes, { headers: { 'Content-Type': type } }).formData(); } catch {
    return { error: json({ error: 'Invalid upload', code: 'INVALID_INPUT', field: 'file' }, 400, headers) };
  }
  const files = form.getAll('file').filter((f) => f && typeof f === 'object' && typeof f.arrayBuffer === 'function');
  if (files.length !== 1 || form.getAll('file').length !== 1) {
    return { error: json({ error: 'Send exactly one file in the field "file"', code: 'INVALID_INPUT', field: 'file' }, 400, headers) };
  }
  const file = files[0];
  if (file.size > MOCKUP_LIMITS.FILE_BYTES) return { error: json({ error: 'The file must be smaller than 10 MB', code: 'FILE_TOO_LARGE' }, 413, headers) };
  const str = (name) => { const v = form.get(name); return typeof v === 'string' ? v : undefined; };
  return { bytes: new Uint8Array(await file.arrayBuffer()), label: str('label'), optionId: str('optionId'), fileName: str('fileName') ?? (typeof file.name === 'string' ? file.name : undefined) };
}

/**
 * A multipart/form-data body with string fields plus 0..`max` images in the field `images` (comments and return reasons).
 * Returns { fields, images: [Uint8Array] } or { error: Response }. The body is read with a cap of min(max x 10 MB, COMMENT_TOTAL_BYTES) + overhead
 * (the images of one comment are held in memory, a few copies at a time, so the total stays far below the platform's request and memory limits); more than
 * `max` files is a 409 FILE_LIMIT, a non-file value in the field is a 400. Type and content are judged by the domain (leading bytes).
 */
export async function readImages(request, { max, headers = CLIENT_NO_STORE }) {
  const type = request.headers.get('Content-Type') || '';
  const total = Math.min(max * MOCKUP_LIMITS.FILE_BYTES, MOCKUP_LIMITS.COMMENT_TOTAL_BYTES);
  const raw = await readCappedBytes(request, total + MULTIPART_OVERHEAD);
  if (raw.status) return { error: json({ error: raw.status === 413 ? `The images of one comment must be smaller than ${Math.round(total / 1048576)} MB together (10 MB each)` : 'A body is required', code: raw.code }, raw.status, headers) };
  let form;
  try { form = await new Response(raw.bytes, { headers: { 'Content-Type': type } }).formData(); } catch {
    return { error: json({ error: 'Invalid upload', code: 'INVALID_INPUT', field: 'images' }, 400, headers) };
  }
  const entries = form.getAll('images');
  const files = entries.filter((f) => f && typeof f === 'object' && typeof f.arrayBuffer === 'function');
  if (files.length !== entries.length) return { error: json({ error: 'The field "images" takes files only', code: 'INVALID_INPUT', field: 'images' }, 400, headers) };
  if (files.length > max) return { error: json({ error: `At most ${max} images`, code: 'FILE_LIMIT' }, 409, headers) };
  if (files.reduce((n, f) => n + f.size, 0) > total) return { error: json({ error: `The images of one comment must be smaller than ${Math.round(total / 1048576)} MB together (10 MB each)`, code: 'FILE_TOO_LARGE' }, 413, headers) };
  if (files.some((f) => f.size > MOCKUP_LIMITS.FILE_BYTES)) return { error: json({ error: 'Each image must be smaller than 10 MB', code: 'FILE_TOO_LARGE' }, 413, headers) };
  const fields = {};
  for (const [k, v] of form.entries()) if (k !== 'images' && typeof v === 'string' && !Object.hasOwn(fields, k)) fields[k] = v;
  const images = [];
  for (const f of files) images.push(new Uint8Array(await f.arrayBuffer()));
  return { fields, images };
}

/**
 * The input of a comment or a return: JSON (no images) or multipart/form-data (fields + up to 10 `images`). Returns { input, images }
 * or { error: Response }. A multipart `round` arrives as a string; the domain accepts digit strings.
 */
export async function readCommentInput(request, headers = CLIENT_NO_STORE) {
  const type = (request.headers.get('Content-Type') || '').toLowerCase();
  if (type.startsWith('multipart/form-data')) {
    const out = await readImages(request, { max: MOCKUP_LIMITS.COMMENT_IMAGES, headers });
    return out.error ? out : { input: out.fields, images: out.images };
  }
  const parsed = await readCappedJson(request, JSON_BODY_BYTES.text);
  if (parsed.error) return { error: json({ error: parsed.error }, parsed.status, headers) };
  return { input: parsed.body, images: [] };
}

/**
 * The authenticated file response. `file` = getFileForRead(...) result. Anything that is not a whitelisted image type under a
 * private key prefix is a 404 (a row written by something else must never turn into an executable response).
 */
export async function fileResponse(env, file, headers = CLIENT_NO_STORE) {
  if (!IMAGE_TYPES.includes(file.contentType) || !isPrivateKey(file.key)) return notFoundResponse(headers);
  if (!env.MEDIA || typeof env.MEDIA.get !== 'function') return json({ error: 'Image storage is not available', code: 'STORAGE_UNAVAILABLE' }, 503, headers);
  const object = await env.MEDIA.get(file.key);
  if (!object || !object.body) return notFoundResponse(headers);
  const out = new Headers({
    'Content-Type': file.contentType,
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...headers,
    'Cache-Control': 'private, no-store',
  });
  const size = Number.isInteger(object.size) ? object.size : file.size;
  if (Number.isInteger(size) && size >= 0) out.set('Content-Length', String(size));
  return new Response(object.body, { status: 200, headers: out });
}
