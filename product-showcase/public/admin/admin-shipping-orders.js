/*
 * Admin "Shipping orders" page: every RDM- order Cyndi has to ship: shipping orders, personal link orders and open link orders.
 *   GET  /api/admin/shipping-orders?status=&type=&q=       list and counters (type: all, shipping, personal, open); openCount goes in the page header
 *   GET  /api/admin/shipping-orders?orderNo=RDM-n          one order (full address, lines)
 *   POST /api/admin/shipping-orders { action:'updateDestination', orderNo, expectedStatus:'processing', fields }
 *   POST /api/admin/orders/<no>/ship                        carrier and tracking (the existing route)
 *   POST /api/admin/orders { orderNo, status:'cancelled', expectedStatus:'processing' }   (the existing route)
 *   POST /api/admin/orders { orderNo, status:'delivered', expectedStatus:'shipped'|'in_transit' }   ("Mark delivered", the same route; no stock change)
 * Printing: tick orders and "Print selected" (at most 25, one per page), or "Print" in the order panel; both open shipping-order-print.html.
 * CSV: "Download CSV" fetches /api/admin/shipping-orders-export with the ticked orders (at most 200) or, with none ticked, the current filters (at most 1000 orders).
 * Plain script, no bundler. Every server value is written with textContent / createTextNode / setAttribute; no innerHTML, no inline handlers.
 */
(function () {
  'use strict';
  var doc = document;
  var $ = function (id) { return doc.getElementById(id); };
  var FIELDS = [
    ['name', 'Contact name', 120], ['phone', 'Phone', 40], ['countryCode', 'Country', 2], ['state', 'State or province', 80], ['city', 'City', 120],
    ['postalCode', 'Postal code', 40], ['address1', 'Address line 1', 200], ['address2', 'Address line 2', 200], ['reference', 'Reference', 60], ['note', 'Note for Cyndi', 300],
  ];
  var MAX_PRINT = 25;
  var MAX_CSV = 200;
  var MAX_CSV_ORDERS = 1000;
  var state = { orders: [], counts: null, openCount: null, countries: [], picked: {}, open: '', seq: 0 };
  function h(tag, attrs, kids) {
    var el = doc.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'value') el.value = v;
      else if (k === 'disabled') el.disabled = true;
      else if (k === 'checked') el.checked = true;
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    (Array.isArray(kids) ? kids : kids === undefined ? [] : [kids]).forEach(function add(c) {
      if (c == null || c === false) return;
      if (Array.isArray(c)) { c.forEach(add); return; }
      el.appendChild(typeof c === 'object' ? c : doc.createTextNode(String(c)));
    });
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function on(el, t, fn) { el.addEventListener(t, fn); return el; }
  function say(el, text, err) {
    if (!text) { el.classList.add('hidden'); el.textContent = ''; return; }
    el.textContent = text; el.classList.remove('hidden');
    if (err) el.classList.add('err'); else el.classList.remove('err');
  }
  function httpHref(u) { return typeof u === 'string' && /^https?:\/\//i.test(u) ? u : ''; }
  function api(method, url, body) {
    var init = { method: method, cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } };
    if (body) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    return fetch(url, init).then(function (r) {
      if (r.status === 401 && window.AdminAuth) window.AdminAuth.requireLogin();
      return r.json().catch(function () { return null; }).then(function (data) { return { status: r.status, ok: r.ok && !!data, data: data || {} }; });
    }, function () { return { status: 0, ok: false, data: {} }; });
  }
  function errText(x, fallback) {
    var det = x.data && x.data.details;
    if (det && Array.isArray(det.fields) && det.fields.length) return det.fields.map(function (f) { return f.message; }).join('. ');
    return (x.data && x.data.error) || fallback;
  }
  function pill(order) {
    var s = order.status;
    var label = s === 'processing' ? 'Open' : s === 'shipped' ? 'Shipped' : s === 'in_transit' ? 'In transit' : s === 'delivered' ? 'Delivered' : s === 'cancelled' ? 'Cancelled' : 'Open';
    return h('span', { class: 'pill ' + (s === 'cancelled' ? '' : s === 'processing' ? 'wait' : 'ok'), text: label });
  }
  function trackingText(s) { return s ? [s.carrier, s.trackingNo].filter(Boolean).join(' ') || 'Shipped' : '\u2014'; }
  function printUrl(nos) { return '/admin/shipping-order-print.html?no=' + encodeURIComponent(nos.join(',')); }
  // ---------- list ----------
  function pickedList() { return Object.keys(state.picked).filter(function (k) { return state.picked[k]; }); }
  function syncPrint() {
    var n = pickedList().length;
    $('printSel').disabled = n === 0 || n > MAX_PRINT;
    $('printSel').textContent = n > MAX_PRINT ? 'Print selected (at most ' + MAX_PRINT + ')' : 'Print selected' + (n ? ' (' + n + ')' : '');
  }
  function syncCsv() {
    var n = pickedList().length;
    $('csv').disabled = n > MAX_CSV;
    $('csv').textContent = n > MAX_CSV ? 'Download CSV (at most ' + MAX_CSV + ' ticked)' : n ? 'Download CSV (' + n + ' ticked)' : 'Download CSV';
  }
  function csvUrl() {
    var picked = pickedList();
    if (picked.length) return '/api/admin/shipping-orders-export?orderNos=' + encodeURIComponent(picked.join(','));
    return '/api/admin/shipping-orders-export?status=' + encodeURIComponent($('status').value) + '&type=' + encodeURIComponent($('type') ? $('type').value : 'all') + '&q=' + encodeURIComponent($('search').value.trim());
  }
  function downloadCsv() {
    var btn = $('csv');
    btn.disabled = true; say($('msg'), 'Preparing the CSV...', false);
    return fetch(csvUrl(), { method: 'GET', cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'text/csv' } }).then(function (r) {
      if (r.status === 401 && window.AdminAuth) window.AdminAuth.requireLogin();
      if (!r.ok) {
        return r.json().catch(function () { return null; }).then(function (d) {
          say($('msg'), r.status === 401 ? 'Please sign in.' : (d && d.error) || 'Could not download the CSV.', true);
        });
      }
      var hd = function (n) { return r.headers && r.headers.get ? r.headers.get(n) : null; };
      return r.blob().then(function (blob) {
        var name = /filename="([^"]+)"/.exec(hd('Content-Disposition') || '');
        var href = window.URL.createObjectURL(blob);
        var a = doc.createElement('a');
        a.setAttribute('href', href); a.setAttribute('download', name ? name[1] : 'shipping-orders.csv');
        doc.body.appendChild(a); if (a.click) a.click(); doc.body.removeChild(a);
        window.setTimeout(function () { window.URL.revokeObjectURL(href); }, 4000);
        var orders = Number(hd('X-Export-Orders')) || 0, rows = Number(hd('X-Export-Rows')) || 0;
        var text = 'CSV downloaded: ' + orders + (orders === 1 ? ' order, ' : ' orders, ') + rows + (rows === 1 ? ' row.' : ' rows.');
        if (hd('X-Export-Truncated') === '1') text += ' Only the newest ' + MAX_CSV_ORDERS + ' orders were exported. Narrow the filters to get the rest.';
        say($('msg'), text, false);
      });
    }, function () { say($('msg'), 'Could not download the CSV.', true); }).then(function () { syncCsv(); });
  }
  function drawRows() {
    var body = clear($('rows'));
    if (!state.orders.length) { body.appendChild(h('tr', null, h('td', { colspan: 10, class: 'empty', text: 'No orders here.' }))); syncPrint(); syncCsv(); return; }
    state.orders.forEach(function (o) {
      var box = h('input', { type: 'checkbox', 'aria-label': 'Select ' + o.orderNo, 'data-order': o.orderNo });
      box.checked = !!state.picked[o.orderNo];
      on(box, 'change', function () { state.picked[o.orderNo] = box.checked; syncPrint(); syncCsv(); });
      var open = h('button', { type: 'button', class: 'secondary small', text: 'Open', 'data-order': o.orderNo });
      on(open, 'click', function () { openOrder(o.orderNo); });
      body.appendChild(h('tr', { 'data-order': o.orderNo }, [
        h('td', null, box), h('td', null, h('b', { text: o.orderNo })), h('td', { text: o.typeLabel || '' }), h('td', { text: o.clientName || '' }), h('td', { text: o.created }),
        h('td', { text: [o.to.name, [o.to.city, o.to.country].filter(Boolean).join(', ')].filter(Boolean).join(' \u00b7 ') }),
        h('td', { class: 'num', text: String(o.units) }), h('td', null, pill(o)), h('td', { text: trackingText(o.shipment) }), h('td', null, open),
      ]));
    });
    syncPrint(); syncCsv();
  }
  function load() {
    var seq = ++state.seq;
    var qs = '?status=' + encodeURIComponent($('status').value) + '&type=' + encodeURIComponent($('type') ? $('type').value : 'all') + '&q=' + encodeURIComponent($('search').value.trim());
    say($('msg'), 'Loading...', false);
    return api('GET', '/api/admin/shipping-orders' + qs).then(function (x) {
      if (seq !== state.seq) return;
      if (!x.ok) { say($('msg'), x.status === 401 ? 'Please sign in.' : 'Could not load the shipping orders.', true); return; }
      say($('msg'), '');
      state.orders = x.data.orders || []; state.counts = x.data.counts || null; state.countries = x.data.countries || state.countries;
      state.openCount = typeof x.data.openCount === 'number' ? x.data.openCount : null;
      $('counter').textContent = state.counts ? state.counts.open + ' open, ' + state.counts.shipped + ' shipped, ' + (state.counts.delivered || 0) + ' delivered' : '';
      if ($('headCount')) {
        $('headCount').textContent = state.openCount == null ? '' : state.openCount + ' open';
        if (state.openCount == null) $('headCount').classList.add('hidden'); else $('headCount').classList.remove('hidden');
      }
      drawRows();
    });
  }
  // ---------- one order ----------
  function field(label, control) { return h('div', { class: 'field' }, [h('label', { text: label }), control]); }
  function openOrder(no) {
    state.open = no;
    var panel = $('panel');
    panel.classList.remove('hidden');
    $('pTitle').textContent = no;
    say($('pMsg'), '');
    clear($('pBody')).appendChild(h('div', { class: 'sub', text: 'Loading...' }));
    api('GET', '/api/admin/shipping-orders?orderNo=' + encodeURIComponent(no)).then(function (x) {
      if (state.open !== no) return;
      if (!x.ok || !x.data.order) { say($('pMsg'), 'This shipping order could not be loaded.', true); clear($('pBody')); return; }
      drawOrder(x.data.order);
    });
    if ($('pTitle').focus) $('pTitle').focus();
  }
  function drawOrder(o) {
    var d = o.destination, processing = o.status === 'processing';
    // Only a shipping order's address may be edited here: a person who used a link typed their own address.
    var editable = processing && o.editable !== false;
    var body = clear($('pBody'));
    var lines = h('table', null, [h('thead', null, h('tr', null, ['', 'Product', 'SKU', 'Colour', 'Size', 'Quantity'].map(function (t) { return h('th', { scope: 'col', text: t }); }))),
      h('tbody', null, o.lines.map(function (l) { return h('tr', null, [h('td', { class: 'thumb-cell' }, window.AdminThumb ? window.AdminThumb.thumb(l.image) : null), h('td', { text: l.name }), h('td', { text: l.sku }), h('td', { text: l.colorName }), h('td', { text: l.size }), h('td', { class: 'num', text: String(l.quantity) })]); }))]);
    body.appendChild(h('div', { class: 'row' }, [pill(o), h('span', { class: 'sub', text: [o.typeLabel, o.clientName].filter(Boolean).join(' \u00b7 ') + ' \u00b7 created ' + o.created + (o.editedByCyndi ? ' \u00b7 destination edited by Cyndi' : '') }),
      on(h('button', { type: 'button', class: 'secondary small', text: 'Print' }), 'click', function () { window.open(printUrl([o.orderNo]), '_blank', 'noopener'); })]));
    body.appendChild(h('h3', { text: 'Items' })); body.appendChild(lines);
    // destination form
    body.appendChild(h('h3', { text: 'Destination' }));
    var inputs = {};
    var grid = h('div', { class: 'grid' }, FIELDS.map(function (f) {
      var c;
      if (f[0] === 'countryCode') {
        c = h('select', null, state.countries.map(function (k) { return h('option', { value: k.code, text: k.name }); }));
        c.value = d.countryCode;
      } else if (f[0] === 'note') c = h('textarea', { maxlength: String(f[2]), value: d[f[0]] || '' });
      else c = h('input', { type: 'text', maxlength: String(f[2]), value: d[f[0]] || '' });
      if (!editable) c.disabled = true;
      inputs[f[0]] = c;
      return field(f[1], c);
    }));
    body.appendChild(grid);
    var save = on(h('button', { type: 'button', class: 'secondary small', text: 'Save destination', disabled: !editable }), 'click', function () {
      var fields = {};
      FIELDS.forEach(function (f) { fields[f[0]] = inputs[f[0]].value; });
      say($('pMsg'), '');
      api('POST', '/api/admin/shipping-orders', { action: 'updateDestination', orderNo: o.orderNo, expectedStatus: 'processing', fields: fields }).then(function (x) {
        if (!x.ok) { say($('pMsg'), errText(x, 'Could not save the destination.'), true); return; }
        say($('pMsg'), x.data.changed && x.data.changed.length ? 'Destination saved.' : 'Nothing changed.', false);
        load();
      });
    });
    body.appendChild(h('div', { class: 'row' }, [save, editable ? null : h('span', { class: 'sub',
      text: processing ? 'The person entered this address themselves, so it is not edited here.' : 'Only open orders can be edited.' })]));
    // ship form
    body.appendChild(h('h3', { text: 'Ship' }));
    if (processing) {
      var carrier = h('input', { type: 'text', maxlength: '80' }), trackingNo = h('input', { type: 'text', maxlength: '80' });
      var trackingUrl = h('input', { type: 'url', maxlength: '300', placeholder: 'https://' }), eta = h('input', { type: 'date' }), note = h('input', { type: 'text', maxlength: '300' });
      body.appendChild(h('div', { class: 'grid' }, [field('Carrier', carrier), field('Tracking number', trackingNo), field('Tracking link', trackingUrl), field('ETA', eta), field('Note', note)]));
      var ship = on(h('button', { type: 'button', text: 'Mark as shipped' }), 'click', function () {
        var b = { expectedStatus: 'processing', carrier: carrier.value.trim(), trackingNo: trackingNo.value.trim(), trackingUrl: trackingUrl.value.trim(), note: note.value.trim() };
        if (eta.value) b.eta = eta.value;
        ship.disabled = true; say($('pMsg'), '');
        api('POST', '/api/admin/orders/' + encodeURIComponent(o.orderNo) + '/ship', b).then(function (x) {
          ship.disabled = false;
          if (!x.ok) { say($('pMsg'), (x.data && x.data.error) || 'Could not ship the order.', true); return; }
          say($('pMsg'), 'Shipped.', false); load(); openOrder(o.orderNo);
        });
      });
      var cancel = on(h('button', { type: 'button', class: 'secondary', text: 'Cancel order' }), 'click', function () {
        if (typeof window.confirm === 'function' && !window.confirm('Cancel ' + o.orderNo + '? The reserved stock goes back to the client.')) return;
        api('POST', '/api/admin/orders', { orderNo: o.orderNo, status: 'cancelled', expectedStatus: 'processing' }).then(function (x) {
          if (!x.ok) { say($('pMsg'), (x.data && x.data.error) || 'Could not cancel the order.', true); return; }
          say($('pMsg'), 'Cancelled.', false); load(); openOrder(o.orderNo);
        });
      });
      body.appendChild(h('div', { class: 'row' }, [ship, cancel]));
    } else {
      var s = o.shipment;
      var link = s && httpHref(s.trackingUrl);
      var onTheWay = o.status === 'shipped' || o.status === 'in_transit';
      body.appendChild(s ? h('div', null, link ? h('a', { href: link, target: '_blank', rel: 'noopener noreferrer', text: trackingText(s) }) : h('span', { text: trackingText(s) }))
        : h('div', { class: 'sub', text: o.status === 'cancelled' ? 'This order was cancelled.' : 'No shipment record.' }));
      if (onTheWay) {
        body.appendChild(h('div', { class: 'row' }, on(h('button', { type: 'button', text: 'Mark delivered' }), 'click', function () {
          if (typeof window.confirm === 'function' && !window.confirm('Mark ' + o.orderNo + ' as delivered? The client will see it as Delivered.')) return;
          api('POST', '/api/admin/orders', { orderNo: o.orderNo, status: 'delivered', expectedStatus: o.status }).then(function (x) {
            if (!x.ok) { say($('pMsg'), (x.data && x.data.error) || 'Could not mark the order as delivered.', true); return; }
            say($('pMsg'), 'Marked as delivered.', false); load(); openOrder(o.orderNo);
          });
        })));
      }
    }
  }
  // ---------- wiring ----------
  function start() {
    on($('status'), 'change', load);
    if ($('type')) on($('type'), 'change', load);
    var timer = null;
    on($('search'), 'input', function () { if (timer) clearTimeout(timer); timer = setTimeout(load, 300); });
    on($('reload'), 'click', load);
    on($('csv'), 'click', downloadCsv);
    on($('pClose'), 'click', function () { state.open = ''; $('panel').classList.add('hidden'); });
    on($('all'), 'change', function () { state.orders.forEach(function (o) { state.picked[o.orderNo] = $('all').checked; }); drawRows(); });
    on($('printSel'), 'click', function () { var l = pickedList(); if (l.length && l.length <= MAX_PRINT) window.open(printUrl(l), '_blank', 'noopener'); });
    var preset = new URLSearchParams(location.search).get('orderNo');
    load().then(function () { if (preset && /^RDM-\d{4,}$/.test(preset)) openOrder(preset); });
  }
  if (window.AdminAuth && window.AdminAuth.require) window.AdminAuth.require({ onReady: function () { if (!state.started) { state.started = true; start(); } else load(); } });
  else start();
})();
