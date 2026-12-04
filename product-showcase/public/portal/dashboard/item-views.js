/*
 * Shared ITEM views for the Shortlist and Mockups tabs (portal and Cyndi admin).
 * Owner instruction: the view of one shortlist product and one mockup design must reuse what the Portal and the
 * admin page already show, not a new look. The existing renderers are inline string templates inside
 * product-showcase/public/portal/dashboard/index.html (openShortlist, openMockup, renderShortlistPicker,
 * renderOrderLines) and inside admin/projects.html (renderTab). They are not callable from another script and they
 * build HTML strings with innerHTML, which the new tabs must not use. So these helpers produce the SAME markup and
 * the SAME CSS classes as DOM nodes (text goes in as text nodes; URLs go through safeUrl() inside h()):
 *
 *   thumb()          index.html openShortlist / openMockup / renderOrderLines: <img class="thumb" alt=""> or <span class="thumb">xx</span>
 *   shortlistRow()   index.html openShortlist row (thumb | <b>name</b> | sku | link-btn Remove) extended with the
 *                    order-form row cells (colour/size select and quantity input inside <div class="field">,
 *                    unit price, <b>line total</b>, td.of-actions). Admin: projects.html renderTab() tab 1 row.
 *   mockupRow()      index.html openMockup row (preview | <b>label</b> + SKU/by sub lines); PDF is the same
 *                    <a target=_blank rel=noopener>PDF</a>. Admin: projects.html renderTab() tab 2 row.
 *                    A client-uploaded brand asset is the same row (the old page also lists client uploads as
 *                    a mockup row with a "by" line).
 *   table()          .section > h2 + .body.tight > table (index.html "Selected products" / "Designs for review").
 *                    Admin: plain table with the page's own table CSS.
 *   pickerItem()     index.html renderShortlistPicker label (checkbox + thumb + <b>name</b><br>sku).
 *   button()/link()  .btn [.line|.gray] .small and .link-btn (admin: button.line.sm / button.primary.sm).
 *   status pill      CyndiTabs.chip() in tabs-common.js: .pill .ok/.wait/.company (index.html approvalPill()).
 * Nothing in here changes the existing project-page subviews.
 */
(function (global) {
  'use strict';
  var T = global.CyndiTabs;
  if (!T) return;
  var h = T.h;

  function optNames(list) { return (Array.isArray(list) ? list : []).map(function (x) { return typeof x === 'string' ? x : (x && (x.name || x.color || x.label || x.id)) || ''; }).filter(Boolean).map(String); }
  function two(s) { return String(s == null ? '' : s).slice(0, 2); }

  // ---------- buttons: same classes as the page's own buttons ----------
  // kind: '' (solid), 'line', 'gray'. Portal: .btn[.line|.gray].small ; admin: button[.primary|.line].sm
  function button(text, kind, onclick, extra) {
    var cls = T.isAdmin() ? (kind === '' || !kind ? 'primary sm' : 'line sm') : 'btn' + (kind ? ' ' + kind : '') + ' small';
    var a = { type: 'button', class: cls, text: text, onclick: onclick };
    if (extra) Object.keys(extra).forEach(function (k) { a[k] = extra[k]; });
    return h('button', a);
  }
  // The small text button used for per-row actions (index.html: <button class="link-btn">Remove</button>).
  function link(text, label, onclick) {
    return h('button', { type: 'button', class: T.isAdmin() ? 'line sm' : 'link-btn', text: text, 'aria-label': label || null, onclick: onclick });
  }
  function subLine(text) { return h('div', { class: T.isAdmin() ? 'hint' : 'tb-subline', text: text }); }

  // ---------- thumbnail ----------
  // index.html: s[3] ? <img class="thumb" src alt=""> : <span class="thumb">first two characters</span>.
  // The admin page only draws the <img> and leaves the cell empty without an image.
  function thumb(src, label, o) {
    o = o || {};
    var u = T.safeUrl(src);
    var fb = o.fallback != null ? String(o.fallback) : two(label);
    var holder = function () { return T.isAdmin() ? null : h('span', { class: 'thumb', 'aria-hidden': 'true', text: fb }); };
    if (!u) return holder();
    var img = h('img', { class: 'thumb', src: u, alt: '', loading: 'lazy' });
    img.addEventListener('error', function () {
      var p = img.parentNode; if (!p) return;
      var ph = holder();
      if (ph) p.replaceChild(ph, img); else p.removeChild(img);
    });
    if (!o.zoom) return img;
    var b = h('button', { type: 'button', class: 'tb-thumb-btn', 'aria-label': 'View larger: ' + (o.zoomLabel || label || 'image') }, img);
    b.addEventListener('click', function () {
      var big = h('img', { src: u, alt: o.zoomLabel || label || '' });
      T.openModal({ title: o.zoomLabel || label || 'Image', body: h('div', { class: 'tb-lightbox' }, big), confirmLabel: 'Close', onConfirm: function () { return { ok: true }; } });
    });
    return b;
  }

  // ---------- mockup card: product thumbnail and latest design ----------
  // Same on the portal and the admin page. The product thumbnail is the Showcase image (public product URL); the latest design is
  // drawn only from a URL the caller built for the access-checked file route, never from a public image URL.
  function productHead(m, sub) {
    var name = m.productName || m.sku || 'Product';
    var u = T.safeUrl(m.image);
    var ph = function () { return h('span', { class: 'tb-prodthumb tb-noimg', 'aria-label': 'No product image', text: 'No image' }); };
    var pic = ph();
    if (u) {
      pic = h('img', { class: 'tb-prodthumb', src: u, alt: name, loading: 'lazy' });
      pic.addEventListener('error', function () { var p = pic.parentNode; if (p) p.replaceChild(ph(), pic); });
    }
    return h('div', { class: 'tb-prodhead' }, [pic, h('div', { class: 'tb-prodname' }, [h('b', { class: 'tb-ver', text: name }), m.sku ? h('span', { class: 'tb-sub', text: 'SKU ' + m.sku }) : null, sub ? h('span', { class: 'tb-sub', text: sub }) : null])]);
  }
  // Card header, one line: product head (thumbnail, name, SKU, selection text) on the left; ONE status badge, the round and the last update on the right.
  // o: { selection: 'Variant x qty' text, roundText, when }
  function cardHead(m, o) {
    o = o || {};
    return h('div', { class: 'tb-vhead' }, [
      productHead(m, o.selection ? 'In your selection: ' + o.selection : ''),
      h('div', { class: 'tb-vstatus' }, [T.chip(m.status), o.roundText ? h('span', { class: 'tb-sub tb-round', text: o.roundText }) : null, o.when ? h('span', { class: 'tb-sub', text: 'Updated ' + T.when(o.when) }) : null])
    ]);
  }
  // Two columns on a wide screen (stacked on a narrow one): left = latest design, right = state message and actions.
  function cardBody(left, right) { return h('div', { class: 'tb-vbody' }, [h('div', { class: 'tb-vleft' }, left), h('div', { class: 'tb-vright' }, right)]); }
  // Comments are collapsed by default. `state` (optional object) remembers the open flag by key across a reload of the list.
  function commentsBlock(count, kids, state, key) {
    var d = h('details', { class: 'tb-comments' }, [h('summary', { text: 'Comments (' + count + ')' }), h('div', { class: 'tb-commentsbody' }, kids)]);
    if (state && key && state[key]) d.open = true;
    if (state && key) d.addEventListener('toggle', function () { state[key] = d.open; });
    return d;
  }
  // o.fileUrl(id) -> access-checked route URL. Moderate fixed-size preview; click opens a lightbox, the link opens it full size in a new tab.
  // Status, round and update time are shown only in the card header.
  function latestDesign(m, o) {
    o = o || {};
    var f = m.latestFile;
    var url = f && f.id != null && o.fileUrl ? T.safeUrl(o.fileUrl(f.id)) : '';
    var box = h('div', { class: 'tb-latestbox' });
    if (!url || T.preview) {
      box.appendChild(h('div', { class: 'tb-nodesign', role: 'img', 'aria-label': 'Design not uploaded yet', text: 'Design not uploaded yet' }));
      return box;
    }
    var label = (m.productName || 'Design') + ' (round ' + Number(f.round) + ')';
    var img = h('img', { class: 'tb-latestimg', src: url, alt: label, loading: 'lazy' });
    var btnZoom = h('button', { type: 'button', class: 'tb-thumb-btn tb-latestbtn', 'aria-label': 'View larger: ' + label }, img);
    btnZoom.addEventListener('click', function () {
      T.openModal({ title: label, body: h('div', { class: 'tb-lightbox' }, h('img', { src: url, alt: label })), confirmLabel: 'Close', onConfirm: function () { return { ok: true }; } });
    });
    img.addEventListener('error', function () { var p = btnZoom.parentNode; if (p) p.replaceChild(h('div', { class: 'tb-nodesign', text: 'The design could not be loaded' }), btnZoom); });
    box.appendChild(btnZoom);
    box.appendChild(h('a', { class: 'tb-link tb-fulllink', href: url, target: '_blank', rel: 'noopener', text: 'Open full size' }));
    return box;
  }
  // ---------- table frame ----------
  // o: { title, head:[strings], rows:[<tr>], caption }
  function table(o) {
    var t = h('table', { class: 'tb-table' }, [
      o.caption ? h('caption', { class: 'tb-sr', text: o.caption }) : null,
      h('thead', null, h('tr', null, o.head.map(function (x) { return h('th', { scope: 'col', text: x }); }))),
      h('tbody', null, o.rows)
    ]);
    if (T.isAdmin()) return h('div', { class: 'tb-tablewrap' }, [o.title ? h('h3', { text: o.title }) : null, t]);
    return h('div', { class: 'section' }, [o.title ? h('h2', { text: o.title }) : null, h('div', { class: 'body tight tb-scroll' }, t)]);
  }
  var td = function (label, kids, cls) { return h('td', { 'data-label': label, class: cls || null }, kids); };

  // ---------- one shortlist product ----------
  // Columns: '' | Product | SKU | Colour | Size | Quantity | Note | [Unit price | Line total] | [''] (see shortlistHead)
  function shortlistHead(showPrice, editable) {
    var head = ['', 'Product', 'SKU', 'Colour', 'Size', 'Quantity', 'Note'];
    if (showPrice) head.push('Unit price', 'Line total');
    if (editable) head.push('');
    return head;
  }
  // l: {name, sku, image, color, size, qty, note, unitPrice?, lineTotal?, colorOptions?, sizeOptions?}
  // o: {editable, showPrice, compact, validate(l), maxQty, maxNote, onEdit(), onRemove(l, tr)}
  function shortlistRow(l, o) {
    o = o || {};
    var name = String(l.name || l.productName || l.sku || 'Product');
    var desc = name + (l.color ? ' ' + l.color : '') + (l.size ? ' ' + l.size : '');
    var tr = h('tr', { 'data-sku': l.sku == null ? null : String(l.sku) });
    var edited = function () { if (o.onEdit) o.onEdit(); };
    tr.appendChild(td('', thumb(l.image, name, { fallback: two(l.sku || name) })));
    tr.appendChild(td('Product', h('b', { text: name })));
    tr.appendChild(td('SKU', l.sku == null ? '' : String(l.sku)));
    if (o.compact) return tr; // legacy shortlist: exactly the old row (thumb | name | sku)
    var colors = optNames(l.colorOptions), sizes = optNames(l.sizeOptions);
    if (o.editable && colors.length) tr.appendChild(td('Colour', optionSelect('Colour for ' + desc, colors, l.color, function (v) { l.color = v; edited(); })));
    else tr.appendChild(td('Colour', l.color || ''));
    if (o.editable && sizes.length) tr.appendChild(td('Size', optionSelect('Size for ' + desc, sizes, l.size, function (v) { l.size = v; edited(); })));
    else tr.appendChild(td('Size', l.size || ''));
    if (o.editable) {
      var err = h('div', { class: 'tb-rowerr', role: 'alert' });
      var qty = h('input', { type: 'number', min: 1, max: o.maxQty, step: 1, value: String(l.qty == null ? '' : l.qty), 'aria-label': 'Quantity for ' + desc });
      var note = h('input', { type: 'text', class: 'tb-note', maxlength: o.maxNote, value: String(l.note == null ? '' : l.note), 'aria-label': 'Note for ' + desc });
      var check = function () {
        var m = o.validate ? o.validate(l) : '';
        if (m) { qty.setAttribute('aria-invalid', String(/Quantity/.test(m))); note.setAttribute('aria-invalid', String(/Note/.test(m))); err.textContent = m; }
        else { qty.removeAttribute('aria-invalid'); note.removeAttribute('aria-invalid'); err.textContent = ''; }
      };
      qty.addEventListener('input', function () { l.qty = qty.value === '' ? NaN : Number(qty.value); check(); edited(); });
      note.addEventListener('input', function () { l.note = note.value; check(); edited(); });
      tr.appendChild(td('Quantity', h('div', { class: 'field' }, [qty, err])));
      tr.appendChild(td('Note', h('div', { class: 'field' }, note)));
    } else {
      tr.appendChild(td('Quantity', String(l.qty == null ? '' : l.qty)));
      tr.appendChild(td('Note', l.note || ''));
    }
    if (o.showPrice) {
      tr.appendChild(td('Unit price', T.money(l.unitPrice) || ''));
      var lt = T.money(l.lineTotal);
      tr.appendChild(td('Line total', lt === null ? '' : h('b', { text: lt })));
    }
    if (o.editable) {
      tr.appendChild(td('', link('Remove', 'Remove ' + desc, function () { if (o.onRemove) o.onRemove(l, tr); }), 'of-actions'));
    }
    return tr;
  }
  // index.html renderOrderLines: <div class="field"><select>…</select></div>
  function optionSelect(label, values, current, onChange) {
    var s = h('select', { 'aria-label': label });
    var list = values.slice();
    if (current && list.indexOf(String(current)) < 0) list.unshift(String(current));
    list.forEach(function (v) { s.appendChild(h('option', { value: v, text: v, selected: String(v) === String(current) })); });
    s.value = String(current == null ? list[0] || '' : current);
    s.addEventListener('change', function () { onChange(s.value); });
    return h('div', { class: 'field' }, s);
  }

  // ---------- picker: index.html renderShortlistPicker label ----------
  function pickerItem(x, id) {
    var cb = h('input', { type: 'checkbox', id: id });
    var el = h('label', { for: id, class: 'tb-pick' }, [cb, thumb(x.image, x.sku, { fallback: two(x.sku) }), h('span', null, [h('b', { text: x.name || x.sku }), h('br'), subLine(String(x.sku == null ? '' : x.sku))])]);
    return { el: el, input: cb };
  }

  // ---------- one mockup design (and one client-uploaded asset) ----------
  // f: {label|name, sku, productName, by, kind, contentType, ...}; o: {url (already resolved), sub:[strings]}
  function mockupRow(f, o) {
    o = o || {};
    var label = String(f.label || f.name || 'File');
    var type = String(f.contentType || '');
    var isPdf = f.kind === 'pdf' || /pdf/i.test(type);
    var isImg = !isPdf && (f.kind === 'image' || !type || /^image\//i.test(type));
    var url = o.url || '';
    var preview;
    if (isPdf) preview = url ? h('a', { href: url, target: '_blank', rel: 'noopener', text: 'PDF' }) : (T.isAdmin() ? null : h('span', { class: 'thumb', text: 'PDF' }));
    else if (isImg && url && !T.preview) preview = thumb(url, label, { fallback: 'MK', zoom: true, zoomLabel: label });
    else preview = T.isAdmin() ? null : h('span', { class: 'thumb', 'aria-hidden': 'true', text: 'MK' });
    var subs = (o.sub || []).filter(Boolean).map(subLine);
    return h('tr', null, [td('', preview), td('Design', [h('b', { text: label })].concat(subs))]);
  }
  var MOCKUP_HEAD = ['', 'Design'];
  // Approved / returned record of a mockup version. Portal: the page's .info box; admin: the page's .msg.ok / .msg.err box.
  function decision(v) {
    var d = v && v.decision;
    if (!d || (v.status !== 'approved' && v.status !== 'returned')) return null;
    var ret = v.status === 'returned';
    var text = (ret ? 'Returned' : 'Approved') + (d.by ? ' by ' + d.by : '') + (d.at ? ' on ' + T.when(d.at) : '') + (ret && d.reason ? '. Reason: ' + d.reason : '.');
    var cls = T.isAdmin() ? 'msg ' + (ret ? 'err' : 'ok') : 'info' + (ret ? ' tb-returned' : '');
    return h('div', { class: cls, text: text });
  }
  function mockupSub(f) {
    return [f.productName, f.sku ? 'SKU ' + f.sku : '', f.by ? 'by ' + f.by : ''];
  }

  T.items = { thumb: thumb, table: table, shortlistRow: shortlistRow, shortlistHead: shortlistHead, optionSelect: optionSelect, pickerItem: pickerItem, mockupRow: mockupRow, productHead: productHead, cardHead: cardHead, cardBody: cardBody, commentsBlock: commentsBlock, latestDesign: latestDesign, mockupSub: mockupSub, decision: decision, MOCKUP_HEAD: MOCKUP_HEAD, button: button, link: link, subLine: subLine, optNames: optNames };
})(typeof window !== 'undefined' ? window : globalThis);
