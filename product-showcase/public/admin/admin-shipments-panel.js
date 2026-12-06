/*
 * Shipments of one order (factory to warehouse): tracking, timeline events and photos. One implementation for the Order step of project.html
 * and the order drawer of orders.html. Self-contained: it only needs a host element, the order number and the admin cookie.
 *   GET  /api/admin/shipments?orderNo=              -> { orderStatus, statuses, limits, uploadEnabled, shipments }
 *   POST /api/admin/shipments { op, orderNo, ... }  op: create | update | delete | addEvent | updateEvent | deleteEvent | deletePhoto
 *   POST /api/admin/shipments/upload (multipart)    photos
 * Every shipment value is admin-entered and reaches clients too: it goes in with textContent only, never innerHTML.
 *   CyndiAdminShipments.mount(host, { orderNo, onChange(shipments), onCount(n) }) -> { reload(), data() }
 *   CyndiAdminShipments.toLocalInput(iso) / fromLocalInput(value)    (pure)
 */
(function (global) {
  'use strict';
  var doc = global.document;
  var API = '/api/admin/shipments';
  var UPLOAD = '/api/admin/shipments/upload';
  var KNOWN = ['pending', 'shipped', 'in_transit', 'customs', 'out_for_delivery', 'delivered', 'exception'];
  var PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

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
  function toLocalInput(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    function p(n) { return String(n).padStart(2, '0'); }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fromLocalInput(v) { if (!v) return ''; var d = new Date(v); return isNaN(d) ? '' : d.toISOString(); }
  function fmtDate(iso) { return iso ? String(iso).slice(0, 16).replace('T', ' ') : '\u2014'; }
  function safeImg(u) { return typeof u === 'string' && /^(\/[^/]|https?:\/\/)/.test(u) ? u : ''; }
  function pill(code, label) { return el('span', { class: 'pill ' + (KNOWN.indexOf(code) >= 0 ? 'sst-' + code : ''), text: label || code || '\u2014' }); }
  function field(id, label, input, full) { return el('div', { class: 'field' + (full ? ' full' : '') }, [el('label', { for: id, text: label }), input]); }
  function call(method, url, body, isForm) {
    var init = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
    if (body !== undefined) { if (isForm) init.body = body; else { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); } }
    return global.fetch(url, init).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) {
        if (r.status === 401 && global.AdminAuth && global.AdminAuth.requireLogin) global.AdminAuth.requireLogin();
        return { status: r.status, ok: r.ok, data: d };
      });
    }, function () { return { status: 0, ok: false, data: null }; });
  }
  function errText(r, fallback) { return (r.data && r.data.error) || (r.status === 0 ? 'Could not reach the server. Nothing was changed.' : fallback); }
  function ask(text) { return typeof global.confirm === 'function' ? global.confirm(text) : true; }

  function shipmentForm(px, s, statuses) {
    function id(k) { return px + '-' + k; }
    function inp(k, type, extra) { return el('input', Object.assign({ id: id(k), type: type }, extra)); }
    var f = {
      carrier: inp('carrier', 'text', { maxlength: '80', value: s.carrier || '' }),
      trackingNo: inp('trackingNo', 'text', { maxlength: '80', value: s.trackingNo || '' }),
      trackingUrl: inp('trackingUrl', 'url', { maxlength: '500', placeholder: 'https://\u2026', value: s.trackingUrl || '' }),
      status: el('select', { id: id('status') }, statuses.map(function (o) { return el('option', { value: o.value, text: o.label, selected: o.value === s.status }); })),
      origin: inp('origin', 'text', { maxlength: '120', value: s.origin || '' }),
      destination: inp('destination', 'text', { maxlength: '120', value: s.destination || '' }),
      packages: inp('packages', 'number', { min: '0', max: '100000', step: '1', value: s.packages === null || s.packages === undefined ? '' : s.packages }),
      shippedAt: inp('shippedAt', 'datetime-local', { value: toLocalInput(s.shippedAt) }),
      eta: inp('eta', 'date', { value: s.eta || '' }),
      deliveredAt: inp('deliveredAt', 'datetime-local', { value: toLocalInput(s.deliveredAt) }),
      note: el('textarea', { id: id('note'), rows: '2', maxlength: '1000', text: s.note || '' }),
      internalNote: el('textarea', { id: id('internalNote'), rows: '2', maxlength: '1000', text: s.internalNote || '' }),
    };
    f.status.value = s.status || 'pending';
    var node = el('div', { class: 'ship-grid' }, [
      field(id('carrier'), 'Carrier', f.carrier), field(id('trackingNo'), 'Tracking number', f.trackingNo),
      field(id('trackingUrl'), 'Tracking URL', f.trackingUrl), field(id('status'), 'Status', f.status),
      field(id('origin'), 'Origin', f.origin), field(id('destination'), 'Destination', f.destination),
      field(id('packages'), 'Packages', f.packages), field(id('eta'), 'ETA', f.eta),
      field(id('shippedAt'), 'Shipped at', f.shippedAt), field(id('deliveredAt'), 'Delivered at', f.deliveredAt),
      field(id('note'), 'Customer note', f.note, true),
      field(id('internalNote'), 'Internal note (not shown to customers)', f.internalNote, true),
    ]);
    function read() {
      return {
        carrier: f.carrier.value, trackingNo: f.trackingNo.value, trackingUrl: f.trackingUrl.value, status: f.status.value,
        origin: f.origin.value, destination: f.destination.value, packages: String(f.packages.value || '').trim(),
        shippedAt: fromLocalInput(f.shippedAt.value), eta: f.eta.value, deliveredAt: fromLocalInput(f.deliveredAt.value),
        note: f.note.value, internalNote: f.internalNote.value,
      };
    }
    return { el: node, read: read, fields: f };
  }
  function eventForm(px, e, statuses) {
    function id(k) { return px + '-' + k; }
    var time = el('input', { id: id('time'), type: 'datetime-local', required: true, value: toLocalInput(e.time || new Date().toISOString()) });
    var st = el('select', { id: id('status') }, [el('option', { value: '', text: '\u2014 none \u2014' })].concat(statuses.map(function (o) { return el('option', { value: o.value, text: o.label, selected: o.value === e.status }); })));
    st.value = e.status || '';
    var title = el('input', { id: id('title'), type: 'text', maxlength: '160', required: true, value: e.title || '' });
    var loc = el('input', { id: id('loc'), type: 'text', maxlength: '120', value: e.location || '' });
    var desc = el('textarea', { id: id('desc'), rows: '2', maxlength: '1000', text: e.description || '' });
    var node = el('div', { class: 'ship-grid' }, [field(id('time'), 'Time', time), field(id('status'), 'Status (optional)', st), field(id('title'), 'Title', title), field(id('loc'), 'Location', loc), field(id('desc'), 'Description', desc, true)]);
    return { el: node, read: function () { return { eventTime: fromLocalInput(time.value), status: st.value, title: title.value, description: desc.value, location: loc.value }; } };
  }

  function mount(host, opts) {
    opts = opts || {};
    var orderNo = String(opts.orderNo || '');
    var st = { data: null, openId: null, seq: 0 };
    var msg = el('div', { class: 'shp-msg hidden', role: 'status', 'aria-live': 'polite' });
    var box = el('div', { class: 'shp-box' });
    clear(host);
    host.appendChild(msg); host.appendChild(box);

    function say(text, err) {
      msg.textContent = text || '';
      msg.className = 'shp-msg' + (text ? (err ? ' err' : ' ok') : ' hidden');
      if (err) msg.setAttribute('role', 'alert'); else msg.setAttribute('role', 'status');
    }
    function changed() {
      var list = (st.data && st.data.shipments) || [];
      if (typeof opts.onCount === 'function') opts.onCount(list.length);
      if (typeof opts.onChange === 'function') opts.onChange(list);
    }
    function load() {
      var mine = ++st.seq;
      return call('GET', API + '?orderNo=' + encodeURIComponent(orderNo)).then(function (r) {
        if (mine !== st.seq) return;
        if (!r.ok || !r.data) { clear(box); box.appendChild(el('p', { class: 'sub', text: 'Could not load shipments: ' + errText(r, 'please try again.') })); return; }
        draw(r.data);
      });
    }
    function draw(d, focusId) {
      st.data = d;
      var list = Array.isArray(d.shipments) ? d.shipments : [];
      changed();
      var open = st.openId !== null ? list.filter(function (x) { return x.id === st.openId; })[0] : null;
      if (open) { clear(box); box.appendChild(card(open, list.indexOf(open))); if (focusId === open.id) { var b = box.querySelector('.shp-back'); if (b) b.focus(); } return; }
      st.openId = null;
      drawList(d, list, focusId);
    }
    function openShipment(id) { st.openId = id; say(''); draw(st.data, id); }
    function back() { var id = st.openId; st.openId = null; say(''); draw(st.data, id); }

    // one POST; returns the body or null (the message is shown)
    function post(payload, btn) {
      if (btn) btn.disabled = true;
      say('');
      return call('POST', API, Object.assign({ orderNo: orderNo }, payload)).then(function (r) {
        if (btn) btn.disabled = false;
        if (r.ok && r.data) { st.data.shipments = r.data.shipments || []; return r.data; }
        say(errText(r, 'Could not save. Nothing was changed.'), true);
        if (r.status === 409 && r.data && Array.isArray(r.data.shipments)) { st.data.shipments = r.data.shipments; draw(st.data); }
        return null;
      });
    }
    function full(payload, btn, okMsg) { return post(payload, btn).then(function (b) { if (!b) return; draw(st.data); say(okMsg); }); }
    function child(payload, btn, sid, okMsg) {
      return post(payload, btn).then(function (b) {
        if (!b) return;
        var s = (st.data.shipments || []).filter(function (x) { return x.id === sid; })[0];
        if (!s) { draw(st.data); } else {
          changed();
          var tl = box.querySelector('.shp-tl'), ph = box.querySelector('.shp-ph');
          if (tl) drawTimeline(tl, s);
          if (ph) drawPhotos(ph, s);
        }
        say(okMsg);
      });
    }

    function drawList(d, list, focusId) {
      clear(box);
      var cancelled = String(d.orderStatus).toLowerCase() === 'cancelled';
      var limit = (d.limits && d.limits.shipmentsPerOrder) || 20;
      var addBtn = el('button', { type: 'button', class: 'small shp-add', text: 'Add shipment', disabled: cancelled || list.length >= limit, title: cancelled ? 'Cancelled orders cannot get new shipments' : list.length >= limit ? 'Shipment limit reached' : null });
      box.appendChild(el('div', { class: 'row', style: 'justify-content:space-between' }, [el('span', { class: 'sub', text: list.length ? list.length + ' shipment' + (list.length === 1 ? '' : 's') : 'No shipments yet.' }), addBtn]));
      var slot = el('div', { class: 'shp-new' });
      box.appendChild(slot);
      addBtn.addEventListener('click', function () {
        clear(slot);
        var form = shipmentForm('snew', { status: 'pending' }, d.statuses || []);
        var save = el('button', { type: 'button', class: 'shp-create', text: 'Create shipment' });
        var cancel = el('button', { type: 'button', class: 'secondary', text: 'Cancel' });
        cancel.addEventListener('click', function () { clear(slot); });
        save.addEventListener('click', function () { full(Object.assign({ op: 'create' }, form.read()), save, 'Shipment created'); });
        slot.appendChild(el('div', { class: 'ship-card' }, [el('strong', { text: 'New shipment' }), form.el, el('div', { class: 'row', style: 'margin-top:10px' }, [save, cancel])]));
      });
      if (!list.length) return;
      var rows = [];
      var focusRow = null;
      list.forEach(function (s, i) {
        var n = s.index || i + 1;
        var tr = el('tr', { tabindex: '0', 'aria-label': 'Edit shipment ' + n, 'data-shipment': String(s.id) }, [
          el('td', { text: String(n) }), el('td', { text: s.carrier || '\u2014' }),
          el('td', null, s.trackingNo ? el('code', { text: s.trackingNo }) : '\u2014'),
          el('td', null, pill(s.status, s.statusLabel)),
          el('td', { class: 'num', text: String((s.events || []).length) }), el('td', { class: 'num', text: String((s.photos || []).length) }),
        ]);
        tr.addEventListener('click', function () { openShipment(s.id); });
        tr.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openShipment(s.id); } });
        if (focusId !== undefined && focusId !== null && s.id === focusId) focusRow = tr;
        rows.push(tr);
      });
      box.appendChild(el('table', { class: 'ship-list', style: 'margin-top:12px' }, [
        el('thead', null, el('tr', null, [['#', ''], ['Carrier', ''], ['Tracking no', ''], ['Status', ''], ['Events', 'num'], ['Photos', 'num']].map(function (c) { return el('th', { scope: 'col', class: c[1] || null, text: c[0] }); }))),
        el('tbody', null, rows),
      ]));
      box.appendChild(el('p', { class: 'sub', text: 'Click a shipment to edit its details, timeline and photos.' }));
      if (focusRow) focusRow.focus();
    }

    function card(s, idx) {
      var n = s.index || idx + 1;
      var form = shipmentForm('s' + s.id, s, (st.data && st.data.statuses) || []);
      var save = el('button', { type: 'button', class: 'shp-save', text: 'Save shipment' });
      var del = el('button', { type: 'button', class: 'secondary shp-delete', text: 'Delete shipment' });
      save.addEventListener('click', function () { full(Object.assign({ op: 'update', shipmentId: s.id, expectedUpdatedAt: s.updatedAt }, form.read()), save, 'Shipment ' + n + ' saved'); });
      del.addEventListener('click', function () { if (ask('Delete shipment ' + n + ' with its timeline and photos?')) full({ op: 'delete', shipmentId: s.id }, del, 'Shipment ' + n + ' deleted'); });
      var tl = el('div', { class: 'shp-tl' });
      var ph = el('div', { class: 'shp-ph' });
      var backBtn = el('button', { type: 'button', class: 'secondary small shp-back', text: '\u2039 Back to shipments' });
      backBtn.addEventListener('click', back);
      var c = el('div', { class: 'ship-card' }, [
        el('div', { class: 'row', style: 'margin-bottom:10px' }, backBtn),
        el('div', { class: 'row', style: 'justify-content:space-between' }, [el('strong', { text: 'Shipment ' + n }), pill(s.status, s.statusLabel)]),
        el('div', { class: 'sub', text: 'Updated ' + fmtDate(s.updatedAt) + (s.createdBy ? ' \u00b7 created by ' + s.createdBy : '') }),
        form.el, el('div', { class: 'row', style: 'margin-top:10px' }, [save, del]),
        el('h4', { text: 'Timeline' }), tl, el('h4', { text: 'Photos' }), ph,
      ]);
      drawTimeline(tl, s); drawPhotos(ph, s);
      return c;
    }

    function drawTimeline(c, s) {
      clear(c);
      var events = Array.isArray(s.events) ? s.events : [];
      var statuses = (st.data && st.data.statuses) || [];
      if (!events.length) c.appendChild(el('p', { class: 'sub', text: 'No events yet.' }));
      else {
        var ol = el('ol', { class: 'tl' });
        events.forEach(function (e) {
          var li = el('li', { 'data-event': String(e.id) });
          function view() {
            clear(li);
            var edit = el('button', { type: 'button', class: 'secondary small', text: 'Edit' });
            var del = el('button', { type: 'button', class: 'secondary small', text: 'Delete' });
            edit.addEventListener('click', editMode);
            del.addEventListener('click', function () { if (ask('Delete event "' + e.title + '"?')) child({ op: 'deleteEvent', shipmentId: s.id, eventId: e.id }, del, s.id, 'Event deleted'); });
            li.appendChild(el('div', null, [
              el('div', { class: 'row' }, [el('span', { class: 'sub', text: fmtDate(e.time) }), e.status ? pill(e.status, e.statusLabel) : null]),
              el('div', { class: 'tl-title', text: e.title }), e.location ? el('div', { class: 'sub', text: e.location }) : null,
              e.description ? el('div', { class: 'tl-desc', text: e.description }) : null,
              el('div', { class: 'row', style: 'margin-top:4px' }, [edit, del]),
            ]));
          }
          function editMode() {
            clear(li);
            var form = eventForm('ev' + e.id, e, statuses);
            var save = el('button', { type: 'button', class: 'small', text: 'Save event' });
            var cancel = el('button', { type: 'button', class: 'secondary small', text: 'Cancel' });
            save.addEventListener('click', function () { child(Object.assign({ op: 'updateEvent', shipmentId: s.id, eventId: e.id }, form.read()), save, s.id, 'Event saved'); });
            cancel.addEventListener('click', view);
            li.appendChild(el('div', null, [form.el, el('div', { class: 'row' }, [save, cancel])]));
          }
          view();
          ol.appendChild(li);
        });
        c.appendChild(ol);
      }
      var max = (st.data && st.data.limits && st.data.limits.eventsPerShipment) || 100;
      var form = eventForm('evnew' + s.id, {}, statuses);
      var add = el('button', { type: 'button', class: 'small shp-event-add', text: 'Add event', disabled: events.length >= max });
      add.addEventListener('click', function () { child(Object.assign({ op: 'addEvent', shipmentId: s.id }, form.read()), add, s.id, 'Event added'); });
      c.appendChild(el('div', { style: 'margin-top:8px' }, [el('div', { class: 'sub', text: 'Add an event' }), form.el, add]));
    }

    function drawPhotos(c, s) {
      clear(c);
      var d = st.data || {};
      var photos = Array.isArray(s.photos) ? s.photos : [];
      if (photos.length) {
        var grid = el('div', { class: 'photos' });
        photos.forEach(function (p, i) {
          var src = safeImg(p.url);
          if (!src) return;
          var del = el('button', { type: 'button', class: 'secondary small', text: 'Delete' });
          del.addEventListener('click', function () { if (ask('Delete this photo?')) child({ op: 'deletePhoto', shipmentId: s.id, photoId: p.id }, del, s.id, 'Photo deleted'); });
          grid.appendChild(el('figure', null, [
            el('a', { href: src, target: '_blank', rel: 'noopener noreferrer' }, el('img', { src: src, alt: p.caption || 'Shipment photo ' + (i + 1), loading: 'lazy' })),
            p.caption ? el('figcaption', { text: p.caption }) : null, del,
          ]));
        });
        c.appendChild(grid);
      } else c.appendChild(el('p', { class: 'sub', text: 'No photos yet.' }));
      var px = 'ph' + s.id;
      var enabled = !!d.uploadEnabled;
      var file = el('input', { id: px + '-file', type: 'file', multiple: true, accept: PHOTO_TYPES.join(','), disabled: !enabled });
      var cap = el('input', { id: px + '-cap', type: 'text', maxlength: '200', disabled: !enabled });
      var btn = el('button', { type: 'button', class: 'small shp-upload', text: 'Upload', disabled: !enabled });
      btn.addEventListener('click', function () { upload(s.id, file, cap, btn); });
      c.appendChild(el('div', { class: 'ship-grid', style: 'margin-top:8px' }, [field(px + '-file', 'Add photos (JPEG, PNG, WebP, GIF)', file), field(px + '-cap', 'Caption (optional)', cap)]));
      c.appendChild(el('div', { class: 'row' }, [btn, enabled ? null : el('span', { class: 'sub', text: 'Photo upload needs R2 storage (MEDIA binding)' })]));
    }

    function upload(sid, fileInput, capInput, btn) {
      var lim = (st.data && st.data.limits) || {};
      var maxFiles = lim.filesPerBatch || 20, maxFile = lim.maxFileBytes || 10 * 1024 * 1024, maxBatch = lim.maxBatchBytes || 50 * 1024 * 1024;
      var files = Array.prototype.slice.call(fileInput.files || []);
      function fail(m) { say(m, true); return Promise.resolve(); }
      say('');
      if (!files.length) return fail('Choose at least one photo.');
      if (files.length > maxFiles) return fail('Upload at most ' + maxFiles + ' photos per batch.');
      if (files.some(function (f) { return PHOTO_TYPES.indexOf(f.type) < 0; })) return fail('Only JPEG, PNG, WebP or GIF images are allowed.');
      if (files.some(function (f) { return f.size < 1 || f.size > maxFile; })) return fail('Each photo must be between 1 byte and ' + Math.round(maxFile / 1048576) + ' MB.');
      if (files.reduce(function (a, f) { return a + f.size; }, 0) > maxBatch) return fail('This batch is too large (max ' + Math.round(maxBatch / 1048576) + ' MB per upload).');
      var fd = new global.FormData();
      fd.append('orderNo', orderNo); fd.append('shipmentId', String(sid));
      if (String(capInput.value || '').trim()) fd.append('caption', String(capInput.value).trim());
      files.forEach(function (f) { fd.append('file', f); });
      btn.disabled = true;
      return call('POST', UPLOAD, fd, true).then(function (r) {
        btn.disabled = false;
        if (r.ok && r.data) {
          if (Array.isArray(r.data.shipments)) { st.data.shipments = r.data.shipments; draw(st.data); } else load();
          say(r.data.uploaded + ' photo' + (r.data.uploaded === 1 ? '' : 's') + ' uploaded');
          return;
        }
        say(errText(r, 'The upload failed.') + (r.data && r.data.uploaded > 0 ? ' (' + r.data.uploaded + ' uploaded)' : ''), true);
        load();
      });
    }

    load();
    return { reload: load, data: function () { return st.data; } };
  }
  global.CyndiAdminShipments = { mount: mount, toLocalInput: toLocalInput, fromLocalInput: fromLocalInput };
})(typeof window !== 'undefined' ? window : globalThis);
