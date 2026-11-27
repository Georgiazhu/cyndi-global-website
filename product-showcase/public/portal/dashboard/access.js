/*
 * Portal access shell (P2). The page asks GET /api/client/me what this account may do and shows only the tabs it
 * has a capability for. The server refuses the same data to everyone else (403 NO_CAPABILITY), so hiding a tab is
 * a convenience, not the control. The Shortlist and Mockups tabs are handled by tabs-common.js, not here.
 *
 *   401                              -> nothing here (the dashboard sends the visitor to the sign-in page)
 *   403 NO_MEMBERSHIP / MEMBER_DISABLED -> /portal/no-access/ (public sign-ups land here: no company, no data)
 *   200                              -> hide Projects / Purchase Orders / Requisitions / Inventory without their capability
 * Any other answer (network error, unexpected body) leaves the page as it is: the server decides, never this file.
 * No innerHTML, no server value is written into the page.
 */
(function () {
  'use strict';
  var TABS = {
    projects: ['shortlist.view'],
    'purchase-orders': ['order.view'],
    requisitions: ['redemption.manage', 'delivery.plan'],
    inventory: ['inventory.view'],
  };
  function has(caps, any) { return any.some(function (c) { return caps.indexOf(c) !== -1; }); }
  fetch('/api/client/me', { cache: 'no-store', credentials: 'same-origin' })
    .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d || {} }; }); })
    .then(function (x) {
      var code = x.data && x.data.code;
      if (x.status === 403 && (code === 'NO_MEMBERSHIP' || code === 'MEMBER_DISABLED')) {
        location.replace('/portal/no-access/' + (code === 'MEMBER_DISABLED' ? '?reason=disabled' : ''));
        return;
      }
      if (x.status !== 200 || !Array.isArray(x.data.capabilities)) return;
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
      Object.keys(TABS).forEach(function (view) {
        var btn = document.querySelector('.mainnav [data-view="' + view + '"]');
        if (!btn) return;
        if (has(caps, TABS[view])) { if (!firstVisible) firstVisible = btn; return; }
        btn.classList.add('hidden');
        btn.setAttribute('aria-hidden', 'true');
        btn.disabled = true;
      });
      // The page opens on Projects; if that tab is gone, open the first tab that is left.
      var active = document.querySelector('.mainnav [data-view].active');
      if (active && active.classList.contains('hidden') && firstVisible) firstVisible.click();
    })
    .catch(function () { /* leave the page as it is */ });
})();
