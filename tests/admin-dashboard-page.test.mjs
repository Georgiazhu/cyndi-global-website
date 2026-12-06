// The Dashboard page (admin-dashboard.js): ten cards, empty cards greyed, rows link through the shell, card 1 uses the card's own data
// (total and rows from the same payload, never the product-requests endpoint), 60 s refresh, badge feed, values stay text.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-dashboard-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { allNodes, boot, buttonsWithText, click, flush, src } from './helpers/tabs-dom-stub.mjs';

const KEYS = ['product_requests', 'showcase_missing', 'mockups_todo', 'mockups_returned', 'client_comments', 'orders_to_price', 'price_questioned', 'orders_to_ship', 'tracking_gap', 'other_cyndi'];
const card = (key, over = {}) => ({ key, title: key, hint: 'hint ' + key, href: `/admin/projects.html?needs=${key}`, items: 0, projects: 0, rows: [], available: true, ...over });
const req = (id, over = {}) => ({ id, projectNo: 'PRJ-26-002', projectTitle: 'Summit', clientId: 7, clientName: 'Acme', productId: 'p' + id, productName: 'Mug ' + id, sku: 'M' + id, requester: 'Dana', note: '', status: 'pending', createdAt: '2026-12-01T10:00:00.000Z', link: { step: 'showcase', panel: 'requests' }, ...over });
const payload = (over = {}) => ({
  counts: { total: 5, projects: 3, actionProjects: 3, requests: 2 },
  cards: KEYS.map((k) => card(k)).map((c) => (c.key === 'product_requests' ? { ...c, href: '/admin/product-requests.html', items: 2, projects: 1, single: { projectNo: 'PRJ-26-002', step: 'showcase' }, rows: [req(2), req(1)] }
    : c.key === 'mockups_todo' ? { ...c, items: 3, projects: 2, rows: [{ projectNo: 'PRJ-26-004', projectTitle: 'Kit <b>x</b>', clientName: 'Beta', label: 'Hoodie', at: '2020-01-01T00:00:00.000Z', link: { step: 'mockups', mockup: 9 } }] }
      : c.key === 'tracking_gap' ? { ...c, available: false } : c)),
  waiting: { shortlistToSubmit: 1, designsToApprove: 2, pricesToAccept: 3, ordersToPlace: 4 }, truncated: false, unavailable: [], ...over,
});
function page(data = payload(), { onPost } = {}) {
  let current = data; const log = { dash: 0 };
  const routes = (url, method) => {
    if (url === '/api/admin/dashboard') { log.dash += 1; return { status: 200, json: current }; }
    if (method === 'POST' && onPost) return onPost(url);
    return undefined;
  };
  const timers = [];
  const b = boot({ page: 'admin', files: [], routes, globals: {
    AdminAuth: { user: () => ({ username: 'ops' }) },
    CyndiAdminShell: { projectUrl: (no, step, x) => `/p/${no}/${step}${x && x.mockup ? '/m' + x.mockup : ''}${x && x.panel ? '?' + x.panel : ''}`, setCounts(c) { b.counts = c; } },
  } });
  b.sandbox.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  b.doc.visibilityState = 'visible';
  for (const f of ['admin/admin-steps.js', 'admin/product-requests.js', 'admin/admin-dashboard.js']) vm.runInContext(src(f), b.sandbox, { filename: f });
  b.root = b.doc.createElement('div'); b.doc.body.appendChild(b.root);
  b.timers = timers; b.log = log; b.set = (d) => { current = d; };
  b.start = async () => { b.dash = b.sandbox.CyndiAdminDashboard.start(b.root); b.dash.begin(); await flush(); return b.dash; };
  return b;
}
const cardEl = (b, k) => b.root.querySelector(`section[data-card="${k}"]`);

test('ten cards in order; the total; an empty card is greyed with "Nothing waiting"; an unavailable card says so and the others are fine', async () => {
  const b = page();
  await b.start();
  assert.deepEqual(b.root.querySelectorAll('section[data-card]').map((c) => c.getAttribute('data-card')), KEYS);
  assert.equal(b.root.querySelector('.as-total b').textContent, '5');
  const empty = cardEl(b, 'orders_to_price');
  assert.ok(empty.hasClass('empty'));
  assert.ok(empty.textContent.includes('Nothing waiting'));
  assert.ok(cardEl(b, 'tracking_gap').textContent.includes('This card could not load'));
  assert.ok(!cardEl(b, 'mockups_todo').hasClass('empty'));
  assert.equal(cardEl(b, 'mockups_todo').querySelector('.as-dnum').textContent, '3');
  assert.ok(cardEl(b, 'mockups_todo').textContent.includes('in 2 projects'));
});

test('a row links to the exact place through the shell and shows client, project and age; the footer opens the filtered list or the single project', async () => {
  const b = page();
  await b.start();
  const row = cardEl(b, 'mockups_todo').querySelector('a.as-drow');
  assert.equal(row.getAttribute('href'), '/p/PRJ-26-004/mockups/m9');
  assert.ok(row.textContent.includes('Beta') && row.textContent.includes('Hoodie'));
  assert.equal(cardEl(b, 'mockups_todo').querySelector('a.as-card-link').getAttribute('href'), '/admin/projects.html?needs=mockups_todo');
  assert.equal(cardEl(b, 'product_requests').querySelector('a.as-card-link').getAttribute('href'), '/admin/product-requests.html');
  const one = payload(); one.cards.find((c) => c.key === 'mockups_todo').single = { projectNo: 'PRJ-26-004', step: 'mockups' };
  const s = page(one); await s.start();
  assert.equal(cardEl(s, 'mockups_todo').querySelector('a.as-card-link').getAttribute('href'), '/p/PRJ-26-004/mockups');
});

test('markup in a client, project or product name stays text', async () => {
  const b = page();
  await b.start();
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'b').length > 0, true, 'the total is in a <b> of our own');
  const row = cardEl(b, 'mockups_todo').querySelector('a.as-drow');
  assert.ok(row.textContent.includes('Kit <b>x</b>'));
  assert.equal(row.querySelectorAll('b').length, 0);
});

test('card 1 mounts the shared request list on the card data: same total, same rows, no call to the product-requests endpoint', async () => {
  const b = page();
  await b.start();
  const c = cardEl(b, 'product_requests');
  assert.equal(c.querySelector('.as-dnum').textContent, '2');
  assert.deepEqual(c.querySelectorAll('tr[data-request-id]').map((r) => r.getAttribute('data-request-id')), ['2', '1']);
  assert.equal(b.calls.filter((x) => x.url.includes('product-requests?')).length, 0, 'the card does not ask the global endpoint');
  assert.equal(b.log.dash, 1, 'one dashboard fetch fed every card');
  const link = c.querySelector('tr[data-request-id] a');
  assert.equal(link.getAttribute('href'), '/p/PRJ-26-002/showcase?requests');
});

test('card 1: dismissing a request posts to the project endpoint, then ONE dashboard refetch redraws the numbers and the other cards', async () => {
  const b = page(payload(), { onPost: () => ({ status: 200, json: { status: 'dismissed' } }) });
  await b.start();
  const next = payload(); next.cards[0].items = 1; next.cards[0].rows = [req(1)]; next.counts.total = 4; next.counts.requests = 1;
  next.cards.find((c) => c.key === 'mockups_todo').items = 7;
  b.set(next);
  click(buttonsWithText(cardEl(b, 'product_requests'), /^Dismiss$/)[0]); await flush();
  const post = b.calls.find((x) => x.method === 'POST');
  assert.equal(post.url, '/api/admin/projects/PRJ-26-002/product-requests/2');
  assert.equal(b.log.dash, 2);
  assert.equal(cardEl(b, 'product_requests').querySelector('.as-dnum').textContent, '1');
  assert.equal(cardEl(b, 'mockups_todo').querySelector('.as-dnum').textContent, '7');
  assert.equal(b.root.querySelector('.as-total b').textContent, '4');
  assert.equal(b.counts.requests, 1, 'the shell badges follow');
});

test('the waiting-on-clients strip, the truncated notice, the refresh every 60 s (and never sooner) and the shell badge feed', async () => {
  const b = page(payload({ truncated: true }));
  await b.start();
  assert.deepEqual(b.root.querySelector('section.as-strip').querySelectorAll('a').map((a) => a.textContent), ['1Shortlists to submit', '2designs to approve', '3prices to accept', '4orders to place']);
  assert.equal(b.root.querySelector('.as-note').hidden, false);
  assert.ok(b.root.querySelector('.as-note').textContent.includes('newest 500'));
  assert.equal(b.counts.total, 5);
  assert.ok(b.timers.length >= 1 && b.timers.every((t) => t.ms >= 60000), `timers ${b.timers.map((t) => t.ms)}`);
  b.timers.at(-1).fn(); await flush();
  assert.equal(b.log.dash, 2, 'the timer refreshes once');
  b.doc.visibilityState = 'hidden'; b.timers.at(-1).fn(); await flush();
  assert.equal(b.log.dash, 2, 'a hidden tab does not poll');
});

test('a failed load shows one message and keeps the numbers; a 401 asks for the sign-in', async () => {
  const b = page();
  await b.start();
  const d = b.dash;
  b.set(null);
  b.sandbox.fetch = () => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) });
  await d.load(); await flush();
  assert.equal(b.root.querySelector('.as-note.err').hidden, false);
  assert.equal(b.root.querySelectorAll('section[data-card]').length, 10);
  let asked = 0; b.sandbox.AdminAuth.requireLogin = () => { asked += 1; };
  b.sandbox.fetch = () => Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) });
  await d.load(); await flush();
  assert.equal(asked, 1);
});
