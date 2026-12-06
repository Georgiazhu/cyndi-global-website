/*
 * Portal "Mockups" tab (steps 4-5, Gate 2). Wired to the real endpoints (phase P3):
 *   GET  /api/client/mockups?projectNo=&status=            one group per project: { project, selectionConfirmed, selectionOpen, progress:{ready,total},
 *                                                          mockups (ONE card per product, each with image = product thumbnail and latestFile = the latest design), removed, assets }, counts.toReview (approvers only)
 *   GET  /api/client/mockup-files/:id[?kind=asset]         image bytes, signed-in route only (never /api/media)
 *   POST /api/client/mockups/:id/pick      { round, optionId, contentHash? } (mockup.approve) SELECTS an option, nothing is approved; any number of times
 *   POST /api/client/mockups/:id/approve   { round, contentHash, optionId? } (mockup.approve; 409 STALE_VERSION when the design or selection moved on)
 *   POST /api/client/mockups/:id/unapprove { round } (mockup.approve) "Undo approval": approved -> picked, not approved. 409 ORDER_EXISTS once a purchase order exists (group.orderLocked)
 *        Design options (0027): a round may hold several options (A, B, ...). Pick and Approve are two steps: "Pick this" on a card, then the primary
 *        "Approve option B" button (enabled when an option is picked). With one option "Approve" works at once. After approval "Change" re-opens
 *        the options and "Undo approval" takes it back, until a purchase order exists. Earlier rounds are shown read only, collapsed.
 *   POST /api/client/mockups/:id/return   { round, reason, contentHash }  reason required, <= 600 chars (mockup.approve); multipart with up to 10 `images` (25 MB together) when the client attaches pictures
 *   POST /api/client/mockups/:id/comments { body }                        (mockup.comment); multipart with up to 10 `images` (25 MB together) when the client attaches pictures
 *   GET  /api/client/mockup-files/:id?kind=comment         an image of a comment or return reason (same company only)
 *   POST /api/client/projects/:no/assets  multipart field "file"          (asset.upload; PNG/JPEG/WebP, 10 MB)
 * Phase 3 layout: ONE workspace per project (one product at a time): on the left ONE product list grouped Action needed / Pending Cyndi / Approved / No longer in your selection,
 * the design preview with its set of images in the centre, the decision panel on the right (Approve, Request changes with a comment and pictures,
 * the thread). After Approve or Request changes the workspace moves on to the next pending product. No version compare; waiting states stay greyed.
 * Roles: client_admin approves or returns; client_designer views, comments, uploads brand assets; client_viewer has no tab.
 * No e-mail is sent by anything here (D31): the page says "Cyndi is preparing your designs (N of M ready)" instead.
 */
(function (global) {
  'use strict';
  var T = global.CyndiTabs;
  if (!T || !T.items) return;
  var h = T.h;
  var I = T.items; // item views shared with the Portal's existing mockup rows (item-views.js)
  var PROJECT_NO = /^PRJ-\d{2}-\d{3,}$/;
  var STATUSES = [['', 'All'], ['submitted', 'Needs review'], ['approved', 'Approved'], ['returned', 'Returned'], ['void', 'Removed']];
  var ASSET_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
  var MAX_ASSET = 10 * 1024 * 1024, MAX_REASON = 600, MAX_COMMENT = 2000, MAX_IMAGES = 10, MAX_IMAGES_TOTAL = 25 * 1024 * 1024;
  var FILE_ROUTE = '/api/client/mockup-files/';

  var S = { ctx: null, caps: null, ui: null, loaded: false, lastLoad: 0, seq: 0, project: '', status: '', known: {}, drafts: {}, cOpen: {}, ws: {}, frame: {}, advance: null };
  function can(c) { return S.caps.has(c); }
  function phaseLabel(p) { var s = String(p || '').replace(/_/g, ' ').toLowerCase(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; }

  function init(ctx) {
    S.ctx = ctx; S.caps = ctx.caps;
    var live = T.liveRegion();
    var projectSel = T.selectEl('tbMkProject', [['', 'All projects']], '', function (v) { S.project = v; load(); });
    var statusSel = T.selectEl('tbMkStatus', STATUSES, '', function (v) { S.status = v; load(); });
    var refresh = h('button', { type: 'button', class: 'btn gray small', text: 'Refresh', onclick: function () { load(); } });
    var bar = h('div', { class: 'tb-bar' }, [T.field('tbMkProject', 'Project', projectSel), T.field('tbMkStatus', 'Status', statusSel), h('div', { class: 'tb-field' }, refresh)]);
    var pending = h('div', { class: 'hidden' });
    var content = h('div', { class: 'tb-content', 'aria-busy': 'false' });
    var intro = h('div', { class: 'meta' });
    T.add(ctx.section, [h('div', { class: 'band' }, [h('h1', { text: 'Mockups' }), intro]), live.el, bar, pending, content]);
    S.ui = { live: live, bar: bar, content: content, pending: pending, projectSel: projectSel, statusSel: statusSel, intro: intro };
    var t = 'One design per product, grouped by project. Review each design, leave comments, and share your brand files.';
    if (S.caps.known && !can('mockup.approve')) t += ' Your company admin approves or returns designs.';
    intro.textContent = t;
  }

  function show() { if (!S.ui) return; if (!S.loaded || Date.now() - S.lastLoad > 30000) load(); }
  function select(projectNo) {
    if (!PROJECT_NO.test(String(projectNo || ''))) return;
    if (S.project !== projectNo) S.status = ''; // a filter set on another project must not hide this project's data
    S.project = projectNo; S.loaded = false;
    if (!S.known[projectNo]) S.known[projectNo] = projectNo;
    syncOptions();
  }
  function syncOptions() {
    var sel = S.ui.projectSel;
    T.clear(sel);
    sel.appendChild(h('option', { value: '', text: 'All projects' }));
    Object.keys(S.known).sort().forEach(function (no) { sel.appendChild(h('option', { value: no, text: S.known[no] === no ? no : S.known[no] + ' (' + no + ')' })); });
    sel.value = S.project;
    S.ui.statusSel.value = S.status;
  }
  function query() {
    var p = [];
    if (S.project && PROJECT_NO.test(S.project)) p.push('projectNo=' + encodeURIComponent(S.project));
    if (S.status) p.push('status=' + encodeURIComponent(S.status));
    return p.length ? '?' + p.join('&') : '';
  }

  function objs(a) { return (Array.isArray(a) ? a : []).filter(function (x) { return x && typeof x === 'object'; }); }
  function num(n) { n = Number(n); return Number.isFinite(n) ? n : 0; }

  function load(flash) {
    var my = ++S.seq;
    S.loaded = true; S.lastLoad = Date.now();
    var c = S.ui.content;
    c.setAttribute('aria-busy', 'true');
    T.clear(c); c.appendChild(T.skeleton(3));
    T.clear(S.ui.pending); T.show(S.ui.pending, false);
    S.ui.live.say('');
    T.show(S.ui.bar, true);
    return T.request('GET', '/api/client/mockups' + query()).then(function (r) {
      if (my !== S.seq) return;
      c.setAttribute('aria-busy', 'false');
      T.clear(c);
      if (r.kind === 'auth') { T.goLogin(); return; }
      if (r.kind === 'ok') { renderList(r.data); if (typeof flash === 'string' && flash) S.ui.live.say(flash, 'ok'); return; }
      if (r.kind === 'notfound' && S.project) { c.appendChild(T.emptyBox('No matching mockups', 'No mockups match these filters.')); return; }
      if (r.kind === 'forbidden') T.show(S.ui.bar, false);
      c.appendChild(T.stateBox(r.kind, { onRetry: function () { load(); }, message: r.kind === 'invalid' ? (r.message || undefined) : undefined }));
      S.ui.live.say(r.kind === 'forbidden' ? 'You do not have access to this section.' : r.kind === 'unavailable' ? 'Not available yet.' : 'Could not load the mockups.', 'err');
    });
  }

  // Response of GET /api/client/mockups: { groups:[{ project, selectionStatus, selectionConfirmed, selectionOpen, progress:{ready,total},
  // mockups:[one per product], removed:[...], assets:[...] }], counts?:{toReview}, truncated }. A group never carries a `todo` mockup,
  // a file of a round still in preparation, a price or a stock figure; this tab prints only what is there.
  function renderList(data) {
    var c = S.ui.content;
    var groups = objs(data.groups);
    // a project without any mockup and without a confirmed (or reopened) Shortlist is not listed here
    groups = groups.filter(function (g) { return g.selectionConfirmed === true || g.selectionOpen === true || objs(g.mockups).length > 0 || objs(g.removed).length > 0; });
    if (!S.project) S.known = {};
    groups.forEach(function (g) { var p = g.project || {}; if (p.projectNo) S.known[String(p.projectNo)] = String(p.name || p.projectNo); });
    syncOptions();
    var counted = groups.reduce(function (a, g) { return a + objs(g.mockups).filter(function (v) { return v.status === 'submitted'; }).length; }, 0);
    renderPending(data.counts && Number.isFinite(Number(data.counts.toReview)) ? Number(data.counts.toReview) : counted);
    // with a status filter the server still returns every project; show only those that have a matching card
    var shown = S.status ? groups.filter(function (g) { return objs(g.mockups).length || objs(g.removed).length; }) : groups;
    if (!shown.length) {
      if (S.project || S.status) c.appendChild(T.emptyBox('No matching mockups', 'No mockups match these filters.'));
      else c.appendChild(T.emptyBox('No mockups yet. Mockups start after you confirm a Shortlist.', '', can('shortlist.view') ? h('a', { class: 'tb-link', href: '#shortlist', text: 'Go to Shortlist' }) : null));
      return;
    }
    shown.forEach(function (g) { c.appendChild(renderProject(g)); });
    if (data.truncated) c.appendChild(h('p', { class: 'tb-hint', text: 'Only the newest projects are shown. Use the project filter to find another one.' }));
  }

  function renderPending(count) {
    var box = S.ui.pending;
    T.clear(box);
    if (!(count > 0)) { T.show(box, false); return; }
    box.className = 'tb-pending';
    if (can('mockup.approve')) {
      box.appendChild(h('b', { text: count + (count === 1 ? ' mockup' : ' mockups') + ' waiting for your approval.' }));
      if (S.status !== 'submitted') box.appendChild(h('button', { type: 'button', class: 'btn line small', text: 'Show only these', onclick: function () { S.status = 'submitted'; S.ui.statusSel.value = 'submitted'; load(); } }));
    } else {
      box.appendChild(h('b', { text: 'Waiting for approval: ' + count + (count === 1 ? ' design.' : ' designs.') }));
      box.appendChild(h('span', { text: ' Your company admin approves or returns mockups.' }));
    }
    T.show(box, true);
  }

  function renderProject(g) {
    var p = g.project || {};
    var live = objs(g.mockups).filter(function (v) { return LIVE_KEYS.indexOf(v.status) >= 0; });
    var removed = objs(g.removed).map(function (v) { return Object.assign({}, v, { status: 'void' }); });
    var cards = live.concat(removed).sort(function (a, b) { return num(a.id) - num(b.id); });
    var confirmed = g.selectionConfirmed === true;
    var approvedN = live.filter(function (v) { return v.status === 'approved'; }).length;
    var pickedN = live.filter(function (v) { return v.status === 'submitted' && v.pickedOptionId != null; }).length;
    var summary = h('summary', null, [
      h('h3', { text: p.name || p.projectNo || 'Project' }),
      h('span', { class: 'tb-sub', text: p.projectNo || '' }),
      p.phase ? h('span', { class: 'tb-chip tb-chip-muted', text: phaseLabel(p.phase) }) : null,
      live.length ? h('span', { class: 'tb-sub mw-count', text: live.length + (live.length === 1 ? ' product, ' : ' products, ') + approvedN + ' approved, ' + pickedN + ' picked' }) : null
    ]);
    var body = h('div', { class: 'tb-group-body' });
    var link = function (text) { return can('shortlist.view') && PROJECT_NO.test(String(p.projectNo || '')) ? h('a', { class: 'tb-link', href: '#shortlist?project=' + encodeURIComponent(p.projectNo), text: text }) : null; };
    if (g.selectionOpen) {
      body.appendChild(h('div', { class: 'tb-banner tb-banner-wait' }, [h('span', { text: 'Shortlist reopened. Changes apply when it is confirmed again. ' }), link('Go to Shortlist')]));
    }
    if (confirmed || g.selectionOpen) {
      if (p.phase === 'MOCKUP_APPROVED') body.appendChild(h('div', { class: 'tb-banner tb-banner-confirmed', role: 'status', text: 'All designs of this project are approved.' }));
    }
    if (cards.length) body.appendChild(renderWorkspace(g, cards));
    else if (confirmed && !S.status) body.appendChild(T.emptyBox('No design submitted yet', 'Cyndi is working on your designs. They appear here as soon as the first one is ready.'));
    body.appendChild(renderAssets(g));
    return h('details', { class: 'tb-group', open: true }, [summary, body]);
  }
  // ---------- the workspace of one project: progress header + one grouped list | preview | decision panel ----------
  // Workflow order. submitted = Action needed (amber); todo / returned = Pending Cyndi (blue, one group; the row says which); approved = Approved (green);
  // void = No longer in your selection (grey, collapsed, read-only). Server statuses only; nothing is invented.
  var GROUPS = [
    ['review', 'Action needed', ['submitted'], 'amber'],
    ['cyndi', 'Pending Cyndi', ['todo', 'returned'], 'blue'],
    ['approved', 'Approved', ['approved'], 'green'],
    ['void', 'No longer in your selection', ['void'], 'grey']
  ];
  var LIVE_KEYS = ['submitted', 'approved', 'returned', 'todo'];
  var COLOR_OF = { submitted: 'amber', todo: 'blue', returned: 'blue', approved: 'green', void: 'grey' };
  var PILL_OF = { submitted: ['Action needed', 'pill wait'], todo: ['Pending Cyndi', 'pill company'], returned: ['Pending Cyndi', 'pill company'], approved: ['Approved', 'pill ok'], void: ['Removed', 'pill tb-muted'] };
  function pill(status) { var b = PILL_OF[status] || [String(status || ''), 'pill tb-muted']; return h('span', { class: b[1], text: b[0] }); }
  function sameId(a, b) { return String(a) === String(b); }
  function orderOf(cards) {
    var out = [];
    GROUPS.forEach(function (gr) { cards.filter(function (c) { return gr[2].indexOf(c.status) >= 0; }).forEach(function (c) { out.push(c); }); });
    return out;
  }
  // Which product is open: the one the person chose; after an approval or a change request the next "Action needed" product (the first one after it,
  // else the first one); with none left the product just handled; on the first load the first "Action needed" product, else the first of the list.
  function chooseSelection(ws, cards, advance) {
    var pending = cards.filter(function (c) { return c.status === 'submitted'; });
    if (advance) {
      var nxt = pending.filter(function (c) { return num(c.id) > num(advance.from); })[0] || pending[0];
      var same = cards.filter(function (c) { return sameId(c.id, advance.from); })[0];
      var pick = nxt || same;
      if (pick) { ws.sel = pick.id; return pick; }
    }
    var cur = cards.filter(function (c) { return sameId(c.id, ws.sel); })[0];
    if (cur) return cur;
    var first = pending[0] || orderOf(cards)[0] || null;
    ws.sel = first ? first.id : null;
    return first;
  }
  function renderWorkspace(g, cards) {
    var no = String((g.project || {}).projectNo || '');
    var ws = S.ws[no] || (S.ws[no] = { sel: null });
    var adv = S.advance && S.advance.project === no ? S.advance : null;
    if (adv) S.advance = null;
    var root = h('div', { class: 'mw' });
    var focusId = null;
    function paint() {
      var cur = chooseSelection(ws, cards, adv); adv = null;
      T.clear(root);
      root.appendChild(renderQueue(cards, cur, function (id) { ws.sel = id; focusId = id; paint(); }));
      if (cur) {
        root.appendChild(renderPreview(g, cur));
        root.appendChild(renderPanel(g, cur));
      }
      if (focusId != null) {
        var el = root.querySelector('[data-mw-item="' + String(focusId) + '"]');
        if (el && el.focus) el.focus();
        focusId = null;
      }
    }
    paint();
    return root;
  }
  // The label of the picked option ('B'), or ''.
  function pickLabel(v) {
    if (v.pickedOptionId == null) return '';
    if (v.picked && v.picked.label) return String(v.picked.label);
    var o = objs(v.options).filter(function (x) { return String(x.id) === String(v.pickedOptionId); })[0];
    return o ? String(o.label) : '';
  }
  // Row subtitle: where the product is and what happens next.
  function rowSub(v) {
    var r = num(v.round) > 0 ? ' · round ' + num(v.round) : '';
    var lab = pickLabel(v);
    if (v.status === 'submitted') return (lab ? 'Option ' + lab + ' picked \u00b7 not approved yet' : 'Design ready for your review') + r;
    if (v.status === 'todo') return 'Cyndi is making the first design';
    if (v.status === 'returned') return 'Cyndi is revising after your feedback' + r;
    if (v.status === 'approved') return 'Approved' + (lab && objs(v.options).length > 1 ? ' \u00b7 option ' + lab : '') + r;
    return 'No longer in your selection';
  }
  // Three dots "Design → Action needed → Approved": finished steps green, the step the product is at in its group colour, the rest grey.
  function flow(v) {
    var at = v.status === 'approved' ? 3 : v.status === 'submitted' ? 2 : v.status === 'void' ? 0 : 1; // 1-based step of the product
    var names = ['Design', 'Action needed', 'Approved'];
    var box = h('span', { class: 'mw-flow', title: names.join(' → ') + ': ' + (at ? names[at - 1] : 'removed') });
    names.forEach(function (n, i) {
      var k = i + 1, cls = !at ? 'mw-grey' : k < at || (at === 3 && k === 3) ? 'mw-green' : k === at ? 'mw-' + COLOR_OF[v.status] : 'mw-grey';
      box.appendChild(h('i', { class: 'mw-fdot ' + cls }));
      if (k < 3) box.appendChild(h('b', { class: 'mw-fline' + (at && k < at ? ' mw-green' : '') }));
    });
    box.appendChild(h('span', { class: 'tb-sr', text: ' ' + (at ? 'now at ' + names[at - 1] : 'removed') }));
    return box;
  }
  function renderRow(v, cur, choose) {
    var open = cur && sameId(v.id, cur.id);
    var name = v.productName || v.sku || 'Product';
    var wait = v.status === 'todo' || v.status === 'returned' || v.status === 'void';
    var item = h('button', { type: 'button', class: 'mw-item' + (open ? ' mw-item-on' : '') + (wait ? ' mw-item-wait' : ''), 'data-mw-item': String(v.id), 'aria-current': open ? 'true' : null, onclick: function () { choose(v.id); } }, [
      I.thumb(v.image, name, { fallback: String(name).replace(/[^A-Za-z0-9]/g, '').slice(0, 2) }),
      h('span', { class: 'mw-itext' }, [h('b', { text: name, title: name }), v.sku ? h('span', { class: 'tb-sub', text: 'SKU ' + v.sku, title: 'SKU ' + v.sku }) : null, h('span', { class: 'tb-sub mw-isub', text: rowSub(v), title: rowSub(v) }), flow(v)])
    ]);
    return h('li', null, item);
  }
  // The queue: the progress header, then ONE list in workflow order with a small heading and count per group; empty groups are hidden; the grey group is collapsed.
  function renderQueue(cards, cur, choose) {
    var box = h('div', { class: 'mw-queue' });
    GROUPS.forEach(function (gr) {
      var rows = cards.filter(function (c) { return gr[2].indexOf(c.status) >= 0; });
      if (!rows.length) return;
      var list = h('ul', { class: 'mw-list' }, rows.map(function (v) { return renderRow(v, cur, choose); }));
      var head = gr[1] + ' (' + rows.length + ')';
      if (gr[0] === 'void') {
        var openIt = !!(cur && cur.status === 'void') || S.status === 'void';
        box.appendChild(h('details', { class: 'mw-group mw-g-' + gr[3] + ' tb-history', open: openIt }, [h('summary', { class: 'mw-gh', text: head }), list]));
      } else box.appendChild(h('div', { class: 'mw-group mw-g-' + gr[3] }, [h('h4', { class: 'mw-gh', text: head }), list]));
    });
    return box;
  }
  // The preview: product, status, the CURRENT design set (all its images; no older rounds, nothing to compare).
  function renderPreview(g, v) {
    var waitText = T.mockupWaitingText(v.status);
    var box = h('div', { class: 'mw-preview' + (waitText ? ' ' + T.WAITING_CLASS : ''), 'data-mockup': String(v.id == null ? '' : v.id) });
    var sel = linesText(v.lines);
    box.appendChild(h('div', { class: 'mw-phead' }, [
      I.productHead(v, sel ? 'Your note: ' + sel : ''),
      h('div', { class: 'tb-vstatus' }, [pill(v.status), num(v.round) > 0 ? h('span', { class: 'tb-sub tb-round', text: 'Round ' + num(v.round) }) : null, v.updatedAt || v.submittedAt ? h('span', { class: 'tb-sub', text: 'Updated ' + T.when(v.updatedAt || v.submittedAt) }) : null])
    ]));
    var opts = objs(v.options);
    if (opts.length > 1 || (v.status === 'approved' && v.pickedOptionId != null && opts.length > 1)) box.appendChild(renderOptions(g, v, opts));
    else box.appendChild(I.latestDesign(v, { fileUrl: function (id) { return fileUrl(id); } }));
    var earlier = objs(v.earlierRounds);
    if (earlier.length) {
      box.appendChild(h('details', { class: 'mw-earlier tb-history' }, [h('summary', { text: 'Earlier rounds (' + earlier.length + ')' })].concat(earlier.map(function (er) {
        return h('div', { class: 'mw-earlier-round' }, [h('b', { text: 'Round ' + num(er.round) }), h('div', { class: 'mw-options' }, objs(er.options).map(function (o) { return optionCard(v, o, null, true); }))]);
      }))));
    }
    return box;
  }
  // One design option: the main image (opens the gallery with every image of the option), the label, the description and the date.
  function optionCard(v, o, onPick, readOnly) {
    var files = objs(o.files);
    var items = files.map(function (f, i) { return { url: f.id != null ? T.safeUrl(fileUrl(f.id)) : '', label: (v.productName || 'Design') + ' option ' + o.label + (files.length > 1 ? ' (image ' + (i + 1) + ' of ' + files.length + ')' : '') }; }).filter(function (x) { return x.url; });
    var picked = !readOnly && v.pickedOptionId != null && String(v.pickedOptionId) === String(o.id);
    var pic = items.length && !T.preview
      ? h('button', { type: 'button', class: 'tb-thumb-btn mw-opt-img', 'aria-label': 'View option ' + o.label + ' larger', onclick: function () { I.openViewer(items, 0); } }, h('img', { src: items[0].url, alt: items[0].label, loading: 'lazy' }))
      : h('div', { class: 'tb-nodesign', role: 'img', 'aria-label': 'Design not uploaded yet', text: 'Design not uploaded yet' });
    var kids = [pic, h('div', { class: 'mw-opt-head' }, [h('b', { text: 'Option ' + o.label }), picked ? h('span', { class: 'pill ok', text: v.status === 'approved' ? 'Approved' : 'Picked' }) : null, files.length > 1 ? h('span', { class: 'tb-sub', text: files.length + ' images' }) : null]),
      o.description ? h('p', { class: 'mw-opt-desc', text: o.description, title: o.description }) : null, o.createdAt ? h('span', { class: 'tb-sub', text: T.when(o.createdAt) }) : null];
    if (onPick && !picked && o.id != null) kids.push(h('button', { type: 'button', class: 'btn small mw-pick', text: 'Pick this', onclick: function () { onPick(o); } }));
    return h('div', { class: 'mw-opt' + (picked ? ' mw-opt-on' : ''), 'data-option': String(o.id == null ? '' : o.id) }, kids);
  }
  var LOCK_TEXT = 'A purchase order exists, so picks and approvals are locked.';
  // May this person pick / approve / undo right now? (the server checks again; an order locks everything)
  function mayDecide(g) {
    var p = g.project || {};
    return can('mockup.approve') && g.selectionConfirmed === true && g.orderLocked !== true && ['SELECTION_CONFIRMED', 'MOCKUP_APPROVED'].indexOf(p.phase) >= 0;
  }
  // The options of the current round in a wrapping grid. "Pick this" only selects. An approved design collapses to a summary with
  // "Change" (re-opens the options) and "Undo approval", until a purchase order exists.
  function renderOptions(g, v, opts) {
    var p = g.project || {};
    var mayPick = mayDecide(g) && (v.status === 'submitted' || v.status === 'approved');
    var ws = S.ws[String(p.projectNo || '')] || {};
    var changing = !!(ws.change && String(ws.change) === String(v.id));
    var showAll = v.status !== 'approved' || changing;
    var wrap = h('div', { class: 'mw-optwrap' });
    var msg = h('div', { class: 'tb-msg hidden', role: 'alert' });
    if (!showAll) {
      var pick = opts.filter(function (o) { return String(o.id) === String(v.pickedOptionId); })[0];
      var sum = h('div', { class: 'mw-picked' }, [pick ? optionCard(v, pick, null, false) : null,
        h('p', { class: 'tb-sub', text: (v.picked && v.picked.label ? 'Approved: option ' + v.picked.label : 'Approved') + (v.decision && v.decision.by ? ' by ' + v.decision.by : '') + (v.decision && v.decision.at ? ' on ' + T.when(v.decision.at) : '') })]);
      if (mayPick) {
        sum.appendChild(h('div', { class: 'mw-actions' }, [
          h('button', { type: 'button', class: 'btn line small mw-change-btn', text: 'Change', onclick: function () { ws.change = v.id; S.ws[String(p.projectNo || '')] = ws; load(); } }),
          undoButton(g, v, msg)
        ]));
      } else if (g.orderLocked === true) sum.appendChild(h('p', { class: 'tb-hint mw-locked', text: LOCK_TEXT }));
      wrap.appendChild(sum);
      wrap.appendChild(msg);
      return wrap;
    }
    if (changing) {
      wrap.appendChild(h('p', { class: 'tb-hint', text: 'Pick another option to replace the approved one. The product then goes back to "picked, not approved".' }));
      wrap.appendChild(h('button', { type: 'button', class: 'btn line small', text: 'Keep the approved option', onclick: function () { ws.change = null; load(); } }));
    }
    if (!mayPick && g.orderLocked === true) wrap.appendChild(h('p', { class: 'tb-hint mw-locked', text: LOCK_TEXT }));
    var onPick = mayPick ? function (o) { pickOption(g, v, o, msg, wrap); } : null;
    var grid = h('div', { class: 'mw-options' }, opts.map(function (o) { return optionCard(v, o, onPick, false); }));
    frameCards(v, opts, grid);
    wrap.appendChild(grid);
    wrap.appendChild(msg);
    // Many options make the grid tall: repeat the decision under it (sticky, shown where the decision panel is not beside the grid).
    if (mayPick && v.status === 'submitted' && opts.length > 2) {
      var lab = pickLabel(v);
      var ab = h('button', { type: 'button', class: 'btn mw-approve-bar', text: lab ? 'Approve option ' + lab : 'Approve' });
      if (!lab) { ab.disabled = true; ab.setAttribute('aria-disabled', 'true'); }
      var barMsg = function (text, kind) { T.clear(msg); msg.className = 'tb-msg tb-msg-' + (kind || 'err'); msg.appendChild(h('span', { text: text })); T.show(msg, true); };
      ab.addEventListener('click', function () { if (!ab.disabled) approveDialog(g, v, [ab], barMsg); });
      var more = h('button', { type: 'button', class: 'btn line small mw-more-bar', text: 'None of these? Ask for changes', onclick: function () { var ta = typeof document !== 'undefined' && document.querySelector('.mw-change textarea'); if (ta) { ta.scrollIntoView({ block: 'center' }); ta.focus(); } } });
      wrap.appendChild(h('div', { class: 'mw-decide-bar' }, [ab, more, lab ? null : h('span', { class: 'tb-sub', text: 'Pick an option first.' })]));
    }
    return wrap;
  }
  // The "selected" frame follows the click (or Enter / Space, arrows move between cards). It is only a viewing focus: the pick is the
  // "Picked" badge and "Approve option X" always uses the pick. Default: the picked option, else the first one. Remembered per mockup
  // across reloads, so "Pick this" on another card keeps the frame where it is. Clicks on "Pick this" do not move the frame.
  function frameCards(v, opts, grid) {
    var key = String(v.id == null ? '' : v.id);
    var ids = opts.map(function (o) { return String(o.id == null ? '' : o.id); });
    var cur = S.frame[key];
    if (ids.indexOf(cur) < 0) cur = v.pickedOptionId != null && ids.indexOf(String(v.pickedOptionId)) >= 0 ? String(v.pickedOptionId) : ids[0];
    S.frame[key] = cur;
    var cards = grid.children.slice ? grid.children.slice() : Array.prototype.slice.call(grid.children);
    function paint() { cards.forEach(function (c, i) { var on = ids[i] === S.frame[key]; c.classList.toggle('mw-opt-frame', on); c.setAttribute('aria-current', on ? 'true' : 'false'); }); }
    function move(i, focus) { if (i < 0 || i >= cards.length) return; S.frame[key] = ids[i]; paint(); if (focus && cards[i].focus) cards[i].focus(); }
    cards.forEach(function (c, i) {
      c.setAttribute('tabindex', '0');
      c.setAttribute('aria-label', 'Option ' + opts[i].label);
      c.addEventListener('click', function (e) { var t = e && e.target; if (t && t.closest && t.closest('.mw-pick')) return; move(i, false); });
      c.addEventListener('keydown', function (e) {
        if (!e || e.target !== c) return;
        var k = e.key, n = k === 'ArrowRight' || k === 'ArrowDown' ? i + 1 : k === 'ArrowLeft' || k === 'ArrowUp' ? i - 1 : null;
        if (k === 'Enter' || k === ' ' || k === 'Spacebar') { e.preventDefault(); move(i, false); } else if (n != null) { e.preventDefault(); move(n, true); }
      });
    });
    paint();
  }
  function lockedOrMessage(r, what) {
    return r.code === 'ORDER_EXISTS' ? LOCK_TEXT : T.actionMessage(r, what);
  }
  // "Pick this": selects the option (no approval, no confirm). The product stays open so the person can pick again or approve.
  function pickOption(g, v, o, msg, wrap) {
    var p = g.project || {};
    var btns = [].slice.call(wrap.querySelectorAll('.mw-pick') || []); // busy lock: one pick at a time
    T.runAction(btns, function () { return T.request('POST', '/api/client/mockups/' + encodeURIComponent(v.id) + '/pick', { round: v.round, contentHash: v.contentHash, optionId: o.id }); }).then(function (r) {
      if (r.kind === 'ok') {
        var ws = S.ws[String(p.projectNo || '')]; if (ws) ws.change = null;
        load('Option ' + o.label + ' picked. It is not approved yet: approve it when you are ready.');
        return;
      }
      T.clear(msg); msg.className = 'tb-msg tb-msg-err';
      msg.appendChild(h('span', { text: lockedOrMessage(r, 'pick this option') }));
      T.show(msg, true);
    });
  }
  // "Undo approval": approved -> picked, not approved (Gate 2 is no longer met).
  function undoButton(g, v, msg) {
    var btn = h('button', { type: 'button', class: 'btn line small mw-undo', text: 'Undo approval' });
    btn.addEventListener('click', function () {
      T.runAction([btn], function () { return T.request('POST', '/api/client/mockups/' + encodeURIComponent(v.id) + '/unapprove', { round: v.round }); }).then(function (r) {
        if (r.kind === 'ok') { load('Approval taken back. The design is picked, not approved yet.'); return; }
        T.clear(msg); msg.className = 'tb-msg tb-msg-err';
        msg.appendChild(h('span', { text: lockedOrMessage(r, 'take the approval back') }));
        T.show(msg, true);
      });
    });
    return btn;
  }
  // The decision panel: waiting note, decision record, Approve, Request changes (comment + up to 10 pictures), the thread and the comment box.
  function renderPanel(g, v) {
    var canAct = g.selectionConfirmed === true && v.status === 'submitted';
    var waitText = T.mockupWaitingText(v.status);
    var box = h('div', { class: 'mw-panel' + (waitText ? ' ' + T.WAITING_CLASS : '') });
    var msg = h('div', { class: 'tb-msg hidden', role: 'alert' });
    function showMsg(text, kind, withRefresh) {
      T.clear(msg); msg.className = 'tb-msg tb-msg-' + (kind || 'err');
      msg.setAttribute('role', kind === 'ok' ? 'status' : 'alert');
      msg.appendChild(h('span', { text: text }));
      if (withRefresh) msg.appendChild(h('button', { type: 'button', class: 'btn line small', text: 'Refresh', onclick: function () { load(); } }));
      T.show(msg, true);
    }
    box.appendChild(h('div', { class: 'mw-status' }, [pill(v.status)]));
    if (waitText) box.appendChild(h('p', { class: 'tb-waiting-label', role: 'status', text: waitText }));
    if (v.linesChanged) box.appendChild(h('div', { class: 'tb-banner tb-banner-muted', text: 'The Shortlist note of this product changed after the design was submitted.' }));
    var dec = I.decision(v, { commentUrl: commentUrl, youRequested: true });
    if (dec) box.appendChild(dec);
    box.appendChild(msg);
    if (v.status === 'submitted') {
      if (can('mockup.approve') && canAct) box.appendChild(decisionControls(g, v, showMsg));
      else if (can('mockup.approve')) box.appendChild(h('p', { class: 'tb-hint', text: 'Approving is paused until you confirm your selection again.' }));
      else if (S.caps.known) box.appendChild(h('p', { class: 'tb-hint', text: 'Waiting for approval by your company admin.' }));
    } else if (v.status === 'approved') {
      var one = objs(v.options).length <= 1;
      if (g.orderLocked === true) box.appendChild(h('p', { class: 'tb-hint mw-locked', text: LOCK_TEXT }));
      else if (one && mayDecide(g) && (g.selectionConfirmed === true)) box.appendChild(h('div', { class: 'mw-actions' }, [undoButton(g, v, msg)]));
    } else if (v.status === 'void') {
      box.appendChild(h('p', { class: 'tb-hint', text: 'This product is no longer in your selection. The design is kept for reference.' }));
    } else if (v.status === 'returned') {
      box.appendChild(h('p', { class: 'tb-hint', text: 'You asked for changes. A new round will appear here when Cyndi submits it.' }));
    } else if (v.status === 'todo') {
      box.appendChild(h('p', { class: 'tb-hint', text: 'Cyndi is preparing this design. It appears here as soon as it is ready.' }));
    }
    if (waitText && v.status === 'returned') box.appendChild(h('p', { class: 'tb-hint tb-waiting-note', text: 'Comments are paused while Cyndi works on this design. Earlier comments stay below.' }));
    if (v.status !== 'todo') box.appendChild(renderThread(v, showMsg, canAct, true));
    return box;
  }
  // Approve (asks to confirm) and Request changes (a reason is required; up to 10 pictures show the change).
  // Several options: the primary button is "Approve option B" and stays disabled until an option is picked ("Pick this" on a card).
  function decisionControls(g, v, showMsg) {
    var id = 'mw' + String(v.id == null ? '' : v.id).replace(/[^A-Za-z0-9_-]/g, '');
    var several = objs(v.options).length > 1;
    var lab = pickLabel(v);
    var locked = g.orderLocked === true;
    var approve = I.button(several ? (lab ? 'Approve option ' + lab : 'Approve') : 'Approve', '');
    if ((several && !lab) || locked) { approve.disabled = true; approve.setAttribute('aria-disabled', 'true'); }
    var ta = h('textarea', { id: id + 'r', maxlength: MAX_REASON, rows: 3, 'aria-required': 'true' });
    var count = h('div', { class: 'tb-hint', text: '0 / ' + MAX_REASON });
    var pick = I.imagePicker({ max: MAX_IMAGES, id: id + 'i', label: 'Attach images to your change request', compact: true, maxTotal: MAX_IMAGES_TOTAL });
    var ret = I.button('Request changes', 'gray');
    ta.addEventListener('input', function () { count.textContent = ta.value.length + ' / ' + MAX_REASON; ta.removeAttribute('aria-invalid'); });
    approve.addEventListener('click', function () { if (approve.disabled) return; approveDialog(g, v, [approve, ret], showMsg); });
    ret.addEventListener('click', function () {
      var reason = ta.value.trim();
      if (!reason) { ta.setAttribute('aria-invalid', 'true'); showMsg('Tell Cyndi what to change before you request changes.', 'err'); return; }
      if (reason.length > MAX_REASON) { showMsg('The reason can be at most ' + MAX_REASON + ' characters.', 'err'); return; }
      T.runAction([approve, ret], function () { return T.request('POST', '/api/client/mockups/' + encodeURIComponent(v.id) + '/return', withImages({ round: v.round, reason: reason, contentHash: v.contentHash }, pick.files())); }).then(function (r) {
        if (r.kind === 'ok') { S.advance = { project: String((g.project || {}).projectNo || ''), from: v.id }; load('Changes requested. Cyndi will work on a new round.'); return; }
        showMsg(lockedOrMessage(r, 'request changes'), 'err', r.code === 'STALE_VERSION');
      });
    });
    return h('div', { class: 'mw-decide' }, [
      locked ? h('p', { class: 'tb-hint mw-locked', text: LOCK_TEXT }) : null,
      several ? h('p', { class: 'tb-hint mw-pickhint', text: lab ? 'Option ' + lab + ' is picked, not approved yet. Approve it, or pick another option on the left. None of these work? Request changes.' : 'Pick one of the options on the left, then approve it. None of these work? Request changes.' }) : null,
      h('div', { class: 'footbar' + ' mw-actions' }, [approve, ret]),
      h('div', { class: 'mw-change' }, [T.field(id + 'r', 'To request changes, say what should be different', ta), count, pick.el])
    ]);
  }
  // ---------- images: always through the signed-in file route (never /api/media) ----------
  function fileUrl(id, kind) { return id == null || id === '' ? '' : FILE_ROUTE + encodeURIComponent(String(id)) + (kind === 'asset' ? '?kind=asset' : kind === 'comment' ? '?kind=comment' : ''); }
  function commentUrl(id) { return fileUrl(id, 'comment'); }
  // a comment or return reason with pictures goes as multipart/form-data (fields as strings + `images`); without pictures it stays JSON
  function withImages(fields, files) {
    if (!files.length) return fields;
    var fd = new FormData();
    Object.keys(fields).forEach(function (k) { if (fields[k] !== undefined && fields[k] !== null) fd.append(k, String(fields[k])); });
    files.forEach(function (f) { fd.append('images', f); });
    return fd;
  }

  // The Shortlist line of the product (products only: colours, sizes and quantities come with the purchase order): its note.
  function linesText(lines) {
    return objs(lines).map(function (l) { return String(l.note || ''); }).filter(function (t) { return t.trim(); }).join('; ');
  }

  // The thread of one product. plain = shown open with a heading (the workspace); otherwise the collapsed "Comments (n)" block.
  function renderThread(v, showMsg, allowComment, plain) {
    var wrap = h('div', { class: plain ? 'mw-thread' : null });
    var comments = objs(v.comments);
    var ul = h('ul', { class: 'tb-thread' });
    comments.forEach(function (c) {
      var cyndi = String(c.side || c.author_type || '').toLowerCase() === 'cyndi';
      ul.appendChild(h('li', null, [
        h('div', { class: 'tb-who' }, [h('b', { text: c.author || (cyndi ? 'Cyndi' : 'Client') }), h('span', { class: 'tb-side ' + (cyndi ? 'tb-side-cyndi' : 'tb-side-client'), text: cyndi ? 'Cyndi' : 'Client' }), c.kind === 'return' ? h('span', { class: 'tb-side tb-side-return', text: 'Changes requested' }) : null, c.at ? h('span', { text: T.when(c.at) }) : null]),
        h('div', { class: 'tb-body', text: c.body || '' }),
        I.commentImages(c.images, commentUrl)
      ]));
    });
    if (plain) wrap.appendChild(h('h4', { class: 'mw-thread-title', text: 'Comments (' + comments.length + ')' }));
    if (ul.firstChild) wrap.appendChild(ul);
    else if (comments.length === 0) wrap.appendChild(h('p', { class: 'tb-hint', text: 'No comments yet.' }));
    // Comments live only here (Shortlist has none). Read-only roles and removed products get no box at all.
    if (can('mockup.comment') && allowComment) {
      var id = 'tbCm' + String(v.id == null ? '' : v.id).replace(/[^A-Za-z0-9_-]/g, '');
      var ta = h('textarea', { id: id, maxlength: MAX_COMMENT, rows: 2 });
      var post = h('button', { type: 'button', class: 'btn line small', text: 'Post comment', disabled: true });
      ta.addEventListener('input', function () { post.disabled = !ta.value.trim(); });
      var pick = I.imagePicker({ max: MAX_IMAGES, id: id + 'i', label: 'Attach images to the comment', compact: plain, maxTotal: MAX_IMAGES_TOTAL });
      post.addEventListener('click', function () {
        var body = ta.value.trim();
        if (!body) return;
        T.runAction([post], function () { return T.request('POST', '/api/client/mockups/' + encodeURIComponent(v.id) + '/comments', withImages({ body: body }, pick.files())); }).then(function (r) {
          if (r.kind === 'ok') { pick.clear(); load('Comment posted.'); return; }
          showMsg(T.actionMessage(r, 'comment'), 'err', r.code === 'STALE_VERSION');
          post.disabled = !ta.value.trim();
        });
      });
      wrap.appendChild(h('div', { class: 'tb-commentbox' }, [T.field(id, 'Add a comment', ta), pick.el, post]));
    }
    if (plain) return wrap;
    if (!comments.length && !wrap.firstChild) return wrap;
    return I.commentsBlock(comments.length, [wrap], S.cOpen, String(v.id));
  }
  // ---------- Gate 2 dialogs ----------
  // approve { round, contentHash } (asks first); request changes (POST .../return) { round, reason, contentHash } is the form on the panel. The round and the fingerprint come from the card the user is looking at,
  // so a design that changed in the meantime is refused by the server (STALE_VERSION) instead of being approved blind.
  function approveDialog(g, v, btns, showMsg) {
    var p = g.project || {};
    var several = objs(v.options).length > 1;
    var lab = several ? pickLabel(v) : '';
    var name = v.productName || 'this product';
    var payload = { round: v.round, contentHash: v.contentHash };
    if (several && v.pickedOptionId != null) payload.optionId = v.pickedOptionId;
    T.openModal({
      title: lab ? 'Approve option ' + lab : 'Approve ' + (v.productName || 'mockup'), confirmLabel: 'Approve',
      body: h('div', null, [h('p', { text: lab ? 'Approve option ' + lab + ' for ' + name + '? Cyndi will use this design for production.' : 'Approve the design for ' + name + '? Cyndi will use this design for production.' }),
        h('p', { class: 'tb-hint', text: 'You can still change it until the first purchase order is placed for ' + (p.name || p.projectNo || 'this project') + '.' })]),
      onConfirm: function () {
        return T.runAction(btns, function () { return T.request('POST', '/api/client/mockups/' + encodeURIComponent(v.id) + '/approve', payload); }).then(function (r) {
          if (r.kind === 'ok') {
            S.advance = { project: String(p.projectNo || ''), from: v.id };
            var all = r.data && r.data.gate2 && r.data.gate2.ok === true;
            load(all ? 'Mockup approved. Every design of this project is now approved.' : 'Mockup approved.');
            return { ok: true };
          }
          if (r.code === 'STALE_VERSION') { showMsg(T.actionMessage(r), 'err', true); return { ok: true }; }
          return { ok: false, message: lockedOrMessage(r, 'approve this mockup') };
        });
      }
    });
  }
  // ---------- designer assets (brand files of the project) ----------
  // A client-uploaded asset is the same row as a mockup design (index.html lists client uploads as mockup rows with a "by" line).
  // Bytes come from GET /api/client/mockup-files/:id?kind=asset.
  function renderAssets(g) {
    var p = g.project || {};
    var box = h('div', { class: 'tb-assets' });
    var assets = objs(g.assets);
    if (!assets.length) box.appendChild(h('p', { class: 'tb-hint', text: 'No brand assets uploaded yet.' }));
    else {
      var rows = assets.map(function (a) {
        var f = { label: a.name || a.label || 'Asset', contentType: a.contentType };
        return I.mockupRow(f, { url: fileUrl(a.id, 'asset'), sub: [[a.by ? 'by ' + a.by : '', T.when(a.at), T.bytes(a.size)].filter(Boolean).join(' · ')] });
      });
      box.appendChild(I.table({ title: 'Your brand assets', head: I.MOCKUP_HEAD, caption: 'Brand assets', rows: rows }));
    }
    if (can('asset.upload') && PROJECT_NO.test(String(p.projectNo || ''))) box.appendChild(uploadControl(p));
    return box;
  }

  function uploadControl(p) {
    var id = 'tbAsset' + String(p.projectNo || '').replace(/[^A-Za-z0-9]/g, '');
    var input = h('input', { type: 'file', id: id, accept: 'image/png,image/jpeg,image/webp' });
    var go = I.button('Upload', 'line', null, { disabled: true });
    var fname = h('div', { class: 'tb-uploadname' });
    var note = h('div', { class: 'tb-msg hidden', role: 'alert' });
    function err(text) { note.textContent = text || ''; note.className = 'tb-msg tb-msg-err' + (text ? '' : ' hidden'); }
    input.addEventListener('change', function () {
      err('');
      var f = input.files && input.files[0];
      fname.textContent = f ? f.name : '';
      go.disabled = true;
      if (!f) return;
      if (ASSET_TYPES.indexOf(f.type) < 0) { err('Only PNG, JPEG or WebP images can be uploaded.'); return; }
      if (f.size > MAX_ASSET) { err('This file is larger than 10 MB. Choose a smaller file.'); return; }
      go.disabled = false;
    });
    go.addEventListener('click', function () {
      var f = input.files && input.files[0];
      if (!f) return;
      var fd = new FormData(); fd.append('file', f);
      T.runAction([go], function () { return T.request('POST', '/api/client/projects/' + encodeURIComponent(p.projectNo) + '/assets', fd); }).then(function (r) {
        if (r.kind === 'ok') { load('Brand asset uploaded.'); return; }
        err(T.actionMessage(r, 'upload files'));
      });
    });
    // Same box as index.html "Upload a mockup you want": div.upload with the file input and the chosen file name, then a .btn.line.small.
    return h('div', { class: 'tb-uploadrow' }, [T.field(id, 'Upload a logo or brand file (PNG, JPEG or WebP, up to 10 MB)', h('div', { class: 'upload' }, [input, fname])), go, note]);
  }

  T.register('mockups', { init: init, show: show, select: select });
  T._mockups = { state: S };
})(typeof window !== 'undefined' ? window : globalThis);
