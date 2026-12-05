// Tests of the rule "a hidden product (hidden = 1) is never offered to clients, and Cyndi cannot add it to a project's Showcase list"
// for the project Showcase list and the selection sheet (steps 1-3), at every place that lists, adds or confirms products:
// the library (setShowcaseItems, addShowcaseItem, addLine, updateLine, confirmSheet, legacy conversion), the Cyndi item endpoints,
// the client Showcase and Shortlist endpoints, roles and company isolation, and the exception: a CONFIRMED sheet is never re-checked.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/selection-hidden.test.mjs   Every name and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import {
  addLine, addShowcaseItem, getShowcase, legacyAddToDraft, legacyShortlistToDraft, setShowcaseItems, updateLine,
} from '../functions/_lib/selection.js';
import * as cSelection from '../functions/api/client/projects/[projectNo]/selection.js';
import * as cConfirm from '../functions/api/client/projects/[projectNo]/selection/confirm.js';
import * as cShowcase from '../functions/api/client/projects/[projectNo]/showcase.js';
import * as cShortlist from '../functions/api/client/shortlist.js';
import * as aShowcase from '../functions/api/admin/projects/[projectNo]/showcase.js';
import * as aItems from '../functions/api/admin/projects/[projectNo]/showcase/items.js';
import * as aItem from '../functions/api/admin/projects/[projectNo]/showcase/items/[key].js';
import * as aLegacy from '../functions/api/admin/projects/[projectNo]/showcase/from-legacy.js';
import { count, rows } from './helpers/selection-fixture.mjs';
import { CLIENT_A, CLIENT_B, CYNDI, jsonOf, selHttpWorld } from './helpers/selection-http-fixture.mjs';

// p1 hoodie, p2 cap, p3 tote, p5 tee are on client A's published Showcase; p7 mug is in A's catalogue but on no list; q1 is client B's.
const hide = (w, ...ids) => ids.forEach((id) => w.sqlite.prepare('UPDATE showcase_products SET hidden = 1 WHERE id = ?').run(id));
const unhide = (w, ...ids) => ids.forEach((id) => w.sqlite.prepare('UPDATE showcase_products SET hidden = 0 WHERE id = ?').run(id));
const add = (productId, qty = 1, extra = {}) => ({ op: 'add', productId, qty, ...extra });
const sheetPath = (no) => `/api/client/projects/${no}/selection`;
const put = (w, who, lines, no = w.projectNo) => w.call(cSelection.onRequestPut, sheetPath(no), {
  cookie: w.cookies[who], method: 'PUT', params: { projectNo: no }, body: { lines } });
const confirm = (w, who, body, no = w.projectNo) => w.call(cConfirm.onRequestPost, `${sheetPath(no)}/confirm`, {
  cookie: w.cookies[who], method: 'POST', params: { projectNo: no }, body });
const showcaseOf = (w, who, no = w.projectNo) => w.call(cShowcase.onRequestGet, `/api/client/projects/${no}/showcase`, { cookie: w.cookies[who], params: { projectNo: no } });
const listOf = async (w, who, no = w.projectNo) => (await jsonOf(await w.call(cShortlist.onRequestGet, `/api/client/shortlist?projectNo=${no}`, { cookie: w.cookies[who] }))).projects[0];
const aGet = (w, no = w.projectNo) => w.call(aShowcase.onRequestGet, `/api/admin/projects/${no}/showcase`, { cookie: w.cookies.cyndi, params: { projectNo: no } });
const aSet = (w, items, no = w.projectNo) => w.call(aItems.onRequestPut, `/api/admin/projects/${no}/showcase/items`, { cookie: w.cookies.cyndi, method: 'PUT', params: { projectNo: no }, body: { items } });
const aAdd = (w, item, no = w.projectNo) => w.call(aItems.onRequestPost, `/api/admin/projects/${no}/showcase/items`, { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: no }, body: item });
const aDel = (w, key, no = w.projectNo) => w.call(aItem.onRequestDelete, `/api/admin/projects/${no}/showcase/items/${key}`, { cookie: w.cookies.cyndi, method: 'DELETE', params: { projectNo: no, key } });
const itemIds = (w, no = w.projectNo) => rows(w.sqlite, 'SELECT product_id FROM project_showcase_items WHERE project_no = ? ORDER BY sort_order', no).map((r) => r.product_id);
const lineIds = (w, no = w.projectNo) => rows(w.sqlite, 'SELECT product_id FROM selection_sheet_lines WHERE project_no = ? ORDER BY line_no', no).map((r) => r.product_id);
const lib = (w, extra = {}) => ({ clientId: CLIENT_A, projectNo: w.projectNo, actor: { kind: 'client_user', id: '6' }, ...extra });
/** The same database, but a hidden flag is set just before the first batch runs: the race between the check and the write. */
const racing = (w, ...ids) => {
  let done = false;
  return {
    prepare: (sql) => w.db.prepare(sql),
    batch: async (stmts) => {
      if (!done) { done = true; hide(w, ...ids); }
      return w.db.batch(stmts);
    },
  };
};
async function draftWorld() {
  const w = await selHttpWorld();
  const res = await put(w, 'admin', [add('p1', 10, { colorId: 'blk', size: 'S' }), add('p3', 5), add('p5', 3, { colorId: 'red' })]);
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  return w;
}
const draftSheet = async (w) => (await listOf(w, 'admin')).sheet;

// ---------------------------------------------------------------------------------------------------
// Cyndi's side: a hidden product cannot be put on a list
// ---------------------------------------------------------------------------------------------------
test('setShowcaseItems / assertCatalogProducts: a hidden product answers like an unknown one (UNKNOWN_PRODUCT, productIds) and nothing is written', async () => {
  const w = await selHttpWorld({ showcase: null });
  hide(w, 'p7');
  await assert.rejects(setShowcaseItems(w.db, { projectNo: w.projectNo, actor: CYNDI, items: [{ productId: 'p1' }, { productId: 'p7' }] }),
    (e) => e.code === 'UNKNOWN_PRODUCT' && e.status === 400 && JSON.stringify(e.details.productIds) === '["p7"]');
  await assert.rejects(setShowcaseItems(w.db, { projectNo: w.projectNo, actor: CYNDI, items: [{ productId: 'zz-unknown' }] }),
    (e) => e.code === 'UNKNOWN_PRODUCT' && e.status === 400, 'an unknown id gives the same code');
  assert.equal(count(w.sqlite, 'project_showcase_items'), 0);
  assert.equal(count(w.sqlite, 'project_showcases'), 0);
  unhide(w, 'p7');
  const ok = await setShowcaseItems(w.db, { projectNo: w.projectNo, actor: CYNDI, items: [{ productId: 'p1' }, { productId: 'p7' }] });
  assert.deepEqual(ok.items.map((i) => i.productId), ['p1', 'p7'], 'visible again: accepted');
});
test('setShowcaseItems SQL guard: a product hidden between the check and the write rolls the whole batch back', async () => {
  const w = await selHttpWorld({ showcase: null });
  await assert.rejects(setShowcaseItems(racing(w, 'p7'), { projectNo: w.projectNo, actor: CYNDI, items: [{ productId: 'p1' }, { productId: 'p7' }] }),
    (e) => e.code === 'CONFLICT');
  assert.equal(count(w.sqlite, 'project_showcase_items'), 0);
  assert.equal(count(w.sqlite, 'project_showcases'), 0);
});
test('addShowcaseItem: a hidden product is refused (guard and INSERT ... SELECT), also when it is hidden between the check and the write', async () => {
  const w = await selHttpWorld({ showcase: ['p1'], publish: false });
  hide(w, 'p7');
  await assert.rejects(addShowcaseItem(w.db, { projectNo: w.projectNo, actor: CYNDI, productId: 'p7' }), (e) => e.code === 'UNKNOWN_PRODUCT' && e.status === 400);
  assert.deepEqual(itemIds(w), ['p1']);
  unhide(w, 'p7');
  await assert.rejects(addShowcaseItem(racing(w, 'p7'), { projectNo: w.projectNo, actor: CYNDI, productId: 'p7' }), (e) => e.code === 'CONFLICT');
  assert.deepEqual(itemIds(w), ['p1'], 'the write found the product hidden: no row');
  unhide(w, 'p7');
  assert.equal((await addShowcaseItem(w.db, { projectNo: w.projectNo, actor: CYNDI, productId: 'p7' })).added, true);
});
test('admin item endpoints: PUT and POST with a hidden product are 400 UNKNOWN_PRODUCT in the shape of an unknown product; DELETE still removes one', async () => {
  const w = await selHttpWorld({ showcase: ['p1', 'p2'], publish: false });
  hide(w, 'p7', 'p3');
  const unknown = await aAdd(w, { sku: 'NOPE-99' });
  const hiddenSku = await aAdd(w, { sku: 'MG-07' });
  const hiddenId = await aAdd(w, { productId: 'p3' });
  assert.equal(unknown.status, 400);
  for (const res of [hiddenSku, hiddenId]) {
    assert.equal(res.status, 400);
    const body = await jsonOf(res);
    const ref = await jsonOf(unknown);
    assert.equal(body.code, 'UNKNOWN_PRODUCT');
    assert.equal(body.error, ref.error, 'same message as for an unknown product');
    assert.deepEqual(Object.keys(body).sort(), Object.keys(ref).sort(), 'same shape');
  }
  assert.deepEqual((await jsonOf(hiddenSku)).ids, ['MG-07']);
  const put1 = await aSet(w, [{ sku: 'HD-01' }, { sku: 'MG-07' }]);
  assert.equal(put1.status, 400);
  assert.equal((await jsonOf(put1)).code, 'UNKNOWN_PRODUCT');
  assert.equal((await aSet(w, [{ productId: 'p3' }])).status, 400);
  assert.deepEqual(itemIds(w), ['p1', 'p2'], 'nothing changed');
  // a product that is hidden AFTER it was listed can still be removed (by id and by sku) and the list can be saved without it
  hide(w, 'p2');
  const del = await aDel(w, 'CP-02');
  assert.equal(del.status, 200, JSON.stringify(await jsonOf(del)));
  assert.deepEqual(itemIds(w), ['p1']);
  const del2 = await aDel(w, 'p1');
  assert.equal(del2.status, 200);
  assert.deepEqual(itemIds(w), []);
});
test('admin PUT: a hidden product that is already on the list may stay when the list is saved again (nothing is added); a new hidden one may not', async () => {
  const w = await selHttpWorld({ showcase: ['p1', 'p2', 'p3'], publish: false });
  hide(w, 'p2');
  const keep = await aSet(w, [{ productId: 'p1' }, { productId: 'p2' }, { productId: 'p3' }, { productId: 'p5' }]);
  assert.equal(keep.status, 200, JSON.stringify(await jsonOf(keep)));
  assert.deepEqual(itemIds(w), ['p1', 'p2', 'p3', 'p5']);
  hide(w, 'p7');
  const worse = await aSet(w, [{ productId: 'p1' }, { productId: 'p2' }, { productId: 'p7' }]);
  assert.equal(worse.status, 400);
  assert.deepEqual((await jsonOf(worse)).ids, ['p7']);
  assert.deepEqual(itemIds(w), ['p1', 'p2', 'p3', 'p5']);
  const left = await aSet(w, [{ productId: 'p1' }]);
  assert.equal(left.status, 200, 'leaving the hidden one out is how Cyndi removes it');
  assert.deepEqual(itemIds(w), ['p1']);
});
test('Cyndi sees a hidden product on the list with its name and hidden: true (so she can remove it); a visible one has no such key', async () => {
  const w = await selHttpWorld();
  hide(w, 'p2');
  const view = await jsonOf(await aGet(w));
  const byId = Object.fromEntries(view.items.map((i) => [i.productId, i]));
  assert.equal(byId.p2.name, 'Cap');
  assert.equal(byId.p2.hidden, true);
  assert.ok(!('hidden' in byId.p1));
  assert.deepEqual(view.items.map((i) => i.productId), ['p1', 'p2', 'p3', 'p5'], 'still on the list');
  const lib1 = await getShowcase(w.db, { projectNo: w.projectNo });
  assert.equal(lib1.items.find((i) => i.productId === 'p2').hidden, true);
});
test('from the old shortlist (Cyndi): a hidden legacy product is skipped with HIDDEN_PRODUCT and not added; an unknown one stays UNKNOWN_PRODUCT', async () => {
  const w = await selHttpWorld({ showcase: null });
  hide(w, 'p3');
  w.sqlite.prepare('UPDATE client_projects SET shortlist_json = ? WHERE project_no = ?').run(JSON.stringify([['Hoodie', 'HD-01', 38, ''], ['Tote', 'TB-03', 9, ''], ['Gone', 'ZZ-99', 1, '']]), w.projectNo);
  const res = await w.call(aLegacy.onRequestPost, '/x', { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: w.projectNo }, body: {} });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const out = await jsonOf(res);
  assert.equal(out.added, 1);
  assert.deepEqual(out.skipped.map((s) => [s.key, s.reason]).sort(), [['TB-03', 'HIDDEN_PRODUCT'], ['ZZ-99', 'UNKNOWN_PRODUCT']]);
  assert.deepEqual(itemIds(w), ['p1']);
});
test('from the old shortlist (Cyndi) keeps a hidden product that is already on the list and still adds the visible ones', async () => {
  const w = await selHttpWorld({ showcase: ['p1', 'p3'], publish: false });
  hide(w, 'p3');
  w.sqlite.prepare('UPDATE client_projects SET shortlist_json = ? WHERE project_no = ?').run(JSON.stringify([['Tote', 'TB-03', 9, ''], ['Cap', 'CP-02', 14, '']]), w.projectNo);
  const res = await w.call(aLegacy.onRequestPost, '/x', { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: w.projectNo }, body: {} });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  assert.deepEqual(itemIds(w), ['p1', 'p3', 'p2']);
  assert.deepEqual((await jsonOf(res)).skipped.map((s) => [s.key, s.reason]), [['TB-03', 'ALREADY_ON_LIST']]);
});

// ---------------------------------------------------------------------------------------------------
// The client: neither shown nor addable
// ---------------------------------------------------------------------------------------------------
test('client project Showcase: a published list that still holds a hidden product shows neither the product nor a trace of it, for every role that may look', async () => {
  const w = await selHttpWorld();
  hide(w, 'p2');
  for (const who of ['admin', 'designer', 'viewer']) {
    const res = await showcaseOf(w, who);
    assert.equal(res.status, 200, who);
    const body = await jsonOf(res);
    assert.deepEqual(body.items.map((i) => i.productId), ['p1', 'p3', 'p5'], `${who}: the hidden product is not offered`);
    const text = JSON.stringify(body);
    assert.ok(!text.includes('p2') && !text.includes('CP-02') && !text.includes('"Cap"'), `${who}: nothing of the hidden product in the answer`);
  }
  assert.deepEqual(itemIds(w), ['p1', 'p2', 'p3', 'p5'], 'the row itself stays on Cyndi\'s list');
  unhide(w, 'p2');
  assert.equal((await jsonOf(await showcaseOf(w, 'admin'))).items.length, 4, 'visible again: back on the client list');
});
test('client add: a hidden product that is still on the published list cannot be added (409 NOT_IN_SHOWCASE), nothing is written; the viewer stays 403', async () => {
  const w = await selHttpWorld();
  hide(w, 'p2');
  const res = await put(w, 'admin', [add('p2', 3)]);
  assert.equal(res.status, 409);
  assert.equal((await jsonOf(res)).code, 'NOT_IN_SHOWCASE');
  assert.equal(count(w.sqlite, 'selection_sheet_lines'), 0);
  assert.equal((await put(w, 'designer', [add('p2', 3)])).status, 409, 'the designer edits the draft too, with the same rules');
  const viewer = await put(w, 'viewer', [add('p2', 3)]);
  assert.equal(viewer.status, 403);
  assert.equal((await jsonOf(viewer)).code, 'NO_CAPABILITY');
  assert.equal((await put(w, 'admin', [add('p1', 1, { colorId: 'blk', size: 'S' })])).status, 200, 'a visible product is still fine');
  await assert.rejects(addLine(w.db, lib(w, { productId: 'p2', qty: 1 })), (e) => e.code === 'NOT_IN_SHOWCASE');
  await assert.rejects(legacyAddToDraft(w.db, lib(w, { productId: 'p2' })), (e) => e.code === 'NOT_IN_SHOWCASE');
  assert.deepEqual(lineIds(w), ['p1']);
});
test('addLine SQL guard: a product hidden between the check and the write is refused and no line is written', async () => {
  const w = await selHttpWorld();
  assert.equal((await put(w, 'admin', [add('p1', 1, { colorId: 'blk', size: 'S' })])).status, 200);
  await assert.rejects(addLine(racing(w, 'p3'), lib(w, { productId: 'p3', qty: 2 })), (e) => e.code === 'NOT_IN_SHOWCASE');
  assert.deepEqual(lineIds(w), ['p1'], 'no line was written for the product hidden in between');
});
test('a product that is hidden later: its draft line stays readable (name kept) but is flagged notOffered; qty and note can still change, a colour or size change and the confirm are refused', async () => {
  const w = await draftWorld();
  hide(w, 'p3');
  const sheet = await draftSheet(w);
  const lines = Object.fromEntries(sheet.lines.map((l) => [l.productId, l]));
  assert.equal(lines.p3.notOffered, true);
  assert.equal(lines.p3.name, 'Tote', 'the client still sees what the line is');
  assert.equal(lines.p1.notOffered, false);
  assert.equal(lines.p5.notOffered, false);
  assert.equal(sheet.notOfferedCount, 1);
  const before = JSON.stringify(rows(w.sqlite, 'SELECT * FROM selection_sheets'));
  const res = await confirm(w, 'admin', { revision: sheet.revision, contentHash: sheet.contentHash });
  assert.equal(res.status, 409);
  const body = await jsonOf(res);
  assert.equal(body.code, 'LINE_NOT_OFFERED');
  assert.deepEqual(body.lineNos, [2]);
  assert.deepEqual(body.productIds, ['p3']);
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM selection_sheets')), before, 'the refused confirm changed nothing');
  assert.equal(count(w.sqlite, 'mockups'), 0);
  await assert.rejects(updateLine(w.db, lib(w, { lineNo: 2, colorId: 'x' })), (e) => e.code === 'NOT_IN_SHOWCASE');
  const q = await put(w, 'admin', [{ op: 'update', lineNo: 2, qty: 6 }]);
  assert.equal(q.status, 200, 'a quantity change is not an offer');
  // removing the line allows the confirm
  const rm = await put(w, 'admin', [{ op: 'remove', lineNo: 2 }]);
  assert.equal(rm.status, 200);
  const fresh = await draftSheet(w);
  assert.equal(fresh.notOfferedCount, 0);
  const ok = await confirm(w, 'admin', { revision: fresh.revision, contentHash: fresh.contentHash });
  assert.equal(ok.status, 200, JSON.stringify(await jsonOf(ok)));
  assert.deepEqual(rows(w.sqlite, 'SELECT product_id FROM mockups ORDER BY product_id').map((r) => r.product_id), ['p1', 'p5']);
});
test('confirm SQL guard: a product hidden between the check and the write rolls the confirm back (LINE_NOT_OFFERED)', async () => {
  const w = await draftWorld();
  const sheet = await draftSheet(w);
  await assert.rejects(
    (await import('../functions/_lib/selection.js')).confirmSheet(racing(w, 'p5'), lib(w, {
      actor: { kind: 'client_user', id: '6' }, expectedRevision: sheet.revision, expectedHash: sheet.contentHash })),
    (e) => e.code === 'LINE_NOT_OFFERED' && JSON.stringify(e.details.productIds) === '["p5"]');
  const row = w.sqlite.prepare('SELECT status FROM selection_sheets WHERE project_no = ?').get(w.projectNo);
  assert.equal(row.status, 'draft');
  assert.equal(count(w.sqlite, 'mockups'), 0);
});
test('a CONFIRMED sheet keeps its hidden product: lines, name, price and mockup are untouched and never flagged; a reopened draft then flags it', async () => {
  const w = await draftWorld();
  const sheet = await draftSheet(w);
  assert.equal((await confirm(w, 'admin', { revision: sheet.revision, contentHash: sheet.contentHash })).status, 200);
  const linesBefore = JSON.stringify(rows(w.sqlite, 'SELECT * FROM selection_sheet_lines ORDER BY line_no'));
  const mockupsBefore = JSON.stringify(rows(w.sqlite, 'SELECT * FROM mockups ORDER BY id'));
  assert.equal(rows(w.sqlite, 'SELECT id FROM mockups').length, 3);
  hide(w, 'p3', 'p5');
  for (const who of ['admin', 'designer', 'viewer']) {
    const s = (await listOf(w, who)).sheet;
    assert.equal(s.status, 'confirmed', who);
    assert.equal(s.lines.length, 3, `${who}: every line is still there`);
    assert.deepEqual(s.lines.map((l) => l.name), ['Hoodie', 'Tote', 'Tee'], `${who}: names kept`);
    assert.ok(!('notOfferedCount' in s) && s.lines.every((l) => !('notOffered' in l)), `${who}: a confirmed sheet is never flagged`);
  }
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM selection_sheet_lines ORDER BY line_no')), linesBefore);
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM mockups ORDER BY id')), mockupsBefore, 'mockup to-dos of a product hidden later are not affected');
  const adminSheet = (await listOf(w, 'admin')).sheet;
  assert.ok(Array.isArray(adminSheet.lines) && adminSheet.lines.every((l) => l.unitPrice > 0), 'price still computed for the client_admin');
  // reopen: the same lines are a draft again and the hidden ones are not offered
  const reopen = await (await import('../functions/api/client/projects/[projectNo]/selection/reopen.js')).onRequestPost({
    request: new Request(`https://example.invalid${sheetPath(w.projectNo)}/reopen`, { method: 'POST', headers: { Cookie: w.cookies.admin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7', Origin: 'https://example.invalid' }, body: '{}' }),
    env: w.env, params: { projectNo: w.projectNo }, waitUntil: () => {},
  });
  assert.equal(reopen.status, 200, JSON.stringify(await jsonOf(reopen)));
  const draft = (await listOf(w, 'admin')).sheet;
  assert.equal(draft.status, 'draft');
  assert.deepEqual(draft.lines.map((l) => [l.productId, l.notOffered]), [['p1', false], ['p3', true], ['p5', true]]);
  assert.equal(draft.notOfferedCount, 2);
});

// ---------------------------------------------------------------------------------------------------
// Companies stay apart
// ---------------------------------------------------------------------------------------------------
test('company isolation is unchanged: hiding one company\'s product does not touch the other company, and no product crosses over', async () => {
  const w = await selHttpWorld();
  const projectB = await w.projectB();
  hide(w, 'q1');
  const b = await jsonOf(await showcaseOf(w, 'adminB', projectB));
  assert.equal(b.items.length, 0, 'B\'s admin no longer sees its own hidden product');
  const a = await jsonOf(await showcaseOf(w, 'admin'));
  assert.deepEqual(a.items.map((i) => i.productId), ['p1', 'p2', 'p3', 'p5'], 'company A is unaffected');
  assert.equal((await showcaseOf(w, 'adminB')).status, 404, 'B still cannot read A\'s project');
  assert.equal((await showcaseOf(w, 'admin', projectB)).status, 404, 'A still cannot read B\'s project');
  // A cannot add B's product (hidden or not), Cyndi cannot put it on A's list
  assert.equal((await put(w, 'admin', [add('q1')])).status, 409);
  unhide(w, 'q1');
  assert.equal((await put(w, 'admin', [add('q1')])).status, 409);
  assert.equal((await aAdd(w, { productId: 'q1' })).status, 400);
  hide(w, 'p7');
  assert.equal((await aAdd(w, { productId: 'p7' })).status, 400);
  assert.deepEqual(itemIds(w), ['p1', 'p2', 'p3', 'p5']);
  assert.equal(count(w.sqlite, 'selection_sheet_lines'), 0);
  assert.ok(CLIENT_B !== CLIENT_A);
});
test('legacyShortlistToDraft (client side conversion): a hidden product is skipped as HIDDEN_PRODUCT, a visible one converts', async () => {
  const w = await selHttpWorld();
  hide(w, 'p3');
  w.sqlite.prepare('UPDATE client_projects SET shortlist_json = ? WHERE project_no = ?').run(JSON.stringify([['Tote', 'TB-03', 9, ''], ['Cap', 'CP-02', 14, '']]), w.projectNo);
  const res = await legacyShortlistToDraft(w.db, w.projectNo, { clientId: CLIENT_A, actor: { kind: 'client_user', id: '6' } });
  assert.deepEqual(res.skipped.map((s) => [s.key, s.reason]), [['TB-03', 'HIDDEN_PRODUCT']]);
  assert.deepEqual(res.added.map((a) => a.productId), ['p2']);
  assert.deepEqual(lineIds(w), ['p2']);
});

// ---------------------------------------------------------------------------------------------------
// The Showcase app (project mode): a second line of defence; the server already leaves hidden products out
// ---------------------------------------------------------------------------------------------------
const SHOWCASE_SELECTION = new URL('../showcase/src/data/selection.js', import.meta.url);
const haveShowcase = existsSync(SHOWCASE_SELECTION);
const app = haveShowcase ? await import(SHOWCASE_SELECTION.href) : null;
test('showcase app project mode: fetchProjectShowcase drops a flagged item, projectItemToProduct gives it no card, addSelectionLine sends no add for it', { skip: !haveShowcase }, async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  const items = [{ productId: 'p1', name: 'Hoodie' }, { productId: 'p2', name: 'Cap', hidden: true }, { productId: 'p3', name: 'Tote', hidden: 1 }, { productId: 'p5', name: 'Tee', hidden: false }];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ project: { projectNo: 'PRJ-26-001' }, items, sheet: null }) }; };
  try {
    const out = await app.fetchProjectShowcase('PRJ-26-001');
    assert.deepEqual(out.items.map((i) => i.productId), ['p1', 'p5']);
    assert.equal(app.projectItemToProduct(items[1]), null);
    assert.equal(app.projectItemToProduct(items[2]), null);
    assert.equal(app.projectItemToProduct(items[0]).id, 'p1');
    assert.equal(app.isHiddenProduct({ hidden: true }) && app.isHiddenProduct({ hidden: 1 }) && !app.isHiddenProduct({ hidden: 0 }) && !app.isHiddenProduct({}), true);
    calls.length = 0;
    await assert.rejects(app.addSelectionLine('PRJ-26-001', { productId: 'p2', qty: 1, hidden: true }), (e) => e.code === 'NOT_IN_SHOWCASE');
    assert.equal(calls.length, 0, 'no request was made for a hidden product');
    await app.addSelectionLine('PRJ-26-001', { productId: 'p1', qty: 1 });
    assert.equal(calls.length, 1);
  } finally { globalThis.fetch = realFetch; }
});
