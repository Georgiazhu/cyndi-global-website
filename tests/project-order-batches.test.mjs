// Several purchase orders per project (new ordering flow: product x colour x size x quantity per order, no cap, no remaining quantity)
// and the manual "Mark project as completed".
// Same stand-in database, roles and cookies as tests/legacy-gates.test.mjs. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/project-order-batches.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reopenSheet } from '../functions/_lib/selection.js';
import { capsForRole } from '../functions/_lib/capabilities.js';
import { mutateDashboard } from '../functions/_lib/dashboard.js';
import { getProjectOrders } from '../functions/_lib/project-orders.js';
import { listClientProjects } from '../functions/_lib/project-overview.js';
import * as dash from '../functions/api/portal/dashboard.js';
import * as adminProjects from '../functions/api/admin/projects.js';
import { ADMIN_A, CLIENT_A, count, mockupIds, png, rows } from './helpers/mockup-fixture.mjs';
import { formOf, httpWorld, jsonOf } from './helpers/mockup-http-fixture.mjs';
import * as cApprove from '../functions/api/client/mockups/[id]/approve.js';
import * as aFiles from '../functions/api/admin/mockups/[id]/files.js';
import * as aSubmit from '../functions/api/admin/mockups/[id]/submit.js';
const DASH = '/api/portal/dashboard/';
const ITEMS = [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 10 }, { productId: 'p3', qty: 5 }, { productId: 'p5', colorId: 'red', qty: 3 }];
async function world() {
  const w = await httpWorld();
  w.post = (who, body, envOver) => w.call(dash.onRequestPost, DASH, { cookie: w.cookies[who], method: 'POST', body, envOver });
  w.order = (items = ITEMS, who = 'admin', envOver) => w.post(who, { action: 'confirmOrder', projectNo: w.projectNo, items }, envOver);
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
  return w;
}
const codeOf = async (res) => (await jsonOf(res)).code;

test('a project takes several orders with no cap: numbers follow -01, -02, -03, the phase moves once, the project stays open, each order is an estimate', async () => {
  const w = await world();
  await w.approveAll();
  const a = await w.order([{ productId: 'p1', colorId: 'blk', size: 'S', qty: 4 }, { productId: 'p5', colorId: 'red', qty: 3 }]);
  assert.equal(a.status, 200, JSON.stringify(await jsonOf(a)));
  assert.equal(w.phase(), 'ORDER_CONFIRMED');
  const b = await jsonOf(await w.order([{ productId: 'p1', colorId: 'blk', size: 'M', qty: 6 }, { productId: 'p3', qty: 1 }, { productId: 'p5', colorId: 'blu', qty: 0 }]));
  assert.match(b.orderNo, /-02$/); assert.equal(b.pieces, 7);
  const items = (n) => JSON.parse(w.orders()[n].items_json).map((i) => [i.productId, i.colorId, i.size, i.quantity]);
  assert.deepEqual(items(0), [['p1', 'blk', 'S', 4], ['p5', 'red', '', 3]]);
  assert.deepEqual(items(1), [['p1', 'blk', 'M', 6], ['p3', '', '', 1]], 'a zero quantity is not part of the order');
  assert.equal(w.orders()[0].item_count, 7); assert.equal(w.orders()[0].total, 4 * 38 + 3 * 20);
  // far more than anything before: there is no cap
  const c = await jsonOf(await w.order([{ productId: 'p3', qty: 5000 }]));
  assert.match(c.orderNo, /-03$/); assert.equal(c.pieces, 5000);
  assert.ok(w.orders().every((o) => o.price_state === 'estimate'));
  // the project is open: phase ORDER_CONFIRMED, status unchanged, one phase audit row, one audit row per order
  const p = w.sqlite.prepare('SELECT phase, status FROM client_projects WHERE project_no = ?').get(w.projectNo);
  assert.deepEqual({ ...p }, { phase: 'ORDER_CONFIRMED', status: 'active' });
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%ORDER_CONFIRMED%'"), 1);
  const audit = rows(w.sqlite, "SELECT * FROM audit_log WHERE action = 'order.confirm' ORDER BY id");
  assert.equal(audit.length, 3);
  assert.deepEqual(JSON.parse(audit[0].after_json).products, ['p1', 'p5']);
  assert.equal(JSON.parse(audit[0].after_json).priceState, 'estimate');
  assert.equal(JSON.parse(audit[1].before_json).phase, 'ORDER_CONFIRMED');
  // the selection stays locked once an order exists
  await assert.rejects(reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A }), (e) => e.code === 'ORDER_EXISTS');
});
test('bad orders are refused with a stable code and write nothing; a cancelled order changes nothing for the next one', async () => {
  const w = await world();
  await w.approveAll();
  const before = JSON.stringify(rows(w.sqlite, 'SELECT * FROM orders'));
  for (const [items, code] of [
    [[{ lineNo: 1, qty: 1 }], 'BAD_ITEMS'], [[], 'BAD_ITEMS'], [[{ productId: 'p3', qty: 0 }], 'BAD_QUANTITY'],
    [[{ productId: 'p2', size: 'OS', qty: 1 }], 'UNKNOWN_PRODUCT'], [[{ productId: 'p1', colorId: 'blk', size: 'XL', qty: 1 }], 'INVALID_SIZE'],
    [Array.from({ length: 201 }, (_, i) => ({ productId: 'p3', qty: 1, note: `n${i}` })).map((x, i) => (i % 2 ? x : { ...x, productId: 'p1', colorId: 'blk', size: i % 4 ? 'S' : 'M' })), null],
  ]) {
    const res = await w.order(items);
    if (code === null) { assert.equal(res.status, 200, 'duplicates are summed, so 201 entries can still be a small order'); continue; }
    assert.equal(res.status, 400, JSON.stringify(items).slice(0, 80));
    assert.equal(await codeOf(res), code);
    assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM orders')), before);
  }
  w.sqlite.prepare("UPDATE orders SET status = 'cancelled'").run();
  assert.equal((await w.order()).status, 200);
});
test('two orders placed at the same moment: numbers never repeat and both are kept', async () => {
  const w = await world();
  await w.approveAll();
  const [a, b] = await Promise.all([w.order(), w.order([{ productId: 'p3', qty: 2 }])]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal(new Set(w.orders().map((o) => o.order_no)).size, 2);
});

test('Cyndi "Create order for client" also makes further orders: preview shows the approved products with colours and sizes, items and per-product prices apply, audit marks the admin', async () => {
  const w = await world();
  await w.approveAll();
  const pv = await jsonOf(await w.admin({ action: 'previewClientOrder' }));
  assert.equal(pv.ready, true);
  assert.deepEqual(pv.products.map((p) => [p.productId, p.colors.map((c) => c.id), p.sizes]), [['p1', ['blk'], ['S', 'M']], ['p3', [], []], ['p5', ['red', 'blu'], []]]);
  assert.equal((await w.order([{ productId: 'p1', colorId: 'blk', size: 'S', qty: 10 }])).status, 200);
  const res = await w.admin({ action: 'createOrderForClient', items: [{ productId: 'p3', qty: 2 }], unitPrices: [{ productId: 'p3', unitPrice: 11 }] });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const out = await jsonOf(res);
  assert.match(out.orderNo, /-02$/); assert.equal(out.total, 22);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'order.create_on_behalf'"), 1);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%ORDER_CONFIRMED%'"), 1);
  assert.equal((await w.admin({ action: 'createOrderForClient' })).status, 400, 'no items: nothing to order');
  assert.equal((await jsonOf(await w.admin({ action: 'previewClientOrder' }))).ready, true, 'still open for more orders');
});

test('Mark project as completed: client admin and Cyndi admin only, needs an order, closes the project and further orders, writes audit rows, is idempotent-safe', async () => {
  const w = await world();
  await w.approveAll();
  // no order yet: wrong phase
  let res = await w.complete();
  assert.equal(res.status, 409); assert.equal(await codeOf(res), 'WRONG_PHASE');
  assert.equal((await w.order([{ productId: 'p1', colorId: 'blk', size: 'S', qty: 10 }])).status, 200);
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
  assert.equal(await codeOf(await w.admin({ action: 'createOrderForClient', items: ITEMS })), 'PROJECT_COMPLETED');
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

test('the Purchase order step payload: ordering says what may happen next, the approved products (colours, sizes, tiers) only with order.view, nothing to a role without order.confirm', async () => {
  const w = await world();
  await w.approveAll();
  const get = (caps) => getProjectOrders(w.db, { clientId: CLIENT_A, caps, projectNo: w.projectNo });
  const ADMIN = capsForRole('client_admin');
  let d = await get(ADMIN);
  assert.equal(d.ordering.phase, 'MOCKUP_APPROVED'); assert.equal(d.ordering.canOrder, true); assert.equal(d.ordering.canComplete, false);
  assert.deepEqual(d.ordering.products.map((p) => p.productId), ['p1', 'p3', 'p5']);
  const hoodie = d.ordering.products[0];
  assert.deepEqual([hoodie.name, hoodie.sizes, hoodie.colors.map((c) => c.name), hoodie.moq, hoodie.tiers.length], ['Hoodie', ['S', 'M'], ['Black'], 1, 2]);
  assert.equal('remaining' in hoodie, false); assert.equal(d.ordering.lines, undefined); assert.equal(d.ordering.allOrdered, undefined);
  assert.deepEqual(d.ordering.pieces, { ordered: 0 });
  assert.equal((await w.order([{ productId: 'p1', colorId: 'blk', size: 'S', qty: 4 }, { productId: 'p3', qty: 5 }])).status, 200);
  d = await get(ADMIN);
  assert.equal(d.ordering.phase, 'ORDER_CONFIRMED'); assert.equal(d.ordering.canOrder, true); assert.equal(d.ordering.canComplete, true);
  assert.deepEqual(d.ordering.pieces, { ordered: 9 });
  assert.equal(d.orders[0].quote.state, 'estimate'); assert.equal(d.orders[0].quote.stateLabel, 'Pending Cyndi');
  assert.deepEqual(d.orders[0].totals, { goods: 4 * 38 + 5 * 9, setupFees: 0, printFees: 0, additionalFees: 0, shipping: null, total: 4 * 38 + 5 * 9 });
  // a role without order.view: no products; without order.confirm: nothing to act on
  const designer = capsForRole('client_designer');
  d = await get(designer);
  assert.equal(d.ordering.products, undefined); assert.equal(d.ordering.canOrder, false); assert.equal(d.ordering.canComplete, false);
  assert.equal(d.ordering.phase, 'ORDER_CONFIRMED');
  assert.deepEqual(d.ordering.pieces, { ordered: 9 }, 'piece counts (no amounts) for every member');
  assert.deepEqual(Object.keys(d.orders[0].quote).sort(), ['estimate', 'state', 'stateLabel'], 'state text only');
  await w.order();
  d = await get(ADMIN);
  assert.equal(d.ordering.canOrder, true, 'never "everything ordered": orders have no cap'); assert.equal(d.ordering.canComplete, true);
  await w.complete();
  d = await get(ADMIN);
  assert.deepEqual([d.ordering.completed, d.ordering.canOrder, d.ordering.canComplete], [true, false, false]);
});

test('project lists: a project with orders is open (Pending Cyndi) until it is closed by hand; an older single-order project (status completed, phase ORDER_CONFIRMED) is open too', async () => {
  const w = await world();
  await w.approveAll();
  await w.order();
  const list = async () => (await jsonOf(await w.call((await import('../functions/api/client/projects.js')).onRequestGet, '/api/client/projects', { cookie: w.cookies.admin }))).projects.find((p) => p.projectNo === w.projectNo);
  let p = await list();
  assert.deepEqual([p.waitingOn, p.badge.text, p.stage, p.closed], ['cyndi', 'Pending Cyndi', 'Orders in progress', false]);
  assert.equal(p.waitingText, 'Waiting for Cyndi: confirming the final price', 'an estimate waits for Cyndi\'s final price');
  assert.equal(p.steps.find((s) => s.key === 'order').state, 'current');
  w.sqlite.prepare("UPDATE client_projects SET status = 'completed' WHERE project_no = ?").run(w.projectNo);
  p = await list();
  assert.equal(p.waitingOn, 'cyndi');
  const d = await jsonOf(await w.call(dash.onRequestGet, DASH, { cookie: w.cookies.admin }));
  assert.equal(d.projects.find((x) => x.id === w.projectNo).done, false, 'the Dashboard keeps it in the open projects');
  await w.complete();
  p = await list();
  assert.deepEqual([p.waitingOn, p.badge.text, p.stage], ['completed', 'Completed', 'Completed']);
});
test('phase says MOCKUP_APPROVED but a design is not approved: the payload says canOrder false with the Gate 2 numbers, the project list keeps the Mockups step open, and the server refuses the order', async () => {
  const w = await world();
  await w.approveAll();
  const ids = Object.values(mockupIds(w));
  // damage the demo state the way a bad seed would: one design goes back to not approved while the phase stays MOCKUP_APPROVED
  w.sqlite.exec('DROP TRIGGER IF EXISTS trg_mockups_edges');
  w.sqlite.prepare("UPDATE mockups SET status = 'submitted', decided_by = NULL, decided_at = NULL, decision_note = NULL WHERE id = ?").run(ids[0]);
  assert.equal(w.phase(), 'MOCKUP_APPROVED');
  const ADMIN = capsForRole('client_admin');
  const d = await getProjectOrders(w.db, { clientId: CLIENT_A, caps: ADMIN, projectNo: w.projectNo });
  assert.equal(d.ordering.canOrder, false);
  assert.deepEqual(d.ordering.gate2, { ok: false, approved: ids.length - 1, total: ids.length });
  const list = await listClientProjects(w.db, { clientId: CLIENT_A, caps: ADMIN, companyName: 'Acme' });
  const p = list.projects.find((x) => x.projectNo === w.projectNo);
  assert.equal(p.steps.find((s) => s.key === 'order').state, 'locked');
  assert.equal(p.steps.find((s) => s.key === 'mockups').state, 'current');
  assert.equal(p.waitingOn, 'you');
  const res = await w.order();
  assert.equal(res.status, 409); assert.equal(await codeOf(res), 'GATE2_NOT_APPROVED');
});
test('thumbnails and colour swatches: the drawer data and the order lines carry the product image, the swatch and the picked design (only for roles that may view mockups)', async () => {
  const w = await world();
  w.sqlite.prepare("UPDATE showcase_products SET colors_json = ? WHERE id = 'p5'").run('[{"id":"red","name":"Red","hex":"#cc0000","image":"/img/tee-red.png"},{"id":"blu","name":"Blue"}]');
  await w.approveAll();
  const get = (caps) => getProjectOrders(w.db, { clientId: CLIENT_A, caps, projectNo: w.projectNo });
  const ADMIN = capsForRole('client_admin');
  const d = await get(ADMIN);
  const by = Object.fromEntries(d.ordering.products.map((p) => [p.productId, p]));
  const fileOf = (pid) => w.sqlite.prepare(`SELECT f.id FROM mockup_files f JOIN mockups m ON m.id = f.mockup_id AND m.picked_option_id = f.option_id WHERE m.project_no = ? AND m.product_id = ? ORDER BY f.position, f.id`).get(w.projectNo, pid).id;
  assert.equal(by.p1.image, '/img/hd.png'); assert.equal(by.p3.image, '', 'no catalogue image: the page shows the neutral placeholder');
  assert.deepEqual([by.p1.design.fileId, by.p1.design.label], [fileOf('p1'), 'A'], 'the picked option main image, by file id (served by the access-checked route)');
  assert.deepEqual(by.p5.colors, [{ id: 'red', name: 'Red', hex: '#cc0000', image: '/img/tee-red.png' }, { id: 'blu', name: 'Blue', hex: '' }]);
  assert.deepEqual(by.p3.colors, [], 'a product without colours has no swatch rows');
  assert.equal(JSON.stringify(d).includes('r2_key'), false);
  const pv = await jsonOf(await w.admin({ action: 'previewClientOrder' }));
  assert.equal(pv.ready, true);
  const pt = Object.fromEntries(pv.products.map((p) => [p.productId, p]));
  assert.deepEqual([pt.p1.design.fileId, pt.p5.colors[0].image, pt.p3.image], [fileOf('p1'), '/img/tee-red.png', ''], "Cyndi's dialog carries the same data");
  assert.equal((await w.order([{ productId: 'p5', colorId: 'red', qty: 2 }, { productId: 'p3', qty: 1 }])).status, 200);
  const o = (await get(ADMIN)).orders[0];
  const tee = o.lines.find((l) => l.productId === 'p5'), tote = o.lines.find((l) => l.productId === 'p3');
  assert.deepEqual([tee.swatch, tee.design.fileId], [{ hex: '#cc0000', image: '/img/tee-red.png' }, fileOf('p5')]);
  assert.equal(tote.swatch, undefined); assert.equal(tote.image, undefined);
  // a role with order.view but without mockup.view gets no design id; a role without order.view gets no lines
  const noMock = new Set([...ADMIN].filter((c) => c !== 'mockup.view'));
  const d2 = await get(noMock);
  assert.ok(d2.ordering.products.every((p) => p.design === undefined)); assert.ok(d2.orders[0].lines.every((l) => l.design === undefined));
  // another company never gets the product data
  assert.equal(await getProjectOrders(w.db, { clientId: 8, caps: ADMIN, projectNo: w.projectNo }), null);
});
// O01: one form opening sends one request key; the same key returns the first order, changed content is refused.
const KEY = 'k-0123456789abcdef';
const keyed = (w, key, items = ITEMS, who = 'admin') => w.post(who, { action: 'confirmOrder', projectNo: w.projectNo, items, requestKey: key });
test('O01: the same request key twice creates one order and returns it again; a changed quantity under the same key is refused with 409; a new key is a new batch', async () => {
  const w = await world();
  await w.approveAll();
  const first = await keyed(w, KEY);
  assert.equal(first.status, 200, JSON.stringify(await jsonOf(first)));
  const a = await jsonOf(first);
  const again = await keyed(w, KEY);
  assert.equal(again.status, 200);
  const b = await jsonOf(again);
  assert.equal(b.orderNo, a.orderNo); assert.equal(b.replayed, true); assert.equal(b.total, a.total);
  assert.equal(w.orders().length, 1);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'order.confirm'"), 1);
  const changed = await keyed(w, KEY, ITEMS.map((i, n) => (n === 0 ? { ...i, qty: 11 } : i)));
  assert.equal(changed.status, 409); assert.equal(await codeOf(changed), 'REQUEST_KEY_REUSED');
  assert.equal(w.orders().length, 1, 'the changed content created nothing');
  const fresh = await keyed(w, 'k-fedcba9876543210', ITEMS.map((i, n) => (n === 0 ? { ...i, qty: 11 } : i)));
  assert.equal(fresh.status, 200);
  assert.equal(w.orders().length, 2);
  assert.match((await jsonOf(fresh)).orderNo, /-02$/);
});
test('O01: two requests with the same key at the same moment make one order', async () => {
  const w = await world();
  await w.approveAll();
  const res = await Promise.all([keyed(w, KEY), keyed(w, KEY)]);
  assert.deepEqual(res.map((r) => r.status), [200, 200]);
  const nos = await Promise.all(res.map(async (r) => (await jsonOf(r)).orderNo));
  assert.equal(nos[0], nos[1]);
  assert.equal(w.orders().length, 1);
});
test('O01: a request key never replays across companies or without the right: another company gets 404, a member without order.confirm gets 403, a bad key gets 400, nothing is written', async () => {
  const w = await world();
  await w.approveAll();
  assert.equal((await keyed(w, KEY)).status, 200);
  const before = w.orders().length;
  assert.equal((await keyed(w, KEY, ITEMS, 'adminB')).status, 404);
  for (const who of ['designer', 'viewer', 'buyer', 'shared']) assert.equal((await keyed(w, KEY, ITEMS, who)).status, 403, who);
  for (const bad of ['short', 'x'.repeat(65), 'has space in it!!', 12345678901234567, {}, []]) {
    const res = await keyed(w, bad);
    assert.equal(res.status, 400, JSON.stringify(bad)); assert.equal(await codeOf(res), 'BAD_REQUEST_KEY');
  }
  assert.equal(w.orders().length, before);
  // the key is stored under the project: the same key on another project of the company does not return this order
  const row = w.sqlite.prepare("SELECT request_key, client_id FROM orders WHERE project_no = ?").get(w.projectNo);
  assert.ok(String(row.request_key).includes(w.projectNo), 'stored with the project number');
  assert.equal(row.client_id, CLIENT_A);
});
test('O01: without a key nothing changes: two identical requests make two orders (a deliberate second batch)', async () => {
  const w = await world();
  await w.approveAll();
  assert.equal((await w.order()).status, 200);
  assert.equal((await w.order()).status, 200);
  assert.equal(w.orders().length, 2);
  assert.ok(w.orders().every((o) => o.request_key == null));
});
