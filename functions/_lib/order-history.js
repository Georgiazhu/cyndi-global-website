// Order history: the company's legacy Catalog orders (SHOWCASE- / SC-), read only. The Catalog is browse-only now, so no new ones appear;
// the Portal's user menu keeps them reachable. Project orders (ORD-), requisitions (RDM-) and public shop orders (SW-) are not part of it.
//
//   getOrderHistory(db, { clientId, caps }) -> { access: { money }, orders[], limit } | null (no order.view)
//
// Who sees what (decided here, never by the page): order.view is required. Amounts (unit price, line total, order total) also need price.view.
// Scope: the caller's company (client_id). Newest first, at most MAX_ORDERS rows.
import { ORDER_STATUS_LABEL as STATUS_LABEL, lowerStatus } from './order-progress.js';
import { parseLines } from './project-orders.js';
import { ensureSelectionSchema } from './selection-schema.js';
export const MAX_HISTORY_ORDERS = 200;
const day = (v) => String(v || '').slice(0, 10);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const COLUMNS = 'order_no, customer_name, items_json, item_count, total, status, created_at, status_updated_at, project_no';
export async function getOrderHistory(db, { clientId, caps }) {
  if (!caps.has('order.view')) return null;
  const money = caps.has('price.view');
  await ensureSelectionSchema(db);
  let rows = [];
  try {
    const res = await db.prepare(`SELECT ${COLUMNS} FROM orders WHERE client_id = ?1 AND (order_no LIKE 'SHOWCASE-%' OR order_no LIKE 'SC-%')
      ORDER BY created_at DESC, order_no DESC LIMIT ?2`).bind(Number(clientId), MAX_HISTORY_ORDERS).all();
    rows = res.results || [];
  } catch (e) {
    if (!/no such table|no such column/i.test(String(e?.message))) throw e; // a database without orders: no history
  }
  const orders = rows.map((r) => {
    const lines = parseLines(r.items_json);
    const status = lowerStatus(r.status) || 'confirmed';
    const o = {
      orderNo: r.order_no, status, statusLabel: STATUS_LABEL[status] || (status.charAt(0).toUpperCase() + status.slice(1)),
      createdAt: day(r.created_at), pieces: lines.reduce((n, l) => n + l.qty, 0) || Number(r.item_count) || 0,
      placedBy: String(r.customer_name || ''),
      lines: lines.map((l) => {
        const line = { name: l.name, sku: l.sku, color: l.color, size: l.size, qty: l.qty };
        if (money) Object.assign(line, { unitPrice: l.unit, lineTotal: l.lineTotal });
        return line;
      }),
    };
    if (money) o.total = round2(r.total);
    return o;
  });
  return { access: { money }, orders, limit: MAX_HISTORY_ORDERS };
}
