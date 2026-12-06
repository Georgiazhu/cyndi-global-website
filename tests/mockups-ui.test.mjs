// Phase P3 of the Mockup step: the Portal Mockups tab and the Cyndi admin Mockups tab, to do list and nav badge, wired to the real
// endpoints (tests/mockup-endpoints.test.mjs covers the server). There is no browser here: the real scripts run in node:vm against the tiny DOM
// of tests/helpers/tabs-dom-stub.mjs with a scripted fetch..
// Run: node --test tests/mockups-ui.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { boot, click, fire, flush, html, allNodes, buttonsWithText, src } from './helpers/tabs-dom-stub.mjs';

const stripComments = (c) => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1');
const PUBLIC = new URL('../product-showcase/public/', import.meta.url);
const CAPS = {
  admin: ['catalog.view', 'price.view', 'shortlist.view', 'selection.edit', 'selection.confirm', 'mockup.view', 'mockup.comment', 'asset.upload', 'mockup.approve'],
  designer: ['catalog.view', 'shortlist.view', 'mockup.view', 'mockup.comment', 'asset.upload'],
};

const latestOf = (files) => { const f = files.filter((x) => x.round != null).sort((a, b) => b.round - a.round || a.id - b.id)[0]; return f ? { id: f.id, label: f.label, contentType: f.contentType, round: f.round, createdAt: f.createdAt || null } : null; };
const withLatest = (m) => ({ ...m, latestFile: latestOf(m.files) });
const J = (json, status = 200) => ({ status, json });
const ME = (caps) => J({ capabilities: caps, role: 'x', user: {}, client: {} });
const HASH = 'a'.repeat(64);
const EVIL = '<img src=x onerror=alert(1)>';

// ---------------------------------------------------------------- Portal: Mockups tab
const card = (extra = {}) => withLatest({
  id: 11, productId: 'p1', productName: 'Hoodie', sku: 'CW-HOOD-01', status: 'submitted', round: 1, submittedAt: '2026-11-24T10:05', contentHash: HASH, linesChanged: false,
  lines: [{ note: 'Left chest logo' }], files: [{ id: 101, label: 'Chest logo', contentType: 'image/png', size: 2048, round: 1 }], comments: [], decision: null, ...extra,
});
const group = (mockups, extra = {}) => ({
  project: { projectNo: 'PRJ-26-002', name: 'Summit', phase: 'SELECTION_CONFIRMED', ...(extra.project || {}) }, selectionStatus: 'confirmed', selectionConfirmed: true, selectionOpen: false,
  progress: { ready: mockups.length, total: mockups.length }, mockups, removed: [], assets: [], ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'project')),
});
async function portal({ caps = CAPS.admin, groups, body, search = '', extra } = {}) {
  const routes = (url, method, b) => {
    const p = url.split('?')[0];
    if (p === '/api/client/me') return ME(caps);
    if (extra) { const r = extra(url, method, b); if (r) return r; }
    if (p === '/api/client/mockups') return body || J({ groups: typeof groups === 'function' ? groups(url) : groups });
    return undefined;
  };
  const ctx = boot({ search, routes });
  ctx.T.bootstrap();
  await flush();
  ctx.T.modules.mockups.show();
  await flush();
  ctx.section = ctx.nodes.secMock;
  ctx.text = () => ctx.section.textContent;
  ctx.btn = (re, root = ctx.section) => buttonsWithText(root, re)[0];
  ctx.posts = () => ctx.calls.filter((c) => c.method !== 'GET');
  ctx.gets = () => ctx.calls.filter((c) => c.method === 'GET' && c.url.startsWith('/api/client/mockups'));
  ctx.live = () => ctx.section.querySelector('.tb-live').textContent;
  return ctx;
}
const overlay = (ctx) => ctx.doc.body.querySelector('.tb-overlay');

test('Mockups tab: no progress header, no filter pills and no preparing banner; the list starts with the first group heading', async () => {
  let c = await portal({ groups: [group([card(), card({ id: 12, status: 'approved' }), card({ id: 13, status: 'returned' }), card({ id: 14, status: 'todo' })], { progress: { ready: 3, total: 4 } })] });
  assert.ok(!c.section.querySelector('.mw-ptitle') && !c.section.querySelector('.mw-seg') && !c.section.querySelector('.mw-legend') && !/of \d+ approved/.test(c.text()), 'the progress header is gone');
  assert.equal(c.section.querySelector('.mw-queue').children[0].className.includes('mw-group'), true, 'the list starts with the first group');
  assert.ok(!/preparing your designs/.test(c.text()) && !c.section.querySelector('.mw-tab'), 'no banner, no filter pills');
  c = await portal({ groups: [group([card({ status: 'approved' })], { project: { phase: 'MOCKUP_APPROVED' } })] });
  assert.match(c.text(), /All designs of this project are approved\./);
  c = await portal({ groups: [group([], { progress: { ready: 0, total: 2 } })] });
  assert.match(c.text(), /No design submitted yet/);
  c = await portal({ groups: [group([], { selectionConfirmed: false, selectionStatus: 'draft', progress: { ready: 0, total: 0 } })] });
  assert.match(c.text(), /No mockups yet\. Mockups start after you confirm a Shortlist\./);
  assert.ok(!/Brand assets|brand assets/.test(c.text()), 'no brand-asset box for a never-confirmed project');
  const mixed = await portal({ groups: [group([], { selectionConfirmed: false, selectionStatus: 'draft', progress: { ready: 0, total: 0 }, project: { projectNo: 'PRJ-26-004', name: 'Hidden' } }), group([card()], { project: { projectNo: 'PRJ-26-005', name: 'Shown' } })] });
  assert.ok(!/PRJ-26-004/.test(mixed.text()) && /PRJ-26-005/.test(mixed.text()));
  assert.deepEqual([...mixed.section.querySelectorAll('select#tbMkProject option')].map((o) => o.value), ['', 'PRJ-26-005'], 'the Project dropdown lists only shown projects');
  for (const x of [await portal({ groups: [] }), await portal({ groups: [group([card()])] })]) assert.ok(!/e-?mail/i.test(x.text()), 'D31: the page never promises an e-mail');
});
test('Mockups tab: the workspace shows ONE product at a time (list left, design centre, decision right); one grouped list; no earlier rounds', async () => {
  const c = await portal({ groups: [group([
    card({ id: 11, round: 2, files: [{ id: 101, label: 'Round one', contentType: 'image/png', size: 10, round: 1 }, { id: 102, label: 'Round two', contentType: 'image/png', size: 10, round: 2 }, { id: 103, label: 'Back', contentType: 'image/webp', size: 10, round: 2 }] }),
    card({ id: 12, productId: 'p2', productName: 'Cap', sku: 'KP-CAP-02', status: 'approved', round: 1, files: [{ id: 104, label: 'Front', contentType: 'image/jpeg', size: 10, round: 1 }], decision: { by: 'Fei', at: '2026-11-25T09:00', reason: null } }),
  ])] });
  assert.deepEqual(c.section.querySelectorAll('.mw-gh').map((t) => t.textContent), ['Action needed (1)', 'Approved (1)'], 'groups in workflow order, empty groups hidden');
  assert.equal(c.section.querySelectorAll('.mw-preview').length, 1, 'one product at a time');
  assert.equal(c.section.querySelectorAll('.mw-item').length, 2, 'ONE list with every product');
  const pv = c.section.querySelector('.mw-preview');
  assert.match(pv.textContent, /Hoodie/); assert.match(pv.textContent, /SKU CW-HOOD-01/); assert.match(pv.textContent, /Round 2/); assert.ok(pv.querySelector('.pill.wait'));
  assert.match(pv.textContent, /Your note: Left chest logo/);
  assert.ok(!/Round one/.test(c.text()), 'a file of an earlier round is not listed');
  assert.equal(pv.querySelector('.tb-latestimg').attrs.src, '/api/client/mockup-files/102', 'the large latest design is the first file of the newest round');
  assert.deepEqual(pv.querySelectorAll('.tb-latestbox img').map((n) => n.attrs.src), ['/api/client/mockup-files/102', '/api/client/mockup-files/102', '/api/client/mockup-files/103'], 'preview + one thumbnail per image of the current set');
  assert.ok(!html(c.section).includes('/api/media'));
  click(c.section.querySelectorAll('.mw-item')[1]);
  const pv2 = c.section.querySelector('.mw-preview');
  assert.match(pv2.textContent, /Cap/); assert.ok(pv2.querySelector('.pill.ok'));
  assert.match(c.section.querySelector('.mw-panel').textContent, /Approved by Fei/);
  assert.ok(!c.btn(/^Approve$/), 'an approved product is read-only');
  assert.equal(c.section.querySelectorAll('.mw-preview').length, 1);
});
test('Mockups tab: rows say where each product is (subtitle, three-dot flow, round); Pending Cyndi is ONE group for todo and returned; Removed is collapsed', async () => {
  const c = await portal({ groups: [group([card({ id: 11 }), card({ id: 12, productId: 'p2', productName: 'Cap', status: 'todo', round: 0, files: [], latestFile: null }), card({ id: 13, productId: 'p3', productName: 'Tote', status: 'returned', round: 2 }), card({ id: 14, productId: 'p4', productName: 'Mug', status: 'approved' })], { removed: [card({ id: 15, productId: 'p5', productName: 'Old mug', status: 'void' })] })] });
  assert.deepEqual(c.section.querySelectorAll('.mw-gh').map((t) => t.textContent), ['Action needed (1)', 'Pending Cyndi (2)', 'Approved (1)', 'No longer in your selection (1)']);
  const rows = c.section.querySelectorAll('.mw-item');
  assert.deepEqual(rows.map((r) => r.querySelector('.mw-isub').textContent), ['Design ready for your review · round 1', 'Cyndi is making the first design', 'Cyndi is revising after your feedback · round 2', 'Approved · round 1', 'No longer in your selection']);
  assert.deepEqual(rows.map((r) => r.querySelectorAll('.mw-fdot').map((d) => d.className.replace('mw-fdot ', '')).join(',')), ['mw-green,mw-amber,mw-grey', 'mw-blue,mw-grey,mw-grey', 'mw-blue,mw-grey,mw-grey', 'mw-green,mw-green,mw-green', 'mw-grey,mw-grey,mw-grey']);
  assert.match(rows[0].querySelector('.mw-flow').attrs.title, /Design → Action needed → Approved/);
  assert.ok(!/Changes requested/.test(rows.map((r) => r.textContent).join(' ')), '"Changes requested" is not a group or a row label');
  assert.equal(c.section.querySelector('details.mw-group').hasAttribute('open'), false, 'the grey group is collapsed');
  assert.equal(rows[0].attrs['aria-current'], 'true');
  click(rows[2]);
  assert.match(c.section.querySelector('.mw-panel').textContent, /You requested changes on 2026-11-24 12:00\. Reason: Logo is too small|Waiting for Cyndi: revising after your feedback/);
  assert.ok(!c.btn(/^Approve$|^Request changes$/), 'Pending Cyndi is read-only');
  click(rows[4]);
  assert.match(c.section.querySelector('.mw-panel').textContent, /no longer in your selection/); assert.ok(!c.btn(/^Approve$|^Request changes$|^Post comment$/));
});
test('Mockups tab: approve and request changes send round, hash and reason; the reason is required; the list reloads and says what happened', async () => {
  const c = await portal({ groups: [group([card({ round: 3 })])], extra: (u, m) => (m === 'POST' ? J({ ok: true, gate2: { ok: false } }) : undefined) });
  const ta = c.section.querySelector('.mw-change textarea');
  click(c.btn(/^Request changes$/)); await flush();
  assert.ok(c.btn(/^Request changes$/).disabled, 'disabled until a reason is entered'); assert.match(c.text(), /Write what should be different/);
  ta.value = '   '; fire(ta, 'input');
  click(c.btn(/^Request changes$/)); await flush();
  assert.equal(c.posts().length, 0, 'nothing is sent without a reason');
  ta.value = 'Logo is too small'; fire(ta, 'input');
  click(c.btn(/^Request changes$/)); await flush();
  assert.deepEqual(c.posts(), [{ url: '/api/client/mockups/11/return', method: 'POST', body: { round: 3, reason: 'Logo is too small', contentHash: HASH } }]);
  assert.equal(c.gets().length, 2, 'the list is loaded again');
  assert.equal(c.live(), 'Changes requested. Cyndi will work on a new round.');
  // approve; the last approval says so
  const d = await portal({ groups: [group([card({ round: 3 })])], extra: (u, m) => (m === 'POST' ? J({ ok: true, gate2: { ok: true }, project: { phase: 'MOCKUP_APPROVED' } }) : undefined) });
  click(d.btn(/^Approve$/)); click(d.btn(/^Approve$/, overlay(d))); await flush();
  assert.deepEqual(d.posts(), [{ url: '/api/client/mockups/11/approve', method: 'POST', body: { round: 3, contentHash: HASH } }]);
  assert.match(d.live(), /Mockup approved\. Every design of this project is now approved\./);
});
// ---- several options: Pick and Approve are two steps
const opt = (id, label, fileId) => ({ id, label, description: 'Option ' + label + ' text', createdAt: '2026-11-24T10:05', files: [{ id: fileId, label: 'f' + fileId, contentType: 'image/png', size: 100, round: 1 }], main: { id: fileId, contentType: 'image/png' } });
const optCard = (extra = {}) => card({ options: [opt(601, 'A', 101), opt(602, 'B', 102)], pickedOptionId: null, picked: null, ...extra });
const picked = (id, label) => ({ pickedOptionId: id, picked: { label, by: 'Fei', at: '2026-11-25T09:00' } });
test('Mockups tab, options: "Pick this" only selects (POST pick, no approve); the card says Picked, the row says "not approved yet"; Approve option B is disabled until a pick', async () => {
  const c = await portal({ groups: [group([optCard()])] });
  const approve0 = c.btn(/^Approve$/);
  assert.ok(approve0 && approve0.disabled, 'no pick yet: the primary button is disabled');
  assert.match(c.text(), /Pick and approve|Pick one of the options/);
  assert.match(c.section.querySelector('.mw-isub').textContent, /Design ready for your review/);
  const pickBtns = buttonsWithText(c.section, /^Pick this$/);
  assert.equal(pickBtns.length, 2);
  const d = await portal({ groups: [group([optCard(picked(602, 'B'))])], extra: (u, m) => (m === 'POST' ? J({ ok: true, gate2: { ok: false } }) : undefined) });
  assert.match(d.section.querySelector('.mw-isub').textContent, /Option B picked · not approved yet/);
  assert.equal(d.section.querySelectorAll('.mw-opt-on').length, 1);
  assert.match(d.section.querySelector('.mw-opt-on').textContent, /Option BPicked/);
  assert.equal(buttonsWithText(d.section, /^Pick this$/).length, 1, 'the picked card has no Pick button; another can be picked (re-pick, no confirm)');
  click(buttonsWithText(d.section, /^Pick this$/)[0]); await flush();
  assert.deepEqual(d.posts(), [{ url: '/api/client/mockups/11/pick', method: 'POST', body: { round: 1, contentHash: HASH, optionId: 601 } }]);
  assert.match(d.live(), /not approved yet/);
  assert.match(d.text(), /3 approved|1 product, 0 approved, 1 picked/);
});
test('Mockups tab, options: grid is two equal columns on desktop and one below 700 px; 5 options render 5 cards; the decision controls stay present', async () => {
  const css = src('portal/dashboard/tabs.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.mw-options\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /@media\(max-width:700px\)\{\.mw-options\{grid-template-columns:minmax\(0,1fr\)\}\}/);
  assert.match(css, /\.mw-opt-desc\{[^}]*-webkit-line-clamp:2/);
  assert.match(css, /\.mw-panel\{position:sticky/);
  const five = ['A', 'B', 'C', 'D', 'E'].map((l, i) => opt(600 + i, l, 100 + i));
  const c = await portal({ groups: [group([card({ options: five, pickedOptionId: null, picked: null })])] });
  assert.equal(c.section.querySelectorAll('.mw-opt').length, 5);
  assert.equal(buttonsWithText(c.section, /^Pick this$/).length, 5);
  assert.ok(c.section.querySelector('.mw-decide-bar'), 'the decision is repeated under the grid');
  assert.ok(buttonsWithText(c.section, /^Approve/).length >= 2 && buttonsWithText(c.section, /^Request changes$/).length === 1);
  const d = await portal({ groups: [group([card({ options: five, ...picked(603, 'D') })])] });
  assert.ok(buttonsWithText(d.section, /^Approve option D$/).length >= 2);
});
test('Mockups tab, options: a lone option card spans the whole row with a capped larger image; two or more stay in two columns', async () => {
  const css = src('portal/dashboard/tabs.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.mw-options>\.mw-opt:only-child\{grid-column:1\/-1\}/);
  assert.match(css, /\.mw-options>\.mw-opt:only-child \.mw-opt-img img\{max-height:420px\}/);
  assert.match(css, /\.mw-options\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/, 'the grid itself stays two columns');
  assert.match(css, /\.mw-opt-img img\{display:block;width:100%;aspect-ratio:4\/3;object-fit:contain\}/, 'ratio and contain are unchanged');
  const earlier = (n) => ({ round: 1, options: Array.from({ length: n }, (_, i) => opt(700 + i, 'AB'[i], 300 + i)) });
  const one = await portal({ groups: [group([card({ earlierRounds: [earlier(1)] })])] });
  assert.equal(one.section.querySelectorAll('.mw-earlier-round .mw-options').length, 1);
  assert.equal(one.section.querySelector('.mw-earlier-round .mw-options').children.length, 1, 'a lone card is the only child of its grid, so it spans the row');
  const two = await portal({ groups: [group([card({ earlierRounds: [earlier(2)] })])] });
  assert.equal(two.section.querySelector('.mw-earlier-round .mw-options').children.length, 2);
});
test('Mockups tab, options: the selected frame follows the click, not the pick; default frame is the pick, else option A; keyboard moves it', async () => {
  const framed = (c) => c.section.querySelectorAll('.mw-opt-frame').map((n) => n.getAttribute('data-option'));
  const cardOf = (c, id) => c.section.querySelectorAll('.mw-opt').filter((n) => n.getAttribute('data-option') === String(id))[0];
  const three = [opt(601, 'A', 101), opt(602, 'B', 102), opt(603, 'C', 103)];
  // default without a pick: option A
  const a = await portal({ groups: [group([card({ id: 21, options: three, pickedOptionId: null, picked: null })])] });
  assert.deepEqual(framed(a), ['601']);
  assert.equal(cardOf(a, 601).getAttribute('aria-current'), 'true'); assert.equal(cardOf(a, 602).getAttribute('aria-current'), 'false');
  assert.equal(cardOf(a, 601).getAttribute('tabindex'), '0');
  // default with a pick: the picked option
  const b = await portal({ groups: [group([card({ id: 22, options: three, ...picked(602, 'B') })])] });
  assert.deepEqual(framed(b), ['602']);
  // a click on a card body moves the frame only; the pick (badge, Approve label) stays
  click(cardOf(b, 603).querySelector('.mw-opt-head'));
  assert.deepEqual(framed(b), ['603']);
  assert.equal(b.section.querySelectorAll('.mw-opt-on').length, 1); assert.equal(b.section.querySelector('.mw-opt-on').getAttribute('data-option'), '602');
  assert.ok(buttonsWithText(b.section, /^Approve option B$/).length >= 1 && !buttonsWithText(b.section, /^Approve option C$/).length);
  assert.deepEqual(b.posts(), [], 'moving the frame sends nothing');
  // keyboard: arrows move between cards, Enter / Space frame the focused card
  fire(cardOf(b, 603), 'keydown', { key: 'ArrowLeft', target: cardOf(b, 603) });
  assert.deepEqual(framed(b), ['602']); assert.equal(b.doc.activeElement, cardOf(b, 602));
  fire(cardOf(b, 601), 'keydown', { key: 'Enter', target: cardOf(b, 601) });
  assert.deepEqual(framed(b), ['601']);
  // "Pick this" on another card sets the pick and keeps the frame
  let pickedNow = null;
  const c = await portal({ groups: () => [group([card({ id: 23, options: three, ...(pickedNow ? picked(pickedNow, 'C') : { pickedOptionId: null, picked: null }) })])], extra: (u, m) => (m === 'POST' ? (pickedNow = 603, J({ ok: true, gate2: { ok: false } })) : undefined) });
  click(cardOf(c, 602).querySelector('.mw-opt-desc'));
  assert.deepEqual(framed(c), ['602']);
  click(cardOf(c, 603).querySelector('.mw-pick')); await flush();
  assert.deepEqual(c.posts(), [{ url: '/api/client/mockups/23/pick', method: 'POST', body: { round: 1, contentHash: HASH, optionId: 603 } }]);
  assert.equal(c.section.querySelector('.mw-opt-on').getAttribute('data-option'), '603');
  assert.deepEqual(framed(c), ['602'], 'the frame stays where it was');
  const css = src('portal/dashboard/tabs.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.mw-opt-frame\{border-color:var\(--accent/);
  assert.doesNotMatch(css, /\.mw-opt-on\{/, 'the pick is not a frame');
});
test('Mockups tab, options: "Approve option B" asks to confirm, sends the picked option, then the group is the compact summary with Change and Undo approval', async () => {
  const c = await portal({ groups: [group([optCard(picked(602, 'B'))])], extra: (u, m) => (m === 'POST' ? J({ ok: true, gate2: { ok: true } }) : undefined) });
  const approve = c.btn(/^Approve option B$/);
  assert.ok(approve && !approve.disabled);
  click(approve); await flush();
  assert.match(overlay(c).textContent, /Approve option B for Hoodie\? Cyndi will use this design for production\./);
  click(c.btn(/^Approve$/, overlay(c))); await flush();
  assert.deepEqual(c.posts(), [{ url: '/api/client/mockups/11/approve', method: 'POST', body: { round: 1, contentHash: HASH, optionId: 602 } }]);
  // approved: compact summary, Change and Undo approval, no Pick buttons
  const d = await portal({ groups: [group([optCard({ status: 'approved', ...picked(602, 'B'), decision: { by: 'Fei', at: '2026-11-25T09:05', reason: null } })], { project: { phase: 'MOCKUP_APPROVED' } })] });
  assert.ok(d.btn(/^Change$/) && d.btn(/^Undo approval$/));
  assert.ok(!buttonsWithText(d.section, /^Pick this$/).length, 'collapsed after approval');
  assert.match(d.section.querySelector('.mw-isub').textContent, /Approved · option B/);
  assert.match(d.text(), /1 product, 1 approved, 0 picked/);
  click(d.btn(/^Change$/)); await flush();
  assert.equal(buttonsWithText(d.section, /^Pick this$/).length, 1, 'Change re-opens the options');
});
test('Mockups tab, options: "Undo approval" posts unapprove; a picked-after-approval change posts pick; an order locks everything and shows the reason', async () => {
  const appr = optCard({ status: 'approved', ...picked(602, 'B'), decision: { by: 'Fei', at: '2026-11-25T09:05', reason: null } });
  const u = await portal({ groups: [group([appr], { project: { phase: 'MOCKUP_APPROVED' } })], extra: (url, m) => (m === 'POST' ? J({ ok: true, gate2: { ok: false } }) : undefined) });
  click(u.btn(/^Undo approval$/)); await flush();
  assert.deepEqual(u.posts(), [{ url: '/api/client/mockups/11/unapprove', method: 'POST', body: { round: 1 } }]);
  assert.match(u.live(), /Approval taken back/);
  const locked = await portal({ groups: [group([appr], { project: { phase: 'ORDER_CONFIRMED' }, orderLocked: true })] });
  assert.ok(!locked.btn(/^Change$|^Undo approval$/) && !buttonsWithText(locked.section, /^Pick this$/).length);
  assert.match(locked.text(), /A purchase order exists, so picks and approvals are locked\./);
  // the server says ORDER_EXISTS although the page was loaded before the order: readable message
  const race = await portal({ groups: [group([appr], { project: { phase: 'MOCKUP_APPROVED' } })], extra: (url, m) => (m === 'POST' ? J({ error: 'x', code: 'ORDER_EXISTS' }, 409) : undefined) });
  click(race.btn(/^Undo approval$/)); await flush();
  assert.match(race.text(), /A purchase order exists, so picks and approvals are locked\./);
});
test('Mockups tab, options: a designer sees the options and the pick but no Pick, Approve or Undo; a single-option design still approves at once', async () => {
  const d = await portal({ caps: CAPS.designer, groups: [group([optCard(picked(602, 'B'))])] });
  assert.ok(!buttonsWithText(d.section, /^Pick this$|^Approve|^Undo approval$|^Change$/).length);
  assert.equal(d.section.querySelectorAll('.mw-opt-on').length, 1, 'the current pick is visible');
  assert.match(d.section.querySelector('.mw-isub').textContent, /Option B picked · not approved yet/);
  const one = await portal({ groups: [group([card()])], extra: (u, m) => (m === 'POST' ? J({ ok: true, gate2: { ok: false } }) : undefined) });
  assert.ok(!one.btn(/^Approve$/).disabled);
});
test('Mockups tab: after Approve or Request changes the workspace moves on to the next pending product; with none left it stays on the one just handled', async () => {
  const three = (statuses) => [card({ id: 11 }), card({ id: 12, productId: 'p2', productName: 'Cap', sku: 'KP-CAP-02' }), card({ id: 13, productId: 'p3', productName: 'Tote', sku: 'BG-TP-12' })].map((m, i) => ({ ...m, status: statuses[i] }));
  let phase = 0;
  const c = await portal({ groups: () => [group(three(phase === 0 ? ['submitted', 'submitted', 'submitted'] : phase === 1 ? ['approved', 'submitted', 'submitted'] : phase === 2 ? ['approved', 'approved', 'submitted'] : ['approved', 'approved', 'returned']))], extra: (u, m) => (m === 'POST' ? J({ ok: true, gate2: { ok: false } }) : undefined) });
  const open = () => c.section.querySelector('.mw-preview').textContent;
  assert.match(open(), /Hoodie/);
  phase = 1; click(c.btn(/^Approve$/)); click(c.btn(/^Approve$/, overlay(c))); await flush();
  assert.match(open(), /Cap/, 'the next pending product opens'); assert.deepEqual(c.section.querySelectorAll('.mw-gh').map((t) => t.textContent).slice(0, 2), ['Action needed (2)', 'Approved (1)']);
  // a pending product the person picked is kept across a reload
  click(c.section.querySelectorAll('.mw-item')[1]); assert.match(open(), /Tote/);
  phase = 2; click(c.btn(/^Approve$/)); click(c.btn(/^Approve$/, overlay(c))); await flush();
  assert.match(open(), /Cap|Tote/); assert.ok(/Action needed \(1\)/.test(c.text()));
  // the last pending product: request changes; nothing pending is left, the product just handled stays open in its new list
  const ta = c.section.querySelector('.mw-change textarea'); ta.value = 'More contrast'; fire(ta, 'input');
  phase = 3; click(c.btn(/^Request changes$/)); await flush();
  assert.match(open(), /Tote|Cap/); assert.match(c.text(), /Pending Cyndi \(1\)/); assert.ok(!/Action needed \(/.test(c.text()), 'no review group is left');
  assert.ok(c.section.querySelector('.mw-preview.tb-waiting'), 'the product waiting for Cyndi is greyed');
});
test('Mockups tab: STALE_VERSION offers a refresh that loads again; other failures stay readable in the dialog', async () => {
  const stale = await portal({ groups: [group([card()])], extra: (u, m) => (m === 'POST' ? J({ error: 'x', code: 'STALE_VERSION', currentRound: 2 }, 409) : undefined) });
  click(stale.btn(/^Approve$/)); click(stale.btn(/^Approve$/, overlay(stale))); await flush();
  assert.match(stale.text(), /Content changed, refresh\./);
  click(stale.btn(/^Refresh$/, stale.section.querySelector('.mw-panel .tb-msg'))); await flush();
  assert.equal(stale.gets().length, 2);
  const perm = await portal({ groups: [group([card()])], extra: (u, m) => (m === 'POST' ? J({ error: 'no', code: 'NO_CAPABILITY' }, 403) : undefined) });
  click(perm.btn(/^Approve$/)); click(perm.btn(/^Approve$/, overlay(perm))); await flush();
  assert.match(overlay(perm).textContent, /You do not have permission to approve this mockup\./);
  const gate = await portal({ groups: [group([card()])], extra: (u, m) => (m === 'POST' ? J({ error: 'The selection sheet is being changed (Gate 1)', code: 'GATE1_NOT_CONFIRMED' }, 409) : undefined) });
  click(gate.btn(/^Approve$/)); click(gate.btn(/^Approve$/, overlay(gate))); await flush();
  assert.match(overlay(gate).textContent, /Gate 1/);
});

test('Mockups tab: a reopened selection pauses approve, return and comments; a removed product is read-only', async () => {
  const open = await portal({ groups: [group([card()], { selectionConfirmed: false, selectionOpen: true, selectionStatus: 'draft' })] });
  assert.match(open.text(), /Shortlist reopened\. Changes apply when it is confirmed again\./);
  assert.match(open.text(), /Approving is paused/);
  assert.ok(!open.btn(/^Approve$|^Request changes$|^Post comment$/));
  assert.ok(!allNodes(open.section).some((n) => n.tag === 'textarea'), 'no comment box while Gate 1 is closed');
  const gone = await portal({ groups: [group([], { removed: [card({ id: 15, status: 'approved', productName: 'Old mug', decision: { by: 'Fei', at: '2026-11-20T09:00', reason: null } })], progress: { ready: 0, total: 0 } })] });
  assert.match(gone.text(), /No longer in your selection \(1\)/);
  assert.match(gone.text(), /Old mug/); assert.match(gone.text(), /no longer in your selection/);
  assert.equal(gone.section.querySelector('details.tb-history').hasAttribute('open'), true, 'the only product is a removed one: it is open so the list is not hidden');
  assert.ok(!gone.btn(/^Approve$|^Request changes$|^Post comment$/) && !allNodes(gone.section.querySelector('.mw-panel')).some((n) => n.tag === 'textarea'), 'a removed product has no buttons and no comment box');
});

test('Mockups tab: comments post text; thread of Cyndi and client; viewers never see a box', async () => {
  const c = await portal({ groups: [group([card({ comments: [{ id: 1, author: 'Cyndi', side: 'cyndi', at: '2026-11-24T10:06', body: 'Bigger logo' }, { id: 2, author: 'Fei', side: 'client', at: '2026-11-24T11:00', body: 'Thanks' }] })])], extra: (u, m) => (m === 'POST' ? J({ ok: true }) : undefined) });
  assert.match(c.text(), /Comments \(2\)/); assert.match(c.text(), /Bigger logo/);
  const ta = c.section.querySelector('.tb-commentbox textarea');
  ta.value = ' Looks good '; fire(ta, 'input');
  click(c.btn(/^Post comment$/)); await flush();
  assert.deepEqual(c.posts(), [{ url: '/api/client/mockups/11/comments', method: 'POST', body: { body: 'Looks good' } }]);
  assert.equal(c.live(), 'Comment posted.');
  const denied = await portal({ groups: [group([card()])], extra: (u, m) => (m === 'POST' ? J({ error: 'no', code: 'NO_CAPABILITY' }, 403) : undefined) });
  const t2 = denied.section.querySelector('.tb-commentbox textarea');
  t2.value = 'x'; fire(t2, 'input'); click(denied.btn(/^Post comment$/)); await flush();
  assert.match(denied.text(), /You do not have permission to comment\./);
  const roView = await portal({ caps: ['shortlist.view', 'mockup.view'], groups: [group([card()])] });
  assert.ok(!allNodes(roView.section).some((n) => n.tag === 'textarea' || (n.tag === 'input' && n.attrs.type === 'file')));
});

test('Mockups tab: no brand-assets UI for any role (admin, designer, view-only); stored assets are not listed', async () => {
  const data = [group([card()], { assets: [{ id: 901, name: 'logo.png', contentType: 'image/png', by: 'Megan', at: '2026-11-19T11:00', size: 183400 }] })];
  for (const caps of [CAPS.admin, CAPS.designer, ['shortlist.view', 'mockup.view']]) {
    const c = await portal({ caps, groups: data });
    assert.ok(!/brand/i.test(c.text()), 'no brand text');
    assert.ok(!c.section.querySelector('.tb-assets') && !c.section.querySelector('.tb-uploadrow') && !c.btn(/^Upload$/), 'no asset list or upload box');
    assert.ok(!html(c.section).includes('kind=asset') && !html(c.section).includes('logo.png'));
  }
});
test('Mockups tab: the comments are a full-width section under the workspace; the decision panel has no thread or comment box', async () => {
  const c = await portal({ groups: [group([card({ comments: [{ id: 1, author: 'Cyndi', side: 'cyndi', at: '2026-11-24T10:06', body: 'Bigger logo' }, { id: 2, author: 'Fei', side: 'client', at: '2026-11-24T11:00', body: 'Thanks' }] })])] });
  const ws = c.section.querySelector('.mw-ws'), sec = c.section.querySelector('.mw-comments');
  assert.ok(ws && sec && sec.querySelector('.mw-thread-title').textContent === 'Comments (2)');
  assert.ok(!allNodes(ws.querySelector('.mw')).some((n) => n.hasClass && (n.hasClass('mw-comments') || n.hasClass('tb-thread') || n.hasClass('tb-commentbox'))), 'nothing of the thread inside the grid row');
  const panel = c.section.querySelector('.mw-panel');
  assert.ok(!allNodes(panel).some((n) => n.hasClass && (n.hasClass('tb-thread') || n.hasClass('tb-commentbox'))) && !/Comments \(/.test(panel.textContent) && !/Bigger logo/.test(panel.textContent));
  assert.ok(c.btn(/^Approve$/, panel) && c.btn(/^Request changes$/, panel));
  assert.deepEqual(sec.querySelectorAll('.tb-thread li').map((n) => n.querySelector('.tb-body').textContent), ['Bigger logo', 'Thanks'], 'newest last');
  assert.ok(sec.querySelector('.tb-commentbox textarea') && c.btn(/^Add images$/, sec) && c.btn(/^Post comment$/, sec));
  assert.ok(ws.children[0].hasClass('mw') && ws.children[1].hasClass('mw-below'), 'the section follows the grid row');
  const css = src('portal/dashboard/tabs.css');
  assert.match(css, /\.mw-comments\{[^}]*grid-template-columns:minmax\(0,1fr\)/);
});
test('Mockups tab: filters use the server statuses; list states for 403, 404, 5xx and an empty company', async () => {
  const c = await portal({ groups: [group([card()])] });
  const status = c.section.querySelector('#tbMkStatus');
  assert.deepEqual(status.querySelectorAll('option').map((o) => o.value), ['', 'submitted', 'approved', 'returned', 'void']);
  status.value = 'void'; fire(status, 'change'); await flush();
  assert.equal(c.gets().pop().url, '/api/client/mockups?status=void');
  assert.match((await portal({ groups: [] })).text(), /No mockups yet\. Mockups start/);
  assert.match((await portal({ body: J({ error: 'x', code: 'NO_CAPABILITY' }, 403) })).text(), /You do not have access to this section/);
  assert.match((await portal({ body: J({}, 404) })).text(), /Not available yet/);
  assert.match((await portal({ body: J({ error: 'x' }, 500) })).text(), /Could not load/);
  // with a status filter a project without a matching card is not listed
  const f = await portal({ groups: (u) => (u.includes('status=') ? [group([], { progress: { ready: 0, total: 0 } })] : [group([card()])]) });
  const s2 = f.section.querySelector('#tbMkStatus'); s2.value = 'approved'; fire(s2, 'change'); await flush();
  assert.match(f.text(), /No mockups match these filters\./);
});

test('Mockups tab: hostile and extra server values stay text; price, stock and storage keys are never printed', async () => {
  const c = await portal({ groups: [group([card({
    productName: EVIL, sku: EVIL, unitPrice: 12.5, price: 99, stock: 7, r2Key: 'mockups/1/PRJ/1/secret.png', selectionHash: 'deadbeef', clientId: 1,
    lines: [{ colorName: EVIL, size: EVIL, qty: 1, unitPrice: 5 }], files: [{ id: '1"><script>', label: EVIL, contentType: 'image/png', round: 1, r2_key: 'mockups/x' }],
    comments: [{ author: EVIL, side: 'client', at: EVIL, body: EVIL }], decision: { by: EVIL, at: EVIL, reason: EVIL },
  })], { project: { name: EVIL, projectNo: 'PRJ-26-002' }, assets: [{ id: 'x', name: EVIL, by: EVIL }] })] });
  const markup = html(c.section);
  assert.ok(!markup.includes('<img src=x') && !markup.includes('<script'));
  assert.ok(markup.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!/\$|12\.5|99|secret\.png|deadbeef|mockups\/x/.test(c.text()), c.text());
  allNodes(c.section).forEach((n) => Object.entries(n.attrs).forEach(([k, v]) => { assert.ok(!/^on/i.test(k)); if (k === 'src' || k === 'href') assert.ok(!/^\s*javascript:/i.test(v)); }));
});

test('Mockups tab, preview mode: no request, no todo and no file in preparation, in-memory approve', async () => {
  const run = async (query) => {
    const ctx = boot({ search: query, routes: () => { throw new Error('network used in preview'); } });
    ctx.T.bootstrap(); await flush(); ctx.T.modules.mockups.show(); await flush(); await flush();
    return ctx;
  };
  const c = await run('?preview=1&role=admin');
  const text = c.nodes.secMock.textContent;
  assert.equal(c.calls.length, 0);
  assert.ok(!/of \d+ approved/.test(text) && !/Cyndi is preparing your designs/.test(text), 'no header, no banner');
  assert.match(text, /No longer in your selection \(1\)/);
  assert.ok(!/Embroidered Cap|Cap front \(draft\)/.test(text), 'a todo mockup and a file in preparation never reach the client');
  assert.ok(buttonsWithText(c.nodes.secMock, /^Approve$/).length);
  click(buttonsWithText(c.nodes.secMock, /^Approve$/)[0]); click(buttonsWithText(c.doc.body.querySelector('.tb-overlay'), /^Approve$/)[0]); await flush(); await flush();
  assert.equal(c.calls.length, 0);
  assert.match(c.nodes.secMock.textContent, /Mockup approved\./);
  const fresh = await run('?preview=1&role=admin');
  assert.ok(buttonsWithText(fresh.nodes.secMock, /^Approve$/).length, 'a fresh load starts from the sample again');
  const d = await run('?preview=1&role=designer');
  assert.ok(!buttonsWithText(d.nodes.secMock, /^Approve$|^Return/).length); assert.match(d.nodes.secMock.textContent, /Waiting for approval/);
  for (const [state, re] of [['empty', /No mockups yet\. Mockups start/], ['403', /do not have access/], ['404', /Not available yet/], ['501', /Not available yet/], ['error', /Could not load/]]) {
    const s = await run('?preview=1&role=admin&state=' + state);
    assert.match(s.nodes.secMock.textContent, re, state); assert.equal(s.calls.length, 0);
  }
  const off = boot({ search: '', routes: (u) => (u === '/api/client/me' ? ME(CAPS.admin) : J({ groups: [] })) });
  assert.equal(off.T.preview, false, 'preview is off by default');
});

// ---------------------------------------------------------------- Cyndi admin: Mockups tab and to do list
const FILES = ['portal/dashboard/tabs-common.js', 'portal/dashboard/item-views.js', 'admin/project-tabs.js'];
const adminMock = (extra = {}) => withLatest({
  id: 303, productId: 'p1', productName: 'Hoodie', sku: 'CW-HOOD-01', status: 'todo', round: 0, submittedAt: null, contentHash: null, linesChanged: false,
  lines: [{ note: 'Left chest logo' }], files: [], comments: [], decision: null, ...extra,
});
const adminGroup = (mockups, extra = {}) => ({
  project: { projectNo: 'PRJ-26-002', name: 'Summit', phase: 'SELECTION_CONFIRMED', clientId: 1 }, selectionStatus: 'confirmed', selectionConfirmed: true, selectionOpen: false,
  progress: { ready: 0, total: mockups.length }, mockups, removed: [], assets: [], ...extra,
});
const TODOS = {
  items: [
    { mockupId: 303, projectNo: 'PRJ-26-002', projectName: 'Summit', clientId: 1, clientName: 'HRT', productName: 'Hoodie', sku: 'CW-HOOD-01', status: 'todo', round: 0, waitingSince: '2026-11-25T09:00', returnReason: null, selectionOpen: false },
    { mockupId: 304, projectNo: 'PRJ-26-005', projectName: 'EMEA gifts', clientId: 1, clientName: 'HRT', productName: 'Bottle', sku: 'BT-BTL-08', status: 'returned', round: 1, waitingSince: '2026-11-26T09:00', returnReason: 'Logo too small', selectionOpen: false },
    { mockupId: 305, projectNo: 'PRJ-26-005', projectName: 'EMEA gifts', clientId: 1, clientName: 'HRT', productName: 'Cap', sku: 'KP-CAP-02', status: 'todo', round: 0, waitingSince: '2026-11-26T10:00', returnReason: null, selectionOpen: true },
  ],
  counts: { mockups: 3, projects: 2 },
};
async function admin({ routes, search = '', hash = '', current = 'PRJ-26-002', files = FILES, open = null } = {}) {
  const state = { current, projects: [{ id: 'PRJ-26-002', title: 'Summit', customerId: 7, shortlist: [] }, { id: 'PRJ-26-005', title: 'EMEA gifts', customerId: 7, shortlist: [] }], showcase: { products: [] } };
  const authCalls = [];
  const ctx = boot({ page: 'admin', search, hash, files, state, routes, globals: { AdminAuth: { requireLogin: () => authCalls.push('login'), user: () => ({ username: 'ops' }) } } });
  ctx.T._adminTabs.sync();
  ctx.authCalls = authCalls;
  ctx.state = ctx.sandbox.state;
  ctx.open = async (name) => { click(ctx.nodes.tabs.children.find((b) => b.attrs['data-ptab'] === name)); await flush(); };
  ctx.body = () => ctx.nodes.tabBody;
  ctx.todo = () => ctx.doc.body.querySelector('#tbTodo');
  ctx.openTodo = async () => { const t = ctx.todo(); t.open = true; fire(t, 'toggle'); await flush(); };
  ctx.writes = () => ctx.calls.filter((x) => x.method !== 'GET');
  ctx.live = (root = ctx.body()) => root.querySelector('.tb-live').textContent;
  if (open) await ctx.open(open);
  return ctx;
}

test('admin to do list: a card above the project list, loaded when opened; filter by status and text; counts in the title', async () => {
  const c = await admin({ routes: (u) => (u.startsWith('/api/admin/mockup-todos') ? J(TODOS) : J({ groups: [] })) });
  assert.ok(c.todo(), 'to do card exists');
  assert.equal(c.calls.length, 0, 'nothing is requested before the card is opened');
  await c.openTodo();
  assert.deepEqual(c.calls.map((x) => x.url), ['/api/admin/mockup-todos']);
  assert.match(c.todo().querySelector('summary').textContent, /Mockup to do \(3\)/);
  const rows = () => c.todo().querySelectorAll('tbody tr');
  assert.equal(rows().length, 3);
  assert.match(rows()[0].textContent, /HRT/); assert.match(rows()[0].textContent, /Summit/); assert.match(rows()[0].textContent, /PRJ-26-002/); assert.match(rows()[0].textContent, /Hoodie/);
  assert.match(rows()[1].textContent, /Returned/); assert.match(rows()[1].textContent, /Logo too small/); assert.match(rows()[1].textContent, /Next: 2/);
  assert.match(rows()[2].textContent, /Selection reopened/);
  const sel = c.todo().querySelector('#tbTodoStatus');
  sel.value = 'returned'; fire(sel, 'change');
  assert.equal(rows().length, 1); assert.match(rows()[0].textContent, /Bottle/);
  sel.value = ''; fire(sel, 'change');
  const search = c.todo().querySelector('#tbTodoSearch');
  search.value = ' CAP '; fire(search, 'input');
  assert.equal(rows().length, 1); assert.match(rows()[0].textContent, /Cap/);
  search.value = 'zzz'; fire(search, 'input');
  assert.match(c.todo().textContent, /Nothing matches/);
  assert.equal(c.calls.length, 1, 'filtering is local');
  click(buttonsWithText(c.todo(), /^Refresh$/)[0]); await flush();
  assert.equal(c.calls.length, 2);
});

test('admin to do list: #mockup-todo opens it; empty, 401, 404 and 500 each end in a visible state; values stay text', async () => {
  const h = await admin({ hash: '#mockup-todo', routes: () => J(TODOS) });
  await flush();
  assert.ok(h.todo().open, 'opened by the nav badge link'); assert.equal(h.calls.length, 1);
  const none = await admin({ routes: () => J({ items: [], counts: { mockups: 0, projects: 0 } }) });
  await none.openTodo();
  assert.match(none.todo().textContent, /Nothing to do/);
  const auth = await admin({ routes: () => J({ error: 'x', code: 'UNAUTHENTICATED' }, 401) });
  await auth.openTodo();
  assert.deepEqual(auth.authCalls, ['login']); assert.match(auth.todo().textContent, /Sign in to see the list/);
  const missing = await admin({ routes: () => J({}, 404) });
  await missing.openTodo();
  assert.match(missing.todo().textContent, /Not available yet/); assert.ok(buttonsWithText(missing.todo(), /^Retry$/).length);
  const broken = await admin({ routes: () => J({ error: 'boom' }, 500) });
  await broken.openTodo();
  assert.match(broken.todo().textContent, /Could not load/);
  const evil = await admin({ routes: () => J({ items: [{ ...TODOS.items[1], clientName: EVIL, projectName: EVIL, productName: EVIL, sku: EVIL, returnReason: EVIL }], counts: { mockups: 1, projects: 1 } }) });
  await evil.openTodo();
  const markup = html(evil.todo());
  assert.ok(!markup.includes('<img src=x') && markup.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('admin to do list: Open selects the project and its Mockups tab; a project that is not in the list says so', async () => {
  const c = await admin({ routes: (u) => (u.startsWith('/api/admin/mockup-todos') ? J(TODOS) : J({ groups: [adminGroup([adminMock()], { project: { projectNo: 'PRJ-26-005', name: 'EMEA gifts', clientId: 1 } })] })) });
  await c.openTodo();
  // the page's own project row: clicking it makes the page select the project and rebuild #detail
  const row = c.doc.createElement('div'); row.className = 'proj'; row.setAttribute('data-id', 'PRJ-26-005');
  row.click = () => {
    c.state.current = 'PRJ-26-005';
    c.nodes.detail.removeChild(c.nodes.tabs);
    const tabs = c.doc.createElement('div'); tabs.className = 'tabs';
    ['1', '2', '3'].forEach((n) => { const b = c.doc.createElement('button'); b.setAttribute('data-tab', n); tabs.appendChild(b); });
    c.nodes.tabs = tabs; c.nodes.detail.insertBefore(tabs, c.nodes.tabBody);
    c.T._adminTabs.sync();
  };
  c.doc.body.appendChild(row);
  const open = buttonsWithText(c.todo(), /^Open$/);
  click(open[1]); await flush();
  assert.equal(c.T._adminTabs.state.tab, 'mockups');
  assert.ok(c.calls.some((x) => x.url === '/api/admin/mockups?projectNo=PRJ-26-005'));
  assert.equal(c.nodes.tabs.children.filter((b) => b.attrs['data-ptab']).length, 3);
  // not in the page's list
  const d = await admin({ routes: () => J(TODOS) });
  await d.openTodo();
  click(buttonsWithText(d.todo(), /^Open$/)[1]); await flush();
  assert.match(d.live(d.todo()), /This project is not in the project list on this page\./);
  // the project that is already open: just switch the tab
  const e = await admin({ routes: (u) => (u.startsWith('/api/admin/mockup-todos') ? J(TODOS) : J({ groups: [adminGroup([adminMock()])] })) });
  await e.openTodo();
  click(buttonsWithText(e.todo(), /^Open$/)[0]); await flush();
  assert.equal(e.T._adminTabs.state.tab, 'mockups'); assert.ok(e.calls.some((x) => x.url === '/api/admin/mockups?projectNo=PRJ-26-002'));
});

test('admin Mockups tab: one card per product; images from the admin file route; no approve, return or reply; progress and gate banners', async () => {
  const c = await admin({ open: 'mockups', routes: () => J({ groups: [adminGroup([
    adminMock({ files: [{ id: 7, label: 'Draft front', contentType: 'image/png', size: 2048, round: null, uploadedBy: 'ops' }] }),
    adminMock({ id: 304, productName: 'Bottle', sku: 'BT-BTL-08', status: 'returned', round: 1, decision: { by: 'Fei', at: '2026-11-21T09:00', reason: 'Too small' }, files: [{ id: 8, label: 'Round one', contentType: 'image/png', size: 10, round: 1 }] }),
    adminMock({ id: 305, productName: 'Cap', status: 'submitted', round: 1, contentHash: HASH, files: [{ id: 9, label: 'Cap front', contentType: 'image/jpeg', size: 10, round: 1 }], comments: [{ id: 1, author: 'Fei', side: 'client', at: '2026-11-22T09:00', body: 'Nice' }] }),
    adminMock({ id: 306, productName: 'Mug', status: 'approved', round: 1, files: [{ id: 10, label: 'Mug', contentType: 'image/png', size: 10, round: 1 }] }),
  ], { progress: { ready: 3, total: 4 }, assets: [{ id: 5, name: 'logo.png', by: 'Megan', contentType: 'image/png', at: '2026-11-19T11:00', size: 100 }], removed: [adminMock({ id: 307, productName: 'Old', status: 'void', round: 1 })] })] }) });
  const body = c.body();
  assert.equal(body.querySelectorAll('.tb-product').length, 5);
  assert.match(body.textContent, /3 of 4 submitted to the client/);
  const srcs = allNodes(body).filter((n) => n.tag === 'img').map((n) => n.attrs.src).sort();
  assert.deepEqual(srcs, ['/api/admin/mockup-files/10', '/api/admin/mockup-files/5?kind=asset', '/api/admin/mockup-files/7', '/api/admin/mockup-files/8', '/api/admin/mockup-files/9']);
  assert.ok(!html(body).includes('/api/client/') && !html(body).includes('/api/media'));
  assert.match(body.textContent, /Round 1 in preparation \(the client cannot see these yet\)/);
  assert.match(body.textContent, /Next: round 2/); assert.match(body.textContent, /Reason: Too small/);
  assert.match(body.textContent, /Nice/);
  assert.ok(!buttonsWithText(body, /Approve|Return|Reply|Push/i).length, 'Cyndi cannot approve or return');
  assert.ok(buttonsWithText(body, /^Post comment$/).length > 0, 'Cyndi can comment (text and up to 10 images)');
  assert.equal(buttonsWithText(body, /^Upload file$/).length, 2, 'only todo and returned mockups take files');
  assert.equal(buttonsWithText(body, /^Remove$/).length, 1, 'only the file in preparation can be removed');
  assert.match(body.textContent, /No longer in the selection \(1\)/);
  const closed = await admin({ open: 'mockups', routes: () => J({ groups: [adminGroup([adminMock()], { selectionConfirmed: false, selectionStatus: 'draft' })] }) });
  assert.match(closed.body().textContent, /Shortlist is not confirmed yet \(Gate 1\)/); assert.ok(!buttonsWithText(closed.body(), /^Upload file$/).length);
  const reopened = await admin({ open: 'mockups', routes: () => J({ groups: [adminGroup([adminMock()], { selectionConfirmed: false, selectionOpen: true, selectionStatus: 'draft' })] }) });
  assert.match(reopened.body().textContent, /The client reopened the selection/); assert.match(reopened.body().textContent, /Upload and submit are paused/);
  const done = await admin({ open: 'mockups', routes: () => J({ groups: [adminGroup([adminMock({ status: 'approved', round: 1 })], { project: { projectNo: 'PRJ-26-002', name: 'Summit', phase: 'MOCKUP_APPROVED', clientId: 1 } })] }) });
  assert.match(done.body().textContent, /Every design is approved by the client \(Gate 2\)/);
});

test('admin Mockups tab: Cyndi sees "picked (not approved yet)" and "approved" per product', async () => {
  const two = () => [opt(601, 'A', 21), opt(602, 'B', 22)];
  const c = await admin({ open: 'mockups', routes: () => J({ groups: [adminGroup([
    adminMock({ id: 401, productName: 'Hoodie', status: 'submitted', round: 1, contentHash: HASH, options: two(), pickedOptionId: 602, picked: { label: 'B', by: 'Fei', at: '2026-11-25T09:00' }, files: [{ id: 22, label: 'B', contentType: 'image/png', size: 10, round: 1 }] }),
    adminMock({ id: 402, productName: 'Mug', status: 'approved', round: 1, options: two(), pickedOptionId: 601, picked: { label: 'A', by: 'Fei', at: '2026-11-25T09:00' }, files: [{ id: 21, label: 'A', contentType: 'image/png', size: 10, round: 1 }] }),
  ])] }) });
  const lines = c.body().querySelectorAll('.mw-picked-by').map((n) => n.textContent);
  assert.match(lines[0], /^Picked \(not approved yet\): option B by Fei/);
  assert.match(lines[1], /^Approved: option A by Fei/);
  assert.match(c.body().textContent, /picked by the client, not approved yet/);
});
test('admin Mockups tab: upload (png/jpeg/webp, 10 MB), remove, submit with confirmation and ensure send the right requests', async () => {
  let prep = false;
  const routes = (u, m) => {
    if (m === 'GET') return J({ groups: [adminGroup([adminMock({ files: prep ? [{ id: 7, label: 'Front', contentType: 'image/png', size: 100, round: null, uploadedBy: 'ops' }] : [] })])] });
    if (u.endsWith('/files') && m === 'POST') { prep = true; return J({ ok: true }, 201); }
    return J({ ok: true });
  };
  const c = await admin({ open: 'mockups', routes });
  const file = allNodes(c.body()).find((n) => n.tag === 'input' && n.attrs.type === 'file');
  assert.equal(file.attrs.accept, 'image/png,image/jpeg,image/webp');
  const submit = () => buttonsWithText(c.body(), /^Submit round 1 to client$/)[0];
  assert.equal(submit().disabled, true, 'submit needs a file first');
  const up = buttonsWithText(c.body(), /^Upload file$/)[0];
  file.files = [{ name: 'a.svg', type: 'image/svg+xml', size: 10 }]; fire(file, 'change');
  assert.match(c.body().textContent, /Only PNG, JPEG or WebP images can be uploaded\./); assert.equal(up.disabled, true);
  file.files = [{ name: 'a.png', type: 'image/png', size: 11 * 1024 * 1024 }]; fire(file, 'change');
  assert.match(c.body().textContent, /larger than 10 MB/);
  const good = { name: 'front.png', type: 'image/png', size: 100 };
  file.files = [good]; fire(file, 'change');
  const label = allNodes(c.body()).find((n) => n.tag === 'input' && n.attrs.maxlength === '80');
  label.value = ' Front view '; fire(label, 'input');
  click(buttonsWithText(c.body(), /^Upload file$/)[0]); await flush();
  const post = c.writes()[0];
  assert.equal(post.url, '/api/admin/mockups/303/files'); assert.equal(post.body.get('file'), good); assert.equal(post.body.get('label'), 'Front view');
  assert.equal(c.live(), 'File uploaded.');
  assert.equal(submit().disabled, false, 'a file in preparation enables submit');
  // remove the file in preparation
  click(buttonsWithText(c.body(), /^Remove$/)[0]); await flush();
  assert.deepEqual(c.writes()[1], { url: '/api/admin/mockups/303/files?fileId=7', method: 'DELETE', body: undefined });
  // submit asks first and says that no e-mail is sent
  click(submit());
  const dlg = c.doc.body.querySelector('.tb-overlay');
  assert.match(dlg.textContent, /no e-mail is sent/); assert.equal(c.writes().length, 2, 'nothing is sent before the confirmation');
  click(buttonsWithText(dlg, /^Submit$/)[0]); await flush();
  assert.deepEqual(c.writes()[2], { url: '/api/admin/mockups/303/submit', method: 'POST', body: {} });
  assert.equal(c.live(), 'Submitted to the client.');
  // ensure
  click(buttonsWithText(c.body(), /^Check for new products$/)[0]); await flush();
  assert.deepEqual(c.writes()[3], { url: '/api/admin/mockups/ensure', method: 'POST', body: { projectNo: 'PRJ-26-002' } });
});

test('admin Mockups tab: server refusals are shown as plain sentences', async () => {
  const cases = [
    [409, { error: 'x', code: 'NO_FILES' }, /Upload at least one file first\./],
    [409, { error: 'The selection sheet is being changed (Gate 1)', code: 'GATE1_NOT_CONFIRMED' }, /Shortlist is not confirmed yet \(Gate 1\)/],
    [409, { error: 'x', code: 'MOCKUP_VOID' }, /no longer in the selection/],
    [413, { error: 'The file must be smaller than 10 MB', code: 'FILE_TOO_LARGE' }, /smaller than 10 MB/],
    [503, { error: 'Image storage is not available', code: 'STORAGE_UNAVAILABLE' }, /Image storage is not available/],
    [429, { error: 'Too many requests', code: 'RATE_LIMITED' }, /Too many requests/],
  ];
  for (const [status, body, re] of cases) {
    const c = await admin({ open: 'mockups', routes: (u, m) => (m === 'GET' ? J({ groups: [adminGroup([adminMock({ files: [{ id: 7, label: 'Front', contentType: 'image/png', size: 1, round: null }] })])] }) : J(body, status)) });
    click(buttonsWithText(c.body(), /^Submit round 1 to client$/)[0]);
    click(buttonsWithText(c.doc.body.querySelector('.tb-overlay'), /^Submit$/)[0]); await flush();
    assert.match(c.doc.body.querySelector('.tb-overlay').textContent, re, `${status} ${body.code}`);
  }
  const missing = await admin({ open: 'mockups', routes: () => J({}, 404) });
  assert.match(missing.body().textContent, /Not available yet/); assert.ok(buttonsWithText(missing.body(), /^Retry$/).length);
  const forbidden = await admin({ open: 'mockups', routes: () => J({ error: 'x', code: 'UNAUTHENTICATED' }, 401) });
  assert.deepEqual(forbidden.authCalls, ['login']);
});

test('admin, preview mode: sample project, to do list and Mockups tab work without a request', async () => {
  const p = await admin({ current: '', search: '?preview=1', files: ['portal/dashboard/tabs-common.js', 'portal/dashboard/item-views.js', 'admin/project-tabs.js'], routes: () => { throw new Error('network used in preview'); } });
  await flush();
  const todo = p.todo();
  assert.ok(todo && p.doc.body.querySelector('#tbPreviewCard'));
  todo.open = true; fire(todo, 'toggle'); await flush(); await flush();
  assert.match(todo.querySelector('summary').textContent, /Mockup to do \(4\)/);
  assert.match(todo.textContent, /Embroidered Cap/); assert.match(todo.textContent, /The engraving is too small/);
  const card = p.doc.body.querySelector('#tbPreviewCard');
  click(card.querySelectorAll('button').find((b) => b.attrs['data-ptab'] === 'mockups')); await flush(); await flush();
  const text = card.textContent;
  assert.match(text, /Cap front \(draft\)/); assert.match(text, /3 of 4 submitted to the client/);
  assert.ok(!buttonsWithText(card, /Approve|Return/i).length);
  const submit = buttonsWithText(card, /^Submit round 1 to client$/)[0];
  click(submit); click(buttonsWithText(p.doc.body.querySelector('.tb-overlay'), /^Submit$/)[0]); await flush(); await flush();
  assert.match(card.textContent, /4 of 4 submitted to the client/);
  assert.equal(p.calls.length, 0, 'no network call at all');
  // the Open button of a row of another project only explains itself in preview
  click(buttonsWithText(todo, /^Open$/).find((b) => /PRJ-26-005/.test(b.attrs['aria-label'] || ''))); await flush();
  assert.match(todo.textContent, /Preview: this opens project PRJ-26-005/);
});

// ---------------------------------------------------------------- nav badge
function badgePage({ routes, search = '', signedIn = true, link = true }) {
  const b = boot({ page: 'admin', search, files: [], routes, globals: { setTimeout: () => 0, AdminAuth: { user: () => (signedIn ? { username: 'ops' } : null) } } });
  const nav = b.doc.createElement('nav'); nav.className = 'nav';
  const a = b.doc.createElement('a'); a.setAttribute('href', '/admin/projects.html'); a.textContent = 'Projects';
  if (link) nav.appendChild(a);
  b.doc.body.appendChild(nav);
  b.link = a;
  return b;
}
async function runBadge(b) {
  const vm = await import('node:vm');
  vm.runInContext(src('admin/mockup-badge.js'), b.sandbox, { filename: 'mockup-badge.js' });
  b.doc.listeners.filter((l) => l.type === 'DOMContentLoaded').forEach((l) => l.fn());
  await flush();
  return b;
}
test('nav badge: shows the number of waiting mockups, links to the to do list, hides on 0, on errors and when signed out', async () => {
  let b = await runBadge(badgePage({ routes: () => J({ counts: { mockups: 3, projects: 2 } }) }));
  assert.deepEqual(b.calls.map((c) => c.url), ['/api/admin/mockup-todos?countOnly=1']);
  const badge = b.link.querySelector('.mk-badge');
  assert.equal(badge.textContent, '3'); assert.ok(!badge.hasAttribute('hidden') && badge.hidden === false);
  assert.equal(b.link.attrs.href, '/admin/projects.html#mockup-todo');
  assert.equal(b.link.attrs['aria-label'], 'Projects, 3 mockups waiting for Cyndi');
  assert.equal(badge.attrs['aria-hidden'], 'true');
  assert.equal((await runBadge(badgePage({ routes: () => J({ counts: { mockups: 1 } }) }))).link.attrs['aria-label'], 'Projects, 1 mockup waiting for Cyndi');
  b = await runBadge(badgePage({ routes: () => J({ counts: { mockups: 250 } }) }));
  assert.equal(b.link.querySelector('.mk-badge').textContent, '99+');
  for (const r of [() => J({ counts: { mockups: 0 } }), () => J({ error: 'x' }, 401), () => J({ error: 'x' }, 500), () => J({}), () => J({ counts: { mockups: 'many' } }), () => ({ network: true })]) {
    const x = await runBadge(badgePage({ routes: r }));
    const bd = x.link.querySelector('.mk-badge');
    assert.ok(!bd || bd.hidden === true, 'hidden');
    assert.equal(x.link.attrs.href, '/admin/projects.html');
  }
  const out = await runBadge(badgePage({ routes: () => J({ counts: { mockups: 2 } }), signedIn: false }));
  assert.equal(out.calls.length, 0, 'no request while signed out');
  const prev = await runBadge(badgePage({ routes: () => J({ counts: { mockups: 2 } }), search: '?preview=1' }));
  assert.equal(prev.calls.length, 0, 'no request in preview');
  const none = await runBadge(badgePage({ routes: () => J({ counts: { mockups: 2 } }), link: false }));
  assert.equal(none.calls.length, 0, 'a page without the Projects link is left alone');
  // other scripts can refresh the number
  let n = 3;
  const live = await runBadge(badgePage({ routes: () => J({ counts: { mockups: n } }) }));
  n = 1; await live.sandbox.CyndiMockupBadge.refresh(); await flush();
  assert.equal(live.link.querySelector('.mk-badge').textContent, '1');
});

test('admin shell: every admin page loads admin-shell.js right after admin-auth.js (it replaces the badge scripts); the shell writes only text', () => {
  const dir = new URL('admin/', PUBLIC).pathname;
  const pages = readdirSync(dir).filter((f) => f.endsWith('.html') && !['customers.html', 'client-users.html'].includes(f));
  assert.ok(pages.length >= 11, `expected the admin pages, got ${pages}`);
  for (const f of pages) {
    const page = readFileSync(path.join(dir, f), 'utf8');
    assert.match(page, /<script src="\/admin\/admin-auth\.js"><\/script>\s*<script src="\/admin\/admin-shell\.js\?v=c1"><\/script>/, f);
    assert.doesNotMatch(page, /mockup-badge\.js|request-badge\.js/, `${f}: the old badge scripts are not loaded any more`);
  }
  const code = stripComments(src('admin/admin-shell.js'));
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(code));
  assert.ok(!/on(click|error|load)\s*=/.test(code));
});
test('P3 files: no innerHTML sink with data, no /api/media, nothing for e-mail, Cyndi side has no approve route', () => {
  for (const f of ['portal/dashboard/mockups-tab.js', 'admin/project-tabs.js', 'admin/mockup-badge.js']) {
    const code = stripComments(src(f));
    assert.ok(!/\.innerHTML\s*=\s*[^'"]/.test(code) && !/insertAdjacentHTML|outerHTML/.test(code), f);
    assert.ok(!code.includes('/api/media'), f);
    assert.ok(!/mailto:|sendMail|\/api\/[a-z/-]*(email|mail)/i.test(code), f);
  }
  const adminCode = stripComments(src('admin/project-tabs.js'));
  assert.ok(!/\/approve|\/return['"`]/.test(adminCode), 'no approve or return call on the Cyndi side');
  assert.ok(!/projects\/' \+ enc\(proj\.no\) \+ '\/mockups|\/api\/admin\/projects\/.*\/mockups/.test(adminCode), 'the old project-scoped mockup paths are gone');
  // the client tab calls only the real client paths
  const clientCode = src('portal/dashboard/mockups-tab.js');
  for (const p of ['/api/client/mockups', '/api/client/mockup-files/', '/approve', '/return', '/comments', '/assets']) assert.ok(clientCode.includes(p), p);
});
// ---------------------------------------------------------------- product thumbnail and latest design (both sides)
test('Mockups tab: the queue and the preview show the product thumbnail (placeholder without image), the large latest design with status, round and time, and a placeholder before any design', async () => {
  const c = await portal({ groups: [group([
    card({ id: 11, image: '/img/hd.png', round: 2, updatedAt: '2026-11-25T09:00', files: [{ id: 102, label: 'Front', contentType: 'image/png', size: 10, round: 2 }] }),
    card({ id: 12, productId: 'p2', productName: 'Cap', image: '', status: 'approved', files: [{ id: 104, label: 'Cap', contentType: 'image/png', size: 10, round: 1 }] }),
    card({ id: 13, productId: 'p3', productName: 'Tote', status: 'submitted', files: [], latestFile: null }),
  ])] });
  const pv = () => c.section.querySelector('.mw-preview');
  assert.equal(pv().querySelector('.tb-prodhead img.tb-prodthumb').attrs.src, '/img/hd.png');
  assert.match(pv().querySelector('.tb-prodhead').textContent, /Hoodie[\s\S]*SKU CW-HOOD-01/);
  assert.equal(c.section.querySelectorAll('.mw-item').length, 3, 'every product is in the one list');
  assert.equal(c.section.querySelectorAll('.mw-item img.thumb')[0].attrs.src, '/img/hd.png');
  const big = pv().querySelector('.tb-latestimg');
  assert.equal(big.attrs.src, '/api/client/mockup-files/102');
  const head = pv().querySelector('.mw-phead');
  assert.match(head.querySelector('.tb-vstatus').textContent, /Round 2/);
  assert.match(head.querySelector('.tb-vstatus').textContent, /Updated/);
  assert.equal(head.querySelectorAll('.pill').length, 1, 'one status badge in the preview header');
  assert.ok(!pv().querySelector('.tb-latestmeta') && !/Latest design/.test(pv().textContent), 'status and round are not repeated below the header');
  assert.match(head.querySelector('.tb-prodhead').textContent, /Your note:/);
  const open = pv().querySelector('.tb-fulllink');
  assert.equal(open.attrs.href, '/api/client/mockup-files/102'); assert.equal(open.attrs.target, '_blank');
  click(pv().querySelector('.tb-latestbtn'));
  assert.ok(overlay(c).querySelector('.tb-lightbox img'), 'click opens the lightbox');
  assert.equal(overlay(c).querySelector('.tb-lightbox img').attrs.src, '/api/client/mockup-files/102');
  keydown(c, 'Escape');
  click(c.section.querySelectorAll('.mw-item')[2]);
  assert.ok(pv().querySelector('.tb-prodhead .tb-noimg') && !pv().querySelector('.tb-prodhead img'), 'neutral placeholder without a Showcase image');
  click(c.section.querySelectorAll('.mw-item')[1]);
  assert.match(pv().textContent, /Tote/); assert.match(pv().textContent, /Design not uploaded yet/); assert.ok(!pv().querySelector('.tb-latestimg'));
});
test('portal dashboard: the address bar follows the tab on screen (?view=), so a reload or a shared link opens the same tab', async () => {
  const vm = await import('node:vm');
  const page = readFileSync(new URL('portal/dashboard/index.html', PUBLIC), 'utf8');
  const from = page.indexOf('function syncViewUrl(v,project,step){');
  const fn = page.slice(from, page.indexOf('\n}\n', from) + 3);
  assert.match(page, /syncViewUrl\(v,project,step\);\s*window\.scrollTo/, 'setView calls it');
  const run = (start, v, project, step) => {
    const loc = { href: start };
    const ctx = { URL, location: { get href() { return loc.href; } }, history: { replaceState(_s, _t, u) { loc.href = new URL(u, 'http://x').href; } } };
    vm.runInNewContext(`${fn}; syncViewUrl(${JSON.stringify(v)}, ${JSON.stringify(project || '')}, ${JSON.stringify(step || '')});`, ctx);
    return new URL(loc.href).search + new URL(loc.href).hash;
  };
  const base = 'http://x/portal/dashboard/';
  assert.equal(run(base + '?view=requisitions', 'tab-mockups'), '?view=tab-mockups', 'the reported case: Mockups tab with a requisitions URL');
  assert.equal(run(base + '?view=requisitions#mockups', 'portals'), '?view=requisitions', 'a stale tab hash is dropped when another tab opens');
  assert.equal(run(base + '#mockups?project=PRJ-26-005', 'tab-mockups'), '?view=tab-mockups#mockups?project=PRJ-26-005', 'its own hash stays');
  assert.equal(run(base + '?view=inventory', 'projects'), '', 'Projects is the default screen: no parameter');
  assert.equal(run(base + '?view=projects', 'project', 'PRJ-26-003', 'shortlist'), '?project=PRJ-26-003&step=shortlist', 'a project page replaces ?view=');
  assert.equal(run(base + '?project=PRJ-26-003&step=mockups', 'project', 'PRJ-26-003', 'overview'), '?project=PRJ-26-003', 'the overview has no step');
  assert.equal(run(base + '?project=PRJ-26-003&step=mockups', 'portals'), '?view=requisitions', 'leaving a project drops project and step');
  assert.equal(run(base, 'portals'), '?view=requisitions');
});
// ---------------------------------------------------------------- multi-image designs and images in comments
const setOf = (n, round = 1) => Array.from({ length: n }, (_, i) => ({ id: 500 + i, label: `Image ${i + 1}`, contentType: 'image/png', size: 100, round, position: i + 1 }));
const keydown = (c, key) => { let stopped = false; c.doc.listeners.filter((l) => l.type === 'keydown').forEach((l) => l.fn({ key, preventDefault() { stopped = true; } })); return stopped; };
const viewerOf = (c) => c.doc.body.querySelector('.tb-viewer');
const viewerSrc = (c) => viewerOf(c).querySelector('.tb-lightbox img').attrs.src;
const pickFiles = (input, files) => { input.files = files; fire(input, 'change'); };
const PNG = (name = 'a.png', size = 100) => ({ name, type: 'image/png', size });
test('gallery: the preview shows the current image with a "1 / N" counter, ~48px thumbnails switch it, a click opens the viewer; one image shows no counter and no thumbnails', async () => {
  const c = await portal({ groups: [group([card({ files: setOf(3) }), card({ id: 12, productId: 'p2', productName: 'Cap', files: setOf(1).map((f) => ({ ...f, id: 700 })) })])] });
  const multi = c.section.querySelector('.mw-preview');
  const img = () => multi.querySelector('.tb-latestimg');
  assert.equal(img().attrs.src, '/api/client/mockup-files/500'); assert.equal(multi.querySelector('.tb-counter').textContent, '1 / 3');
  const thumbs = multi.querySelectorAll('.tb-thumbbtn');
  assert.deepEqual(thumbs.map((t) => t.querySelector('img').attrs.src), ['/api/client/mockup-files/500', '/api/client/mockup-files/501', '/api/client/mockup-files/502']);
  assert.equal(thumbs[0].attrs['aria-current'], 'true');
  click(thumbs[1]);
  assert.equal(img().attrs.src, '/api/client/mockup-files/501'); assert.equal(multi.querySelector('.tb-counter').textContent, '2 / 3');
  assert.equal(multi.querySelector('.tb-fulllink').attrs.href, '/api/client/mockup-files/501');
  assert.ok(!thumbs[0].hasAttribute('aria-current') && thumbs[1].attrs['aria-current'] === 'true');
  // the viewer opens at the current image; Next / Previous and the arrow keys move; Escape and Close leave
  click(multi.querySelector('.tb-latestbtn'));
  assert.ok(viewerOf(c)); assert.equal(viewerSrc(c), '/api/client/mockup-files/501'); assert.match(viewerOf(c).textContent, /2 \/ 3/);
  assert.equal(viewerOf(c).querySelector('a.tb-fulllink').attrs.href, '/api/client/mockup-files/501'); assert.equal(viewerOf(c).querySelector('a.tb-fulllink').textContent, 'Open full size');
  assert.equal(keydown(c, 'ArrowRight'), true); assert.equal(viewerSrc(c), '/api/client/mockup-files/502'); assert.match(viewerOf(c).textContent, /3 \/ 3/);
  keydown(c, 'ArrowRight'); assert.equal(viewerSrc(c), '/api/client/mockup-files/500', 'wraps around');
  keydown(c, 'ArrowLeft'); assert.equal(viewerSrc(c), '/api/client/mockup-files/502');
  click(c.btn(/^Previous$/, viewerOf(c))); assert.equal(viewerSrc(c), '/api/client/mockup-files/501');
  click(c.btn(/^Next$/, viewerOf(c))); assert.equal(viewerSrc(c), '/api/client/mockup-files/502');
  keydown(c, 'Escape');
  assert.equal(viewerOf(c), null); assert.equal(c.doc.listeners.filter((l) => l.type === 'keydown').length, 0, 'the key listener is removed on close');
  click(multi.querySelector('.tb-latestbtn')); click(c.btn(/^Close$/, viewerOf(c))); assert.equal(viewerOf(c), null);
  // one image (the second product): no counter, no thumbnails, the viewer has no Previous / Next
  click(c.section.querySelectorAll('.mw-item')[1]);
  const single = c.section.querySelector('.mw-preview');
  assert.ok(!single.querySelector('.tb-counter') && !single.querySelector('.tb-thumbbtn'));
  click(single.querySelector('.tb-latestbtn')); assert.ok(viewerOf(c) && !c.btn(/^(Previous|Next)$/, viewerOf(c))); keydown(c, 'Escape');
  assert.ok(!html(c.section).includes('/api/media'));
});
test('gallery: only the newest round counts, a removed or hostile image never breaks it, and every image URL is the access-checked route', async () => {
  const files = [...setOf(2, 1), ...setOf(3, 2).map((f, i) => ({ ...f, id: 600 + i })), { id: '9"><b>', label: EVIL, contentType: 'image/png', round: 2, position: 4 }];
  const c = await portal({ groups: [group([card({ round: 2, files })])] });
  const box = c.section.querySelector('.tb-latestbox');
  assert.equal(box.querySelector('.tb-counter').textContent, '1 / 4');
  const urls = box.querySelectorAll('img').map((n) => n.attrs.src);
  assert.ok(urls.length === 5 && urls.every((u) => u.startsWith('/api/client/mockup-files/')), JSON.stringify(urls));
  assert.ok(!urls.includes('/api/client/mockup-files/500'), 'round 1 is not shown');
  assert.ok(urls.includes('/api/client/mockup-files/9%22%3E%3Cb%3E'), 'the id is URL-encoded inside the route'); assert.ok(!html(c.section).includes('<img src=x'));
});
test('comments with images: the picker takes up to 10 PNG / JPEG / WebP files of 10 MB (25 MB together), refuses the rest on the client side, and the post is multipart with the right field names', async () => {
  const c = await portal({ groups: [group([card()])], extra: (u, m) => (m === 'POST' ? J({ ok: true }) : undefined) });
  const box = c.section.querySelector('.tb-commentbox');
  const input = box.querySelector('input[type=file]');
  assert.equal(input.attrs.accept, 'image/png,image/jpeg,image/webp'); assert.ok(input.hasAttribute('multiple'));
  assert.match(box.textContent, /Up to 10 images, PNG, JPEG or WebP, 10 MB each, 25 MB together/);
  pickFiles(input, [{ name: 'a.svg', type: 'image/svg+xml', size: 10 }]);
  assert.match(box.textContent, /Up to 10 images, PNG, JPEG or WebP, 10 MB each, 25 MB together\./); assert.equal(box.querySelectorAll('.tb-pickedlist li').length, 0);
  pickFiles(input, [PNG('big.png', 11 * 1024 * 1024)]); assert.equal(box.querySelectorAll('.tb-pickedlist li').length, 0);
  const [f1, f2] = [PNG('1.png'), { name: '2.jpg', type: 'image/jpeg', size: 5 }];
  pickFiles(input, [f1, f2]); assert.equal(box.querySelectorAll('.tb-pickedlist li').length, 2);
  pickFiles(input, Array.from({ length: 9 }, (_, i) => PNG(`m${i}.png`))); assert.equal(box.querySelectorAll('.tb-pickedlist li').length, 10, 'an 11th image is refused');
  assert.match(box.querySelector('.tb-msg-err').textContent, /Up to 10 images/);
  for (let i = 0; i < 8; i += 1) click(buttonsWithText(box, /^Remove$/)[2]);
  assert.equal(box.querySelectorAll('.tb-pickedlist li').length, 2, 'a picked image can be removed again');
  pickFiles(input, [PNG('big1.png', 10 * 1024 * 1024), PNG('big2.png', 10 * 1024 * 1024), PNG('big3.png', 10 * 1024 * 1024)]);
  assert.match(box.querySelector('.tb-msg-err').textContent, /together can be at most 25 MB/);
  assert.equal(box.querySelectorAll('.tb-pickedlist li').length, 4, 'two 10 MB images fit under 25 MB, the third does not');
  for (let i = 0; i < 2; i += 1) click(buttonsWithText(box, /^Remove$/)[2]);
  const ta = box.querySelector('textarea'); ta.value = 'See the marks'; fire(ta, 'input');
  click(c.btn(/^Post comment$/)); await flush();
  const post = c.posts()[0];
  assert.equal(post.url, '/api/client/mockups/11/comments');
  assert.equal(post.body.get('body'), 'See the marks'); assert.deepEqual(post.body.getAll('images'), [f1, f2]);
  // without pictures it stays JSON
  const d = await portal({ groups: [group([card()])], extra: (u, m) => (m === 'POST' ? J({ ok: true }) : undefined) });
  const t2 = d.section.querySelector('.tb-commentbox textarea'); t2.value = 'Only words'; fire(t2, 'input');
  click(d.btn(/^Post comment$/)); await flush();
  assert.deepEqual(d.posts()[0].body, { body: 'Only words' });
});
test('request changes with images: the panel has the same picker, sends multipart (round, reason, contentHash, images) and JSON without pictures', async () => {
  const c = await portal({ groups: [group([card({ round: 3 })])], extra: (u, m) => (m === 'POST' ? J({ ok: true }) : undefined) });
  const form = c.section.querySelector('.mw-change');
  const input = form.querySelector('input[type=file]');
  assert.ok(input && /Up to 10 images/.test(form.textContent));
  const [a, b, x] = [PNG('a.png'), PNG('b.png'), PNG('c.png')];
  pickFiles(input, [a, b, x, ...Array.from({ length: 8 }, (_, i) => PNG(`z${i}.png`))]);
  assert.equal(form.querySelectorAll('.tb-pickedlist li').length, 10, 'the 11th image is refused');
  for (let i = 0; i < 7; i += 1) click(buttonsWithText(form, /^Remove$/)[3]);
  const ta = form.querySelector('textarea'); ta.value = 'Make it bigger'; fire(ta, 'input');
  click(c.btn(/^Request changes$/)); await flush();
  const post = c.posts()[0];
  assert.equal(post.url, '/api/client/mockups/11/return');
  assert.deepEqual(['round', 'reason', 'contentHash'].map((k) => post.body.get(k)), ['3', 'Make it bigger', HASH]); assert.deepEqual(post.body.getAll('images'), [a, b, x]);
  const d = await portal({ groups: [group([card({ round: 3 })])], extra: (u, m) => (m === 'POST' ? J({ ok: true }) : undefined) });
  const t = d.section.querySelector('.mw-change textarea'); t.value = 'Words only'; fire(t, 'input');
  click(d.btn(/^Request changes$/)); await flush();
  assert.deepEqual(d.posts()[0].body, { round: 3, reason: 'Words only', contentHash: HASH });
});
test('images in comments and in the return reason: small thumbnails from the comment route, a click opens the viewer; text stays text', async () => {
  const dec = { by: 'Fei', at: '2026-11-24T12:00', reason: 'See the marks', images: [{ id: 41, contentType: 'image/png', position: 1 }, { id: 42, contentType: 'image/jpeg', position: 2 }] };
  const comments = [
    { id: 1, side: 'client', author: 'Fei', at: '2026-11-24T12:00', body: 'See the marks', kind: 'return', images: dec.images },
    { id: 2, side: 'cyndi', author: 'Cyndi', at: '2026-11-25T09:00', body: EVIL, kind: 'comment', images: [{ id: 43, contentType: 'image/webp', position: 1 }] },
  ];
  const c = await portal({ groups: [group([card({ status: 'returned', decision: dec, comments })])] });
  const box = c.section.querySelector('.info.tb-returned');
  assert.deepEqual(box.querySelectorAll('.tb-cimg').map((n) => n.attrs.src), ['/api/client/mockup-files/41?kind=comment', '/api/client/mockup-files/42?kind=comment']);
  const items = c.section.querySelectorAll('.tb-thread li');
  assert.equal(items.length, 2); assert.match(items[0].textContent, /Changes requested/);
  assert.deepEqual(items[1].querySelectorAll('.tb-cimg').map((n) => n.attrs.src), ['/api/client/mockup-files/43?kind=comment']);
  assert.ok(!html(c.section).includes('<img src=x'), 'hostile text is escaped');
  click(box.querySelectorAll('.tb-cimgbtn')[1]);
  assert.equal(viewerSrc(c), '/api/client/mockup-files/42?kind=comment'); assert.match(viewerOf(c).textContent, /2 \/ 2/);
  keydown(c, 'Escape');
});
test('admin: several images are uploaded one request each (up to 12), the 13th is blocked client-side, the first image is labelled Main image, Up / Down post the new order', async () => {
  const prep = [7, 8, 9].map((id, i) => ({ id, label: `Img ${i + 1}`, contentType: 'image/png', size: 100, round: null, uploadedBy: 'ops', position: i + 1 }));
  const c = await admin({ open: 'mockups', routes: (u, m) => (m === 'GET' ? J({ groups: [adminGroup([adminMock({ files: prep })])] }) : J({ ok: true }, 201)) });
  const body = c.body();
  assert.match(body.textContent, /Main image/); assert.equal(body.querySelectorAll('tbody tr').filter((r) => /Main image/.test(r.textContent)).length, 1);
  const ups = buttonsWithText(body, /^Up$/); const downs = buttonsWithText(body, /^Down$/);
  assert.equal(ups.length, 3); assert.equal(ups[0].disabled, true); assert.equal(downs[2].disabled, true);
  click(downs[0]); await flush();
  assert.deepEqual(c.writes()[0], { url: '/api/admin/mockups/303/reorder', method: 'POST', body: { fileIds: [8, 7, 9] } });
  click(buttonsWithText(c.body(), /^Up$/)[2]); await flush();
  assert.deepEqual(c.writes()[1].body, { fileIds: [7, 9, 8] });
  // upload: the input takes several files; more than the room left is refused before any request
  const file = allNodes(c.body()).find((n) => n.tag === 'input' && n.attrs.type === 'file');
  assert.ok(file.hasAttribute('multiple'));
  const [p, q] = [PNG('p.png'), PNG('q.png')];
  file.files = [p, q, ...Array.from({ length: 8 }, (_, i) => PNG(`x${i}.png`))]; fire(file, 'change');
  assert.match(c.body().textContent, /A design holds up to 12 images \(3 already uploaded\)\./); assert.equal(buttonsWithText(c.body(), /^Upload file$/)[0].disabled, true);
  file.files = [p, q]; fire(file, 'change');
  click(buttonsWithText(c.body(), /^Upload file$/)[0]); await flush();
  const posts = c.writes().filter((x) => x.url === '/api/admin/mockups/303/files');
  assert.equal(posts.length, 2); assert.deepEqual(posts.map((x) => x.body.get('file')), [p, q]);
  assert.match(c.body().textContent, /Submit round 1 to client/); assert.match(c.body().textContent, /replace/);
  const seventh = await admin({ open: 'mockups', routes: () => J({ groups: [adminGroup([adminMock({ files: [...prep, ...[10, 11, 12, 13, 14, 15, 16, 17, 18].map((id) => ({ ...prep[0], id }))] })])] }) });
  const f6 = allNodes(seventh.body()).find((n) => n.tag === 'input' && n.attrs.type === 'file');
  f6.files = [p]; fire(f6, 'change');
  assert.match(seventh.body().textContent, /A design holds up to 12 images \(12 already uploaded\)\./);
});
test('admin: the gallery shows the submitted set from the admin route, Cyndi can comment with up to 10 images, comment images use the admin route, nothing else is reachable', async () => {
  const sent = setOf(3).map((f) => ({ ...f, uploadedBy: 'ops' }));
  const comments = [{ id: 1, side: 'client', author: 'Fei', at: '2026-11-22T09:00', body: 'Nice', kind: 'comment', images: [{ id: 61, contentType: 'image/png', position: 1 }] }];
  const c = await admin({ open: 'mockups', routes: (u, m) => (m === 'GET' ? J({ groups: [adminGroup([adminMock({ id: 305, status: 'submitted', round: 1, contentHash: HASH, files: sent, comments })])] }) : J({ ok: true })) });
  const body = c.body();
  assert.equal(body.querySelector('.tb-counter').textContent, '1 / 3'); assert.equal(body.querySelectorAll('.tb-thumbbtn').length, 3);
  const urls = allNodes(body).filter((n) => n.tag === 'img').map((n) => n.attrs.src);
  assert.ok(urls.every((u) => u.startsWith('/api/admin/mockup-files/')), JSON.stringify(urls)); assert.ok(urls.includes('/api/admin/mockup-files/61?kind=comment'));
  assert.ok(!html(body).includes('/api/client/') && !html(body).includes('/api/media'));
  click(body.querySelector('.tb-latestbtn')); assert.ok(viewerOf(c)); keydown(c, 'ArrowRight'); assert.equal(viewerSrc(c), '/api/admin/mockup-files/501'); keydown(c, 'Escape');
  const box = body.querySelector('.tb-commentbox'); const input = box.querySelector('input[type=file]');
  const [a, b] = [PNG('a.png'), PNG('b.png')];
  pickFiles(input, [a, b]);
  const ta = box.querySelector('textarea'); ta.value = 'Updated colours'; fire(ta, 'input');
  click(buttonsWithText(box, /^Post comment$/)[0]); await flush();
  const post = c.writes()[0];
  assert.equal(post.url, '/api/admin/mockups/305/comments'); assert.equal(post.body.get('body'), 'Updated colours'); assert.deepEqual(post.body.getAll('images'), [a, b]);
  assert.ok(!buttonsWithText(body, /Approve|Return/i).length, 'still no approve or return on Cyndi side');
});
test('viewer and buyer see no Mockups tab and no image control at all; a designer comments with images but has no return button', async () => {
  for (const caps of [['catalog.view', 'shortlist.view'], ['catalog.view', 'shortlist.view', 'price.view', 'order.confirm']]) {
    const ctx = boot({ routes: (u) => (u === '/api/client/me' ? ME(caps) : J({ groups: [] })) });
    ctx.T.bootstrap(); await flush();
    assert.ok(ctx.nodes.navMock.hasClass('hidden'), 'no Mockups tab');
    assert.ok(!allNodes(ctx.nodes.secMock).some((n) => n.tag === 'input' && n.attrs.type === 'file'));
  }
  const d = await portal({ caps: CAPS.designer, groups: [group([card()])] });
  assert.ok(d.section.querySelector('.tb-commentbox input[type=file]')); assert.ok(!d.btn(/^Return with reason$/));
});
test('workspace: choosing any row opens it (marked and focused); empty groups are hidden', async () => {
  const c = await portal({ groups: [group([card({ id: 11 }), card({ id: 12, productId: 'p2', productName: 'Cap', sku: 'KP-CAP-02' }), card({ id: 13, productId: 'p3', productName: 'Tote', sku: 'BG-TP-12', status: 'approved', decision: { by: 'Fei', at: '2026-11-25T09:00', reason: null } })])] });
  assert.deepEqual(c.section.querySelectorAll('.mw-gh').map((t) => t.textContent), ['Action needed (2)', 'Approved (1)'], 'Pending Cyndi is hidden while empty');
  const items = c.section.querySelectorAll('.mw-item');
  assert.deepEqual(items.map((i) => i.attrs['aria-current'] || null), ['true', null, null]);
  click(items[1]);
  assert.match(c.section.querySelector('.mw-preview').textContent, /Cap/);
  assert.deepEqual(c.section.querySelectorAll('.mw-item').map((i) => i.attrs['aria-current'] || null), [null, 'true', null]);
  assert.equal(c.doc.activeElement.attrs['data-mw-item'], '12', 'focus stays on the chosen product');
  click(c.section.querySelectorAll('.mw-item')[2]);
  assert.match(c.section.querySelector('.mw-preview').textContent, /Tote/); assert.equal(c.section.querySelectorAll('.mw-item').length, 3);
  assert.equal(c.section.querySelectorAll('.mw-preview').length, 1); assert.equal(c.section.querySelectorAll('.mw-panel').length, 1);
});
test('workspace: a designer sees the queue, the preview and the thread but no decision controls; a viewer-only role gets no comment box', async () => {
  const d = await portal({ caps: CAPS.designer, groups: [group([card()])] });
  assert.ok(d.section.querySelector('.mw-queue') && d.section.querySelector('.mw-preview') && d.section.querySelector('.mw-panel'));
  assert.ok(!d.btn(/^Approve$|^Request changes$/) && !d.section.querySelector('.mw-decide'));
  assert.match(d.section.querySelector('.mw-panel').textContent, /Waiting for approval by your company admin\./);
  assert.ok(d.section.querySelector('.tb-commentbox'), 'a designer may comment');
});
test('workspace: no version compare (earlier rounds only as a collapsed read-only list), no e-mail promise, no innerHTML', () => {
  const code = stripComments(src('portal/dashboard/mockups-tab.js'));
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(code));
  assert.ok(!/compare|history of/i.test(code.replace(/removed\.length|tb-history/g, '')), 'nothing to compare');
  assert.match(code, /h\('details', \{ class: 'mw-earlier tb-history' \}/, 'earlier rounds are collapsed');
  assert.ok(!/e-?mail/i.test(code));
  const css = src('portal/dashboard/tabs.css');
  assert.match(css, /\.mw\{display:grid;grid-template-columns:minmax\(0,260px\) minmax\(0,1fr\) minmax\(0,260px\)/, 'list 260 | preview (the rest) | panel 260'); assert.ok(!/1360px|#view-tab-mockups\.active\)\{max-width/.test(css), 'the page keeps the normal 1120 px content width'); assert.match(css, /\.mw>\*\{min-width:0\}/); assert.match(css, /\.mw-itext b\{display:-webkit-box;-webkit-line-clamp:2/, 'names clamp to 2 lines'); assert.match(css, /\.mw-preview,\.mw-panel\{position:relative;z-index:1;isolation:isolate/, 'own stacking context'); assert.ok(!/\.mw-bar\{/.test(css));
  assert.match(css, /@media\(max-width:700px\)\{\.mw\{grid-template-columns:minmax\(0,1fr\)\}/, 'stacked on a narrow screen');
  assert.match(css, /body\.in-project #view-tab-mockups \.tb-bar\{display:none\}/, 'inside a project the queue replaces the status filter');
});

test('workspace rows: the full name and subtitle are tooltips; the panel has Approve and Request changes side by side and a compact Add images button', async () => {
  const long = 'DEMO 22oz Van Metro Sport Bottle — Push/Pull Cap 4CP Duplex';
  const c = await portal({ groups: [group([card({ productName: long })])] });
  const row = c.section.querySelector('.mw-item');
  assert.equal(row.querySelector('.mw-itext b').attrs.title, long); assert.ok(row.querySelector('.mw-isub').attrs.title);
  const bar = c.section.querySelector('.mw-actions');
  assert.deepEqual(bar.querySelectorAll('button').map((b) => b.textContent), ['Approve', 'Request changes']);
  const t = c.section.querySelector('.mw-panel').textContent;
  assert.ok(t.indexOf('To request changes, say what should be different') < t.indexOf('ApproveRequest changes'), 'the buttons come after the request-changes form');
  assert.ok(t.indexOf('Action needed') < t.indexOf('To request changes'), 'status first');
  assert.ok(c.btn(/^Request changes$/).disabled, 'Request changes is disabled without a reason');
  assert.equal(c.section.querySelector('.mw-change textarea').attrs.rows, '3');
  assert.ok(c.btn(/^Add images$/, c.section.querySelector('.mw-change')), 'a small Add images button');
});
test('workspace rows: every row shows the three-dot flow under the name and subtitle, with visible colours, outside any clipped single-line container', async () => {
  const c = await portal({ groups: [group([card({ id: 11 }), card({ id: 12, productId: 'p2', productName: 'Cap', status: 'todo', round: 0, files: [], latestFile: null }), card({ id: 13, productId: 'p3', productName: 'Mug', status: 'approved' })])] });
  const rows = c.section.querySelectorAll('.mw-item');
  assert.equal(rows.length, 3);
  rows.forEach((r) => {
    const f = r.querySelector('.mw-flow');
    assert.ok(f, 'the flow is in every row');
    assert.equal(f.querySelectorAll('.mw-fdot').length, 3);
    const kids = r.querySelector('.mw-itext').children.map((n) => n.className);
    assert.ok(kids.indexOf('mw-flow') > kids.findIndex((k) => /mw-isub/.test(k)), 'the flow comes after the subtitle');
    for (let p = f.parentNode; p && p !== r; p = p.parentNode) assert.ok(!/\bmw-isub\b|\btb-sub\b/.test(p.className), 'the flow is not inside a single-line ellipsis text element');
  });
  const css = src('portal/dashboard/tabs.css');
  for (const col of ['green:#15803D', 'amber:#F59E0B', 'blue:#3B82F6', 'grey:#C5CAD3']) { const [n, v] = col.split(':'); assert.match(css, new RegExp(`\\.mw-${n}\\{background:${v}\\}`), `the dot colour .mw-${n} is defined`); }
  assert.match(css, /\.mw-flow\{display:flex;[^}]*overflow:visible/, 'the flow itself is never clipped');
  assert.match(css, /\.mw-fdot\{[^}]*width:10px;height:10px/);
});
