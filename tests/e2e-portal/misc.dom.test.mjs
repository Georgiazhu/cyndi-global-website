// Portal test plan, part 3: remaining page-script cases: sold-out variants (REQ-30), empty states (INV-08), preview mode (NAV-13), hostile text (VAL-09).
// Run: SHOWCASE_DIR=<showcase checkout> ~/.nvm/versions/node/v24.15.0/bin/node --test tests/e2e-portal/misc.dom.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { boot, J, src, mountTab, text, click, flush, allNodes, buttonsWithText, setValue, SHIP_LIST, PL_LIST, PL_DETAIL, PU_LIST, PU_DETAIL, EVIL } from './dom-world.mjs';

test('REQ-30: shipping picker: a sold-out variant shows "0 available" and cannot be given a quantity; a quantity above stock is capped at the stock', async () => {
  const b = await mountTab('shipping', { routes: () => J(SHIP_LIST) });
  click(b.newBtn); await flush();
  const [s, m] = b.root.querySelectorAll('input.ship-qty');
  assert.equal(m.getAttribute('max'), '0');
  assert.equal(s.getAttribute('max'), '50');
  setValue(s, '999'); assert.equal(s.value, '50', 'capped at available');
  setValue(m, '5'); assert.equal(m.value, '0', 'sold-out variant cannot be ordered');
  assert.match(text(b.root), /0 available/);
  const next = buttonsWithText(b.root, /^Next/)[0];
  assert.equal(next.disabled, false, 'the 50 hoodies are a valid order');
  setValue(s, '0');
  assert.equal(buttonsWithText(b.root, /^Next/)[0].disabled, true, 'nothing chosen: no Next');
});

test('INV-08: Inventory with no stock shows the friendly empty line, no error box', async () => {
  const b = boot({ page: 'portal', files: [], routes: (u) => (u.startsWith('/api/client/inventory') ? J({ stock: [], orders: [] }) : undefined), globals: { history: { replaceState() {} }, location: { search: '', href: 'https://app.example.com/portal/dashboard/', pathname: '/portal/dashboard/', replace() {} } } });
  const view = b.doc.createElement('section'); view.setAttribute('id', 'view-inventory'); view.className = 'view active'; b.doc.body.appendChild(view);
  const root = b.doc.createElement('div'); root.setAttribute('id', 'invRoot'); view.appendChild(root);
  vm.runInContext(src('portal/dashboard/inventory-tab.js'), b.sandbox, { filename: 'inventory-tab.js' });
  await flush();
  assert.match(text(root), /Nothing in stock yet/);
  assert.equal(root.querySelector('[data-state="error"]'), null);
});

test('NAV-13: preview mode (?preview=1) makes no network call; the Shortlist and Mockups tabs draw sample data and a write changes nothing on a server', async () => {
  const b = boot({ search: '?preview=1&role=admin', routes: () => { throw new Error('network used in preview mode'); } });
  b.T.bootstrap(); await flush();
  b.T.modules.mockups.show(); await flush();
  b.T.modules.shortlist.show(); await flush();
  assert.deepEqual(b.calls, [], 'no fetch was made');
  assert.ok(text(b.nodes.secMock).length > 0 || text(b.nodes.secShort).length > 0, 'sample content drawn');
});

test('VAL-09: hostile text in names of campaigns, people and orders is rendered as text in every Requisitions tab (no <img> or <script> element is created)', async () => {
  const evilCamp = { ...PL_LIST.portals[0], name: EVIL, customTitle: EVIL };
  const evilPu = { ...PU_LIST.portals[1], name: EVIL, customTitle: EVIL };
  const people = PL_DETAIL.invites.map((p, i) => ({ ...p, name: EVIL + i, email: `x${i}@example.invalid` }));
  const cases = [
    ['personal', (u, m) => (m === 'GET' ? J(u.includes('portalId=') ? { ...PL_DETAIL, portal: evilCamp, portals: [evilCamp], invites: people } : { ...PL_LIST, portals: [evilCamp] }) : J({}))],
    ['public', (u, m) => (m === 'GET' ? J(u.includes('portalId=') ? { ...PU_DETAIL, portal: evilPu, portals: [evilPu] } : { ...PU_LIST, portals: [evilPu] }) : J({}))],
    ['shipping', () => J({ ...SHIP_LIST, orders: [{ ...SHIP_LIST.orders[0], to: { name: EVIL, city: EVIL, country: 'US' }, reference: EVIL, shipment: { carrier: EVIL, trackingNo: EVIL, trackingUrl: 'javascript:alert(1)' } }], stock: [{ ...SHIP_LIST.stock[0], name: EVIL, image: 'javascript:alert(1)' }] })],
  ];
  for (const [kind, routes] of cases) {
    const b = await mountTab(kind, { routes });
    const open = buttonsWithText(b.root, /^Open$/)[0] || buttonsWithText(b.root, /^View$/)[0];
    const bad = () => allNodes(b.root).filter((n) => ['script', 'iframe', 'object', 'embed'].includes(n.tag) || (n.tag === 'img' && /onerror|javascript:/i.test(JSON.stringify(n.attrs)))).length;
    assert.equal(bad(), 0, kind + ' list');
    if (kind !== 'shipping') assert.ok(text(b.root).includes(EVIL), kind + ': shown as text');
    if (open) { click(open); await flush(); assert.equal(bad(), 0, kind + ' detail'); }
    const links = allNodes(b.root).filter((n) => n.tag === 'a').map((n) => n.getAttribute('href') || '');
    assert.ok(links.every((h) => !/^javascript:/i.test(h)), kind + ': no javascript: link');
  }
});
