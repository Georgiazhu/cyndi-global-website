/*
 * Portal "Inventory" tab (item 11): the goods of the caller's own company at the Cyndi warehouse.
 *   GET /api/client/inventory -> { stock[] }   (capability inventory.view; the company comes from the session)
 * One card: In stock (per product, colour and size, with a search box). Its On the way column is the goods of orders with an accepted price that Cyndi has
 * not counted in yet; a variant that is only on the way shows with In stock 0. The server never sends damaged, short or over numbers, reasons, prices or history.
 *
 * Plain script, no bundler. Server values go in with textContent / createTextNode / setAttribute only, never innerHTML. No inline handlers.
 * Order filter: ?view=inventory&order=ORD-.. (or the link on an order card) asks the server for that order's variants only; "Show all" and the nav clear it.
 * The data is read the first time the tab opens (click, deep link ?view=inventory) and again with Refresh.
 */
(function () {
  'use strict';
  var doc = document;
  var root = doc.getElementById('invRoot');
  var view = doc.getElementById('view-inventory');
  if (!root || !view) return;
  var state = { loaded: false, loading: false, data: null, error: '', q: '', order: '', loadedFor: '', keep: false };
  var ORDER_RE = /^ORD-[0-9A-Z-]{3,40}$/;
  function orderFromUrl() {
    try { var o = String(new URLSearchParams(location.search).get('order') || '').trim().toUpperCase(); return ORDER_RE.test(o) ? o : ''; } catch { return ''; }
  }
  function dropOrderFromUrl() {
    try {
      var u = new URL(location.href);
      if (u.searchParams.has('order')) { u.searchParams.delete('order'); history.replaceState(null, '', u.pathname + u.search + u.hash); }
    } catch { /* the filter is still cleared */ }
  }
  state.order = orderFromUrl();
  function clearOrder() { dropOrderFromUrl(); if (!state.order) return; state.order = ''; load(true); }
  function h(tag, attrs, kids) {
    var el = doc.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    (Array.isArray(kids) ? kids : kids === undefined ? [] : [kids]).forEach(function add(k) {
      if (k == null || k === false) return;
      if (Array.isArray(k)) { k.forEach(add); return; }
      el.appendChild(typeof k === 'object' ? k : doc.createTextNode(String(k)));
    });
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function n(v) { var x = Number(v); return isFinite(x) ? x : 0; }
  function fmt(v) { return n(v).toLocaleString('en-US'); }
  function safeImg(u) {
    if (window.CyndiThumb) return window.CyndiThumb.safeImg(u);
    return typeof u === 'string' && /^(\/[^/\\]|https?:\/\/)/.test(u) ? u : '';
  }
  // Explanations (tap, focus, pointer) for three column headers. Text only. The tooltip boxes sit next to the table (not inside the
  // header cells), so the header cells keep their plain column names; each label points at its box with aria-describedby.
  var HEAD_TIPS = {
    'In stock': 'Goods at the Cyndi warehouse that you can still use. Reserved goods are not included: total at the warehouse = In stock + Reserved.',
    'Reserved': 'Held for orders that are not shipped yet (shipping orders, gift requests, Showcase orders). Goes back to In stock if the order is cancelled, rejected or expires; leaves the warehouse when it ships.',
    'On the way': 'Ordered from Cyndi and not received at the warehouse yet. Moves to In stock when Cyndi receives it. It cannot be used for shipping orders or campaigns until then.',
  };
  var tipSeq = 0;
  function headTip(label, text, wrap, tips) {
    var id = 'invTip' + (++tipSeq);
    var tip = h('div', { class: 'inv-tip', id: id, role: 'tooltip', text: text });
    var lab = h('span', { class: 'inv-tiplabel', tabindex: '0', 'aria-describedby': id, text: label });
    tips.push(tip);
    function hide() { tip.classList.remove('open'); }
    var shownAt = 0;
    function show() {
      shownAt = Date.now();
      tips.forEach(function (t) { if (t !== tip) t.classList.remove('open'); });
      tip.classList.add('open');
      if (typeof lab.getBoundingClientRect !== 'function') return;
      var w = wrap.getBoundingClientRect(), l = lab.getBoundingClientRect();
      // The box must stay inside the screen and inside every clipping parent (the card clips sideways overflow).
      var minX = 8, maxX = doc.documentElement.clientWidth || window.innerWidth || w.width;
      maxX -= 8;
      for (var p = wrap.parentNode; p && p.nodeType === 1 && typeof window.getComputedStyle === 'function'; p = p.parentNode) {
        var ox = window.getComputedStyle(p).overflowX;
        if (ox && ox !== 'visible') { var pr = p.getBoundingClientRect(); minX = Math.max(minX, pr.left + 4); maxX = Math.min(maxX, pr.right - 4); }
      }
      var width = Math.min(280, Math.max(120, maxX - minX));
      tip.style.maxWidth = width + 'px';
      var left = Math.max(minX, Math.min(l.left, maxX - width)) - w.left;
      tip.style.left = left + 'px';
      tip.style.top = (l.bottom - w.top + 6) + 'px';
    }
    lab.addEventListener('mouseenter', show);
    lab.addEventListener('mouseleave', hide);
    lab.addEventListener('focus', show);
    lab.addEventListener('blur', hide);
    lab.addEventListener('keydown', function (e) { if (e.key === 'Escape' || e.key === 'Esc') hide(); });
    // A tap fires focus and click together: the click only closes a box that has been open for a moment.
    lab.addEventListener('click', function (e) {
      if (e && e.pointerType === 'mouse') return;
      if (!tip.classList.contains('open')) show(); else if (Date.now() - shownAt > 400) hide();
    });
    return lab;
  }
  function table(heads, rows, empty) {
    var body = rows.length ? rows : [h('tr', null, h('td', { colspan: heads.length, class: 'inv-empty', text: empty }))];
    var wrap = h('div', { class: 'inv-tablewrap' });
    var tips = [];
    var tbl = h('table', { class: 'inv-table' }, [
      h('thead', null, h('tr', null, heads.map(function (c) {
        var tip = HEAD_TIPS[c[0]];
        return h('th', { scope: 'col', class: c[1] || null, text: tip ? null : c[0] }, tip ? headTip(c[0], tip, wrap, tips) : null);
      }))),
      h('tbody', null, body),
    ]);
    wrap.appendChild(tbl);
    tips.forEach(function (t) { wrap.appendChild(t); });
    return wrap;
  }
  function stockRows(list) {
    var q = state.q.trim().toLowerCase();
    return list.filter(function (r) {
      return !q || [r.name, r.colour, r.size, r.sku].some(function (v) { return String(v || '').toLowerCase().indexOf(q) !== -1; });
    }).map(function (r) {
      var img = safeImg(r.image);
      return h('tr', { 'data-sku': r.sku || '' }, [
        h('td', null, h('div', { class: 'inv-prod' }, [
          img ? h('img', { class: 'inv-thumb', src: img, alt: '', loading: 'lazy' }) : h('span', { class: 'inv-thumb inv-thumb-empty', 'aria-hidden': 'true' }),
          h('span', null, [h('b', { text: r.name || 'Product' }), r.sku ? h('div', { class: 'inv-sub', text: r.sku }) : null]),
        ])),
        h('td', { text: r.colour || '\u2014' }), h('td', { text: r.size || '\u2014' }),
        h('td', { class: 'inv-num' }, h('b', { text: fmt(r.inStock) })),
        h('td', { class: 'inv-num', text: r.reserved ? fmt(r.reserved) : '\u2014' }),
        h('td', { class: 'inv-num', text: r.onTheWay ? fmt(r.onTheWay) : '\u2014' }),
      ]);
    });
  }
  function drawStock(list) {
    var host = doc.getElementById('invStockBody');
    if (!host) return;
    clear(host);
    var rows = stockRows(list);
    var empty = list.length ? 'Nothing matches your search.' : state.order ? 'No items found for this order.' : 'Nothing in stock yet. Goods appear here after Cyndi receives them.';
    host.appendChild(table([['Product'], ['Colour'], ['Size'], ['In stock', 'inv-num'], ['Reserved', 'inv-num'], ['On the way', 'inv-num']], rows, empty));
  }
  function card(title, body, id) {
    return h('div', { class: 'section', id: id || null }, [h('h2', { text: title }), body]);
  }
  function render() {
    clear(root);
    var bar = h('div', { class: 'inv-bar' }, [
      h('button', { type: 'button', class: 'btn gray inv-refresh', text: state.loading ? 'Loading\u2026' : 'Refresh', disabled: state.loading }),
    ]);
    bar.lastChild.addEventListener('click', function () { load(true); });
    root.appendChild(bar);
    if (state.error) {
      var retry = h('button', { type: 'button', class: 'btn gray inv-retry', text: 'Try again' });
      retry.addEventListener('click', function () { load(true); });
      root.appendChild(h('div', { class: 'info', role: 'alert', 'data-state': 'error' }, [state.error + ' ', retry]));
      if (!state.data) return;
    }
    if (!state.data) { root.appendChild(h('div', { class: 'info', 'data-state': 'loading', text: 'Loading\u2026' })); return; }
    var d = state.data;
    if (state.order && state.loadedFor === state.order) {
      var all = h('button', { type: 'button', class: 'btn gray inv-showall', text: 'Show all' });
      all.addEventListener('click', clearOrder);
      root.appendChild(h('div', { class: 'info inv-order', 'data-order': state.order }, [h('span', { text: 'Showing items from ' + state.order + ' ' }), all]));
    }
    var search = h('input', { type: 'search', class: 'inv-search', placeholder: 'Search product, colour or size', 'aria-label': 'Search your stock', maxlength: '60', value: state.q });
    search.addEventListener('input', function () { state.q = search.value; drawStock(d.stock || []); });
    root.appendChild(card('In stock', h('div', { class: 'body tight' }, [h('div', { class: 'inv-tools' }, search), h('div', { id: 'invStockBody' })]), 'invCardStock'));
    drawStock(d.stock || []);
  }
  // One read of the endpoint. CyndiTabs.request also serves the ?preview=1 sample data; without it a plain fetch does the same.
  function read() {
    var T = typeof window !== 'undefined' ? window.CyndiTabs : null;
    var url = '/api/client/inventory' + (state.order ? '?order=' + encodeURIComponent(state.order) : '');
    if (T && typeof T.request === 'function') return T.request('GET', url);
    return fetch(url, { cache: 'no-store', credentials: 'same-origin' }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (data) { return { status: r.status, ok: r.ok && !!data, data: data }; });
    }, function () { return { status: 0, ok: false, data: null }; });
  }
  function load(force) {
    if (state.loading || (state.loaded && !force && state.loadedFor === state.order)) return Promise.resolve();
    state.loading = true; state.error = '';
    var asked = state.order;
    render();
    return read().then(function (x) {
      state.loading = false;
      if (asked !== state.order) { return load(true); } // the filter changed while this read was out
      if (x.status === 401) { location.replace('/portal/login/?next=/portal/dashboard/%3Fview%3Dinventory'); return; }
      if (x.ok && x.data && Array.isArray(x.data.stock)) { state.data = x.data; state.loaded = true; state.loadedFor = asked; state.error = ''; }
      else state.error = x.status === 403 ? 'Your role cannot see the inventory.' : 'The inventory could not be loaded right now.';
      render();
    });
  }
  function active() { return view.classList && view.classList.contains('active'); }
  var nav = doc.querySelector('.mainnav [data-view="inventory"]');
  // Opening Inventory from the nav shows everything; the "View in Inventory" link on an order sets the filter first (showOrder) and then clicks the nav.
  if (nav) nav.addEventListener('click', function () { if (state.keep) state.keep = false; else { dropOrderFromUrl(); state.order = ''; } load(false); });
  function showOrder(no) {
    var o = String(no || '').trim().toUpperCase();
    if (!ORDER_RE.test(o)) return false;
    state.order = o; state.keep = true;
    try { var u = new URL(location.href); u.searchParams.set('order', o); history.replaceState(null, '', u.pathname + u.search + u.hash); } catch { /* the filter still applies */ }
    return true;
  }
  if (typeof MutationObserver === 'function') new MutationObserver(function () { if (active()) load(false); }).observe(view, { attributes: true, attributeFilter: ['class'] });
  if (active()) load(false);
  else render();
  root.setAttribute('data-ready', '1');
  if (typeof window !== 'undefined') window.CyndiPortalInventory = { showOrder: showOrder, load: load, render: render, state: state };
})();
