// Tests of "close the legacy paths that bypass Gate 1 and Gate 2" (the old dashboard actions, the old upload route, the admin
// publishMockups / createOrder actions and the gated confirmOrder). Handlers run against the in-memory D1 stand-in with the real
// migrations (0021 A-D + 0021c), the roles and cookies of tests/helpers/mockup-http-fixture.mjs. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/legacy-gates.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadDashboard, mutateDashboard } from '../functions/_lib/dashboard.js';
import { capsForRole } from '../functions/_lib/capabilities.js';
import { confirmSheet, reopenSheet, addLine, getProjectSelection, updateLine } from '../functions/_lib/selection.js';
import * as dash from '../functions/api/portal/dashboard.js';
import * as upload from '../functions/api/portal/mockup-upload.js';
import * as adminProjects from '../functions/api/admin/projects.js';
import { ADMIN_A, CLIENT_A, count, mockupIds, png, rows } from './helpers/mockup-fixture.mjs';
import { formOf, httpWorld, jsonOf } from './helpers/mockup-http-fixture.mjs';
import * as cApprove from '../functions/api/client/mockups/[id]/approve.js';
import * as cReturn from '../functions/api/client/mockups/[id]/return.js';
import * as aFiles from '../functions/api/admin/mockups/[id]/files.js';
import * as aSubmit from '../functions/api/admin/mockups/[id]/submit.js';

const DASH = '/api/portal/dashboard/';
const TABLES = ['client_projects', 'orders', 'mockups', 'mockup_files', 'project_assets', 'selection_sheets', 'selection_sheet_lines', 'audit_log', 'client_project_activity'];
const snapshot = (sqlite) => JSON.stringify(TABLES.map((t) => {
  try { return sqlite.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all(); } catch { return []; }
}));

async function world(opts) {
  const w = await httpWorld(opts);
  w.post = (who, body, envOver) => w.call(dash.onRequestPost, DASH, { cookie: w.cookies[who], method: 'POST', body, envOver });
  w.confirmOrder = (who = 'admin', extra = {}, envOver) => w.post(who, { action: 'confirmOrder', projectNo: w.projectNo, items: ITEMS, ...extra }, envOver);
  w.approveAll = async () => {
    const ids = Object.values(mockupIds(w));
    for (const id of ids) {
      const up = await w.call(aFiles.onRequestPost, `/api/admin/mockups/${id}/files`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) }, form: formOf(png(id)) });
      assert.equal(up.status, 201, JSON.stringify(await jsonOf(up)));
      const sub = await w.call(aSubmit.onRequestPost, `/api/admin/mockups/${id}/submit`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) } });
      const { mockup } = await jsonOf(sub);
      const ok = await w.call(cApprove.onRequestPost, `/api/client/mockups/${id}/approve`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(id) }, body: { round: mockup.round, contentHash: mockup.contentHash } });
      assert.equal(ok.status, 200, JSON.stringify(await jsonOf(ok)));
    }
  };
  w.phase = () => w.sqlite.prepare('SELECT phase FROM client_projects WHERE project_no = ?').get(w.projectNo).phase;
  w.orders = () => rows(w.sqlite, "SELECT * FROM orders WHERE project_no = ? AND order_no LIKE 'ORD-%'", w.projectNo);
  return w;
}

// ====================================================================================================
// (A) the old mockup actions and routes are gone
// ====================================================================================================
const RETIRED = [
  { action: 'uploadMockup', fileName: 'x.png', imageUrl: '/api/media?key=warehouse%2Fx.png' },
  { action: 'removeMockup', index: 0, reason: 'x' },
  { action: 'returnMockup', reason: 'x' },
  { action: 'confirmMockup' },
];
test('uploadMockup, removeMockup, returnMockup, confirmMockup: 410 USE_MOCKUPS_TAB for every role, whatever the project, nothing is written', async () => {
  const w = await world();
  const before = snapshot(w.sqlite);
  for (const who of ['admin', 'designer', 'viewer', 'buyer', 'shared', 'adminB']) {
    for (const body of RETIRED) {
      for (const projectNo of [w.projectNo, 'PRJ-26-999']) {
        const res = await w.post(who, { ...body, projectNo });
        assert.equal(res.status, 410, `${who} ${body.action}`);
        assert.equal((await jsonOf(res)).code, 'USE_MOCKUPS_TAB');
        assert.match(res.headers.get('Cache-Control'), /no-store/);
      }
    }
  }
  assert.equal(snapshot(w.sqlite), before, 'the database is unchanged');
});
test('the retired actions also fail inside mutateDashboard itself (a caller that skips the endpoint, with or without a scope)', async () => {
  const w = await world();
  const before = snapshot(w.sqlite);
  const user = { id: 6, email: 'admin@example.com' };
  for (const scope of [null, { clientId: CLIENT_A, caps: capsForRole('client_admin') }]) {
    for (const body of RETIRED) {
      await assert.rejects(mutateDashboard(w.db, user, { ...body, projectNo: w.projectNo }, scope), (e) => e.status === 410 && e.code === 'USE_MOCKUPS_TAB');
    }
  }
  assert.equal(snapshot(w.sqlite), before);
});
test('POST /api/portal/mockup-upload: 410 for everybody and every method; no session, storage or database is touched', async () => {
  const w = await world();
  const before = snapshot(w.sqlite);
  for (const [method, cookie] of [['POST', w.cookies.admin], ['POST', undefined], ['GET', w.cookies.admin], ['PUT', w.cookies.designer], ['DELETE', w.cookies.adminB]]) {
    const form = formOf(png(1)); form.append('projectNo', w.projectNo);
    const res = await w.call(upload.onRequest, '/api/portal/mockup-upload', { cookie, method, ...(method === 'POST' ? { form } : {}) });
    assert.equal(res.status, 410, `${method}`);
    assert.equal((await jsonOf(res)).code, 'USE_MOCKUPS_TAB');
  }
  assert.equal(w.bucket.keys().length, 0, 'nothing reached storage');
  assert.equal(snapshot(w.sqlite), before);
  const src = readFileSync(new URL('../functions/api/portal/mockup-upload.js', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /env\.|\.prepare\(|formData|requireClientCapability/);
});
test('admin projects: publishMockups and createOrder answer 410, setStage and publishShortlist stay unknown (400); the database is unchanged', async () => {
  const w = await world();
  const admin = (body, cookie = w.cookies.cyndi) => w.call(adminProjects.onRequestPost, '/api/admin/projects', { cookie, method: 'POST', body });
  const pub = await admin({ action: 'publishMockups', projectNo: w.projectNo, mockups: [{ label: 'x' }], confirm: true });
  assert.equal(pub.status, 410); assert.equal((await jsonOf(pub)).code, 'USE_MOCKUPS_TAB');
  const ord = await admin({ action: 'createOrder', projectNo: w.projectNo, items: [{ productIndex: 0, qty: 1 }] });
  assert.equal(ord.status, 410); assert.equal((await jsonOf(ord)).code, 'USE_CLIENT_CONFIRM');
  // also on an approved project: Cyndi cannot create the order for the client
  await w.approveAll();
  const ord2 = await admin({ action: 'createOrder', projectNo: w.projectNo, items: [{ productIndex: 0, qty: 1 }] });
  assert.equal(ord2.status, 410);
  assert.equal(w.orders().length, 0);
  for (const action of ['setStage', 'publishShortlist']) assert.equal((await admin({ action, projectNo: w.projectNo, stage: 3 })).status, 400, action);
  // a customer cookie (even a client admin) and no cookie are not Cyndi
  assert.equal((await admin({ action: 'createOrder', projectNo: w.projectNo }, w.cookies.admin)).status, 401);
  assert.equal((await admin({ action: 'publishMockups', projectNo: w.projectNo }, null)).status, 401);
  assert.equal(w.phase(), 'MOCKUP_APPROVED', 'the phase did not move');
  assert.equal(count(w.sqlite, 'orders', "order_no LIKE 'ORD-%'"), 0);
});
test('mockups_json is read-only history: the readers still show it, nothing writes it', async () => {
  const w = await world();
  w.sqlite.prepare('UPDATE client_projects SET mockups_json = ? WHERE project_no = ?').run(JSON.stringify([{ label: 'Old design', image: '', by: 'Cyndi Global' }]), w.projectNo);
  const d = await jsonOf(await w.call(dash.onRequestGet, DASH, { cookie: w.cookies.admin }));
  assert.deepEqual(d.projects.find((p) => p.id === w.projectNo).mockups.map((m) => m.label), ['Old design']);
  const src = readFileSync(new URL('../functions/_lib/dashboard.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src.replace(/\/\/.*$/gm, ''), /SET[^`'"]*mockups_json\s*=|mockups_json\s*=\s*\?/, 'no writer of mockups_json is left in dashboard.js');
  assert.doesNotMatch(src, /\['Product', 'ITEM', 0\]/, 'no placeholder order lines');
});

// ====================================================================================================
// (B) confirmOrder under the gates
// ====================================================================================================
// The order request of the new flow: product x colour x size x quantity of the approved Shortlist products (p1, p3, p5).
const ITEMS = [
  { productId: 'p1', colorId: 'blk', size: 'S', qty: 10 },
  { productId: 'p3', colorId: '', size: '', qty: 5 },
  { productId: 'p5', colorId: 'red', size: '', qty: 3 },
  { productId: 'p5', colorId: 'blu', size: '', qty: 2 },
];
const EXPECTED_LINES = [
  { name: 'Hoodie', sku: 'HD-01', size: 'S', quantity: 10, color: 'Black', colorId: 'blk', productId: 'p1', unitPrice: 38, lineTotal: 380 },
  { name: 'Tote', sku: 'TB-03', size: '', quantity: 5, color: '', colorId: '', productId: 'p3', unitPrice: 9, lineTotal: 45 },
  { name: 'Tee', sku: 'TE-05', size: '', quantity: 3, color: 'Red', colorId: 'red', productId: 'p5', unitPrice: 20, lineTotal: 60 },
  { name: 'Tee', sku: 'TE-05', size: '', quantity: 2, color: 'Blue', colorId: 'blu', productId: 'p5', unitPrice: 20, lineTotal: 40 },
];
const pick = (items) => items.map((i) => ({ name: i.name, sku: i.sku, size: i.size, quantity: i.quantity, color: i.color, colorId: i.colorId, productId: i.productId, unitPrice: i.unitPrice, lineTotal: i.lineTotal }));

test('confirmOrder needs order.confirm: designer, viewer, buyer and the shared account get 403 NO_CAPABILITY and nothing is written, even with every gate open', async () => {
  const w = await world();
  await w.approveAll();
  assert.equal(w.phase(), 'MOCKUP_APPROVED');
  const before = snapshot(w.sqlite);
  for (const who of ['designer', 'viewer', 'buyer', 'shared']) {
    const res = await w.confirmOrder(who);
    assert.equal(res.status, 403, who);
    assert.equal((await jsonOf(res)).code, 'NO_CAPABILITY', who);
  }
  assert.equal(snapshot(w.sqlite), before);
  // no session, and a Cyndi cookie, are not a client either
  assert.equal((await w.call(dash.onRequestPost, DASH, { method: 'POST', body: { action: 'confirmOrder', projectNo: w.projectNo } })).status, 401);
  assert.equal((await w.confirmOrder('cyndi')).status, 401);
  // inside the library: the capability is checked again, and a missing client scope is refused
  const user = { id: 6, email: 'admin@example.com' };
  await assert.rejects(mutateDashboard(w.db, user, { action: 'confirmOrder', projectNo: w.projectNo }, { clientId: CLIENT_A, caps: capsForRole('client_designer') }), (e) => e.status === 403 && e.code === 'NO_CAPABILITY');
  await assert.rejects(mutateDashboard(w.db, user, { action: 'confirmOrder', projectNo: w.projectNo }), (e) => e.status === 403);
  assert.equal(snapshot(w.sqlite), before);
});
test('confirmOrder on another company\'s project is a 404 for client B\'s admin; nothing is written', async () => {
  const w = await world();
  await w.approveAll();
  const before = snapshot(w.sqlite);
  const res = await w.confirmOrder('adminB');
  assert.equal(res.status, 404);
  assert.equal((await w.confirmOrder('adminB', { projectNo: 'PRJ-26-999' })).status, 404);
  assert.equal(snapshot(w.sqlite), before);
});
test('confirmOrder before MOCKUP_APPROVED: an open selection, a confirmed selection with todo / submitted / returned mockups: refused with a stable code, nothing written', async () => {
  const w = await world();
  const ids = mockupIds(w);
  // confirmed selection, three todo mockups
  let res = await w.confirmOrder();
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'GATE2_NOT_APPROVED');
  assert.equal(w.phase(), 'SELECTION_CONFIRMED');
  // one approved, one submitted, one returned: still closed
  const approve = async (id) => {
    await w.call(aFiles.onRequestPost, `/api/admin/mockups/${id}/files`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) }, form: formOf(png(id)) });
    const sub = await jsonOf(await w.call(aSubmit.onRequestPost, `/api/admin/mockups/${id}/submit`, { cookie: w.cookies.cyndi, method: 'POST', params: { id: String(id) } }));
    return sub.mockup;
  };
  const m1 = await approve(ids.p1);
  await w.call(cApprove.onRequestPost, `/api/client/mockups/${ids.p1}/approve`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(ids.p1) }, body: { round: m1.round, contentHash: m1.contentHash } });
  await approve(ids.p3); // submitted, waits for the client
  res = await w.confirmOrder();
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'GATE2_NOT_APPROVED', 'one approved, one submitted, one todo');
  const m5 = await approve(ids.p5);
  const ret = await w.call(cReturn.onRequestPost, `/api/client/mockups/${ids.p5}/return`, { cookie: w.cookies.admin, method: 'POST', params: { id: String(ids.p5) }, body: { round: m5.round, reason: 'bigger logo' } });
  assert.equal(ret.status, 200);
  res = await w.confirmOrder();
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'GATE2_NOT_APPROVED', 'a returned mockup keeps the gate closed');
  assert.equal(w.orders().length, 0);
  assert.notEqual(w.phase(), 'ORDER_CONFIRMED');
});
test('confirmOrder with the selection reopened (a draft): GATE1_NOT_CONFIRMED; a project with no selection at all (an old project): GATE1_NOT_CONFIRMED, stage and old lists are not trusted', async () => {
  const w = await world();
  await w.approveAll();
  await reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A });
  let res = await w.confirmOrder();
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'GATE1_NOT_CONFIRMED');
  assert.equal(w.orders().length, 0);
  // an old project: stage 3, a shortlist_json with an item, no selection sheet
  const old = await world({ world: {}, confirm: false });
  old.sqlite.prepare("UPDATE client_projects SET stage = 3, shortlist_json = '[[\"Hoodie\",\"HD-01\",38,\"\"]]', mockups_json = '[{\"label\":\"old\"}]' WHERE project_no = ?").run(old.projectNo);
  old.sqlite.exec('DELETE FROM selection_sheet_lines; DELETE FROM selection_sheets');
  res = await old.confirmOrder('admin', { items: [{ productIndex: 0, qty: 1, color: 'Black', size: 'S' }] });
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'GATE1_NOT_CONFIRMED');
  assert.equal(count(old.sqlite, 'orders', "order_no LIKE 'ORD-%'"), 0);
});
test('confirmOrder with every mockup approved: the order has exactly the requested lines of approved products, server prices, an estimate, client_id, phase ORDER_CONFIRMED, audit with revision and hash', async () => {
  const w = await world();
  await w.approveAll();
  const sheet = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  const res = await w.confirmOrder();
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const out = await jsonOf(res);
  assert.match(out.orderNo, /^ORD-26-\d+-01$/);
  assert.equal(out.total, 525);
  const [order] = w.orders();
  assert.equal(order.order_no, out.orderNo);
  assert.deepEqual(pick(JSON.parse(order.items_json)), pick(EXPECTED_LINES));
  assert.equal(order.total, 525); assert.equal(order.item_count, 20);
  assert.equal(order.client_id, CLIENT_A); assert.equal(order.customer_id, 6);
  assert.equal(order.status, 'confirmed'); assert.equal(order.order_channel, 'M1'); assert.equal(order.source_type, 'INTERNAL_TEAM');
  assert.equal(order.price_state, 'estimate', 'the amount is an estimate until Cyndi sends the final price'); assert.equal(order.shipping_charge, null);
  const p = w.sqlite.prepare('SELECT phase, stage, status FROM client_projects WHERE project_no = ?').get(w.projectNo);
  assert.deepEqual({ ...p }, { phase: 'ORDER_CONFIRMED', stage: 3, status: 'active' }, 'the project stays open until it is closed by hand');
  const audit = rows(w.sqlite, "SELECT * FROM audit_log WHERE action = 'order.confirm'");
  assert.equal(audit.length, 1);
  const after = JSON.parse(audit[0].after_json);
  assert.equal(after.revision, sheet.revision); assert.equal(after.hash, sheet.contentHash); assert.equal(after.project, w.projectNo);
  assert.equal(audit[0].actor_kind, 'client_user'); assert.equal(audit[0].actor_id, '6'); assert.equal(audit[0].client_id, CLIENT_A);
  assert.equal(audit[0].entity_id, out.orderNo);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%ORDER_CONFIRMED%'"), 1);
  assert.ok(!/@/.test(JSON.stringify(audit)), 'no address in the audit row');
  // the dashboard reader shows the order
  const d = await jsonOf(await w.call(dash.onRequestGet, DASH, { cookie: w.cookies.admin }));
  assert.ok(d.orders.some((o) => o.id === out.orderNo));
  // reopening is refused once an order exists (D6)
  await assert.rejects(reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A }), (e) => e.code === 'ORDER_EXISTS');
});
test('confirmOrder ignores everything in the request body but the items (product, colour, size, quantity): prices, totals, channel, order number, client id, a malicious payload changes nothing', async () => {
  const w = await world();
  await w.approveAll();
  // the items are checked against the approved Shortlist and the catalogue: anything else is refused (400) and nothing is written
  const before = snapshot(w.sqlite);
  const bad = [
    [{ productIndex: 7, qty: 99999, color: 'Gold', size: 'XXL', unitPrice: 0.01 }], 'x', {}, [], [{ lineNo: 1, qty: 1 }],
    [{ productId: 'p3', qty: -1 }], [{ productId: 'p3', qty: '3' }], [{ productId: 'p3', qty: 1.5 }], [{ productId: 'p3', qty: 100001 }],
    [{ productId: 'p2', qty: 1, size: 'OS' }],                        // in the catalogue and the Showcase, not on the approved Shortlist
    [{ productId: 'q1', qty: 1 }],                                    // another company's product
    [{ productId: 'p1', colorId: 'gold', size: 'S', qty: 1 }], [{ productId: 'p1', size: 'S', qty: 1 }], [{ productId: 'p1', colorId: 'blk', size: 'XXL', qty: 1 }],
    [{ productId: 'p3', colorId: 'blk', qty: 1 }], [{ productId: 'p3', size: 'M', qty: 1 }],
    [{ productId: 'p3', qty: 0 }],                                    // only zero quantities: nothing to order
  ];
  for (const items of bad) {
    const res = await w.confirmOrder('admin', { items });
    assert.equal(res.status, 400, JSON.stringify(items));
    assert.match((await jsonOf(res)).code, /BAD_ITEMS|BAD_QUANTITY|UNKNOWN_PRODUCT|INVALID_COLOUR|INVALID_SIZE/, JSON.stringify(items));
  }
  assert.equal((await w.confirmOrder('admin', { items: undefined })).status, 400, 'no items: nothing to order');
  assert.equal(snapshot(w.sqlite), before);
  const res = await w.confirmOrder('admin', {
    lines: [{ productId: 'q1', qty: 1000, price: 0.01 }], total: 1, unitPrice: 0.01, channel: 'M2', orderNo: 'ORD-26-999-01', clientId: 8, client_id: 8,
    revision: 1, contentHash: 'a'.repeat(64), status: 'shipped', phase: 'COMPLETED', shortlist: [['Evil', 'EVIL-1', 0, '']], unitPrices: [{ productId: 'p1', unitPrice: 0.01 }],
    items: [...ITEMS.map((i) => ({ ...i, unitPrice: 0.01, lineTotal: 0 })), { productId: 'p1', colorId: 'blk', size: 'M', qty: 0 }],
  });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const [order] = w.orders();
  assert.deepEqual(pick(JSON.parse(order.items_json)), pick(EXPECTED_LINES), 'zero quantities are not part of the order; prices come from the server');
  assert.equal(order.total, 525); assert.equal(order.client_id, CLIENT_A); assert.equal(order.order_channel, 'M1'); assert.equal(order.status, 'confirmed');
  assert.notEqual(order.order_no, 'ORD-26-999-01');
  assert.ok(!order.items_json.includes('Gold') && !order.items_json.includes('EVIL'));
  // and an old shortlist_json does not matter either
  const x = await world();
  x.sqlite.prepare("UPDATE client_projects SET shortlist_json = '[[\"Evil\",\"EVIL-1\",0.01,\"\"]]' WHERE project_no = ?").run(x.projectNo);
  await x.approveAll();
  assert.equal((await x.confirmOrder()).status, 200);
  assert.deepEqual(pick(JSON.parse(x.orders()[0].items_json)), pick(EXPECTED_LINES));
});
test('the unit price is the quantity tier of the TOTAL quantity of the product (all colours and sizes); the same product, colour and size twice is summed', async () => {
  const w = await world();
  await w.approveAll();
  const res = await w.confirmOrder('admin', { items: [
    { productId: 'p1', colorId: 'blk', size: 'S', qty: 60 }, { productId: 'p1', colorId: 'blk', size: 'M', qty: 30, note: 'names on the back' },
    { productId: 'p1', colorId: 'blk', size: 'S', qty: 10 },
  ] });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const lines = JSON.parse(w.orders()[0].items_json);
  assert.deepEqual(lines.map((l) => [l.size, l.quantity, l.unitPrice, l.lineTotal]), [['S', 70, 30, 2100], ['M', 30, 30, 900]], '100 pieces of the hoodie: the 100+ tier for every line');
  assert.equal(lines[1].note, 'names on the back');
});
test('no cap: a second (and third) order of the same products is placed with its own number; a concurrent pair makes two orders', async () => {
  const w = await world();
  await w.approveAll();
  const first = await jsonOf(await w.confirmOrder());
  const second = await w.confirmOrder('admin', { items: [{ productId: 'p3', qty: 500 }] });
  assert.equal(second.status, 200, JSON.stringify(await jsonOf(second)));
  const out = await jsonOf(second);
  assert.notEqual(out.orderNo, first.orderNo);
  assert.equal(w.orders().length, 2);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%ORDER_CONFIRMED%'"), 1, 'only the first order moves the phase');
  // two at the same moment
  const y = await world();
  await y.approveAll();
  const [a, b] = await Promise.all([y.confirmOrder(), y.confirmOrder()]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal(new Set(y.orders().map((o) => o.order_no)).size, 2);
});
test('a reopen between the check and the write blocks the order: the guard inside the batch rolls everything back', async () => {
  const w = await world();
  await w.approveAll();
  let reopened = false;
  const racing = {
    prepare: (sql) => w.db.prepare(sql),
    async batch(statements) {
      if (!reopened) { reopened = true; await reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A }); }
      return w.db.batch(statements);
    },
  };
  const res = await w.confirmOrder('admin', {}, { DB: racing });
  assert.equal(reopened, true, 'the reopen ran between the checks and the batch');
  assert.equal(res.status, 409);
  assert.equal((await jsonOf(res)).code, 'STALE_VERSION');
  assert.equal(w.orders().length, 0);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'order.confirm'"), 0);
  assert.notEqual(w.phase(), 'ORDER_CONFIRMED');
  assert.equal(w.sqlite.prepare('SELECT status FROM selection_sheets WHERE project_no = ?').get(w.projectNo).status, 'draft', 'the reopen itself stands');
  // the INSERT ... WHERE alone (without the guard statement in front of it) also writes nothing when the gate is closed
  const sql = readFileSync(new URL('../functions/_lib/dashboard.js', import.meta.url), 'utf8');
  assert.match(sql, /INSERT INTO orders[\s\S]{0,400}SELECT \?5[\s\S]{0,300}WHERE \$\{gates\}/);
});
test('the gates are checked against the selection as it is NOW: a re-confirmed selection with a changed note opens the gate again; a new product closes Gate 2 again', async () => {
  const w = await world();
  await w.approveAll();
  await reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A });
  let sheet = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  assert.equal((await w.confirmOrder()).status, 409, 'reopened: closed');
  // change one note and confirm again: the approved mockups move to the new revision and the gate opens by itself
  const line = sheet.lines.find((l) => l.productId === 'p3');
  await updateLine(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A, lineNo: line.lineNo, note: 'natural colour', expectedRevision: sheet.revision });
  sheet = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  await confirmSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A, expectedRevision: sheet.revision, expectedHash: sheet.contentHash });
  assert.equal(w.phase(), 'MOCKUP_APPROVED');
  const res = await w.confirmOrder('admin', { items: [{ productId: 'p3', qty: 7 }] });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const lines = JSON.parse(w.orders()[0].items_json);
  assert.equal(lines.find((l) => l.productId === 'p3').quantity, 7);
  assert.equal(lines.find((l) => l.productId === 'p3').lineTotal, 63);
  // another project state: a new product in the selection needs a new design first
  const x = await world();
  await x.approveAll();
  await reopenSheet(x.db, { clientId: CLIENT_A, projectNo: x.projectNo, actor: ADMIN_A });
  await addLine(x.db, { clientId: CLIENT_A, projectNo: x.projectNo, actor: ADMIN_A, productId: 'p2' });
  const s2 = (await getProjectSelection(x.db, { clientId: CLIENT_A, projectNo: x.projectNo })).sheet;
  await confirmSheet(x.db, { clientId: CLIENT_A, projectNo: x.projectNo, actor: ADMIN_A, expectedRevision: s2.revision, expectedHash: s2.contentHash });
  const closed = await x.confirmOrder();
  assert.equal(closed.status, 409); assert.equal((await jsonOf(closed)).code, 'GATE2_NOT_APPROVED');
  assert.equal(x.orders().length, 0);
});
test('a product that is hidden or has no price blocks the order with a stable code and writes nothing; no placeholder line is ever made', async () => {
  const w = await world();
  await w.approveAll();
  const before = snapshot(w.sqlite);
  w.sqlite.prepare("UPDATE showcase_products SET hidden = 1 WHERE id = 'p3'").run();
  let res = await w.confirmOrder();
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'PRODUCT_UNAVAILABLE');
  assert.equal(snapshot(w.sqlite), before, 'unchanged by the refused call');
  w.sqlite.prepare("UPDATE showcase_products SET hidden = 0 WHERE id = 'p3'").run();
  w.sqlite.prepare("UPDATE showcase_products SET pricing_json = '[]' WHERE id = 'p5'").run();
  res = await w.confirmOrder();
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'PRICE_MISSING');
  w.sqlite.prepare("UPDATE showcase_products SET pricing_json = '[{\"quantity\":1,\"price\":0}]' WHERE id = 'p5'").run();
  assert.equal((await w.confirmOrder()).status, 409, 'a zero price is no price');
  assert.equal(w.orders().length, 0);
  assert.equal(w.phase(), 'MOCKUP_APPROVED');
  // a deleted product row (the line has no product any more)
  w.sqlite.prepare("UPDATE showcase_products SET pricing_json = '[{\"quantity\":1,\"price\":20}]' WHERE id = 'p5'").run();
  w.sqlite.prepare("UPDATE showcase_products SET client_id = 8 WHERE id = 'p1'").run();
  res = await w.confirmOrder();
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'PRODUCT_UNAVAILABLE', 'a product of another company is not a product of this selection');
  assert.equal(w.orders().length, 0);
});
test('an older ORD- order without a batch (empty items) does not block a new order; a completed project does (PROJECT_COMPLETED), and nothing is written', async () => {
  const w = await world();
  await w.approveAll();
  w.sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, project_no, client_id)
    VALUES ('ORD-26-777-01', 6, 'x', 'x@example.com', '[]', 0, 0, 'confirmed', 't', 't', ?, 7)`).run(w.projectNo);
  const res = await w.confirmOrder();
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  assert.equal(w.orders().length, 2);
  const y = await world();
  await y.approveAll();
  y.sqlite.prepare("UPDATE client_projects SET phase = 'COMPLETED' WHERE project_no = ?").run(y.projectNo);
  const before = snapshot(y.sqlite);
  const done = await y.confirmOrder();
  assert.equal(done.status, 409); assert.equal((await jsonOf(done)).code, 'PROJECT_COMPLETED');
  assert.equal(y.orders().length, 0);
  assert.equal(snapshot(y.sqlite), before);
});
test('the batch guard in the SQL: with the gates closed, the INSERT ... WHERE writes no order even when only the INSERT statement runs', async () => {
  const w = await world();
  await w.approveAll();
  // capture the statements of a real call, then re-run only the INSERT after the selection was reopened
  let captured = null;
  const spy = { prepare: (sql) => w.db.prepare(sql), async batch(statements) { captured = statements; throw new Error('stop here (test)'); } };
  await assert.rejects(mutateDashboard(spy, { id: 6, email: 'admin@example.com' }, { action: 'confirmOrder', projectNo: w.projectNo, items: ITEMS }, { clientId: CLIENT_A, caps: capsForRole('client_admin') }), /stop here/);
  assert.ok(captured && captured.length >= 6);
  const insert = captured.find((s) => /^\s*INSERT INTO orders/.test(s.sql));
  assert.ok(insert);
  await reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A });
  const r = w.sqlite.prepare(insert.sql).run(...insert.args);
  assert.equal(Number(r.changes), 0, 'the INSERT ... WHERE inserted nothing');
  assert.equal(w.orders().length, 0);
  // and the guard statement in front fails on its own
  const guard = captured[0];
  assert.throws(() => w.sqlite.prepare(guard.sql).run(...guard.args), /batch_guard/);
});
test('loadDashboard keeps working for projects without a selection sheet (old demo and legacy rows still display)', async () => {
  const w = await world({ confirm: false });
  w.sqlite.exec('DELETE FROM selection_sheet_lines; DELETE FROM selection_sheets; DELETE FROM mockups');
  w.sqlite.prepare("UPDATE client_projects SET shortlist_json = '[[\"Old hoodie\",\"OLD-1\",30,\"\"]]', mockups_json = '[{\"label\":\"Old\"}]' WHERE project_no = ?").run(w.projectNo);
  const d = await loadDashboard(w.db, { id: 6, email: 'admin@example.com' }, { clientId: CLIENT_A, caps: capsForRole('client_admin') });
  const p = d.projects.find((x) => x.id === w.projectNo);
  assert.deepEqual(p.shortlist.map((r) => r[0]), ['Old hoodie']);
  assert.deepEqual(p.mockups.map((m) => m.label), ['Old']);
});

// ---- census: no page calls a retired endpoint, and only the known code can create an order -------------------------------------------
import { readdirSync as readDirSync, statSync as statPath } from 'node:fs';
function walk(dir, out = []) {
  for (const name of readDirSync(dir)) {
    const p = `${dir.replace(/\/$/, '')}/${name}`;
    if (statPath(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
test('no portal or admin page calls a retired endpoint or action (no dead buttons)', () => {
  const root = new URL('../product-showcase/public/', import.meta.url).pathname;
  const files = walk(root).filter((f) => /\.(html|js)$/.test(f));
  const retired = /mockup-upload|action\s*:\s*['"](uploadMockup|removeMockup|returnMockup|confirmMockup|publishMockups|createOrder)['"]/;
  for (const f of files) assert.doesNotMatch(readFileSync(f, 'utf8'), retired, `${f} calls a retired endpoint or action`);
});
test('only three places create an order row: the store order (shared lib), the project order step (gated, one shared function) and the redemption flow; a new one must be reviewed', () => {
  const root = new URL('../functions', import.meta.url).pathname + '/';
  const hits = walk(root).filter((f) => f.endsWith('.js') && /INSERT\s+INTO\s+orders\b/i.test(readFileSync(f, 'utf8'))).map((f) => f.slice(root.length)).sort();
  assert.deepEqual(hits, ['_lib/dashboard.js', '_lib/orders.js', '_lib/redemption.js']);
  // dashboard.js has exactly ONE insert of an order row: the shared function that the client confirm and Cyndi's create both call (the gates cannot drift apart)
  const dashSrc = readFileSync(`${root}_lib/dashboard.js`, 'utf8').replace(/^\s*\/\/.*$/gm, '');
  assert.equal((dashSrc.match(/INSERT\s+INTO\s+orders\b/gi) || []).length, 1);
  assert.equal((dashSrc.match(/\bplaceProjectOrder\(/g) || []).length, 3, 'the definition and exactly two callers (confirm, create for client)');
  assert.match(dashSrc, /async function confirmProjectOrder[\s\S]*?return placeProjectOrder\(/);
  assert.match(dashSrc, /export async function adminCreateOrderForClient[\s\S]*?return placeProjectOrder\(/);
  // no admin route inserts or updates orders itself except the fee editor and the status routes that already existed; none calls the old create
  const route = readFileSync(`${root}api/admin/projects.js`, 'utf8');
  assert.doesNotMatch(route, /INSERT\s+INTO/i);
  assert.match(route, /case 'createOrder': \{[\s\S]*?adminCreateOrder\(/, 'the old create stays wired to the 410 stub');
});
test('nothing but the confirm path and the selection library writes a project phase or the old mockups_json', () => {
  const root = new URL('../functions', import.meta.url).pathname + '/';
  const writers = walk(root).filter((f) => f.endsWith('.js') && /UPDATE\s+client_projects\s+SET[^`'"]*\b(phase|mockups_json|stage)\s*=/i.test(readFileSync(f, 'utf8'))).map((f) => f.slice(root.length)).sort();
  for (const w of writers) assert.ok(['_lib/dashboard.js', '_lib/selection.js', '_lib/mockups.js', '_lib/selection-admin.js', '_lib/admin-project-status.js'].includes(w), `${w} writes the phase or the old mockups list`);
});

// ====================================================================================================
// (D) Cyndi's "Create order for client" (admin route createOrderForClient): the same gated path as the client's confirm, on the client's behalf
// ====================================================================================================
const adminCall = (w, body, cookie) => w.call(adminProjects.onRequestPost, '/api/admin/projects', { cookie: cookie === undefined ? w.cookies.cyndi : cookie, method: 'POST', body });
const forClient = (w, extra = {}, cookie) => adminCall(w, { action: 'createOrderForClient', projectNo: w.projectNo, items: ITEMS, ...extra }, cookie);
test('create order for client: Gate 1, Gate 2 and the phase are enforced exactly as for the client; nothing is written when closed', async () => {
  const w = await world();
  const before = snapshot(w.sqlite);
  // confirmed selection, mockups still todo
  let res = await forClient(w);
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'GATE2_NOT_APPROVED');
  const pv = await jsonOf(await adminCall(w, { action: 'previewClientOrder', projectNo: w.projectNo }));
  assert.equal(pv.ready, false); assert.equal(pv.code, 'GATE2_NOT_APPROVED');
  assert.equal(snapshot(w.sqlite), before);
  // one approved is not enough either; approve everything, then reopen the selection: Gate 1
  await w.approveAll();
  await reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A });
  res = await forClient(w);
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'GATE1_NOT_CONFIRMED');
  assert.equal(w.orders().length, 0);
  // a project with no selection at all (old project): closed, the old stage and lists are not trusted
  const old = await world({ world: {}, confirm: false });
  old.sqlite.prepare("UPDATE client_projects SET stage = 3, shortlist_json = '[[\"Hoodie\",\"HD-01\",38,\"\"]]' WHERE project_no = ?").run(old.projectNo);
  old.sqlite.exec('DELETE FROM selection_sheet_lines; DELETE FROM selection_sheets');
  res = await forClient(old, { items: [{ productIndex: 0, qty: 1 }] });
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'GATE1_NOT_CONFIRMED');
  assert.equal(old.orders().length, 0);
  // an unknown project is a 404
  assert.equal((await forClient(w, { projectNo: 'PRJ-26-999' })).status, 404);
  assert.equal((await adminCall(w, { action: 'createOrderForClient' })).status, 400);
});
test('create order for client: the lines are the requested products of the confirmed selection; prices, totals, channel in the body are ignored; the phase moves and the old create stays 410', async () => {
  const w = await world();
  await w.approveAll();
  const sheet = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  const res = await forClient(w, {
    lines: [{ productId: 'q1', qty: 1000, price: 0.01 }],
    total: 1, channel: 'M2', orderNo: 'ORD-26-999-01', clientId: 8, status: 'shipped', phase: 'COMPLETED', shortlist: [['Evil', 'EVIL-1', 0, '']],
  });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const out = await jsonOf(res);
  const [order] = w.orders();
  assert.equal(order.order_no, out.orderNo); assert.notEqual(order.order_no, 'ORD-26-999-01');
  assert.deepEqual(pick(JSON.parse(order.items_json)), pick(EXPECTED_LINES), 'exactly the requested lines, tier prices where Cyndi entered none');
  assert.equal(order.price_state, 'estimate');
  assert.equal(order.total, 525); assert.equal(order.client_id, CLIENT_A); assert.equal(order.order_channel, 'M1'); assert.equal(order.status, 'confirmed');
  assert.ok(!order.items_json.includes('Gold') && !order.items_json.includes('EVIL'));
  assert.deepEqual({ ...w.sqlite.prepare('SELECT phase, stage, status FROM client_projects WHERE project_no = ?').get(w.projectNo) }, { phase: 'ORDER_CONFIRMED', stage: 3, status: 'active' });
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%ORDER_CONFIRMED%'"), 1);
  assert.equal(count(w.sqlite, 'client_project_activity', "action = 'order_created'"), 1);
  // the confirmed selection stands as it was and cannot be reopened (D6), exactly as after the client's confirm
  assert.equal((await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet.contentHash, sheet.contentHash);
  await assert.rejects(reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A }), (e) => e.code === 'ORDER_EXISTS');
  // the old free-form create is still impossible
  assert.equal((await adminCall(w, { action: 'createOrder', projectNo: w.projectNo, items: [{ productIndex: 0, qty: 1 }] })).status, 410);
});
test('create order for client: the unit prices Cyndi enters (per product) are stored and priced into the totals; a product without one keeps the tier price; bad prices and unknown products are 400 and write nothing', async () => {
  const w = await world();
  await w.approveAll();
  const before = snapshot(w.sqlite);
  for (const bad of [[{ productId: 'p1', unitPrice: 0 }], [{ productId: 'p1', unitPrice: -3 }], [{ productId: 'p1', unitPrice: 'abc' }], [{ productId: 'p1', unitPrice: null }], [{ productId: 'p1', unitPrice: 1e9 }],
    [{ productId: 'zz', unitPrice: 5 }], [{ productId: 'p2', unitPrice: 5 }], [{ productId: 'p1', unitPrice: 5 }, { productId: 'p1', unitPrice: 6 }], 'x', { productId: 'p1', unitPrice: 5 }, [{ unitPrice: 5 }]]) {
    const res = await forClient(w, { unitPrices: bad });
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.match((await jsonOf(res)).code, /BAD_PRICE|UNKNOWN_PRODUCT/);
  }
  assert.equal(snapshot(w.sqlite), before);
  const res = await forClient(w, { unitPrices: [{ productId: 'p1', unitPrice: 40.456 }, { productId: 'p3', unitPrice: '10.5' }] });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const items = JSON.parse(w.orders()[0].items_json);
  assert.equal(items[0].unitPrice, 40.46); assert.equal(items[0].lineTotal, 404.6);
  assert.equal(items[1].unitPrice, 10.5); assert.equal(items[1].lineTotal, 52.5);
  assert.equal(items[2].unitPrice, 20); assert.equal(items[3].unitPrice, 20);
  assert.equal(w.orders()[0].total, 404.6 + 52.5 + 60 + 40);
  assert.equal(JSON.parse(rows(w.sqlite, "SELECT after_json FROM audit_log WHERE action = 'order.create_on_behalf'")[0].after_json).pricedProducts, 2);
  // the admin fee editor still works on this order
  const priced = await adminCall(w, { action: 'updateOrderPricing', orderNo: w.orders()[0].order_no, lines: [{ index: 0, setupFee: 10, printFee: 0, decoration: 'print' }] });
  assert.equal(priced.status, 200);
  assert.equal(JSON.parse(w.orders()[0].items_json)[0].productId, 'p1', 'the fee editor keeps the product and colour ids of the line');
});
test('create order for client: a product without a tier price needs the price Cyndi enters (PRICE_MISSING otherwise), a hidden product still blocks', async () => {
  const w = await world();
  await w.approveAll();
  w.sqlite.prepare("UPDATE showcase_products SET pricing_json = '[]' WHERE id = 'p5'").run();
  let res = await forClient(w);
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'PRICE_MISSING');
  const pv = await jsonOf(await adminCall(w, { action: 'previewClientOrder', projectNo: w.projectNo }));
  assert.equal(pv.ready, true);
  assert.deepEqual(pv.products.map((p) => p.productId), ['p1', 'p3', 'p5'], 'the approved products, no remaining quantities');
  assert.deepEqual(pv.products.find((p) => p.sku === 'TE-05').colors.map((c) => c.id), ['red', 'blu']);
  assert.equal(pv.products.find((p) => p.sku === 'TE-05').tierUnitPrice, null);
  assert.equal(pv.products.find((p) => p.sku === 'HD-01').moq, 1);
  assert.ok(!('remaining' in pv.products[0]));
  assert.equal(w.orders().length, 0);
  const priced = [{ productId: 'p5', unitPrice: 22 }];
  w.sqlite.prepare("UPDATE showcase_products SET hidden = 1 WHERE id = 'p3'").run();
  res = await forClient(w, { unitPrices: priced });
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'PRODUCT_UNAVAILABLE');
  w.sqlite.prepare("UPDATE showcase_products SET hidden = 0 WHERE id = 'p3'").run();
  res = await forClient(w, { unitPrices: priced });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  assert.equal(w.orders()[0].total, 380 + 45 + 5 * 22);
});
test('create order for client: the order is marked as created by Cyndi on behalf of the client (audit row with the admin id and the time, no personal data) and Portal and admin show it', async () => {
  const w = await world();
  await w.approveAll();
  const out = await jsonOf(await forClient(w));
  const audit = rows(w.sqlite, "SELECT * FROM audit_log WHERE action = 'order.create_on_behalf'");
  assert.equal(audit.length, 1);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'order.confirm'"), 0, 'it is not recorded as the client\'s confirm');
  assert.equal(audit[0].actor_kind, 'cyndi_admin'); assert.equal(audit[0].actor_id, 'ops-a');
  assert.equal(audit[0].entity, 'order'); assert.equal(audit[0].entity_id, out.orderNo); assert.equal(audit[0].client_id, CLIENT_A);
  assert.ok(audit[0].at && !Number.isNaN(Date.parse(audit[0].at)));
  const after = JSON.parse(audit[0].after_json);
  assert.equal(after.onBehalf, true); assert.equal(after.project, w.projectNo); assert.equal(after.total, 525); assert.equal(after.units, 20);
  assert.ok(!/@/.test(JSON.stringify(audit)), 'no address in the audit row');
  assert.equal(rows(w.sqlite, "SELECT * FROM audit_log WHERE action = 'project.phase' AND after_json LIKE '%ORDER_CONFIRMED%'")[0].actor_kind, 'cyndi_admin');
  const act = rows(w.sqlite, "SELECT * FROM client_project_activity WHERE action = 'order_created'")[0];
  assert.match(act.detail, /by Cyndi on behalf of the client/);
  // Portal: the client sees the marker, never the admin id
  const d = await jsonOf(await w.call(dash.onRequestGet, DASH, { cookie: w.cookies.admin }));
  const portal = d.orders.find((o) => o.id === out.orderNo);
  assert.ok(portal.createdOnBehalf && portal.createdOnBehalf.at && typeof portal.createdOnBehalf.for === 'string');
  assert.ok(!JSON.stringify(portal.createdOnBehalf).includes('ops-a'));
  // Admin: marker with the admin id, the same order shape otherwise
  const list = await jsonOf(await w.call(adminProjects.onRequestGet, '/api/admin/projects', { cookie: w.cookies.cyndi }));
  const proj = list.projects.find((p) => p.id === w.projectNo);
  assert.equal(proj.phase, 'ORDER_CONFIRMED');
  assert.equal(proj.orders.find((o) => o.id === out.orderNo).createdOnBehalf.by, 'ops-a');
  // a client's own confirm carries no marker
  const x = await world();
  await x.approveAll();
  const mine = await jsonOf(await x.confirmOrder());
  const dx = await jsonOf(await x.call(dash.onRequestGet, DASH, { cookie: x.cookies.admin }));
  assert.equal(dx.orders.find((o) => o.id === mine.orderNo).createdOnBehalf, null);
});
test('create order for client: only a Cyndi admin session may call it; a client user (any role), another cookie and no cookie get 401 and nothing is written', async () => {
  const w = await world();
  await w.approveAll();
  const before = snapshot(w.sqlite);
  for (const who of ['admin', 'designer', 'viewer', 'buyer', 'shared', 'adminB']) {
    for (const action of ['createOrderForClient', 'previewClientOrder']) {
      const res = await adminCall(w, { action, projectNo: w.projectNo }, w.cookies[who]);
      assert.ok([401, 403].includes(res.status), `${who} ${action} ${res.status}`);
    }
  }
  for (const action of ['createOrderForClient', 'previewClientOrder']) assert.equal((await adminCall(w, { action, projectNo: w.projectNo }, null)).status, 401);
  assert.equal(snapshot(w.sqlite), before);
  assert.equal(w.phase(), 'MOCKUP_APPROVED');
});
test('create order for client: no cap, so a double submit and the client order at the same moment each make their own order; a reopen between Cyndi\'s read and write writes nothing', async () => {
  const w = await world();
  await w.approveAll();
  const results = await Promise.all([w.confirmOrder(), forClient(w)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  assert.equal(new Set(w.orders().map((o) => o.order_no)).size, 2);
  assert.equal(count(w.sqlite, 'audit_log', "action IN ('order.confirm', 'order.create_on_behalf')"), 2);
  assert.equal(count(w.sqlite, 'audit_log', "action = 'project.phase' AND after_json LIKE '%ORDER_CONFIRMED%'"), 1);
  assert.equal(w.phase(), 'ORDER_CONFIRMED');
  // the gate re-check inside the batch: the client reopens between Cyndi's read and write -> nothing is written
  const z = await world();
  await z.approveAll();
  let reopened = false;
  const racing = { prepare: (sql) => z.db.prepare(sql), async batch(st) { if (!reopened) { reopened = true; await reopenSheet(z.db, { clientId: CLIENT_A, projectNo: z.projectNo, actor: ADMIN_A }); } return z.db.batch(st); } };
  const res = await z.call(adminProjects.onRequestPost, '/api/admin/projects', { cookie: z.cookies.cyndi, method: 'POST', body: { action: 'createOrderForClient', projectNo: z.projectNo, items: ITEMS }, envOver: { DB: racing } });
  assert.equal(res.status, 409); assert.equal((await jsonOf(res)).code, 'STALE_VERSION');
  assert.equal(z.orders().length, 0);
  assert.equal(count(z.sqlite, 'audit_log', "action = 'order.create_on_behalf'"), 0);
});
test('create order for client: a project that already has an order takes another one (no cap); a completed project answers PROJECT_COMPLETED and nothing is written', async () => {
  const w = await world();
  await w.approveAll();
  await jsonOf(await w.confirmOrder());
  const pv = await jsonOf(await adminCall(w, { action: 'previewClientOrder', projectNo: w.projectNo }));
  assert.equal(pv.ready, true);
  assert.equal((await forClient(w)).status, 200);
  assert.equal(w.orders().length, 2);
  const y = await world();
  await y.approveAll();
  y.sqlite.prepare("UPDATE client_projects SET phase = 'COMPLETED' WHERE project_no = ?").run(y.projectNo);
  const before = snapshot(y.sqlite);
  assert.equal((await jsonOf(await forClient(y))).code, 'PROJECT_COMPLETED');
  assert.equal(y.orders().length, 0);
  assert.equal(snapshot(y.sqlite), before);
});
test('create order for client: the admin page has the button (disabled with the reason unless the project is at MOCKUP_APPROVED) and the confirm dialog with unit price inputs', () => {
  const page = readFileSync(new URL('../product-showcase/public/admin/project-workbench.html', import.meta.url), 'utf8');
  assert.match(page, /id="createForClient"'\+\(gate\.ok\?'':' disabled'\)/);
  assert.match(page, /Waiting for the client to approve all mockups/);
  assert.match(page, /p\.phase==='MOCKUP_APPROVED'\|\|p\.phase==='ORDER_CONFIRMED'/);
  assert.match(page, /action:'previewClientOrder'/); assert.match(page, /action:'createOrderForClient'/);
  assert.match(page, /data-up=/); assert.match(page, /data-q=/); assert.match(page, /Mark project as completed/);
  assert.match(page, /Created by Cyndi on behalf of/);
  // the Portal marks such an order in the project's Purchase order step (project-views.js), not on a separate Purchase Orders tab
  const portal = readFileSync(new URL('../product-showcase/public/portal/dashboard/project-views.js', import.meta.url), 'utf8');
  assert.match(portal, /on your behalf/);
});
