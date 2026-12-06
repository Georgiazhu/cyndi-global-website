// The Projects list page (admin-projects.js): tabs with counts, filters (client, step, search, needs chip), List and Board views,
// the remembered view, old links (#project=..., #mockup-todo), empty and error states, and values staying text.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-projects-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { allNodes, boot, click, fire, flush, src } from './helpers/tabs-dom-stub.mjs';

const STEP_KEYS = ['brief', 'showcase', 'shortlist', 'mockups', 'order', 'invoice'];
const mkSteps = (states) => STEP_KEYS.map((key, i) => ({ key, label: key, state: states[i] || 'locked' }));
const BADGE = { cyndi: { text: 'Action needed', tone: 'action' }, client: { text: 'Pending client', tone: 'wait' }, completed: { text: 'Completed', tone: 'done' }, closed: { text: 'Closed', tone: 'closed' } };
const P = (no, title, over = {}) => ({
  projectNo: no, title, clientId: 7, clientName: 'Acme', noClient: false, phase: 'SHOWCASE', stage: 'Showcase', waitingOn: 'client', badge: BADGE.client,
  steps: mkSteps(['done', 'waiting']), needs: [], nextText: 'Waiting for the client: pick products', closed: false, progress: 1, neededBy: '2026-12-30', deliveryCity: '',
  createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', ...over,
});
const ROWS = [
  P('PRJ-26-001', 'Autumn kit', { waitingOn: 'cyndi', badge: BADGE.cyndi, steps: mkSteps(['done', 'current']), needs: [{ key: 'showcase_missing', step: 'showcase', count: 1, text: 'Showcase list to prepare' }], updatedAt: '2026-12-05T10:00:00.000Z' }),
  P('PRJ-26-002', 'Mockup kit', { waitingOn: 'cyndi', badge: BADGE.cyndi, stage: 'Mockups', steps: mkSteps(['done', 'done', 'done', 'current']), needs: [{ key: 'mockups_todo', step: 'mockups', count: 2, text: '2 mockups to prepare' }], updatedAt: '2026-12-04T10:00:00.000Z' }),
  P('PRJ-26-003', 'Waiting kit', { updatedAt: '2026-12-03T10:00:00.000Z' }),
  P('PRJ-26-004', 'Other client kit', { clientId: 8, clientName: 'Beta', updatedAt: '2026-12-02T10:00:00.000Z' }),
  P('PRJ-26-005', 'Done kit', { waitingOn: 'completed', badge: BADGE.completed, stage: 'Completed', steps: mkSteps(['done', 'done', 'done', 'done', 'done']), updatedAt: '2026-11-20T10:00:00.000Z' }),
  P('PRJ-26-006', 'Gone kit', { waitingOn: 'closed', badge: BADGE.closed, closed: true, updatedAt: '2026-11-10T10:00:00.000Z' }),
  P('PRJ-26-007', 'Legacy kit', { clientId: null, clientName: '', noClient: true, updatedAt: '2026-11-05T10:00:00.000Z' }),
];
const CLIENTS = [{ id: 7, name: 'Acme' }, { id: 8, name: 'Beta' }];
function page({ search = '', hash = '', rows = ROWS, status = 200, store = {}, user = 'ops' } = {}) {
  let calls = 0, respond = status;
  const routes = (url) => {
    if (!url.startsWith('/api/admin/project-list')) return undefined;
    calls += 1;
    return respond === 200 ? { status: 200, json: { projects: rows, clients: CLIENTS, counts: {}, truncated: false } } : { status: respond, json: {} };
  };
  const mem = { ...store };
  const opened = [];
  const b = boot({ page: 'admin', files: [], routes, globals: {
    AdminAuth: { user: () => (user ? { username: user } : null) },
    CyndiAdminShell: { projectUrl: (no, step) => `/p/${no}/${step}` },
    CyndiAdminNewProject: { open: (o) => { opened.push(o); return { close() {} }; } },
    localStorage: { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } },
  } });
  b.sandbox.location = { search, hash, pathname: '/admin/projects.html', replace: (u) => b.replaced.push(u) };
  b.sandbox.history = { replaceState: (a, t, u) => { b.urls.push(u); } };
  b.urls = []; b.opened = opened; b.mem = mem; b.setStatus = (s) => { respond = s; }; b.calls2 = () => calls;
  for (const f of ['admin/admin-steps.js', 'admin/admin-projects.js']) vm.runInContext(src(f), b.sandbox, { filename: f });
  b.root = b.doc.createElement('div'); b.doc.body.appendChild(b.root);
  b.start = async () => { b.page = b.sandbox.CyndiAdminProjects.start(b.root); const r = b.page.begin(); await flush(); return r; };
  return b;
}
const rowsOf = (b) => b.root.querySelectorAll('tr.as-tr').map((r) => r.getAttribute('data-project'));
const tab = (b, k) => b.root.querySelector(`button[data-tab="${k}"]`);
const tabCount = (b, k) => tab(b, k).querySelector('.as-count').textContent;

test('list: All open shows Action needed and Pending client projects, newest update first, with the six-dot stepper and the Waiting on pill', async () => {
  const b = page();
  await b.start();
  assert.deepEqual(rowsOf(b), ['PRJ-26-001', 'PRJ-26-002', 'PRJ-26-003', 'PRJ-26-004', 'PRJ-26-007']);
  const first = b.root.querySelector('tr.as-tr');
  assert.equal(first.querySelectorAll('.as-mdot').length, 6);
  assert.deepEqual(first.querySelectorAll('.as-mdot').map((d) => d.className.split(' ')[1]), ['done', 'current', 'locked', 'locked', 'locked', 'locked']);
  assert.equal(first.querySelector('.as-pill').textContent, 'Action needed');
  assert.ok(first.querySelector('.as-pill').hasClass('action'));
  assert.equal(first.querySelector('a.as-ptitle').getAttribute('href'), '/p/PRJ-26-001/showcase', 'opens the step that needs Cyndi, through the shell link builder');
  const th = b.root.querySelectorAll('th').map((h) => h.textContent);
  assert.deepEqual(th, ['Project', 'Client', 'Step', 'Waiting on', 'Delivery target', 'Updated']);
  assert.equal(b.root.querySelector('tr.as-tr[data-project="PRJ-26-007"]').textContent.includes('No client'), true);
});

test('tabs: counts add up to All; each tab shows its own projects', async () => {
  const b = page();
  await b.start();
  assert.deepEqual(['all', 'cyndi', 'client', 'completed', 'closed'].map((k) => tabCount(b, k)), ['5', '2', '3', '1', '1']);
  assert.equal(Number(tabCount(b, 'cyndi')) + Number(tabCount(b, 'client')), Number(tabCount(b, 'all')));
  click(tab(b, 'cyndi')); assert.deepEqual(rowsOf(b), ['PRJ-26-001', 'PRJ-26-002']);
  click(tab(b, 'completed')); assert.deepEqual(rowsOf(b), ['PRJ-26-005']);
  click(tab(b, 'closed')); assert.deepEqual(rowsOf(b), ['PRJ-26-006']);
  assert.ok(tab(b, 'closed').hasClass('on'));
});

test('filters: client (including No client), step, search over number, title and client; counts follow the filters', async () => {
  const b = page();
  await b.start();
  const [clientSel, stepSel] = b.root.querySelectorAll('select');
  clientSel.value = '8'; fire(clientSel, 'change');
  assert.deepEqual(rowsOf(b), ['PRJ-26-004']);
  assert.equal(tabCount(b, 'client'), '1');
  clientSel.value = 'none'; fire(clientSel, 'change');
  assert.deepEqual(rowsOf(b), ['PRJ-26-007']);
  clientSel.value = ''; fire(clientSel, 'change');
  stepSel.value = 'mockups'; fire(stepSel, 'change');
  assert.deepEqual(rowsOf(b), ['PRJ-26-002']);
  stepSel.value = ''; fire(stepSel, 'change');
  const search = b.root.querySelector('input[type="search"]');
  search.value = 'beta'; fire(search, 'input'); assert.deepEqual(rowsOf(b), ['PRJ-26-004']);
  search.value = 'prj-26-003'; fire(search, 'input'); assert.deepEqual(rowsOf(b), ['PRJ-26-003']);
  search.value = 'AUTUMN'; fire(search, 'input'); assert.deepEqual(rowsOf(b), ['PRJ-26-001']);
  assert.ok(b.urls.at(-1).includes('q=AUTUMN'));
});

test('URL: waiting, client, step and needs from the Dashboard links; the needs filter is a removable chip', async () => {
  const b = page({ search: '?needs=mockups_todo,mockups_returned&waiting=cyndi' });
  await b.start();
  assert.deepEqual(rowsOf(b), ['PRJ-26-002']);
  const chips = b.root.querySelectorAll('.as-chip');
  assert.deepEqual(chips.map((c) => c.getAttribute('data-need')), ['mockups_todo', 'mockups_returned']);
  click(chips[0].querySelector('button')); click(b.root.querySelector('.as-chip button'));
  assert.deepEqual(rowsOf(b), ['PRJ-26-001', 'PRJ-26-002']);
  const w = page({ search: '?waiting=client&client=7' }); await w.start();
  assert.deepEqual(rowsOf(w), ['PRJ-26-003']);
  const bad = page({ search: '?waiting=bogus&client=x&step=zzz&needs=nope&view=zzz' }); await bad.start();
  assert.equal(JSON.stringify(bad.page.state), JSON.stringify({ tab: 'all', client: '', step: '', needs: [], q: '', view: '' }));
});

test('board: three columns (Action needed, Pending client, Completed and closed) with counts; the choice is remembered per admin user', async () => {
  const b = page();
  await b.start();
  click(b.root.querySelector('button[data-view="board"]'));
  const cols = b.root.querySelectorAll('section.as-col');
  assert.deepEqual(cols.map((c) => c.getAttribute('data-col')), ['c-action', 'c-wait', 'c-done']);
  assert.deepEqual(cols.map((c) => c.querySelectorAll('a.as-bcard').length), [2, 3, 2], 'the board ignores the tabs: every state has its column');
  assert.deepEqual(cols.map((c) => c.querySelector('.as-count').textContent), ['2', '3', '2']);
  assert.equal(b.root.querySelector('.as-tabs').hidden, true);
  assert.equal(b.mem['cyndi-admin-projects-view:ops'], 'board');
  const again = page({ store: b.mem }); await again.start();
  assert.equal(again.root.querySelectorAll('section.as-col').length, 3, 'opens on the board next time');
  const other = page({ store: b.mem, user: 'someone' }); await other.start();
  assert.equal(other.root.querySelectorAll('section.as-col').length, 0, 'another admin user has the list');
  const url = page({ search: '?view=list', store: b.mem }); await url.start();
  assert.equal(url.root.querySelectorAll('tr.as-tr').length > 0, true, '?view= wins over the memory');
  click(cols[0].querySelector('a.as-bcard')); // a link, no script
  assert.equal(cols[0].querySelector('a.as-bcard').getAttribute('href'), '/p/PRJ-26-001/showcase');
});

test('old links: #project=...&tab=... goes to the project step, #mockup-todo to the needs filter, #create to the New project drawer', async () => {
  const cases = [['#project=PRJ-26-002&tab=mockups', '/p/PRJ-26-002/mockups'], ['#project=PRJ-26-002&tab=orders', '/p/PRJ-26-002/order'], ['#project=PRJ-26-002', '/p/PRJ-26-002/null']];
  for (const [hash, to] of cases) {
    const b = page({ hash }); await b.start();
    assert.deepEqual(b.replaced, [to], hash);
    assert.equal(b.calls2(), 0, 'no list is loaded for a redirect');
  }
  const c = page({ hash: '#create' }); await c.start();
  assert.deepEqual(c.replaced, [], '#create does not leave the list');
  assert.equal(c.opened.length, 1, 'the New project drawer opens');
  c.opened[0].onCreated('PRJ-26-050');
  assert.deepEqual(c.replaced, [], 'creating sends the browser to the new project (the shell stub has no location here)');
  const t = page({ hash: '#mockup-todo' }); await t.start();
  assert.deepEqual(t.replaced, []);
  assert.deepEqual([...t.page.state.needs], ['mockups_todo', 'mockups_returned']);
  assert.deepEqual(rowsOf(t), ['PRJ-26-002']);
  assert.equal(page().sandbox.CyndiAdminProjects.oldHashTarget('#project=bad'), null);
});

test('empty and error states: "No projects match" with Clear filters; a failed load shows a retry; a failed refresh keeps the last good rows', async () => {
  const b = page();
  await b.start();
  const search = b.root.querySelector('input[type="search"]');
  search.value = 'zzzz'; fire(search, 'input');
  assert.ok(b.root.textContent.includes('No projects match'));
  click(b.root.querySelector('.as-empty button'));
  assert.equal(rowsOf(b).length, 5);
  b.setStatus(500);
  await b.page.load(); await flush();
  assert.equal(b.root.querySelector('.as-note.err').hidden, false);
  assert.equal(rowsOf(b).length, 5, 'the last good rows stay');
  assert.ok(b.root.querySelector('.as-note.err button'));
  const f = page({ status: 500 }); await f.start();
  assert.equal(f.root.querySelector('.as-note.err').hidden, false);
  assert.ok(f.root.querySelector('.as-note.err').textContent.includes('Could not load the projects'));
});

test('server text stays text: a title with markup creates no element', async () => {
  const evil = [P('PRJ-26-009', '<img src=x onerror=alert(1)>', { clientName: '<b>x</b>', nextText: '<script>1</script>' })];
  const b = page({ rows: evil });
  await b.start();
  assert.equal(allNodes(b.root).filter((n) => ['img', 'script', 'b'].includes(n.tag)).length, 0);
  assert.ok(b.root.textContent.includes('<img src=x onerror=alert(1)>'));
  click(b.root.querySelector('button[data-view="board"]'));
  assert.equal(allNodes(b.root).filter((n) => ['img', 'script', 'b'].includes(n.tag)).length, 0);
});
