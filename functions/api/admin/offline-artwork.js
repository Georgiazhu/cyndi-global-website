// Publish an authenticated image index for the exact PDF already on file.
// No changes to the purchase order, approval history, original files or stock.
import { json } from '../../_lib/auth.js';
import { requireCyndiAdmin, authErrorResponse, CLIENT_NO_STORE } from '../../_lib/client-auth.js';
import { sameOriginOk } from '../../_lib/public-guard.js';
import { guardStmt } from '../../_lib/batch-guard.js';
import { auditStatement } from '../../_lib/audit.js';
import { ensureOffline } from '../../_lib/offline-schema.js';
import { verifyFiles } from '../../_lib/offline-files.js';

const reply = (data, status = 200) => json(data, status, CLIENT_NO_STORE);
function requireValid(value, message = 'Invalid artwork index.') {
  if (!value) throw Object.assign(new Error(message), { invalid: true });
}
function indexFor(record, body) {
  requireValid(Array.isArray(body.lines) && body.lines.length === record.lines.length, 'Check the number of order lines.');
  const pages = new Set();
  const lines = record.lines.map((line, i) => {
    const data = body.lines[i];
    requireValid(data && line.sku === data.sku && line.variant === data.variant, 'Check the SKU and variant on line ' + (i + 1) + '.');
    requireValid(Array.isArray(data.proofs) && data.proofs.length && data.proofs.length <= 99);
    const seen = new Set();
    const list = data.proofs.map(p => {
      requireValid(p && Number.isInteger(p.page) && p.page >= 1 && p.page <= 99 && !seen.has(p.page));
      requireValid(['product', 'packaging', 'detail'].includes(p.kind));
      seen.add(p.page);
      pages.add(p.page);
      const item = { page: p.page, kind: p.kind };
      if (p.crop != null) {
        const c = p.crop;
        requireValid(Array.isArray(c) && c.length === 4 && c.every(n => Number.isFinite(n) && n >= 0)
          && c[2] >= 1 && c[3] >= 1 && c[0] + c[2] <= 100 && c[1] + c[3] <= 100, 'Check the thumbnail dimensions.');
        item.crop = c;
      }
      if (p.label) {
        requireValid(typeof p.label === 'string' && p.label.length <= 48);
        item.label = p.label.trim();
      }
      return item;
    });
    requireValid(list.some(p => p.kind === 'product'), 'A product preview is required for each line.');
    return list;
  });
  const files = {};
  requireValid(body.files && typeof body.files === 'object' && !Array.isArray(body.files)
    && Object.keys(body.files).length === pages.size);
  for (const page of Array.from(pages).sort((a, b) => a - b)) {
    const slot = 'page' + String(page).padStart(2, '0');
    requireValid(typeof body.files[slot] === 'string');
    files[slot] = body.files[slot];
  }
  return { files, lines };
}

export async function publishArtwork(db, body, username) {
  const no = body?.projectNo;
  requireValid(/^PRJ-\d{2}-\d{3,14}$/.test(no) && typeof body.orderNo === 'string' && /^[a-f0-9]{64}$/.test(body.designSha256));
  await ensureOffline(db);
  const from = `FROM offline_orders o
    JOIN client_projects p ON p.project_no=o.project_no AND p.client_id=o.client_id
    JOIN offline_files f ON f.project_no=o.project_no AND f.client_id=o.client_id
      AND f.id=json_extract(o.record_json,'$.files.design') AND f.slot='design'
    WHERE p.project_no=?1 AND o.order_no=?2 AND p.status='active' AND p.phase='ORDER_CONFIRMED' AND f.sha256=?3`;
  const key = [no, body.orderNo, body.designSha256];
  const row = await db.prepare('SELECT o.record_json,o.client_id,f.id ' + from).bind(...key).first();
  requireValid(row, 'The project, order or source PDF does not match.');
  const index = indexFor(JSON.parse(row.record_json), body);
  await verifyFiles(db, no, row.client_id, index.files);
  const text = JSON.stringify(index);
  const result = { ok: true, pages: Object.keys(index.files).length, lines: index.lines.length };
  const previous = await db.prepare('SELECT data_json FROM offline_artwork WHERE project_no=?1 AND client_id=?2 AND design_id=?3')
    .bind(no, row.client_id, row.id).first();
  if (previous) {
    requireValid(previous.data_json === text, 'An artwork index already exists for this order. No files were replaced.');
    return result;
  }
  const at = new Date().toISOString();
  await db.batch([
    guardStmt(db, 'EXISTS(SELECT 1 ' + from + ' AND o.client_id=?4 AND f.id=?5 AND o.record_json=?6)', [...key, row.client_id, row.id, row.record_json]),
    db.prepare(`INSERT INTO offline_artwork(project_no,client_id,design_id,data_json,published_at,published_by)
      VALUES(?1,?2,?3,?4,?5,?6)`).bind(no, row.client_id, row.id, text, at, username),
    auditStatement(db, { at, actorKind: 'cyndi_admin', actorId: username, clientId: row.client_id,
      entity: 'order', entityId: body.orderNo, action: 'order.publish_artwork', after: { project: no, pages: result.pages, lines: result.lines } }),
  ]);
  return result;
}

export async function onRequestPost({ request, env }) {
  let staff;
  try { staff = await requireCyndiAdmin(request, env); } catch (e) { return authErrorResponse(e); }
  if (!sameOriginOk(request) || !request.headers.get('Origin')) return reply({ error: 'Use the admin site.' }, 403);
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) return reply({ error: 'Send JSON.' }, 415);
  const raw = await request.text();
  if (raw.length > 65536) return reply({ error: 'Index too large.' }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return reply({ error: 'Invalid JSON.' }, 400); }
  try { return reply(await publishArtwork(env.DB, body, staff.username)); }
  catch (e) {
    if (e?.invalid || e?.code === 'INVALID_FILES') return reply({ error: e.message }, 400);
    return reply({ error: 'Could not publish the index. Check the order and retry.' }, 409);
  }
}
