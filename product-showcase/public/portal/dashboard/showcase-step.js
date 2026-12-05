/*
 * Portal "Showcase" step of a project (phase 2): the products Cyndi published for the project, picked inside the Portal.
 * Plain script, no bundler. Builds on window.CyndiTabs (tabs-common.js). window.CyndiShowcaseStep.mount(box, ctx).
 *
 *   GET /api/client/projects/:no/showcase     { project, showcase, items:[{ productId, sku, name, image, note, colors, sizes, categoryId?, category?, moq?, leadTime?,
 *                                               colorImages?, priceTiers? }], sheet:{ status, revision }|null }
 *   GET /api/client/shortlist?projectNo=      { projects:[{ sheet:{ status, revision, contentHash, lines:[{ lineNo, productId, colorId, size, qty, note }] } }] }
 *   PUT /api/client/projects/:no/selection    { revision?, lines:[ {op:'add'|'update'|'remove', ...} ] }   (selection.edit)
 *
 * Search and category filter run in the page. A product opens a right-side drawer with one quantity per colour and size; "Save to draft"
 * sends the difference as add / update / remove operations. The draft summary shows the products and pieces picked so far and leads to the
 * Shortlist step, where only client_admin submits it to Cyndi. Designers may edit the draft (selection.edit). Every value from the server is
 * written with textContent / createTextNode (via T.h): no innerHTML in this file. No module-level promise is kept.
 *
 * ctx: { projectNo, title, can(cap), goStep(step) }
 */
(function (global) {
  'use strict';
  var T = global.CyndiTabs;
  if (!T) return;
  var h = T.h;
  var doc = global.document;
  var enc = encodeURIComponent;
  var MAX_QTY = 100000, MAX_OPS = 50;
  function num(n) { n = Number(n); return Number.isFinite(n) ? n : 0; }
  function objs(a) { return (Array.isArray(a) ? a : []).filter(function (x) { return x && typeof x === 'object'; }); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function key(colorId, size) { return String(colorId || '') + '\u0001' + String(size || ''); }
  function lowestPrice(tiers) {
    var p = objs(tiers).map(function (t) { return Number(t.price); }).filter(function (n) { return Number.isFinite(n) && n >= 0; });
    return p.length ? Math.min.apply(null, p) : null;
  }

  function mount(box, ctx) {
    var st = { items: [], sheet: null, lines: [], q: '', cat: '', loaded: false, failed: '', drawer: null, seq: 0, msg: null };
    var live = T.liveRegion();
    var root = h('div', { class: 'sc' });
    T.clear(box); box.appendChild(root);
    function can(c) { return ctx.can(c); }
    function editableSheet() { return !st.sheet || st.sheet.status === 'draft'; }
    function canEdit() { return can('selection.edit') && editableSheet(); }
    function url(path) { return '/api/client/projects/' + enc(ctx.projectNo) + path; }
    function linesOf(productId) { return st.lines.filter(function (l) { return String(l.productId) === String(productId); }); }
    function totals() {
      var products = {}, pcs = 0;
      st.lines.forEach(function (l) { products[l.productId] = true; pcs += num(l.qty); });
      return { products: Object.keys(products).length, pcs: pcs };
    }

    // ---------- loading ----------
    function load() {
      var my = ++st.seq;
      return Promise.all([T.request('GET', url('/showcase')), T.request('GET', '/api/client/shortlist?projectNo=' + enc(ctx.projectNo))]).then(function (rs) {
        if (my !== st.seq) return;
        var a = rs[0], b = rs[1];
        if (a.kind === 'auth' || b.kind === 'auth') { T.goLogin(); return; }
        if (a.kind !== 'ok') { st.failed = a.kind === 'notfound' && a.code === 'NO_PUBLISHED_SHOWCASE' ? 'unpublished' : a.kind; draw(); return; }
        st.failed = '';
        st.items = objs(a.data.items);
        var sheet = null;
        if (b.kind === 'ok') {
          var proj = objs(b.data.projects).filter(function (p) { return String(p.projectNo) === ctx.projectNo; })[0];
          sheet = proj && proj.sheet && typeof proj.sheet === 'object' ? proj.sheet : null;
        } else sheet = a.data.sheet || null;
        st.sheet = sheet;
        st.lines = sheet ? objs(sheet.lines) : [];
        st.loaded = true;
        draw();
      });
    }

    // ---------- page ----------
    function categories() {
      var seen = {}, list = [];
      st.items.forEach(function (it) {
        if (!it.categoryId) return;
        if (!seen[it.categoryId]) { seen[it.categoryId] = { id: it.categoryId, name: it.category || it.categoryId, n: 0 }; list.push(seen[it.categoryId]); }
        seen[it.categoryId].n += 1;
      });
      return list;
    }
    function visibleItems() {
      var q = st.q.trim().toLowerCase();
      return st.items.filter(function (it) {
        if (st.cat && it.categoryId !== st.cat) return false;
        return !q || (String(it.name || '') + ' ' + String(it.sku || '') + ' ' + String(it.category || '')).toLowerCase().indexOf(q) >= 0;
      });
    }
    function draw() {
      var focus = doc.activeElement && doc.activeElement.id === 'scSearch';
      T.clear(root);
      if (!st.loaded && !st.failed) { root.appendChild(T.skeleton(3)); return; }
      if (st.failed === 'unpublished') { root.appendChild(T.emptyBox('Cyndi is preparing your showcase', 'You will be able to pick products here as soon as Cyndi publishes the list.')); return; }
      if (st.failed) { root.appendChild(T.stateBox(st.failed, { onRetry: function () { st.failed = ''; load(); } })); return; }
      root.appendChild(live.el);
      var main = h('div', { class: 'sc-main' });
      main.appendChild(toolbar());
      var note = statusNote();
      if (note) main.appendChild(note);
      main.appendChild(grid());
      root.appendChild(h('div', { class: 'sc-layout' }, [main, summary()]));
      if (st.drawer) root.appendChild(drawerEl());
      if (focus) { var s = doc.getElementById('scSearch'); if (s && s.focus) s.focus(); }
    }
    function toolbar() {
      var search = h('input', { type: 'search', id: 'scSearch', class: 'ps-search sc-search', placeholder: 'Search products', 'aria-label': 'Search products', value: st.q });
      search.addEventListener('input', function () { st.q = search.value; redrawGrid(); });
      var cats = categories();
      var pills = [h('button', { type: 'button', class: 'sc-pill' + (st.cat === '' ? ' on' : ''), 'aria-pressed': st.cat === '' ? 'true' : 'false', onclick: function () { st.cat = ''; draw(); } }, ['All ', h('span', { class: 'ps-count', text: String(st.items.length) })])];
      cats.forEach(function (c) {
        pills.push(h('button', { type: 'button', class: 'sc-pill' + (st.cat === c.id ? ' on' : ''), 'aria-pressed': st.cat === c.id ? 'true' : 'false', onclick: function () { st.cat = c.id; draw(); } }, [c.name + ' ', h('span', { class: 'ps-count', text: String(c.n) })]));
      });
      return h('div', { class: 'sc-toolbar' }, [cats.length ? h('div', { class: 'sc-pills', role: 'group', 'aria-label': 'Category' }, pills) : h('span'), search]);
    }
    function statusNote() {
      var sheet = st.sheet;
      if (sheet && sheet.status === 'confirmed') {
        return h('div', { class: 'tb-banner tb-banner-confirmed', role: 'status', text: 'Your Shortlist was submitted to Cyndi. It is read-only here; reopen it in the Shortlist step to pick more products.' });
      }
      if (!can('selection.edit')) return h('div', { class: 'tb-banner tb-banner-muted', role: 'status', text: 'You can browse the Showcase. Picking products needs edit access from your company admin.' });
      if (!st.lines.length) return h('div', { class: 'tb-banner tb-banner-draft', role: 'status', text: 'Choose a product to set colours, sizes and quantities. Your picks are saved as a draft Shortlist.' });
      return null;
    }
    function grid() {
      var wrap = h('div', { class: 'sc-gridwrap', id: 'scGrid' });
      fillGrid(wrap);
      return wrap;
    }
    function fillGrid(wrap) {
      T.clear(wrap);
      var list = visibleItems();
      if (!list.length) {
        wrap.appendChild(h('p', { class: 'hint ps-empty ps-nomatch' }, [st.items.length ? 'No products match your search. ' : 'The list is empty. ', st.q || st.cat ? h('a', { href: '#', class: 'ps-clear', text: 'Clear filters', onclick: function (e) { e.preventDefault(); st.q = ''; st.cat = ''; draw(); } }) : null]));
        return;
      }
      wrap.appendChild(h('div', { class: 'sc-grid' }, list.map(card)));
    }
    function redrawGrid() { var w = doc.getElementById('scGrid'); if (w) fillGrid(w); }
    // A product image that cannot be loaded falls back to the initials of the product.
    function thumb(it) {
      var fallback = function () { return h('span', { class: 'sc-noimg', text: T.initials(it.name) }); };
      if (!it.image) return fallback();
      var wrap = h('span', { class: 'sc-imgwrap' });
      var img = h('img', { src: it.image, alt: '', loading: 'lazy' });
      img.addEventListener('error', function () { if (img.parentNode) img.parentNode.replaceChild(fallback(), img); });
      wrap.appendChild(img);
      return wrap;
    }
    function card(it) {
      var mine = linesOf(it.productId);
      var pcs = mine.reduce(function (a, l) { return a + num(l.qty); }, 0);
      var price = can('price.view') ? lowestPrice(it.priceTiers) : null;
      var meta = [it.category, it.moq ? 'MOQ ' + it.moq : '', it.leadTime ? it.leadTime + ' days' : ''].filter(Boolean).join(' · ');
      var dots = objs(it.colors).slice(0, 6).map(function (c) { return h('i', { class: 'sc-dot', title: String(c.name || ''), style: /^#[0-9A-Fa-f]{3,8}$/.test(String(c.hex || '')) ? 'background:' + c.hex : null }); });
      var label = canEdit() ? (mine.length ? 'Edit quantities' : 'Select') : 'View';
      var btn = h('button', { type: 'button', class: 'btn small' + (mine.length || !canEdit() ? ' line' : ''), text: label, 'data-pid': String(it.productId), 'aria-label': label + ': ' + String(it.name || it.productId), onclick: function () { openDrawer(it); } });
      return h('article', { class: 'sc-card' + (mine.length ? ' picked' : '') }, [
        h('div', { class: 'sc-img' }, thumb(it)),
        h('div', { class: 'sc-body' }, [
          h('h3', { class: 'sc-name', text: String(it.name || it.productId) }),
          h('div', { class: 'sc-sub', text: [it.sku, meta].filter(Boolean).join(' · ') }),
          dots.length ? h('div', { class: 'sc-dots', 'aria-hidden': 'true' }, dots) : null,
          price !== null ? h('div', { class: 'sc-price', text: 'From ' + T.money(price) }) : null,
          it.note ? h('div', { class: 'sc-note', text: String(it.note) }) : null
        ]),
        h('div', { class: 'sc-foot' }, [mine.length ? h('span', { class: 'ps-st pill green sc-in', text: 'In draft · ' + plural(pcs, 'pc', 'pcs') }) : h('span'), btn])
      ]);
    }

    // ---------- draft summary ----------
    function summary() {
      var t = totals();
      var rows = [];
      var byProduct = {};
      st.lines.forEach(function (l) { (byProduct[l.productId] = byProduct[l.productId] || []).push(l); });
      st.items.forEach(function (it) {
        var ls = byProduct[it.productId];
        if (!ls) return;
        var pcs = ls.reduce(function (a, l) { return a + num(l.qty); }, 0);
        rows.push(h('li', null, [h('span', { class: 'sc-sum-name', text: String(it.name || it.productId) }), h('b', { text: String(pcs) })]));
        delete byProduct[it.productId];
      });
      Object.keys(byProduct).forEach(function (id) { // lines of products that left the Showcase
        var pcs = byProduct[id].reduce(function (a, l) { return a + num(l.qty); }, 0);
        rows.push(h('li', { class: 'sc-gone' }, [h('span', { class: 'sc-sum-name', text: String(byProduct[id][0].name || id) + ' (no longer offered)' }), h('b', { text: String(pcs) })]));
      });
      var go = h('button', { type: 'button', class: 'btn', text: st.sheet && st.sheet.status === 'confirmed' ? 'View Shortlist' : 'Review Shortlist', disabled: !st.lines.length, onclick: function () { ctx.goStep('shortlist'); } });
      return h('aside', { class: 'sc-summary', 'aria-label': 'Draft summary' }, [
        h('h2', { text: 'Your draft' }),
        h('div', { class: 'sc-sum-totals' }, [h('b', { text: plural(t.products, 'product', 'products') }), h('span', { text: plural(t.pcs, 'piece', 'pieces') })]),
        rows.length ? h('ul', { class: 'sc-sum-list' }, rows) : h('p', { class: 'hint', text: 'Nothing picked yet.' }),
        go,
        h('p', { class: 'hint', text: can('selection.confirm') ? 'Review the quantities, then submit the Shortlist to Cyndi.' : 'Your company admin submits the Shortlist to Cyndi.' })
      ]);
    }

    // ---------- drawer ----------
    function openDrawer(it) {
      var colors = objs(it.colors), sizes = (Array.isArray(it.sizes) ? it.sizes : []).filter(function (s) { return typeof s === 'string'; });
      var cells = {};
      linesOf(it.productId).forEach(function (l) { cells[key(l.colorId, l.size)] = { lineNo: l.lineNo, qty: num(l.qty) }; });
      st.drawer = { item: it, colors: colors, sizes: sizes, cells: cells, values: {}, opener: doc.activeElement, error: '', busy: false };
      Object.keys(cells).forEach(function (k) { st.drawer.values[k] = cells[k].qty; });
      draw();
      var panel = doc.getElementById('scDrawerPanel');
      if (panel && panel.focus) panel.focus();
    }
    function focusCard(productId) {
      var btns = root.querySelectorAll('button[data-pid]');
      for (var i = 0; i < btns.length; i++) if (btns[i].getAttribute('data-pid') === String(productId)) { btns[i].focus(); return; }
    }
    function closeDrawer() {
      var d = st.drawer;
      if (!d || d.busy) return;
      st.drawer = null;
      doc.removeEventListener('keydown', onKey, true);
      draw();
      focusCard(d.item.productId);
    }
    function onKey(e) {
      if (!st.drawer) return;
      if (e.key === 'Escape') { e.preventDefault(); closeDrawer(); return; }
      if (e.key !== 'Tab') return;
      var panel = doc.getElementById('scDrawerPanel');
      if (!panel) return;
      var els = panel.querySelectorAll('button,input,a[href]');
      var list = [];
      for (var i = 0; i < els.length; i++) if (!els[i].disabled) list.push(els[i]);
      if (!list.length) return;
      var first = list[0], last = list[list.length - 1];
      if (e.shiftKey && (doc.activeElement === first || doc.activeElement === panel)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    function variants(d) {
      var cs = d.colors.length ? d.colors.map(function (c) { return { id: String(c.id), name: String(c.name || c.id), hex: c.hex }; }) : [{ id: '', name: 'Standard', hex: '' }];
      var ss = d.sizes.length ? d.sizes : [''];
      return { rows: cs, cols: ss };
    }
    function drawerTotal(d) {
      var v = variants(d), total = 0;
      v.rows.forEach(function (r) { v.cols.forEach(function (s) { total += num(d.values[key(r.id, s)]); }); });
      return total;
    }
    function drawerEl() {
      var d = st.drawer, it = d.item, v = variants(d), editable = canEdit();
      var totalEl = h('b', { class: 'sc-dr-total', text: String(drawerTotal(d)) });
      var errEl = h('div', { class: 'tb-msg tb-msg-err' + (d.error ? '' : ' hidden'), role: 'alert', text: d.error || '' });
      var saveBtn = h('button', { type: 'button', class: 'btn', text: 'Save to draft', disabled: !editable, onclick: function () { save(saveBtn, errEl); } });
      var head = [h('th', { scope: 'col', text: v.rows.length === 1 && !d.colors.length ? '' : 'Colour' })].concat(v.cols.map(function (s) { return h('th', { scope: 'col', text: s || 'Qty' }); }));
      var body = v.rows.map(function (r) {
        var rowHead = h('th', { scope: 'row', class: 'sc-rowhead' }, [
          r.hex && /^#[0-9A-Fa-f]{3,8}$/.test(String(r.hex)) ? h('i', { class: 'sc-dot', style: 'background:' + r.hex }) : null, h('span', { text: r.name })]);
        var tds = v.cols.map(function (s) {
          var k = key(r.id, s);
          var input = h('input', { type: 'number', min: '0', max: String(MAX_QTY), step: '1', inputmode: 'numeric', class: 'sc-qty', value: d.values[k] ? String(d.values[k]) : '', placeholder: '0',
            'aria-label': (r.name || 'Quantity') + (s ? ', size ' + s : ''), disabled: !editable });
          input.addEventListener('input', function () { d.values[k] = input.value === '' ? 0 : Number(input.value); totalEl.textContent = String(drawerTotal(d)); });
          return h('td', null, input);
        });
        return h('tr', null, [rowHead].concat(tds));
      });
      var panel = h('div', { class: 'sc-drawer', id: 'scDrawerPanel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'scDrawerTitle', tabindex: '-1' }, [
        h('header', { class: 'sc-dr-head' }, [
          h('div', { class: 'sc-dr-img' }, thumb(it)),
          h('div', { class: 'sc-dr-title' }, [h('h2', { id: 'scDrawerTitle', text: String(it.name || it.productId) }), h('div', { class: 'sc-sub', text: [it.sku, it.category, it.moq ? 'MOQ ' + it.moq : ''].filter(Boolean).join(' · ') })]),
          h('button', { type: 'button', class: 'sc-close', 'aria-label': 'Close', text: '\u00d7', onclick: closeDrawer })
        ]),
        h('div', { class: 'sc-dr-body' }, [
          editable ? h('p', { class: 'hint', text: 'Enter a quantity for each colour and size you want. Leave blank or 0 to skip.' }) : h('p', { class: 'hint', text: st.sheet && st.sheet.status === 'confirmed' ? 'Submitted to Cyndi. Reopen the Shortlist to change quantities.' : 'You can view the options. Picking needs edit access.' }),
          h('div', { class: 'sc-tablewrap' }, h('table', { class: 'sc-matrix' }, [h('thead', null, h('tr', null, head)), h('tbody', null, body)])),
          it.note ? h('p', { class: 'sc-note', text: String(it.note) }) : null,
          it.moq ? h('p', { class: 'hint', text: 'Minimum order for this product: ' + it.moq + ' pieces.' }) : null
        ]),
        h('footer', { class: 'sc-dr-foot' }, [errEl, h('div', { class: 'sc-dr-actions' }, [h('span', { class: 'sc-dr-sum' }, ['Total ', totalEl, ' pcs']), h('button', { type: 'button', class: 'btn line', text: 'Cancel', onclick: closeDrawer }), saveBtn])])
      ]);
      doc.addEventListener('keydown', onKey, true);
      return h('div', { class: 'sc-overlay' }, [h('div', { class: 'sc-backdrop', onclick: closeDrawer }), panel]);
    }
    function save(btn, errEl) {
      var d = st.drawer;
      if (!d || d.busy) return;
      var v = variants(d), updates = [], removes = [], adds = [], bad = '';
      v.rows.forEach(function (r) {
        v.cols.forEach(function (s) {
          var k = key(r.id, s), q = num(d.values[k]), old = d.cells[k];
          if (!Number.isInteger(q) || q < 0 || q > MAX_QTY) { bad = 'Quantities must be whole numbers from 0 to ' + MAX_QTY + '.'; return; }
          if (old && q === 0) removes.push({ op: 'remove', lineNo: old.lineNo });
          else if (old && q !== old.qty) updates.push({ op: 'update', lineNo: old.lineNo, qty: q });
          else if (!old && q > 0) {
            var add = { op: 'add', productId: d.item.productId, qty: q };
            if (d.colors.length) add.colorId = r.id;
            if (d.sizes.length) add.size = s;
            adds.push(add);
          }
        });
      });
      function fail(msg) { d.error = msg; errEl.textContent = msg; T.show(errEl, !!msg); }
      if (bad) { fail(bad); return; }
      var ops = updates.concat(removes, adds);
      if (!ops.length) { fail(''); closeDrawer(); return; }
      if (ops.length > MAX_OPS) { fail('Too many changes at once. Save the quantities in smaller steps.'); return; }
      var payload = { lines: ops };
      if (st.sheet && st.sheet.revision != null) payload.revision = st.sheet.revision;
      d.busy = true;
      fail('');
      T.runAction([btn], function () { return T.request('PUT', url('/selection'), payload); }).then(function (r) {
        d.busy = false;
        if (r.kind === 'ok') {
          st.drawer = null; doc.removeEventListener('keydown', onKey, true);
          live.say('Saved to your draft.', 'ok');
          return load().then(function () { focusCard(d.item.productId); });
        }
        var code = r.code;
        var text = r.status === 429 ? (r.message || 'Too many changes in a short time. Wait a moment and try again.')
          : code === 'STALE_VERSION' ? 'Your draft changed in the meantime. It was reloaded; check the quantities and save again.'
            : code === 'NOT_DRAFT' || code === 'ALREADY_CONFIRMED' ? 'The Shortlist was already submitted. Reopen it in the Shortlist step to change it.'
              : code === 'NOT_IN_SHOWCASE' || code === 'NO_PUBLISHED_SHOWCASE' ? 'This product is no longer in the Showcase. The list was reloaded.'
                : code === 'DUPLICATE_LINE' ? 'That colour and size is already in your draft. The list was reloaded.'
                  : T.actionMessage(r, 'save your picks');
        fail(text);
        if (code === 'STALE_VERSION' || code === 'NOT_DRAFT' || code === 'ALREADY_CONFIRMED' || code === 'NOT_IN_SHOWCASE' || code === 'NO_PUBLISHED_SHOWCASE' || code === 'DUPLICATE_LINE') {
          load().then(function () {
            if (st.drawer !== d) return;
            d.cells = {};
            linesOf(d.item.productId).forEach(function (l) { d.cells[key(l.colorId, l.size)] = { lineNo: l.lineNo, qty: num(l.qty) }; });
            d.error = text; draw();
          });
        }
      });
    }

    load();
    return { reload: load, state: st };
  }
  global.CyndiShowcaseStep = { mount: mount };
})(typeof window !== 'undefined' ? window : globalThis);
