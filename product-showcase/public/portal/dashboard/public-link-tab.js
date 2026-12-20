/*
 * Portal "Public link" (inside the Requisitions tab): one shared link, every request waits for the client's approval.
 *   GET  /api/portal/portals/                          -> { portals[], products[], countries[], canApprove, captchaConfigured }
 *   GET  /api/portal/portals/?portalId=                -> the same plus { portal (with openLink and items), counters }
 *   GET  /api/portal/portals/?portalId=&export=csv&kind=requests  -> the requests as a CSV file (no street, phone or postal code)
 *   GET  /api/portal/portals/?portalId=&export=items  -> the ordered items (product, colour, size by status) as a CSV file
 *   POST /api/portal/portals/ { action: createPortal | updatePortal | rotateOpenToken | closeCampaign | issuePreview | sendPreview |
 *                               listRequests | reviewBulk | approveOrder }
 * Needs redemption.manage for the campaign; the request list and the decisions need redemption.approve (without it only the counters show).
 * Rejections use a preset reason only (no free text). The server decides everything (company, rights, limits); hiding a button is a convenience.
 *
 * One mount function with its own state and the CSS prefix pu-, so the tab can move into another page later.
 * Plain script, no bundler. Server values go in with textContent / createTextNode / setAttribute only, never as markup. No inline handlers.
 */
(function () {
  'use strict';
  function loginUrl() { return typeof PortalNext === 'object' ? PortalNext.loginUrl() : '/portal/login/'; }
  var API = '/api/portal/portals/';
  var PAGE = 25;
  var BULK_MAX = 10;
  // All wording in one place (a second language is a text change).
  var T = {
    title: 'Public link', newCampaign: 'New public link campaign', refresh: 'Refresh', loading: 'Loading\u2026', back: 'Back to public links',
    none: 'No public links yet.', noRight: 'Your role cannot manage public links.', loadFail: 'Public links could not be loaded right now.',
    sub: 'One shared link. Anyone with it can ask; you approve each request before Cyndi ships.',
    status: { DRAFT: 'Draft', ACTIVE: 'Live', PAUSED: 'Paused', CLOSED: 'Closed' },
    words: ['Action needed', 'Pending Cyndi', 'Shipped', 'Delivered', 'Closed'],
    reasons: { OUT_OF_STOCK: 'Out of stock', NOT_ELIGIBLE: 'Not eligible', OVER_LIMIT: 'Over the limit', DUPLICATE: 'Duplicate request', OTHER: 'Other' },
    failures: { NOT_FOUND: 'not found', FORBIDDEN: 'not allowed', ALREADY_REVIEWED: 'already decided', ERROR: 'error' },
    states: { awaiting_approval: 'Waiting for your approval', preparing: 'Approved, preparing', shipped: 'Shipped', in_transit: 'In transit', delivered: 'Delivered', cancelled: 'Cancelled by requester', rejected: 'Not approved', expired: 'Expired' },
  };
  function mount(root, view) {
    var doc = root.ownerDocument || document;
    var state = {
      loaded: false, loading: false, data: null, error: '', mode: 'list', id: '', detail: null, form: null, busy: '', message: '', messageErr: false,
      stateError: '', closing: false, reqs: { rows: [], total: 0, offset: 0, status: '', older: 0, q: '', loaded: false, loading: false, error: '' }, picked: {}, reason: '', summary: '', summaryErr: false,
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
        else if (k === 'checked') el.checked = true;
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
    function ymd(v) { return String(v || '').slice(0, 10); }
    function on(el, type, fn) { el.addEventListener(type, fn); return el; }
    function btn(text, cls, fn, extra) {
      var b = h('button', Object.assign({ type: 'button', class: 'btn ' + (cls || ''), text: text }, extra || {}));
      return fn ? on(b, 'click', fn) : b;
    }
    function call(method, url, body) {
      var C = window.CyndiTabs;
      if (C && typeof C.request === 'function') return C.request(method, url, body);
      var init = { method: method, cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } };
      if (body) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
      return fetch(url, init).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (data) { return { status: r.status, ok: r.ok && !!data, data: data, code: data && data.code || '', message: data && data.error || '' }; });
      }, function () { return { status: 0, ok: false, data: null, code: '', message: '' }; });
    }
    function post(body) { return call('POST', API, body); }
    // A 400 TOO_LONG carries the server field name; show its message next to the field it belongs to (all three sit on step 1).
    var FIELD_KEY = { name: 'name', customTitle: 'title', customDescription: 'desc' };
    function fieldProblem(x) {
      var d = x && x.data;
      return d && d.code === 'TOO_LONG' && FIELD_KEY[d.field] ? { k: FIELD_KEY[d.field], msg: d.error } : null;
    }
    function errText(x, fallback) { return (x && (x.message || (x.data && x.data.error))) || fallback; }
    function say(text, err) { state.message = text || ''; state.messageErr = !!err; }
    function canApprove() { return !!(state.data && state.data.canApprove); }
    function campaigns() { return ((state.data && state.data.portals) || []).filter(function (p) { return p.type === 'OPEN_PORTAL'; }); }
    function put(el) { if (el) root.appendChild(el); }
    function notice() {
      return state.message ? h('div', { class: state.messageErr ? 'np-error' : 'info', role: state.messageErr ? 'alert' : 'status', 'data-state': 'message', text: state.message }) : null;
    }
    function sc(word) { return window.CyndiStatus ? window.CyndiStatus.statusClass(word) : 'st-idle'; }
    function tile(label) { return window.CyndiStatus ? window.CyndiStatus.tileClass(label) : ''; }
    function chip(word) {
      return h('span', { class: 'pill ' + sc(word) + (word === 'Action needed' ? ' pu-act' : ''), text: word });
    }
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    function endsText(p, c) {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(p.endsOn || ''));
      if (!m) return p.endsOn ? 'until ' + p.endsOn + (p.ended ? ' (ended)' : '') : 'no deadline';
      var day = (+m[3]) + ' ' + (MONTHS[+m[2] - 1] || m[2]) + (+m[1] === new Date().getUTCFullYear() ? '' : ' ' + m[1]);
      if (p.ended) return 'ended ' + day;
      var left = c && c.daysLeft != null ? n(c.daysLeft) : null;
      return 'ends ' + day + (left == null ? '' : ' (' + fmt(left) + (left === 1 ? ' day' : ' days') + ' left)');
    }
    function limitsText(p, c) {
      return [
        (p.maxUnitsPerOrder || 5) + ' per order', (p.holdDays || 7) + '-day hold',
        p.maxTotalUnits ? fmt(p.maxTotalUnits) + ' units in total' : 'no unit cap', p.maxTotalOrders ? fmt(p.maxTotalOrders) + ' orders in total' : 'no order cap',
        endsText(p, c),
      ].join(' \u00b7 ');
    }
    // ---------- list ----------
    function renderList() {
      put(notice());
      var cards = sortedCampaigns().map(campaignCard);
      if (!cards.length) cards = [h('div', { class: 'pu-empty', text: T.none })];
      root.appendChild(h('div', { class: 'pu-cards' }, cards));
    }
    // Newest first, closed campaigns last (the server already returns newest first; the sort keeps that order inside each group).
    function sortedCampaigns() {
      return campaigns().map(function (p, i) { return { p: p, i: i }; }).sort(function (a, b) {
        var ca = a.p.status === 'CLOSED' ? 1 : 0, cb = b.p.status === 'CLOSED' ? 1 : 0;
        if (ca !== cb) return ca - cb;
        var da = String(a.p.created || ''), db = String(b.p.created || '');
        return da === db ? a.i - b.i : da < db ? 1 : -1;
      }).map(function (x) { return x.p; });
    }
    function settingsLine(p) {
      return [
        p.endsOn ? 'Ends ' + p.endsOn : 'No end date', (p.maxUnitsPerOrder || 5) + ' per order', (p.holdDays || 7) + '-day hold',
        p.maxTotalUnits ? fmt(p.maxTotalUnits) + ' unit cap' : 'no unit cap',
      ].join(' \u00b7 ');
    }
    function progressLine(p) {
      return 'Requests ' + fmt(p.requestCount) + ' \u00b7 Waiting ' + fmt(p.pendingCount) + ' \u00b7 With Cyndi ' + fmt(p.withCyndiCount) + ' \u00b7 Shipped ' + fmt(p.shippedCount) + ' \u00b7 Delivered ' + fmt(p.deliveredCount)
        + (p.maxTotalUnits ? ' \u00b7 Units used ' + fmt(p.unitsUsed) + ' of ' + fmt(p.maxTotalUnits) : '');
    }
    function campaignCard(p) {
      var closed = p.status === 'CLOSED';
      var acts = [];
      if (p.status === 'ACTIVE' && p.openLink) acts.push(btn('Copy link', 'line pu-copy', function () { copyLink(location.origin + p.openLink); }));
      var open = btn('Open', 'pu-open', function () { openCampaign(p.id); });
      open.setAttribute('data-campaign', p.id);
      acts.push(open);
      return h('div', { class: 'pu-card' + (closed ? ' pu-closed' : ''), 'data-campaign': p.id }, [
        h('div', { class: 'pu-card-main' }, [
          h('div', { class: 'pu-card-head' }, [h('b', { class: 'pu-card-name', text: p.name || p.id }), h('span', { class: 'pu-st pu-st-' + String(p.status || '').toLowerCase() + ' ' + sc(T.status[p.status] || p.status), text: T.status[p.status] || p.status })]),
          h('div', { class: 'pu-sub pu-card-set', text: settingsLine(p) }),
          h('div', { class: 'pu-card-prog', text: progressLine(p) }),
          n(p.pendingCount) > 0 ? h('div', { class: 'pu-card-chips' }, h('span', { class: 'pill st-action pu-chip pu-chip-wait', text: fmt(p.pendingCount) + ' waiting' })) : null,
        ]),
        h('div', { class: 'pu-card-acts' }, acts),
      ]);
    }
    // ---------- create / edit: three steps (the form itself is campaign-form.js, shared with the Personal links tab) ----------
    function loadStock() {
      // The client's own stock per product, only for members who may see the inventory (anyone else gets no numbers here).
      return call('GET', '/api/client/inventory').then(function (x) { return x && x.ok && x.data && Array.isArray(x.data.stock) ? x.data.stock : null; });
    }
    function startForm(p) {
      var items = {};
      ((p && p.items) || []).forEach(function (it) { items[it.productId] = it.maxQty == null ? '' : String(it.maxQty); });
      var data = state.data || {};
      var F = window.CyndiCampaignForm;
      state.form = { id: p ? p.id : '', name: p ? p.name : '', ctl: null };
      state.form.ctl = F.create({
        doc: doc, kind: 'public', prefix: 'pu', edit: !!p, statusWord: p ? (T.status[p.status] || p.status) : '', products: data.products || [], countries: data.countries || [], loadStock: loadStock,
        values: {
          name: p ? p.name : '', title: p ? p.customTitle : '', desc: p ? p.customDescription : '', endsOn: p ? p.endsOn : '', note: p ? p.inviteNote : '', signoff: p ? p.signoff || '' : '',
          hold: p && p.holdDays ? String(p.holdDays) : '7', perOrder: p && p.maxUnitsPerOrder ? String(p.maxUnitsPerOrder) : '5',
          totalUnits: p && p.maxTotalUnits ? String(p.maxTotalUnits) : '', totalOrders: p && p.maxTotalOrders ? String(p.maxTotalOrders) : '',
          notify: p ? p.notifyOnRequest !== false : true, items: items, countries: (p && p.countries) || [],
        },
        onSave: saveForm, onCancel: leaveForm,
      });
      if (state.mode === 'list') pushStep();
      state.mode = 'form'; render();
    }
    function leaveForm() {
      var f = state.form;
      state.mode = f && f.id ? 'campaign' : 'list'; state.form = null; render();
    }
    function saveForm(body) {
      var f = state.form, ctl = f.ctl;
      ctl.setBusy(true);
      var req = f.id ? Object.assign({ action: 'updatePortal', portalId: f.id }, body) : Object.assign({ action: 'createPortal', type: 'OPEN_PORTAL' }, body);
      post(req).then(function (x) {
        ctl.setBusy(false);
        if (x.status === 401) { location.replace(loginUrl()); return; }
        var fp = !x.ok && fieldProblem(x);
        if (fp) { ctl.fieldError(fp.k, fp.msg); return; }
        if (!x.ok) { ctl.setError(errText(x, 'Could not save the public link.')); return; }
        var id = f.id || (x.data && x.data.portalId);
        say('Public link saved.', false);
        state.form = null;
        load(true).then(function () { if (id) openCampaign(id); });
      });
    }
    function renderForm() {
      var f = state.form;
      if (!f) { state.mode = 'list'; renderList(); return; }
      root.appendChild(crumb('\u2039 ' + T.title, f.id ? 'Edit ' + (f.name || f.id) : T.newCampaign, function () { f.ctl.cancel(); }));
      root.appendChild(f.ctl.el);
    }
    // ---------- campaign page ----------
    // Preview buttons and the draft hint (campaign-preview.js). The server decides who may use them.
    function previewControls(p) {
      if (!window.CyndiCampaignPreview) return { buttons: [], hint: null };
      return window.CyndiCampaignPreview.create({
        doc: doc, h: h, kind: 'public', portal: p, memberEmail: (state.data && state.data.memberEmail) || '', post: post, errText: errText, say: say,
        busy: function () { return !!state.busy; }, setBusy: function (k) { state.busy = k; }, render: render,
      });
    }
    function stateButtons(p, pv) {
      var out = [];
      var go = function (label, to, cls) { out.push(btn(label, (cls || 'gray') + ' small', function () { changeStatus(to); }, state.busy ? { disabled: true } : null)); };
      (pv ? pv.buttons : []).forEach(function (b) { out.push(b); });
      if (p.status === 'DRAFT') go('Activate', 'ACTIVE', 'gray pu-activate');
      if (p.status === 'ACTIVE') go('Pause', 'PAUSED', '');
      if (p.status === 'PAUSED') go('Resume', 'ACTIVE', '');
      if (p.status !== 'CLOSED') {
        out.push(btn('Edit', 'gray small pu-edit', function () { startForm(p); }));
        out.push(btn('Update link', 'gray small pu-rotate', rotate, state.busy ? { disabled: true } : null));
        out.push(btn('Close', 'gray small pu-close', function () { state.closing = true; render(); }, { 'aria-label': 'Close this public link' }));
      }
      return out;
    }
    function linkBox(p) {
      if (p.status === 'CLOSED' || !p.openLink) return null;
      var url = location.origin + p.openLink;
      return h('div', { class: 'pu-linkbox' }, [h('code', { class: 'pu-link', text: url }), btn('Copy link', 'line small pu-copy', function () { copyLink(url); })]);
    }
    // ---------- QR code of the link ----------
    // Built in the browser from the exact link shown (vendor/qrcode.js, MIT). The link is never sent to any other service.
    var QR_QUIET = 4;
    // Supplied HRT lettermark, lossless 495 x 180 PNG. No font substitution.
    var HRT_MARK = 'data:image/png;base64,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';
    var showMark = false;
    var brandReady = Promise.resolve(window.CyndiMeRaw).then(function (res) {
      var client = res && res.status === 200 && res.data && res.data.client;
      showMark = !!client && ['HRT', 'CYT'].indexOf(String(client.code).toUpperCase()) !== -1;
    }, function () { showMark = false; });
    function markBounds(m) {
      var center = (m.size + QR_QUIET * 2) / 2;
      var w = m.size * 0.30, h = w * 180 / 495;
      return { x: center - w / 2, y: center - h / 2, width: w, height: h };
    }
    var QR_NOTES = { DRAFT: 'Draft: the link is not live yet', PAUSED: 'Paused: scanning shows a paused page' };
    function qrMatrix(url) {
      var Q = window.qrcode;
      if (typeof Q !== 'function') return null;
      try {
        var q = Q(0, showMark ? 'H' : 'M');
        q.addData(url); q.make();
        var size = q.getModuleCount(), rows = [];
        for (var r = 0; r < size; r++) { var row = []; for (var c = 0; c < size; c++) row.push(!!q.isDark(r, c)); rows.push(row); }
        if (showMark) {
          // Clear whole modules symmetrically around the mark, leaving the outer quiet zone intact.
          var halfW = Math.ceil(size * 0.15 + 0.45), halfH = Math.ceil(size * 0.15 * 180 / 495 + 0.45);
          var mid = (size - 1) / 2;
          for (var y = mid - halfH; y <= mid + halfH; y++)
            for (var x = mid - halfW; x <= mid + halfW; x++) rows[y][x] = false;
        }
        return { size: size, rows: rows, branded: showMark };
      } catch { return null; }
    }
    // One path with a horizontal run per line of dark modules, shifted by the quiet zone.
    function qrPath(m) {
      var d = [];
      for (var r = 0; r < m.size; r++) {
        var c = 0;
        while (c < m.size) {
          if (!m.rows[r][c]) { c++; continue; }
          var s = c;
          while (c < m.size && m.rows[r][c]) c++;
          d.push('M' + (s + QR_QUIET) + ' ' + (r + QR_QUIET) + 'h' + (c - s) + 'v1h-' + (c - s) + 'z');
        }
      }
      return d.join('');
    }
    var SVG_NS = 'http://www.w3.org/2000/svg';
    function svgEl(tag, attrs) {
      var el = doc.createElementNS ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
      Object.keys(attrs).forEach(function (k) { el.setAttribute(k, String(attrs[k])); });
      return el;
    }
    function qrSvgNode(m, px) {
      var t = m.size + 2 * QR_QUIET;
      var svg = svgEl('svg', { xmlns: SVG_NS, viewBox: '0 0 ' + t + ' ' + t, width: px, height: px, role: 'img', 'aria-label': 'QR code of the public link', 'shape-rendering': 'crispEdges', class: 'pu-qr-svg' });
      svg.appendChild(svgEl('rect', { width: t, height: t, fill: '#fff' }));
      svg.appendChild(svgEl('path', { d: qrPath(m), fill: '#000' }));
      if (m.branded) {
        var image = svgEl('image', markBounds(m));
        image.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', HRT_MARK);
        svg.appendChild(image);
      }
      return svg;
    }
    function qrSvgText(m) {
      var t = m.size + 2 * QR_QUIET;
      if (m.branded) {
        var svg = qrSvgNode(m, t * 12);
        svg.removeAttribute('class');
        return new XMLSerializer().serializeToString(svg);
      }
      return '<svg xmlns="' + SVG_NS + '" viewBox="0 0 ' + t + ' ' + t + '" width="' + t * 8 + '" height="' + t * 8 + '" shape-rendering="crispEdges"><rect width="' + t + '" height="' + t + '" fill="#fff"/><path d="' + qrPath(m) + '" fill="#000"/></svg>';
    }
    function qrSlug(name) { return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'campaign'; }
    function saveBlob(blob, name) {
      var U = window.URL;
      if (!blob || !U || typeof U.createObjectURL !== 'function') { say('Download is not available in this browser.', true); render(); return; }
      var href = U.createObjectURL(blob);
      var a = doc.createElement('a');
      a.setAttribute('href', href); a.setAttribute('download', name);
      (doc.body || root).appendChild(a);
      if (typeof a.click === 'function') a.click();
      if (a.parentNode) a.parentNode.removeChild(a);
      setTimeout(function () { if (typeof U.revokeObjectURL === 'function') U.revokeObjectURL(href); }, 1000);
    }
    function qrDownloadSvg(m, name) { saveBlob(new window.Blob([qrSvgText(m)], { type: 'image/svg+xml' }), name + '.svg'); }
    // PNG: the modules are drawn straight on a canvas (about 1024 px), so nothing is loaded from anywhere.
    function qrDownloadPng(m, name) {
      var t = m.size + 2 * QR_QUIET, cell = Math.max(1, Math.floor(1024 / t));
      var cv = doc.createElement('canvas');
      cv.width = cell * t; cv.height = cell * t;
      var g = typeof cv.getContext === 'function' ? cv.getContext('2d') : null;
      if (!g || typeof cv.toBlob !== 'function') { say('PNG download is not available in this browser.', true); render(); return; }
      g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
      g.fillStyle = '#000';
      for (var r = 0; r < m.size; r++) for (var c = 0; c < m.size; c++) if (m.rows[r][c]) g.fillRect((c + QR_QUIET) * cell, (r + QR_QUIET) * cell, cell, cell);
      function savePng() { cv.toBlob(function (blob) { saveBlob(blob, name + '.png'); }, 'image/png'); }
      if (!m.branded) { savePng(); return; }
      var image = new Image(), box = markBounds(m);
      image.onload = function () {
        g.imageSmoothingQuality = 'high';
        g.drawImage(image, box.x * cell, box.y * cell, box.width * cell, box.height * cell);
        savePng();
      };
      image.onerror = function () { say('Could not load the QR logo. Please retry.', true); render(); };
      image.src = HRT_MARK;
    }
    // Shown for a link that exists. Draft and paused links retain a status note; a closed link has no QR code.
    function qrBlock(p) {
      if (p.status === 'CLOSED' || !p.openLink) return null;
      var url = location.origin + p.openLink;
      var m = qrMatrix(url);
      if (!m) return null;
      var name = 'public-link-' + qrSlug(p.name);
      var note = QR_NOTES[p.status];
      return h('div', { class: 'pu-qr' + (m.branded ? ' pu-qr-branded' : '') + (p.status === 'ACTIVE' ? '' : ' pu-qr-off'), 'data-qr': p.status, 'data-qr-link': url }, [
        qrSvgNode(m, 100),
        h('div', { class: 'pu-qr-side' }, [
        h('div', { class: 'pu-sub pu-qr-hint', text: 'Scan to open the request page.' }),
        note ? h('div', { class: 'pu-sub pu-qr-note', 'data-qr-note': '1', text: note }) : null,
        h('div', { class: 'pu-qr-dl' }, [
          btn('Download PNG', 'pu-qr-btn pu-qr-png', function () { qrDownloadPng(m, name); }),
          btn('Download SVG', 'pu-qr-btn pu-qr-svg-dl', function () { qrDownloadSvg(m, name); }),
        ]),
        ]),
      ]);
    }
    function counters(c) {
      if (!c) return null;
      var items = [['Received', fmt(c.received)], ['Action needed', fmt(c.actionNeeded)], ['Pending Cyndi', fmt(c.pendingCyndi)], ['Shipped', fmt(c.shipped)], ['Delivered', fmt(c.delivered)], ['Closed', fmt(c.closed)],
        ['Units used', fmt(c.unitsUsed) + (c.maxTotalUnits ? ' of ' + fmt(c.maxTotalUnits) : '')], ['Orders used', fmt(c.ordersUsed) + (c.maxTotalOrders ? ' of ' + fmt(c.maxTotalOrders) : '')]];
      var split = n(c.closed) ? h('div', { class: 'pu-sub', 'data-closed-split': '1', text: 'Closed: ' + fmt(c.notApproved) + ' not approved, ' + fmt(c.expired) + ' expired, ' + fmt(c.cancelled) + ' cancelled by the requester' }) : null;
      return h('div', null, [h('div', { class: 'pu-counters' }, items.map(function (i) { return h('div', { class: 'pu-counter' + (tile(i[0]) ? ' st-tile ' + tile(i[0]) : ''), 'data-counter': i[0] }, [h('b', { text: i[1] }), h('span', { text: i[0] })]); })), split]);
    }
    function closePanel(p) {
      if (!state.closing) return null;
      return h('div', { class: 'pu-closebox', role: 'group', 'aria-label': 'Close public link' }, [
        h('p', { text: 'New visitors will see that the offer has ended. Requests that are already waiting stay in your list and expire normally. A closed link cannot be reopened.' }),
        h('div', { class: 'footbar' }, [
          btn(state.busy === 'close' ? 'Closing\u2026' : 'Close', 'pu-close-go', function () { closeCampaign(p); }, Object.assign({ 'aria-label': 'Close this public link' }, state.busy ? { disabled: true } : {})),
          btn('Keep it open', 'gray', function () { state.closing = false; render(); }),
        ]),
      ]);
    }
    function trackingLine(r) {
      var label = [r.carrier, r.trackingNo].filter(Boolean).join(' ');
      if (!label) return null;
      return /^https?:\/\//i.test(r.trackingUrl || '') ? h('a', { href: r.trackingUrl, target: '_blank', rel: 'noopener noreferrer', text: label }) : h('span', { text: label });
    }
    function requestRow(r) {
      var sh = r.shipping || {};
      var waiting = r.state === 'awaiting_approval';
      var pick = null;
      if (canApprove() && waiting) {
        pick = h('input', { type: 'checkbox', class: 'pu-tick', 'data-pick': r.orderNo, 'aria-label': 'Select ' + r.orderNo });
        pick.checked = !!state.picked[r.orderNo];
        on(pick, 'change', function () { if (pick.checked) state.picked[r.orderNo] = true; else delete state.picked[r.orderNo]; render(); });
      }
      var items = (r.items || []).map(function (it) { return n(it.qty) + ' \u00d7 ' + (it.name || 'Product') + [it.color, it.size].filter(Boolean).map(function (x, k) { return (k ? ' / ' : ' \u00b7 ') + x; }).join(''); }).join('; ');
      var where = waiting ? [sh.address1, sh.address2, sh.city, sh.state, sh.postalCode, sh.countryCode].filter(Boolean).join(', ') : [sh.city, sh.countryCode].filter(Boolean).join(', ');
      var acts = [];
      if (canApprove() && waiting) {
        var dis = state.busy ? { disabled: true } : null;
        acts.push(btn('Approve', 'small pu-approve', function () { decide([r.orderNo], 'APPROVE'); }, dis));
        acts.push(btn('Reject', 'gray small pu-reject', function () { decide([r.orderNo], 'REJECT'); }, dis));
      }
      return h('tr', { 'data-order': r.orderNo }, [
        h('td', null, pick), h('td', { class: 'pu-req' }, [h('b', { class: 'order-no', text: r.orderNo }), h('div', { class: 'pu-sub' }, [h('span', { class: 'pu-nw', text: ymd(r.created) }), r.expiresAt && waiting ? ' ' : null, r.expiresAt && waiting ? h('span', { class: 'pu-nw', text: 'expires ' + ymd(r.expiresAt) }) : null])]),
        h('td', null, [h('b', { text: r.name || '' }), h('div', { class: 'pu-sub pu-email', title: r.email || '', text: r.email || '' })]),
        h('td', { class: 'pu-status' }, [chip(r.statusWord), h('div', { class: 'pu-sub', text: T.states[r.state] || r.state || '' })]),
        h('td', { class: 'pu-sub', text: items + (n(r.itemCount) ? ' (' + n(r.itemCount) + ' item' + (n(r.itemCount) === 1 ? '' : 's') + ')' : '') }), h('td', { class: 'pu-sub' }, [h('div', { text: where }), trackingLine(r)]), h('td', null, h('div', { class: 'pu-acts' }, acts)),
      ]);
    }
    function requestsBlock(p) {
      if (!canApprove()) return h('div', { class: 'pu-sub', 'data-state': 'no-approve', text: 'Your role can follow the numbers but cannot see or decide requests (it needs the approve right).' });
      var q = state.reqs;
      var statusSel = h('select', { class: 'pu-filter-status', 'aria-label': 'Status' }, [h('option', { value: '', text: 'All statuses' })].concat(T.words.map(function (w) { return h('option', { value: w, text: w }); })));
      statusSel.value = q.status; on(statusSel, 'change', function () { q.status = statusSel.value; q.offset = 0; state.picked = {}; loadRequests(p.id); });
      var olderSel = h('select', { class: 'pu-filter-older', 'aria-label': 'Age' }, [['0', 'Any age'], ['3', 'Waiting 3+ days'], ['7', 'Waiting 7+ days']].map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
      olderSel.value = String(q.older); on(olderSel, 'change', function () { q.older = n(olderSel.value); q.offset = 0; state.picked = {}; loadRequests(p.id); });
      var search = h('input', { type: 'search', class: 'pu-search', placeholder: 'Search name, e-mail or order', 'aria-label': 'Search requests', maxlength: '80', value: q.q });
      var timer = null;
      on(search, 'input', function () { if (timer) clearTimeout(timer); timer = setTimeout(function () { q.q = search.value; q.offset = 0; state.picked = {}; state.focusSearch = true; loadRequests(p.id); }, 300); });
      if (state.focusSearch) { state.focusSearch = false; Promise.resolve().then(function () { if (search.focus) search.focus(); }); }
      var picked = Object.keys(state.picked);
      var reasonSel = h('select', { class: 'pu-reason', 'aria-label': 'Reason for rejecting' }, [h('option', { value: '', text: 'Reason for rejecting\u2026' })].concat(Object.keys(T.reasons).map(function (k) { return h('option', { value: k, text: T.reasons[k] }); })));
      reasonSel.value = state.reason; on(reasonSel, 'change', function () { state.reason = reasonSel.value; });
      var off = state.busy || !picked.length ? { disabled: true } : null;
      var bulk = h('div', { class: 'pu-row pu-bulk' }, [
        h('span', { class: 'pu-sub', 'data-picked': '1', text: picked.length ? picked.length + ' selected' : 'Tick requests to decide several at once' }),
        btn('Approve selected', 'small pu-bulk-approve', function () { decide(picked, 'APPROVE'); }, off),
        btn('Reject selected', 'gray small pu-bulk-reject', function () { decide(picked, 'REJECT'); }, off), reasonSel,
      ]);
      var rows = q.rows.map(requestRow);
      if (!rows.length) rows = [h('tr', null, h('td', { colspan: 7, class: 'pu-empty', text: q.loading ? T.loading : q.error || (q.status || q.q || q.older ? 'No request matches.' : 'No requests yet.') }))];
      var all = h('input', { type: 'checkbox', class: 'pu-tick-all', 'aria-label': 'Select all waiting requests on this page' });
      var waitingRows = q.rows.filter(function (r) { return r.state === 'awaiting_approval'; });
      all.checked = waitingRows.length > 0 && waitingRows.every(function (r) { return state.picked[r.orderNo]; });
      on(all, 'change', function () { waitingRows.forEach(function (r) { if (all.checked) state.picked[r.orderNo] = true; else delete state.picked[r.orderNo]; }); render(); });
      var from = q.total ? q.offset + 1 : 0, to = Math.min(q.total, q.offset + PAGE);
      var pager = h('div', { class: 'pu-pager' }, [
        btn('Previous', 'gray small pu-prev-page', function () { q.offset = Math.max(0, q.offset - PAGE); loadRequests(p.id); }, q.offset === 0 ? { disabled: true } : null),
        h('span', { class: 'pu-sub', text: q.total ? 'Showing ' + fmt(from) + ' to ' + fmt(to) + ' of ' + fmt(q.total) : 'No requests' }),
        btn('Next', 'gray small pu-next-page', function () { q.offset += PAGE; loadRequests(p.id); }, to >= q.total ? { disabled: true } : null),
      ]);
      return h('div', null, [
        h('h3', { text: 'Requests' }),
        h('div', { class: 'pu-row' }, [search, statusSel, olderSel, h('a', { class: 'btn gray small pu-export', href: API + '?portalId=' + encodeURIComponent(p.id) + '&export=csv&kind=requests', download: 'public-link-requests.csv', text: 'Export CSV' })]),
        bulk,
        state.summary ? h('div', { class: state.summaryErr ? 'np-error' : 'info', role: 'status', 'data-state': 'summary', text: state.summary }) : null,
        h('table', { class: 'pu-table pu-requests' }, [h('thead', null, h('tr', null, [h('th', null, all)].concat(['Request', 'Requester', 'Status', 'Items', 'Ship to', ''].map(function (t) { return h('th', { scope: 'col', text: t }); })))), h('tbody', null, rows)]),
        pager,
      ]);
    }
    function renderCampaign() {
      var p = state.detail && state.detail.portal;
      root.appendChild(crumb(T.title, p ? p.name : state.id, toList, { at: state.updatedAt, busy: state.loading, fn: function () { openCampaign(state.id, true); } }));
      if (!p) { root.appendChild(h('div', { class: 'info', 'data-state': 'loading', text: state.error || T.loading })); return; }
      var captchaOff = state.data && state.data.captchaConfigured === false && (p.status === 'DRAFT' || p.status === 'PAUSED');
      var pv = previewControls(p);
      root.appendChild(h('div', { class: 'section' }, [h('h2', null, [p.name, ' ', h('span', { class: 'badge ' + String(p.status).toLowerCase() + ' pill ' + sc(T.status[p.status] || p.status), text: T.status[p.status] || p.status })]), h('div', { class: 'body' }, [
        h('div', { class: 'pu-top' }, [h('div', { class: 'pu-top-main' }, [
          h('div', { class: 'pu-sub pu-limits', text: limitsText(p, state.detail.counters) + (p.notifyOnRequest === false ? '' : ' \u00b7 e-mail on each request') + (p.signoff ? ' \u00b7 e-mail sign-off: ' + p.signoff : '') }),
          linkBox(p),
          captchaOff ? h('div', { class: 'pu-sub', 'data-state': 'captcha', text: 'The bot check (Turnstile) is not set up yet, so this link cannot go live. Ask Cyndi to finish the setup.' }) : null,
          h('div', { class: 'footbar' }, stateButtons(p, pv)),
          pv.hint,
          p.status !== 'CLOSED' && p.openLink ? h('div', { class: 'pu-sub pu-rotate-note', text: 'Old QR codes stop working after Update link.' }) : null,
          state.stateError ? h('div', { class: 'np-error', role: 'alert', text: state.stateError }) : null,
          closePanel(p)]), qrBlock(p)]),
        notice(), counters(state.detail.counters),
      ])]));
      root.appendChild(h('div', { class: 'section' }, h('div', { class: 'body' }, requestsBlock(p))));
      if (state.detail.orderedItems && window.CyndiOrderedItems) root.appendChild(window.CyndiOrderedItems.card(state.detail.orderedItems, API + '?portalId=' + encodeURIComponent(p.id) + '&export=items', { csvHref: API + '?portalId=' + encodeURIComponent(p.id) + '&export=shipped', load: function () { return call('GET', API + '?portalId=' + encodeURIComponent(p.id) + '&shipped=1'); } }));
    }
    // ---------- actions ----------
    function refreshCampaign() { return load(true).then(function () { return openCampaign(state.id, true); }); }
    function changeStatus(to) {
      state.busy = 'status'; state.stateError = ''; render();
      post({ action: 'updatePortal', portalId: state.id, status: to }).then(function (x) {
        state.busy = '';
        if (!x.ok) {
          var det = x.data && x.data.details;
          state.stateError = errText(x, 'Could not change the public link.') + (Array.isArray(det) && det.length ? '\nMissing a stock record: ' + det.map(function (d) { return [d.name, [d.colorName, d.size].filter(Boolean).join(' / ')].filter(Boolean).join(' '); }).join('; ') : '');
          render(); return;
        }
        say('The public link is now ' + String(T.status[to] || to).toLowerCase() + '.', false);
        refreshCampaign();
      });
    }
    function rotate() {
      if (typeof window.confirm === 'function' && !window.confirm('Update the public link? The old link and old QR codes stop working right away. Share the new link again.')) return Promise.resolve();
      state.busy = 'status'; render();
      return post({ action: 'rotateOpenToken', portalId: state.id }).then(function (x) {
        state.busy = ''; say(x.ok ? 'Link updated. The old link and old QR codes no longer work.' : errText(x, 'Could not update the link.'), !x.ok);
        return refreshCampaign();
      });
    }
    function closeCampaign(p) {
      state.busy = 'close'; render();
      post({ action: 'closeCampaign', portalId: p.id, alsoRejectPending: false }).then(function (x) {
        state.busy = ''; state.closing = false;
        say(x.ok ? 'The public link is closed. Requests that were waiting stay in your list.' : errText(x, 'Could not close the public link.'), !x.ok);
        refreshCampaign();
      });
    }
    function copyLink(url) {
      var nav = window.navigator;
      if (nav && nav.clipboard && nav.clipboard.writeText) nav.clipboard.writeText(url).then(function () { say('Link copied.', false); render(); }, function () { say('Copy failed.', true); render(); });
      else { say('Copying is not available in this browser.', true); render(); }
    }
    // Decisions go out in groups of BULK_MAX; every group is guarded row by row on the server, so one failure never undoes the others.
    function decide(orderNos, decision) {
      if (!orderNos.length) return Promise.resolve();
      if (decision === 'REJECT' && !state.reason) { state.summary = 'Choose a reason first. The requester gets it in the e-mail.'; state.summaryErr = true; render(); return Promise.resolve(); }
      if (decision === 'REJECT' && typeof window.confirm === 'function' && !window.confirm('Reject ' + orderNos.length + ' request(s)? The reserved stock is released.')) return Promise.resolve();
      state.busy = 'review'; state.summary = ''; render();
      var done = 0, failed = {}, failCount = 0, groups = [];
      for (var i = 0; i < orderNos.length; i += BULK_MAX) groups.push(orderNos.slice(i, i + BULK_MAX));
      function step(k) {
        if (k >= groups.length) return Promise.resolve();
        return post({ action: 'reviewBulk', orderNos: groups[k], decision: decision, reason: decision === 'REJECT' ? state.reason : undefined }).then(function (x) {
          if (!x.ok) { failCount += groups[k].length; var code = x.status === 403 ? 'FORBIDDEN' : 'ERROR'; failed[code] = (failed[code] || 0) + groups[k].length; return step(k + 1); }
          done += n(x.data.approved) + n(x.data.rejected);
          (x.data.failed || []).forEach(function (f) { failCount += 1; failed[f.code] = (failed[f.code] || 0) + 1; });
          return step(k + 1);
        });
      }
      return step(0).then(function () {
        state.busy = ''; state.picked = {};
        var why = Object.keys(failed).map(function (c) { return failed[c] + ' ' + (T.failures[c] || 'error'); }).join(', ');
        state.summary = done + ' ' + (decision === 'APPROVE' ? 'approved' : 'rejected') + ', ' + failCount + ' failed' + (why ? ' (' + why + ')' : '') + '.';
        state.summaryErr = failCount > 0;
        return refreshCampaign();
      });
    }
    // ---------- load and render ----------
    // Tab header (heading, one-line explanation, "+ New" button) is only for the list view; other views show a breadcrumb instead.
    function setHead(on) { var e = doc.getElementById('puHead'); if (e) e.classList[on ? 'remove' : 'add']('hidden'); }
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
    function toList(fromTab) { state.goTop = fromTab !== true; state.mode = 'list'; state.detail = null; state.closing = false; say('', false); state.summary = ''; render(); }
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
      if (state.error && !state.data) {
        root.appendChild(h('div', { class: 'info', role: 'alert', 'data-state': 'error' }, [state.error + ' ', btn('Try again', 'gray pu-retry', function () { load(true); })]));
        return;
      }
      if (!state.data) { root.appendChild(h('div', { class: 'info', 'data-state': 'loading', text: T.loading })); return; }
      if (state.mode === 'form') renderForm();
      else if (state.mode === 'campaign') renderCampaign();
      else renderList();
    }
    function load(force) {
      if (state.loading || (state.loaded && !force)) return Promise.resolve();
      state.loading = true; state.error = '';
      if (!state.data) render();
      return call('GET', API).then(function (x) {
        state.loading = false;
        if (x.status === 401) { location.replace(loginUrl()); return; }
        if (x.ok && x.data && Array.isArray(x.data.portals)) { state.data = x.data; state.loaded = true; state.error = ''; }
        else state.error = x.status === 403 ? T.noRight : T.loadFail;
        render();
      });
    }
    function loadRequests(id) {
      var q = state.reqs;
      if (!canApprove()) { q.rows = []; q.total = 0; render(); return Promise.resolve(); }
      q.loading = true; q.error = ''; render();
      var body = { action: 'listRequests', portalId: id, offset: q.offset, limit: PAGE };
      if (q.status) body.status = q.status;
      if (q.older) body.olderThanDays = q.older;
      if (q.q) body.q = q.q;
      return post(body).then(function (x) {
        q.loading = false;
        if (x.ok && x.data && Array.isArray(x.data.requests)) { q.rows = x.data.requests; q.total = n(x.data.total); q.error = ''; }
        else { q.rows = []; q.total = 0; q.error = errText(x, 'The requests could not be loaded.'); }
        render();
      });
    }
    function openCampaign(id, keep) {
      if (!keep) state.goTop = true;
      if (!keep) { state.closing = false; state.stateError = ''; state.picked = {}; state.summary = ''; state.reqs = { rows: [], total: 0, offset: 0, status: '', older: 0, q: '', loaded: false, loading: false, error: '' }; }
      if (state.mode === 'list') pushStep();
      state.mode = 'campaign'; state.id = id; if (!keep) state.detail = null; state.loading = true; render();
      return Promise.all([call('GET', API + '?portalId=' + encodeURIComponent(id)), brandReady]).then(function (result) {
        var x = result[0];
        state.loading = false;
        if (x.status === 401) { location.replace(loginUrl()); return; }
        if (x.ok && x.data && x.data.portal) {
          state.detail = { portal: x.data.portal, counters: x.data.counters, orderedItems: x.data.orderedItems };
          state.data = Object.assign({}, state.data, { portals: x.data.portals || state.data.portals, canApprove: x.data.canApprove, captchaConfigured: x.data.captchaConfigured, memberEmail: x.data.memberEmail || (state.data && state.data.memberEmail) || '' });
          state.error = ''; state.updatedAt = Date.now();
          return loadRequests(id);
        }
        state.error = 'This public link could not be loaded.';
        render();
      });
    }
    function active() { return !view || (view.classList && view.classList.contains('active')); }
    if (view && typeof MutationObserver === 'function') new MutationObserver(function () { if (active()) load(false); }).observe(view, { attributes: true, attributeFilter: ['class'] });
    var card = doc.getElementById('puNewBtn');
    if (card) on(card, 'click', function () { var go = function () { startForm(null); }; if (!state.loaded) load(true).then(go); else go(); if (root.scrollIntoView) root.scrollIntoView(); });
    if (active()) load(false);
    else render();
    root.setAttribute('data-ready', '1');
    return { load: load, render: render, state: state, showList: function () { toList(true); }, open: openCampaign };
  }
  var root = document.getElementById('puRoot');
  var view = document.getElementById('view-portals');
  window.CyndiPublicLinkTab = { mount: mount };
  if (root && view) window.CyndiPortalPublicLink = mount(root, view);
})();
