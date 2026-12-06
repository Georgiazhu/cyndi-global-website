// "Waiting for Cyndi" / "Action needed" states of the client Portal: greyed mockup cards, the Projects-tab status line and the greyed Shortlist card.
// There is no browser here: the real portal scripts run in node:vm against tests/helpers/tabs-dom-stub.mjs. Server refusals are tested in
// tests/mockup-endpoints.test.mjs, the Shortlist list rule in tests/selection.test.mjs.
// Run: node --test tests/waiting-states.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { boot, flush, click, allNodes, buttonsWithText } from './helpers/tabs-dom-stub.mjs';
import { loadDashboard } from '../functions/_lib/dashboard.js';
import { mockupIds } from './helpers/mockup-fixture.mjs';
import { httpWorld } from './helpers/mockup-http-fixture.mjs';
const PUBLIC = new URL('../product-showcase/public/', import.meta.url);
const CAPS = ['catalog.view', 'price.view', 'shortlist.view', 'selection.edit', 'selection.confirm', 'mockup.view', 'mockup.comment', 'asset.upload', 'mockup.approve'];
const J = (json, status = 200) => ({ status, json });
const HASH = 'a'.repeat(64);
const mk = (extra = {}) => ({
  id: 11, productId: 'p1', productName: 'Hoodie', sku: 'CW-HOOD-01', image: '/img/hood.png', status: 'submitted', round: 1, submittedAt: '2026-11-24T10:05', contentHash: HASH, linesChanged: false,
  lines: [{ colorName: 'Black', size: 'M', qty: 60 }], files: [{ id: 101, label: 'Chest logo', contentType: 'image/png', size: 2048, round: 1 }], latestFile: { id: 101, label: 'Chest logo', contentType: 'image/png', round: 1 },
  comments: [], decision: null, ...extra,
});
const todo = (extra = {}) => mk({ status: 'todo', round: 0, submittedAt: null, contentHash: null, files: [], latestFile: null, ...extra });
const returned = (extra = {}) => mk({
  status: 'returned', contentHash: null,
  comments: [{ id: 5, author: 'Fei', side: 'client', at: '2026-11-25T09:00', body: 'Logo is too small', kind: 'return', images: [{ id: 77, contentType: 'image/png', position: 1 }] }, { id: 4, author: 'Cyndi', side: 'cyndi', at: '2026-11-24T10:06', body: 'First round' }],
  decision: { by: 'Fei', at: '2026-11-25T09:00', reason: 'Logo is too small', images: [{ id: 77, contentType: 'image/png', position: 1 }] }, ...extra,
});
const group = (mockups, extra = {}) => ({
  project: { projectNo: 'PRJ-26-002', name: 'Summit', phase: 'SELECTION_CONFIRMED' }, selectionStatus: 'confirmed', selectionConfirmed: true, selectionOpen: false,
  progress: { ready: mockups.filter((m) => m.status !== 'todo').length, total: mockups.length }, mockups, removed: [], assets: [], ...extra,
});
async function portal({ open, mockups, shortlist, caps = CAPS }) {
  const routes = (url) => {
    const p = url.split('?')[0];
    if (p === '/api/client/me') return J({ capabilities: caps, role: 'x', user: {}, client: {} });
    if (p === '/api/client/mockups') return J(mockups);
    if (p === '/api/client/shortlist') return J(shortlist);
    return undefined;
  };
  const ctx = boot({ routes });
  ctx.T.bootstrap();
  await flush();
  ctx.T.modules[open].show();
  await flush();
  ctx.section = open === 'mockups' ? ctx.nodes.secMock : ctx.nodes.secShort;
  return ctx;
}
const panes = (ctx) => allNodes(ctx.section).filter((n) => n.hasClass && (n.hasClass('mw-preview') || n.hasClass('mw-panel')));
const noActions = (n) => !buttonsWithText(n, /^Approve$|^Request changes$|^Post comment$/).length && !allNodes(n).some((x) => x.tag === 'textarea');
// ---------------------------------------------------------------- Mockups tab
test('Mockups tab: a todo mockup is a greyed read-only workspace "Waiting for Cyndi: first design in progress", product info stays', async () => {
  const c = await portal({ open: 'mockups', mockups: { groups: [group([todo()])] } });
  const [preview, panel] = panes(c);
  assert.ok(preview.hasClass('tb-waiting') && panel.hasClass('tb-waiting'), 'shared waiting class on both panes');
  assert.match(c.section.textContent, /Pending Cyndi \(1\)/); assert.match(c.section.querySelector('.mw-isub').textContent, /Cyndi is making the first design/);
  assert.match(panel.textContent, /Waiting for Cyndi: first design in progress/);
  assert.match(preview.textContent, /Hoodie/); assert.match(preview.textContent, /CW-HOOD-01/);
  assert.ok(noActions(panel) && noActions(preview), 'no Approve / Request changes buttons and no comment box');
  assert.ok(!c.section.textContent.includes('waiting for your approval'), 'a todo card does not count as waiting for the client');
});
test('Mockups tab: a returned mockup is greyed "Waiting for Cyndi: revising after your feedback", reason, images and comments stay readable, no actions', async () => {
  const c = await portal({ open: 'mockups', mockups: { groups: [group([returned()])] } });
  const [preview, panel] = panes(c);
  assert.ok(preview.hasClass('tb-waiting') && panel.hasClass('tb-waiting'));
  assert.match(c.section.textContent, /Pending Cyndi \(1\)/); assert.match(c.section.querySelector('.mw-isub').textContent, /Cyndi is revising after your feedback/);
  assert.match(panel.textContent, /Waiting for Cyndi: revising after your feedback/);
  assert.match(panel.textContent, /Logo is too small/); assert.match(c.section.querySelector('.mw-comments').textContent, /First round/);
  assert.ok(allNodes(panel).some((n) => n.tag === 'img' && /\/api\/client\/mockup-files\/77\?kind=comment/.test(n.attrs.src || '')), 'the return images are still shown');
  assert.ok(allNodes(preview).some((n) => n.tag === 'img' && n.attrs.src === '/api/client/mockup-files/101'), 'the latest design preview stays');
  assert.ok(noActions(panel) && noActions(preview));
  assert.match(c.section.querySelector('.mw-comments').textContent, /Comments are paused/);
});
test('Mockups tab: a submitted mockup is NOT greyed and keeps Approve / Request changes; the "waiting for your approval" count only counts submitted ones', async () => {
  const c = await portal({ open: 'mockups', mockups: { groups: [group([todo({ id: 10 }), returned({ id: 12 }), mk({ id: 13 })])], counts: { toReview: 1 } } });
  assert.deepEqual(panes(c).map((n) => n.hasClass('tb-waiting')), [false, false], 'the first pending product opens, not greyed');
  assert.ok(buttonsWithText(c.section, /^Approve$/).length && buttonsWithText(c.section, /^Request changes$/).length);
  assert.deepEqual(c.section.querySelectorAll('.mw-gh').map((t) => t.textContent), ['Action needed (1)', 'Pending Cyndi (2)']);
  const rows = c.section.querySelectorAll('.mw-item');
  click(rows[1]);
  assert.deepEqual(panes(c).map((n) => n.hasClass('tb-waiting')), [true, true], 'todo / returned: greyed');
  click(c.section.querySelectorAll('.mw-item')[2]);
  assert.deepEqual(panes(c).map((n) => n.hasClass('tb-waiting')), [true, true], 'returned / todo: greyed');
  assert.match(c.section.textContent, /1 mockup waiting for your approval\./);
});
// ---------------------------------------------------------------- Projects tab mapping
test('Projects tab: projectTurn maps phase and mockup statuses to "Action needed" / "Waiting for Cyndi"; closed projects say nothing', async () => {
  const c = await portal({ open: 'mockups', mockups: { groups: [] } });
  const turn = (p) => { const t = c.T.projectTurn(p); return t ? t.kind + ':' + t.text : null; };
  assert.equal(turn({ phase: 'BRIEF' }), 'wait:Waiting for Cyndi: preparing the project Showcase');
  assert.equal(turn({ phase: 'SHOWCASE', showcasePublished: false }), 'wait:Waiting for Cyndi: preparing the project Showcase');
  assert.equal(turn({ phase: 'SHOWCASE', showcasePublished: true, sheetStatus: null }), 'your:Action needed: pick products for your Shortlist');
  assert.equal(turn({ phase: 'SHOWCASE', showcasePublished: true, sheetStatus: 'draft', sheetLines: 0 }), 'your:Action needed: pick products for your Shortlist');
  assert.equal(turn({ phase: 'SHOWCASE', showcasePublished: true, sheetStatus: 'draft', sheetLines: 3 }), 'your:Action needed: confirm your Shortlist');
  assert.equal(turn({ phase: 'SELECTION_CONFIRMED', sheetStatus: 'confirmed', mockupCounts: { todo: 2 } }), 'wait:Waiting for Cyndi: first designs');
  assert.equal(turn({ phase: 'SELECTION_CONFIRMED', sheetStatus: 'confirmed', mockupCounts: { returned: 1, approved: 1 } }), 'wait:Waiting for Cyndi: revisions after your feedback');
  assert.equal(turn({ phase: 'SELECTION_CONFIRMED', sheetStatus: 'confirmed', mockupCounts: { submitted: 2, todo: 1 } }), 'your:Action needed: review 2 mockups');
  assert.equal(turn({ phase: 'SELECTION_CONFIRMED', sheetStatus: 'confirmed', mockupCounts: { submitted: 1 } }), 'your:Action needed: review 1 mockup');
  assert.equal(turn({ phase: 'SELECTION_CONFIRMED', sheetStatus: 'draft' }), 'your:Action needed: confirm your Shortlist again');
  assert.equal(turn({ phase: 'MOCKUP_APPROVED' }), 'your:Action needed: create a purchase order');
  assert.equal(turn({ phase: 'COMPLETED', done: true }), null);
  assert.equal(turn({ phase: 'SHOWCASE', closed: true, done: true }), null, 'closed projects keep their Closed badge');
  assert.equal(turn({}), null);
});
test('Portal page: the project pages draw the waiting state with the shared greyed classes; scripts stay cache-busted', () => {
  const page = readFileSync(new URL('portal/dashboard/index.html', PUBLIC), 'utf8');
  for (const f of ['tabs-common.js', 'project-views.js', 'item-views.js', 'shortlist-tab.js', 'mockups-tab.js', 'team-tab.js']) assert.match(page, new RegExp(`/portal/dashboard/${f.replace('.', '\\.')}\\?v=\\w+"`), f);
  assert.match(page, /tabs\.css\?v=\w+/);
  const css = readFileSync(new URL('portal/dashboard/tabs.css', PUBLIC), 'utf8');
  assert.match(css, /\.tb-waiting\{opacity/);
  assert.match(css, /\.ps-waiting,\.ps-locked,\.ps-unavailable\{cursor:default/);
  assert.match(readFileSync(new URL('portal/dashboard/project-views.js', PUBLIC), 'utf8'), /class: 'tb-waiting ps-wait'/);
});
// ---------------------------------------------------------------- Shortlist tab
const proj = (extra = {}) => ({ projectNo: 'PRJ-26-007', title: 'Spring kit', phase: 'BRIEF', createdBy: 'Mia', showcase: null, sheet: null, awaitingShowcase: true, ...extra });
test('Shortlist tab: a project waiting for the Showcase list is listed as a greyed card with no add or edit actions', async () => {
  const c = await portal({ open: 'shortlist', shortlist: { projects: [proj()] } });
  const txt = c.section.textContent;
  assert.match(txt, /Spring kit/);
  assert.match(txt, /Waiting for Cyndi: preparing the products for this project/);
  assert.ok(allNodes(c.section).some((n) => n.hasClass && n.hasClass('tb-waiting')));
  assert.ok(!buttonsWithText(c.section, /Pick|Add|Confirm|Save/i).length, 'no actions on the waiting card');
});
test('Shortlist tab: a project with a published list and no sheet is not the waiting card', async () => {
  const c = await portal({ open: 'shortlist', shortlist: { projects: [proj({ awaitingShowcase: false, phase: 'SHOWCASE', showcase: { status: 'published' } })] } });
  assert.ok(!/Waiting for Cyndi/.test(c.section.textContent));
  assert.match(c.section.textContent, /No products yet/);
});
// ---------------------------------------------------------------- dashboard data behind the Projects status line
test('dashboard: every project carries phase, sheet status, whether the Showcase list is published and the mockup counts', async () => {
  const w = await httpWorld();
  const ids = mockupIds(w);
  assert.ok(ids.p1);
  const dash = await loadDashboard(w.db, { id: 'u1', email: 'a@example.test' }, { clientId: 7, caps: new Set(CAPS) });
  const p = dash.projects.find((x) => x.id === w.projectNo);
  assert.equal(p.phase, 'SELECTION_CONFIRMED');
  assert.equal(p.sheetStatus, 'confirmed');
  assert.equal(p.mockupCounts.todo, 3);
  assert.equal(typeof p.showcasePublished, 'boolean');
  const noMockups = await loadDashboard(w.db, { id: 'u1', email: 'a@example.test' }, { clientId: 7, caps: new Set(['shortlist.view']) });
  assert.deepEqual(noMockups.projects.find((x) => x.id === w.projectNo).mockupCounts, {}, 'mockup counts need mockup.view');
});
