/*
 * Receive into stock: the staff confirm that the goods of a purchase order (ORD-) have arrived and been counted (item 11).
 * Self-contained like admin-shipments-panel.js: it needs a host element, the order number and the admin cookie.
 *   GET  /api/admin/receipts?orderNo=   -> { order, canReceive, blocked, receiptState, receiptLabel, ordered, arrived, remaining, lines[], receipts[] }
 *   POST /api/admin/receipts { orderNo, requestKey, receivedOn, note, closeShort, lines: [{ productId, colorId, size, good, damaged, overOk }] }
 * Only Cyndi staff see this page, so it shows short, damaged and over. Names and notes go in with textContent only, never innerHTML.
 * A receipt is always a manual confirm: marking the order Delivered never adds stock.
 *   CyndiAdminReceipts.mount(host, { orderNo, orderStatus, autoOpen, onChange(summary) }) -> { reload(), open() }
 *   CyndiAdminReceipts.tag(receipt)  -> the Received / Partly received / Not received tag for the order list (null when there is none)
 *   CyndiAdminReceipts.chip(line, good, damaged) -> { code: 'ok' | 'short' | 'over', text } (pure)
 */
(function (global) {
  'use strict';
  var doc = global.document;
  var API = '/api/admin/receipts';
  var LABEL = { not_received: 'Not received', partly: 'Partly received', received: 'Received' };
  var TONE = { not_received: 'action', partly: 'wait', received: 'done' };
  function el(tag, attrs, kids) {
    var n = doc.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'text') n.textContent = String(v);
        else if (k === 'value' || k === 'disabled' || k === 'selected' || k === 'checked') n[k] = v === true ? true : v;
        else n.setAttribute(k, v === true ? '' : String(v));
      });
    }
    (Array.isArray(kids) ? kids : kids === undefined ? [] : [kids]).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      n.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
    });
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function whole(v) { var n = Math.floor(Number(String(v === undefined || v === null ? '' : v).trim())); return isFinite(n) && n > 0 ? n : 0; }
  function today() { return new Date().toISOString().slice(0, 10); }
  function newKey() {
    var c = global.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    var s = 'rk';
    var chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (var i = 0; i < 24; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
    return s;
  }
  function tag(receipt) {
    if (!receipt || !LABEL[receipt.state]) return null;
    return el('span', { class: 'as-tag as-rcv-tag as-rcv-' + receipt.state, 'data-receipt': receipt.state, text: LABEL[receipt.state] });
  }
  /** What staff see next to a line: Short by N, Over by N or OK (given = good + damaged against what is still expected). */
  function chip(line, good, damaged) {
    var given = whole(good) + whole(damaged);
    var remaining = Math.max(0, Number(line.remaining) || 0);
    if (given > remaining) return { code: 'over', text: 'Over by ' + (given - remaining) };
    if (given < remaining) return { code: 'short', text: 'Short by ' + (remaining - given) };
    return { code: 'ok', text: 'OK' };
  }
  function call(method, url, body) {
    var init = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
    if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    return global.fetch(url, init).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) {
        if (r.status === 401 && global.AdminAuth && global.AdminAuth.requireLogin) global.AdminAuth.requireLogin();
        return { status: r.status, ok: r.ok, data: d };
      });
    }, function () { return { status: 0, ok: false, data: null }; });
  }
  function errText(r, fallback) {
    if (r.status === 0) return 'Could not reach the server.';
    return (r.data && r.data.error) || fallback;
  }
  function ask(text) { return typeof global.confirm === 'function' ? global.confirm(text) : true; }
  function variantText(l) { return [l.name || 'Product', l.colour, l.sizeLabel || l.size].filter(function (x) { return x; }).join(' \u00b7 '); }
  function mount(host, opts) {
    opts = opts || {};
    var orderNo = String(opts.orderNo || '');
    var st = { data: null, seq: 0, form: null, key: null };
    var msg = el('div', { class: 'as-rcv-msg as-note hidden', role: 'status', 'aria-live': 'polite' });
    var box = el('div', { class: 'as-rcv-box' });
    clear(host);
    host.appendChild(msg);
    host.appendChild(box);
    function say(text, err) {
      msg.textContent = text || '';
      msg.className = 'as-rcv-msg as-note' + (text ? (err ? ' err' : '') : ' hidden');
      msg.setAttribute('role', err ? 'alert' : 'status');
    }
    function load() {
      var mine = ++st.seq;
      return call('GET', API + '?orderNo=' + encodeURIComponent(orderNo)).then(function (r) {
        if (mine !== st.seq) return;
        if (!r.ok || !r.data) { clear(box); box.appendChild(el('p', { class: 'as-muted', text: 'Could not load the receipts: ' + errText(r, 'please try again.') })); return false; }
        st.data = r.data;
        draw();
        return true;
      });
    }
    // The answer of a save was lost or unreadable: the receipt may or may not be saved. Read the receipts of the order again and say what the record shows.
    function verify(before) {
      say('Result unknown, checking the receipt record\u2026', true);
      return load().then(function (ok) {
        var list = ok && st.data && st.data.receipts ? st.data.receipts : null;
        if (list && list.length > before) {
          st.form = null; st.key = null;
          draw();
          say('The receipt was saved: ' + (list[0] && list[0].receiptNo ? list[0].receiptNo : ''));
          if (typeof opts.onChange === 'function') {
            opts.onChange({ receiptState: st.data.receiptState, receiptLabel: st.data.receiptLabel, arrived: st.data.arrived, ordered: st.data.ordered, remaining: st.data.remaining });
          }
          return;
        }
        if (st.form && st.form.confirm) st.form.confirm.disabled = false;
        say(list
          ? 'The receipt record shows no new receipt, so nothing was saved. Confirm again to retry; the same request key is used, so it cannot be counted twice.'
          : 'Result unknown. The receipt record could not be read. Confirm again to retry with the same request key (it cannot be counted twice), or reload this page and check the receipts first.', true);
      });
    }
    function summaryLine(d) {
      return 'Ordered ' + d.ordered + ' \u00b7 received ' + d.arrived + ' \u00b7 remaining ' + d.remaining;
    }
    function draw() {
      var d = st.data;
      clear(box);
      var head = el('div', { class: 'as-rcv-head' });
      var t = d.receiptState && d.receiptState !== 'none' ? tag({ state: d.receiptState }) : null;
      if (t) head.appendChild(t);
      head.appendChild(el('span', { class: 'as-muted as-rcv-sum', text: summaryLine(d) }));
      var btn = el('button', { type: 'button', class: 'as-btn sm', 'data-action': 'receive', text: 'Receive into stock', disabled: !d.canReceive || !!st.form });
      if (!d.canReceive) btn.setAttribute('title', d.blocked || 'Not available');
      btn.addEventListener('click', openForm);
      head.appendChild(btn);
      box.appendChild(head);
      if (!d.canReceive && d.blocked) box.appendChild(el('p', { class: 'as-muted as-rcv-why', text: d.blocked }));
      if (st.form) box.appendChild(st.form.node);
      drawPast(d.receipts || []);
    }
    function drawPast(list) {
      if (!list.length) { box.appendChild(el('p', { class: 'as-muted', text: 'Nothing has been received into stock yet.' })); return; }
      box.appendChild(el('h5', { class: 'as-rcv-h', text: 'Receipts' }));
      var rows = list.map(function (r) {
        return el('tr', { 'data-receipt-no': r.receiptNo }, [
          el('td', null, el('code', { text: r.receiptNo })), el('td', { text: r.receivedOn || '' }), el('td', { text: String(r.receivedBy || '').replace(/^admin:/, '') }),
          el('td', { class: 'num', text: String(r.good) }), el('td', { class: 'num', text: String(r.damaged) }),
          el('td', { text: (r.closesShort ? 'Closed short. ' : '') + (r.note || '') }),
        ]);
      });
      box.appendChild(el('table', { class: 'as-table as-rcv-past' }, [
        el('thead', null, el('tr', null, [['Receipt', ''], ['Counted on', ''], ['By', ''], ['Good', 'num'], ['Damaged', 'num'], ['Note', '']].map(function (c) { return el('th', { scope: 'col', class: c[1], text: c[0] }); }))),
        el('tbody', null, rows),
      ]));
    }
    function openForm() {
      var d = st.data;
      if (!d || !d.canReceive || st.form) return;
      st.key = st.key || newKey();
      var rows = (d.lines || []).map(function (l) {
        var good = el('input', { type: 'number', min: '0', max: '100000', step: '1', class: 'as-rcv-in', 'aria-label': 'Good pieces: ' + variantText(l), value: String(l.remaining) });
        var dmg = el('input', { type: 'number', min: '0', max: '100000', step: '1', class: 'as-rcv-in', 'aria-label': 'Damaged pieces: ' + variantText(l), value: '0' });
        var over = el('input', { type: 'checkbox', 'aria-label': 'Accept extra: ' + variantText(l) });
        var overWrap = el('label', { class: 'as-rcv-over hidden' }, [over, ' Accept extra']);
        var chipEl = el('span', { class: 'as-tag as-rcv-chip' });
        var tr = el('tr', { 'data-line': l.productId + '|' + l.colorId + '|' + l.size }, [
          el('td', { text: variantText(l) + (l.tracked ? '' : ' (not tracked yet)') }), el('td', { class: 'num', text: String(l.ordered) }), el('td', { class: 'num', text: String(l.arrived) }),
          el('td', null, good), el('td', null, dmg), el('td', null, [chipEl, overWrap]),
        ]);
        return { line: l, good: good, dmg: dmg, over: over, overWrap: overWrap, chipEl: chipEl, tr: tr };
      });
      var date = el('input', { type: 'date', id: 'rcvDate', value: today() });
      var note = el('textarea', { id: 'rcvNote', rows: '2', maxlength: '500' });
      var close = el('input', { type: 'checkbox', id: 'rcvClose' });
      var hasPast = (d.receipts || []).length > 0; // a short close with no new quantity follows an earlier receipt
      var closeWrap = el('label', { class: 'as-rcv-close hidden' }, [close, ' Close order as short (the rest will not come)']);
      var confirmBtn = el('button', { type: 'button', class: 'as-btn sm', 'data-action': 'confirm-receipt', text: 'Confirm receipt' });
      var cancelBtn = el('button', { type: 'button', class: 'as-btn ghost sm', text: 'Cancel' });
      var node = el('div', { class: 'as-rcv-form', 'data-form': 'receive' }, [
        el('table', { class: 'as-table as-rcv-lines' }, [
          el('thead', null, el('tr', null, [['Product and variant', ''], ['Ordered', 'num'], ['Already received', 'num'], ['Good', ''], ['Damaged', ''], ['Check', '']].map(function (c) { return el('th', { scope: 'col', class: c[1], text: c[0] }); }))),
          el('tbody', null, rows.map(function (r) { return r.tr; })),
        ]),
        el('div', { class: 'as-rcv-fields' }, [
          el('div', null, [el('label', { for: 'rcvDate', text: 'Date counted' }), date]),
          el('div', null, [el('label', { for: 'rcvNote', text: 'Note (staff only)' }), note]),
        ]),
        closeWrap,
        el('div', { class: 'as-rcv-actions' }, [confirmBtn, cancelBtn]),
      ]);
      function read() {
        var after = 0;
        var lines = [];
        var totalGood = 0;
        var totalDmg = 0;
        var overMissing = false;
        var fresh = 0;
        rows.forEach(function (r) {
          var g = whole(r.good.value);
          var x = whole(r.dmg.value);
          var c = chip(r.line, g, x);
          r.chipEl.textContent = c.text;
          r.chipEl.className = 'as-tag as-rcv-chip as-rcv-chip-' + c.code;
          r.overWrap.className = 'as-rcv-over' + (c.code === 'over' ? '' : ' hidden');
          after += Math.max(0, r.line.remaining - g - x);
          if (c.code === 'over' && !r.over.checked) overMissing = true;
          if (g + x > 0) {
            totalGood += g; totalDmg += x;
            if (!r.line.tracked) fresh += 1;
            lines.push({ productId: r.line.productId, colorId: r.line.colorId, size: r.line.size, good: g, damaged: x, overOk: c.code === 'over' && r.over.checked });
          }
        });
        closeWrap.className = 'as-rcv-close' + (after > 0 ? '' : ' hidden');
        var shortOnly = !lines.length && hasPast && after > 0 && close.checked;
        confirmBtn.disabled = overMissing || (!lines.length && !shortOnly);
        return { lines: lines, totalGood: totalGood, totalDmg: totalDmg, fresh: fresh, after: after, shortOnly: shortOnly };
      }
      rows.forEach(function (r) { ['input', 'change'].forEach(function (ev) { r.good.addEventListener(ev, read); r.dmg.addEventListener(ev, read); r.over.addEventListener(ev, read); }); });
      close.addEventListener('change', read);
      read();
      cancelBtn.addEventListener('click', function () { st.form = null; say(''); draw(); });
      confirmBtn.addEventListener('click', function () {
        var v = read();
        if (!v.lines.length && !v.shortOnly) return;
        if (v.shortOnly && !note.value.trim()) { say('Give the reason for closing the order as short in the note.', true); return; }
        var text = v.shortOnly
          ? 'Close this order as short. The remaining ' + v.after + ' pieces will not be received. No stock is added. This cannot be undone here.'
          : 'Add ' + v.totalGood + ' to stock' + (v.totalDmg ? ', ' + v.totalDmg + ' damaged' : '') + '. This cannot be undone here; mistakes are fixed with a stock adjustment.';
        if (v.fresh) text += ' ' + (v.fresh === 1 ? 'This variant has no stock record yet. One will be created.' : v.fresh + ' variants have no stock record yet. One will be created for each.') + ' It will not be shown in the Catalog.';
        if (!ask(text)) return;
        confirmBtn.disabled = true;
        say('');
        var before = (st.data && st.data.receipts ? st.data.receipts.length : 0);
        call('POST', API, {
          orderNo: orderNo, requestKey: st.key, receivedOn: date.value || today(), note: note.value, closeShort: close.checked && v.after > 0, lines: v.lines,
        }).then(function (r) {
          if (r.status === 0 || (r.ok && !r.data)) return verify(before);
          if (r.ok && r.data) {
            st.form = null; st.key = null;
            say((r.data.replayed ? 'This receipt was already saved: ' : 'Received into stock: ') + (r.data.receipt && r.data.receipt.receiptNo ? r.data.receipt.receiptNo : ''));
            return load().then(function () { if (typeof opts.onChange === 'function') opts.onChange(r.data.order || null); });
          }
          confirmBtn.disabled = false;
          say(errText(r, 'Could not save the receipt. Nothing was changed.'), true);
          if (r.status === 409) { st.form = null; st.key = null; return load(); }
          return undefined;
        });
      });
      st.form = { node: node, confirm: confirmBtn };
      draw();
    }
    load().then(function () { if (opts.autoOpen && st.data && st.data.canReceive) openForm(); });
    return { reload: load, open: openForm, state: st };
  }
  global.CyndiAdminReceipts = { mount: mount, tag: tag, chip: chip, LABEL: LABEL, TONE: TONE };
})(typeof window !== 'undefined' ? window : globalThis);
