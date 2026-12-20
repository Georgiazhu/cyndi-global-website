/*
 * Portal "Shipping order" (inside the Requisitions tab): send goods from your stock at the Cyndi warehouse to ONE address.
 *   GET  /api/portal/shipping-orders               -> { stock[], orders[], countries[], limits, canCancel }
 *   GET  /api/portal/shipping-orders?orderNo=RDM-n -> { order }
 *   POST /api/portal/shipping-orders { action: 'preview' | 'create' | 'cancel', ... }
 * Three steps: 1 Products (your own stock, quantity per variant), 2 Destination, 3 Review and "Generate shipping order".
 * The order is Pending Cyndi until Cyndi ships it; the tracking then shows here. The server decides everything (company, stock, rights);
 * hiding a button is a convenience.
 *
 * Plain script, no bundler. Server values go in with textContent / createTextNode / setAttribute only, never innerHTML. No inline handlers.
 * The data is read the first time the Requisitions tab opens and again with Refresh.
 */
(function () {
  'use strict';
  function loginUrl() { return typeof PortalNext === 'object' ? PortalNext.loginUrl() : '/portal/login/'; }
  var doc = document;
  var root = doc.getElementById('shipRoot');
  var view = doc.getElementById('view-portals');
  if (!root || !view) return;
  var FIELDS = [
    ['name', 'Contact name', 120, true], ['phone', 'Phone', 40, true], ['countryCode', 'Country', 2, true], ['state', 'State or province', 80, false],
    ['city', 'City', 120, true], ['postalCode', 'Postal code', 40, false], ['address1', 'Address line 1', 200, true], ['address2', 'Address line 2', 200, false],
    ['reference', 'Reference', 60, false], ['note', 'Note for Cyndi', 300, false],
  ];
  var state = {
    loaded: false, loading: false, data: null, error: '', mode: 'list', step: 1, q: '', qty: {}, dest: {}, fieldErrors: {}, lineErrors: [], shortages: [],
    review: null, key: '', busy: false, message: '', detail: null, done: null, cancelError: '', moreBusy: false, moreError: '',
  };
  function h(tag, attrs, kids) {
    var el = doc.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'value') el.value = v;
      else if (k === 'disabled') el.disabled = true;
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
  function on(el, type, fn) { el.addEventListener(type, fn); return el; }
  function btn(text, cls, fn, extra) {
    var b = h('button', Object.assign({ type: 'button', class: 'btn ' + (cls || ''), text: text }, extra || {}));
    return fn ? on(b, 'click', fn) : b;
  }
  var TH = window.CyndiThumb || { thumb: function () { return h('span', { class: 'cy-thumb cy-thumb-empty' }); }, colour: function (name) { return h('span', { text: name || '\u2014' }); } };
  function httpHref(u) { return typeof u === 'string' && /^https?:\/\//i.test(u) ? u : ''; }
  function vkey(p, v) { return p.productId + '\u0001' + v.colorId + '\u0001' + v.size; }
  function randomKey() {
    var a = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(a);
    else a.forEach(function (_, i) { a[i] = Math.floor(Math.random() * 256); });
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  // One read or write. CyndiTabs.request also serves the ?preview=1 sample data; without it a plain fetch does the same.
  function call(method, url, body) {
    var T = window.CyndiTabs;
    if (T && typeof T.request === 'function') return T.request(method, url, body);
    var init = { method: method, cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } };
    if (body) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    return fetch(url, init).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (data) { return { status: r.status, ok: r.ok && !!data, data: data, code: data && data.code || '', message: data && data.error || '' }; });
    }, function () { return { status: 0, ok: false, data: null, code: '', message: '' }; });
  }
  function lines() {
    var out = [];
    ((state.data && state.data.stock) || []).forEach(function (p) {
      p.variants.forEach(function (v) {
        var q = n(state.qty[vkey(p, v)]);
        if (q > 0) out.push({ productId: p.productId, colorId: v.colorId, size: v.size, quantity: q, name: p.name, sku: p.sku, colorName: v.colorName, colorHex: v.colorHex, image: v.image || p.image, available: v.available });
      });
    });
    return out;
  }
  function products() { var seen = {}; lines().forEach(function (l) { seen[l.productId] = 1; }); return Object.keys(seen).length; }
  function units() { return lines().reduce(function (a, l) { return a + l.quantity; }, 0); }
  function destBody() { var d = {}; FIELDS.forEach(function (f) { d[f[0]] = String(state.dest[f[0]] == null ? '' : state.dest[f[0]]); }); return d; }
  function lineBody() { return lines().map(function (l) { return { productId: l.productId, colorId: l.colorId, size: l.size, quantity: l.quantity }; }); }
  function pill(statusWord) {
    var word = statusWord || 'Pending Cyndi';
    return h('span', { class: 'pill ' + (window.CyndiStatus ? window.CyndiStatus.statusClass(word) : 'st-idle'), text: word });
  }
  function trackingCell(s) {
    if (!s) return h('span', { text: '\u2014' });
    var link = httpHref(s.trackingUrl);
    var label = [s.carrier, s.trackingNo].filter(Boolean).join(' ') || 'Shipped';
    return link ? h('a', { href: link, target: '_blank', rel: 'noopener noreferrer', text: label }) : h('span', { text: label });
  }
  // One text line for the address the server saved (never built from what is typed in the form).
  function addressLine(a) {
    if (!a) return '';
    return [a.name, [a.address1, a.address2].filter(Boolean).join(', '), [a.postalCode, a.city].filter(Boolean).join(' '), a.state, a.countryCode].filter(Boolean).join(', ');
  }
  // ---------- list ----------
  function renderList() {
    var d = state.data;
    if (state.done) {
      var to = addressLine(state.done.address);
      root.appendChild(h('div', { class: 'info ship-done', role: 'status', 'data-state': 'done' }, [
        h('b', { text: 'Shipping order ' + state.done.orderNo }), ' was created and is ' + String(state.done.statusWord || 'pending cyndi').toLowerCase() + '.' + (to ? ' Ships to ' + to + '.' : ''),
      ]));
    }
    if (state.error) {
      var again = btn('Retry', 'gray ship-retry', function () { load(true); });
      root.appendChild(h('div', { class: 'info', role: 'alert', 'data-state': 'error' }, ['Could not refresh the list. ', again]));
      if (state.done) {
        var open = btn('Open ' + state.done.orderNo, 'gray small', function () { openDetail(state.done.orderNo); });
        open.setAttribute('data-order', state.done.orderNo);
        root.appendChild(open);
      }
      return;
    }
    var rows = (d.orders || []).map(function (o) {
      var view = btn('View', 'gray small', function () { openDetail(o.orderNo); });
      view.setAttribute('data-order', o.orderNo);
      return h('tr', { 'data-order': o.orderNo }, [
        h('td', null, h('b', { class: 'order-no', text: o.orderNo })), h('td', { text: o.created }),
        h('td', { text: [o.to.name, [o.to.city, o.to.country].filter(Boolean).join(', ')].filter(Boolean).join(' \u00b7 ') }),
        h('td', { class: 'ship-num', text: fmt(o.units) }), h('td', { class: 'ship-status' }, pill(o.statusWord)), h('td', null, trackingCell(o.shipment)), h('td', null, view),
      ]);
    });
    if (!rows.length) rows = [h('tr', null, h('td', { colspan: 7, class: 'ship-empty', text: 'No shipping orders yet.' }))];
    var heads = ['Number', 'Created', 'To', 'Units', 'Status', 'Tracking', ''];
    root.appendChild(h('div', { class: 'section' }, [h('h2', { text: 'Shipping orders' }), h('div', { class: 'body tight' }, h('table', { class: 'ship-table' }, [
      h('thead', null, h('tr', null, heads.map(function (t) { return h('th', { scope: 'col', text: t }); }))), h('tbody', null, rows),
    ]))]));
    var shown = (d.orders || []).length, total = n(d.ordersTotal);
    if (total > shown) {
      var more = btn(state.moreBusy ? 'Loading\u2026' : 'Show more', 'gray small ship-more', showMore);
      if (state.moreBusy) more.setAttribute('disabled', 'disabled');
      root.appendChild(h('div', { class: 'info ship-count', role: 'status' }, ['Showing ' + fmt(shown) + ' of ' + fmt(total) + '. ', more, state.moreError ? ' ' + state.moreError : '']));
    }
  }
  // The next page of the list: appended after the rows already shown (an order already listed is not added twice).
  function showMore() {
    var d = state.data;
    if (!d || state.moreBusy) return;
    state.moreBusy = true; state.moreError = '';
    render();
    call('GET', '/api/portal/shipping-orders?offset=' + (d.orders || []).length).then(function (x) {
      state.moreBusy = false;
      if (x.status === 401) { location.replace(loginUrl()); return; }
      if (x.ok && x.data && Array.isArray(x.data.orders)) {
        var have = {};
        d.orders.forEach(function (o) { have[o.orderNo] = 1; });
        d.orders = d.orders.concat(x.data.orders.filter(function (o) { return !have[o.orderNo]; }));
        if (typeof x.data.ordersTotal === 'number') d.ordersTotal = x.data.ordersTotal;
      } else state.moreError = 'Could not load more orders. Try again.';
      render();
    });
  }
  // ---------- detail ----------
  function renderDetail() {
    var o = state.detail;
    root.appendChild(crumb('Shipping orders', state.detailNo || (o && o.orderNo) || '', toList, o ? { at: state.updatedAt, busy: state.reloading, fn: function () { openDetail(state.detailNo, true); } } : null));
    if (!o) { root.appendChild(h('div', { class: 'info', 'data-state': 'loading', text: state.error || 'Loading\u2026' })); return; }
    var d = o.destination;
    var kv = function (k, v) { return v ? h('div', { class: 'ship-kv' }, [h('span', { class: 'ship-k', text: k }), h('span', { text: v })]) : null; };
    var body = [
      h('div', { class: 'ship-head' }, [h('b', { text: o.orderNo }), ' ', pill(o.statusWord), h('span', { class: 'ship-sub', text: ' Created ' + o.created })]),
      o.editedByCyndi ? h('div', { class: 'info ship-edited', text: 'Cyndi corrected the destination of this order.' }) : null,
      h('h3', { text: 'Ship to' }),
      kv('Contact', d.name), kv('Phone', d.phone), kv('Address', [d.address1, d.address2].filter(Boolean).join(', ')),
      kv('City', [d.city, d.state, d.postalCode].filter(Boolean).join(', ')), kv('Country', d.countryCode), kv('Reference', d.reference), kv('Note for Cyndi', d.note),
      h('h3', { text: 'Items' }),
      h('table', { class: 'ship-table' }, [h('thead', null, h('tr', null, ['Product', 'Colour', 'Size', 'Quantity'].map(function (t) { return h('th', { scope: 'col', text: t }); }))),
        h('tbody', null, o.lines.map(function (l) { return h('tr', null, [h('td', null, prodCell(l.name, l.sku, [l.image])), h('td', null, TH.colour(l.colorName, l.colorHex, '')), h('td', { text: l.size || '\u2014' }), h('td', { class: 'ship-num', text: fmt(l.quantity) })]); }))]),
      h('h3', { text: 'Shipment' }),
      o.shipment ? h('div', null, trackingCell(o.shipment)) : h('div', { class: 'ship-sub', text: o.status === 'cancelled' ? 'This order was cancelled.' : 'Cyndi has not shipped this order yet.' }),
    ];
    if (o.status === 'processing' && state.data && state.data.canCancel) {
      body.push(h('div', { class: 'footbar' }, btn('Cancel this order', 'gray ship-cancel', function () { cancelOrder(o.orderNo); })));
      if (state.cancelError) body.push(h('div', { class: 'np-error', role: 'alert', text: state.cancelError }));
    }
    root.appendChild(h('div', { class: 'section' }, [h('h2', { text: 'Shipping order' }), h('div', { class: 'body' }, body)]));
  }
  // ---------- wizard ----------
  function prodCell(name, sku, urls) {
    return h('div', { class: 'ship-prod' }, [TH.thumb(urls, 'ship-thumb'), h('span', null, [h('b', { text: name || 'Product' }), sku ? h('div', { class: 'ship-sub', text: sku }) : null])]);
  }
  var STEP_NAMES = ['Products', 'Destination', 'Review'];
  // The same step view as the project page (.ps-stepper): done steps are links back, the current one is marked, later ones are not clickable.
  function steps() {
    var list = h('ol', { class: 'ps-stepper ship-stepper' });
    STEP_NAMES.forEach(function (t, i) {
      var no = i + 1, st = no < state.step ? 'done' : no === state.step ? 'current' : 'locked';
      var kids = [h('span', { class: 'ps-dot', text: st === 'done' ? '\u2713' : String(no) }), h('span', { class: 'ps-label', text: t }),
        h('span', { class: 'ps-vh', text: ' (' + (st === 'done' ? 'done' : st === 'current' ? 'current step' : 'not yet') + ')' })];
      var cls = 'ps-step ps-' + st + ' ship-step';
      var item;
      if (st === 'done') {
        item = h('button', { type: 'button', class: cls, title: t, 'data-step': no }, kids);
        on(item, 'click', function () { goStep(no); });
      } else item = h('span', { class: cls, 'aria-disabled': 'true', 'aria-current': st === 'current' ? 'step' : null, 'data-step': no }, kids);
      list.appendChild(h('li', { class: no > 1 && no <= state.step ? 'ps-on' : '' }, item));
    });
    var wrap = h('div', { class: 'ship-stepwrap' }, list);
    wrap.appendChild(h('div', { class: 'ship-summary', 'data-summary': '1', text: summaryText() }));
    return wrap;
  }
  function summaryText() {
    var n1 = products(), u = units();
    return n1 ? n1 + ' product' + (n1 === 1 ? '' : 's') + ', ' + fmt(u) + ' unit' + (u === 1 ? '' : 's') : '';
  }
  function refreshSummary() { var el = root.querySelector('.ship-summary'); if (el) el.textContent = summaryText(); }
  var destSaver = null;
  function goStep(no) {
    if (no >= state.step || state.busy) return;
    if (destSaver) destSaver();
    state.step = no; state.message = ''; state.shortages = []; render();
  }
  function shortageBox() {
    if (!state.shortages.length) return null;
    return h('div', { class: 'np-error ship-short', role: 'alert' }, [
      h('div', { text: 'Not enough stock. Nothing was created. Please lower these quantities:' }),
      h('ul', null, state.shortages.map(function (s) {
        return h('li', { text: s.name + (s.colorName ? ' / ' + s.colorName : '') + (s.size ? ' / ' + s.size : '') + ': you asked for ' + fmt(s.requested) + ', ' + fmt(s.available) + ' available' });
      })),
    ]);
  }
  function stepProducts() {
    var lim = state.data.limits || { maxLines: 300, maxUnits: 200000 };
    var search = h('input', { type: 'search', class: 'ship-search', placeholder: 'Search product, colour or size', 'aria-label': 'Search your stock', maxlength: '60', value: state.q });
    var list = h('div', { class: 'ship-products' });
    var total = h('div', { class: 'ship-total', 'data-total': '1' });
    var next = btn('Next: destination', 'ship-next', function () { state.step = 2; state.shortages = []; render(); });
    function totals() {
      var l = lines(), u = units();
      var tooMany = l.length > lim.maxLines || u > lim.maxUnits;
      total.textContent = l.length + ' line(s), ' + fmt(u) + ' unit(s)' + (tooMany ? ' \u2014 at most ' + lim.maxLines + ' lines and ' + fmt(lim.maxUnits) + ' units' : '');
      next.disabled = !l.length || tooMany;
      refreshSummary();
    }
    function draw() {
      clear(list);
      var q = state.q.trim().toLowerCase();
      var shown = 0;
      state.data.stock.forEach(function (p) {
        var vs = p.variants.filter(function (v) { return !q || [p.name, p.sku, v.colorName, v.size].some(function (t) { return String(t || '').toLowerCase().indexOf(q) !== -1; }); });
        if (!vs.length) return;
        vs.forEach(function (v) {
          shown++;
          var k = vkey(p, v);
          var input = h('input', { type: 'number', class: 'ship-qty', min: '0', max: String(v.available), step: '1', inputmode: 'numeric', 'aria-label': 'Quantity of ' + p.name + ' ' + (v.colorName || '') + ' ' + (v.size || ''), value: state.qty[k] ? String(state.qty[k]) : '' });
          on(input, 'input', function () {
            var x = Math.floor(n(input.value));
            state.qty[k] = x > 0 ? Math.min(x, v.available) : 0;
            if (x > v.available) input.value = String(v.available);
            totals();
          });
          list.appendChild(h('label', { class: 'ship-variant', 'data-sku': p.sku || '' }, [
            prodCell(p.name, p.sku, [v.image, p.image]),
            h('span', { class: 'ship-col' }, TH.colour(v.colorName, v.colorHex, v.image)),
            h('span', { class: 'ship-col', text: v.size || 'One size' }),
            h('span', { class: 'ship-sub ship-avail', text: fmt(v.available) + ' available' }),
            input,
          ]));
        });
      });
      if (!shown) list.appendChild(h('div', { class: 'ship-empty', text: state.data.stock.length ? 'Nothing matches your search.' : 'You have no stock to ship yet. Goods appear here after Cyndi receives them.' }));
    }
    on(search, 'input', function () { state.q = search.value; draw(); });
    draw(); totals();
    return h('div', { class: 'section' }, [h('h2', { text: 'Choose products' }), h('div', { class: 'body' }, [
      shortageBox(), h('div', { class: 'ship-tools' }, search), list, total, h('div', { class: 'footbar' }, [btn('Cancel', 'gray', toList), next]),
    ])]);
  }
  function stepDestination() {
    var inputs = {};
    var grid = h('div', { class: 'cfg-grid' }, FIELDS.map(function (f) {
      var key = f[0], label = f[1], max = f[2], req = f[3];
      var control;
      if (key === 'countryCode') {
        control = h('select', { id: 'ship-f-' + key }, [h('option', { value: '', text: 'Choose a country' })].concat((state.data.countries || []).map(function (c) { return h('option', { value: c.code, text: c.name }); })));
        control.value = state.dest[key] || '';
      } else if (key === 'note') control = h('textarea', { id: 'ship-f-' + key, maxlength: String(max), value: state.dest[key] || '' });
      else control = h('input', { id: 'ship-f-' + key, type: key === 'phone' ? 'tel' : 'text', maxlength: String(max), value: state.dest[key] || '', autocomplete: 'off' });
      on(control, 'input', function () { state.dest[key] = control.value; });
      on(control, 'change', function () { state.dest[key] = control.value; });
      inputs[key] = control;
      return h('div', { class: 'field' + (key === 'note' || key === 'address1' || key === 'address2' ? ' full' : '') }, [
        h('label', { for: 'ship-f-' + key, text: label + (req ? ' *' : '') }), control,
        key === 'reference' ? h('small', { class: 'ship-sub', text: 'Do not put personal details in Reference.' }) : null,
        state.fieldErrors[key] ? h('small', { class: 'ship-err', role: 'alert', text: state.fieldErrors[key] }) : null,
      ]);
    }));
    function valid() { return FIELDS.every(function (f) { return !f[3] || String(inputs[f[0]].value || '').trim(); }); }
    function sync() { FIELDS.forEach(function (f) { state.dest[f[0]] = inputs[f[0]].value; }); next.disabled = state.busy || !valid(); }
    destSaver = function () { FIELDS.forEach(function (f) { state.dest[f[0]] = inputs[f[0]].value; }); };
    var next = btn('Next: review', 'ship-next', function () {
      FIELDS.forEach(function (f) { state.dest[f[0]] = inputs[f[0]].value; });
      state.fieldErrors = {};
      FIELDS.forEach(function (f) { if (f[3] && !String(state.dest[f[0]] || '').trim()) state.fieldErrors[f[0]] = f[1] + ' is required'; });
      if (Object.keys(state.fieldErrors).length) { render(); return; }
      review();
    }, state.busy ? { disabled: true } : null);
    FIELDS.forEach(function (f) { on(inputs[f[0]], 'input', sync); on(inputs[f[0]], 'change', sync); });
    sync();
    return h('div', { class: 'section' }, [h('h2', { text: 'Destination' }), h('div', { class: 'body' }, [
      h('p', { class: 'ship-sub', text: 'One address per shipping order. Cyndi arranges the carrier and adds the tracking.' }), grid,
      state.message ? h('div', { class: 'np-error', role: 'alert', text: state.message }) : null,
      h('div', { class: 'footbar' }, [btn('Back', 'gray', function () { FIELDS.forEach(function (f) { state.dest[f[0]] = inputs[f[0]].value; }); state.step = 1; render(); }), next]),
    ])]);
  }
  function stepReview() {
    var r = state.review, d = destBody();
    var country = ((state.data.countries || []).filter(function (c) { return c.code === d.countryCode; })[0] || {}).name || d.countryCode;
    var rows = r.lines.map(function (l) {
      return h('tr', { class: l.status === 'ok' ? '' : 'ship-bad' }, [
        h('td', null, prodCell(l.name, '', [l.image])), h('td', null, TH.colour(l.colorName, l.colorHex, '')), h('td', { text: l.size || '\u2014' }), h('td', { class: 'ship-num', text: fmt(l.quantity) }),
        h('td', { class: 'ship-num', text: l.status === 'ok' ? fmt(l.available) + ' available' : 'only ' + fmt(l.available) }),
      ]);
    });
    var go = btn(state.busy ? 'Creating\u2026' : 'Generate shipping order', 'ship-generate', create, state.busy || !r.ok ? { disabled: true } : null);
    return h('div', { class: 'section' }, [h('h2', { text: 'Review' }), h('div', { class: 'body' }, [
      shortageBox(),
      h('h3', { text: 'Ship to' }),
      h('div', { class: 'ship-addr' }, [d.name, d.phone, [d.address1, d.address2].filter(Boolean).join(', '), [d.city, d.state, d.postalCode].filter(Boolean).join(', '), country, d.reference ? 'Reference: ' + d.reference : '', d.note ? 'Note: ' + d.note : '']
        .filter(Boolean).map(function (t) { return h('div', { text: t }); })),
      (r.warnings || []).map(function (w) { return h('div', { class: 'info', text: w }); }),
      h('h3', { text: 'Items (' + fmt(r.units) + ' unit(s))' }),
      h('table', { class: 'ship-table' }, [h('thead', null, h('tr', null, ['Product', 'Colour', 'Size', 'Quantity', 'Stock now'].map(function (t) { return h('th', { scope: 'col', text: t }); }))), h('tbody', null, rows)]),
      state.message ? h('div', { class: 'np-error', role: 'alert', text: state.message }) : null,
      state.conflict ? btn('Open ' + state.conflict, 'gray small', function () { var no = state.conflict; state.conflict = null; state.message = ''; openDetail(no); }) : null,
      h('div', { class: 'footbar' }, [btn('Back', 'gray', function () { state.step = 2; state.message = ''; state.conflict = null; render(); }), go]),
    ])]);
  }
  function renderWizard() {
    if (state.step !== 2) destSaver = null;
    root.appendChild(crumb('Shipping orders', 'New shipping order', toList));
    root.appendChild(steps());
    root.appendChild(state.step === 1 ? stepProducts() : state.step === 2 ? stepDestination() : stepReview());
  }
  // ---------- actions ----------
  function startNew() {
    if (state.mode === 'list') pushStep();
    state.mode = 'wizard'; state.step = 1; state.qty = {}; state.q = ''; state.shortages = []; state.fieldErrors = {}; state.message = ''; state.done = null; state.review = null; state.key = ''; state.dest = {}; state.conflict = null;
    if (!state.loaded) { load(true); return; }
    render();
  }
  function applyServerErrors(x) {
    state.fieldErrors = {}; state.message = x.message || 'Could not complete the request.';
    var det = x.data && x.data.details;
    if (det && Array.isArray(det.fields) && det.fields.length) {
      det.fields.forEach(function (f) { state.fieldErrors[f.field] = f.message; });
      state.step = 2; state.message = 'Please check the highlighted fields.';
    } else if (det && Array.isArray(det.lines) && det.lines.length) {
      state.step = 1; state.message = det.lines.map(function (l) { return (l.n ? 'Line ' + l.n + ': ' : '') + l.message; }).join(' ');
    }
  }
  function review() {
    state.busy = true; state.message = ''; render();
    call('POST', '/api/portal/shipping-orders', { action: 'preview', destination: destBody(), lines: lineBody() }).then(function (x) {
      state.busy = false;
      if (x.status === 401) { location.replace(loginUrl()); return; }
      if (x.ok && x.data) {
        state.review = x.data; state.shortages = x.data.ok ? [] : (x.data.shortages || []);
        if (!state.key) state.key = randomKey();
        state.step = 3;
      } else applyServerErrors(x);
      render();
    });
  }
  function create() {
    state.busy = true; state.message = ''; render();
    call('POST', '/api/portal/shipping-orders', { action: 'create', requestKey: state.key, destination: destBody(), lines: lineBody() }).then(function (x) {
      state.busy = false;
      if (x.status === 401) { location.replace(loginUrl()); return; }
      if (x.ok && x.data && x.data.orderNo) {
        state.done = x.data; state.mode = 'list'; state.review = null; state.shortages = [];
        staleInventory();
        load(true); return;
      }
      if (x.status === 409 && x.data && x.data.details && x.data.details.shortages) {
        state.shortages = x.data.details.shortages; state.step = 1; state.message = '';
        load(true); return; // fresh stock numbers; the quantities you typed are kept
      }
      if (x.status === 409 && x.code === 'REQUEST_CONFLICT' && x.data && x.data.details && x.data.details.orderNo) {
        var c = x.data.details;
        state.conflict = c.orderNo;
        state.message = 'This request was already saved as ' + c.orderNo + (c.summary ? ' (address ' + c.summary + ')' : '') + '. Start a new order for different details.';
        render();
        return;
      }
      applyServerErrors(x);
      render();
    });
  }
  function openDetail(no, keep) {
    if (!keep && state.mode === 'list') pushStep();
    state.detailNo = no; state.mode = 'detail'; state.cancelError = ''; state.error = '';
    if (keep) state.reloading = true; else state.detail = null;
    render();
    call('GET', '/api/portal/shipping-orders?orderNo=' + encodeURIComponent(no)).then(function (x) {
      state.reloading = false;
      if (x.ok && x.data && x.data.order) { state.detail = x.data.order; state.updatedAt = Date.now(); } else if (!keep) state.error = 'This shipping order could not be loaded.';
      render();
    });
  }
  // A created or cancelled order reserves or returns stock: the Inventory tab must read its numbers again on the next visit.
  function staleInventory() { var inv = window.CyndiPortalInventory; if (inv && typeof inv.invalidate === 'function') inv.invalidate(); }
  function cancelOrder(no) {
    if (typeof window.confirm === 'function' && !window.confirm('Cancel shipping order ' + no + '? The reserved stock goes back to your inventory.')) return;
    call('POST', '/api/portal/shipping-orders', { action: 'cancel', orderNo: no }).then(function (x) {
      if (x.ok) { state.mode = 'list'; state.detail = null; staleInventory(); load(true); return; }
      state.cancelError = x.message || 'Could not cancel this order.'; render();
    });
  }
  // ---------- load and render ----------
  // Tab header (heading, one-line explanation, "+ New" button) is only for the list view; other views show a breadcrumb instead.
  function setHead(on) { var e = doc.getElementById('shipHead'); if (e) e.classList[on ? 'remove' : 'add']('hidden'); }
  function crumb(first, last, back, reload) {
    var kids = [btn(first, 'req-crumb-link', back), h('span', { class: 'req-crumb-sep', 'aria-hidden': 'true', text: ' \u203a ' }), h('span', { class: 'req-crumb-last', 'aria-current': 'page', text: last })];
    if (reload) kids.push(btn(reload.busy ? '\u21bb Updating\u2026' : '\u21bb Updated ' + clock(reload.at), 'req-crumb-reload', reload.fn, { 'aria-label': 'Reload', 'data-reload': '1', disabled: !!reload.busy }));
    return h('nav', { class: 'req-crumb', 'aria-label': 'Breadcrumb', 'data-state': 'crumb' }, kids);
  }
  // Local time HH:MM of the last successful load.
  function clock(ms) { var d = new Date(ms || Date.now()); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  // One history entry per step away from the list, so the browser Back button returns to the list.
  function pushStep() { state.goTop = true;  try { if (window.history && window.history.pushState) window.history.pushState(null, '', window.location.href); } catch { /* the page still works */ } }
  if (typeof window.addEventListener === 'function') window.addEventListener('popstate', function () { if (state.mode !== 'list' && active()) { toList(); } });
  function toList(fromTab) { state.goTop = fromTab !== true; state.mode = 'list'; state.detail = null; state.cancelError = ''; render(); }
  function render() { keepView(renderNow); }
  // Redraws the whole root but keeps the reader where they were: the page scroll, the focused control and the root height (so the page does not shrink and clamp the scroll).
  // Real navigation (list, campaign, form, detail) sets goTop and then scrolls to the top of the tab content. Paging (Previous / Next) does not move the page at all.
  function focusSig() {
    var a = doc.activeElement;
    if (!a || !a.tagName || a === doc.body || typeof root.contains !== 'function' || !root.contains(a)) return null;
    return { tag: String(a.tagName).toLowerCase(), id: a.id || '', cls: a.className || '', txt: String(a.tagName).toUpperCase() === 'BUTTON' ? a.textContent : '' };
  }
  function focusBack(sig) {
    if (!sig) return;
    var all = root.querySelectorAll(sig.tag);
    for (var i = 0; i < all.length; i++) {
      var e = all[i];
      if (sig.id ? e.id === sig.id : (e.className === sig.cls && (!sig.txt || e.textContent === sig.txt))) { if (e.focus) e.focus({ preventScroll: true }); return; }
    }
  }
  function keepView(fn) {
    var y = window.pageYOffset || 0, hh = root.offsetHeight || 0, sig = focusSig(), top = state.goTop;
    state.goTop = false;
    if (hh && root.style) root.style.minHeight = hh + 'px';
    fn();
    focusBack(sig);
    var release = function () {
      if (root.style) root.style.minHeight = '';
      if (top) { if (root.scrollIntoView) root.scrollIntoView(); }
      else if ((window.pageYOffset || 0) !== y && typeof window.scrollTo === 'function') window.scrollTo(0, y);
    };
    if (typeof window.requestAnimationFrame === 'function' && hh) window.requestAnimationFrame(release); else release();
  }
  function renderNow() {
    clear(root);
    setHead(state.mode === 'list');
    if (state.error && !state.data && state.mode !== 'detail') {
      root.appendChild(h('div', { class: 'info', role: 'alert', 'data-state': 'error' }, [state.error + ' ', btn('Try again', 'gray ship-retry', function () { load(true); })]));
      return;
    }
    if (!state.data) { root.appendChild(h('div', { class: 'info', 'data-state': 'loading', text: 'Loading\u2026' })); return; }
    if (state.mode === 'wizard') renderWizard();
    else if (state.mode === 'detail') renderDetail();
    else renderList();
  }
  function load(force) {
    if (state.loading || (state.loaded && !force)) return Promise.resolve();
    state.loading = true; state.error = '';
    render();
    return call('GET', '/api/portal/shipping-orders').then(function (x) {
      state.loading = false;
      if (x.status === 401) { location.replace(loginUrl()); return; }
      if (x.ok && x.data && Array.isArray(x.data.stock) && Array.isArray(x.data.orders)) { state.data = x.data; state.loaded = true; state.error = ''; }
      else state.error = x.status === 403 ? 'Your role cannot create shipping orders.' : 'Shipping orders could not be loaded right now.';
      render();
    });
  }
  function active() { return view.classList && view.classList.contains('active'); }
  if (typeof MutationObserver === 'function') new MutationObserver(function () { if (active()) load(false); }).observe(view, { attributes: true, attributeFilter: ['class'] });
  var card = doc.getElementById('shipNewBtn');
  if (card) on(card, 'click', function () { startNew(); if (root.scrollIntoView) root.scrollIntoView(); });
  if (active()) load(false);
  else render();
  root.setAttribute('data-ready', '1');
  window.CyndiPortalShipping = { load: load, render: render, state: state, showList: function () { toList(true); }, start: startNew };
})();
