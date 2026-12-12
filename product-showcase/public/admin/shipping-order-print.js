/*
 * Printable shipping order(s): /admin/shipping-order-print.html?no=RDM-00012[,RDM-00013] (at most 25, one per page).
 * Reads GET /api/admin/shipping-orders?orderNos=... and draws every value with textContent. No prices. "Print / Save as PDF" is the browser's own.
 */
(function () {
  'use strict';
  var doc = document;
  var stateEl = doc.getElementById('state');
  var sheets = doc.getElementById('sheets');
  function h(tag, attrs, kids) {
    var el = doc.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { if (attrs[k] == null || attrs[k] === false) return; if (k === 'class') el.className = attrs[k]; else if (k === 'text') el.textContent = String(attrs[k]); else el.setAttribute(k, String(attrs[k])); });
    (Array.isArray(kids) ? kids : kids === undefined ? [] : [kids]).forEach(function (c) { if (c != null && c !== false) el.appendChild(typeof c === 'object' ? c : doc.createTextNode(String(c))); });
    return el;
  }
  function say(t) { stateEl.textContent = t; stateEl.style.display = t ? '' : 'none'; }
  function countryName(list, code) { var c = (list || []).filter(function (x) { return x.code === code; })[0]; return c ? c.name : code; }
  function sheet(o, countries) {
    var d = o.destination || {};
    var total = (o.lines || []).reduce(function (a, l) { return a + (Number(l.quantity) || 0); }, 0);
    var lines = (o.lines || []).map(function (l) {
      return h('tr', null, [h('td', { class: 'thumb-cell' }, window.AdminThumb ? window.AdminThumb.thumb(l.image) : null), h('td', { text: l.name || '' }), h('td', { text: l.sku || '' }), h('td', { text: l.colorName || '' }), h('td', { text: l.size || '' }), h('td', { class: 'num', text: String(l.quantity) })]);
    });
    return h('section', { class: 'sheet', 'data-order': o.orderNo }, [
      h('h1', { text: o.typeLabel ? 'Cyndi Global, ' + o.typeLabel : 'Cyndi Global, Shipping order' }),
      h('p', { class: 'sub', text: o.orderNo + ' \u00b7 ' + (o.created || '') + (o.clientName ? ' \u00b7 ' + o.clientName : '') }),
      h('h2', { text: 'Ship to' }),
      h('div', { class: 'shipto' }, [d.name, d.phone, [d.address1, d.address2].filter(Boolean).join(', '), [d.city, d.state, d.postalCode].filter(Boolean).join(', '), countryName(countries, d.countryCode)]
        .filter(Boolean).map(function (t) { return h('div', { text: t }); })),
      h('h2', { text: 'Items' }),
      h('table', null, [h('thead', null, h('tr', null, [h('th', { class: 'thumb-cell', text: '' }), h('th', { text: 'Product' }), h('th', { text: 'SKU' }), h('th', { text: 'Colour' }), h('th', { text: 'Size' }), h('th', { class: 'num', text: 'Quantity' })])),
        h('tbody', null, lines), h('tfoot', null, h('tr', null, [h('th', { colspan: 5, text: 'Total units' }), h('th', { class: 'num', text: String(total) })]))]),
      d.reference ? h('p', null, 'Reference: ' + d.reference) : null,
      d.note ? h('p', null, 'Note: ' + d.note) : null,
      h('h2', { text: 'Packing and carrier' }),
      h('div', { class: 'boxes' }, ['Carrier', 'Tracking number', 'Packed by', 'Date'].map(function (t) { return h('div', { class: 'box', text: t }); })),
    ]);
  }
  function load() {
    var raw = new URLSearchParams(location.search).get('no') || '';
    var list = raw.split(',').map(function (s) { return s.trim().toUpperCase(); }).filter(function (s) { return /^RDM-\d{4,}$/.test(s); }).slice(0, 25);
    if (!list.length) { say('No shipping order selected.'); return; }
    say('Loading...');
    fetch('/api/admin/shipping-orders?orderNos=' + encodeURIComponent(list.join(',')), { cache: 'no-store', credentials: 'same-origin' }).then(function (r) {
      if (r.status === 401) { if (window.AdminAuth) window.AdminAuth.requireLogin(); say('Please sign in.'); return null; }
      return r.ok ? r.json() : null;
    }).then(function (data) {
      if (!data) { if (!stateEl.textContent || stateEl.textContent === 'Loading...') say('Could not load the shipping orders.'); return; }
      while (sheets.firstChild) sheets.removeChild(sheets.firstChild);
      (data.orders || []).forEach(function (o) { sheets.appendChild(sheet(o, data.countries)); });
      say((data.orders || []).length ? '' : 'Nothing found.');
      doc.getElementById('count').textContent = (data.orders || []).length + ' shipping order(s)';
    }, function () { say('Could not load the shipping orders.'); });
  }
  doc.getElementById('printBtn').addEventListener('click', function () { window.print(); });
  if (window.AdminAuth && window.AdminAuth.require) window.AdminAuth.require({ onReady: load }); else load();
})();
