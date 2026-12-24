/*
 * Portal access shell (P2). The page asks GET /api/client/me what this account may do and shows only the tabs it
 * has a capability for. The server refuses the same data to everyone else (403 NO_CAPABILITY), so hiding a tab is
 * a convenience, not the control. The Shortlist and Mockups tabs are handled by tabs-common.js, not here.
 *
 *   401                              -> nothing here (the dashboard sends the visitor to the sign-in page)
 *   403 NO_MEMBERSHIP / MEMBER_DISABLED -> /portal/no-access/ (public sign-ups land here: no company, no data)
 *   200                              -> hide Projects / Requisitions / Inventory / Team without their capability
 * Any other answer (network error, unexpected body) shows the nav as it is (Team stays hidden): the server decides, never this file.
 *
 * NAV_ITEMS is THE list of the Portal navigation: keys, labels, order and capabilities. The markup in index.html has the same items in
 * the same order, and the Catalog app's PortalNav.jsx (PORTAL_ITEMS) the same list; tests/portal-nav.test.mjs compares all three.
 * MENU_ITEMS is the user menu's list (empty: only Logout, which is always shown).
 * The nav is rendered hidden (.nav-pending) and shown once, after the visibility is decided, so no item appears and then vanishes.
 * No innerHTML, no server value is written into the page.
 */
(function () {
  'use strict';
  var NAV_ITEMS = [
    { key: 'catalog', label: 'Catalog', any: ['catalog.view'] },
    { key: 'projects', label: 'Projects', any: ['shortlist.view'] },
    // The design team's only screen: shown to an approver who has no Projects (the design team); the other roles reach Mockups through a project.
    { key: 'mockups', label: 'Mockups', any: ['mockup.approve'], without: ['shortlist.view'] },
    { key: 'requisitions', label: 'Requisitions', any: ['redemption.manage', 'delivery.plan'] },
    { key: 'inventory', label: 'Inventory', any: ['inventory.view'] },
    { key: 'team', label: 'Team', any: ['users.manage'] },
  ];
  // The user menu (top right) is not part of the navigation: Logout is always there and is its only entry.
  var MENU_ITEMS = [];
  var TABS = {
    projects: ['shortlist.view'],
    mockups: ['mockup.approve'],
    requisitions: ['redemption.manage', 'delivery.plan'],
    inventory: ['inventory.view'],
    team: ['users.manage'],
  };
  if (typeof window !== 'undefined') window.CyndiNav = { items: NAV_ITEMS, menu: MENU_ITEMS };
  function reveal() {
    var nav = document.querySelector('.mainnav nav');
    if (nav) nav.classList.remove('nav-pending');
  }
  function has(caps, any) { return any.some(function (c) { return caps.indexOf(c) !== -1; }); }
  // ONE request for the whole page: tabs-common.js (getMe) and team-tab.js read this same promise instead of asking again.
  var meRaw = fetch('/api/client/me', { cache: 'no-store', credentials: 'same-origin' })
    .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d || {} }; }); });
  if (typeof window !== 'undefined') window.CyndiMeRaw = meRaw;
  meRaw
    .then(function (x) {
      var code = x.data && x.data.code;
      if (x.status === 403 && (code === 'NO_MEMBERSHIP' || code === 'MEMBER_DISABLED')) {
        location.replace('/portal/no-access/' + (code === 'MEMBER_DISABLED' ? '?reason=disabled' : ''));
        return;
      }
      if (x.status !== 200 || !Array.isArray(x.data.capabilities)) { reveal(); return; }
      var caps = x.data.capabilities;
      // Transitional shared login (user-permission-design.md §4.5 step 5): a banner with the end date. textContent only.
      if (x.data.shared && x.data.expiresAt && document.body) {
        var day = String(x.data.expiresAt).slice(0, 10);
        var bar = document.createElement('div');
        bar.setAttribute('role', 'status');
        bar.setAttribute('style', 'background:#FFF4D6;color:#7A5B00;border-bottom:1px solid #E8C96B;padding:8px 24px;font-size:12px');
        bar.textContent = 'This shared login will be switched off on ' + day + '. Please use your personal account (ask your company administrator for an invitation).';
        document.body.insertBefore(bar, document.body.firstChild);
      }
      var firstVisible = null;
      // A designer's work area is Mockups. HRT also has a separate editorial view.
      var mockupsOnly = has(caps, ['mockup.approve']) && !has(caps, ['shortlist.view']);
      if (typeof window !== 'undefined') window.CyndiMockupsOnly = mockupsOnly;
      var cat = document.querySelector('.mainnav [data-nav="catalog"]');
      if (cat && !has(caps, ['catalog.view'])) { cat.classList.add('hidden'); cat.setAttribute('aria-hidden', 'true'); cat.setAttribute('tabindex', '-1'); }
      Object.keys(TABS).forEach(function (view) {
        var btn = document.querySelector('.mainnav [data-view="' + view + '"]');
        if (!btn) return;
        if (has(caps, TABS[view]) && !(view === 'mockups' && !mockupsOnly)) {
          btn.classList.remove('hidden');
          btn.removeAttribute('aria-hidden');
          btn.disabled = false;
          if (!firstVisible) firstVisible = btn;
          return;
        }
        btn.classList.add('hidden');
        btn.setAttribute('aria-hidden', 'true');
        btn.disabled = true;
      });
      MENU_ITEMS.forEach(function (m) {
        var el = document.querySelector('.usermenu [data-menu="' + m.key + '"]');
        if (!el) return;
        var on = has(caps, m.any);
        el.classList.toggle('hidden', !on);
        if (on) el.removeAttribute('aria-hidden'); else el.setAttribute('aria-hidden', 'true');
      });
      // The page opens on Projects; if that tab is gone, open the first tab that is left.
      var active = document.querySelector('.mainnav [data-view].active');
      // Do not replace a requested article URL before project-views resolves the route.
      var insightsRequested = String(x.data.client && x.data.client.code).toUpperCase() === 'HRT'
        && new URLSearchParams(location.search).get('view') === 'insights';
      if (!insightsRequested && active && active.classList.contains('hidden') && firstVisible) firstVisible.click();
      reveal();
    })
    .catch(function () { reveal(); /* leave the page as it is */ });
})();
