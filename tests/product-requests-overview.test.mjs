// Cyndi's overview of all pending "Ask Cyndi to add to a project" requests: GET /api/admin/product-requests?list=1 (shape, filters, paging,
// admin only), the landing card and full list page script, the nav badge. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/product-requests-overview.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as cReq from '../functions/api/client/product-requests.js';
import * as aOne from '../functions/api/admin/projects/[projectNo]/product-requests/[id].js';
import * as aAll from '../functions/api/admin/product-requests.js';
import { jsonOf, selHttpWorld } from './helpers/selection-http-fixture.mjs';
import { allNodes, boot, buttonsWithText, click, flush } from './helpers/tabs-dom-stub.mjs';
const list = (w, qs = '?list=1', who = 'cyndi') => w.call(aAll.onRequestGet, `/api/admin/product-requests${qs}`, { cookie: w.cookies[who] });
const ask = (w, who, body) => w.call(cReq.onRequestPost, '/api/client/product-requests', { cookie: w.cookies[who], method: 'POST', body });
async function world() {
  const w = await selHttpWorld();
  const projB = await w.projectB();
  assert.equal((await ask(w, 'designer', { projectNo: w.projectNo, productId: 'p7', note: 'for the new hires' })).status, 200);
  assert.equal((await ask(w, 'admin', { projectNo: w.projectNo, productId: 'p6' })).status, 200);
  w.sqlite.exec("INSERT INTO showcase_products (id, category_id, sku, name, image, colors_json, sizes_json, pricing_json, sort, updated_at, client_id) VALUES ('q2', 'other-cat', 'QQ-02', 'Bottle', '', '[]', '[]', '[]', 2, '2026-01-01', 8)");
  assert.equal((await ask(w, 'adminB', { projectNo: projB, productId: 'q2' })).status, 200);
  return { w, projB };
}
test('endpoint: no query keeps the counts shape; ?list=1 adds the newest pending requests of all clients with client, project and product info', async () => {
  const { w, projB } = await world();
  const counts = await jsonOf(await list(w, ''));
  assert.deepEqual(Object.keys(counts).sort(), ['projects', 'total']);
  assert.equal(counts.total, 3);
  const res = await list(w);
  assert.equal(res.status, 200);
  assert.ok(res.headers.get('Server-Timing'), 'withDbTiming');
  const d = await jsonOf(res);
  assert.equal(d.total, 3); assert.equal(d.hasMore, false);
  assert.deepEqual(d.requests.map((r) => r.productId), ['q2', 'p6', 'p7'], 'newest first');
  const r = d.requests[2];
  assert.deepEqual(Object.keys(r).sort(), ['clientId', 'clientName', 'createdAt', 'id', 'note', 'productId', 'productName', 'projectNo', 'projectTitle', 'requester', 'sku', 'status']);
  assert.equal(r.projectTitle, 'Autumn kit'); assert.equal(r.note, 'for the new hires'); assert.equal(r.status, 'pending'); assert.ok(r.clientName && r.sku && r.createdAt);
  assert.equal(d.requests[0].projectNo, projB);
  assert.equal(d.clients.length, 2);
});
test('endpoint: filters client and project, status=pending only, limit and offset, bad input 400', async () => {
  const { w, projB } = await world();
  const all = await jsonOf(await list(w));
  const clientA = all.requests.find((r) => r.productId === 'p7').clientId;
  assert.deepEqual((await jsonOf(await list(w, `?list=1&client=${clientA}`))).requests.map((r) => r.productId), ['p6', 'p7']);
  assert.deepEqual((await jsonOf(await list(w, `?project=${projB}`))).requests.map((r) => r.productId), ['q2']);
  const page = await jsonOf(await list(w, '?limit=2&offset=0'));
  assert.equal(page.requests.length, 2); assert.equal(page.hasMore, true); assert.equal(page.total, 3);
  const next = await jsonOf(await list(w, '?limit=2&offset=2'));
  assert.deepEqual(next.requests.map((r) => r.productId), ['p7']); assert.equal(next.hasMore, false);
  assert.equal((await list(w, '?status=pending')).status, 200);
  for (const qs of ['?status=added', '?limit=0', '?limit=101', '?offset=-1', '?client=x', '?project=nope']) assert.equal((await list(w, qs)).status, 400, qs);
});
test('endpoint: admin cookie only (401 for a client cookie or none); a handled request leaves the list and the counts', async () => {
  const { w } = await world();
  for (const who of ['admin', 'designer', 'viewer', 'nobody']) for (const qs of ['', '?list=1']) assert.equal((await list(w, qs, who)).status, 401, `${who} ${qs}`);
  const d = await jsonOf(await list(w));
  const q = d.requests.find((r) => r.productId === 'p7');
  const res = await w.call(aOne.onRequestPost, `/api/admin/projects/${q.projectNo}/product-requests/${q.id}`, { cookie: w.cookies.cyndi, method: 'POST', params: { projectNo: q.projectNo, id: String(q.id) }, body: { action: 'add' } });
  assert.equal(res.status, 200);
  const after = await jsonOf(await list(w));
  assert.deepEqual(after.requests.map((r) => r.productId), ['q2', 'p6']); assert.equal(after.total, 2); assert.equal(after.pendingTotal, 2);
  const empty = await jsonOf(await list(w, '?client=999999'));
  assert.deepEqual(empty.requests, []); assert.equal(empty.total, 0);
});
// ---------------------------------------------------------------- pages
const J = (json, status = 200) => ({ status, json });
const mk = (n) => ({ id: n, projectNo: 'PRJ-26-002', projectTitle: 'Summit <b>', clientId: 7, clientName: 'Acme', productId: 'p' + n, productName: 'Mug ' + n, sku: 'MUG-' + n, requester: 'Dana', note: '<img src=x onerror=alert(1)>', status: 'pending', createdAt: '2026-11-24T10:05:00.000Z' });
function page({ requests = [], total, hasMore = false, onPost } = {}) {
  let rows = requests.slice();
  const routes = (url, method, body) => {
    if (method === 'POST') { const id = Number(url.split('/').pop()); const r = onPost ? onPost(url, body) : J({ status: 'added' }); if (r.status === 200) rows = rows.filter((x) => x.id !== id); return r; }
    if (url.startsWith('/api/admin/product-requests')) return J({ total: rows.length, projects: [], pendingTotal: rows.length, requests: rows, clients: [{ id: 7, name: 'Acme' }], hasMore: total !== undefined ? hasMore : false });
    return undefined;
  };
  const b = boot({ page: 'admin', files: [], routes, globals: { AdminAuth: { user: () => ({ username: 'ops' }) } } });
  const root = b.doc.createElement('div'); b.doc.body.appendChild(root);
  const nav = b.doc.createElement('nav'); const a = b.doc.createElement('a'); a.setAttribute('href', '/admin/projects.html'); a.textContent = 'Projects'; nav.appendChild(a); b.doc.body.appendChild(nav);
  b.root = root; b.nav = nav;
  return b;
}
const run = (b, file) => vm.runInContext(readFileSync(new URL(`../product-showcase/public/admin/${file}`, import.meta.url), 'utf8'), b.sandbox, { filename: file });
test('landing card: a table with client, project link to the Showcase tab, product and SKU, requester, note, date and both actions; values stay text', async () => {
  const b = page({ requests: [mk(2), mk(1)] });
  run(b, 'product-requests.js');
  b.sandbox.CyndiRequests.mount(b.root, { limit: 20 }).load(); await flush();
  assert.equal(b.root.querySelectorAll('tr[data-request-id]').length, 2);
  const row = b.root.querySelector('tr[data-request-id]');
  const text = row.textContent;
  for (const s of ['Acme', 'PRJ-26-002', 'Mug 2', 'MUG-2', 'Dana', '2026-11-24 10:05']) assert.ok(text.includes(s), s);
  assert.equal(row.querySelector('a').attrs.href, '/admin/project-workbench.html#project=PRJ-26-002&tab=showcase', 'no shell in this page: the workbench link (the project page link comes from CyndiAdminShell.projectUrl)');
  assert.equal(buttonsWithText(row, /^Add to project Showcase$/).length, 1); assert.equal(buttonsWithText(row, /^Dismiss$/).length, 1);
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'img').length, 0, 'the note is text, not markup');
  assert.deepEqual(b.calls.map((c) => c.url), ['/api/admin/product-requests?list=1&status=pending&limit=20&offset=0']);
});
test('landing card: empty state, "View all" when there are more than shown', async () => {
  const e = page();
  run(e, 'product-requests.js'); e.sandbox.CyndiRequests.mount(e.root, { limit: 20 }).load(); await flush();
  assert.equal(e.root.textContent.trim(), 'No pending product requests.');
  assert.equal(e.root.querySelectorAll('table').length, 0);
  const m = page({ requests: [mk(1)], total: 25, hasMore: true });
  run(m, 'product-requests.js'); m.sandbox.CyndiRequests.mount(m.root, { limit: 20 }).load(); await flush();
  assert.equal(m.root.querySelector('a.rq-viewall').attrs.href, '/admin/product-requests.html');
});
test('actions: Add and Dismiss post to the project endpoint, the row disappears, the list reloads; a 409 reloads too', async () => {
  const b = page({ requests: [mk(2), mk(1)] });
  run(b, 'product-requests.js'); b.sandbox.CyndiRequests.mount(b.root, { limit: 20 }).load(); await flush();
  click(buttonsWithText(b.root.querySelector('tr[data-request-id="2"]'), /^Add to project/)[0]); await flush();
  const post = b.calls.find((c) => c.method === 'POST');
  assert.equal(post.url, '/api/admin/projects/PRJ-26-002/product-requests/2'); assert.deepEqual(post.body, { action: 'add' });
  assert.equal(b.root.querySelectorAll('tr[data-request-id]').length, 1);
  click(buttonsWithText(b.root, /^Dismiss$/)[0]); await flush();
  assert.deepEqual(b.calls.filter((c) => c.method === 'POST').pop().body, { action: 'dismiss' });
  assert.equal(b.root.textContent.trim().includes('No pending product requests.'), true);
});
test('full list: client and project filters go to the query, newest first paging', async () => {
  const b = page({ requests: [mk(1)], total: 30, hasMore: true });
  run(b, 'product-requests.js'); const m = b.sandbox.CyndiRequests.mount(b.root, { limit: 25, full: true }); m.load(); await flush();
  const sel = b.root.querySelector('#rqClient'); assert.equal(sel.querySelectorAll('option').length, 2);
  sel.value = '7'; (sel.listeners.find((l) => l.type === 'change')).fn(); await flush();
  assert.ok(b.calls.pop().url.includes('client=7'));
  const inp = b.root.querySelector('#rqProject'); inp.value = 'prj-26-002'; (inp.listeners.find((l) => l.type === 'change')).fn(); await flush();
  assert.ok(b.calls.pop().url.includes('project=PRJ-26-002'));
  assert.equal(buttonsWithText(b.root, /^Older$/).length, 1);
});
test('nav badge: a Requests link after Projects with the pending count, hidden at 0 and on errors, nothing while signed out or in preview', async () => {
  const calls = [];
  const mkB = async (resp, extra) => { const b = page(); b.sandbox.setTimeout = () => 0; b.sandbox.fetch = (u) => { calls.push(u); return Promise.resolve(resp); }; if (extra?.out) b.sandbox.AdminAuth.user = () => null; if (extra?.search) b.sandbox.location.search = extra.search; run(b, 'request-badge.js'); b.doc.listeners.filter((l) => l.type === 'DOMContentLoaded').forEach((l) => l.fn()); await flush(); return b; };
  const ok = (total) => ({ ok: true, json: () => Promise.resolve({ total, projects: [] }) });
  let b = await mkB(ok(3));
  const links = b.nav.querySelectorAll('a'); assert.deepEqual(links.map((a) => a.textContent.replace(/\d+$/, '')), ['Projects', 'Requests']);
  assert.equal(links[1].attrs.href, '/admin/product-requests.html'); assert.equal(links[1].querySelector('.rq-badge').textContent, '3');
  assert.equal(calls[0], '/api/admin/product-requests');
  b = await mkB(ok(250)); assert.equal(b.nav.querySelector('.rq-badge').textContent, '99+');
  for (const r of [ok(0), { ok: false, json: () => Promise.resolve({}) }, ok('many')]) { b = await mkB(r); assert.equal(b.nav.querySelector('.rq-badge').hidden, true); }
  calls.length = 0;
  await mkB(ok(2), { out: true }); await mkB(ok(2), { search: '?preview=1' });
  assert.equal(calls.length, 0);
});
test('wiring: the Dashboard mounts the request list on the card data, the full page loads the shell, polling is not faster than 60 s', () => {
  const dir = new URL('../product-showcase/public/admin/', import.meta.url);
  const idx = readFileSync(new URL('index.html', dir), 'utf8');
  assert.match(idx, /product-requests\.js/); assert.match(idx, /admin-dashboard\.js/);
  assert.match(readFileSync(new URL('admin-dashboard.js', dir), 'utf8'), /CyndiRequests\.mount\(holders\.requestsRoot[\s\S]*source:/);
  assert.match(readFileSync(new URL('product-requests.html', dir), 'utf8'), /full: true/);
  for (const f of ['index.html', 'products.html', 'orders.html', 'users.html', 'projects.html', 'project-workbench.html', 'showcase.html', 'inventory.html', 'logistics.html', 'portal-projects.html', 'product-requests.html', 'settings.html']) {
    assert.match(readFileSync(new URL(f, dir), 'utf8'), /admin-shell\.js\?v=c1"><\/script>/, f);
  }
  const code = readFileSync(new URL('admin-shell.js', dir), 'utf8');
  assert.match(code, /POLL_MS = 60000/); assert.match(code, /MIN_GAP_MS = 60000/); assert.ok(!/innerHTML/.test(code));
});
