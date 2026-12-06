// adminProjectSteps(): the six steps, the Cyndi needs and "Waiting on" for the staff views. Pure, no database.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-project-steps.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ADMIN_STEP_KEYS, NEED_KEYS, OPEN_PROJECT_SQL, adminProjectSteps, isClosed, isCompleted } from '../functions/_lib/admin-project-steps.js';

const F = (over = {}) => ({
  phase: 'BRIEF', status: 'active', clientId: 7, showcase: { published: false, itemCount: 0 }, sheet: null,
  mockups: { todo: 0, submitted: 0, returned: 0, approved: 0, picked: 0, void: 0 }, order: false, priceAction: 0, pricePending: 0,
  orders: { open: 0, delivered: 0 }, needsFacts: { requests: 0, comments: 0, toPrice: 0, questioned: 0, toShip: 0, trackingGap: 0 }, ...over,
});
const states = (v) => v.steps.map((s) => s.state);
const nf = (over) => ({ requests: 0, comments: 0, toPrice: 0, questioned: 0, toShip: 0, trackingGap: 0, ...over });
const sheet = (status = 'confirmed', lines = 2) => ({ status, lines, revision: 1 });

test('six steps: Brief first, the client keys after it, Invoice always unavailable', () => {
  const v = adminProjectSteps(F());
  assert.deepEqual(v.steps.map((s) => s.key), ADMIN_STEP_KEYS);
  assert.equal(v.steps[0].state, 'done');
  assert.equal(v.steps[5].state, 'unavailable');
});

test('row 1: no Showcase list yet -> Showcase is Action needed, one need showcase_missing, the pill is amber', () => {
  const v = adminProjectSteps(F());
  assert.equal(v.steps[1].state, 'current');
  assert.deepEqual(v.needs.map((x) => x.key), ['showcase_missing']);
  assert.equal(v.waitingOn, 'cyndi');
  assert.equal(v.badge.text, 'Action needed');
});

test('row 2: sheet confirmed and no mockup rows -> Mockups amber through the generic need, pill amber', () => {
  const v = adminProjectSteps(F({ phase: 'SELECTION_CONFIRMED', showcase: { published: true, itemCount: 2 }, sheet: sheet() }));
  assert.equal(v.steps.find((s) => s.key === 'mockups').state, 'current');
  assert.deepEqual(v.needs.map((x) => [x.key, x.step]), [['step_waiting', 'mockups']]);
  assert.match(v.needs[0].text, /Waiting for Cyndi: preparing your mockups/);
  assert.equal(v.waitingOn, 'cyndi');
});

test('row 2b: a reopened draft with no published list (phase after Gate 1) -> Showcase amber via step_waiting', () => {
  const v = adminProjectSteps(F({ phase: 'SELECTION_CONFIRMED', sheet: sheet('draft', 1) }));
  assert.equal(v.steps[1].state, 'current');
  assert.deepEqual(v.needs.map((x) => x.key), ['step_waiting']);
  assert.match(v.needs[0].text, /preparing your showcase/);
});

test('row 3: ORDER_CONFIRMED and every order delivered -> Order amber through ready_to_complete', () => {
  const v = adminProjectSteps(F({ phase: 'ORDER_CONFIRMED', order: true, showcase: { published: true }, sheet: sheet(), orders: { open: 0, delivered: 2 } }));
  assert.equal(v.steps.find((s) => s.key === 'order').state, 'current');
  assert.deepEqual(v.needs.map((x) => x.key), ['ready_to_complete']);
  assert.equal(v.waitingOn, 'cyndi');
});

test('row 4: ORDER_CONFIRMED, one order processing with a shipment, nothing to price -> Order blue, pill blue, "In production, nothing to do"', () => {
  const v = adminProjectSteps(F({ phase: 'ORDER_CONFIRMED', order: true, showcase: { published: true }, sheet: sheet(), orders: { open: 1, delivered: 0 } }));
  assert.equal(v.steps.find((s) => s.key === 'order').state, 'waiting');
  assert.deepEqual(v.needs, []);
  assert.equal(v.waitingOn, 'client');
  assert.equal(v.badge.text, 'Pending client');
  assert.equal(v.nextText, 'In production, nothing to do');
});

test('row 4b: an offered final price waits for the client', () => {
  const v = adminProjectSteps(F({ phase: 'ORDER_CONFIRMED', order: true, showcase: { published: true }, sheet: sheet(), orders: { open: 1, delivered: 0 }, priceAction: 1 }));
  assert.equal(v.waitingOn, 'client');
  assert.equal(v.nextText, 'Final price sent, waiting for the client');
});

test('row 5: a pending request and a returned mockup -> Showcase and Mockups both amber, requests first in the one-line text', () => {
  const v = adminProjectSteps(F({
    phase: 'SELECTION_CONFIRMED', showcase: { published: true }, sheet: sheet(), mockups: { todo: 0, submitted: 1, returned: 1, approved: 0, picked: 0 }, needsFacts: nf({ requests: 2 }),
  }));
  assert.equal(v.steps.find((s) => s.key === 'showcase').state, 'current');
  assert.equal(v.steps.find((s) => s.key === 'mockups').state, 'current');
  assert.deepEqual(v.needs.map((x) => x.key), ['product_requests', 'mockups_returned']);
  assert.equal(v.nextText, '2 product requests +1 more');
});

test('row 6: closed and completed projects carry no needs and no amber step', () => {
  const closed = adminProjectSteps(F({ phase: 'CANCELLED', needsFacts: nf({ requests: 3 }) }));
  assert.deepEqual(closed.needs, []); assert.equal(closed.waitingOn, 'closed'); assert.equal(closed.badge.text, 'Closed');
  const done = adminProjectSteps(F({ phase: 'COMPLETED', needsFacts: nf({ toPrice: 1 }) }));
  assert.deepEqual(done.needs, []); assert.equal(done.waitingOn, 'completed'); assert.equal(done.badge.text, 'Completed');
  for (const v of [closed, done]) assert.ok(!states(v).includes('current'));
});

test('waiting on the client: the client is picking products; the pill is blue and says what the client does', () => {
  const v = adminProjectSteps(F({ phase: 'SHOWCASE', showcase: { published: true, itemCount: 3 } }));
  assert.equal(v.waitingOn, 'client');
  assert.equal(v.steps.find((s) => s.key === 'showcase').state, 'waiting');
  assert.equal(v.nextText, 'Waiting for the client: pick products');
  assert.equal(v.stage, 'Showcase');
});

test('a project without a client has no needs and no amber step; it is listed as waiting on nobody Cyndi can serve', () => {
  const v = adminProjectSteps(F({ clientId: null, needsFacts: nf({ requests: 1 }) }));
  assert.deepEqual(v.needs, []);
  assert.ok(!states(v).includes('current'));
  assert.equal(v.nextText, 'No client on this project');
});

test('every need row of a card maps to a step and to exactly one key', () => {
  const v = adminProjectSteps(F({
    phase: 'ORDER_CONFIRMED', order: true, showcase: { published: true }, sheet: sheet(), orders: { open: 5, delivered: 0 },
    mockups: { todo: 0, submitted: 0, returned: 0, approved: 2, picked: 0 }, needsFacts: nf({ comments: 1, toPrice: 1, questioned: 1, toShip: 1, trackingGap: 1 }),
  }));
  assert.deepEqual(v.needs.map((x) => x.key), ['client_comments', 'orders_to_price', 'price_questioned', 'orders_to_ship', 'tracking_gap']);
  assert.ok(v.needs.every((x) => NEED_KEYS.includes(x.key)));
});

// table-driven: "the pill is amber iff a dot is amber", needs exist for every amber dot, and isClosed/isCompleted equal OPEN_PROJECT_SQL
const PHASES = ['BRIEF', 'SHOWCASE', 'SELECTION_CONFIRMED', 'MOCKUP_APPROVED', 'ORDER_CONFIRMED', 'COMPLETED', 'CANCELLED', null];
const STATUSES = ['active', 'completed', 'cancelled', 'archived', null];
test('table: over every phase, status and fact combination exactly one Waiting on, amber pill iff an amber dot, a need for every amber dot', () => {
  const sheets = [null, sheet('draft', 1), sheet('confirmed', 2)];
  const mocks = [{}, { todo: 1 }, { submitted: 1 }, { returned: 1 }, { approved: 2 }, { todo: 1, approved: 1 }];
  let n = 0;
  for (const phase of PHASES) for (const status of STATUSES) for (const published of [false, true]) for (const s of sheets) for (const m of mocks) for (const orders of [{ open: 0, delivered: 0 }, { open: 1, delivered: 0 }, { open: 0, delivered: 1 }]) for (const priceAction of [0, 1]) {
    const facts = F({ phase, status, showcase: { published }, sheet: s, mockups: { todo: 0, submitted: 0, returned: 0, approved: 0, picked: 0, ...m }, orders, order: orders.open + orders.delivered > 0, priceAction });
    const v = adminProjectSteps(facts);
    n += 1;
    assert.ok(['cyndi', 'client', 'completed', 'closed'].includes(v.waitingOn));
    const amber = v.steps.filter((x) => x.state === 'current');
    assert.equal(v.waitingOn === 'cyndi', amber.length > 0, JSON.stringify(facts));
    for (const x of amber) assert.ok(v.needs.some((nd) => nd.step === x.key), `amber ${x.key} without a need: ${JSON.stringify(facts)}`);
    if (v.waitingOn === 'closed' || v.waitingOn === 'completed') assert.deepEqual(v.needs, []);
    assert.equal(v.waitingOn === 'closed', isClosed(facts));
    assert.equal(v.waitingOn === 'completed', isCompleted(facts));
  }
  assert.ok(n > 1000);
});
test('table: OPEN_PROJECT_SQL selects exactly the projects that are neither closed nor completed', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE client_projects (project_no TEXT, phase TEXT, status TEXT)');
  let i = 0;
  const all = [];
  for (const phase of PHASES) for (const status of STATUSES) { const no = `P${i++}`; db.prepare('INSERT INTO client_projects VALUES (?, ?, ?)').run(no, phase, status); all.push([no, phase, status]); }
  const open = new Set(db.prepare(`SELECT p.project_no FROM client_projects p WHERE ${OPEN_PROJECT_SQL}`).all().map((r) => r.project_no));
  for (const [no, phase, status] of all) {
    const facts = { phase: phase || 'BRIEF', status: status || '' };
    assert.equal(open.has(no), !isClosed(facts) && !isCompleted(facts), `${phase} / ${status}`);
  }
});
