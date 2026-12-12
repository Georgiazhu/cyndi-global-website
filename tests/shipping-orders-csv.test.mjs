// CSV export of Cyndi's Shipping orders page (/api/admin/shipping-orders-export). Every name, address and id here is made up.
// Run: SHOWCASE_DIR=... ~/.nvm/versions/node/v24.15.0/bin/node --test tests/shipping-orders-csv.test.mjs   (Node >= 22.5)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAP, DEST, HOODIE_M, HOODIE_S, OTHER_TOTE, jsonOf, shippingWorld } from './helpers/shipping-world.mjs';
import * as exportRoute from '../functions/api/admin/shipping-orders-export.js';
import { SHP_CSV_HEADER, shpCsvBuild, shpCsvField } from '../functions/_lib/shipping-orders-csv.js';

const L = (v, quantity) => ({ ...v, quantity });
const HEADER = '"order_no","type","created","client","status","contact_name","phone","country","state","city","postal_code","address_line1","address_line2","client_reference","note_for_cyndi","order_total_units","sku","product","colour","size","quantity","carrier","tracking_no"';
const created = async (w, lines = [L(HOODIE_S, 2)], who = 'admin', over = {}) => {
  const res = await w.create(lines, who, over);
  const body = await jsonOf(res);
  assert.equal(res.status, 200, JSON.stringify(body));
  return body.orderNo;
};
const exportCsv = (w, query = '', cookie = w.cookies.cyndi) => w.run(exportRoute.onRequestGet, `/api/admin/shipping-orders-export${query}`, { cookie });
/** Reads a CSV body into rows of fields (quotes, doubled quotes and line breaks inside quotes). Strips the BOM. */
function parse(text) {
  const t = text.replace(/^\uFEFF/, '');
  const rows = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"' && t[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; continue; }
    if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\r' && t[i + 1] === '\n') { row.push(f); rows.push(row); row = []; f = ''; i++; }
    else f += c;
  }
  assert.equal(f, ''); assert.equal(row.length, 0, 'the file ends with CRLF');
  return rows;
}
const asObjects = (rows) => rows.slice(1).map((r) => Object.fromEntries(SHP_CSV_HEADER.map((k, i) => [k, r[i]])));
const read = async (res) => { assert.equal(res.status, 200); return asObjects(parse(await res.text())); };
const setOrder = (w, no, cols) => w.sqlite.prepare(`UPDATE orders SET ${Object.keys(cols).map((k) => `${k} = ?`).join(', ')} WHERE order_no = ?`).run(...Object.values(cols), no);
const auditRows = (w) => w.sqlite.prepare("SELECT * FROM audit_log WHERE action = 'shipping.export'").all();

test('the file: header line, BOM, CRLF, headers of the download', async () => {
  const w = await shippingWorld();
  await created(w, [L(HOODIE_S, 2), L(CAP, 1)]);
  const res = await exportCsv(w, '?status=all&type=all');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'text/csv; charset=utf-8');
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.match(res.headers.get('Content-Disposition'), /^attachment; filename="shipping-orders-\d{4}-\d{2}-\d{2}\.csv"$/);
  assert.equal(res.headers.get('Content-Disposition').slice(-14, -5), new Date().toISOString().slice(0, 10).slice(1), 'today\'s date');
  const buf = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual([...buf.slice(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM');
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf).slice(1);
  assert.equal(text.split('\r\n')[0], HEADER, 'exact header line');
  assert.ok(text.endsWith('\r\n'));
  assert.ok(!/(^|[^\r])\n/.test(text.replace(/"(?:[^"]|"")*"/g, '""')), 'every line break outside a field is CRLF');
  assert.ok(!/\bprice|total_price|unit_price/i.test(text.split('\r\n')[0]), 'no price columns');
  assert.ok(!/[\u4e00-\u9fff]/.test(HEADER));
});
test('one row per item line, order columns repeat, order_total_units, values from the snapshot and destination, carrier and tracking', async () => {
  const w = await shippingWorld();
  const a = await created(w, [L(HOODIE_S, 5), L(HOODIE_M, 3), L(CAP, 2)], 'admin', { destination: DEST({ address2: 'Suite 4' }) });
  const b = await created(w, [L(CAP, 1)], 'admin', { destination: DEST({ name: 'Sam Second', country: undefined }) });
  assert.equal((await w.ship(a)).status, 200);
  const rows = await read(await exportCsv(w, '?status=all&type=all'));
  assert.equal(rows.length, 4, 'one row per item line: 3 + 1');
  const ra = rows.filter((r) => r.order_no === a);
  assert.equal(ra.length, 3);
  assert.deepEqual(ra.map((r) => r.order_total_units), ['10', '10', '10'], 'the whole order, repeated on each row');
  assert.deepEqual(ra.map((r) => [r.sku, r.size, r.quantity]), [['HD-01', 'S', '5'], ['HD-01', 'M', '3'], ['CP-02', 'OS', '2']]);
  assert.equal(ra[0].product, 'Hoodie');
  assert.equal(ra[0].colour, 'Black');
  for (const r of ra) {
    assert.equal(r.type, 'Shipping order');
    assert.equal(r.status, 'Shipped');
    assert.equal(r.carrier, 'TestCarrier');
    assert.equal(r.tracking_no, 'TRK123');
    assert.equal(r.contact_name, 'Rita Recipient');
    assert.equal(r.phone, "'+1 555 0100", 'a leading + is made safe, like every text field');
    assert.equal(r.country, 'US');
    assert.equal(r.state, 'CA');
    assert.equal(r.city, 'Springfield');
    assert.equal(r.postal_code, '90001');
    assert.equal(r.address_line1, '12 Example Street');
    assert.equal(r.address_line2, 'Suite 4');
    assert.equal(r.client_reference, 'GIFT-7');
    assert.equal(r.note_for_cyndi, 'Please call first');
    assert.match(r.created, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(r.client);
  }
  const rb = rows.filter((r) => r.order_no === b);
  assert.equal(rb.length, 1);
  assert.equal(rb[0].status, 'Pending Cyndi');
  assert.equal(rb[0].carrier, '');
  assert.equal(rb[0].tracking_no, '');
  assert.equal(rb[0].order_total_units, '1');
});
test('status words: Pending Cyndi, Shipped, Delivered, Closed', async () => {
  const w = await shippingWorld();
  const open = await created(w, [L(CAP, 1)]);
  const shipped = await created(w, [L(CAP, 1)]);
  const delivered = await created(w, [L(CAP, 1)]);
  const closed = await created(w, [L(CAP, 1)]);
  await w.ship(shipped); await w.ship(delivered);
  assert.equal((await w.adminStatus(delivered, 'delivered', 'shipped')).status, 200);
  assert.equal((await w.cancel(closed)).status, 200);
  const rows = await read(await exportCsv(w, '?status=all&type=all'));
  const by = Object.fromEntries(rows.map((r) => [r.order_no, r.status]));
  assert.deepEqual(by, { [open]: 'Pending Cyndi', [shipped]: 'Shipped', [delivered]: 'Delivered', [closed]: 'Closed' });
});
test('quoting: commas, quotes and line breaks inside fields survive a round trip', async () => {
  const w = await shippingWorld();
  const a = await created(w, [L(HOODIE_S, 1)], 'admin', { destination: DEST({ name: 'Rita "Ri" Recipient, Jr.', address1: '12 Example Street, Apt 5' }) });
  setOrder(w, a, { notes: 'Line one\nLine two\r\nLine "three"' }); // the form strips line breaks; older rows may still hold them
  const res = await exportCsv(w, `?orderNos=${a}`);
  const text = await res.text();
  assert.ok(text.includes('"Rita ""Ri"" Recipient, Jr."'), 'quotes doubled');
  assert.ok(text.includes('"12 Example Street, Apt 5"'));
  const [row] = asObjects(parse(text));
  assert.equal(row.contact_name, 'Rita "Ri" Recipient, Jr.');
  assert.equal(row.address_line1, '12 Example Street, Apt 5');
  assert.equal(row.note_for_cyndi.replace(/\r/g, ''), 'Line one\nLine two\nLine "three"');
  assert.equal(row.order_no, a);
});
test('formula injection: every text field with = + - @ tab or CR at the start gets a leading apostrophe', async () => {
  const w = await shippingWorld();
  const a = await created(w, [L(HOODIE_S, 1)]);
  const bad = {
    shipping_name: '=HYPERLINK("http://x.example.test")', shipping_phone: '+1 555 0100', shipping_state: '@SUM(1)', shipping_city: '-2+3', shipping_postal_code: '\t1',
    shipping_address_line1: '=1+1', shipping_address_line2: '\r=2', client_ref: '@ref', notes: '+cmd|calc',
    items_json: JSON.stringify([{ sku: '=SKU', name: '@Name', colorName: '-Red', size: '+L', quantity: 3 }]),
  };
  setOrder(w, a, bad);
  const [r] = await read(await exportCsv(w, `?orderNos=${a}`));
  assert.equal(r.contact_name, `'${bad.shipping_name}`);
  assert.equal(r.phone, `'${bad.shipping_phone}`);
  assert.equal(r.state, `'${bad.shipping_state}`);
  assert.equal(r.city, `'${bad.shipping_city}`);
  assert.equal(r.postal_code, `'${bad.shipping_postal_code}`);
  assert.equal(r.address_line1, `'${bad.shipping_address_line1}`);
  assert.equal(r.address_line2, `'${bad.shipping_address_line2}`);
  assert.equal(r.client_reference, `'${bad.client_ref}`);
  assert.equal(r.note_for_cyndi, `'${bad.notes}`);
  assert.equal(r.sku, "'=SKU");
  assert.equal(r.product, "'@Name");
  assert.equal(r.colour, "'-Red");
  assert.equal(r.size, "'+L");
  assert.equal(r.quantity, '3');
  assert.equal(shpCsvField('plain'), '"plain"');
  assert.equal(shpCsvField('a=b'), '"a=b"', 'only the first character matters');
  assert.equal(shpCsvField(null), '""');
});
test('test orders are never exported, not even when ticked', async () => {
  const w = await shippingWorld();
  const a = await created(w, [L(CAP, 1)]);
  const t = await created(w, [L(CAP, 1)]);
  setOrder(w, t, { is_test: 1 });
  assert.deepEqual((await read(await exportCsv(w, '?status=all&type=all'))).map((r) => r.order_no), [a]);
  assert.deepEqual((await read(await exportCsv(w, `?orderNos=${a},${t}`))).map((r) => r.order_no), [a]);
});
test('Cyndi sees every client; a client session, no session and a bad cookie get 401 and no data', async () => {
  const w = await shippingWorld();
  const a = await created(w, [L(CAP, 1)]);
  w.sqlite.prepare("UPDATE inventory SET available = 5 WHERE sku = 'OT-01-OS'").run();
  const b = await created(w, [L(OTHER_TOTE, 1)], 'adminB', { destination: DEST({ name: 'Bob Example' }) });
  const rows = await read(await exportCsv(w, '?status=all&type=all'));
  assert.deepEqual(rows.map((r) => r.order_no).sort(), [a, b].sort());
  assert.equal(new Set(rows.map((r) => r.client)).size, 2, 'both companies');
  for (const cookie of [null, w.cookies.admin, w.cookies.adminB, w.cookies.viewer, 'cyndi_admin=garbage']) {
    const res = await exportCsv(w, '?status=all&type=all', cookie);
    assert.ok([401, 403].includes(res.status), String(res.status));
    const text = await res.text();
    assert.ok(!text.includes('Rita') && !text.includes('Bob') && !text.includes('order_no'));
    assert.ok(!(res.headers.get('Content-Type') || '').includes('text/csv'));
  }
  assert.equal(auditRows(w).length, 1, 'refused calls write no audit row');
});
test('ticked orders: numbers are cleaned, unknown ones skipped, 200 is the most, 201 is refused', async () => {
  const w = await shippingWorld();
  const a = await created(w, [L(CAP, 1)]);
  const b = await created(w, [L(HOODIE_S, 1)]);
  assert.deepEqual((await read(await exportCsv(w, `?orderNos=${a.toLowerCase()},%20${a},RDM-77777,nope`))).map((r) => r.order_no), [a], 'lower case works, duplicates and unknown skipped');
  assert.deepEqual((await read(await exportCsv(w, `?orderNos=${a},${b}`))).map((r) => r.order_no), [b, a], 'newest first');
  const nos = (n) => Array.from({ length: n }, (_, i) => `RDM-${String(50000 + i)}`).join(',');
  assert.equal((await exportCsv(w, `?orderNos=${nos(200)}`)).status, 200);
  const over = await exportCsv(w, `?orderNos=${nos(201)}`);
  assert.equal(over.status, 400);
  assert.equal((await jsonOf(over)).code, 'TOO_MANY');
  const none = await exportCsv(w, '?orderNos=hello');
  assert.equal(none.status, 400);
  assert.equal((await exportCsv(w, `?orderNos=${a}&status=shipped&type=personal`)).status, 200, 'ticked orders win over the filters');
});
test('filter export equals the list: type, status, client and search', async () => {
  const w = await shippingWorld();
  const a = await created(w, [L(HOODIE_S, 1), L(CAP, 1)], 'admin', { destination: DEST({ name: 'Alice Example' }) });
  w.sqlite.prepare("UPDATE inventory SET available = 5 WHERE sku = 'OT-01-OS'").run();
  const b = await created(w, [L(OTHER_TOTE, 1)], 'adminB', { destination: DEST({ name: 'Bob Example' }) });
  const c = await created(w, [L(CAP, 1)]);
  const d = await created(w, [L(CAP, 1)]);
  setOrder(w, c, { source_type: 'PERSONAL_LINK', notes: 'link:abc' });
  setOrder(w, d, { source_type: 'OPEN_PORTAL', notes: 'link:def' });
  await w.ship(a);
  const queries = ['', '?status=all', '?status=all&type=all', '?status=open&type=all', '?status=shipped&type=all', '?status=all&type=personal', '?status=all&type=open', '?status=all&type=shipping',
    '?status=all&type=all&client=8', '?status=all&type=all&client=7', '?status=all&type=all&q=bob', `?status=all&type=all&q=${a}`, '?status=delivered&type=all'];
  for (const qs of queries) {
    const list = (await jsonOf(await w.adminList(qs))).orders.map((o) => o.orderNo);
    const exported = [...new Set((await read(await exportCsv(w, qs))).map((r) => r.order_no))];
    assert.deepEqual(exported, list, qs || '(no filter)');
  }
  assert.deepEqual(b && (await read(await exportCsv(w, '?status=all&type=all&q=bob'))).map((r) => r.contact_name), ['Bob Example']);
});
test('personal-link and open-link orders: type and status, no client reference or note, empty phone', async () => {
  const w = await shippingWorld();
  const p = await created(w, [L(HOODIE_S, 2), L(CAP, 1)]);
  const o = await created(w, [L(CAP, 1)]);
  setOrder(w, p, { source_type: 'PERSONAL_LINK', notes: 'link:internal-marker', client_ref: 'SHOULD-NOT-SHOW', shipping_phone: null, customer_phone: null });
  setOrder(w, o, { source_type: 'OPEN_PORTAL', notes: 'link:internal-marker', shipping_phone: '' });
  await w.ship(p);
  const rows = await read(await exportCsv(w, '?status=all&type=all'));
  const rp = rows.filter((r) => r.order_no === p);
  assert.equal(rp.length, 2);
  for (const r of rp) {
    assert.equal(r.type, 'Personal link');
    assert.equal(r.status, 'Shipped');
    assert.equal(r.phone, '', 'phone is optional for links: an empty field');
    assert.equal(r.client_reference, '');
    assert.equal(r.note_for_cyndi, '');
    assert.equal(r.tracking_no, 'TRK123');
    assert.equal(r.order_total_units, '3');
  }
  const ro = rows.filter((r) => r.order_no === o);
  assert.equal(ro.length, 1);
  assert.equal(ro[0].type, 'Open link');
  assert.equal(ro[0].status, 'Pending Cyndi');
  assert.equal(ro[0].phone, '');
  assert.ok(!(await exportCsv(w, '?status=all&type=all').then((r) => r.text())).includes('internal-marker'));
  assert.deepEqual((await read(await exportCsv(w, '?status=all&type=personal'))).map((r) => r.order_no), [p, p]);
  assert.deepEqual((await read(await exportCsv(w, '?status=all&type=open'))).map((r) => r.order_no), [o]);
});
test('an order with no item lines still gets one row; broken items_json does not stop the export', async () => {
  const w = await shippingWorld();
  const a = await created(w, [L(CAP, 1)]);
  const b = await created(w, [L(CAP, 1)]);
  setOrder(w, a, { items_json: '[]' });
  setOrder(w, b, { items_json: '{not json' });
  const rows = await read(await exportCsv(w, `?orderNos=${a},${b}`));
  assert.equal(rows.length, 2);
  for (const r of rows) assert.deepEqual([r.sku, r.product, r.quantity, r.order_total_units], ['', '', '', '0']);
});
test('the filtered export stops at 1000 orders and says so; the audit row has counts only', async () => {
  const w = await shippingWorld();
  const a = await created(w, [L(CAP, 1)]);
  const ins = w.sqlite.prepare(`INSERT INTO orders (order_no, status, source_type, created_at, items_json, item_count, shipping_name, shipping_country_code, shipping_city, shipping_address_line1, is_test)
    VALUES (?, 'processing', 'PERSONAL_LINK', ?, ?, 1, 'Many Example', 'US', 'Springfield', '1 Example Street', 0)`);
  const items = JSON.stringify([{ sku: 'CP-02', name: 'Cap', colorName: '', size: 'OS', quantity: 1 }]);
  for (let i = 0; i < 1000; i++) ins.run(`RDM-${String(60000 + i)}`, `2027-01-01T00:00:${String(i % 60).padStart(2, '0')}.000Z`, items);
  const res = await exportCsv(w, '?status=open&type=all');
  assert.equal(res.headers.get('X-Export-Truncated'), '1');
  assert.equal(res.headers.get('X-Export-Orders'), '1000');
  assert.equal(res.headers.get('X-Export-Rows'), '1000');
  const rows = asObjects(parse(await res.text()));
  assert.equal(rows.length, 1000);
  assert.ok(!rows.some((r) => r.order_no === a), 'the newest 1000 come first; the oldest is cut');
  const small = await exportCsv(w, `?orderNos=${a}`);
  assert.equal(small.headers.get('X-Export-Truncated'), '0');
  const audit = auditRows(w);
  assert.equal(audit.length, 2);
  assert.deepEqual(JSON.parse(audit[0].after_json), { orders: 1000, rows: 1000, mode: 'filter', truncated: true });
  assert.deepEqual(JSON.parse(audit[1].after_json), { orders: 1, rows: 1, mode: 'ticked', truncated: false });
  assert.equal(audit[0].actor_kind, 'cyndi_admin');
  const dump = JSON.stringify(audit);
  for (const pii of ['Rita Recipient', 'Many Example', '+1 555 0100', '12 Example Street', 'Springfield', 'GIFT-7', 'Please call first']) assert.ok(!dump.includes(pii), pii);
});
test('the list route keeps its limit of 200; limit is only used by the export', async () => {
  const w = await shippingWorld();
  await created(w, [L(CAP, 1)]);
  const ins = w.sqlite.prepare(`INSERT INTO orders (order_no, status, source_type, created_at, items_json, item_count, shipping_name, is_test) VALUES (?, 'processing', 'PERSONAL_LINK', '2027-01-01T00:00:00.000Z', '[]', 0, 'X', 0)`);
  for (let i = 0; i < 250; i++) ins.run(`RDM-${String(70000 + i)}`);
  assert.equal((await jsonOf(await w.adminList('?type=all'))).orders.length, 200);
  assert.equal((await jsonOf(await w.adminList('?type=all&limit=900'))).orders.length, 200, 'a limit in the query string is ignored');
});
test('light rate limit: the 21st export in a minute gets 429 with Retry-After; the counter is per admin', async () => {
  const w = await shippingWorld();
  await created(w, [L(CAP, 1)]);
  for (let i = 0; i < 20; i++) assert.equal((await exportCsv(w, '?status=all')).status, 200);
  const limited = await exportCsv(w, '?status=all');
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) >= 1);
  assert.equal(limited.headers.get('Cache-Control'), 'no-store');
  assert.equal(auditRows(w).length, 20, 'a refused call writes no audit row');
});
test('shpCsvBuild: header only for no orders; no price column can appear', () => {
  const { csv, rows } = shpCsvBuild([]);
  assert.equal(csv, `\uFEFF${HEADER}\r\n`);
  assert.equal(rows, 0);
  assert.equal(SHP_CSV_HEADER.length, 23);
});
