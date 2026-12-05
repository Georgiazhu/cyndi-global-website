// Tests of the server rules behind "add products to a project's Shortlist from the Showcase":
//   PUT /api/client/projects/:no/selection with {op:'add', productId, useDefaults:true} (product only: first colour/size, qty 1)
//   GET /api/client/picking[?productId=]   (projects that can be picked for)
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/showcase-picking.test.mjs   Every name and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRICE_KEY_RE, STOCK_KEY_RE } from '../functions/_lib/client-scope.js';
import * as cPicking from '../functions/api/client/picking.js';
import * as cSelection from '../functions/api/client/projects/[projectNo]/selection.js';
import * as cConfirm from '../functions/api/client/projects/[projectNo]/selection/confirm.js';
import * as cReopen from '../functions/api/client/projects/[projectNo]/selection/reopen.js';
import * as cShortlist from '../functions/api/client/shortlist.js';
import { createProject, publishShowcase, setShowcaseItems, unpublishShowcase } from '../functions/_lib/selection.js';
import { rows } from './helpers/selection-fixture.mjs';
import { CLIENT_A, CYNDI, jsonOf, keysOf, selHttpWorld } from './helpers/selection-http-fixture.mjs';
const sheetPath = (no) => `/api/client/projects/${no}/selection`;
const pick = (productId) => ({ op: 'add', productId, useDefaults: true });
const put = (w, who, lines, extra = {}, no = w.projectNo) => w.call(cSelection.onRequestPut, sheetPath(no), {
  cookie: w.cookies[who], method: 'PUT', params: { projectNo: no }, body: { lines, ...extra } });
const picking = (w, who, query = '') => w.call(cPicking.onRequestGet, `/api/client/picking${query}`, { cookie: w.cookies[who] });
const lineRows = (w, no = w.projectNo) => rows(w.sqlite, 'SELECT line_no, product_id, color_id, size, qty FROM selection_sheet_lines WHERE project_no = ? ORDER BY line_no', no).map((r) => ({ ...r }));
const hide = (w, ...ids) => ids.forEach((id) => w.sqlite.prepare('UPDATE showcase_products SET hidden = 1 WHERE id = ?').run(id));
async function secondProject(w, ids, { publish = true } = {}) {
  const p = await createProject(w.db, { clientId: CLIENT_A, userId: '6', createdBy: 'admin-a', fields: { title: 'Spring kit' } });
  await setShowcaseItems(w.db, { projectNo: p.projectNo, actor: CYNDI, items: ids.map((productId) => ({ productId })) });
  if (publish) await publishShowcase(w.db, { projectNo: p.projectNo, actor: CYNDI });
  return p.projectNo;
}
test('add the product only: first colour, first size, quantity 1; a second add is a no-op', async () => {
  const w = await selHttpWorld();
  const res = await put(w, 'admin', [pick('p1'), pick('p5'), pick('p3'), pick('p2')]);
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  assert.deepEqual(lineRows(w).map((l) => [l.product_id, l.color_id, l.size, l.qty]),
    [['p1', 'blk', 'S', 1], ['p5', 'red', '', 1], ['p3', '', '', 1], ['p2', '', 'OS', 1]]);
  const again = await put(w, 'admin', [pick('p1')]);
  assert.equal(again.status, 200);
  assert.equal(lineRows(w).length, 4, 'no second line');
  assert.equal((await jsonOf(again)).sheet.revision, 1);
});
test('a product that already has another variant line is not added again', async () => {
  const w = await selHttpWorld();
  await put(w, 'admin', [{ op: 'add', productId: 'p5', qty: 7, colorId: 'blu' }]);
  await put(w, 'admin', [pick('p5')]);
  assert.deepEqual(lineRows(w).map((l) => [l.product_id, l.color_id, l.qty]), [['p5', 'blu', 7]]);
});
test('useDefaults is strict: no colour or size with it, only the value true, no colour id means INVALID_COLOUR', async () => {
  const w = await selHttpWorld({ showcase: ['p1', 'p6'] });
  for (const bad of [{ ...pick('p1'), colorId: 'blk' }, { ...pick('p1'), size: 'S' }, { op: 'add', productId: 'p1', useDefaults: false }, { op: 'add', productId: 'p1', useDefaults: 'yes' }]) {
    const res = await put(w, 'admin', [bad]);
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.equal((await jsonOf(res)).code, 'INVALID_INPUT');
  }
  const res = await put(w, 'admin', [pick('p6')]);
  assert.equal(res.status, 400);
  assert.equal((await jsonOf(res)).code, 'INVALID_COLOUR');
  assert.equal(lineRows(w).length, 0);
});
test('server rules for the Showcase add: only selection.edit, own company, draft sheet, product on the list, not hidden', async () => {
  const w = await selHttpWorld();
  for (const who of ['viewer', 'buyer', 'shared']) {
    const res = await put(w, who, [pick('p3')]);
    assert.equal(res.status, 403, who);
    assert.equal((await jsonOf(res)).code, 'NO_CAPABILITY', who);
  }
  assert.equal(lineRows(w).length, 0);
  const other = await w.projectB();
  const cross = await put(w, 'admin', [pick('q1')], {}, other);
  assert.equal(cross.status, 404, 'another company\'s project');
  const crossB = await put(w, 'adminB', [pick('p3')]);
  assert.equal(crossB.status, 404, 'company B on company A\'s project');
  for (const id of ['p7', 'q1']) {
    const res = await put(w, 'admin', [pick(id)]);
    assert.equal(res.status, 409, id);
    assert.equal((await jsonOf(res)).code, 'NOT_IN_SHOWCASE', id);
  }
  hide(w, 'p2');
  const hidden = await put(w, 'admin', [pick('p2')]);
  assert.equal(hidden.status, 409);
  assert.equal((await jsonOf(hidden)).code, 'NOT_IN_SHOWCASE');
  const noOrigin = await w.call(cSelection.onRequestPut, sheetPath(w.projectNo), {
    cookie: w.cookies.admin, method: 'PUT', params: { projectNo: w.projectNo }, headers: { Origin: 'https://evil.example' }, body: { lines: [pick('p3')] } });
  assert.equal(noOrigin.status, 403);
  assert.equal(lineRows(w).length, 0, 'every refusal left the sheet empty');
});
test('a confirmed sheet refuses the Showcase add (NOT_DRAFT) and the remove; reopen allows it again', async () => {
  const w = await selHttpWorld();
  await put(w, 'admin', [pick('p3')]);
  const sheet = (await jsonOf(await w.call(cShortlist.onRequestGet, `/api/client/shortlist?projectNo=${w.projectNo}`, { cookie: w.cookies.admin }))).projects[0].sheet;
  const ok = await w.call(cConfirm.onRequestPost, `${sheetPath(w.projectNo)}/confirm`, { cookie: w.cookies.admin, method: 'POST', params: { projectNo: w.projectNo }, body: { revision: sheet.revision, contentHash: sheet.contentHash } });
  assert.equal(ok.status, 200, JSON.stringify(await jsonOf(ok)));
  const add = await put(w, 'admin', [pick('p1')]);
  assert.equal(add.status, 409);
  assert.equal((await jsonOf(add)).code, 'NOT_DRAFT');
  const rm = await put(w, 'admin', [{ op: 'remove', lineNo: 1 }]);
  assert.equal(rm.status, 409);
  assert.equal((await jsonOf(rm)).code, 'NOT_DRAFT');
  assert.equal(lineRows(w).length, 1);
  const reopen = await w.call(cReopen.onRequestPost, `${sheetPath(w.projectNo)}/reopen`, { cookie: w.cookies.admin, method: 'POST', params: { projectNo: w.projectNo }, body: {} });
  assert.equal(reopen.status, 200, JSON.stringify(await jsonOf(reopen)));
  assert.equal((await put(w, 'admin', [pick('p1')])).status, 200);
});
test('an unpublished list refuses the Showcase add (NO_PUBLISHED_SHOWCASE)', async () => {
  const w = await selHttpWorld({ publish: false });
  const res = await put(w, 'admin', [pick('p3')]);
  assert.equal(res.status, 409);
  assert.equal((await jsonOf(res)).code, 'NO_PUBLISHED_SHOWCASE');
});
test('remove from a card: all lines of one product go in one request with one revision', async () => {
  const w = await selHttpWorld();
  await put(w, 'admin', [{ op: 'add', productId: 'p5', qty: 2, colorId: 'red' }, pick('p3'), { op: 'add', productId: 'p5', qty: 4, colorId: 'blu' }]);
  const res = await put(w, 'admin', [{ op: 'remove', lineNo: 1 }, { op: 'remove', lineNo: 3 }], { revision: 1 });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  assert.deepEqual(lineRows(w).map((l) => l.product_id), ['p3']);
});
test('picking list: draft or no sheet, published list, own company, newest first, counts without hidden products', async () => {
  const w = await selHttpWorld();
  const second = await secondProject(w, ['p3', 'p7']);
  await secondProject(w, ['p1'], { publish: false }); // unpublished: not offered
  await w.projectB(); // another company
  const out = await jsonOf(await picking(w, 'admin'));
  assert.deepEqual(out.projects.map((p) => p.projectNo).sort(), [w.projectNo, second].sort());
  const first = out.projects.find((p) => p.projectNo === w.projectNo);
  assert.deepEqual([first.listCount, first.selectedCount, first.sheet], [4, 0, { status: null, revision: null }]);
  await put(w, 'admin', [pick('p3'), pick('p1')]);
  hide(w, 'p1');
  const after = (await jsonOf(await picking(w, 'admin'))).projects.find((p) => p.projectNo === w.projectNo);
  assert.deepEqual([after.listCount, after.selectedCount, after.sheet.status, after.sheet.revision], [3, 1, 'draft', 1]);
  assert.ok(![...keysOf(out)].some((k) => PRICE_KEY_RE.test(k) || STOCK_KEY_RE.test(k)), 'no price or stock keys');
});
test('picking list: a confirmed project, a closed phase and a withdrawn list are not offered', async () => {
  const w = await selHttpWorld();
  await put(w, 'admin', [pick('p3')]);
  const sheet = (await jsonOf(await w.call(cShortlist.onRequestGet, `/api/client/shortlist?projectNo=${w.projectNo}`, { cookie: w.cookies.admin }))).projects[0].sheet;
  await w.call(cConfirm.onRequestPost, `${sheetPath(w.projectNo)}/confirm`, { cookie: w.cookies.admin, method: 'POST', params: { projectNo: w.projectNo }, body: { revision: sheet.revision, contentHash: sheet.contentHash } });
  assert.deepEqual((await jsonOf(await picking(w, 'admin'))).projects, []);
  const w2 = await selHttpWorld();
  await unpublishShowcase(w2.db, { projectNo: w2.projectNo, actor: CYNDI });
  assert.deepEqual((await jsonOf(await picking(w2, 'admin'))).projects, []);
});
test('picking list with productId keeps only projects whose list holds that visible product', async () => {
  const w = await selHttpWorld();
  const second = await secondProject(w, ['p3', 'p7']);
  const by = async (id) => (await jsonOf(await picking(w, 'admin', `?productId=${id}`))).projects.map((p) => p.projectNo).sort();
  assert.deepEqual(await by('p3'), [w.projectNo, second].sort());
  assert.deepEqual(await by('p7'), [second]);
  assert.deepEqual(await by('p1'), [w.projectNo]);
  assert.deepEqual(await by('q1'), [], 'another company\'s product');
  assert.deepEqual(await by('nope'), []);
  hide(w, 'p3');
  assert.deepEqual(await by('p3'), [], 'a hidden product is in no list');
  const long = await picking(w, 'admin', `?productId=${'x'.repeat(90)}`);
  assert.equal(long.status, 400);
});
test('picking list capability: client_admin and designer (selection.edit); others 403, no cookie 401, company B never sees company A', async () => {
  const w = await selHttpWorld();
  for (const who of ['viewer', 'buyer', 'shared', 'viewerB']) assert.equal((await picking(w, who)).status, 403, who);
  assert.equal((await picking(w, 'designer')).status, 200, 'the designer edits the draft Shortlist');
  assert.equal((await w.call(cPicking.onRequestGet, '/api/client/picking')).status, 401);
  assert.deepEqual((await jsonOf(await picking(w, 'adminB'))).projects, []);
});
