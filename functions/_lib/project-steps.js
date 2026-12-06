// The five steps of a client project (Brief is not a client step: Cyndi creates the project, so the client flow starts at Showcase), who the project waits on, and the one next action. PURE: no database, no clock.
//
//   projectSteps(facts, caps) -> { phase, stage, steps[5], waitingOn, badge, nextAction, waitingText, progress, closed }
//   projectTasks(project)     -> the dashboard tasks of one project (at most one), already filtered by what the caller may do
//
// facts: { phase, status, showcase: { published, itemCount }, sheet: { status, lines, revision } | null,
//          mockups: { todo, submitted, returned, approved, picked (submitted ones with a picked option), void }, order: boolean }
// caps: a Set of the caller's capabilities (null = unknown: nothing is actionable).
// The project list, the project page, the Dashboard tasks and the stepper all call this one function, so they cannot disagree.
//
// Step states: done (viewable) | current (the client can act now) | waiting (pending Cyndi, greyed) | locked (not open yet, greyed)
//              | unavailable (Invoice only, greyed). `canAct` says whether THIS caller may use the step's action; the server still
//              checks every action itself.

export const STEP_KEYS = Object.freeze(['showcase', 'shortlist', 'mockups', 'order', 'invoice']);
export const STEP_LABELS = Object.freeze({
  showcase: 'Showcase', shortlist: 'Shortlist', mockups: 'Mockups', order: 'Purchase order', invoice: 'Invoice',
});
// Capability each step's action needs.
const STEP_CAP = Object.freeze({ showcase: 'selection.edit', shortlist: 'selection.confirm', mockups: 'mockup.approve', order: 'order.confirm' });
export const WAITING_ON = Object.freeze(['you', 'cyndi', 'completed', 'closed']);

const WAIT = 'Waiting for Cyndi: ';
const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const hasCap = (caps, c) => !!caps && typeof caps.has === 'function' && caps.has(c);
const plural = (k, one, many) => `${k} ${k === 1 ? one : many}`;

function isClosedStatus(facts) {
  const s = String(facts.status || '');
  return facts.phase === 'CANCELLED' || s === 'cancelled' || s === 'archived';
}

/** Compute the stepper and the next action of one project. Never throws; unknown input is treated as an early project. */
export function projectSteps(rawFacts, caps = null) {
  const facts = rawFacts && typeof rawFacts === 'object' ? rawFacts : {};
  const phase = String(facts.phase || 'BRIEF');
  const published = !!(facts.showcase && facts.showcase.published);
  const sheet = facts.sheet && typeof facts.sheet === 'object' ? facts.sheet : null;
  const sheetStatus = sheet ? sheet.status : null;
  const lines = sheet ? n(sheet.lines) : 0;
  const m = facts.mockups && typeof facts.mockups === 'object' ? facts.mockups : {};
  const todo = n(m.todo), submitted = n(m.submitted), returned = n(m.returned), approved = n(m.approved);
  const withCyndi = todo + returned;
  // Gate 2, the same condition the server checks when an order is placed. The server sends it as facts.gate2 ({ ok }); without it the
  // counts decide (a live mockup that is not approved, or none at all, keeps the order step closed).
  const live = todo + submitted + returned + approved;
  const gateOpen = facts.gate2 && typeof facts.gate2 === 'object' ? facts.gate2.ok === true : (sheetStatus === 'confirmed' && live > 0 && approved === live);
  const countsVisible = hasCap(caps, 'mockup.view');

  const state = { showcase: 'locked', shortlist: 'locked', mockups: 'locked', order: 'locked', invoice: 'unavailable' };
  const reason = { invoice: 'Not available yet' };
  let waitingOn = 'you';
  let next = null; // { label, step }
  let waitingText = '';
  const closed = isClosedStatus(facts);

  const mockupsFromCyndi = (extra) => {
    state.mockups = 'waiting';
    reason.mockups = WAIT + 'preparing your mockups';
    waitingOn = 'cyndi';
    waitingText = WAIT + 'preparing your mockups' + (extra || '');
  };

  if (closed) {
    // Everything stays viewable, nothing is actionable. A step is "done" only where the project actually got that far.
    waitingOn = 'closed';
    state.showcase = published || lines > 0 ? 'done' : 'locked';
    state.shortlist = sheetStatus === 'confirmed' ? 'done' : 'locked';
    state.mockups = approved > 0 ? 'done' : 'locked';
    state.order = facts.order ? 'done' : 'locked';
  } else if (phase === 'COMPLETED' || (facts.status === 'completed' && phase !== 'ORDER_CONFIRMED')) {
    // (An older project that was closed by its single order keeps status completed with phase ORDER_CONFIRMED: it stays open until closed by hand.)
    for (const k of ['showcase', 'shortlist', 'mockups', 'order']) state[k] = 'done';
    waitingOn = 'completed';
  } else if (phase === 'ORDER_CONFIRMED') {
    // Several orders (batches) are possible: the Purchase order step stays current, for placing more orders and for closing the project by hand.
    for (const k of ['showcase', 'shortlist', 'mockups']) state[k] = 'done';
    state.order = 'current';
    if (n(facts.priceAction) > 0) {
      // A final price waits for the client admin to accept (or question) it.
      waitingOn = 'you';
      next = { label: 'Accept final price', step: 'order' };
    } else if (n(facts.pricePending) > 0) {
      waitingOn = 'cyndi';
      waitingText = WAIT + 'confirming the final price';
    } else {
      waitingOn = 'cyndi';
      waitingText = WAIT + 'producing your orders';
    }
  } else if (phase === 'MOCKUP_APPROVED' && gateOpen) {
    for (const k of ['showcase', 'shortlist', 'mockups']) state[k] = 'done';
    state.order = 'current';
    next = { label: 'Confirm order', step: 'order' };
  } else if ((phase === 'SELECTION_CONFIRMED' || phase === 'MOCKUP_APPROVED') && sheetStatus !== 'draft') {
    // (MOCKUP_APPROVED with Gate 2 not met, e.g. a mockup is not approved: the project is still at the mockup step.)
    state.showcase = 'done'; state.shortlist = 'done';
    if (submitted > 0) {
      state.mockups = 'current';
      // Gate 2 needs every design APPROVED; a pick alone is not enough. Picks exist -> "Approve N designs"; nothing picked yet -> "Pick and approve N designs".
      const picked = Math.min(n(m.picked), submitted);
      const notes = [];
      if (picked > 0) {
        next = { label: countsVisible ? `Approve ${plural(picked, 'design', 'designs')}` : 'Review mockups', step: 'mockups' };
        if (countsVisible && submitted > picked) notes.push(`${submitted - picked} still to pick`);
      } else {
        next = { label: countsVisible ? `Pick and approve ${plural(submitted, 'design', 'designs')}` : 'Review mockups', step: 'mockups' };
      }
      if (countsVisible && withCyndi > 0) notes.push(`${withCyndi} more pending Cyndi`);
      if (notes.length) next.note = notes.join(' · ');
    } else {
      mockupsFromCyndi();
    }
  } else if (!published) {
    // BRIEF, or SHOWCASE whose list was unpublished again (also SELECTION_CONFIRMED with a reopened draft but no list): picking is off.
    state.showcase = 'waiting';
    reason.showcase = WAIT + 'preparing your showcase';
    reason.shortlist = 'Opens after you pick products';
    reason.mockups = 'Opens after your Shortlist is submitted';
    reason.order = 'Opens after your mockups are approved';
    waitingOn = 'cyndi';
    waitingText = WAIT + 'preparing your showcase';
  } else if (lines > 0) {
    state.showcase = 'done'; state.shortlist = 'current';
    next = { label: 'Confirm Shortlist', step: 'shortlist' };
  } else {
    state.showcase = 'current';
    next = { label: 'Pick products', step: 'showcase' };
  }
  if (state.shortlist === 'locked' && !reason.shortlist) reason.shortlist = 'Opens after you pick products';
  if (state.mockups === 'locked' && !reason.mockups) reason.mockups = 'Opens after your Shortlist is submitted';
  if (state.order === 'locked' && !reason.order) reason.order = phase === 'MOCKUP_APPROVED' ? 'Not yet' : 'Opens after your mockups are approved';

  const steps = STEP_KEYS.map((key) => {
    const st = state[key];
    const cap = STEP_CAP[key];
    const out = { key, label: STEP_LABELS[key], state: st, canAct: st === 'current' && !!cap && hasCap(caps, cap) };
    if (reason[key] && st !== 'done' && st !== 'current') out.reason = reason[key];
    if (st === 'current' && cap && !out.canAct) out.reason = noPermission(key);
    return out;
  });

  let nextAction = null;
  if (next) {
    const cap = STEP_CAP[next.step];
    const canAct = !!cap && hasCap(caps, cap);
    nextAction = { label: next.label, step: next.step, canAct };
    if (next.note) nextAction.note = next.note;
    if (!canAct) nextAction.reason = noPermission(next.step);
  }

  const done = steps.filter((s) => s.state === 'done').length;
  const progress = Math.min(5, done + (steps.some((s) => s.state === 'current') ? 0.5 : 0));
  const active = steps.find((s) => s.state === 'current' || s.state === 'waiting');
  const stage = waitingOn === 'completed' ? 'Completed' : waitingOn === 'closed' ? 'Closed'
    : phase === 'ORDER_CONFIRMED' ? 'Orders in progress' : active ? active.label : 'Showcase';
  const badge = waitingOn === 'you' ? { text: 'Action needed', tone: 'action' }
    : waitingOn === 'cyndi' ? { text: 'Pending Cyndi', tone: 'wait' }
      : waitingOn === 'completed' ? { text: 'Completed', tone: 'done' } : { text: 'Closed', tone: 'closed' };
  return { phase, stage, steps, waitingOn, badge, nextAction, waitingText, progress, closed };
}

function noPermission(step) {
  return step === 'shortlist' ? 'Only your company admin can submit the Shortlist'
    : step === 'mockups' ? 'Only your company admin can approve mockups'
      : step === 'order' ? 'Only your company admin can confirm the order'
        : 'You can view this step; picking products needs edit access';
}

/**
 * The Dashboard task of one project: the next action, only when this caller may do it. One task per project and type
 * (a project has exactly one next action, so mockups of one project are already one "Review N mockups" task).
 */
export function projectTasks(project) {
  const a = project && project.nextAction;
  if (!a || !a.canAct) return [];
  const type = a.step === 'showcase' ? 'pick' : a.step === 'shortlist' ? 'confirm_shortlist' : a.step === 'mockups' ? 'review_mockups' : 'confirm_order';
  return [{ type, label: a.label, step: a.step, projectNo: project.projectNo, title: project.title }];
}
