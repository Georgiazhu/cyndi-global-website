// Item 11: the Receive into stock panel (admin-receipts-panel.js) used in the Order step of project.html.
// The real script runs in node:vm against the tiny DOM of tests/helpers/tabs-dom-stub.mjs with a scripted fetch. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-receipts-panel.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { allNodes, boot, buttonsWithText, click, fire, flush, src } from './helpers/tabs-dom-stub.mjs';
const NO = 'ORD-26-014-01';
const J = (json, status = 200) => ({ status, json });
const EVIL = '<img src=x onerror=alert(1)>';
const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();
const line = (over = {}) => ({ productId: 'p1', colorId: 'blk', size: 'S', name: 'Hoodie', colour: 'Black', sizeLabel: 'S', ordered: 10, arrived: 0, remaining: 10, tracked: true, onHand: 5, clientOk: true, ...over });
const formOf = (over = {}) => ({
  order: { orderNo: NO, status: 'shipped', clientId: 7, projectNo: 'PRJ-26-014' }, canReceive: true, blocked: '', blockedCode: '', receiptState: 'not_received', receiptLabel: 'Not received',
  ordered: 15, arrived: 0, remaining: 15, lines: [line(), line({ productId: 'p3', colorId: '', size: '', name: 'Tote', colour: '', sizeLabel: '', ordered: 5, remaining: 5, tracked: false, onHand: null })], receipts: [], ...over,
});
async function open({ data = formOf(), post, autoOpen = false } = {}) {
  const state = { data };
  const asked = [];
  const routes = (url, method, body) => {
    if (url.startsWith('/api/admin/receipts?orderNo=') && method === 'GET') return J(state.data);
    if (url === '/api/admin/receipts' && method === 'POST') return post ? post(body, state) : J({ receipt: { receiptNo: 'RCV-26-014-01-1' }, order: { receiptState: 'partly' } }, 201);
    return undefined;
  };
  const b = boot({ page: 'admin', files: [], routes, globals: { AdminAuth: { requireLogin() { b.relogin = (b.relogin || 0) + 1; } }, confirm: (t) => { asked.push(t); return b.confirmAnswer !== false; } } });
  vm.runInContext(src('admin/admin-receipts-panel.js'), b.sandbox, { filename: 'admin-receipts-panel.js' });
  b.R = b.sandbox.CyndiAdminReceipts;
  b.state = state; b.asked = asked; b.changes = [];
  b.host = b.doc.createElement('div'); b.doc.body.appendChild(b.host);
  b.ctl = b.R.mount(b.host, { orderNo: NO, orderStatus: 'shipped', autoOpen, onChange: (s) => b.changes.push(s) });
  await flush();
  b.writes = () => b.calls.filter((c) => c.method !== 'GET');
  b.btn = (re) => buttonsWithText(b.host, re)[0];
  b.row = (key) => b.host.querySelector(`tr[data-line="${key}"]`);
  b.inputs = (key) => b.row(key).querySelectorAll('input');
  b.type = (key, which, v) => { const i = b.inputs(key)[which]; i.value = String(v); fire(i, 'input'); };
  b.msg = () => text(b.host.querySelector('.as-rcv-msg'));
  return b;
}
test('tag(): Not received, Partly received and Received, nothing for an order without a receipt state', async () => {
  const b = await open();
  const t = (state) => b.R.tag({ state });
  assert.deepEqual(['not_received', 'partly', 'received'].map((s) => text(t(s))), ['Not received', 'Partly received', 'Received']);
  assert.equal(b.R.tag({ state: 'none' }), null);
  assert.equal(b.R.tag(null), null);
  assert.equal(b.R.tag(undefined), null);
  assert.match(t('partly').className, /as-rcv-partly/);
});
test('chip(): Short by N, Over by N, OK against what is still expected', async () => {
  const b = await open();
  const l = { remaining: 10 };
  const c = (g, d) => JSON.parse(JSON.stringify(b.R.chip(l, g, d)));
  assert.deepEqual(c(8, 1), { code: 'short', text: 'Short by 1' });
  assert.deepEqual(c(10, 0), { code: 'ok', text: 'OK' });
  assert.deepEqual(c('9', '2'), { code: 'over', text: 'Over by 1' });
  assert.deepEqual(c('', 'x'), { code: 'short', text: 'Short by 10' });
});
test('before the order is shipped the button is disabled with the reason; nothing can be sent', async () => {
  const b = await open({ data: formOf({ canReceive: false, blocked: 'Available once the order is shipped', blockedCode: 'ORDER_NOT_RECEIVABLE', receiptState: 'none' }) });
  assert.equal(b.btn(/^Receive into stock$/).disabled, true);
  assert.equal(b.btn(/^Receive into stock$/).getAttribute('title'), 'Available once the order is shipped');
  assert.match(text(b.host), /Available once the order is shipped/);
  click(b.btn(/^Receive into stock$/));
  assert.equal(b.host.querySelector('.as-rcv-form'), null);
  assert.equal(b.writes().length, 0);
});
test('the summary line, the inline form with Good = remaining and Damaged = 0, the check chip, the untracked note', async () => {
  const b = await open();
  assert.match(text(b.host), /Not received.*Ordered 15 · received 0 · remaining 15/);
  click(b.btn(/^Receive into stock$/));
  const form = b.host.querySelector('.as-rcv-form');
  assert.ok(form, 'inline, not a modal');
  assert.deepEqual(['p1|blk|S', 'p3||'].map((k) => b.inputs(k).slice(0, 2).map((i) => i.value)), [['10', '0'], ['5', '0']]);
  assert.match(text(b.row('p1|blk|S')), /Hoodie · Black · S.*10.*0.*OK/);
  assert.match(text(b.row('p3||')), /Tote \(not tracked yet\)/);
  b.type('p1|blk|S', 0, 7);
  assert.match(text(b.row('p1|blk|S')), /Short by 3/);
  b.type('p1|blk|S', 1, 3);
  assert.match(text(b.row('p1|blk|S')), /OK/);
  assert.equal(b.host.querySelector('.as-rcv-close').hasClass('hidden'), true, 'nothing remains: no close-short choice');
  b.type('p1|blk|S', 0, 2);
  assert.equal(b.host.querySelector('.as-rcv-close').hasClass('hidden'), false, 'something remains: the choice appears');
  assert.equal(b.host.querySelector('#rcvDate').value, new Date().toISOString().slice(0, 10));
});
test('an over line needs Accept extra: Confirm stays disabled until it is ticked, and the line is sent with overOk', async () => {
  const b = await open();
  click(b.btn(/^Receive into stock$/));
  b.type('p1|blk|S', 0, 11);
  assert.match(text(b.row('p1|blk|S')), /Over by 1/);
  assert.equal(b.btn(/^Confirm receipt$/).disabled, true);
  assert.equal(b.row('p1|blk|S').querySelector('.as-rcv-over').hasClass('hidden'), false);
  const box = b.inputs('p1|blk|S')[2];
  box.checked = true; fire(box, 'change');
  assert.equal(b.btn(/^Confirm receipt$/).disabled, false);
  click(b.btn(/^Confirm receipt$/)); await flush();
  const body = b.writes()[0].body;
  assert.deepEqual(body.lines.find((l) => l.productId === 'p1'), { productId: 'p1', colorId: 'blk', size: 'S', good: 11, damaged: 0, overOk: true });
});
test('Confirm asks first with the totals and the untracked note; declining writes nothing; accepting posts one receipt with the request key, date, note, closeShort and only lines above zero', async () => {
  const b = await open();
  click(b.btn(/^Receive into stock$/));
  b.type('p1|blk|S', 0, 8); b.type('p1|blk|S', 1, 2); b.type('p3||', 0, 0);
  b.host.querySelector('#rcvNote').value = 'counted at the dock';
  const close = b.host.querySelector('#rcvClose'); close.checked = true;
  b.confirmAnswer = false;
  click(b.btn(/^Confirm receipt$/));
  assert.equal(b.writes().length, 0);
  assert.match(b.asked[0], /^Add 8 to stock, 2 damaged\. This cannot be undone here; mistakes are fixed with a stock adjustment\./);
  b.confirmAnswer = true;
  click(b.btn(/^Confirm receipt$/)); await flush();
  assert.equal(b.writes().length, 1);
  const w = b.writes()[0];
  assert.equal(w.url, '/api/admin/receipts');
  assert.deepEqual([w.body.orderNo, w.body.note, w.body.closeShort, w.body.receivedOn], [NO, 'counted at the dock', true, new Date().toISOString().slice(0, 10)]);
  assert.match(w.body.requestKey, /^[A-Za-z0-9_-]{16,64}$/);
  assert.deepEqual(w.body.lines, [{ productId: 'p1', colorId: 'blk', size: 'S', good: 8, damaged: 2, overOk: false }], 'the zero line is not sent');
  assert.match(b.msg(), /Received into stock: RCV-26-014-01-1/);
  assert.equal(b.host.querySelector('.as-rcv-form'), null, 'the form closes');
  assert.equal(b.changes.length, 1, 'the order list is told');
  // the untracked variant is announced
  const b2 = await open();
  click(b2.btn(/^Receive into stock$/)); click(b2.btn(/^Confirm receipt$/));
  assert.match(b2.asked[0], /This variant has no stock record yet\. One will be created\. It will not be shown in the Catalog\./);
});
test('a failed request keeps the form and reuses the same request key on the retry (a double click or a lost answer never receives twice)', async () => {
  let n = 0;
  const b = await open({ post: () => (++n === 1 ? { network: true } : J({ receipt: { receiptNo: 'RCV-1' }, order: {}, replayed: true }, 200)) });
  click(b.btn(/^Receive into stock$/));
  click(b.btn(/^Confirm receipt$/)); await flush();
  assert.match(b.msg(), /no new receipt/i, 'the record was checked first');
  assert.doesNotMatch(b.msg(), /Nothing was changed/);
  assert.ok(b.host.querySelector('.as-rcv-form'), 'the typed numbers are still there');
  click(b.btn(/^Confirm receipt$/)); await flush();
  const keys = b.writes().map((c) => c.body.requestKey);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.match(b.msg(), /already saved/);
});
test('a 409 shows the server message and reloads the numbers; a 401 asks the admin to sign in again', async () => {
  const b = await open({ post: (body, st) => { st.data = formOf({ arrived: 6, remaining: 9, receiptState: 'partly', lines: [line({ arrived: 6, remaining: 4 })] }); return J({ error: 'The order changed meanwhile. Reload and check the numbers again.', code: 'STALE_VERSION' }, 409); } });
  click(b.btn(/^Receive into stock$/));
  click(b.btn(/^Confirm receipt$/)); await flush();
  assert.match(b.msg(), /changed meanwhile/);
  assert.match(text(b.host), /Partly received.*Ordered 15 · received 6 · remaining 9/);
  assert.equal(b.host.querySelector('.as-rcv-form'), null);
  assert.equal(b.calls.filter((c) => c.method === 'GET').length, 2, 'the form data was read again');
  const c = await open({ post: () => J({ error: 'Unauthorized' }, 401) });
  click(c.btn(/^Receive into stock$/)); click(c.btn(/^Confirm receipt$/)); await flush();
  assert.equal(c.relogin, 1);
});
test('autoOpen (the deep link panel=receive) opens the form once the data is in; the past receipts list shows who, good, damaged and the note', async () => {
  const past = [{ receiptNo: 'RCV-26-014-01-1', receivedOn: '2026-12-01', receivedBy: 'admin:ops', closesShort: true, hasDiscrepancy: true, note: 'two crushed', good: 8, damaged: 2, lines: [] }];
  const b = await open({ autoOpen: true, data: formOf({ receipts: past, receiptState: 'partly' }) });
  assert.ok(b.host.querySelector('.as-rcv-form'));
  assert.deepEqual(b.host.querySelectorAll('.as-rcv-past tbody td').map((td) => text(td)), ['RCV-26-014-01-1', '2026-12-01', 'ops', '8', '2', 'Closed short. two crushed']);
  const c = await open({ autoOpen: true, data: formOf({ canReceive: false, blocked: 'x' }) });
  assert.equal(c.host.querySelector('.as-rcv-form'), null, 'a blocked order is never opened');
});
test('server text stays inert: a product name with markup is text, and the script has no innerHTML or inline handlers', async () => {
  const b = await open({ data: formOf({ lines: [line({ name: EVIL })], receipts: [{ receiptNo: 'RCV-1', receivedOn: '2026-12-01', receivedBy: 'admin:x', note: EVIL, good: 1, damaged: 0, lines: [] }] }) });
  click(b.btn(/^Receive into stock$/));
  assert.ok(text(b.host).includes(EVIL));
  assert.equal(allNodes(b.host).filter((n) => n.tag === 'img').length, 0);
  const code = readFileSync(new URL('../product-showcase/public/admin/admin-receipts-panel.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(code));
  assert.ok(!/\.on(click|change|input)\s*=[^=]|setAttribute\(\s*'on/i.test(code));
});

const PAST = { receiptNo: 'RCV-26-014-01-1', receivedOn: '2026-05-01', receivedBy: 'admin:ops-a', closesShort: false, hasDiscrepancy: false, note: '', good: 11, damaged: 0, lines: [] };
const partly = (extra = {}) => formOf({ arrived: 11, remaining: 4, receiptState: 'partly', receipts: [PAST],
  lines: [line({ arrived: 10, remaining: 0 }), line({ productId: 'p3', colorId: '', size: '', name: 'Tote', colour: '', sizeLabel: '', ordered: 5, arrived: 1, remaining: 4, tracked: true, onHand: 1 })], ...extra });
test('I04: with earlier receipts, Close order as short with every quantity 0 enables Confirm, asks for a reason and posts no lines; without an earlier receipt it stays disabled', async () => {
  const b = await open({ data: partly() });
  click(b.btn(/^Receive into stock$/));
  b.type('p3||', 0, 0);
  assert.equal(b.btn(/^Confirm receipt$/).disabled, true, 'nothing to save yet');
  const close = b.host.querySelector('#rcvClose'); close.checked = true; fire(close, 'change');
  assert.equal(b.btn(/^Confirm receipt$/).disabled, false);
  click(b.btn(/^Confirm receipt$/)); await flush();
  assert.equal(b.writes().length, 0, 'a reason is needed first');
  assert.match(b.msg(), /reason/i);
  b.host.querySelector('#rcvNote').value = 'Supplier will not ship the last 4';
  click(b.btn(/^Confirm receipt$/)); await flush();
  assert.equal(b.writes().length, 1);
  const w = b.writes()[0].body;
  assert.deepEqual([w.lines, w.closeShort, w.note], [[], true, 'Supplier will not ship the last 4']);
  assert.match(b.asked[0], /short/i);
  const first = await open();
  click(first.btn(/^Receive into stock$/));
  first.type('p1|blk|S', 0, 0); first.type('p3||', 0, 0);
  const c2 = first.host.querySelector('#rcvClose'); c2.checked = true; fire(c2, 'change');
  assert.equal(first.btn(/^Confirm receipt$/).disabled, true, 'the first receipt needs goods');
});
test('I05: a lost answer says the result is unknown, re-reads the receipts and shows the saved receipt; a retry without a saved receipt reuses the key', async () => {
  const b = await open({ post: (body, st) => { st.data = partly(); return { network: true }; } });
  click(b.btn(/^Receive into stock$/));
  const key = () => b.writes().map((c) => c.body.requestKey);
  click(b.btn(/^Confirm receipt$/)); await flush();
  assert.doesNotMatch(b.msg(), /Nothing was changed/);
  assert.match(b.msg(), /RCV-26-014-01-1/);
  assert.match(b.msg(), /saved/i);
  assert.equal(b.calls.filter((c) => c.method === 'GET').length, 2, 'the receipts of the order were read again');
  assert.equal(b.host.querySelector('.as-rcv-form'), null, 'no second receipt can be sent from the old form');
  assert.equal(b.writes().length, 1, 'nothing was sent again on its own');
  assert.equal(b.changes.length, 1, 'the order list is told');
  assert.equal(key().length, 1);
  // an unreadable answer (200 without a body) is the same case
  const u = await open({ post: (body, st) => { st.data = partly(); return { status: 200, json: null }; } });
  click(u.btn(/^Receive into stock$/)); click(u.btn(/^Confirm receipt$/)); await flush();
  assert.match(u.msg(), /RCV-26-014-01-1/);
  // the write did not land: the form stays and the retry carries the same key
  let n = 0;
  const r = await open({ post: () => (++n === 1 ? { network: true } : J({ receipt: { receiptNo: 'RCV-1' }, order: {}, replayed: true }, 200)) });
  click(r.btn(/^Receive into stock$/)); click(r.btn(/^Confirm receipt$/)); await flush();
  assert.match(r.msg(), /no new receipt/i);
  assert.ok(r.host.querySelector('.as-rcv-form'));
  click(r.btn(/^Confirm receipt$/)); await flush();
  const keys = r.writes().map((c) => c.body.requestKey);
  assert.equal(keys[0], keys[1]);
});
