// Staff project lifecycle (cancel, reopen, complete), derivePhase, lifecycleActions, the one-project detail payload and the delete audit row.
// Real libraries against the in-memory D1 stand-in with the real migrations.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-project-status.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getAdminProjectDetail, defaultStepOf } from '../functions/_lib/admin-project-detail.js';
import { adminProjectAction, derivePhase, lifecycleActions } from '../functions/_lib/admin-project-status.js';
import { overviewStatements } from '../functions/_lib/admin-project-overview.js';
import { adminDeleteProject } from '../functions/_lib/dashboard.js';
import { createProject, publishShowcase, setShowcaseItems } from '../functions/_lib/selection.js';
import { CLIENT_A, CYNDI, selHttpWorld } from './helpers/selection-http-fixture.mjs';

const ACTOR = { id: 'ops-a' };
const T = '2026-12-01T10:00:00.000Z';
async function mk(w, title, { phase, clientId = CLIENT_A } = {}) {
  const { projectNo } = await createProject(w.db, { clientId, userId: '6', createdBy: 'Cyndi Global', fields: { title } });
  if (phase) w.sqlite.prepare('UPDATE client_projects SET phase = ? WHERE project_no = ?').run(phase, projectNo);
  return projectNo;
}
let seq = 0;
function addOrder(w, no, status = 'confirmed', { orderNo } = {}) {
  const on = orderNo || `ORD-26-${no.slice(-3)}-${String(++seq).padStart(2, '0')}`;
  w.sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, project_no, client_id, price_state)
    VALUES (?1, 6, 'x', 'x@example.com', '[]', 0, 100, ?2, ?3, ?3, ?4, 7, 'fixed')`).run(on, status, T, no);
  return on;
}
const proj = (w, no) => w.sqlite.prepare('SELECT phase, status, stage, client_id FROM client_projects WHERE project_no = ?').get(no);
const audits = (w, no, action) => w.sqlite.prepare("SELECT * FROM audit_log WHERE entity = 'project' AND entity_id = ? AND action = ? ORDER BY id").all(no, action);
const act = (w, no, action, expectedPhase, extra = {}) => adminProjectAction(w.db, { projectNo: no, action, expectedPhase, actor: ACTOR, ...extra });
const rejects = (p, code, status) => assert.rejects(p, (e) => e.code === code && (status === undefined || e.status === status), code);

test('cancel: phase CANCELLED, status cancelled, stage untouched, one project.cancel audit row with the reason, one activity line', async () => {
  const w = await selHttpWorld();
  const no = await mk(w, 'Cancel me', { phase: 'SELECTION_CONFIRMED' });
  w.sqlite.prepare('UPDATE client_projects SET stage = 2 WHERE project_no = ?').run(no);
  const out = await act(w, no, 'cancel', 'SELECTION_CONFIRMED', { reason: '  Client paused the plan  ', now: T });
  assert.deepEqual([out.ok, out.phase, out.status], [true, 'CANCELLED', 'cancelled']);
  const p = proj(w, no);
  assert.deepEqual([p.phase, p.status, p.stage], ['CANCELLED', 'cancelled', 2]);
  const rows = audits(w, no, 'project.cancel');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor_kind, 'cyndi_admin'); assert.equal(rows[0].actor_id, 'ops-a'); assert.equal(rows[0].client_id, CLIENT_A);
  assert.deepEqual(JSON.parse(rows[0].before_json), { phase: 'SELECTION_CONFIRMED' });
  assert.deepEqual(JSON.parse(rows[0].after_json), { phase: 'CANCELLED', reason: 'Client paused the plan' });
  assert.equal(audits(w, no, 'project.phase').length, 0, 'the action is project.cancel, not project.phase');
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM client_project_activity WHERE project_no = ? AND action = 'project_cancelled'").get(no).n, 1);
});

test('cancel input: reason required (1..300), unknown action and phase are 400 with the field, a stale phase is 409 STALE_VERSION', async () => {
  const w = await selHttpWorld();
  const no = await mk(w, 'Inputs');
  const field = async (args, f) => assert.rejects(() => act(w, no, args.action, args.phase, { reason: args.reason }), (e) => e.code === 'INVALID_INPUT' && e.status === 400 && e.details.field === f);
  await field({ action: 'cancel', phase: 'BRIEF' }, 'reason');
  await field({ action: 'cancel', phase: 'BRIEF', reason: '   ' }, 'reason');
  await field({ action: 'cancel', phase: 'BRIEF', reason: 'x'.repeat(301) }, 'reason');
  await field({ action: 'cancel', phase: 'BRIEF', reason: 42 }, 'reason');
  await field({ action: 'explode', phase: 'BRIEF', reason: 'x' }, 'action');
  await field({ action: 'cancel', phase: 'NOPE', reason: 'x' }, 'expectedPhase');
  await rejects(act(w, no, 'cancel', 'SHOWCASE', { reason: 'x' }), 'STALE_VERSION', 409);
  assert.equal(proj(w, no).phase, 'BRIEF', 'nothing changed');
  await rejects(adminProjectAction(w.db, { projectNo: 'PRJ-26-999', action: 'cancel', expectedPhase: 'BRIEF', reason: 'x', actor: ACTOR }), 'NOT_FOUND', 404);
  assert.equal((await act(w, no, 'cancel', 'BRIEF', { reason: 'x'.repeat(300) })).phase, 'CANCELLED', '300 characters are allowed');
});

test('cancel with an active order is refused (ORDERS_ACTIVE); cancelled and delivered orders do not block', async () => {
  const w = await selHttpWorld();
  const no = await mk(w, 'Has orders', { phase: 'ORDER_CONFIRMED' });
  const o1 = addOrder(w, no, 'processing');
  await rejects(act(w, no, 'cancel', 'ORDER_CONFIRMED', { reason: 'x' }), 'ORDERS_ACTIVE', 409);
  assert.equal(proj(w, no).phase, 'ORDER_CONFIRMED');
  assert.equal(audits(w, no, 'project.cancel').length, 0, 'a refused action leaves no audit row');
  w.sqlite.prepare("UPDATE orders SET status = 'cancelled' WHERE order_no = ?").run(o1);
  addOrder(w, no, 'delivered');
  assert.equal((await act(w, no, 'cancel', 'ORDER_CONFIRMED', { reason: 'all orders are closed' })).phase, 'CANCELLED');
  await rejects(act(w, no, 'cancel', 'CANCELLED', { reason: 'again' }), 'ALREADY_CLOSED', 409);
  const done = await mk(w, 'Done', { phase: 'COMPLETED' });
  await rejects(act(w, done, 'cancel', 'COMPLETED', { reason: 'x' }), 'ALREADY_CLOSED', 409);
});

test('the guard: an order placed or a phase change between the read and the write rolls the whole batch back (nothing written)', async () => {
  const w = await selHttpWorld();
  const no = await mk(w, 'Race', { phase: 'MOCKUP_APPROVED' });
  const racing = (mutate) => ({ prepare: (q) => w.db.prepare(q), batch: (list) => { mutate(); return w.db.batch(list); } });
  // (a) an order appears meanwhile
  await assert.rejects(adminProjectAction(racing(() => addOrder(w, no, 'processing')), { projectNo: no, action: 'cancel', expectedPhase: 'MOCKUP_APPROVED', reason: 'x', actor: ACTOR }),
    (e) => e.code === 'ORDERS_ACTIVE' && e.status === 409);
  assert.equal(proj(w, no).phase, 'MOCKUP_APPROVED');
  w.sqlite.prepare('DELETE FROM orders WHERE project_no = ?').run(no);
  // (b) the phase moves meanwhile (a second admin or the client)
  await assert.rejects(adminProjectAction(racing(() => w.sqlite.prepare("UPDATE client_projects SET phase = 'SHOWCASE' WHERE project_no = ?").run(no)),
    { projectNo: no, action: 'cancel', expectedPhase: 'MOCKUP_APPROVED', reason: 'x', actor: ACTOR }), (e) => e.code === 'STALE_VERSION' && e.status === 409 && e.details.phase === 'SHOWCASE');
  assert.deepEqual([proj(w, no).phase, proj(w, no).status], ['SHOWCASE', 'active']);
  assert.equal(audits(w, no, 'project.cancel').length, 0);
});

test('two cancels of the same project: one succeeds, the other is a 409 and there is exactly one audit row', async () => {
  const w = await selHttpWorld();
  const no = await mk(w, 'Twice');
  const results = await Promise.allSettled([act(w, no, 'cancel', 'BRIEF', { reason: 'one' }), act(w, no, 'cancel', 'BRIEF', { reason: 'two' })]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const lost = results.find((r) => r.status === 'rejected');
  assert.equal(lost.reason.status, 409);
  assert.equal(audits(w, no, 'project.cancel').length, 1);
});

test('reopen of a cancelled project goes back to the phase the cancel audit row remembers (status active, stage follows the phase)', async () => {
  const w = await selHttpWorld();
  for (const phase of ['BRIEF', 'SHOWCASE', 'SELECTION_CONFIRMED', 'MOCKUP_APPROVED']) {
    const no = await mk(w, `Back to ${phase}`, { phase });
    await act(w, no, 'cancel', phase, { reason: 'pause' });
    const out = await act(w, no, 'reopen', 'CANCELLED', { reason: 'we are back' });
    assert.deepEqual([out.phase, out.status], [phase, 'active']);
    const p = proj(w, no);
    assert.deepEqual([p.phase, p.status], [phase, 'active']);
    assert.equal(p.stage, { BRIEF: 1, SHOWCASE: 1, SELECTION_CONFIRMED: 2, MOCKUP_APPROVED: 3 }[phase]);
    const rows = audits(w, no, 'project.reopen');
    assert.equal(rows.length, 1);
    assert.deepEqual(JSON.parse(rows[0].before_json), { phase: 'CANCELLED' });
    assert.equal(JSON.parse(rows[0].after_json).phase, phase);
  }
});

test('reopen of a cancelled project without a cancel audit row derives the phase from the facts (derivePhase)', async () => {
  const w = await selHttpWorld(); // the first project has a published Showcase list
  w.sqlite.prepare("UPDATE client_projects SET phase = 'CANCELLED', status = 'cancelled' WHERE project_no = ?").run(w.projectNo);
  assert.equal((await act(w, w.projectNo, 'reopen', 'CANCELLED')).phase, 'SHOWCASE');
  const bare = await mk(w, 'Bare', { phase: 'CANCELLED' });
  assert.equal((await act(w, bare, 'reopen', 'CANCELLED')).phase, 'BRIEF');
  const ordered = await mk(w, 'Ordered', { phase: 'CANCELLED' });
  addOrder(w, ordered, 'delivered');
  assert.equal((await act(w, ordered, 'reopen', 'CANCELLED')).phase, 'ORDER_CONFIRMED');
});

test('derivePhase: every fact combination', () => {
  const t = (f, phase) => assert.equal(derivePhase(f), phase, JSON.stringify(f));
  t({}, 'BRIEF'); t(undefined, 'BRIEF');
  t({ showcasePublished: true }, 'SHOWCASE'); t({ sheetDraft: true }, 'SHOWCASE');
  t({ sheetConfirmed: true }, 'SELECTION_CONFIRMED'); t({ sheetConfirmed: true, gate2Met: false, showcasePublished: true }, 'SELECTION_CONFIRMED');
  t({ sheetConfirmed: true, gate2Met: true }, 'MOCKUP_APPROVED'); t({ gate2Met: true }, 'BRIEF');
  t({ hasOrder: true }, 'ORDER_CONFIRMED'); t({ hasOrder: true, sheetConfirmed: true, gate2Met: true }, 'ORDER_CONFIRMED');
});

test('complete and reopen of a completed project: ORDER_CONFIRMED needs a live purchase order; reopen goes back to it; both leave audit rows', async () => {
  const w = await selHttpWorld();
  const no = await mk(w, 'Finish', { phase: 'ORDER_CONFIRMED' });
  await rejects(act(w, no, 'complete', 'ORDER_CONFIRMED'), 'NO_ORDERS', 409);
  addOrder(w, no, 'delivered');
  const out = await act(w, no, 'complete', 'ORDER_CONFIRMED');
  assert.deepEqual([out.phase, out.status], ['COMPLETED', 'completed']);
  assert.deepEqual([proj(w, no).phase, proj(w, no).status], ['COMPLETED', 'completed']);
  assert.equal(audits(w, no, 'project.complete').length, 1);
  await rejects(act(w, no, 'complete', 'COMPLETED'), 'ALREADY_COMPLETED', 409);
  const back = await act(w, no, 'reopen', 'COMPLETED', { reason: 'one more batch' });
  assert.deepEqual([back.phase, back.status], ['ORDER_CONFIRMED', 'active']);
  assert.deepEqual([proj(w, no).phase, proj(w, no).status, proj(w, no).stage], ['ORDER_CONFIRMED', 'active', 3]);
  assert.equal(audits(w, no, 'project.reopen').length, 1);
  const early = await mk(w, 'Early');
  await rejects(act(w, early, 'complete', 'BRIEF'), 'WRONG_PHASE', 409);
  await rejects(act(w, early, 'reopen', 'BRIEF'), 'WRONG_PHASE', 409);
  const noOrder = await mk(w, 'Completed without order', { phase: 'COMPLETED' });
  await rejects(act(w, noOrder, 'reopen', 'COMPLETED'), 'NO_ORDERS', 409);
});

test('a project without a client can be cancelled and reopened (NULL client in the audit row); complete is refused', async () => {
  const w = await selHttpWorld();
  const no = await mk(w, 'Legacy', { phase: 'SHOWCASE' });
  w.sqlite.prepare('UPDATE client_projects SET client_id = NULL WHERE project_no = ?').run(no);
  assert.equal((await act(w, no, 'cancel', 'SHOWCASE', { reason: 'legacy clean-up' })).phase, 'CANCELLED');
  assert.equal(proj(w, no).client_id, null);
  assert.equal(audits(w, no, 'project.cancel')[0].client_id, null);
  assert.equal((await act(w, no, 'reopen', 'CANCELLED')).phase, 'SHOWCASE');
  await rejects(act(w, no, 'complete', 'SHOWCASE'), 'PROJECT_NO_CLIENT', 409);
});

test('lifecycleActions: what the page may offer, with the reason for each greyed button', () => {
  const a = (phase, counts = {}, clientId = 7) => lifecycleActions({ phase, status: 'active', clientId }, counts);
  let x = a('BRIEF');
  assert.deepEqual([x.canComplete, x.canCancel, x.canReopen, x.canDelete], [false, true, false, true]);
  assert.match(x.reasons.complete, /purchase order/); assert.match(x.reasons.reopen, /completed or cancelled/);
  x = a('ORDER_CONFIRMED', { orders: 1, liveOrders: 1, activeOrders: 1 });
  assert.deepEqual([x.canComplete, x.canCancel, x.canReopen, x.canDelete], [true, false, false, false]);
  assert.match(x.reasons.cancel, /Cancel the purchase orders/); assert.match(x.reasons.delete, /Cancel it instead/);
  x = a('ORDER_CONFIRMED', { orders: 2, liveOrders: 1, activeOrders: 0 });
  assert.deepEqual([x.canComplete, x.canCancel], [true, true]);
  x = a('COMPLETED', { orders: 1, liveOrders: 1 });
  assert.deepEqual([x.canComplete, x.canCancel, x.canReopen], [false, false, true]);
  x = a('COMPLETED', { orders: 1, liveOrders: 0 });
  assert.equal(x.canReopen, false);
  x = a('CANCELLED');
  assert.deepEqual([x.canComplete, x.canCancel, x.canReopen, x.canDelete], [false, false, true, true]);
  x = a('SHOWCASE', {}, null);
  assert.deepEqual([x.readOnly, x.canComplete], [true, false]);
  assert.equal(a('BRIEF').readOnly, false);
});

test('overviewStatements for one project: same eight statements, each bound exactly to the project number (and the cutoff for shipping)', () => {
  const all = overviewStatements(new Date('2026-12-10T00:00:00Z'));
  const one = overviewStatements(new Date('2026-12-10T00:00:00Z'), 'PRJ-26-001');
  assert.equal(one.length, 8); assert.deepEqual(one.map((s) => s[0]), all.map((s) => s[0]));
  for (const [name, sql, binds] of one) {
    const max = Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
    assert.equal(binds.length, max, `${name}: bound values = highest ?N`);
    assert.ok(binds.includes('PRJ-26-001'), name);
  }
  for (const [name, sql, binds] of all) assert.equal(binds.length, Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]))), name);
});

test('detail payload: six steps, default step, categories with names, order counts, activity, actions; the catalogue only on request and without hidden products', async () => {
  const w = await selHttpWorld();
  const detail = await getAdminProjectDetail(w.db, w.projectNo, {});
  assert.equal(detail.project.projectNo, w.projectNo);
  assert.equal(detail.project.title, 'Autumn kit');
  assert.deepEqual(detail.client, { id: CLIENT_A, name: detail.client.name });
  assert.equal(detail.steps.length, 6); assert.equal(detail.steps[0].key, 'brief');
  assert.equal(detail.defaultStep, defaultStepOf(detail.steps));
  assert.ok(['showcase', 'shortlist', 'brief'].includes(detail.defaultStep));
  assert.equal(detail.catalog, undefined);
  assert.ok(Array.isArray(detail.categoryOptions) && detail.categoryOptions.length > 0);
  assert.deepEqual(Object.keys(detail.counts).sort(), ['activeOrders', 'liveOrders', 'orders', 'pendingRequests']);
  assert.equal(detail.actions.canCancel, true); assert.equal(detail.actions.readOnly, false);
  const withCatalog = await getAdminProjectDetail(w.db, w.projectNo, { catalog: true });
  assert.ok(withCatalog.catalog.length > 0);
  assert.deepEqual(Object.keys(withCatalog.catalog[0]).sort(), ['image', 'name', 'sku']);
  const hidden = w.sqlite.prepare('SELECT id, sku FROM showcase_products WHERE client_id = ? LIMIT 1').get(CLIENT_A);
  w.sqlite.prepare('UPDATE showcase_products SET hidden = 1 WHERE id = ?').run(hidden.id);
  const after = await getAdminProjectDetail(w.db, w.projectNo, { catalog: true });
  assert.equal(after.catalog.length, withCatalog.catalog.length - 1);
  assert.equal(await getAdminProjectDetail(w.db, 'PRJ-26-999', {}), null);
});

test('detail payload of a project without a client: client null, read only, no categories, no Cyndi needs', async () => {
  const w = await selHttpWorld();
  const no = await mk(w, 'Legacy');
  w.sqlite.prepare('UPDATE client_projects SET client_id = NULL WHERE project_no = ?').run(no);
  const d = await getAdminProjectDetail(w.db, no, { catalog: true });
  assert.equal(d.client, null); assert.equal(d.actions.readOnly, true); assert.deepEqual(d.categoryOptions, []); assert.deepEqual(d.catalog, []);
  assert.deepEqual(d.needs, []);
  assert.notEqual(d.waitingOn, 'cyndi');
});

test('detail payload: the order counts follow the orders table (live = non-cancelled ORD, active = not cancelled and not delivered)', async () => {
  const w = await selHttpWorld();
  const no = await mk(w, 'Counts', { phase: 'ORDER_CONFIRMED' });
  addOrder(w, no, 'cancelled'); addOrder(w, no, 'delivered'); addOrder(w, no, 'processing');
  const d = await getAdminProjectDetail(w.db, no, {});
  assert.deepEqual([d.counts.orders, d.counts.liveOrders, d.counts.activeOrders], [3, 2, 1]);
  assert.equal(d.actions.canComplete, true); assert.equal(d.actions.canDelete, false);
});

test('deleteProject: an empty project is deleted with one project.delete audit row (client, phase); a project with an order stays, with no audit row', async () => {
  const w = await selHttpWorld();
  const empty = await mk(w, 'Empty');
  const busy = await mk(w, 'Busy', { phase: 'ORDER_CONFIRMED' }); // created first: a deleted number is handed out again
  assert.deepEqual(await adminDeleteProject(w.db, empty, 'Cyndi Global', 'ops-a'), { ok: true });
  assert.equal(w.sqlite.prepare('SELECT COUNT(*) AS n FROM client_projects WHERE project_no = ?').get(empty).n, 0);
  const rows = audits(w, empty, 'project.delete');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor_id, 'ops-a'); assert.equal(rows[0].client_id, CLIENT_A);
  assert.deepEqual(JSON.parse(rows[0].before_json), { phase: 'BRIEF' });
  assert.ok(!/Empty/.test(JSON.stringify(rows[0])), 'no title in the audit row');
  addOrder(w, busy, 'cancelled');
  await assert.rejects(adminDeleteProject(w.db, busy, 'Cyndi Global', 'ops-a'), (e) => e.status === 409);
  assert.equal(w.sqlite.prepare('SELECT COUNT(*) AS n FROM client_projects WHERE project_no = ?').get(busy).n, 1);
  assert.equal(audits(w, busy, 'project.delete').length, 0);
  assert.deepEqual(await adminDeleteProject(w.db, 'PRJ-26-998', 'Cyndi Global', 'ops-a'), { ok: true }, 'a missing project is not an error');
});
