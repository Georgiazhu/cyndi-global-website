/*
 * Admin nav: a "Requests" link (after Projects) with the number of pending "Ask Cyndi to add to a project" requests.
 * Plain script, loaded after /admin/mockup-badge.js on every admin page that has the "Projects" nav link.
 *   GET /api/admin/product-requests  ->  { total, projects }   (admin cookie; 401 = not signed in)
 * The badge is a count only (textContent). It is refreshed on load, when the tab becomes visible again and every 60 s;
 * it stays hidden on errors, when signed out and at 0. With ?preview=1 no request is made.
 * window.CyndiRequestBadge.refresh() lets the request list update the number after an action.
 */
(function (global) {
  'use strict';
  var doc = global.document;
  if (!doc || /(?:^|[?&])preview=1(?:&|$)/.test(String((global.location && global.location.search) || ''))) return;
  var URL_COUNT = '/api/admin/product-requests';
  var HREF = '/admin/product-requests.html';
  var badge = null, link = null, waited = 0, busy = false, seq = 0;
  function ensureStyle() {
    if (doc.getElementById('rqBadgeStyle')) return;
    var st = doc.createElement('style');
    st.setAttribute('id', 'rqBadgeStyle');
    st.textContent = '.rq-badge{display:inline-block;min-width:18px;margin-left:6px;padding:1px 6px;border-radius:9px;background:#e07a3a;color:#fff;font-size:11px;font-weight:700;line-height:16px;text-align:center}.rq-badge[hidden]{display:none}';
    (doc.head || doc.documentElement).appendChild(st);
  }
  function findProjects() {
    var all = doc.querySelectorAll('nav a');
    for (var i = 0; i < all.length; i++) if (String(all[i].getAttribute('href') || '').indexOf('/admin/projects.html') === 0) return all[i];
    return null;
  }
  function ensureLink() {
    if (link) return link;
    var existing = doc.querySelector('nav a[href="' + HREF + '"]');
    if (existing) { link = existing; return link; }
    var projects = findProjects();
    if (!projects || !projects.parentNode) return null;
    link = doc.createElement('a');
    link.setAttribute('href', HREF);
    link.textContent = 'Requests';
    var here = String((global.location && global.location.pathname) || '');
    if (here === HREF) link.className = 'active on';
    projects.parentNode.insertBefore(link, projects.nextSibling || null);
    return link;
  }
  function show(n) {
    var a = ensureLink();
    if (!a) return;
    ensureStyle();
    if (!badge) {
      badge = doc.createElement('span');
      badge.className = 'rq-badge';
      badge.setAttribute('aria-hidden', 'true');
      badge.hidden = true;
      a.appendChild(badge);
    }
    if (n > 0) {
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.hidden = false;
      a.setAttribute('aria-label', 'Requests, ' + n + (n === 1 ? ' pending product request' : ' pending product requests'));
    } else {
      badge.textContent = '';
      badge.hidden = true;
      a.removeAttribute('aria-label');
    }
  }
  function signedIn() {
    var A = global.AdminAuth;
    return !A || typeof A.user !== 'function' || !!A.user();
  }
  function refresh() {
    if (busy || !signedIn() || typeof global.fetch !== 'function') return Promise.resolve();
    busy = true;
    var mine = ++seq;
    return global.fetch(URL_COUNT, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok) return null;
      return r.json().catch(function () { return null; });
    }, function () { return null; }).then(function (d) {
      busy = false;
      if (mine !== seq) return;
      var n = d ? Number(d.total) : NaN;
      show(Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
    });
  }
  function tick() {
    if (!signedIn() && waited < 60) { waited++; setTimeout(tick, 1000); return; }
    refresh();
    setTimeout(tick, 60000);
  }
  function start() {
    if (!findProjects()) return;
    ensureLink();
    tick();
    doc.addEventListener('visibilitychange', function () { if (doc.visibilityState === 'visible') refresh(); });
  }
  global.CyndiRequestBadge = { refresh: refresh, show: show };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})(typeof window !== 'undefined' ? window : globalThis);
