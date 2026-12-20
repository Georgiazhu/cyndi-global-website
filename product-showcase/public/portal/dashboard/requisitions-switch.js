/* Requisitions sub-navigation: Shipping orders | Personal links | Public link. One section is visible at a time.
 * The three tab scripts stay self-contained (shipRoot / plRoot / puRoot); this file only shows one section and reads the badge counts
 * from the data those scripts already loaded (no extra request).
 *   ?view=requisitions&sub=shipping|personal|public  deep link; back/forward move between sections
 *   localStorage 'cyndi.req.sub'                      the last choice of this browser
 * Default (nothing in the address, nothing stored): the first section with a count, else Shipping orders.
 * Counts are shown as text with textContent; no HTML is built from server values. */
(function () {
  'use strict';
  var doc = document, win = window;
  var KEY = 'cyndi.req.sub';
  var SUBS = ['shipping', 'personal', 'public'];
  var view = doc.getElementById('view-portals');
  var tabsEl = doc.getElementById('reqTabs');
  if (!view || !tabsEl) return;
  var tabs = {}, panels = {}, badges = {};
  SUBS.forEach(function (s) {
    tabs[s] = doc.getElementById('reqTab-' + s);
    panels[s] = doc.getElementById('sec-' + s);
    badges[s] = tabs[s] && tabs[s].querySelector('.req-badge');
  });
  var current = '', auto = false;

  function valid(s) { return SUBS.indexOf(s) >= 0; }
  function n(v) { var x = Number(v); return isFinite(x) && x > 0 ? Math.floor(x) : 0; }
  function stored() { try { var v = win.localStorage && win.localStorage.getItem(KEY); return valid(v) ? v : ''; } catch (e) { return ''; } }
  function store(s) { try { if (win.localStorage) win.localStorage.setItem(KEY, s); } catch (e) { /* private mode: not remembered */ } }
  function urlSub() { try { var v = new URLSearchParams(win.location.search).get('sub'); return valid(v) ? v : ''; } catch (e) { return ''; } }

  // Counts from the data the tabs hold: public = requests waiting for approval; personal = requests waiting for approval plus invitations not delivered.
  function counts() {
    var pu = win.CyndiPortalPublicLink, pl = win.CyndiPortalPersonalLinks;
    var puData = pu && pu.state && pu.state.data, plData = pl && pl.state && pl.state.data;
    var pub = 0;
    if (puData && Array.isArray(puData.portals)) puData.portals.forEach(function (p) { if (p && p.type !== 'PERSONAL_LINK') pub += n(p.pendingCount); });
    var per = 0;
    if (plData && Array.isArray(plData.pending)) {
      var personalIds = {};
      (Array.isArray(plData.portals) ? plData.portals : []).forEach(function (p) { if (p && p.type === 'PERSONAL_LINK') personalIds[p.id] = true; });
      plData.pending.forEach(function (o) { if (o && personalIds[o.portalId] === true) per += 1; });
    }
    // Invitations that could not be delivered also need the client's attention (counted per open campaign, from the list payload).
    if (plData && Array.isArray(plData.portals)) plData.portals.forEach(function (p) { if (p && p.type === 'PERSONAL_LINK' && p.status !== 'CLOSED') per += n(p.failedCount); });
    return { shipping: 0, personal: per, public: pub };
  }
  function defaultSub(c) { for (var i = 0; i < SUBS.length; i++) if (c[SUBS[i]] > 0) return SUBS[i]; return 'shipping'; }

  function paintBadges() {
    var c = counts();
    SUBS.forEach(function (s) {
      var b = badges[s]; if (!b) return;
      var k = c[s];
      b.textContent = k > 0 ? String(k) : '';
      b.classList.toggle('hidden', !(k > 0));
      if (k > 0) b.setAttribute('aria-label', k + ' need attention'); else b.removeAttribute('aria-label');
    });
    return c;
  }
  function show(s) {
    current = s;
    SUBS.forEach(function (x) {
      var on = x === s;
      panels[x].classList.toggle('hidden', !on);
      tabs[x].classList.toggle('on', on);
      tabs[x].setAttribute('aria-selected', on ? 'true' : 'false');
      tabs[x].setAttribute('tabindex', on ? '0' : '-1');
    });
  }
  function writeUrl(s, push) {
    try {
      var u = new URL(win.location.href);
      if (u.searchParams.get('sub') === s) return;
      u.searchParams.set('sub', s);
      if (!u.searchParams.get('view')) u.searchParams.set('view', 'requisitions');
      win.history[push ? 'pushState' : 'replaceState'](null, '', u.pathname + u.search + u.hash);
    } catch (e) { /* address bar not available */ }
  }
  // Explicit navigation always targets the list. Leave other tabs' drafts alone.
  function returnToList(s) {
    var api = s === 'public' ? win.CyndiPortalPublicLink : s === 'personal' ? win.CyndiPortalPersonalLinks : win.CyndiPortalShipping;
    if (!api || !api.state || !api.showList) return;
    var st = api.state;
    if (st.mode === 'list' || st.busy) return;
    if (st.mode === 'form' && st.form && st.form.ctl) {
      st.form.ctl.cancel();
      if (st.mode !== 'campaign') return;
    }
    if (st.mode === 'wizard' && (st.step > 1 || Object.values(st.qty || {}).some(Number)) &&
        !win.confirm('Discard this unfinished shipping order?')) return;
    api.showList();
  }
  // choose: how the section was picked. 'user' = click or key (remembered, new history entry); 'url' = address or back/forward; 'auto' = default.
  function select(s, how) {
    if (!valid(s)) s = 'shipping';
    auto = how === 'auto';
    show(s);
    if (how === 'user') { store(s); returnToList(s); }
    writeUrl(s, how === 'user');
  }
  function enter() {
    var c = paintBadges(), u = urlSub(), st = stored();
    if (u) select(u, 'url'); else if (st) select(st, 'url'); else select(defaultSub(c), 'auto');
  }
  function isActive() { return view.classList && view.classList.contains('active'); }

  SUBS.forEach(function (s, i) {
    var t = tabs[s];
    t.addEventListener('click', function () { select(s, 'user'); });
    t.addEventListener('keydown', function (e) {
      var k = e.key, j = k === 'ArrowRight' || k === 'ArrowDown' ? i + 1 : k === 'ArrowLeft' || k === 'ArrowUp' ? i - 1 : k === 'Home' ? 0 : k === 'End' ? SUBS.length - 1 : null;
      if (j === null) return;
      if (e.preventDefault) e.preventDefault();
      j = (j + SUBS.length) % SUBS.length;
      select(SUBS[j], 'user');
      tabs[SUBS[j]].focus();
    });
  });
  win.addEventListener('popstate', function () { if (isActive()) { paintBadges(); var u = urlSub(); show(u || stored() || defaultSub(counts())); auto = false; } });

  // The tab scripts redraw their root after their data arrives: refresh the badges, and settle the default once.
  function onData() {
    var c = paintBadges();
    if (auto && isActive()) { var d = defaultSub(c); if (d !== current) select(d, 'auto'); }
  }
  if (typeof win.MutationObserver === 'function') {
    var mo = new win.MutationObserver(onData);
    ['plRoot', 'puRoot'].forEach(function (id) { var r = doc.getElementById(id); if (r) mo.observe(r, { childList: true }); });
    var vo = new win.MutationObserver(function () { if (isActive()) enter(); });
    vo.observe(view, { attributes: true, attributeFilter: ['class'] });
  }
  win.CyndiRequisitionsSwitch = { select: function (s) { select(s, 'user'); }, counts: counts, refresh: onData, current: function () { return current; } };
  if (isActive()) enter(); else show(stored() || 'shipping');
})();
