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
  function card(summary, exportHref) {
    var T = global.CyndiThumb;
    var body = h('div', { class: 'body' });
    var section = h('div', { class: 'section', 'data-ordered-items': '1' }, [h('h2', { text: 'Ordered items' }), body]);
    var products = summary && Array.isArray(summary.products) ? summary.products : [];
    if (!products.length) { body.appendChild(h('div', { class: 'tb-muted', 'data-empty': '1', text: 'No orders yet' })); return section; }
    var cols = (summary.approvalRequired ? ['waiting'] : []).concat(['approved', 'shipped', 'total']);
    var numCell = function (v, strong) { var td = h('td', { class: 'tb-num' }); if (strong) td.appendChild(h('b', { text: num(v) })); else td.textContent = num(v); return td; };
    var rows = [];
    products.forEach(function (p) {
      var name = h('span', { class: 'oi-prod' }, [T && T.thumb ? T.thumb(p.image, 'oi-thumb') : null, h('b', { text: p.name || 'Product' })]);
      rows.push(h('tr', { class: 'oi-head', 'data-oi-product': p.productId }, [h('td', { colspan: '2' }, name)].concat(cols.map(function (c) { return numCell(p.totals && p.totals[c]); }))));
      (p.rows || []).forEach(function (r) {
        var colour = r.colorName ? (T && T.colour ? T.colour(r.colorName, r.colorHex, '') : h('span', { text: r.colorName })) : h('span', { class: 'tb-muted', text: '\u2014' });
        rows.push(h('tr', { 'data-oi-row': p.productId + '|' + (r.colorName || '') + '|' + (r.size || '') },
          [h('td', null, colour), h('td', { text: r.size || '' })].concat(cols.map(function (c) { return numCell(r[c]); }))));
      });
    });
    rows.push(h('tr', { class: 'oi-total', 'data-oi-total': '1' }, [h('td', { colspan: '2' }, h('b', { text: 'All products' }))].concat(cols.map(function (c) { return numCell(summary.totals && summary.totals[c], true); }))));
    body.appendChild(h('div', { class: 'tb-scroll' }, h('table', { class: 'oi-table' }, [
      h('thead', null, h('tr', null, [h('th', { scope: 'col', text: 'Product / colour' }), h('th', { scope: 'col', text: 'Size' })].concat(cols.map(function (c) { return h('th', { scope: 'col', class: 'tb-num', text: HEADS[c] }); })))),
      h('tbody', null, rows)])));
    if (exportHref) body.appendChild(h('a', { class: 'btn gray small oi-export', href: exportHref, download: 'ordered-items.csv', text: 'Export ordered items (CSV)' }));
    return section;
  }
  global.CyndiOrderedItems = { card: card };
})(typeof window !== 'undefined' ? window : globalThis);
