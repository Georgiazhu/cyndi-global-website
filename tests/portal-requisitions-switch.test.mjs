// The Requisitions page shows ONE section at a time (Shipping orders | Personal links | Public link) behind a tab bar (requisitions-switch.js):
// switching, deep link ?sub=, back/forward, the choice remembered in localStorage, the default (first section with an amber count), the badge
// text from the counts the tab scripts already loaded, ARIA, keyboard arrows, and no HTML built from server values.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/portal-requisitions-switch.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { boot, click, fire, src } from './helpers/tabs-dom-stub.mjs';
const SUBS = ['shipping', 'personal', 'public'];
const PAGE = readFileSync(new URL('../product-showcase/public/portal/dashboard/index.html', import.meta.url), 'utf8');
function setup({ search = '', store = {}, puPending = [], plPending = [] } = {}) {
  const href = { v: 'https://app.example.com/portal/dashboard/' + search };
  const location = { get href() { return href.v; }, get search() { return new URL(href.v).search; }, pathname: '/portal/dashboard/', replace() {} };
  const pushes = [], replaces = [];
  const history = {
    pushState(_s, _t, u) { pushes.push(u); href.v = 'https://app.example.com' + u; },
    replaceState(_s, _t, u) { replaces.push(u); href.v = 'https://app.example.com' + u; },
  };
  const localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  const observers = [];
  class MO { constructor(fn) { this.fn = fn; observers.push(this); } observe() {} }
  const listeners = {};
  const b = boot({ page: 'portal', files: [], globals: { location, history, localStorage, MutationObserver: MO, addEventListener: (t, f) => { listeners[t] = f; } } });
  const doc = b.doc;
  const view = doc.createElement('section'); view.setAttribute('id', 'view-portals'); view.className = 'view active';
  const bar = doc.createElement('div'); bar.setAttribute('id', 'reqTabs'); bar.setAttribute('role', 'tablist'); view.appendChild(bar);
  for (const s of SUBS) {
    const t = doc.createElement('button'); t.setAttribute('id', 'reqTab-' + s); t.setAttribute('role', 'tab'); t.setAttribute('aria-controls', 'sec-' + s); t.setAttribute('aria-selected', 'false'); t.className = 'ps-tab';
    t.appendChild(doc.createTextNode(s + ' '));
    const badge = doc.createElement('span'); badge.className = 'ps-count req-badge hidden'; t.appendChild(badge); bar.appendChild(t);
    const p = doc.createElement('div'); p.setAttribute('id', 'sec-' + s); p.setAttribute('role', 'tabpanel'); p.className = 'req-sec' + (s === 'shipping' ? '' : ' hidden'); view.appendChild(p);
  }
  for (const id of ['plRoot', 'puRoot']) { const r = doc.createElement('div'); r.setAttribute('id', id); view.appendChild(r); }
  doc.body.appendChild(view);
  b.sandbox.CyndiPortalPublicLink = { state: { data: puPending === null ? null : { portals: [{ id: 'PT-1', type: 'OPEN_PORTAL', pendingCount: puPending[0] || 0 }, { id: 'PT-2', type: 'PERSONAL_LINK', pendingCount: 9 }, { id: 'PT-3', type: 'OPEN_PORTAL', pendingCount: puPending[1] || 0 }] } } };
  b.sandbox.CyndiPortalPersonalLinks = { state: { data: { portals: [{ id: 'PT-2', type: 'PERSONAL_LINK' }, { id: 'PT-1', type: 'OPEN_PORTAL' }], pending: plPending.map((o) => ({ portalId: 'PT-2', ...o })).concat(plPending.map(() => ({ portalId: 'PT-1' }))) } } };
  const run = () => vm.runInContext(src('portal/dashboard/requisitions-switch.js'), b.sandbox, { filename: 'requisitions-switch.js' });
  const tab = (s) => doc.getElementById('reqTab-' + s), panel = (s) => doc.getElementById('sec-' + s);
  const visible = () => SUBS.filter((s) => !panel(s).hasClass('hidden'));
  const badge = (s) => tab(s).querySelector('.req-badge');
  const dataArrived = () => observers.forEach((o) => o.fn());
  return { b, view, run, tab, panel, visible, badge, href, pushes, replaces, store, listeners, dataArrived, observers, doc };
}
test('markup: the tab bar is first, in the order Shipping orders, Personal links, Public link, with ARIA wiring; the headings, explanations and New buttons stay in their sections', () => {
  const bar = PAGE.indexOf('id="reqTabs"');
  assert.ok(bar > PAGE.indexOf('id="view-portals"') && bar < PAGE.indexOf('id="sec-shipping"'));
  assert.match(PAGE, /id="reqTabs" role="tablist"/);
  const labels = [...PAGE.matchAll(/<button[^>]*role="tab"[^>]*data-sub="(\w+)"[^>]*>([^<]+?) <span/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(labels, [['shipping', 'Shipping orders'], ['personal', 'Personal links'], ['public', 'Public link']]);
  for (const s of SUBS) {
    assert.match(PAGE, new RegExp(`id="reqTab-${s}"[^>]*aria-controls="sec-${s}"`));
    assert.match(PAGE, new RegExp(`id="sec-${s}" role="tabpanel" aria-labelledby="reqTab-${s}"`));
  }
  assert.match(PAGE, /class="req-sec hidden" id="sec-personal"/);
  assert.match(PAGE, /class="req-sec hidden" id="sec-public"/);
  for (const id of ['shipRoot', 'plRoot', 'puRoot', 'shipNewBtn', 'plNewBtn', 'puNewBtn']) assert.ok(PAGE.includes(`id="${id}"`), id);
  assert.ok(PAGE.indexOf('requisitions-switch.js') > PAGE.indexOf('public-link-tab.js'));
  assert.match(PAGE, /\.req-subnav\{[^}]*overflow-x:auto/, 'the bar scrolls sideways on a narrow screen');
  assert.match(PAGE, /class="req-sec" id="sec-shipping"/, 'Shipping orders is the section shown before the script runs');
});
test('only one section is visible at a time; clicking switches, sets aria-selected and a roving tabindex', () => {
  const t = setup(); t.run();
  assert.deepEqual(t.visible(), ['shipping']);
  click(t.tab('public'));
  assert.deepEqual(t.visible(), ['public']);
  assert.equal(t.tab('public').getAttribute('aria-selected'), 'true');
  assert.equal(t.tab('shipping').getAttribute('aria-selected'), 'false');
  assert.equal(t.tab('public').getAttribute('tabindex'), '0');
  assert.equal(t.tab('shipping').getAttribute('tabindex'), '-1');
  assert.ok(t.tab('public').hasClass('on') && !t.tab('shipping').hasClass('on'));
  click(t.tab('personal'));
  assert.deepEqual(t.visible(), ['personal']);
});
test('arrow keys, Home and End move between the tabs and focus the new one', () => {
  const t = setup(); t.run();
  fire(t.tab('shipping'), 'keydown', { key: 'ArrowRight' });
  assert.deepEqual(t.visible(), ['personal']); assert.equal(t.doc.activeElement, t.tab('personal'));
  fire(t.tab('personal'), 'keydown', { key: 'End' });
  assert.deepEqual(t.visible(), ['public']);
  fire(t.tab('public'), 'keydown', { key: 'ArrowRight' });
  assert.deepEqual(t.visible(), ['shipping'], 'wraps around');
  fire(t.tab('shipping'), 'keydown', { key: 'ArrowLeft' });
  assert.deepEqual(t.visible(), ['public']);
  fire(t.tab('public'), 'keydown', { key: 'Home' });
  assert.deepEqual(t.visible(), ['shipping']);
  let prevented = false; fire(t.tab('shipping'), 'keydown', { key: 'a', preventDefault() { prevented = true; } });
  assert.equal(prevented, false); assert.deepEqual(t.visible(), ['shipping']);
});
test('deep link ?sub= opens that section; an unknown value opens the default; ?view=requisitions alone opens the default', () => {
  for (const s of SUBS) { const t = setup({ search: `?view=requisitions&sub=${s}` }); t.run(); assert.deepEqual(t.visible(), [s], s); }
  const bad = setup({ search: '?view=requisitions&sub=nope' }); bad.run(); assert.deepEqual(bad.visible(), ['shipping']);
  const plain = setup({ search: '?view=requisitions' }); plain.run(); assert.deepEqual(plain.visible(), ['shipping']);
  assert.match(plain.href.v, /sub=shipping/, 'the address now names the section');
});
test('a click adds a history entry with ?sub= and remembers the choice; back/forward (popstate) follows the address without a new entry', () => {
  const t = setup({ search: '?view=requisitions' }); t.run();
  click(t.tab('public'));
  assert.equal(t.pushes.length, 1); assert.match(t.pushes[0], /view=requisitions/); assert.match(t.pushes[0], /sub=public/);
  assert.equal(t.store['cyndi.req.sub'], 'public');
  click(t.tab('personal')); assert.equal(t.pushes.length, 2);
  t.href.v = 'https://app.example.com/portal/dashboard/?view=requisitions&sub=public'; t.listeners.popstate();
  assert.deepEqual(t.visible(), ['public']); assert.equal(t.pushes.length, 2, 'back does not push');
  assert.equal(t.store['cyndi.req.sub'], 'personal', 'back does not rewrite the remembered choice');
});
test('the remembered choice is restored; the address wins over it; a bad stored value is ignored', () => {
  const a = setup({ search: '?view=requisitions', store: { 'cyndi.req.sub': 'personal' } }); a.run();
  assert.deepEqual(a.visible(), ['personal']); assert.match(a.href.v, /sub=personal/);
  const b = setup({ search: '?view=requisitions&sub=public', store: { 'cyndi.req.sub': 'personal' } }); b.run();
  assert.deepEqual(b.visible(), ['public']);
  const c = setup({ search: '?view=requisitions', store: { 'cyndi.req.sub': '<img src=x>' } }); c.run();
  assert.deepEqual(c.visible(), ['shipping']);
});
test('re-entering the page (the view turns active again) restores the remembered section', () => {
  const t = setup({ search: '?view=requisitions' }); t.run();
  click(t.tab('public'));
  t.view.classList.remove('active'); t.href.v = 'https://app.example.com/portal/dashboard/?view=projects';
  t.view.classList.add('active'); t.href.v = 'https://app.example.com/portal/dashboard/?view=requisitions';
  t.observers.forEach((o) => o.fn());
  assert.deepEqual(t.visible(), ['public']);
});
test('each tab has exactly one New button, in the page header; the tab scripts draw none', () => {
  for (const [id, label] of [['shipNewBtn', 'New shipping order'], ['plNewBtn', 'New personal links campaign'], ['puNewBtn', 'New public link campaign']]) {
    assert.equal(PAGE.split(`id="${id}"`).length - 1, 1, id);
    assert.ok(PAGE.includes(`>+ ${label}</button>`), label);
  }
  assert.equal((PAGE.match(/>\+ New [^<]*<\/button>/g) || []).length, 3);
  for (const f of ['shipping-tab.js', 'personal-links-tab.js', 'public-link-tab.js']) assert.ok(!/btn\((T\.newCampaign|'New shipping order')/.test(src('portal/dashboard/' + f)), f);
});
test('badge: Personal links also counts invitations not delivered, from open personal campaigns only', () => {
  const t = setup({ puPending: [0], plPending: [{}] }); t.run();
  t.b.sandbox.CyndiPortalPersonalLinks.state.data.portals = [{ id: 'PT-2', type: 'PERSONAL_LINK', failedCount: 2 }, { id: 'PT-9', type: 'PERSONAL_LINK', status: 'CLOSED', failedCount: 5 }, { id: 'PT-1', type: 'OPEN_PORTAL', failedCount: 7 }];
  t.dataArrived();
  assert.equal(t.badge('personal').textContent, '3');
});
test('badges: Public link shows requests waiting for approval (personal-link rows excluded), Personal links the waiting requests, Shipping orders none; zero hides the badge', () => {
  const t = setup({ puPending: [2, 3], plPending: [{}, {}, {}, {}] }); t.run();
  assert.equal(t.badge('public').textContent, '5'); assert.ok(!t.badge('public').hasClass('hidden'));
  assert.equal(t.badge('personal').textContent, '4'); assert.ok(!t.badge('personal').hasClass('hidden'));
  assert.equal(t.badge('shipping').textContent, ''); assert.ok(t.badge('shipping').hasClass('hidden'));
  const z = setup({ puPending: [0, 0], plPending: [] }); z.run();
  for (const s of SUBS) assert.ok(z.badge(s).hasClass('hidden') && z.badge(s).textContent === '', s);
  const none = setup({ puPending: null }); none.run();
  assert.ok(none.badge('public').hasClass('hidden'), 'data not loaded yet: no badge');
});
test('default selection: the first section with a count (Personal before Public), else Shipping orders; it settles once the data arrives, and never overrides a choice', () => {
  const both = setup({ search: '?view=requisitions', puPending: [1], plPending: [{}] }); both.run();
  assert.deepEqual(both.visible(), ['personal']);
  const onlyPu = setup({ search: '?view=requisitions', puPending: [2] }); onlyPu.run();
  assert.deepEqual(onlyPu.visible(), ['public']);
  const none = setup({ search: '?view=requisitions' }); none.run();
  assert.deepEqual(none.visible(), ['shipping']);
  // the data arrives after the page opened
  const late = setup({ search: '?view=requisitions', puPending: [] }); late.run();
  assert.deepEqual(late.visible(), ['shipping']);
  late.b.sandbox.CyndiPortalPublicLink.state.data.portals[0].pendingCount = 3; late.dataArrived();
  assert.deepEqual(late.visible(), ['public']); assert.equal(late.badge('public').textContent, '3');
  assert.equal(late.store['cyndi.req.sub'], undefined, 'a default is not stored as a choice');
  // after a click the data no longer moves the page
  const chosen = setup({ search: '?view=requisitions', puPending: [] }); chosen.run();
  click(chosen.tab('shipping'));
  chosen.b.sandbox.CyndiPortalPublicLink.state.data.portals[0].pendingCount = 3; chosen.dataArrived();
  assert.deepEqual(chosen.visible(), ['shipping']);
  // an address that names a section is not moved either
  const linked = setup({ search: '?view=requisitions&sub=shipping', puPending: [] }); linked.run();
  linked.b.sandbox.CyndiPortalPublicLink.state.data.portals[0].pendingCount = 3; linked.dataArrived();
  assert.deepEqual(linked.visible(), ['shipping']);
});
test('static: no innerHTML or inline handlers; the script reads server numbers as text; the sub-navigation reuses the .ps-tabs / .ps-tab style', () => {
  const code = src('portal/dashboard/requisitions-switch.js').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(code));
  assert.ok(!/\.on(click|keydown)\s*=[^=]|setAttribute\(\s*'on/i.test(code));
  assert.match(code, /textContent/);
  assert.match(PAGE, /<div class="ps-tabs" id="reqTabs"/);
  assert.match(PAGE, /class="ps-tab" role="tab" id="reqTab-shipping"/);
  const css = readFileSync(new URL('../product-showcase/public/portal/dashboard/tabs.css', import.meta.url), 'utf8');
  assert.ok(css.includes('.ps-tabs{') && css.includes('.ps-tab.on{'));
  assert.match(PAGE, /\.req-badge\{?[^}]*--st-action-bg/, 'the badge is orange');
  // leaving the screen drops ?sub from the address
  assert.match(PAGE, /if\(v!=='portals'\)u\.searchParams\.delete\('sub'\)/);
});
test('Requisitions and Inventory are top-level pages: no Back to Projects bar; the project order form keeps its own', () => {
  const section = (id) => { const i = PAGE.indexOf(`id="${id}"`); const j = PAGE.indexOf('<section', i + 1); return PAGE.slice(i, j < 0 ? undefined : j); };
  assert.ok(!/Back to Projects|class="backbar"/.test(section('view-portals')));
  assert.ok(!/Back to Projects|class="backbar"/.test(section('view-inventory')));
  assert.ok(/Back to Projects/.test(section('view-orderform')));
});

test('a tab click opens its list even when already selected, without resetting another tab', () => {
  const t = setup(), w = t.b.sandbox;
  const api = mode => ({ state: { mode }, showList() { this.state.mode = 'list'; } });
  w.CyndiPortalPublicLink = api('campaign');
  w.CyndiPortalPersonalLinks = api('campaign');
  w.CyndiPortalShipping = api('detail');
  t.run();
  click(t.tab('public'));
  assert.equal(w.CyndiPortalPublicLink.state.mode, 'list');
  assert.equal(w.CyndiPortalPersonalLinks.state.mode, 'campaign');
  w.CyndiPortalPublicLink.state.mode = 'campaign';
  click(t.tab('public'));
  assert.equal(w.CyndiPortalPublicLink.state.mode, 'list');
  click(t.tab('personal'));
  assert.equal(w.CyndiPortalPersonalLinks.state.mode, 'list');
  click(t.tab('shipping'));
  assert.equal(w.CyndiPortalShipping.state.mode, 'list');
  w.CyndiPortalShipping.state = { mode:'wizard', step:2 };
  w.confirm = () => false;
  click(t.tab('shipping'));
  assert.equal(w.CyndiPortalShipping.state.mode, 'wizard');
});
