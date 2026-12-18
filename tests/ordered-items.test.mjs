// "Ordered items" of a campaign: the aggregate (status mix, exclusions, scoping, speed), the CSV and the HTTP payload.
// Every name below is made up. Run: node --test tests/ordered-items.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerSession } from '../functions/_lib/customer-auth.js';
import { onRequestGet as portalsGet } from '../functions/api/portal/portals.js';
import {
  exportOrderedItemsCsv, exportRequestsCsv, exportShippedItemsCsv, shippedItemLines, listInvitesPage, listPendingApprovals, listRedemptionOrders, listRequestsPage, orderedItemsSummary,
} from '../functions/_lib/redemption.js';
import { fixture, makeChannel, withTenancy } from './helpers/redemption-fixture.mjs';
const line = (over = {}) => ({ productId: 'p1', sku: 'HD-01', name: 'Hoodie', colorName: 'Black', colorHex: '#000000', size: 'S', quantity: 1, image: '/img/h.jpg', unitPrice: 0, stockSku: 'HD-01-BLK-S', ...over });
let seq = 0;
function addOrder(sqlite, portalId, { status = 'processing', approval = 'APPROVED', isTest = 0, items = [line()], reviewedBy = '' } = {}) {
  const no = `T-${++seq}`;
  sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, portal_id, is_test, approval_status, reviewed_by)
    VALUES (?, 1, 'Pat Person', 'pat@example.invalid', ?, ?, 0, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', ?, ?, ?, ?)`)
    .run(no, JSON.stringify(items), items.reduce((n, i) => n + i.quantity, 0), status, portalId, isTest, approval, reviewedBy);
  return no;
}
async function world() {
  const fx = await withTenancy(await fixture());
  const ch = await makeChannel(fx.db, fx.customer, { type: 'PERSONAL_LINK', invites: [{ name: 'Ann', email: 'ann@example.test' }] });
  const open = await makeChannel(fx.db, fx.customer, { items: [{ productId: 'p1', maxQty: null }] });
  const foreign = await makeChannel(fx.db, fx.other, { items: [{ productId: 'p9', maxQty: null }] });
  return { ...fx, ch, open, foreign };
}
test('each status counts in exactly one column; rejected, cancelled, expired, test orders and people who have not asked are left out', async () => {
  const w = await world();
  const id = w.open.portalId;
  addOrder(w.sqlite, id, { approval: 'PENDING', status: 'processing', items: [line({ quantity: 2 })] });             // waiting
  addOrder(w.sqlite, id, { approval: 'APPROVED', status: 'processing', items: [line({ quantity: 3 })] });           // approved
  addOrder(w.sqlite, id, { approval: 'APPROVED', status: 'shipped', items: [line({ quantity: 4 })] });              // shipped
  addOrder(w.sqlite, id, { approval: 'APPROVED', status: 'in_transit', items: [line({ quantity: 5 })] });           // shipped
  addOrder(w.sqlite, id, { approval: 'APPROVED', status: 'delivered', items: [line({ quantity: 6 })] });            // shipped
  addOrder(w.sqlite, id, { approval: 'NOT_REQUIRED', status: 'processing', items: [line({ quantity: 7 })] });       // approved (no approval step)
  addOrder(w.sqlite, id, { approval: 'REJECTED', status: 'cancelled', items: [line({ quantity: 100 })] });          // not counted
  addOrder(w.sqlite, id, { approval: 'REJECTED', status: 'processing', reviewedBy: 'system (expired)', items: [line({ quantity: 100 })] });
  addOrder(w.sqlite, id, { approval: 'APPROVED', status: 'cancelled', items: [line({ quantity: 100 })] });          // cancelled / revoked
  addOrder(w.sqlite, id, { approval: 'PENDING', status: 'processing', isTest: 1, items: [line({ quantity: 100 })] }); // test
  const s = await orderedItemsSummary(w.db, w.customer, id);
  assert.deepEqual(s.totals, { waiting: 2, approved: 10, shipped: 15, total: 27 });
  assert.equal(s.approvalRequired, true);
  assert.equal(s.products.length, 1);
  assert.deepEqual(s.products[0].rows, [{ colorName: 'Black', colorHex: '#000000', size: 'S', waiting: 2, approved: 10, shipped: 15, total: 27 }]);
});
test('grouped by product, colour and size; one order with several lines counts every line; empty campaign is empty', async () => {
  const w = await world();
  const id = w.ch.portalId;
  assert.deepEqual((await orderedItemsSummary(w.db, w.customer, id)).products, []);
  addOrder(w.sqlite, id, { items: [line({ size: 'S' }), line({ size: 'M', quantity: 2 }), line({ colorName: 'Red', colorHex: '#cc0000', size: 'S' }), line({ productId: 'p2', sku: 'CP-02', name: 'Cap', colorName: '', colorHex: '', size: 'OS', quantity: 4 })] });
  addOrder(w.sqlite, id, { items: [line({ size: 'S', quantity: 2 })] });
  const s = await orderedItemsSummary(w.db, w.customer, id);
  assert.deepEqual(s.products.map((p) => p.name), ['Cap', 'Hoodie']);
  assert.deepEqual(s.products[1].rows.map((r) => [r.colorName, r.size, r.total]), [['Black', 'M', 2], ['Black', 'S', 3], ['Red', 'S', 1]]);
  assert.deepEqual(s.products[1].totals, { waiting: 0, approved: 6, shipped: 0, total: 6 });
  assert.equal(s.totals.total, 10);
  assert.equal(s.approvalRequired, false, 'a personal link without approval has no waiting column');
});
test('scoping: another client\'s campaign is a 404 and its orders never leak into ours', async () => {
  const w = await world();
  addOrder(w.sqlite, w.foreign.portalId, { items: [line({ productId: 'p9', name: 'Other cap', quantity: 50 })] });
  await assert.rejects(() => orderedItemsSummary(w.db, w.customer, w.foreign.portalId), (e) => e.status === 404);
  await assert.rejects(() => exportOrderedItemsCsv(w.db, w.customer, w.foreign.portalId), (e) => e.status === 404);
  assert.equal((await orderedItemsSummary(w.db, w.customer, w.open.portalId)).totals.total, 0);
});
test('2000 orders aggregate in one query and stay fast', async () => {
  const w = await world();
  const id = w.open.portalId;
  w.sqlite.exec('BEGIN');
  for (let i = 0; i < 2000; i++) addOrder(w.sqlite, id, { approval: i % 3 === 0 ? 'PENDING' : 'APPROVED', status: i % 5 === 0 ? 'shipped' : 'processing', items: [line({ size: ['S', 'M', 'L'][i % 3] })] });
  w.sqlite.exec('COMMIT');
  let queries = 0;
  const real = w.db.prepare.bind(w.db);
  w.db.prepare = (sql) => { if (/json_each/.test(sql)) queries++; return real(sql); };
  const t0 = Date.now();
  const s = await orderedItemsSummary(w.db, w.customer, id);
  w.db.prepare = real;
  assert.equal(queries, 1, 'one aggregation, no per-order query');
  assert.equal(s.totals.total, 2000);
  assert.equal(s.products[0].rows.length, 3);
  assert.ok(Date.now() - t0 < 1500, 'fast');
});
test('payload has no stock, price, person or address keys', async () => {
  const w = await world();
  addOrder(w.sqlite, w.open.portalId, { items: [line({ unitPrice: 9.5, lineTotal: 9.5 })] });
  const s = await orderedItemsSummary(w.db, w.customer, w.open.portalId);
  const keys = [];
  (function walk(v) { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x); } })(s);
  assert.deepEqual(keys.filter((k) => /stock|avail|price|cost|total$/i.test(k) && k !== 'total'), []);
  assert.doesNotMatch(JSON.stringify(s), /Pat Person|pat@example|9\.5|HD-01-BLK-S|stockSku/);
});
test('CSV: English columns, BOM, CRLF, all quoted, formulas defused, grand total row, no stock or price', async () => {
  const w = await world();
  addOrder(w.sqlite, w.open.portalId, { approval: 'PENDING', items: [line({ productId: 'pX', name: '=HYPERLINK("x")', colorName: '@evil', quantity: 2 })] });
  addOrder(w.sqlite, w.open.portalId, { status: 'shipped', items: [line({ productId: 'pY', name: 'Hoodie, "big"', quantity: 3 })] });
  const csv = await exportOrderedItemsCsv(w.db, w.customer, w.open.portalId);
  assert.ok(csv.startsWith('\uFEFF"product","sku","colour","size","waiting_for_approval","approved","shipped","total"\r\n'));
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines.at(-1), '');
  assert.ok(lines.slice(0, -1).every((l) => /^"/.test(l) && /"$/.test(l)), 'every field quoted');
  assert.ok(lines.includes('"\'=HYPERLINK(""x"")","HD-01","\'@evil","S","2","0","0","2"'));
  assert.ok(lines.includes('"Hoodie, ""big""","HD-01","Black","S","0","0","3","3"'));
  assert.equal(lines.at(-2), '"Total","","","","2","0","3","5"');
  assert.doesNotMatch(csv, /stock|price|unitPrice/i);
});
test('HTTP: the campaign GET carries orderedItems; export=items downloads the CSV; another client gets 404; the people export is unchanged', async () => {
  const w = await world();
  addOrder(w.sqlite, w.open.portalId, { items: [line({ quantity: 2 })] });
  const env = { DB: w.db, CUSTOMER_SESSION_SECRET: 'unit-test-session-secret' };
  const get = async (qs, who = 1) => portalsGet({ request: new Request(`https://app.example.com/api/portal/portals/${qs}`, { headers: { Cookie: `customer_session=${await createCustomerSession(env, who)}` } }), env, waitUntil() {} });
  const detail = await (await get(`?portalId=${w.open.portalId}`)).json();
  assert.equal(detail.orderedItems.totals.total, 2);
  const csv = await get(`?portalId=${w.open.portalId}&export=items`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('Content-Type'), /^text\/csv/);
  assert.match(csv.headers.get('Content-Disposition'), /ordered-items-/);
  assert.match(await csv.text(), /"Total"/);
  assert.equal((await get(`?portalId=${w.foreign.portalId}&export=items`)).status, 404);
  const people = await get(`?portalId=${w.ch.portalId}&export=csv`);
  assert.equal(people.status, 200);
  assert.match(await people.text(), /Name/);
});
test('request list rows: country and city, units, status word and tracking; decided requests carry no e-mail, street or phone', async () => {
  const fx = await withTenancy(await fixture({ shipments: true }));
  const open = await makeChannel(fx.db, fx.customer, { items: [{ productId: 'p1', maxQty: null }] });
  const waiting = addOrder(fx.sqlite, open.portalId, { approval: 'PENDING', items: [line({ quantity: 2 })] });
  const shipped = addOrder(fx.sqlite, open.portalId, { status: 'shipped', items: [line({ quantity: 3 })] });
  fx.sqlite.prepare(`UPDATE orders SET shipping_city = 'Springfield', shipping_country_code = 'US', shipping_address_line1 = '1 Example Street', shipping_phone = '+1 555 0100', shipping_email = 'pat@example.invalid' WHERE order_no IN (?, ?)`).run(waiting, shipped);
  fx.sqlite.prepare(`INSERT INTO shipments (order_no, carrier, tracking_no, tracking_url, status, created_at, updated_at) VALUES (?, 'TestCarrier', 'TRK123', 'https://track.example.test/TRK123', 'in_transit', '2026-01-01', '2026-01-01')`).run(shipped);
  const { requests } = await listRequestsPage(fx.db, fx.customer, open.portalId, {});
  const w = requests.find((r) => r.orderNo === waiting), d = requests.find((r) => r.orderNo === shipped);
  assert.equal(w.shipping.address1, '1 Example Street', 'the approver needs the address of a waiting request');
  assert.equal(w.email, 'pat@example.invalid');
  assert.deepEqual({ name: d.name, city: d.shipping.city, country: d.shipping.countryCode, units: d.itemCount, word: d.statusWord, carrier: d.carrier, trackingNo: d.trackingNo, url: d.trackingUrl },
    { name: 'Pat Person', city: 'Springfield', country: 'US', units: 3, word: 'Shipped', carrier: 'TestCarrier', trackingNo: 'TRK123', url: 'https://track.example.test/TRK123' });
  assert.deepEqual({ e: d.email, a: d.shipping.address1, p: d.phone, sp: d.shipping.phone, se: d.shipping.email }, { e: '', a: '', p: '', sp: '', se: '' });
});
test('personal link people rows carry the country and city of the order (no street, phone or e-mail of the order)', async () => {
  const fx = await withTenancy(await fixture({ shipments: true }));
  const ch = await makeChannel(fx.db, fx.customer, { type: 'PERSONAL_LINK', invites: [{ name: 'Ann', email: 'ann@example.test' }] });
  const no = addOrder(fx.sqlite, ch.portalId, { items: [line({ quantity: 2 })] });
  fx.sqlite.prepare(`UPDATE orders SET shipping_city = 'Springfield', shipping_country_code = 'US', shipping_address_line1 = '1 Example Street' WHERE order_no = ?`).run(no);
  fx.sqlite.prepare(`UPDATE redemption_invites SET order_id = ?, is_redeemed = 1 WHERE portal_id = ?`).run(no, ch.portalId);
  const { invites } = await listInvitesPage(fx.db, fx.customer, ch.portalId, {});
  assert.deepEqual({ city: invites[0].order.city, country: invites[0].order.country, units: invites[0].order.units }, { city: 'Springfield', country: 'US', units: 2 });
  assert.doesNotMatch(JSON.stringify(invites), /Example Street/);
});

async function shippedWorld() {
  const fx = await withTenancy(await fixture({ shipments: true }));
  const open = await makeChannel(fx.db, fx.customer, { items: [{ productId: 'p1', maxQty: null }] });
  const foreign = await makeChannel(fx.db, fx.other, { items: [{ productId: 'p9', maxQty: null }] });
  return { ...fx, open, foreign };
}
const ship = (sqlite, no, { url = 'https://track.example.test/TRK1', carrier = 'TestCarrier', tn = 'TRK1' } = {}) => {
  sqlite.prepare("UPDATE orders SET shipping_city = 'Springfield', shipping_country_code = 'US', shipping_address_line1 = '1 Example Street', shipping_phone = '+1 555 0100', shipping_email = 'pat@example.invalid' WHERE order_no = ?").run(no);
  sqlite.prepare("INSERT INTO shipments (order_no, carrier, tracking_no, tracking_url, status, shipped_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'shipped', '2026-01-02T00:00:00Z', '2026-01-01', '2026-01-01')").run(no, carrier, tn, url);
};
test('shipped lines: only shipped, in transit or delivered orders; per order and item; no street, phone or e-mail; test, rejected and waiting orders left out; one query', async () => {
  const w = await shippedWorld();
  const id = w.open.portalId;
  const a = addOrder(w.sqlite, id, { status: 'shipped', items: [line({ quantity: 2 }), line({ productId: 'p2', name: 'Cap', sku: 'CP-1', colorName: 'Navy', size: 'OS', quantity: 1 })] });
  const b = addOrder(w.sqlite, id, { status: 'delivered', items: [line({ quantity: 3 })] });
  addOrder(w.sqlite, id, { status: 'processing', items: [line({ quantity: 9 })] });
  addOrder(w.sqlite, id, { status: 'shipped', isTest: 1, items: [line({ quantity: 9 })] });
  addOrder(w.sqlite, id, { status: 'shipped', approval: 'PENDING', items: [line({ quantity: 9 })] });
  addOrder(w.sqlite, id, { status: 'shipped', approval: 'REJECTED', items: [line({ quantity: 9 })] });
  ship(w.sqlite, a); ship(w.sqlite, b, { url: 'javascript:alert(1)', tn: 'TRK2' });
  let queries = 0; const real = w.db.prepare.bind(w.db);
  w.db.prepare = (sql) => { if (/json_each/.test(sql)) queries++; return real(sql); };
  const lines = await shippedItemLines(w.db, w.customer, id);
  w.db.prepare = real;
  assert.equal(queries, 1);
  assert.equal(lines.length, 3);
  const hood = lines.filter((l) => l.productId === 'p1');
  assert.deepEqual(hood.map((l) => [l.orderNo, l.quantity, l.status]).sort(), [[a, 2, 'Shipped'], [b, 3, 'Delivered']].sort());
  assert.equal(hood.find((l) => l.orderNo === a).trackingUrl, 'https://track.example.test/TRK1');
  assert.equal(hood.find((l) => l.orderNo === b).trackingUrl, '', 'a non-http tracking URL is never returned');
  assert.equal(hood[0].city, 'Springfield'); assert.equal(hood[0].country, 'US'); assert.equal(hood[0].recipient, 'Pat Person');
  const keys = []; (function walk(v) { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x); } })(lines);
  assert.deepEqual(keys.filter((k) => /address|street|phone|mail|price|stock/i.test(k)), []);
  assert.doesNotMatch(JSON.stringify(lines), /Example Street|555 0100|pat@example/);
});
test('shipped CSV: BOM, CRLF, every cell quoted, formulas defused, 14 columns; another client gets 404 on both reads', async () => {
  const w = await shippedWorld();
  const no = addOrder(w.sqlite, w.open.portalId, { status: 'shipped', items: [line({ name: '=cmd()', colorName: 'Black', quantity: 2 })] });
  ship(w.sqlite, no, { carrier: '@evil', tn: 'T,"1"' });
  const csv = await exportShippedItemsCsv(w.db, w.customer, w.open.portalId);
  assert.ok(csv.startsWith('\uFEFF"order_no","recipient_name","city","country","product","sku","colour","size","quantity","carrier","tracking_no","tracking_url","status","shipped_at"\r\n'));
  const rows = csv.slice(1).split('\r\n'); assert.equal(rows.at(-1), '');
  assert.ok(rows.slice(0, -1).every((l) => /^"/.test(l) && /"$/.test(l)));
  assert.ok(rows[1].includes('"\'=cmd()"') && rows[1].includes('"\'@evil"') && rows[1].includes('"T,""1"""'));
  assert.doesNotMatch(csv, /Example Street|555 0100|pat@example/);
  const env = { DB: w.db, CUSTOMER_SESSION_SECRET: 'unit-test-session-secret' };
  const get = async (qs, who = 1) => portalsGet({ request: new Request(`https://app.example.com/api/portal/portals/${qs}`, { headers: { Cookie: `customer_session=${await createCustomerSession(env, who)}` } }), env, waitUntil() {} });
  const ok = await get(`?portalId=${w.open.portalId}&shipped=1`);
  assert.equal(ok.status, 200); assert.equal((await ok.json()).lines.length, 1);
  const file = await get(`?portalId=${w.open.portalId}&export=shipped`);
  assert.equal(file.status, 200); assert.match(file.headers.get('Content-Disposition'), /shipped-items-/);
  assert.equal((await get(`?portalId=${w.foreign.portalId}&shipped=1`)).status, 404);
  assert.equal((await get(`?portalId=${w.foreign.portalId}&export=shipped`)).status, 404);
});

// ---- R11: summary, list and exports read every row (5001 rows give 5001 lines everywhere) ----
function bulkOrders(sqlite, portalId, count, { status = 'shipped', approval = 'APPROVED' } = {}) {
  const ins = sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, portal_id, is_test, approval_status, reviewed_by, source_type)
    VALUES (?, 1, 'Pat Person', 'pat@example.invalid', ?, 1, 0, ?, ?, ?, ?, 0, ?, '', 'OPEN_PORTAL')`);
  const items = JSON.stringify([line()]);
  sqlite.exec('BEGIN');
  for (let i = 0; i < count; i++) {
    const at = `2026-01-01T00:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`;
    ins.run(`B-${String(i).padStart(6, '0')}`, items, status, at, at, portalId, approval);
  }
  sqlite.exec('COMMIT');
}
const dataRows = (csv) => csv.replace(/^\uFEFF/, '').split('\r\n').filter(Boolean).length - 1;
test('R11: 5001 shipped requests: the summary, the shipped lines, the shipped CSV and the requests CSV all have 5001', async () => {
  const w = await shippedWorld();
  const id = w.open.portalId;
  bulkOrders(w.sqlite, id, 5001);
  assert.equal((await orderedItemsSummary(w.db, w.customer, id)).totals.shipped, 5001);
  assert.equal((await shippedItemLines(w.db, w.customer, id)).length, 5001);
  assert.equal(dataRows(await exportShippedItemsCsv(w.db, w.customer, id)), 5001);
  const requests = await exportRequestsCsv(w.db, w.customer, id);
  assert.equal(dataRows(requests), 5001);
  const audit = await w.db.prepare("SELECT after_json FROM audit_log WHERE action = 'campaign.export'").first();
  assert.equal(audit.after_json, '{"rows":5001}');
});
test('R11: the requests list reports the real total and can page to the last row of 1001 requests', async () => {
  const w = await shippedWorld();
  bulkOrders(w.sqlite, w.open.portalId, 1001);
  const first = await listRequestsPage(w.db, w.customer, w.open.portalId, { limit: 100 });
  assert.equal(first.total, 1001);
  const last = await listRequestsPage(w.db, w.customer, w.open.portalId, { offset: 1000, limit: 100 });
  assert.equal(last.requests.length, 1);
  assert.equal(last.requests[0].orderNo, 'B-000000', 'the oldest request is reachable');
});
test('R11: 501 requests waiting for approval are all in the queue; 501 orders are all in the admin list', async () => {
  const w = await shippedWorld();
  bulkOrders(w.sqlite, w.open.portalId, 501, { status: 'processing', approval: 'PENDING' });
  assert.equal((await listPendingApprovals(w.db, undefined, {})).length, 501);
  assert.equal((await listRedemptionOrders(w.db, undefined, {})).length, 501);
});
test('R11: an export of another company stays a 404 and a request page of another company is refused', async () => {
  const w = await shippedWorld();
  bulkOrders(w.sqlite, w.open.portalId, 3);
  await assert.rejects(() => exportRequestsCsv(w.db, w.other, w.open.portalId), (e) => e.status === 404);
  await assert.rejects(() => exportShippedItemsCsv(w.db, w.other, w.open.portalId), (e) => e.status === 404);
  await assert.rejects(() => listRequestsPage(w.db, w.other, w.open.portalId, {}), (e) => e.status === 404);
});
