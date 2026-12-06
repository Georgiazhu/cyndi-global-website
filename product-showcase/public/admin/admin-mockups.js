/*
 * Staff Mockups workspace (project.html, step "Mockups"; phase C of the admin redesign).
 *   Left:  the product queue, grouped Action needed (to prepare, returned, new client comment), Pending client (submitted), Approved, Removed products.
 *   Right: the selected product with its rounds. The round in preparation is editable (options A, B, C side by side, each with a description, images
 *          that can be reordered and removed, an upload field); a submitted round is read only and shows the client's pick and approval.
 *          Under it: the return reason, earlier rounds and the comment thread with images (Cyndi can reply, with images).
 * Server: only the existing admin mockup routes, no new write route:
 *   GET /api/admin/mockups?projectNo=            POST /api/admin/mockups/ensure {projectNo}
 *   POST /api/admin/mockups/:id/options          PUT|DELETE /api/admin/mockup-options/:id
 *   POST /api/admin/mockups/:id/files (multipart) DELETE /api/admin/mockups/:id/files?fileId=
 *   POST /api/admin/mockups/:id/reorder {fileIds, optionId} | {optionIds}
 *   POST /api/admin/mockups/:id/submit           POST /api/admin/mockups/:id/comments (JSON or multipart with images)
 *   GET  /api/admin/mockup-files/:id[?kind=comment]  (images, admin cookie)
 * Every server value goes in with textContent (T.h), never innerHTML. Deep link: &mockup=<id> selects the product, #thread scrolls to the comments.
 *   CyndiAdminMockups.render(panel, detail, { mockup })   .queueGroups(group)  .nextLabel(options)  .pickText(m)  .itemTag(m, confirmed)
 */
(function (global) {
  'use strict';
  var FILE_URL = '/api/admin/mockup-files/';
  var MAX_IMAGES = 12, MAX_DESC = 300, MAX_COMMENT_IMAGES = 10, MAX_COMMENT_BYTES = 25 * 1024 * 1024, MAX_FILE = 10 * 1024 * 1024;
  var FILE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
  var enc = encodeURIComponent;
  function objs(a) { return (Array.isArray(a) ? a : []).filter(function (x) { return x && typeof x === 'object'; }); }
  function num(n) { n = Number(n); return Number.isFinite(n) ? n : 0; }
  function fileUrl(id, kind) { return id == null || id === '' ? '' : FILE_URL + enc(String(id)) + (kind === 'comment' ? '?kind=comment' : ''); }
  function when(iso) { return iso ? String(iso).slice(0, 16).replace('T', ' ') : ''; }

  // ---------- pure helpers (tested without a DOM) ----------
  var STATUS = {
    todo: { text: 'To prepare', tone: 'action' }, returned: { text: 'Returned', tone: 'action' }, submitted: { text: 'Waiting for the client', tone: 'wait' },
    approved: { text: 'Approved', tone: 'done' }, void: { text: 'Removed', tone: 'closed' },
  };
  function statusInfo(status) { return STATUS[status] || { text: String(status || 'Unknown'), tone: 'closed' }; }
  /** The newest comment is a client comment (not a return reason) that Cyndi has not answered yet (the Dashboard card "New client comments" rule). */
  function needsReply(m) {
    if (!m || m.status === 'void') return false;
    var c = objs(m.comments);
    var last = c[c.length - 1];
    return !!last && last.side === 'client' && last.kind !== 'return';
  }
  /** Option label of the next option: A, B, C ... (the server assigns the same label). */
  function nextLabel(options) {
    var n = objs(options).length;
    return n < 26 ? String.fromCharCode(65 + n) : String(n + 1);
  }
  /** Short text of the client's pick or approval. */
  function pickText(m) {
    if (!m) return '';
    var label = m.picked && m.picked.label ? 'option ' + m.picked.label : 'an option';
    if (m.status === 'approved') {
      var d = m.decision || {};
      return 'Approved' + (m.picked ? ': ' + label : '') + (d.by ? ' by ' + d.by : '') + (d.at ? ' on ' + when(d.at) : '');
    }
    if (m.status === 'submitted') {
      if (!m.picked) return 'The client has not picked an option yet';
      return 'Picked, not approved yet: ' + label + (m.picked.by ? ' by ' + m.picked.by : '') + (m.picked.at ? ' on ' + when(m.picked.at) : '');
    }
    return '';
  }
  /** The tag shown under a product in the queue. */
  function itemTag(m, confirmed) {
    if (m.status === 'void') return 'Removed from the selection';
    if (m.status === 'todo') return confirmed ? 'To prepare' : 'Waiting for the Shortlist';
    if (m.status === 'returned') return confirmed ? 'Returned, changes requested' : 'Waiting for the Shortlist';
    if (m.status === 'submitted') return m.picked ? 'Picked' + (m.picked.label ? ' ' + m.picked.label : '') + ', not approved' : 'Awaiting the client\'s pick';
    if (m.status === 'approved') return 'Approved' + (m.picked && m.picked.label ? ' (option ' + m.picked.label + ')' : '');
    return '';
  }
  /**
   * Queue groups of one project group of GET /api/admin/mockups. Order inside a group: oldest first (by id).
   * Action needed: to prepare, returned (only while the Shortlist is confirmed and not reopened, the only time Cyndi can act), and any live product
   * whose newest comment is from the client. Pending client: submitted. Approved. Removed products (collapsed).
   */
  function queueGroups(g) {
    var confirmed = !!(g && g.selectionConfirmed) && !(g && g.selectionOpen);
    var live = objs(g && g.mockups).slice().sort(function (a, b) { return num(a.id) - num(b.id); });
    var out = { action: [], pending: [], approved: [], removed: [] };
    live.forEach(function (m) {
      var item = { id: num(m.id), name: m.productName || m.sku || 'Product', sku: m.sku || '', status: m.status, tag: itemTag(m, confirmed), reply: needsReply(m), mockup: m };
      var acts = confirmed && (m.status === 'todo' || m.status === 'returned');
      if (acts || item.reply) out.action.push(item);
      else if (m.status === 'approved') out.approved.push(item);
      else out.pending.push(item);
    });
    objs(g && g.removed).slice().sort(function (a, b) { return num(a.id) - num(b.id); }).forEach(function (m) {
      out.removed.push({ id: num(m.id), name: m.productName || m.sku || 'Product', sku: m.sku || '', status: 'void', tag: itemTag(m, confirmed), reply: false, mockup: m });
    });
    return [
      { key: 'action', title: 'Action needed', items: out.action },
      { key: 'pending', title: 'Pending client', items: out.pending },
      { key: 'approved', title: 'Approved', items: out.approved },
      { key: 'removed', title: 'Removed products', items: out.removed, collapsed: true },
    ];
  }
  /** The product that opens first: the wanted id when it exists, else the first product of the first non-empty group. */
  function pickSelection(groups, wanted) {
    var all = [];
    groups.forEach(function (gr) { gr.items.forEach(function (i) { all.push(i); }); });
    if (wanted != null && all.some(function (i) { return String(i.id) === String(wanted); })) return num(wanted);
    return all.length ? all[0].id : null;
  }
  var ERR = {
    GATE1_NOT_CONFIRMED: 'The Shortlist is not confirmed yet. The client must confirm it first.',
    NO_FILES: 'Upload at least one image to every option first.',
    MOCKUP_VOID: 'This product is no longer in the selection.',
    WRONG_STATUS: 'This round was already submitted, so it cannot change. Refresh the page.',
    LOCKED: 'This round is already submitted and locked.',
    ALREADY_SUBMITTED: 'This round is already submitted and locked.',
    STALE_VERSION: 'The content changed meanwhile. The page was refreshed, please check and try again.',
  };

  function render(panel, d, opts) {
    var T = global.CyndiTabs;
    var doc = global.document;
    opts = opts || {};
    if (!T || !T.items) { panel.appendChild(doc.createTextNode('The Mockups workspace could not be loaded. Reload the page.')); return null; }
    var h = T.h, I = T.items;
    if (doc.body && doc.body.classList) doc.body.classList.add('tb-admin-page');
    var projectNo = d.project.projectNo;
    var closedPhase = d.project.phase === 'CANCELLED' || d.project.phase === 'COMPLETED';
    var st = { g: null, sel: opts.mockup != null ? num(opts.mockup) : null, seq: 0, comment: {} };
    var live = T.liveRegion();
    var btn = function (label, cls, fn) { return h('button', { type: 'button', class: cls || 'as-btn ghost sm', text: label, onclick: fn }); };
    var top = h('div', { class: 'as-mw-top' });
    var body = h('div', { class: 'as-mw' });
    var queueEl = h('nav', { class: 'as-mw-queue', 'aria-label': 'Products to design' });
    var work = h('section', { class: 'as-mw-work', 'aria-label': 'Selected product' });
    body.appendChild(queueEl); body.appendChild(work);
    panel.appendChild(h('h2', { class: 'as-h2', text: 'Mockups' }));
    panel.appendChild(live.el);
    panel.appendChild(top); panel.appendChild(body);
    var legacy = h('div');
    panel.appendChild(legacy);

    function amsg(r, what) {
      if (r.code && ERR[r.code] && r.code !== 'WRONG_STATUS') return ERR[r.code];
      if (r.code === 'WRONG_STATUS') return r.message || ERR.WRONG_STATUS;
      if (r.message && (r.status === 413 || r.status === 415 || r.status === 429 || r.status === 503 || r.code === 'UNSUPPORTED_FILE_TYPE' || r.code === 'FILE_LIMIT')) return r.message;
      return T.actionMessage(r, what);
    }
    function groupOf(data) { return objs(data && data.groups)[0] || null; }
    function current() {
      var g = st.g;
      if (!g) return null;
      var all = objs(g.mockups).concat(objs(g.removed));
      for (var i = 0; i < all.length; i++) if (num(all[i].id) === st.sel) return all[i];
      return null;
    }
    function setUrl() {
      try {
        if (!global.history || typeof global.history.replaceState !== 'function' || !global.location) return;
        var p = new global.URLSearchParams(String(global.location.search || '').replace(/^\?/, ''));
        p.set('step', 'mockups'); if (st.sel != null) p.set('mockup', String(st.sel));
        global.history.replaceState(null, '', global.location.pathname + '?' + p.toString());
      } catch { /* the address bar is a nicety */ }
    }
    function select(id) { st.sel = num(id); setUrl(); drawQueue(); drawWork(); }

    // ---------- queue ----------
    function drawQueue() {
      T.clear(queueEl);
      var groups = queueGroups(st.g);
      groups.forEach(function (gr) {
        if (!gr.items.length && gr.key !== 'action') return;
        var list = h('ul', { class: 'as-mw-list' });
        gr.items.forEach(function (it) {
          var on = it.id === st.sel;
          var b = h('button', { type: 'button', class: 'as-mw-item' + (on ? ' on' : ''), 'data-mockup': String(it.id), onclick: function () { select(it.id); } }, [
            h('span', { class: 'as-mw-iname', text: it.name }),
            h('span', { class: 'as-mw-itag ' + statusInfo(it.status).tone, text: it.tag }),
            it.reply && it.status !== 'todo' && it.status !== 'returned' ? h('span', { class: 'as-mw-itag action', text: 'New client comment' }) : null,
          ]);
          if (on) b.setAttribute('aria-current', 'true');
          list.appendChild(h('li', null, b));
        });
        if (!gr.items.length) list.appendChild(h('li', { class: 'as-muted as-mw-none', text: 'Nothing to do here' }));
        var title = gr.title + ' (' + gr.items.length + ')';
        if (gr.collapsed) queueEl.appendChild(h('details', { class: 'as-mw-group', 'data-group': gr.key }, [h('summary', { text: title }), list]));
        else queueEl.appendChild(h('div', { class: 'as-mw-group', 'data-group': gr.key }, [h('h3', { class: 'as-mw-gtitle ' + gr.key, text: title }), list]));
      });
    }

    // ---------- toolbar ----------
    function drawTop() {
      T.clear(top);
      var g = st.g;
      var prog = g.progress || {};
      var ensureBtn = btn('Check for new products', 'as-btn ghost sm', function () {
        T.runAction([ensureBtn], function () { return T.request('POST', '/api/admin/mockups/ensure', { projectNo: projectNo }); }).then(function (r) {
          if (r.kind === 'ok') load('Products are up to date.'); else live.say(amsg(r, 'check for new products'), 'err');
        });
      });
      if (closedPhase) ensureBtn.disabled = true;
      top.appendChild(h('div', { class: 'as-mw-bar' }, [h('span', { class: 'as-muted', text: num(prog.ready) + ' of ' + num(prog.total) + ' submitted to the client · ' + num(prog.approved) + ' approved' }), ensureBtn]));
      if (g.selectionOpen) top.appendChild(h('div', { class: 'as-note', text: 'The client reopened the Shortlist. Uploads and submits are paused until it is confirmed again.' }));
      else if (!g.selectionConfirmed) top.appendChild(h('div', { class: 'as-note', text: 'The Shortlist is not confirmed yet. The client must confirm it first.' }));
      else if (g.project && g.project.phase === 'MOCKUP_APPROVED') top.appendChild(h('div', { class: 'as-note ok', text: 'Every design is approved by the client.' }));
      if (g.orderLocked) top.appendChild(h('div', { class: 'as-note', text: 'A purchase order exists, so the client\'s picks and approvals are locked.' }));
    }

    // ---------- images ----------
    function viewerItems(files, name) {
      return files.map(function (f, i) { return { url: fileUrl(f.id), label: (name || 'Design') + (files.length > 1 ? ' (image ' + (i + 1) + ' of ' + files.length + ')' : '') }; });
    }
    function imageGrid(m, o, files, editable, fail) {
      var grid = h('ul', { class: 'as-mw-imgs', 'aria-label': 'Images of option ' + o.label });
      var items = viewerItems(files, m.productName);
      files.forEach(function (f, i) {
        var img = h('img', { src: fileUrl(f.id), alt: (m.productName || 'Design') + ', option ' + o.label + ', image ' + (i + 1), loading: 'lazy' });
        var zoom = h('button', { type: 'button', class: 'as-mw-thumb', 'aria-label': 'View larger: image ' + (i + 1) + ' of option ' + o.label, onclick: function () { if (I.openViewer) I.openViewer(items, i); } }, img);
        var li = h('li', { 'data-file': String(f.id) }, [zoom, i === 0 ? h('span', { class: 'as-mw-main', text: 'Main' }) : null]);
        if (editable) {
          var ids = files.map(function (x) { return x.id; });
          var move = function (dir) {
            var next = ids.slice(); next.splice(i, 1); next.splice(i + dir, 0, f.id);
            act([left, right, rm], function () { return T.request('POST', '/api/admin/mockups/' + enc(m.id) + '/reorder', { fileIds: next, optionId: o.id }); }, 'Image order saved.', 'save the image order', fail);
          };
          var left = btn('◀', 'as-btn ghost xs', function () { move(-1); }); left.setAttribute('aria-label', 'Move image ' + (i + 1) + ' earlier');
          var right = btn('▶', 'as-btn ghost xs', function () { move(1); }); right.setAttribute('aria-label', 'Move image ' + (i + 1) + ' later');
          var rm = btn('Remove', 'as-btn ghost xs', function () {
            act([left, right, rm], function () { return T.request('DELETE', '/api/admin/mockups/' + enc(m.id) + '/files?fileId=' + enc(f.id), undefined); }, 'Image removed.', 'remove the image', fail);
          });
          rm.setAttribute('aria-label', 'Remove image ' + (i + 1) + ' of option ' + o.label);
          if (i === 0) left.disabled = true;
          if (i === files.length - 1) right.disabled = true;
          li.appendChild(h('div', { class: 'as-mw-imgbar' }, [left, right, rm]));
        }
        grid.appendChild(li);
      });
      return grid;
    }
    function uploadBox(m, o, have, fail) {
      var id = 'asUp' + m.id + 'o' + (o ? o.id : 'new');
      var room = MAX_IMAGES - have;
      var file = h('input', { type: 'file', id: id, accept: FILE_TYPES.join(','), multiple: true });
      var up = h('button', { type: 'button', class: 'as-btn ghost sm', text: 'Upload images', disabled: true });
      var chosen = function () { return Array.prototype.slice.call(file.files || []); };
      file.addEventListener('change', function () {
        fail(''); up.disabled = true;
        var list = chosen();
        if (!list.length) return;
        for (var i = 0; i < list.length; i++) {
          if (FILE_TYPES.indexOf(list[i].type) < 0) { fail('Only PNG, JPEG or WebP images can be uploaded.'); return; }
          if (list[i].size > MAX_FILE) { fail('This file is larger than 10 MB.'); return; }
        }
        if (list.length > room) { fail('An option holds up to ' + MAX_IMAGES + ' images (' + have + ' already uploaded).'); return; }
        up.disabled = false;
      });
      up.addEventListener('click', function () {
        var list = chosen();
        if (!list.length || list.length > room) return;
        var done = 0;
        // one request per image, in the order picked; stop at the first failure
        var next = function () {
          var fd = new global.FormData(); fd.append('file', list[done]); fd.append('label', '');
          if (o && o.id != null) fd.append('optionId', String(o.id));
          return T.request('POST', '/api/admin/mockups/' + enc(m.id) + '/files', fd).then(function (r) { if (r.kind === 'ok' && ++done < list.length) return next(); return r; });
        };
        act([up], next, list.length > 1 ? list.length + ' images uploaded.' : 'Image uploaded.', 'upload the images', fail);
      });
      return h('div', { class: 'as-mw-upload' }, [T.field(id, 'Add images (up to ' + MAX_IMAGES + ' per option; PNG, JPEG or WebP, 10 MB each)', file), up]);
    }

    // ---------- options ----------
    function optionCard(m, o, i, list, mode, fail) {
      var editable = mode === 'edit';
      var picked = m.pickedOptionId != null && String(m.pickedOptionId) === String(o.id);
      var card = h('article', { class: 'as-mw-opt' + (picked ? ' picked' : ''), 'data-option': String(o.id == null ? '' : o.id) });
      var files = objs(o.files);
      var marks = [];
      if (picked) marks.push(h('span', { class: 'as-pill ' + (m.status === 'approved' ? 'done' : 'wait'), text: m.status === 'approved' ? 'Approved' : 'Picked by the client' }));
      card.appendChild(h('div', { class: 'as-mw-ohead' }, [h('h4', { text: 'Option ' + o.label }), h('span', { class: 'as-muted', text: files.length + ' / ' + MAX_IMAGES + ' images' }), marks]));
      if (files.length) card.appendChild(imageGrid(m, o, files, editable, fail));
      else card.appendChild(h('p', { class: 'as-muted as-mw-noimg', text: editable ? 'No image yet.' : 'No images.' }));
      if (editable && o.id != null) {
        var did = 'asOd' + o.id;
        var ta = h('textarea', { id: did, maxlength: MAX_DESC, rows: 2 }); ta.value = o.description || '';
        var save = btn('Save description', 'as-btn ghost sm', function () {
          act([save], function () { return T.request('PUT', '/api/admin/mockup-options/' + enc(o.id), { description: ta.value.trim() }); }, 'Description saved.', 'save the description', fail);
        });
        card.appendChild(T.field(did, 'Description for the client (optional, up to ' + MAX_DESC + ' characters)', ta));
        card.appendChild(save);
        card.appendChild(uploadBox(m, o, files.length, fail));
        var ids = list.map(function (x) { return x.id; });
        var moveOpt = function (dir) {
          var next = ids.slice(); next.splice(i, 1); next.splice(i + dir, 0, o.id);
          act([oleft, oright, odel], function () { return T.request('POST', '/api/admin/mockups/' + enc(m.id) + '/reorder', { optionIds: next }); }, 'Order of the options saved.', 'save the order of the options', fail);
        };
        var oleft = btn('Move left', 'as-btn ghost sm', function () { moveOpt(-1); });
        var oright = btn('Move right', 'as-btn ghost sm', function () { moveOpt(1); });
        var odel = btn('Delete option', 'as-btn ghost sm', function () {
          T.openModal({ title: 'Delete option ' + o.label, confirmLabel: 'Delete', body: h('p', { text: 'Delete option ' + o.label + ' and its images? This cannot be undone.' }),
            onConfirm: function () {
              return T.runAction([oleft, oright, odel], function () { return T.request('DELETE', '/api/admin/mockup-options/' + enc(o.id), undefined); }).then(function (r) {
                if (r.kind === 'ok') { load('Option ' + o.label + ' deleted.'); return { ok: true }; }
                return { ok: false, message: amsg(r, 'delete the option') };
              });
            } });
        });
        if (i === 0) oleft.disabled = true;
        if (i === list.length - 1) oright.disabled = true;
        card.appendChild(h('div', { class: 'as-mw-oacts' }, [oleft, oright, odel]));
      } else if (o.description) card.appendChild(h('p', { class: 'as-mw-desc', text: o.description }));
      return card;
    }
    function optionRow(m, opts2, mode, fail) {
      var row = h('div', { class: 'as-mw-opts' });
      opts2.forEach(function (o, i) { row.appendChild(optionCard(m, o, i, opts2, mode, fail)); });
      return row;
    }

    // ---------- the round in preparation ----------
    function roundEditor(m, fail) {
      var prep = Array.isArray(m.preparing) ? objs(m.preparing) : [];
      var box = h('div', { class: 'as-mw-round' });
      var round = num(m.round) + 1;
      box.appendChild(h('h3', { class: 'as-h3', text: 'Round ' + round + ' in preparation' }));
      box.appendChild(h('p', { class: 'as-muted', text: 'The client cannot see these images until you submit the round. Up to ' + MAX_IMAGES + ' images per option; the first image is the main image.' }));
      if (prep.length) box.appendChild(optionRow(m, prep, 'edit', fail));
      else box.appendChild(uploadBox(m, null, 0, fail));
      var add = btn('Add option ' + nextLabel(prep), 'as-btn ghost sm', function () {
        act([add], function () { return T.request('POST', '/api/admin/mockups/' + enc(m.id) + '/options', { description: '' }); }, 'Option added.', 'add the option', fail);
      });
      var submit = h('button', { type: 'button', class: 'as-btn', text: 'Submit round ' + round + ' to the client' });
      var empty = prep.filter(function (o) { return !objs(o.files).length; });
      if (!prep.length) { submit.disabled = true; submit.setAttribute('title', 'Upload at least one image first.'); }
      else if (empty.length) { submit.disabled = true; submit.setAttribute('title', 'Option ' + empty[0].label + ' has no image yet.'); }
      var n = prep.length;
      submit.addEventListener('click', function () {
        T.openModal({ title: 'Submit round ' + round + ' to the client', confirmLabel: 'Submit',
          body: h('p', { text: 'Submit ' + (n > 1 ? 'these ' + n + ' options' : 'these images') + ' for ' + (m.productName || 'this product') + '? The client sees them straight away, no e-mail is sent, and the images are locked.' + (n > 1 ? ' The client picks one option.' : '') + ' To change them later you need a new round.' }),
          onConfirm: function () {
            return T.runAction([add, submit], function () { return T.request('POST', '/api/admin/mockups/' + enc(m.id) + '/submit', {}); }).then(function (r) {
              if (r.kind === 'ok') { load('Round ' + round + ' submitted to the client.'); return { ok: true }; }
              return { ok: false, message: amsg(r, 'submit this round') };
            });
          } });
      });
      box.appendChild(h('div', { class: 'as-mw-oacts' }, [add, submit]));
      return box;
    }

    // ---------- thread ----------
    function thread(m, confirmed, fail) {
      var comments = objs(m.comments);
      var box = h('section', { class: 'as-mw-thread', id: 'thread', 'aria-label': 'Comments' }, h('h3', { class: 'as-h3', text: 'Comments (' + comments.length + ')' }));
      var ul = h('ul', { class: 'as-mw-comments' });
      comments.forEach(function (c) {
        var cy = String(c.side || '').toLowerCase() === 'cyndi';
        ul.appendChild(h('li', { class: cy ? 'cyndi' : 'client' }, [
          h('div', { class: 'as-mw-who' }, [h('b', { text: c.author || (cy ? 'Cyndi' : 'Client') }), h('span', { class: 'as-tag', text: cy ? 'Cyndi' : 'Client' }),
            c.kind === 'return' ? h('span', { class: 'as-pill action', text: 'Changes requested' }) : null, c.at ? h('span', { class: 'as-muted', text: when(c.at) }) : null]),
          h('div', { class: 'as-mw-body', text: c.body || '' }),
          I.commentImages(c.images, function (id) { return fileUrl(id, 'comment'); }),
        ]));
      });
      if (comments.length) box.appendChild(ul); else box.appendChild(h('p', { class: 'as-muted', text: 'No comments yet.' }));
      if (m.status !== 'void' && confirmed) {
        var id = 'asAc' + m.id;
        var ta = h('textarea', { id: id, maxlength: 2000, rows: 2 });
        ta.value = st.comment[m.id] || '';
        var pick = I.imagePicker({ max: MAX_COMMENT_IMAGES, id: id + 'i', label: 'Attach images to the comment', maxTotal: MAX_COMMENT_BYTES });
        var post = h('button', { type: 'button', class: 'as-btn ghost sm', text: 'Post comment', disabled: !ta.value.trim() });
        ta.addEventListener('input', function () { st.comment[m.id] = ta.value; post.disabled = !ta.value.trim(); });
        post.addEventListener('click', function () {
          var text = ta.value.trim();
          if (!text) return;
          var files = pick.files();
          var payload = text ? { body: text } : {};
          if (files.length) { var fd = new global.FormData(); fd.append('body', text); files.forEach(function (x) { fd.append('images', x); }); payload = fd; }
          act([post], function () { return T.request('POST', '/api/admin/mockups/' + enc(m.id) + '/comments', payload); }, 'Comment posted.', 'post the comment', fail, function () { delete st.comment[m.id]; });
        });
        box.appendChild(h('div', { class: 'as-mw-reply' }, [T.field(id, 'Reply to the client (they see it in their Portal)', ta), pick.el, post]));
      }
      return box;
    }

    // ---------- the selected product ----------
    function drawWork() {
      T.clear(work);
      var m = current();
      var g = st.g;
      if (!m) { work.appendChild(h('div', { class: 'as-empty' }, g && queueGroups(g).every(function (x) { return !x.items.length; }) ? 'No products yet. Once the client confirms the Shortlist, each product appears here to prepare.' : 'Choose a product on the left.')); return; }
      var confirmed = !!g.selectionConfirmed && !g.selectionOpen;
      var info = statusInfo(m.status);
      var err = h('div', { class: 'as-note err', role: 'alert', hidden: true });
      function fail(t) { err.textContent = t || ''; err.hidden = !t; }
      var note = objs(m.lines).map(function (l) { return l.note ? l.note : ''; }).filter(function (t) { return t.trim(); }).join('; ');
      var open = m.status === 'todo' || m.status === 'returned';
      work.appendChild(h('div', { class: 'as-mw-head' }, [
        I.productHead(m, note ? 'Client note on the Shortlist: ' + note : ''),
        h('div', { class: 'as-mw-state' }, [h('span', { class: 'as-pill ' + info.tone, text: info.text }), h('span', { class: 'as-muted', text: open ? 'Next: round ' + (num(m.round) + 1) : 'Round ' + num(m.round) }), m.updatedAt ? h('span', { class: 'as-muted', text: 'Updated ' + when(m.updatedAt) }) : null]),
      ]));
      if (m.linesChanged && (m.status === 'submitted' || m.status === 'approved')) work.appendChild(h('div', { class: 'as-note', text: 'The client changed the Shortlist note of this product after this round was submitted.' }));
      if (m.status === 'returned') {
        var dec = I.decision(m, { commentUrl: function (id) { return fileUrl(id, 'comment'); } });
        var why = h('div', { class: 'as-mw-return' }, [h('b', { text: 'Changes requested by the client' }), dec ? dec : h('p', { text: 'No reason was given.' })]);
        work.appendChild(why);
      }
      var pt = pickText(m);
      if (pt) work.appendChild(h('p', { class: 'as-mw-pick ' + (m.status === 'approved' ? 'done' : (m.picked ? 'wait' : '')), text: pt }));
      work.appendChild(err);
      if (m.status === 'void') work.appendChild(h('p', { class: 'as-muted', text: 'This product is no longer in the selection, so nothing can change. Earlier rounds stay visible.' }));
      else if (open && confirmed) work.appendChild(roundEditor(m, fail));
      else if (open) work.appendChild(h('div', { class: 'as-note', text: 'Upload and submit are paused until the client confirms the Shortlist.' }));
      var sent = objs(m.options);
      if (sent.length) {
        var asSent = optionRow(m, sent, 'read', fail);
        if (open) work.appendChild(h('details', { class: 'as-mw-earlier' }, [h('summary', { text: 'Round ' + num(m.round) + ' as sent (returned)' }), asSent]));
        else work.appendChild(h('div', { class: 'as-mw-round sent' }, [h('h3', { class: 'as-h3', text: 'Round ' + num(m.round) + ' sent to the client' }), asSent]));
      }
      var earlier = objs(m.earlierRounds);
      if (earlier.length) {
        var ed = h('details', { class: 'as-mw-earlier' }, h('summary', { text: 'Earlier rounds (' + earlier.length + ')' }));
        earlier.forEach(function (er) { ed.appendChild(h('h4', { class: 'as-h4', text: 'Round ' + num(er.round) })); ed.appendChild(optionRow({ id: m.id, productName: m.productName, pickedOptionId: null, status: 'submitted' }, objs(er.options), 'read', fail)); });
        work.appendChild(ed);
      }
      work.appendChild(thread(m, confirmed, fail));
      if (global.location && String(global.location.hash || '') === '#thread' && !st.scrolled) {
        st.scrolled = true;
        var tEl = work.querySelector('#thread');
        if (tEl && typeof tEl.scrollIntoView === 'function') tEl.scrollIntoView();
      }
    }

    // ---------- load and act ----------
    function act(buttons, call, okText, what, onFail, onOk) {
      return T.runAction(buttons, call).then(function (r) {
        if (r.kind === 'ok') { if (onOk) onOk(); return load(okText); }
        var msg = amsg(r, what);
        live.say(msg, 'err');
        if (onFail) onFail(msg);
        if (r.code === 'STALE_VERSION' || r.code === 'WRONG_STATUS') load();
        return r;
      });
    }
    function draw() {
      var groups = queueGroups(st.g);
      st.sel = pickSelection(groups, st.sel);
      drawTop(); drawQueue(); drawWork();
      T.clear(legacy);
      var old = objs(d.legacyDesigns);
      if (old.length) {
        var tbody = h('div', { class: 'as-mw-legacy' }, old.map(function (x) {
          var link = x.kind === 'pdf' && x.pdfUrl ? h('a', { href: x.pdfUrl, target: '_blank', rel: 'noopener', text: 'PDF' }) : (x.image ? h('img', { src: x.image, alt: x.label || 'Earlier design', loading: 'lazy' }) : null);
          return h('div', { class: 'as-mw-leg' }, [link, h('span', { text: (x.label || 'Design') + (x.sku ? ' (SKU ' + x.sku + ')' : '') })]);
        }));
        legacy.appendChild(h('details', { class: 'as-card as-mw-old' }, [h('summary', { text: 'Earlier designs (read-only, ' + old.length + ')' }), tbody]));
      }
    }
    function load(flash) {
      var mine = ++st.seq;
      if (!st.g) { T.clear(work); work.appendChild(T.skeleton(2)); }
      return T.request('GET', '/api/admin/mockups?projectNo=' + enc(projectNo)).then(function (r) {
        if (mine !== st.seq) return r;
        if (r.kind === 'auth') { T.goLogin(); return r; }
        if (r.kind !== 'ok') {
          if (st.g) { live.say('Could not refresh the list. The last good data stays on screen.', 'err'); return r; }
          T.clear(work); work.appendChild(T.stateBox(r.kind === 'notfound' ? 'unavailable' : r.kind, { onRetry: function () { load(); } }));
          return r;
        }
        var g = groupOf(r.data);
        if (!g) { T.clear(top); T.clear(queueEl); T.clear(work); work.appendChild(T.emptyBox('No mockups', 'This project has no mockups yet.')); return r; }
        st.g = g;
        draw();
        if (typeof flash === 'string') live.say(flash, 'ok');
        return r;
      });
    }
    load();
    return { state: st, load: load, select: select };
  }
  global.CyndiAdminMockups = { render: render, queueGroups: queueGroups, pickSelection: pickSelection, nextLabel: nextLabel, pickText: pickText, itemTag: itemTag, needsReply: needsReply, statusInfo: statusInfo, fileUrl: fileUrl, ERR: ERR };
})(typeof window !== 'undefined' ? window : globalThis);
