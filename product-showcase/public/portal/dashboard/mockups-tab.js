/*
 * Portal "Mockups" tab (steps 4-5, Gate 2). Wired to the real endpoints (phase P3):
 *   GET  /api/client/mockups?projectNo=&status=            one group per project: { project, selectionConfirmed, selectionOpen, progress:{ready,total},
 *                                                          mockups (ONE card per product, each with image = product thumbnail and latestFile = the latest design), removed, assets }, counts.toReview (approvers only)
 *   GET  /api/client/mockup-files/:id[?kind=asset]         image bytes, signed-in route only (never /api/media)
 *   POST /api/client/mockups/:id/approve  { round, contentHash }          (mockup.approve; 409 STALE_VERSION when the design or selection moved on)
 *   POST /api/client/mockups/:id/return   { round, reason, contentHash }  reason required, <= 600 chars (mockup.approve); multipart with up to 3 `images` when the client attaches pictures
 *   POST /api/client/mockups/:id/comments { body }                        (mockup.comment); multipart with up to 3 `images` when the client attaches pictures
 *   GET  /api/client/mockup-files/:id?kind=comment         an image of a comment or return reason (same company only)
 *   POST /api/client/projects/:no/assets  multipart field "file"          (asset.upload; PNG/JPEG/WebP, 10 MB)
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
  var MAX_ASSET = 10 * 1024 * 1024, MAX_REASON = 600, MAX_COMMENT = 2000, MAX_IMAGES = 3;
  var FILE_ROUTE = '/api/client/mockup-files/';

  var S = { ctx: null, caps: null, ui: null, loaded: false, lastLoad: 0, seq: 0, project: '', status: '', known: {}, drafts: {}, cOpen: {} };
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
    var prog = g.progress || {};
    var ready = num(prog.ready), total = num(prog.total);
    var cards = objs(g.mockups).sort(function (a, b) { return num(a.id) - num(b.id); });
    var removed = objs(g.removed);
    var confirmed = g.selectionConfirmed === true;
    var summary = h('summary', null, [
      h('h3', { text: p.name || p.projectNo || 'Project' }),
      h('span', { class: 'tb-sub', text: p.projectNo || '' }),
      p.phase ? h('span', { class: 'tb-chip tb-chip-muted', text: phaseLabel(p.phase) }) : null
    ]);
    var body = h('div', { class: 'tb-group-body' });
    var link = function (text) { return can('shortlist.view') && PROJECT_NO.test(String(p.projectNo || '')) ? h('a', { class: 'tb-link', href: '#shortlist?project=' + encodeURIComponent(p.projectNo), text: text }) : null; };
    if (g.selectionOpen) {
      body.appendChild(h('div', { class: 'tb-banner tb-banner-wait' }, [h('span', { text: 'Shortlist reopened. Changes apply when it is confirmed again. ' }), link('Go to Shortlist')]));
    }
    if (confirmed || g.selectionOpen) {
      if (p.phase === 'MOCKUP_APPROVED') body.appendChild(h('div', { class: 'tb-banner tb-banner-confirmed', role: 'status', text: 'All designs of this project are approved.' }));
      else if (total > 0 && ready < total) body.appendChild(h('div', { class: 'tb-banner tb-banner-muted tb-progress', role: 'status', text: 'Cyndi is preparing your designs (' + ready + ' of ' + total + ' ready)' }));
      else if (total > 0) body.appendChild(h('div', { class: 'tb-banner tb-banner-muted tb-progress', role: 'status', text: 'All ' + total + (total === 1 ? ' design is' : ' designs are') + ' ready for your review.' }));
    }
    var list = h('div', { class: 'tb-vers' });
    cards.forEach(function (v) { list.appendChild(renderCard(g, v, false)); });
    if (list.firstChild) body.appendChild(list);
    else if (confirmed && !S.status) body.appendChild(T.emptyBox('No design submitted yet', 'Cyndi is working on your designs. They appear here as soon as the first one is ready.'));
    if (removed.length) {
      var hist = h('details', { class: 'tb-history', open: S.status === 'void' }, h('summary', { text: 'No longer in your selection (' + removed.length + ')' }));
      var hl = h('div', { class: 'tb-vers' });
      removed.forEach(function (v) { hl.appendChild(renderCard(g, v, true)); });
      hist.appendChild(hl); body.appendChild(hist);
    }
    body.appendChild(renderAssets(g));
    return h('details', { class: 'tb-group', open: true }, [summary, body]);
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

  function linesText(lines) {
    return objs(lines).map(function (l) { return [l.colorName, l.size].filter(Boolean).join(' ') + (l.qty != null ? ' × ' + l.qty : ''); }).filter(function (t) { return t.trim(); }).join('; ');
  }

  // ---------- one card per product ----------
  function renderCard(g, v, readOnly) {
    var canAct = g.selectionConfirmed === true && !readOnly && v.status !== 'todo' && v.status !== 'returned';
    // todo / returned: the client has done their part and waits for Cyndi (greyed, read-only; one shared class)
    var waitText = readOnly ? '' : T.mockupWaitingText(v.status);
    var card = h('div', { class: 'tb-vcard tb-product' + (v.status === 'submitted' ? ' tb-latest' : '') + (waitText ? ' ' + T.WAITING_CLASS : ''), 'data-mockup': String(v.id == null ? '' : v.id) });
    card.appendChild(I.cardHead(v, { selection: linesText(v.lines), roundText: num(v.round) > 0 ? 'Round ' + num(v.round) : '', when: v.updatedAt || v.submittedAt }));
    var right = h('div', { class: 'tb-vstack' });
    var left = I.latestDesign(v, { fileUrl: function (id) { return fileUrl(id); } });
    if (v.linesChanged && !readOnly) right.appendChild(h('div', { class: 'tb-banner tb-banner-muted', text: 'The colours, sizes or quantities of this product changed after the design was submitted.' }));
    if (readOnly) right.appendChild(h('p', { class: 'tb-hint', text: 'This product is no longer in your selection. The design is kept for reference.' }));

    if (waitText) right.appendChild(h('p', { class: 'tb-waiting-label', role: 'status', text: waitText }));
    var dec = I.decision(v, { commentUrl: commentUrl });
    if (dec) right.appendChild(dec);

    var msg = h('div', { class: 'tb-msg hidden', role: 'alert' });
    function showMsg(text, kind, withRefresh) {
      T.clear(msg); msg.className = 'tb-msg tb-msg-' + (kind || 'err');
      msg.setAttribute('role', kind === 'ok' ? 'status' : 'alert');
      msg.appendChild(h('span', { text: text }));
      if (withRefresh) msg.appendChild(h('button', { type: 'button', class: 'btn line small', text: 'Refresh', onclick: function () { load(); } }));
      T.show(msg, true);
    }
    right.appendChild(msg);

    if (v.status === 'submitted' && !readOnly) {
      if (can('mockup.approve') && canAct) {
        var approve = I.button('Approve', '');
        var ret = I.button('Return with reason', 'gray');
        approve.addEventListener('click', function () { approveDialog(g, v, [approve, ret], showMsg); });
        ret.addEventListener('click', function () { returnDialog(g, v, [approve, ret], showMsg); });
        right.appendChild(h('div', { class: 'footbar' }, [approve, ret]));
      } else if (can('mockup.approve')) {
        right.appendChild(h('p', { class: 'tb-hint', text: 'Approving is paused until you confirm your selection again.' }));
      } else if (S.caps.known) {
        right.appendChild(h('p', { class: 'tb-hint', text: 'Waiting for approval by your company admin.' }));
      }
    } else if (v.status === 'returned' && !readOnly) {
      right.appendChild(h('p', { class: 'tb-hint', text: 'Returned to Cyndi. A new round will appear here when Cyndi submits it.' }));
    }
    if (waitText) right.appendChild(h('p', { class: 'tb-hint tb-waiting-note', text: 'Comments are paused while Cyndi works on this design. Earlier comments stay below.' }));
    card.appendChild(I.cardBody(left, right));
    // only the latest set is shown (the gallery above): one mockup per product, no history of older rounds (D32)
    card.appendChild(renderThread(v, showMsg, canAct));
    return card;
  }

  function renderThread(v, showMsg, allowComment) {
    var wrap = h('div');
    var comments = objs(v.comments);
    var ul = h('ul', { class: 'tb-thread' });
    comments.forEach(function (c) {
      var cyndi = String(c.side || c.author_type || '').toLowerCase() === 'cyndi';
      ul.appendChild(h('li', null, [
        h('div', { class: 'tb-who' }, [h('b', { text: c.author || (cyndi ? 'Cyndi' : 'Client') }), h('span', { class: 'tb-side ' + (cyndi ? 'tb-side-cyndi' : 'tb-side-client'), text: cyndi ? 'Cyndi' : 'Client' }), c.kind === 'return' ? h('span', { class: 'tb-side tb-side-return', text: 'Returned' }) : null, c.at ? h('span', { text: T.when(c.at) }) : null]),
        h('div', { class: 'tb-body', text: c.body || '' }),
        I.commentImages(c.images, commentUrl)
      ]));
    });
    if (ul.firstChild) wrap.appendChild(ul);
    else if (comments.length === 0) wrap.appendChild(h('p', { class: 'tb-hint', text: 'No comments yet.' }));
    // Comments live only here (Shortlist has none). Read-only roles and removed products get no box at all.
    if (can('mockup.comment') && allowComment) {
      var id = 'tbCm' + String(v.id == null ? '' : v.id).replace(/[^A-Za-z0-9_-]/g, '');
      var ta = h('textarea', { id: id, maxlength: MAX_COMMENT, rows: 2 });
      var post = h('button', { type: 'button', class: 'btn line small', text: 'Post comment', disabled: true });
      ta.addEventListener('input', function () { post.disabled = !ta.value.trim(); });
      var pick = I.imagePicker({ max: MAX_IMAGES, id: id + 'i', label: 'Attach images to the comment' });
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
    if (!comments.length && !wrap.firstChild) return wrap;
    return I.commentsBlock(comments.length, [wrap], S.cOpen, String(v.id));
  }

  // ---------- Gate 2 dialogs ----------
  // approve { round, contentHash }; return { round, reason, contentHash }. The round and the fingerprint come from the card the user is looking at,
  // so a design that changed in the meantime is refused by the server (STALE_VERSION) instead of being approved blind.
  function approveDialog(g, v, btns, showMsg) {
    var p = g.project || {};
    T.openModal({
      title: 'Approve ' + (v.productName || 'mockup'), confirmLabel: 'Approve',
      body: h('div', null, [h('p', { text: 'Approve the design of ' + (v.productName || 'this product') + ' (round ' + num(v.round) + ') for ' + (p.name || p.projectNo) + '?' }), h('p', { class: 'tb-hint', text: 'If you reopen the selection afterwards, this approval becomes outdated.' })]),
      onConfirm: function () {
        return T.runAction(btns, function () { return T.request('POST', '/api/client/mockups/' + encodeURIComponent(v.id) + '/approve', { round: v.round, contentHash: v.contentHash }); }).then(function (r) {
          if (r.kind === 'ok') {
            var all = r.data && r.data.gate2 && r.data.gate2.ok === true;
            load(all ? 'Mockup approved. Every design of this project is now approved.' : 'Mockup approved.');
            return { ok: true };
          }
          if (r.code === 'STALE_VERSION') { showMsg(T.actionMessage(r), 'err', true); return { ok: true }; }
          return { ok: false, message: T.actionMessage(r, 'approve this mockup') };
        });
      }
    });
  }
  function returnDialog(g, v, btns, showMsg) {
    var ta = h('textarea', { id: 'tbReturnReason', maxlength: MAX_REASON, rows: 4, 'aria-required': 'true' });
    var count = h('div', { class: 'tb-hint', text: '0 / ' + MAX_REASON });
    var pick = I.imagePicker({ max: MAX_IMAGES, id: 'tbReturnImages', label: 'Attach images to the return reason' });
    ta.addEventListener('input', function () { count.textContent = ta.value.length + ' / ' + MAX_REASON; });
    T.openModal({
      title: 'Return ' + (v.productName || 'mockup'), confirmLabel: 'Return to Cyndi', focus: ta,
      body: h('div', null, [h('p', { text: 'Tell Cyndi what to change. A reason is required. You can add up to 3 pictures that show the change.' }), T.field('tbReturnReason', 'Reason', ta), count, pick.el]),
      onConfirm: function () {
        var reason = ta.value.trim();
        if (!reason) { ta.setAttribute('aria-invalid', 'true'); return { ok: false, message: 'Enter a reason for returning this mockup.' }; }
        if (reason.length > MAX_REASON) return { ok: false, message: 'The reason can be at most ' + MAX_REASON + ' characters.' };
        return T.runAction(btns, function () { return T.request('POST', '/api/client/mockups/' + encodeURIComponent(v.id) + '/return', withImages({ round: v.round, reason: reason, contentHash: v.contentHash }, pick.files())); }).then(function (r) {
          if (r.kind === 'ok') { load('Mockup returned to Cyndi.'); return { ok: true }; }
          if (r.code === 'STALE_VERSION') { showMsg(T.actionMessage(r), 'err', true); return { ok: true }; }
          return { ok: false, message: T.actionMessage(r, 'return this mockup') };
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
