// The Portal "Personal links" screen (personal-links-tab.js): campaign list, people table, check-then-add, send / remind / resend / revoke / replace,
// close with the release option, approve and reject, no cancel, roles, hostile text. The real script runs in node:vm against the tiny DOM of
// tests/helpers/tabs-dom-stub.mjs with a scripted fetch. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/portal-personal-links-tab.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { allNodes, boot, buttonsWithText, click, fire, flush, src } from './helpers/tabs-dom-stub.mjs';
const J = (json, status = 200) => ({ status, json });
const EVIL = '<img src=x onerror=alert(1)>';
const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();
const API = '/api/portal/portals/';
const CAMP = {
  id: 'PT-1', name: 'Spring gifts', type: 'PERSONAL_LINK', status: 'ACTIVE', customTitle: 'A gift', customDescription: '', requiresApproval: true, maxTotalOrders: null,
  endsAt: '2099-01-31T23:59:59.999Z', endsOn: '2099-01-31', ended: false, inviteNote: 'Thanks', maxUnitsPerPerson: 3, countries: ['US'], inviteCount: 5, redeemedCount: 3, pendingCount: 1, sentCount: 4, failedCount: 2, shippedCount: 2, created: '2026-12-01',
  items: [{ productId: 'p1', maxQty: 2, sortOrder: 0 }],
};
const OTHER_TYPE = { ...CAMP, id: 'PT-OPEN', name: 'Public one', type: 'OPEN_PORTAL' };
const person = (id, over = {}) => ({ id, name: `Person ${id}`, email: `${id.toLowerCase()}@example.test`, word: 'Waiting for recipient', linkState: 'sent', emailStatus: 'SENT', emailSentAt: '2026-12-01T09:00:00Z',
  sendCount: 1, remindCount: 0, redeemed: false, orderId: '', order: null, isTest: false, ...over });
const PEOPLE = [
  person('IN-1', { name: EVIL, email: 'evil@example.test', word: 'Action needed', linkState: 'redeemed', redeemed: true, redeemedAt: '2026-12-02T10:00:00Z', orderId: 'RDM-00021',
    order: { orderNo: 'RDM-00021', status: 'pending', approvalStatus: 'PENDING', units: 2, carrier: '', trackingNo: '', trackingUrl: '' } }),
  person('IN-2', { word: 'Shipped', linkState: 'redeemed', redeemed: true, redeemedAt: '2026-12-02T11:00:00Z', orderId: 'RDM-00022',
    order: { orderNo: 'RDM-00022', status: 'shipped', approvalStatus: 'APPROVED', units: 1, carrier: 'TestCarrier', trackingNo: 'TRK1', trackingUrl: 'https://track.example.test/TRK1' } }),
  person('IN-3', { word: 'Shipped', linkState: 'redeemed', redeemed: true, orderId: 'RDM-00023', order: { orderNo: 'RDM-00023', status: 'shipped', approvalStatus: 'APPROVED', units: 1, carrier: 'X', trackingNo: 'Y', trackingUrl: 'javascript:alert(1)' } }),
  person('IN-4'),
  person('IN-5', { word: 'Not sent', linkState: 'not_sent', emailStatus: 'PENDING', emailSentAt: null, sendCount: 0 }),
];
const SUMMARY = { people: 5, notSent: 1, waiting: 1, actionNeeded: 1, pendingCyndi: 0, shipped: 2, delivered: 0, closed: 0, ordered: 3, notOrdered: 2, canRemind: 1 };
const PENDING = [{ orderNo: 'RDM-00021', portalId: 'PT-1', name: EVIL, created: '2026-12-02', expiresAt: '2026-12-16T10:00:00Z', shipping: { address1: `1 ${EVIL}`, city: 'Springfield', countryCode: 'US' },
  items: [{ name: 'Hoodie', color: 'Black', size: 'M', qty: 2 }] }];
const LIST_BODY = (over = {}) => ({ portals: [CAMP, OTHER_TYPE], products: [{ id: 'p1', sku: 'HD-01', name: `Hoodie ${EVIL}`, image: '', category: '', colors: [{ name: 'Black', hex: '#111111' }, { name: 'Sand', hex: '#d2b48c' }], sizes: ['S', 'M'] }, { id: 'p2', sku: 'CP-02', name: 'Cap', image: '', category: '', colors: [], sizes: [] }],
  countries: [{ code: 'US', name: 'United States' }, { code: 'GB', name: 'United Kingdom' }], pending: PENDING, canApprove: true, mailConfigured: true, invites: null, invitesTotal: 0, summary: null, portal: null, ...over });
const DETAIL_BODY = (over = {}) => LIST_BODY({ portal: CAMP, invites: PEOPLE, invitesTotal: 5, summary: SUMMARY,
  stockCheck: [{ productId: 'p1', name: 'Hoodie', variants: 3, withStockRow: 3, inStock: 2, units: 480 }], ...over });
async function open({ routes = {}, active = true, confirmAnswer = true, listBody, detailBody, clipboard, inventory, popup } = {}) {
  const calls = [], confirms = [];
  const state = { list: () => J(listBody || LIST_BODY()), detail: () => J(detailBody || DETAIL_BODY()), ...routes };
  const route = (url, method, body) => {
    if (url.startsWith('/api/client/inventory')) return inventory ? J({ stock: inventory }) : J({ error: 'No access', code: 'NO_CAPABILITY' }, 403);
    if (!url.startsWith('/api/portal/portals')) return undefined;
    calls.push({ url, method, body });
    if (method === 'GET') return url.includes('portalId=') ? state.detail(url) : state.list(url);
    return (state[body && body.action] || (() => J({ ok: true })))(body);
  };
  const nav = { clipboard: { writeText: async (v) => { (clipboard || []).push(v); } } };
  const b = boot({ page: 'portal', files: [], routes: route, globals: { confirm: (m) => { confirms.push(m); return confirmAnswer; }, navigator: nav, open: popup === undefined ? undefined : () => popup, location: { search: '', hash: '', pathname: '/portal/dashboard/', origin: 'https://app.example.com', replace() {} } } });
  const section = b.doc.createElement('section'); section.setAttribute('id', 'view-portals'); section.className = 'view' + (active ? ' active' : '');
  const root = b.doc.createElement('div'); root.setAttribute('id', 'plRoot'); section.appendChild(root);
  const head = b.doc.createElement('div'); head.setAttribute('id', 'plHead'); section.appendChild(head);
  const newBtn = b.doc.createElement('button'); newBtn.setAttribute('id', 'plNewBtn'); head.appendChild(newBtn);
  const pops = [], pushes = [];
  b.sandbox.addEventListener = (t, f) => { if (t === 'popstate') pops.push(f); };
  b.sandbox.history = { pushState: () => { pushes.push(1); } };
  b.doc.body.appendChild(section);
  vm.runInContext(src('portal/dashboard/thumb-common.js'), b.sandbox, { filename: 'thumb-common.js' });
  vm.runInContext(src('portal/dashboard/campaign-form.js'), b.sandbox, { filename: 'campaign-form.js' });
  vm.runInContext(src('portal/dashboard/ordered-items.js'), b.sandbox, { filename: 'ordered-items.js' });
  vm.runInContext(src('portal/dashboard/campaign-preview.js'), b.sandbox, { filename: 'campaign-preview.js' });
  vm.runInContext(src('portal/dashboard/status-colours.js'), b.sandbox, { filename: 'status-colours.js' });
  vm.runInContext(src('portal/dashboard/personal-links-tab.js'), b.sandbox, { filename: 'personal-links-tab.js' });
  Object.assign(b, { state, root, section, newBtn, head, pops, pushes, api: calls, confirms });
  await flush();
  return b;
}
async function openCampaign(opts) {
  const b = await open(opts);
  click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
  return b;
}
const find = (root, sel) => root.querySelector(sel);
const setValue = (el, v) => { el.value = v; fire(el, 'input'); fire(el, 'change'); };
const posts = (b, action) => b.api.filter((c) => c.method === 'POST' && (!action || c.body.action === action));
const rowOf = (b, id) => b.root.querySelector(`tr[data-person="${id}"]`);
test('the list reads once when the tab is active; only personal-links campaigns are listed, every server value is text', async () => {
  const b = await open({ listBody: LIST_BODY({ portals: [{ ...CAMP, name: EVIL }, OTHER_TYPE] }) });
  assert.equal(b.api.filter((c) => c.method === 'GET').length, 1);
  const rows = b.root.querySelectorAll('.pl-card');
  assert.equal(rows.length, 1, 'the public link is not listed here');
  assert.ok(text(rows[0]).includes(EVIL));
  assert.match(text(rows[0]), /Live/);
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'img').length, 0);
  assert.ok(!allNodes(b.root).some((n) => n.hasClass && n.hasClass('pl-blue') && n.hasClass('pl-open')), 'the Open button is the standard button, not blue');
  assert.equal(buttonsWithText(b.root, /New personal/).length, 0, 'the page header owns the New button');
  assert.equal(buttonsWithText(b.root, /Refresh/).length, 0);
});
test('campaign cards: settings line, progress line, chips, newest first, closed last and greyed, Open only', async () => {
  const mk = (id, over) => ({ ...CAMP, id, name: `C ${id}`, ...over });
  const portals = [
    mk('PT-OLD', { status: 'CLOSED', created: '2026-12-09', pendingCount: 0, failedCount: 0 }),
    mk('PT-A', { status: 'PAUSED', created: '2026-11-01', endsOn: '', endsAt: null, maxUnitsPerPerson: null, requiresApproval: false, pendingCount: 0, failedCount: 0, inviteCount: 0, sentCount: 0, redeemedCount: 0, shippedCount: 0 }),
    mk('PT-B', { status: 'DRAFT', created: '2026-12-05', pendingCount: 0, failedCount: 0 }),
    mk('PT-D', { created: '2026-12-03', name: EVIL }),
    OTHER_TYPE,
  ];
  const b = await open({ listBody: LIST_BODY({ portals }) });
  const cards = b.root.querySelectorAll('.pl-card');
  assert.deepEqual(cards.map((c) => c.getAttribute('data-campaign')), ['PT-B', 'PT-D', 'PT-A', 'PT-OLD']);
  const by = (id) => cards.find((c) => c.getAttribute('data-campaign') === id);
  const live = text(by('PT-D'));
  assert.match(live, /Live/);
  assert.match(live, /Ends 2099-01-31 \u00b7 3 per person \u00b7 Approval on/);
  assert.match(live, /Recipients 5 \u00b7 Sent 4 \u00b7 Ordered 3 \u00b7 Shipped 2/);
  assert.match(live, /1 waiting/);
  assert.match(live, /2 not delivered/);
  assert.ok(live.includes(EVIL));
  assert.match(text(by('PT-A')), /Paused.*No end date \u00b7 Approval off/);
  assert.ok(!/waiting|not delivered/.test(text(by('PT-A'))), 'no chips without counts');
  assert.match(text(by('PT-B')), /Draft/);
  assert.ok(!/Test/.test(text(b.root)), 'there is no Test status any more');
  assert.match(text(by('PT-OLD')), /Closed/);
  assert.ok(by('PT-OLD').className.includes('pl-closed'));
  assert.ok(!by('PT-D').className.includes('pl-closed'));
  for (const c of cards) assert.deepEqual(buttonsWithText(c, /./).map((x) => x.textContent), ['Open']);
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'img').length, 0);
  click(buttonsWithText(by('PT-B'), /^Open$/)[0]); await flush();
  assert.ok(b.api.some((c) => c.url.includes('portalId=PT-B')));
});
test('not read until the Requisitions tab opens', async () => {
  const b = await open({ active: false });
  assert.equal(b.api.length, 0);
  b.section.className = 'view active';
  assert.equal(b.root.getAttribute('data-ready'), '1');
});
test('a role without redemption.manage gets a message and no controls', async () => {
  const b = await open({ routes: { list: () => J({ error: 'x', code: 'NO_CAPABILITY' }, 403) } });
  assert.match(text(b.root), /Your role cannot manage personal links/);
  assert.equal(buttonsWithText(b.root, /New personal links campaign|Open/).length, 0);
});
test('a campaign page: counters, stock check, recipients with the status words, tracking only for http links', async () => {
  const b = await openCampaign();
  const detail = b.api.find((c) => c.url.includes('portalId=PT-1'));
  assert.match(detail.url, /offset=0&limit=50/);
  assert.deepEqual(b.root.querySelectorAll('[data-counter]').map((c) => text(c)), ['5Recipients', '1Not sent', '1Waiting for recipient', '1Action needed', '0Pending Cyndi', '2Shipped', '0Delivered', '0Closed']);
  assert.match(text(b.root), /Deadline: until the end of 2099-01-31 \(UTC\).*Most 3 items per person.*You approve each order/);
  assert.match(text(find(b.root, '.pl-stock')), /Hoodie2 of 3 \(the others cannot be ordered until they are back in stock\)480/);
  for (const [id, re] of [['IN-1', /Action needed/], ['IN-2', /Shipped/], ['IN-4', /Sent 1 Dec.*—/], ['IN-5', /Not sent.*—/]]) assert.match(text(rowOf(b, id)), re, id);
  assert.ok(text(rowOf(b, 'IN-1')).includes(EVIL));
  assert.match(text(rowOf(b, 'IN-2')), /RDM-00022 · 1 item TestCarrier TRK1/);
  const links = allNodes(b.root.querySelector('.pl-people')).filter((n) => n.tag === 'a').map((a) => a.getAttribute('href'));
  assert.deepEqual(links, ['https://track.example.test/TRK1'], 'a javascript: tracking link is plain text');
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'img').length, 0);
  assert.equal(find(b.root, '.pl-export').getAttribute('href'), '/api/portal/portals/?portalId=PT-1&export=csv');
});
test('there is no cancel and no reopen button anywhere on the page', async () => {
  const b = await openCampaign();
  const labels = allNodes(b.root).filter((n) => n.tag === 'button').map((n) => text(n));
  assert.ok(labels.length > 5);
  assert.deepEqual(labels.filter((l) => /cancel|reopen|choose again|let them/i.test(l)), []);
  click(buttonsWithText(b.root, /Replace e-mail/)[0]); await flush();
  assert.deepEqual(allNodes(b.root).filter((n) => n.tag === 'button' && /cancel|reopen/i.test(text(n))), []);
  const pageSource = readFileSync(new URL('../product-showcase/public/portal/dashboard/personal-links-tab.js', import.meta.url), 'utf8');
  assert.ok(!/action:\s*'(cancel|reopen)/i.test(pageSource), 'the script never posts a cancel or reopen action');
});
test('approve and reject: shown only with redemption.approve, both post the order number', async () => {
  const b = await openCampaign();
  assert.match(text(find(b.root, '[data-order="RDM-00021"]')), /expires 2026-12-16/);
  click(buttonsWithText(find(b.root, '[data-order="RDM-00021"]'), /^Approve$/)[0]); await flush();
  assert.deepEqual(posts(b, 'approveOrder')[0].body, { action: 'approveOrder', orderNo: 'RDM-00021' });
  click(buttonsWithText(rowOf(b, 'IN-1'), /^Reject$/)[0]); await flush();
  assert.deepEqual(posts(b, 'rejectOrder')[0].body, { action: 'rejectOrder', orderNo: 'RDM-00021' });
  const noRight = await openCampaign({ listBody: LIST_BODY({ canApprove: false, pending: [] }), detailBody: DETAIL_BODY({ canApprove: false, pending: [] }) });
  assert.equal(buttonsWithText(noRight.root, /Approve|Reject/).length, 0);
  assert.equal(noRight.root.querySelectorAll('[data-order]').length, 0);
});
test('add recipients: the list is checked first with line numbers, nothing is stored until the box is ticked', async () => {
  const b = await openCampaign({ routes: { importInvites: (body) => (body.dryRun
    ? J({ ok: true, dryRun: true, total: 3, ready: 1, duplicates: 1, invalid: 1, problems: [{ line: 3, reason: 'The e-mail is not valid' }, { line: 4, reason: 'This e-mail is already in the campaign' }], added: 0 })
    : J({ ok: true, added: 1, skipped: 2 })) } });
  assert.equal(find(b.root, '#pl-paste'), null, 'the add panel is closed until + Add recipients is clicked');
  click(buttonsWithText(b.root, /^\+ Add recipients$/)[0]); await flush();
  const area = find(b.root, '#pl-paste');
  setValue(area, 'Name, E-mail\n\nAnn Person, ann@example.test\nBad Person, nope\nDup Person, dup@example.test');
  click(buttonsWithText(b.root, /Check the list/)[0]); await flush();
  const dry = posts(b, 'importInvites')[0].body;
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.invites, [{ line: 3, name: 'Ann Person', email: 'ann@example.test' }, { line: 4, name: 'Bad Person', email: 'nope' }, { line: 5, name: 'Dup Person', email: 'dup@example.test' }], 'the header and the blank line are skipped, line numbers stay');
  assert.match(text(find(b.root, '.pl-check-result')), /1 ready, 1 duplicate, 1 invalid/);
  assert.deepEqual(find(b.root, '.pl-problems').querySelectorAll('li').map((li) => text(li)), ['Line 3: The e-mail is not valid', 'Line 4: This e-mail is already in the campaign']);
  const add = buttonsWithText(b.root, /^Add 1 recipients$/)[0];
  assert.ok(add.disabled, 'the box must be ticked first');
  const box = find(b.root, '#pl-confirm');
  box.checked = true; fire(box, 'change');
  assert.equal(add.disabled, false);
  assert.match(text(b.root), /These recipients expect to hear from us about this offer/);
  click(add); await flush();
  const real = posts(b, 'importInvites')[1].body;
  assert.equal(real.dryRun, undefined);
  assert.equal(real.confirmed, true);
  assert.equal(real.invites.length, 3);
  assert.match(text(find(b.root, '[data-state="message"]')), /1 added, 2 skipped/);
});
test('a CSV file is read in the browser; more than 1000 recipients or a file over 1 MB never reaches the server', async () => {
  const b = await openCampaign();
  click(buttonsWithText(b.root, /^\+ Add recipients$/)[0]); await flush();
  const file = find(b.root, '#pl-file');
  file.files = [{ size: 80, text: async () => 'name,email\n"Doe, Jane",jane@example.test\nJohn,john@example.test\n' }];
  fire(file, 'change'); await flush();
  assert.match(find(b.root, '#pl-paste').value, /Doe, Jane/);
  click(buttonsWithText(b.root, /Check the list/)[0]); await flush();
  assert.deepEqual(posts(b, 'importInvites')[0].body.invites, [{ line: 2, name: 'Doe, Jane', email: 'jane@example.test' }, { line: 3, name: 'John', email: 'john@example.test' }]);
  const big = await openCampaign();
  click(buttonsWithText(big.root, /^\+ Add recipients$/)[0]); await flush();
  setValue(find(big.root, '#pl-paste'), Array.from({ length: 1001 }, (_, i) => `P${i}, p${i}@example.test`).join('\n'));
  click(buttonsWithText(big.root, /Check the list/)[0]); await flush();
  assert.equal(posts(big, 'importInvites').length, 0);
  assert.match(text(find(big.root, '[data-state="message"]')), /at most 1,000 recipients/);
  const huge = await openCampaign();
  click(buttonsWithText(huge.root, /^\+ Add recipients$/)[0]); await flush();
  const f2 = find(huge.root, '#pl-file');
  f2.files = [{ size: 2 * 1024 * 1024, text: async () => 'x' }];
  fire(f2, 'change'); await flush();
  assert.match(text(find(huge.root, '[data-state="message"]')), /larger than 1 MB/);
  const empty = await openCampaign();
  click(buttonsWithText(empty.root, /^\+ Add recipients$/)[0]); await flush();
  click(buttonsWithText(empty.root, /Check the list/)[0]); await flush();
  assert.match(text(find(empty.root, '[data-state="message"]')), /Paste at least one person/);
});
test('send invitations repeats while the server has more; the daily limit and a missing mail service are explained', async () => {
  let round = 0;
  const b = await openCampaign({ routes: { sendInvites: () => J({ ok: true, sent: 10, failed: 0, remaining: ++round < 3 ? 5 : 0 }) } });
  assert.equal(buttonsWithText(b.root, /Send invitations \(1\)/).length, 1, 'the count is the recipients not sent yet');
  click(buttonsWithText(b.root, /Send invitations/)[0]); await flush();
  assert.equal(posts(b, 'sendInvites').length, 3);
  assert.match(text(find(b.root, '[data-state="message"]')), /30 sent/);
  const limit = await openCampaign({ routes: { sendInvites: () => J({ ok: true, sent: 4, failed: 0, remaining: 9, reason: 'daily_limit' }) } });
  click(buttonsWithText(limit.root, /Send invitations/)[0]); await flush();
  assert.equal(posts(limit, 'sendInvites').length, 1);
  assert.match(text(find(limit.root, '[data-state="message"]')), /4 sent.*mail limit/);
  const off = await openCampaign({ routes: { sendInvites: () => J({ ok: true, sent: 0, failed: 0, remaining: 5, reason: 'not_configured' }) } });
  click(buttonsWithText(off.root, /Send invitations/)[0]); await flush();
  assert.match(text(find(off.root, '[data-state="message"]')), /mail service is not configured/);
});
test('toolbar: disabled with a short reason when nothing is due, the mail service is off or the campaign is not live; no separate Send block', async () => {
  const b = await openCampaign();
  assert.ok(!/Send to all not sent|Remind those who have not redeemed|Reminders go to people/.test(text(b.root)), 'the old Send block is gone');
  assert.deepEqual(buttonsWithText(find(b.root, '.pl-toolbar'), /./).map((x) => x.textContent), ['+ Add recipients', 'Send invitations (1)', 'Send reminders (1)']);
  assert.equal(find(b.root, '.pl-export').textContent, 'Export CSV');
  assert.equal(find(b.root, '.pl-send').disabled, false);
  assert.equal(find(b.root, '[data-state="send-reason"]'), null);
  const draft = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'DRAFT' } }) });
  assert.ok(find(draft.root, '.pl-send').disabled && find(draft.root, '.pl-remind').disabled);
  assert.match(text(find(draft.root, '[data-state="send-reason"]')), /Activate the campaign first/);
  const nomail = await openCampaign({ detailBody: DETAIL_BODY({ mailConfigured: false }) });
  assert.ok(find(nomail.root, '.pl-send').disabled);
  assert.match(text(find(nomail.root, '[data-state="send-reason"]')), /mail service is not configured/);
  const zero = await openCampaign({ detailBody: DETAIL_BODY({ summary: { ...SUMMARY, notSent: 0, canRemind: 0 } }) });
  assert.match(text(zero.root), /Send invitations \(0\)/);
  assert.ok(find(zero.root, '.pl-send').disabled && find(zero.root, '.pl-remind').disabled);
  assert.match(text(find(zero.root, '[data-state="send-reason"]')), /Everyone has been invited\. Nobody is due a reminder yet\./);
  const closed = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'CLOSED' } }) });
  assert.ok(find(closed.root, '.pl-add-toggle').disabled);
});
test('header line and the i tip: counts next to the title, a tooltip with the reminder rule (ARIA)', async () => {
  const b = await openCampaign();
  assert.equal(text(find(b.root, '[data-state="headline"]')), '5 recipients · 1 not sent · 2 have not ordered yet');
  const mark = find(b.root, '.pl-tipmark');
  const tipText = 'Reminders go to recipients invited 3 or more days ago who have not ordered yet. At most 2 per recipient.';
  assert.equal(mark.getAttribute('aria-label'), tipText);
  assert.equal(find(b.root, '.pl-tipbox').getAttribute('role'), 'tooltip');
  assert.equal(text(find(b.root, '.pl-tipbox')), tipText);
  assert.equal(mark.getAttribute('aria-describedby'), find(b.root, '.pl-tipbox').getAttribute('id'));
});
test('remind: posts remindInvites; the count comes from the existing rule', async () => {
  const b = await openCampaign({ routes: { remindInvites: () => J({ ok: true, sent: 1, failed: 0, remaining: 0 }) } });
  const remind = buttonsWithText(b.root, /Send reminders \(1\)/)[0];
  assert.equal(remind.disabled, false);
  click(remind); await flush();
  assert.deepEqual(posts(b, 'remindInvites')[0].body, { action: 'remindInvites', portalId: 'PT-1' });
  assert.match(text(find(b.root, '[data-state="message"]')), /1 sent/);
  const none = await openCampaign({ detailBody: DETAIL_BODY({ summary: { ...SUMMARY, canRemind: 0 } }) });
  assert.ok(buttonsWithText(none.root, /Send reminders \(0\)/)[0].disabled);
});
test('filter chips and search: each chip asks the server with filter=, shows its count, and keeps the search; amber Needs you', async () => {
  const b = await openCampaign();
  const chips = find(b.root, '.pl-chips');
  assert.deepEqual(chips.querySelectorAll('button').map((c) => text(c)), ['All 5', 'Not sent 1', 'Not ordered yet 2', 'Needs you 1', 'Ordered 3']);
  assert.equal(chips.getAttribute('role'), 'group');
  assert.ok(chips.querySelectorAll('button').every((c) => c.getAttribute('aria-pressed') === (text(c).startsWith('All') ? 'true' : 'false')));
  assert.ok(find(b.root, '[data-filter="needs"]').className.includes('pl-fchip-amber'));
  click(find(b.root, '[data-filter="needs"]')); await flush();
  assert.match(b.api.at(-1).url, /portalId=PT-1&offset=0&limit=50&filter=needs/);
  assert.equal(find(b.root, '[data-filter="needs"]').getAttribute('aria-pressed'), 'true');
  click(find(b.root, '[data-filter="notordered"]')); await flush();
  assert.match(b.api.at(-1).url, /filter=notordered/);
  setValue(find(b.root, '.pl-search'), 'eve');
  await new Promise((r) => setTimeout(r, 350)); await flush();
  assert.match(b.api.at(-1).url, /q=eve.*filter=notordered/);
  click(find(b.root, '[data-filter="all"]')); await flush();
  assert.ok(!/filter=/.test(b.api.at(-1).url));
});
test('table columns, the Invitation texts, Send or Resend, and four inline row actions (no More menu)', async () => {
  const people = [
    person('IN-1', { emailSentAt: '2026-12-02T09:00:00Z', remindCount: 1 }),
    person('IN-2', { word: 'Not sent', linkState: 'not_sent', emailStatus: 'PENDING', emailSentAt: null }),
    person('IN-3', { word: 'Not sent', linkState: 'failed', emailStatus: 'FAILED', emailSentAt: null }),
    { ...PEOPLE[1], id: 'IN-4' },
  ];
  const copied = [];
  const b = await openCampaign({ clipboard: copied, detailBody: DETAIL_BODY({ invites: people, invitesTotal: 4 }), routes: { getInviteTokens: () => J({ ok: true, invites: [{ id: 'IN-1', token: 'e'.repeat(64) }] }) } });
  assert.deepEqual(b.root.querySelector('.pl-people').querySelectorAll('th').map((t) => text(t)), ['Name', 'E-mail', 'Invitation', 'Order', '']);
  assert.match(text(rowOf(b, 'IN-1')), /Sent 2 Dec · reminded 1x/);
  assert.ok(allNodes(rowOf(b, 'IN-2')).some((n) => n.className === 'pill st-action' && text(n) === 'Not sent'));
  assert.ok(allNodes(rowOf(b, 'IN-3')).some((n) => n.className === 'pill st-error' && text(n) === 'Send failed'));
  assert.deepEqual(buttonsWithText(rowOf(b, 'IN-1'), /./).map((x) => x.textContent), ['Resend', 'Copy link', 'Replace e-mail', 'Revoke link']);
  assert.deepEqual(buttonsWithText(rowOf(b, 'IN-2'), /./).map((x) => x.textContent), ['Send', 'Copy link', 'Replace e-mail', 'Revoke link']);
  assert.equal(find(b.root, '.pl-menu'), null); assert.equal(buttonsWithText(b.root, /^More$/).length, 0, 'no More menu');
  assert.ok(buttonsWithText(rowOf(b, 'IN-1'), /^Revoke link$/)[0].className.includes('pl-revoke'));
  click(buttonsWithText(rowOf(b, 'IN-2'), /^Send$/)[0]); await flush();
  assert.deepEqual(posts(b, 'resendInvite')[0].body, { action: 'resendInvite', portalId: 'PT-1', inviteId: 'IN-2' });
  click(buttonsWithText(rowOf(b, 'IN-1'), /^Copy link$/)[0]); await flush();
  assert.deepEqual(copied, [`https://app.example.com/redeem/?token=${'e'.repeat(64)}`]);
  assert.deepEqual(buttonsWithText(rowOf(b, 'IN-4'), /Resend|Send|Revoke|Replace|Copy/), [], 'a recipient who ordered has no link actions');
});
test('row actions: resend, revoke (asks first), replace e-mail (inline), copy link; a recipient who ordered has none of them', async () => {
  const copied = [];
  const b = await openCampaign({ clipboard: copied, routes: { getInviteTokens: () => J({ ok: true, invites: [{ id: 'IN-4', token: 'f'.repeat(64) }] }) } });
  click(buttonsWithText(rowOf(b, 'IN-4'), /^Resend$/)[0]); await flush();
  assert.deepEqual(posts(b, 'resendInvite')[0].body, { action: 'resendInvite', portalId: 'PT-1', inviteId: 'IN-4' });
  click(buttonsWithText(rowOf(b, 'IN-4'), /^Revoke link$/)[0]); await flush();
  assert.deepEqual(posts(b, 'revokeInvite')[0].body, { action: 'revokeInvite', portalId: 'PT-1', inviteId: 'IN-4' });
  const declined = await openCampaign({ confirmAnswer: false });
  click(buttonsWithText(rowOf(declined, 'IN-4'), /^Revoke link$/)[0]); await flush();
  assert.equal(posts(declined, 'revokeInvite').length, 0);
  click(buttonsWithText(rowOf(b, 'IN-4'), /Replace e-mail/)[0]); await flush();
  setValue(find(b.root, '#pl-replace-email'), '  new.address@example.test ');
  click(buttonsWithText(b.root, /Replace and send a new link later/)[0]); await flush();
  assert.deepEqual(posts(b, 'replaceInviteEmail')[0].body, { action: 'replaceInviteEmail', portalId: 'PT-1', inviteId: 'IN-4', email: 'new.address@example.test' });
  click(buttonsWithText(rowOf(b, 'IN-4'), /^Copy link$/)[0]); await flush();
  assert.deepEqual(copied, [`https://app.example.com/redeem/?token=${'f'.repeat(64)}`]);
  assert.deepEqual(buttonsWithText(rowOf(b, 'IN-2'), /Resend|Revoke|Replace|Copy/), [], 'a recipient who ordered has no link actions');
  assert.equal(buttonsWithText(rowOf(b, 'IN-5'), /^Send$/).length, 1);
});
test('a failed action shows the server text and nothing else changes', async () => {
  const b = await openCampaign({ routes: { revokeInvite: () => J({ error: 'This person already used the link or the link was already revoked' }, 409) } });
  click(buttonsWithText(rowOf(b, 'IN-4'), /^Revoke link$/)[0]); await flush();
  const m = find(b.root, '[data-state="message"]');
  assert.match(text(m), /already used the link/);
  assert.equal(m.getAttribute('role'), 'alert');
});
test('close: the release option is ticked by default and posted; unticked posts false; a long queue is finished over several calls', async () => {
  let n = 0;
  const b = await openCampaign({ routes: { closeCampaign: () => J({ ok: true, status: 'CLOSED', rejected: 25, remaining: ++n < 3 ? 10 : 0 }) } });
  click(buttonsWithText(b.root, /^Close$/)[0]); await flush();
  const box = find(b.root, '#pl-close-reject');
  assert.equal(box.checked, true, 'default on');
  assert.match(text(find(b.root, '.pl-closebox')), /Also reject requests still waiting for approval and release their stock/);
  click(buttonsWithText(find(b.root, '.pl-closebox'), /^Close$/)[0]); await flush();
  const closes = posts(b, 'closeCampaign');
  assert.equal(closes.length, 3);
  assert.deepEqual(closes[0].body, { action: 'closeCampaign', portalId: 'PT-1', alsoRejectPending: true });
  assert.match(text(find(b.root, '[data-state="message"]')), /closed.*75 waiting request\(s\) were rejected/);
  const keep = await openCampaign({ routes: { closeCampaign: () => J({ ok: true, status: 'CLOSED', rejected: 0, remaining: 0 }) } });
  click(buttonsWithText(keep.root, /^Close$/)[0]); await flush();
  const b2 = find(keep.root, '#pl-close-reject'); b2.checked = false; fire(b2, 'change');
  click(buttonsWithText(find(keep.root, '.pl-closebox'), /^Close$/)[0]); await flush();
  assert.equal(posts(keep, 'closeCampaign')[0].body.alsoRejectPending, false);
  const viewer = await openCampaign({ detailBody: DETAIL_BODY({ canApprove: false }) });
  click(buttonsWithText(viewer.root, /^Close$/)[0]); await flush();
  assert.equal(find(viewer.root, '#pl-close-reject'), null, 'no release option without redemption.approve');
  click(buttonsWithText(find(viewer.root, '.pl-closebox'), /^Close$/)[0]); await flush();
  assert.equal(posts(viewer, 'closeCampaign')[0].body.alsoRejectPending, false);
  const closed = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'CLOSED' } }) });
  assert.equal(buttonsWithText(closed.root, /^Close$|Check the list|Edit/).length, 0, 'a closed campaign is read-only');
  assert.ok(find(closed.root, '.pl-people'));
});
test('state buttons follow the status; an activation refusal lists the missing stock', async () => {
  const draft = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'DRAFT' } }), routes: {
    updatePortal: () => J({ error: 'None of the chosen variants has a stock record yet. Ask Cyndi to add stock for at least one of them first.', code: 'NO_STOCK_ROWS', details: [{ name: EVIL, colorName: 'Black', size: 'S' }] }, 409) } });
  assert.deepEqual(['Open preview', 'Send me a preview', 'Activate', 'Edit', 'Close'].map((t) => buttonsWithText(draft.root, new RegExp(`^${t}`)).length), [1, 1, 1, 1, 1]);
  assert.deepEqual(buttonsWithText(find(draft.root, '.footbar'), /./).map((x) => text(x)), ['Open preview \u2197', 'Send me a preview', 'Activate', 'Edit', 'Close'], 'Activate sits right of Send me a preview');
  assert.equal(buttonsWithText(draft.root, /^Close$/)[0].getAttribute('aria-label'), 'Close this campaign');
  assert.equal(buttonsWithText(draft.root, /Close campaign/).length, 0, 'the button is just Close');
  assert.equal(buttonsWithText(draft.root, /Start test|Clear test data/).length, 0, 'no test buttons any more');
  click(buttonsWithText(draft.root, /^Activate$/)[0]); await flush();
  assert.deepEqual(posts(draft, 'updatePortal')[0].body, { action: 'updatePortal', portalId: 'PT-1', status: 'ACTIVE' });
  const err = find(draft.root, '[role="alert"]');
  assert.match(text(err), /None of the chosen variants.*Missing a stock record: .*Black \/ S/);
  assert.ok(text(err).includes(EVIL));
  assert.equal(allNodes(draft.root).filter((n) => n.tag === 'img').length, 0);
  const live = await openCampaign();
  assert.equal(buttonsWithText(live.root, /^Pause$/).length, 1);
  const paused = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'PAUSED' } }) });
  assert.equal(buttonsWithText(paused.root, /^Resume$/).length, 1);
  assert.equal(buttonsWithText(live.root, /Start test|Clear test data/).length, 0);
});
const hintOf = (b) => find(b.root, '[data-state="preview-hint"]');
test('preview: a draft shows both buttons and the hint with the signed-in address; live and paused show the buttons only; closed nothing', async () => {
  const draft = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'DRAFT' }, memberEmail: 'me@example.test' }) });
  assert.equal(text(find(draft.root, '.cp-hint-title')), 'Check it before you go live');
  assert.equal(text(hintOf(draft)), 'Check it before you go live' + 'Open the preview, or e-mail it to yourself (me@example.test). Nothing is ordered and no recipient is e-mailed. When it looks right, click Activate.');
  assert.deepEqual(buttonsWithText(find(draft.root, '.footbar'), /./).map((x) => text(x)).slice(0, 3), ['Open preview \u2197', 'Send me a preview', 'Activate']);
  for (const status of ['ACTIVE', 'PAUSED']) {
    const b = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status } }) });
    assert.equal(buttonsWithText(b.root, /^Open preview/).length, 1, status);
    assert.equal(buttonsWithText(b.root, /^Send me a preview$/).length, 1, status);
    assert.equal(hintOf(b), null, 'the hint is for a draft only');
  }
  const closed = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'CLOSED' } }) });
  assert.equal(buttonsWithText(closed.root, /preview/i).length, 0);
  assert.equal(hintOf(closed), null);
});
test('preview: Open preview asks the server for a link and opens it in a new tab; the page never builds a token itself', async () => {
  const win = { location: { href: '' }, opener: {}, closed: false, close() { this.closed = true; } };
  const link = `/redeem/?preview=${'a1'.repeat(32)}`;
  const b = await openCampaign({ popup: win, detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'DRAFT' } }), routes: { issuePreview: () => J({ ok: true, previewLink: link, expiresAt: '2099-01-01T00:00:00.000Z' }) } });
  click(buttonsWithText(b.root, /^Open preview/)[0]); await flush();
  assert.deepEqual(posts(b, 'issuePreview').map((c) => c.body), [{ action: 'issuePreview', portalId: 'PT-1' }]);
  assert.equal(win.location.href, `https://app.example.com${link}`);
  assert.equal(win.opener, null, 'the new tab gets no handle back to the Portal');
  const bad = await openCampaign({ popup: win, detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'DRAFT' } }), routes: { issuePreview: () => J({ ok: true, previewLink: 'https://evil.example/x' }) } });
  win.location.href = '';
  click(buttonsWithText(bad.root, /^Open preview/)[0]); await flush();
  assert.equal(win.location.href, '', 'a link that is not the preview page of this site is never opened');
  assert.ok(win.closed);
  const blocked = await openCampaign({ popup: null, detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'DRAFT' } }) });
  click(buttonsWithText(blocked.root, /^Open preview/)[0]); await flush();
  assert.equal(posts(blocked, 'issuePreview').length, 0, 'no token is made when the browser blocked the tab');
  assert.match(text(find(blocked.root, '[data-state="message"]')), /blocked the new tab/);
});
test('preview: Send me a preview posts only the campaign id and shows the answer; a refusal shows the server text', async () => {
  const ok = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'DRAFT' }, memberEmail: 'me@example.test' }), routes: { sendPreview: () => J({ ok: true, sent: true, sentTo: 'me@example.test' }) } });
  click(buttonsWithText(ok.root, /^Send me a preview$/)[0]); await flush();
  assert.deepEqual(posts(ok, 'sendPreview').map((c) => c.body), [{ action: 'sendPreview', portalId: 'PT-1' }], 'no address is sent');
  assert.match(text(find(ok.root, '[data-state="message"]')), /preview e-mail was sent to me@example\.test/);
  const limited = await openCampaign({ routes: { sendPreview: () => J({ error: 'You can send 5 preview e-mails per campaign per hour. Try again in 42 minutes.', code: 'PREVIEW_MAIL_LIMIT' }, 429) } });
  click(buttonsWithText(limited.root, /^Send me a preview$/)[0]); await flush();
  assert.match(text(find(limited.root, '[role="alert"]')), /5 preview e-mails per campaign per hour/);
});
test('paging: Next and Previous ask the server for the next page; search asks with q', async () => {
  const b = await openCampaign({ detailBody: DETAIL_BODY({ invitesTotal: 120 }) });
  assert.match(text(b.root), /Showing 1-50 of 120/);
  assert.ok(buttonsWithText(b.root, /^Previous$/)[0].disabled);
  click(buttonsWithText(b.root, /^Next$/)[0]); await flush();
  assert.match(b.api[b.api.length - 1].url, /portalId=PT-1&offset=50&limit=50$/);
  assert.match(text(b.root), /Showing 51-100 of 120/);
  click(buttonsWithText(b.root, /^Previous$/)[0]); await flush();
  assert.match(b.api[b.api.length - 1].url, /offset=0&limit=50$/);
});
const nextBtn = (b) => buttonsWithText(b.root, /^Next$/)[0];
const stepOf = (b, i) => find(b.root, `.ps-stepper li[data-step="${i}"]`);
const addP = (b, id = 'p1') => click(find(b.root, `[data-product="${id}"]`));
test('create: the three-step form posts the campaign settings with the same payload as before', async () => {
  const b = await open({ routes: { createPortal: () => J({ ok: true, portalId: 'PT-9' }) } });
  click(b.newBtn); await flush();
  assert.match(text(find(b.root, '.req-crumb')), /^\u2039 Personal links \u203a New personal links campaign$/);
  assert.deepEqual(find(b.root, '.ps-stepper').querySelectorAll('li').map((li) => text(li)), ['1BasicsName, text, deadline (current step)', '2Products and rulesWhat people can choose (not yet)', '3ReviewCheck and save (not yet)']);
  assert.equal(nextBtn(b).disabled, false);
  setValue(find(b.root, '#pl-f-name'), 'Autumn gifts');
  setValue(find(b.root, '#pl-f-title'), 'Pick a gift');
  setValue(find(b.root, '#pl-f-endsOn'), '2099-03-31');
  setValue(find(b.root, '#pl-f-note'), 'Thank you!');
  setValue(find(b.root, '#pl-f-signoff'), 'The HRT People Team');
  assert.match(text(b.root), /E-mail sign-off \(optional\)/);
  assert.match(text(b.root), /Shown at the end of every e-mail of this campaign\. Plain text, up to 80 characters, no links\. Leave empty for no sign-off\./);
  assert.equal(find(b.root, '#pl-f-signoff').getAttribute('maxlength'), '80');
  assert.equal(text(find(b.root, '[data-count="note"]')), '10 / 300');
  assert.match(text(b.root), /Approval step/);
  const approval = find(b.root, '#pl-f-approval'); approval.checked = true; fire(approval, 'change');
  click(nextBtn(b)); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="1"]'));
  assert.equal(text(find(b.root, '[data-sum="approval"]')), 'On');
  setValue(find(b.root, '#pl-f-maxUnits'), '2');
  setValue(find(b.root, '#pl-f-cap'), '50');
  addP(b); setValue(find(b.root, '[data-max="p1"]'), '2');
  assert.equal(text(find(b.root, '[data-sum="limit"]')), '2 items');
  click(nextBtn(b)); await flush();
  assert.equal(posts(b, 'createPortal').length, 0, 'nothing is saved before Save');
  const rows = Object.fromEntries(b.root.querySelectorAll('.cf-review-row').map((r) => [text(r.querySelector('dt')), text(r.querySelector('dd'))]));
  assert.deepEqual(Object.keys(rows), ['Campaign name', 'Title on the request page', 'Short text under the title', 'Last day', 'E-mail sign-off', 'Message in the e-mails', 'Approval step', 'Products', 'Most items per person in total', 'Total orders cap', 'Countries']);
  assert.equal(rows['Approval step'], 'On'); assert.equal(rows['Most items per person in total'], '2'); assert.equal(rows['Total orders cap'], '50'); assert.equal(rows['Message in the e-mails'], 'Thank you!');
  assert.deepEqual(buttonsWithText(find(b.root, '.cf-foot'), /./).map((x) => text(x)), ['Cancel', 'Back', 'Save campaign']);
  click(buttonsWithText(b.root, /^Save campaign$/)[0]); await flush();
  const create = posts(b, 'createPortal')[0].body;
  assert.deepEqual(create, { action: 'createPortal', type: 'PERSONAL_LINK', name: 'Autumn gifts', customTitle: 'Pick a gift', customDescription: '', endsAt: '2099-03-31',
    inviteNote: 'Thank you!', signoff: 'The HRT People Team', maxUnitsPerPerson: 2, maxTotalOrders: 50, requiresApproval: true, countries: null, items: [{ productId: 'p1', maxQty: 2 }] });
  assert.match(text(b.root), /Campaign saved\./);
});
test('personal products need no choice to move on (as before); a server error stays on the form with what was typed', async () => {
  const bad = await open({ routes: { createPortal: () => J({ error: 'The message cannot contain links' }, 400) } });
  click(bad.newBtn); await flush();
  setValue(find(bad.root, '#pl-f-name'), 'X');
  click(nextBtn(bad)); await flush();
  assert.equal(nextBtn(bad).disabled, false, 'no product is required to go on');
  click(nextBtn(bad)); await flush();
  click(buttonsWithText(bad.root, /Save campaign/)[0]); await flush();
  assert.match(text(find(bad.root, '[role="alert"]')), /cannot contain links/);
  assert.ok(find(bad.root, '.ps-step.ps-current[data-step="2"]'));
  click(buttonsWithText(bad.root, /^Back$/)[0]); await flush(); click(find(bad.root, '.ps-step.ps-done[data-step="0"]')); await flush();
  assert.equal(find(bad.root, '#pl-f-name').value, 'X', 'the form keeps what was typed');
  const noName = await open();
  click(noName.newBtn); await flush();
  assert.equal(nextBtn(noName).disabled, false);
  assert.equal(noName.root.querySelectorAll('.field-err').length, 0, 'a fresh form shows no red');
  click(nextBtn(noName)); await flush();
  assert.match(text(find(noName.root, '.field-err')), /^Enter a campaign name\.$/);
  assert.ok(noName.doc.activeElement === find(noName.root, '#pl-f-name'));
  assert.equal(stepOf(noName, 1).querySelectorAll('button').length, 0, 'later steps are not clickable');
  assert.equal(posts(noName).length, 0);
});
test('edit: starts from the saved values, says Save changes and sends updatePortal', async () => {
  const edit = await openCampaign();
  click(buttonsWithText(edit.root, /^Edit$/)[0]); await flush();
  assert.match(text(find(edit.root, '.req-crumb')), /^\u2039 Personal links \u203a Edit Spring gifts$/);
  assert.equal(find(edit.root, '#pl-f-name').value, 'Spring gifts');
  assert.equal(find(edit.root, '#pl-f-endsOn').value, '2099-01-31');
  assert.equal(find(edit.root, '#pl-f-approval').checked, true);
  click(nextBtn(edit)); await flush();
  assert.equal(find(edit.root, '#pl-f-maxUnits').value, '3');
  assert.equal(find(edit.root, '[data-max="p1"]').value, '2');
  assert.ok(find(edit.root, '[data-product-card="p1"]').hasClass('on'));
  click(nextBtn(edit)); await flush();
  assert.equal(buttonsWithText(edit.root, /^Save campaign$/).length, 0);
  click(buttonsWithText(edit.root, /^Save changes$/)[0]); await flush();
  const upd = posts(edit, 'updatePortal')[0].body;
  assert.equal(upd.portalId, 'PT-1');
  assert.deepEqual(upd.countries, ['US']);
  assert.deepEqual(upd.items, [{ productId: 'p1', maxQty: 2 }]);
  assert.deepEqual(Object.keys(upd).sort(), ['action', 'portalId', 'name', 'customTitle', 'customDescription', 'endsAt', 'inviteNote', 'signoff', 'maxUnitsPerPerson', 'maxTotalOrders', 'requiresApproval', 'countries', 'items'].sort());
});
test('personal products are sent in showcase order; products cards: add, remove, Max per person, colours, stock detail', async () => {
  const stock = [{ productId: 'p1', colour: 'Black', inStock: 4 }, { productId: 'p1', colour: 'Sand', inStock: 0 }];
  const b = await open({ inventory: stock, routes: { createPortal: () => J({ ok: true, portalId: 'PT-9' }) } });
  click(b.newBtn); await flush();
  setValue(find(b.root, '#pl-f-name'), 'Order test'); click(nextBtn(b)); await flush();
  assert.equal(find(b.root, '[data-product-card="p1"]').querySelectorAll('.cf-swatches .cf-sw').length, 2, 'every colour has a swatch');
  assert.match(text(find(b.root, '[data-product-card="p1"] .cf-stock')), /^4 available in total$/);
  assert.match(text(find(b.root, '[data-product-card="p1"] .cf-stockdetail')), /Black 4.*Sand 0/);
  addP(b, 'p2'); addP(b, 'p1');
  assert.ok(find(b.root, '[data-product-card="p2"]').hasClass('on'));
  addP(b, 'p2');
  assert.ok(!find(b.root, '[data-product-card="p2"]').hasClass('on') && !find(b.root, '[data-max="p2"]'));
  addP(b, 'p2'); setValue(find(b.root, '[data-max="p2"]'), '1');
  click(nextBtn(b)); await flush(); click(buttonsWithText(b.root, /^Save campaign$/)[0]); await flush();
  assert.deepEqual(posts(b, 'createPortal')[0].body.items, [{ productId: 'p1', maxQty: null }, { productId: 'p2', maxQty: 1 }]);
  const none = await open();
  click(none.newBtn); await flush(); setValue(find(none.root, '#pl-f-name'), 'X'); click(nextBtn(none)); await flush();
  assert.ok(!/available in total/.test(text(none.root)), 'no stock numbers without the inventory right');
});
test('summary rows of personal links, live; Cancel asks only after a change', async () => {
  const b = await open({ confirmAnswer: false });
  click(b.newBtn); await flush();
  assert.equal(find(b.root, '.cf-sum'), null, 'Basics shows the e-mail preview card, not the Summary');
  click(buttonsWithText(b.root, /^Cancel$/)[0]); await flush();
  assert.equal(b.confirms.length, 0); assert.ok(newShown(b), 'no change: Cancel does not ask');
  click(b.newBtn); await flush();
  setValue(find(b.root, '#pl-f-name'), 'Changed');
  click(nextBtn(b)); await flush();
  assert.deepEqual(b.root.querySelectorAll('.cf-sum-row dt').map((x) => text(x)), ['Type', 'Name', 'Products', 'Per person', 'Approval', 'Deadline', 'Countries']);
  assert.equal(text(find(b.root, '[data-sum="type"]')), 'Personal links');
  assert.equal(text(find(b.root, '[data-sum="name"]')), 'Changed');
  assert.equal(text(find(b.root, '.cf-sumnote')), 'Saved as Draft. You can test it or make it live from the campaign page.');
  click(buttonsWithText(b.root, /^Cancel$/)[0]); await flush();
  assert.equal(b.confirms.length, 1); assert.ok(find(b.root, '.cf-form'), 'declined: stays');
  const yes = await open({ confirmAnswer: true });
  click(yes.newBtn); await flush(); setValue(find(yes.root, '#pl-f-name'), 'Changed');
  click(find(yes.root, '.req-crumb-link')); await flush();
  assert.equal(yes.confirms.length, 1); assert.ok(newShown(yes));
  const ed = await openCampaign({ confirmAnswer: true });
  click(buttonsWithText(ed.root, /^Edit$/)[0]); await flush();
  click(buttonsWithText(ed.root, /^Cancel$/)[0]); await flush();
  assert.equal(ed.confirms.length, 0); assert.ok(find(ed.root, '.pl-recipients') || buttonsWithText(ed.root, /^Edit$/).length === 1, 'back on the campaign page');
});
test('the form: type=button everywhere, counters and limits block Next, no jump when moving between steps', async () => {
  const b = await open();
  const calls = []; b.sandbox.pageYOffset = 600; b.sandbox.scrollTo = (x, y) => { calls.push([x, y]); };
  click(b.newBtn); await flush();
  const bad = () => allNodes(b.root).filter((n) => n.tag === 'button' && n.getAttribute('type') !== 'button').length;
  setValue(find(b.root, '#pl-f-name'), 'Autumn gifts');
  setValue(find(b.root, '#pl-f-note'), 'n'.repeat(301));
  assert.ok(find(b.root, '[data-count="note"]').hasClass('over')); assert.equal(text(find(b.root, '[data-count="note"]')), '301 / 300'); assert.equal(nextBtn(b).disabled, false);
  click(nextBtn(b)); await flush();
  assert.match(text(find(b.root, '[data-count="note"]').parentNode.parentNode), /At most 300 characters \(you entered 301\)\./);
  setValue(find(b.root, '#pl-f-note'), 'ok');
  assert.equal(bad(), 0); click(nextBtn(b)); await flush(); assert.equal(bad(), 0); click(nextBtn(b)); await flush(); assert.equal(bad(), 0);
  assert.ok(!calls.some(([x, y]) => x === 0 && y === 0), JSON.stringify(calls));
  const code = readFileSync(new URL('../product-showcase/public/portal/dashboard/campaign-form.js', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /\.innerHTML\s*=|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(/);
});
test('the card button opens the new campaign form', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  assert.ok(find(b.root, '#pl-f-name'));
});
test('static: no innerHTML, no inline handlers, text only; page wiring, old invite list gone, styles and preview sample', () => {
  const dir = new URL('../product-showcase/public/portal/dashboard/', import.meta.url);
  const code = readFileSync(new URL('personal-links-tab.js', dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(code));
  assert.ok(!/\.on(click|change|input)\s*=[^=]|setAttribute\(\s*'on/i.test(code));
  assert.ok(!/price|money|\$\{/i.test(code), 'no price on the screen');
  const page = readFileSync(new URL('index.html', dir), 'utf8');
  assert.match(page, /<div id="plRoot"><\/div>/);
  assert.match(page, /<script src="\/portal\/dashboard\/personal-links-tab\.js\?v=\w+"><\/script>/);
  assert.ok(page.indexOf('<script src="/portal/dashboard/tabs-common.js') < page.indexOf('<script src="/portal/dashboard/personal-links-tab.js'));
  assert.match(page, /id="plNewBtn"/);
  assert.ok(!page.includes('ptInviteBlock') && !page.includes("startPortal('PERSONAL_LINK')"), 'the old recipient list and its button are gone');
  const css = readFileSync(new URL('tabs.css', dir), 'utf8');
  for (const sel of ['#plRoot .pl-table', '#plRoot .pl-counters', '#plRoot .pl-closebox']) assert.ok(css.includes(sel), sel);
  const preview = readFileSync(new URL('preview-data.js', dir), 'utf8');
  assert.match(preview, /path === '\/api\/portal\/portals\/'/);
});

const OI = { approvalRequired: true, totals: { waiting: 2, approved: 3, shipped: 4, total: 9 }, products: [
  { productId: 'p1', name: EVIL, sku: 'HD-01', image: '', totals: { waiting: 2, approved: 3, shipped: 4, total: 9 }, rows: [
    { colorName: 'Black', colorHex: '#000000', size: 'S', waiting: 2, approved: 0, shipped: 4, total: 6 },
    { colorName: EVIL, colorHex: '', size: 'M', waiting: 0, approved: 3, shipped: 0, total: 3 }] }] };
test('personal campaign page: Ordered items table with the three columns, totals, text only, CSV link; empty state'
, async () => {
  const b = await openCampaign({ detailBody: DETAIL_BODY({ orderedItems: OI }) });
  const card = find(b.root, '[data-ordered-items]');
  assert.ok(card, 'the card is on the campaign page');
  assert.deepEqual(card.querySelectorAll('th').map((t) => text(t)), ['Product / colour', 'Size', 'Waiting for approval', 'Approved / with Cyndi', 'Shipped', 'Total']);
  assert.deepEqual(card.querySelectorAll('[data-oi-row]').map((r) => r.querySelectorAll('td').map((c) => text(c))), [['Black', 'S', '2', '0', '4 \u25b8', '6'], [EVIL, 'M', '0', '3', '0', '3']]);
  assert.deepEqual(find(card, '[data-oi-total]').querySelectorAll('td').map((c) => text(c)), ['All products', '2', '3', '4', '9']);
  assert.equal(allNodes(card).filter((n) => n.tag === 'img').length, 0, 'a picture is only ever an image element, never markup');
  assert.equal(allNodes(card).filter((n) => 'onerror' in n.attrs).length, 0);
  assert.match(find(card, '.oi-export').getAttribute('href'), /\?portalId=PT-\d&export=items$/);
  assert.doesNotMatch(text(card), /stock|price|\$/i);
  const noApproval = await openCampaign({ detailBody: DETAIL_BODY({ orderedItems: { ...OI, approvalRequired: false } }) });
  assert.deepEqual(find(noApproval.root, '[data-ordered-items]').querySelectorAll('th').map((t) => text(t)).slice(2), ['Approved / with Cyndi', 'Shipped', 'Total'], 'no waiting column without approval');
  const empty = await openCampaign({ detailBody: DETAIL_BODY({ orderedItems: { approvalRequired: true, products: [], totals: { waiting: 0, approved: 0, shipped: 0, total: 0 } } }) });
  assert.equal(text(find(empty.root, '[data-ordered-items] [data-empty]')), 'No orders yet');
});
test('the campaign page shows the e-mail sign-off in the settings summary only when one is set', async () => {
  const withSo = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, signoff: 'The HRT People Team' } }) });
  assert.match(text(withSo.root), /E-mail sign-off: The HRT People Team/);
  const without = await openCampaign();
  assert.ok(!/sign-off/.test(text(without.root)));
});

const newShown = (b) => !b.head.classList.contains('hidden') && b.head.querySelectorAll('button').length === 1;
const crumbOf = (b) => b.root.querySelectorAll('.req-crumb');
test('the New button is shown only on the list: not on a campaign page nor in the open form; the breadcrumb goes back to the list', async () => {
  const b = await open();
  assert.ok(newShown(b)); assert.equal(crumbOf(b).length, 0);
  click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
  assert.ok(!newShown(b), 'hidden on the campaign page');
  const c = crumbOf(b); assert.equal(c.length, 1);
  assert.match(text(c[0]), /^Personal links \u203a Spring gifts\s*\u21bb Updated \d\d:\d\d$/);
  assert.equal(b.pushes.length, 1);
  click(c[0].querySelector('.req-crumb-link')); await flush();
  assert.ok(newShown(b)); assert.equal(crumbOf(b).length, 0);
  click(b.newBtn); await flush();
  assert.ok(!newShown(b), 'hidden while the form is open');
});
test('browser Back from a campaign page returns to the list', async () => {
  const b = await open();
  click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
  assert.ok(!newShown(b));
  b.pops.forEach((f) => f()); await flush();
  assert.ok(newShown(b)); assert.equal(b.root.querySelectorAll('.pl-card').length, 1);
});
const scrollSpy = (b, y = 600) => { const calls = []; b.sandbox.pageYOffset = y; b.sandbox.scrollTo = (x, yy) => { calls.push([x, yy]); }; return calls; };
const noJump = (calls) => assert.ok(!calls.some(([x, y]) => x === 0 && y === 0), 'no scrollTo(0,0): ' + JSON.stringify(calls));
const everyButtonTyped = (root) => { const bad = allNodes(root).filter((n) => n.tag === 'button' && n.getAttribute('type') !== 'button'); assert.equal(bad.length, 0, 'buttons without type=button'); };
const noHashLinks = (root) => assert.equal(allNodes(root).filter((n) => n.tag === 'a' && /^#?$/.test(n.getAttribute('href') || '#')).length, 0, 'no <a href="#">');
test('actions in the campaign page do not scroll to the top; focus stays on the control; buttons are type=button and there is no <a href="#">', async () => {
  const b = await openCampaign({ routes: { getInviteTokens: () => J({ ok: true, invites: [{ id: 'IN-4', token: 'f'.repeat(64) }] }) } });
  const calls = scrollSpy(b);
  everyButtonTyped(b.root); noHashLinks(b.root);
  const chip = find(b.root, '[data-filter="needs"]'); chip.focus(); click(chip); await flush();
  assert.equal(b.doc.activeElement && b.doc.activeElement.getAttribute('data-filter'), 'needs', 'focus stays on the filter chip');
  setValue(find(b.root, '.pl-search'), 'eve'); await new Promise((r) => setTimeout(r, 350)); await flush();
  const copy = buttonsWithText(rowOf(b, 'IN-4'), /^Copy link$/)[0]; copy.focus(); click(copy); await flush();
  assert.equal(b.doc.activeElement && b.doc.activeElement.textContent, 'Copy link');
  noJump(calls); assert.equal(calls.length, 0, 'the scroll position is never touched when it did not change');
  everyButtonTyped(b.root); noHashLinks(b.root);
});
test('the row shows Replace e-mail and Revoke link inline; Revoke keeps its confirm step', async () => {
  const b = await openCampaign({ confirmAnswer: false });
  const row = rowOf(b, 'IN-4');
  assert.equal(buttonsWithText(row, /^Replace e-mail$/).length, 1);
  click(buttonsWithText(row, /^Revoke link$/)[0]); await flush();
  assert.equal(posts(b, 'revokeInvite').length, 0, 'declined confirm sends nothing');
});
const SHIPPED = [
  { productId: 'p1', name: 'Hoodie', sku: 'HD-01', colorName: 'Black', size: 'S', orderNo: 'RDM-1', recipient: 'Ann Example', city: 'Springfield', country: 'US', quantity: 2, carrier: 'TestCarrier', trackingNo: 'TRK1', trackingUrl: 'https://track.example.test/TRK1', status: 'Shipped', shippedAt: '2026-01-02' },
  { productId: 'p1', name: 'Hoodie', sku: 'HD-01', colorName: 'Black', size: 'S', orderNo: 'RDM-2', recipient: EVIL, city: 'Leeds', country: 'GB', quantity: 2, carrier: 'X', trackingNo: 'TRK2', trackingUrl: 'javascript:alert(1)', status: 'Delivered', shippedAt: '' },
  { productId: 'p1', name: 'Hoodie', sku: 'HD-01', colorName: 'Red', size: 'S', orderNo: 'RDM-3', recipient: 'Other Row', city: 'Rome', country: 'IT', quantity: 1, carrier: '', trackingNo: '', trackingUrl: '', status: 'Shipped', shippedAt: '' },
];
const shippedRoutes = (body) => ({ detail: (url) => (url.includes('shipped=1') ? J({ lines: SHIPPED }) : J(body)) });
test('Ordered items: a Shipped number above zero is a blue button that opens that row\'s shipped orders without touching the scroll position; a zero stays plain text', async () => {
  const b = await openCampaign({ routes: shippedRoutes(DETAIL_BODY({ orderedItems: OI })), detailBody: DETAIL_BODY({ orderedItems: OI }) });
  const calls = scrollSpy(b);
  const card = find(b.root, '[data-ordered-items]');
  const rows = card.querySelectorAll('[data-oi-row]');
  assert.equal(rows[1].querySelectorAll('button').length, 0, 'a zero is plain text');
  const btn = find(rows[0], 'button.oi-ship');
  assert.equal(btn.getAttribute('type'), 'button'); assert.equal(btn.getAttribute('aria-expanded'), 'false'); assert.equal(text(btn), '4 \u25b8');
  const reads = b.api.length;
  btn.focus(); click(btn); await flush();
  assert.equal(b.api.length, reads + 1, 'one read for the whole campaign');
  assert.match(b.api.at(-1).url, /shipped=1/);
  assert.equal(btn.getAttribute('aria-expanded'), 'true'); assert.equal(text(btn), '4 \u25be');
  const sub = find(card, '[data-oi-sub]');
  const subRows = sub.querySelectorAll('tbody tr');
  assert.deepEqual(subRows.map((r) => r.getAttribute('data-oi-order')), ['RDM-1', 'RDM-2'], 'only this product, colour and size');
  assert.match(text(subRows[0]), /RDM-1\s*Ann Example · Springfield, US\s*2\s*TestCarrier\s*TRK1\s*Shipped/);
  assert.match(text(subRows[1]), /Delivered/);
  assert.ok(text(subRows[1]).includes(EVIL), 'hostile text stays text');
  const links = sub.querySelectorAll('a');
  assert.equal(links.length, 1, 'only an http(s) tracking URL is a link');
  assert.equal(links[0].getAttribute('href'), 'https://track.example.test/TRK1');
  assert.equal(links[0].getAttribute('target'), '_blank'); assert.match(links[0].getAttribute('rel'), /noopener/);
  assert.doesNotMatch(text(sub), /street|@|\+1 555/i);
  assert.ok(b.doc.activeElement === btn, 'focus stays on the button');
  click(btn); await flush();
  assert.ok(find(card, '[data-oi-sub]') === null, 'collapsed again'); assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal(b.api.length, reads + 1, 'the second open uses what was already read');
  noJump(calls); assert.equal(calls.length, 0);
  assert.match(find(card, '.oi-export-shipped').getAttribute('href'), /\?portalId=PT-\d&export=shipped$/);
});
test('campaign page order: header and counters, Recipients, Stock check, Ordered items', async () => {
  const b = await openCampaign({ detailBody: DETAIL_BODY({ orderedItems: OI }) });
  const kids = b.root.children;
  const at = (pred) => kids.findIndex(pred);
  const iHead = at((k) => k.querySelector && k.querySelector('h2 .badge'));
  const iRec = at((k) => k.className.includes('pl-recipients'));
  const iStock = at((k) => k.querySelector && k.querySelector('.pl-stock'));
  const iOi = at((k) => k.getAttribute && k.getAttribute('data-ordered-items'));
  assert.ok(iHead >= 0 && iRec > iHead && iStock > iRec && iOi > iStock, JSON.stringify([iHead, iRec, iStock, iOi]));
});
test('text limits: every text field carries the server limit as maxlength; a 400 TOO_LONG shows its message next to the field and keeps what was typed', async () => {
  const b = await open({ routes: { createPortal: () => J({ error: 'Campaign title: at most 200 characters (you entered 201).', code: 'TOO_LONG', field: 'customTitle' }, 400) } });
  click(b.newBtn); await flush();
  const limits = { name: '120', title: '200', desc: '1000', note: '300', signoff: '80' };
  for (const [k, max] of Object.entries(limits)) assert.equal(find(b.root, `#pl-f-${k}`).getAttribute('maxlength'), max, k);
  setValue(find(b.root, '#pl-f-name'), 'Autumn gifts');
  setValue(find(b.root, '#pl-f-title'), 'T');
  click(nextBtn(b)); await flush(); click(nextBtn(b)); await flush();
  click(buttonsWithText(b.root, /Save campaign/)[0]); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="0"]'), 'back on the step that holds the field');
  const msg = find(b.root, '.field-err');
  assert.ok(msg, 'the message sits in the field block');
  assert.match(text(msg), /^Campaign title: at most 200 characters \(you entered 201\)\.$/);
  assert.equal(find(b.root, '#pl-f-title').getAttribute('aria-invalid'), 'true');
  assert.equal(find(b.root, '#pl-f-name').getAttribute('aria-invalid'), null);
  assert.equal(find(b.root, '#pl-f-name').value, 'Autumn gifts');
  // a value over the limit that got past maxlength (script, autofill) is stopped before any request
  const n = posts(b, 'createPortal').length;
  setValue(find(b.root, '#pl-f-desc'), 'd'.repeat(1001));
  assert.ok(find(b.root, '[data-count="desc"]').hasClass('over'));
  click(nextBtn(b)); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="0"]'), 'Next does not advance');
  assert.equal(posts(b, 'createPortal').length, n, 'no request');
  assert.match(text(find(b.root, '#pl-f-desc').parentNode.querySelector('.field-err')), /^At most 1000 characters \(you entered 1001\)\.$/);
});
test('status pill renders as one text node and the e-mail cell carries the full address as a tooltip', async () => {
  const b = await openCampaign();
  const pill = rowOf(b, 'IN-1').querySelector('.pill');
  assert.equal(pill.children.length, 1);
  assert.equal(pill.children[0].isText, true);
  assert.equal(pill.textContent, 'Action needed');
  assert.ok(!/[\r\n]/.test(pill.textContent));
  assert.equal(rowOf(b, 'IN-4').querySelector('.pl-email').getAttribute('title'), 'in-4@example.test');
});
test('status pills use the shipping styles: Shipped is blue, no Completed word', async () => {
  const b = await openCampaign();
  assert.ok(rowOf(b, 'IN-2').querySelector('.pill').hasClass('st-cyndi'));
  assert.ok(!/Completed/.test(text(b.root)));
});
test('campaign page: no back or Refresh button; the breadcrumb goes back; the reload control shows the time, reloads, and does not scroll', async () => {
  const b = await openCampaign();
  assert.equal(buttonsWithText(b.root, /Back to campaigns|Refresh/).length, 0);
  const reload = find(b.root, '[data-reload]');
  assert.match(reload.textContent, /^\u21bb Updated \d\d:\d\d$/);
  assert.equal(reload.getAttribute('aria-label'), 'Reload');
  assert.equal(reload.getAttribute('type'), 'button');
  const before = b.api.filter((c) => c.url.includes('portalId=PT-1')).length;
  click(reload); await flush();
  assert.equal(b.api.filter((c) => c.url.includes('portalId=PT-1')).length, before + 1);
  assert.match(find(b.root, '[data-reload]').textContent, /^\u21bb Updated \d\d:\d\d$/);
  click(find(b.root, '.req-crumb-link')); await flush();
  assert.ok(buttonsWithText(b.root, /^Open$/).length > 0, 'the breadcrumb returns to the list');
});

test('inline errors: personal rules (most items per person, order cap, per-product max) are checked under their fields; Next marks all and focuses the first', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  assert.equal(b.root.querySelectorAll('.field-err').length, 0, 'fresh form: no red');
  setValue(find(b.root, '#pl-f-name'), 'Autumn gifts');
  click(nextBtn(b)); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="1"]'));
  assert.equal(b.root.querySelectorAll('.field-err').length, 0, 'fresh step: no red');
  addP(b);
  setValue(find(b.root, '#pl-f-maxUnits'), '1001');
  assert.match(text(find(b.root, '#pl-f-maxUnits').parentNode.querySelector('.field-err')), /^Enter a whole number from 1 to 1,000, or leave empty for no cap\.$/);
  setValue(find(b.root, '#pl-f-maxUnits'), '2');
  assert.equal(b.root.querySelectorAll('.field-err').length, 0, 'fixing clears');
  find(b.root, '#pl-f-cap').value = '0'; find(b.root, '[data-max="p1"]').value = '-1';
  fire(find(b.root, '[data-max="p1"]'), 'input'); fire(find(b.root, '#pl-f-cap'), 'input');
  assert.equal(b.root.querySelectorAll('.field-err').length, 0, 'unmarked fields stay quiet while typing');
  find(b.root, '#pl-f-maxUnits').value = '5000'; fire(find(b.root, '#pl-f-maxUnits'), 'input');
  assert.equal(b.root.querySelectorAll('.field-err').length, 1, 'a marked field re-checks on every input');
  click(nextBtn(b)); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="1"]'), 'does not advance');
  assert.equal(b.root.querySelectorAll('.field-err').length, 3, 'all bad fields are marked together');
  assert.ok(b.doc.activeElement === find(b.root, '[data-max="p1"]'), 'focus on the first bad field');
  assert.equal(posts(b, 'createPortal').length, 0);
});
// ---------------- e-mail preview in the form ----------------
const MAIL_OK = (over = {}) => J({ ok: true, subject: 'Your personal gift link \u2014 Pick a gift', html: '<div>Hi Alex</div><script>x</script>', text: 'Hi Alex', toName: 'Alex Sample', ...over });
test('e-mail preview: Basics shows the empty card and the button; a click posts the typed values and shows To, Subject and a sandboxed iframe; a second click re-renders; no auto refresh', async () => {
  let n = 0;
  const b = await open({ routes: { previewInviteEmail: () => MAIL_OK({ subject: `S${++n}` }) } });
  click(b.newBtn); await flush();
  const side = find(b.root, '.cf-summary');
  assert.equal(text(side.querySelector('.cf-sumtitle')), 'E-mail preview');
  assert.equal(text(side.querySelector('.cf-mailempty')), 'Click "Preview e-mail" to see what recipients will get.');
  const button = buttonsWithText(b.root, /Preview e-mail/)[0];
  assert.equal(text(button), '\u2709 Preview e-mail');
  assert.match(text(find(b.root, '.cf-mailctl')), /Shows on the right\. Nothing is sent\./);
  setValue(find(b.root, '#pl-f-name'), 'Autumn gifts'); setValue(find(b.root, '#pl-f-title'), 'Pick a gift');
  setValue(find(b.root, '#pl-f-note'), 'Thank you!'); setValue(find(b.root, '#pl-f-signoff'), 'The Team'); setValue(find(b.root, '#pl-f-endsOn'), '2099-03-31');
  assert.equal(posts(b, 'previewInviteEmail').length, 0, 'typing sends nothing');
  click(button); await flush();
  assert.deepEqual(posts(b, 'previewInviteEmail')[0].body, { action: 'previewInviteEmail', name: 'Autumn gifts', customTitle: 'Pick a gift', inviteNote: 'Thank you!', signoff: 'The Team', endsAt: '2099-03-31' });
  assert.equal(text(find(b.root, '[data-mail="to"]')), 'To: Alex Sample');
  assert.equal(text(find(b.root, '[data-mail="subject"]')), 'Subject: S1');
  const frame = find(b.root, '.cf-mailframe');
  assert.equal(frame.tag, 'iframe');
  assert.equal(frame.getAttribute('sandbox'), '', 'no allow-scripts, no allow-same-origin');
  assert.equal(frame.getAttribute('srcdoc'), '<div>Hi Alex</div><script>x</script>');
  assert.equal(text(buttonsWithText(b.root, /Preview e-mail/)[0]), '\u2709 Preview e-mail', 'the label never changes');
  setValue(find(b.root, '#pl-f-note'), 'Changed text');
  assert.equal(posts(b, 'previewInviteEmail').length, 1, 'no auto refresh');
  assert.ok(!/changed|update/i.test(text(find(b.root, '.cf-mailctl'))), 'no changed hint');
  click(buttonsWithText(b.root, /Preview e-mail/)[0]); await flush();
  assert.equal(posts(b, 'previewInviteEmail').length, 2);
  assert.equal(posts(b, 'previewInviteEmail')[1].body.inviteNote, 'Changed text');
  assert.equal(text(find(b.root, '[data-mail="subject"]')), 'Subject: S2');
  assert.equal(posts(b, 'createPortal').length, 0, 'nothing is saved');
  click(nextBtn(b)); await flush();
  assert.ok(find(b.root, '.cf-sum') && !find(b.root, '.cf-mailframe'), 'step 2: Summary');
  click(nextBtn(b)); await flush();
  assert.ok(find(b.root, '.cf-sum') && !find(b.root, '.cf-mailframe') && !buttonsWithText(b.root, /Preview e-mail/).length, 'step 3: Review left, Summary right, no e-mail preview');
});
test('e-mail preview: busy state, inline red error, over-long values never reach the server, edit sends the portal id', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const b = await open({ routes: { previewInviteEmail: () => J({ error: 'Too many previews. Try again later.' }, 429) } });
  click(b.newBtn); await flush();
  setValue(find(b.root, '#pl-f-name'), 'X');
  click(buttonsWithText(b.root, /Preview e-mail/)[0]); await flush();
  assert.match(text(find(b.root, '.cf-mailerr')), /Too many previews/);
  assert.equal(find(b.root, '.cf-mailerr').getAttribute('role'), 'alert');
  assert.ok(find(b.root, '.cf-mailempty'), 'still the empty card');
  setValue(find(b.root, '#pl-f-note'), 'n'.repeat(301));
  const before = posts(b, 'previewInviteEmail').length;
  click(buttonsWithText(b.root, /Preview e-mail/)[0]); await flush();
  assert.equal(posts(b, 'previewInviteEmail').length, before, 'over the limit: no request');
  assert.match(text(find(b.root, '[data-count="note"]').parentNode.parentNode), /At most 300 characters \(you entered 301\)\./);
  const ed = await open({ routes: { previewInviteEmail: async () => { await gate; return MAIL_OK({ toName: 'Rita' }); } } });
  click(buttonsWithText(ed.root, /^Open$/)[0]); await flush();
  click(buttonsWithText(ed.root, /^Edit$/)[0]); await flush();
  click(buttonsWithText(ed.root, /Preview e-mail/)[0]); await flush();
  const btn = buttonsWithText(ed.root, /Preview e-mail/)[0];
  assert.equal(btn.disabled, true, 'busy while loading');
  assert.equal(btn.getAttribute('aria-busy'), 'true');
  release(); await flush(); await flush();
  assert.equal(posts(ed, 'previewInviteEmail')[0].body.portalId, 'PT-1');
  assert.equal(text(find(ed.root, '[data-mail="to"]')), 'To: Rita');
  assert.equal(buttonsWithText(ed.root, /Preview e-mail/)[0].disabled, false);
});
