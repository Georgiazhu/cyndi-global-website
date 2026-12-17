// Read-only history of an order placed outside the portal. The originating
// company is matched in SQL. File endpoints check the same access on each GET.
import { STEP_KEYS, STEP_LABELS } from './project-steps.js';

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
export function offlineRecord(raw, { admin = false, caps } = {}) {
  const r = JSON.parse(raw);
  const design = admin || !!caps?.has('mockup.view');
  const order = admin || !!caps?.has('order.view');
  const priced = admin || (order && !!caps?.has('price.view'));
  const url = (slot) => {
    const id = str(r.files?.[slot]);
    return id ? '/api/' + (admin ? 'admin' : 'client') + '/offline-files?id=' + encodeURIComponent(id) : '';
  };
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
        previewUrl: url('preview' + String(i + 1).padStart(2, '0')),
      } : {}),
      ...(order ? {
        qty: num(v.qty), delivery: str(v.delivery),
        parts: (v.parts || []).map((part) => ({ size: str(part.size), qty: num(part.qty) })),
      } : {}),
      ...(priced ? { unit: num(v.unit), print: num(v.print), setup: num(v.setup), amount: num(v.amount) } : {}),
    })),
  };
}
