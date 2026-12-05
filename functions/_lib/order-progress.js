// The order progress label of a project, from its orders' statuses. Pure; no database, no amounts.
//   orderProgress({ status: count }) -> { label, orders, active, delivered } | null
// Order status -> how far along it is (0 confirmed, 1 processing, 2 shipped, 3 delivered). Anything unknown counts as confirmed.
const RANK = { confirmed: 0, pending: 0, processing: 1, shipped: 2, in_transit: 2, delivered: 3 };
const STAGE = ['Confirmed', 'Processing', 'Shipped', 'Delivered'];
const STATUS_LABEL = { confirmed: 'Confirmed', pending: 'Confirmed', processing: 'Processing', shipped: 'Shipped', in_transit: 'In transit', delivered: 'Delivered', cancelled: 'Cancelled' };
export const ORDER_STATUS_LABEL = Object.freeze({ ...STATUS_LABEL });

const lower = (s) => String(s || '').toLowerCase();
export const lowerStatus = lower;
/**
 * The progress label of a project from its orders' statuses ({ status: count }). Cancelled orders are ignored unless every order is cancelled.
 *   one order:      "Order confirmed", "Order confirmed · Processing" / "Shipped" / "Delivered"
 *   several orders: the stage of the least advanced open order and how many orders are at it: "Shipped · 2 of 3 orders"
 * No amounts in it: counts and status are visible to every member with project access.
 */
export function orderProgress(byStatus) {
  const entries = Object.entries(byStatus || {}).map(([s, n]) => [lower(s), Number(n) || 0]).filter(([, n]) => n > 0);
  const all = entries.reduce((a, [, n]) => a + n, 0);
  if (!all) return null;
  const open = entries.filter(([s]) => s !== 'cancelled');
  const count = open.reduce((a, [, n]) => a + n, 0);
  if (!count) return { label: 'Order cancelled', orders: all, active: 0, delivered: 0 };
  const rank = (s) => (RANK[s] === undefined ? 0 : RANK[s]);
  const least = Math.min(...open.map(([s]) => rank(s)));
  const delivered = open.filter(([s]) => rank(s) === 3).reduce((a, [, n]) => a + n, 0);
  if (count === 1) return { label: least === 0 ? 'Order confirmed' : 'Order confirmed \u00b7 ' + STAGE[least], orders: all, active: 1, delivered };
  const atLeast = open.filter(([s]) => rank(s) === least).reduce((a, [, n]) => a + n, 0);
  return { label: STAGE[least] + ' \u00b7 ' + atLeast + ' of ' + count + ' orders', orders: all, active: count, delivered };
}

