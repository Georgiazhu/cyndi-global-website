// The Portal "Public link" screen (public-link-tab.js): campaign list with limits, three-step form (campaign-form.js), link box with copy and update link, state buttons, counters,
// filters, single and bulk decisions with a preset reason and a result summary, CSV export link, roles, hostile text. The real script runs in node:vm
// against the tiny DOM of tests/helpers/tabs-dom-stub.mjs with a scripted fetch. Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/portal-public-link-tab.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { allNodes, boot, buttonsWithText, click, fire, flush, src } from './helpers/tabs-dom-stub.mjs';
const J = (json, status = 200) => ({ status, json });
const EVIL = '<img src=x onerror=alert(1)>';
const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();
const CAMP = {
  id: 'PT-9', name: 'Open day swag', type: 'OPEN_PORTAL', status: 'ACTIVE', customTitle: 'Pick', customDescription: '', requiresApproval: true, maxTotalOrders: 200, maxTotalUnits: 500,
  maxUnitsPerOrder: 4, holdDays: 7, notifyOnRequest: true, endsAt: '2099-01-31T23:59:59.999Z', endsOn: '2099-01-31', ended: false, inviteNote: 'Hello', countries: ['US'], pendingCount: 2,
  requestCount: 6, withCyndiCount: 1, shippedCount: 1, unitsUsed: 9, created: '2026-12-01',
  openLink: '/redeem/?open=tok123', items: [{ productId: 'p1', maxQty: 2, sortOrder: 0 }],
};
const PERSONAL = { ...CAMP, id: 'PT-1', name: 'Personal one', type: 'PERSONAL_LINK' };
const COUNTERS = { received: 6, actionNeeded: 2, pendingCyndi: 1, shipped: 1, delivered: 0, closed: 2, notApproved: 1, expired: 1, cancelled: 0, ordersUsed: 4, maxTotalOrders: 200, unitsUsed: 9, maxTotalUnits: 500, daysLeft: 30 };
const req = (no, over = {}) => ({ orderNo: no, created: '2026-12-01', name: `Name ${no}`, email: `${no.toLowerCase()}@example.test`, statusWord: 'Action needed', state: 'awaiting_approval', expiresAt: '2026-12-08T10:00:00Z',
  shipping: { address1: '1 Example Street', city: 'Springfield', countryCode: 'US', postalCode: '12345' }, items: [{ name: 'Hoodie', color: 'Black', size: 'M', qty: 2 }], ...over });
const REQS = [req('RDM-1', { name: EVIL }), req('RDM-2'), req('RDM-3', { statusWord: 'Shipped', state: 'shipped', shipping: { city: 'Springfield', countryCode: 'US' } })];
const COLOURS = [{ name: 'Black', hex: '#111111' }, { name: 'Sand', hex: '#d2b48c' }, { name: 'Red', hex: '#cc0000' }];
const LIST_BODY = (over = {}) => ({ portals: [CAMP, PERSONAL], products: [{ id: 'p1', sku: 'HD-01', name: `Hoodie ${EVIL}`, image: '', category: '', colors: COLOURS, sizes: ['S', 'M', 'XL'] }, { id: 'p2', sku: 'CP-02', name: 'Cap', image: '', category: '', colors: [], sizes: [] }],
  countries: [{ code: 'US', name: 'United States' }, { code: 'GB', name: 'United Kingdom' }], pending: [], canApprove: true, captchaConfigured: true, portal: null, counters: null, ...over });
const DETAIL_BODY = (over = {}) => LIST_BODY({ portal: CAMP, counters: COUNTERS, ...over });
async function open({ routes = {}, active = true, listBody, detailBody, clipboard, confirmAnswer = true, inventory, popup } = {}) {
  const calls = [];
  const state = { list: () => J(listBody || LIST_BODY()), detail: () => J(detailBody || DETAIL_BODY()), listRequests: () => J({ requests: REQS, total: 3, offset: 0, limit: 25 }), ...routes };
  const confirms = [];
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
  const root = b.doc.createElement('div'); root.setAttribute('id', 'puRoot'); section.appendChild(root);
  const head = b.doc.createElement('div'); head.setAttribute('id', 'puHead'); section.appendChild(head);
  const newBtn = b.doc.createElement('button'); newBtn.setAttribute('id', 'puNewBtn'); head.appendChild(newBtn);
  const pops = [], pushes = [];
  b.sandbox.addEventListener = (t, f) => { if (t === 'popstate') pops.push(f); };
  b.sandbox.history = { pushState: () => { pushes.push(1); } };
  b.doc.body.appendChild(section);
  vm.runInContext(src('portal/dashboard/thumb-common.js'), b.sandbox, { filename: 'thumb-common.js' });
  vm.runInContext(src('portal/dashboard/campaign-form.js'), b.sandbox, { filename: 'campaign-form.js' });
  vm.runInContext(src('portal/dashboard/ordered-items.js'), b.sandbox, { filename: 'ordered-items.js' });
  vm.runInContext(src('portal/dashboard/campaign-preview.js'), b.sandbox, { filename: 'campaign-preview.js' });
  vm.runInContext(src('portal/dashboard/vendor/qrcode.js'), b.sandbox, { filename: 'qrcode.js' });
  vm.runInContext(src('portal/dashboard/status-colours.js'), b.sandbox, { filename: 'status-colours.js' });
  vm.runInContext(src('portal/dashboard/public-link-tab.js'), b.sandbox, { filename: 'public-link-tab.js' });
  Object.assign(b, { root, section, newBtn, head, pops, pushes, api: calls, confirms });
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
const tick = (el, on = true) => { el.checked = on; fire(el, 'change'); };

test('the list reads once when the tab is active; only public links are listed with their limits; every server value is text', async () => {
  const b = await open({ listBody: LIST_BODY({ portals: [{ ...CAMP, name: EVIL }, PERSONAL] }) });
  assert.equal(b.api.filter((c) => c.method === 'GET').length, 1);
  const rows = b.root.querySelectorAll('.pu-card');
  assert.equal(rows.length, 1, 'personal links are not listed here');
  assert.ok(text(rows[0]).includes(EVIL));
  assert.match(text(rows[0]), /Live.*Ends 2099-01-31 \u00b7 4 per order \u00b7 7-day hold \u00b7 500 unit cap/);
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'img').length, 0);
  assert.equal(buttonsWithText(b.root, /New public link campaign|Refresh/).length, 0, 'the page header owns the New button');
});
test('campaign cards: progress line, waiting chip, Copy link only on live campaigns, newest first, closed last and greyed', async () => {
  const mk = (id, over) => ({ ...CAMP, id, name: `C ${id}`, ...over });
  const portals = [
    mk('PT-OLD', { status: 'CLOSED', created: '2026-12-09', pendingCount: 0, openLink: undefined }),
    mk('PT-P', { status: 'PAUSED', created: '2026-11-01', pendingCount: 0 }),
    mk('PT-DR', { status: 'DRAFT', created: '2026-12-05', pendingCount: 0 }),
    mk('PT-NOCAP', { created: '2026-12-02', pendingCount: 0, maxTotalUnits: null, endsOn: '', endsAt: null, name: EVIL }),
    mk('PT-LIVE', { created: '2026-12-03' }),
    PERSONAL,
  ];
  const b = await open({ listBody: LIST_BODY({ portals }) });
  const cards = b.root.querySelectorAll('.pu-card');
  assert.deepEqual(cards.map((c) => c.getAttribute('data-campaign')), ['PT-DR', 'PT-LIVE', 'PT-NOCAP', 'PT-P', 'PT-OLD']);
  const by = (id) => cards.find((c) => c.getAttribute('data-campaign') === id);
  const live = text(by('PT-LIVE'));
  assert.match(live, /Live/);
  assert.match(live, /Requests 6 \u00b7 Waiting 2 \u00b7 With Cyndi 1 \u00b7 Shipped 1 \u00b7 Delivered 0 \u00b7 Units used 9 of 500/);
  assert.match(live, /2 waiting/);
  const nocap = text(by('PT-NOCAP'));
  assert.match(nocap, /No end date \u00b7 4 per order \u00b7 7-day hold \u00b7 no unit cap/);
  assert.ok(!/Units used/.test(nocap), 'no units figure without a cap');
  assert.ok(nocap.includes(EVIL));
  assert.match(text(by('PT-P')), /Paused/); assert.match(text(by('PT-DR')), /Draft/); assert.ok(!/Test/.test(text(b.root)), 'there is no Test status any more'); assert.match(text(by('PT-OLD')), /Closed/);
  assert.ok(!/waiting/.test(text(by('PT-P'))), 'no chip when nothing waits');
  assert.ok(by('PT-OLD').className.includes('pu-closed') && !by('PT-LIVE').className.includes('pu-closed'));
  const labels = (id) => buttonsWithText(by(id), /./).map((x) => x.textContent);
  assert.deepEqual(labels('PT-LIVE'), ['Copy link', 'Open']);
  for (const id of ['PT-P', 'PT-DR', 'PT-OLD']) assert.deepEqual(labels(id), ['Open'], id);
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'img').length, 0);
  const copied = [];
  const c2 = await open({ clipboard: copied });
  click(buttonsWithText(c2.root, /^Copy link$/)[0]); await flush();
  assert.deepEqual(copied, ['https://app.example.com/redeem/?open=tok123']);
});
test('not read until the Requisitions tab opens; the card button opens the form', async () => {
  const b = await open({ active: false });
  assert.equal(b.api.length, 0);
  assert.equal(b.root.getAttribute('data-ready'), '1');
  b.section.className = 'view active';
  click(b.newBtn); await flush();
  assert.equal(find(b.root, '.ps-stepper').querySelectorAll('li').length, 3);
});
test('a role without redemption.manage gets a message and no controls', async () => {
  const b = await open({ routes: { list: () => J({ error: 'x', code: 'NO_CAPABILITY' }, 403) } });
  assert.match(text(b.root), /Your role cannot manage public links/);
  assert.equal(buttonsWithText(b.root, /New public link campaign|Open/).length, 0);
});
const next = (b) => buttonsWithText(b.root, /^Next$/)[0];
const step = (b, i) => find(b.root, `.ps-stepper li[data-step="${i}"]`);
const fillBasics = (b, name = 'Autumn event') => { setValue(find(b.root, '#pu-f-name'), name); };
const addProduct = (b, id = 'p1') => click(find(b.root, `[data-product="${id}"]`));
test('the form is a three-step bar like the project page: Basics, Products and rules, Review', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  assert.deepEqual(find(b.root, '.ps-stepper').querySelectorAll('li').map((li) => text(li)), ['1BasicsName, text, deadline (current step)', '2Products and rulesWhat people can choose (not yet)', '3ReviewCheck and save (not yet)']);
  assert.ok(find(b.root, '.ps-stepper').hasClass('ps-stepper'), 'the shared step bar class');
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="0"]') && find(b.root, '.ps-step.ps-locked[data-step="1"]') && find(b.root, '.ps-step.ps-locked[data-step="2"]'));
  assert.equal(find(b.root, '.ps-step[data-step="0"]').getAttribute('aria-current'), 'step');
  assert.equal(step(b, 1).querySelectorAll('button').length, 0, 'an upcoming step is not clickable');
  assert.equal(next(b).disabled, false, 'Next is always enabled');
  assert.equal(b.root.querySelectorAll('.field-err').length, 0, 'a fresh form shows no red');
  assert.equal(find(b.root, '.cf-hint'), null, 'there is no footer hint line');
  click(next(b)); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="0"]'), 'Next does not advance with a bad field');
  assert.match(text(find(b.root, '.field-err')), /^Enter a name for this public link\.$/);
  fillBasics(b);
  assert.equal(b.root.querySelectorAll('.field-err').length, 0, 'the red goes as soon as the value is valid');
  click(next(b)); await flush();
  assert.ok(find(b.root, '.ps-step.ps-done[data-step="0"]'), 'step 1 is done');
  assert.equal(text(find(b.root, '.ps-step.ps-done .ps-dot')), '\u2713', 'a done step shows a check');
  assert.equal(find(b.root, '.ps-step.ps-done').tag, 'button', 'a done step is a button');
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="1"]'));
  click(next(b)); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="1"]'), 'no product yet: stays');
  assert.match(text(find(b.root, '.field-err')), /^Choose at least one product\.$/);
  addProduct(b);
  assert.equal(b.root.querySelectorAll('.field-err').length, 0);
  click(next(b)); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="2"]'));
  click(find(b.root, '.ps-step.ps-done[data-step="0"]')); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="0"]'), 'a done step goes back');
  assert.equal(find(b.root, '#pu-f-name').value, 'Autumn event', 'what was typed is kept');
});
test('the choices go out in one createPortal with the same payload as before; nothing is saved before Save', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  fillBasics(b);
  setValue(find(b.root, '#pu-f-endsOn'), '2099-02-01');
  setValue(find(b.root, '#pu-f-signoff'), 'The HRT People Team');
  assert.match(text(b.root), /E-mail sign-off \(optional\).*Shown at the end of every e-mail of this campaign\. Plain text, up to 80 characters, no links\. Leave empty for no sign-off\./);
  click(next(b)); await flush();
  assert.equal(find(b.root, '#pu-f-perOrder').value, '5', 'default items per order');
  assert.deepEqual(b.root.querySelectorAll('[data-hold]').map((x) => x.getAttribute('aria-checked')), ['false', 'true', 'false'], 'default hold time is 7 d');
  addProduct(b);
  setValue(find(b.root, '[data-max="p1"]'), '2');
  setValue(find(b.root, '#pu-f-perOrder'), '101');
  assert.match(text(find(b.root, '.field-err')), /^Enter a whole number from 1 to 100\.$/);
  assert.equal(find(b.root, '#pu-f-perOrder').getAttribute('aria-invalid'), 'true');
  setValue(find(b.root, '#pu-f-perOrder'), '3');
  assert.equal(b.root.querySelectorAll('.field-err').length, 0);
  click(find(b.root, '[data-hold="14"]'));
  setValue(find(b.root, '#pu-f-totalUnits'), '120');
  setValue(find(b.root, '#pu-f-totalOrders'), '40');
  tick(find(b.root, '#pu-f-notify'), false);
  click(next(b)); await flush();
  assert.match(text(find(b.root, '.cf-review')), /Campaign name\s*Autumn event.*E-mail sign-off\s*The HRT People Team.*Items per order\s*3.*Hold time\s*14 days.*Total items cap\s*120.*Total orders cap\s*40.*E-mail me when a request arrives\s*No/);
  assert.equal(posts(b, 'createPortal').length, 0, 'nothing is saved before the last step');
  click(buttonsWithText(b.root, /^Save campaign$/)[0]); await flush();
  const sent = posts(b, 'createPortal')[0].body;
  assert.deepEqual(sent, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'Autumn event', customTitle: '', customDescription: '', endsAt: '2099-02-01', inviteNote: '', signoff: 'The HRT People Team', holdDays: 14,
    maxUnitsPerOrder: 3, maxTotalUnits: 120, maxTotalOrders: 40, notifyOnRequest: false, countries: null, items: [{ productId: 'p1', maxQty: 2 }] });
});
test('the review step shows every field, then Back and Save campaign', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  fillBasics(b);
  setValue(find(b.root, '#pu-f-title'), 'Pick your gift');
  setValue(find(b.root, '#pu-f-desc'), 'Free for the team');
  setValue(find(b.root, '#pu-f-endsOn'), '2099-02-01');
  setValue(find(b.root, '#pu-f-signoff'), 'The HRT People Team');
  setValue(find(b.root, '#pu-f-note'), 'Thanks for your work');
  click(next(b)); await flush();
  addProduct(b); setValue(find(b.root, '[data-max="p1"]'), '2'); addProduct(b, 'p2');
  setValue(find(b.root, '#pu-f-totalUnits'), '120');
  click(find(b.root, '[data-countries-toggle]'));
  const sel = find(b.root, '#pu-f-countries'); sel.children.find((o) => o.value === 'GB').selected = true; fire(sel, 'change');
  click(next(b)); await flush();
  const rows = Object.fromEntries(b.root.querySelectorAll('.cf-review-row').map((r) => [text(r.querySelector('dt')), text(r.querySelector('dd'))]));
  assert.deepEqual(Object.keys(rows), ['Campaign name', 'Title on the request page', 'Short text under the title', 'Last day', 'E-mail sign-off', 'Message in the e-mails', 'Products', 'Items per order', 'Hold time', 'Total items cap', 'Total orders cap', 'E-mail me when a request arrives', 'Countries']);
  assert.equal(rows['Campaign name'], 'Autumn event'); assert.equal(rows['Title on the request page'], 'Pick your gift'); assert.equal(rows['Short text under the title'], 'Free for the team');
  assert.equal(rows['Last day'], '2099-02-01'); assert.equal(rows['E-mail sign-off'], 'The HRT People Team'); assert.equal(rows['Message in the e-mails'], 'Thanks for your work');
  assert.ok(rows.Products.includes('(max 2 per person)') && rows.Products.includes('Cap')); assert.ok(rows.Products.includes(EVIL), 'hostile text stays text');
  assert.equal(rows['Items per order'], '5'); assert.equal(rows['Hold time'], '7 days'); assert.equal(rows['Total items cap'], '120'); assert.equal(rows['Total orders cap'], 'No cap');
  assert.equal(rows['E-mail me when a request arrives'], 'Yes'); assert.equal(rows.Countries, 'United Kingdom');
  assert.deepEqual(buttonsWithText(find(b.root, '.cf-foot'), /./).map((x) => text(x)), ['Cancel', 'Back', 'Save campaign']);
  click(buttonsWithText(b.root, /^Back$/)[0]); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="1"]'));
});
test('editing starts from the saved values, says Save changes and sends updatePortal', async () => {
  const b = await openCampaign();
  click(buttonsWithText(b.root, /^Edit$/)[0]); await flush();
  assert.equal(find(b.root, '#pu-f-name').value, 'Open day swag');
  assert.match(text(find(b.root, '.req-crumb')), /^\u2039 Public link \u203a Edit Open day swag$/);
  click(next(b)); await flush();
  assert.equal(find(b.root, '#pu-f-perOrder').value, '4');
  assert.equal(find(b.root, '#pu-f-totalUnits').value, '500');
  assert.equal(find(b.root, '[data-max="p1"]').value, '2');
  assert.ok(find(b.root, '[data-product-card="p1"]').hasClass('on') && !find(b.root, '[data-product-card="p2"]').hasClass('on'));
  click(next(b)); await flush();
  assert.equal(buttonsWithText(b.root, /^Save campaign$/).length, 0);
  click(buttonsWithText(b.root, /^Save changes$/)[0]); await flush();
  const sent = posts(b, 'updatePortal')[0].body;
  assert.equal(sent.portalId, 'PT-9');
  assert.equal(sent.maxUnitsPerOrder, 4);
  assert.equal(sent.holdDays, 7);
  assert.deepEqual(sent.countries, ['US']);
  assert.deepEqual(sent.items, [{ productId: 'p1', maxQty: 2 }]);
  assert.deepEqual(Object.keys(sent).sort(), ['action', 'portalId', 'name', 'customTitle', 'customDescription', 'endsAt', 'inviteNote', 'signoff', 'holdDays', 'maxUnitsPerOrder', 'maxTotalUnits', 'maxTotalOrders', 'notifyOnRequest', 'countries', 'items'].sort());
});
test('breadcrumb: ‹ Public link › New public link campaign, no extra back button; it asks before leaving a changed form', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  assert.match(text(find(b.root, '.req-crumb')), /^\u2039 Public link \u203a New public link campaign$/);
  assert.equal(b.root.querySelectorAll('.pu-back').length, 0);
  assert.equal(buttonsWithText(b.root, /Back to public links/).length, 0);
  click(find(b.root, '.req-crumb-link')); await flush();
  assert.equal(b.confirms.length, 0, 'an untouched form leaves without asking');
  assert.ok(newShown(b));
});
test('text counters show N / limit, turn red over the limit and Next marks the field', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  const counter = (k) => find(b.root, `[data-count="${k}"]`);
  for (const [k, max] of Object.entries({ name: 120, title: 200, desc: 1000, note: 300, signoff: 80 })) assert.equal(text(counter(k)), `0 / ${max}`, k);
  setValue(find(b.root, '#pu-f-name'), 'Autumn event');
  assert.equal(text(counter('name')), '12 / 120');
  for (const [k, max] of Object.entries({ title: 200, desc: 1000, note: 300, signoff: 80 })) {
    setValue(find(b.root, `#pu-f-${k}`), 'x'.repeat(max));
    fire(find(b.root, `#pu-f-${k}`), 'blur');
    assert.ok(!counter(k).hasClass('over') && !find(b.root, '.field-err'), `${k} at the limit is fine`);
    setValue(find(b.root, `#pu-f-${k}`), 'x'.repeat(max + 1));
    assert.ok(counter(k).hasClass('over'), `${k} over the limit is red`);
    assert.equal(text(counter(k)), `${max + 1} / ${max}`);
    click(next(b)); await flush();
    assert.ok(find(b.root, '.ps-step.ps-current[data-step="0"]'), `${k} over the limit blocks Next`);
    assert.match(text(find(b.root, '.field-err')), new RegExp(`^At most ${max} characters \\(you entered ${max + 1}\\)\\.$`));
    assert.equal(find(b.root, `#pu-f-${k}`).getAttribute('aria-describedby'), find(b.root, '.field-err').id);
    assert.ok(b.doc.activeElement === find(b.root, `#pu-f-${k}`), 'focus moves to the field');
    setValue(find(b.root, `#pu-f-${k}`), '');
    assert.equal(b.root.querySelectorAll('.field-err').length, 0);
  }
});
test('text limits: the Basics fields carry the server limit as maxlength; a 400 TOO_LONG returns to step 1 with the message next to the field', async () => {
  const b = await open({ routes: { createPortal: () => J({ error: 'Page title: at most 200 characters (you entered 201).', code: 'TOO_LONG', field: 'customTitle' }, 400) } });
  click(b.newBtn); await flush();
  for (const [k, max] of Object.entries({ name: '120', title: '200', desc: '1000', note: '300', signoff: '80' })) assert.equal(find(b.root, `#pu-f-${k}`).getAttribute('maxlength'), max, k);
  fillBasics(b);
  click(next(b)); await flush();
  addProduct(b); setValue(find(b.root, '[data-max="p1"]'), '2');
  click(next(b)); await flush();
  click(buttonsWithText(b.root, /^Save campaign$/)[0]); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="0"]'), 'the form goes back to the step that holds the field');
  assert.match(text(find(b.root, '.field-err')), /^Page title: at most 200 characters \(you entered 201\)\.$/);
  assert.equal(find(b.root, '#pu-f-title').getAttribute('aria-describedby'), find(b.root, '.field-err').id);
  assert.ok(b.doc.activeElement === find(b.root, '#pu-f-title'), 'focus is on the field');
  assert.equal(find(b.root, '#pu-f-title').getAttribute('aria-invalid'), 'true');
  assert.equal(find(b.root, '#pu-f-name').value, 'Autumn event');
  assert.equal(find(b.root, '.cf-next').disabled, false, 'the buttons work again after the error');
});
test('a save error is shown under the form and the form keeps its values', async () => {
  const b = await open({ routes: { createPortal: () => J({ error: 'Add at least one product first', code: 'NO_ITEMS' }, 409) } });
  click(b.newBtn); await flush();
  fillBasics(b); click(next(b)); await flush(); addProduct(b); click(next(b)); await flush();
  click(buttonsWithText(b.root, /^Save campaign$/)[0]); await flush();
  assert.match(text(find(b.root, '.np-error')), /Add at least one product first/);
  assert.equal(find(b.root, '.cf-save').disabled, false);
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="2"]'));
});
test('products are cards: add and remove, the inline Max per person input, selected style, every colour as a swatch, sizes', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  fillBasics(b); click(next(b)); await flush();
  const card = (id) => find(b.root, `[data-product-card="${id}"]`);
  assert.equal(b.root.querySelectorAll('.cf-pcard').length, 2);
  assert.match(text(card('p1')), /HD-01 \u00b7 S\u2013XL/);
  assert.equal(card('p1').querySelectorAll('.cf-sw').length, 3, 'every colour has its own swatch (never collapsed)');
  assert.equal(text(find(card('p1'), '[data-product]')), '+ Add');
  assert.ok(!card('p1').hasClass('on') && !find(b.root, '[data-max="p1"]'));
  addProduct(b);
  assert.ok(card('p1').hasClass('on'), 'an added card is in the selected style');
  assert.equal(text(find(card('p1'), '[data-product]')), 'Remove');
  assert.equal(find(card('p1'), '[data-product]').getAttribute('aria-pressed'), 'true');
  assert.match(text(card('p1')), /Max per person/);
  assert.equal(find(b.root, '[data-max="p1"]').value, '');
  setValue(find(b.root, '[data-max="p1"]'), '3');
  addProduct(b); // remove
  assert.ok(!card('p1').hasClass('on') && !find(b.root, '[data-max="p1"]'));
  addProduct(b);
  assert.equal(find(b.root, '[data-max="p1"]').value, '', 'a product added again starts without a limit');
  addProduct(b, 'p2');
  assert.equal(next(b).disabled, false);
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'img').length, 0, 'no picture without an image url; hostile names stay text');
  assert.ok(text(card('p1')).includes(EVIL));
});
test('stock: N available in total with a line per colour only when the inventory can be read', async () => {
  const stock = [{ productId: 'p1', colour: 'Black', inStock: 10 }, { productId: 'p1', colour: 'Sand', inStock: 5 }, { productId: 'p1', colour: 'Red', inStock: 0 }, { productId: 'p2', colour: '', inStock: 0 }];
  const b = await open({ inventory: stock });
  click(b.newBtn); await flush();
  fillBasics(b); click(next(b)); await flush();
  const card = (id) => find(b.root, `[data-product-card="${id}"]`);
  assert.match(text(find(card('p1'), '.cf-stock')), /^15 available in total$/);
  assert.match(text(find(card('p1'), '.cf-stockdetail')), /Black 10.*Sand 5.*Red 0/);
  assert.equal(find(card('p1'), '.cf-more'), null, 'three colours or fewer: no Show all link');
  assert.match(text(find(card('p2'), '.cf-stock')), /^0 available in total$/);
  const none = await open();
  click(none.newBtn); await flush();
  fillBasics(none); click(next(none)); await flush();
  assert.equal(none.root.querySelectorAll('.cf-stock').filter((x) => text(x) !== '').length, 0, 'no stock numbers without the inventory right');
  assert.ok(!/available in total/.test(text(none.root)));
});
test('hold time: three segmented buttons 3 d / 7 d / 14 d, default 7 d, keyboard arrows move the choice', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  fillBasics(b); click(next(b)); await flush(); addProduct(b);
  const segs = () => b.root.querySelectorAll('[data-hold]');
  assert.deepEqual(segs().map((x) => text(x)), ['3 d', '7 d', '14 d']);
  assert.ok(segs().every((x) => x.tag === 'button' && x.getAttribute('type') === 'button' && x.getAttribute('role') === 'radio'));
  assert.equal(find(b.root, '.cf-seg').getAttribute('role'), 'radiogroup');
  const on = () => segs().filter((x) => x.getAttribute('aria-checked') === 'true').map((x) => x.getAttribute('data-hold'));
  assert.deepEqual(on(), ['7']);
  assert.deepEqual(segs().map((x) => x.getAttribute('tabindex')), ['-1', '0', '-1'], 'one tab stop');
  click(segs()[0]); assert.deepEqual(on(), ['3']);
  fire(segs()[0], 'keydown', { key: 'ArrowRight' }); assert.deepEqual(on(), ['7']);
  fire(segs()[1], 'keydown', { key: 'ArrowRight' }); assert.deepEqual(on(), ['14']);
  assert.ok(b.doc.activeElement === segs()[2], 'focus follows the choice');
  fire(segs()[2], 'keydown', { key: 'ArrowRight' }); assert.deepEqual(on(), ['3'], 'wraps around');
  fire(segs()[0], 'keydown', { key: 'ArrowLeft' }); assert.deepEqual(on(), ['14']);
  assert.match(text(find(b.root, '[data-sum="hold"]')), /^14 days$/);
});
test('the Summary card updates live and carries the Draft note', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  const sum = (k) => text(find(b.root, `[data-sum="${k}"]`));
  assert.deepEqual(b.root.querySelectorAll('.cf-sum-row dt').map((x) => text(x)), ['Type', 'Name', 'Products', 'Per order', 'Hold time', 'Deadline', 'Countries']);
  assert.equal(sum('type'), 'Public link'); assert.equal(sum('name'), '\u2014'); assert.equal(sum('deadline'), 'No deadline'); assert.equal(sum('countries'), 'All countries');
  assert.equal(text(find(b.root, '.cf-sumnote')), 'Saved as Draft. You can test it or make it live from the campaign page.');
  setValue(find(b.root, '#pu-f-name'), 'Autumn event'); assert.equal(sum('name'), 'Autumn event');
  setValue(find(b.root, '#pu-f-endsOn'), '2099-02-01'); assert.equal(sum('deadline'), '2099-02-01');
  click(next(b)); await flush();
  assert.equal(sum('products'), 'None yet'); assert.equal(sum('limit'), '5 items'); assert.equal(sum('hold'), '7 days');
  addProduct(b); assert.equal(sum('products'), '1'); addProduct(b, 'p2'); assert.equal(sum('products'), '2');
  setValue(find(b.root, '#pu-f-perOrder'), '1'); assert.equal(sum('limit'), '1 item');
  click(find(b.root, '[data-hold="3"]')); assert.equal(sum('hold'), '3 days');
  const sel = find(b.root, '#pu-f-countries'); sel.children.find((o) => o.value === 'US').selected = true; fire(sel, 'change');
  assert.equal(sum('countries'), 'United States');
  assert.match(text(find(b.root, '[data-countries-toggle]')), /^United States \u00b7 change$/);
  assert.ok(find(b.root, '.cf-summary'), 'the summary sits after the form in the page, so it goes under it on phones');
  assert.ok(find(b.root, '.cf-layout').children[0].hasClass('cf-main') && find(b.root, '.cf-layout').children[1].hasClass('cf-summary'));
});
test('Cancel asks before throwing away a change; unchanged it just leaves; editing returns to the campaign page', async () => {
  const b = await open({ confirmAnswer: false });
  click(b.newBtn); await flush();
  click(buttonsWithText(b.root, /^Cancel$/)[0]); await flush();
  assert.equal(b.confirms.length, 0, 'untouched: no question');
  assert.ok(newShown(b), 'back on the list');
  click(b.newBtn); await flush();
  fillBasics(b);
  click(buttonsWithText(b.root, /^Cancel$/)[0]); await flush();
  assert.equal(b.confirms.length, 1); assert.match(b.confirms[0], /Discard your changes/);
  assert.ok(find(b.root, '.cf-form'), 'declined: the form stays');
  assert.equal(find(b.root, '#pu-f-name').value, 'Autumn event');
  const yes = await open({ confirmAnswer: true });
  click(yes.newBtn); await flush(); fillBasics(yes);
  click(buttonsWithText(yes.root, /^Cancel$/)[0]); await flush();
  assert.equal(yes.confirms.length, 1); assert.ok(newShown(yes)); assert.equal(posts(yes, 'createPortal').length, 0);
  const ed = await openCampaign({ confirmAnswer: true });
  click(buttonsWithText(ed.root, /^Edit$/)[0]); await flush();
  click(buttonsWithText(ed.root, /^Cancel$/)[0]); await flush();
  assert.equal(ed.confirms.length, 0);
  assert.ok(find(ed.root, '.pu-link'), 'back on the campaign page');
  assert.equal(posts(ed, 'updatePortal').length, 0);
});
test('the form: every button is type=button, the source builds no markup from strings, and moving between steps never jumps the page', async () => {
  const b = await open();
  const calls = scrollSpy(b);
  click(b.newBtn); await flush();
  const buttons = () => allNodes(b.root).filter((n) => n.tag === 'button');
  everyButtonTyped(b.root);
  fillBasics(b); click(next(b)); await flush(); everyButtonTyped(b.root); addProduct(b); click(next(b)); await flush(); everyButtonTyped(b.root);
  assert.ok(buttons().length > 3);
  noJump(calls);
  const code = src('portal/dashboard/campaign-form.js');
  assert.doesNotMatch(code, /\.innerHTML\s*=|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(|\.on(click|change|input|keydown)\s*=/);
  assert.doesNotMatch(code, /<\w+[^>]*>['"]\s*\+/);
});
test('a campaign page: link box with copy, limits, counters with the closed split, no stock numbers anywhere', async () => {
  const clip = [];
  const b = await openCampaign({ clipboard: clip });
  assert.match(text(find(b.root, '.pu-link')), /^https:\/\/app\.example\.com\/redeem\/\?open=tok123$/);
  click(find(b.root, '.pu-copy')); await flush();
  assert.deepEqual(clip, ['https://app.example.com/redeem/?open=tok123']);
  assert.deepEqual(b.root.querySelectorAll('[data-counter]').map((c) => text(c)), ['6Received', '2Action needed', '1Pending Cyndi', '1Shipped', '0Delivered', '2Closed', '9 of 500Units used', '4 of 200Orders used']);
  assert.match(text(find(b.root, '[data-closed-split]')), /1 not approved, 1 expired, 0 cancelled by the requester/);
  assert.match(text(find(b.root, '.pu-limits')), /4 per order.*7-day hold.*ends 31 Jan 2099 \(30 days left\).*e-mail on each request/);
  assert.ok(!find(b.root, '[data-counter="Days left"]'), 'no Days left tile');
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'img').length, 0);
});
test('state buttons per state; update link asks first and replaces the link; close keeps waiting requests', async () => {
  const b = await openCampaign({ routes: { rotateOpenToken: () => J({ ok: true, openLink: '/redeem/?open=new' }) } });
  assert.deepEqual(buttonsWithText(find(b.root, '.footbar'), /./).map((x) => text(x)), ['Open preview \u2197', 'Send me a preview', 'Pause', 'Edit', 'Update link', 'Close']);
  click(buttonsWithText(b.root, /^Pause$/)[0]); await flush();
  assert.deepEqual(posts(b, 'updatePortal')[0].body, { action: 'updatePortal', portalId: 'PT-9', status: 'PAUSED' });
  const declined = await openCampaign({ confirmAnswer: false });
  click(buttonsWithText(declined.root, /Update link/)[0]); await flush();
  assert.equal(posts(declined, 'rotateOpenToken').length, 0, 'declined: nothing sent');
  click(buttonsWithText(b.root, /Update link/)[0]); await flush();
  assert.deepEqual(posts(b, 'rotateOpenToken')[0].body, { action: 'rotateOpenToken', portalId: 'PT-9' });
  assert.match(b.confirms[b.confirms.length - 1], /^Update the public link\? The old link and old QR codes stop working right away\./);
  assert.match(text(find(b.root, '[data-state="message"]')), /^Link updated\. The old link and old QR codes no longer work\.$/);
  assert.ok(!/Rotate/i.test(text(b.root)), 'the word Rotate is gone from the page');
  click(buttonsWithText(b.root, /^Close$/)[0]); await flush();
  assert.match(text(find(b.root, '.pu-closebox')), /stay in your list and expire normally/);
  click(find(b.root, '.pu-close-go')); await flush();
  assert.deepEqual(posts(b, 'closeCampaign')[0].body, { action: 'closeCampaign', portalId: 'PT-9', alsoRejectPending: false });
  const draft = await openCampaign({ listBody: LIST_BODY({ portals: [{ ...CAMP, status: 'DRAFT' }] }), detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'DRAFT' }, captchaConfigured: false }) });
  assert.deepEqual(buttonsWithText(find(draft.root, '.footbar'), /./).map((x) => text(x)), ['Open preview \u2197', 'Send me a preview', 'Activate', 'Edit', 'Update link', 'Close'], 'Activate sits right of Send me a preview');
  assert.equal(buttonsWithText(draft.root, /^Close$/)[0].getAttribute('aria-label'), 'Close this public link');
  assert.equal(buttonsWithText(draft.root, /Start test|Clear test data/).length, 0, 'no test buttons any more');
  assert.match(text(find(draft.root, '[data-state="preview-hint"]')), /^Check it before you go live/);
  assert.match(text(find(draft.root, '[data-state="captcha"]')), /Turnstile.*cannot go live/);
  const closed = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'CLOSED' } }) });
  assert.equal(find(closed.root, '.pu-link'), null, 'a closed link shows no address');
  assert.equal(buttonsWithText(closed.root, /Update link|Pause|Edit|^Close$/).length, 0);
});
test('requests: status, address only for waiting ones, hostile text stays text, tracking-free', async () => {
  const b = await openCampaign();
  const first = b.api.find((c) => c.body && c.body.action === 'listRequests').body;
  assert.deepEqual(first, { action: 'listRequests', portalId: 'PT-9', offset: 0, limit: 25 });
  const r1 = find(b.root, 'tr[data-order="RDM-1"]');
  assert.ok(text(r1).includes(EVIL));
  assert.match(text(r1), /Action needed.*Waiting for your approval.*2 × Hoodie · Black \/ M.*1 Example Street, Springfield, 12345, US/);
  assert.match(text(find(b.root, 'tr[data-order="RDM-3"]')), /Shipped.*Shipped.*Springfield, US/);
  assert.ok(!text(find(b.root, 'tr[data-order="RDM-3"]')).includes('Example Street'));
  assert.equal(allNodes(b.root).filter((n) => n.tag === 'img').length, 0);
  assert.equal(find(b.root, 'tr[data-order="RDM-3"] .pu-tick'), null, 'decided requests have no tick box');
  assert.equal(find(b.root, '.pu-export').getAttribute('href'), '/api/portal/portals/?portalId=PT-9&export=csv&kind=requests');
});
test('filters send status, age and search with the request', async () => {
  const b = await openCampaign();
  const status = find(b.root, '.pu-filter-status');
  assert.deepEqual(status.children.map((o) => o.value), ['', 'Action needed', 'Pending Cyndi', 'Shipped', 'Delivered', 'Closed']);
  setValue(status, 'Action needed'); await flush();
  setValue(find(b.root, '.pu-filter-older'), '3'); await flush();
  const last = posts(b, 'listRequests').pop().body;
  assert.deepEqual([last.status, last.olderThanDays, last.offset], ['Action needed', 3, 0]);
});
test('single approve and reject; reject needs a preset reason', async () => {
  const b = await openCampaign({ routes: { reviewBulk: (body) => J({ ok: true, approved: body.decision === 'APPROVE' ? 1 : 0, rejected: body.decision === 'REJECT' ? 1 : 0, failed: [], results: [] }) } });
  click(buttonsWithText(find(b.root, 'tr[data-order="RDM-2"]'), /^Approve$/)[0]); await flush();
  assert.deepEqual(posts(b, 'reviewBulk')[0].body, { action: 'reviewBulk', orderNos: ['RDM-2'], decision: 'APPROVE' });
  assert.match(text(find(b.root, '[data-state="summary"]')), /^1 approved, 0 failed\.$/);
  click(buttonsWithText(find(b.root, 'tr[data-order="RDM-2"]'), /^Reject$/)[0]); await flush();
  assert.equal(posts(b, 'reviewBulk').length, 1, 'no reason: nothing was sent');
  assert.match(text(find(b.root, '[data-state="summary"]')), /Choose a reason first/);
  const reason = find(b.root, '.pu-reason');
  assert.deepEqual(reason.children.map((o) => o.value), ['', 'OUT_OF_STOCK', 'NOT_ELIGIBLE', 'OVER_LIMIT', 'DUPLICATE', 'OTHER']);
  setValue(reason, 'OUT_OF_STOCK');
  click(buttonsWithText(find(b.root, 'tr[data-order="RDM-2"]'), /^Reject$/)[0]); await flush();
  assert.deepEqual(posts(b, 'reviewBulk')[1].body, { action: 'reviewBulk', orderNos: ['RDM-2'], decision: 'REJECT', reason: 'OUT_OF_STOCK' });
});
test('bulk: tick rows, send groups of at most 10, the summary says N approved, M failed (reason)', async () => {
  const many = Array.from({ length: 12 }, (_, i) => req(`RDM-${100 + i}`));
  const b = await openCampaign({ routes: {
    listRequests: () => J({ requests: many, total: 12, offset: 0, limit: 25 }),
    reviewBulk: (body) => J({ ok: true, approved: body.orderNos.length - (body.orderNos.includes('RDM-111') ? 1 : 0), rejected: 0, failed: body.orderNos.includes('RDM-111') ? [{ orderNo: 'RDM-111', code: 'ALREADY_REVIEWED' }] : [], results: [] }),
  } });
  assert.equal(find(b.root, '.pu-bulk-approve').disabled, true, 'nothing ticked');
  tick(find(b.root, '.pu-tick-all'));
  assert.match(text(find(b.root, '[data-picked]')), /12 selected/);
  click(find(b.root, '.pu-bulk-approve')); await flush();
  const sent = posts(b, 'reviewBulk').map((c) => c.body.orderNos.length);
  assert.deepEqual(sent, [10, 2]);
  assert.equal(text(find(b.root, '[data-state="summary"]')), '11 approved, 1 failed (1 already decided).');
  assert.ok(find(b.root, '[data-state="summary"]').hasClass('np-error'));
});
test('bulk reject sends the one preset reason with every group', async () => {
  const b = await openCampaign({ routes: { reviewBulk: (body) => J({ ok: true, approved: 0, rejected: body.orderNos.length, failed: [], results: [] }) } });
  tick(find(b.root, 'tr[data-order="RDM-1"] .pu-tick')); tick(find(b.root, 'tr[data-order="RDM-2"] .pu-tick'));
  setValue(find(b.root, '.pu-reason'), 'DUPLICATE');
  click(find(b.root, '.pu-bulk-reject')); await flush();
  assert.deepEqual(posts(b, 'reviewBulk')[0].body, { action: 'reviewBulk', orderNos: ['RDM-1', 'RDM-2'], decision: 'REJECT', reason: 'DUPLICATE' });
  assert.equal(text(find(b.root, '[data-state="summary"]')), '2 rejected, 0 failed.');
});
test('a role without redemption.approve sees counters and no request list, no decision button, no request call', async () => {
  const b = await openCampaign({ listBody: LIST_BODY({ canApprove: false }), detailBody: DETAIL_BODY({ canApprove: false }) });
  assert.equal(posts(b, 'listRequests').length, 0);
  assert.equal(buttonsWithText(b.root, /Approve|Reject/).length, 0);
  assert.equal(b.root.querySelectorAll('[data-order]').length, 0);
  assert.equal(b.root.querySelectorAll('[data-counter]').length, 8);
  assert.match(text(find(b.root, '[data-state="no-approve"]')), /needs the approve right/);
});
test('the script uses no innerHTML, no inline handlers and never posts a cancel after approval', () => {
  const source = readFileSync(new URL('../product-showcase/public/portal/dashboard/public-link-tab.js', import.meta.url), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(source));
  assert.ok(!/\bon(click|change|error|load)\s*=/.test(source) && !/setAttribute\('on/.test(source));
  assert.ok(!/action:\s*'(cancel|reopen)/i.test(source));
});

const OI = { approvalRequired: true, totals: { waiting: 2, approved: 3, shipped: 4, total: 9 }, products: [
  { productId: 'p1', name: EVIL, sku: 'HD-01', image: '', totals: { waiting: 2, approved: 3, shipped: 4, total: 9 }, rows: [
    { colorName: 'Black', colorHex: '#000000', size: 'S', waiting: 2, approved: 0, shipped: 4, total: 6 },
    { colorName: EVIL, colorHex: '', size: 'M', waiting: 0, approved: 3, shipped: 0, total: 3 }] }] };
test('public campaign page: Ordered items table with the three columns, totals, text only, CSV link; empty state'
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
test('request rows show name, city and country, units, status word and tracking; a tracking link is only drawn for http(s)', async () => {
  const done = req('RDM-7', { name: 'Sam Sample', email: '', statusWord: 'Shipped', state: 'shipped', itemCount: 3, carrier: 'TestCarrier', trackingNo: 'TRK1', trackingUrl: 'https://track.example.test/TRK1', shipping: { city: 'Springfield', countryCode: 'US' } });
  const bad = req('RDM-8', { name: 'Bo Sample', email: '', statusWord: 'Shipped', state: 'shipped', itemCount: 1, carrier: 'X', trackingNo: 'T2', trackingUrl: 'javascript:alert(1)', shipping: { city: 'Leeds', countryCode: 'GB' } });
  const b = await openCampaign({ routes: { listRequests: () => J({ requests: [done, bad], total: 2, offset: 0, limit: 25 }) } });
  const row = find(b.root, '[data-order="RDM-7"]');
  assert.match(text(row), /Sam Sample/); assert.match(text(row), /Springfield, US/); assert.match(text(row), /\(3 items\)/); assert.match(text(row), /Shipped/); assert.match(text(row), /TestCarrier TRK1/);
  assert.equal(find(row, 'a').getAttribute('href'), 'https://track.example.test/TRK1');
  assert.equal(find(find(b.root, '[data-order="RDM-8"]'), 'a'), null, 'a javascript: tracking address is shown as text only');
});
test('the campaign page shows the e-mail sign-off in the settings summary only when one is set', async () => {
  const withSo = await open({ detailBody: DETAIL_BODY({ portal: { ...CAMP, signoff: 'The <b>HRT</b> Team' } }) });
  click(buttonsWithText(withSo.root, /^Open$/)[0]); await flush();
  assert.ok(text(withSo.root).includes('e-mail sign-off: The <b>HRT</b> Team'));
  assert.equal(allNodes(withSo.root).filter((n) => n.tag === 'b').filter((n) => n.textContent === 'HRT').length, 0, 'text, not markup');
  const without = await open();
  click(buttonsWithText(without.root, /^Open$/)[0]); await flush();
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
  assert.match(text(c[0]), /^Public link \u203a .*\s*\u21bb Updated \d\d:\d\d$/);
  click(c[0].querySelector('.req-crumb-link')); await flush();
  assert.ok(newShown(b)); assert.equal(crumbOf(b).length, 0);
  click(b.newBtn); await flush();
  assert.ok(!newShown(b), 'hidden while the form is open');
});
test('browser Back from a campaign page returns to the list', async () => {
  const b = await open();
  click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
  b.pops.forEach((f) => f()); await flush();
  assert.ok(newShown(b));
});
const scrollSpy = (b, y = 600) => { const calls = []; b.sandbox.pageYOffset = y; b.sandbox.scrollTo = (x, yy) => { calls.push([x, yy]); }; return calls; };
const noJump = (calls) => assert.ok(!calls.some(([x, y]) => x === 0 && y === 0), 'no scrollTo(0,0): ' + JSON.stringify(calls));
const everyButtonTyped = (root) => { const bad = allNodes(root).filter((n) => n.tag === 'button' && n.getAttribute('type') !== 'button'); assert.equal(bad.length, 0, 'buttons without type=button'); };
const noHashLinks = (root) => assert.equal(allNodes(root).filter((n) => n.tag === 'a' && /^#?$/.test(n.getAttribute('href') || '#')).length, 0, 'no <a href="#">');
test('filters, search and a row action do not scroll to the top; focus stays on the control; typed buttons, no <a href="#">', async () => {
  const b = await openCampaign();
  const calls = scrollSpy(b);
  everyButtonTyped(b.root); noHashLinks(b.root);
  const sel = find(b.root, 'select.pu-filter-status'); sel.focus(); setValue(sel, 'Waiting'); await flush();
  assert.equal(b.doc.activeElement && b.doc.activeElement.className, 'pu-filter-status');
  setValue(find(b.root, 'input.pu-search'), 'eve'); await new Promise((r) => setTimeout(r, 350)); await flush();
  const ap = buttonsWithText(find(b.root, 'tr[data-order="RDM-2"]'), /^Approve$/)[0];
  if (ap) { ap.focus(); click(ap); await flush(); }
  noJump(calls); assert.equal(calls.length, 0);
  everyButtonTyped(b.root); noHashLinks(b.root);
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
test('request status pill renders as one text node; the e-mail has a tooltip', async () => {
  const b = await openCampaign();
  const row = find(b.root, 'tr[data-order="RDM-1"]');
  const pill = row.querySelector('.pill');
  assert.equal(pill.children.length, 1);
  assert.equal(pill.children[0].isText, true);
  assert.equal(pill.textContent, 'Action needed');
  assert.ok(row.querySelector('.pu-email').getAttribute('title') !== null);
});
test('campaign page: no back or Refresh button; the breadcrumb goes back; the reload control shows the time and reloads', async () => {
  const b = await openCampaign();
  assert.equal(buttonsWithText(b.root, /Back to public links|Refresh/).length, 0);
  const reload = find(b.root, '[data-reload]');
  assert.match(reload.textContent, /^\u21bb Updated \d\d:\d\d$/);
  assert.equal(reload.getAttribute('aria-label'), 'Reload');
  const before = b.api.length;
  click(reload); await flush();
  assert.ok(b.api.length > before);
  click(find(b.root, '.req-crumb-link')); await flush();
  assert.ok(buttonsWithText(b.root, /^Open$/).length > 0);
});

// ---------- QR code of the public link ----------
const qrOf = (b) => find(b.root, '.pu-qr');
const pathOf = (b) => find(qrOf(b), 'path').getAttribute('d');
function spyDownloads(b) {
  const made = [], blobs = [], draws = { rects: 0 };
  class FakeBlob { constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; } }
  b.sandbox.Blob = FakeBlob;
  b.sandbox.URL = { createObjectURL: (x) => { blobs.push(x); return 'blob:test/' + blobs.length; }, revokeObjectURL() {} };
  const orig = b.doc.createElement.bind(b.doc);
  b.doc.createElement = (t) => {
    const n = orig(t);
    if (t === 'a') made.push(n);
    if (t === 'canvas') { n.getContext = () => ({ fillRect() { draws.rects += 1; }, set fillStyle(v) { void v; } }); n.toBlob = (cb, type) => cb(new FakeBlob([], { type })); }
    return n;
  };
  return { made, blobs, draws };
}
test('QR code: drawn from the exact link shown, 100 px inline SVG, hint, download buttons, no network request for it', async () => {
  const b = await open();
  const urls = [];
  const f = b.sandbox.fetch;
  b.sandbox.fetch = (u, i) => { urls.push(String(u)); return f(u, i); };
  click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
  const qr = qrOf(b);
  assert.ok(qr, 'QR block present for a live link');
  assert.equal(qr.getAttribute('data-qr-link'), 'https://app.example.com/redeem/?open=tok123');
  assert.equal(text(find(b.root, '.pu-link')), 'https://app.example.com/redeem/?open=tok123');
  const svg = find(qr, 'svg');
  assert.equal(svg.getAttribute('width'), '100'); assert.equal(svg.getAttribute('height'), '100');
  assert.match(svg.getAttribute('viewBox'), /^0 0 (\d+) \1$/);
  const modules = Number(svg.getAttribute('viewBox').split(' ')[2]) - 8;
  assert.ok(modules >= 25 && (modules - 17) % 4 === 0, 'a real QR size: ' + modules);
  assert.equal(find(svg, 'rect').getAttribute('fill'), '#fff'); assert.equal(find(svg, 'path').getAttribute('fill'), '#000');
  assert.match(text(qr), /Scan to open the request page\./);
  assert.deepEqual(buttonsWithText(qr, /./).map((x) => text(x)), ['Download PNG', 'Download SVG']);
  assert.ok(buttonsWithText(qr, /./).every((x) => x.getAttribute('type') === 'button'));
  assert.ok(!qr.querySelector('.pu-qr-note'), 'a live link has no status note');
  assert.ok(urls.length > 0 && urls.every((u) => u.startsWith('/api/portal/portals') && !u.includes('tok123')), 'no request carries the link: ' + urls.join(' '));
  assert.ok(allNodes(qr).every((n) => n.tag !== 'img' && n.tag !== 'iframe'));
  assert.match(text(find(b.root, '.pu-rotate-note')), /^Old QR codes stop working after Update link\.$/);
});
test('QR code: Download SVG and Download PNG save public-link-<campaign-slug> files', async () => {
  const b = await openCampaign();
  const spy = spyDownloads(b);
  click(buttonsWithText(qrOf(b), /^Download SVG$/)[0]);
  assert.equal(spy.made.at(-1).getAttribute('download'), 'public-link-open-day-swag.svg');
  assert.equal(spy.blobs.at(-1).type, 'image/svg+xml');
  assert.match(spy.blobs.at(-1).parts[0], /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+"/);
  click(buttonsWithText(qrOf(b), /^Download PNG$/)[0]);
  assert.equal(spy.made.at(-1).getAttribute('download'), 'public-link-open-day-swag.png');
  assert.equal(spy.blobs.at(-1).type, 'image/png');
  assert.ok(spy.draws.rects > 100, 'modules drawn on the canvas');
});
test('QR code: Update link replaces the QR code at once', async () => {
  let link = '/redeem/?open=tok123';
  const b = await openCampaign({ routes: { detail: () => J(DETAIL_BODY({ portal: { ...CAMP, openLink: link } })), rotateOpenToken: () => { link = '/redeem/?open=brandnewtoken987654'; return J({ ok: true }); } } });
  const before = pathOf(b);
  click(buttonsWithText(b.root, /Update link/)[0]); await flush();
  assert.equal(qrOf(b).getAttribute('data-qr-link'), 'https://app.example.com/redeem/?open=brandnewtoken987654');
  assert.notEqual(pathOf(b), before);
  assert.match(text(find(b.root, '[data-state="message"]')), /old QR codes no longer work/);
});
test('QR code: draft and paused links are greyed with what scanning does; a closed link has none', async () => {
  const want = { DRAFT: /Draft: the link is not live yet/, PAUSED: /Paused: scanning shows a paused page/ };
  for (const st of Object.keys(want)) {
    const b = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status: st } }) });
    assert.ok(qrOf(b).hasClass('pu-qr-off'), st);
    assert.match(text(find(qrOf(b), '.pu-qr-note')), want[st]);
  }
  const closed = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'CLOSED' } }) });
  assert.equal(qrOf(closed), null);
  const none = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, openLink: undefined } }) });
  assert.equal(qrOf(none), null);
});
test('QR code sits to the right of the link row and buttons, above the counters; the stylesheet stacks it under the buttons on phones', async () => {
  const b = await openCampaign();
  const top = find(b.root, '.pu-top');
  assert.deepEqual(top.children.map((c) => c.className.split(' ')[0]), ['pu-top-main', 'pu-qr']);
  assert.ok(find(top.children[0], '.pu-link') && find(top.children[0], '.footbar'));
  const body = top.parentNode.children;
  assert.ok(body.indexOf(top) < body.indexOf(find(b.root, '.pu-counters').parentNode));
  const css = readFileSync(new URL('../product-showcase/public/portal/dashboard/tabs.css', import.meta.url), 'utf8');
  assert.match(css, /@media\(max-width:700px\)\{#puRoot \.pu-top\{flex-direction:column/);
  assert.match(css, /#puRoot \.pu-qr\{[^}]*display:flex/);
  assert.deepEqual(find(top.children[1], '.pu-qr-side').children.map((c) => c.className.split(' ').pop()), ['pu-qr-hint', 'pu-qr-dl']);
});

// ---------- one status colour system for the whole client Portal ----------
test('status colours: every status word used in the Portal maps to exactly one of the five classes, as specified', async () => {
  const { readFileSync: rf } = await import('node:fs');
  const sb = vm.createContext({ window: null });
  sb.window = sb;
  vm.runInContext(rf(new URL('../product-showcase/public/portal/dashboard/status-colours.js', import.meta.url), 'utf8'), sb);
  const S = sb.CyndiStatus;
  const SPEC = {
    'st-action': ['Action needed', 'Final price ready', 'Mockups to review', 'Shortlist to submit', 'Not sent', 'Waiting for your approval'],
    'st-cyndi': ['Pending Cyndi', 'Pricing pending', 'Price questioned', 'In production', 'Shipped', 'In transit'],
    'st-done': ['Delivered', 'Completed', 'Approved', 'Price accepted', 'Received', 'Live', 'Ordered'],
    'st-idle': ['Waiting for recipient', 'Not ordered yet', 'Draft', 'Paused', 'Closed', 'Cancelled', 'Rejected', 'Expired', 'Revoked'],
    'st-error': ['Not delivered', 'Send failed', 'Out of stock'],
  };
  const seen = {};
  for (const [cls, words] of Object.entries(SPEC)) for (const w of words) { assert.equal(S.statusClass(w), cls, w); assert.ok(!seen[w.toLowerCase()], 'listed once: ' + w); seen[w.toLowerCase()] = 1; }
  // no word is registered under two classes
  const all = Object.values(S.words).flat();
  assert.equal(new Set(all).size, all.length, 'a word belongs to one class only');
  assert.deepEqual(['action', 'cyndi', 'wait', 'ok', 'done', 'grey', 'closed', 'error'].map((t) => S.toneClass(t)), ['st-action', 'st-cyndi', 'st-cyndi', 'st-done', 'st-done', 'st-idle', 'st-idle', 'st-error']);
  assert.equal(S.tileClass('Received'), 'st-cyndi'); assert.equal(S.tileClass('Units used'), '');
  // the stylesheet defines the five classes with the approved colours; no status pill keeps an old class
  const css = rf(new URL('../product-showcase/public/portal/dashboard/tabs.css', import.meta.url), 'utf8');
  for (const [c, tx, bg, bd] of [['action', '#A15C00', '#FFF4DE', '#F5D8A8'], ['cyndi', '#2F5BEA', '#E8EEFF', '#C7D4FB'], ['done', '#1E7B34', '#E6F4EA', '#B7DFC3'], ['idle', '#4B5563', '#F1F2F4', '#E2E5EA'], ['error', '#B42318', '#FDECEC', '#F4C7C3']]) {
    assert.ok(css.includes(`--st-${c}-tx:${tx}`) && css.includes(`--st-${c}-bg:${bg}`) && css.includes(`--st-${c}-bd:${bd}`), c);
    assert.match(css, new RegExp('\\.st-' + c + '\\{color:var\\(--st-' + c + '-tx\\)'));
  }
  const dir = new URL('../product-showcase/public/portal/dashboard/', import.meta.url);
  for (const f of ['shipping-tab.js', 'personal-links-tab.js', 'public-link-tab.js', 'project-views.js', 'mockups-tab.js', 'team-tab.js']) {
    const code = rf(new URL(f, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/['" ]pill (ok|wait|orange|green|tb-muted|tb-warn|ps-pill-[a-z]+)\b/.test(code) && !/ps-pill-/.test(code), f + ': no status pill with an old class');
  }
  const page = rf(new URL('index.html', dir), 'utf8');
  assert.ok(page.indexOf('status-colours.js') > 0 && page.indexOf('status-colours.js') < page.indexOf('tabs-common.js'));
});

test('inline errors: blur marks a field, Next marks every bad field of the step and focuses the first, fixing clears', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  const name = find(b.root, '#pu-f-name');
  assert.equal(b.root.querySelectorAll('.field-err').length, 0, 'fresh form: no red');
  assert.equal(b.root.querySelectorAll('[aria-invalid="true"]').length, 0);
  fire(name, 'blur');
  assert.match(text(find(b.root, '.field-err')), /^Enter a name for this public link\.$/, 'leaving an empty name marks it');
  assert.equal(name.getAttribute('aria-invalid'), 'true');
  assert.equal(find(b.root, '.field-err').getAttribute('role'), 'alert');
  name.value = 'A'; fire(name, 'input');
  assert.equal(b.root.querySelectorAll('.field-err').length, 0, 'typing a valid value clears it at once');
  fillBasics(b); click(next(b)); await flush();
  addProduct(b);
  setValue(find(b.root, '[data-max="p1"]'), '0');
  setValue(find(b.root, '#pu-f-totalUnits'), '1.5');
  setValue(find(b.root, '#pu-f-perOrder'), '101');
  assert.equal(b.root.querySelectorAll('.field-err').length, 3, 'each changed number control is marked');
  setValue(find(b.root, '#pu-f-perOrder'), '');
  setValue(find(b.root, '#pu-f-perOrder'), '5');
  setValue(find(b.root, '[data-max="p1"]'), '');
  setValue(find(b.root, '#pu-f-totalUnits'), '');
  assert.equal(b.root.querySelectorAll('.field-err').length, 0);
  setValue(find(b.root, '#pu-f-totalOrders'), 'x1');
  setValue(find(b.root, '#pu-f-perOrder'), '0');
  setValue(find(b.root, '[data-max="p1"]'), '20000');
  click(next(b)); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="1"]'), 'does not advance');
  assert.ok(b.doc.activeElement === find(b.root, '[data-max="p1"]'), 'focus on the first bad field');
  assert.match(text(find(b.root, '.cf-maxslot .field-err')), /^Enter a whole number from 1 to 10,000, or leave empty for no limit\.$/);
  assert.match(text(find(b.root, '#pu-f-perOrder').parentNode), /Enter a whole number from 1 to 100\./);
  setValue(find(b.root, '[data-max="p1"]'), '3'); setValue(find(b.root, '#pu-f-perOrder'), '4'); setValue(find(b.root, '#pu-f-totalOrders'), '');
  assert.equal(b.root.querySelectorAll('.field-err').length, 0);
  click(next(b)); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="2"]'));
});
test('inline errors: Save on the review step is enabled; a server error naming a field on another step goes there and marks it', async () => {
  const b = await open({ routes: { createPortal: () => J({ error: 'Short text: at most 1000 characters (you entered 1001).', code: 'TOO_LONG', field: 'customDescription' }, 400) } });
  click(b.newBtn); await flush();
  fillBasics(b); click(next(b)); await flush(); addProduct(b); click(next(b)); await flush();
  assert.equal(find(b.root, '.cf-save').disabled, false);
  click(find(b.root, '.cf-save')); await flush();
  assert.ok(find(b.root, '.ps-step.ps-current[data-step="0"]'));
  const e = find(b.root, '#pu-f-desc').parentNode.querySelector('.field-err');
  assert.match(text(e), /^Short text: at most 1000/);
  assert.equal(find(b.root, '#pu-f-desc').getAttribute('aria-invalid'), 'true');
  assert.ok(b.doc.activeElement === find(b.root, '#pu-f-desc'));
  const d = find(b.root, '#pu-f-desc'); d.value = 'short'; fire(d, 'input');
  assert.equal(b.root.querySelectorAll('.field-err').length, 0, 'editing the field clears the server message');
  assert.equal(find(b.root, '.np-error').hasAttribute('hidden'), true, 'the general error area stays empty');
});
test('preview: buttons on draft, live and paused; Open preview makes a link on the server and opens a new tab; Send me a preview posts only the id', async () => {
  const win = { location: { href: '' }, opener: {}, close() {} };
  const link = `/redeem/?preview=${'b2'.repeat(32)}`;
  const draft = await openCampaign({ popup: win, listBody: LIST_BODY({ portals: [{ ...CAMP, status: 'DRAFT' }] }),
    detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'DRAFT' }, memberEmail: 'me@example.test' }),
    routes: { issuePreview: () => J({ ok: true, previewLink: link }), sendPreview: () => J({ ok: true, sent: true, sentTo: 'me@example.test' }) } });
  assert.match(text(find(draft.root, '[data-state="preview-hint"]')), /e-mail it to yourself \(me@example\.test\)\. Nothing is ordered and no recipient is e-mailed\. When it looks right, click Activate\./);
  click(buttonsWithText(draft.root, /^Open preview/)[0]); await flush();
  assert.deepEqual(posts(draft, 'issuePreview').map((c) => c.body), [{ action: 'issuePreview', portalId: 'PT-9' }]);
  assert.equal(win.location.href, `https://app.example.com${link}`);
  assert.equal(win.opener, null);
  click(buttonsWithText(draft.root, /^Send me a preview$/)[0]); await flush();
  assert.deepEqual(posts(draft, 'sendPreview').map((c) => c.body), [{ action: 'sendPreview', portalId: 'PT-9' }]);
  assert.match(text(find(draft.root, '[data-state="message"]')), /sent to me@example\.test/);
  for (const status of ['ACTIVE', 'PAUSED']) {
    const b = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status } }) });
    assert.equal(buttonsWithText(b.root, /^Open preview/).length, 1, status);
    assert.equal(find(b.root, '[data-state="preview-hint"]'), null, 'the hint is for a draft only');
  }
  const closed = await openCampaign({ detailBody: DETAIL_BODY({ portal: { ...CAMP, status: 'CLOSED' } }) });
  assert.equal(buttonsWithText(closed.root, /preview/i).length, 0);
});
test('the public link form has no e-mail preview: Summary stays on Basics', async () => {
  const b = await open();
  click(b.newBtn); await flush();
  assert.ok(find(b.root, '.cf-sum'));
  assert.equal(buttonsWithText(b.root, /Preview e-mail/).length, 0);
  assert.equal(find(b.root, '.cf-mailframe'), null);
});
