/*
 * Cyndi admin project page: Showcase / Shortlist / Mockups tabs (S3a/S3b front-end shell, 14.3.3).
 * Loaded by /admin/projects.html after the page script. It adds three tabs next to the existing ones by
 * watching #detail (the page rebuilds it on every refresh) and does not touch the page's own functions.
 * Needs /portal/dashboard/tabs-common.js (helpers) and tabs.css.
 *
 * Reads:   GET /api/admin/projects/:no/showcase | /selection
 *          GET /api/admin/shortlists?clientId=   ("All projects of this client")
 * Writes (S3a wiring: the Showcase and Shortlist tabs use the real endpoints; every failure is shown, nothing is faked):
 *   Showcase: ONE list per project, no versions (D26): status draft | published. GET .../showcase -> { showcase:{status,publishedAt}, items:[{sku,name,note}], hasLegacyShortlist? },
 *             PUT .../showcase/items {items:[{sku,note}]} (replace the list), DELETE .../showcase/items/:sku, POST .../showcase/publish,
 *             POST .../showcase/unpublish, POST .../showcase/from-legacy
 *   Mockups : WIRED (phase P3) to the real endpoints: GET /api/admin/mockups?projectNo=, POST /api/admin/mockups/ensure, POST|DELETE /api/admin/mockups/:id/files,
 *             POST /api/admin/mockups/:id/submit, GET /api/admin/mockup-files/:id[?kind=asset], and the to do list GET /api/admin/mockup-todos (card above the project list).
 *             One card per product; no approve, return or reply on the Cyndi side; no e-mail (D31).
 * Product requests ("Ask Cyndi to add to a project" from the client's Catalog): listed at the top of the Showcase tab,
 *             GET /api/admin/projects/:no/product-requests, POST .../product-requests/:id {action:'add'|'dismiss'} ('add' puts the product
 *             on this project's Showcase list). Pending counts (GET /api/admin/product-requests) show as a badge in the project list and on
 *             the Showcase tab. No e-mail (D31).
 * The staff project page (project.html) hosts the Showcase and Shortlist panels through T.adminPanels = { showcase(holder, proj, opts), shortlist(holder, proj, opts), mockups(holder, proj) }
 *   with proj = { no, name, clientId, catalog? } (catalog = the company's products for the picker) and opts = { closed?, focusRequests? }. That page has no #detail, so none of the
 *   old page wiring below runs there.
 * Shortlist is read-only on purpose: Cyndi cannot confirm or edit for the client. Mockups has no approve or return.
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
  var TABS = [['showcase', 'Showcase'], ['shortlist', 'Shortlist'], ['mockups', 'Mockups']];
  var FILE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
  var MAX_FILE = 10 * 1024 * 1024;
  var X = { tab: null, projectNo: '', pending: null, all: { shortlist: false, mockups: false } };

  doc.body.classList.add('tb-admin-page');
  T.setAuthHandler(function () { if (global.AdminAuth && global.AdminAuth.requireLogin) global.AdminAuth.requireLogin(); });

  // The page keeps `state` as a top-level let; read it defensively.
  function pageState() { try { return typeof state !== 'undefined' ? state : null; } catch { return null; } }
  function currentProject() {
    var st = pageState();
    if (!st || !st.current) return null;
    var p = (st.projects || []).filter(function (x) { return x.id === st.current; })[0];
    if (!p) return null;
    // The company of the project's customer (GET /api/admin/projects lists customers with their clientId); needed for "All projects of this client".
    var cust = (st.customers || []).filter(function (c) { return String(c.id) === String(p.customerId); })[0];
    return { no: String(p.id), name: String(p.title || p.id), clientId: cust && cust.clientId != null ? cust.clientId : null, shortlist: p.shortlist };
  }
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

  // ---------- inject the tab buttons and the panel ----------
  var detail = doc.getElementById('detail');
  var queued = false;
  function sync() {
    queued = false;
    var tabs = detail && detail.querySelector('.tabs');
    var body = doc.getElementById('tabBody');
    var proj = currentProject();
    if (!tabs || !body || !proj) return;
    if (X.projectNo !== proj.no) { X.projectNo = proj.no; X.tab = null; if (X.pending && X.pending.no === proj.no) { X.tab = X.pending.tab; X.pending = null; } }
    if (tabs.querySelector('[data-ptab]')) return;
    TABS.forEach(function (t) {
      var b = h('button', { type: 'button', 'data-ptab': t[0], role: 'tab', 'aria-selected': 'false' }, [t[1], h('span', { class: 'tb-newtag', text: 'NEW' })]);
      if (t[0] === 'showcase') { var rb = h('span', { class: 'mk-badge tb-reqbadge', 'data-req-tab': '' }); rb.hidden = true; b.appendChild(rb); }
      b.addEventListener('click', function () { X.tab = t[0]; activate(); });
      tabs.appendChild(b);
    });
    tabs.setAttribute('role', 'tablist');
    // Clicking one of the page's own tabs makes the page rebuild #detail; forget our tab first.
    tabs.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('button') : null;
      if (b && !b.hasAttribute('data-ptab')) X.tab = null;
    }, true);
    if (X.tab) activate();
    paintCounts();
  }
  // ---------- product request counts (badges in the project list and on the Showcase tab) ----------
  var RQ = { counts: {}, seq: 0 };
  function badgeStyle() {
    if (doc.getElementById('mkBadgeStyle')) return;
    var st = doc.createElement('style');
    st.setAttribute('id', 'mkBadgeStyle');
    st.textContent = '.mk-badge{display:inline-block;min-width:18px;margin-left:6px;padding:1px 6px;border-radius:9px;background:#e07a3a;color:#fff;font-size:11px;font-weight:700;line-height:16px;text-align:center}.mk-badge[hidden]{display:none}';
    (doc.head || doc.documentElement).appendChild(st);
  }
  function paintCounts() {
    badgeStyle();
    var items = doc.querySelectorAll('#projList .proj[data-id]');
    for (var i = 0; i < items.length; i++) {
      var n = RQ.counts[items[i].getAttribute('data-id')] || 0;
      var badge = items[i].querySelector('[data-req-count]');
      if (!n) { if (badge) badge.parentNode.removeChild(badge); continue; }
      if (!badge) { badge = h('span', { class: 'mk-badge', 'data-req-count': '' }); var b = items[i].querySelector('b'); (b || items[i]).appendChild(badge); }
      badge.textContent = String(n > 99 ? '99+' : n);
      badge.setAttribute('title', n + (n === 1 ? ' product request' : ' product requests') + ' from the client');
    }
    var proj = currentProject(), tb = detail && detail.querySelector('[data-req-tab]');
    if (tb) { var c = proj ? RQ.counts[proj.no] || 0 : 0; tb.textContent = c ? String(c) : ''; tb.hidden = !c; tb.setAttribute('title', c ? c + ' product request' + (c === 1 ? '' : 's') : ''); }
  }
  function refreshCounts() {
    var my = ++RQ.seq;
    return T.request('GET', '/api/admin/product-requests').then(function (r) {
      if (my !== RQ.seq || r.kind !== 'ok') return;
      var next = {};
      (r.data && Array.isArray(r.data.projects) ? r.data.projects : []).forEach(function (x) { if (x && x.projectNo) next[String(x.projectNo)] = Number(x.count) || 0; });
      RQ.counts = next;
      paintCounts();
      if (global.CyndiRequestBadge && typeof global.CyndiRequestBadge.refresh === 'function') global.CyndiRequestBadge.refresh();
    });
  }
  function schedule() { if (!queued) { queued = true; Promise.resolve().then(sync); } }

  function activate() {
    var tabs = detail.querySelector('.tabs'), body = doc.getElementById('tabBody'), proj = currentProject();
    if (!tabs || !body || !proj) return;
    var all = tabs.querySelectorAll('button');
    for (var i = 0; i < all.length; i++) {
      var mine = all[i].getAttribute('data-ptab');
      if (mine) { all[i].className = mine === X.tab ? 'on' : ''; all[i].setAttribute('aria-selected', mine === X.tab ? 'true' : 'false'); }
      else all[i].className = '';
    }
    var holder = h('div', { class: 'tb-adm', role: 'tabpanel' });
    T.clear(body); body.appendChild(holder);
    var render = { showcase: showcasePanel, shortlist: shortlistPanel, mockups: mockupsPanel }[X.tab];
    if (render) render(holder, proj);
  }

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
    function load() { return fetchInto(f, aurl(proj, '/showcase'), function (d) { render(d); lock(); }, load).then(function () { return loadRequests(); }); }
    // "Ask Cyndi to add to a project" from the client's Catalog: pending requests of this project, oldest first.
    function loadRequests() {
      return T.request('GET', aurl(proj, '/product-requests')).then(function (r) {
        T.clear(reqBox);
        if (r.kind === 'auth') { T.goLogin(); return; }
        if (r.kind !== 'ok') return;
        var list = objs(r.data && r.data.requests);
        refreshCounts();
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
  // Draft item picker. Uses the products the page already loaded for this customer (state.showcase.products).
  function editItems(f, proj, current, reload) {
    var st = pageState();
    var products = proj && Array.isArray(proj.catalog) ? proj.catalog : st && st.showcase && Array.isArray(st.showcase.products) ? st.showcase.products : [];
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

  // ---------- Mockups ----------
  // Real endpoints: GET /api/admin/mockups?projectNo= (one group; every status incl. todo and the files of the round in preparation),
  // POST /api/admin/mockups/ensure {projectNo}, POST|DELETE /api/admin/mockups/:id/files (multipart file,label; a design holds up to 12 images),
  // POST /api/admin/mockups/:id/reorder {fileIds} (the first image is the main one), POST /api/admin/mockups/:id/comments (JSON or multipart with up to 10 images),
  // POST /api/admin/mockups/:id/submit,
  // GET /api/admin/mockup-files/:id[?kind=asset] (images). ONE card per product (D32). There is no approve, return or reply on this side.
  var ADMIN_FILE = '/api/admin/mockup-files/';
  function adminFileUrl(id, kind) { return id == null || id === '' ? '' : ADMIN_FILE + enc(String(id)) + (kind === 'asset' ? '?kind=asset' : kind === 'comment' ? '?kind=comment' : ''); }
  var MAX_IMAGES_PER_DESIGN = 12, MAX_COMMENT_IMAGES = 10, MAX_COMMENT_BYTES = 25 * 1024 * 1024;
  function withImages(fields, files) {
    if (!files.length) return fields;
    var fd = new FormData();
    Object.keys(fields).forEach(function (k) { fd.append(k, String(fields[k])); });
    files.forEach(function (x) { fd.append('images', x); });
    return fd;
  }
  function objs(a) { return (Array.isArray(a) ? a : []).filter(function (x) { return x && typeof x === 'object'; }); }
  function num(n) { n = Number(n); return Number.isFinite(n) ? n : 0; }
  // Shortlist lines are products and notes only (colour, size and quantity are chosen on the purchase order)
  function linesText(lines) {
    return objs(lines).map(function (l) { return l.note ? 'Note: ' + l.note : ''; }).filter(function (t) { return t.trim(); }).join('; ');
  }
  var MAX_OPTION_DESCRIPTION = 300;
  function badgeRefresh() { try { if (global.CyndiMockupBadge && global.CyndiMockupBadge.refresh) global.CyndiMockupBadge.refresh(); } catch { /* the badge is optional */ } }

  function mockupsPanel(holder, proj) {
    var f = frame(holder, 'Mockups', 'One design per product, with one or more options for the client to pick from (each option up to 12 images, the first one is the main image). Upload the images, then submit the round to the client. Submitting again replaces the whole set. Submitted files are locked. Only the client approves or returns a design; Cyndi cannot do that for them.', false, 'mockups', load);
    function load(flash) {
      return fetchInto(f, '/api/admin/mockups?projectNo=' + enc(proj.no), render, function () { load(); }).then(function () { if (typeof flash === 'string' && flash) f.live.say(flash, 'ok'); badgeRefresh(); });
    }
    function render(d) {
      var g = objs(d && d.groups)[0];
      if (!g) { f.content.appendChild(T.emptyBox('No mockups', 'This project has no mockups yet.')); return; }
      var confirmed = g.selectionConfirmed === true;
      var prog = g.progress || {};
      var ensureBtn = btn('Check for new products', 'line sm', function () { act(f, [ensureBtn], function () { return T.request('POST', '/api/admin/mockups/ensure', { projectNo: proj.no }); }, 'To-dos are up to date.', load, 'check the to-dos'); });
      f.content.appendChild(h('div', { class: 'row', style: 'margin:8px 0' }, [
        h('span', { class: 'tb-sub tb-progress', text: num(prog.ready) + ' of ' + num(prog.total) + ' submitted to the client' }), ensureBtn]));
      if (g.selectionOpen) f.content.appendChild(h('div', { class: 'tb-banner tb-banner-wait', text: 'The client reopened the selection. Uploads and submits are paused until it is confirmed again (Gate 1).' }));
      else if (!confirmed) f.content.appendChild(h('div', { class: 'tb-banner tb-banner-wait', text: 'Shortlist is not confirmed yet (Gate 1). The client must confirm it first.' }));
      else if (g.project && g.project.phase === 'MOCKUP_APPROVED') f.content.appendChild(h('div', { class: 'tb-banner tb-banner-confirmed', text: 'Every design is approved by the client (Gate 2).' }));
      var cards = objs(g.mockups).sort(function (a, b) { return num(a.id) - num(b.id); });
      if (!cards.length) f.content.appendChild(h('p', { class: 'hint', text: confirmed ? 'No products yet. Use "Check for new products" if the selection was confirmed before this list existed.' : 'No mockups yet.' }));
      var wrap = h('div', { class: 'tb-vers' });
      cards.forEach(function (m) { wrap.appendChild(productCard(m, confirmed)); });
      if (wrap.firstChild) f.content.appendChild(wrap);
      var removed = objs(g.removed);
      if (removed.length) {
        var det = h('details', { class: 'tb-history' }, h('summary', { text: 'No longer in the selection (' + removed.length + ')' }));
        var rl = h('div', { class: 'tb-vers' });
        removed.forEach(function (m) { rl.appendChild(productCard(m, false)); });
        det.appendChild(rl); f.content.appendChild(det);
      }
      assetsInto(f.content, g.assets);
    }
    function fileRows(list, removable, fail, optionId) {
      return list.map(function (x, i) {
        var tr = I.mockupRow({ label: x.label || 'Design', contentType: x.contentType }, { url: adminFileUrl(x.id), sub: [i === 0 && removable ? 'Main image' : '', [x.uploadedBy ? 'by ' + x.uploadedBy : '', T.when(x.createdAt), T.bytes(x.size)].filter(Boolean).join(' · ')] });
        if (removable) {
          var rm = btn('Remove', 'line sm', function () {
            act(f, [rm], function () { return T.request('DELETE', '/api/admin/mockups/' + enc(removable) + '/files?fileId=' + enc(x.id), undefined); }, 'File removed.', load, 'remove the file', fail);
          });
          rm.setAttribute('aria-label', 'Remove ' + (x.label || 'file'));
          // move up / down: the whole new order goes to the server in one request (the first image is the main image)
          var move = function (d) {
            var ids = list.map(function (y) { return y.id; });
            var j = i + d;
            ids.splice(i, 1); ids.splice(j, 0, x.id);
            act(f, [up, down, rm], function () { return T.request('POST', '/api/admin/mockups/' + enc(removable) + '/reorder', optionId != null ? { fileIds: ids, optionId: optionId } : { fileIds: ids }); }, 'Order saved.', load, 'save the order', fail);
          };
          var up = btn('Up', 'line sm', function () { move(-1); });
          var down = btn('Down', 'line sm', function () { move(1); });
          up.setAttribute('aria-label', 'Move ' + (x.label || 'image') + ' up'); down.setAttribute('aria-label', 'Move ' + (x.label || 'image') + ' down');
          if (i === 0) up.disabled = true;
          if (i === list.length - 1) down.disabled = true;
          tr.appendChild(h('td', { 'data-label': '' }, [up, down, rm]));
        }
        return tr;
      });
    }
    function productCard(m, confirmed) {
      var open = m.status === 'todo' || m.status === 'returned';
      var card = h('div', { class: 'tb-vcard tb-product', 'data-mockup': String(m.id == null ? '' : m.id) });
      card.appendChild(I.cardHead(m, { selection: linesText(m.lines), roundText: open ? 'Next: round ' + (num(m.round) + 1) : 'Round ' + num(m.round), when: m.updatedAt || m.submittedAt }));
      var right = h('div', { class: 'tb-vstack' });
      if (m.linesChanged && (m.status === 'submitted' || m.status === 'approved')) right.appendChild(h('p', { class: 'hint', text: 'The client changed the Shortlist note of this product after this round was submitted.' }));
      // the client's two steps: "picked (not approved)" while the design waits, "approved" once the client admin approved the pick
      if (m.picked) right.appendChild(h('p', { class: 'tb-sub mw-picked-by', text: (m.status === 'approved' ? 'Approved: ' : 'Picked (not approved yet): ') + (m.picked.label ? 'option ' + m.picked.label : 'an option') + (m.picked.by ? ' by ' + m.picked.by : '') + (m.picked.at ? ' on ' + T.when(m.picked.at) : '') }));
      var dec = I.decision(m, { commentUrl: function (id) { return adminFileUrl(id, 'comment'); } });
      if (dec) right.appendChild(dec);
      var err = h('div', { class: 'tb-msg tb-msg-err hidden', role: 'alert' });
      function fail(t) { err.textContent = t; T.show(err, !!t); }
      var files = objs(m.files);
      var prep = files.filter(function (x) { return x.round == null; });
      // the options of the round in preparation; an older server sends only `files` (one option without an id)
      var prepOpts = Array.isArray(m.preparing) ? objs(m.preparing) : (prep.length ? [{ id: null, label: 'A', description: '', files: prep }] : []);
      var tables = h('div');
      if (prepOpts.length) tables.appendChild(prepBlock(m, prepOpts, open && confirmed, fail));
      // the submitted set is shown in the gallery above (preview, thumbnails, viewer); several options and earlier rounds are listed below it
      right.appendChild(err);
      if (open && confirmed) {
        if (!prepOpts.length) right.appendChild(uploadRow(m, null, fail));
        right.appendChild(roundRow(m, prepOpts, fail));
      } else if (open) right.appendChild(h('p', { class: 'hint', text: 'Upload and submit are paused until the client confirms the selection.' }));
      card.appendChild(I.cardBody(I.latestDesign(m, { fileUrl: function (id) { return adminFileUrl(id); } }), right));
      if (tables.firstChild) card.appendChild(tables);
      var sent = objs(m.options);
      if (sent.length > 1) card.appendChild(optionList('Options sent in round ' + num(m.round), sent, m.pickedOptionId, m.status === 'approved'));
      var earlier = objs(m.earlierRounds);
      if (earlier.length) {
        var ed = h('details', { class: 'tb-history mw-earlier' }, h('summary', { text: 'Earlier rounds (' + earlier.length + ')' }));
        earlier.forEach(function (er) { ed.appendChild(optionList('Round ' + num(er.round), objs(er.options), null)); });
        card.appendChild(ed);
      }
      var comments = objs(m.comments);
      var ul = h('ul', { class: 'tb-thread' });
      comments.forEach(function (c) {
        var cy = String(c.side || '').toLowerCase() === 'cyndi';
        ul.appendChild(h('li', null, [h('div', { class: 'tb-who' }, [h('b', { text: c.author || (cy ? 'Cyndi' : 'Client') }), h('span', { class: 'tb-side ' + (cy ? 'tb-side-cyndi' : 'tb-side-client'), text: cy ? 'Cyndi' : 'Client' }), c.kind === 'return' ? h('span', { class: 'tb-side tb-side-return', text: 'Returned' }) : null, c.at ? h('span', { text: T.when(c.at) }) : null]), h('div', { class: 'tb-body', text: c.body || '' }), I.commentImages(c.images, function (id) { return adminFileUrl(id, 'comment'); })]));
      });
      var kids = comments.length ? [ul] : [];
      if (m.status !== 'void' && confirmed) kids.push(commentForm(m));
      if (kids.length) card.appendChild(I.commentsBlock(comments.length, kids));
      return card;
    }
    // Cyndi's own comment: text plus up to 10 images, to the same thread the client sees (the client sees it on a submitted / decided mockup).
    function commentForm(m) {
      var id = 'tbAc' + String(m.id).replace(/[^A-Za-z0-9]/g, '');
      var ta = h('textarea', { id: id, maxlength: 2000, rows: 2 });
      var pick = I.imagePicker({ max: MAX_COMMENT_IMAGES, id: id + 'i', label: 'Attach images to the comment', maxTotal: MAX_COMMENT_BYTES });
      var post = h('button', { type: 'button', class: 'line sm', text: 'Post comment', disabled: true });
      ta.addEventListener('input', function () { post.disabled = !ta.value.trim(); });
      post.addEventListener('click', function () {
        var body = ta.value.trim();
        if (!body) return;
        act(f, [post], function () { return T.request('POST', '/api/admin/mockups/' + enc(m.id) + '/comments', withImages({ body: body }, pick.files())); }, 'Comment posted.', load, 'post the comment');
      });
      return h('div', { class: 'tb-commentbox' }, [T.field(id, 'Add a comment', ta), pick.el, post]);
    }
    // Read-only list of submitted options: label, description, images (links to the admin file route), the client's pick.
    function optionList(title, opts, pickedId, pickedApproved) {
      var box = h('div', { class: 'mw-admin-opts' }, h('h4', { text: title }));
      opts.forEach(function (o) {
        var on = pickedId != null && String(pickedId) === String(o.id);
        box.appendChild(I.table({ title: 'Option ' + o.label + (on ? (pickedApproved ? ' (approved by the client)' : ' (picked by the client, not approved yet)') : '') + (o.description ? ': ' + o.description : ''), head: I.MOCKUP_HEAD, caption: 'Option ' + o.label,
          rows: objs(o.files).map(function (x) { return I.mockupRow({ label: x.label || 'Design', contentType: x.contentType }, { url: adminFileUrl(x.id), sub: [[T.when(x.createdAt), T.bytes(x.size)].filter(Boolean).join(' · ')] }); }) }));
      });
      return box;
    }
    // The round in preparation: one block per option (description, order, delete, its images and its own upload).
    function prepBlock(m, opts, editable, fail) {
      var box = h('div', { class: 'mw-prep' });
      box.appendChild(h('h4', { text: 'Round ' + (num(m.round) + 1) + ' in preparation (the client cannot see these yet)' }));
      var ids = opts.map(function (o) { return o.id; });
      var movable = ids.every(function (x) { return x != null; });
      opts.forEach(function (o, i) {
        var ob = h('div', { class: 'mw-prep-opt', 'data-option': String(o.id == null ? '' : o.id) });
        var head = h('div', { class: 'row' }, [h('b', { text: 'Option ' + o.label }), h('span', { class: 'tb-sub', text: objs(o.files).length + ' / ' + MAX_IMAGES_PER_DESIGN + ' images' })]);
        if (editable && o.id != null) {
          var moveOpt = function (d) {
            var next = ids.slice(); next.splice(i, 1); next.splice(i + d, 0, o.id);
            act(f, [oup, odown, odel], function () { return T.request('POST', '/api/admin/mockups/' + enc(m.id) + '/reorder', { optionIds: next }); }, 'Order of the options saved.', load, 'save the order of the options', fail);
          };
          var oup = btn('Move option up', 'line sm', function () { moveOpt(-1); });
          var odown = btn('Move option down', 'line sm', function () { moveOpt(1); });
          if (!movable || i === 0) oup.disabled = true;
          if (!movable || i === opts.length - 1) odown.disabled = true;
          var odel = btn('Delete option', 'line sm', function () {
            T.openModal({ title: 'Delete option ' + o.label, confirmLabel: 'Delete', body: h('p', { text: 'Delete option ' + o.label + ' and its images? This cannot be undone.' }),
              onConfirm: function () { return T.runAction([oup, odown, odel], function () { return T.request('DELETE', '/api/admin/mockup-options/' + enc(o.id), undefined); }).then(function (r) { if (r.kind === 'ok') { load('Option ' + o.label + ' deleted.'); return { ok: true }; } return { ok: false, message: amsg(r, 'delete the option') }; }); } });
          });
          head.appendChild(h('span', { class: 'row' }, [oup, odown, odel]));
        }
        ob.appendChild(head);
        if (editable && o.id != null) {
          var did = 'tbOd' + String(o.id).replace(/[^A-Za-z0-9]/g, '');
          var ta = h('textarea', { id: did, maxlength: MAX_OPTION_DESCRIPTION, rows: 2 }); ta.value = o.description || '';
          var save = btn('Save description', 'line sm', function () {
            act(f, [save], function () { return T.request('PUT', '/api/admin/mockup-options/' + enc(o.id), { description: ta.value.trim() }); }, 'Description saved.', load, 'save the description', fail);
          });
          ob.appendChild(h('div', { class: 'tb-bar' }, [T.field(did, 'Description for the client (optional, up to ' + MAX_OPTION_DESCRIPTION + ' characters)', ta), save]));
        } else if (o.description) ob.appendChild(h('p', { class: 'hint', text: o.description }));
        var list = objs(o.files);
        if (list.length) ob.appendChild(I.table({ head: I.MOCKUP_HEAD.concat(['']), caption: 'Images of option ' + o.label, rows: fileRows(list, editable ? m.id : null, fail, o.id) }));
        if (editable) ob.appendChild(uploadRow(m, o, fail));
        box.appendChild(ob);
      });
      return box;
    }
    // Add an option and submit the whole round.
    function roundRow(m, opts, fail) {
      var aid = 'tbAo' + String(m.id).replace(/[^A-Za-z0-9]/g, '');
      var desc = h('textarea', { id: aid, maxlength: MAX_OPTION_DESCRIPTION, rows: 1 });
      var add = btn('Add option', 'line sm', function () {
        act(f, [add], function () { return T.request('POST', '/api/admin/mockups/' + enc(m.id) + '/options', { description: desc.value.trim() }); }, 'Option added.', load, 'add the option', fail);
      });
      var submit = h('button', { type: 'button', class: 'primary sm', text: 'Submit round ' + (num(m.round) + 1) + ' to client' });
      var empty = opts.filter(function (o) { return !objs(o.files).length; });
      if (!opts.length) { submit.disabled = true; submit.title = 'Upload at least one file first.'; }
      else if (empty.length) { submit.disabled = true; submit.title = 'Option ' + empty[0].label + ' has no image yet.'; }
      var n = opts.length;
      submit.addEventListener('click', function () {
        T.openModal({ title: 'Submit round ' + (num(m.round) + 1) + ' to the client', confirmLabel: 'Submit', body: h('p', { text: 'Submit ' + (n > 1 ? 'these ' + n + ' options' : 'these images') + ' for ' + (m.productName || 'this product') + '? The client sees them straight away, no e-mail is sent, and the images are locked. They replace the earlier design as a whole set.' + (n > 1 ? ' The client picks one option.' : '') + ' To change them later you need a new round.' }),
          onConfirm: function () { return T.runAction([add, submit], function () { return T.request('POST', '/api/admin/mockups/' + enc(m.id) + '/submit', {}); }).then(function (r) { if (r.kind === 'ok') { load('Submitted to the client.'); return { ok: true }; } return { ok: false, message: amsg(r, 'submit this round') }; }); } });
      });
      return h('div', { class: 'tb-adm-upload' }, [
        h('div', { class: 'tb-bar' }, [T.field(aid, 'New option: description (optional)', desc), add]),
        h('div', { class: 'row' }, [submit])
      ]);
    }
    // Upload images to one option (opt null: the server uses the only option or creates option A).
    function uploadRow(m, opt, fail) {
      var key = String(m.id) + (opt && opt.id != null ? 'o' + opt.id : '');
      var id = 'tbUp' + key.replace(/[^A-Za-z0-9]/g, '');
      var have = opt ? objs(opt.files).length : 0;
      var file = h('input', { type: 'file', id: id, accept: 'image/png,image/jpeg,image/webp', multiple: true });
      var label = h('input', { type: 'text', id: id + 'l', maxlength: 80 });
      var up = h('button', { type: 'button', class: 'line sm', text: 'Upload file', disabled: true });
      var room = MAX_IMAGES_PER_DESIGN - have;
      var picked = function () { return Array.prototype.slice.call(file.files || []); };
      var full = function () { return 'A design holds up to ' + MAX_IMAGES_PER_DESIGN + ' images (' + have + ' already uploaded).'; };
      file.addEventListener('change', function () {
        fail(''); up.disabled = true;
        var list = picked();
        if (!list.length) return;
        for (var i = 0; i < list.length; i++) {
          if (FILE_TYPES.indexOf(list[i].type) < 0) { fail('Only PNG, JPEG or WebP images can be uploaded.'); return; }
          if (list[i].size > MAX_FILE) { fail('This file is larger than 10 MB.'); return; }
        }
        if (list.length > room) { fail(full()); return; }
        up.disabled = false;
      });
      up.addEventListener('click', function () {
        var list = picked();
        if (!list.length) return;
        if (list.length > room) { fail(full()); return; }
        // one request per image, in the order picked (so the order of the set follows the order of selection); stop at the first failure
        var done = 0;
        var next = function () {
          var x = list[done];
          var fd = new FormData(); fd.append('file', x); fd.append('label', list.length === 1 ? label.value.trim() : '');
          if (opt && opt.id != null) fd.append('optionId', String(opt.id));
          return T.request('POST', '/api/admin/mockups/' + enc(m.id) + '/files', fd).then(function (r) {
            if (r.kind === 'ok' && ++done < list.length) return next();
            return r;
          });
        };
        act(f, [up], next, list.length > 1 ? list.length + ' images uploaded.' : 'File uploaded.', load, 'upload the file', fail);
      });
      return h('div', { class: 'tb-adm-upload' }, [
        h('div', { class: 'tb-bar' }, [T.field(id, 'Design images (up to ' + MAX_IMAGES_PER_DESIGN + '; PNG, JPEG or WebP, up to 10 MB each)', file), T.field(id + 'l', 'Label (optional, for a single image)', label)]),
        h('div', { class: 'row' }, [up])
      ]);
    }
    function assetsInto(box, assets) {
      var list = objs(assets);
      var sec = h('div', { class: 'tb-assets' }, h('h4', { text: 'Client brand assets (read-only)' }));
      if (!list.length) sec.appendChild(h('p', { class: 'hint', text: 'The client has not uploaded brand assets yet.' }));
      else sec.appendChild(I.table({ head: I.MOCKUP_HEAD, caption: 'Client brand assets', rows: list.map(function (a) { return I.mockupRow({ label: a.name || 'Asset', contentType: a.contentType }, { url: adminFileUrl(a.id, 'asset'), sub: [[a.by ? 'by ' + a.by : '', T.when(a.at), T.bytes(a.size)].filter(Boolean).join(' · ')] }); }) }));
      box.appendChild(sec);
    }
    load();
  }

  // ---------- Mockup to do list (all projects, all clients) ----------
  // GET /api/admin/mockup-todos: `todo` (new) and `returned` (rework) mockups, oldest first. The nav badge (mockup-badge.js) shows counts.mockups.
  // The card sits above the project list on /admin/projects.html; "Open" selects the project and its Mockups tab.
  var TODO_FILTERS = [['', 'All'], ['todo', 'New'], ['returned', 'Returned']];
  function whenSignedIn(fn) {
    var tries = 0;
    (function poll() {
      var A = global.AdminAuth;
      if (!A || typeof A.user !== 'function' || A.user() || ++tries > 80) { fn(); return; }
      setTimeout(poll, 400);
    })();
  }
  function todoCard(onOpen) {
    var T_ = { items: [], loaded: false, status: '', text: '' };
    var live = T.liveRegion();
    var listBox = h('div', { 'aria-busy': 'false' });
    var title = h('span', { text: 'Mockup to do' });
    var statusSel = T.selectEl('tbTodoStatus', TODO_FILTERS, '', function (v) { T_.status = v; draw(); });
    var search = h('input', { type: 'text', id: 'tbTodoSearch', maxlength: 60, placeholder: 'Client, project or product' });
    search.addEventListener('input', function () { T_.text = search.value.trim().toLowerCase(); draw(); });
    var refresh = btn('Refresh', 'line sm', function () { load(); });
    var bar = h('div', { class: 'tb-bar' }, [T.field('tbTodoStatus', 'Show', statusSel), T.field('tbTodoSearch', 'Search', search), h('div', { class: 'tb-field' }, refresh)]);
    var body = h('div', null, [h('p', { class: 'hint', text: 'Designs waiting for Cyndi: new products after the client confirmed a selection, and designs the client returned. Oldest first.' }), bar, live.el, listBox]);
    var card = h('details', { class: 'card tb-todo', id: 'tbTodo' }, [h('summary', null, h('h2', { style: 'display:inline;margin:0' }, title)), body]);
    function setCount(n) { title.textContent = 'Mockup to do' + (n != null ? ' (' + n + ')' : ''); }
    function draw() {
      T.clear(listBox);
      var rows = T_.items.filter(function (x) {
        if (T_.status && x.status !== T_.status) return false;
        if (!T_.text) return true;
        return [x.clientName, x.projectName, x.projectNo, x.productName, x.sku].join(' ').toLowerCase().indexOf(T_.text) >= 0;
      });
      if (!rows.length) { listBox.appendChild(T.emptyBox(T_.items.length ? 'Nothing matches' : 'Nothing to do', T_.items.length ? 'No item matches this filter.' : 'No design is waiting for Cyndi right now.')); return; }
      var tr = rows.map(function (x) {
        var openBtn = btn('Open', 'line sm', function () { onOpen(x, live); });
        openBtn.setAttribute('aria-label', 'Open ' + (x.projectNo || '') + ' ' + (x.productName || ''));
        return h('tr', { 'data-mockup': String(x.mockupId == null ? '' : x.mockupId) }, [
          h('td', { 'data-label': 'Client' }, x.clientName || ''),
          h('td', { 'data-label': 'Project' }, [h('b', { text: x.projectName || x.projectNo || '' }), h('div', { class: 'hint', text: x.projectNo || '' })]),
          h('td', { 'data-label': 'Product' }, I.productHead(x)),
          h('td', { 'data-label': 'Status' }, [T.chip(x.status), x.selectionOpen ? h('div', { class: 'hint', text: 'Selection reopened' }) : null]),
          h('td', { 'data-label': 'Round' }, 'Next: ' + (num(x.round) + 1)),
          h('td', { 'data-label': 'Waiting since' }, T.when(x.waitingSince)),
          h('td', { 'data-label': 'Client note' }, x.returnReason || ''),
          h('td', { 'data-label': '' }, openBtn)
        ]);
      });
      listBox.appendChild(I.table({ head: ['Client', 'Project', 'Product', 'Status', 'Round', 'Waiting since', 'Client note', ''], caption: 'Mockup to do', rows: tr }));
    }
    function load() {
      var my = T_.seq = (T_.seq || 0) + 1;
      T.clear(listBox); listBox.appendChild(T.skeleton(2)); listBox.setAttribute('aria-busy', 'true'); live.say('');
      return T.request('GET', '/api/admin/mockup-todos').then(function (r) {
        if (my !== T_.seq) return;
        listBox.setAttribute('aria-busy', 'false'); T.clear(listBox);
        if (r.kind === 'auth') { T.goLogin(); listBox.appendChild(T.emptyBox('Sign in to see the list', 'Your admin session ended. Sign in, then press Refresh.')); return; }
        if (r.kind !== 'ok') { listBox.appendChild(T.stateBox(r.kind === 'notfound' ? 'unavailable' : r.kind, { onRetry: load })); live.say(r.kind === 'unavailable' ? 'Not available yet.' : 'Could not load the to do list.', 'err'); return; }
        T_.items = objs(r.data.items); T_.loaded = true;
        setCount(r.data.counts && Number.isFinite(Number(r.data.counts.mockups)) ? Number(r.data.counts.mockups) : T_.items.length);
        draw();
      });
    }
    card.addEventListener('toggle', function () { if (card.open && !T_.loaded) load(); });
    return { el: card, load: load, openAndLoad: function () { card.open = true; card.setAttribute('open', ''); if (!T_.loaded) whenSignedIn(load); }, state: T_ };
  }
  // Jump from a to do row to the project's Mockups tab. The page's own project list decides what exists; nothing is fetched here.
  function openProject(item, live) {
    var no = String(item.projectNo || '');
    if (!/^PRJ-\d{2}-\d{3,}$/.test(no)) return;
    X.pending = { no: no, tab: 'mockups' };
    if (X.projectNo === no && detail && detail.querySelector('.tabs')) { X.tab = 'mockups'; X.pending = null; activate(); return; }
    var row = doc.querySelector('.proj[data-id="' + no + '"]');
    if (!row || typeof row.click !== 'function') { X.pending = null; if (live) live.say('This project is not in the project list on this page.', 'err'); return; }
    row.click();
  }

  // ---------- wire up ----------
  // Preview: a stand-alone card with the three tabs on a sample project, so the screens can be reviewed
  // without an admin session or any project in the database. Nothing here touches the page's own state.
  function previewCard() {
    var main = doc.querySelector('main');
    if (!main) return;
    var proj = { no: 'PRJ-26-002', name: 'Global Sales Summit 2027 (sample)', clientId: 1 };
    var holder = h('div');
    var tabsEl = h('div', { class: 'tabs', role: 'tablist' });
    var renders = { showcase: showcasePanel, shortlist: shortlistPanel, mockups: mockupsPanel };
    function open(name) {
      var bs = tabsEl.querySelectorAll('button');
      for (var i = 0; i < bs.length; i++) { var on = bs[i].getAttribute('data-ptab') === name; bs[i].className = on ? 'on' : ''; bs[i].setAttribute('aria-selected', on ? 'true' : 'false'); }
      T.clear(holder); var box = h('div', { class: 'tb-adm', role: 'tabpanel' }); holder.appendChild(box); renders[name](box, proj);
    }
    TABS.forEach(function (t) { tabsEl.appendChild(h('button', { type: 'button', role: 'tab', 'data-ptab': t[0], 'aria-selected': 'false', onclick: function () { open(t[0]); } }, t[1])); });
    var card = h('div', { class: 'card', id: 'tbPreviewCard' }, [h('h2', { text: 'Sample project: ' + proj.name }), h('p', { class: 'hint', text: proj.no + ' · these are the new tabs as they will appear inside a project.' }), tabsEl, holder]);
    main.insertBefore(card, main.firstChild.nextSibling);
    main.insertBefore(T.previewBanner({ noRoles: true }), main.firstChild);
    // the to do list works in preview too; "Open" only switches tabs because the sample has one project
    var todo = todoCard(function (item, live) {
      if (item.projectNo === proj.no) { open('mockups'); return; }
      if (live) live.say('Preview: this opens project ' + item.projectNo + ' on its Mockups tab.', 'ok');
    });
    main.insertBefore(todo.el, card);
    open('shortlist');
  }
  var legacyPage = !!detail; // only the old workbench has #detail; the staff project page hosts the panels through T.adminPanels
  if (!legacyPage) { /* nothing to wire */ }
  else if (T.preview) previewCard();
  else {
    var mainEl = doc.querySelector('main');
    if (mainEl) {
      var todoReal = todoCard(openProject);
      mainEl.insertBefore(todoReal.el, doc.querySelector('.grid'));
      // the nav badge links to #mockup-todo; open the list for that link and for later hash changes
      var checkHash = function () { if (String((global.location && global.location.hash) || '') === '#mockup-todo') todoReal.openAndLoad(); };
      checkHash();
      if (typeof global.addEventListener === 'function') global.addEventListener('hashchange', checkHash);
      T._adminTodo = todoReal;
    }
  }
  if (detail && typeof global.MutationObserver === 'function') {
    new global.MutationObserver(schedule).observe(detail, { childList: true });
    schedule();
  }
  var listEl = doc.getElementById('projList');
  // #project=PRJ-26-002&tab=showcase (link from the Product requests overview): open that project on the given tab once the list has loaded
  var deepDone = false;
  function openFromHash() {
    if (deepDone || !listEl) return;
    var m = /^#project=(PRJ-\d{2}-\d{3,})(?:&tab=(showcase|shortlist|mockups|orders))?$/.exec(String((global.location && global.location.hash) || ''));
    if (!m) { deepDone = true; return; }
    var row = doc.querySelector('.proj[data-id="' + m[1] + '"]');
    if (!row || typeof row.click !== 'function') return;
    deepDone = true;
    // tab=orders: the "03 Order & Activity" tab belongs to the old page itself; open the project, then click that button once it exists
    if (m[2] === 'orders') X.ordersFor = m[1];
    X.pending = { no: m[1], tab: m[2] === 'orders' ? 'showcase' : (m[2] || 'showcase') };
    row.click();
  }
  function openOrdersTab() {
    if (!X.ordersFor || !detail) return;
    var b = detail.querySelector('.tabs button[data-tab="3"]');
    if (!b || typeof b.click !== 'function') return;
    X.ordersFor = '';
    b.click();
  }
  if (detail && typeof global.MutationObserver === 'function') new global.MutationObserver(openOrdersTab).observe(detail, { childList: true });
  if (listEl && !T.preview) {
    openFromHash();
    if (typeof global.MutationObserver === 'function') new global.MutationObserver(openFromHash).observe(listEl, { childList: true });
    if (typeof global.MutationObserver === 'function') new global.MutationObserver(function () { paintCounts(); }).observe(listEl, { childList: true });
    refreshCounts();
    if (typeof global.setInterval === 'function') global.setInterval(function () { if (!doc.hidden) refreshCounts(); }, 60000);
  }
  T.adminPanels = {
    showcase: function (holder, proj, opts) { showcasePanel(holder, proj, opts); },
    shortlist: function (holder, proj, opts) { shortlistPanel(holder, proj, Object.assign({ single: true }, opts || {})); },
    mockups: function (holder, proj) { mockupsPanel(holder, proj); },
  };
  T._adminTabs = { sync: sync, state: X };
})(typeof window !== 'undefined' ? window : globalThis);
