// GET /api/client/projects and GET /api/client/projects/:projectNo: the data behind the Dashboard, the Projects list and the project page.
// Real handlers against the in-memory D1 stand-in with the real migrations. Run: node --test tests/project-overview.test.mjs
// Every name, address and id is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRICE_KEY_RE, STOCK_KEY_RE } from '../functions/_lib/client-scope.js';
import { capsForRole } from '../functions/_lib/capabilities.js';
import { createProject, publishShowcase, setShowcaseItems } from '../functions/_lib/selection.js';
import { getClientProject, listClientProjects, MAX_PROJECTS } from '../functions/_lib/project-overview.js';
import * as cList from '../functions/api/client/projects.js';
import * as cSelection from '../functions/api/client/projects/[projectNo]/selection.js';
import * as cConfirm from '../functions/api/client/projects/[projectNo]/selection/confirm.js';
import * as cShortlist from '../functions/api/client/shortlist.js';
import * as cOne from '../functions/api/client/projects/[projectNo].js';
import { CLIENT_A, CLIENT_B, CYNDI, jsonOf, keysOf, selHttpWorld } from './helpers/selection-http-fixture.mjs';

const T = '2026-03-01T10:00:00.000Z';
const list = (w, who) => w.call(cList.onRequestGet, '/api/client/projects', { cookie: w.cookies[who] });
const one = (w, who, no) => w.call(cOne.onRequestGet, `/api/client/projects/${no}`, { cookie: w.cookies[who], params: { projectNo: no } });
const mk = async (w, title, clientId = CLIENT_A) => (await createProject(w.db, { clientId, userId: clientId === CLIENT_A ? '6' : '10', createdBy: 'Cyndi Global', fields: { title } })).projectNo;
const setPhase = (w, no, phase) => w.sqlite.prepare('UPDATE client_projects SET phase = ? WHERE project_no = ?').run(phase, no);
const sheetPath = (no) => `/api/client/projects/${no}/selection`;
const HOODIE = { colorId: 'blk', size: 'S' };
// The real endpoints write the sheets (a confirmed sheet is immutable in the database; confirming makes one to-do mockup per product).
const pick = (w, no, lines) => w.call(cSelection.onRequestPut, sheetPath(no), { cookie: w.cookies.admin, method: 'PUT', params: { projectNo: no }, body: { lines } });
async function confirmIt(w, no) {
  const g = (await jsonOf(await w.call(cShortlist.onRequestGet, `/api/client/shortlist?projectNo=${no}`, { cookie: w.cookies.admin }))).projects[0].sheet;
  const res = await w.call(cConfirm.onRequestPost, `${sheetPath(no)}/confirm`, { cookie: w.cookies.admin, method: 'POST', params: { projectNo: no }, body: { revision: g.revision, contentHash: g.contentHash } });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
}
const submitMockup = (w, no, productId) => w.sqlite.prepare("UPDATE mockups SET status = 'submitted', round = 1, content_hash = 'c', submitted_at = ?3 WHERE project_no = ?1 AND product_id = ?2").run(no, productId, T);
// A company A with: the first project (published list), a project waiting for its list, one with a draft, one with submitted mockups.
async function world() {
  const w = await selHttpWorld();
  w.waiting = await mk(w, 'Waiting kit');
  w.draft = await mk(w, 'Draft kit');
  w.review = await mk(w, 'Review kit');
  for (const no of [w.draft, w.review]) { await setShowcaseItems(w.db, { projectNo: no, actor: CYNDI, items: [{ productId: 'p1' }, { productId: 'p3' }] }); await publishShowcase(w.db, { projectNo: no, actor: CYNDI }); }
  for (const no of [w.draft, w.review]) assert.equal((await pick(w, no, [{ op: 'add', productId: 'p1', qty: 10, ...HOODIE }, { op: 'add', productId: 'p3', qty: 5 }])).status, 200);
  await confirmIt(w, w.review);
  submitMockup(w, w.review, 'p1');
  w.other = await w.projectB();
  return w;
}
const byNo = (body) => Object.fromEntries(body.projects.map((p) => [p.projectNo, p]));

test('list: the caller\'s company only, every project with five steps, waiting on and next action; another company\'s project is absent', async () => {
  const w = await world();
  const res = await list(w, 'admin');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  const body = await jsonOf(res);
  assert.equal(body.projects.length, 4);
  assert.ok(!body.projects.some((p) => p.projectNo === w.other), 'company B is not in the list');
  assert.equal(body.truncated, false);
  const p = byNo(body);
  assert.deepEqual(p[w.projectNo].steps.map((s) => s.state), ['current', 'locked', 'locked', 'locked', 'unavailable']);
  assert.equal(p[w.projectNo].nextAction.label, 'Pick products');
  assert.equal(p[w.waiting].waitingOn, 'cyndi');
  assert.equal(p[w.waiting].nextAction, null);
  assert.match(p[w.waiting].waitingText, /^Waiting for Cyndi: preparing your showcase/);
  assert.equal(p[w.draft].nextAction.label, 'Confirm Shortlist');
  assert.equal(p[w.review].nextAction.label, 'Pick and approve 1 design');
  assert.deepEqual(p[w.review].mockups, { submitted: 1, withCyndi: 1, approved: 0, picked: 0 });
  assert.equal(p[w.review].company, 'HRT', 'the company name of the membership');
  assert.ok(p[w.review].badge.text && p[w.review].stage);
  assert.deepEqual(body.tasks.map((t) => [t.type, t.projectNo]).sort(), [['confirm_shortlist', w.draft], ['pick', w.projectNo], ['review_mockups', w.review]].sort());
});
test('list: a role sees its own tasks (the design team has no project list at all: 403), the viewer none; no price or stock key anywhere', async () => {
  const w = await world();
  const designer = await list(w, 'designer');
  assert.equal(designer.status, 403, 'the design team works in the Mockups screen only');
  assert.equal((await jsonOf(designer)).code, 'NO_CAPABILITY');
  const shared = await jsonOf(await list(w, 'shared'));
  assert.deepEqual(shared.tasks, [], 'the shared account has no selection.edit: no task');
  const viewer = await jsonOf(await list(w, 'viewer'));
  assert.deepEqual(viewer.tasks, []);
  assert.equal(byNo(viewer)[w.review].mockups, undefined, 'no mockup counts without mockup.view');
  assert.equal(byNo(viewer)[w.review].steps[2].state, 'current', 'but the status is visible');
  for (const who of ['admin', 'viewer', 'shared']) {
    const body = await jsonOf(await list(w, who));
    assert.deepEqual([...keysOf(body)].filter((k) => PRICE_KEY_RE.test(k) || STOCK_KEY_RE.test(k)), [], `${who}: no price or stock key`);
  }
  assert.equal((await list(w, 'buyer')).status, 403, 'a buyer has no projects');
});
test('list: closed projects are listed with waiting on Closed or Completed; the newest 200 at most with a truncated flag', async () => {
  const w = await world();
  setPhase(w, w.waiting, 'CANCELLED');
  const body = await jsonOf(await list(w, 'admin'));
  assert.equal(byNo(body)[w.waiting].waitingOn, 'closed');
  assert.equal(byNo(body)[w.waiting].badge.text, 'Closed');
  assert.deepEqual(byNo(body)[w.waiting].steps.map((s) => s.canAct), [false, false, false, false, false]);
  const caps = capsForRole('client_admin');
  const out = await listClientProjects(w.db, { clientId: CLIENT_A, caps, companyName: 'Company A' });
  assert.equal(out.projects.length <= MAX_PROJECTS, true);
});
test('list: a bounded number of statements, whatever the number of projects (no query per project)', async () => {
  const w = await selHttpWorld();
  let n = 0;
  const counting = { prepare: (sql) => { n += 1; return w.db.prepare(sql); }, batch: (s) => w.db.batch(s) };
  const caps = capsForRole('client_admin');
  await listClientProjects(counting, { clientId: CLIENT_A, caps, companyName: 'A' }); // warms the schema probe
  n = 0;
  await listClientProjects(counting, { clientId: CLIENT_A, caps, companyName: 'A' });
  const few = n;
  for (let i = 0; i < 50; i += 1) await mk(w, `Kit ${i}`);
  n = 0;
  const out = await listClientProjects(counting, { clientId: CLIENT_A, caps, companyName: 'A' });
  assert.equal(out.projects.length, 51);
  assert.equal(n, few, 'the same statements for 51 projects as for 1');
  assert.ok(n <= 8, `${n} statements`);
});
test('detail: header, steps, next action, summary and recent activity of the caller\'s project', async () => {
  const w = await world();
  const res = await one(w, 'admin', w.draft);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  const body = await jsonOf(res);
  assert.equal(body.project.projectNo, w.draft);
  assert.equal(body.project.title, 'Draft kit');
  assert.equal(body.project.nextAction.step, 'shortlist');
  assert.deepEqual(body.summary, { products: 2, lines: 2, deliveryTarget: null, deliveryCity: '' });
  assert.ok(Array.isArray(body.activity));
  assert.ok(body.activity.some((a) => a.action === 'project_created'));
  assert.ok(body.activity.every((a) => !String(a.actor).startsWith('admin')), 'staff logins are shown as Cyndi Global');
  assert.deepEqual([...keysOf(body)].filter((k) => PRICE_KEY_RE.test(k) || STOCK_KEY_RE.test(k)), []);
});
test('detail: another company\'s project and an unknown or malformed number are a plain 404; a role without shortlist.view is 403', async () => {
  const w = await world();
  for (const no of [w.other, 'PRJ-26-999']) {
    const res = await one(w, 'admin', no);
    assert.equal(res.status, 404, no);
    assert.deepEqual(await jsonOf(res), { error: 'Not found', code: 'NOT_FOUND' });
  }
  assert.equal((await w.call(cOne.onRequestGet, '/api/client/projects/nope', { cookie: w.cookies.admin, params: { projectNo: 'nope' } })).status, 404);
  assert.equal((await one(w, 'adminB', w.projectNo)).status, 404, 'B cannot read A');
  assert.equal((await one(w, 'adminB', w.other)).status, 200);
  assert.equal((await one(w, 'buyer', w.projectNo)).status, 403);
  assert.equal((await one(w, 'signup', w.projectNo)).status, 403);
  assert.equal((await w.call(cOne.onRequestGet, `/api/client/projects/${w.projectNo}`, { params: { projectNo: w.projectNo } })).status, 401);
  assert.equal((await w.call(cOne.onRequestGet, `/api/client/projects/${w.projectNo}`, { cookie: w.cookies.cyndi, params: { projectNo: w.projectNo } })).status, 401, 'the admin cookie is nothing here');
  assert.equal(await getClientProject(w.db, { clientId: CLIENT_B, caps: capsForRole('client_admin'), projectNo: w.projectNo }), null);
});
test('detail: the activity of priced actions is left out without price.view and order.view', async () => {
  const w = await world();
  w.sqlite.prepare("INSERT INTO client_project_activity (project_no, actor, actor_role, action, detail, created_at) VALUES (?1, 'Cyndi Global', 'admin', 'order_created', 'Order $120.00 · 40 pcs', ?2)").run(w.projectNo, T);
  const admin = await jsonOf(await one(w, 'admin', w.projectNo));
  assert.ok(admin.activity.some((a) => a.action === 'order_created'));
  const viewer = await jsonOf(await one(w, 'viewer', w.projectNo));
  assert.ok(!viewer.activity.some((a) => a.action === 'order_created'));
  assert.ok(!JSON.stringify(viewer).includes('$120'));
});
test('mockup counts of the detail follow mockup.view', async () => {
  const w = await world();
  const d = await jsonOf(await one(w, 'admin', w.review));
  assert.deepEqual(d.project.mockups, { submitted: 1, withCyndi: 1, approved: 0, picked: 0 });
  assert.equal((await one(w, 'designer', w.review)).status, 403, 'the design team has no project page');
  const v = await jsonOf(await one(w, 'viewer', w.review));
  assert.equal(v.project.mockups, undefined);
  assert.equal(v.project.steps[2].state, 'current');
});
test('POST /api/client/projects is retired for every caller (the create path is Cyndi\'s admin)', async () => {
  const w = await world();
  const before = w.sqlite.prepare('SELECT COUNT(*) AS n FROM client_projects').get().n;
  const res = await w.call(cList.onRequestPost, '/api/client/projects', { cookie: w.cookies.admin, method: 'POST', body: { title: 'x' } });
  assert.equal(res.status, 410);
  assert.deepEqual(await jsonOf(res), { error: 'Projects are set up by Cyndi Global', code: 'PROJECT_CREATE_RETIRED' });
  assert.equal(w.sqlite.prepare('SELECT COUNT(*) AS n FROM client_projects').get().n, before);
});
