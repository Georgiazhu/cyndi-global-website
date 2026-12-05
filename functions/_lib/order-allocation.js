// What of a project's confirmed Shortlist is already on purchase orders (batches).
//
//   itemKey(productId, colorId, size)                 -> 'p|c|s'
//   loadAllocation(db, projectNo)           -> [{ lineNo, productId, colorId, size, confirmed, ordered, remaining, orders: [{ orderNo, qty }] }]
//
// Remaining = confirmed quantity of the line minus the quantities in the project's non-cancelled ORD- orders (a cancelled order gives its
// pieces back). Order items match a line by product, colour and size; when a Shortlist holds the same product, colour and size twice, the
// ordered pieces are used up in line order. The same arithmetic is repeated in SQL inside the INSERT batch of placeProjectOrder (race guard).
const num = (v) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0; };
export const itemKey = (productId, colorId, size) => `${String(productId ?? '')}|${String(colorId ?? '')}|${String(size ?? '')}`;
function itemsOf(raw) {
  try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
export async function loadAllocation(db, projectNo) {
  const lines = ((await db.prepare(`SELECT line_no, product_id, color_id, size, qty FROM selection_sheet_lines WHERE project_no = ?1
    ORDER BY line_no ASC`).bind(projectNo).all()).results || []);
  let orderRows = [];
  try {
    orderRows = ((await db.prepare(`SELECT order_no, items_json FROM orders WHERE project_no = ?1 AND order_no LIKE 'ORD-%'
      AND LOWER(COALESCE(status, '')) <> 'cancelled' ORDER BY created_at ASC, order_no ASC`).bind(projectNo).all()).results || []);
  } catch (e) {
    if (!/no such table|no such column/i.test(String(e?.message))) throw e;
  }
  const byKey = new Map(); // key -> { total, orders: Map(orderNo -> qty) }
  for (const r of orderRows) {
    for (const it of itemsOf(r.items_json)) {
      if (!it || typeof it !== 'object' || Array.isArray(it) || it.productId == null) continue;
      const k = itemKey(it.productId, it.colorId, it.size);
      const qty = num(it.quantity ?? it.qty);
      if (!qty) continue;
      const e = byKey.get(k) || { total: 0, orders: new Map() };
      e.total += qty;
      e.orders.set(r.order_no, (e.orders.get(r.order_no) || 0) + qty);
      byKey.set(k, e);
    }
  }
  const left = new Map([...byKey].map(([k, e]) => [k, e.total]));
  return lines.map((l) => {
    const k = itemKey(l.product_id, l.color_id, l.size);
    const confirmed = num(l.qty);
    const used = Math.min(confirmed, left.get(k) || 0);
    left.set(k, (left.get(k) || 0) - used);
    const e = byKey.get(k);
    return {
      lineNo: Number(l.line_no), productId: String(l.product_id), colorId: String(l.color_id ?? ''), size: String(l.size ?? ''),
      confirmed, ordered: used, remaining: confirmed - used,
      orders: e && used > 0 ? [...e.orders].map(([orderNo, qty]) => ({ orderNo, qty })) : [],
    };
  });
}
