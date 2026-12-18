/*
 * Staff Purchase order step (project.html, step "Purchase order"; phase D of the admin redesign).
 *   Left:  the orders of the project (number, combined status pill, what Cyndi has to do, total, shipment line).
 *   Right: the selected order: price block (the client's question, acceptance, offers history), lines with editable decoration / setup fee / print fee
 *          per line, the shipping charge, Save fees, Send final price or Revise and resend, the status pipeline (processing, shipped, in transit,
 *          delivered; moving an order whose price is not accepted shows a warning but never blocks) and the Shipments block (tracking, events, photos).
 *   Toolbar: Create order for the client (the same gated path as the client's order) and Mark project completed.
 * Server: only existing admin routes plus the one read route of this phase.
 *   GET  /api/admin/projects/:no/orders
 *   POST /api/admin/projects { action: previewClientOrder | createOrderForClient | updateOrderPricing | sendFinalPrice }
 *   POST /api/admin/orders { orderNo, status, expectedStatus }       (status pipeline)
 *   shipments: admin-shipments-panel.js        stock receipts: admin-receipts-panel.js (Receive into stock; deep link &panel=receive)
 * Every server value goes in with textContent (T.h), never innerHTML. Deep link: &order=ORD-.. selects the order.
 *   CyndiAdminOrders.render(panel, detail, { order, call, say, onSelect, refreshHeader, onComplete })
 *   pure: nextAction(order)  staffTone(order)  money(n)  summarise(order, edits, shipping)  pipeline(order)  errorText(code, fallback)
 */
(function (global) {
  'use strict';
  var enc = encodeURIComponent;
  var MAX_SHIPPING = 1000000;
  function num(v) { var n = Number(v); return Number.isFinite(n) ? n : 0; }
  function round2(n) { return Math.round(num(n) * 100) / 100; }
  function round3(n) { return Math.round(num(n) * 1000) / 1000; }
  function money(n) { return '$' + round2(n).toFixed(2); }
  function when(iso) { return iso ? String(iso).slice(0, 16).replace('T', ' ') : ''; }
  function day(iso) { return iso ? String(iso).slice(0, 10) : ''; }
  function safeImg(u) { return typeof u === 'string' && /^(\/[^/]|https?:\/\/)/.test(u) ? u : ''; }

  // ---------- pure helpers (tested without a DOM) ----------
  /** What the staff has to do next on this order: { text, tone: 'action' | 'wait' | '' }. */
  function nextAction(o) {
    if (!o || o.status === 'cancelled') return { text: '', tone: '' };
    if (o.priceState === 'estimate') return { text: 'Set the fees and send the final price', tone: 'action' };
    if (o.priceState === 'questioned') return { text: 'The client questioned the price: revise and resend', tone: 'action' };
    var ship = o.shipment || { count: 0, withTracking: 0 };
    var stale = o.priceState === 'offered';
    if (o.status === 'processing' && !ship.count) return { text: 'Add the shipment and tracking', tone: 'action' };
    if ((o.status === 'shipped' || o.status === 'in_transit') && !ship.withTracking) return { text: 'Add the tracking number', tone: 'action' };
    if (stale) return { text: 'Waiting for the client to accept the price', tone: 'wait' };
    return { text: '', tone: '' };
  }
  /** Pill tone for the staff: amber when Cyndi must act, blue when the client or the factory has the turn, green when settled, grey when closed. */
  function staffTone(o) {
    if (!o) return 'closed';
    if (o.status === 'cancelled') return 'closed';
    if (nextAction(o).tone === 'action' || o.needsCyndi) return 'action';
    if (o.stage && o.stage.tone === 'ok') return 'done';
    if (o.stage && o.stage.tone === 'grey') return 'closed';
    return 'wait';
  }
  /** Totals of the working copy from the typed values. edits: [{ setupFee, printFee }] by line index. */
  function summarise(o, edits, shipping) {
    var goods = 0; var fees = 0;
    (o.lines || []).forEach(function (l, i) {
      var e = (edits && edits[i]) || { setupFee: l.setupFee, printFee: l.printFee };
      // each line is rounded like the server does (goods, then fees), then added
      goods += round2(num(l.qty) * num(l.unitPrice));
      fees += round2(Math.max(0, num(e.setupFee)) + num(l.qty) * round3(Math.max(0, num(e.printFee))) + num(l.additionalFee));
    });
    var ship = Math.max(0, num(shipping));
    return { goods: round2(goods), fees: round2(fees), shipping: round2(ship), total: round2(goods + fees + ship) };
  }
  /** The status pipeline as steps: Processing, Shipped, In transit, Delivered (state done | on | todo). A cancelled order has none. */
  function pipeline(o) {
    if (!o || o.status === 'cancelled') return [];
    var order = ['processing', 'shipped', 'in_transit', 'delivered'];
    var at = order.indexOf(o.status);
    var names = { processing: 'Processing', shipped: 'Shipped', in_transit: 'In transit', delivered: 'Delivered' };
    return order.map(function (k, i) { return { key: k, label: names[k], state: at < 0 ? 'todo' : i < at ? 'done' : i === at ? 'on' : 'todo' }; });
  }
  var ERR = {
    PRICE_ACCEPTED: 'The client accepted this price, so it can no longer be changed.',
    STALE_VERSION: 'The order changed meanwhile. It was reloaded, please check it and try again.',
    PRICE_FIXED: 'This order was placed before price offers existed, so its price is final.',
    ORDER_CANCELLED: 'This order is cancelled.',
    NO_AMOUNT: 'The order has no priced lines.',
    BAD_SHIPPING: 'Enter the shipping charge as a number (0 or more).',
    PROJECT_COMPLETED: 'This project is completed, so no further orders can be created.',
    PROJECT_NO_CLIENT: 'This project has no client, so no order can be created.',
  };
  function errorText(code, fallback) { return ERR[code] || fallback || 'Could not do this. Nothing was changed.'; }

  function render(panel, d, opts) {
    var T = global.CyndiTabs;
    var doc = global.document;
    opts = opts || {};
    if (!T || !T.h) { panel.appendChild(doc.createTextNode('The Purchase order workspace could not be loaded. Reload the page.')); return null; }
    var h = T.h;
    var projectNo = d.project.projectNo;
    var st = { data: null, sel: opts.order || null, seq: 0, shp: null };
    var live = T.liveRegion();
    var body = h('div', { class: 'as-ow-body' });
    panel.appendChild(h('h2', { class: 'as-h2', text: 'Purchase order' }));
    panel.appendChild(live.el);
    panel.appendChild(body);

    function say(text, err) { live.say(text, err ? 'err' : 'ok'); }
    function call(method, url, payload) {
      if (typeof opts.call === 'function') return opts.call(method, url, payload);
      var init = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
      if (payload !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(payload); }
      return global.fetch(url, init).then(function (r) { return r.json().catch(function () { return null; }).then(function (x) { return { status: r.status, ok: r.ok, data: x }; }); },
        function () { return { status: 0, ok: false, data: null }; });
    }
    function authFail(r) { if (r.status === 401 && global.AdminAuth && global.AdminAuth.requireLogin) { global.AdminAuth.requireLogin(); return true; } return false; }
    function failMsg(r) {
      var x = r.data || {};
      if (r.status === 0) return 'Could not reach the server. Nothing was changed.';
      return errorText(x.code, x.error);
    }
    var btn = function (label, cls, fn, extra) { return h('button', Object.assign({ type: 'button', class: cls || 'as-btn sm', text: label, onclick: fn }, extra || {})); };
    function post(path, payload) { return call('POST', path, payload); }
    function admin(action, payload) { return call('POST', '/api/admin/projects', Object.assign({ action: action }, payload)); }

    // ---------- loading ----------
    function load() {
      var mine = ++st.seq;
      return call('GET', '/api/admin/projects/' + enc(projectNo) + '/orders').then(function (r) {
        if (mine !== st.seq) return;
        if (authFail(r)) return;
        if (!r.ok || !r.data || !Array.isArray(r.data.orders)) {
          if (st.data) { say('Could not refresh the orders. The last good data stays on screen.', true); return; }
          body.textContent = '';
          body.appendChild(h('div', { class: 'as-note err', role: 'alert' }, ['Could not load the purchase orders. ', btn('Try again', 'as-btn ghost sm', function () { load(); })]));
          return;
        }
        st.data = r.data;
        var list = r.data.orders;
        if (!st.sel || !list.some(function (o) { return o.orderNo === st.sel; })) {
          var pick = list.filter(function (o) { return nextAction(o).tone === 'action' || o.needsCyndi; })[0] || list[0];
          st.sel = pick ? pick.orderNo : null;
        }
        draw();
      });
    }
    function afterWrite(text) {
      if (text) say(text);
      return load().then(function () { if (typeof opts.refreshHeader === 'function') opts.refreshHeader(); });
    }

    // ---------- drawing ----------
    function selected() { return (st.data.orders || []).filter(function (o) { return o.orderNo === st.sel; })[0] || null; }
    function draw() {
      body.textContent = '';
      var data = st.data;
      var bar = h('div', { class: 'as-ow-bar' });
      var create = btn('Create order for client', 'as-btn sm', openCreate, { 'data-action': 'create-order' });
      if (!data.canCreate) { create.disabled = true; create.setAttribute('title', data.gate && data.gate.message ? data.gate.message : 'Not available yet'); }
      bar.appendChild(create);
      if (data.canComplete && typeof opts.onComplete === 'function') bar.appendChild(btn('Mark project completed', 'as-btn ghost sm', function () { opts.onComplete(); }, { 'data-action': 'complete' }));
      if (!data.canCreate && data.gate && data.gate.message) bar.appendChild(h('span', { class: 'as-muted', id: 'createWhy', text: data.gate.message }));
      body.appendChild(bar);
      if (!data.orders.length) {
        body.appendChild(h('div', { class: 'as-note' }, 'No purchase orders yet. The client places the order after approving the designs, or you can create it for the client.'));
        return;
      }
      var wrap = h('div', { class: 'as-ow' });
      var ul = h('ul', { class: 'as-ow-list', 'aria-label': 'Purchase orders' });
      st.listEl = ul;
      drawList();
      var work = h('section', { class: 'as-ow-work', 'aria-label': 'Selected order' });
      wrap.appendChild(ul); wrap.appendChild(work);
      body.appendChild(wrap);
      var o = selected();
      if (o) drawOrder(work, o);
    }
    function drawList() {
      var ul = st.listEl;
      ul.textContent = '';
      st.data.orders.forEach(function (o) {
        var na = nextAction(o);
        var item = h('button', { type: 'button', class: 'as-ow-item' + (o.orderNo === st.sel ? ' on' : ''), 'data-order': o.orderNo, onclick: function () { choose(o.orderNo); } }, [
          h('span', { class: 'as-ow-no', text: o.orderNo }),
          h('span', { class: 'as-pill ' + staffTone(o), text: o.stage.label + (o.stage.note ? ' (' + o.stage.note + ')' : '') }),
          h('span', { class: 'as-ow-meta', text: o.pieces + ' pcs \u00b7 ' + money(o.priceState === 'accepted' && o.accepted ? o.accepted.total : o.totals.total) + (o.placedBy.by === 'cyndi' ? ' \u00b7 by Cyndi' : '') }),
          na.text ? h('span', { class: 'as-ow-todo' + (na.tone === 'wait' ? ' wait' : ''), text: na.text }) : null,
          o.shipment && o.shipment.count ? h('span', { class: 'as-ow-meta', text: (o.shipment.carrier || 'Shipment') + (o.shipment.trackingNo ? ' \u00b7 ' + o.shipment.trackingNo : ' \u00b7 no tracking yet') }) : null,
          global.CyndiAdminReceipts ? global.CyndiAdminReceipts.tag(o.receipt) : null, // Received / Partly received / Not received (item 11)
        ]);
        if (o.orderNo === st.sel) item.setAttribute('aria-current', 'true');
        ul.appendChild(h('li', null, item));
      });
    }
    function choose(no) {
      st.sel = no;
      if (typeof opts.onSelect === 'function') opts.onSelect(no);
      draw();
    }

    function drawOrder(work, o) {
      var editable = !!o.canEditFees;
      var head = h('div', { class: 'as-ow-head' }, [
        h('div', null, [h('h3', { text: o.orderNo }), h('div', { class: 'as-muted', text: 'Created ' + day(o.createdAt) + ' \u00b7 ' + o.pieces + ' pieces \u00b7 ' + (o.placedBy.by === 'cyndi' ? 'Created by Cyndi on behalf of the client' : 'Placed by the client' + (o.placedBy.name ? ' (' + o.placedBy.name + ')' : '')) })]),
        h('div', { class: 'as-mw-state' }, [h('span', { class: 'as-pill ' + staffTone(o), text: o.stage.label }), o.stage.note ? h('span', { class: 'as-tag', text: o.stage.note }) : null]),
      ]);
      work.appendChild(head);

      // price block
      var price = h('div', { class: 'as-ow-sec', 'data-sec': 'price' }, [h('h4', { text: 'Price: ' + o.priceLabel })]);
      if (o.priceState === 'questioned' && o.question) {
        price.appendChild(h('div', { class: 'as-ow-callout', role: 'note', 'data-question': '1' }, [
          h('strong', { text: 'The client questioned the price (version ' + o.question.version + (o.question.at ? ', ' + when(o.question.at) : '') + ')' }),
          h('div', { class: 'as-mw-body', text: o.question.reason || '(no reason given)' }),
        ]));
      } else if (o.priceState === 'offered') {
        price.appendChild(h('div', { class: 'as-ow-callout wait' }, 'Final price sent. The client can accept it or question it. You can still revise and resend.'));
      } else if (o.priceState === 'accepted' && o.accepted) {
        price.appendChild(h('div', { class: 'as-ow-callout ok', 'data-accepted': '1' }, 'Accepted' + (o.accepted.by ? ' by ' + o.accepted.by : '') + (o.accepted.at ? ' on ' + when(o.accepted.at) : '') + ': ' + money(o.accepted.total) + '. The price can no longer change.'));
      } else if (o.priceState === 'fixed') {
        price.appendChild(h('div', { class: 'as-muted' }, 'This order was placed before price offers existed. Its price is final.'));
      }
      if (o.offers && o.offers.length) {
        var det = h('details', { class: 'as-ow-offers-wrap' }, [h('summary', { text: 'Price history (' + o.offers.length + ')' })]);
        var ol = h('ul', { class: 'as-ow-offers' });
        o.offers.forEach(function (f) {
          ol.appendChild(h('li', null, [
            h('strong', { text: 'v' + f.version + ' \u00b7 ' + f.status }), h('span', { text: ' \u00b7 goods ' + money(f.goods) + ' + fees ' + money(f.fees) + ' + shipping ' + money(f.shipping) + ' = ' }), h('strong', { text: money(f.total) }),
            h('div', { class: 'as-muted', text: 'Sent by ' + f.offeredBy + ' on ' + when(f.offeredAt) + (f.decidedBy ? ' \u00b7 ' + f.status + ' by ' + f.decidedBy + ' on ' + when(f.decidedAt) : '') }),
            f.reason ? h('div', { class: 'as-mw-body', text: '\u201c' + f.reason + '\u201d' }) : null,
          ]));
        });
        det.appendChild(ol);
        price.appendChild(det);
      }
      work.appendChild(price);

      // lines and fees
      var inputs = [];
      var tbody = h('tbody');
      (o.lines || []).forEach(function (l, i) {
        var rowIn = {
          decoration: h('input', { type: 'text', class: 'txt', maxlength: '40', value: l.decoration || '', disabled: !editable, 'aria-label': 'Decoration, line ' + (i + 1) }),
          setupFee: h('input', { type: 'number', min: '0', step: '0.01', value: String(l.setupFee), disabled: !editable, 'aria-label': 'Setup fee, line ' + (i + 1) }),
          printFee: h('input', { type: 'number', min: '0', step: '0.001', value: String(l.printFee), disabled: !editable, 'aria-label': 'Print fee per piece, line ' + (i + 1) }),
        };
        inputs.push(rowIn);
        var totalCell = h('td', { class: 'num', 'data-line-total': String(i), text: money(l.lineTotal) });
        function upd() {
          var e = readEdits()[i];
          totalCell.textContent = money(round2(round2(num(l.qty) * num(l.unitPrice)) + round2(e.setupFee + num(l.qty) * round3(e.printFee) + num(l.additionalFee))));
          showTotals();
        }
        ['setupFee', 'printFee'].forEach(function (k) { rowIn[k].addEventListener('input', upd); });
        tbody.appendChild(h('tr', { 'data-line': String(i) }, [
          h('td', null, [h('div', { text: l.name }), h('div', { class: 'as-muted', text: l.sku })]),
          h('td', { text: [l.color, l.size].filter(Boolean).join(' / ') || '\u2014' }),
          h('td', { class: 'num', text: String(l.qty) }), h('td', { class: 'num', text: money(l.unitPrice) }),
          h('td', null, rowIn.decoration), h('td', { class: 'num' }, rowIn.setupFee), h('td', { class: 'num' }, rowIn.printFee), totalCell,
        ]));
      });
      function readEdits() { return inputs.map(function (r) { return { decoration: String(r.decoration.value || '').trim(), setupFee: Math.max(0, num(r.setupFee.value)), printFee: Math.max(0, num(r.printFee.value)) }; }); }
      function isDirty() {
        var e = readEdits();
        return (o.lines || []).some(function (l, i) { return round2(e[i].setupFee) !== round2(l.setupFee) || round3(e[i].printFee) !== round3(l.printFee) || e[i].decoration !== String(l.decoration || ''); });
      }
      var linesSec = h('div', { class: 'as-ow-sec', 'data-sec': 'lines' }, [h('h4', { text: 'Lines and fees' }),
        h('div', { class: 'as-ow-tablewrap' }, h('table', { class: 'as-ow-table' }, [
          h('thead', null, h('tr', null, [['Product', ''], ['Variant', ''], ['Qty', 'num'], ['Unit', 'num'], ['Decoration', ''], ['Setup fee', 'num'], ['Print fee / pc', 'num'], ['Line total', 'num']].map(function (c) { return h('th', { scope: 'col', class: c[1] || null, text: c[0] }); }))),
          tbody,
        ]))]);
      var shipIn = h('input', { type: 'number', min: '0', step: '0.01', value: String(o.shippingCharge), disabled: !o.canSendPrice, 'aria-label': 'Shipping charge' });
      var sum = h('div', { class: 'as-ow-sum', 'data-sum': '1' });
      function showTotals() {
        var t = summarise(o, readEdits(), shipIn.value);
        sum.textContent = '';
        [['Goods', t.goods], ['Fees', t.fees], ['Shipping', t.shipping]].forEach(function (p) { sum.appendChild(h('span', { text: p[0] + ' ' + money(p[1]) })); });
        sum.appendChild(h('span', null, ['Total ', h('strong', { 'data-total': '1', text: money(t.total) })]));
      }
      shipIn.addEventListener('input', showTotals);
      linesSec.appendChild(sum);
      linesSec.appendChild(h('label', { class: 'as-ow-ship' }, [h('span', { text: 'Shipping charge ($)' }), shipIn]));
      var acts = h('div', { class: 'as-ow-acts' });
      if (editable) acts.appendChild(btn('Save fees', 'as-btn ghost sm', function () { saveFees(); }, { 'data-action': 'save-fees' }));
      if (o.canSendPrice) acts.appendChild(btn(o.priceState === 'estimate' ? 'Send final price to client' : 'Revise and resend', 'as-btn sm', function () { openSend(); }, { 'data-action': 'send-price' }));
      if (!editable && !o.canSendPrice && o.status !== 'cancelled') acts.appendChild(h('span', { class: 'as-muted', text: o.priceState === 'accepted' ? 'The client accepted this price, so the fees are locked.' : 'The fees cannot change on this order.' }));
      linesSec.appendChild(acts);
      work.appendChild(linesSec);
      showTotals();

      function feePayload() { return readEdits().map(function (e, i) { return { index: i, decoration: e.decoration, setupFee: e.setupFee, printFee: e.printFee }; }); }
      function saveFees(quiet) {
        return admin('updateOrderPricing', { orderNo: o.orderNo, lines: feePayload(), expectedVersion: o.priceVersion }).then(function (r) {
          if (authFail(r)) return { ok: false, message: 'Please sign in again.' };
          if (r.ok) { if (!quiet) afterWrite('Fees saved for ' + o.orderNo + ': ' + money(r.data && r.data.total)); return { ok: true, version: r.data && r.data.version }; }
          if (r.data && (r.data.code === 'STALE_VERSION' || r.data.code === 'PRICE_ACCEPTED')) load();
          var m = failMsg(r);
          if (!quiet) say(m, true);
          return { ok: false, message: m };
        });
      }
      function shippingValue() {
        var raw = String(shipIn.value || '').trim();
        var v = raw === '' ? Number.NaN : Number(raw);
        return Number.isFinite(v) && v >= 0 && v <= MAX_SHIPPING ? round2(v) : null;
      }
      function openSend() {
        var ship = shippingValue();
        if (ship === null) { say(ERR.BAD_SHIPPING, true); shipIn.focus(); return; }
        var t = summarise(o, readEdits(), ship);
        var text = (o.priceState === 'estimate' ? 'Send the final price of ' : 'Send a revised final price of ') + o.orderNo + ' to the client? Goods ' + money(t.goods) + ' + fees ' + money(t.fees) + ' + shipping ' + money(t.shipping) + ' = ' + money(t.total) + '.'
          + (isDirty() ? ' Your unsaved fee changes are saved first.' : '');
        T.openModal({
          title: o.priceState === 'estimate' ? 'Send final price' : 'Revise and resend', confirmLabel: o.priceState === 'estimate' ? 'Send final price' : 'Resend', body: h('p', { text: text }),
          onConfirm: function () {
            var first = isDirty() ? saveFees(true) : Promise.resolve({ ok: true });
            return first.then(function (s) {
              if (!s.ok) return s;
              // the save moved the version: send the one it returned (the loaded one when nothing was saved)
              var ver = s.version != null ? s.version : o.priceVersion;
              return admin('sendFinalPrice', { orderNo: o.orderNo, shippingCharge: ship, expectedVersion: ver }).then(function (r) {
                if (authFail(r)) return { ok: false, message: 'Please sign in again.' };
                if (r.ok) { afterWrite('Final price v' + (r.data && r.data.version) + ' sent for ' + o.orderNo + ': ' + money(r.data && r.data.total)); return { ok: true }; }
                if (r.data && r.data.code === 'STALE_VERSION') load();
                return { ok: false, message: failMsg(r) };
              });
            });
          },
        });
      }

      // status pipeline
      var stat = h('div', { class: 'as-ow-sec', 'data-sec': 'status' }, [h('h4', { text: 'Status: ' + o.statusText })]);
      var pipe = pipeline(o);
      if (pipe.length) stat.appendChild(h('ol', { class: 'as-ow-pipe', 'aria-label': 'Order status' }, pipe.map(function (p) { return h('li', { class: p.state, text: p.label }); })));
      if (!o.priceAccepted && o.status !== 'cancelled') stat.appendChild(h('div', { class: 'as-ow-callout', 'data-warning': '1' }, 'The client has not accepted the final price yet. You can still move the order on; the client sees the status either way.'));
      if (!o.allowedNext.length) stat.appendChild(h('div', { class: 'as-muted', text: 'This is a final status and cannot be changed.' }));
      else {
        var sel = h('select', { 'aria-label': 'New status' }, [h('option', { value: '', text: 'Change status to\u2026' })].concat(o.allowedNext.map(function (n) { return h('option', { value: n.value, text: n.label }); })));
        var go = btn('Update status', 'as-btn ghost sm', function () {
          var to = sel.value;
          if (!to) return;
          var opt = o.allowedNext.filter(function (n) { return n.value === to; })[0] || {};
          var label = opt.label || to;
          var text = 'Change ' + o.orderNo + ' from ' + o.statusText + ' to ' + label + '?' + (opt.warning ? ' ' + opt.warning + ' Move it on anyway?' : '') + (to === 'cancelled' ? ' Cancelling is final: a cancelled order cannot be reopened.' : '');
          T.openModal({
            title: 'Change status', confirmLabel: 'Change to ' + label, body: h('p', { text: text }),
            onConfirm: function () {
              return post('/api/admin/orders', { orderNo: o.orderNo, status: to, expectedStatus: o.status }).then(function (r) {
                if (authFail(r)) return { ok: false, message: 'Please sign in again.' };
                if (r.ok) { afterWrite(o.orderNo + ' is now ' + label); return { ok: true }; }
                if (r.status === 409) load();
                return { ok: false, message: (r.data && r.data.error) || 'Could not change the status. Nothing was changed.' };
              });
            },
          });
        }, { 'data-action': 'change-status' });
        sel.addEventListener('change', function () {
          var opt = o.allowedNext.filter(function (n) { return n.value === sel.value; })[0];
          warn.textContent = opt && opt.warning ? opt.warning : '';
        });
        var warn = h('span', { class: 'as-ow-todo', role: 'status', 'data-move-warning': '1' });
        stat.appendChild(h('div', { class: 'as-ow-status' }, [sel, go, warn]));
      }
      work.appendChild(stat);

      // shipments (shared panel with orders.html)
      var shpHost = h('div', { class: 'as-ow-sec as-shp', 'data-sec': 'shipments' });
      shpHost.appendChild(h('h4', { text: 'Shipments' }));
      var inner = h('div', null);
      shpHost.appendChild(inner);
      work.appendChild(shpHost);
      if (global.CyndiAdminShipments) {
        var first = true; // the first call reports the list that was just loaded, later calls follow a write
        st.shp = global.CyndiAdminShipments.mount(inner, { orderNo: o.orderNo, onChange: function () { if (first) { first = false; return; } shipmentsChanged(); } });
      } else inner.appendChild(h('p', { class: 'as-note err', text: 'The shipments panel could not be loaded. Reload the page.' }));
      // receive into stock (admin-receipts-panel.js); a receipt refreshes the tag in the list
      if (global.CyndiAdminReceipts) {
        var rcvHost = h('div', { class: 'as-ow-sec as-rcv', 'data-sec': 'receipts' }, [h('h4', { text: 'Stock receipt' })]);
        work.appendChild(rcvHost);
        global.CyndiAdminReceipts.mount(rcvHost.appendChild(h('div', null)), { orderNo: o.orderNo, orderStatus: o.status, autoOpen: !!opts.openReceive && !st.receiveOpened && o.orderNo === opts.order, onChange: shipmentsChanged });
        if (opts.openReceive) st.receiveOpened = true; // the deep link opens the form once
      }
    }
    // a shipment write changes the list line and the header chips (tracking to update); the open shipment editor and the rest of the detail stay as they are
    function shipmentsChanged() {
      var mine = ++st.seq;
      call('GET', '/api/admin/projects/' + enc(projectNo) + '/orders').then(function (r) {
        if (mine !== st.seq || !r.ok || !r.data || !Array.isArray(r.data.orders)) return;
        st.data = r.data;
        if (st.listEl) drawList();
        if (typeof opts.refreshHeader === 'function') opts.refreshHeader();
      });
    }

    // ---------- create order for the client ----------
    function openCreate() {
      admin('previewClientOrder', { projectNo: projectNo }).then(function (r) {
        if (authFail(r)) return;
        var x = r.data || {};
        if (!r.ok) { say(failMsg(r), true); return; }
        if (!x.ready) { say(x.message || 'The order cannot be created yet.', true); return; }
        var prods = x.products || [];
        var qty = [];
        var unit = [];
        var blocks = prods.map(function (pr, pi) {
          var cols = (pr.colors || []).length ? pr.colors : [{ id: '', name: '' }];
          var sizes = (pr.sizes || []).length ? pr.sizes : [''];
          var rows = cols.map(function (c) {
            return h('tr', null, [h('td', null, c.name ? [/^#[0-9a-f]{3,8}$/i.test(c.hex || '') ? h('span', { class: 'as-ow-dot', style: 'background:' + c.hex }) : null, c.name] : '\u2014')].concat(sizes.map(function (sz) {
              var inp = h('input', { type: 'number', min: '0', max: '100000', step: '1', placeholder: '0', 'aria-label': [pr.name, c.name, sz].filter(Boolean).join(' ') + ' quantity', 'data-q': String(pi) });
              qty.push({ pi: pi, colorId: c.id, size: sz, input: inp });
              return h('td', null, inp);
            })));
          });
          var tiers = (pr.tiers || []).length ? 'Tier prices: ' + pr.tiers.map(function (t) { return t.quantity + '+ ' + money(t.price); }).join(' \u00b7 ') + (pr.moq ? ' \u00b7 MOQ ' + pr.moq : '') : 'No tier price set for this product: enter a unit price.';
          var up = h('input', { type: 'number', min: '0.01', step: '0.01', placeholder: pr.tierUnitPrice == null ? 'required' : 'tier price', 'aria-label': 'Unit price for ' + pr.name, 'data-up': String(pi) });
          unit[pi] = up;
          // Thumbnail: the picked design's main image (admin file route), else the catalogue image, else none.
          var cands = [];
          if (pr.design && pr.design.fileId != null) cands.push('/api/admin/mockup-files/' + encodeURIComponent(String(pr.design.fileId)));
          if (safeImg(pr.image)) cands.push(safeImg(pr.image));
          var thumb = null;
          if (cands.length) {
            var ti = 0;
            thumb = h('img', { class: 'as-ow-thumb', src: cands[0], alt: '' });
            thumb.addEventListener('error', function () { ti += 1; if (ti < cands.length) thumb.setAttribute('src', cands[ti]); else if (thumb.parentNode) thumb.parentNode.removeChild(thumb); });
          }
          return h('div', { class: 'as-ow-prod' }, [
            h('div', null, [thumb, h('strong', { text: pr.name }), h('span', { class: 'as-muted', text: ' ' + pr.sku }), pr.design && pr.design.label ? h('div', { class: 'as-muted', text: 'Design: option ' + pr.design.label }) : null]),
            h('div', { class: 'as-muted', text: tiers }),
            h('table', null, [h('thead', null, h('tr', null, [h('th', { text: 'Colour' })].concat(sizes.map(function (sz) { return h('th', { text: sz || 'Qty' }); })))), h('tbody', null, rows)]),
            h('label', { class: 'as-muted' }, ['Unit price ($, optional) ', up]),
          ]);
        });
        var bodyEl = h('div', { class: 'as-ow-co' }, [h('p', { class: 'as-muted', text: 'The order takes effect immediately, as if the client had confirmed it, and is marked as created by Cyndi. Enter the pieces per colour and size. Leave the unit price blank to use the quantity tier of the product\'s total pieces. The total is an estimate until you send the final price.' })].concat(blocks));
        T.openModal({
          title: 'Create order for client', confirmLabel: 'Create the order now', body: bodyEl,
          onConfirm: function () {
            var items = []; var used = {}; var unitPrices = [];
            for (var i = 0; i < qty.length; i++) {
              var q = qty[i];
              var raw = String(q.input.value || '').trim();
              if (raw === '') continue;
              var n = Number(raw);
              if (!Number.isInteger(n) || n < 0 || n > 100000) { q.input.focus(); return { ok: false, message: 'Enter a whole number of pieces.' }; }
              if (n > 0) { used[q.pi] = true; items.push({ productId: prods[q.pi].productId, colorId: q.colorId, size: q.size, qty: n }); }
            }
            if (!items.length) return { ok: false, message: 'Enter a quantity for at least one product.' };
            for (var pi = 0; pi < prods.length; pi++) {
              if (!used[pi]) continue;
              var v = String(unit[pi].value || '').trim();
              if (v === '') { if (prods[pi].tierUnitPrice == null) { unit[pi].focus(); return { ok: false, message: 'Enter a unit price for ' + prods[pi].name + '.' }; } continue; }
              if (!(Number(v) > 0)) { unit[pi].focus(); return { ok: false, message: 'Enter a unit price above 0.' }; }
              unitPrices.push({ productId: prods[pi].productId, unitPrice: Number(v) });
            }
            return admin('createOrderForClient', { projectNo: projectNo, unitPrices: unitPrices, items: items }).then(function (c) {
              if (authFail(c)) return { ok: false, message: 'Please sign in again.' };
              if (c.ok) {
                var no = c.data && c.data.orderNo;
                if (no) { st.sel = no; if (typeof opts.onSelect === 'function') opts.onSelect(no); }
                afterWrite('Order ' + no + ' created for the client: estimate ' + money(c.data && c.data.total));
                return { ok: true };
              }
              return { ok: false, message: failMsg(c) };
            });
          },
        });
      });
    }

    load();
    return { reload: load, state: st };
  }
  global.CyndiAdminOrders = { render: render, nextAction: nextAction, staffTone: staffTone, summarise: summarise, pipeline: pipeline, money: money, errorText: errorText };
})(typeof window !== 'undefined' ? window : globalThis);
