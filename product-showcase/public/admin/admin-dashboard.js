/*
 * Admin Dashboard "Needs Cyndi" (index.html): the cards of GET /api/admin/dashboard, the "Waiting on clients" strip, a 60 s refresh while
 * the tab is visible (and once when it becomes visible again), and the badge numbers of the shell (one fetch feeds both: no second poll).
 * Card 1 mounts the shared CyndiRequests component, but with the card's own data (opts.source), so its total and its rows are the same
 * data set as the card header. Every server value goes in with textContent or an attribute, never innerHTML.
 *   CyndiAdminDashboard.start(root)
 */
(function (global) {
  'use strict';
  var doc = global.document;
  var URL_DASH = '/api/admin/dashboard';
  var REFRESH_MS = 60000;
  var S = function () { return global.CyndiAdminSteps; };
  var el = function (t, a, k) { return global.CyndiAdminSteps.el(t, a, k); };
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function call(url) {
    return global.fetch(url, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) { return { status: r.status, ok: r.ok, data: d }; });
    }, function () { return { status: 0, ok: false, data: null }; });
  }
  function linkFor(c, row) {
    var shell = global.CyndiAdminShell;
    var l = row.link || {};
    return shell ? shell.projectUrl(row.projectNo, l.step, l) : '/admin/projects.html';
  }
  function footer(c) {
    var shell = global.CyndiAdminShell;
    if (c.key === 'product_requests') return { href: c.href, text: 'All product requests' };
    if (c.single && shell) return { href: shell.projectUrl(c.single.projectNo, c.single.step, {}), text: 'Open project' };
    return { href: c.href, text: 'Open in Projects' };
  }
  function renderCard(c, root, holders) {
    var empty = c.available && c.items === 0;
    var sec = el('section', { class: 'as-card as-dcard' + (empty ? ' empty' : ''), 'data-card': c.key, 'aria-labelledby': 'dc-' + c.key });
    var title = el('h2', { id: 'dc-' + c.key }, c.title);
    var num = el('div', { class: 'as-dnum', 'aria-label': c.items + (c.items === 1 ? ' item' : ' items') }, String(c.items));
    var sub = el('div', { class: 'as-dsub' }, c.available ? (c.items ? 'in ' + c.projects + (c.projects === 1 ? ' project' : ' projects') : 'Nothing waiting') : 'Unavailable');
    sec.appendChild(el('header', null, [el('div', null, [title, el('p', { class: 'hint' }, c.hint)]), el('div', null, [num, sub])]));
    if (c.key === 'product_requests') {
      var box = el('div', { id: 'rqRoot' });
      sec.appendChild(box);
      holders.requestsRoot = box;
    } else if (!c.available) {
      sec.appendChild(el('p', { class: 'as-dnone' }, 'This card could not load. The other cards are fine.'));
    } else if (!c.rows.length) {
      sec.appendChild(el('p', { class: 'as-dnone' }, 'Nothing waiting'));
    } else {
      var ul = el('ul', { class: 'as-drows' });
      c.rows.forEach(function (r) {
        var a = el('a', { class: 'as-drow', href: linkFor(c, r) }, [
          el('span', { class: 'as-dl' }, r.label),
          el('span', { class: 'as-dm' }, [r.clientName, ' · ', r.projectTitle, r.at ? ' · ' + S().ago(r.at) : ''].join('')),
        ]);
        ul.appendChild(el('li', null, a));
      });
      sec.appendChild(ul);
    }
    var f = footer(c);
    sec.appendChild(el('a', { class: 'as-card-link', href: f.href }, f.text));
    root.appendChild(sec);
    return { num: num, sub: sub, sec: sec };
  }
  function start(root) {
    var live = el('p', { class: 'as-vh', role: 'status', 'aria-live': 'polite' });
    var totalBox = el('div', { class: 'as-total' });
    var note = el('div', { class: 'as-note', role: 'status' }); note.hidden = true;
    var err = el('div', { class: 'as-note err', role: 'alert' }); err.hidden = true;
    var cardsBox = el('div', { class: 'as-dcards' });
    var stripBox = el('section', { class: 'as-card as-strip', 'aria-labelledby': 'dc-strip' });
    [live, totalBox, note, err, cardsBox, stripBox].forEach(function (n) { root.appendChild(n); });
    var cache = null, timer = null, started = false, reqMount = null, busy = false;
    function card1Result(data) {
      var c = null;
      (data.cards || []).forEach(function (x) { if (x.key === 'product_requests') c = x; });
      var rows = c ? c.rows : [];
      var total = c ? c.items : 0;
      return { status: 200, ok: true, data: { requests: rows, total: total, pendingTotal: total, hasMore: total > rows.length, clients: [] } };
    }
    function feed(data) { if (global.CyndiAdminShell) global.CyndiAdminShell.setCounts(data.counts); }
    function render(data) {
      clear(totalBox); clear(cardsBox); clear(stripBox);
      var holders = {};
      var total = data.counts ? data.counts.total : 0;
      totalBox.appendChild(el('b', null, String(total)));
      totalBox.appendChild(el('span', { class: 'as-muted' }, total === 1 ? 'item needs Cyndi' + (data.counts.projects ? ' in ' + data.counts.projects + (data.counts.projects === 1 ? ' project' : ' projects') : '') : 'items need Cyndi' + (data.counts.projects ? ' in ' + data.counts.projects + (data.counts.projects === 1 ? ' project' : ' projects') : '')));
      note.hidden = !data.truncated;
      note.textContent = data.truncated ? 'Showing the newest 500 projects.' : '';
      (data.cards || []).forEach(function (c) { renderCard(c, cardsBox, holders); });
      stripBox.appendChild(el('h2', { id: 'dc-strip' }, 'Waiting on clients (nothing for Cyndi to do)'));
      var w = data.waiting || {};
      [['shortlistToSubmit', 'Shortlists to submit'], ['designsToApprove', 'designs to approve'], ['pricesToAccept', 'prices to accept'], ['ordersToPlace', 'orders to place']].forEach(function (p) {
        stripBox.appendChild(el('a', { href: '/admin/projects.html?waiting=client' }, [el('b', null, String(w[p[0]] || 0)), p[1]]));
      });
      feed(data);
      if (holders.requestsRoot && global.CyndiRequests) {
        reqMount = global.CyndiRequests.mount(holders.requestsRoot, {
          limit: 5,
          source: function () {
            if (cache && cache.fresh) { cache.fresh = false; return Promise.resolve(card1Result(cache.data)); }
            return fetchDash().then(function (r) { if (r.ok && r.data) { renderOthers(r.data); return card1Result(r.data); } return r; });
          },
        });
        cache.fresh = true;
        reqMount.load();
      }
    }
    // After an action in card 1 only the numbers and the other cards change: redraw everything except the request list itself.
    function renderOthers(data) {
      var cards = cardsBox.querySelectorAll('[data-card]');
      var byKey = {}; cards.forEach(function (c) { byKey[c.getAttribute('data-card')] = c; });
      var holders = {};
      var fresh = el('div', null);
      (data.cards || []).forEach(function (c) {
        if (c.key === 'product_requests') {
          var old = byKey.product_requests;
          if (old) { var n = old.querySelector('.as-dnum'); var s = old.querySelector('.as-dsub'); if (n) n.textContent = String(c.items); if (s) s.textContent = c.items ? 'in ' + c.projects + (c.projects === 1 ? ' project' : ' projects') : 'Nothing waiting'; }
          return;
        }
        var made = renderCard(c, fresh, holders);
        if (byKey[c.key]) cardsBox.replaceChild(made.sec, byKey[c.key]);
      });
      clear(totalBox);
      totalBox.appendChild(el('b', null, String(data.counts.total)));
      totalBox.appendChild(el('span', { class: 'as-muted' }, data.counts.total === 1 ? 'item needs Cyndi' : 'items need Cyndi'));
      feed(data);
    }
    function fetchDash() {
      return call(URL_DASH).then(function (r) {
        if (r.status === 401 && global.AdminAuth && global.AdminAuth.requireLogin) global.AdminAuth.requireLogin();
        if (r.ok && r.data && Array.isArray(r.data.cards)) { cache = { data: r.data, fresh: false }; err.hidden = true; }
        return r;
      });
    }
    function load() {
      if (busy) return Promise.resolve();
      busy = true;
      return fetchDash().then(function (r) {
        busy = false;
        if (r.ok && r.data && Array.isArray(r.data.cards)) render(r.data);
        else if (r.status !== 401) { err.hidden = false; err.textContent = 'Could not load the Dashboard. The last numbers stay on screen; it tries again in a minute.'; }
      });
    }
    function schedule() {
      if (timer) global.clearTimeout(timer);
      timer = global.setTimeout(function () { (doc.visibilityState === 'hidden' ? Promise.resolve() : load()).then(schedule); }, REFRESH_MS);
    }
    function begin() {
      load();
      if (started) return;
      started = true;
      schedule();
      doc.addEventListener('visibilitychange', function () { if (doc.visibilityState === 'visible') load(); });
    }
    return { begin: begin, load: load, render: render };
  }
  global.CyndiAdminDashboard = { start: start, REFRESH_MS: REFRESH_MS };
})(typeof window !== 'undefined' ? window : globalThis);
