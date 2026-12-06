/*
 * Brief step of the staff project page: a read view of the project fields and an Edit form.
 *   CyndiAdminBrief.render(holder, data, { call, onSaved })   data = the GET /api/admin/projects/:no payload
 *   CyndiAdminBrief.diffPatch(original, form)                 only the keys that changed (the PATCH body)
 * Saves with PATCH /api/admin/projects/:no and sends ONLY the changed keys. A 400 puts the server's field message under that field.
 * Every server value goes in with textContent or an attribute, never innerHTML. Editable in every phase; read only without a client.
 */
(function (global) {
  'use strict';
  var FIELDS = [
    ['title', 'Project title', 'text', 160], ['brief', 'Brief', 'textarea', 2000], ['deliveryCity', 'Delivery city', 'text', 120],
    ['qtyEstimate', 'Expected quantity', 'number', 0], ['neededBy', 'Needed by (delivery target)', 'date', 0], ['budgetNote', 'Budget note', 'text', 200],
  ];
  var MAX_CATEGORIES = 10;
  function el(tag, attrs, kids) { return global.CyndiAdminSteps.el(tag, attrs, kids); }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function sameList(a, b) { return a.length === b.length && a.every(function (x, i) { return x === b[i]; }); }

  /** original = data.project; form = { title, brief, deliveryCity, qtyEstimate (string), neededBy (string), budgetNote, categories: [ids] }. */
  function diffPatch(original, form) {
    var o = original || {};
    var patch = {};
    ['title', 'brief', 'deliveryCity', 'budgetNote'].forEach(function (k) {
      var now = String(form[k] == null ? '' : form[k]).trim();
      if (now !== String(o[k] == null ? '' : o[k])) patch[k] = now;
    });
    var q = String(form.qtyEstimate == null ? '' : form.qtyEstimate).trim();
    var qNow = q === '' ? null : Number(q);
    if (qNow !== (o.qtyEstimate == null ? null : Number(o.qtyEstimate))) patch.qtyEstimate = qNow;
    var d = String(form.neededBy == null ? '' : form.neededBy).trim();
    var dNow = d === '' ? null : d;
    if (dNow !== (o.neededBy || null)) patch.neededBy = dNow;
    var cats = (form.categories || []).slice();
    var oCats = (o.categories || []).map(function (c) { return c.id; });
    if (!sameList(cats.slice().sort(), oCats.slice().sort())) patch.categories = cats;
    return patch;
  }

  function readView(p) {
    var rows = [
      ['Project title', p.title], ['Brief', p.brief || 'No brief yet'], ['Categories', p.categories.length ? p.categories.map(function (c) { return c.name || c.id; }).join(', ') : 'None'],
      ['Expected quantity', p.qtyEstimate == null ? 'Not set' : String(p.qtyEstimate)], ['Needed by', p.neededBy || 'Not set'], ['Budget note', p.budgetNote || 'None'],
      ['Delivery city', p.deliveryCity || 'Not set'], ['Created', (p.createdBy ? 'by ' + p.createdBy + ' ' : '') + 'on ' + String(p.createdAt || '').slice(0, 10)],
    ];
    var dl = el('dl', { class: 'as-dl' });
    rows.forEach(function (r) { dl.appendChild(el('dt', null, r[0])); dl.appendChild(el('dd', { class: r[0] === 'Brief' ? 'as-pre' : null }, String(r[1]))); });
    return dl;
  }

  function render(holder, data, opts) {
    opts = opts || {};
    var p = data.project;
    var readOnly = !!(data.actions && data.actions.readOnly);
    clear(holder);
    var live = el('p', { class: 'as-live', role: 'status', 'aria-live': 'polite' });
    var head = el('div', { class: 'as-panel-head' }, [el('h2', { class: 'as-h2' }, 'Brief'), el('p', { class: 'as-lead' }, 'What the client asked for. Editable in every phase.')]);
    var body = el('div');
    holder.appendChild(head); holder.appendChild(live); holder.appendChild(body);
    var editBtn = readOnly ? null : el('button', { type: 'button', class: 'as-btn ghost' }, 'Edit brief');
    if (readOnly) head.appendChild(el('p', { class: 'as-note' }, 'This project has no client, so its brief cannot be edited.'));
    function show() {
      clear(body);
      body.appendChild(readView(p));
      if (editBtn) body.appendChild(el('div', { class: 'as-actions' }, editBtn));
    }
    function edit() {
      clear(body); live.textContent = '';
      var form = el('form', { class: 'as-form', novalidate: 'novalidate' });
      var inputs = {}, errs = {};
      FIELDS.forEach(function (f) {
        var id = 'br-' + f[0];
        var input = f[2] === 'textarea' ? el('textarea', { id: id, rows: '5', maxlength: String(f[3]) }) : el('input', { id: id, type: f[2], maxlength: f[3] ? String(f[3]) : null, min: f[2] === 'number' ? '1' : null, max: f[2] === 'number' ? '1000000' : null });
        var cur = p[f[0]];
        input.value = cur == null ? '' : String(cur);
        var err = el('div', { class: 'as-ferr', id: id + '-err', role: 'alert' }); err.hidden = true;
        input.setAttribute('aria-describedby', id + '-err');
        inputs[f[0]] = input; errs[f[0]] = err;
        form.appendChild(el('div', { class: 'as-field' }, [el('label', { for: id }, f[1]), input, err]));
      });
      var catBoxes = [];
      if ((data.categoryOptions || []).length) {
        var chosen = {};
        p.categories.forEach(function (c) { chosen[c.id] = true; });
        var set = el('fieldset', { class: 'as-field as-cats' }, [el('legend', null, 'Categories (up to ' + MAX_CATEGORIES + ')')]);
        data.categoryOptions.forEach(function (c, i) {
          var cb = el('input', { type: 'checkbox', id: 'br-cat-' + i, value: String(c.id) });
          cb.value = String(c.id);
          cb.checked = !!chosen[c.id];
          catBoxes.push(cb);
          set.appendChild(el('label', { class: 'as-check', for: 'br-cat-' + i }, [cb, c.name || String(c.id)]));
        });
        var cerr = el('div', { class: 'as-ferr', role: 'alert' }); cerr.hidden = true;
        errs.categories = cerr; set.appendChild(cerr);
        form.appendChild(set);
      }
      var save = el('button', { type: 'submit', class: 'as-btn' }, 'Save changes');
      var cancel = el('button', { type: 'button', class: 'as-btn ghost' }, 'Cancel');
      form.appendChild(el('div', { class: 'as-actions' }, [save, cancel]));
      body.appendChild(form);
      if (inputs.title.focus) inputs.title.focus();
      cancel.addEventListener('click', show);
      form.addEventListener('submit', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        Object.keys(errs).forEach(function (k) { errs[k].hidden = true; errs[k].textContent = ''; });
        var values = {};
        FIELDS.forEach(function (f) { values[f[0]] = inputs[f[0]].value; });
        values.categories = catBoxes.length ? catBoxes.filter(function (c) { return c.checked; }).map(function (c) { return c.value; }) : (p.categories || []).map(function (c) { return c.id; });
        var patch = diffPatch(p, values);
        if (!Object.keys(patch).length) { live.textContent = 'Nothing changed.'; show(); return; }
        save.disabled = true; cancel.disabled = true; live.textContent = 'Saving…';
        opts.call('PATCH', '/api/admin/projects/' + encodeURIComponent(p.projectNo), patch).then(function (r) {
          save.disabled = false; cancel.disabled = false;
          if (r.ok) { live.textContent = 'Brief saved.'; if (opts.onSaved) opts.onSaved(Object.keys(patch)); return; }
          if (r.status === 401 && global.AdminAuth && global.AdminAuth.requireLogin) { global.AdminAuth.requireLogin(); return; }
          var d = r.data || {};
          var field = typeof d.field === 'string' && errs[d.field] ? d.field : null;
          var msg = d.error || 'The brief could not be saved. Nothing was changed.';
          if (field) { errs[field].textContent = msg; errs[field].hidden = false; var fi = inputs[field]; if (fi && fi.focus) fi.focus(); live.textContent = 'Please check the highlighted field.'; }
          else live.textContent = msg;
        });
      });
    }
    if (editBtn) editBtn.addEventListener('click', edit);
    show();
  }
  global.CyndiAdminBrief = { render: render, diffPatch: diffPatch, FIELDS: FIELDS };
})(typeof window !== 'undefined' ? window : globalThis);
