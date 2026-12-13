// Portal test plan, part 3: UI behaviours of the three Requisitions tab scripts (shipping, personal links, public link) and the Inventory tab,
// run against the real scripts on the DOM stub. Cases: UI-01 UI-02 UI-03 UI-04 UI-05 UI-07 UI-08 UI-12 REQ-15 LNK-03 NAV-11.
// Run: SHOWCASE_DIR=<showcase checkout> ~/.nvm/versions/node/v24.15.0/bin/node --test tests/e2e-portal/ui-requisitions.dom.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { J, mountTab, read, text, click, flush, fire, allNodes, buttonsWithText, SHIP_LIST, SHIP_PREVIEW, shippingToReview, PL_LIST, PL_DETAIL, PU_LIST, PU_DETAIL, headHidden, posts, setValue } from './dom-world.mjs';
const PAGE = read('dashboard/index.html');
const LISTS = { shipping: [SHIP_LIST], personal: [PL_LIST, PL_DETAIL], public: [PU_LIST, PU_DETAIL] };
const routesFor = (kind, extra) => (url, method, body) => {
  if (extra) { const r = extra(url, method, body); if (r) return r; }
  const [list, detail] = LISTS[kind];
  if (method === 'GET') return url.includes('portalId=') ? J(detail) : J(list);
  return J({ ok: true });
};
const mount = (kind, o = {}) => mountTab(kind, { ...o, routes: routesFor(kind, o.extra) });
const newButtons = (root) => buttonsWithText(root, /^\+?\s*New\b/i);
const sectionHtml = (id) => new RegExp(`<section class="view[^"]*" id="${id}">([\\s\\S]*?)</section>`).exec(PAGE)[1];

test('UI-03: exactly one "+ New" button per Requisitions tab in the page markup, shown on the list and hidden on a campaign page and on the form', async () => {
  const sec = sectionHtml('view-portals');
  for (const id of ['shipNewBtn', 'plNewBtn', 'puNewBtn']) assert.equal((sec.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, id);
  assert.equal([...sec.matchAll(/<button[^>]*>\s*\+ New/g)].length, 3, 'one per tab, nothing else starts with "+ New"');
  for (const kind of ['personal', 'public']) {
    const b = await mount(kind);
    assert.equal(headHidden(b), false, kind + ' list shows the header button');
    assert.equal(newButtons(b.root).length, 0, kind + ': no second New button inside the list');
    click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
    assert.equal(headHidden(b), true, kind + ' campaign page hides the header button');
    assert.equal(newButtons(b.root).length, 0, kind + ': no New button on the campaign page');
    fire(b.popHandlers[0] ? b.root : b.root, 'noop'); b.popHandlers.forEach((f) => f());
    await flush();
    assert.equal(headHidden(b), false, kind + ': Back returns to the list with its button');
    click(b.newBtn); await flush();
    assert.equal(headHidden(b), true, kind + ': form hides the header button');
    assert.equal(newButtons(b.root).length, 0, kind + ': no New button inside the form');
  }
  const s = await mount('shipping');
  assert.equal(headHidden(s), false);
  assert.equal(newButtons(s.root).length, 0);
  click(s.newBtn); await flush();
  assert.equal(headHidden(s), true, 'shipping wizard hides the header button');
  assert.equal(newButtons(s.root).length, 0);
});

test('UI-04: the three list buttons are named "New shipping order", "New personal links campaign", "New public link campaign"', () => {
  const sec = sectionHtml('view-portals');
  for (const [id, label] of [['shipNewBtn', 'New shipping order'], ['plNewBtn', 'New personal links campaign'], ['puNewBtn', 'New public link campaign']]) {
    assert.match(sec, new RegExp(`<button[^>]*id="${id}"[^>]*>\\+ ${label}</button>`), id);
  }
});

test('UI-05: no "Back to Projects" bar in the Requisitions or Inventory screens; "Back to campaigns" / "Back to public links" only inside a campaign page', async () => {
  for (const id of ['view-portals', 'view-inventory']) assert.ok(!/Back to Projects|backToProjects/.test(sectionHtml(id)), id);
  assert.ok(/Back to Projects/.test(sectionHtml('view-orderform')), 'the only static back bar belongs to the purchase order form');
  const inv = read('dashboard/inventory-tab.js');
  assert.ok(!/Back to Projects/.test(inv));
  const p = await mount('personal'), u = await mount('public');
  assert.equal(buttonsWithText(p.root, /^Back to/).length, 0);
  assert.equal(buttonsWithText(u.root, /^Back to/).length, 0);
  click(buttonsWithText(p.root, /^Open$/)[0]); click(buttonsWithText(u.root, /^Open$/)[0]); await flush();
  for (const r of [p.root, u.root]) {
    assert.equal(buttonsWithText(r, /^Back to|^Refresh$/).length, 0, 'no back or Refresh button on a campaign page');
    assert.equal(r.querySelectorAll('.req-crumb-link').length, 1, 'the breadcrumb is the way back');
    assert.match(r.querySelector('[data-reload]').textContent, /^\u21bb Updated \d\d:\d\d$/);
    assert.equal(r.querySelector('[data-reload]').getAttribute('aria-label'), 'Reload');
  }
  assert.equal(buttonsWithText(p.root, /Back to Projects/).length + buttonsWithText(u.root, /Back to Projects/).length, 0);
});

test('UI-07: the Open button of a campaign card is the plain style (pl-open / pu-open), not the primary blue', async () => {
  for (const [kind, cls] of [['personal', 'pl-open'], ['public', 'pu-open']]) {
    const b = await mount(kind);
    const open = buttonsWithText(b.root, /^Open$/);
    assert.equal(open.length, 1);
    assert.ok(open[0].hasClass(cls));
    assert.ok(!open[0].hasClass('pl-blue') && !open[0].hasClass('pu-blue'));
  }
  const css = read('dashboard/tabs.css'), page = PAGE;
  assert.match(page, /--accent:\s*#111418/, 'the primary button colour (--accent) is near-black, not blue');
  assert.ok(!/\.pl-open[^{]*\{[^}]*#2563EB/i.test(css) && !/\.pu-open[^{]*\{[^}]*#2563EB/i.test(css), 'no blue rule on the Open buttons');
});

test('UI-08 (markers): campaign card has name, status pill, settings line, progress line and one Open button in an actions cell; long names are text', async () => {
  const long = 'N'.repeat(200);
  for (const [kind, card, name, st, prog] of [['personal', '.pl-card', '.pl-card-name', '.pl-st', '.pl-card-prog'], ['public', '.pu-card', null, null, null]]) {
    const body = kind === 'personal' ? { ...PL_LIST, portals: [{ ...PL_LIST.portals[0], name: long }] } : { ...PU_LIST, portals: [{ ...PU_LIST.portals[1], name: long }] };
    const b = await mountTab(kind, { routes: (u, m) => (m === 'GET' ? J(body) : J({})) });
    const cards = b.root.querySelectorAll(card);
    assert.equal(cards.length, 1);
    const c = cards[0];
    assert.equal(buttonsWithText(c, /^Open$/).length, 1, 'one Open button');
    assert.ok(text(c).includes(long), 'the full name is in the card (CSS truncates, the script does not cut it)');
    if (name) { assert.ok(c.querySelector(name)); assert.ok(c.querySelector(st)); assert.ok(c.querySelector(prog)); }
    assert.match(text(c), /Recipients|Requests/);
  }
  const css = read('dashboard/tabs.css');
  assert.match(css, /\.pl-card-name\s*\{[^}]*(overflow-wrap|word-break|text-overflow|overflow)/, 'long names cannot overflow the card (personal)');
  assert.match(css, /\.pu-card[^{]*\{[^}]*\}/, 'public card styled');
});

test('UI-01: in-page actions (filter chip, Refresh, Copy link, Resend) keep the scroll position and do not scroll to the top (Refresh is now the Reload control)', async () => {
  const people = Array.from({ length: 4 }, (_, k) => ({ id: 'IN-' + k, name: 'P' + k, email: `p${k}@example.invalid`, word: 'Waiting for recipient', linkState: 'sent', emailStatus: 'SENT', emailSentAt: '2026-12-01T09:00:00Z', sendCount: 1, remindCount: 0, redeemed: false, orderId: '', order: null, isTest: false }));
  const detail = { ...PL_DETAIL, invites: people, invitesTotal: 80 };
  const b = await mountTab('personal', { routes: (u, m, body) => (m === 'GET' ? J(u.includes('portalId=') ? detail : PL_LIST) : J({ ok: true, sent: 1, results: [], message: 'ok' })) });
  click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
  // user has scrolled down inside the long page
  b.sandbox.pageYOffset = 700; b.scroll.y = 700; b.scroll.to.length = 0; b.scroll.into = 0;
  const steps = [
    ['filter chip', () => click(b.root.querySelector('[data-filter="notordered"]'))],
    ['Reload', () => click(b.root.querySelector('[data-reload]'))],
    ['Copy link', () => click(buttonsWithText(b.root, /^Copy link$/)[0])],
    ['Resend', () => click(buttonsWithText(b.root, /^Resend$/)[0])],
  ];
  for (const [name, fn] of steps) {
    fn(); await flush();
    assert.equal(b.sandbox.pageYOffset, 700, name + ': page scroll position unchanged');
    assert.equal(b.scroll.into, 0, name + ': scrollIntoView not used for an in-page action');
  }
});
test('UI-01 (paging): changing the recipients page does not move the page', async () => {
  const b = await mountTab('personal', { routes: (u, m) => (m === 'GET' ? J(u.includes('portalId=') ? { ...PL_DETAIL, invitesTotal: 80 } : PL_LIST) : J({ ok: true })) });
  click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
  b.scroll.into = 0;
  const next = buttonsWithText(b.root, /^Next$/)[0];
  assert.ok(next && !next.disabled);
  click(next); await flush();
  assert.equal(b.scroll.into, 0, 'changing page does not scroll the recipients table into view');
  assert.equal(b.sandbox.pageYOffset, 700, 'changing page keeps the page position');
  assert.equal(b.scroll.to.length, 0, 'no scrollTo either');
  for (const f of ['shipping-tab.js', 'personal-links-tab.js', 'public-link-tab.js']) assert.doesNotMatch(read('dashboard/' + f), /goTable/, f + ': no paging scroll flag left');
});
test('UI-02: entering a campaign page or a form scrolls to the top of the tab content (scrollIntoView), once', async () => {
  for (const kind of ['personal', 'public']) {
    const b = await mount(kind);
    b.scroll.into = 0;
    click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
    assert.ok(b.scroll.into >= 1, kind + ': campaign page scrolls into view');
    const before = b.scroll.into;
    click(b.root.querySelector('[data-reload]')); await flush();
    assert.equal(b.scroll.into, before, kind + ': Reload on the same page does not scroll again');
  }
  const s = await mount('shipping');
  s.scroll.into = 0;
  click(s.newBtn); await flush();
  assert.ok(s.scroll.into >= 1, 'shipping wizard scrolls into view');
});

test('LNK-03 / NAV-11: opening a campaign or form pushes ONE history entry; browser Back (popstate) returns to the list', async () => {
  for (const kind of ['personal', 'public', 'shipping']) {
    const b = await mount(kind);
    assert.equal(b.history.pushed.length, 0, kind + ': list pushes nothing');
    if (kind === 'shipping') click(b.newBtn); else click(buttonsWithText(b.root, /^Open$/)[0]);
    await flush();
    assert.equal(b.history.pushed.length, 1, kind + ': one entry for the step');
    assert.equal(headHidden(b), true);
    assert.ok(b.popHandlers.length >= 1, kind + ' listens for popstate');
    b.popHandlers.forEach((f) => f());
    await flush();
    assert.equal(headHidden(b), false, kind + ': first Back reaches the list');
    assert.equal(b.root.querySelector('.req-crumb'), null);
  }
});

test('UI-12 / REQ-15: "Generate shipping order" is disabled with progress text while sending; a double click makes one create request', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const routes = (u, m, body) => {
    if (m === 'GET') return J(SHIP_LIST);
    if (body.action === 'preview') return J(SHIP_PREVIEW);
    return gate.then(() => J({ orderNo: 'RDM-00099', statusWord: 'Pending' }, 201));
  };
  const b = await mountTab('shipping', { routes });
  const go = await shippingToReview(b);
  assert.ok(go, 'review step reached');
  assert.equal(go.disabled, false);
  click(go);
  // a real second click lands on the redrawn button; a disabled button does not fire
  const second = buttonsWithText(b.root, /Creating|Generate shipping order/)[0];
  if (!second.disabled) click(second);
  await flush();
  const mid = buttonsWithText(b.root, /Creating|Generate shipping order/)[0];
  assert.equal(mid.disabled, true, 'disabled while the request is in flight');
  assert.match(mid.textContent, /Creating/);
  assert.equal(posts(b, 'create').length, 1, 'double click sends one request');
  release(); await flush();
});

test('UI-12 (error path): after a failed create the button is enabled again, the page keeps the entered data and shows the server message; a retry reuses the same requestKey', async () => {
  let fail = true;
  const routes = (u, m, body) => {
    if (m === 'GET') return J(SHIP_LIST);
    if (body.action === 'preview') return J(SHIP_PREVIEW);
    return fail ? J({ error: 'Server said no', code: 'X' }, 500) : J({ orderNo: 'RDM-00099', statusWord: 'Pending' }, 201);
  };
  const b = await mountTab('shipping', { routes });
  const go = await shippingToReview(b);
  click(go); await flush();
  const again = buttonsWithText(b.root, /Generate shipping order/)[0];
  assert.ok(again, 'still on the review step');
  assert.equal(again.disabled, false, 're-enabled after the error');
  assert.match(text(b.root), /Server said no/);
  assert.match(text(b.root), /Rita Example/, 'destination data kept');
  fail = false;
  click(again); await flush();
  const keys = posts(b, 'create').map((c) => c.body.requestKey);
  assert.equal(keys.length, 2);
  assert.ok(keys[0] && keys[0] === keys[1], 'same idempotency key on retry');
});
