// Read-only history of an order placed outside the portal. The originating
// company is matched in SQL. File endpoints check the same access on each GET.
import { STEP_KEYS, STEP_LABELS } from './project-steps.js';
import { ensureOffline } from './offline-schema.js';

export async function artworkFor(db, projectNo, clientId) {
  await ensureOffline(db);
  const row = await db.prepare(`SELECT a.data_json FROM offline_artwork a
    JOIN offline_orders o ON a.project_no=o.project_no AND a.client_id=o.client_id
      AND a.design_id=json_extract(o.record_json,'$.files.design')
    WHERE a.project_no=?1 AND a.client_id=?2`).bind(projectNo, Number(clientId)).first();
  return row ? JSON.parse(row.data_json) : null;
}

export function offlineSteps(admin = false) {
  const steps = STEP_KEYS.map((key) => ({
    key, label: STEP_LABELS[key], state: key === 'invoice' ? (admin ? 'current' : 'waiting') : 'done',
    ...(admin ? {} : { canAct: false }),
  }));
  if (admin) steps.unshift({ key: 'brief', label: 'Brief', state: 'done' });
  const status = 'Awaiting invoice';
  return {
    phase: 'ORDER_CONFIRMED', stage: 'Invoice', steps, waitingOn: 'cyndi', closed: false, progress: steps.length - 1,
    badge: { text: status, tone: admin ? 'action' : 'wait' },
    ...(admin
      ? { nextText: status, needs: [{ key: 'invoice_pending', step: 'invoice', count: 1, text: status }] }
      : { nextAction: null, waitingText: 'Cyndi is preparing your invoice.' }),
  };
}

// Only primitives and explicitly selected fields may leave this boundary.
// In particular, never copy file IDs or price fields to a non-pricing role.
const str = (v) => typeof v === 'string' ? v : '';
const num = (v) => Number.isFinite(v) ? v : null;
export function offlineRecord(raw, { admin = false, caps, artwork } = {}) {
  const r = JSON.parse(raw);
  const design = admin || !!caps?.has('mockup.view');
  const order = admin || !!caps?.has('order.view');
  const priced = admin || (order && !!caps?.has('price.view'));
  const url = (slot, files = r.files) => {
    const id = str(files?.[slot]);
    return id ? '/api/' + (admin ? 'admin' : 'client') + '/offline-files?id=' + encodeURIComponent(id) : '';
  };
  const proofs = (i) => (artwork?.lines?.[i] || []).map(p => ({
    kind: p.kind, page: p.page, url: url('page' + String(p.page).padStart(2, '0'), artwork.files),
    ...(p.crop ? { crop: p.crop } : {}), ...(p.label ? { label: p.label } : {}),
  })).filter(p => p.url);
  return {
    projectNo: str(r.projectNo), title: str(r.title),
    ...(design ? { designUrl: url('design') } : {}),
    ...(order ? { orderNo: str(r.orderNo), pieces: num(r.pieces) } : {}),
    ...(priced ? {
      quoteDate: str(r.quoteDate), currency: str(r.currency), subtotal: num(r.subtotal), decorationTotal: num(r.decorationTotal),
      setupTotal: num(r.setupTotal), total: num(r.total), quoteUrl: url('quote'), sheetUrl: url('sheet'),
    } : {}),
    lines: r.lines.map((v, i) => ({
      name: str(v.name), variant: str(v.variant), sku: str(v.sku),
      ...(design && order ? { spec: str(v.spec) } : {}),
      ...(design ? {
        decoration: str(v.decoration), packaging: str(v.packaging), pages: str(v.pages),
        previewUrl: url('preview' + String(i + 1).padStart(2, '0')), proofs: proofs(i),
      } : {}),
      ...(order ? {
        qty: num(v.qty), delivery: str(v.delivery),
        parts: (v.parts || []).map((part) => ({ size: str(part.size), qty: num(part.qty) })),
      } : {}),
      ...(priced ? { unit: num(v.unit), print: num(v.print), setup: num(v.setup), amount: num(v.amount) } : {}),
    })),
  };
}
