/*
 * Portal "Shortlist" tab (S3a, workflow-redesign.md 14.3.1). Wired to the real endpoints:
 *   GET  /api/client/shortlist?projectNo=&status=       { projects:[{projectNo,title,phase,createdBy,showcase:{status}|null,sheet|null,legacyShortlist?}] }
 *        sheet = { revision, status draft|confirmed, contentHash, confirmedAt, confirmedByName, lineCount, unitCount, notOfferedCount (draft),
 *                  priceSubtotal (price.view), lines:[{lineNo,productId,sku,name,image,colorId,colorName,size,qty,note,notOffered (draft),unitPrice,lineTotal}] }
 *   GET  /api/client/projects/:no/showcase               colour and size options of the project's Showcase (for the colour / size selects)
 *   PUT  /api/client/projects/:no/selection              { revision, lines:[{op:'update',lineNo,qty?,note?,colorId?,size?} | {op:'remove',lineNo}] }  (selection.edit)
 *   POST /api/client/projects/:no/selection/confirm      { revision, contentHash }   (selection.confirm, Gate 1)
 *   POST /api/client/projects/:no/selection/reopen       { revision }                (selection.edit)
 * ONE selection sheet per project, no history of earlier versions (D27). Reopen turns the same sheet back into a draft; `revision` goes up on
 * every confirm and reopen. Confirm answers 409 LINE_NOT_OFFERED (+ lineNos) while a line's product left the Showcase.
 * Adding products happens only on the Showcase page (D41): "Pick products in Showcase" / "Pick more products" opens /showcase/?project=<no>&return=shortlist
 * (T.showcaseUrl / T.SHOWCASE_LINK in tabs-common.js). This tab only edits what is already on the sheet: colour, size,
 * quantity and note, remove a line, save, confirm, reopen. There is no product picker here.
 * No comments here (D22); each row has a note that only client_admin can edit.
 * Price shows only when the capability price.view is present AND the row carries a price. Stock never shows.
 */
(function (global) {
  'use strict';
  var T = global.CyndiTabs;
  if (!T || !T.items) return;
  var h = T.h;
  var I = T.items; // item views shared with the Portal's existing Shortlist rows (item-views.js)
  var PROJECT_NO = /^PRJ-\d{2}-\d{3,}$/;
  var STATUSES = [['', 'All'], ['draft', 'Draft'], ['confirmed', 'Confirmed']];
  var MAX_QTY = 100000, MAX_NOTE = 300, MAX_OPS = 50;
  var enc = encodeURIComponent;

  var S = { ctx: null, caps: null, ui: null, loaded: false, lastLoad: 0, seq: 0, project: '', status: '', known: {}, edits: {}, options: {} };

  function can(c) { return S.caps.has(c); }
  function phaseLabel(p) { var s = String(p || '').replace(/_/g, ' ').toLowerCase(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; }
  function lineQty(sheet) { return (sheet.lines || []).reduce(function (a, l) { return a + (Number.isFinite(Number(l.qty)) ? Number(l.qty) : 0); }, 0); }
  function validateLine(l) {
    var q = Number(l.qty);
    if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) return 'Quantity must be a whole number from 1 to ' + MAX_QTY + '.';
    if (String(l.note == null ? '' : l.note).length > MAX_NOTE) return 'Note can be at most ' + MAX_NOTE + ' characters.';
    return '';
  }
  function showcasePublished(p) { return !!(p.showcase && typeof p.showcase === 'object' && p.showcase.status === 'published'); }
  function objs(a) { return (Array.isArray(a) ? a : []).filter(function (x) { return x && typeof x === 'object'; }); }

  // One line of the server sheet as the shared item row reads it: `color` is the colour name, the options come from the project's Showcase.
  function normLine(l, opts) {
    var o = opts && opts[l.productId];
    var c = Object.assign({}, l, { color: l.colorName == null ? '' : String(l.colorName), size: l.size == null ? '' : String(l.size) });
    if (o) { c.colorOptions = o.colors; c.sizeOptions = o.sizes; }
    c._orig = { qty: Number(l.qty), note: String(l.note == null ? '' : l.note), color: c.color, size: c.size };
    return c;
  }
  function colorIdOf(l) {
    var list = Array.isArray(l.colorOptions) ? l.colorOptions : [];
    for (var i = 0; i < list.length; i++) if (list[i] && typeof list[i] === 'object' && String(list[i].name) === l.color && list[i].id) return String(list[i].id);
    return '';
  }
  // The operations that turn the server's lines into the edited copy: updates for changed fields, then removes. Untouched lines send nothing.
  function buildOps(wc, sheet) {
    var ops = [], kept = {};
    wc.lines.forEach(function (l) {
      kept[l.lineNo] = true;
      var o = l._orig, u = { op: 'update', lineNo: l.lineNo };
      if (Number(l.qty) !== o.qty) u.qty = Number(l.qty);
      if (String(l.note == null ? '' : l.note) !== o.note) u.note = String(l.note == null ? '' : l.note);
      if (l.color !== o.color) { var id = colorIdOf(l); if (id) u.colorId = id; }
      if (String(l.size || '') !== o.size && l.size) u.size = String(l.size);
      if (Object.keys(u).length > 2) ops.push(u);
    });
    objs(sheet.lines).forEach(function (o) { if (!kept[o.lineNo]) ops.push({ op: 'remove', lineNo: o.lineNo }); });
    return ops;
  }

  // ---------- skeleton of the tab ----------
  function init(ctx) {
    S.ctx = ctx; S.caps = ctx.caps;
    var live = T.liveRegion();
    var projectSel = T.selectEl('tbSlProject', [['', 'All projects']], '', function (v) { S.project = v; load(); });
    var statusSel = T.selectEl('tbSlStatus', STATUSES, '', function (v) { S.status = v; load(); });
    var refresh = h('button', { type: 'button', class: 'btn gray small', text: 'Refresh', onclick: function () { S.edits = {}; load(); } });
    var bar = h('div', { class: 'tb-bar' }, [T.field('tbSlProject', 'Project', projectSel), T.field('tbSlStatus', 'Status', statusSel), h('div', { class: 'tb-field' }, refresh)]);
    var content = h('div', { class: 'tb-content', 'aria-busy': 'false' });
    var intro = h('div', { class: 'meta', id: 'tbSlIntro' });
    T.add(ctx.section, [
      h('div', { class: 'band' }, [h('h1', { text: 'Shortlist' }), intro]),
      live.el, bar, content
    ]);
    S.ui = { live: live, bar: bar, content: content, projectSel: projectSel, statusSel: statusSel, intro: intro };
    setIntro();
  }
  function setIntro() {
    var t = 'Your selection sheet for each project. Quantities here are what Cyndi will quote. Confirming a sheet lets Cyndi start the mockups.';
    if (S.caps.known && !can('selection.edit')) t += ' You can view the sheets; your company admin edits and confirms them.';
    S.ui.intro.textContent = t;
  }

  function show() { if (!S.ui) return; if (!S.loaded || Date.now() - S.lastLoad > 30000) load(); }
  function select(projectNo) {
    if (!PROJECT_NO.test(String(projectNo || ''))) return;
    if (S.project !== projectNo) S.status = ''; // a filter set on another project must not hide this project's data
    S.project = projectNo; S.loaded = false;
    if (!S.known[projectNo]) S.known[projectNo] = projectNo;
    syncProjectOptions();
  }
  function syncProjectOptions() {
    var sel = S.ui.projectSel;
    T.clear(sel);
    sel.appendChild(h('option', { value: '', text: 'All projects' }));
    Object.keys(S.known).sort().forEach(function (no) { sel.appendChild(h('option', { value: no, text: S.known[no] === no ? no : S.known[no] + ' (' + no + ')' })); });
    sel.value = S.project;
    S.ui.statusSel.value = S.status;
  }

  function query() {
    var p = [];
    if (S.project && PROJECT_NO.test(S.project)) p.push('projectNo=' + enc(S.project));
    if (S.status) p.push('status=' + enc(S.status));
    return p.length ? '?' + p.join('&') : '';
  }

  // ---------- loading ----------
  function load() {
    var my = ++S.seq;
    S.loaded = true; S.lastLoad = Date.now(); S.options = {};
    var c = S.ui.content;
    c.setAttribute('aria-busy', 'true');
    T.clear(c); c.appendChild(T.skeleton(3));
    S.ui.live.say('');
    T.show(S.ui.bar, true);
    return T.request('GET', '/api/client/shortlist' + query()).then(function (r) {
      if (my !== S.seq) return;
      c.setAttribute('aria-busy', 'false');
      T.clear(c);
      if (r.kind === 'auth') { T.goLogin(); return; }
      if (r.kind === 'ok') { renderList(r.data); return; }
      if (r.kind === 'notfound' && S.project) { c.appendChild(T.emptyBox('No matching sheets', 'No selection sheets match these filters.')); return; }
      if (r.kind === 'forbidden') T.show(S.ui.bar, false);
      c.appendChild(T.stateBox(r.kind, { onRetry: load, message: r.kind === 'invalid' ? (r.message || undefined) : undefined }));
      S.ui.live.say(r.kind === 'forbidden' ? 'You do not have access to this section.' : r.kind === 'unavailable' ? 'Not available yet.' : 'Could not load the shortlist.', 'err');
    });
  }

  // Colour and size choices of one project: the products of its Showcase. null when they cannot be read (the row then shows the text only).
  function loadOptions(p) {
    var no = String(p.projectNo);
    if (S.options[no] !== undefined) return Promise.resolve(S.options[no]);
    return T.request('GET', '/api/client/projects/' + enc(no) + '/showcase').then(function (r) {
      var out = null;
      if (r.kind === 'ok' && Array.isArray(r.data.items)) {
        out = {};
        r.data.items.forEach(function (it) {
          if (!it || typeof it !== 'object' || !it.productId) return;
          out[String(it.productId)] = { colors: objs(it.colors), sizes: (Array.isArray(it.sizes) ? it.sizes : []).filter(function (x) { return typeof x === 'string'; }) };
        });
      } else if (r.kind === 'auth') T.goLogin();
      S.options[no] = out;
      return out;
    });
  }

  function renderList(data) {
    var c = S.ui.content;
    var projects = objs(data.projects);
    projects.forEach(function (p) { if (p.projectNo) S.known[String(p.projectNo)] = String(p.title || p.projectNo); });
    syncProjectOptions();
    // Projects with a draft first, otherwise keep the server order (most recently updated first).
    var hasDraft = function (p) { return p.sheet && p.sheet.status === 'draft' ? 0 : 1; };
    projects = projects.map(function (p, i) { return [p, i]; }).sort(function (a, b) { return hasDraft(a[0]) - hasDraft(b[0]) || a[1] - b[1]; }).map(function (x) { return x[0]; });
    if (!projects.length) {
      if (S.project || S.status) { c.appendChild(T.emptyBox('No matching sheets', 'No selection sheets match these filters.')); return; }
      var extra = null;
      if (can('project.create') && typeof global.toggleNewProject === 'function') {
        extra = h('button', { type: 'button', class: 'btn line small', text: 'Start a new project', onclick: function () { if (typeof global.setView === 'function') global.setView('projects'); global.toggleNewProject(true); } });
      }
      c.appendChild(T.emptyBox('No projects yet', 'Create a project and Cyndi will prepare a Showcase for it. You then pick products from that Showcase.', extra));
      return;
    }
    projects.forEach(function (p) { c.appendChild(renderProject(p)); });
  }

  function renderProject(p) {
    var latest = p.sheet && typeof p.sheet === 'object' ? p.sheet : null; // ONE sheet per project, no version history (D27)
    var legacy = objs(p.legacyShortlist);
    var summary = h('summary', null, [
      h('h3', { text: p.title || p.projectNo || 'Project' }),
      h('span', { class: 'tb-sub', text: p.projectNo || '' }),
      p.phase ? h('span', { class: 'tb-chip tb-chip-muted', text: phaseLabel(p.phase) }) : null,
      p.createdBy ? h('span', { class: 'tb-sub', text: 'Created by ' + p.createdBy }) : null
    ]);
    if (!latest && !legacy.length && T.awaitingShowcase(p)) {
      // greyed, no actions: Cyndi has not published the project Showcase list yet
      return h('details', { class: 'tb-group ' + T.WAITING_CLASS, open: true }, [summary, h('div', { class: 'tb-group-body' }, h('p', { class: 'tb-waiting-label', role: 'status', text: T.SHOWCASE_WAIT_TEXT }))]);
    }
    var body = h('div', { class: 'tb-group-body' });
    if (latest) {
      var needOptions = latest.status === 'draft' && can('selection.edit') && objs(latest.lines).length > 0;
      if (needOptions) {
        var holder = h('div', null, T.skeleton(2));
        body.appendChild(holder);
        var my = S.seq;
        loadOptions(p).then(function (opts) { if (my !== S.seq) return; T.clear(holder); holder.appendChild(renderSheet(p, latest, opts)); });
      } else body.appendChild(renderSheet(p, latest, null));
    } else if (legacy.length) body.appendChild(renderLegacy(legacy));
    else body.appendChild(renderNoSheet(p));
    if (latest && legacy.length) body.appendChild(renderLegacy(legacy));
    return h('details', { class: 'tb-group', open: true }, [summary, body]);
  }

  // A project with no sheet yet: the client starts it on the Showcase page once Cyndi has published the list.
  function renderNoSheet(p) {
    if (showcasePublished(p)) {
      var btn = can('selection.edit') ? addProductsButton(p, null, null, true) : null;
      return T.emptyBox('No products yet', can('selection.edit') ? 'The Showcase is ready. Pick the products you want in the Showcase.' : 'The Showcase is ready. Your company admin picks the products.', btn);
    }
    return T.emptyBox('No selection sheet yet', 'No selection sheet yet. Cyndi will publish a Showcase for your project first. You will see it here when it is published.');
  }

  // Old shortlist: the same row as index.html openShortlist (thumb | name | sku), read-only.
  function renderLegacy(items) {
    var rows = items.map(function (it) { return I.shortlistRow(it || {}, { compact: true }); });
    return h('div', { class: 'tb-sheet' }, [
      h('div', { class: 'tb-banner tb-banner-muted', text: 'Legacy shortlist (read-only). Choose your products again here once Cyndi publishes a Showcase.' }),
      items.length ? I.table({ title: 'Selected products', head: ['', 'Product', 'SKU'], rows: rows, caption: 'Legacy shortlist' }) : h('p', { class: 'tb-hint', text: 'The old shortlist is empty.' })
    ]);
  }

  // ---------- one selection sheet ----------
  function workingCopy(p, sheet, opts) {
    var e = S.edits[p.projectNo];
    if (!e || e.baseHash !== sheet.contentHash || e.baseRevision !== sheet.revision) {
      e = S.edits[p.projectNo] = { baseHash: sheet.contentHash, baseRevision: sheet.revision, dirty: false, lines: objs(sheet.lines).map(function (l) { return normLine(l, opts); }) };
    }
    return e;
  }

  function renderSheet(p, sheet, opts) {
    var box = h('div', { class: 'tb-sheet', 'data-sheet': String(p.projectNo == null ? '' : p.projectNo) });
    var status = String(sheet.status || '');
    var editable = status === 'draft' && can('selection.edit');
    var wc = editable ? workingCopy(p, sheet, opts) : null;
    var lines = wc ? wc.lines : objs(sheet.lines).map(function (l) { return normLine(l, null); });
    var fp = sheet.contentHash ? 'Fingerprint ' + String(sheet.contentHash).slice(0, 8) : null;
    var count = lines.length;
    box.appendChild(h('div', { class: 'tb-sheet-head' }, [
      h('span', { title: fp || '' }, T.chip(status)),
      h('span', { class: 'tb-sub', text: count + (count === 1 ? ' line · ' : ' lines · ') + lineQty({ lines: lines }) + ' pcs' }),
      sheet.confirmedAt ? h('span', { class: 'tb-sub', text: 'Confirmed ' + T.when(sheet.confirmedAt) + (sheet.confirmedByName ? ' by ' + sheet.confirmedByName : '') }) : null
    ]));
    var distinct = {}; lines.forEach(function (l) { distinct[l.productId] = true; });
    var tiles = [['Products', String(Object.keys(distinct).length)], ['Pieces', String(lineQty({ lines: lines }))], ['Variants', String(count)]];
    var tileTotal = can('price.view') ? (T.money(sheet.priceSubtotal) !== null ? sheet.priceSubtotal : sheet.total) : null;
    if (can('price.view') && T.money(tileTotal) !== null) tiles.push(['Indicative total', T.money(tileTotal)]);
    box.appendChild(h('div', { class: 'ps-kvs sc-stats' }, tiles.map(function (t) { return h('div', { class: 'ps-kv' }, [h('span', { class: 'ps-k', text: t[0] }), h('b', { text: t[1] })]); })));
    if (status === 'draft') {
      box.appendChild(h('div', { class: 'tb-banner tb-banner-draft', text: can('selection.confirm') ? 'Draft. Not submitted yet. Cyndi cannot start the mockups until you submit it to Cyndi.' : can('selection.edit') ? 'Draft. You can edit it. Your company admin submits it to Cyndi.' : 'Draft. Waiting for your company admin to submit it to Cyndi.' }));
    } else if (status === 'confirmed') {
      box.appendChild(h('div', { class: 'tb-banner tb-banner-confirmed', text: 'Submitted to Cyndi' + (sheet.confirmedAt ? ' on ' + T.when(sheet.confirmedAt) : '') + (sheet.revision != null ? ' \u00b7 revision ' + sheet.revision : '') + '. Cyndi can start the mockups. This selection is read-only until you reopen it.' }));
    }
    var offered = status === 'draft' ? lines.filter(function (l) { return l.notOffered === true; }).length : 0;
    if (offered) {
      box.appendChild(h('div', { class: 'tb-banner tb-banner-muted', role: 'status', text: offered + (offered === 1 ? ' line is' : ' lines are') + ' no longer in the Showcase (marked "No longer offered"). ' + (can('selection.edit') ? 'Remove ' + (offered === 1 ? 'it' : 'them') + ', then save, before you submit.' : 'Your company admin has to remove ' + (offered === 1 ? 'it' : 'them') + ' before submitting.') }));
    }
    var msg = h('div', { class: 'tb-msg hidden', role: 'alert' });
    box.appendChild(msg);
    function showMsg(text, kind, withRefresh) {
      T.clear(msg); msg.className = 'tb-msg tb-msg-' + (kind || 'err');
      msg.setAttribute('role', kind === 'ok' ? 'status' : 'alert');
      msg.appendChild(h('span', { text: text }));
      if (withRefresh) msg.appendChild(h('button', { type: 'button', class: 'btn line small', text: 'Refresh', onclick: function () { delete S.edits[p.projectNo]; load(); } }));
      T.show(msg, true);
    }

    var addBtn = editable ? addProductsButton(p, wc, showMsg, !lines.length) : null;
    if (!lines.length) {
      if (editable) box.appendChild(T.emptyBox('No products yet', 'No products yet. Pick products in the Showcase.', addBtn));
      else box.appendChild(T.emptyBox('The selection sheet is still empty.', status === 'draft' ? 'Your company admin will add products.' : 'There are no lines on this sheet.'));
    } else {
      box.appendChild(renderTable(sheet, lines, editable, wc, function () { updateButtons(); }));
    }
    // buttons (the sticky footer: totals on the left, the actions on the right)
    var saveBtn = null, confirmBtn = null, reopenBtn = null;
    var row = h('div', { class: 'sl-actions' });
    var sumEl = h('span', { class: 'sl-foot-sum', role: 'status' });
    if (editable) {
      saveBtn = h('button', { type: 'button', class: 'btn line small', text: 'Save draft', onclick: function () { saveDraft(p, sheet, wc, buttons(), showMsg); } });
      if (addBtn && lines.length) row.appendChild(addBtn); // with no lines the same button sits in the empty state above
      row.appendChild(saveBtn);
    }
    if (status === 'draft' && can('selection.confirm')) {
      confirmBtn = h('button', { type: 'button', class: 'btn small', text: 'Submit to Cyndi', onclick: function () { confirmSheet(p, sheet, buttons(), showMsg); } });
      row.appendChild(confirmBtn);
    } else if (status === 'draft' && can('selection.edit')) {
      // Designers edit the draft; only client_admin submits it. Greyed with the reason, never a dead end.
      row.appendChild(h('button', { type: 'button', class: 'btn small ps-greyed', text: 'Submit to Cyndi', disabled: true, title: 'Only your company admin can submit the Shortlist to Cyndi' }));
      row.appendChild(h('span', { class: 'tb-hint', text: 'Only your company admin can submit it.' }));
    }
    if (status === 'confirmed' && can('selection.edit') && sheet.canReopen !== false) {
      reopenBtn = h('button', { type: 'button', class: 'btn gray small', text: 'Reopen to edit', onclick: function () { reopenSheet(p, sheet, buttons(), showMsg); } });
      row.appendChild(reopenBtn);
      // Confirmed sheets: adding products needs a draft, so the Showcase link stays off with a hint.
      row.appendChild(h('button', { type: 'button', class: 'btn line small', text: 'Pick more products', disabled: true, title: 'Reopen to change' }));
      row.appendChild(h('span', { class: 'tb-hint', text: 'Reopen to change' }));
    }
    if (row.firstChild) box.appendChild(h('div', { class: 'sl-footer' }, [sumEl, row]));
    function buttons() { return [saveBtn, confirmBtn, reopenBtn, addBtn]; }
    // "2 products · 185 pcs · est. $5,250" follows the quantities on screen; the estimate needs price.view and a unit price on the lines.
    function drawSum() {
      var cur = wc ? wc.lines : lines;
      var prods = {}; cur.forEach(function (l) { prods[l.productId] = true; });
      var n = Object.keys(prods).length;
      var text = n + (n === 1 ? ' product' : ' products') + ' · ' + lineQty({ lines: cur }) + ' pcs';
      if (can('price.view')) {
        var priced = cur.filter(function (l) { return T.money(l.unitPrice) !== null && Number.isFinite(Number(l.qty)); });
        if (priced.length) text += ' · est. ' + T.money(priced.reduce(function (a, l) { return a + Number(l.unitPrice) * Number(l.qty); }, 0));
      }
      T.clear(sumEl); sumEl.appendChild(global.document.createTextNode(text));
    }
    function updateButtons() {
      drawSum();
      var bad = wc ? wc.lines.some(function (l) { return validateLine(l); }) : false;
      if (saveBtn) saveBtn.disabled = !wc.dirty || bad;
      if (confirmBtn) {
        var blocked = offered > 0;
        confirmBtn.disabled = (wc ? (wc.dirty || bad) : false) || !lines.length || blocked;
        confirmBtn.title = wc && wc.dirty ? 'Save the draft first.' : blocked ? 'Remove the lines that are no longer offered first.' : '';
      }
    }
    updateButtons();
    return box;
  }

  // Rows come from item-views.js shortlistRow(): the same cells and classes as the Portal's Shortlist / order-form rows.
  function renderTable(sheet, lines, editable, wc, onChange) {
    var showPrice = can('price.view') && lines.some(function (l) { return T.money(l.unitPrice) !== null; });
    // One group per product: the product is shown on its first row only, its other rows are variants (colour, size).
    var order = [], byProduct = {};
    lines.forEach(function (l) { var k = String(l.productId); if (!byProduct[k]) { byProduct[k] = []; order.push(k); } byProduct[k].push(l); });
    var shown = [];
    order.forEach(function (k) { byProduct[k].forEach(function (l, i) { shown.push({ l: l, first: i === 0, group: byProduct[k] }); }); });
    var rows = shown.map(function (entry) {
      var l = entry.l;
      var tr = I.shortlistRow(l, {
        editable: editable, showPrice: showPrice, validate: validateLine, maxQty: MAX_QTY, maxNote: MAX_NOTE,
        onEdit: function () { wc.dirty = true; onChange(); },
        onRemove: function (line, row) { var i = wc.lines.indexOf(line); if (i >= 0) wc.lines.splice(i, 1); wc.dirty = true; if (row.parentNode) row.parentNode.removeChild(row); onChange(); }
      });
      // A draft line whose product left the Showcase: marked in the Product cell, the client has to remove it (D26).
      if (l.notOffered === true && tr.children[1]) { tr.setAttribute('data-not-offered', 'true'); tr.children[1].appendChild(h('div', { class: 'tb-subline tb-notoffered', text: 'No longer offered' })); }
      tr.className = (tr.className ? tr.className + ' ' : '') + (entry.first ? 'sl-first' : 'sl-more');
      if (entry.first && entry.group.length > 1 && tr.children[1]) tr.children[1].appendChild(h('div', { class: 'tb-subline', text: lineQty({ lines: entry.group }) + ' pcs in ' + entry.group.length + ' variants' }));
      return tr;
    });
    var wrap = h('div', null, I.table({ title: 'Selected products', head: I.shortlistHead(showPrice, editable), rows: rows, caption: 'Selection sheet' }));
    if (showPrice) wrap.appendChild(h('div', { class: 'tb-hint', text: 'Prices are indicative, not a quote.' }));
    return wrap;
  }

  // ---------- actions ----------
  function selUrl(p, tail) { return '/api/client/projects/' + enc(p.projectNo) + '/selection' + (tail || ''); }

  // One sentence for a failed write. The codes are the server's (selection endpoints); the rest falls back to the shared wording.
  function lineList(r) {
    var nos = r.data && Array.isArray(r.data.lineNos) ? r.data.lineNos.filter(function (n) { return Number.isInteger(n); }) : [];
    return nos.length ? ' (line' + (nos.length === 1 ? ' ' : 's ') + nos.join(', ') + ')' : '';
  }
  function actionText(r, what) {
    var code = r.code;
    if (r.status === 429) return r.message || 'Too many changes in a short time. Wait a moment and try again.';
    if (code === 'LINE_NOT_OFFERED') return 'Some products are no longer in the Showcase' + lineList(r) + '. Remove them, save, then submit again.';
    if (code === 'EMPTY_SHEET') return 'Add at least one product before you submit.';
    if (code === 'NOT_DRAFT') return 'This selection is not an open draft any more. Refresh to see its current state.';
    if (code === 'DRAFT_EXISTS') return 'The selection is already open for editing. Refresh.';
    if (code === 'ORDER_EXISTS') return 'A purchase order already exists for this project, so the selection cannot be reopened.';
    if (code === 'WRONG_PHASE') return 'The project is not at a step where the selection can change. Ask Cyndi.';
    if (code === 'NOT_IN_SHOWCASE' || code === 'NO_PUBLISHED_SHOWCASE') return 'A product is no longer in the Showcase. Refresh.';
    if (code === 'DUPLICATE_LINE') return 'Two lines would have the same product, colour and size. Change or remove one of them.';
    if (code === 'INVALID_COLOUR' || code === 'INVALID_SIZE') return 'That colour or size is not available for this product. Refresh.';
    var base = T.actionMessage(r, what);
    var applied = r.data && Number(r.data.applied) > 0;
    return applied ? base + ' Part of your changes were saved; refresh to see them.' : base;
  }
  var REFRESH_CODES = { STALE_VERSION: 1, NOT_DRAFT: 1, DRAFT_EXISTS: 1, LINE_NOT_OFFERED: 1, NOT_IN_SHOWCASE: 1, NO_PUBLISHED_SHOWCASE: 1, WRONG_PHASE: 1, DUPLICATE_LINE: 1, INVALID_COLOUR: 1, INVALID_SIZE: 1 };
  function needsRefresh(r) { return !!REFRESH_CODES[r.code] || !!(r.data && Number(r.data.applied) > 0); }

  function saveDraft(p, sheet, wc, btns, showMsg) {
    var bad = wc.lines.map(validateLine).filter(Boolean)[0];
    if (bad) { showMsg(bad, 'err'); return; }
    var ops = buildOps(wc, sheet);
    if (!ops.length) { wc.dirty = false; delete S.edits[p.projectNo]; S.ui.live.say('Nothing to save.', 'ok'); load(); return; }
    if (ops.length > MAX_OPS) { showMsg('Too many changes at once. Save in smaller steps (at most ' + MAX_OPS + ' lines).', 'err'); return; }
    var payload = { revision: sheet.revision, lines: ops };
    T.runAction(btns, function () { return T.request('PUT', selUrl(p), payload); }).then(function (r) {
      if (r.kind === 'ok') { delete S.edits[p.projectNo]; S.ui.live.say('Draft saved.', 'ok'); load(); return; }
      showMsg(actionText(r, 'save this draft'), 'err', needsRefresh(r));
    });
  }

  function confirmSheet(p, sheet, btns, showMsg) {
    var body = h('div', null, [h('p', { text: 'Submit the Shortlist of ' + (p.title || p.projectNo) + ' to Cyndi? Cyndi will start the mockups from exactly these lines and quantities.' }), h('p', { class: 'tb-hint', text: 'Check colour, size and quantity on every line before you submit.' }), h('p', { class: 'tb-hint', text: 'You can reopen it later to change it, unless a purchase order has already been created.' })]);
    T.openModal({
      title: 'Submit to Cyndi', body: body, confirmLabel: 'Submit to Cyndi',
      onConfirm: function () {
        return T.runAction(btns, function () { return T.request('POST', selUrl(p, '/confirm'), { revision: sheet.revision, contentHash: sheet.contentHash }); }).then(function (r) {
          if (r.kind === 'ok') { delete S.edits[p.projectNo]; S.ui.live.say('Submitted to Cyndi.', 'ok'); load(); return { ok: true }; }
          if (needsRefresh(r)) { showMsg(actionText(r, 'submit this Shortlist'), 'err', true); return { ok: true }; }
          return { ok: false, message: actionText(r, 'submit this Shortlist') };
        });
      }
    });
  }

  function reopenSheet(p, sheet, btns, showMsg) {
    T.openModal({
      title: 'Reopen selection', confirmLabel: 'Reopen',
      body: h('p', { text: 'Reopen this selection so it can be edited again? Any mockup waiting for approval will become outdated, and confirming again gives the sheet a new revision.' }),
      onConfirm: function () {
        return T.runAction(btns, function () { return T.request('POST', selUrl(p, '/reopen'), { revision: sheet.revision }); }).then(function (r) {
          if (r.kind === 'ok') { S.ui.live.say('The selection is open for editing again.', 'ok'); load(); return { ok: true }; }
          if (needsRefresh(r)) { showMsg(actionText(r, 'reopen this selection'), 'err', true); return { ok: true }; }
          return { ok: false, message: actionText(r, 'reopen this selection') };
        });
      }
    });
  }

  // "Add products": leaves this tab for the Showcase page of the project (D41). Unsaved edits ask first.
  // In preview (?preview=1) it never navigates: the Showcase app is not preview-aware and would make real calls.
  // `prominent` (an empty sheet): the main button "Pick products in Showcase"; otherwise the small "Pick more products".
  function addProductsButton(p, wc, showMsg, prominent) {
    var no = String(p.projectNo == null ? '' : p.projectNo);
    if (!PROJECT_NO.test(no)) return null;
    var url = T.showcaseUrl(no, '/portal/dashboard/?project=' + enc(no) + '&step=shortlist');
    var label = String(p.title || no);
    var open = function () { T.navigate(url); };
    var btn = h('button', { type: 'button', class: prominent ? 'btn' : 'btn line small', text: prominent ? 'Pick products in Showcase' : 'Pick more products', 'data-href': url, onclick: function () {
      if (T.preview) { var t = 'Preview: this opens the Showcase for project ' + label + ' (' + no + '). The Showcase is not opened from the preview.'; if (showMsg) showMsg(t, 'ok'); else S.ui.live.say(t, 'ok'); return; }
      if (!wc || !wc.dirty) { open(); return; }
      T.openModal({
        title: 'Leave without saving?', confirmLabel: 'Open the Showcase',
        body: h('p', { text: 'You have unsaved changes on this sheet. They are lost if you open the Showcase now. Cancel and use Save draft to keep them.' }),
        onConfirm: function () { open(); return { ok: true }; }
      });
    } });
    if (!showcasePublished(p)) { btn.disabled = true; btn.title = 'Cyndi has not published a Showcase for this project yet.'; }
    return btn;
  }

  T.register('shortlist', { init: init, show: show, select: select });
  // Exposed for tests.
  T._shortlist = { validateLine: validateLine, buildOps: buildOps, state: S };
})(typeof window !== 'undefined' ? window : globalThis);
