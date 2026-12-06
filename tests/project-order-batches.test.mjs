// Several purchase orders per project (batches of the confirmed Shortlist) and the manual "Mark project as completed".
// Same stand-in database, roles and cookies as tests/legacy-gates.test.mjs. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/project-order-batches.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reopenSheet } from '../functions/_lib/selection.js';
import { capsForRole } from '../functions/_lib/capabilities.js';
import { adminCreateOrderForClient, mutateDashboard } from '../functions/_lib/dashboard.js';
import { getProjectOrders } from '../functions/_lib/project-orders.js';
import { listClientProjects } from '../functions/_lib/project-overview.js';
import { loadAllocation } from '../functions/_lib/order-allocation.js';
import * as dash from '../functions/api/portal/dashboard.js';
import * as adminProjects from '../functions/api/admin/projects.js';
import { ADMIN_A, CLIENT_A, count, mockupIds, png, rows } from './helpers/mockup-fixture.mjs';
import { formOf, httpWorld, jsonOf } from './helpers/mockup-http-fixture.mjs';
import * as cApprove from '../functions/api/client/mockups/[id]/approve.js';
import * as aFiles from '../functions/api/admin/mockups/[id]/files.js';
import * as aSubmit from '../functions/api/admin/mockups/[id]/submit.js';
const DASH = '/api/portal/dashboard/';
async function world() {
  const w = await httpWorld();
  w.post = (who, body, envOver) => w.call(dash.onRequestPost, DASH, { cookie: w.cookies[who], method: 'POST', body, envOver });
  // Cyndi's "Create order for client" is the only way to make an order; `who` is kept for the call sites and ignored.
  w.order = (items, _who, envOver) => w.call(adminProjects.onRequestPost, '/api/admin/projects', { cookie: w.cookies.cyndi, method: 'POST', body: { action: 'createOrderForClient', projectNo: w.projectNo, ...(items === undefined ? {} : { items }) }, envOver });
  w.complete = (who = 'admin') => w.post(who, { action: 'completeProject', projectNo: w.projectNo });
  w.admin = (body) => w.call(adminProjects.onRequestPost, '/api/admin/projects', { cookie: w.cookies.cyndi, method: 'POST', body: { projectNo: w.projectNo, ...body } });
  w.approveAll = async () => {
    for (const id of Object.values(mockupIds(w))) {
      const up = await w.call(aFiles.onRequestPost, `/api/admin/mockups/${id}/files`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) }, form: formOf(png(id)) });
      assert.equal(up.status, 201);
      const sub = await w.call(aSubmit.onRequestPost, `/api/admin/mockups/${id}/submit`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) } });
      const { mockup } = await jsonOf(sub);
      const ok = await w.call(cApprove.onRequestPost, `/api/client/mockups/${id}/approve`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(id) }, body: { round: mockup.round, contentHash: mockup.contentHash } });
      assert.equal(ok.status, 200);
    }
  };
  w.phase = () => w.sqlite.prepare('SELECT phase FROM client_projects WHERE project_no = ?').get(w.projectNo).phase;
  w.orders = () => rows(w.sqlite, "SELECT * FROM orders WHERE project_no = ? AND order_no LIKE 'ORD-%' ORDER BY order_no", w.projectNo);
  w.lines = () => rows(w.sqlite, 'SELECT line_no, qty FROM selection_sheet_lines WHERE project_no = ? ORDER BY line_no', w.projectNo).map((r) => ({ lineNo: Number(r.line_no), qty: Number(r.qty) }));
  return w;
}
const remaining = async (w) => (await loadAllocation(w.db, w.projectNo)).map((a) => a.remaining);
const codeOf = async (res) => (await jsonOf(res)).code;

test('a project takes several orders: each is a batch of the confirmed Shortlist, numbers follow -01, -02, the phase moves once and the project stays open', async () => {
  const w = await world();
  await w.approveAll();
  const [l1, l2, l3, l4] = w.lines();
  assert.deepEqual(w.lines().map((l) => l.qty), [10, 5, 3, 2]);
  const a = await w.order([{ lineNo: l1.lineNo, qty: 4 }, { lineNo: l3.lineNo, qty: 3 }]);
  assert.equal(a.status, 200, JSON.stringify(await jsonOf(a.clone ? a.clone() : a)));
  assert.deepEqual(await remaining(w), [6, 5, 0, 2]);
  assert.equal(w.phase(), 'ORDER_CONFIRMED');
  const b = await jsonOf(await w.order([{ lineNo: l1.lineNo, qty: 6 }, { lineNo: l2.lineNo, qty: 1 }, { lineNo: l4.lineNo, qty: 0 }]));
  assert.match(b.orderNo, /-02$/); assert.equal(b.pieces, 7);
  assert.deepEqual(await remaining(w), [0, 4, 0, 2]);
  const items = (n) => JSON.parse(w.orders()[n].items_json).map((i) => [i.lineNo, i.quantity]);
  assert.deepEqual(items(0), [[l1.lineNo, 4], [l3.lineNo, 3]]);
  assert.deepEqual(items(1), [[l1.lineNo, 6], [l2.lineNo, 1]]);
  assert.equal(w.orders()[0].item_count, 7); assert.equal(w.orders()[0].total, 4 * 38 + 3 * 20);
  // no items = everything that is left, at the same tier prices
  const c = await jsonOf(await w.order());
  assert.match(c.orderNo, /-03$/); assert.equal(c.pieces, 6);
  assert.deepEqual(await remaining(w), [0, 0, 0, 0]);
  assert.equal((await w.order()).status, 409);
  // the project is open: phase ORDER_CONFIRMED, status unchanged, one phase audit row, one audit row per order
  const p = w.sqlite.prepare('SELECT phase, status FROM client_projects WHERE project_no = ?').get(w.projectNo);
  assert.deepEqual({ ...p }, { phase: 'ORDER_CONFIRMED', status: 'active' });
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%ORDER_CONFIRMED%'"), 1);
  const audit = rows(w.sqlite, "SELECT * FROM audit_log WHERE action = 'order.create_on_behalf' ORDER BY id");
  assert.equal(audit.length, 3);
  assert.deepEqual(JSON.parse(audit[0].after_json).batch, [{ lineNo: l1.lineNo, qty: 4 }, { lineNo: l3.lineNo, qty: 3 }]);
  assert.equal(JSON.parse(audit[1].before_json).phase, 'ORDER_CONFIRMED');
  // the selection stays locked once an order exists
  await assert.rejects(reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A }), (e) => e.code === 'ORDER_EXISTS');
});

test('a batch never takes more than what is left; bad batches are refused with a stable code and write nothing; a cancelled order gives its pieces back', async () => {
  const w = await world();
  await w.approveAll();
  const [l1, l2] = w.lines();
  assert.equal((await w.order([{ lineNo: l1.lineNo, qty: 8 }])).status, 200);
  const snap = () => JSON.stringify([w.orders().length, count(w.sqlite, 'audit_log', '1 = 1')]);
  const before = snap();
  let res = await w.order([{ lineNo: l1.lineNo, qty: 3 }]);
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'OVER_ORDERED');
  for (const [items, code] of [[[{ lineNo: 9999, qty: 1 }], 'UNKNOWN_LINE'], [[{ lineNo: l1.lineNo, qty: 1 }, { lineNo: l1.lineNo, qty: 1 }], 'UNKNOWN_LINE'],
    [[{ lineNo: l1.lineNo, qty: 0.5 }], 'BAD_QUANTITY'], [[{ lineNo: l1.lineNo, qty: -2 }], 'BAD_QUANTITY'], [[{ lineNo: l1.lineNo, qty: '1' }], 'BAD_QUANTITY'],
    [[{ lineNo: l2.lineNo, qty: 0 }], 'BAD_QUANTITY'], [[], 'BAD_QUANTITY'], ['all', 'BAD_QUANTITY']]) {
    res = await w.order(items);
    assert.equal(await codeOf(res), code, JSON.stringify(items));
    assert.ok(res.status === 400 || res.status === 409);
  }
  assert.equal(snap(), before);
  // cancelling order 1 returns its 8 pieces
  w.sqlite.prepare("UPDATE orders SET status = 'cancelled' WHERE order_no = ?").run(w.orders()[0].order_no);
  assert.deepEqual(await remaining(w), [10, 5, 3, 2]);
  const again = await jsonOf(await w.order([{ lineNo: l1.lineNo, qty: 10 }]));
  assert.match(again.orderNo, /-02$/);
});

test('two orders placed at the same moment: pieces are never over-allocated and numbers never repeat', async () => {
  // both fit: two distinct orders
  const w = await world();
  await w.approveAll();
  const [l1] = w.lines();
  const [a, b] = await Promise.all([w.order([{ lineNo: l1.lineNo, qty: 5 }]), w.order([{ lineNo: l1.lineNo, qty: 5 }])]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.deepEqual(w.orders().map((o) => o.order_no.slice(-2)), ['01', '02']);
  assert.equal((await remaining(w))[0], 0);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%ORDER_CONFIRMED%'"), 1);
  // both want 6 of 10: one wins, the other is told the pieces are gone
  const x = await world();
  await x.approveAll();
  const [m] = x.lines();
  const res = await Promise.all([x.order([{ lineNo: m.lineNo, qty: 6 }]), x.order([{ lineNo: m.lineNo, qty: 6 }]), x.admin({ action: 'createOrderForClient', items: [{ lineNo: m.lineNo, qty: 6 }], unitPrices: [{ lineNo: m.lineNo, unitPrice: 30 }] })]);
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 409, 409]);
  for (const r of res.filter((q) => q.status === 409)) assert.equal(await codeOf(r), 'OVER_ORDERED');
  assert.equal(x.orders().length, 1);
  assert.ok((await remaining(x))[0] >= 0);
  // the SQL guard alone: with the pieces gone, the INSERT writes nothing even when no JS check ran before it
  const y = await world();
  await y.approveAll();
  const [n] = y.lines();
  let captured = null;
  const spy = { prepare: (sql) => y.db.prepare(sql), async batch(st) { captured = st; throw new Error('stop here (test)'); } };
  await assert.rejects(adminCreateOrderForClient(spy, y.projectNo, undefined, 'ops-a', [{ lineNo: n.lineNo, qty: 7 }]), /stop here/);
  assert.equal((await y.order([{ lineNo: n.lineNo, qty: 5 }])).status, 200);
  const insert = captured.find((s) => /^\s*INSERT INTO orders/.test(s.sql));
  assert.equal(Number(y.sqlite.prepare(insert.sql).run(...insert.args).changes), 0, 'the guard inside the INSERT refuses 7 of the 5 that are left');
  assert.throws(() => y.sqlite.prepare(captured[0].sql).run(...captured[0].args), /batch_guard/);
  assert.equal(y.orders().length, 1);
});

test('Cyndi "Create order for client" also makes further orders: preview shows confirmed / ordered / left, batch and prices apply, audit marks the admin', async () => {
  const w = await world();
  await w.approveAll();
  const [l1, l2, l3, l4] = w.lines();
  let pv = await jsonOf(await w.admin({ action: 'previewClientOrder' }));
  assert.equal(pv.ready, true); assert.deepEqual(pv.lines.map((l) => [l.confirmed, l.ordered, l.remaining]), [[10, 0, 10], [5, 0, 5], [3, 0, 3], [2, 0, 2]]);
  assert.equal((await w.order([{ lineNo: l1.lineNo, qty: 10 }])).status, 200);
  pv = await jsonOf(await w.admin({ action: 'previewClientOrder' }));
  assert.equal(pv.ready, true); assert.deepEqual(pv.lines.map((l) => l.remaining), [0, 5, 3, 2]);
  const res = await w.admin({ action: 'createOrderForClient', items: [{ lineNo: l2.lineNo, qty: 2 }], unitPrices: [{ lineNo: l2.lineNo, unitPrice: 11 }] });
  assert.equal(res.status, 200);
  const out = await jsonOf(res);
  assert.match(out.orderNo, /-02$/); assert.equal(out.total, 22);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'order.create_on_behalf'"), 2, 'one audit row per order, marked as the admin\'s');
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%ORDER_CONFIRMED%'"), 1);
  assert.equal((await w.admin({ action: 'createOrderForClient', items: [{ lineNo: l2.lineNo, qty: 9 }], unitPrices: [{ lineNo: l2.lineNo, unitPrice: 11 }] })).status, 409);
  assert.equal((await w.admin({ action: 'createOrderForClient' })).status, 200, 'no items: everything that is left');
  pv = await jsonOf(await w.admin({ action: 'previewClientOrder' }));
  assert.equal(pv.ready, false); assert.equal(pv.code, 'NOTHING_TO_ORDER');
  void l3; void l4;
});

test('Mark project as completed: client admin and Cyndi admin only, needs an order, closes the project and further orders, writes audit rows, is idempotent-safe', async () => {
  const w = await world();
  await w.approveAll();
  // no order yet: wrong phase
  let res = await w.complete();
  assert.equal(res.status, 409); assert.equal(await codeOf(res), 'WRONG_PHASE');
  assert.equal((await w.order([{ lineNo: w.lines()[0].lineNo, qty: 10 }])).status, 200);
  // not a role that confirms orders
  for (const who of ['designer', 'viewer', 'buyer', 'shared']) {
    res = await w.complete(who);
    assert.ok([403, 404].includes(res.status), who);
  }
  assert.equal(w.phase(), 'ORDER_CONFIRMED');
  // only cancelled orders: nothing to complete
  w.sqlite.prepare("UPDATE orders SET status = 'cancelled'").run();
  res = await w.complete();
  assert.equal(res.status, 409); assert.equal(await codeOf(res), 'NO_ORDERS');
  w.sqlite.prepare("UPDATE orders SET status = 'confirmed'").run();
  // other company's admin cannot
  res = await w.complete('adminB');
  assert.ok([403, 404].includes(res.status));
  assert.equal(w.phase(), 'ORDER_CONFIRMED');
  // pieces left over do not stop the client admin from closing
  res = await w.complete();
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const p = w.sqlite.prepare('SELECT phase, status FROM client_projects WHERE project_no = ?').get(w.projectNo);
  assert.deepEqual({ ...p }, { phase: 'COMPLETED', status: 'completed' });
  const audit = rows(w.sqlite, "SELECT * FROM audit_log WHERE action = 'project.complete'");
  assert.equal(audit.length, 1); assert.equal(audit[0].actor_kind, 'client_user'); assert.equal(audit[0].entity_id, w.projectNo);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%COMPLETED%'"), 1);
  assert.equal(count(w.sqlite, 'client_project_activity', "action = 'project_completed'"), 1);
  // closed: no further order, no second completion, from either side
  res = await w.order();
  assert.equal(res.status, 409); assert.equal(await codeOf(res), 'PROJECT_COMPLETED');
  res = await w.complete();
  assert.equal(res.status, 409); assert.equal(await codeOf(res), 'ALREADY_COMPLETED');
  assert.equal(await codeOf(await w.admin({ action: 'completeProject' })), 'ALREADY_COMPLETED');
  assert.equal(await codeOf(await w.admin({ action: 'createOrderForClient' })), 'PROJECT_COMPLETED');
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.complete'"), 1);
  // Cyndi's own way
  const x = await world();
  await x.approveAll();
  assert.equal(await codeOf(await x.admin({ action: 'completeProject' })), 'WRONG_PHASE');
  assert.equal((await x.order()).status, 200);
  const done = await x.admin({ action: 'completeProject' });
  assert.equal(done.status, 200);
  const a2 = rows(x.sqlite, "SELECT * FROM audit_log WHERE action = 'project.complete'");
  assert.equal(a2.length, 1); assert.equal(a2[0].actor_kind, 'cyndi_admin');
  // two completions at the same moment: one wins
  const y = await world();
  await y.approveAll();
  await y.order();
  const both = await Promise.all([y.complete(), y.complete(), y.admin({ action: 'completeProject' })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409, 409]);
  assert.equal(count(y.sqlite, 'audit_log', "action = 'project.complete'"), 1);
});

test('the Purchase order step payload: ordering says what may happen next, lines per Shortlist line only with order.view, nothing to a role without order.confirm', async () => {
  const w = await world();
  await w.approveAll();
  const get = (caps) => getProjectOrders(w.db, { clientId: CLIENT_A, caps, projectNo: w.projectNo });
  const ADMIN = capsForRole('client_admin');
  let d = await get(ADMIN);
  assert.equal(d.ordering.phase, 'MOCKUP_APPROVED'); assert.equal(d.ordering.canComplete, false);
  for (const k of ['canOrder', 'allOrdered', 'gate2']) assert.equal(d.ordering[k], undefined, `${k} is gone: clients do not order`);
  assert.deepEqual(d.ordering.lines.map((l) => [l.confirmed, l.ordered, l.remaining]), [[10, 0, 10], [5, 0, 5], [3, 0, 3], [2, 0, 2]]);
  assert.equal(d.ordering.lines[0].name, 'Hoodie'); assert.equal(d.ordering.lines[2].color, 'Red');
  const l = w.lines();
  assert.equal((await w.order([{ lineNo: l[0].lineNo, qty: 4 }, { lineNo: l[1].lineNo, qty: 5 }])).status, 200);
  d = await get(ADMIN);
  assert.equal(d.ordering.phase, 'ORDER_CONFIRMED'); assert.equal(d.ordering.canComplete, true);
  assert.deepEqual(d.ordering.lines.map((x) => [x.ordered, x.remaining]), [[4, 6], [5, 0], [0, 3], [0, 2]]);
  assert.deepEqual(d.ordering.lines[0].orders, [{ orderNo: d.orders[0].orderNo, qty: 4 }]);
  assert.deepEqual(d.ordering.pieces, { confirmed: 20, ordered: 9, left: 11 });
  // a role without order.view: no lines; without order.confirm: nothing to act on
  const designer = capsForRole('client_designer');
  d = await get(designer);
  assert.equal(d.ordering.lines, undefined); assert.equal(d.ordering.canComplete, false);
  assert.equal(d.ordering.phase, 'ORDER_CONFIRMED');
  assert.deepEqual(d.ordering.pieces, { confirmed: 20, ordered: 9, left: 11 }, 'piece counts (no amounts) for every member');
  await w.order();
  d = await get(ADMIN);
  assert.equal(d.ordering.pieces.left, 0); assert.equal(d.ordering.canComplete, true, 'closing stays manual even when everything is ordered');
  await w.complete();
  d = await get(ADMIN);
  assert.deepEqual([d.ordering.completed, d.ordering.canComplete], [true, false]);
});

test('project lists: a project with orders is open (Pending Cyndi) until it is closed by hand; an older single-order project (status completed, phase ORDER_CONFIRMED) is open too', async () => {
  const w = await world();
  await w.approveAll();
  await w.order();
  const list = async () => (await jsonOf(await w.call((await import('../functions/api/client/projects.js')).onRequestGet, '/api/client/projects', { cookie: w.cookies.admin }))).projects.find((p) => p.projectNo === w.projectNo);
  let p = await list();
  assert.deepEqual([p.waitingOn, p.badge.text, p.stage, p.closed], ['cyndi', 'Pending Cyndi', 'Orders in progress', false]);
  assert.equal(p.steps.find((s) => s.key === 'order').state, 'waiting', 'read only: nothing for the client to do');
  assert.equal(p.nextAction, null);
  w.sqlite.prepare("UPDATE client_projects SET status = 'completed' WHERE project_no = ?").run(w.projectNo);
  p = await list();
  assert.equal(p.waitingOn, 'cyndi');
  const d = await jsonOf(await w.call(dash.onRequestGet, DASH, { cookie: w.cookies.admin }));
  assert.equal(d.projects.find((x) => x.id === w.projectNo).done, false, 'the Dashboard keeps it in the open projects');
  await w.complete();
  p = await list();
  assert.deepEqual([p.waitingOn, p.badge.text, p.stage], ['completed', 'Completed', 'Completed']);
});
test('phase says MOCKUP_APPROVED but a design is not approved: the project list keeps the Mockups step open and Cyndi\'s create is refused with GATE2_NOT_APPROVED', async () => {
  const w = await world();
  await w.approveAll();
  const ids = Object.values(mockupIds(w));
  // damage the demo state the way a bad seed would: one design goes back to not approved while the phase stays MOCKUP_APPROVED
  w.sqlite.exec('DROP TRIGGER IF EXISTS trg_mockups_edges');
  w.sqlite.prepare("UPDATE mockups SET status = 'submitted', decided_by = NULL, decided_at = NULL, decision_note = NULL WHERE id = ?").run(ids[0]);
  assert.equal(w.phase(), 'MOCKUP_APPROVED');
  const ADMIN = capsForRole('client_admin');
  const d = await getProjectOrders(w.db, { clientId: CLIENT_A, caps: ADMIN, projectNo: w.projectNo });
  const list = await listClientProjects(w.db, { clientId: CLIENT_A, caps: ADMIN, companyName: 'Acme' });
  const p = list.projects.find((x) => x.projectNo === w.projectNo);
  assert.equal(p.steps.find((s) => s.key === 'order').state, 'locked');
  assert.equal(p.steps.find((s) => s.key === 'mockups').state, 'current');
  assert.equal(p.waitingOn, 'you');
  const res = await w.order();
  assert.equal(res.status, 409); assert.equal(await codeOf(res), 'GATE2_NOT_APPROVED');
});
