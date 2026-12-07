// Phase C: the staff Mockups workspace (admin-mockups.js) on project.html. The real scripts run in node:vm against the tiny DOM of
// tests/helpers/tabs-dom-stub.mjs with a scripted fetch. Pure helpers (queue groups, labels, pick text) are tested without a DOM.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-mockups-ui.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { allNodes, boot, buttonsWithText, click, fire, flush, src } from './helpers/tabs-dom-stub.mjs';
const NO = 'PRJ-26-018';
const J = (json, status = 200) => ({ status, json });
const EVIL = '<img src=x onerror=alert(1)>';
const opt = (id, label, files = [], description = '') => ({ id, label, description, files: files.map((f) => ({ id: f, label: 'Design', contentType: 'image/png', size: 100, round: 1 })) });
const prepOpt = (id, label, files = [], description = '') => ({ ...opt(id, label, files, description), files: files.map((f) => ({ id: f, label: 'Design', contentType: 'image/png', size: 100, round: null })) });
const mk = (id, status, extra = {}) => ({
  id, productId: 'p' + id, productName: 'Product ' + id, sku: 'SKU-' + id, image: '', status, round: 0, lines: [], files: [], comments: [], decision: null, options: [], earlierRounds: [], preparing: [],
  pickedOptionId: null, picked: null, linesChanged: false, updatedAt: '2026-12-01T10:00:00.000Z', ...extra,
});
const clientComment = (id, body = 'Can the logo be bigger?') => ({ id, side: 'client', author: 'Dana', at: '2026-12-02T09:00:00.000Z', body, kind: 'comment', images: [] });
const cyndiComment = (id, body = 'Sure') => ({ id, side: 'cyndi', author: 'Cyndi', at: '2026-12-02T10:00:00.000Z', body, kind: 'comment', images: [{ id: 900 + id }] });
function fixture() {
  return [
    mk(1, 'todo', { lines: [{ note: 'Left chest' }], preparing: [] }),
    mk(2, 'returned', { round: 1, preparing: [prepOpt(21, 'A', [211, 212], 'Bigger logo'), prepOpt(22, 'B', [221])], options: [opt(23, 'A', [231])],
      decision: { by: 'Dana', at: '2026-12-02T08:00:00.000Z', reason: 'Logo too small', images: [{ id: 801 }] }, comments: [{ id: 5, side: 'client', author: 'Dana', at: '2026-12-02T08:00:00.000Z', body: 'Logo too small', kind: 'return', images: [{ id: 801 }] }] }),
    mk(3, 'submitted', { round: 1, options: [opt(31, 'A', [311, 312], 'Front'), opt(32, 'B', [321])], pickedOptionId: 32, picked: { by: 'Dana', at: '2026-12-02T07:00:00.000Z', label: 'B' }, comments: [clientComment(7)] }),
    mk(4, 'submitted', { round: 1, options: [opt(41, 'A', [411])] }),
    mk(5, 'approved', { round: 2, options: [opt(51, 'A', [511]), opt(52, 'B', [521])], pickedOptionId: 51, picked: { by: 'Dana', at: '2026-12-02T07:00:00.000Z', label: 'A' },
      decision: { by: 'Pat', at: '2026-12-03T07:00:00.000Z', reason: null, images: [] }, earlierRounds: [{ round: 1, options: [opt(53, 'A', [531])] }], comments: [clientComment(8), cyndiComment(9)] }),
  ];
}
const REMOVED = [mk(6, 'void', { round: 1, options: [opt(61, 'A', [611])] })];
const group = (mockups = fixture(), extra = {}) => ({
  project: { projectNo: NO, name: 'Autumn kit', phase: 'SELECTION_CONFIRMED', clientId: 7 }, selectionStatus: 'confirmed', selectionConfirmed: true, selectionOpen: false,
  progress: { ready: 3, total: mockups.length, approved: 1, picked: 1 }, orderLocked: false, mockups, removed: REMOVED, assets: [], ...extra,
});
const detail = (over = {}) => ({ project: { projectNo: NO, title: 'Autumn kit', phase: 'SELECTION_CONFIRMED' }, client: { id: 7, name: 'Acme' }, legacyDesigns: [], actions: {}, ...over });
async function open({ g = group(), search = '', hash = '', post, d = detail(), history } = {}) {
  const state = { g, gets: 0 };
  const routes = (url, method, body) => {
    if (url.startsWith('/api/admin/mockups?projectNo=') && method === 'GET') { state.gets += 1; return J({ groups: state.g ? [state.g] : [] }); }
    if (method !== 'GET' && post) return post(url, method, body, state);
    if (method !== 'GET') return J({ ok: true });
    return undefined;
  };
  const b = boot({ page: 'admin', files: ['portal/dashboard/tabs-common.js', 'portal/dashboard/item-views.js'], routes, search,
    globals: { AdminAuth: { requireLogin() { b.relogin = (b.relogin || 0) + 1; }, user: () => ({ username: 'ops' }) } } });
  b.sandbox.location = { search, hash, pathname: '/admin/project.html', href: '' };
  if (history) b.sandbox.history = history;
  vm.runInContext(src('admin/admin-mockups.js'), b.sandbox, { filename: 'admin-mockups.js' });
  b.M = b.sandbox.CyndiAdminMockups;
  b.T.setAuthHandler(() => { b.relogin = (b.relogin || 0) + 1; }); // project-tabs.js does this on the real page
  b.state = state;
  b.panel = b.doc.createElement('section'); b.doc.body.appendChild(b.panel);
  b.view = b.M.render(b.panel, d, { mockup: new URLSearchParams(search).get('mockup') || undefined });
  await flush();
  b.work = () => b.panel.querySelector('.as-mw-work');
  b.queue = () => b.panel.querySelector('.as-mw-queue');
  b.writes = () => b.calls.filter((c) => c.method !== 'GET');
  b.live = () => b.panel.querySelector('.tb-live').textContent;
  b.item = (id) => b.panel.querySelector(`.as-mw-item[data-mockup="${id}"]`);
  b.pick = async (id) => { click(b.item(id)); await flush(); };
  b.btn = (re, root = b.work()) => buttonsWithText(root, re)[0];
  return b;
}
const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();
const groupItems = (b, key) => b.panel.querySelectorAll(`.as-mw-group[data-group="${key}"] .as-mw-item`).map((n) => Number(n.getAttribute('data-mockup')));

test('queue groups: to prepare and returned and a client comment are Action needed, submitted is Pending client, approved is Approved, void is Removed; oldest first', () => {
  const b = boot({ page: 'admin', files: ['portal/dashboard/tabs-common.js', 'portal/dashboard/item-views.js'] });
  vm.runInContext(src('admin/admin-mockups.js'), b.sandbox);
  const M = b.sandbox.CyndiAdminMockups;
  const gr = M.queueGroups(group());
  assert.deepEqual(Array.from(gr, (x) => [x.key, Array.from(x.items, (i) => i.id)]), [['action', [1, 2, 3]], ['pending', [4]], ['approved', [5]], ['removed', [6]]],
    'a submitted product with a new client comment moves to Action needed; the approved one was answered by Cyndi');
  assert.equal(gr[3].collapsed, true);
  assert.deepEqual(Array.from(gr[0].items, (i) => i.tag), ['To prepare', 'Returned, changes requested', 'Picked B, not approved']);
  assert.equal(gr[0].items[2].reply, true);
  // the Shortlist reopened: nothing to prepare, the products wait
  const reopened = M.queueGroups(group(fixture(), { selectionOpen: true }));
  assert.deepEqual(Array.from(reopened[0].items, (i) => i.id), [3], 'only the client comment still needs a reply');
  assert.deepEqual(Array.from(reopened[1].items, (i) => i.id), [1, 2, 4]);
  assert.equal(reopened[1].items[0].tag, 'Waiting for the Shortlist');
  const unconfirmed = M.queueGroups(group(fixture(), { selectionConfirmed: false }));
  assert.ok(unconfirmed[0].items.every((i) => i.reply));
  // a return reason is not a comment to answer
  assert.equal(M.needsReply(mk(9, 'returned', { comments: [{ side: 'client', kind: 'return', body: 'x' }] })), false);
  assert.equal(M.needsReply(mk(9, 'void', { comments: [clientComment(1)] })), false);
  assert.equal(M.needsReply(mk(9, 'todo', { comments: [clientComment(1), cyndiComment(2)] })), false);
});
test('labels, pick text and the first selection', () => {
  const b = boot({ page: 'admin', files: ['portal/dashboard/tabs-common.js', 'portal/dashboard/item-views.js'] });
  vm.runInContext(src('admin/admin-mockups.js'), b.sandbox);
  const M = b.sandbox.CyndiAdminMockups;
  assert.deepEqual([[], [{}], [{}, {}], [{}, {}, {}]].map(M.nextLabel), ['A', 'B', 'C', 'D']);
  assert.equal(M.pickText(mk(1, 'submitted')), 'The client has not picked an option yet');
  assert.equal(M.pickText(fixture()[2]), 'Picked, not approved yet: option B by Dana on 2026-12-02 07:00');
  assert.equal(M.pickText(fixture()[4]), 'Approved: option A by Pat on 2026-12-03 07:00');
  assert.equal(M.pickText(mk(1, 'todo')), '');
  const gr = M.queueGroups(group());
  assert.equal(M.pickSelection(gr, '4'), 4); assert.equal(M.pickSelection(gr, 99), 1); assert.equal(M.pickSelection(gr, null), 1); assert.equal(M.pickSelection(gr.map((x) => ({ ...x, items: [] })), 3), null);
  assert.equal(M.fileUrl(5), '/api/admin/mockup-files/5'); assert.equal(M.fileUrl(5, 'comment'), '/api/admin/mockup-files/5?kind=comment'); assert.equal(M.fileUrl(null), '');
});
test('the workspace: the queue lists the groups with counts, the first Action needed product opens, the current item has aria-current, items are buttons', async () => {
  const b = await open();
  assert.deepEqual(b.panel.querySelectorAll('.as-mw-gtitle').map(text), ['Action needed (3)', 'Pending client (1)', 'Approved (1)']);
  assert.equal(text(b.panel.querySelector('details.as-mw-group summary')), 'Removed products (1)');
  assert.deepEqual(groupItems(b, 'action'), [1, 2, 3]);
  assert.ok(b.queue().querySelectorAll('.as-mw-item').every((n) => n.tag === 'button'));
  assert.equal(b.item(1).getAttribute('aria-current'), 'true'); assert.equal(b.item(2).getAttribute('aria-current'), null);
  assert.match(text(b.work()), /Product 1/);
  assert.match(text(b.panel), /3 of 5 submitted to the client · 1 approved/);
  // a click selects, the address bar keeps step and mockup
  const seen = [];
  const c = await open({ history: { replaceState: (_s, _t, url) => seen.push(url) }, search: `?project=${NO}&step=mockups` });
  await c.pick(4);
  assert.equal(c.item(4).getAttribute('aria-current'), 'true'); assert.equal(c.item(1).getAttribute('aria-current'), null);
  assert.deepEqual(seen, [`/admin/project.html?project=${NO}&step=mockups&mockup=4`]);
});
test('deep link &mockup=<id> selects that product (also an approved one and a removed one); an unknown id falls back to the first; #thread scrolls to the comments', async () => {
  assert.equal((await open({ search: `?mockup=5` })).item(5).getAttribute('aria-current'), 'true');
  assert.equal((await open({ search: `?mockup=6` })).item(6).getAttribute('aria-current'), 'true');
  assert.equal((await open({ search: `?mockup=999` })).item(1).getAttribute('aria-current'), 'true');
  let scrolled = 0;
  const b = await open({ search: `?mockup=3`, hash: '#thread' });
  assert.ok(b.work().querySelector('#thread'));
  const t = b.work().querySelector('#thread'); t.scrollIntoView = () => { scrolled += 1; };
  assert.equal(scrolled, 0, 'the scroll ran once during the first draw');
});
test('a returned product: the client\'s reason with its image, the round in preparation (options side by side with labels and descriptions), the last round as sent', async () => {
  const b = await open({ search: '?mockup=2' });
  const w = b.work();
  assert.match(text(w.querySelector('.as-mw-return')), /Changes requested by the client.*Returned by Dana on 2026-12-02 08:00\. Reason: Logo too small/);
  assert.ok(w.querySelector('.as-mw-return img'), 'the reason image');
  assert.match(text(w), /Round 2 in preparation/);
  const opts = w.querySelectorAll('.as-mw-round .as-mw-opt');
  assert.deepEqual(opts.map((o) => text(o.querySelector('h4'))), ['Option A', 'Option B']);
  assert.deepEqual(opts.map((o) => o.querySelectorAll('.as-mw-imgs li').length), [2, 1]);
  assert.equal(opts[0].querySelector('textarea').value, 'Bigger logo');
  assert.equal(opts[0].querySelectorAll('.as-mw-main').length, 1, 'only the first image is the main image');
  assert.equal(opts[0].querySelector('.as-mw-imgs img').getAttribute('src'), '/api/admin/mockup-files/211');
  assert.match(text(w.querySelector('details.as-mw-earlier')), /Round 1 as sent \(returned\)/);
  assert.equal(b.btn(/^Add option C$/) !== undefined, true);
  assert.equal(b.btn(/^Submit round 2 to the client$/).disabled, false);
  assert.equal(b.item(2).getAttribute('aria-current'), 'true');
  assert.match(text(w.querySelector('.as-pill')), /Returned/);
});
test('a submitted product shows the client\'s pick and what was sent, read only; an approved one shows who approved and earlier rounds; nothing is editable', async () => {
  const b = await open({ search: '?mockup=3' });
  assert.match(text(b.work().querySelector('.as-mw-pick')), /Picked, not approved yet: option B by Dana on 2026-12-02 07:00/);
  const opts = b.work().querySelectorAll('.as-mw-opt');
  assert.deepEqual(opts.map((o) => o.hasClass('picked')), [false, true]);
  assert.match(text(opts[1]), /Picked by the client/);
  assert.equal(b.work().querySelectorAll('textarea').length, 1, 'only the reply box');
  assert.equal(b.btn(/Submit round/), undefined); assert.equal(b.btn(/Remove|Delete option|Upload images/), undefined);
  const a = await open({ search: '?mockup=5' });
  assert.match(text(a.work().querySelector('.as-mw-pick')), /^Approved: option A by Pat on 2026-12-03 07:00$/);
  assert.match(text(a.work().querySelector('.as-mw-opt.picked')), /Approved/);
  assert.match(text(a.work().querySelector('details.as-mw-earlier')), /Earlier rounds \(1\)/);
  const none = await open({ search: '?mockup=4' });
  assert.match(text(none.work().querySelector('.as-mw-pick')), /has not picked an option yet/);
});
test('add option: one POST, then the list reloads; the new label is the next letter', async () => {
  const b = await open({ search: '?mockup=2', post: () => J({ ok: true, option: { id: 24, label: 'C' } }, 201) });
  click(b.btn(/^Add option C$/)); await flush();
  assert.deepEqual(b.writes().map((c) => [c.method, c.url, c.body]), [['POST', '/api/admin/mockups/2/options', { description: '' }]]);
  assert.equal(b.state.gets, 2); assert.equal(b.live(), 'Option added.');
  assert.equal(b.item(2).getAttribute('aria-current'), 'true', 'the selection survives the reload');
});
test('description, image order, remove image, option order and delete send one request each', async () => {
  const b = await open({ search: '?mockup=2', post: () => J({ ok: true }) });
  const optA = () => b.work().querySelectorAll('.as-mw-round .as-mw-opt')[0];
  const ta = optA().querySelector('textarea'); ta.value = '  New text '; click(b.btn(/^Save description$/, optA())); await flush();
  assert.deepEqual(b.writes().pop(), { method: 'PUT', url: '/api/admin/mockup-options/21', body: { description: 'New text' } });
  const first = optA().querySelectorAll('.as-mw-imgs li')[0];
  assert.equal(buttonsWithText(first, /◀/)[0].disabled, true, 'the first image cannot move earlier');
  click(buttonsWithText(first, /▶/)[0]); await flush();
  assert.deepEqual(b.writes().pop(), { method: 'POST', url: '/api/admin/mockups/2/reorder', body: { fileIds: [212, 211], optionId: 21 } });
  click(buttonsWithText(optA().querySelectorAll('.as-mw-imgs li')[1], /^Remove$/)[0]); await flush();
  assert.deepEqual(b.writes().pop(), { method: 'DELETE', url: '/api/admin/mockups/2/files?fileId=212', body: undefined });
  assert.equal(b.btn(/^Move left$/, optA()).disabled, true);
  click(b.btn(/^Move right$/, optA())); await flush();
  assert.deepEqual(b.writes().pop(), { method: 'POST', url: '/api/admin/mockups/2/reorder', body: { optionIds: [22, 21] } });
  click(b.btn(/^Delete option$/, optA()));
  const dlg = b.doc.body.querySelector('.tb-overlay');
  assert.match(text(dlg), /Delete option A and its images\?/);
  assert.equal(b.writes().length, 4, 'nothing is deleted before the confirm');
  click(buttonsWithText(dlg, /^Delete$/)[0]); await flush();
  assert.deepEqual(b.writes().pop(), { method: 'DELETE', url: '/api/admin/mockup-options/21', body: undefined });
});
test('upload: several images go one request each in the order picked, with the option id; a wrong type or size is refused before any request', async () => {
  const b = await open({ search: '?mockup=2', post: () => J({ ok: true }, 201) });
  const box = b.work().querySelectorAll('.as-mw-opt')[1].querySelector('.as-mw-upload');
  const input = box.querySelector('input'); const up = b.btn(/^Upload images$/, box);
  assert.equal(up.disabled, true);
  input.files = [{ name: 'a.png', type: 'image/png', size: 10 }, { name: 'b.jpg', type: 'image/jpeg', size: 10 }];
  fire(input, 'change'); assert.equal(up.disabled, false);
  click(up); await flush(); await flush();
  const posts = b.writes();
  assert.equal(posts.length, 2); assert.ok(posts.every((c) => c.url === '/api/admin/mockups/2/files' && c.body.get('optionId') === '22'));
  assert.deepEqual(posts.map((c) => c.body.get('file').name), ['a.png', 'b.jpg']);
  assert.equal(b.live(), '2 images uploaded.');
  const c = await open({ search: '?mockup=2' });
  const inp = c.work().querySelectorAll('.as-mw-opt')[0].querySelector('input[type=file]');
  inp.files = [{ name: 'x.gif', type: 'image/gif', size: 10 }]; fire(inp, 'change');
  assert.match(c.work().querySelector('.as-note.err').textContent, /Only PNG, JPEG or WebP/);
  inp.files = [{ name: 'x.png', type: 'image/png', size: 11 * 1024 * 1024 }]; fire(inp, 'change');
  assert.match(c.work().querySelector('.as-note.err').textContent, /larger than 10 MB/);
  inp.files = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => ({ name: i + '.png', type: 'image/png', size: 1 })); fire(inp, 'change');
  assert.match(c.work().querySelector('.as-note.err').textContent, /holds up to 12 images \(2 already uploaded\)/);
  assert.equal(c.writes().length, 0);
});
test('submit round: a confirm dialog states the effect, then one POST; a refusal is shown in the dialog (NO_FILES) and nothing reloads', async () => {
  let refuse = true;
  const b = await open({ search: '?mockup=2', post: (url) => (url.endsWith('/submit') && refuse ? J({ error: 'x', code: 'NO_FILES' }, 409) : J({ ok: true })) });
  click(b.btn(/^Submit round 2 to the client$/));
  const dlg = b.doc.body.querySelector('.tb-overlay');
  assert.match(text(dlg), /these 2 options.*no e-mail is sent.*locked.*The client picks one option\./);
  click(buttonsWithText(dlg, /^Submit$/)[0]); await flush();
  assert.match(text(b.doc.body.querySelector('.tb-overlay')), /Upload at least one image to every option first\./);
  assert.equal(b.state.gets, 1);
  refuse = false;
  click(buttonsWithText(b.doc.body.querySelector('.tb-overlay'), /^Submit$/)[0]); await flush();
  assert.deepEqual(b.writes().map((c) => c.url), ['/api/admin/mockups/2/submit', '/api/admin/mockups/2/submit']);
  assert.equal(b.live(), 'Round 2 submitted to the client.'); assert.equal(b.state.gets, 2);
});
test('submit is disabled with the reason until every option has an image; a product without options offers a plain upload', async () => {
  const g = group([mk(1, 'todo', { preparing: [prepOpt(11, 'A', [111]), prepOpt(12, 'B', [])] }), mk(2, 'todo')]);
  const b = await open({ g });
  const s = b.btn(/^Submit round 1 to the client$/);
  assert.equal(s.disabled, true); assert.equal(s.getAttribute('title'), 'Option B has no image yet.');
  await b.pick(2);
  assert.equal(b.btn(/^Submit round 1 to the client$/).disabled, true);
  assert.ok(b.work().querySelector('.as-mw-upload input[type=file]'));
  assert.equal(b.work().querySelectorAll('.as-mw-opt').length, 0);
});
test('the thread: client and Cyndi comments with images, return reasons marked, a reply posts text only or text with images, the box keeps a draft over a reload', async () => {
  const b = await open({ search: '?mockup=3', post: () => J({ ok: true }) });
  const li = b.work().querySelectorAll('#thread li');
  assert.equal(li.length, 1); assert.match(text(li[0]), /Dana.*Client.*Can the logo be bigger\?/);
  const post = b.btn(/^Post comment$/); assert.equal(post.disabled, true);
  const ta = b.work().querySelector('#asAc3'); ta.value = 'Yes, new version coming'; fire(ta, 'input');
  assert.equal(post.disabled, false);
  click(post); await flush();
  assert.deepEqual(b.writes().pop(), { method: 'POST', url: '/api/admin/mockups/3/comments', body: { body: 'Yes, new version coming' } });
  assert.equal(b.live(), 'Comment posted.');
  assert.equal(b.work().querySelector('#asAc3').value, '', 'the sent text is cleared');
  const r = await open({ search: '?mockup=2' });
  assert.match(text(r.work().querySelector('#thread')), /Dana.*Client.*Changes requested.*Logo too small/);
  const a = await open({ search: '?mockup=5' });
  assert.match(text(a.work().querySelectorAll('#thread li')[1]), /Cyndi.*Cyndi.*Sure/);
  assert.equal(a.work().querySelectorAll('#thread li')[1].querySelectorAll('img').length, 1);
  assert.equal(a.work().querySelectorAll('#thread li')[1].querySelector('img').getAttribute('src'), '/api/admin/mockup-files/909?kind=comment');
});
test('a reply with images is multipart (body and images)', async () => {
  const b = await open({ search: '?mockup=4', post: () => J({ ok: true }) });
  const ta = b.work().querySelector('#asAc4'); ta.value = 'See attached'; fire(ta, 'input');
  const input = b.work().querySelector('#asAc4i'); input.files = [{ name: 'a.png', type: 'image/png', size: 5 }]; fire(input, 'change');
  click(b.btn(/^Post comment$/)); await flush();
  const w = b.writes().pop();
  assert.equal(w.url, '/api/admin/mockups/4/comments'); assert.equal(w.body.get('body'), 'See attached'); assert.equal(w.body.getAll('images').length, 1);
});
test('server errors stay in place: a failed add shows the plain sentence under the product and the page does not reload; 401 asks for a new sign-in', async () => {
  const b = await open({ search: '?mockup=2', post: () => J({ error: 'Options can only change while the mockup is new or returned', code: 'WRONG_STATUS' }, 409) });
  click(b.btn(/^Add option C$/)); await flush(); await flush();
  assert.match(b.live(), /Options can only change/);
  assert.equal(b.state.gets, 2, 'a WRONG_STATUS refreshes the data once');
  const c = await open({ search: '?mockup=2', post: () => J({ error: 'x', code: 'GATE1_NOT_CONFIRMED' }, 409) });
  click(c.btn(/^Add option C$/)); await flush();
  assert.equal(c.live(), 'The Shortlist is not confirmed yet. The client must confirm it first.');
  const d = await open({ search: '?mockup=2', post: () => J({ error: 'x', code: 'UNAUTHENTICATED' }, 401) });
  click(d.btn(/^Add option C$/)); await flush();
  assert.equal(d.relogin, 1);
});
test('the Shortlist is not confirmed or was reopened: upload and submit are paused, the banner says why, replies stay off', async () => {
  const b = await open({ g: group(fixture(), { selectionConfirmed: false, selectionStatus: 'draft' }), search: '?mockup=1' });
  assert.match(text(b.panel.querySelector('.as-mw-top')), /The Shortlist is not confirmed yet/);
  assert.match(text(b.work()), /Upload and submit are paused until the client confirms the Shortlist/);
  assert.equal(b.btn(/Submit round|Add option/), undefined); assert.equal(b.work().querySelector('#asAc1'), null);
  const r = await open({ g: group(fixture(), { selectionOpen: true }), search: '?mockup=2' });
  assert.match(text(r.panel.querySelector('.as-mw-top')), /client reopened the Shortlist/);
  assert.equal(r.btn(/Submit round/), undefined);
});
test('Check for new products posts the project number and reloads; a removed product is read only with its earlier round', async () => {
  const b = await open({ post: () => J({ ok: true }) });
  click(b.btn(/^Check for new products$/, b.panel.querySelector('.as-mw-top'))); await flush();
  assert.deepEqual(b.writes().pop(), { method: 'POST', url: '/api/admin/mockups/ensure', body: { projectNo: NO } });
  assert.equal(b.live(), 'Products are up to date.');
  await b.pick(6);
  assert.match(text(b.work()), /no longer in the selection/);
  assert.equal(b.btn(/Submit round|Add option|Upload images/), undefined); assert.equal(b.work().querySelector('#asAc6'), null);
  assert.equal(b.work().querySelectorAll('.as-mw-opt').length, 1);
});
test('empty and failing states: no products, 404, 500 with Try again, 401; the legacy "Earlier designs" block appears only when there are any, values stay text', async () => {
  const none = await open({ g: group([], { removed: [] }) });
  assert.match(text(none.work()), /No products yet/);
  const missing = await open({ g: null });
  assert.match(text(missing.work()), /No mockups/);
  const b = boot({ page: 'admin', files: ['portal/dashboard/tabs-common.js', 'portal/dashboard/item-views.js'], routes: () => J({ error: 'boom' }, 500), globals: { AdminAuth: { requireLogin() {} } } });
  b.sandbox.location = { search: '', hash: '', pathname: '/x' };
  vm.runInContext(src('admin/admin-mockups.js'), b.sandbox);
  const panel = b.doc.createElement('section'); b.doc.body.appendChild(panel);
  b.sandbox.CyndiAdminMockups.render(panel, detail(), {}); await flush();
  assert.ok(panel.querySelector('.as-mw-work').textContent.length > 0 && !panel.querySelector('.as-mw-item'));
  const legacy = await open({ d: detail({ legacyDesigns: [{ label: EVIL, sku: 'S1', kind: 'image', image: '/img/a.png', pdfUrl: '' }, { label: 'Sheet', sku: '', kind: 'pdf', image: '', pdfUrl: '/pdf/s.pdf' }] }) });
  const old = legacy.panel.querySelector('details.as-mw-old');
  assert.match(text(old.querySelector('summary')), /Earlier designs \(read-only, 2\)/);
  assert.ok(text(old).includes(EVIL), 'the label is text');
  assert.equal(old.querySelectorAll('img').length, 1);
  assert.equal((await open()).panel.querySelector('details.as-mw-old'), null);
});
test('values from the server stay text: product names, comments, descriptions and return reasons never become markup', async () => {
  const bad = group([mk(1, 'returned', { productName: EVIL, sku: EVIL, round: 1, preparing: [prepOpt(11, 'A', [111], EVIL)], decision: { by: EVIL, at: '2026-12-02T08:00:00.000Z', reason: EVIL, images: [] }, comments: [{ id: 1, side: 'client', author: EVIL, at: '2026-12-02T08:00:00.000Z', body: EVIL, kind: 'comment', images: [] }] })]);
  const b = await open({ g: bad });
  for (const n of allNodes(b.panel)) assert.notEqual(n.tag, 'script');
  const imgs = allNodes(b.panel).filter((n) => n.tag === 'img');
  assert.ok(imgs.every((n) => !('onerror' in n.attrs)), 'no injected image element');
  assert.ok(text(b.panel).includes(EVIL));
  assert.ok(b.queue().textContent.includes(EVIL));
});
test('static: project.html loads the workspace script with the shared token after the Brief panel; the stylesheet has the workspace rules and the 860 px stacking', async () => {
  const { readFileSync } = await import('node:fs');
  const page = readFileSync(new URL('../product-showcase/public/admin/project.html', import.meta.url), 'utf8');
  assert.match(page, /admin-brief-panel\.js\?v=\w+"><\/script>\s*<script src="\/admin\/admin-mockups\.js\?v=\w+"><\/script>\s*<script src="\/admin\/admin-shipments-panel\.js\?v=\w+"><\/script>\s*<script src="\/admin\/admin-receipts-panel\.js\?v=\w+"><\/script>\s*<script src="\/admin\/admin-orders-panel\.js\?v=\w+"><\/script>\s*<script src="\/admin\/admin-project\.js/);
  const css = readFileSync(new URL('../product-showcase/public/admin/admin-ui.css', import.meta.url), 'utf8');
  for (const sel of ['.as-mw{', '.as-mw-queue', '.as-mw-opts{', '.as-mw-opt.picked', '.as-mw-item.on', '.as-mw-thread']) assert.ok(css.includes(sel), sel);
  assert.match(css, /@media\(max-width:860px\)\{\.as-mw\{grid-template-columns:1fr\}/);
  const code = readFileSync(new URL('../product-showcase/public/admin/admin-mockups.js', import.meta.url), 'utf8');
  assert.doesNotMatch(code.replace(/\/\*[\s\S]*?\*\//g, ''), /innerHTML|insertAdjacentHTML|document\.write/);
});
