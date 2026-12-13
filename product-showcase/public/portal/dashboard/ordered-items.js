/*
 * "Ordered items" card of a campaign page (Personal links and Public link tabs): window.CyndiOrderedItems.card(summary, exportHref)
 * Per product (thumbnail, name) rows per colour (swatch + name) and size, quantities split into Waiting for approval (only when the campaign
 * needs approval), Approved / with Cyndi and Shipped, plus a total column and a grand total. Counts only: no stock, no price, no person.
 * summary = { approvalRequired, products: [{ productId, name, image, rows: [{ colorName, colorHex, size, waiting, approved, shipped, total }], totals }], totals }
 * DOM API and textContent only, no innerHTML. Loaded before the tabs that use it (thumb-common.js is optional).
 */
(function (global) {
  'use strict';
  var doc = global.document;
  function h(tag, attrs, kids) {
    var el = doc.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'href') { if (/^(\/[^/\\]|https?:\/\/)/.test(String(v))) el.setAttribute('href', String(v)); }
      else el.setAttribute(k, String(v));
    });
    (Array.isArray(kids) ? kids : kids == null ? [] : [kids]).forEach(function (c) { if (c != null && c !== false) el.appendChild(typeof c === 'object' ? c : doc.createTextNode(String(c))); });
    return el;
  }
  var HEADS = { waiting: 'Waiting for approval', approved: 'Approved / with Cyndi', shipped: 'Shipped', total: 'Total' };
  function num(v) { return String(Number(v) || 0); }
  // Shipped orders behind a Shipped number: loaded once per campaign on the first click (one read for all rows), kept while the page is open.
  var memo = {};
  var TRACK = /^https?:\/\//i;
  function subList(lines, cols) {
    if (!lines.length) return h('div', { class: 'tb-muted', text: 'No shipped orders to show.' });
    var track = function (l) {
      if (!l.trackingNo && !l.trackingUrl) return h('span', { class: 'tb-muted', text: '\u2014' });
      var label = l.trackingNo || 'Track';
      return TRACK.test(String(l.trackingUrl || '')) ? h('a', { href: l.trackingUrl, target: '_blank', rel: 'noopener noreferrer', text: label }) : h('span', { text: label });
    };
    return h('table', { class: 'oi-sub-table' }, [
      h('thead', null, h('tr', null, ['Order', 'Recipient', 'Quantity', 'Carrier', 'Tracking', 'Status'].map(function (t) { return h('th', { scope: 'col', text: t }); }))),
      h('tbody', null, lines.map(function (l) {
        return h('tr', { 'data-oi-order': l.orderNo }, [h('td', { text: l.orderNo }), h('td', { text: [l.recipient, [l.city, l.country].filter(Boolean).join(', ')].filter(Boolean).join(' \u00b7 ') }),
          h('td', { class: 'tb-num', text: num(l.quantity) }), h('td', { text: l.carrier || '\u2014' }), h('td', null, track(l)), h('td', { text: l.status })]);
      }))]);
  }
  function card(summary, exportHref, shipped) {
    var memoKey = exportHref || '';
    var mem = memo[memoKey] || (memo[memoKey] = { open: {}, lines: null });
    var T = global.CyndiThumb;
    var body = h('div', { class: 'body' });
    var section = h('div', { class: 'section', 'data-ordered-items': '1' }, [h('h2', { text: 'Ordered items' }), body]);
    var products = summary && Array.isArray(summary.products) ? summary.products : [];
    if (!products.length) { body.appendChild(h('div', { class: 'tb-muted', 'data-empty': '1', text: 'No orders yet' })); return section; }
    var cols = (summary.approvalRequired ? ['waiting'] : []).concat(['approved', 'shipped', 'total']);
    var numCell = function (v, strong) { var td = h('td', { class: 'tb-num' }); if (strong) td.appendChild(h('b', { text: num(v) })); else td.textContent = num(v); return td; };
    var rows = [];
    var nCols = cols.length + 2;
    var subRow = function (rowKey, p, r) {
      var cell = h('td', { colspan: String(nCols), class: 'oi-sub-cell' });
      var fill = function () {
        while (cell.firstChild) cell.removeChild(cell.firstChild);
        if (mem.lines === 'error') { cell.appendChild(h('div', { class: 'np-error', role: 'alert', text: 'The shipped orders could not be loaded.' })); return; }
        if (!mem.lines) { cell.appendChild(h('div', { class: 'tb-muted', text: 'Loading\u2026' })); return; }
        cell.appendChild(subList(mem.lines.filter(function (l) { return l.productId === p.productId && (l.colorName || '') === (r.colorName || '') && (l.size || '') === (r.size || ''); }), cols));
      };
      fill();
      var tr = h('tr', { class: 'oi-sub', 'data-oi-sub': rowKey }, cell);
      tr.refill = fill;
      return tr;
    };
    var shipCell = function (r, p, rowKey) {
      var td = h('td', { class: 'tb-num' });
      var b = h('button', { type: 'button', class: 'oi-ship', 'data-oi-ship': rowKey, 'aria-expanded': mem.open[rowKey] ? 'true' : 'false', text: num(r.shipped) + (mem.open[rowKey] ? ' \u25be' : ' \u25b8') });
      b.addEventListener('click', function () {
        var row = b.parentNode && b.parentNode.parentNode;
        if (!row || !row.parentNode) return;
        var kids = row.parentNode.children || row.parentNode.childNodes || [];
        var next = null;
        for (var k = 0; k < kids.length; k++) if (kids[k] === row) { next = kids[k + 1] || null; break; }
        if (mem.open[rowKey]) {
          delete mem.open[rowKey];
          if (next && next.getAttribute && next.getAttribute('data-oi-sub') === rowKey) row.parentNode.removeChild(next);
        } else {
          mem.open[rowKey] = true;
          var sr = subRow(rowKey, p, r);
          if (next) row.parentNode.insertBefore(sr, next); else row.parentNode.appendChild(sr);
          if (!mem.lines && !mem.loading) {
            mem.loading = true;
            Promise.resolve(shipped.load()).then(function (x) {
              mem.loading = false;
              mem.lines = x && x.ok && x.data && Array.isArray(x.data.lines) ? x.data.lines : 'error';
              var subs = row.parentNode ? row.parentNode.querySelectorAll('tr.oi-sub') : [];
              for (var i = 0; i < subs.length; i++) if (subs[i].refill) subs[i].refill();
              if (mem.lines === 'error') mem.lines = null;
            }, function () { mem.loading = false; });
          }
        }
        b.setAttribute('aria-expanded', mem.open[rowKey] ? 'true' : 'false');
        b.textContent = num(r.shipped) + (mem.open[rowKey] ? ' \u25be' : ' \u25b8');
      });
      td.appendChild(b);
      return td;
    };
    products.forEach(function (p) {
      var name = h('span', { class: 'oi-prod' }, [T && T.thumb ? T.thumb(p.image, 'oi-thumb') : null, h('b', { text: p.name || 'Product' })]);
      rows.push(h('tr', { class: 'oi-head', 'data-oi-product': p.productId }, [h('td', { colspan: '2' }, name)].concat(cols.map(function (c) { return numCell(p.totals && p.totals[c]); }))));
      (p.rows || []).forEach(function (r) {
        var colour = r.colorName ? (T && T.colour ? T.colour(r.colorName, r.colorHex, '') : h('span', { text: r.colorName })) : h('span', { class: 'tb-muted', text: '\u2014' });
        var rowKey = p.productId + '|' + (r.colorName || '') + '|' + (r.size || '');
        var tr = h('tr', { 'data-oi-row': rowKey }, [h('td', null, colour), h('td', { text: r.size || '' })].concat(cols.map(function (c) {
          if (c === 'shipped' && shipped && shipped.load && Number(r.shipped) > 0) return shipCell(r, p, rowKey);
          return numCell(r[c]);
        })));
        rows.push(tr);
        if (mem.open[rowKey]) rows.push(subRow(rowKey, p, r));
      });
    });
    rows.push(h('tr', { class: 'oi-total', 'data-oi-total': '1' }, [h('td', { colspan: '2' }, h('b', { text: 'All products' }))].concat(cols.map(function (c) { return numCell(summary.totals && summary.totals[c], true); }))));
    body.appendChild(h('div', { class: 'tb-scroll' }, h('table', { class: 'oi-table' }, [
      h('thead', null, h('tr', null, [h('th', { scope: 'col', text: 'Product / colour' }), h('th', { scope: 'col', text: 'Size' })].concat(cols.map(function (c) { return h('th', { scope: 'col', class: 'tb-num', text: HEADS[c] }); })))),
      h('tbody', null, rows)])));
    var links = [];
    if (exportHref) links.push(h('a', { class: 'btn gray small oi-export', href: exportHref, download: 'ordered-items.csv', text: 'Export ordered items (CSV)' }));
    if (shipped && shipped.csvHref && Number(summary.totals && summary.totals.shipped) > 0) links.push(h('a', { class: 'btn gray small oi-export oi-export-shipped', href: shipped.csvHref, download: 'shipped-items.csv', text: 'Export shipped items with tracking (CSV)' }));
    if (links.length) body.appendChild(h('div', { class: 'oi-links' }, links));
    return section;
  }
  global.CyndiOrderedItems = { card: card };
})(typeof window !== 'undefined' ? window : globalThis);
