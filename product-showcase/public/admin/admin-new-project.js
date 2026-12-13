/*
 * "New project" drawer of the Projects list. Staff pick the client account the project belongs to, give a title and the brief fields.
 *   CyndiAdminNewProject.open({ onCreated(projectNo) })
 *   GET  /api/admin/projects                         (heavy: loaded only when the drawer opens) -> customers[] with their company
 *   POST /api/admin/projects { action: 'createProject', customerId, title, brief, deliveryCity, qtyEstimate, neededBy, budgetNote }
 * Product categories are set afterwards on the Brief step (that page loads the company's categories cheaply).
 * Server values go in with textContent or an attribute, never innerHTML.
 *   CyndiAdminNewProject.buildBody(values) builds the POST body (empty optional fields are left out).
 */
(function (global) {
  'use strict';
  var doc = global.document;
  function el(tag, attrs, kids) { return global.CyndiAdminSteps.el(tag, attrs, kids); }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function call(method, url, body) {
    var init = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
    if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    return global.fetch(url, init).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) { return { status: r.status, ok: r.ok, data: d }; });
    }, function () { return { status: 0, ok: false, data: null }; });
  }
  function buildBody(v) {
    var out = { action: 'createProject', customerId: Number(v.customerId), title: String(v.title || '').trim() };
    ['brief', 'deliveryCity', 'budgetNote'].forEach(function (k) { var t = String(v[k] || '').trim(); if (t) out[k] = t; });
    var q = String(v.qtyEstimate || '').trim(); if (q) out.qtyEstimate = Number(q);
    var d = String(v.neededBy || '').trim(); if (d) out.neededBy = d;
    return out;
  }
  function open(opts) {
    opts = opts || {};
    var opener = doc.activeElement;
    var err = el('div', { class: 'as-note err', role: 'alert' }); err.hidden = true;
    var account = el('select', { id: 'np-account', 'aria-label': 'Client account' }, [el('option', { value: '' }, 'Loading accounts…')]);
    var fields = {
      title: el('input', { id: 'np-title', type: 'text', maxlength: '160' }),
      brief: el('textarea', { id: 'np-brief', rows: '4', maxlength: '2000' }),
      deliveryCity: el('input', { id: 'np-city', type: 'text', maxlength: '120' }),
      qtyEstimate: el('input', { id: 'np-qty', type: 'number', min: '1', max: '1000000' }),
      neededBy: el('input', { id: 'np-date', type: 'date' }),
      budgetNote: el('input', { id: 'np-budget', type: 'text', maxlength: '200' }),
    };
    var labels = [['np-title', 'Project title', 'title'], ['np-brief', 'Brief', 'brief'], ['np-city', 'Delivery city', 'deliveryCity'], ['np-qty', 'Expected quantity', 'qtyEstimate'], ['np-date', 'Needed by (delivery target)', 'neededBy'], ['np-budget', 'Budget note', 'budgetNote']];
    var form = el('form', { class: 'as-form', novalidate: 'novalidate' });
    form.appendChild(el('div', { class: 'as-field' }, [el('label', { for: 'np-account' }, 'Client account'), account]));
    labels.forEach(function (l) { form.appendChild(el('div', { class: 'as-field' }, [el('label', { for: l[0] }, l[1]), fields[l[2]]])); });
    var create = el('button', { type: 'submit', class: 'as-btn' }, 'Create project');
    var cancel = el('button', { type: 'button', class: 'as-btn ghost' }, 'Cancel');
    create.disabled = true;
    form.appendChild(el('div', { class: 'as-actions' }, [create, cancel]));
    var drawer = el('div', { class: 'as-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'np-h' }, [
      el('h2', { class: 'as-h2', id: 'np-h' }, 'New project'),
      el('p', { class: 'as-lead' }, 'The project starts at Brief. Set its product categories on the Brief step afterwards.'), err, form]);
    var overlay = el('div', { class: 'as-overlay' }, drawer);
    function close() {
      doc.removeEventListener('keydown', onKey, true);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (opener && opener.focus) opener.focus();
    }
    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }
    cancel.addEventListener('click', close);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    doc.addEventListener('keydown', onKey, true);
    doc.body.appendChild(overlay);
    if (fields.title.focus) fields.title.focus();
    form.addEventListener('submit', function (e) {
      if (e && e.preventDefault) e.preventDefault();
      err.hidden = true;
      var v = { customerId: account.value };
      Object.keys(fields).forEach(function (k) { v[k] = fields[k].value; });
      if (!v.customerId) { err.textContent = 'Choose the client account first.'; err.hidden = false; return; }
      if (!String(v.title).trim()) { err.textContent = 'Please give the project a title.'; err.hidden = false; if (fields.title.focus) fields.title.focus(); return; }
      create.disabled = true; cancel.disabled = true;
      call('POST', '/api/admin/projects', buildBody(v)).then(function (r) {
        cancel.disabled = false;
        if (r.ok && r.data && r.data.projectNo) { close(); if (opts.onCreated) opts.onCreated(r.data.projectNo); return; }
        create.disabled = false;
        if (r.status === 401 && global.AdminAuth && global.AdminAuth.requireLogin) { global.AdminAuth.requireLogin(); return; }
        err.textContent = (r.data && r.data.error) || 'The project could not be created. Nothing was saved.';
        err.hidden = false;
      });
    });
    call('GET', '/api/admin/projects').then(function (r) {
      clear(account);
      if (!(r.ok && r.data && Array.isArray(r.data.customers))) {
        account.appendChild(el('option', { value: '' }, 'Could not load accounts'));
        err.textContent = 'Could not load the client accounts. Close this and try again.'; err.hidden = false;
        return;
      }
      var list = r.data.customers.filter(function (c) { return c && c.clientId != null; });
      account.appendChild(el('option', { value: '' }, list.length ? 'Choose an account' : 'No accounts with a company yet'));
      list.forEach(function (c) { account.appendChild(el('option', { value: String(c.id) }, (c.name || c.email || 'Account ' + c.id) + (c.client ? ' (' + c.client + ')' : ''))); });
      create.disabled = false;
    });
    return { close: close };
  }
  global.CyndiAdminNewProject = { open: open, buildBody: buildBody };
})(typeof window !== 'undefined' ? window : globalThis);
