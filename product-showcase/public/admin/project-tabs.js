/*
 * Cyndi admin project page: the Showcase and Shortlist panels (S3a/S3b front-end shell, 14.3.3).
 * Loaded by /admin/project.html, which mounts the panels through T.adminPanels (below).
 * Needs /portal/dashboard/tabs-common.js (helpers) and tabs.css.
 *
 * Reads:   GET /api/admin/projects/:no/showcase | /selection
 * Writes (S3a wiring: the Showcase and Shortlist tabs use the real endpoints; every failure is shown, nothing is faked):
 *   Showcase: ONE list per project, no versions (D26): status draft | published. GET .../showcase -> { showcase:{status,publishedAt}, items:[{sku,name,note}], hasLegacyShortlist? },
 *             PUT .../showcase/items {items:[{sku,note}]} (replace the list), DELETE .../showcase/items/:sku, POST .../showcase/publish,
 *             POST .../showcase/unpublish, POST .../showcase/from-legacy
 * (The staff Mockups workspace is admin-mockups.js; it does not use this file.)
 * Product requests ("Ask Cyndi to add to a project" from the client's Catalog): listed at the top of the Showcase tab,
 *             GET /api/admin/projects/:no/product-requests, POST .../product-requests/:id {action:'add'|'dismiss'} ('add' puts the product
 *             on this project's Showcase list). The nav badge counts come from the shell. No e-mail (D31).
 * The staff project page (project.html) hosts the Showcase and Shortlist panels through T.adminPanels = { showcase(holder, proj, opts), shortlist(holder, proj, opts) }
 *   with proj = { no, name, clientId, catalog? } (catalog = the company's products for the picker) and opts = { closed?, focusRequests? }.
 * Shortlist is read-only on purpose: Cyndi cannot confirm or edit for the client.
 * Shortlist: ONE selection sheet per project, no version history (D27): GET .../selection -> { sheet:{revision,status,contentHash,confirmedAt,confirmedBy,lines}|null },
 *             GET /api/admin/shortlists -> { projects:[{projectNo,name,sheet|null}] }.
 */
(function (global) {
  'use strict';
  var T = global.CyndiTabs;
  if (!T || !T.items) return;
  var doc = global.document;
  var h = T.h;
  var I = T.items; // item views shared with the pages' existing rows (portal/dashboard/item-views.js)
  var X = { all: { shortlist: false, mockups: false } };

  doc.body.classList.add('tb-admin-page');
  T.setAuthHandler(function () { if (global.AdminAuth && global.AdminAuth.requireLogin) global.AdminAuth.requireLogin(); });

  var enc = encodeURIComponent;
  function aurl(proj, tail) { return '/api/admin/projects/' + enc(proj.no) + tail; }
  function amsg(r, what) {
    if (r.code === 'GATE1_NOT_CONFIRMED') return 'Shortlist is not confirmed yet (Gate 1). The client must confirm it first.';
    if (r.code === 'LOCKED' || r.code === 'ALREADY_SUBMITTED') return r.message || 'This version is already submitted and locked.';
    if (r.code === 'NO_FILES') return 'Upload at least one file first.';
    if (r.code === 'MOCKUP_VOID') return 'This product is no longer in the selection.';
    if (r.code === 'STALE_VERSION') return 'Content changed, refresh.';
    if (r.code === 'EMPTY_SHOWCASE') return 'Add at least one product before publishing.';
    if (r.code === 'UNKNOWN_PRODUCT') return 'One of the products is not in this company\'s catalogue.';
    if (r.code === 'PROJECT_CLOSED') return 'This project is closed, so its Showcase cannot change.';
    if (r.code === 'REQUEST_NOT_PENDING') return 'This request was already handled. The list was refreshed.';
    if (r.code === 'PROJECT_NO_CLIENT') return 'This project has no client yet. Assign a client first.';
    // upload problems (type, size, storage, rate limit) already carry a plain sentence from the server
    if (r.message && (r.status === 413 || r.status === 415 || r.status === 429 || r.status === 503 || r.code === 'UNSUPPORTED_FILE_TYPE' || r.code === 'FILE_LIMIT' || r.code === 'WRONG_STATUS')) return r.message;
    return T.actionMessage(r, what);
  }
  var btn = function (label, cls, fn) { return h('button', { type: 'button', class: cls || 'line sm', text: label, onclick: fn }); };

  function refreshBadges() { try { if (global.CyndiAdminShell && global.CyndiAdminShell.refreshBadges) global.CyndiAdminShell.refreshBadges(); } catch { /* the badges are optional */ } }
  // ---------- shared panel scaffolding ----------
  function frame(holder, title, intro, withAll, key, reload) {
    var live = T.liveRegion();
    var content = h('div', { 'aria-busy': 'false' });
    var kids = [h('h3', { text: title }), h('p', { class: 'hint', text: intro })];
    if (withAll) {
      var cb = h('input', { type: 'checkbox', id: 'tbAll' + key, checked: X.all[key] });
      cb.addEventListener('change', function () { X.all[key] = cb.checked; reload(); });
      kids.push(h('div', { class: 'row' }, [cb, h('label', { for: 'tbAll' + key, style: 'margin:0', text: 'All projects of this client' })]));
    }
    T.add(holder, [kids, live.el, content]);
    return { live: live, content: content };
  }
  function fetchInto(f, url, onOk, retry) {
    var my = f.seq = (f.seq || 0) + 1;
    T.clear(f.content); f.content.appendChild(T.skeleton(2)); f.content.setAttribute('aria-busy', 'true'); f.live.say('');
    return T.request('GET', url).then(function (r) {
      if (my !== f.seq) return;
      f.content.setAttribute('aria-busy', 'false'); T.clear(f.content);
      if (r.kind === 'auth') { T.goLogin(); return; }
      if (r.kind === 'ok') { onOk(r.data); return; }
      f.content.appendChild(T.stateBox(r.kind === 'notfound' ? 'unavailable' : r.kind, { onRetry: retry }));
      f.live.say(r.kind === 'unavailable' ? 'Not available yet.' : 'Could not load this tab.', 'err');
    });
  }
  function act(f, buttons, call, okText, reload, what, onFail) {
    return T.runAction(buttons, call).then(function (r) {
      if (r.kind === 'ok') {
        f.live.say(okText, 'ok');
        var again = reload ? reload() : null;
        // the reload clears the status line; say the result again once the list is back
        if (again && typeof again.then === 'function') again.then(function () { f.live.say(okText, 'ok'); });
        return r;
      }
      var m = amsg(r, what);
      f.live.say(m, 'err');
      if (onFail) onFail(m, r);
      return r;
    });
  }
  // ---------- Showcase ----------
  // One list per project (D26): Draft = hidden from the client, Published = visible. Edits are live at once, also while published.
  function showcasePanel(holder, proj, opts) {
    opts = opts || {};
    var f = frame(holder, 'Showcase', 'Your recommended list for this project. Draft: the client cannot see it. Published: the client can pick from it. Changes to a published list are live at once.', false, 'showcase', load);
    var reqBox = h('div', { class: 'tb-requests' });
    holder.insertBefore(reqBox, holder.children[2] || null);
    // a closed project (purchase order placed, completed or cancelled): every control is greyed, the server refuses with PROJECT_CLOSED anyway
    function lock() {
      if (!opts.closed) return;
      var all = holder.querySelectorAll('button');
      for (var i = 0; i < all.length; i++) { all[i].disabled = true; all[i].setAttribute('title', 'This project is closed, so its Showcase cannot change.'); }
    }
    // the showcase and the pending requests are independent reads: asked together, not one after the other
    function load() { return Promise.all([fetchInto(f, aurl(proj, '/showcase'), function (d) { render(d); lock(); }, load), loadRequests()]); }
    // "Ask Cyndi to add to a project" from the client's Catalog: pending requests of this project, oldest first.
    function loadRequests() {
      return T.request('GET', aurl(proj, '/product-requests')).then(function (r) {
        T.clear(reqBox);
        if (r.kind === 'auth') { T.goLogin(); return; }
        if (r.kind !== 'ok') return;
        var list = objs(r.data && r.data.requests);
        refreshBadges();
        if (!list.length) return;
        var tbody = h('tbody');
        list.forEach(function (q) {
          var addB = btn('Add to project Showcase', 'primary sm', function () {
            act(f, [addB, disB], function () { return T.request('POST', aurl(proj, '/product-requests/' + enc(String(q.id))), { action: 'add' }); }, (q.productName || q.productId) + ' added to the Showcase.', load, 'add the product', function () { loadRequests(); });
          });
          var disB = btn('Dismiss', 'line sm', function () {
            act(f, [addB, disB], function () { return T.request('POST', aurl(proj, '/product-requests/' + enc(String(q.id))), { action: 'dismiss' }); }, 'Request dismissed.', loadRequests, 'dismiss the request', function () { loadRequests(); });
          });
          addB.setAttribute('aria-label', 'Add ' + (q.productName || q.productId) + ' to the project Showcase');
          disB.setAttribute('aria-label', 'Dismiss the request for ' + (q.productName || q.productId));
          tbody.appendChild(h('tr', null, [
            h('td', { 'data-label': 'Product' }, h('b', { text: q.productName || q.productId })),
            h('td', { 'data-label': 'Requested by' }, q.requester || ''),
            h('td', { 'data-label': 'Note' }, q.note || ''),
            h('td', { 'data-label': 'Date' }, T.when(q.createdAt)),
            h('td', { 'data-label': '' }, h('div', { class: 'row' }, [addB, disB]))
          ]));
        });
        T.add(reqBox, [h('h3', { text: 'Product requests (' + list.length + ')' }), h('p', { class: 'hint', text: 'The client asked for these Catalog products for this project. "Add to project Showcase" puts the product on the list below; no e-mail is sent.' }),
          h('div', { class: 'tb-tablewrap' }, h('table', { class: 'tb-table' }, [h('thead', null, h('tr', null, ['Product', 'Requested by', 'Note', 'Date', ''].map(function (t) { return h('th', { scope: 'col', text: t }); }))), tbody]))]);
        lock();
        if (opts.focusRequests && reqBox.scrollIntoView) { opts.focusRequests = false; reqBox.scrollIntoView({ block: 'start' }); }
      });
    }
    function render(d) {
      var sc = d && d.showcase && typeof d.showcase === 'object' ? d.showcase : { status: 'draft' };
      var published = sc.status === 'published';
      var items = Array.isArray(d && d.items) ? d.items.filter(function (x) { return x && typeof x === 'object'; }) : [];
      var edit = btn(items.length ? 'Add or change products' : 'Add products', 'line sm', function () { editItems(f, proj, items, load); });
      var legacyBtn = btn('Generate list from the old shortlist', 'line sm', function () { act(f, [edit, legacyBtn, toggle], function () { return T.request('POST', aurl(proj, '/showcase/from-legacy'), {}); }, 'List created from the old shortlist.', load, 'create the list'); });
      var toggle = published
        ? btn('Unpublish', 'line sm', function () {
          T.openModal({ title: 'Unpublish the Showcase', confirmLabel: 'Unpublish', body: h('p', { text: 'The client will no longer see this list and cannot add new products to a selection sheet. Selection sheets the client already started are not changed.' }),
            onConfirm: function () { return T.runAction([toggle, edit], function () { return T.request('POST', aurl(proj, '/showcase/unpublish'), {}); }).then(function (r) { if (r.kind === 'ok') { f.live.say('Unpublished.', 'ok'); load(); return { ok: true }; } return { ok: false, message: amsg(r, 'unpublish') }; }); } });
        })
        : btn('Publish', 'primary sm', function () {
          T.openModal({ title: 'Publish the Showcase', confirmLabel: 'Publish', body: h('p', { text: 'The client can pick products from this list straight away (no e-mail is sent). You can still add or remove products afterwards; changes are live at once.' }),
            onConfirm: function () { return T.runAction([toggle, edit], function () { return T.request('POST', aurl(proj, '/showcase/publish'), {}); }).then(function (r) { if (r.kind === 'ok') { f.live.say('Published.', 'ok'); load(); return { ok: true }; } return { ok: false, message: amsg(r, 'publish') }; }); } });
        });
      if (!published && !items.length) { toggle.disabled = true; toggle.title = 'Add at least one product first.'; }
      if (d && d.hasLegacyShortlist === false) legacyBtn.disabled = true;
      var head = [T.chip(sc.status), published && sc.publishedAt ? h('span', { class: 'tb-sub', text: 'Published ' + T.when(sc.publishedAt) }) : null,
        h('span', { class: 'tb-sub', text: items.length + (items.length === 1 ? ' product' : ' products') })];
      f.content.appendChild(h('div', { class: 'row', style: 'margin:8px 0' }, head.concat([edit, toggle, legacyBtn])));
      if (published) f.content.appendChild(h('p', { class: 'hint', text: 'Removing a product here does not delete it from a draft selection sheet the client has started. The client sees it marked "No longer offered" and must remove it before confirming.' }));
      if (!items.length) { f.content.appendChild(T.emptyBox('No products yet', 'Add products from this client\'s catalogue, then publish the list so the client can build a selection sheet.')); return; }
      var tbody = h('tbody');
      items.forEach(function (it) {
        var rm = btn('Remove', 'line sm', function () {
          act(f, [rm, edit, toggle], function () { return T.request('DELETE', aurl(proj, '/showcase/items/' + enc(it.sku || it.productId)), undefined); }, 'Product removed.', load, 'remove the product');
        });
        rm.setAttribute('aria-label', 'Remove ' + (it.name || it.sku));
        tbody.appendChild(h('tr', null, [
          h('td', { 'data-label': 'Product' }, h('b', { text: it.name || it.sku })),
          h('td', { 'data-label': 'SKU' }, h('span', { class: 'hint', text: it.sku || '' })),
          h('td', { 'data-label': 'Note' }, it.note || ''),
          h('td', { 'data-label': '' }, rm)
        ]));
      });
      f.content.appendChild(h('div', { class: 'tb-tablewrap' }, h('table', { class: 'tb-table' }, [h('thead', null, h('tr', null, ['Product', 'SKU', 'Note', ''].map(function (t) { return h('th', { scope: 'col', text: t }); }))), tbody])));
    }
    if (opts.closed) holder.insertBefore(h('div', { class: 'tb-banner tb-banner-wait', text: 'This project is closed, so its Showcase cannot change.' }), holder.children[2] || null);
    load();
  }
  // Draft item picker. Uses the company's products passed in proj.catalog.
  function editItems(f, proj, current, reload) {
    var products = proj && Array.isArray(proj.catalog) ? proj.catalog : [];
    var chosen = {}; current.forEach(function (it) { chosen[String(it.sku || it.productId)] = it.note || ''; });
    var rows = h('div', { class: 'tb-picker' });
    var boxes = [];
    products.forEach(function (p, i) {
      var cb = h('input', { type: 'checkbox', id: 'tbShow' + i, checked: Object.prototype.hasOwnProperty.call(chosen, String(p.sku)) });
      var note = h('input', { type: 'text', maxlength: 200, placeholder: 'Note (optional)', 'aria-label': 'Note for ' + (p.name || p.sku), value: chosen[String(p.sku)] || '' });
      boxes.push([cb, note, p]);
      rows.appendChild(h('div', null, [h('label', { for: 'tbShow' + i }, [cb, h('span', null, [h('b', { text: p.name || p.sku }), h('br'), h('span', { class: 'hint', text: p.sku })])]), note]));
    });
    var save = btn('Save products', 'primary sm', function () {
      var items = boxes.filter(function (b) { return b[0].checked; }).map(function (b) { return { sku: b[2].sku, note: b[1].value.trim() }; });
      act(f, [save], function () { return T.request('PUT', aurl(proj, '/showcase/items'), { items: items }); }, 'Products saved.', reload, 'save the products');
    });
    var host = h('div', { class: 'tb-sheet' }, [h('h3', { text: 'Products in the Showcase' }), products.length ? rows : T.emptyBox('No catalogue products loaded', 'The page has no catalogue products for this customer\'s company yet. Add them in Showcase (catalogue) first.'), products.length ? h('div', { class: 'row', style: 'margin-top:8px' }, save) : null]);
    f.content.appendChild(host);
    if (host.scrollIntoView) host.scrollIntoView({ block: 'nearest' });
  }

  // ---------- Shortlist (read-only) ----------
  function sheetBlock(sheet, titleSuffix) {
    var box = h('div', { class: 'tb-sheet' });
    var lines = Array.isArray(sheet.lines) ? sheet.lines : [];
    box.appendChild(h('div', { class: 'tb-sheet-head' }, [
      h('b', { class: 'tb-ver', title: sheet.contentHash ? 'Fingerprint ' + String(sheet.contentHash).slice(0, 8) : null, text: 'revision ' + sheet.revision }), T.chip(sheet.status),
      h('span', { class: 'tb-sub', text: lines.length + (lines.length === 1 ? ' product' : ' products') }), titleSuffix || null
    ]));
    if (sheet.status === 'draft') box.appendChild(h('div', { class: 'tb-banner tb-banner-wait', text: 'Waiting for client to confirm.' }));
    if (sheet.status === 'draft' && Number(sheet.notOfferedCount) > 0) box.appendChild(h('div', { class: 'tb-banner tb-banner-muted', text: sheet.notOfferedCount + (Number(sheet.notOfferedCount) === 1 ? ' product is' : ' products are') + ' no longer in the Showcase. The client has to remove ' + (Number(sheet.notOfferedCount) === 1 ? 'it' : 'them') + ' before confirming.' }));
    if (sheet.status === 'confirmed') {
      box.appendChild(h('div', { class: 'tb-banner tb-banner-confirmed', text: 'Confirmed (revision ' + sheet.revision + '). Mockups can start.' + (sheet.confirmedByName ? ' Confirmed by ' + sheet.confirmedByName : '') + (sheet.confirmedAt ? ' on ' + T.when(sheet.confirmedAt) : '') + (sheet.contentHash ? '. Fingerprint ' + String(sheet.contentHash).slice(0, 8) : '') + '.' }));
    }
    if (!lines.length) { box.appendChild(h('p', { class: 'hint', text: 'No lines on this sheet.' })); return box; }
    // One product = the admin page's existing shortlist row (thumb | name | sku | note), read-only here. Products only: colours, sizes
    // and quantities are chosen in the purchase order.
    var rows = lines.map(function (l) {
      var tr = I.shortlistRow(l, {});
      if (l.notOffered === true && tr.children[1]) { tr.setAttribute('data-not-offered', 'true'); tr.children[1].appendChild(h('div', { class: 'hint tb-notoffered', text: 'No longer in the Showcase' })); }
      return tr;
    });
    box.appendChild(I.table({ head: I.shortlistHead(false), rows: rows, caption: 'Selection sheet, revision ' + sheet.revision }));
    // A Shortlist made before the product-level Shortlist (migration 0025): its variant rows are kept read only, collapsed.
    var earlier = Array.isArray(sheet.earlierQuantities) ? sheet.earlierQuantities : [];
    if (earlier.length) {
      box.appendChild(h('details', { class: 'tb-earlier' }, [h('summary', { text: 'Earlier quantities (' + earlier.length + ' lines, read only)' }),
        h('ul', { class: 'hint' }, earlier.map(function (e) {
          var name = (lines.filter(function (l) { return l.productId === e.productId; })[0] || {}).name || e.productId;
          return h('li', { text: [name, e.colorId, e.size].filter(Boolean).join(' \u00b7 ') + ' \u00d7 ' + e.qty + (e.note ? ' \u2014 ' + e.note : '') });
        }))]));
    }
    return box;
  }
  function shortlistPanel(holder, proj, opts) {
    opts = opts || {};
    var f = frame(holder, 'Shortlist (read-only)', 'The client edits and confirms their selection sheet in the portal. Cyndi cannot confirm, edit or reopen it.', !opts.single, 'shortlist', load);
    function load() {
      var url = X.all.shortlist && !opts.single ? '/api/admin/shortlists?' + (proj.clientId == null ? 'projectNo=' + enc(proj.no) : 'clientId=' + enc(proj.clientId)) : aurl(proj, '/selection');
      fetchInto(f, url, X.all.shortlist && !opts.single ? renderAll : renderOne, load);
    }
    function renderOne(d) {
      var sheet = d.sheet && typeof d.sheet === 'object' ? d.sheet : null; // ONE sheet per project, no version history (D27)
      if (!sheet) { f.content.appendChild(T.emptyBox('No selection sheet yet', 'No selection sheet yet. Publish a Showcase for this project first; the client then builds the sheet.')); return; }
      f.content.appendChild(sheetBlock(sheet));
    }
    function renderAll(d) {
      var projects = Array.isArray(d.projects) ? d.projects : [];
      if (!projects.length) { f.content.appendChild(T.emptyBox('No selection sheets', 'This client has no selection sheets yet.')); return; }
      projects.forEach(function (p) {
        var sheet = p.sheet && typeof p.sheet === 'object' ? p.sheet : null;
        var g = h('details', { class: 'tb-group', open: true }, [h('summary', null, [h('h3', { text: p.title || p.name || p.projectNo }), h('span', { class: 'tb-sub', text: p.projectNo || '' })]), h('div', { class: 'tb-group-body' })]);
        if (sheet) g.lastChild.appendChild(sheetBlock(sheet)); else g.lastChild.appendChild(h('p', { class: 'hint', text: 'No selection sheet yet.' }));
        f.content.appendChild(g);
      });
    }
    load();
  }

  function objs(a) { return (Array.isArray(a) ? a : []).filter(function (x) { return x && typeof x === 'object'; }); }
  T.adminPanels = {
    showcase: function (holder, proj, opts) { showcasePanel(holder, proj, opts); },
    shortlist: function (holder, proj, opts) { shortlistPanel(holder, proj, Object.assign({ single: true }, opts || {})); },
  };
})(typeof window !== 'undefined' ? window : globalThis);
