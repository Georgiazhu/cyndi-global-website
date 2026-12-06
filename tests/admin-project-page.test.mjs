// The staff project page (project.html): header, six-step stepper, default step, Brief edit (only changed keys), Showcase and Shortlist panels,
// lifecycle buttons with their confirm dialogs, closed and client-less projects, placeholders for Mockups and Purchase order, values staying text.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-project-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { allNodes, boot, buttonsWithText, click, fire, flush, src } from './helpers/tabs-dom-stub.mjs';

const NO = 'PRJ-26-002';
const KEYS = ['brief', 'showcase', 'shortlist', 'mockups', 'order', 'invoice'];
const NAMES = { brief: 'Brief', showcase: 'Showcase', shortlist: 'Shortlist', mockups: 'Mockups', order: 'Purchase order', invoice: 'Invoice' };
const mkSteps = (states) => KEYS.map((key, i) => ({ key, label: NAMES[key], state: states[i] || (key === 'invoice' ? 'unavailable' : 'locked') }));
const BADGE = { cyndi: { text: 'Action needed', tone: 'action' }, client: { text: 'Pending client', tone: 'wait' }, closed: { text: 'Closed', tone: 'closed' }, done: { text: 'Completed', tone: 'done' } };
const ACTIONS = { canComplete: false, canCancel: true, canReopen: false, canDelete: true, readOnly: false, reasons: { complete: 'Place a purchase order first.', reopen: 'Only a completed or cancelled project can be reopened.' } };
function detail(over = {}) {
  return {
    project: { projectNo: NO, title: 'Autumn kit', brief: 'Jackets for the new hires', categories: [{ id: 'c1', name: 'Outerwear' }], qtyEstimate: 120, neededBy: '2027-01-15', budgetNote: 'about 5k',
      deliveryCity: 'Austin', phase: 'SHOWCASE', status: 'active', createdBy: 'Cyndi Global', createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', ...(over.project || {}) },
    client: { id: 7, name: 'Acme' }, steps: mkSteps(['done', 'current', 'locked']), stage: 'Showcase', waitingOn: 'cyndi', badge: BADGE.cyndi,
    needs: [{ key: 'showcase_missing', step: 'showcase', count: 1, text: 'Showcase list to prepare' }], nextText: 'Showcase list to prepare', closed: false, defaultStep: 'showcase',
    categoryOptions: [{ id: 'c1', name: 'Outerwear' }, { id: 'c2', name: 'Caps' }], catalog: [{ sku: 'p1', name: 'Jacket', image: '' }],
    activity: [{ id: 1, actor: 'Cyndi Global', role: 'admin', action: 'project_updated', detail: 'Project details updated', at: '2026-12-01T10:00:00.000Z' }],
    counts: { orders: 0, liveOrders: 0, activeOrders: 0, pendingRequests: 0 }, actions: { ...ACTIONS },
    ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== 'project')),
  };
}
function page({ search = `?project=${NO}`, payload = detail(), getStatus = 200, post, patch, tabs } = {}) {
  const modals = [], panels = [];
  const state = { payload, getStatus };
  const routes = (url, method, body) => {
    if (url.startsWith(`/api/admin/projects/${NO}`) && method === 'GET') return state.getStatus === 200 ? { status: 200, json: state.payload } : { status: state.getStatus, json: { error: 'x' } };
    if (method === 'POST' && post) return post(url, body);
    if (method === 'PATCH' && patch) return patch(url, body);
    return undefined;
  };
  const b = boot({ page: 'admin', files: [], routes, globals: {
    AdminAuth: { requireLogin() { b.relogin = (b.relogin || 0) + 1; }, user: () => ({ username: 'ops' }) },
    CyndiAdminShell: { projectUrl: (no, step) => `/admin/project.html?project=${no}${step ? `&step=${step}` : ''}` },
    CyndiTabs: tabs || {
      openModal: (o) => { modals.push(o); return { close() {} }; },
      adminPanels: { showcase: (h, p, o) => panels.push(['showcase', p, o]), shortlist: (h, p, o) => panels.push(['shortlist', p, o]) },
    },
  } });
  b.sandbox.location = { search, hash: '', pathname: '/admin/project.html', href: '', replace() {} };
  for (const f of ['admin/admin-steps.js', 'admin/admin-brief-panel.js', 'admin/admin-project.js']) vm.runInContext(src(f), b.sandbox, { filename: f });
  b.modals = modals; b.panels = panels; b.state = state;
  b.root = b.doc.createElement('div'); b.doc.body.appendChild(b.root);
  b.start = async () => { b.page = b.sandbox.CyndiAdminProject.start(b.root); b.page.begin(); await flush(); return b; };
  return b;
}
const textOf = (n) => n.textContent.replace(/\s+/g, ' ').trim();
const byAction = (b, a) => allNodes(b.root).find((n) => n.tag === 'button' && n.getAttribute('data-action') === a);
const statusCalls = (b) => b.calls.filter((c) => c.url.endsWith('/status') && c.method === 'POST');

test('parseQuery, stepHref and the confirm copy of each lifecycle action', () => {
  const b = page();
  const P = b.sandbox.CyndiAdminProject;
  assert.deepEqual({ ...P.parseQuery(`?project=${NO}&step=showcase&panel=requests`) }, { project: NO, step: 'showcase', panel: 'requests' });
  assert.deepEqual({ ...P.parseQuery(`?project=${NO}&step=mockups&mockup=12&order=ORD-26-002-01`) }, { project: NO, step: 'mockups', panel: '', mockup: '12', order: 'ORD-26-002-01' });
  assert.equal(P.parseQuery('?project=bad&step=nope').project, ''); assert.equal(P.parseQuery('?project=bad&step=nope').step, '');
  assert.equal(P.parseQuery(`?project=${NO}&step=invoice`).step, 'invoice');
  assert.equal(P.stepHref(NO, 'brief'), `/admin/project.html?project=${NO}&step=brief`);
  assert.equal(P.workbenchHref(NO, 'order'), `/admin/project-workbench.html#project=${NO}&tab=orders`);
  for (const a of ['complete', 'reopen', 'cancel', 'delete']) { const c = P.confirmCopy(a, detail()); assert.ok(c.title.includes(NO) && c.text.length > 30 && c.confirm, a); }
  assert.match(P.confirmCopy('cancel', detail()).text, /reason/);
  assert.match(P.confirmCopy('reopen', detail({ project: { phase: 'COMPLETED' } })).text, /purchase order step/);
});

test('header: title, project number, client link, delivery target, Waiting on pill, need chips, breadcrumb, six-step stepper with the Invoice step greyed', async () => {
  const b = await page().start();
  assert.equal(b.root.querySelector('h1').textContent, 'Autumn kit');
  const meta = textOf(b.root.querySelector('.as-meta'));
  assert.ok(meta.includes(NO) && meta.includes('Acme') && meta.includes('Delivery target: 2027-01-15') && meta.includes('Austin'), meta);
  assert.equal(b.root.querySelector('.as-meta a').getAttribute('href'), '/admin/users.html?company=7');
  assert.equal(b.root.querySelector('.as-phead .as-pill').textContent, 'Action needed');
  assert.deepEqual(b.root.querySelectorAll('.as-nchip').map((n) => [n.textContent, n.getAttribute('href')]), [['Showcase list to prepare', `/admin/project.html?project=${NO}&step=showcase`]]);
  const crumbs = b.root.querySelectorAll('.as-crumbs a').map((a) => [a.textContent, a.getAttribute('href')]);
  assert.deepEqual(crumbs, [['Projects', '/admin/projects.html'], [NO, `/admin/project.html?project=${NO}`]]);
  assert.equal(textOf(b.root.querySelector('.as-crumbs [aria-current="page"]')), 'Showcase');
  const items = b.root.querySelectorAll('.as-stepper li');
  assert.deepEqual(items.map((li) => li.querySelector('.as-sname').textContent), ['Brief', 'Showcase', 'Shortlist', 'Mockups', 'Purchase order', 'Invoice']);
  assert.deepEqual(items.map((li) => li.className.split(' ')[1]), ['done', 'current', 'locked', 'locked', 'locked', 'unavailable']);
  assert.equal(items[1].querySelector('a').getAttribute('aria-current'), 'step');
  assert.equal(items[4].querySelector('a').getAttribute('href'), `/admin/project.html?project=${NO}&step=order`);
  assert.equal(items[5].querySelector('a'), null, 'Invoice has no link');
  assert.equal(items[5].querySelector('[aria-disabled="true"]').getAttribute('title'), 'Not available yet');
  assert.equal(textOf(b.root.querySelector('.as-legend')), 'DoneAction neededPending clientNot yet');
  assert.equal(b.root.querySelectorAll('.as-activity li').length, 1);
  assert.ok(b.calls[0].url.endsWith('?catalog=1'), 'the first load asks for the catalogue because the default step is not known yet');
});

test('default step: the page opens on the payload default; a given step wins; ?step=invoice falls back to the default; Showcase gets the catalogue and the closed flag', async () => {
  let b = await page().start();
  assert.deepEqual(b.panels.map((p) => p[0]), ['showcase']);
  assert.equal(b.panels[0][1].no, NO); assert.deepEqual(b.panels[0][1].catalog, [{ sku: 'p1', name: 'Jacket', image: '' }]);
  assert.equal(b.panels[0][2].closed, false);
  b = await page({ search: `?project=${NO}&step=shortlist` }).start();
  assert.deepEqual(b.panels.map((p) => p[0]), ['shortlist']);
  assert.equal(b.calls.filter((c) => c.method === 'GET').length, 1, 'one request');
  assert.ok(!b.calls[0].url.includes('catalog'), 'no catalogue for the Shortlist');
  b = await page({ search: `?project=${NO}&step=invoice`, payload: detail({ defaultStep: 'shortlist' }) }).start();
  assert.deepEqual(b.panels.map((p) => p[0]), ['shortlist']);
  b = await page({ search: `?project=${NO}&step=showcase&panel=requests` }).start();
  assert.equal(b.panels[0][2].focusRequests, true);
  for (const phase of ['ORDER_CONFIRMED', 'COMPLETED', 'CANCELLED']) {
    b = await page({ search: `?project=${NO}&step=showcase`, payload: detail({ project: { phase } }) }).start();
    assert.equal(b.panels[0][2].closed, true, phase);
  }
});

test('Purchase order step: the order workspace gets the project, the deep-linked order and the callbacks; a refresh that keeps the panel redraws only the header; no old workbench link', async () => {
  const renders = [];
  const make = (extra = {}) => {
    const b = page({ search: `?project=${NO}&step=order&order=ORD-26-002-01&mockup=3`, payload: detail({ needs: [{ key: 'orders_to_price', step: 'order', count: 1, text: '1 order to price' }], ...extra }) });
    b.sandbox.CyndiAdminOrders = { render(panel, d, o) { renders.push({ panel, d, o }); panel.appendChild(b.doc.createTextNode('ORDER WORKSPACE')); } };
    return b;
  };
  let b = make(); await b.start();
  assert.equal(renders.length, 1);
  assert.equal(renders[0].o.order, 'ORD-26-002-01');
  assert.equal(typeof renders[0].o.call, 'function');
  assert.ok(textOf(b.root.querySelector('#panel')).includes('ORDER WORKSPACE'));
  assert.equal(b.root.querySelector('a[data-workbench="order"]'), null, 'the placeholder link is gone');
  assert.equal(b.panels.length, 0, 'no showcase or shortlist panel');
  assert.equal(b.calls.filter((c) => c.method !== 'GET').length, 0);
  // choosing another order keeps it in the address state: a later redraw of the page restores it
  renders[0].o.onSelect('ORD-26-002-02');
  b.state.payload = detail({ steps: mkSteps(['done', 'done', 'done', 'done', 'current']), needs: [] });
  const panelBefore = b.root.querySelector('#panel');
  renders[0].o.refreshHeader(); await flush();
  assert.equal(renders.length, 1, 'the panel is not rendered again');
  assert.equal(b.root.querySelector('#panel'), panelBefore, 'the same panel node stays');
  assert.ok(textOf(b.root.querySelector('#panel')).includes('ORDER WORKSPACE'));
  assert.ok(!textOf(b.root).includes('1 order to price'), 'the header chips follow the new payload');
  // a full reload (for example after Mark completed) draws the panel again with the chosen order
  const complete = renders[0].o.onComplete;
  assert.equal(typeof complete, 'function');
  complete();
  assert.equal(b.modals.length, 1, 'Mark completed opens the same confirm dialog as the header button');
});
test('lifecycle buttons: Mark completed greyed with its reason before a purchase order; Cancel and More > Delete available; no Reopen', async () => {
  const b = await page().start();
  const complete = byAction(b, 'complete');
  assert.equal(complete.disabled, true); assert.equal(complete.getAttribute('title'), 'Place a purchase order first.');
  assert.ok(textOf(b.root.querySelector('.as-hint')).includes('Mark completed: Place a purchase order first.'));
  assert.equal(byAction(b, 'cancel').disabled, false);
  assert.equal(byAction(b, 'reopen'), undefined);
  assert.equal(byAction(b, 'delete').disabled, false);
  click(complete);
  assert.equal(b.modals.length, 0, 'a greyed button opens nothing');
});

test('Mark completed: the confirm dialog states the effect, sends expectedPhase, then the page reloads with the new payload', async () => {
  const payload = detail({ project: { phase: 'ORDER_CONFIRMED' }, actions: { ...ACTIONS, canComplete: true, canCancel: false, canDelete: false, reasons: { cancel: 'Cancel the purchase orders first.', delete: 'A project with purchase orders cannot be deleted. Cancel it instead.' } } });
  const b = page({ payload, post: () => ({ status: 200, json: { ok: true, phase: 'COMPLETED', status: 'completed' } }) });
  await b.start();
  click(byAction(b, 'complete'));
  assert.equal(b.modals.length, 1);
  assert.equal(b.modals[0].confirmLabel, 'Mark completed');
  assert.match(textOf(b.modals[0].body), /moves to Completed/);
  b.state.payload = detail({ project: { phase: 'COMPLETED' }, waitingOn: 'completed', badge: BADGE.done, needs: [], actions: { ...ACTIONS, canCancel: false, canReopen: true } });
  const r = await b.modals[0].onConfirm();
  assert.deepEqual({ ...r }, { ok: true });
  await flush();
  assert.deepEqual(statusCalls(b).map((c) => c.body), [{ action: 'complete', expectedPhase: 'ORDER_CONFIRMED' }]);
  assert.equal(b.root.querySelector('.as-phead .as-pill').textContent, 'Completed');
  assert.equal(byAction(b, 'complete'), undefined, 'a completed project has no Mark completed');
  assert.equal(byAction(b, 'cancel'), undefined);
  assert.equal(byAction(b, 'reopen').disabled, false);
});

test('Cancel project needs a reason; the reason goes to the server; a refusal (ORDERS_ACTIVE) is shown in the dialog and nothing reloads', async () => {
  let reply = { status: 409, json: { error: 'Cancel the purchase orders first', code: 'ORDERS_ACTIVE' } };
  const b = page({ post: () => reply });
  await b.start();
  click(byAction(b, 'cancel'));
  const m = b.modals[0];
  assert.equal(m.confirmLabel, 'Cancel project');
  const box = allNodes(m.body).find((n) => n.tag === 'textarea');
  assert.deepEqual({ ...(await m.onConfirm()) }, { ok: false, message: 'Please give a reason.' });
  assert.equal(statusCalls(b).length, 0, 'no request without a reason');
  box.value = '  Client paused the plan ';
  const refused = await m.onConfirm();
  assert.equal(refused.ok, false); assert.equal(refused.message, 'Cancel the purchase orders first');
  assert.deepEqual(statusCalls(b).map((c) => c.body), [{ action: 'cancel', expectedPhase: 'SHOWCASE', reason: 'Client paused the plan' }]);
  assert.equal(b.calls.filter((c) => c.method === 'GET').length, 1, 'a refusal does not reload');
  reply = { status: 200, json: { ok: true } };
  assert.equal((await m.onConfirm()).ok, true);
  await flush();
  assert.equal(b.calls.filter((c) => c.method === 'GET').length >= 2, true, 'success reloads the page data');
});

test('a stale page (409 STALE_VERSION) reloads and says so; a 401 asks for a new sign-in', async () => {
  const b = page({ post: () => ({ status: 409, json: { error: 'The project changed meanwhile, reload', code: 'STALE_VERSION' } }) });
  await b.start();
  click(byAction(b, 'cancel'));
  allNodes(b.modals[0].body).find((n) => n.tag === 'textarea').value = 'x';
  const r = await b.modals[0].onConfirm();
  assert.equal(r.ok, false); assert.match(r.message, /changed meanwhile/);
  await flush();
  assert.equal(b.calls.filter((c) => c.method === 'GET').length, 2);
  const u = page({ post: () => ({ status: 401, json: { error: 'Unauthorized' } }) });
  await u.start();
  click(byAction(u, 'cancel'));
  allNodes(u.modals[0].body).find((n) => n.tag === 'textarea').value = 'x';
  await u.modals[0].onConfirm();
  assert.equal(u.relogin, 1);
});

test('cancelled project: Reopen only; a project with orders: Delete greyed with the reason and no request is sent', async () => {
  const cancelled = detail({ project: { phase: 'CANCELLED', status: 'cancelled' }, waitingOn: 'closed', badge: BADGE.closed, needs: [], actions: { ...ACTIONS, canCancel: false, canReopen: true } });
  const b = page({ payload: cancelled, post: () => ({ status: 200, json: { ok: true } }) });
  await b.start();
  assert.deepEqual(['complete', 'cancel', 'reopen'].map((a) => !!byAction(b, a)), [false, false, true]);
  click(byAction(b, 'reopen'));
  assert.equal(b.modals[0].confirmLabel, 'Reopen project');
  assert.match(textOf(b.modals[0].body), /step it was cancelled from/);
  await b.modals[0].onConfirm();
  assert.deepEqual(statusCalls(b).map((c) => c.body), [{ action: 'reopen', expectedPhase: 'CANCELLED' }]);
  const busy = await page({ payload: detail({ counts: { orders: 2, liveOrders: 1, activeOrders: 1, pendingRequests: 0 }, actions: { ...ACTIONS, canDelete: false, reasons: { ...ACTIONS.reasons, delete: 'A project with purchase orders cannot be deleted. Cancel it instead.' } } }) }).start();
  const del = byAction(busy, 'delete');
  assert.equal(del.disabled, true); assert.match(del.getAttribute('title'), /Cancel it instead/);
  click(del); assert.equal(busy.modals.length, 0);
});

test('Delete project: confirm, then deleteProject; the server message is shown when it refuses', async () => {
  let reply = { status: 409, json: { error: 'This project has a Showcase list, Shortlist or other documents and cannot be deleted. Cancel it instead.', code: 'HAS_DOCUMENTS' } };
  const b = page({ post: () => reply });
  await b.start();
  click(byAction(b, 'delete'));
  assert.equal(b.modals[0].confirmLabel, 'Delete project'); assert.match(textOf(b.modals[0].body), /cannot be undone/);
  const r = await b.modals[0].onConfirm();
  assert.equal(r.ok, false); assert.match(r.message, /Cancel it instead/);
  assert.deepEqual(b.calls.filter((c) => c.method === 'POST').map((c) => c.body), [{ action: 'deleteProject', projectNo: NO }]);
  reply = { status: 200, json: { ok: true } };
  assert.equal((await b.modals[0].onConfirm()).ok, true);
  assert.equal(b.sandbox.location.href, '/admin/projects.html');
});

test('Brief: read view, Edit form sends ONLY the changed keys, the saved page is reloaded; nothing changed sends nothing', async () => {
  const b = page({ search: `?project=${NO}&step=brief`, patch: () => ({ status: 200, json: { ok: true } }) });
  await b.start();
  const dl = textOf(b.root.querySelector('.as-dl'));
  assert.ok(dl.includes('Autumn kit') && dl.includes('Jackets for the new hires') && dl.includes('Outerwear') && dl.includes('120') && dl.includes('2027-01-15') && dl.includes('Austin'), dl);
  click(buttonsWithText(b.root, /Edit brief/)[0]);
  const form = b.root.querySelector('form');
  assert.equal(form.querySelector('#br-title').value, 'Autumn kit');
  assert.equal(form.querySelectorAll('input[type="checkbox"]').length, 2);
  assert.equal(form.querySelectorAll('input[type="checkbox"]').filter((c) => c.checked).length, 1);
  fire(form, 'submit');
  await flush();
  assert.deepEqual(b.calls.filter((c) => c.method === 'PATCH').map((c) => c.body), [], 'nothing changed, no request');
  click(buttonsWithText(b.root, /Edit brief/)[0]);
  const f2 = b.root.querySelector('form');
  f2.querySelector('#br-title').value = 'Winter kit';
  f2.querySelector('#br-neededBy').value = '2027-02-01';
  f2.querySelectorAll('input[type="checkbox"]')[1].checked = true;
  fire(f2, 'submit');
  await flush();
  const patches = b.calls.filter((c) => c.method === 'PATCH');
  assert.equal(patches.length, 1);
  assert.equal(patches[0].url, `/api/admin/projects/${NO}`);
  assert.deepEqual(patches[0].body, { title: 'Winter kit', neededBy: '2027-02-01', categories: ['c1', 'c2'] });
  assert.equal(b.calls.filter((c) => c.method === 'GET').length, 2, 'the page reloads after a save');
});

test('Brief: a 400 puts the server message under the field, keeps the form and the typed values; a quantity can be cleared', async () => {
  const b = page({ search: `?project=${NO}&step=brief`, patch: () => ({ status: 400, json: { error: 'That date does not exist', code: 'INVALID_INPUT', field: 'neededBy' } }) });
  await b.start();
  click(buttonsWithText(b.root, /Edit brief/)[0]);
  const form = b.root.querySelector('form');
  form.querySelector('#br-neededBy').value = '2027-13-40';
  form.querySelector('#br-qtyEstimate').value = '';
  fire(form, 'submit');
  await flush();
  const err = b.root.querySelector('#br-neededBy-err');
  assert.equal(err.hidden, false); assert.equal(err.textContent, 'That date does not exist');
  assert.equal(b.root.querySelector('#br-neededBy').value, '2027-13-40', 'the typed value stays');
  assert.deepEqual(b.calls.filter((c) => c.method === 'PATCH')[0].body, { qtyEstimate: null, neededBy: '2027-13-40' });
});

test('diffPatch: every field type, the empty case, category order does not matter', () => {
  const D = page().sandbox.CyndiAdminBrief.diffPatch;
  const p = detail().project;
  const same = { title: p.title, brief: p.brief, deliveryCity: p.deliveryCity, qtyEstimate: '120', neededBy: '2027-01-15', budgetNote: p.budgetNote, categories: ['c1'] };
  assert.deepEqual({ ...D(p, same) }, {});
  assert.deepEqual({ ...D(p, { ...same, title: ' New ' }) }, { title: 'New' });
  assert.deepEqual({ ...D(p, { ...same, qtyEstimate: '' }) }, { qtyEstimate: null });
  assert.deepEqual({ ...D(p, { ...same, qtyEstimate: '90' }) }, { qtyEstimate: 90 });
  assert.deepEqual({ ...D(p, { ...same, neededBy: '' }) }, { neededBy: null });
  assert.deepEqual({ ...D(p, { ...same, brief: '' }) }, { brief: '' });
  assert.deepEqual({ ...D(p, { ...same, categories: [] }) }, { categories: [] });
  assert.deepEqual({ ...D({ ...p, categories: [{ id: 'c1' }, { id: 'c2' }] }, { ...same, categories: ['c2', 'c1'] }) }, {});
  assert.deepEqual({ ...D({ ...p, qtyEstimate: null, neededBy: null }, { ...same, qtyEstimate: '', neededBy: '' }) }, {});
});

test('a project without a client opens read only: Brief without Edit, Showcase and Shortlist say why, Cancel and Delete stay', async () => {
  const payload = detail({ client: null, waitingOn: 'client', badge: BADGE.client, needs: [], categoryOptions: [], catalog: [], actions: { ...ACTIONS, readOnly: true, canComplete: false } });
  let b = await page({ search: `?project=${NO}&step=brief`, payload }).start();
  assert.equal(buttonsWithText(b.root, /Edit brief/).length, 0);
  assert.match(textOf(b.root.querySelector('.as-panel')), /no client/);
  assert.ok(b.root.querySelector('.as-meta .as-tag'));
  b = await page({ search: `?project=${NO}&step=showcase`, payload }).start();
  assert.equal(b.panels.length, 0);
  assert.match(textOf(b.root.querySelector('#panel')), /no client, so there is no Showcase/);
  assert.equal(byAction(b, 'cancel').disabled, false);
});

test('unknown project is "Project not found" with a link back; a failed load shows Try again and loads again; 401 asks for a sign-in', async () => {
  const nf = await page({ getStatus: 404 }).start();
  assert.match(textOf(nf.root), /Project not found/); assert.equal(nf.root.querySelector('a').getAttribute('href'), '/admin/projects.html');
  const none = await page({ search: '?project=nonsense' }).start();
  assert.match(textOf(none.root), /Project not found/); assert.equal(none.calls.length, 0, 'a malformed number never reaches the server');
  const bad = await page({ getStatus: 500 }).start();
  assert.ok(bad.root.querySelector('.as-note.err'));
  bad.state.getStatus = 200;
  click(buttonsWithText(bad.root, /Try again/)[0]);
  await flush();
  assert.equal(bad.root.querySelector('h1').textContent, 'Autumn kit');
  const auth = await page({ getStatus: 401 }).start();
  assert.equal(auth.relogin, 1);
});

test('server text stays text: a title and names with markup create no element; no innerHTML in the page scripts', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const payload = detail({ project: { title: evil, brief: evil }, client: { id: 7, name: evil }, needs: [{ key: 'showcase_missing', step: 'showcase', count: 1, text: evil }],
    activity: [{ id: 1, actor: evil, role: 'admin', action: 'x', detail: evil, at: '2026-12-01T10:00:00.000Z' }] });
  const b = await page({ payload, search: `?project=${NO}&step=brief` }).start();
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'img').length, 0);
  assert.equal(b.root.querySelector('h1').textContent, evil);
  for (const f of ['admin-project.js', 'admin-brief-panel.js', 'admin-new-project.js']) assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(src(`admin/${f}`).replace(/\/\*[\s\S]*?\*\//g, '')), f);
});

// ---- the real Showcase and Shortlist panels of project-tabs.js on the new page ----
function realPanels({ phase = 'SHOWCASE', showcase = { status: 'draft' }, items = [], requests = [], selection = { sheet: null }, post } = {}) {
  const live = { showcase, items, requests, selection };
  const routes = (url, method, body) => {
    if (url.startsWith(`/api/admin/projects/${NO}`) && method === 'GET' && !/\/(showcase|selection|product-requests)/.test(url)) return { status: 200, json: detail({ project: { phase }, catalog: [{ sku: 'p1', name: 'Jacket', image: '' }, { sku: 'p2', name: 'Cap', image: '' }] }) };
    if (url === `/api/admin/projects/${NO}/showcase`) return { status: 200, json: { showcase: live.showcase, items: live.items, hasLegacyShortlist: false } };
    if (url === `/api/admin/projects/${NO}/product-requests`) return { status: 200, json: { requests: live.requests } };
    if (url === `/api/admin/projects/${NO}/selection`) return { status: 200, json: live.selection };
    if (url === '/api/admin/product-requests') return { status: 200, json: { projects: [], total: 0 } };
    if (method !== 'GET' && post) return post(url, method, body);
    return undefined;
  };
  const b = boot({ page: 'admin', files: [], routes, globals: { AdminAuth: { requireLogin() {}, user: () => ({ username: 'ops' }) }, CyndiAdminShell: { projectUrl: (no, step) => `/admin/project.html?project=${no}&step=${step}` } } });
  b.nodes.detail.parentNode.removeChild(b.nodes.detail); // the new page has no #detail: none of the old page wiring may run
  b.sandbox.location = { search: `?project=${NO}&step=${'SHOWCASE' === phase || true ? 'showcase' : ''}`, hash: '', pathname: '/admin/project.html', href: '', replace() {} };
  b.live = live;
  return b;
}
async function bootReal(b, step = 'showcase', extra = '') {
  b.sandbox.location.search = `?project=${NO}&step=${step}${extra}`;
  for (const f of ['portal/dashboard/tabs-common.js', 'portal/dashboard/item-views.js', 'admin/admin-steps.js', 'admin/project-tabs.js', 'admin/admin-brief-panel.js', 'admin/admin-project.js']) vm.runInContext(src(f), b.sandbox, { filename: f });
  b.root = b.doc.createElement('div'); b.doc.body.appendChild(b.root);
  b.page = b.sandbox.CyndiAdminProject.start(b.root); b.page.begin(); await flush();
  return b;
}

test('project-tabs.js on the new page: exports the panels, wires nothing of the old page (no to-do card, no list observers)', async () => {
  const b = await bootReal(realPanels());
  assert.deepEqual(Object.keys(b.sandbox.CyndiTabs.adminPanels).sort(), ['mockups', 'shortlist', 'showcase']);
  assert.equal(b.doc.body.querySelector('.mk-todo, #mkTodoCard'), null);
  assert.equal(b.calls.filter((c) => /mockup-todos/.test(c.url)).length, 0, 'the old to-do card is not loaded on the project page');
  assert.ok(b.root.querySelector('.tb-adm'), 'the Showcase panel is drawn');
});

test('Showcase on the project page: product requests inline (Add to Showcase, Dismiss), list rows with Remove, Publish with a confirm, the picker uses the catalogue of the payload', async () => {
  const b = realPanels({
    items: [{ sku: 'p1', name: 'Jacket', note: 'navy' }], requests: [{ id: 5, productId: 'p9', productName: 'Beanie', requester: 'Dana', note: 'for interns', createdAt: '2026-12-01T10:00:00.000Z' }],
    post: () => ({ status: 200, json: { ok: true } }),
  });
  await bootReal(b);
  const holder = b.root.querySelector('.tb-adm');
  assert.match(textOf(holder), /Product requests \(1\)/);
  assert.ok(buttonsWithText(holder, /^Add to project Showcase$/).length === 1 && buttonsWithText(holder, /^Dismiss$/).length === 1);
  assert.match(textOf(holder), /Jacket/);
  assert.ok(buttonsWithText(holder, /^Remove$/).length === 1);
  assert.equal(buttonsWithText(holder, /^Publish$/)[0].disabled, false);
  click(buttonsWithText(holder, /Add or change products/)[0]);
  assert.deepEqual(holder.querySelectorAll('.tb-picker input[type="checkbox"]').map((c) => c.checked), [true, false], 'the two catalogue products, the first one chosen');
  click(buttonsWithText(holder, /^Dismiss$/)[0]);
  await flush();
  assert.deepEqual(b.calls.filter((c) => c.method === 'POST').map((c) => [c.url, c.body]), [[`/api/admin/projects/${NO}/product-requests/5`, { action: 'dismiss' }]]);
  click(buttonsWithText(holder, /^Publish$/)[0]);
  const dlg = b.doc.body.querySelector('.tb-dialog');
  assert.ok(dlg, 'Publish asks first');
  assert.equal(b.calls.filter((c) => /publish/.test(c.url)).length, 0);
  click(buttonsWithText(dlg, /^Publish$/)[0]);
  await flush();
  assert.equal(b.calls.filter((c) => c.url.endsWith('/showcase/publish') && c.method === 'POST').length, 1);
});

test('Showcase of a closed project: every control is greyed and the sentence says why; a published list offers Unpublish', async () => {
  const b = realPanels({ phase: 'ORDER_CONFIRMED', showcase: { status: 'published', publishedAt: '2026-12-01T10:00:00.000Z' }, items: [{ sku: 'p1', name: 'Jacket', note: '' }],
    requests: [{ id: 5, productId: 'p9', productName: 'Beanie', requester: 'Dana', note: '', createdAt: '2026-12-01T10:00:00.000Z' }] });
  await bootReal(b);
  const holder = b.root.querySelector('.tb-adm');
  assert.match(textOf(holder), /This project is closed, so its Showcase cannot change/);
  const btns = allNodes(holder).filter((n) => n.tag === 'button');
  assert.ok(btns.length >= 4);
  assert.ok(btns.every((x) => x.disabled), 'every button is greyed');
  assert.ok(buttonsWithText(holder, /^Unpublish$/).length === 1);
  const open = realPanels({ showcase: { status: 'published' }, items: [{ sku: 'p1', name: 'Jacket', note: '' }] });
  await bootReal(open);
  assert.equal(buttonsWithText(open.root.querySelector('.tb-adm'), /^Unpublish$/)[0].disabled, false);
});

test('Showcase deep link panel=requests scrolls the requests block into view', async () => {
  const b = realPanels({ requests: [{ id: 5, productId: 'p9', productName: 'Beanie', requester: 'Dana', note: '', createdAt: '2026-12-01T10:00:00.000Z' }] });
  let scrolled = 0;
  const orig = Object.getPrototypeOf(b.doc.createElement('div')).scrollIntoView;
  Object.getPrototypeOf(b.doc.createElement('div')).scrollIntoView = function () { if (this.hasClass('tb-requests')) scrolled += 1; };
  try { await bootReal(b, 'showcase', '&panel=requests'); } finally { Object.getPrototypeOf(b.doc.createElement('div')).scrollIntoView = orig; }
  assert.equal(scrolled, 1);
});

test('Shortlist on the project page is read only: revision, status, submitted by and at, products with notes; no confirm, edit or reopen control, and no "all projects" box', async () => {
  const sheet = { revision: 3, status: 'confirmed', contentHash: 'abcdef1234', confirmedAt: '2026-12-02T09:30:00.000Z', confirmedByName: 'Dana Client',
    lines: [{ lineNo: 1, productId: 'p1', name: 'Jacket', sku: 'p1', image: '', note: 'navy please' }] };
  const b = realPanels({ selection: { sheet } });
  await bootReal(b, 'shortlist');
  const text = textOf(b.root.querySelector('.tb-adm'));
  assert.ok(text.includes('revision 3') && text.includes('Jacket') && text.includes('navy please') && text.includes('Dana Client') && text.includes('2026-12-02 09:30'), text);
  assert.match(text, /Cyndi cannot confirm, edit or reopen it/);
  assert.equal(allNodes(b.root.querySelector('.tb-adm')).filter((n) => n.tag === 'button' || (n.tag === 'input' && n.getAttribute('type') === 'checkbox')).length, 0, 'no controls at all');
  assert.equal(b.calls.filter((c) => c.method !== 'GET').length, 0);
  assert.ok(b.calls.some((c) => c.url === `/api/admin/projects/${NO}/selection`));
  assert.ok(!b.calls.some((c) => /shortlists\?/.test(c.url)));
});
