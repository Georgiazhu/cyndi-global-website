// The order stage of one order and the progress label of a project. Pure; no database, no amounts.
//   orderProgress({ stageKey: count }) -> { label, orders, active, delivered } | null
// One combined stage per order, from the order status and the price state (every order listed under a project has been placed, so "Confirmed" is never shown).
// Flow: Pricing pending -> Final price ready -> Price questioned -> Price accepted -> In production -> Shipped / In transit -> Delivered; Cancelled is off the flow.
// Production and shipping states win once reached; while the price is still open they carry the note "price pending".
const STAGES = {
  pricing_pending: { label: 'Pricing pending', tone: 'cyndi', rank: 0 },
  final_ready: { label: 'Final price ready', tone: 'action', rank: 1 },
  questioned: { label: 'Price questioned', tone: 'cyndi', rank: 2 },
  accepted: { label: 'Price accepted', tone: 'ok', rank: 3 },
  in_production: { label: 'In production', tone: 'cyndi', rank: 4 },
  shipped: { label: 'Shipped', tone: 'cyndi', rank: 5 },
  in_transit: { label: 'In transit', tone: 'cyndi', rank: 5 },
  delivered: { label: 'Delivered', tone: 'ok', rank: 6 },
  cancelled: { label: 'Cancelled', tone: 'grey', rank: -1 },
};
const PRICE_STAGE = { estimate: 'pricing_pending', offered: 'final_ready', questioned: 'questioned', accepted: 'accepted', fixed: 'accepted' };
const PRODUCTION = { processing: 'in_production', shipped: 'shipped', in_transit: 'in_transit', delivered: 'delivered' };
const lower = (s) => String(s || '').toLowerCase();
export const lowerStatus = lower;
/** The stage of one order: { key, label, tone: 'cyndi' | 'action' | 'ok' | 'grey', note? }. `tone` 'action' is for the member who may accept the price (the caller downgrades it for others). */
export function orderStage(status, priceState) {
  const st = lower(status);
  if (st === 'cancelled') return { key: 'cancelled', ...pick('cancelled') };
  const ps = PRICE_STAGE[lower(priceState)] || 'accepted';
  const prod = PRODUCTION[st];
  if (prod) {
    const out = { key: prod, ...pick(prod) };
    if (ps === 'pricing_pending' || ps === 'final_ready' || ps === 'questioned') out.note = 'price pending';
    return out;
  }
  return { key: ps, ...pick(ps) };
}
function pick(key) { const { label, tone } = STAGES[key]; return { label, tone }; }
export const ORDER_STAGE_LABEL = Object.freeze(Object.fromEntries(Object.entries(STAGES).map(([k, v]) => [k, v.label])));
/**
 * The progress label of a project from its orders' stage keys ({ stageKey: count }). Cancelled orders are ignored unless every order is cancelled.
 *   one order:      its stage label: "Pricing pending", "Shipped"
 *   several orders: the stage of the least advanced open order and how many orders are at it: "In production · 2 of 3 orders"
 * No amounts in it: counts and stages are visible to every member with project access.
 */
export function orderProgress(byStage) {
  const entries = Object.entries(byStage || {}).map(([s, n]) => [s, Number(n) || 0]).filter(([, n]) => n > 0);
  const all = entries.reduce((a, [, n]) => a + n, 0);
  if (!all) return null;
  const open = entries.filter(([s]) => s !== 'cancelled');
  const count = open.reduce((a, [, n]) => a + n, 0);
  if (!count) return { label: 'Order cancelled', orders: all, active: 0, delivered: 0 };
  const rank = (s) => (STAGES[s] ? STAGES[s].rank : 3);
  const least = Math.min(...open.map(([s]) => rank(s)));
  const delivered = open.filter(([s]) => s === 'delivered').reduce((a, [, n]) => a + n, 0);
  const lowest = open.find(([s]) => rank(s) === least)[0];
  const name = (STAGES[lowest] || STAGES.accepted).label;
  if (count === 1) return { label: name, orders: all, active: 1, delivered };
  const atLeast = open.filter(([s]) => rank(s) === least).reduce((a, [, n]) => a + n, 0);
  return { label: name + ' \u00b7 ' + atLeast + ' of ' + count + ' orders', orders: all, active: count, delivered };
}
