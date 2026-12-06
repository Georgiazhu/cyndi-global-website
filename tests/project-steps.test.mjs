// projectSteps(): the six steps, who the project waits on and the one next action. Pure function, no database.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/project-steps.test.mjs   Every name below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STEP_KEYS, projectSteps, projectTasks } from '../functions/_lib/project-steps.js';
import { ROLE_CAPS, capsForRole } from '../functions/_lib/capabilities.js';

const ADMIN = capsForRole('client_admin');
const DESIGNER = capsForRole('client_designer');
const VIEWER = capsForRole('client_viewer');
const facts = (over = {}) => ({
  phase: 'BRIEF', status: 'active', showcase: { published: false, itemCount: 0 }, sheet: null, mockups: {}, order: false, ...over,
});
const published = { published: true, itemCount: 4 };
const draft = (lines = 2) => ({ status: 'draft', lines, units: lines * 10, revision: 1 });
const confirmed = { status: 'confirmed', lines: 3, units: 30, revision: 2 };
const states = (r) => r.steps.map((s) => s.state);

// [name, facts, expected states of showcase..invoice, waitingOn, next action label|null, next action step|null]
const TABLE = [
  ['BRIEF, no published list', facts(), ['waiting', 'locked', 'locked', 'locked', 'unavailable'], 'cyndi', null, null],
  ['SHOWCASE phase but the list is not published', facts({ phase: 'SHOWCASE' }), ['waiting', 'locked', 'locked', 'locked', 'unavailable'], 'cyndi', null, null],
  ['list published, no sheet', facts({ showcase: published }), ['current', 'locked', 'locked', 'locked', 'unavailable'], 'you', 'Pick products', 'showcase'],
  ['list published, empty draft sheet', facts({ phase: 'SHOWCASE', showcase: published, sheet: draft(0) }), ['current', 'locked', 'locked', 'locked', 'unavailable'], 'you', 'Pick products', 'showcase'],
  ['draft with lines', facts({ phase: 'SHOWCASE', showcase: published, sheet: draft(2) }), ['done', 'current', 'locked', 'locked', 'unavailable'], 'you', 'Confirm Shortlist', 'shortlist'],
  ['confirmed, mockups still pending Cyndi', facts({ phase: 'SELECTION_CONFIRMED', showcase: published, sheet: confirmed, mockups: { todo: 2 } }), ['done', 'done', 'waiting', 'locked', 'unavailable'], 'cyndi', null, null],
  ['confirmed, mockups returned', facts({ phase: 'SELECTION_CONFIRMED', showcase: published, sheet: confirmed, mockups: { returned: 1, approved: 1 } }), ['done', 'done', 'waiting', 'locked', 'unavailable'], 'cyndi', null, null],
  ['confirmed, one mockup submitted', facts({ phase: 'SELECTION_CONFIRMED', showcase: published, sheet: confirmed, mockups: { submitted: 1, todo: 1 } }), ['done', 'done', 'current', 'locked', 'unavailable'], 'you', 'Review 1 mockup', 'mockups'],
  ['confirmed, three submitted', facts({ phase: 'SELECTION_CONFIRMED', showcase: published, sheet: confirmed, mockups: { submitted: 3 } }), ['done', 'done', 'current', 'locked', 'unavailable'], 'you', 'Review 3 mockups', 'mockups'],
  ['reopened after confirm (draft with lines)', facts({ phase: 'SELECTION_CONFIRMED', showcase: published, sheet: draft(2) }), ['done', 'current', 'locked', 'locked', 'unavailable'], 'you', 'Confirm Shortlist', 'shortlist'],
  ['all mockups approved', facts({ phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: { approved: 3 } }), ['done', 'done', 'done', 'waiting', 'unavailable'], 'cyndi', null, null],
  ['phase MOCKUP_APPROVED but one mockup is not approved (counts)', facts({ phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: { approved: 2, submitted: 1 } }), ['done', 'done', 'current', 'locked', 'unavailable'], 'you', 'Review 1 mockup', 'mockups'],
  ['phase MOCKUP_APPROVED but a mockup is still with Cyndi', facts({ phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: { approved: 2, returned: 1 } }), ['done', 'done', 'waiting', 'locked', 'unavailable'], 'cyndi', null, null],
  ['phase MOCKUP_APPROVED but the project has no mockup at all', facts({ phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: {} }), ['done', 'done', 'waiting', 'locked', 'unavailable'], 'cyndi', null, null],
  ['phase MOCKUP_APPROVED, the server says Gate 2 is closed (all approved but another revision)', facts({ phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: { approved: 3 }, gate2: { ok: false, approved: 0, total: 3 } }), ['done', 'done', 'waiting', 'locked', 'unavailable'], 'cyndi', null, null],
  ['order confirmed', facts({ phase: 'ORDER_CONFIRMED', showcase: published, sheet: confirmed, order: true }), ['done', 'done', 'done', 'waiting', 'unavailable'], 'cyndi', null, null],
  ['older single-order project (status completed, phase ORDER_CONFIRMED) stays open', facts({ phase: 'ORDER_CONFIRMED', status: 'completed', showcase: published, sheet: confirmed, order: true }), ['done', 'done', 'done', 'waiting', 'unavailable'], 'cyndi', null, null],
  ['completed', facts({ phase: 'COMPLETED', status: 'completed', showcase: published, sheet: confirmed, order: true }), ['done', 'done', 'done', 'done', 'unavailable'], 'completed', null, null],
  ['cancelled early', facts({ phase: 'CANCELLED', status: 'cancelled' }), ['locked', 'locked', 'locked', 'locked', 'unavailable'], 'closed', null, null],
  ['cancelled after the Shortlist', facts({ phase: 'CANCELLED', status: 'cancelled', showcase: published, sheet: confirmed }), ['done', 'done', 'locked', 'locked', 'unavailable'], 'closed', null, null],
  ['archived', facts({ phase: 'SHOWCASE', status: 'archived', showcase: published }), ['done', 'locked', 'locked', 'locked', 'unavailable'], 'closed', null, null],
];
for (const [name, f, expected, waitingOn, label, step] of TABLE) {
  test(`steps: ${name}`, () => {
    const r = projectSteps(f, ADMIN);
    assert.deepEqual(r.steps.map((s) => s.key), STEP_KEYS);
    assert.deepEqual(states(r), expected);
    assert.equal(r.waitingOn, waitingOn);
    assert.equal(r.nextAction ? r.nextAction.label : null, label);
    assert.equal(r.nextAction ? r.nextAction.step : null, step);
    // exactly one primary action, or none with a grey explanation
    assert.equal(states(r).filter((s) => s === 'current').length, label ? 1 : 0, 'one current step at most; the Purchase order step is never current');
    if (!label && waitingOn === 'cyndi' && states(r)[3] !== 'waiting') assert.match(r.waitingText, /^Waiting for Cyndi: /);
    assert.equal(r.steps[4].state, 'unavailable');
    assert.equal(r.steps[4].reason, 'Not available yet');
  });
}
test('steps: Invoice is always greyed "Not available yet", never current or actionable', () => {
  for (const [, f] of TABLE) {
    const inv = projectSteps(f, ADMIN).steps[4];
    assert.deepEqual([inv.state, inv.canAct, inv.reason], ['unavailable', false, 'Not available yet']);
  }
});
test('steps: with orders the project says "Orders in progress", the badge reads Pending Cyndi and the Purchase order step is waiting (read only, no action) until the project is completed', () => {
  const r = projectSteps(TABLE.find((t) => t[0] === 'order confirmed')[1], ADMIN);
  assert.equal(r.waitingText, 'Orders in progress');
  assert.deepEqual(r.badge, { text: 'Pending Cyndi', tone: 'wait' });
  assert.equal(r.stage, 'Orders in progress');
  assert.deepEqual([r.steps[3].state, r.steps[3].canAct], ['waiting', false]);
  const done = projectSteps(TABLE.find((t) => t[0] === 'completed')[1], ADMIN);
  assert.deepEqual([done.stage, done.badge.text, done.steps[3].state], ['Completed', 'Completed', 'done']);
});
test('steps: a submitted mockup takes priority over mockups still pending Cyndi, and says how many are pending Cyndi', () => {
  const r = projectSteps(facts({ phase: 'SELECTION_CONFIRMED', showcase: published, sheet: confirmed, mockups: { submitted: 2, todo: 1, returned: 1 } }), ADMIN);
  assert.equal(r.waitingOn, 'you');
  assert.equal(r.nextAction.label, 'Review 2 mockups');
  assert.equal(r.nextAction.note, '2 more pending Cyndi');
});
test('steps: if the list is unpublished again after a draft exists, picking stops (Showcase waits) and a confirmed sheet is not affected', () => {
  const back = projectSteps(facts({ phase: 'SHOWCASE', showcase: { published: false, itemCount: 4 }, sheet: draft(2) }), ADMIN);
  assert.equal(back.steps[0].state, 'waiting');
  assert.equal(back.nextAction, null);
  assert.equal(back.waitingOn, 'cyndi');
  const sealed = projectSteps(facts({ phase: 'SELECTION_CONFIRMED', showcase: { published: false, itemCount: 0 }, sheet: confirmed, mockups: { todo: 1 } }), ADMIN);
  assert.deepEqual(states(sealed).slice(0, 3), ['done', 'done', 'waiting']);
});
test('steps: stage names the step the project is at, stage and waiting-on stay separate', () => {
  assert.equal(projectSteps(facts(), ADMIN).stage, 'Showcase');
  assert.equal(projectSteps(facts({ showcase: published }), ADMIN).stage, 'Showcase');
  assert.equal(projectSteps(facts({ phase: 'SHOWCASE', showcase: published, sheet: draft() }), ADMIN).stage, 'Shortlist');
  assert.equal(projectSteps(facts({ phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: { approved: 3 } }), ADMIN).stage, 'Purchase order');
  assert.equal(projectSteps(facts({ phase: 'ORDER_CONFIRMED', showcase: published, sheet: confirmed, order: true }), ADMIN).stage, 'Orders in progress');
  assert.equal(projectSteps(facts({ phase: 'COMPLETED', status: 'completed' }), ADMIN).stage, 'Completed');
});
test('steps: progress counts done steps plus half for the current one', () => {
  assert.equal(projectSteps(facts(), ADMIN).progress, 0);
  assert.equal(projectSteps(facts({ showcase: published }), ADMIN).progress, 0.5);
  assert.equal(projectSteps(facts({ phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: { approved: 3 } }), ADMIN).progress, 3);
  assert.equal(projectSteps(facts({ phase: 'COMPLETED', status: 'completed' }), ADMIN).progress, 4);
});
test('steps: roles - the same state, but canAct and the reason follow the capability (designer edits, only the admin submits)', () => {
  const pick = facts({ showcase: published });
  const shortlist = facts({ phase: 'SHOWCASE', showcase: published, sheet: draft() });
  const mockups = facts({ phase: 'SELECTION_CONFIRMED', showcase: published, sheet: confirmed, mockups: { submitted: 1 } });
  const order = facts({ phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: { approved: 3 } });
  const act = (f, caps) => projectSteps(f, caps).nextAction;
  assert.equal(act(pick, ADMIN).canAct, true);
  assert.equal(act(pick, DESIGNER).canAct, true, 'designer: selection.edit');
  assert.equal(act(pick, VIEWER).canAct, false);
  assert.match(act(shortlist, DESIGNER).reason, /Only your company admin can submit the Shortlist/);
  assert.equal(act(shortlist, DESIGNER).canAct, false);
  assert.equal(act(shortlist, ADMIN).canAct, true);
  assert.equal(act(mockups, DESIGNER).canAct, false);
  assert.equal(act(order, DESIGNER), null, 'after Gate 2 nobody has an ordering action');
  assert.equal(act(order, ADMIN), null);
  // the state itself does not change with the role
  for (const f of [pick, shortlist, mockups, order]) assert.deepEqual(states(projectSteps(f, VIEWER)), states(projectSteps(f, ADMIN)));
  // the step flag matches the next action
  const v = projectSteps(shortlist, VIEWER);
  assert.equal(v.steps[1].canAct, false);
  assert.ok(v.steps[1].reason);
  assert.equal(projectSteps(shortlist, null).nextAction.canAct, false, 'unknown capabilities: nothing is actionable');
});
test('steps: mockup counts appear in text only for a role with mockup.view', () => {
  const f = facts({ phase: 'SELECTION_CONFIRMED', showcase: published, sheet: confirmed, mockups: { submitted: 2, todo: 1 } });
  assert.equal(projectSteps(f, ADMIN).nextAction.label, 'Review 2 mockups');
  const viewer = projectSteps(f, VIEWER);
  assert.equal(viewer.nextAction.label, 'Review mockups');
  assert.equal(viewer.nextAction.note, undefined);
  assert.equal(viewer.steps[2].state, 'current', 'the status itself is still visible');
});
test('steps: junk facts are an early project, never an exception', () => {
  for (const f of [undefined, null, 'x', {}, { phase: 'NOPE' }, { sheet: 5, mockups: 7, showcase: 'yes' }]) {
    const r = projectSteps(f, ADMIN);
    assert.equal(r.steps.length, 5);
    assert.ok(['you', 'cyndi', 'completed', 'closed'].includes(r.waitingOn));
  }
});
test('tasks: one task per project from its next action, only when the caller may do it', () => {
  const mk = (f, caps) => ({ projectNo: 'PRJ-26-001', title: 'Kit', ...projectSteps(f, caps) });
  const review = facts({ phase: 'SELECTION_CONFIRMED', showcase: published, sheet: confirmed, mockups: { submitted: 3 } });
  assert.deepEqual(projectTasks(mk(review, ADMIN)), [{ type: 'review_mockups', label: 'Review 3 mockups', step: 'mockups', projectNo: 'PRJ-26-001', title: 'Kit' }]);
  assert.deepEqual(projectTasks(mk(review, DESIGNER)), [], 'a designer cannot approve');
  assert.deepEqual(projectTasks(mk(facts(), ADMIN)), [], 'waiting for Cyndi: no task');
  assert.equal(projectTasks(mk(facts({ showcase: published }), DESIGNER))[0].type, 'pick');
  assert.equal(projectTasks(mk(facts({ phase: 'SHOWCASE', showcase: published, sheet: draft() }), ADMIN))[0].type, 'confirm_shortlist');
  for (const f of [facts({ phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: { approved: 3 } }), facts({ phase: 'ORDER_CONFIRMED', showcase: published, sheet: confirmed, order: true })]) {
    assert.deepEqual(projectTasks(mk(f, ADMIN)), [], 'no attention card for ordering');
  }
  assert.deepEqual(projectTasks(null), []);
});
test('capabilities: nobody has project.create any more and the designer has selection.edit', () => {
  for (const [role, caps] of Object.entries(ROLE_CAPS)) assert.ok(!caps.includes('project.create'), role);
  assert.ok(ROLE_CAPS.client_designer.includes('selection.edit'));
  assert.ok(!ROLE_CAPS.client_designer.includes('selection.confirm'));
});
test('steps: Gate 2 not met greys the Purchase order step with "Not yet"', () => {
  const r = projectSteps(facts({ phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: { approved: 2, submitted: 1 } }), ADMIN);
  const order = r.steps.find((s) => s.key === 'order');
  assert.equal(order.state, 'locked'); assert.equal(order.reason, 'Not yet'); assert.equal(order.canAct, false);
  assert.equal(r.nextAction.step, 'mockups'); assert.equal(r.badge.text, 'Action needed');
  const ok = projectSteps(facts({ phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: { approved: 3 }, gate2: { ok: true, approved: 3, total: 3 } }), ADMIN);
  const o = ok.steps.find((s) => s.key === 'order');
  assert.equal(o.state, 'waiting'); assert.equal(o.canAct, false);
  assert.equal(o.reason, 'Cyndi Global will arrange the purchase order with you.');
  assert.equal(ok.waitingOn, 'cyndi'); assert.equal(ok.nextAction, null); assert.equal(ok.badge.text, 'Pending Cyndi');
  assert.equal(ok.waitingText, 'Cyndi Global will arrange the purchase order with you.');
});
test('steps: after Gate 2 the Purchase order step is Pending Cyndi for every role, never Action needed; with orders it reads Orders in progress', () => {
  const approved = facts({ phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: { approved: 3 } });
  const ordered = facts({ phase: 'ORDER_CONFIRMED', showcase: published, sheet: confirmed, order: true });
  for (const caps of [ADMIN, DESIGNER, VIEWER, null]) {
    for (const f of [approved, ordered]) {
      const r = projectSteps(f, caps);
      const o = r.steps.find((s) => s.key === 'order');
      assert.equal(o.state, 'waiting'); assert.equal(o.canAct, false);
      assert.equal(r.waitingOn, 'cyndi'); assert.equal(r.badge.text, 'Pending Cyndi'); assert.equal(r.badge.tone, 'wait');
      assert.equal(r.nextAction, null);
      assert.ok(!r.steps.some((s) => s.state === 'current'));
    }
    assert.equal(projectSteps(approved, caps).steps[3].reason, 'Cyndi Global will arrange the purchase order with you.');
    assert.equal(projectSteps(ordered, caps).steps[3].reason, 'Orders in progress');
    assert.equal(projectSteps(ordered, caps).waitingText, 'Orders in progress');
  }
  // completed stays completed, the order step done
  const done = projectSteps(facts({ phase: 'COMPLETED', status: 'completed', showcase: published, sheet: confirmed, order: true }), ADMIN);
  assert.equal(done.waitingOn, 'completed'); assert.equal(done.steps[3].state, 'done');
});
test('steps: five client steps, Brief is not one of them; an unpublished Showcase is the first step, pending Cyndi', () => {
  const r = projectSteps(facts(), ADMIN);
  assert.deepEqual(r.steps.map((s) => s.label), ['Showcase', 'Shortlist', 'Mockups', 'Purchase order', 'Invoice']);
  assert.equal(r.steps.some((s) => s.key === 'brief'), false);
  assert.deepEqual([r.steps[0].key, r.steps[0].state, r.badge.text], ['showcase', 'waiting', 'Pending Cyndi']);
  assert.ok(r.progress <= 5);
});
