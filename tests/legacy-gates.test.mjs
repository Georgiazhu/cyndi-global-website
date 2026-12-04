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
  w.confirmOrder = (who = 'admin', extra = {}, envOver) => w.post(who, { action: 'confirmOrder', projectNo: w.projectNo, ...extra }, envOver);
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
test('confirmOrder with every mockup approved: the order has exactly the confirmed selection lines, server prices, client_id, phase ORDER_CONFIRMED, audit with revision and hash', async () => {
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
  const p = w.sqlite.prepare('SELECT phase, stage, status FROM client_projects WHERE project_no = ?').get(w.projectNo);
  assert.deepEqual({ ...p }, { phase: 'ORDER_CONFIRMED', stage: 3, status: 'completed' });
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
test('confirmOrder ignores everything in the request body: items, prices, totals, channel, order number, client id, a malicious payload changes nothing', async () => {
  const w = await world();
  await w.approveAll();
  const res = await w.confirmOrder('admin', {
    items: [{ productIndex: 7, qty: 99999, color: 'Gold', size: 'XXL', unitPrice: 0.01, lineTotal: 0.01, setupFee: -500, printFee: -9 }],
    lines: [{ productId: 'q1', qty: 1000, price: 0.01 }], total: 1, unitPrice: 0.01, channel: 'M2', orderNo: 'ORD-26-999-01', clientId: 8, client_id: 8,
    revision: 1, contentHash: 'a'.repeat(64), status: 'shipped', phase: 'COMPLETED', shortlist: [['Evil', 'EVIL-1', 0, '']],
  });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const [order] = w.orders();
  assert.deepEqual(pick(JSON.parse(order.items_json)), pick(EXPECTED_LINES));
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
test('confirmOrder is idempotent: the second call answers 409 ALREADY_CONFIRMED with the existing order number and writes nothing; a concurrent pair makes one order', async () => {
  const w = await world();
  await w.approveAll();
  const first = await jsonOf(await w.confirmOrder());
  const before = snapshot(w.sqlite);
  const second = await w.confirmOrder();
  assert.equal(second.status, 409);
  const body = await jsonOf(second);
  assert.equal(body.code, 'ALREADY_CONFIRMED'); assert.equal(body.orderNo, first.orderNo);
  assert.equal(snapshot(w.sqlite), before);
  assert.equal(w.orders().length, 1);
  // two at the same moment
  const y = await world();
  await y.approveAll();
  const [a, b] = await Promise.all([y.confirmOrder(), y.confirmOrder()]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(y.orders().length, 1);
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
test('the gates are checked against the selection as it is NOW: a re-confirmed selection with a changed quantity orders the new quantity; a new product closes Gate 2 again', async () => {
  const w = await world();
  await w.approveAll();
  await reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A });
  let sheet = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  assert.equal((await w.confirmOrder()).status, 409, 'reopened: closed');
  // change one quantity and confirm again: the approved mockups move to the new revision and the gate opens by itself
  const line = sheet.lines.find((l) => l.productId === 'p3');
  await updateLine(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A, lineNo: line.lineNo, qty: 7, expectedRevision: sheet.revision });
  sheet = (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
  await confirmSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A, expectedRevision: sheet.revision, expectedHash: sheet.contentHash });
  assert.equal(w.phase(), 'MOCKUP_APPROVED');
  const res = await w.confirmOrder();
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const lines = JSON.parse(w.orders()[0].items_json);
  assert.equal(lines.find((l) => l.productId === 'p3').quantity, 7);
  assert.equal(lines.find((l) => l.productId === 'p3').lineTotal, 63);
  // another project state: a new product in the selection needs a new design first
  const x = await world();
  await x.approveAll();
  await reopenSheet(x.db, { clientId: CLIENT_A, projectNo: x.projectNo, actor: ADMIN_A });
  await addLine(x.db, { clientId: CLIENT_A, projectNo: x.projectNo, actor: ADMIN_A, productId: 'p2', size: 'OS', qty: 4 });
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
test('a project that already has an old ORD- order (or phase ORDER_CONFIRMED / COMPLETED) cannot be confirmed again: ALREADY_CONFIRMED, no second order', async () => {
  const w = await world();
  await w.approveAll();
  w.sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, project_no, client_id)
    VALUES ('ORD-26-777-01', 6, 'x', 'x@example.com', '[]', 0, 0, 'confirmed', 't', 't', ?, 7)`).run(w.projectNo);
  const res = await w.confirmOrder();
  assert.equal(res.status, 409);
  const body = await jsonOf(res);
  assert.equal(body.code, 'ALREADY_CONFIRMED'); assert.equal(body.orderNo, 'ORD-26-777-01');
  assert.equal(w.orders().length, 1);
  const y = await world();
  await y.approveAll();
  y.sqlite.prepare("UPDATE client_projects SET phase = 'COMPLETED' WHERE project_no = ?").run(y.projectNo);
  assert.equal((await jsonOf(await y.confirmOrder())).code, 'ALREADY_CONFIRMED');
  assert.equal(y.orders().length, 0);
});
test('the batch guard in the SQL: with the gates closed, the INSERT ... WHERE writes no order even when only the INSERT statement runs', async () => {
  const w = await world();
  await w.approveAll();
  // capture the statements of a real call, then re-run only the INSERT after the selection was reopened
  let captured = null;
  const spy = { prepare: (sql) => w.db.prepare(sql), async batch(statements) { captured = statements; throw new Error('stop here (test)'); } };
  await assert.rejects(mutateDashboard(spy, { id: 6, email: 'admin@example.com' }, { action: 'confirmOrder', projectNo: w.projectNo }, { clientId: CLIENT_A, caps: capsForRole('client_admin') }), /stop here/);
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
test('only three places create an order row: the store order (shared lib), confirmOrder (gated) and the redemption flow; a new one must be reviewed', () => {
  const root = new URL('../functions', import.meta.url).pathname + '/';
  const hits = walk(root).filter((f) => f.endsWith('.js') && /INSERT\s+INTO\s+orders\b/i.test(readFileSync(f, 'utf8'))).map((f) => f.slice(root.length)).sort();
  assert.deepEqual(hits, ['_lib/dashboard.js', '_lib/orders.js', '_lib/redemption.js']);
});
test('nothing but the confirm path and the selection library writes a project phase or the old mockups_json', () => {
  const root = new URL('../functions', import.meta.url).pathname + '/';
  const writers = walk(root).filter((f) => f.endsWith('.js') && /UPDATE\s+client_projects\s+SET[^`'"]*\b(phase|mockups_json|stage)\s*=/i.test(readFileSync(f, 'utf8'))).map((f) => f.slice(root.length)).sort();
  for (const w of writers) assert.ok(['_lib/dashboard.js', '_lib/selection.js', '_lib/mockups.js', '_lib/selection-admin.js'].includes(w), `${w} writes the phase or the old mockups list`);
});
