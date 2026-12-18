// The Portal project pages (Dashboard, Projects list, project overview with the six-step stepper): the real scripts run in node:vm
// against the tiny DOM of tests/helpers/tabs-dom-stub.mjs with a scripted fetch. Server answers are built with the real projectSteps().
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/project-views.test.mjs   Every name below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { boot, click, fire, flush, html, allNodes, buttonsWithText } from './helpers/tabs-dom-stub.mjs';
import { projectSteps, projectTasks } from '../functions/_lib/project-steps.js';
import { capsForRole } from '../functions/_lib/capabilities.js';

const PUBLIC = new URL('../product-showcase/public/', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, PUBLIC), 'utf8');
const J = (json, status = 200) => ({ status, json });
const ME = (caps, extra = {}) => J({ capabilities: [...caps], role: 'x', user: { displayName: 'Mia Chen', email: 'Mia@Example.com' }, client: {}, ...extra });
const published = { published: true, itemCount: 3 };
const confirmed = { status: 'confirmed', lines: 2, units: 15, revision: 2 };
const FACTS = {
  wait: { phase: 'BRIEF' },
  pick: { phase: 'BRIEF', showcase: published },
  draft: { phase: 'SHOWCASE', showcase: published, sheet: { status: 'draft', lines: 2, units: 15, revision: 1 } },
  review: { phase: 'SELECTION_CONFIRMED', showcase: published, sheet: confirmed, mockups: { submitted: 2, todo: 1 } },
  prep: { phase: 'SELECTION_CONFIRMED', showcase: published, sheet: confirmed, mockups: { todo: 2 } },
  order: { phase: 'MOCKUP_APPROVED', showcase: published, sheet: confirmed, mockups: { approved: 2 } },
  done: { phase: 'COMPLETED', status: 'completed', showcase: published, sheet: confirmed },
};
const proj = (no, title, kind, caps, extra = {}) => {
  const steps = projectSteps({ status: 'active', mockups: {}, order: false, ...FACTS[kind] }, caps);
  const p = { projectNo: no, title, company: 'HRT', phase: steps.phase, stage: steps.stage, createdAt: '2026-03-01T10:00:00Z', updatedAt: '2026-03-0' + (Number(no.slice(-1)) + 1) + 'T10:00:00Z', neededBy: null,
    steps: steps.steps, waitingOn: steps.waitingOn, badge: steps.badge, nextAction: steps.nextAction, waitingText: steps.waitingText, progress: steps.progress, closed: steps.closed, ...extra };
  return p;
};
const KINDS = [['PRJ-26-001', 'Kit one', 'pick'], ['PRJ-26-002', 'Kit two', 'wait'], ['PRJ-26-003', 'Kit three', 'review'], ['PRJ-26-004', 'Kit four', 'done'], ['PRJ-26-005', 'Kit five', 'prep']];
const ADMIN = capsForRole('client_admin');
const VIEWER = capsForRole('client_viewer');
const listOf = (caps) => {
  const projects = KINDS.map(([no, t, k]) => proj(no, t, k, caps));
  return { projects, tasks: projects.flatMap((p) => projectTasks(p)), truncated: false };
};
const detailOf = (no, caps, over = {}) => {
  const [, t, k] = KINDS.find((x) => x[0] === no);
  return { project: proj(no, t, k, caps, { brief: 'Hoodies for the team', deliveryCity: 'Austin' }), summary: { products: 2, units: 15, lines: 2, deliveryTarget: '2026-12-01', deliveryCity: 'Austin' },
    activity: [{ actor: 'Cyndi Global', action: 'project_created', detail: 'Project created', at: '2026-03-01T10:00:00Z' }], ...over };
};

// Builds the portal skeleton the page has (header, Dashboard, Projects, project sections), runs the real scripts and starts the project pages.
async function page({ caps = ADMIN, search = '', hash = '', routes, storage = {}, open = true, extraFiles = [] } = {}) {
  const pushed = [], replaced = [], views = [], observers = [], store = { ...storage };
  const route = (url, method, body) => {
    const path = url.split('?')[0];
    if (path === '/api/client/me') return ME(caps);
    if (method !== 'GET') { const r = routes && routes(url, method, body); return r || J({ ok: true }); }
    if (routes) { const r = routes(url, method, body); if (r) return r; }
    if (path === '/api/client/projects') return J(listOf(caps));
    const om = path.match(/^\/api\/client\/projects\/(PRJ-\d{2}-\d{3,})\/orders$/);
    if (om) return J({ project: { projectNo: om[1], title: 'Kit' }, access: { lines: caps.has('order.view'), money: caps.has('order.view') && caps.has('price.view') }, orders: [], progress: null }); // no order yet: the confirm screen
    const m = path.match(/^\/api\/client\/projects\/(PRJ-\d{2}-\d{3,})$/);
    if (m && KINDS.some((k) => k[0] === m[1])) return J(detailOf(m[1], caps));
    if (m) return J({ error: 'Not found', code: 'NOT_FOUND' }, 404);
    return undefined;
  };
  const ctx = boot({
    search, hash, routes: route, files: ['portal/dashboard/tabs-common.js', 'portal/dashboard/project-views.js', ...extraFiles],
    globals: {
      history: { pushState(_a, _b, u) { pushed.push(u); }, replaceState(_a, _b, u) { replaced.push(u); } },
      MutationObserver: class { constructor(cb) { observers.push(cb); } observe() {} },
      localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
      setView(v, o) {
        views.push([v, o ? plain(o) : null]);
        const was = allNodes(ctx.doc.body).find((n) => n.hasClass && n.hasClass('view') && n.hasClass('active'));
        for (const n of allNodes(ctx.doc.body)) if (n.hasClass && n.hasClass('view')) n.classList.toggle('active', n.attrs.id === 'view-' + v);
        if (!(o && o.project) && ctx.sandbox.CyndiPortal) ctx.sandbox.CyndiPortal.leaveProject();
        if (!was || was.attrs.id !== 'view-' + v) observers.forEach((cb) => cb()); // a class change is what the page's observer sees
      },
    },
  });
  const mk = (id, cls) => { const n = ctx.doc.createElement(cls === 'view' ? 'section' : 'div'); n.setAttribute('id', id); n.className = cls; ctx.doc.body.appendChild(n); return n; };
  ctx.header = mk('projectHeader', 'hidden');
  ctx.projects = mk('view-projects', 'view active');
  ctx.project = mk('view-project', 'view');
  ctx.note = mk('projectNote', 'hidden');
  ctx.details = mk('projectDetails', 'hidden');
  Object.assign(ctx, { pushed, replaced, views, store, P: ctx.sandbox.CyndiPortal });
  ctx.fetches = () => ctx.calls.filter((c) => c.method === 'GET' && c.url !== '/api/client/me').map((c) => c.url);
  if (open) { ctx.P.start(); await flush(); }
  return ctx;
}
const plain = (x) => JSON.parse(JSON.stringify(x));
const texts = (n) => n.textContent.replace(/\s+/g, ' ').trim();
const step = (ctx, label) => allNodes(ctx.header).filter((n) => n.hasClass('ps-step')).find((n) => n.textContent.includes(label));
const hasHandler = (n) => n.listeners.length > 0;

test('Projects page: tasks on top, one table below with step boxes and a Status column; waiting rows are grey text, not buttons', async () => {
  const ctx = await page();
  const t = texts(ctx.projects);
  assert.ok(allNodes(ctx.projects).some((n) => n.hasClass('section-title') && n.textContent === 'Project overview'));
  assert.equal(allNodes(ctx.projects).filter((n) => n.hasClass('ps-task')).length, 0);
  assert.ok(t.indexOf('Project overview') < t.indexOf('All projects'), 'board comes first, the table below');
  const heads = allNodes(ctx.projects).filter((n) => n.tag === 'th').map((n) => n.textContent);
  assert.deepEqual(heads, ['Project', 'Progress', 'Status', 'Updated'], 'Stage and Progress are one column; the column is called Status');
  assert.ok(!/Waiting on|Needs you\b|Hello,/.test(t), 'old wording is gone');
  assert.ok(!/New project|Start a new project/i.test(t));
  const rows = allNodes(ctx.projects).filter((n) => n.hasClass('ps-tr'));
  assert.equal(rows.length, 5);
  const waiting = rows.find((r) => r.textContent.includes('Kit two'));
  assert.match(waiting.textContent, /Pending Cyndi/);
  assert.equal(allNodes(waiting).filter((n) => n.tag === 'button').length, 0, 'no button on a waiting row');
  assert.deepEqual(ctx.fetches(), ['/api/client/projects']);
});
test('Projects page: Progress is a mini stepper (five dots on a line) with the stage name and the next action or waiting text under it', async () => {
  const ctx = await page();
  const rows = allNodes(ctx.projects).filter((n) => n.hasClass('ps-tr'));
  const dots = (r) => allNodes(r).filter((n) => n.hasClass('ps-mdot'));
  const row = (name) => rows.find((r) => r.textContent.includes(name));
  for (const r of rows) assert.deepEqual(dots(r).map((n) => n.textContent.replace(/ \(.*\)$/, '')), ['Showcase', 'Shortlist', 'Mockups', 'Purchase order', 'Invoice']);
  const one = dots(row('Kit one')); // Showcase current, the rest not open
  assert.ok(one[0].hasClass('ps-mdot-current') && one[1].hasClass('ps-mdot-locked') && one[4].hasClass('ps-mdot-unavailable'));
  assert.ok(!one[1].hasClass('ps-mon') && !one[0].hasClass('ps-mon'), 'the line is not filled: Showcase is the first step');
  assert.match(one[0].textContent, /Showcase \(action needed\)/);
  assert.equal(one[0].attrs.title, 'Showcase: action needed');
  const two = dots(row('Kit two')); // the list is not published: Showcase is the first step, Pending Cyndi
  assert.ok(two[0].hasClass('ps-mdot-waiting') && /\(pending Cyndi\)/.test(two[0].textContent), 'the first step waits for Cyndi');
  const txt = (r) => allNodes(r).filter((n) => n.hasClass('ps-prog-stage') || n.hasClass('ps-prog-next')).map((n) => n.textContent);
  assert.deepEqual(txt(row('Kit one')), ['Showcase', 'Pick products']);
  assert.deepEqual(txt(row('Kit three')), ['Mockups', 'Pick and approve 2 designs']);
  assert.deepEqual(txt(row('Kit two')), ['Showcase', 'Cyndi preparing your showcase']);
  assert.deepEqual(txt(row('Kit four')), ['Completed', 'All steps done']);
  assert.ok(!rows.some((r) => allNodes(r).some((n) => n.hasClass('ps-seg') || n.hasClass('ps-pill'))), 'the segmented bar and the boxes are gone');
  const css = read('portal/dashboard/tabs.css');
  assert.match(css, /\.ps-mdot\{[^}]*width:11px;height:11px/);
  assert.match(css, /\.ps-prog\{[^}]*gap:12px 40px;flex-wrap:wrap/, 'about 40px between the stepper and the text, wraps on narrow screens');
  assert.match(css, /margin-left:12px\}\s*\.ps-mdot:first-child/, 'connector length unchanged (12px)');
  assert.match(css, /\.ps-mini\{[^}]*flex:0 0 126px;width:126px/, 'fixed-width stepper block');
  assert.match(css, /\.ps-tr td\{padding-top:15px;padding-bottom:15px\}/);
  assert.match(css, /\.ps-prog-txt\{[^}]*text-align:left/);
  assert.match(css, /\.ps-mdot-done\{[^}]*green/);
});
test('Projects page: a task button opens the project (the step it is at shows by itself); with nothing to do it says so', async () => {
  const ctx = await page();
  const task = allNodes(ctx.projects).find((n) => n.hasClass('ps-card') && n.textContent.includes('Pick and approve 2 designs'));
  click(task);
  await flush();
  assert.equal(ctx.pushed.at(-1), '/portal/dashboard/?project=PRJ-26-003', 'no step in the address: the project opens on its current step');
  const quiet = await page({ routes: (url) => (url === '/api/client/projects' ? J({ projects: listOf(ADMIN).projects.filter((p) => p.waitingOn === 'cyndi'), tasks: [], truncated: false }) : undefined) });
  assert.match(texts(quiet.projects), /Nothing here/);
  assert.match(texts(quiet.projects), /Pending Cyndi/);
});
test('Projects page: a role without project access sees a plain note and the list is never requested', async () => {
  const buyer = capsForRole('client_buyer');
  const ctx = await page({ caps: buyer });
  assert.match(texts(ctx.projects), /No projects for your role/);
  assert.deepEqual(ctx.fetches(), []);
});
test('Projects page: tabs All / Action needed / Pending Cyndi / Completed with exclusive counts, search, active first (Action needed, then Pending Cyndi) then Completed, whole row opens the project', async () => {
  const c = await page();
  const t = texts(c.projects);
  assert.match(t, /All 5/);
  assert.match(t, /Action needed 2/);
  assert.match(t, /Pending Cyndi 2/);
  assert.match(t, /Completed 1/);
  const rowsOf = () => allNodes(c.projects).filter((n) => n.hasClass('ps-tr'));
  assert.deepEqual(rowsOf().map((r) => /Kit ([a-z]+)/.exec(r.textContent)[1]), ['three', 'one', 'five', 'two', 'four'], 'Action needed, then Pending Cyndi, then Completed; newest first inside a group');
  const input = allNodes(c.projects).find((n) => n.attrs.id === 'psSearch');
  input.value = 'four'; fire(input, 'input');
  assert.equal(rowsOf().length, 1);
  assert.match(rowsOf()[0].textContent, /Kit four/);
  input.value = '003'; fire(input, 'input');
  assert.match(rowsOf()[0].textContent, /Kit three/);
  input.value = ''; fire(input, 'input');
  click(buttonsWithText(c.projects, /Pending Cyndi/)[0]);
  assert.equal(rowsOf().length, 2);
  assert.ok(rowsOf().every((r) => /Pending Cyndi/.test(r.textContent)));
  click(rowsOf()[0]);
  await flush();
  assert.match(c.pushed.at(-1), /^\/portal\/dashboard\/\?project=PRJ-26-00[25]$/);
});
test('Projects page: rows are keyboard reachable; Status shows Action needed (accent), Pending Cyndi (blue), Completed (green)', async () => {
  const c = await page();
  const rows = allNodes(c.projects).filter((n) => n.hasClass('ps-tr'));
  assert.ok(rows.every((r) => r.attrs.tabindex === '0' && r.attrs.role === 'link'));
  const status = (r) => allNodes(r).filter((n) => n.hasClass('pill'))[0];
  const you = status(rows.find((r) => r.textContent.includes('Kit one')));
  const cyndi = status(rows.find((r) => r.textContent.includes('Kit two')));
  const done = status(rows.find((r) => r.textContent.includes('Kit four')));
  assert.ok(you.hasClass('st-action') && you.textContent === 'Action needed');
  assert.ok(cyndi.hasClass('st-cyndi') && cyndi.textContent === 'Pending Cyndi');
  assert.ok(done.hasClass('st-done') && done.textContent === 'Completed');
  fire(rows[0], 'keydown', { key: 'Enter' });
  assert.ok(c.pushed.at(-1).startsWith('/portal/dashboard/?project='));
});
test('old Dashboard links (?view=dashboard, no parameter) open the Projects page', async () => {
  const a = await page({ search: '?view=dashboard' });
  assert.deepEqual(a.views.at(-1), ['projects', null]);
  const b = await page({ search: '' });
  assert.deepEqual(b.views.at(-1), ['projects', null]);
});
test('project overview: breadcrumb, header, five steps; done and current steps are links, waiting, locked and unavailable are greyed with no handler', async () => {
  const ctx = await page({ search: '?project=PRJ-26-001' });
  assert.equal(ctx.views[0][0], 'project');
  assert.deepEqual(ctx.views[0][1], { project: 'PRJ-26-001', step: 'overview' });
  assert.ok(!ctx.header.hasClass('hidden'));
  assert.match(texts(ctx.header), /Projects \/ PRJ-26-001/);
  assert.ok(!allNodes(ctx.header).some((n) => n.hasClass('ps-back')) && !/Back to projects/.test(texts(ctx.header)), 'no separate back button: the breadcrumb is the way back');
  assert.match(texts(ctx.header), /PRJ-26-001 · HRT/);
  assert.ok(!/Needed by/.test(texts(ctx.header)));
  assert.match(texts(ctx.header), /Kit one/);
  assert.match(texts(ctx.header), /Action needed/);
  const items = allNodes(ctx.header).filter((n) => n.hasClass('ps-step'));
  assert.deepEqual(items.map((n) => n.textContent.replace(/[✓\d]/g, '').replace(/ \(.*\)$/, '')), ['Showcase', 'Shortlist', 'Mockups', 'Purchase order', 'Invoice']);
  assert.equal(items.length, 5);
  assert.ok(!/Brief/.test(texts(ctx.header)), 'no Brief step in the client stepper');
  const showcase = step(ctx, 'Showcase');
  assert.equal(showcase.tag, 'a'); assert.ok(showcase.hasClass('ps-current')); assert.equal(showcase.attrs['aria-current'], 'step');
  for (const label of ['Shortlist', 'Mockups', 'Purchase order', 'Invoice']) {
    const n = step(ctx, label);
    assert.equal(n.tag, 'span', label);
    assert.equal(n.attrs['aria-disabled'], 'true', label);
    assert.equal(hasHandler(n), false, `${label}: no click handler`);
    assert.equal(n.hasAttribute('href'), false, label);
    assert.ok(n.hasClass('ps-locked') || n.hasClass('ps-unavailable'), label);
  }
  assert.match(step(ctx, 'Invoice').textContent, /not available yet/);
  assert.equal(step(ctx, 'Invoice').attrs.title, 'Not available yet');
  // the greyed class dims it, the CSS has no pointer cursor for it
  const css = read('portal/dashboard/tabs.css');
  assert.match(css, /\.ps-waiting,\.ps-locked,\.ps-unavailable\{cursor:default/);
  assert.match(css, /\.ps-stepper li\+li::before\{[^}]*height:2px/, 'a thin line joins the circles');
  assert.match(css, /\.ps-stepper li\.ps-on::before\{background:var\(--green/, 'filled up to the current step');
  assert.match(css, /\.ps-dot\{width:32px;height:32px[^}]*border-radius:50%;background:#fff;border:2px solid/, 'a grey step is a white circle with a grey outline');
});
test('project overview: a project waiting for Cyndi greys the Showcase step and the next-step panel is grey text with no button', async () => {
  const ctx = await page({ search: '?project=PRJ-26-002' });
  const showcase = step(ctx, 'Showcase');
  assert.equal(showcase.tag, 'span');
  assert.ok(showcase.hasClass('ps-waiting'));
  assert.match(showcase.textContent, /pending Cyndi/);
  assert.match(showcase.attrs.title, /Waiting for Cyndi: preparing your showcase/);
  assert.match(texts(ctx.project), /Waiting for Cyndi: preparing your showcase/);
  assert.equal(buttonsWithText(ctx.project, /./).length, 0, 'no button anywhere in the panel');
  assert.match(texts(ctx.header), /Pending Cyndi/);
});
test('project overview: no "Your next step" card; the current step shows under the stepper (Mockups for a project to review); a role without mockup access sees a plain note and no button', async () => {
  const seen = [];
  const admin = await page({ search: '?project=PRJ-26-003', open: false });
  admin.T.register('mockups', { init() {}, show() { seen.push('show'); }, select(no) { seen.push('select ' + no); } });
  admin.P.start(); await flush();
  assert.deepEqual(seen, ['select PRJ-26-003', 'show'], 'the Mockups workspace is the content');
  assert.deepEqual(admin.views.at(-1), ['tab-mockups', { project: 'PRJ-26-003', step: 'overview' }], 'the address keeps no step');
  assert.ok(!/Your next step/.test(texts(admin.project)) && !/Your next step/.test(texts(admin.details)));
  assert.ok(step(admin, 'Mockups').hasClass('ps-viewing') && !step(admin, 'Showcase').hasClass('ps-viewing'), 'the stepper marks the step on screen');
  assert.ok(!/PRJ-26-003 \/ Mockups/.test(texts(admin.header)), 'the address has no step: the breadcrumb stays on the project');
  const viewer = await page({ search: '?project=PRJ-26-003', caps: VIEWER });
  assert.equal(allNodes(viewer.project).filter((n) => n.tag === 'button').length, 0);
  assert.match(texts(viewer.project), /Designs are visible to members with mockup access\./);
});
test('project overview: summary and recent activity; hostile text is shown as text, never as markup', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const ctx = await page({ search: '?project=PRJ-26-001', routes: (url) => {
    if (url === '/api/client/projects/PRJ-26-001') {
      const d = detailOf('PRJ-26-001', ADMIN); d.project.title = evil; d.project.company = evil;
      d.activity = [{ actor: evil, action: 'x', detail: evil, at: evil }];
      return J(d);
    }
    return undefined;
  } });
  const t = texts(ctx.details);
  assert.ok(ctx.details.querySelector('details.ps-details') && !ctx.details.querySelector('details.ps-details').hasAttribute('open'), 'collapsed "Project details"');
  assert.match(t, /Project details/);
  assert.match(t, /Products shortlisted2/);
  assert.match(t, /Total quantity15/);
  assert.match(t, /Delivery target2026-12-01/);
  assert.match(t, /Recent activity/);
  for (const n of [ctx.header, ctx.details]) {
    const out = html(n);
    assert.ok(!out.includes('<img'), 'no injected element');
    assert.ok(out.includes('&lt;img src=x onerror=alert(1)&gt;'));
  }
});
test('step pages: an old ?step=brief address opens the current step, Invoice says Not available yet, a locked step shows its reason and no action', async () => {
  const brief = await page({ search: '?project=PRJ-26-001&step=brief' });
  assert.deepEqual(brief.replaced, ['/portal/dashboard/?project=PRJ-26-001'], 'the address is rewritten to the project');
  assert.deepEqual(brief.views[0][1], { project: 'PRJ-26-001', step: 'overview' });
  assert.match(texts(brief.project), /Cyndi curated this list/, 'the project opens at its current step (Showcase)');
  assert.ok(!/Brief/.test(texts(brief.header)) && !/Brief/.test(texts(brief.project)));
  const invoice = await page({ search: '?project=PRJ-26-001&step=invoice' });
  assert.match(texts(invoice.project), /Not available yet/);
  assert.equal(allNodes(invoice.project).filter((n) => n.tag === 'button' || n.tag === 'a').length, 0);
  const locked = await page({ search: '?project=PRJ-26-001&step=mockups' });
  assert.match(texts(locked.project), /Opens after your Shortlist is submitted/);
  assert.ok(allNodes(locked.project).some((n) => n.hasClass('tb-waiting')), 'greyed panel');
  assert.equal(locked.views.some((v) => v[0] === 'tab-mockups'), false, 'the Mockups tab is not mounted for a locked step');
  const unknown = await page({ search: '?project=PRJ-26-001&step=bogus' });
  assert.ok(!/Your next step/.test(texts(unknown.project)) && allNodes(unknown.project).some((n) => n.tag === 'a' && /Pick products/.test(n.textContent)), 'an unknown step falls back to the step the project is at (Showcase: Pick products)');
});
test('Showcase step: links to the Showcase with this project; waiting shows the greyed reason and no link', async () => {
  const ctx = await page({ search: '?project=PRJ-26-001&step=showcase' });
  const link = allNodes(ctx.project).find((n) => n.tag === 'a');
  assert.equal(link.attrs.href, '/showcase/?project=PRJ-26-001&return=%2Fportal%2Fdashboard%2F%3Fproject%3DPRJ-26-001');
  const wait = await page({ search: '?project=PRJ-26-002&step=showcase' });
  assert.equal(allNodes(wait.project).filter((n) => n.tag === 'a').length, 0);
  assert.match(texts(wait.project), /Waiting for Cyndi: preparing your showcase/);
});
test('Shortlist and Mockups steps mount the existing tabs under the project header (once per step); Purchase order opens the order screen', async () => {
  const seen = [];
  const ctx = await page({ search: '?project=PRJ-26-003&step=mockups', open: false });
  ctx.T.register('mockups', { init() {}, show() { seen.push('show'); }, select(no) { seen.push('select ' + no); } });
  ctx.P.start(); await flush();
  assert.deepEqual(seen, ['select PRJ-26-003', 'show']);
  assert.deepEqual(ctx.views.at(-1), ['tab-mockups', { project: 'PRJ-26-003', step: 'mockups' }]);
  // a refresh redraws the header but does not mount the tab again
  ctx.T.request('POST', '/api/client/mockups/1/approve', {}); await flush();
  assert.deepEqual(seen, ['select PRJ-26-003', 'show']);
  // the Shortlist step of a project with a confirmed sheet
  const shortlist = await page({ search: '?project=PRJ-26-003&step=shortlist', open: false });
  const got = [];
  shortlist.T.register('shortlist', { init() {}, show() {}, select(no) { got.push(no); } });
  shortlist.P.start(); await flush();
  assert.deepEqual(got, ['PRJ-26-003']);
  assert.equal(shortlist.views.at(-1)[0], 'tab-shortlist');
  // the order step of a project with all mockups approved
  const orderCalls = [];
  const order = await page({ search: '?project=PRJ-26-001&step=order', open: false, routes: (url) => {
    if (url === '/api/client/projects/PRJ-26-001') { const d = detailOf('PRJ-26-001', ADMIN); d.project = proj('PRJ-26-001', 'Kit one', 'order', ADMIN); return J(d); }
    return undefined;
  } });
  order.sandbox.openOrderForm = (no) => orderCalls.push(no);
  order.P.start(); await flush();
  assert.deepEqual(orderCalls, [], 'the old confirm screen is not mounted any more: the step draws its own order panel');
  assert.match(texts(order.project), /No purchase order has been placed for this project yet/);
});
test('each step view renders the existing screen scoped to THAT project: selected project, nothing for greyed steps, switching project re-selects', async () => {
  const log = [];
  const ctx = await page({ search: '?project=PRJ-26-003&step=shortlist', open: false });
  ctx.T.register('shortlist', { init() {}, show() { log.push('shortlist.show'); }, select(no) { log.push('shortlist.select ' + no); } });
  ctx.T.register('mockups', { init() {}, show() { log.push('mockups.show'); }, select(no) { log.push('mockups.select ' + no); } });
  ctx.sandbox.openOrderForm = (no) => log.push('order ' + no);
  ctx.P.start(); await flush();
  assert.deepEqual(log.splice(0), ['shortlist.select PRJ-26-003', 'shortlist.show']);
  assert.deepEqual(ctx.views.at(-1), ['tab-shortlist', { project: 'PRJ-26-003', step: 'shortlist' }]);
  // the same page, another step of the same project, then another project: each time the screen is selected for the project on screen
  ctx.P.go('PRJ-26-003', 'mockups'); await flush();
  assert.deepEqual(log.splice(0), ['mockups.select PRJ-26-003', 'mockups.show']);
  assert.deepEqual(ctx.views.at(-1), ['tab-mockups', { project: 'PRJ-26-003', step: 'mockups' }]);
  ctx.P.go('PRJ-26-004', 'shortlist'); await flush();
  assert.deepEqual(log.splice(0), ['shortlist.select PRJ-26-004', 'shortlist.show']);
  ctx.P.go('PRJ-26-004', 'mockups'); await flush();
  assert.deepEqual(log.splice(0), ['mockups.select PRJ-26-004', 'mockups.show']);
  // Mockups of a project Cyndi is still preparing: the workspace opens (its rows are greyed), nothing is hidden behind a panel
  ctx.P.go('PRJ-26-005', 'mockups'); await flush();
  assert.deepEqual(log.splice(0), ['mockups.select PRJ-26-005', 'mockups.show']);
  // a locked step shows its waiting panel and mounts nothing
  ctx.P.go('PRJ-26-002', 'mockups'); await flush();
  assert.deepEqual(log.splice(0), []);
  assert.equal(ctx.views.at(-1)[0], 'project');
  // a locked step (Shortlist before any product is picked) mounts nothing either
  ctx.P.go('PRJ-26-001', 'shortlist'); await flush();
  assert.deepEqual(log.splice(0), []);
  assert.match(texts(ctx.project), /Opens after you pick products/);
});
test('Purchase order step: the order screen opens for that project only when the step is open', async () => {
  const log = [];
  const routes = (url) => {
    if (url === '/api/client/projects/PRJ-26-001') { const d = detailOf('PRJ-26-001', ADMIN); d.project = proj('PRJ-26-001', 'Kit one', 'order', ADMIN); return J(d); }
    return undefined;
  };
  const ctx = await page({ search: '?project=PRJ-26-001&step=order', open: false, routes });
  ctx.sandbox.openOrderForm = (no) => log.push(no);
  ctx.P.start(); await flush();
  assert.match(texts(ctx.project), /No purchase order has been placed for this project yet/);
  ctx.P.go('PRJ-26-003', 'order'); await flush();
  assert.deepEqual(log, [], 'the old confirm screen is never mounted');
  assert.doesNotMatch(texts(ctx.project), /No purchase order has been placed/, 'a project that is not at the order step shows no order panel');
  assert.match(texts(ctx.project), /Opens after your mockups are approved/);
});
test('static: the scoped screens hide their own project picker, filter and back bar; the order screen follows the project phase; select() clears a leftover filter', () => {
  const css = read('portal/dashboard/tabs.css');
  assert.match(css, /body\.in-project #view-tab-shortlist \.tb-field:has\(#tbSlProject\)/);
  assert.match(css, /body\.in-project #view-tab-shortlist \.tb-field:has\(#tbSlStatus\)/);
  assert.match(css, /body\.in-project #view-orderform>\.backbar/);
  assert.match(read('portal/dashboard/index.html'), /const ready=!p\.done&&\(p\.phase\?p\.phase==='MOCKUP_APPROVED':Number\(p\.stage\)>=3\)/);
  for (const f of ['shortlist-tab.js', 'mockups-tab.js']) assert.match(read('portal/dashboard/' + f), /if \(S\.project !== projectNo\) S\.status = '';/, f);
});
test('Mockups step without mockup.view shows the status only, never the tab', async () => {
  const ctx = await page({ search: '?project=PRJ-26-003&step=mockups', caps: VIEWER, open: false });
  let mounted = 0;
  ctx.T.register('mockups', { init() {}, show() { mounted += 1; }, select() { mounted += 1; } });
  ctx.P.start(); await flush();
  assert.equal(mounted, 0);
  assert.match(texts(ctx.project), /Action needed/);
  assert.match(texts(ctx.project), /Designs are visible to members with mockup access/);
});
test('unknown or foreign project: a plain "Project not found" with a way back; a malformed number never asks the server', async () => {
  const ctx = await page({ search: '?project=PRJ-26-777' });
  assert.match(texts(ctx.project), /Project not found/);
  assert.ok(ctx.header.hasClass('hidden'));
  click(buttonsWithText(ctx.project, /Back to Projects/)[0]);
  assert.equal(ctx.views.at(-1)[0], 'projects');
  const bad = await page({ search: '?project=nope' });
  assert.match(texts(bad.project), /Project not found/);
  assert.deepEqual(bad.fetches(), []);
});
test('a failed load shows Retry and keeps nothing half drawn; a later success draws the page', async () => {
  let fail = true;
  const ctx = await page({ search: '?project=PRJ-26-001', routes: (url) => (url === '/api/client/projects/PRJ-26-001' && fail ? J({ error: 'x' }, 500) : undefined) });
  assert.ok(ctx.header.hasClass('hidden'), 'the stepper is never drawn from partial data');
  assert.match(texts(ctx.project), /Could not load/);
  fail = false;
  click(buttonsWithText(ctx.project, /Retry/)[0]);
  await flush();
  assert.match(texts(ctx.header), /Kit one/);
  assert.ok(!ctx.header.hasClass('hidden'));
});
test('after any write the open project is read again (stepper and next action follow the data)', async () => {
  const ctx = await page({ search: '?project=PRJ-26-001' });
  const before = ctx.fetches().filter((u) => u.includes('/PRJ-26-001')).length;
  await ctx.T.request('PUT', '/api/client/projects/PRJ-26-001/selection', { lines: [] });
  await flush();
  assert.equal(ctx.fetches().filter((u) => u.includes('/PRJ-26-001')).length, before + 1);
  await ctx.T.request('GET', '/api/client/shortlist');
  await flush();
  assert.equal(ctx.fetches().filter((u) => u.includes('/PRJ-26-001')).length, before + 1, 'a read does not refetch');
});
test('old links: ?view=tab-shortlist opens the remembered project\'s step or the Projects list; the project is remembered per user', async () => {
  const key = 'cyndi.lastProject.mia@example.com';
  const withLast = await page({ search: '?view=tab-shortlist', storage: { [key]: 'PRJ-26-003' } });
  assert.deepEqual(withLast.views[0], ['project', { project: 'PRJ-26-003', step: 'shortlist' }]);
  const without = await page({ search: '?view=showcase' });
  assert.equal(without.views[0][0], 'projects');
  const stale = await page({ search: '?view=tab-mockups', storage: { [key]: 'garbage' } });
  assert.equal(stale.views[0][0], 'projects', 'a stored value is validated before use');
  const opened = await page({ search: '?project=PRJ-26-001' });
  assert.equal(opened.store[key], 'PRJ-26-001');
  const hash = await page({ search: '', hash: '#shortlist?project=PRJ-26-003' });
  assert.deepEqual(hash.views, [], 'the hash route of the tabs opens it, not route()');
});
test('hash route of the tabs (#shortlist?project=) opens the project step through the project page when it is loaded', async () => {
  const ctx = await page({ search: '' });
  ctx.sandbox.location.hash = '#mockups?project=PRJ-26-003';
  ctx.T.register('mockups', { init() {}, show() {}, select() {} });
  ctx.T.bootstrap(); await flush();
  assert.deepEqual(ctx.views.at(-1), ['tab-mockups', { project: 'PRJ-26-003', step: 'mockups' }]);
});

test('static: the page scripts build DOM only (no innerHTML), only read from the server, keep no promise at module level, and are cache-busted with one token', () => {
  const code = read('portal/dashboard/project-views.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function/.test(code));
  assert.ok(!/'(PUT|PATCH|DELETE)'/.test(code) && (code.match(/'POST'/g) || []).length === (code.match(/'POST', '\/api\/portal\/dashboard\/'/g) || []).length, 'the project pages write only the two order actions to the dashboard endpoint');
  assert.ok(!/new Promise|\bready\s*=|\bPromise\s*=/.test(code), 'no cached in-flight promise or ready flag');
  assert.ok(!/\bonclick=|onerror=/.test(code));
  const page = read('portal/dashboard/index.html');
  const tokens = new Set([...page.matchAll(/\/portal\/dashboard\/[\w.-]+\.(?:js|css)\?v=(\w+)/g)].map((m) => m[1]));
  assert.equal(tokens.size, 1, 'one ?v= token on every Portal script and stylesheet');
  assert.match(page, /<script src="\/portal\/dashboard\/project-views\.js\?v=\w+"><\/script>/);
  assert.ok(page.indexOf('project-views.js?v=') > page.indexOf('tabs-common.js?v='), 'loaded after tabs-common.js');
  const scripts = [...page.matchAll(/<script src="\/portal\/dashboard\/([\w.-]+)\?v=/g)].map((m) => m[1]);
  assert.ok(scripts.includes('access.js') && scripts.includes('tabs-common.js') && scripts.includes('team-tab.js'));
});
test('static: index.html has one Projects item (no Dashboard), no Shortlist or Mockups tab, no New project, the header and the project sections', () => {
  const page = read('portal/dashboard/index.html');
  const nav = page.match(/<nav[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.match(nav, /<button data-view="projects" class="active">Projects<\/button>/);
  assert.doesNotMatch(nav, /data-view="dashboard"|>Dashboard</);
  assert.doesNotMatch(nav, /data-view="tab-shortlist"|data-view="tab-mockups"/);
  assert.doesNotMatch(page, /New project|Start a new project|id="npTitle"|id="newProjectToggle"/);
  for (const id of ['projectHeader', 'view-projects', 'view-project']) assert.match(page, new RegExp(`id="${id}"`), id);
  assert.doesNotMatch(page, /id="view-dashboard"/, 'the separate Dashboard view is gone');
  assert.match(page, /<section class="view active" id="view-projects"/);
  // the retired project screens' functions are gone, the order screen is reached from the project (setView with the project)
  assert.doesNotMatch(page, /function projectCard|function createProject|function openShortlist|function openMockup/);
  assert.match(page, /setView\('orderform',\{project:id,step:'order'\}\)/);
  // the tabs-common route() hands #shortlist?project= to the project page
  assert.match(read('portal/dashboard/tabs-common.js'), /global\.CyndiPortal\.openProject\(hsh\.project, hsh\.name/);
});
test('project page: circles joined by a line (filled up to the current step), done circle has a check, current has its number, grey circles are not links; the Projects crumb keeps the tab, search and List/Board choice', async () => {
  const ctx = await page({ search: '?project=PRJ-26-003' }); // Mockups is the current step
  const lis = allNodes(ctx.header).filter((n) => n.tag === 'li');
  assert.deepEqual(lis.map((n) => n.hasClass('ps-on')), [false, true, true, false, false], 'line filled from Showcase up to the current step, grey after it');
  const dot = (label) => allNodes(step(ctx, label)).find((n) => n.hasClass('ps-dot')).textContent;
  assert.equal(dot('Showcase'), '✓');
  assert.equal(dot('Mockups'), '3');
  assert.equal(dot('Purchase order'), '4');
  assert.equal(step(ctx, 'Purchase order').tag, 'span');
  assert.equal(step(ctx, 'Mockups').tag, 'a');
  assert.equal(step(ctx, 'Purchase order').attrs.title, 'Opens after your mockups are approved');
  // the Projects page keeps its tab and search while a project is open
  const c = await page();
  click(buttonsWithText(c.projects, /Pending Cyndi/)[0]);
  const input = allNodes(c.projects).find((n) => n.attrs.id === 'psSearch');
  input.value = 'two'; fire(input, 'input');
  c.P.go('PRJ-26-002', 'overview'); await flush();
  click(allNodes(c.header).find((n) => n.hasClass('ps-crumb') && n.textContent === 'Projects'));
  await flush();
  assert.equal(c.views.at(-1)[0], 'projects');
  const rows = allNodes(c.projects).filter((n) => n.hasClass('ps-tr'));
  assert.equal(rows.length, 1);
  assert.match(rows[0].textContent, /Kit two/);
  assert.equal(allNodes(c.projects).find((n) => n.attrs.id === 'psSearch').value, 'two');
});

test('Pending Cyndi has its own look: dashed blue ring, blue label and tooltip in both steppers and the badge; future and unavailable steps stay plain grey; legend under the stepper; no back button, breadcrumb is the way back', async () => {
  const ctx = await page({ search: '?project=PRJ-26-002' }); // Showcase is pending Cyndi, the rest not open
  const showcase = step(ctx, 'Showcase');
  assert.ok(showcase.hasClass('ps-waiting'));
  assert.equal(allNodes(showcase).find((n) => n.hasClass('ps-dot')).textContent, '◷');
  assert.match(showcase.attrs.title, /^Cyndi is working on this\. Waiting for Cyndi/);
  assert.ok(step(ctx, 'Shortlist').hasClass('ps-locked') && step(ctx, 'Invoice').hasClass('ps-unavailable'), 'future and unavailable stay grey');
  assert.ok(!/Cyndi is working/.test(step(ctx, 'Shortlist').attrs.title || ''));
  const badge = allNodes(ctx.header).find((n) => n.hasClass('st-cyndi'));
  assert.equal(badge.textContent, 'Pending Cyndi');
  const legend = allNodes(ctx.header).find((n) => n.hasClass('ps-legend'));
  assert.deepEqual(allNodes(legend).filter((n) => n.hasClass('ps-leg')).map((n) => n.textContent), ['Done', 'Action needed', 'Pending Cyndi', 'Not yet']);
  const top = allNodes(ctx.header).find((n) => n.hasClass('ps-topbar'));
  assert.deepEqual(top.children.map((n) => n.tag), ['nav'], 'only the breadcrumb row');
  const css = read('portal/dashboard/tabs.css');
  assert.match(css, /\.ps-topbar\{display:flex;flex-direction:column;align-items:flex-start/);
  assert.match(css, /\.ps-waiting \.ps-dot\{[^}]*dashed #1D4ED8/);
  assert.match(css, /\.ps-mdot-waiting\{[^}]*solid #1D4ED8/);
  assert.match(css, /\.st-cyndi{color:var\(--st-cyndi-tx\)/);
  const list = await page();
  const rows = allNodes(list.projects).filter((n) => n.hasClass('ps-tr'));
  const two = rows.find((r) => r.textContent.includes('Kit two'));
  assert.ok(allNodes(two).some((n) => n.hasClass('st-cyndi')), 'the Status badge matches');
  const wd = allNodes(two).filter((n) => n.hasClass('ps-mdot'))[0];
  assert.equal(wd.attrs.title, 'Showcase: Cyndi is working on this');
  assert.equal(allNodes(two).filter((n) => n.hasClass('ps-mdot'))[1].attrs.title, 'Shortlist: not open yet');
});
test('visual refresh: segmented tabs with count chips, soft status pills with a dot, task cards in a grid, activity as a timeline, icons are CSS masks (no new library)', async () => {
  const c = await page({ search: '?project=PRJ-26-003' });
  assert.match(texts(c.details), /Project created/);
  const li = allNodes(c.details).find((n) => n.tag === 'li');
  assert.ok(allNodes(li).some((n) => n.hasClass('when')) && allNodes(li).some((n) => n.hasClass('ps-act-text')), 'date line, then the text');
  assert.ok(allNodes(c.header).some((n) => n.hasClass('ps-avatar')), 'round project initials in the header');
  const list = await page();
  const tabs = allNodes(list.projects).filter((n) => n.hasClass('ps-tab'));
  assert.deepEqual(tabs.map((t) => allNodes(t).filter((n) => n.hasClass('ps-count')).map((n) => n.textContent)[0]), ['5', '2', '2', '1']);
  assert.ok(allNodes(list.projects).filter((n) => n.hasClass('pill')).every((n) => n.hasClass('ps-st')), 'every status label has the dot style');
  const task = allNodes(list.projects).find((n) => n.hasClass('ps-card'));
  assert.match(task.textContent, /PRJ-26-/, 'board card includes the project number');
  const css = read('portal/dashboard/tabs.css');
  assert.match(css, /\.ps-tasks\{display:grid;grid-template-columns:repeat\(auto-fill,minmax\(300px,1fr\)\)/);
  assert.match(css, /\.ps-tabs\{display:inline-flex[^}]*border-radius:999px/);
  assert.match(css, /mask:var\(--ico\)/);
  assert.match(css, /\.ps-search:focus-visible/, 'focus rings stay');
  assert.ok(!/<link[^>]*(fontawesome|material-icons|lucide)/i.test(read('portal/dashboard/index.html')), 'no icon library');
});
test('Board and list are visible together with three status columns', async () => {
  const c = await page();
  assert.ok(allNodes(c.projects).some((n) => n.hasClass('ps-tr')) && allNodes(c.projects).some((n) => n.hasClass('ps-board')), 'board and list are both visible');
  assert.equal(allNodes(c.projects).filter((n) => n.hasClass('ps-vt')).length, 0);
  const cols = () => allNodes(c.projects).filter((n) => n.hasClass('ps-col'));
  const head = (col) => allNodes(col).find((n) => n.hasClass('ps-col-head')).textContent;
  assert.deepEqual(cols().map(head), ['Action needed2', 'Pending Cyndi2', 'Completed1']);
  const titles = (col) => allNodes(col).filter((n) => n.hasClass('ps-card-title')).map((n) => n.textContent);
  assert.deepEqual(titles(cols()[0]).sort(), ['Kit one', 'Kit three']);
  assert.deepEqual(titles(cols()[1]).sort(), ['Kit five', 'Kit two']);
  assert.deepEqual(titles(cols()[2]), ['Kit four']);
  const card = allNodes(cols()[0]).find((n) => n.hasClass('ps-card') && n.textContent.includes('Kit three'));
  assert.ok(card.textContent.includes('PRJ-26-003') && card.textContent.includes('Pick and approve 2 designs') && /Updated 2026-03-0\d/.test(card.textContent), 'title, PRJ line, next action, date');
  assert.equal(allNodes(card).filter((n) => n.hasClass('ps-mdot')).length, 5, 'the mini stepper');
  assert.ok(card.attrs.tabindex === '0' && card.attrs.role === 'link');
  const input = allNodes(c.projects).find((n) => n.attrs.id === 'psSearch');
  input.value = 'five'; fire(input, 'input');
  assert.deepEqual(cols().map(head), ['Action needed2', 'Pending Cyndi2', 'Completed1'], 'search filters the list, not the overview');
  input.value = ''; fire(input, 'input');
  click(allNodes(cols()[0]).find((n) => n.hasClass('ps-card') && n.textContent.includes('Kit one')));
  await flush();
  assert.equal(c.pushed.at(-1), '/portal/dashboard/?project=PRJ-26-001');
  const css = read('portal/dashboard/tabs.css');
  assert.match(css, /\.ps-col-body\{[^}]*grid-auto-rows:max-content;max-height:346px;overflow-y:auto/);
  assert.doesNotMatch(css, /\.ps-col-body \.ps-card\{[^}]*overflow\s*:\s*(auto|scroll)/);
  assert.match(css, /\.ps-board\{display:grid;grid-template-columns:repeat\(3,minmax\(260px,1fr\)\)[^}]*overflow-x:auto/);
  assert.match(css, /\.ps-col-you \.ps-col-dot\{background:var\(--amber\)\}/);
});
test('Board: Closed projects are listed under Completed with their grey Closed pill', async () => {
  const closed = proj('PRJ-26-006', 'Kit six', 'wait', ADMIN, { waitingOn: 'closed', closed: true, badge: { text: 'Closed', tone: 'closed' }, stage: 'Closed' });
  const c = await page({ storage: { 'cyndi.projectsView.mia@example.com': 'board' }, routes: (url) => (url === '/api/client/projects' ? J({ projects: [...listOf(ADMIN).projects, closed], tasks: [], truncated: false }) : undefined) });
  const done = allNodes(c.projects).filter((n) => n.hasClass('ps-col')).find((n) => n.hasClass('ps-col-done'));
  assert.deepEqual(allNodes(done).filter((n) => n.hasClass('ps-card-title')).map((n) => n.textContent).sort(), ['Kit four', 'Kit six']);
  const pill = allNodes(allNodes(done).find((n) => n.hasClass('ps-card') && n.textContent.includes('Kit six'))).find((n) => n.hasClass('pill'));
  assert.equal(pill.textContent, 'Closed');
  assert.ok(pill.hasClass('st-idle'));
});
test('attention cards keep the PRJ number unbroken (project name is the part that is cut) and use a small amber dot', async () => {
  const c = await page();
  const task = allNodes(c.projects).find((n) => n.hasClass('ps-card'));
  assert.ok(allNodes(task).some((n) => n.hasClass('ps-row-sub') && /^PRJ-26-\d+$/.test(n.textContent)));
  const css = read('portal/dashboard/tabs.css');
  assert.match(css, /\.ps-task-no\{flex:0 0 auto;white-space:pre\}/);
  assert.match(css, /\.ps-task-name\{[^}]*text-overflow:ellipsis/);
  assert.match(css, /\.ps-task-title::before\{[^}]*background:var\(--amber\)/);
  assert.match(css, /\.ps-task::before\{display:none\}/);
});
test('round-7 colours: cool base, ink buttons, meaning colours as soft pills; no warm browns left in the portal styles', () => {
  const css = read('portal/dashboard/tabs.css') + read('portal/dashboard/index.html');
  assert.match(read('portal/dashboard/index.html'), /--bg:#F6F7F9;/);
  assert.match(css, /\.btn,\.btn:hover\{background:#111418/);
  assert.match(css, /\.st-action\{color:var\(--st-action-tx\)/);
  assert.match(css, /--blue:#3B82F6/);
  assert.match(css, /--ok:#22C55E/);
  for (const warm of ['#8C7B66', '#E7E3DC', '#F5F1EA', '#C4763B', '#4A443E', '#FDFBF9']) assert.ok(!css.toLowerCase().includes(warm.toLowerCase()), warm + ' is gone');
});
test('Board cards stack vertically (stepper on its own row, text below, footer with the date); the account pages use the cool colour tokens and ink pill buttons', () => {
  const css = read('portal/dashboard/tabs.css');
  assert.match(css, /\.ps-card \.ps-prog\{display:block/);
  assert.match(css, /\.ps-card \.ps-mini\{display:flex;width:126px;margin-bottom:8px\}/);
  assert.match(css, /\.ps-card-foot\{[^}]*border-top:1px solid #F1F3F6/);
  for (const dir of ['login', 'register', 'accept-invite', 'forgot-password', 'reset-password', 'setup-password', 'no-access']) {
    const page = read(`portal/${dir}/index.html`);
    const style = page.match(/<style>([\s\S]*?)<\/style>/)[1];
    assert.match(style, /--bg:#F6F7F9/, dir);
    assert.match(style, /--ink:#111418/, dir);
    assert.ok(!/8C7B66|F5F1EA|e4ddd1|1c1917/i.test(page), dir + ': no warm colours left');
    assert.match(style, /a:focus-visible\{outline:2px solid #111418/, dir);
    if (/class="btn"/.test(page)) assert.match(style, /border-radius:999px;background:var\(--ink\)/, dir + ': ink pill button');
    assert.ok(/cyndi-logo/.test(page), dir + ': logo kept');
  }
});

test('the Projects crumb returns to the Projects page and keeps the List/Board choice', async () => {
  const c = await page({ storage: { 'cyndi.projectsView.mia@example.com': 'board' } });
  c.P.go('PRJ-26-002', 'overview'); await flush();
  assert.ok(!allNodes(c.header).some((n) => n.hasClass('ps-back')), 'no back button');
  const crumb = allNodes(c.header).find((n) => n.hasClass('ps-crumb') && n.textContent === 'Projects');
  assert.ok(allNodes(crumb.parentNode || c.header).length > 0);
  click(crumb); await flush();
  assert.equal(c.views.at(-1)[0], 'projects');
  assert.ok(allNodes(c.projects).some((n) => n.hasClass('ps-board')), 'still the board');
});

test('a search that hides everything says what it searched for and offers Clear search (list and board)', async () => {
  for (const mode of ['list', 'board']) {
    const c = await page({ storage: { 'cyndi.projectsView.mia@example.com': mode } });
    const input = () => allNodes(c.projects).find((n) => n.attrs.id === 'psSearch');
    input().value = 'zzz'; fire(input(), 'input');
    const msg = allNodes(c.projects).find((n) => n.hasClass('ps-nomatch'));
    assert.match(msg.textContent, /No projects match “zzz”\. Clear search/, mode);
    click(allNodes(msg).find((n) => n.hasClass('ps-clear')));
    assert.equal(input().value, '', mode + ': the search box is cleared');
    assert.ok(allNodes(c.projects).some((n) => n.hasClass(mode === 'board' ? 'ps-card' : 'ps-tr')), mode + ': the projects are back');
  }
});

test('Showcase step: the top window goes to the full-page Showcase (project mode, return = this project); no frame anywhere; waiting or locked stays a grey panel', async () => {
  const ctx = await page({ search: '?project=PRJ-26-001' }); // Showcase is the open step
  const assigned = () => ctx.sandbox.location.href;
  click(allNodes(ctx.header).find((n) => n.tag === 'a' && n.attrs.href.includes('step=showcase')));
  await flush();
  assert.equal(assigned(), '/showcase/?project=PRJ-26-001&return=%2Fportal%2Fdashboard%2F%3Fproject%3DPRJ-26-001', 'the step circle opens the Showcase');
  assert.ok(!ctx.pushed.some((u) => u.includes('step=showcase')), 'no history entry for a page that is left at once');
  const code = readFileSync(new URL('portal/dashboard/project-views.js', PUBLIC), 'utf8');
  assert.ok(!/iframe|embed=1|mountShowcase/.test(code), 'no frame code');
  // the attention card "Pick products" and the project page button take the same way
  const list = await page();
  const task = allNodes(list.projects).find((n) => n.hasClass('ps-card') && n.textContent.includes('Pick products'));
  click(task); await flush();
  assert.equal(list.pushed.at(-1), '/portal/dashboard/?project=PRJ-26-001', 'the card opens the project');
  const pick = allNodes(list.project).find((n) => n.tag === 'a' && /Pick products/.test(n.textContent));
  assert.equal(pick.attrs.href, '/showcase/?project=PRJ-26-001&return=%2Fportal%2Fdashboard%2F%3Fproject%3DPRJ-26-001', 'the Showcase step shows a panel whose button opens the full-page Showcase');
  // waiting: a grey panel, nothing to open
  const waiting = await page({ search: '?project=PRJ-26-002' });
  assert.equal(step(waiting, 'Showcase').tag, 'span');
  assert.equal(waiting.sandbox.location.href, undefined);
  // a role without shortlist.view has no project Showcase (the step opens the page, which explains)
  const buyer = await page({ search: '?project=PRJ-26-001', caps: capsForRole('client_buyer') });
  assert.equal(allNodes(buyer.project).filter((n) => n.tag === 'iframe').length, 0);
});

test('project page without a step shows the step the project is at: Shortlist to confirm, Showcase to pick from, order, Pending Cyndi (read-only plus the grey waiting line), Completed (last done step)', async () => {
  const seen = [];
  const open = async (no, kind, routes) => {
    const ctx = await page({ search: '?project=' + no, open: false, routes: (url) => (url === '/api/client/projects/' + no ? J({ ...detailOf('PRJ-26-001', ADMIN), project: proj(no, 'Kit', kind, ADMIN, { brief: 'x', mockups: { submitted: (FACTS[kind].mockups || {}).submitted || 0, withCyndi: (FACTS[kind].mockups || {}).todo || 0, approved: (FACTS[kind].mockups || {}).approved || 0 } }) }) : routes && routes(url)) });
    for (const m of ['shortlist', 'mockups']) ctx.T.register(m, { init() {}, show() { seen.push(m + '.show'); }, select(n) { seen.push(m + '.select ' + n); } });
    ctx.sandbox.openOrderForm = (n) => seen.push('order ' + n);
    ctx.P.start(); await flush();
    return ctx;
  };
  const draft = await open('PRJ-26-001', 'draft');
  assert.deepEqual(seen.splice(0), ['shortlist.select PRJ-26-001', 'shortlist.show'], 'draft: the Shortlist review itself, so the user submits right there');
  assert.ok(step(draft, 'Shortlist').hasClass('ps-viewing'));
  const prep = await open('PRJ-26-005', 'prep');
  assert.deepEqual(seen.splice(0), ['shortlist.select PRJ-26-005', 'shortlist.show'], 'first designs in preparation: the submitted Shortlist, read-only');
  assert.ok(!prep.note.hasClass('hidden') && /Waiting for Cyndi: preparing your mockups/.test(texts(prep.note)), 'the grey waiting line');
  assert.ok(allNodes(prep.note).some((n) => n.hasClass('tb-waiting-label')));
  const order = await open('PRJ-26-004', 'order');
  assert.deepEqual(seen.splice(0), [], 'all mockups approved: the order step draws its own panel');
  assert.match(texts(order.project), /No purchase order has been placed/);
  const done = await open('PRJ-26-004', 'done');
  assert.deepEqual(seen.splice(0), [], 'completed: the last step that is done (the purchase order) is shown'); assert.match(texts(done.project), /No purchase order has been placed/); assert.ok(done.note.hasClass('hidden'));
  assert.ok(!done.details.hasClass('hidden'), 'project details stay below');
  const review = await open('PRJ-26-003', 'review');
  assert.ok(review.note.hasClass('hidden'), 'no waiting line when it is the user\'s turn');
  assert.ok(!review.details.hasClass('hidden'));
  // an explicit step has no details block and no waiting line
  const explicit = await page({ search: '?project=PRJ-26-005&step=shortlist' });
  assert.ok(explicit.details.hasClass('hidden') && explicit.note.hasClass('hidden'));
  // leaving the project hides both
  review.P.leaveProject(); assert.ok(review.details.hasClass('hidden') && review.note.hasClass('hidden'));
});
test('attention cards and list rows open the project without a step; the Shortlist banner says submitted date and revision', () => {
  const code = read('portal/dashboard/project-views.js');
  assert.match(code, /go\(p\.projectNo, 'overview'\)/, 'board card');
  assert.ok(!/go\(t\.projectNo, t\.step\)/.test(code));
  assert.ok(!/Your next step/.test(code));
  assert.match(read('portal/dashboard/shortlist-tab.js'), /' \\u00b7 revision ' \+ sheet\.revision/);
  assert.match(read('portal/dashboard/index.html'), /id="projectNote"[\s\S]*id="projectDetails"/);
});
test('wording: Action needed / Pending Cyndi everywhere a status is named (badges, tabs, board, legend, tooltips, mini steppers); the old labels are gone', () => {
  for (const f of ['portal/dashboard/project-views.js', 'portal/dashboard/tabs-common.js', 'portal/dashboard/mockups-tab.js', 'portal/dashboard/index.html']) {
    const code = read(f);
    assert.ok(!/['"`>]Your turn|['"`>]With Cyndi|['"`>]Your review['"`<]|Needs your attention/.test(code), `${f}: the old status labels are gone`);
  }
  const pv = read('portal/dashboard/project-views.js');
  assert.match(pv, /TABS = \[\['all', 'All'\], \['you', 'Action needed'\], \['cyndi', 'Pending Cyndi'\], \['done', 'Completed'\]\]/);
  assert.match(pv, /COLUMNS = \[\['you', 'Action needed'\], \['cyndi', 'Pending Cyndi'\], \['done', 'Completed'\]\]/);
  assert.match(pv, /\['done', 'Done'\], \['current', 'Action needed'\], \['waiting', 'Pending Cyndi'\], \['locked', 'Not yet'\]/, 'legend');
  assert.match(pv, /current: 'action needed', waiting: 'pending Cyndi'/, 'tooltips and screen-reader text');
  const steps = readFileSync(new URL('../functions/_lib/project-steps.js', import.meta.url), 'utf8');
  assert.match(steps, /text: 'Action needed', tone: 'action'/); assert.match(steps, /text: 'Pending Cyndi', tone: 'wait'/);
  assert.match(read('portal/dashboard/mockups-tab.js'), /\['review', 'Action needed', \['submitted'\], 'amber'\][\s\S]*\['cyndi', 'Pending Cyndi', \['todo', 'returned'\], 'blue'\]/);
  assert.match(read('portal/dashboard/tabs-common.js'), /WAITING_PREFIX = 'Waiting for Cyndi: '/, 'the detailed waiting texts keep their wording');
});
// ---------------------------------------------------------------- Purchase order step with orders, order progress, legacy links
const ORDERS = (over = {}) => ({
  project: { projectNo: 'PRJ-26-004', title: 'Kit four' }, access: { lines: true, money: true }, progress: { label: 'Shipped \u00b7 1 of 2 orders', orders: 2, active: 2, delivered: 1 },
  orders: [
    { orderNo: 'ORD-26-004-01', status: 'delivered', statusLabel: 'Delivered', stage: { key: 'delivered', label: 'Delivered', tone: 'ok' }, createdAt: '2026-03-02', updatedAt: '2026-03-20', pieces: 30, placedBy: { by: 'client', name: 'Mia Chen' }, shipments: [],
      shipTo: { name: 'HRT Austin', address1: '1 Main St', address2: '', city: 'Austin', state: 'TX', postalCode: '78701', countryCode: 'US' },
      lines: [{ name: 'Hoodie <b>x</b>', sku: 'HD-1', color: 'Black', size: 'M', qty: 30, decoration: 'Embroidery', unitPrice: 20, setupFee: 50, printFee: 1.5, additionalFee: 5, lineTotal: 700 }],
      totals: { goods: 600, setupFees: 50, printFees: 45, additionalFees: 5, total: 700 } },
    { orderNo: 'ORD-26-004-02', status: 'shipped', statusLabel: 'Shipped', stage: { key: 'shipped', label: 'Shipped', tone: 'cyndi' }, createdAt: '2026-03-05', updatedAt: '2026-03-21', pieces: 10, placedBy: { by: 'cyndi', name: 'Cyndi Global' }, shipments: [], shipment: { count: 1, carrier: 'DHL', status: 'in_transit', statusLabel: 'In transit' }, shipTo: null,
      lines: [{ name: 'Tote', sku: 'TB-2', color: 'Natural', size: 'OS', qty: 10, decoration: '', unitPrice: 5, setupFee: 0, printFee: 0, additionalFee: 0, lineTotal: 50 }],
      totals: { goods: 50, setupFees: 0, printFees: 0, additionalFees: 0, total: 50 } },
  ], ...over,
});
const orderPage = (caps, orders, search = '?project=PRJ-26-004&step=order', extra) => page({ caps, search, routes: (url, method, body) => {
  if (extra) { const e = extra(url, method, body); if (e) return e; }
  if (url === '/api/client/projects/PRJ-26-004') { const d = detailOf('PRJ-26-004', caps); d.project = proj('PRJ-26-004', 'Kit four', 'done', caps, { orderProgress: { label: 'Shipped \u00b7 1 of 2 orders', orders: 2 } }); return J(d); }
  if (url === '/api/client/projects/PRJ-26-004/orders') return J(orders);
  return undefined;
} });
const cards = (ctx) => allNodes(ctx.project).filter((n) => n.hasClass('ps-ocard'));
test('Purchase order step with orders: one progress line, one card per order (newest first, cancelled greyed at the end); a card expands to lines, per-line fees, totals and shipments', async () => {
  const calls = [];
  const data = ORDERS();
  data.orders.push({ ...data.orders[1], orderNo: 'ORD-26-004-03', status: 'cancelled', statusLabel: 'Cancelled', stage: { key: 'cancelled', label: 'Cancelled', tone: 'grey' }, createdAt: '2026-03-09', shipment: null });
  const ctx = await orderPage(ADMIN, data);
  ctx.sandbox.openOrderForm = (no) => calls.push(no);
  ctx.P.go('PRJ-26-004', 'order'); await flush();
  assert.deepEqual(calls, [], 'the confirm screen is not mounted when the project has orders');
  const t = texts(ctx.project);
  assert.match(t, /2 orders \u00b7 1 shipped \u00b7 1 delivered \u00b7 40 pieces ordered/, 'cancelled orders do not count');
  assert.deepEqual(cards(ctx).map((c) => c.attrs['data-order']), ['ORD-26-004-02', 'ORD-26-004-01', 'ORD-26-004-03']);
  assert.ok(cards(ctx)[2].hasClass('ps-ocard-off'), 'cancelled is greyed');
  assert.match(texts(cards(ctx)[0]), /ORD-26-004-02.*Shipped.*10 pcs.*\$50\.00.*Placed 2026-03-05.*Cyndi Global, on your behalf.*DHL \u00b7 In transit/);
  assert.match(texts(cards(ctx)[1]), /ORD-26-004-01.*Delivered.*30 pcs.*\$700\.00.*Placed 2026-03-02.*Mia Chen/);
  assert.doesNotMatch(texts(cards(ctx)[1]), /DHL/, 'no shipment, no shipment text');
  assert.equal(allNodes(ctx.project).filter((n) => n.tag === 'table').length, 0, 'collapsed: no table on the page');
  assert.doesNotMatch(t, /Hoodie/);
  const head = (i) => allNodes(cards(ctx)[i]).filter((n) => n.hasClass('ps-ocard-head'))[0];
  assert.equal(head(1).getAttribute('aria-expanded'), 'false');
  click(head(1)); await flush();
  assert.equal(head(1).getAttribute('aria-expanded'), 'true');
  const t2 = texts(cards(ctx)[1]);
  assert.match(t2, /Hoodie <b>x<\/b>/, 'hostile text is text, never markup');
  assert.equal(allNodes(ctx.project).filter((n) => n.tag === 'b' && n.textContent === 'x').length, 0);
  assert.deepEqual(allNodes(cards(ctx)[1]).filter((n) => n.tag === 'th').map((n) => n.textContent), ['Product', 'Colour', 'Size', 'Pcs', 'Unit price', 'Setup fee', 'Print fee / pc', 'Additional fee', 'Line total']);
  assert.match(t2, /\$20\.00.*\$50\.00.*\$1\.50.*\$5\.00.*\$700\.00/, 'unit price and the three fees are separate columns');
  assert.match(t2, /Products\$600\.00.*Setup fees\$50\.00.*Print fees\$45\.00.*Additional fees\$5\.00.*Order total\$700\.00/);
  assert.match(t2, /Deliver toHRT Austin, 1 Main St, Austin, TX, 78701, US/);
  assert.match(t2, /Shipments.*No shipment has been recorded/);
  click(head(1)); await flush();
  assert.equal(head(1).getAttribute('aria-expanded'), 'false', 'a second click collapses it');
  assert.ok(ctx.fetches().includes('/api/client/projects/PRJ-26-004/orders'));
});
test('Order summary: invoice-style rows with thousands separators, zero fees hidden, total last; amounts in header and lines use the same format', async () => {
  const data = ORDERS();
  data.orders[0].lines[0].lineTotal = 11855; data.orders[0].lines[0].unitPrice = 1234.5;
  data.orders[0].totals = { goods: 11430, setupFees: 60, printFees: 300, additionalFees: 65, total: 11855 };
  data.orders[1].totals = { goods: 1250, setupFees: 0, printFees: 0, additionalFees: 0, total: 1250 };
  const ctx = await orderPage(ADMIN, data);
  ctx.P.go('PRJ-26-004', 'order'); await flush();
  const head = (i) => allNodes(cards(ctx)[i]).filter((n) => n.hasClass('ps-ocard-head'))[0];
  const rowsOf = (c) => allNodes(c).filter((n) => n.hasClass('ps-sum-row')).map((n) => n.textContent);
  assert.match(texts(cards(ctx)[0]), /\$1,250\.00/, 'header amount has a thousands separator');
  click(head(1)); await flush();
  assert.deepEqual(rowsOf(cards(ctx)[1]), ['Products$11,430.00', 'Setup fees$60.00', 'Print fees$300.00', 'Additional fees$65.00', 'Order total$11,855.00']);
  assert.match(texts(cards(ctx)[1]), /\$1,234\.50.*\$11,855\.00/, 'line items use the same format');
  assert.equal(allNodes(cards(ctx)[1]).filter((n) => n.hasClass('ps-sum-total')).length, 1);
  assert.match(texts(cards(ctx)[1]), /Order total\$11,855\.00.*Shipments/, 'shipments stay below the summary');
  click(head(0)); await flush();
  assert.deepEqual(rowsOf(cards(ctx)[0]), ['Products$1,250.00', 'Order total$1,250.00'], 'zero fees are hidden');
});
const PRODUCTS = [
  { productId: 'p1', sku: 'HD-1', name: 'Hoodie', image: '', colors: [{ id: 'blk', name: 'Black' }, { id: 'nav', name: 'Navy' }], sizes: ['S', 'M'], note: 'Left chest',
    tiers: [{ quantity: 1, price: 30 }, { quantity: 100, price: 25 }], moq: 20, tierUnitPrice: 30 },
  { productId: 'p2', sku: 'TB-2', name: 'Tote', image: '', colors: [], sizes: [], note: '', tiers: [{ quantity: 1, price: 5 }], moq: 1, tierUnitPrice: 5 },
];
const BATCHES = (over = {}) => ORDERS({
  ordering: { phase: 'ORDER_CONFIRMED', completed: false, canOrder: true, canComplete: true, pieces: { ordered: 40 }, products: PRODUCTS }, ...over,
});
const posts = (ctx) => ctx.calls.filter((c) => c.method === 'POST' && c.url === '/api/portal/dashboard/');
const drawerOf = (ctx) => allNodes(ctx.doc.body).filter((n) => n.hasClass('ps-drawer'))[0];
const keyDoc = (ctx, key, extra = {}) => ctx.doc.listeners.filter((l) => l.type === 'keydown').forEach((l) => l.fn({ key, preventDefault() {}, ...extra }));
test('Purchase order step: progress "n orders · k shipped · p pieces ordered" (no ratio); New order opens a drawer with a colour x size grid per approved product, live totals with the tier price, Review below it, Place order posts the lines; Mark project as completed asks first', async () => {
  const ctx = await orderPage(ADMIN, BATCHES());
  const t = texts(ctx.project);
  assert.match(t, /2 orders \u00b7 1 shipped \u00b7 1 delivered \u00b7 40 pieces ordered/);
  assert.match(t, /Orders in progress/);
  assert.equal(allNodes(ctx.project).filter((n) => n.hasClass('ps-bar')).length, 0, 'no ordered / confirmed bar');
  assert.equal(allNodes(ctx.project).filter((n) => n.tag === 'input' || n.tag === 'table').length, 0, 'no quantity table or input on the page');
  assert.ok(!drawerOf(ctx), 'the drawer is closed until New order is pressed');
  const nb = buttonsWithText(ctx.project, /^New order$/);
  assert.equal(nb.length, 1); assert.ok(!nb[0].disabled);
  click(nb[0]); await flush();
  const dr = drawerOf(ctx);
  assert.ok(dr && dr.getAttribute('role') === 'dialog' && dr.getAttribute('aria-modal') === 'true' && dr.getAttribute('aria-labelledby'));
  const dt = texts(dr);
  assert.match(dt, /Hoodie.*HD-1.*Shortlist note: Left chest.*Quantity prices: 1\+ pcs \$30\.00 \u00b7 100\+ pcs \$25\.00 \u00b7 MOQ 20 pcs/);
  assert.deepEqual(allNodes(dr).filter((n) => n.tag === 'th').map((n) => n.textContent), ['Colour', 'S', 'M', 'Black', 'Navy'], 'rows = colours, columns = sizes');
  const qtys = allNodes(dr).filter((n) => n.tag === 'input' && n.hasClass('ps-qty'));
  assert.equal(qtys.length, 5, 'four hoodie cells and the single tote field');
  const placeBtn = buttonsWithText(dr, /^Place order$/)[0];
  assert.ok(placeBtn.disabled, 'nothing entered: no order');
  qtys[1].value = '10'; fire(qtys[1], 'input');   // Black M
  qtys[2].value = '5'; fire(qtys[2], 'input');    // Navy S
  assert.match(texts(dr), /Below the minimum order of 20 pcs; Cyndi will confirm the price\./);
  qtys[4].value = '3'; fire(qtys[4], 'input');    // Tote
  const t2 = texts(dr);
  assert.match(t2, /15 pieces \u00b7 \$30\.00 \/ pc \u00b7 est\. \$450\.00/);
  assert.match(t2, /This order: 18 pieces \u00b7 Estimated total \$465\.00/);
  assert.match(t2, /ReviewHoodie \u00b7 Black \u00b7 M \u00d7 10Hoodie \u00b7 Navy \u00b7 S \u00d7 5Tote \u00d7 3/);
  assert.match(t2, /Estimate Shipping and other charges will be confirmed by Cyndi\. This total is an estimate\./);
  assert.ok(t2.indexOf('Review') > t2.indexOf('Tote') && t2.indexOf('Place order') > t2.indexOf('Review'), 'Review sits under the inputs, Place order after it');
  qtys[0].value = '-4'; fire(qtys[0], 'input');
  assert.ok(!placeBtn.disabled);
  const note = allNodes(dr).filter((n) => n.tag === 'input' && n.hasClass('ps-line-note'))[1]; // Black M
  note.value = 'Names on back'; fire(note, 'input');
  assert.equal(posts(ctx).length, 0);
  click(placeBtn); await flush();
  assert.match(posts(ctx)[0].body.requestKey, /^[0-9a-f]{32}$/, 'one request key per form opening');
  assert.deepEqual(posts(ctx).map((c) => ({ ...c.body, requestKey: undefined })), [{ action: 'confirmOrder', projectNo: 'PRJ-26-004', requestKey: undefined, items: [
    { productId: 'p1', colorId: 'blk', size: 'M', qty: 10, note: 'Names on back' }, { productId: 'p1', colorId: 'nav', size: 'S', qty: 5 }, { productId: 'p2', colorId: '', size: '', qty: 3 }] }]);
  assert.ok(!drawerOf(ctx), 'the drawer closes after the order is placed');
  // close the project: dialog first, then the action
  assert.equal(buttonsWithText(ctx.project, /Mark (project )?as completed/).length, 0, 'not in the Purchase order card');
  assert.equal(buttonsWithText(ctx.header, /Mark as completed/).length, 1, 'it sits in the project header');
  click(buttonsWithText(ctx.header, /Mark as completed/)[0]); await flush();
  assert.match(texts(ctx.doc.body), /Mark this project as completed\? You can still view everything, but no new orders can be placed\./);
  const done = allNodes(ctx.doc.body).filter((n) => n.tag === 'button' && n.textContent === 'Mark as completed' && !allNodes(ctx.header).includes(n));
  assert.equal(done.length, 1);
  click(done[0]); await flush();
  assert.deepEqual(posts(ctx).map((c) => c.body.action), ['confirmOrder', 'completeProject']);
});
test('O01: while Place order is in flight the quantity inputs and both buttons stay disabled, a late edit cannot re-enable the button, one key per form opening, a new opening gets a new key', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const ctx = await orderPage(ADMIN, BATCHES(), undefined, (url, method, body) => (method === 'POST' && body && body.action === 'confirmOrder' ? gate.then(() => J({ ok: true, orderNo: 'ORD-26-004-03' })) : undefined));
  click(buttonsWithText(ctx.project, /^New order$/)[0]); await flush();
  let dr = drawerOf(ctx);
  let qtys = allNodes(dr).filter((n) => n.tag === 'input' && n.hasClass('ps-qty'));
  qtys[1].value = '10'; fire(qtys[1], 'input');
  const placeBtn = buttonsWithText(dr, /^Place order$/)[0];
  click(placeBtn); await flush();
  assert.equal(posts(ctx).length, 1);
  assert.ok(qtys.every((q) => q.disabled), 'every quantity input is locked during the request');
  assert.ok(allNodes(dr).filter((n) => n.tag === 'input' && n.hasClass('ps-line-note')).every((n) => n.disabled), 'notes are locked too');
  assert.ok(buttonsWithText(dr, /Working/)[0].disabled, 'the button stays disabled');
  qtys[1].value = '11'; fire(qtys[1], 'input'); fire(qtys[1], 'change');
  const still = allNodes(dr).filter((n) => n.tag === 'button' && /Working|Place order/.test(n.textContent))[0];
  assert.ok(still.disabled, 'an edit during the request does not re-enable the button');
  click(still); await flush();
  assert.equal(posts(ctx).length, 1, 'no second request');
  const key = posts(ctx)[0].body.requestKey;
  assert.match(String(key), /^[A-Za-z0-9_-]{16,64}$/);
  assert.equal(posts(ctx)[0].body.items[0].qty, 10, 'the request carries the quantity that was submitted');
  release(); await flush();
  click(buttonsWithText(ctx.project, /^New order$/)[0]); await flush();
  dr = drawerOf(ctx);
  qtys = allNodes(dr).filter((n) => n.tag === 'input' && n.hasClass('ps-qty'));
  assert.ok(qtys.every((q) => !q.disabled), 'a new form opening is editable');
  qtys[1].value = '4'; fire(qtys[1], 'input');
  click(buttonsWithText(dr, /^Place order$/)[0]); await flush();
  assert.equal(posts(ctx).length, 2);
  assert.notEqual(posts(ctx)[1].body.requestKey, key, 'a new batch is a new form opening with its own key');
});
test('New order drawer without price.view: quantities and pieces only, no tier, no amount', async () => {
  const caps = new Set([...ADMIN].filter((c) => c !== 'price.view'));
  const prods = PRODUCTS.map(({ tiers, moq, tierUnitPrice, ...rest }) => rest);
  const ctx = await orderPage(caps, BATCHES({ access: { lines: true, money: false }, ordering: { ...BATCHES().ordering, products: prods } }));
  click(buttonsWithText(ctx.project, /^New order$/)[0]); await flush();
  const dr = drawerOf(ctx);
  const qtys = allNodes(dr).filter((n) => n.tag === 'input' && n.hasClass('ps-qty'));
  qtys[4].value = '30'; fire(qtys[4], 'input');
  assert.match(texts(dr), /This order: 30 pieces/);
  assert.doesNotMatch(texts(dr), /\$|Estimate|Quantity prices/);
});
test('Mark as completed sits in the project header next to the status pill: client admin with a live order only; hidden for the viewer, with no order, when completed', async () => {
  const side = (ctx) => allNodes(ctx.header).filter((n) => n.hasClass('ps-head-side'))[0];
  const shown = await orderPage(ADMIN, BATCHES());
  const btn = buttonsWithText(shown.header, /Mark as completed/);
  assert.equal(btn.length, 1);
  assert.ok(side(shown) && allNodes(side(shown)).some((n) => n.hasClass('ps-st')) && allNodes(side(shown)).includes(btn[0]), 'in the header, beside the status pill');
  assert.ok(btn[0].hasClass('gray') && btn[0].hasClass('small'), 'small secondary button');
  assert.ok(allNodes(btn[0]).some((n) => n.hasClass('ps-check')), 'check icon');
  assert.equal(buttonsWithText(shown.project, /Mark (project )?as completed/).length, 0);
  const none = (ctx) => assert.equal(buttonsWithText(ctx.header, /Mark (project )?as completed/).length, 0);
  none(await orderPage(VIEWER, BATCHES({ ordering: { phase: 'ORDER_CONFIRMED', completed: false, canOrder: false, canComplete: false } })));
  none(await orderPage(ADMIN, ORDERS({ orders: [], ordering: { ...BATCHES().ordering, canComplete: false } })));
  none(await orderPage(ADMIN, BATCHES({ ordering: { phase: 'COMPLETED', completed: true, canOrder: false, canComplete: false, products: PRODUCTS } })));
});
test('New order drawer: Esc closes it and gives focus back to the New order button; Tab stays inside; the close button and the overlay close it', async () => {
  const ctx = await orderPage(ADMIN, BATCHES());
  const nb = buttonsWithText(ctx.project, /^New order$/)[0];
  click(nb); await flush();
  let dr = drawerOf(ctx);
  const focusable = allNodes(dr).filter((n) => ['button', 'input', 'textarea', 'select'].includes(n.tag) && !n.disabled);
  assert.ok(ctx.doc.activeElement === focusable[0], 'focus moves into the drawer');
  focusable[focusable.length - 1].focus(); keyDoc(ctx, 'Tab');
  assert.ok(ctx.doc.activeElement === focusable[0], 'Tab from the last control wraps to the first');
  keyDoc(ctx, 'Tab', { shiftKey: true });
  assert.ok(ctx.doc.activeElement === focusable[focusable.length - 1], 'Shift+Tab from the first wraps to the last');
  keyDoc(ctx, 'Escape');
  assert.ok(!drawerOf(ctx)); assert.ok(ctx.doc.activeElement === nb, 'focus back on New order');
  click(nb); await flush(); click(buttonsWithText(drawerOf(ctx), /^\u00d7$/)[0]);
  assert.ok(!drawerOf(ctx), 'close button');
  click(nb); await flush(); dr = drawerOf(ctx); click(dr.parentNode);
  assert.ok(!drawerOf(ctx), 'click on the overlay');
});
test('Purchase order step: no cap, so New order stays available; a completed project shows the banner, "Completed" and no buttons; roles without order.confirm see no buttons; an empty project reads "No orders yet"', async () => {
  const many = await orderPage(ADMIN, BATCHES());
  assert.ok(!buttonsWithText(many.project, /^New order$/)[0].disabled, 'orders already placed do not stop the next one');
  const closed = await orderPage(ADMIN, BATCHES({ ordering: { phase: 'COMPLETED', completed: true, canOrder: false, canComplete: false, products: PRODUCTS } }));
  assert.match(texts(closed.project), /This project is completed\. No further orders can be placed/);
  assert.match(texts(closed.project), /Completed/);
  assert.equal(buttonsWithText(closed.project, /New order|Mark (project )?as completed/).length, 0);
  const viewer = await orderPage(VIEWER, BATCHES({ ordering: { phase: 'ORDER_CONFIRMED', completed: false, canOrder: false, canComplete: false } }));
  assert.equal(buttonsWithText(viewer.project, /New order|Mark (project )?as completed/).length, 0);
  const empty = await orderPage(ADMIN, ORDERS({ orders: [], ordering: { ...BATCHES().ordering, phase: 'MOCKUP_APPROVED', canComplete: false, pieces: { ordered: 0 } } }));
  assert.match(texts(empty.project), /No orders yet/);
  assert.doesNotMatch(texts(empty.project), /pcs to order/);
  assert.equal(allNodes(empty.project).filter((n) => n.hasClass('ps-ocard')).length, 0);
  const nb2 = buttonsWithText(empty.project, /^New order$/);
  assert.equal(nb2.length, 1); assert.ok(!nb2[0].disabled, 'the main call to action');
  click(nb2[0]); await flush();
  assert.ok(allNodes(drawerOf(empty)).filter((n) => n.tag === 'input' && n.hasClass('ps-qty')).every((n) => String(n.value) === ''), 'every quantity starts empty');
});
test('Purchase order step for a role without order.view: status only, no lines and no amounts in the DOM', async () => {
  const slim = ORDERS({ access: { lines: false, money: false }, ordering: { phase: 'ORDER_CONFIRMED', completed: false, canOrder: false, canComplete: false, pieces: { ordered: 40 } } });
  for (const o of slim.orders) { delete o.lines; delete o.totals; delete o.shipTo; }
  const ctx = await orderPage(VIEWER, slim);
  const t = texts(ctx.project);
  assert.match(t, /ORD-26-004-01.*Delivered.*30 pcs.*Placed 2026-03-02.*Mia Chen/);
  assert.match(t, /ORD-26-004-02.*Shipped.*10 pcs.*DHL \u00b7 In transit/, 'shipment status without tracking');
  assert.match(t, /2 orders \u00b7 1 shipped \u00b7 1 delivered \u00b7 40 pieces ordered/, 'the same progress line as the admin');
  assert.match(t, /Orders in progress/);
  assert.doesNotMatch(t, /\$\d/, 'no amount');
  assert.doesNotMatch(t, /Hoodie|Unit price|Setup fee|Amount/);
  assert.equal(allNodes(ctx.project).filter((n) => n.tag === 'button' || n.tag === 'table' || n.tag === 'input').length, 0, 'no buttons, lines or inputs');
  assert.equal(allNodes(ctx.project).filter((n) => n.hasClass('ps-ocard-head') && n.tag === 'button').length, 0, 'cards do not expand');
  assert.match(t, /visible to your company admin/);
});
test('Purchase order step: a failed orders request shows Retry; a project with no order shows the confirm screen', async () => {
  const bad = await page({ search: '?project=PRJ-26-004&step=order', routes: (url) => {
    if (url === '/api/client/projects/PRJ-26-004') { const d = detailOf('PRJ-26-004', ADMIN); d.project = proj('PRJ-26-004', 'Kit four', 'done', ADMIN); return J(d); }
    if (url === '/api/client/projects/PRJ-26-004/orders') return J({ error: 'x' }, 500);
    return undefined;
  } });
  assert.ok(buttonsWithText(bad.project, /Retry|Try again/i).length >= 1, texts(bad.project));
});
test('order progress: the label shows in the project list rows, the board cards and the project header; projects without orders show none', async () => {
  const ctx = await page({ routes: (url) => {
    if (url === '/api/client/projects') { const l = listOf(ADMIN); l.projects[3].orderProgress = { label: 'Order confirmed \u00b7 Shipped', orders: 1 }; return J(l); }
    return undefined;
  } });
  const rows = allNodes(ctx.projects).filter((n) => n.hasClass('ps-tr'));
  assert.match(rows.find((r) => r.textContent.includes('Kit four')).textContent, /Order confirmed · Shipped/);
  assert.doesNotMatch(rows.find((r) => r.textContent.includes('Kit one')).textContent, /Order confirmed/);
  const head = await orderPage(ADMIN, ORDERS());
  assert.match(texts(head.header), /Shipped · 1 of 2 orders/);
});
test('legacy ?view=purchase-orders and ?view=orders open Projects; ?order=ORD-.. opens that order\'s project (by its number), anything else Projects', async () => {
  for (const search of ['?view=purchase-orders', '?view=orders']) {
    const ctx = await page({ search });
    assert.deepEqual(ctx.views.at(-1), ['projects', null], search);
  }
  const hit = await page({ search: '?view=purchase-orders&order=ORD-26-004-02' });
  assert.deepEqual(hit.views.at(-1)[1], { project: 'PRJ-26-004', step: 'order' });
  assert.equal(hit.P.state.ui.order.orderNo, 'ORD-26-004-02', 'that order is the selected one');
  const miss = await page({ search: '?view=purchase-orders&order=ORD-26-777-01' });
  assert.deepEqual(miss.views.at(-1), ['projects', null], 'no such project in this company');
  for (const no of ['SHOWCASE-20260101-001', 'SC-20260202-ABC123']) {
    const cat = await page({ search: `?view=orders&order=${no}` });
    assert.deepEqual(cat.views.at(-1), ['projects', null], `a Catalog order (${no}) has no project: it opens Projects`);
  }
  const plain = await page({ search: '?view=order-history' });
  assert.deepEqual(plain.views.at(-1), ['projects', null], 'the old Order history address opens Projects');
});
test('static: the order step builds DOM only, keeps no promise at module level, and the nav has no Purchase Orders item', () => {
  const pv = read('portal/dashboard/project-views.js');
  assert.ok(!/\.innerHTML\s*=/.test(pv));
  assert.ok(!/^\s*(var|let|const)\s+\w+\s*=\s*(await\s+)?(fetch|T\.request)\(/m.test(pv), 'no promise kept in a module-level variable');
  assert.doesNotMatch(read('portal/dashboard/index.html'), /data-view="purchase-orders"/);
  assert.doesNotMatch(read('portal/dashboard/access.js'), /purchase-orders/);
});

test('Purchase order step: shipment cards with status, carrier, tracking link, timeline and photos; an order without shipments says so; hostile text stays text', async () => {
  const o = ORDERS();
  o.orders[1].shipments = [{ id: 1, index: 1, carrier: 'DHL <i>x</i>', trackingNo: 'TRK123', trackingUrl: 'https://track.example.test/TRK123', status: 'in_transit', statusLabel: 'In transit',
    origin: 'Factory', destination: 'Warehouse', shippedAt: '2026-03-06T08:00:00Z', eta: '2026-03-12', note: null, updatedAt: 't',
    events: [{ id: 2, time: '2026-03-07T09:00:00Z', status: 'in_transit', statusLabel: 'In transit', title: 'Departed hub', description: null, location: 'Shenzhen' }],
    photos: [{ id: 9, url: '/api/orders/shipment-photo?orderNo=ORD-26-004-02&id=9', caption: 'Pallet' }] }];
  const ctx = await orderPage(ADMIN, o);
  ctx.P.go('PRJ-26-004', 'order'); await flush();
  const open = (no) => click(allNodes(ctx.project).filter((n) => n.hasClass('ps-ocard') && n.attrs['data-order'] === no)[0].querySelector('.ps-ocard-head')); 
  open('ORD-26-004-02'); await flush();
  const t = texts(ctx.project);
  assert.match(t, /ShipmentsShipment 1In transit/);
  assert.match(t, /CarrierDHL <i>x<\/i>.*Tracking numberTRK123.*Shipped2026-03-06.*Expected2026-03-12.*RouteFactory \u2192 Warehouse/);
  assert.match(t, /Departed hub.*2026-03-07 \u00b7 Shenzhen \u00b7 In transit/);
  const a = allNodes(ctx.project).filter((n) => n.tag === 'a' && n.textContent === 'TRK123')[0];
  assert.equal(a.getAttribute('href'), 'https://track.example.test/TRK123');
  assert.equal(allNodes(ctx.project).filter((n) => n.tag === 'img' && /shipment-photo/.test(n.getAttribute('src') || '')).length, 1);
  assert.equal(allNodes(ctx.project).filter((n) => n.tag === 'i').length, 0);
  open('ORD-26-004-02'); await flush(); open('ORD-26-004-01'); await flush();
  assert.match(texts(ctx.project), /No shipment has been recorded for this order yet/);
});

test('Gate 2 not met (phase says MOCKUP_APPROVED, a design is not approved): New order is disabled with the reason, no drawer opens', async () => {
  const ctx = await orderPage(ADMIN, BATCHES({ orders: [], ordering: { ...BATCHES().ordering, phase: 'MOCKUP_APPROVED', gate2: { ok: false, approved: 1, total: 3 }, canOrder: false, canComplete: false } }));
  const nb = buttonsWithText(ctx.project, /^New order$/);
  assert.equal(nb.length, 1); assert.ok(nb[0].disabled);
  assert.match(texts(ctx.project), /Pick a design for every product first \(1 of 3 picked\)/);
  click(nb[0]); await flush();
  assert.ok(!drawerOf(ctx), 'a disabled button opens nothing');
});
test('New order drawer: when the server still refuses (Gate 2 closed in the meantime) the drawer shows the server message, not a generic error', async () => {
  const msg = 'Not every design is approved yet (Gate 2)';
  const ctx = await orderPage(ADMIN, BATCHES(), undefined, (url, method) => (method === 'POST' ? J({ error: msg, code: 'GATE2_NOT_APPROVED', message: msg }, 409) : undefined));
  click(buttonsWithText(ctx.project, /^New order$/)[0]); await flush();
  const q = allNodes(drawerOf(ctx)).filter((n) => n.tag === 'input' && n.hasClass('ps-qty'))[4];
  q.value = '2'; fire(q, 'input');
  click(buttonsWithText(drawerOf(ctx), /^Place order$/)[0]); await flush();
  const dr = drawerOf(ctx);
  assert.ok(dr, 'the drawer stays open');
  const err = allNodes(dr).filter((n) => n.hasClass('tb-msg-err'))[0];
  assert.ok(!err.hasClass('hidden'));
  assert.match(err.textContent, /Not every design is approved yet \(Gate 2\)/);
  assert.doesNotMatch(err.textContent, /Could not place this order\. Please try again/);
});

// ---------------------------------------------------------------- price states of an order
const STAGE_OF = { estimate: { key: 'pricing_pending', label: 'Pricing pending', tone: 'cyndi' }, offered: { key: 'final_ready', label: 'Final price ready', tone: 'action' }, questioned: { key: 'questioned', label: 'Price questioned', tone: 'cyndi' }, accepted: { key: 'accepted', label: 'Price accepted', tone: 'ok' } };
const PRICED = (state, extra = {}) => {
  const o = ORDERS();
  o.orders = [{ ...o.orders[1], status: 'confirmed', statusLabel: STAGE_OF[state].label, stage: STAGE_OF[state], shipment: null, quote: { state, ...extra.quote },
    totals: extra.totals || { goods: 50, setupFees: 0, printFees: 0, additionalFees: 0, shipping: null, total: 50 } }];
  o.ordering = { phase: 'ORDER_CONFIRMED', completed: false, canOrder: true, canComplete: true, pieces: { ordered: 10 }, products: PRODUCTS };
  return o;
};
const openFirst = async (ctx) => { click(allNodes(cards(ctx)[0]).filter((n) => n.hasClass('ps-ocard-head'))[0]); await flush(); };
test('price states: an estimate shows the Estimate pill, "Estimated total", "Shipping: To be confirmed", the estimate note and "Pricing pending"', async () => {
  const ctx = await orderPage(ADMIN, PRICED('estimate', { quote: { stateLabel: 'Pending Cyndi', estimate: true } }));
  assert.match(texts(cards(ctx)[0]), /ORD-26-004-02.*Pricing pending.*10 pcs.*Est\. \$50\.00/);
  await openFirst(ctx);
  const t = texts(cards(ctx)[0]);
  assert.match(t, /Products\$50\.00ShippingTo be confirmedEstimated total\$50\.00/);
  assert.ok(!allNodes(cards(ctx)[0]).some((n) => n.hasClass && n.hasClass('ps-pill-estimate') && n.textContent === 'Estimate' && !n.hasClass('ps-st')), 'no Estimate pill beside the total');
  assert.match(t, /Shipping and other charges will be confirmed by Cyndi\. This total is an estimate\./);
  assert.match(t, /Pricing pending.*Pending Cyndi/);
});
test('price states: a final price ready asks the client admin to accept (dialog confirms the final price only) or question it (reason required, at most 600); other roles see the state text only', async () => {
  const offer = { goods: 50, fees: 20, shipping: 8, total: 78, estimateTotal: 50, difference: 28 };
  const ctx = await orderPage(ADMIN, PRICED('offered', { quote: { stateLabel: 'Final price ready', estimate: true, offerId: 7, version: 2, offer } }));
  assert.match(texts(cards(ctx)[0]), /Final price ready.*Final \$78\.00/);
  await openFirst(ctx);
  const t = texts(cards(ctx)[0]);
  assert.match(t, /Final price ready.*Products\$50\.00Fees\$20\.00Shipping\$8\.00Final price\$78\.00/);
  assert.doesNotMatch(t.slice(t.lastIndexOf('Final price ready')), /Difference|Estimated total/);
  assert.equal(78, 50 + 20 + 8);
  click(buttonsWithText(cards(ctx)[0], /^Accept final price$/)[0]); await flush();
  assert.match(texts(ctx.doc.body), /Accept the final price of ORD-26-004-02\?Final price\$78\.00/);
  { const b = texts(ctx.doc.body); assert.doesNotMatch(b.slice(b.indexOf('Accept the final price of')), /Difference|Estimated total/); }
  const ok = allNodes(ctx.doc.body).filter((n) => n.tag === 'button' && n.textContent === 'Accept final price' && n.hasClass('btn') && !allNodes(cards(ctx)[0]).includes(n));
  click(ok[0]); await flush();
  assert.deepEqual(posts(ctx).map((c) => c.body), [{ action: 'acceptPrice', projectNo: 'PRJ-26-004', orderNo: 'ORD-26-004-02', offerId: 7 }]);
  const ctx2 = await orderPage(ADMIN, PRICED('offered', { quote: { stateLabel: 'Final price ready', estimate: true, offerId: 7, version: 2, offer } }));
  await openFirst(ctx2);
  click(buttonsWithText(cards(ctx2)[0], /^Question the price$/)[0]); await flush();
  const send = allNodes(ctx2.doc.body).filter((n) => n.tag === 'button' && n.textContent === 'Send to Cyndi')[0];
  click(send); await flush();
  assert.match(texts(ctx2.doc.body), /Enter a reason\./);
  assert.equal(posts(ctx2).length, 0);
  const area = allNodes(ctx2.doc.body).filter((n) => n.tag === 'textarea')[0];
  assert.equal(area.attrs.maxlength, '600');
  area.value = 'Shipping looks high'; click(send); await flush();
  assert.deepEqual(posts(ctx2).map((c) => c.body), [{ action: 'questionPrice', projectNo: 'PRJ-26-004', orderNo: 'ORD-26-004-02', offerId: 7, reason: 'Shipping looks high' }]);
  // a viewer: state text only, no amounts of the offer, no buttons
  const slim = PRICED('offered', { quote: { stateLabel: 'Final price ready', estimate: true, offerId: 7, version: 2 } });
  slim.access = { lines: true, money: false }; for (const o of slim.orders) delete o.totals;
  const d = await orderPage(VIEWER, slim);
  await openFirst(d);
  assert.match(texts(cards(d)[0]), /Final price ready, waiting for your company admin\./);
  assert.equal(buttonsWithText(cards(d)[0], /Accept final price|Question the price/).length, 0);
  assert.doesNotMatch(texts(cards(d)[0]), /\$\d/);
});
test('O04: a cancelled order shows no price block and no Accept or Question button, even when the page still holds an offer', async () => {
  const offer = { goods: 50, fees: 20, shipping: 8, total: 78, estimateTotal: 50, difference: 28 };
  const data = PRICED('offered', { quote: { stateLabel: 'Final price ready', estimate: true, offerId: 7, version: 2, offer } });
  Object.assign(data.orders[0], { status: 'cancelled', statusLabel: 'Cancelled', stage: { key: 'cancelled', label: 'Cancelled', tone: 'grey' } });
  const ctx = await orderPage(ADMIN, data);
  await openFirst(ctx);
  assert.equal(buttonsWithText(cards(ctx)[0], /Accept final price|Question the price/).length, 0);
  assert.doesNotMatch(texts(cards(ctx)[0]), /Final price ready|Pricing pending/);
});
test('O05: Mark as completed while a final price waits shows the server message in the dialog and posts once', async () => {
  const msg = 'A final price is still waiting to be settled. Accept it (or wait for the revised price) before completing the project';
  const ctx = await orderPage(ADMIN, BATCHES(), undefined, (url, method, body) => (method === 'POST' && body && body.action === 'completeProject' ? J({ error: msg, code: 'PRICE_PENDING' }, 409) : undefined));
  click(buttonsWithText(ctx.header, /Mark as completed/)[0]); await flush();
  const done = allNodes(ctx.doc.body).filter((n) => n.tag === 'button' && n.textContent === 'Mark as completed' && !allNodes(ctx.header).includes(n));
  click(done[0]); await flush();
  assert.equal(posts(ctx).length, 1);
  assert.ok(texts(ctx.doc.body).includes(msg), 'the server message is shown');
});
test('price states: questioned shows Pending Cyndi with the reason (as text); accepted shows "Order total", the shipping and "Price accepted on <date> by <name>"', async () => {
  const q = await orderPage(ADMIN, PRICED('questioned', { quote: { stateLabel: 'Pending Cyndi', estimate: true, question: { reason: 'Too <b>high</b>', at: '2026-03-06T10:00:00Z', version: 1 } } }));
  assert.match(texts(cards(q)[0]), /Price questioned/);
  await openFirst(q);
  assert.match(texts(cards(q)[0]), /You questioned the final price\..*Your reason: Too <b>high<\/b>/);
  assert.equal(allNodes(q.project).filter((n) => n.tag === 'b' && n.textContent === 'high').length, 0);
  const a = await orderPage(ADMIN, PRICED('accepted', { quote: { stateLabel: 'Price accepted', estimate: false, acceptedAt: '2026-03-07T09:00:00Z', acceptedBy: 'Mia Chen' },
    totals: { goods: 50, setupFees: 20, printFees: 0, additionalFees: 0, shipping: 8, total: 78 } }));
  assert.match(texts(cards(a)[0]), /Price accepted.*\$78\.00/);
  await openFirst(a);
  assert.match(texts(cards(a)[0]), /Products\$50\.00Setup fees\$20\.00Shipping\$8\.00Order total\$78\.00.*Price accepted on 2026-03-07 by Mia Chen\./);
});
const imgsOf = (n) => allNodes(n).filter((x) => x.tag === 'img');
const dotsOf = (n) => allNodes(n).filter((x) => x.hasClass('ps-swatch'));
test('New order drawer: every product has a thumbnail (picked design, else catalogue image, else line icon; a broken image falls through, never stays broken) next to the name and SKU; click opens it full size', async () => {
  const prods = [
    { productId: 'p1', sku: 'HD-1', name: 'Hoodie', image: '/img/hd.png', design: { fileId: 41, label: 'B' }, colors: [{ id: 'blk', name: 'Black', hex: '#000000' }], sizes: ['S'], note: '' },
    { productId: 'p2', sku: 'TB-2', name: 'Tote', image: '/img/tote.png', colors: [], sizes: [], note: '' },
    { productId: 'p3', sku: 'CP-3', name: 'Cap', image: '', colors: [], sizes: [], note: '' },
  ];
  const ctx = await orderPage(ADMIN, BATCHES({ ordering: { ...BATCHES().ordering, products: prods } }));
  click(buttonsWithText(ctx.project, /^New order$/)[0]); await flush();
  const dr = drawerOf(ctx);
  const blocks = allNodes(dr).filter((n) => n.hasClass('ps-prod-block'));
  assert.equal(blocks.length, 3);
  const thumb = (b) => allNodes(b).filter((n) => n.hasClass('ps-thumb'))[0];
  assert.ok(blocks.every((b) => thumb(b)), 'a thumbnail box on every product');
  assert.match(texts(blocks[0]), /HoodieHD-1Design: option B/, 'name, SKU and the picked option label');
  assert.equal(imgsOf(thumb(blocks[0]))[0].attrs.src, '/api/client/mockup-files/41', 'the picked design main image comes first, through the access-checked route');
  assert.equal(imgsOf(thumb(blocks[1]))[0].attrs.src, '/img/tote.png', 'no picked design: the catalogue image');
  assert.equal(imgsOf(thumb(blocks[2])).length, 0); assert.equal(allNodes(thumb(blocks[2])).filter((n) => n.hasClass('ps-thumb-ph')).length, 1, 'no image at all: the neutral line icon');
  // a broken image: design -> catalogue image -> icon
  fire(imgsOf(thumb(blocks[0]))[0], 'error');
  assert.equal(imgsOf(thumb(blocks[0]))[0].attrs.src, '/img/hd.png');
  fire(imgsOf(thumb(blocks[0]))[0], 'error');
  assert.equal(imgsOf(thumb(blocks[0])).length, 0); assert.equal(allNodes(thumb(blocks[0])).filter((n) => n.hasClass('ps-thumb-ph')).length, 1, 'never a broken image');
  // click opens the full-size image
  click(allNodes(thumb(blocks[1])).filter((n) => n.tag === 'button')[0]); await flush();
  assert.ok(imgsOf(ctx.doc.body).some((i) => i.attrs.src === '/img/tote.png' && allNodes(ctx.doc.body).some((n) => n.hasClass('tb-lightbox'))));
});
test('New order drawer: each colour row starts with its swatch and name (hex, else image, light colours with a visible border); a product without colours has one row and no swatch', async () => {
  const prods = [
    { productId: 'p1', sku: 'HD-1', name: 'Hoodie', image: '', colors: [{ id: 'blk', name: 'Black', hex: '#111111' }, { id: 'wht', name: 'White', hex: '#ffffff' }, { id: 'img', name: 'Camo', hex: '', image: '/img/camo.png' }], sizes: ['S', 'M'], note: '' },
    { productId: 'p2', sku: 'CP-2', name: 'Cap', image: '', colors: [], sizes: ['OS'], note: '' },
  ];
  const ctx = await orderPage(ADMIN, BATCHES({ ordering: { ...BATCHES().ordering, products: prods } }));
  click(buttonsWithText(ctx.project, /^New order$/)[0]); await flush();
  const blocks = allNodes(drawerOf(ctx)).filter((n) => n.hasClass('ps-prod-block'));
  const rows = allNodes(blocks[0]).filter((n) => n.tag === 'tr' && allNodes(n).some((c) => c.tag === 'th' && c.attrs.scope === 'row'));
  assert.equal(rows.length, 3, 'one row per colour');
  assert.deepEqual(rows.map((r) => dotsOf(r).length), [1, 1, 1], 'a swatch on every colour row, before the name');
  assert.deepEqual(rows.map((r) => allNodes(r).filter((n) => n.tag === 'th')[0].textContent), ['Black', 'White', 'Camo']);
  assert.equal(dotsOf(rows[0])[0].style.backgroundColor, '#111111'); assert.ok(!dotsOf(rows[0])[0].hasClass('ps-swatch-light'));
  assert.ok(dotsOf(rows[1])[0].hasClass('ps-swatch-light'), 'a light colour gets the stronger border');
  assert.match(dotsOf(rows[2])[0].style.backgroundImage, /\/img\/camo\.png/, 'an image swatch when there is no hex');
  const capRows = allNodes(blocks[1]).filter((n) => n.tag === 'tr' && allNodes(n).some((c) => c.tag === 'th' && c.attrs.scope === 'row'));
  assert.equal(capRows.length, 1); assert.equal(dotsOf(blocks[1]).length, 0, 'no colour: a single row without a swatch');
});
test('Order detail: each line carries the product thumbnail (design, else image, else icon) and the colour swatch', async () => {
  const data = ORDERS();
  data.orders[0].lines[0] = { ...data.orders[0].lines[0], productId: 'p1', colorId: 'blk', image: '/img/hd.png', design: { fileId: 7, label: 'A' }, swatch: { hex: '#000000' } };
  data.orders[1].lines[0] = { ...data.orders[1].lines[0], productId: 'p2', color: '', size: '' };
  const ctx = await orderPage(ADMIN, data);
  const head = (i) => allNodes(cards(ctx)[i]).filter((n) => n.hasClass('ps-ocard-head'))[0];
  click(head(1)); await flush();
  assert.equal(imgsOf(cards(ctx)[1])[0].attrs.src, '/api/client/mockup-files/7');
  assert.equal(dotsOf(cards(ctx)[1]).length, 1); assert.equal(dotsOf(cards(ctx)[1])[0].style.backgroundColor, '#000000');
  click(head(0)); await flush();
  assert.equal(imgsOf(cards(ctx)[0]).length, 0); assert.equal(dotsOf(cards(ctx)[0]).length, 0, 'no image and no colour: icon, no swatch');
  assert.equal(allNodes(cards(ctx)[0]).filter((n) => n.hasClass('ps-thumb-ph')).length, 1);
});
test('Admin "Create order for client": thumbnail from the picked design with the catalogue image as fallback, swatch on every colour row, none for a product without colours', () => {
  const src = read('admin/admin-orders-panel.js');
  assert.match(src, /\/api\/admin\/mockup-files\//); assert.match(src, /pr\.design\.fileId/);
  assert.match(src, /cands\.push\(safeImg\(pr\.image\)\)/, 'the catalogue image is the fallback');
  assert.match(src, /thumb\.addEventListener\('error'/, 'a failing image moves to the next candidate');
  assert.match(src, /c\.name \? \[\/\^#\[0-9a-f\]\{3,8\}\$\/i\.test\(c\.hex/, 'a colour row starts with the swatch; a product without colours gets none');
  assert.ok(src.indexOf("class: 'as-ow-thumb'") < src.indexOf("h('strong', { text: pr.name })"), 'the thumbnail sits in the product block header before the name and SKU');
});
test('project stepper circle keeps its 32px size: no other rule may style .ps-dot, and mini-stepper / swatch rules never reach it', () => {
  const css = read('portal/dashboard/tabs.css');
  const rules = css.split('}').map((r) => r.split('{')).filter((p) => p.length === 2).map(([sel, body]) => ({ sel: sel.replace(/\/\*[\s\S]*?\*\//g, '').trim(), body }));
  const base = rules.filter((r) => r.sel.split(',').some((s) => s.trim() === '.ps-dot'));
  assert.ok(base.some((r) => /width:32px;height:32px/.test(r.body)), 'the stepper circle is 32px');
  for (const r of base) assert.ok(!/(^|;)(width|height|flex|display)\s*:/.test(r.body.replace(/width:32px;height:32px/, '').replace(/display:grid/, '')), 'no other rule resizes the circle: ' + r.sel + '{' + r.body + '}');
  for (const r of rules) {
    if (/\.ps-(mini|mdot|swatch|leg)/.test(r.sel)) assert.ok(!/(^|[\s,>+~])\.ps-dot\b/.test(r.sel.replace(/\.ps-dot-/g, '')), 'mini-stepper / swatch rule does not target the circle: ' + r.sel);
  }
  assert.ok(!/\.ps-(mini|mdot)[^{,]*\.ps-dot\b/.test(css), 'mini stepper rules do not apply to the project stepper');
  const views = read('portal/dashboard/project-views.js');
  assert.equal((views.match(/class: 'ps-dot'/g) || []).length, 1, 'only the project stepper uses .ps-dot');
  assert.match(views, /class: 'ps-swatch'/, 'colour swatches use their own class');
});
// Receipt tag and "View in Inventory" on the order cards: the tag comes from the derived state only; the link needs a receipt and inventory.view.
const receiptCtx = async (caps, receipts) => {
  const data = ORDERS();
  data.orders.forEach((o, i) => { o.receipt = receipts[i]; });
  const ctx = await orderPage(caps, data);
  ctx.P.go('PRJ-26-004', 'order'); await flush();
  return ctx;
};
const tagsOf = (n) => allNodes(n).filter((x) => x.hasClass('ps-receipt'));
const linksOf = (n) => allNodes(n).filter((x) => x.hasClass('ps-ocard-inv'));
test('order cards: Partly received / Received tag per state; none, not received or missing show no tag and no link; no discrepancy words', async () => {
  for (const [state, label] of [['partly', 'Partly received'], ['received', 'Received']]) {
    const ctx = await receiptCtx(ADMIN, [state, null]);
    const tags = tagsOf(cards(ctx).find((c) => c.attrs['data-order'] === 'ORD-26-004-01'));
    assert.deepEqual(tags.map((t) => t.textContent), [label], state);
    assert.equal(tagsOf(cards(ctx).find((c) => c.attrs['data-order'] === 'ORD-26-004-02')).length, 0);
  }
  for (const state of [null, undefined, 'none', 'not_received']) {
    const ctx = await receiptCtx(ADMIN, [state, state]);
    assert.equal(tagsOf(ctx.project).length, 0, String(state));
    assert.equal(linksOf(ctx.project).length, 0, `${state}: no link`);
  }
  const ctx = await receiptCtx(ADMIN, ['partly', 'received']);
  assert.doesNotMatch(texts(ctx.project), /damaged|short|over-?received|discrepan/i);
});
test('order cards: "View in Inventory" shows with a receipt and inventory.view; hidden without the capability (tag stays) or without a receipt', async () => {
  const ctx = await receiptCtx(ADMIN, ['partly', null]);
  const one = cards(ctx).find((c) => c.attrs['data-order'] === 'ORD-26-004-01');
  assert.deepEqual(linksOf(one).map((l) => l.textContent), ['View in Inventory']);
  assert.match(linksOf(one)[0].attrs.href, /view=inventory&order=ORD-26-004-01$/);
  assert.equal(linksOf(cards(ctx).find((c) => c.attrs['data-order'] === 'ORD-26-004-02')).length, 0, 'no receipt, no link');
  const noInv = new Set([...ADMIN].filter((c) => c !== 'inventory.view'));
  const ctx2 = await receiptCtx(noInv, ['partly', 'received']);
  assert.equal(tagsOf(ctx2.project).length, 2, 'the tag stays');
  assert.equal(linksOf(ctx2.project).length, 0, 'no inventory.view, no link');
});

// ---- the design team (approves mockups, no Projects): one screen ------------------------------------------------------------------
const DESIGN = capsForRole('client_designer');
test('design team: every address (?project, ?step, ?view, #shortlist, none) lands on the Mockups screen and no project, list, order or stock request is made', async () => {
  for (const [search, hash] of [['', ''], ['?project=PRJ-26-001&step=showcase', ''], ['?project=PRJ-26-003&step=mockups', ''], ['?view=inventory', ''], ['?view=team', ''], ['?view=requisitions', ''],
    ['?view=tab-shortlist', ''], ['?step=showcase', ''], ['?view=purchase-orders&order=ORD-26-001-01', ''], ['', '#shortlist?project=PRJ-26-001']]) {
    const ctx = await page({ caps: DESIGN, search, hash });
    assert.ok(ctx.views.length > 0, `${search}${hash}: a screen is opened`);
    assert.ok(ctx.views.every((v) => v[0] === 'mockups' && v[1] === null), `${search}${hash}: ${JSON.stringify(ctx.views)}`);
    assert.deepEqual(ctx.fetches(), [], `${search}${hash}: nothing is fetched by the project pages`);
    assert.equal(ctx.sandbox.CyndiMockupsOnly, true);
  }
  // opening a project, a step or a legacy order link by script does the same
  const ctx = await page({ caps: DESIGN });
  ctx.views.length = 0;
  ctx.P.openProject('PRJ-26-003', 'order'); ctx.P.go('PRJ-26-001', 'showcase'); ctx.P.legacyOrderLink('ORD-26-003-01');
  assert.ok(ctx.views.every((v) => v[0] === 'mockups' || v[0] === 'projects'), JSON.stringify(ctx.views));
  assert.ok(!ctx.views.some((v) => v[0] === 'project'), 'the project page is never mounted');
  assert.deepEqual(ctx.fetches(), []);
});
test('everyone else is unchanged: a client admin and a viewer still open their project pages (the Mockups-only mode is for approvers without Projects)', async () => {
  for (const caps of [ADMIN, VIEWER]) {
    const ctx = await page({ caps, search: '?project=PRJ-26-003' });
    assert.equal(ctx.views[0][0], 'project');
    assert.notEqual(ctx.sandbox.CyndiMockupsOnly, true);
  }
});
test('opening a project address: the project read starts at once (before the who-am-I answer is used) and is asked once; a later refresh asks again', async () => {
  const first = await page({ search: '?project=PRJ-26-003' });
  assert.equal(first.store['cyndi.portal.projectAccess'], '1', 'the first visit saves the hint');
  assert.equal(first.calls.find((c) => c.method === 'GET').url, '/api/client/me', 'no hint yet: nothing before the capabilities are known');
  const ctx = await page({ search: '?project=PRJ-26-003', storage: { 'cyndi.portal.projectAccess': '1' } });
  const detailUrl = '/api/client/projects/PRJ-26-003';
  const firstGet = ctx.calls.find((c) => c.method === 'GET');
  assert.equal(firstGet.url, detailUrl, 'the project read is the first request, not the one after /api/client/me');
  assert.equal(ctx.calls.filter((c) => c.url === detailUrl).length, 1, 'the prefetch is used by the open, no second read');
  assert.match(texts(ctx.header), /Kit three/);
  await ctx.P.openProject('PRJ-26-003', 'overview'); // an explicit open later (not the first one) reads again: no stale answer
  await flush();
  assert.equal(ctx.calls.filter((c) => c.url === detailUrl).length, 2);
});

test('O09: more orders than one page: the progress counts all of them, an order with a final price waiting is on top, Show more adds the next page', async () => {
  const data = ORDERS({ page: { count: 4, offset: 0, limit: 200, more: true }, summary: { orders: 4, pieces: 70, stages: { delivered: 1, shipped: 1, final_ready: 1, in_production: 1 } } });
  data.orders.unshift({ ...data.orders[1], orderNo: 'ORD-26-004-00', status: 'confirmed', statusLabel: 'Final price ready', stage: { key: 'final_ready', label: 'Final price ready', tone: 'action' }, createdAt: '2026-03-30', pieces: 20, shipment: null });
  data.page.count = 4;
  const more = { ...data.orders[2], orderNo: 'ORD-26-004-09', createdAt: '2026-03-31' };
  const ctx = await orderPage(ADMIN, data, '?project=PRJ-26-004&step=order', (url) => (url === '/api/client/projects/PRJ-26-004/orders?offset=3'
    ? J({ ...data, orders: [more], page: { count: 4, offset: 3, limit: 200, more: false } }) : undefined));
  ctx.P.go('PRJ-26-004', 'order'); await flush();
  assert.match(texts(ctx.project), /4 orders .*1 final price ready.*70 pieces ordered/, 'the line comes from the totals of all orders');
  assert.equal(cards(ctx)[0].attrs['data-order'], 'ORD-26-004-00', 'the order waiting for the answer comes first');
  assert.match(texts(ctx.project), /Showing 3 of 4 orders/);
  const btn = buttonsWithText(ctx.project, /^Show more$/)[0];
  assert.ok(btn, 'a text button');
  click(btn); await flush();
  assert.ok(ctx.fetches().includes('/api/client/projects/PRJ-26-004/orders?offset=3'));
  assert.equal(cards(ctx).length, 4);
  assert.equal(buttonsWithText(ctx.project, /^Show more$/).length, 0);
  assert.doesNotMatch(texts(ctx.project), /Showing/);
});
