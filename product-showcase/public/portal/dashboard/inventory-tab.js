/*
 * Portal "Inventory" tab (item 11): the goods of the caller's own company at the Cyndi warehouse.
 *   GET /api/client/inventory -> { stock[], onTheWay[], history[], truncated }   (capability inventory.view; the company comes from the session)
 * Three cards: In stock (per product, colour and size, with a search box), On the way (orders with an accepted price that are not counted in yet, with
 * their stage) and History (goods received, requisition draws, returns, corrections). The server never sends damaged, short or over numbers,
 * reasons or prices, so there is nothing to hide here.
 *
 * Plain script, no bundler. Server values go in with textContent / createTextNode / setAttribute only, never innerHTML. No inline handlers.
 * The data is read the first time the tab opens (click, deep link ?view=inventory) and again with Refresh.
 */
(function () {
  'use strict';
  var doc = document;
  var root = doc.getElementById('invRoot');
  var view = doc.getElementById('view-inventory');
  if (!root || !view) return;
  var state = { loaded: false, loading: false, data: null, error: '', q: '' };
  var STAGE_PILL = { 'In production': 'wait', Shipped: 'wait', 'In transit': 'wait', Delivered: 'ok', 'Price accepted': 'company' };
  var KIND_TEXT = { 'in': 'Received into stock', out: 'Requisition', back: 'Returned to stock', correction: 'Correction' };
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
  function day(iso) { return iso ? String(iso).slice(0, 10) : '\u2014'; }
  function n(v) { var x = Number(v); return isFinite(x) ? x : 0; }
  function fmt(v) { return n(v).toLocaleString('en-US'); }
  function signed(v) { var x = n(v); return (x > 0 ? '+' : x < 0 ? '\u2212' : '') + Math.abs(x).toLocaleString('en-US'); }
  function safeImg(u) { return typeof u === 'string' && /^(\/[^/\\]|https?:\/\/)/.test(u) ? u : ''; }
  function table(heads, rows, empty) {
    var body = rows.length ? rows : [h('tr', null, h('td', { colspan: heads.length, class: 'inv-empty', text: empty }))];
    return h('table', { class: 'inv-table' }, [
      h('thead', null, h('tr', null, heads.map(function (c) { return h('th', { scope: 'col', class: c[1] || null, text: c[0] }); }))),
      h('tbody', null, body),
    ]);
  }
  function variantText(r) { return [r.colour, r.size].filter(function (x) { return x; }).join(' \u00b7 '); }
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
    var empty = list.length ? 'Nothing matches your search.' : 'Nothing in stock yet. Goods appear here after Cyndi receives them.';
    host.appendChild(table([['Product'], ['Colour'], ['Size'], ['In stock', 'inv-num'], ['Reserved', 'inv-num'], ['On the way', 'inv-num']], rows, empty));
  }
  function onTheWayBlock(o) {
    return h('div', { class: 'inv-order', 'data-order': o.orderNo }, [
      h('div', { class: 'inv-order-head' }, [
        h('b', { text: o.orderNo }), o.projectNo ? h('span', { class: 'inv-sub', text: o.projectNo }) : null,
        h('span', { class: 'pill ' + (STAGE_PILL[o.stage] || 'wait'), text: o.stage }),
      ]),
      table([['Product'], ['Colour'], ['Size'], ['Pieces', 'inv-num']], (o.lines || []).map(function (l) {
        return h('tr', null, [h('td', { text: l.name || 'Product' }), h('td', { text: l.colour || '\u2014' }), h('td', { text: l.size || '\u2014' }), h('td', { class: 'inv-num', text: fmt(l.qty) })]);
      }), ''),
    ]);
  }
  function historyRows(list) {
    return list.map(function (x) {
      var q = n(x.qty);
      return h('tr', null, [
        h('td', { text: day(x.at) }), h('td', { text: KIND_TEXT[x.kind] || 'Update' }),
        h('td', null, [h('b', { text: x.name || 'Product' }), variantText(x) ? h('div', { class: 'inv-sub', text: variantText(x) }) : null]),
        h('td', { class: 'inv-num ' + (q < 0 ? 'inv-down' : 'inv-up'), text: signed(q) }),
        h('td', { text: x.ref || '\u2014' }),
      ]);
    });
  }
  function card(title, body, id) {
    return h('div', { class: 'section', id: id || null }, [h('h2', { text: title }), body]);
  }
  function render() {
    clear(root);
    var bar = h('div', { class: 'inv-bar' }, [
      h('span', { class: 'inv-sub', text: 'Your goods at the Cyndi warehouse.' }),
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
    var search = h('input', { type: 'search', class: 'inv-search', placeholder: 'Search product, colour or size', 'aria-label': 'Search your stock', maxlength: '60', value: state.q });
    search.addEventListener('input', function () { state.q = search.value; drawStock(d.stock || []); });
    root.appendChild(card('In stock', h('div', { class: 'body tight' }, [h('div', { class: 'inv-tools' }, search), h('div', { id: 'invStockBody' })]), 'invCardStock'));
    drawStock(d.stock || []);
    var ways = d.onTheWay || [];
    root.appendChild(card('On the way', h('div', { class: 'body' }, ways.length ? ways.map(onTheWayBlock)
      : h('div', { class: 'inv-sub', text: 'No goods on the way. Orders with an accepted price show here until Cyndi has counted them in.' })), 'invCardWay'));
    var hist = d.history || [];
    root.appendChild(card('History', h('div', { class: 'body tight' }, [
      table([['Date'], ['What'], ['Product'], ['Pieces', 'inv-num'], ['Reference']], historyRows(hist), 'Nothing has moved yet.'),
      d.truncated ? h('div', { class: 'inv-sub inv-more', text: 'Showing the latest 200.' }) : null,
    ]), 'invCardHistory'));
  }
  // One read of the endpoint. CyndiTabs.request also serves the ?preview=1 sample data; without it a plain fetch does the same.
  function read() {
    var T = typeof window !== 'undefined' ? window.CyndiTabs : null;
    if (T && typeof T.request === 'function') return T.request('GET', '/api/client/inventory');
    return fetch('/api/client/inventory', { cache: 'no-store', credentials: 'same-origin' }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (data) { return { status: r.status, ok: r.ok && !!data, data: data }; });
    }, function () { return { status: 0, ok: false, data: null }; });
  }
  function load(force) {
    if (state.loading || (state.loaded && !force)) return Promise.resolve();
    state.loading = true; state.error = '';
    render();
    return read().then(function (x) {
      state.loading = false;
      if (x.status === 401) { location.replace('/portal/login/?next=/portal/dashboard/%3Fview%3Dinventory'); return; }
      if (x.ok && x.data && Array.isArray(x.data.stock)) { state.data = x.data; state.loaded = true; state.error = ''; }
      else state.error = x.status === 403 ? 'Your role cannot see the inventory.' : 'The inventory could not be loaded right now.';
      render();
    });
  }
  function active() { return view.classList && view.classList.contains('active'); }
  var nav = doc.querySelector('.mainnav [data-view="inventory"]');
  if (nav) nav.addEventListener('click', function () { load(false); });
  if (typeof MutationObserver === 'function') new MutationObserver(function () { if (active()) load(false); }).observe(view, { attributes: true, attributeFilter: ['class'] });
  if (active()) load(false);
  else render();
  root.setAttribute('data-ready', '1');
  if (typeof window !== 'undefined') window.CyndiPortalInventory = { load: load, render: render, state: state };
})();
