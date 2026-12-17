// What a project waits on, seen from Cyndi's side: the six steps, the list of Cyndi tasks ("needs") and "Waiting on". PURE: no database, no clock.
//
//   adminProjectSteps(facts) -> { phase, stage, steps[6], waitingOn, badge, needs[], nextText, closed, progress }
//   isClosed(facts), isCompleted(facts), OPEN_PROJECT_SQL (the SQL twin of "not closed and not completed")
//
// It wraps the client function projectSteps() instead of copying its rules: the five client steps keep their states and the two
// active states swap, because the staff view shows whose turn it is from Cyndi's point of view
//   client "current" (the client acts) -> "waiting" (blue)      client "waiting" (Cyndi acts) -> "current" (amber, Action needed)
// "Waiting on" is read from the finished stepper, so the dots, the pill, the list column and the Dashboard cannot disagree.
//
// facts (all but phase optional): { phase, status, clientId, showcase:{published,itemCount}, sheet:{status,lines,revision}|null,
//   mockups:{todo,submitted,returned,approved,picked,void}, order, priceAction, pricePending, orders:{open,delivered},
//   needsFacts:{requests, comments, toPrice, questioned, toShip, trackingGap} }
import { projectSteps, STEP_LABELS } from './project-steps.js';

export const ADMIN_STEP_KEYS = Object.freeze(['brief', 'showcase', 'shortlist', 'mockups', 'order', 'invoice']);
export const ADMIN_STEP_LABELS = Object.freeze({ brief: 'Brief', ...STEP_LABELS });
export const NEED_KEYS = Object.freeze(['showcase_missing', 'product_requests', 'mockups_todo', 'mockups_returned', 'client_comments',
  'orders_to_price', 'price_questioned', 'orders_to_ship', 'tracking_gap', 'ready_to_complete', 'step_waiting']);
// The step each need belongs to (ready_to_complete and step_waiting get their step from the facts).
export const NEED_STEP = Object.freeze({
  showcase_missing: 'showcase', product_requests: 'showcase', mockups_todo: 'mockups', mockups_returned: 'mockups', client_comments: 'mockups',
  orders_to_price: 'order', price_questioned: 'order', orders_to_ship: 'order', tracking_gap: 'order', ready_to_complete: 'order',
});
export const GENERIC_NEEDS = Object.freeze(['step_waiting', 'ready_to_complete']);
/** SQL twin of !isClosed && !isCompleted, for alias `p` over client_projects. A table-driven test keeps both equal. */
export const OPEN_PROJECT_SQL = `COALESCE(p.phase, 'BRIEF') NOT IN ('CANCELLED', 'COMPLETED') AND COALESCE(p.status, '') NOT IN ('cancelled', 'archived', 'test_archive')
  AND NOT (COALESCE(p.status, '') = 'completed' AND COALESCE(p.phase, 'BRIEF') <> 'ORDER_CONFIRMED')`;

const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const plural = (k, one, many) => `${k} ${k === 1 ? one : many}`;
const lowerFirst = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);

export function isClosed(facts) {
  const f = facts || {};
  const s = String(f.status || '');
  return String(f.phase || 'BRIEF') === 'CANCELLED' || s === 'cancelled' || s === 'archived' || s === 'test_archive';
}
export function isCompleted(facts) {
  const f = facts || {};
  const phase = String(f.phase || 'BRIEF');
  return !isClosed(f) && (phase === 'COMPLETED' || (String(f.status || '') === 'completed' && phase !== 'ORDER_CONFIRMED'));
}

function needText(key, count, extra) {
  switch (key) {
    case 'showcase_missing': return 'Showcase list to prepare';
    case 'product_requests': return plural(count, 'product request', 'product requests');
    case 'mockups_todo': return `${plural(count, 'mockup', 'mockups')} to prepare`;
    case 'mockups_returned': return `${plural(count, 'mockup', 'mockups')} returned`;
    case 'client_comments': return `${plural(count, 'new client comment', 'new client comments')}`;
    case 'orders_to_price': return `${plural(count, 'order', 'orders')} to price`;
    case 'price_questioned': return `${plural(count, 'price', 'prices')} questioned`;
    case 'orders_to_ship': return `${plural(count, 'order', 'orders')} to ship`;
    case 'tracking_gap': return `${plural(count, 'order', 'orders')} need tracking`;
    case 'ready_to_complete': return 'All orders delivered: mark the project completed';
    default: return extra || 'Waiting for Cyndi';
  }
}
const mkNeed = (key, step, count, extra) => ({ key, step, count, text: needText(key, count, extra) });

/** The needs of a project, in display order. Closed, completed and client-less projects have none. */
export function projectNeeds(rawFacts) {
  const f = rawFacts && typeof rawFacts === 'object' ? rawFacts : {};
  if (isClosed(f) || isCompleted(f) || f.clientId === null) return [];
  const phase = String(f.phase || 'BRIEF');
  const nf = f.needsFacts || {};
  const m = f.mockups || {};
  const confirmed = !!(f.sheet && f.sheet.status === 'confirmed');
  const out = [];
  if ((phase === 'BRIEF' || phase === 'SHOWCASE') && !(f.showcase && f.showcase.published)) out.push(mkNeed('showcase_missing', 'showcase', 1));
  if (n(nf.requests) > 0) out.push(mkNeed('product_requests', 'showcase', n(nf.requests)));
  if (confirmed && n(m.todo) > 0) out.push(mkNeed('mockups_todo', 'mockups', n(m.todo)));
  if (confirmed && n(m.returned) > 0) out.push(mkNeed('mockups_returned', 'mockups', n(m.returned)));
  if (n(nf.comments) > 0) out.push(mkNeed('client_comments', 'mockups', n(nf.comments)));
  if (n(nf.toPrice) > 0) out.push(mkNeed('orders_to_price', 'order', n(nf.toPrice)));
  if (n(nf.questioned) > 0) out.push(mkNeed('price_questioned', 'order', n(nf.questioned)));
  if (n(nf.toShip) > 0) out.push(mkNeed('orders_to_ship', 'order', n(nf.toShip)));
  if (n(nf.trackingGap) > 0) out.push(mkNeed('tracking_gap', 'order', n(nf.trackingGap)));
  const o = f.orders || {};
  if (phase === 'ORDER_CONFIRMED' && n(o.open) + n(o.delivered) > 0 && n(o.open) === 0) out.push(mkNeed('ready_to_complete', 'order', 1));
  return out;
}

const SWAP = Object.freeze({ done: 'done', current: 'waiting', waiting: 'current', locked: 'locked', unavailable: 'unavailable' });

/** The staff view of one project. Never throws; unknown input is treated as an early project. */
export function adminProjectSteps(rawFacts) {
  const facts = rawFacts && typeof rawFacts === 'object' ? rawFacts : {};
  const phase = String(facts.phase || 'BRIEF');
  const base = projectSteps(facts, null);
  const closed = isClosed(facts);
  const completed = isCompleted(facts);
  const noClient = facts.clientId === null;
  const reasonOf = {};
  const steps = [{ key: 'brief', label: ADMIN_STEP_LABELS.brief, state: 'done' }];
  for (const s of base.steps) {
    const state = closed || completed ? s.state : SWAP[s.state] || s.state;
    if (s.reason) reasonOf[s.key] = s.reason;
    steps.push({ key: s.key, label: ADMIN_STEP_LABELS[s.key], state });
  }
  const stepOf = (key) => steps.find((s) => s.key === key);
  let needs = [];
  if (!closed && !completed) {
    needs = projectNeeds(facts);
    // (a) a step that owns a need is Action needed
    for (const need of needs) { const s = stepOf(need.step); if (s) s.state = 'current'; }
    // (c) every order delivered is handled by projectNeeds (ready_to_complete)
    // (b) a step the client function marks "Waiting for Cyndi" but that owns no need gets the generic need
    if (!noClient) {
      for (const s of steps) {
        if (s.state === 'current' && !needs.some((x) => x.step === s.key)) {
          const why = reasonOf[s.key] || 'Waiting for Cyndi';
          needs.push(mkNeed('step_waiting', s.key, 1, why));
        }
      }
    } else {
      for (const s of steps) if (s.state === 'current') s.state = 'locked'; // nobody to wait on: no client, no Cyndi task
    }
    const order = new Map(NEED_KEYS.map((k, i) => [k, i]));
    needs.sort((a, b) => order.get(a.key) - order.get(b.key));
  }
  const waitingOn = closed ? 'closed' : completed ? 'completed' : steps.some((s) => s.state === 'current') ? 'cyndi' : 'client';
  const badge = waitingOn === 'cyndi' ? { text: 'Action needed', tone: 'action' }
    : waitingOn === 'client' ? { text: 'Pending client', tone: 'wait' }
      : waitingOn === 'completed' ? { text: 'Completed', tone: 'done' } : { text: 'Closed', tone: 'closed' };
  let nextText;
  if (waitingOn === 'closed') nextText = 'Closed';
  else if (waitingOn === 'completed') nextText = 'Completed';
  else if (needs.length) nextText = needs[0].text + (needs.length > 1 ? ` +${needs.length - 1} more` : '');
  else if (noClient) nextText = 'No client on this project';
  else if (n(facts.priceAction) > 0) nextText = 'Final price sent, waiting for the client';
  else if (phase === 'ORDER_CONFIRMED') nextText = 'In production, nothing to do';
  else nextText = base.nextAction ? `Waiting for the client: ${lowerFirst(base.nextAction.label)}` : 'Waiting for the client';
  const firstCurrent = steps.find((s) => s.state === 'current');
  const firstWaiting = steps.find((s) => s.state === 'waiting');
  const stage = waitingOn === 'completed' ? 'Completed' : waitingOn === 'closed' ? 'Closed'
    : firstCurrent ? firstCurrent.label : firstWaiting ? firstWaiting.label : phase === 'ORDER_CONFIRMED' ? 'Orders in progress' : 'Brief';
  const progress = steps.filter((s) => s.state === 'done').length;
  return { phase, stage, steps, waitingOn, badge, needs, nextText, closed: waitingOn === 'closed', progress };
}
