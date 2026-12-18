// Tests of the steps 1-3 HTTP layer (S3a wiring): /api/client/shortlist, /api/client/projects, /api/client/projects/:no/{selection,
// selection/confirm, selection/reopen, showcase}, /api/admin/projects/:no/{showcase*, selection}, PATCH /api/admin/projects/:no,
// /api/admin/shortlists, the retirement of the per-account showcase pool (D30) and the legacy dashboard actions that now write the
// selection sheet. The handlers run against the in-memory D1 stand-in with the real migrations (0020, 0021 A-D, 0021c).
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/selection-endpoints.test.mjs   Every name, address and id below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PLANNED_ENDPOINT_CAPABILITIES, ROLE_CAPS, capsForRole } from '../functions/_lib/capabilities.js';
import { PRICE_KEY_RE, STOCK_KEY_RE } from '../functions/_lib/client-scope.js';
import { MAX_OPS, SEL_RATE, parseLineOps, selectionErrorResponse } from '../functions/_lib/selection-http.js';
import { SelectionError, createProject } from '../functions/_lib/selection.js';
import * as cShortlist from '../functions/api/client/shortlist.js';
import * as cPicking from '../functions/api/client/picking.js';
import * as cProjects from '../functions/api/client/projects.js';
import * as cProject from '../functions/api/client/projects/[projectNo].js';
import * as cSelection from '../functions/api/client/projects/[projectNo]/selection.js';
import * as cConfirm from '../functions/api/client/projects/[projectNo]/selection/confirm.js';
import * as cReopen from '../functions/api/client/projects/[projectNo]/selection/reopen.js';
import * as cShowcase from '../functions/api/client/projects/[projectNo]/showcase.js';
import * as aProject from '../functions/api/admin/projects/[projectNo].js';
import * as aShowcase from '../functions/api/admin/projects/[projectNo]/showcase.js';
import * as aItems from '../functions/api/admin/projects/[projectNo]/showcase/items.js';
import * as aItem from '../functions/api/admin/projects/[projectNo]/showcase/items/[key].js';
import * as aPublish from '../functions/api/admin/projects/[projectNo]/showcase/publish.js';
import * as aUnpublish from '../functions/api/admin/projects/[projectNo]/showcase/unpublish.js';
import * as aLegacy from '../functions/api/admin/projects/[projectNo]/showcase/from-legacy.js';
import * as aSelection from '../functions/api/admin/projects/[projectNo]/selection.js';
import * as aShortlists from '../functions/api/admin/shortlists.js';
import * as aProjects from '../functions/api/admin/projects.js';
import * as dash from '../functions/api/portal/dashboard.js';
import * as showcaseApi from '../functions/api/showcase.js';
import { MEMBERS } from './helpers/tenancy-fixture.mjs';
import { count, rows } from './helpers/selection-fixture.mjs';
import { CLIENT_A, CLIENT_B, CYNDI, jsonOf, keysOf, selHttpWorld } from './helpers/selection-http-fixture.mjs';

// No mail anywhere in this flow (D31): any outgoing fetch fails the file.
const realFetch = globalThis.fetch;
const fetched = [];
globalThis.fetch = async (url, init) => { fetched.push(String(url)); return realFetch(url, init); };
test.after(() => { globalThis.fetch = realFetch; assert.deepEqual(fetched, [], 'no outgoing request (no e-mail) in any step-1-3 flow'); });

const ROLE_OF = Object.fromEntries(Object.entries(MEMBERS).map(([name, [, , role]]) => [name, role]));
const CLIENT_ROLES = Object.keys(MEMBERS); // admin designer viewer buyer shared adminB viewerB
const add = (productId, qty = 1, extra = {}) => ({ op: 'add', productId, qty, ...extra });
const HOODIE = { colorId: 'blk', size: 'S' };
const sheetPath = (no) => `/api/client/projects/${no}/selection`;
const put = (w, who, lines, extra = {}, no = w.projectNo) => w.call(cSelection.onRequestPut, sheetPath(no), {
  cookie: w.cookies[who], method: 'PUT', params: { projectNo: no }, body: { lines, ...extra } });
const confirm = (w, who, body, no = w.projectNo) => w.call(cConfirm.onRequestPost, `${sheetPath(no)}/confirm`, {
  cookie: w.cookies[who], method: 'POST', params: { projectNo: no }, body });
const reopen = (w, who, body = {}, no = w.projectNo) => w.call(cReopen.onRequestPost, `${sheetPath(no)}/reopen`, {
  cookie: w.cookies[who], method: 'POST', params: { projectNo: no }, body });
const list = (w, who, query = '') => w.call(cShortlist.onRequestGet, `/api/client/shortlist${query}`, { cookie: w.cookies[who] });
const showcaseOf = (w, who, no = w.projectNo) => w.call(cShowcase.onRequestGet, `/api/client/projects/${no}/showcase`, { cookie: w.cookies[who], params: { projectNo: no } });
// Clients cannot create projects any more (410): a project for a test is created the way Cyndi's admin create does, through the library.
const newProject = async (w, who, fields) => {
  const b = who === 'adminB';
  const out = await createProject(w.db, { clientId: b ? CLIENT_B : CLIENT_A, userId: b ? '10' : '6', createdBy: 'Cyndi Global', createdFor: b ? '10' : '6', actor: CYNDI, fields });
  return new Response(JSON.stringify(out), { status: 201, headers: { 'Content-Type': 'application/json' } });
};
const retiredCreate = (w, who, body = { title: 'x' }) => w.call(cProjects.onRequestPost, '/api/client/projects', { cookie: who ? w.cookies[who] : undefined, method: 'POST', body });
// Cyndi side
const admin = (handler, path, opts = {}) => (w) => w.call(handler, path, { cookie: w.cookies.cyndi, ...opts });
const aGet = (w, no = w.projectNo) => w.call(aShowcase.onRequestGet, `/api/admin/projects/${no}/showcase`, { cookie: w.cookies.cyndi, params: { projectNo: no } });
const aSet = (w, items, no = w.projectNo) => w.call(aItems.onRequestPut, `/api/admin/projects/${no}/showcase/items`, { cookie: w.cookies.cyndi, method: 'PUT', params: { projectNo: no }, body: { items } });
const aAdd = (w, item, no = w.projectNo) => w.call(aItems.onRequestPost, `/api/admin/projects/${no}/showcase/items`, { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: no }, body: item });
const aDel = (w, key, no = w.projectNo) => w.call(aItem.onRequestDelete, `/api/admin/projects/${no}/showcase/items/${key}`, { cookie: w.cookies.cyndi, method: 'DELETE', params: { projectNo: no, key } });
const aPub = (w, no = w.projectNo) => w.call(aPublish.onRequestPost, `/api/admin/projects/${no}/showcase/publish`, { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: no }, body: {} });
const aUnpub = (w, no = w.projectNo) => w.call(aUnpublish.onRequestPost, `/api/admin/projects/${no}/showcase/unpublish`, { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: no }, body: {} });
const draftHash = async (w, who = 'admin') => {
  const out = await jsonOf(await list(w, who, `?projectNo=${w.projectNo}`));
  return out.projects[0].sheet;
};
const lineRows = (w, no = w.projectNo) => rows(w.sqlite, 'SELECT line_no, product_id, note FROM selection_sheet_lines WHERE project_no = ? ORDER BY line_no', no).map((r) => ({ ...r }));
const phaseOf = (w, no = w.projectNo) => ({ ...w.sqlite.prepare('SELECT phase, stage FROM client_projects WHERE project_no = ?').get(no) });
const snapshot = (w, no = w.projectNo) => JSON.stringify({
  sheet: rows(w.sqlite, 'SELECT * FROM selection_sheets WHERE project_no = ?', no),
  lines: rows(w.sqlite, 'SELECT * FROM selection_sheet_lines WHERE project_no = ? ORDER BY line_no', no),
  showcase: rows(w.sqlite, 'SELECT * FROM project_showcases WHERE project_no = ?', no),
  items: rows(w.sqlite, 'SELECT * FROM project_showcase_items WHERE project_no = ? ORDER BY product_id', no),
  project: rows(w.sqlite, 'SELECT * FROM client_projects WHERE project_no = ?', no),
  mockups: rows(w.sqlite, 'SELECT * FROM mockups WHERE project_no = ? ORDER BY id', no),
  audit: count(w.sqlite, 'audit_log'),
});
/** A world where client A's admin has a saved draft with 3 lines (4 units of two products plus a hoodie). */
async function draftWorld(extra = {}) {
  const w = await selHttpWorld(extra);
  const res = await put(w, 'admin', [add('p1', 10, { ...HOODIE, note: 'for the team' }), add('p3', 5), add('p5', 3, { colorId: 'red' })]);
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  return w;
}
async function confirmedWorld() {
  const w = await draftWorld();
  const sheet = await draftHash(w);
  const res = await confirm(w, 'admin', { revision: sheet.revision, contentHash: sheet.contentHash });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  return w;
}

// =====================================================================================================
// Authorization (capability first, before any lookup)
// =====================================================================================================
const CLIENT_ENDPOINTS = (w) => [
  { name: 'GET shortlist', caps: ['shortlist.view'], ok: 200, run: (cookie) => w.call(cShortlist.onRequestGet, '/api/client/shortlist', { cookie }) },
  { name: 'GET picking', caps: ['selection.edit'], ok: 200, run: (cookie) => w.call(cPicking.onRequestGet, '/api/client/picking', { cookie }) },
  { name: 'PUT selection', caps: ['selection.edit'], ok: 404, run: (cookie) => w.call(cSelection.onRequestPut, sheetPath('PRJ-26-999'), { cookie, method: 'PUT', params: { projectNo: 'PRJ-26-999' }, body: { lines: [add('p3')] } }) },
  { name: 'POST confirm', caps: ['selection.confirm'], ok: 404, run: (cookie) => w.call(cConfirm.onRequestPost, `${sheetPath('PRJ-26-999')}/confirm`, { cookie, method: 'POST', params: { projectNo: 'PRJ-26-999' }, body: { revision: 2, contentHash: 'a'.repeat(64) } }) },
  { name: 'POST reopen', caps: ['selection.edit'], ok: 404, run: (cookie) => w.call(cReopen.onRequestPost, `${sheetPath('PRJ-26-999')}/reopen`, { cookie, method: 'POST', params: { projectNo: 'PRJ-26-999' }, body: {} }) },
  { name: 'GET project showcase', caps: ['catalog.view', 'shortlist.view'], ok: 404, run: (cookie) => w.call(cShowcase.onRequestGet, '/api/client/projects/PRJ-26-999/showcase', { cookie, params: { projectNo: 'PRJ-26-999' } }) },
  { name: 'GET projects', caps: ['shortlist.view'], ok: 200, run: (cookie) => w.call(cProjects.onRequestGet, '/api/client/projects', { cookie }) },
  { name: 'GET project', caps: ['shortlist.view'], ok: 404, run: (cookie) => w.call(cProject.onRequestGet, '/api/client/projects/PRJ-26-999', { cookie, params: { projectNo: 'PRJ-26-999' } }) },
];
test('authorization matrix: every role against every client endpoint (403 NO_CAPABILITY before any lookup, the allowed roles reach the data layer)', async () => {
  const w = await selHttpWorld();
  for (const ep of CLIENT_ENDPOINTS(w)) {
    for (const name of CLIENT_ROLES) {
      const allowed = ep.caps.every((c) => capsForRole(ROLE_OF[name]).has(c));
      const res = await ep.run(w.cookies[name]);
      assert.equal(res.status, allowed ? ep.ok : 403, `${ep.name} as ${name} (${ROLE_OF[name]})`);
      if (!allowed) assert.equal((await jsonOf(res)).code, 'NO_CAPABILITY', `${ep.name} as ${name}`);
    }
  }
  // Per spec: client_admin edits and confirms; the designer has none of it (the design team only handles mockups); viewer and the shared
  // account (shortlist.view since the portal-access fix) only read; the buyer sees none of it. Nobody creates projects: Cyndi does.
  assert.deepEqual(CLIENT_ROLES.filter((n) => capsForRole(ROLE_OF[n]).has('selection.edit')), ['admin', 'adminB']);
  assert.deepEqual(CLIENT_ROLES.filter((n) => capsForRole(ROLE_OF[n]).has('selection.confirm')), ['admin', 'adminB']);
  assert.deepEqual(CLIENT_ROLES.filter((n) => capsForRole(ROLE_OF[n]).has('shortlist.view')), ['admin', 'viewer', 'shared', 'adminB', 'viewerB']);
  // The design team approves mockups and has none of the Shortlist routes above.
  assert.ok(!capsForRole(ROLE_OF.designer).has('selection.edit') && !capsForRole(ROLE_OF.designer).has('shortlist.view') && !capsForRole(ROLE_OF.designer).has('catalog.view'));
  assert.ok(!ROLE_CAPS.client_shared.includes('selection.edit') && !ROLE_CAPS.client_buyer.includes('shortlist.view') && !ROLE_CAPS.client_buyer.includes('selection.edit'));
});
test('public sign-up (no membership) gets 403 NO_MEMBERSHIP, no cookie 401, a Cyndi admin cookie alone 401 on every client endpoint', async () => {
  const w = await selHttpWorld();
  for (const ep of CLIENT_ENDPOINTS(w)) {
    const signup = await ep.run(w.cookies.signup);
    assert.equal(signup.status, 403, ep.name);
    assert.equal((await jsonOf(signup)).code, 'NO_MEMBERSHIP', ep.name);
    assert.equal((await ep.run(undefined)).status, 401, `${ep.name} without a cookie`);
    assert.equal((await ep.run(w.cookies.cyndi)).status, 401, `${ep.name} with only the Cyndi admin cookie`);
  }
  assert.equal(count(w.sqlite, 'client_projects'), 1, 'the sign-up created nothing');
});
test('Cyndi cannot confirm, reopen or edit for the client: no admin route does it and the client routes refuse the admin cookie', async () => {
  const w = await draftWorld();
  const sheet = await draftHash(w);
  const before = snapshot(w);
  assert.equal((await w.call(cConfirm.onRequestPost, `${sheetPath(w.projectNo)}/confirm`, { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: w.projectNo }, body: { revision: sheet.revision, contentHash: sheet.contentHash } })).status, 401);
  assert.equal((await w.call(cSelection.onRequestPut, sheetPath(w.projectNo), { cookie: w.cookies.cyndi, method: 'PUT', params: { projectNo: w.projectNo }, body: { lines: [add('p2', 1, { size: 'OS' })] } })).status, 401);
  assert.equal((await w.call(cReopen.onRequestPost, `${sheetPath(w.projectNo)}/reopen`, { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: w.projectNo }, body: {} })).status, 401);
  assert.equal(snapshot(w), before, 'nothing changed');
  // The admin selection route is read only: GET is the only exported handler; no admin file mentions confirm or reopen of a sheet.
  assert.deepEqual(Object.keys(aSelection).filter((k) => k.startsWith('onRequest')), ['onRequestGet']);
  const walk = (dir) => readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
  for (const f of walk('functions/api/admin').filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(src, /confirmSheet|reopenSheet|assertGate1\(.*confirm/, `${f} cannot sign for the client`);
  }
  // A customer cookie is no admin: every admin handler answers 401 without the logistics_admin cookie.
  const adminCalls = [
    () => w.call(aShowcase.onRequestGet, '/x', { params: { projectNo: w.projectNo }, cookie: w.cookies.admin }),
    () => w.call(aItems.onRequestPut, '/x', { method: 'PUT', params: { projectNo: w.projectNo }, cookie: w.cookies.admin, body: { items: [] } }),
    () => w.call(aItems.onRequestPost, '/x', { method: 'POST', params: { projectNo: w.projectNo }, cookie: w.cookies.admin, body: { sku: 'MG-07' } }),
    () => w.call(aItem.onRequestDelete, '/x', { method: 'DELETE', params: { projectNo: w.projectNo, key: 'p1' }, cookie: w.cookies.admin }),
    () => w.call(aPublish.onRequestPost, '/x', { method: 'POST', params: { projectNo: w.projectNo }, cookie: w.cookies.admin, body: {} }),
    () => w.call(aUnpublish.onRequestPost, '/x', { method: 'POST', params: { projectNo: w.projectNo }, cookie: w.cookies.admin, body: {} }),
    () => w.call(aLegacy.onRequestPost, '/x', { method: 'POST', params: { projectNo: w.projectNo }, cookie: w.cookies.admin, body: {} }),
    () => w.call(aSelection.onRequestGet, '/x', { params: { projectNo: w.projectNo }, cookie: w.cookies.admin }),
    () => w.call(aShortlists.onRequestGet, `/api/admin/shortlists?clientId=${CLIENT_A}`, { cookie: w.cookies.admin }),
    () => w.call(aProject.onRequestPatch, '/x', { method: 'PATCH', params: { projectNo: w.projectNo }, cookie: w.cookies.admin, body: { title: 'x' } }),
  ];
  for (const call of adminCalls) assert.equal((await call()).status, 401);
  assert.equal(snapshot(w), before, 'still nothing changed');
});

// =====================================================================================================
// The path: project -> Showcase -> add lines -> edit -> confirm -> reopen
// =====================================================================================================
test('step 1: projects are created by Cyndi only: POST /api/client/projects answers 410 PROJECT_CREATE_RETIRED to every caller and writes nothing', async () => {
  const w = await selHttpWorld();
  const before = snapshot(w);
  for (const who of [...CLIENT_ROLES, 'signup', 'cyndi', undefined]) {
    const res = await retiredCreate(w, who);
    assert.equal(res.status, 410, String(who));
    assert.deepEqual(await jsonOf(res), { error: 'Projects are set up by Cyndi Global', code: 'PROJECT_CREATE_RETIRED' }, String(who));
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  }
  const raw = await w.call(cProjects.onRequestPost, '/api/client/projects', { cookie: w.cookies.admin, method: 'POST', rawBody: 'not json at all' });
  assert.equal(raw.status, 410, 'the body is not read');
  assert.equal(snapshot(w), before);
  assert.equal(count(w.sqlite, 'client_projects'), 1);
});
test('step 1 (Cyndi): the admin create makes a BRIEF project of the account\'s company with an audit row and an activity row; an account without a company is refused', async () => {
  const w = await selHttpWorld();
  const create = (body) => w.call(aProjects.onRequestPost, '/api/admin/projects', { cookie: w.cookies.cyndi, method: 'POST', body: { action: 'createProject', ...body } });
  const res = await create({ customerId: 6, title: ' Winter kit ', brief: 'Hoodies for the team', categories: ['apparel'], qtyEstimate: 120, neededBy: '2026-12-01', budgetNote: 'about 5k', deliveryCity: 'Austin' });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const { projectNo } = await jsonOf(res);
  assert.match(projectNo, /^PRJ-\d{2}-\d{3,}$/);
  const row = w.sqlite.prepare('SELECT * FROM client_projects WHERE project_no = ?').get(projectNo);
  assert.equal(row.client_id, CLIENT_A);
  assert.equal(row.phase, 'BRIEF');
  assert.equal(row.title, 'Winter kit');
  assert.deepEqual(JSON.parse(row.categories_json), ['apparel']);
  assert.deepEqual([row.qty_estimate, row.needed_by, row.budget_note, row.delivery_city], [120, '2026-12-01', 'about 5k', 'Austin']);
  assert.equal(row.created_by, 'Cyndi Global');
  const audit = rows(w.sqlite, "SELECT actor_kind, actor_id, client_id, action FROM audit_log WHERE entity_id = ? AND action = 'project.create'", projectNo);
  assert.deepEqual(audit.map((r) => ({ ...r })), [{ actor_kind: 'cyndi_admin', actor_id: 'ops-a', client_id: CLIENT_A, action: 'project.create' }]);
  assert.equal(count(w.sqlite, 'client_project_activity', `project_no = '${projectNo}' AND action = 'project_created'`), 1);
  // the client sees it: waiting for Cyndi's Showcase list
  const listed = await jsonOf(await list(w, 'admin', `?projectNo=${projectNo}`));
  assert.equal(listed.projects[0].phase, 'BRIEF');
  assert.equal(listed.projects[0].showcase, null);
  // company B never sees it
  assert.deepEqual((await jsonOf(await list(w, 'adminB'))).projects.map((p) => p.projectNo), []);
  // an account without a company: 409 PROJECT_NO_CLIENT, nothing written
  const before = count(w.sqlite, 'client_projects');
  const noCompany = await create({ customerId: 4, title: 'Nobody sees this' });
  assert.equal(noCompany.status, 409);
  assert.equal((await jsonOf(noCompany)).code, 'PROJECT_NO_CLIENT');
  assert.equal((await create({ customerId: 99999, title: 'x' })).status, 404);
  assert.equal(count(w.sqlite, 'client_projects'), before);
  // no admin cookie: nothing happens
  assert.equal((await w.call(aProjects.onRequestPost, '/api/admin/projects', { cookie: w.cookies.admin, method: 'POST', body: { action: 'createProject', customerId: 6, title: 'x' } })).status, 401);
});
test('step 1 validation (Cyndi): a bad field is 400 INVALID_INPUT with the field name, a category of another company is refused, nothing is written', async () => {
  const w = await selHttpWorld();
  const before = count(w.sqlite, 'client_projects');
  const bad = async (body, field, code = 'INVALID_INPUT') => {
    const res = await w.call(aProjects.onRequestPost, '/api/admin/projects', { cookie: w.cookies.cyndi, method: 'POST', body: { action: 'createProject', customerId: 6, ...body } });
    assert.equal(res.status, 400, JSON.stringify(body));
    const out = await jsonOf(res);
    assert.equal(out.code, code, JSON.stringify(body));
    if (field) assert.equal(out.field, field, JSON.stringify(body));
  };
  await bad({ title: 'ok', qtyEstimate: 0 }, 'qtyEstimate');
  await bad({ title: 'ok', qtyEstimate: 'many' }, 'qtyEstimate');
  await bad({ title: 'ok', neededBy: '2026-02-30' }, 'neededBy');
  await bad({ title: 'ok', budgetNote: 'x'.repeat(201) }, 'budgetNote');
  await bad({ title: 'ok', categories: 'apparel' }, 'categories');
  await bad({ title: 'ok', categories: ['nope'] }, 'categories', 'UNKNOWN_CATEGORY');
  await bad({ title: 'ok', categories: ['other-cat'] }, 'categories', 'UNKNOWN_CATEGORY'); // a category of company B
  assert.equal(count(w.sqlite, 'client_projects'), before);
});
test('step 2: the client sees only a PUBLISHED Showcase; a draft or an unpublished list is 404 NO_PUBLISHED_SHOWCASE, price tiers only with price.view', async () => {
  const w = await selHttpWorld({ publish: false });
  const hidden = await showcaseOf(w, 'admin');
  assert.equal(hidden.status, 404);
  assert.equal((await jsonOf(hidden)).code, 'NO_PUBLISHED_SHOWCASE');
  assert.equal((await aPub(w)).status, 200);
  const adminView = await jsonOf(await showcaseOf(w, 'admin'));
  assert.deepEqual(adminView.items.map((i) => i.productId), ['p1', 'p2', 'p3', 'p5']);
  assert.equal(adminView.showcase.status, 'published');
  assert.deepEqual(Object.keys(adminView.showcase).sort(), ['publishedAt', 'status', 'updatedAt'], 'no Cyndi login leaves the server');
  assert.deepEqual(adminView.items[0].colors.map((c) => c.id), ['blk']);
  assert.deepEqual(adminView.items[0].sizes, ['S', 'M']);
  assert.ok(Array.isArray(adminView.items[0].priceTiers), 'client_admin has price.view');
  assert.deepEqual(adminView.project, { projectNo: w.projectNo, title: 'Autumn kit', phase: 'SHOWCASE' });
  const denied = await showcaseOf(w, 'designer');
  assert.equal(denied.status, 403, 'the design team has no project Showcase');
  assert.equal((await jsonOf(denied)).code, 'NO_CAPABILITY');
  for (const who of ['viewer']) {
    const out = await jsonOf(await showcaseOf(w, who));
    assert.equal(out.items.length, 4, who);
    const bad = [...keysOf(out)].filter((k) => PRICE_KEY_RE.test(k) || STOCK_KEY_RE.test(k));
    assert.deepEqual(bad, [], `${who}: no price or stock key`);
  }
  assert.deepEqual([...keysOf(adminView)].filter((k) => STOCK_KEY_RE.test(k)), [], 'stock is never part of the add dialog data');
  assert.equal((await aUnpub(w)).status, 200);
  assert.equal((await showcaseOf(w, 'admin')).status, 404, 'unpublished = hidden again');
  assert.equal((await showcaseOf(w, 'admin', 'not-a-project')).status, 404);
});
test('step 3 edit: the first add creates the draft, lines can be updated and removed, the answer carries the sheet with notOffered marks', async () => {
  const w = await selHttpWorld();
  // an older app still sends colour, size and quantity: they are ignored; the same product twice is one line
  const res = await put(w, 'admin', [add('p1', 10, { ...HOODIE, note: 'for the team' }), add('p5', 2, { colorId: 'red' }), add('p5', 3, { colorId: 'blu' }), { op: 'add', productId: 'p3' }]);
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const out = await jsonOf(res);
  assert.equal(out.applied, 4);
  assert.equal(out.sheet.status, 'draft');
  assert.equal(out.sheet.revision, 1);
  assert.equal(out.sheet.lineCount, 3);
  assert.equal('unitCount' in out.sheet, false);
  assert.equal(out.sheet.notOfferedCount, 0);
  assert.match(out.sheet.contentHash, /^[a-f0-9]{64}$/);
  assert.equal('unitPrice' in out.sheet.lines[0], false, 'a Shortlist line has no price: quantities are chosen at order time');
  assert.deepEqual(out.sheet.lines.map((l) => l.notOffered), [false, false, false]);
  assert.equal(phaseOf(w).phase, 'SHOWCASE');
  // update and remove in one request
  const upd = await put(w, 'admin', [{ op: 'update', lineNo: 1, note: 'for the whole team' }, { op: 'remove', lineNo: 3 }], { revision: 1 });
  assert.equal(upd.status, 200, JSON.stringify(await jsonOf(upd)));
  assert.deepEqual(lineRows(w).map((l) => [l.line_no, l.product_id, l.note]), [[1, 'p1', 'for the whole team'], [2, 'p5', '']]);
  assert.equal(count(w.sqlite, 'selection_sheets'), 1, 'one sheet per project');
  const audit = rows(w.sqlite, "SELECT action FROM audit_log WHERE entity = 'selection_sheet' AND entity_id = ?", w.projectNo).map((r) => r.action);
  assert.deepEqual(audit, ['selection.create']);
});
test('step 3 errors: NOT_IN_SHOWCASE, NO_PUBLISHED_SHOWCASE, STALE_VERSION, a product already listed is a no-op, bad line; each leaves the sheet as it was', async () => {
  const w = await draftWorld();
  const before = snapshot(w);
  const err = async (lines, status, code, extra = {}) => {
    const res = await put(w, 'admin', lines, extra);
    assert.equal(res.status, status, JSON.stringify(lines));
    const out = await jsonOf(res);
    assert.equal(out.code, code, JSON.stringify(lines));
    return out;
  };
  await err([add('p7', 1)], 409, 'NOT_IN_SHOWCASE'); // a catalogue product that is not on this project's list
  await err([add('q1', 1)], 409, 'NOT_IN_SHOWCASE'); // another company's product
  await err([add('nope', 1)], 409, 'NOT_IN_SHOWCASE');
  await err([{ op: 'update', lineNo: 99, note: 'x' }], 404, 'NOT_FOUND');
  await err([{ op: 'remove', lineNo: 99 }], 404, 'NOT_FOUND');
  const stale = await err([{ op: 'update', lineNo: 1, note: 'x' }], 409, 'STALE_VERSION', { revision: 7 });
  assert.equal(stale.currentRevision, 1);
  assert.equal(snapshot(w), before, 'no refused request changed anything');
  // a product that is already on the sheet: 200 and nothing is written (any colour or size the old app sends is ignored)
  const dup = await put(w, 'admin', [add('p3', 1), add('p1', 1, { colorId: 'xxx', size: 'XXL' })]);
  assert.equal(dup.status, 200);
  assert.equal(lineRows(w).length, 3);
  // partial run: the first operation is applied, the second fails; the answer says so
  const half = await put(w, 'admin', [add('p2', 4, { size: 'OS' }), add('p7', 1)]);
  assert.equal(half.status, 409);
  assert.deepEqual({ code: (await jsonOf(half)).code, applied: (await jsonOf(half)).applied, failedIndex: (await jsonOf(half)).failedIndex }, { code: 'NOT_IN_SHOWCASE', applied: 1, failedIndex: 1 });
  assert.ok(lineRows(w).some((l) => l.product_id === 'p2'), 'the earlier operation stayed');
  // unpublished Showcase: no NEW lines (409 NO_PUBLISHED_SHOWCASE), edits and removals of existing lines still work (D27)
  assert.equal((await aUnpub(w)).status, 200);
  await err([add('p6', 1)], 409, 'NO_PUBLISHED_SHOWCASE');
  assert.equal((await put(w, 'admin', [{ op: 'update', lineNo: 2, note: 'six' }])).status, 200);
  assert.equal((await put(w, 'admin', [{ op: 'remove', lineNo: 4 }])).status, 200);
  // a project whose Showcase was never published has no draft to create
  const w2 = await selHttpWorld({ publish: false });
  assert.equal((await put(w2, 'admin', [add('p3', 1)])).status, 409);
  assert.equal((await jsonOf(await put(w2, 'admin', [add('p3', 1)]))).code, 'NO_PUBLISHED_SHOWCASE');
  assert.equal(count(w2.sqlite, 'selection_sheets'), 0);
  assert.equal((await put(w2, 'admin', [{ op: 'update', lineNo: 1, note: 'x' }])).status, 409, 'no draft: NOT_DRAFT');
});
test('step 3 request validation: shape of the body, content type, size, origin and project number are checked before anything is written', async () => {
  const w = await draftWorld();
  const before = snapshot(w);
  const bad = async (body, field) => {
    const res = await w.call(cSelection.onRequestPut, sheetPath(w.projectNo), { cookie: w.cookies.admin, method: 'PUT', params: { projectNo: w.projectNo }, body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    const out = await jsonOf(res);
    assert.equal(out.code, 'INVALID_INPUT');
    if (field) assert.equal(out.field, field, JSON.stringify(body).slice(0, 80));
  };
  await bad({}, 'lines');
  await bad({ lines: [] }, 'lines');
  await bad({ lines: 'x' }, 'lines');
  await bad({ lines: Array.from({ length: MAX_OPS + 1 }, () => add('p3')) }, 'lines');
  await bad({ lines: [add('p3')], extra: 1 }, 'body.extra');
  await bad({ lines: [add('p3')], revision: 0 }, 'revision');
  await bad({ lines: [add('p3')], revision: '1' }, 'revision');
  await bad({ lines: [add('p3')], revision: 1.5 }, 'revision');
  await bad({ lines: ['x'] }, 'lines[0]');
  await bad({ lines: [{ op: 'drop', lineNo: 1 }] }, 'lines[0].op');
  await bad({ lines: [{ qty: 1 }] }, 'lines[0].op');
  await bad({ lines: [{ op: 'add', qty: 1 }] }, 'lines[0].productId');
  await bad({ lines: [add('p3', 0)] }, 'lines[0].qty');
  await bad({ lines: [add('p3', 100001)] }, 'lines[0].qty');
  await bad({ lines: [add('p3', '5')] }, 'lines[0].qty');
  await bad({ lines: [add('p3', 1.5)] }, 'lines[0].qty');
  await bad({ lines: [add('p3', 1, { colorId: 5 })] }, 'lines[0].colorId');
  await bad({ lines: [add('p3', 1, { note: 5 })] }, 'lines[0].note');
  await bad({ lines: [add('p3', 1, { clientId: 8 })] }, 'lines[0].clientId');
  await bad({ lines: [{ op: 'update', lineNo: 1 }] }, 'lines[0]');
  await bad({ lines: [{ op: 'update', lineNo: 1, qty: 1 }] }, 'lines[0]');
  await bad({ lines: [{ op: 'update', lineNo: 'x', note: 'y' }] }, 'lines[0].lineNo');
  await bad({ lines: [{ op: 'remove', lineNo: 0 }] }, 'lines[0].lineNo');
  await bad({ lines: [{ op: 'remove', lineNo: 1, qty: 3 }] }, 'lines[0].qty');
  // values that are well-formed but too long for the data layer
  const longNote = await put(w, 'admin', [{ op: 'update', lineNo: 1, note: 'n'.repeat(301) }]);
  assert.equal(longNote.status, 400);
  assert.equal((await jsonOf(longNote)).code, 'INVALID_INPUT');
  assert.equal(snapshot(w), before);
  const raw = (rawBody, contentType, headers) => w.call(cSelection.onRequestPut, sheetPath(w.projectNo), { cookie: w.cookies.admin, method: 'PUT', params: { projectNo: w.projectNo }, rawBody, contentType, headers });
  assert.equal((await raw('{"lines":[]}', 'text/plain')).status, 415);
  assert.equal((await raw('{')).status, 400);
  assert.equal((await raw(JSON.stringify({ lines: [add('p3', 1, { note: 'x'.repeat(70000) })] }))).status, 413);
  assert.equal((await raw(JSON.stringify({ lines: [{ op: 'remove', lineNo: 1 }] }), undefined, { Origin: 'https://evil.example.org' })).status, 403);
  for (const no of ['x', 'PRJ-26-1', 'PRJ-2026-001', '../x', "PRJ-26-001'; DROP TABLE client_projects;--"]) {
    const res = await w.call(cSelection.onRequestPut, sheetPath(no), { cookie: w.cookies.admin, method: 'PUT', params: { projectNo: no }, body: { lines: [add('p3')] } });
    assert.equal(res.status, 404, no);
  }
  assert.equal(snapshot(w), before);
  assert.throws(() => parseLineOps({ lines: [{ op: 'add', productId: 'p3', qty: 1 }, null] }), SelectionError);
});
test('step 3 confirm: stale revision or hash is 409 STALE_VERSION, a changed draft cannot be confirmed with the old hash, the right pair confirms once (Gate 1, revision +1, mockup to-dos)', async () => {
  const w = await draftWorld();
  const sheet = await draftHash(w);
  assert.equal(sheet.status, 'draft');
  const before = snapshot(w);
  // missing or malformed
  for (const body of [{}, { revision: sheet.revision }, { contentHash: sheet.contentHash }, { revision: '1', contentHash: sheet.contentHash }, { revision: 1, contentHash: 'abc' }, { revision: 1, contentHash: sheet.contentHash, extra: 1 }]) {
    const res = await confirm(w, 'admin', body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal((await jsonOf(res)).code, 'INVALID_INPUT');
  }
  // wrong hash / wrong revision
  const wrongHash = await confirm(w, 'admin', { revision: sheet.revision, contentHash: 'f'.repeat(64) });
  assert.equal(wrongHash.status, 409);
  assert.equal((await jsonOf(wrongHash)).code, 'STALE_VERSION');
  const wrongRev = await confirm(w, 'admin', { revision: sheet.revision + 3, contentHash: sheet.contentHash });
  assert.equal(wrongRev.status, 409);
  assert.equal((await jsonOf(wrongRev)).code, 'STALE_VERSION');
  assert.equal(snapshot(w), before, 'refused confirms changed nothing');
  // the draft changes after the page was loaded: the old hash is refused
  assert.equal((await put(w, 'admin', [{ op: 'update', lineNo: 2, note: 'six' }])).status, 200);
  assert.equal((await confirm(w, 'admin', { revision: sheet.revision, contentHash: sheet.contentHash })).status, 409);
  const fresh = await draftHash(w);
  assert.notEqual(fresh.contentHash, sheet.contentHash);
  const ok = await confirm(w, 'admin', { revision: fresh.revision, contentHash: fresh.contentHash });
  assert.equal(ok.status, 200, JSON.stringify(await jsonOf(ok)));
  const out = await jsonOf(ok);
  assert.equal(out.sheet.status, 'confirmed');
  assert.equal(out.sheet.revision, 2);
  assert.equal(out.sheet.contentHash, fresh.contentHash);
  assert.equal(out.sheet.confirmedByName, 'admin-a');
  assert.equal(out.project.phase, 'SELECTION_CONFIRMED');
  assert.deepEqual(out.mockups, { created: 3, revived: 0, voided: 0, kept: 0 });
  assert.deepEqual(phaseOf(w), { phase: 'SELECTION_CONFIRMED', stage: 2 });
  assert.deepEqual(rows(w.sqlite, 'SELECT product_id, status, round FROM mockups WHERE project_no = ? ORDER BY product_id', w.projectNo).map((r) => ({ ...r })),
    [{ product_id: 'p1', status: 'todo', round: 0 }, { product_id: 'p3', status: 'todo', round: 0 }, { product_id: 'p5', status: 'todo', round: 0 }], 'one to-do per distinct product');
  // a second confirm with the same pair: not a draft any more
  const again = await confirm(w, 'admin', { revision: fresh.revision, contentHash: fresh.contentHash });
  assert.equal(again.status, 409);
  assert.equal((await jsonOf(again)).code, 'NOT_DRAFT');
  assert.equal(count(w.sqlite, 'mockups', 'project_no = ?', w.projectNo), 3, 'never duplicated');
  const audit = rows(w.sqlite, "SELECT action, actor_kind, actor_id FROM audit_log WHERE entity_id = ? AND action IN ('selection.confirm','project.phase') AND actor_kind = 'client_user' ORDER BY action", w.projectNo).map((r) => ({ ...r }));
  assert.deepEqual(audit, [{ action: 'project.phase', actor_kind: 'client_user', actor_id: '6' }, { action: 'selection.confirm', actor_kind: 'client_user', actor_id: '6' }], 'who confirmed: the customer id, nothing else');
  // an empty sheet and a project without sheet cannot be confirmed
  const empty = await selHttpWorld();
  assert.equal((await put(empty, 'admin', [add('p3', 1)])).status, 200);
  assert.equal((await put(empty, 'admin', [{ op: 'remove', lineNo: 1 }])).status, 200);
  const e = await draftHash(empty);
  assert.equal(e.lineCount, 0);
  const res = await confirm(empty, 'admin', { revision: e.revision, contentHash: e.contentHash });
  assert.equal(res.status, 409);
  assert.equal((await jsonOf(res)).code, 'EMPTY_SHEET');
  const none = await selHttpWorld();
  assert.equal((await confirm(none, 'admin', { revision: 1, contentHash: 'a'.repeat(64) })).status, 409, 'no sheet at all');
  assert.equal(count(none.sqlite, 'mockups'), 0);
});
test('LINE_NOT_OFFERED: when Cyndi removes a product that is on the client\'s draft, the line shows notOffered and the confirm lists it (409); removing the line allows the confirm', async () => {
  const w = await draftWorld();
  assert.equal((await aDel(w, 'TB-03')).status, 200, 'removed by SKU');
  const shown = await jsonOf(await list(w, 'admin', `?projectNo=${w.projectNo}`));
  const sheet = shown.projects[0].sheet;
  assert.equal(sheet.notOfferedCount, 1);
  assert.deepEqual(sheet.lines.map((l) => [l.productId, l.notOffered]), [['p1', false], ['p3', true], ['p5', false]]);
  assert.equal(sheet.lines[1].lineNo, 2);
  const before = snapshot(w);
  const res = await confirm(w, 'admin', { revision: sheet.revision, contentHash: sheet.contentHash });
  assert.equal(res.status, 409);
  const out = await jsonOf(res);
  assert.equal(out.code, 'LINE_NOT_OFFERED');
  assert.deepEqual(out.lineNos, [2]);
  assert.deepEqual(out.productIds, ['p3']);
  assert.equal(snapshot(w), before, 'the refused confirm changed nothing');
  assert.equal(count(w.sqlite, 'mockups'), 0);
  assert.equal((await put(w, 'admin', [{ op: 'remove', lineNo: 2 }])).status, 200);
  const fresh = await draftHash(w);
  assert.equal((await confirm(w, 'admin', { revision: fresh.revision, contentHash: fresh.contentHash })).status, 200);
  // a CONFIRMED sheet is never flagged and never changes when Cyndi edits the list afterwards
  const frozen = JSON.stringify(rows(w.sqlite, 'SELECT * FROM selection_sheet_lines WHERE project_no = ?', w.projectNo));
  assert.equal((await aDel(w, 'p1')).status, 200);
  const after = (await jsonOf(await list(w, 'admin', `?projectNo=${w.projectNo}`))).projects[0].sheet;
  assert.equal(after.status, 'confirmed');
  assert.ok(!('notOfferedCount' in after) && after.lines.every((l) => !('notOffered' in l)));
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM selection_sheet_lines WHERE project_no = ?', w.projectNo)), frozen);
});
test('D27: the client can confirm while the Showcase is unpublished (existing lines are still on the list)', async () => {
  const w = await draftWorld();
  assert.equal((await aUnpub(w)).status, 200);
  assert.equal((await showcaseOf(w, 'admin')).status, 404);
  const sheet = await draftHash(w);
  assert.equal((await confirm(w, 'admin', { revision: sheet.revision, contentHash: sheet.contentHash })).status, 200);
  assert.equal(phaseOf(w).phase, 'SELECTION_CONFIRMED');
});
test('confirmed sheet: no add, update or remove (409 NOT_DRAFT); reopen is the same row back to draft (revision +1, hash cleared), mockups untouched, then confirm again', async () => {
  const w = await confirmedWorld();
  const confirmed = await draftHash(w);
  assert.equal(confirmed.status, 'confirmed');
  for (const lines of [[add('p2', 1, { size: 'OS' })], [{ op: 'update', lineNo: 1, note: 'x' }], [{ op: 'remove', lineNo: 1 }]]) {
    const res = await put(w, 'admin', lines);
    assert.equal(res.status, 409, JSON.stringify(lines));
    assert.equal((await jsonOf(res)).code, 'NOT_DRAFT', JSON.stringify(lines));
  }
  assert.equal(lineRows(w).length, 3);
  const mockupsBefore = JSON.stringify(rows(w.sqlite, 'SELECT * FROM mockups WHERE project_no = ? ORDER BY id', w.projectNo));
  // a stale page: wrong revision
  const stale = await reopen(w, 'admin', { revision: confirmed.revision + 1 });
  assert.equal(stale.status, 409);
  assert.equal((await jsonOf(stale)).code, 'STALE_VERSION');
  const res = await reopen(w, 'admin', { revision: confirmed.revision });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const out = await jsonOf(res);
  assert.equal(out.sheet.status, 'draft');
  assert.equal(out.sheet.revision, confirmed.revision + 1);
  assert.equal(out.sheet.lineCount, 3, 'the lines stay');
  assert.equal(out.sheet.confirmedAt, null);
  assert.equal(out.project.phase, 'SHOWCASE');
  assert.equal(count(w.sqlite, 'selection_sheets'), 1, 'the same row: no second sheet');
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM mockups WHERE project_no = ? ORDER BY id', w.projectNo)), mockupsBefore, 'reopen does not touch the mockups (D35)');
  assert.deepEqual(phaseOf(w), { phase: 'SHOWCASE', stage: 1 }, 'the old stage follows the phase');
  // a draft cannot be reopened
  const twice = await reopen(w, 'admin');
  assert.equal(twice.status, 409);
  assert.equal((await jsonOf(twice)).code, 'DRAFT_EXISTS');
  // editing works again and the second confirmation is revision + 1 again
  assert.equal((await put(w, 'admin', [{ op: 'update', lineNo: 1, note: 'twenty' }], { revision: out.sheet.revision })).status, 200);
  const sheet = await draftHash(w);
  assert.notEqual(sheet.contentHash, confirmed.contentHash);
  const second = await confirm(w, 'admin', { revision: sheet.revision, contentHash: sheet.contentHash });
  assert.equal(second.status, 200);
  assert.equal((await jsonOf(second)).sheet.revision, out.sheet.revision + 1);
  assert.deepEqual((await jsonOf(second)).mockups, { created: 0, revived: 0, voided: 0, kept: 3 }, 'no new to-dos: the same products');
  assert.equal(count(w.sqlite, 'mockups', 'project_no = ?', w.projectNo), 3);
});
test('reopen is refused with 409 ORDER_EXISTS once the project has an order (D6) and nothing changes', async () => {
  const w = await confirmedWorld();
  w.sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, project_no, client_id)
    VALUES ('ORD-26-001-01', 6, 'N', 'n@example.com', '[]', 1, 0, 'confirmed', '2026-01-01', '2026-01-01', ?, ?)`).run(w.projectNo, CLIENT_A);
  const before = snapshot(w);
  const res = await reopen(w, 'admin');
  assert.equal(res.status, 409);
  assert.equal((await jsonOf(res)).code, 'ORDER_EXISTS');
  assert.equal(snapshot(w), before);
  assert.equal((await draftHash(w)).status, 'confirmed');
});
test('roles on the data: the viewer reads the sheet, the design team gets 403 on every selection route; the viewer reads it (read only, no price), cannot change it; the shared account reads it (with price.view) and cannot change it; the buyer sees nothing', async () => {
  const w = await draftWorld();
  const sheet = await draftHash(w);
  const before = snapshot(w);
  for (const call of [() => list(w, 'designer'), () => put(w, 'designer', [{ op: 'remove', lineNo: 1 }]), () => confirm(w, 'designer', { revision: sheet.revision, contentHash: sheet.contentHash }), () => reopen(w, 'designer')]) {
    const res = await call();
    assert.equal(res.status, 403, 'the design team has no selection route');
    assert.equal((await jsonOf(res)).code, 'NO_CAPABILITY');
  }
  for (const who of ['viewer']) {
    const out = await jsonOf(await list(w, who));
    assert.equal(out.projects[0].sheet.lineCount, 3, who);
    assert.equal(out.projects[0].sheet.lines[0].productId, 'p1');
    assert.deepEqual([...keysOf(out)].filter((k) => PRICE_KEY_RE.test(k) || STOCK_KEY_RE.test(k)), [], `${who}: no price or stock key anywhere in the answer`);
    if (who === 'viewer') assert.equal((await put(w, who, [{ op: 'remove', lineNo: 1 }])).status, 403, who);
    assert.equal((await confirm(w, who, { revision: sheet.revision, contentHash: sheet.contentHash })).status, 403, who);
    if (who === 'viewer') assert.equal((await reopen(w, who)).status, 403, who);
    assert.equal((await retiredCreate(w, who)).status, 410, who);
  }
  // client_shared has shortlist.view and price.view: it reads the sheet with prices, but never stock, and cannot change it.
  const shared = await jsonOf(await list(w, 'shared'));
  assert.equal(shared.projects[0].sheet.lineCount, 3, 'shared');
  assert.deepEqual([...keysOf(shared)].filter((k) => STOCK_KEY_RE.test(k)), [], 'shared: no stock key');
  assert.equal((await put(w, 'shared', [{ op: 'remove', lineNo: 1 }])).status, 403, 'shared');
  assert.equal((await confirm(w, 'shared', { revision: sheet.revision, contentHash: sheet.contentHash })).status, 403, 'shared');
  assert.equal((await reopen(w, 'shared')).status, 403, 'shared');
  assert.equal((await retiredCreate(w, 'shared')).status, 410, 'shared');
  for (const who of ['buyer']) {
    assert.equal((await list(w, who)).status, 403, who);
    assert.equal((await showcaseOf(w, who)).status, 403, `${who}: no project data without shortlist.view`);
  }
  assert.equal(snapshot(w), before);
  // client_admin: the Shortlist holds products only, so no price and no stock keys for anyone
  const admin = await jsonOf(await list(w, 'admin'));
  const keys = [...keysOf(admin)];
  assert.deepEqual(keys.filter((k) => PRICE_KEY_RE.test(k) || STOCK_KEY_RE.test(k)), [], 'no price and no stock on the Shortlist');
});
test('list filters: projectNo and status are validated (400), a status filter narrows, an unknown project is 404, other fields are ignored', async () => {
  const w = await draftWorld();
  const second = await jsonOf(await newProject(w, 'admin', { title: 'Second' }));
  assert.equal((await list(w, 'admin', '?status=bogus')).status, 400);
  assert.equal((await list(w, 'admin', '?status=superseded')).status, 400);
  assert.equal((await list(w, 'admin', '?projectNo=PRJ-26')).status, 400);
  assert.equal((await list(w, 'admin', '?projectNo=PRJ-26-999')).status, 404);
  const all = await jsonOf(await list(w, 'admin'));
  assert.deepEqual(all.projects.map((p) => p.projectNo).sort(), [w.projectNo, second.projectNo].sort(), 'projects with a sheet show up, and so does one waiting for the Showcase list');
  assert.equal(all.projects.find((p) => p.projectNo === second.projectNo).awaitingShowcase, true);
  assert.equal(all.projects.find((p) => p.projectNo === w.projectNo).awaitingShowcase, false);
  assert.deepEqual((await jsonOf(await list(w, 'admin', '?status=draft'))).projects.map((p) => p.projectNo), [w.projectNo], 'a status filter never lists a waiting project');
  assert.equal((await jsonOf(await list(w, 'admin', '?status=draft'))).projects.length, 1);
  assert.equal((await jsonOf(await list(w, 'admin', '?status=confirmed'))).projects.length, 0);
  const one = await jsonOf(await list(w, 'admin', `?projectNo=${second.projectNo}`));
  assert.equal(one.projects[0].sheet, null, 'a project without a sheet appears when it is asked for');
  assert.equal(one.truncated, false);
  // a project that only has the old shortlist: read-only legacy block for every reader, never a price
  w.sqlite.prepare('UPDATE client_projects SET shortlist_json = ? WHERE project_no = ?').run(JSON.stringify([['Hoodie', 'HD-01', 38, '/img/hd.png']]), second.projectNo);
  for (const who of ['admin', 'viewer']) {
    const legacy = (await jsonOf(await list(w, who, `?projectNo=${second.projectNo}`))).projects[0];
    assert.deepEqual(legacy.legacyShortlist, [{ name: 'Hoodie', sku: 'HD-01', image: '/img/hd.png' }], who);
    assert.equal(legacy.sheet, null);
  }
  assert.ok(!(await jsonOf(await list(w, 'admin'))).projects.some((p) => p.projectNo === second.projectNo && !p.legacyShortlist), 'listed without a filter because it has an old shortlist');
});

// =====================================================================================================
// Company isolation
// =====================================================================================================
test('cross-company: B\'s admin and viewer get 404 for A\'s project on every route, A\'s data does not change, lists never mix, A\'s products are NOT_IN_SHOWCASE for B', async () => {
  const w = await draftWorld();
  const sheet = await draftHash(w);
  const before = snapshot(w);
  for (const who of ['adminB', 'viewerB']) {
    assert.equal((await list(w, who, `?projectNo=${w.projectNo}`)).status, 404, who);
    assert.equal((await showcaseOf(w, who)).status, 404, who);
    const mine = await jsonOf(await list(w, who));
    assert.deepEqual(mine.projects, [], `${who}: nothing of A in the list`);
  }
  for (const [name, res] of [
    ['PUT', await put(w, 'adminB', [{ op: 'remove', lineNo: 1 }])],
    ['PUT add', await put(w, 'adminB', [add('p3', 1)])],
    ['confirm', await confirm(w, 'adminB', { revision: sheet.revision, contentHash: sheet.contentHash })],
    ['reopen', await reopen(w, 'adminB')],
  ]) assert.equal(res.status, 404, name);
  assert.equal(snapshot(w), before, 'A\'s documents did not change');
  // B's own project: A's product is not on B's list, B's own product works
  const bNo = await w.projectB();
  const foreign = await put(w, 'adminB', [add('p3', 1)], {}, bNo);
  assert.equal(foreign.status, 409);
  assert.equal((await jsonOf(foreign)).code, 'NOT_IN_SHOWCASE');
  assert.equal((await put(w, 'adminB', [add('q1', 2, { size: 'OS' })], {}, bNo)).status, 200);
  const bList = await jsonOf(await list(w, 'adminB'));
  assert.deepEqual(bList.projects.map((p) => p.projectNo), [bNo]);
  assert.deepEqual(bList.projects[0].sheet.lines.map((l) => l.productId), ['q1']);
  const aList = await jsonOf(await list(w, 'admin'));
  assert.deepEqual(aList.projects.map((p) => p.projectNo), [w.projectNo], 'B\'s project is not in A\'s list');
  // the project of company B is invisible in A's Showcase endpoint too
  assert.equal((await showcaseOf(w, 'admin', bNo)).status, 404);
  assert.equal((await confirm(w, 'admin', { revision: 1, contentHash: 'a'.repeat(64) }, bNo)).status, 404);
});

// =====================================================================================================
// Cyndi side: Showcase management, read-only selection view, project fields
// =====================================================================================================
test('Cyndi Showcase management: sku or id, only the project\'s own company catalogue, live edits, publish / unpublish, audit rows', async () => {
  const w = await selHttpWorld({ showcase: null });
  const empty = await jsonOf(await aGet(w));
  assert.deepEqual({ status: empty.showcase.status, items: empty.items.length, legacy: empty.hasLegacyShortlist, sheet: empty.sheet }, { status: 'draft', items: 0, legacy: false, sheet: null });
  assert.equal((await aPub(w)).status, 409, 'an empty list cannot be published');
  assert.equal((await jsonOf(await aPub(w))).code, 'EMPTY_SHOWCASE');
  // the company's own products only
  const foreign = await aSet(w, [{ sku: 'HD-01' }, { sku: 'XX-01' }]); // XX-01 is company B's product
  assert.equal(foreign.status, 400);
  assert.equal((await jsonOf(foreign)).code, 'UNKNOWN_PRODUCT');
  assert.deepEqual((await jsonOf(foreign)).ids, ['XX-01']);
  assert.equal((await aSet(w, [{ productId: 'q1' }])).status, 400, 'another company\'s id');
  assert.equal((await aAdd(w, { sku: 'XX-01' })).status, 400);
  assert.equal((await aAdd(w, { productId: 'q1' })).status, 400);
  assert.equal(count(w.sqlite, 'project_showcase_items'), 0, 'nothing of company B landed');
  assert.equal(count(w.sqlite, 'project_showcases'), 0);
  // bodies
  assert.equal((await aSet(w, 'x')).status, 400);
  assert.equal((await aSet(w, [{ sku: 'HD-01', productId: 'p1' }])).status, 400, 'exactly one of sku / productId');
  assert.equal((await aSet(w, [{}])).status, 400);
  assert.equal((await aSet(w, [{ sku: 'HD-01', note: 5 }])).status, 400);
  assert.equal((await aSet(w, [{ sku: 'HD-01', colour: 'x' }])).status, 400);
  assert.equal((await aSet(w, Array.from({ length: 201 }, (_, i) => ({ sku: `S${i}` })))).status, 400);
  const set = await aSet(w, [{ sku: 'HD-01', note: 'best seller' }, { productId: 'p2' }, { sku: 'TB-03' }]);
  assert.equal(set.status, 200, JSON.stringify(await jsonOf(set)));
  const view = await jsonOf(set);
  assert.deepEqual(view.items.map((i) => [i.productId, i.sku, i.note]), [['p1', 'HD-01', 'best seller'], ['p2', 'CP-02', ''], ['p3', 'TB-03', '']]);
  assert.equal(view.showcase.status, 'draft');
  assert.equal(view.showcase.updatedBy, 'ops-a', 'Cyndi sees who edited');
  assert.equal((await showcaseOf(w, 'admin')).status, 404, 'a draft list is invisible to the client');
  assert.equal((await aPub(w)).status, 200);
  assert.equal(phaseOf(w).phase, 'SHOWCASE', 'BRIEF -> SHOWCASE on publish');
  // live edits while published
  const added = await jsonOf(await aAdd(w, { sku: 'TE-05' }));
  assert.equal(added.added, true);
  assert.equal((await jsonOf(await aAdd(w, { sku: 'TE-05' }))).added, false, 'already there: no-op');
  assert.deepEqual((await jsonOf(await showcaseOf(w, 'admin'))).items.map((i) => i.productId), ['p1', 'p2', 'p3', 'p5']);
  assert.equal((await jsonOf(await aDel(w, 'CP-02'))).removed, true, 'remove by SKU');
  assert.equal((await jsonOf(await aDel(w, 'p5'))).removed, true, 'remove by product id');
  assert.equal((await aDel(w, 'MG-07')).status, 404, 'a catalogue product that is not on the list');
  assert.equal((await aDel(w, 'q1')).status, 404);
  assert.deepEqual((await jsonOf(await showcaseOf(w, 'admin'))).items.map((i) => i.productId), ['p1', 'p3']);
  // unpublish hides, publish again shows
  assert.equal((await jsonOf(await aUnpub(w))).showcase.status, 'draft');
  assert.equal((await showcaseOf(w, 'admin')).status, 404);
  assert.equal((await aPub(w)).status, 200);
  assert.equal((await showcaseOf(w, 'admin')).status, 200);
  const audit = rows(w.sqlite, "SELECT action, actor_kind, actor_id FROM audit_log WHERE entity = 'showcase' AND entity_id = ? ORDER BY id", w.projectNo).map((r) => `${r.action}:${r.actor_kind}:${r.actor_id}`);
  assert.deepEqual(audit, ['showcase.items_set:cyndi_admin:ops-a', 'showcase.publish:cyndi_admin:ops-a', 'showcase.item_add:cyndi_admin:ops-a',
    'showcase.item_remove:cyndi_admin:ops-a', 'showcase.item_remove:cyndi_admin:ops-a', 'showcase.unpublish:cyndi_admin:ops-a', 'showcase.publish:cyndi_admin:ops-a']);
  // unknown or malformed project numbers and an unknown project
  assert.equal((await aGet(w, 'x')).status, 404);
  assert.equal((await aGet(w, 'PRJ-26-999')).status, 404);
  assert.equal((await aSet(w, [], 'PRJ-26-999')).status, 404);
  assert.equal((await aPub(w, 'PRJ-26-999')).status, 404);
  const closed = w.sqlite.prepare("UPDATE client_projects SET phase = 'COMPLETED' WHERE project_no = ?").run(w.projectNo);
  assert.equal(closed.changes, 1);
  assert.equal((await aAdd(w, { sku: 'TE-05' })).status, 409, 'a closed project');
  assert.equal((await jsonOf(await aAdd(w, { sku: 'TE-05' }))).code, 'PROJECT_CLOSED');
  // wrong content type / cross origin / extra keys on the writes
  const raw = (handler, rawBody, extra = {}) => w.call(handler, '/x', { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: w.projectNo }, rawBody, ...extra });
  assert.equal((await raw(aPublish.onRequestPost, '{}', { contentType: 'text/plain' })).status, 415);
  assert.equal((await raw(aPublish.onRequestPost, '{}', { headers: { Origin: 'https://evil.example.org' } })).status, 403);
  assert.equal((await raw(aPublish.onRequestPost, '{"x":1}')).status, 400);
  assert.equal((await w.call(aItem.onRequestDelete, '/x', { cookie: w.cookies.cyndi, method: 'DELETE', params: { projectNo: w.projectNo, key: 'p1' }, headers: { Origin: 'https://evil.example.org' } })).status, 403);
});
test('Cyndi: a company without products on the project, a project without company and the "from the old shortlist" conversion', async () => {
  const w = await selHttpWorld({ showcase: null });
  w.sqlite.prepare("UPDATE client_projects SET shortlist_json = ? WHERE project_no = ?").run(JSON.stringify([['Hoodie', 'HD-01', 38, ''], ['Tote', 'TB-03', 9, ''], ['Other company thing', 'XX-01', 99, ''], ['Gone', 'ZZ-99', 1, '']]), w.projectNo);
  const before = await jsonOf(await aGet(w));
  assert.equal(before.hasLegacyShortlist, true);
  const res = await w.call(aLegacy.onRequestPost, '/x', { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: w.projectNo }, body: {} });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  const out = await jsonOf(res);
  assert.equal(out.added, 2);
  assert.deepEqual(out.skipped.map((s) => [s.key, s.reason]).sort(), [['XX-01', 'UNKNOWN_PRODUCT'], ['ZZ-99', 'UNKNOWN_PRODUCT']]);
  assert.deepEqual(out.items.map((i) => i.sku), ['HD-01', 'TB-03']);
  assert.equal(out.showcase.status, 'draft', 'nothing is published by the conversion');
  assert.equal(JSON.parse(w.sqlite.prepare('SELECT shortlist_json FROM client_projects WHERE project_no = ?').get(w.projectNo).shortlist_json).length, 4, 'the old column is untouched');
  const again = await jsonOf(await w.call(aLegacy.onRequestPost, '/x', { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: w.projectNo }, body: {} }));
  assert.equal(again.added, 0);
  assert.deepEqual(again.skipped.map((s) => s.reason).sort(), ['ALREADY_ON_LIST', 'ALREADY_ON_LIST', 'UNKNOWN_PRODUCT', 'UNKNOWN_PRODUCT']);
  // a project without a company cannot get a Showcase
  w.sqlite.prepare("UPDATE client_projects SET client_id = NULL WHERE project_no = ?").run(w.projectNo);
  const orphan = await aGet(w);
  assert.equal(orphan.status, 409);
  assert.equal((await jsonOf(orphan)).code, 'PROJECT_NO_CLIENT');
});
test('Cyndi read-only views: /selection and /shortlists show the products, the confirmation record and no write route; filters and the client id are validated', async () => {
  const w = await confirmedWorld();
  const sel = await jsonOf(await w.call(aSelection.onRequestGet, '/x', { cookie: w.cookies.cyndi, params: { projectNo: w.projectNo } }));
  assert.equal(sel.sheet.status, 'confirmed');
  assert.equal(sel.sheet.confirmedByName, 'admin-a');
  assert.match(sel.sheet.contentHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(sel.sheet.lines.map((l) => l.productId), ['p1', 'p3', 'p5']);
  assert.equal(sel.sheet.earlierQuantities, undefined, 'no migrated variant rows for a sheet made after 0025');
  assert.deepEqual([...keysOf(sel)].filter((k) => STOCK_KEY_RE.test(k)), []);
  assert.equal((await w.call(aSelection.onRequestGet, '/x', { cookie: w.cookies.cyndi, params: { projectNo: 'PRJ-26-999' } })).status, 404);
  assert.equal((await w.call(aSelection.onRequestGet, '/x', { cookie: w.cookies.cyndi, params: { projectNo: 'x' } })).status, 404);
  const get = (q) => w.call(aShortlists.onRequestGet, `/api/admin/shortlists${q}`, { cookie: w.cookies.cyndi });
  const byClient = await jsonOf(await get(`?clientId=${CLIENT_A}`));
  assert.deepEqual(byClient.projects.map((p) => p.projectNo), [w.projectNo]);
  assert.equal(byClient.projects[0].sheet.lines[0].note, 'for the team');
  assert.deepEqual((await jsonOf(await get(`?clientId=${CLIENT_B}`))).projects, [], 'company B has none of A\'s');
  assert.equal((await jsonOf(await get(`?projectNo=${w.projectNo}`))).projects.length, 1, 'client taken from the project');
  assert.equal((await get('')).status, 400);
  assert.equal((await get('?clientId=abc')).status, 400);
  assert.equal((await get('?clientId=0')).status, 400);
  assert.equal((await get('?clientId=999')).status, 404);
  assert.equal((await get(`?clientId=${CLIENT_A}&status=bogus`)).status, 400);
  assert.equal((await get(`?clientId=${CLIENT_A}&projectNo=PRJ-26`)).status, 400);
  assert.equal((await get(`?clientId=${CLIENT_B}&projectNo=${w.projectNo}`)).status, 404, 'a project of another company');
  assert.equal((await get('?projectNo=PRJ-26-999')).status, 404);
});
test('Cyndi edits the project fields (PATCH): merged record validated like a new project, categories of the project\'s company only, audited without content', async () => {
  const w = await selHttpWorld();
  const patch = (body, no = w.projectNo) => w.call(aProject.onRequestPatch, `/api/admin/projects/${no}`, { cookie: w.cookies.cyndi, method: 'PATCH', params: { projectNo: no }, body });
  const ok = await patch({ title: 'Autumn kit 2', brief: 'secret plan', categories: ['apparel'], qtyEstimate: 300, neededBy: '2026-11-30', budgetNote: '9k', deliveryCity: 'Boston' });
  assert.equal(ok.status, 200, JSON.stringify(await jsonOf(ok)));
  const row = w.sqlite.prepare('SELECT * FROM client_projects WHERE project_no = ?').get(w.projectNo);
  assert.deepEqual([row.title, row.brief, row.categories_json, row.qty_estimate, row.needed_by, row.budget_note, row.delivery_city], ['Autumn kit 2', 'secret plan', '["apparel"]', 300, '2026-11-30', '9k', 'Boston']);
  assert.equal(row.client_id, CLIENT_A);
  // a partial patch keeps the rest; null clears the optional numbers
  assert.equal((await patch({ qtyEstimate: null, neededBy: null })).status, 200);
  const row2 = w.sqlite.prepare('SELECT * FROM client_projects WHERE project_no = ?').get(w.projectNo);
  assert.deepEqual([row2.title, row2.qty_estimate, row2.needed_by, row2.delivery_city], ['Autumn kit 2', null, null, 'Boston']);
  const audit = rows(w.sqlite, "SELECT actor_kind, actor_id, client_id, before_json, after_json, note FROM audit_log WHERE entity_id = ? AND action = 'project.update' ORDER BY id", w.projectNo).map((r) => ({ ...r }));
  assert.equal(audit.length, 2);
  assert.deepEqual(audit.map((a) => [a.actor_kind, a.actor_id, a.client_id]), [['cyndi_admin', 'ops-a', CLIENT_A], ['cyndi_admin', 'ops-a', CLIENT_A]]);
  assert.doesNotMatch(JSON.stringify(audit), /secret plan|Autumn|Boston|9k/, 'field names only, never the content');
  const state = () => JSON.stringify(rows(w.sqlite, 'SELECT * FROM client_projects'));
  const before = state();
  for (const [body, field] of [[{}, 'body'], [{ title: '' }, 'title'], [{ title: 'x'.repeat(161) }, 'title'], [{ neededBy: '2026-13-01' }, 'neededBy'], [{ qtyEstimate: 0 }, 'qtyEstimate'],
    [{ categories: ['other-cat'] }, 'categories'], [{ categories: ['nope'] }, 'categories'], [{ clientId: 8 }, 'clientId'], [{ phase: 'COMPLETED' }, 'phase'], [{ stage: 3 }, 'stage']]) {
    const res = await patch(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal((await jsonOf(res)).field, field, JSON.stringify(body));
  }
  assert.equal((await patch({ title: 'x' }, 'PRJ-26-999')).status, 404);
  assert.equal((await patch({ title: 'x' }, 'bad')).status, 404);
  assert.equal(state(), before, 'refused patches changed nothing');
  assert.equal((await w.call(aProject.onRequestPatch, '/x', { cookie: w.cookies.cyndi, method: 'PATCH', params: { projectNo: w.projectNo }, body: { title: 'x' }, headers: { Origin: 'https://evil.example.org' } })).status, 403);
  assert.equal((await w.call(aProject.onRequestPatch, '/x', { cookie: w.cookies.cyndi, method: 'PATCH', params: { projectNo: w.projectNo }, rawBody: '{"title":"x"}', contentType: 'text/plain' })).status, 415);
  // the client sees the new title in the list
  assert.equal((await jsonOf(await list(w, 'admin', `?projectNo=${w.projectNo}`))).projects[0].title, 'Autumn kit 2');
});

// =====================================================================================================
// D30: the old per-account pool is not read; D29: the catalogue is browse-only per capability
// =====================================================================================================
test('D30/D29: pool rows change nothing in /api/showcase, price and stock keys follow the capability, the pool rows are never modified', async () => {
  const w = await selHttpWorld();
  // The lean test catalogue lacks the display columns /api/showcase reads; add them the way production has them.
  const have = new Set(w.sqlite.prepare('PRAGMA table_info(showcase_products)').all().map((c) => c.name));
  for (const col of ['description', 'features_json', 'materials', 'gallery_json', 'price_includes', 'price_notes_json', 'charges_json', 'currency', 'spec', 'moq', 'lead_time', 'size_chart']) {
    if (!have.has(col)) w.sqlite.exec(`ALTER TABLE showcase_products ADD COLUMN ${col} TEXT`);
  }
  w.sqlite.exec(`INSERT INTO client_showcase_pools (customer_id, product_ids_json, updated_at, client_id) VALUES ('6', '["p1"]', '2026-01-02', 7), ('8', '[]', '2026-01-02', 7)`);
  const poolBefore = JSON.stringify(rows(w.sqlite, 'SELECT * FROM client_showcase_pools ORDER BY customer_id'));
  const get = async (who) => jsonOf(await w.call(showcaseApi.onRequestGet, '/api/showcase', { cookie: w.cookies[who] }));
  const ids = (out) => out.categories.flatMap((c) => c.products.map((p) => p.id)).sort();
  for (const who of ['admin', 'viewer', 'buyer']) assert.deepEqual(ids(await get(who)), ['p1', 'p2', 'p3', 'p5', 'p6', 'p7'], `${who}: the whole company catalogue, the pool is ignored`);
  assert.equal((await w.call(showcaseApi.onRequestGet, '/api/showcase', { cookie: w.cookies.designer })).status, 403, 'the design team gets no catalogue');
  assert.deepEqual(ids(await get('adminB')), ['q1']);
  const viewer = await get('viewer');
  assert.deepEqual([...keysOf(viewer)].filter((k) => PRICE_KEY_RE.test(k) || STOCK_KEY_RE.test(k)), [], 'viewer: no price, no stock');
  const adminOut = await get('admin');
  const adminKeys = [...keysOf(adminOut)];
  assert.ok(adminKeys.includes('pricing'), 'client_admin has price.view');
  assert.ok(adminKeys.includes('stock'), 'client_admin has inventory.view: stock appears for variants that track it (browse only)');
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM client_showcase_pools ORDER BY customer_id')), poolBefore, 'rows untouched');
  // the old project picker of the admin console lists only the selected customer's company and never reads the pool
  const projectsGet = async (q) => jsonOf(await w.call(aProjects.onRequestGet, `/api/admin/projects${q}`, { cookie: w.cookies.cyndi }));
  const noCustomer = await projectsGet('');
  assert.deepEqual(noCustomer.showcase.products, []);
  assert.equal(noCustomer.pool, null);
  const forA = await projectsGet('?customerId=6');
  assert.deepEqual(forA.showcase.products.map((p) => p.id).sort(), ['p1', 'p2', 'p3', 'p5', 'p6', 'p7'], 'company A only, whatever the pool says');
  assert.ok(!forA.showcase.products.some((p) => p.id === 'q1'), 'no product of another company in the picker');
  assert.equal(forA.pool, null);
  const forB = await projectsGet('?customerId=10');
  assert.deepEqual(forB.showcase.products.map((p) => p.id), ['q1']);
});
test('retired admin actions: saveCustomerShowcase, resetCustomerShowcase, publishShortlist and setStage are 400 Unknown action; the pool table and its rows stay', async () => {
  const w = await selHttpWorld();
  w.sqlite.exec(`INSERT INTO client_showcase_pools (customer_id, product_ids_json, updated_at, client_id) VALUES ('6', '["p1"]', '2026-01-02', 7)`);
  const poolBefore = JSON.stringify(rows(w.sqlite, 'SELECT * FROM client_showcase_pools'));
  const projectBefore = JSON.stringify(rows(w.sqlite, 'SELECT * FROM client_projects'));
  for (const action of ['saveCustomerShowcase', 'resetCustomerShowcase', 'publishShortlist', 'confirmShortlist', 'setStage']) {
    const res = await w.call(aProjects.onRequestPost, '/api/admin/projects', { cookie: w.cookies.cyndi, method: 'POST', body: { action, customerId: 6, projectNo: w.projectNo, productIds: ['p1', 'p2'], products: [{ sku: 'HD-01' }], stage: 3, confirm: true } });
    assert.equal(res.status, 400, action);
    assert.equal((await jsonOf(res)).error, 'Unknown action', action);
  }
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM client_showcase_pools')), poolBefore);
  assert.equal(JSON.stringify(rows(w.sqlite, 'SELECT * FROM client_projects')), projectBefore);
  const src = readFileSync(new URL('../functions/_lib/dashboard.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /export (async )?function (adminPublishShortlist|adminSetStage)/);
  for (const f of ['functions/_lib/client-scope.js', 'functions/_lib/dashboard.js', 'functions/_lib/redemption.js', 'functions/api/showcase.js', 'functions/api/showcase/orders.js', 'functions/api/admin/projects.js', 'functions/api/portal/portals.js']) {
    assert.doesNotMatch(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''), /client_showcase_pools|getClientPool|getCustomerPool|filterByPool|setCustomerPool/, `${f} does not read the retired pool`);
  }
});

// =====================================================================================================
// Legacy compatibility: the old Portal dashboard actions and the keys the Showcase app reads
// =====================================================================================================
test('legacy addShortlist writes the DRAFT sheet (product only), only for the published Showcase; confirmShortlist is 410; removeShortlist only from the draft', async () => {
  const w = await selHttpWorld();
  const post = (who, body) => w.call(dash.onRequestPost, '/api/portal/dashboard/', { cookie: w.cookies[who], method: 'POST', body });
  const getDash = async (who = 'admin') => jsonOf(await w.call(dash.onRequestGet, '/api/portal/dashboard/', { cookie: w.cookies[who] }));
  const added = await post('admin', { action: 'addShortlist', projectNo: w.projectNo, productIds: ['p1'] });
  assert.equal(added.status, 200, JSON.stringify(await jsonOf(added)));
  assert.equal((await jsonOf(added)).added, 1);
  assert.deepEqual(lineRows(w).map((l) => [l.product_id, l.note]), [['p1', '']]);
  assert.equal(count(w.sqlite, 'selection_sheets', "status = 'draft'"), 1);
  assert.equal(JSON.parse(w.sqlite.prepare('SELECT shortlist_json FROM client_projects WHERE project_no = ?').get(w.projectNo).shortlist_json).length, 0, 'shortlist_json is not written any more');
  assert.equal((await jsonOf(await post('admin', { action: 'addShortlist', projectNo: w.projectNo, productId: 'p1' }))).added, 0, 'already there: no-op');
  assert.equal((await jsonOf(await post('admin', { action: 'addShortlist', projectNo: w.projectNo, productId: 'p3' }))).added, 1);
  // not on the list / another company's product / unpublished
  for (const id of ['p7', 'q1', 'nope']) {
    const res = await post('admin', { action: 'addShortlist', projectNo: w.projectNo, productIds: [id] });
    assert.equal(res.status, 409, id);
    assert.equal((await jsonOf(res)).code, 'NOT_IN_SHOWCASE', id);
  }
  assert.equal((await post('admin', { action: 'addShortlist', projectNo: w.projectNo, productIds: [] })).status, 400);
  assert.equal((await post('viewer', { action: 'addShortlist', projectNo: w.projectNo, productIds: ['p2'] })).status, 403);
  assert.equal((await post('adminB', { action: 'addShortlist', projectNo: w.projectNo, productIds: ['p2'] })).status, 404, 'another company\'s project');
  // the keys the Showcase app reads: projects[].id/name/stage/shortlist/done
  const view = (await getDash()).projects.find((p) => p.id === w.projectNo);
  assert.deepEqual(Object.keys(view).filter((k) => ['id', 'name', 'stage', 'shortlist', 'done'].includes(k)).sort(), ['done', 'id', 'name', 'shortlist', 'stage']);
  assert.deepEqual(view.shortlist.map((r) => [r[0], r[1]]), [['Hoodie', 'HD-01'], ['Tote', 'TB-03']]);
  assert.equal(view.shortlist[0][2], 38, 'price slot for a role with price.view');
  assert.equal(view.stage, 1);
  assert.equal(view.done, false);
  const viewerView = (await getDash('viewer')).projects.find((p) => p.id === w.projectNo);
  assert.deepEqual(viewerView.shortlist.map((r) => r[2]), [null, null], 'no price without price.view, same shape');
  assert.deepEqual((await getDash('designer')).projects, [], 'the design team gets no project from the dashboard');
  // removeShortlist: by the old list index (one line per product)
  assert.equal((await post('admin', { action: 'removeShortlist', projectNo: w.projectNo, index: 9 })).status, 400);
  assert.equal((await post('admin', { action: 'removeShortlist', projectNo: w.projectNo, index: 0 })).status, 200);
  assert.deepEqual(lineRows(w).map((l) => l.product_id), ['p3']);
  // confirmShortlist is retired
  const retired = await post('admin', { action: 'confirmShortlist', projectNo: w.projectNo });
  assert.equal(retired.status, 410);
  assert.equal((await jsonOf(retired)).code, 'USE_SELECTION_CONFIRM');
  assert.equal(phaseOf(w).phase, 'SHOWCASE');
  assert.equal(count(w.sqlite, 'selection_sheets', "status = 'confirmed'"), 0);
  // after the real confirmation the old actions cannot change the sheet, and the old stage is in step
  const sheet = await draftHash(w);
  assert.equal((await confirm(w, 'admin', { revision: sheet.revision, contentHash: sheet.contentHash })).status, 200);
  const afterConfirm = (await getDash()).projects.find((p) => p.id === w.projectNo);
  assert.equal(afterConfirm.stage, 2);
  assert.deepEqual(afterConfirm.shortlist.map((r) => r[1]), ['TB-03']);
  const blocked = await post('admin', { action: 'removeShortlist', projectNo: w.projectNo, index: 0 });
  assert.equal(blocked.status, 409);
  assert.equal((await jsonOf(blocked)).code, 'NOT_DRAFT');
  const blockedAdd = await post('admin', { action: 'addShortlist', projectNo: w.projectNo, productIds: ['p2'] });
  assert.equal(blockedAdd.status, 409);
  assert.equal(lineRows(w).length, 1);
  // the old admin console reads the same sheet (not the old column), prices included
  const adminProjects = await jsonOf(await w.call(aProjects.onRequestGet, '/api/admin/projects', { cookie: w.cookies.cyndi }));
  assert.deepEqual(adminProjects.projects.find((p) => p.id === w.projectNo).shortlist.map((r) => [r[1], r[2]]), [['TB-03', 9]]);
  // a project that only has the old shortlist_json shows it read-only
  const old = await jsonOf(await newProject(w, 'admin', { title: 'Old style' }));
  w.sqlite.prepare("UPDATE client_projects SET shortlist_json = ? WHERE project_no = ?").run(JSON.stringify([['Hoodie', 'HD-01', 38, '']]), old.projectNo);
  const oldView = (await getDash()).projects.find((p) => p.id === old.projectNo);
  assert.deepEqual(oldView.shortlist.map((r) => r[1]), ['HD-01']);
  const nothing = await post('admin', { action: 'removeShortlist', projectNo: old.projectNo, index: 0 });
  assert.equal(nothing.status, 409, 'no draft sheet: the old list is history');
  // Showcase not published: 409 NO_PUBLISHED_SHOWCASE
  const w2 = await selHttpWorld({ publish: false });
  const res = await w2.call(dash.onRequestPost, '/api/portal/dashboard/', { cookie: w2.cookies.admin, method: 'POST', body: { action: 'addShortlist', projectNo: w2.projectNo, productIds: ['p1'] } });
  assert.equal(res.status, 409);
  assert.equal((await jsonOf(res)).code, 'NO_PUBLISHED_SHOWCASE');
  assert.equal(count(w2.sqlite, 'selection_sheets'), 0);
});
test('the old dashboard createProject action is retired (410, nothing written); a project made by Cyndi then runs through the new endpoints', async () => {
  const w = await selHttpWorld();
  const before = count(w.sqlite, 'client_projects');
  for (const who of ['admin', 'designer', 'viewer', 'buyer']) {
    const res = await w.call(dash.onRequestPost, '/api/portal/dashboard/', { cookie: w.cookies[who], method: 'POST', body: { action: 'createProject', title: 'Legacy path', brief: 'b', deliveryCity: 'Reno' } });
    assert.equal(res.status, 410, who);
    assert.equal((await jsonOf(res)).code, 'PROJECT_CREATE_RETIRED', who);
  }
  assert.equal(count(w.sqlite, 'client_projects'), before);
  const { projectNo } = await jsonOf(await newProject(w, 'admin', { title: 'Legacy path', brief: 'b', deliveryCity: 'Reno' }));
  const row = w.sqlite.prepare('SELECT client_id, phase, delivery_city FROM client_projects WHERE project_no = ?').get(projectNo);
  assert.deepEqual({ ...row }, { client_id: CLIENT_A, phase: 'BRIEF', delivery_city: 'Reno' });
  assert.equal((await aSet(w, [{ sku: 'TB-03' }], projectNo)).status, 200);
  assert.equal((await aPub(w, projectNo)).status, 200);
  assert.equal((await put(w, 'admin', [add('p3', 2)], {}, projectNo)).status, 200);
});
// =====================================================================================================
// Hygiene
// =====================================================================================================
test('audit rows of the whole path carry ids, counts and states only: no e-mail address, name, note, title or token', async () => {
  const w = await confirmedWorld();
  assert.equal((await reopen(w, 'admin')).status, 200);
  assert.equal((await patchOk(w)).status, 200);
  const all = JSON.stringify(rows(w.sqlite, 'SELECT * FROM audit_log'));
  assert.ok(count(w.sqlite, 'audit_log') >= 8);
  assert.doesNotMatch(all, /@|admin-a|ops-a@|for the team|Autumn|Hoodie|Boston/, 'no personal data in audit_log');
  function patchOk(world) { return world.call(aProject.onRequestPatch, '/x', { cookie: world.cookies.cyndi, method: 'PATCH', params: { projectNo: world.projectNo }, body: { title: 'Autumn kit 3', deliveryCity: 'Boston' } }); }
});
test('error answers: only the code, a fixed message and ids; a schema problem is a generic 503, an unexpected error a generic 500 (nothing internal leaks)', async () => {
  const silent = console.error;
  const logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const leak = await selectionErrorResponse(new Error('SQLITE_ERROR: no such table: selection_sheets (SELECT secret FROM x)'));
    assert.equal(leak.status, 500);
    assert.deepEqual(await leak.json(), { error: 'Service error', code: 'SERVER_ERROR' });
    const schema = selectionErrorResponse(new SelectionError('SCHEMA_OUTDATED', 'columns: selection_sheets.version', { details: { columns: ['selection_sheets.version'] } }));
    assert.equal(schema.status, 503);
    assert.doesNotMatch(JSON.stringify(await schema.json()), /selection_sheets|columns/);
    const detail = selectionErrorResponse(new SelectionError('LINE_NOT_OFFERED', 'x', { details: { lineNos: [2], productIds: ['p3'], secret: 'no', nested: { a: 1 } } }));
    assert.deepEqual(await detail.json(), { error: 'x', code: 'LINE_NOT_OFFERED', lineNos: [2], productIds: ['p3'] });
    assert.equal(detail.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(selectionErrorResponse(new SelectionError('NOT_FOUND', 'n'), { 'Cache-Control': 'no-store' }).headers.get('Cache-Control'), 'no-store');
  } finally { console.error = silent; }
  // The server log keeps the code of a schema problem (not the column list) and a truncated message of an unexpected error.
  assert.ok(logged.some((l) => l.includes('SCHEMA_OUTDATED') && !l.includes('selection_sheets.version')));
  assert.ok(logged.every((l) => l.length < 260));
});
test('static: every client handler calls requireClientCapability first with the capability of the spec; the admin handlers call requireCyndiAdmin first; all answers are never cached', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const expected = {
    'functions/api/client/shortlist.js': ['shortlist.view'],
    'functions/api/client/picking.js': ['selection.edit'],
    'functions/api/client/projects.js': ['shortlist.view'],
    'functions/api/client/projects/[projectNo].js': ['shortlist.view'],
    'functions/api/client/projects/[projectNo]/selection.js': ['selection.edit'],
    'functions/api/client/projects/[projectNo]/selection/confirm.js': ['selection.confirm'],
    'functions/api/client/projects/[projectNo]/selection/reopen.js': ['selection.edit'],
    'functions/api/client/projects/[projectNo]/showcase.js': ['catalog.view'],
  };
  for (const [f, caps] of Object.entries(expected)) {
    const src = read(f);
    for (const cap of caps) assert.match(src, new RegExp(`requireClientCapability\\(request, env, '${cap.replace('.', '\\.')}'\\)`), f);
    assert.doesNotMatch(src.replace(/\/\/.*$/gm, ''), /logistics_admin|readSession|getAdminSecret|requireCyndiAdmin/, `${f}: the client side never reads the admin cookie`);
    assert.doesNotMatch(src.replace(/\/\/.*$/gm, ''), /\bbody\.(clientId|client_id)\b|searchParams\.get\('clientId'\)/, `${f}: the company never comes from the request`);
  }
  // the registry of planned routes names the same capability as the handler's first line
  const routeFile = {
    'GET /api/client/shortlist': 'functions/api/client/shortlist.js', 'GET /api/client/picking': 'functions/api/client/picking.js', 'GET /api/client/projects': 'functions/api/client/projects.js', 'GET /api/client/projects/:no': 'functions/api/client/projects/[projectNo].js',
    'PUT /api/client/projects/:no/selection': 'functions/api/client/projects/[projectNo]/selection.js',
    'POST /api/client/projects/:no/selection/confirm': 'functions/api/client/projects/[projectNo]/selection/confirm.js',
    'POST /api/client/projects/:no/selection/reopen': 'functions/api/client/projects/[projectNo]/selection/reopen.js',
    'GET /api/client/projects/:no/showcase': 'functions/api/client/projects/[projectNo]/showcase.js',
  };
  for (const [route, f] of Object.entries(routeFile)) {
    assert.ok(read(f).includes(`requireClientCapability(request, env, '${PLANNED_ENDPOINT_CAPABILITIES[route]}')`), route);
  }
  const adminFiles = ['functions/api/admin/shortlists.js', 'functions/api/admin/projects/[projectNo].js', 'functions/api/admin/projects/[projectNo]/selection.js', 'functions/api/admin/projects/[projectNo]/showcase.js',
    'functions/api/admin/projects/[projectNo]/showcase/items.js', 'functions/api/admin/projects/[projectNo]/showcase/items/[key].js', 'functions/api/admin/projects/[projectNo]/showcase/publish.js',
    'functions/api/admin/projects/[projectNo]/showcase/unpublish.js', 'functions/api/admin/projects/[projectNo]/showcase/from-legacy.js'];
  for (const f of adminFiles) {
    const src = read(f).replace(/\/\/.*$/gm, '');
    const handlers = [...src.matchAll(/export async function (onRequest\w+)\s*\(/g)];
    assert.ok(handlers.length > 0, f);
    assert.match(src, /requireCyndiAdmin\(request, env\)/, f);
    assert.doesNotMatch(src, /customer_session|readCustomerSession|requireClientCapability\(/, `${f}: the admin side never reads the customer cookie`);
    // nothing touches the database or the body before the admin check (the shared helper `enter` of items.js does the check itself)
    const first = src.indexOf('requireCyndiAdmin(request, env)');
    assert.doesNotMatch(src.slice(0, first), /env\.DB|\.prepare\(|request\.(json|text)\(|readJsonBody\(/, f);
  }
  assert.doesNotMatch(read('functions/_lib/selection-http.js'), /console\.log|\.stack/, 'no log of request data, no stack');
  assert.equal(ROLE_CAPS.client_admin.includes('selection.confirm'), true);
});
// C14: two windows edit the same draft. The page sends the content hash it loaded (baseHash); a save made on older content is refused.
test('C14: a save made on an older draft is refused 409 STALE_VERSION with the other person\'s text, nothing is overwritten; a save on the current content works', async () => {
  const w = await draftWorld();
  const base = (await draftHash(w)).contentHash; // both windows loaded this
  const a = await put(w, 'admin', [{ op: 'update', lineNo: 1, note: 'Front logo' }], { revision: 1, baseHash: base });
  assert.equal(a.status, 200, JSON.stringify(await jsonOf(a)));
  const afterA = (await jsonOf(a)).sheet;
  assert.notEqual(afterA.contentHash, base, 'the first save changed the draft content');
  const before = snapshot(w);
  const b = await put(w, 'admin', [{ op: 'update', lineNo: 1, note: 'Back logo' }], { revision: 1, baseHash: base });
  assert.equal(b.status, 409);
  const out = await jsonOf(b);
  assert.equal(out.code, 'STALE_VERSION');
  assert.equal(out.currentRevision, 1);
  assert.deepEqual(out.currentLines.find((l) => l.lineNo === 1), { lineNo: 1, productId: 'p1', colorIds: ['blk'], colorNames: ['Black'], note: 'Front logo' }, 'the answer carries the other person\'s text');
  assert.equal(snapshot(w), before, 'the refused save changed nothing');
  // the second window reloads (new hash) and saves again
  const c = await put(w, 'admin', [{ op: 'update', lineNo: 1, note: 'Front and back logo' }], { revision: 1, baseHash: afterA.contentHash });
  assert.equal(c.status, 200);
  assert.equal(lineRows(w).find((l) => l.line_no === 1).note, 'Front and back logo');
  // a request without baseHash behaves as before
  assert.equal((await put(w, 'admin', [{ op: 'update', lineNo: 1, note: 'plain' }])).status, 200);
});
test('C14: the base hash is checked once per request (several operations after one check), is validated, and is scoped to the caller\'s company and role', async () => {
  const w = await draftWorld();
  const base = (await draftHash(w)).contentHash;
  const multi = await put(w, 'admin', [{ op: 'update', lineNo: 1, note: 'one' }, { op: 'update', lineNo: 2, note: 'two' }], { revision: 1, baseHash: base });
  assert.equal(multi.status, 200, JSON.stringify(await jsonOf(multi)));
  assert.deepEqual(lineRows(w).slice(0, 2).map((l) => l.note), ['one', 'two']);
  for (const bad of ['xyz', 5, 'A'.repeat(64), 'a'.repeat(63)]) {
    assert.equal((await put(w, 'admin', [{ op: 'update', lineNo: 1, note: 'x' }], { baseHash: bad })).status, 400, String(bad));
  }
  // another company: 404 as before, and the text never leaves
  const other = await put(w, 'adminB', [{ op: 'update', lineNo: 1, note: 'spy' }], { baseHash: 'a'.repeat(64) });
  assert.equal(other.status, 404);
  assert.doesNotMatch(JSON.stringify(await jsonOf(other)), /currentLines|one|two/);
  // roles without selection.edit are refused before the hash is looked at
  for (const who of ['viewer', 'designer', 'buyer', 'shared']) {
    const r = await put(w, who, [{ op: 'update', lineNo: 1, note: 'x' }], { baseHash: 'a'.repeat(64) });
    assert.equal(r.status, 403, who);
    assert.doesNotMatch(JSON.stringify(await jsonOf(r)), /currentLines/);
  }
  assert.deepEqual(lineRows(w).slice(0, 2).map((l) => l.note), ['one', 'two']);
});

test('Shortlist colors: validate against the catalog, keep notes separate and bind confirmation to colors', async () => {
  const w = await selHttpWorld();
  const addTee = colorIds => put(w, 'admin', [{op:'add', productId:'p5', colorIds, note:'Logo'}]);
  for (const ids of [[], ['invalid'], ['red','red'], undefined]) assert.equal((await addTee(ids)).status, 400);
  const first = (await jsonOf(await addTee(['red','blu']))).sheet;
  assert.deepEqual(first.lines[0].colorNames, ['Red','Blue']);
  const result = await put(w, 'admin', [{op:'update', lineNo:1, colorIds:['blu']}], {baseHash:first.contentHash});
  const sheet = (await jsonOf(result)).sheet;
  assert.notEqual(first.contentHash, sheet.contentHash);
  assert.equal(sheet.lines[0].note, 'Logo');
  assert.deepEqual(sheet.lines[0].colorNames, ['Blue']);
  assert.equal((await confirm(w,'admin',{revision:sheet.revision,contentHash:first.contentHash})).status,409);
  assert.equal((await confirm(w,'admin',{revision:sheet.revision,contentHash:sheet.contentHash})).status,200);
  const group = (await jsonOf(await list(w,'admin','?projectNo='+w.projectNo))).projects[0];
  assert.deepEqual(group.sheet.lines[0].colorIds,['blu']);
});
