/*
 * Portal user menu (top right: avatar, name, e-mail; entries Order history and Logout) and the Order history screen.
 * Order history lists the company's legacy Catalog orders (SHOWCASE- / SC-), read only. GET /api/client/order-history needs order.view
 * (client_admin) and answers 403 to everybody else; hiding the menu entry (access.js) is a convenience, not the control.
 * Amounts are in the answer only with price.view. Project orders live in their project, not here.
 *
 * Plain script, no bundler. Server values are written ONLY with textContent / createTextNode, never with innerHTML.
 * Opens at most one request at a time; the list is read each time the screen is opened.
 */
(function (global) {
  'use strict';
  var doc = global.document;
  if (!doc) return;
  var btn = doc.getElementById('umBtn');
  var list = doc.getElementById('umList');
  var view = doc.getElementById('view-order-history');
  var state = { orders: null, money: false, limit: 0, filter: 'all', busy: false, error: '', focus: '' };

  function h(tag, attrs, kids) {
    var el = doc.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'value') el.value = v;
      else if (/^on/i.test(k)) { if (typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v); }
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    (Array.isArray(kids) ? kids : [kids]).forEach(function add(k) {
      if (k == null || k === false) return;
      if (Array.isArray(k)) { k.forEach(add); return; }
      el.appendChild(typeof k === 'object' ? k : doc.createTextNode(String(k)));
    });
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function money(n) { return (Number(n) || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' }); }

  // ---- the menu ----
  function setOpen(open) {
    if (!btn || !list) return;
    list.classList.toggle('hidden', !open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function isOpen() { return !!list && !list.classList.contains('hidden'); }
  if (btn && list) {
    btn.addEventListener('click', function (e) { e.stopPropagation(); setOpen(!isOpen()); });
    doc.addEventListener('click', function (e) { if (isOpen() && !(e.target && list.contains(e.target))) setOpen(false); });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && isOpen()) { setOpen(false); btn.focus(); } });
    list.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('[data-menu]') : null;
      setOpen(false);
      if (!a || a.getAttribute('data-menu') !== 'order-history' || typeof global.setView !== 'function') return;
      e.preventDefault();
      global.setView('order-history');
    });
  }

  // ---- Order history ----
  function statusPill(o) {
    var s = String(o.status || '');
    return h('span', { class: 'pill ' + (s === 'pending' || s === 'cancelled' ? 'orange' : 'green'), text: o.statusLabel || s });
  }
  function lineText(l) {
    var extra = [l.color, l.size].filter(Boolean).join(' \u00b7 ');
    return (l.name || 'Product') + (extra ? ' (' + extra + ')' : '') + ' \u00d7 ' + l.qty;
  }
  function row(o) {
    var items = h('td', null, (o.lines || []).map(function (l, i) { return [i ? h('br') : null, lineText(l)]; }));
    var cells = [
      h('td', null, h('b', { text: o.orderNo })), h('td', { text: o.createdAt || '' }), items,
      h('td', null, h('b', { text: Number(o.pieces || 0).toLocaleString('en-US') })),
    ];
    if (state.money) cells.push(h('td', null, h('b', { text: money(o.total) })));
    cells.push(h('td', null, statusPill(o)));
    var tr = h('tr', { 'data-order': o.orderNo }, cells);
    if (state.focus && state.focus === o.orderNo) tr.setAttribute('style', 'background:var(--band)');
    return tr;
  }
  function render() {
    if (!view) return;
    clear(view);
    view.appendChild(h('div', { class: 'section' }, [h('h2', { text: 'Order history' }), body()]));
  }
  function body() {
    var wrap = h('div', { class: 'body tight' });
    if (state.error) { wrap.appendChild(h('div', { style: 'padding:12px;font-size:11.6px;color:var(--muted)', role: 'status', text: state.error })); return wrap; }
    if (!state.orders) { wrap.appendChild(h('div', { style: 'padding:12px;font-size:11.6px;color:var(--muted)', role: 'status', text: 'Loading\u2026' })); return wrap; }
    var seen = {}; var statuses = [];
    state.orders.forEach(function (o) { if (!seen[o.status]) { seen[o.status] = o.statusLabel || o.status; statuses.push(o.status); } });
    var shown = state.orders.filter(function (o) { return state.filter === 'all' || o.status === state.filter; });
    var select = h('select', { id: 'ohFilter', 'aria-label': 'Filter by status', onchange: function (e) { state.filter = e.target.value; render(); } },
      [h('option', { value: 'all', text: 'All statuses' })].concat(statuses.map(function (s) { return h('option', { value: s, text: seen[s] }); })));
    select.value = state.filter;
    wrap.appendChild(h('div', { style: 'display:flex;gap:12px;align-items:center;padding:10px 12px;font-size:11.6px;color:var(--muted)' }, [
      h('span', { text: 'Earlier Catalog orders of your company, read only. Orders of a project are in the project\u2019s Purchase order step.' }),
      h('span', { style: 'margin-left:auto' }, select),
    ]));
    var head = ['Order', 'Created', 'Items', 'Units'].concat(state.money ? ['Total'] : []).concat(['Status']);
    var tbody = h('tbody', null, shown.length ? shown.map(row) : h('tr', null, h('td', { colspan: head.length, style: 'color:var(--muted)', text: state.orders.length ? 'No orders with this status.' : 'No earlier orders.' })));
    wrap.appendChild(h('table', null, [h('thead', null, h('tr', null, head.map(function (t) { return h('th', { text: t }); }))), tbody]));
    if (state.limit && state.orders.length >= state.limit) {
      wrap.appendChild(h('div', { style: 'padding:10px 12px;font-size:11.6px;color:var(--muted)', text: 'Showing the newest ' + state.limit + ' orders.' }));
    }
    return wrap;
  }
  function load() {
    if (state.busy) return Promise.resolve();
    state.busy = true;
    return global.fetch('/api/client/order-history', { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d || {} }; }); })
      .then(function (x) {
        state.busy = false;
        if (x.status === 403 || x.status === 401) { if (typeof global.setView === 'function') global.setView('projects'); return; }
        if (x.status !== 200 || !Array.isArray(x.data.orders)) { state.error = 'Could not load the order history. Try again in a moment.'; render(); return; }
        state.error = ''; state.orders = x.data.orders; state.money = !!(x.data.access && x.data.access.money); state.limit = Number(x.data.limit) || 0;
        render();
      })
      .catch(function () { state.busy = false; state.error = 'Could not load the order history. Try again in a moment.'; render(); });
  }
  if (view) {
    var activate = function () { state.focus = new URLSearchParams(global.location.search || '').get('order') || ''; render(); load(); };
    if (typeof global.MutationObserver === 'function') {
      new global.MutationObserver(function () { if (view.classList.contains('active')) activate(); }).observe(view, { attributes: true, attributeFilter: ['class'] });
    }
    if (view.classList.contains('active')) activate();
  }
  global.CyndiOrderHistory = { render: render, load: load, state: state };
})(typeof window !== 'undefined' ? window : globalThis);
