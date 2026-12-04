/*
 * Admin nav badge: number of mockups waiting for Cyndi (new products and designs the client returned).
 * Plain script, loaded after /admin/admin-auth.js on every admin page that has the "Projects" nav link.
 *
 *   GET /api/admin/mockup-todos?countOnly=1  ->  { counts: { mockups, projects } }   (admin cookie; 401 = not signed in)
 *
 * The badge is a count only: text goes in with textContent, no server value reaches innerHTML. It stays hidden while the
 * admin is signed out, on any error, and when the count is 0. The Projects link then points at #mockup-todo, which makes
 * /admin/projects.html open its "Mockup to do" list. With ?preview=1 no request is made.
 * window.CyndiMockupBadge.refresh() lets other scripts (the project Mockups tab) update the number after an upload or submit.
 */
(function (global) {
  'use strict';
  var doc = global.document;
  if (!doc || /(?:^|[?&])preview=1(?:&|$)/.test(String((global.location && global.location.search) || ''))) return;
  var COUNT_URL = '/api/admin/mockup-todos?countOnly=1';
  var PROJECTS_HREF = '/admin/projects.html';
  var badge = null, link = null, waited = 0, busy = false, seq = 0;

  function ensureStyle() {
    if (doc.getElementById('mkBadgeStyle')) return;
    var st = doc.createElement('style');
    st.setAttribute('id', 'mkBadgeStyle');
    st.textContent = '.mk-badge{display:inline-block;min-width:18px;margin-left:6px;padding:1px 6px;border-radius:9px;background:#e07a3a;color:#fff;font-size:11px;font-weight:700;line-height:16px;text-align:center}.mk-badge[hidden]{display:none}';
    (doc.head || doc.documentElement).appendChild(st);
  }
  function findLink() { return doc.querySelector('nav a[href="' + PROJECTS_HREF + '"]'); }
  function show(n) {
    link = link || findLink();
    if (!link) return;
    ensureStyle();
    if (!badge) {
      badge = doc.createElement('span');
      badge.className = 'mk-badge';
      badge.setAttribute('aria-hidden', 'true');
      badge.hidden = true;
      link.appendChild(badge);
    }
    if (n > 0) {
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.hidden = false;
      link.setAttribute('href', PROJECTS_HREF + '#mockup-todo');
      link.setAttribute('aria-label', 'Projects, ' + n + (n === 1 ? ' mockup' : ' mockups') + ' waiting for Cyndi');
    } else {
      badge.textContent = '';
      badge.hidden = true;
      link.setAttribute('href', PROJECTS_HREF);
      link.removeAttribute('aria-label');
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
    return global.fetch(COUNT_URL, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok) return null;
      return r.json().catch(function () { return null; });
    }, function () { return null; }).then(function (d) {
      busy = false;
      if (mine !== seq) return;
      var n = d && d.counts ? Number(d.counts.mockups) : NaN;
      show(Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
    });
  }
  // wait (up to a minute) for the shared sign-in, then poll slowly; also refresh when the tab becomes visible again
  function tick() {
    if (!signedIn() && waited < 60) { waited++; setTimeout(tick, 1000); return; }
    refresh();
    setTimeout(tick, 60000);
  }
  function start() {
    if (!findLink()) return;
    tick();
    doc.addEventListener('visibilitychange', function () { if (doc.visibilityState === 'visible') refresh(); });
  }
  global.CyndiMockupBadge = { refresh: refresh, show: show };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})(typeof window !== 'undefined' ? window : globalThis);
