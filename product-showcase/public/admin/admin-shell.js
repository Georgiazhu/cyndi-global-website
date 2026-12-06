/*
 * Admin shell: one header with the global navigation on every admin page (plain script, no bundler, one include).
 *
 *   Dashboard | Projects | Catalog | Clients & users | Logistics | Inventory | Settings
 *   (a second-level strip appears for groups with more than one page: Projects, Catalog, Logistics)
 *
 * It replaces the hard-coded header of a page (the first <header> element), keeps [data-admin-auth-slot] so admin-auth.js still puts the
 * signed-in user and "Log out" into it, and marks the active group from location.pathname.
 *
 * Badges: ONE poll, GET /api/admin/dashboard?countOnly=1, at most once per 60 s while the tab is visible (plus one refresh when the tab
 * becomes visible again, never earlier than 60 s after the last request); after a failed poll it waits 120 s. Dashboard badge = items
 * waiting for Cyndi, Projects badge = projects with Action needed, Product requests badge = pending requests. A page that loads the
 * same numbers itself (the Dashboard) sets <body data-as-feeds-badges> and calls CyndiAdminShell.setCounts(counts) instead.
 * Badge text goes in with textContent. With ?preview=1 no request is made.
 *
 * CyndiAdminShell.projectUrl(projectNo, step, extra): the one place that builds a link to a project step. Steps in SHIPPED_STEPS open the project
 * page (project.html); without a step it opens the project on its default step. Mockups and Purchase order have a placeholder tab on the project page
 * that links to the old workbench (workbenchUrl) until their own releases, so no link ever points at a page that does not exist.
 */
(function (global) {
  'use strict';
  var doc = global.document;
  var POLL_MS = 60000, BACKOFF_MS = 120000, MIN_GAP_MS = 60000, ACTION_GAP_MS = 10000;
  var COUNT_URL = '/api/admin/dashboard?countOnly=1';
  var PROJECT_NO_RE = /^PRJ-\d{2}-\d{3,}$/;
  // Steps that have a tab on the project page in this release. Brief, Showcase and Shortlist are worked on in place; Mockups and Purchase order
  // are placeholder tabs that link to the workbench until their own releases.
  var SHIPPED_STEPS = { brief: true, showcase: true, shortlist: true, mockups: true, order: true };
  var WORKBENCH_TAB = { showcase: 'showcase', shortlist: 'shortlist', mockups: 'mockups', order: 'orders' };
  var NAV = [
    { key: 'dashboard', label: 'Dashboard', href: '/admin/', badge: 'total', paths: ['/admin/', '/admin/index.html'] },
    { key: 'projects', label: 'Projects', href: '/admin/projects.html', badge: 'actionProjects',
      paths: ['/admin/projects.html', '/admin/project.html', '/admin/project-workbench.html', '/admin/product-requests.html'],
      sub: [{ label: 'Projects', href: '/admin/projects.html', paths: ['/admin/projects.html', '/admin/project.html', '/admin/project-workbench.html'] },
        { label: 'Product requests', href: '/admin/product-requests.html', badge: 'requests', paths: ['/admin/product-requests.html'] }] },
    { key: 'catalog', label: 'Catalog', href: '/admin/showcase.html', paths: ['/admin/showcase.html', '/admin/products.html'],
      sub: [{ label: 'Client catalogues', href: '/admin/showcase.html', paths: ['/admin/showcase.html'] }, { label: 'Shop products', href: '/admin/products.html', paths: ['/admin/products.html'] }] },
    { key: 'clients', label: 'Clients & users', href: '/admin/users.html', paths: ['/admin/users.html', '/admin/customers.html', '/admin/client-users.html'] },
    { key: 'logistics', label: 'Logistics', href: '/admin/orders.html', paths: ['/admin/orders.html', '/admin/logistics.html'],
      sub: [{ label: 'Orders & shipments', href: '/admin/orders.html', paths: ['/admin/orders.html'] }, { label: 'Tracking records', href: '/admin/logistics.html', paths: ['/admin/logistics.html'] }] },
    { key: 'inventory', label: 'Inventory', href: '/admin/inventory.html', paths: ['/admin/inventory.html'] },
    { key: 'settings', label: 'Settings', href: '/admin/settings.html', paths: ['/admin/settings.html', '/admin/portal-projects.html'] },
  ];
  // The host serves /admin/projects.html as /admin/projects (it redirects the .html form), so both forms are the same page.
  function normPath(p) {
    p = String(p || '').replace(/\.html$/, '');
    return p === '/admin' || p === '/admin/index' ? '/admin/' : p;
  }
  function has(paths, p) { for (var i = 0; i < paths.length; i++) if (normPath(paths[i]) === p) return true; return false; }
  function activeGroup(pathname) {
    var p = normPath(pathname);
    for (var i = 0; i < NAV.length; i++) if (has(NAV[i].paths, p)) return NAV[i];
    return null;
  }
  function activeSub(group, pathname) {
    if (!group || !group.sub) return null;
    var p = normPath(pathname);
    for (var i = 0; i < group.sub.length; i++) if (has(group.sub[i].paths, p)) return group.sub[i];
    return null;
  }
  function projectUrl(projectNo, step, extra) {
    extra = extra || {};
    var no = String(projectNo || '');
    if (!PROJECT_NO_RE.test(no)) return '/admin/projects.html';
    if (!step || SHIPPED_STEPS[step]) {
      var q = ['project=' + encodeURIComponent(no)];
      if (step) q.push('step=' + encodeURIComponent(step));
      if (extra.mockup) q.push('mockup=' + encodeURIComponent(extra.mockup));
      if (extra.order) q.push('order=' + encodeURIComponent(extra.order));
      if (extra.panel) q.push('panel=' + encodeURIComponent(extra.panel));
      return '/admin/project.html?' + q.join('&') + (extra.anchor ? '#' + encodeURIComponent(extra.anchor) : '');
    }
    return workbenchUrl(no, step);
  }
  // The old project page (project-workbench.html): its hash is #project=PRJ-..&tab=showcase|shortlist|mockups|orders.
  function workbenchUrl(projectNo, step) {
    var no = String(projectNo || '');
    if (!PROJECT_NO_RE.test(no)) return '/admin/projects.html';
    var tab = WORKBENCH_TAB[step];
    return '/admin/project-workbench.html#project=' + encodeURIComponent(no) + (tab ? '&tab=' + tab : '');
  }
  function el(tag, attrs, kids) {
    var n = doc.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { if (attrs[k] !== null && attrs[k] !== undefined) n.setAttribute(k, attrs[k]); });
    (kids || []).forEach(function (c) { n.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c); });
    return n;
  }
  var badges = []; // { node, kind }
  var lastCounts = null;
  function mkLink(item, here) {
    var a = el('a', { href: item.href }, [item.label]);
    if (here) { a.className = 'on'; a.setAttribute('aria-current', 'page'); }
    if (item.badge) {
      var b = el('span', { class: 'as-badge', 'aria-hidden': 'true' });
      b.hidden = true;
      a.appendChild(b);
      badges.push({ node: b, link: a, kind: item.badge, label: item.label });
    }
    return a;
  }
  function build() {
    var path = (global.location && global.location.pathname) || '';
    var group = activeGroup(path);
    var sub = activeSub(group, path);
    var nav = el('nav', { class: 'as-nav', 'aria-label': 'Admin' });
    NAV.forEach(function (g) { nav.appendChild(mkLink({ label: g.label, href: g.href, badge: g.badge }, group === g)); });
    var slot = el('div', { class: 'as-auth', 'data-admin-auth-slot': '' });
    var bar = el('div', { class: 'as-bar' }, [el('a', { class: 'as-brand', href: '/admin/' }, ['CYNDI GLOBAL', el('small', null, ['Admin'])]), nav, slot]);
    var head = el('div', { class: 'as-header', role: 'banner' }, [bar]);
    if (group && group.sub) {
      var strip = el('nav', { class: 'as-sub', 'aria-label': group.label });
      group.sub.forEach(function (s) { strip.appendChild(mkLink(s, sub === s)); });
      head.appendChild(strip);
    }
    return head;
  }
  function mount() {
    if (!doc || !doc.body) return null;
    var old = doc.querySelector('header');
    var head = build();
    if (old && old.parentNode) old.parentNode.replaceChild(head, old); else doc.body.insertBefore(head, doc.body.firstChild || null);
    var cls = doc.body.hasAttribute && doc.body.hasAttribute('data-as-page') ? 'as-page' : 'as-legacy';
    if (doc.body.classList && doc.body.classList.add) doc.body.classList.add(cls);
    return head;
  }
  function num(v) { var n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; }
  function setCounts(c) {
    lastCounts = c && typeof c === 'object' ? c : null;
    badges.forEach(function (b) {
      var n = lastCounts ? num(lastCounts[b.kind]) : 0;
      if (n > 0) {
        b.node.textContent = n > 99 ? '99+' : String(n);
        b.node.hidden = false;
        b.link.setAttribute('aria-label', b.label + ', ' + n + (b.kind === 'requests' ? (n === 1 ? ' pending request' : ' pending requests') : b.kind === 'actionProjects' ? (n === 1 ? ' project needs action' : ' projects need action') : (n === 1 ? ' task for Cyndi' : ' tasks for Cyndi')));
      } else {
        b.node.textContent = '';
        b.node.hidden = true;
        b.link.removeAttribute('aria-label');
      }
    });
  }
  // ---- polling (no module-level promise: only a busy flag and the time of the last request) ----
  var busy = false, seq = 0, lastAt = 0, failedLast = false, started = false;
  function now() { return Date.now(); }
  function signedIn() { var A = global.AdminAuth; return !A || typeof A.user !== 'function' || !!A.user(); }
  function refresh(minGap) {
    if (busy || !signedIn() || typeof global.fetch !== 'function') return Promise.resolve();
    if (lastAt && now() - lastAt < (minGap === undefined ? MIN_GAP_MS : minGap)) return Promise.resolve();
    busy = true; lastAt = now();
    var mine = ++seq;
    return global.fetch(COUNT_URL, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok) return null;
      return r.json().catch(function () { return null; });
    }, function () { return null; }).then(function (d) {
      busy = false;
      failedLast = !(d && d.counts);
      if (mine !== seq) return;
      if (d && d.counts) setCounts(d.counts);
    });
  }
  function tick(waited) {
    if (!signedIn() && waited < 60) { global.setTimeout(function () { tick(waited + 1); }, 1000); return; }
    var go = doc.visibilityState === 'hidden' ? Promise.resolve() : refresh(0);
    go.then(function () { global.setTimeout(function () { tick(60); }, failedLast ? BACKOFF_MS : POLL_MS); });
  }
  function start() {
    if (started) return;
    started = true;
    var noPoll = doc.body && doc.body.hasAttribute && doc.body.hasAttribute('data-as-feeds-badges');
    if (noPoll || /(?:^|[?&])preview=1(?:&|$)/.test(String((global.location && global.location.search) || ''))) return;
    tick(0);
    doc.addEventListener('visibilitychange', function () { if (doc.visibilityState === 'visible') refresh(); });
  }
  var shell = {
    NAV: NAV, SHIPPED_STEPS: SHIPPED_STEPS, POLL_MS: POLL_MS, BACKOFF_MS: BACKOFF_MS, MIN_GAP_MS: MIN_GAP_MS,
    activeGroup: activeGroup, activeSub: activeSub, projectUrl: projectUrl, workbenchUrl: workbenchUrl, setCounts: setCounts,
    refreshBadges: function () { return refresh(ACTION_GAP_MS); }, counts: function () { return lastCounts; },
  };
  global.CyndiAdminShell = shell;
  // thin aliases kept for scripts that still call the old badge scripts (removed with them in the clean-up phase)
  global.CyndiMockupBadge = { refresh: shell.refreshBadges };
  global.CyndiRequestBadge = { refresh: shell.refreshBadges };
  if (!doc) return;
  function init() { mount(); start(); }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();
})(typeof window !== 'undefined' ? window : globalThis);
