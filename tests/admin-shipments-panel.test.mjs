// Phase D: the shared shipments panel (admin-shipments-panel.js) used by the Order step of project.html and the order drawer of orders.html.
// The real script runs in node:vm against the tiny DOM of tests/helpers/tabs-dom-stub.mjs with a scripted fetch.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-shipments-panel.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { allNodes, boot, buttonsWithText, click, flush, src } from './helpers/tabs-dom-stub.mjs';

const NO = 'ORD-26-014-01';
const J = (json, status = 200) => ({ status, json });
const EVIL = '<img src=x onerror=alert(1)>';
const STATUSES = [{ value: 'pending', label: 'Pending' }, { value: 'shipped', label: 'Shipped' }, { value: 'in_transit', label: 'In transit' }, { value: 'delivered', label: 'Delivered' }];
const ship = (id, over = {}) => ({ id, index: id, carrier: 'Sea freight', trackingNo: 'TRK-' + id, trackingUrl: null, status: 'shipped', statusLabel: 'Shipped', origin: 'Shenzhen', destination: 'Warehouse', packages: 3,
  shippedAt: null, eta: '2026-12-20', deliveredAt: null, note: null, internalNote: null, updatedAt: '2026-12-01T10:00:00.000Z', createdBy: 'ops', events: [], photos: [], ...over });
const listOf = (shipments, over = {}) => ({ orderNo: NO, orderStatus: 'processing', statuses: STATUSES, limits: { shipmentsPerOrder: 20, eventsPerShipment: 100, filesPerBatch: 20, maxFileBytes: 10 * 1048576, maxBatchBytes: 50 * 1048576 }, uploadEnabled: true, shipments, ...over });
const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();

async function open({ data = listOf([]), post, upload } = {}) {
  const state = { data };
  const routes = (url, method, body) => {
    if (url.startsWith('/api/admin/shipments?orderNo=') && method === 'GET') return J(state.data);
    if (url === '/api/admin/shipments' && method === 'POST') return post ? post(body, state) : J({ ok: true, orderNo: NO, shipments: state.data.shipments });
    if (url === '/api/admin/shipments/upload' && method === 'POST') return upload ? upload(body, state) : J({ ok: true, uploaded: 1, orderNo: NO, shipments: state.data.shipments });
    return undefined;
  };
  const b = boot({ page: 'admin', files: [], routes, globals: { AdminAuth: { requireLogin() { b.relogin = (b.relogin || 0) + 1; } }, confirm: () => (b.confirmAnswer !== false) } });
  vm.runInContext(src('admin/admin-shipments-panel.js'), b.sandbox, { filename: 'admin-shipments-panel.js' });
  b.S = b.sandbox.CyndiAdminShipments;
  b.state = state; b.counts = []; b.changes = [];
  b.host = b.doc.createElement('div'); b.doc.body.appendChild(b.host);
  b.ctl = b.S.mount(b.host, { orderNo: NO, onCount: (n) => b.counts.push(n), onChange: (l) => b.changes.push(l.length) });
  await flush();
  b.writes = () => b.calls.filter((c) => c.method !== 'GET');
  b.btn = (re, root = b.host) => buttonsWithText(root, re)[0];
  b.field = (id) => allNodes(b.host).find((n) => n.getAttribute('id') === id);
  b.msg = () => text(b.host.querySelector('.shp-msg'));
  return b;
}

test('the list: tracking number, status pill, event and photo counts; the count is reported; nothing is written', async () => {
  const b = await open({ data: listOf([ship(1, { events: [{ id: 1 }], photos: [{ id: 1, url: '/x' }] }), ship(2, { trackingNo: null, status: 'pending', statusLabel: 'Pending' })]) });
  const rows = b.host.querySelectorAll('.ship-list tbody tr');
  assert.equal(rows.length, 2);
  assert.equal(text(rows[0]), '1Sea freightTRK-1Shipped11');
  assert.equal(text(rows[1]), '2Sea freight—Pending00');
  assert.deepEqual(b.counts, [2]);
  assert.equal(b.writes().length, 0);
  assert.match(text(b.host), /2 shipments/);
});

test('no shipments: Add shipment opens the form; Create posts every field and refreshes the list from the answer', async () => {
  const created = ship(7, { carrier: 'Factory express' });
  const b = await open({ post: (body, st) => { st.data = listOf([created]); return J({ ok: true, orderNo: NO, shipments: [created] }); } });
  assert.match(text(b.host), /No shipments yet\./);
  click(b.btn(/^Add shipment$/));
  b.field('snew-carrier').value = 'Factory express'; b.field('snew-trackingNo').value = 'TRK-7'; b.field('snew-status').value = 'shipped'; b.field('snew-packages').value = ' 4 ';
  click(b.btn(/^Create shipment$/)); await flush();
  const w = b.writes();
  assert.equal(w.length, 1);
  assert.equal(w[0].body.op, 'create'); assert.equal(w[0].body.orderNo, NO);
  assert.deepEqual([w[0].body.carrier, w[0].body.trackingNo, w[0].body.status, w[0].body.packages], ['Factory express', 'TRK-7', 'shipped', '4']);
  assert.match(text(b.host.querySelector('.ship-list')), /Factory express/);
  assert.match(b.msg(), /Shipment created/);
  assert.deepEqual(b.changes.slice(-1), [1]);
});

test('a cancelled order cannot get a shipment; the limit greys the button', async () => {
  let b = await open({ data: listOf([], { orderStatus: 'cancelled' }) });
  assert.equal(b.btn(/^Add shipment$/).disabled, true);
  assert.match(b.btn(/^Add shipment$/).getAttribute('title'), /Cancelled orders cannot get new shipments/);
  b = await open({ data: listOf(Array.from({ length: 20 }, (_, i) => ship(i + 1))) });
  assert.equal(b.btn(/^Add shipment$/).disabled, true);
});

test('the editor: Save sends the updatedAt the page showed; a 409 shows the message and the fresh list; Delete asks first', async () => {
  const s = ship(3);
  const fresh = ship(3, { carrier: 'Someone else', updatedAt: '2026-12-02T10:00:00.000Z' });
  let mode = 'ok';
  const b = await open({ data: listOf([s]), post: (body, st) => (mode === 'stale'
    ? J({ error: 'This shipment was changed by someone else. Reloaded.', shipments: [fresh] }, 409)
    : J({ ok: true, orderNo: NO, shipments: [body.op === 'delete' ? [] : s].flat() })) });
  click(b.host.querySelector('tr[data-shipment="3"]')); await flush();
  assert.ok(b.host.querySelector('.ship-card'));
  b.field('s3-trackingNo').value = 'TRK-NEW';
  click(b.btn(/^Save shipment$/)); await flush();
  assert.equal(b.writes()[0].body.op, 'update');
  assert.equal(b.writes()[0].body.shipmentId, 3);
  assert.equal(b.writes()[0].body.expectedUpdatedAt, '2026-12-01T10:00:00.000Z');
  assert.equal(b.writes()[0].body.trackingNo, 'TRK-NEW');
  mode = 'stale';
  click(b.host.querySelector('tr[data-shipment="3"]') || b.btn(/^Save shipment$/)); await flush();
  assert.match(b.msg(), /changed by someone else/);
  assert.equal(b.field('s3-carrier').value, 'Someone else', 'the editor shows the fresh values');
  b.confirmAnswer = false;
  click(b.btn(/^Delete shipment$/)); await flush();
  assert.equal(b.writes().filter((c) => c.body.op === 'delete').length, 0, 'declined');
  b.confirmAnswer = true; mode = 'ok';
  click(b.btn(/^Delete shipment$/)); await flush();
  assert.equal(b.writes().filter((c) => c.body.op === 'delete').length, 1);
});

test('timeline: add an event, edit it, delete it; each is one write with the shipment and event ids; the editor stays open', async () => {
  const withEvent = ship(5, { events: [{ id: 11, time: '2026-12-01T10:00:00.000Z', status: 'shipped', statusLabel: 'Shipped', title: 'Left the factory', description: 'Loaded', location: 'Shenzhen' }] });
  const b = await open({ data: listOf([withEvent]) });
  click(b.host.querySelector('tr[data-shipment="5"]')); await flush();
  assert.match(text(b.host.querySelector('.tl')), /Left the factory.*Shenzhen.*Loaded/);
  b.field('evnew5-title').value = 'At the port'; b.field('evnew5-loc').value = 'Port';
  click(b.btn(/^Add event$/)); await flush();
  assert.deepEqual([b.writes()[0].body.op, b.writes()[0].body.shipmentId, b.writes()[0].body.title, b.writes()[0].body.location], ['addEvent', 5, 'At the port', 'Port']);
  assert.ok(b.host.querySelector('.ship-card'), 'still in the editor');
  click(buttonsWithText(b.host.querySelector('.tl li'), /^Edit$/)[0]);
  b.field('ev11-title').value = 'Left the factory (changed)';
  click(b.btn(/^Save event$/)); await flush();
  assert.deepEqual([b.writes()[1].body.op, b.writes()[1].body.eventId, b.writes()[1].body.title], ['updateEvent', 11, 'Left the factory (changed)']);
  click(buttonsWithText(b.host.querySelector('.tl li'), /^Delete$/)[0]); await flush();
  assert.deepEqual([b.writes()[2].body.op, b.writes()[2].body.eventId], ['deleteEvent', 11]);
  assert.match(b.msg(), /Event deleted/);
});

test('photos: shown as links with alt text; Upload checks type and size before any request, then sends multipart with the order and shipment; Delete asks first', async () => {
  const withPhoto = ship(6, { photos: [{ id: 21, url: '/api/orders/shipment-photo?orderNo=ORD-26-014-01&id=21', caption: 'Cartons' }, { id: 22, url: 'javascript:alert(1)', caption: null }] });
  const b = await open({ data: listOf([withPhoto]) });
  click(b.host.querySelector('tr[data-shipment="6"]')); await flush();
  const imgs = b.host.querySelectorAll('.photos img');
  assert.equal(imgs.length, 1, 'an unsafe url is not drawn');
  assert.equal(imgs[0].getAttribute('alt'), 'Cartons');
  const file = b.field('ph6-file');
  const up = b.btn(/^Upload$/);
  click(up); await flush();
  assert.match(b.msg(), /Choose at least one photo\./);
  file.files = [{ type: 'application/pdf', size: 10, name: 'x.pdf' }];
  click(up); await flush();
  assert.match(b.msg(), /Only JPEG, PNG, WebP or GIF/);
  file.files = [{ type: 'image/png', size: 11 * 1048576, name: 'big.png' }];
  click(up); await flush();
  assert.match(b.msg(), /Each photo must be between 1 byte and 10 MB/);
  assert.equal(b.writes().length, 0, 'nothing was sent');
  file.files = [{ type: 'image/png', size: 100, name: 'ok.png' }];
  b.field('ph6-cap').value = 'Pallet';
  click(up); await flush();
  const w = b.writes();
  assert.equal(w.length, 1);
  assert.equal(w[0].url, '/api/admin/shipments/upload');
  assert.match(b.msg(), /1 photo uploaded/);
  b.confirmAnswer = false;
  click(buttonsWithText(b.host.querySelector('.photos'), /^Delete$/)[0]); await flush();
  assert.equal(b.writes().length, 1, 'declined');
});

test('upload disabled without storage; values with markup stay text; 401 asks for a sign-in', async () => {
  let b = await open({ data: listOf([ship(8, { carrier: EVIL, trackingNo: EVIL, events: [{ id: 1, time: null, title: EVIL, description: EVIL, location: EVIL, status: null }] })], { uploadEnabled: false }) });
  assert.ok(text(b.host).includes(EVIL));
  click(b.host.querySelector('tr[data-shipment="8"]')); await flush();
  assert.equal(allNodes(b.host).filter((n) => n.tag === 'img').length, 0, 'markup never becomes an element');
  assert.equal(b.btn(/^Upload$/).disabled, true);
  assert.match(text(b.host), /Photo upload needs R2 storage/);
  b = await open({ data: listOf([ship(9)]), post: () => J({ error: 'Unauthorized' }, 401) });
  click(b.host.querySelector('tr[data-shipment="9"]')); await flush();
  click(b.btn(/^Save shipment$/)); await flush();
  assert.equal(b.relogin, 1);
});

test('pure helpers and the source: local date input round trip; no innerHTML', () => {
  const b = boot({ page: 'admin', files: [] });
  vm.runInContext(src('admin/admin-shipments-panel.js'), b.sandbox);
  const S = b.sandbox.CyndiAdminShipments;
  assert.equal(S.toLocalInput(''), ''); assert.equal(S.toLocalInput('nonsense'), ''); assert.equal(S.fromLocalInput(''), ''); assert.equal(S.fromLocalInput('nonsense'), '');
  const iso = '2026-12-01T10:30:00.000Z';
  assert.equal(S.fromLocalInput(S.toLocalInput(iso)), iso);
  const code = readFileSync(new URL('../product-showcase/public/admin/admin-shipments-panel.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(code));
});

test('orders.html uses the shared panel and no longer carries its own shipment code', () => {
  const page = readFileSync(new URL('../product-showcase/public/admin/orders.html', import.meta.url), 'utf8');
  assert.match(page, /<script src="\/admin\/admin-shipments-panel\.js\?v=\w+"><\/script>/);
  assert.match(page, /CyndiAdminShipments\.mount\(/);
  assert.ok(!/function renderShipmentList|function shipmentForm|SHIP_API/.test(page));
  assert.match(page, /id:'openInProject'/);
});
