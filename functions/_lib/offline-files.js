// Private attachments for orders placed outside the portal. MEDIA also serves public
// catalog images. It must never receive a plaintext attachment, filename or key.
import { json } from './auth.js';
import { CLIENT_NO_STORE } from './client-auth.js';
import { runOnce } from './ready-once.js';
import { ensureOffline } from './offline-schema.js';

const FILE_ID = /^[a-f0-9]{32}$/;
const SLOT = /^(?:design|quote|sheet|(?:preview|page)(?:0[1-9]|[1-9][0-9]))$/;
const PROJECT = /^PRJ-\d{2}-\d{3,14}$/;
const MAX_DOCUMENT = 16 * 1024 * 1024;
const MAX_IMAGE = 3 * 1024 * 1024;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const prepared = new WeakSet();
const encoder = new TextEncoder();
const hex = (bytes) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const bytes = (s) => Uint8Array.from(s.match(/../g), b => parseInt(b, 16));
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const reply = (body, status = 200) => json(body, status, CLIENT_NO_STORE);
const missing = () => reply({ error: 'File not found' }, 404);

export function ensureOfflineFiles(db) {
  return runOnce(prepared, db, async () => {
    await db.prepare(`CREATE TABLE IF NOT EXISTS offline_files (
      id TEXT PRIMARY KEY NOT NULL,
      project_no TEXT NOT NULL,
      client_id INTEGER NOT NULL,
      slot TEXT NOT NULL,
      filename TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      object_key TEXT NOT NULL UNIQUE,
      key_hex TEXT NOT NULL,
      iv_hex TEXT NOT NULL,
      uploaded_by TEXT NOT NULL,
      uploaded_at TEXT NOT NULL,
      UNIQUE(project_no, client_id, slot, sha256)
    )`).run();
  });
}

// Verify the exact references before the caller commits its immutable order record.
// Required slots are determined by the caller based on the incoming lines.
export async function verifyFiles(db, projectNo, clientId, files) {
  const reject = () => { throw Object.assign(new Error('Check the project attachments.'), { status: 400, code: 'INVALID_FILES' }); };
  if (!files || Array.isArray(files) || typeof files !== 'object' || !PROJECT.test(projectNo)) reject();
  const entries = Object.entries(files);
  if (!entries.length || entries.length > 102 || entries.some(([s, id]) => !SLOT.test(s) || typeof id !== 'string' || !FILE_ID.test(id))) reject();
  await ensureOfflineFiles(db);
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM json_each(?1) a
    JOIN offline_files f ON f.id = a.value AND f.slot = a.key
    WHERE f.project_no = ?2 AND f.client_id = ?3`).bind(JSON.stringify(files), projectNo, Number(clientId)).first();
  if (Number(row?.n) !== entries.length) reject();
  return true;
}

const eligible = `p.project_no = ?1 AND p.phase = 'BRIEF' AND p.status = 'active' AND p.client_id > 0
  AND NOT EXISTS (SELECT 1 FROM offline_orders o WHERE o.project_no = p.project_no)`;
function eligibility(slot) {
  // Only rendered artwork may be added after import, never a replacement quote or design.
  if (!slot.startsWith('page')) return eligible;
  return `p.project_no = ?1 AND p.status = 'active' AND p.phase = 'ORDER_CONFIRMED' AND p.client_id > 0
    AND EXISTS (SELECT 1 FROM offline_orders o WHERE o.project_no=p.project_no AND o.client_id=p.client_id)`;
}
async function staged(db, projectNo, slot, sha256) {
  await ensureOffline(db);
  await ensureOfflineFiles(db);
  return db.prepare(`SELECT f.id, f.slot, f.sha256, f.size FROM offline_files f
    JOIN client_projects p ON p.project_no = f.project_no AND p.client_id = f.client_id
    WHERE ${eligibility(slot)} AND f.slot = ?2 AND f.sha256 = ?3`).bind(projectNo, slot, sha256).first();
}

export async function findStagedFile(db, params) {
  const no = params.get('projectNo'), slot = params.get('slot'), sha = params.get('sha256');
  if (!PROJECT.test(no) || !SLOT.test(slot) || !/^[a-f0-9]{64}$/.test(sha)) return missing();
  const row = await staged(db, no, slot, sha);
  return row ? reply(row) : missing();
}

// Select a fixed response type from the extension and signature, never from
// user-provided MIME headers. Workbooks are always served as downloads.
function mediaType(slot, name, data) {
  const starts = (...prefix) => prefix.every((b, i) => data[i] === b);
  const ascii = (offset, text) => [...text].every((c, i) => data[offset + i] === c.charCodeAt(0));
  if (slot === 'design' || slot === 'quote') return /\.pdf$/i.test(name) && ascii(0, '%PDF-') && 'application/pdf';
  if (slot === 'sheet') {
    if (!/\.xlsx$/i.test(name) || !starts(80, 75, 3, 4)) return null;
    // Only read ZIP directory entries. No extraction or execution of uploaded data.
    const tail = new TextDecoder().decode(data.subarray(Math.max(0, data.length - 262144)));
    return tail.includes('xl/workbook.xml') && tail.includes('[Content_Types].xml') && !/vbaProject\.bin/i.test(tail) && XLSX;
  }
  if (/\.webp$/i.test(name) && ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (/\.jpe?g$/i.test(name) && starts(255, 216, 255)) return 'image/jpeg';
  if (/\.png$/i.test(name) && starts(137, 80, 78, 71, 13, 10, 26, 10)) return 'image/png';
  return null;
}

// Bind the ciphertext to the tenant, document and immutable metadata.
function algorithm(f) {
  return { name: 'AES-GCM', iv: bytes(f.iv_hex), additionalData: encoder.encode(JSON.stringify([
    'v1', f.id, f.project_no, f.client_id, f.slot, f.filename, f.mime, f.size, f.sha256,
  ])) };
}

export async function stageFile(request, env, username) {
  const db = env.DB;
  await ensureOffline(db);
  if (!env.MEDIA) return reply({ error: 'File storage is unavailable' }, 503);
  if (!/^multipart\/form-data\s*;/i.test(request.headers.get('Content-Type') || '')) return reply({ error: 'Use a multipart upload' }, 415);
  const length = Number(request.headers.get('Content-Length'));
  if (!Number.isSafeInteger(length) || length < 1) return reply({ error: 'Content length required' }, 411);
  if (length > MAX_DOCUMENT + 65536) return reply({ error: 'Document exceeds 16 MB' }, 413);
  let form;
  try { form = await request.formData(); } catch { return reply({ error: 'Invalid upload' }, 400); }
  const projectNo = form.get('projectNo'), slot = form.get('slot'), file = form.get('file');
  if (typeof projectNo !== 'string' || !PROJECT.test(projectNo) || typeof slot !== 'string' || !SLOT.test(slot) ||
      !file || typeof file.arrayBuffer !== 'function' || !file.size || [...form.keys()].length !== 3) {
    return reply({ error: 'Choose a project, file and valid document slot' }, 400);
  }
  if (file.size > (/^(preview|page)/.test(slot) ? MAX_IMAGE : MAX_DOCUMENT)) return reply({ error: 'File too large' }, 413);
  const project = await db.prepare(`SELECT p.client_id FROM client_projects p WHERE ${eligibility(slot)}`).bind(projectNo).first();
  if (!project) return reply({ error: 'The project is not eligible for this upload.' }, 409);
  const raw = new Uint8Array(await file.arrayBuffer());
  const filename = String(file.name || '').replace(/[\x00-\x1f\x7f"\\/]/g, '_').slice(-150);
  const mime = mediaType(slot, filename, raw);
  if (!mime) return reply({ error: 'File format does not match the document slot' }, 415);
  const sha256 = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)));
  const previous = await staged(db, projectNo, slot, sha256);
  if (previous) return reply(previous);
  const id = hex(random(16)), secret = random(32), objectKey = 'private-orders/' + hex(random(32));
  const f = { id, project_no: projectNo, client_id: Number(project.client_id), slot, filename, mime, size: raw.length, sha256, iv_hex: hex(random(12)) };
  const key = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt']);
  const encrypted = await crypto.subtle.encrypt(algorithm(f), key, raw);
  await env.MEDIA.put(objectKey, encrypted, { httpMetadata: { contentType: 'application/octet-stream' } });
  // A second upload can win the race, or the project can be committed while R2
  // is writing. Never overwrite a previous attachment or delete on uncertain commit.
  const result = await db.prepare(`INSERT INTO offline_files
    (project_no,client_id,slot,sha256,id,filename,mime,size,object_key,key_hex,iv_hex,uploaded_by,uploaded_at)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13 FROM client_projects p
    WHERE ${eligibility(slot)} AND p.client_id = ?2
    ON CONFLICT(project_no,client_id,slot,sha256) DO NOTHING`)
    .bind(projectNo, f.client_id, slot, sha256, id, filename, mime, f.size, objectKey, hex(secret), f.iv_hex, username, new Date().toISOString()).run();
  if (result.meta?.changes === 0) {
    await env.MEDIA.delete(objectKey).catch(() => {});
    const match = await staged(db, projectNo, slot, sha256);
    return match ? reply(match) : reply({ error: 'The project changed during upload' }, 409);
  }
  return reply({ id, slot, sha256, size: f.size });
}

// Called only after authenticating an administrator or a live client member.
export async function readOfflineFile(env, id, { admin = false, clientId, caps } = {}) {
  if (!FILE_ID.test(id) || (!admin && (!clientId || !caps?.has('shortlist.view')))) return missing();
  await ensureOffline(env.DB);
  const query = env.DB.prepare(`SELECT f.* FROM offline_files f
    JOIN offline_orders o ON o.project_no = f.project_no AND o.client_id = f.client_id
    JOIN client_projects p ON p.project_no = f.project_no AND p.client_id = f.client_id
    LEFT JOIN offline_artwork a ON a.project_no = o.project_no AND a.client_id = o.client_id
      AND a.design_id = json_extract(o.record_json, '$.files.design')
    WHERE f.id = ?1 AND p.status NOT IN ('archived','cancelled','test_archive') AND p.phase <> 'CANCELLED'
      AND json_extract(CASE WHEN f.slot LIKE 'page%' THEN a.data_json ELSE o.record_json END,
        '$.files.' || f.slot) = f.id ${admin ? '' : 'AND f.client_id = ?2'}`);
  const f = await (admin ? query.bind(id) : query.bind(id, Number(clientId))).first();
  if (!f || !SLOT.test(f.slot)) return missing();
  const priced = f.slot === 'quote' || f.slot === 'sheet';
  if (!admin && !(priced ? caps.has('order.view') && caps.has('price.view') : caps.has('mockup.view'))) return missing();
  const object = await env.MEDIA.get(f.object_key);
  if (!object || object.size !== f.size + 16) return missing();
  const key = await crypto.subtle.importKey('raw', bytes(f.key_hex), 'AES-GCM', false, ['decrypt']);
  const clear = await crypto.subtle.decrypt(algorithm(f), key, await object.arrayBuffer());
  const disposition = f.mime === XLSX ? 'attachment' : 'inline';
  const name = encodeURIComponent(f.filename).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
  return new Response(clear, { headers: {
    ...CLIENT_NO_STORE, 'Content-Type': f.mime, 'Content-Disposition': `${disposition}; filename*=UTF-8''${name}`,
    'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, noarchive',
  } });
}
