/*
 * Staff project page (project.html?project=PRJ-26-005&step=brief|showcase|shortlist|mockups|order[&panel=requests][&mockup=<id>][&order=<no>]).
 *   GET /api/admin/projects/:no              -> header, six steps, needs, waiting on, activity, counts, lifecycle actions (one payload, redrawn after every action)
 *   POST /api/admin/projects/:no/status      -> Mark completed, Reopen project, Cancel project (expectedPhase = the phase this page showed)
 *   POST /api/admin/projects {action:'deleteProject'} -> Delete project (More menu, empty projects only)
 * The staff actions of the current step are done in place: Brief (edit form), Showcase (list curation, publish, product requests) and
 * Shortlist (read only) through the shared panels of project-tabs.js (CyndiTabs.adminPanels). Mockups is the staff workspace of admin-mockups.js (queue, rounds, options, thread);
 * Purchase order is the order workspace of admin-orders-panel.js. Imported offline orders use a read-only record on every step, including Invoice.
 * Every server value goes in with textContent or an attribute, never innerHTML.
 *   CyndiAdminProject.start(root).begin()    .parseQuery(search), .stepHref(no, step), .confirmCopy(action, data)
 */
(function (global) {
  'use strict';
  var doc = global.document;
  var STEP_KEYS = ['brief', 'showcase', 'shortlist', 'mockups', 'order'];
  var STEP_NAMES = { brief: 'Brief', showcase: 'Showcase', shortlist: 'Shortlist', mockups: 'Mockups', order: 'Purchase order', invoice: 'Invoice' };
  var STATE_TEXT = { done: 'Done', current: 'Action needed', waiting: 'Pending client', locked: 'Not yet', unavailable: 'Not available yet' };
  var CLOSED_PHASES = ['ORDER_CONFIRMED', 'COMPLETED', 'CANCELLED'];
  var PROJECT_NO_RE = /^PRJ-\d{2}-\d{3,}$/;
  var ERROR_TEXT = {
    STALE_VERSION: 'The project changed meanwhile. The page was refreshed, please check and try again.',
    ORDERS_ACTIVE: 'Cancel the purchase orders first.',
    ALREADY_CLOSED: 'This project is already closed.',
    NO_ORDERS: 'This needs at least one purchase order.',
    WRONG_PHASE: 'The project is not in the right phase for this.',
    PROJECT_NO_CLIENT: 'This project has no client.',
  };
  function el(tag, attrs, kids) { return global.CyndiAdminSteps.el(tag, attrs, kids); }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function parseQuery(search) {
    var p = new global.URLSearchParams(String(search || '').replace(/^\?/, ''));
    var no = p.get('project');
    var step = p.get('step');
    var out = { project: PROJECT_NO_RE.test(no || '') ? no : '', step: STEP_KEYS.indexOf(step) >= 0 || step === 'invoice' ? step : '', panel: p.get('panel') === 'requests' ? 'requests' : p.get('panel') === 'receive' ? 'receive' : '' };
    var m = p.get('mockup'); if (/^\d{1,12}$/.test(m || '')) out.mockup = m;
    var o = p.get('order'); if (/^ORD-\d{2}-\d{3,}-\d{2,}$/.test(o || '')) out.order = o;
    return out;
  }
  function stepHref(no, step) { return '/admin/project.html?project=' + encodeURIComponent(no) + (step ? '&step=' + encodeURIComponent(step) : ''); }
  function imported(data) { return !!(data.offlineRecord || data.project.offline); }
  // What the confirm dialog says each action does (the effect, in one or two sentences).
  function confirmCopy(action, data) {
    var no = data && data.project ? data.project.projectNo : '';
    if (action === 'complete') return { title: 'Mark ' + no + ' as completed', confirm: 'Mark completed', text: 'The project moves to Completed and the client sees it as completed. You can reopen it later.' };
    if (action === 'reopen') {
      var done = data && data.project && data.project.phase === 'COMPLETED';
      return { title: 'Reopen ' + no, confirm: 'Reopen project', text: done ? 'The project goes back to the purchase order step.' : 'The project goes back to the step it was cancelled from, and the client can work on it again.' };
    }
    if (action === 'cancel') return { title: 'Cancel ' + no, confirm: 'Cancel project', text: 'The client sees the project as closed. Nothing is deleted, and you can reopen it later. Please give a reason (kept in the audit log).' };
    return { title: 'Delete ' + no, confirm: 'Delete project', text: 'This deletes the project for good and cannot be undone. It only works for a project without purchase orders or other documents; use Cancel otherwise.' };
  }
  function call(method, url, body) {
    var init = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
    if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    return global.fetch(url, init).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) { return { status: r.status, ok: r.ok, data: d }; });
    }, function () { return { status: 0, ok: false, data: null }; });
  }
  function when(iso) { return iso ? String(iso).slice(0, 16).replace('T', ' ') : ''; }

  function start(root) {
    var shell = function () { return global.CyndiAdminShell; };
    var S = function () { return global.CyndiAdminSteps; };
    var q = parseQuery(global.location && global.location.search);
    var st = { query: q, data: null, step: q.step };
    var live = el('p', { class: 'as-vh', role: 'status', 'aria-live': 'polite' });
    var seq = 0;

    function say(text) { live.textContent = text || ''; }
    function stepUrl(step, extra) { return step !== 'invoice' && shell() ? shell().projectUrl(q.project, step, extra || {}) : stepHref(q.project, step); }
    function notFound() {
      clear(root);
      root.appendChild(el('div', { class: 'as-card as-empty' }, [el('div', null, 'Project not found'), el('a', { class: 'as-btn ghost', href: '/admin/projects.html' }, 'Back to Projects')]));
    }
    function failBox(retry) {
      clear(root);
      var b = el('button', { type: 'button', class: 'as-btn ghost' }, 'Try again');
      b.addEventListener('click', retry);
      root.appendChild(el('div', { class: 'as-note err', role: 'alert' }, ['Could not load this project. ', b]));
    }

    // ---- lifecycle actions ----
    function dialog(action, data) {
      var T = global.CyndiTabs;
      var copy = confirmCopy(action, data);
      var reason = null;
      var kids = [el('p', null, copy.text)];
      if (action === 'cancel') {
        reason = el('textarea', { rows: '3', maxlength: '300', 'aria-label': 'Reason', placeholder: 'Reason (required, up to 300 characters)' });
        kids.push(reason);
      }
      var body = el('div', null, kids);
      function run() {
        var payload = { action: action, expectedPhase: data.project.phase };
        if (reason) {
          var v = String(reason.value || '').trim();
          if (!v) return Promise.resolve({ ok: false, message: 'Please give a reason.' });
          payload.reason = v;
        }
        var req = action === 'delete'
          ? call('POST', '/api/admin/projects', { action: 'deleteProject', projectNo: data.project.projectNo })
          : call('POST', '/api/admin/projects/' + encodeURIComponent(data.project.projectNo) + '/status', payload);
        return req.then(function (r) {
          if (r.status === 401 && global.AdminAuth && global.AdminAuth.requireLogin) { global.AdminAuth.requireLogin(); return { ok: false, message: 'Please sign in again.' }; }
          if (r.ok) {
            if (action === 'delete') { global.location.href = '/admin/projects.html'; return { ok: true }; }
            say(action === 'complete' ? 'Project marked as completed.' : action === 'cancel' ? 'Project cancelled.' : 'Project reopened.');
            load(true);
            return { ok: true };
          }
          var d = r.data || {};
          if (d.code === 'STALE_VERSION') load(true);
          return { ok: false, message: (d.error && d.code !== 'STALE_VERSION' ? d.error : ERROR_TEXT[d.code]) || d.error || 'Could not do this. Nothing was changed.' };
        });
      }
      if (!T || typeof T.openModal !== 'function') { run(); return; }
      T.openModal({ title: copy.title, confirmLabel: copy.confirm, body: body, onConfirm: run, focus: reason || null });
    }

    // ---- header, stepper, panels ----
    function pillFor(d) { return S().pill(d.badge); }
    function crumbs(d) {
      var step = st.step || d.defaultStep;
      return el('nav', { class: 'as-crumbs', 'aria-label': 'Breadcrumb' }, [
        el('a', { href: '/admin/projects.html' }, 'Projects'), el('span', null, ' / '),
        el('a', { href: stepHref(d.project.projectNo, '') }, d.project.projectNo), el('span', null, ' / '),
        el('span', { 'aria-current': 'page' }, STEP_NAMES[step] || 'Brief'),
      ]);
    }
    function metaLine(d) {
      var p = d.project;
      var parts = [el('span', null, p.projectNo)];
      parts.push(d.client ? el('a', { href: '/admin/users.html?company=' + encodeURIComponent(d.client.id) }, d.client.name || 'Client') : el('span', { class: 'as-tag' }, 'No client'));
      if (p.neededBy || !imported(d)) parts.push(el('span', null, 'Delivery target: ' + (p.neededBy || 'not set')));
      if (p.deliveryCity) parts.push(el('span', null, p.deliveryCity));
      var line = el('div', { class: 'as-meta' });
      parts.forEach(function (n, i) { if (i) line.appendChild(doc.createTextNode(' · ')); line.appendChild(n); });
      return line;
    }
    function actionButtons(d) {
      if (imported(d)) return [];
      var a = d.actions || {};
      var phase = d.project.phase;
      var box = el('div', { class: 'as-hactions' });
      var hints = el('div', { class: 'as-hint' });
      function add(label, cls, action, enabled, reason) {
        var b = el('button', { type: 'button', class: 'as-btn ' + cls, 'data-action': action }, label);
        if (!enabled) { b.disabled = true; if (reason) { b.setAttribute('title', reason); hints.appendChild(el('div', null, label + ': ' + reason)); } } else b.addEventListener('click', function () { dialog(action, d); });
        box.appendChild(b);
      }
      if (phase !== 'COMPLETED' && phase !== 'CANCELLED') add('Mark completed', '', 'complete', !!a.canComplete, a.reasons && a.reasons.complete);
      if (a.canReopen) add('Reopen project', '', 'reopen', true);
      if (phase !== 'COMPLETED' && phase !== 'CANCELLED') add('Cancel project', 'ghost', 'cancel', !!a.canCancel, a.reasons && a.reasons.cancel);
      if (phase === 'BRIEF' && d.client && !a.readOnly && !d.closed && d.counts && !d.counts.orders && !d.counts.pendingRequests) {
        box.appendChild(el('a', { class: 'as-btn ghost sm', href: '/admin/offline-import?project=' + encodeURIComponent(d.project.projectNo) }, 'Import offline order'));
      }
      var more = el('details', { class: 'as-more' }, [el('summary', { class: 'as-btn ghost' }, 'More')]);
      var del = el('button', { type: 'button', class: 'as-btn ghost', 'data-action': 'delete' }, 'Delete project');
      if (a.canDelete) del.addEventListener('click', function () { dialog('delete', d); }); else { del.disabled = true; del.setAttribute('title', (a.reasons && a.reasons.delete) || ''); }
      more.appendChild(el('div', { class: 'as-menu' }, [del, a.canDelete ? null : el('div', { class: 'as-hint' }, (a.reasons && a.reasons.delete) || '')]));
      box.appendChild(more);
      return [box, hints];
    }
    function stepper(d) {
      var ol = el('ol', { class: 'as-stepper', 'aria-label': 'Project steps' });
      d.steps.forEach(function (s) {
        var on = (st.step || d.defaultStep) === s.key;
        var cls = 'as-st ' + s.state + (on ? ' on' : '');
        var label = s.key === 'invoice' && imported(d) && s.state !== 'done' ? 'Awaiting invoice' : STATE_TEXT[s.state];
        var inner = [el('span', { class: 'as-sdot ' + s.state, 'aria-hidden': 'true' }), el('span', { class: 'as-sname' }, STEP_NAMES[s.key] || s.label), el('span', { class: 'as-sstate' }, label || '')];
        var item;
        if (s.key === 'invoice' && !imported(d)) item = el('span', { class: 'as-slink', 'aria-disabled': 'true', title: 'Not available yet' }, inner);
        else { item = el('a', { class: 'as-slink', href: stepUrl(s.key), 'data-step': s.key }, inner); if (on) item.setAttribute('aria-current', 'step'); }
        ol.appendChild(el('li', { class: cls }, item));
      });
      return ol;
    }
    function legend() {
      return el('div', { class: 'as-legend' }, [['done', 'Done'], ['current', 'Action needed'], ['waiting', 'Pending client'], ['locked', 'Not yet']].map(function (x) {
        return el('span', null, [el('span', { class: 'as-sdot ' + x[0], 'aria-hidden': 'true' }), x[1]]);
      }));
    }
    function needChips(d) {
      var box = el('div', { class: 'as-needs' });
      if (d.needs && d.needs.length) {
        box.appendChild(el('span', { class: 'as-muted' }, 'To do: '));
        d.needs.forEach(function (n) { box.appendChild(el('a', { class: 'as-nchip', href: stepUrl(n.step), 'data-need': n.key }, n.text)); });
      } else box.appendChild(el('span', { class: 'as-muted' }, d.nextText || ''));
      return box;
    }
    function header(d) {
      var top = el('div', { class: 'as-phead-top' }, [el('div', null, [el('h1', { class: 'as-h1' }, d.project.title || d.project.projectNo), metaLine(d)]),
        el('div', { class: 'as-phead-side' }, [pillFor(d)].concat(actionButtons(d)))]);
      return el('section', { class: 'as-card as-phead' }, imported(d) ? [top, stepper(d)] : [top, needChips(d), stepper(d), legend()]);
    }
    function side(d) {
      var list = el('ul', { class: 'as-activity' });
      (d.activity || []).forEach(function (a) {
        list.appendChild(el('li', null, [el('div', null, a.detail || a.action), el('div', { class: 'as-muted' }, [a.actor || '', ' · ', when(a.at)])]));
      });
      if (!(d.activity || []).length) list.appendChild(el('li', { class: 'as-muted' }, 'No activity yet'));
      return el('aside', { class: 'as-card as-side', 'aria-label': 'Latest actions' }, [el('h2', { class: 'as-h2' }, 'Latest actions'), list]);
    }
    function showImportedBrief(panel, p) {
      var summary = el('dl', { class: 'as-dl' });
      var categories = (p.categories || []).map(function (c) { return c.name || c.id; }).join(', ');
      [['Brief', p.brief], ['Categories', categories], ['Quantity', p.qtyEstimate], ['Delivery city', p.deliveryCity],
        ['Delivery target', p.neededBy], ['Budget note', p.budgetNote], ['Project created', when(p.createdAt)]].forEach(function (field) {
        if (!field[1]) return;
        summary.appendChild(el('dt', null, field[0]));
        summary.appendChild(el('dd', { class: 'as-pre' }, String(field[1])));
      });
      panel.appendChild(el('h2', { class: 'as-h2' }, 'Project brief'));
      panel.appendChild(summary);
    }
    function renderPanel(d, panel) {
      clear(panel);
      var step = st.step || d.defaultStep;
      if (imported(d)) {
        if (step === 'brief') showImportedBrief(panel, d.project);
        else if (d.offlineRecord && global.CyndiOffline && typeof global.CyndiOffline.render === 'function') {
          global.CyndiOffline.render(panel, d.offlineRecord, step);
        } else panel.appendChild(el('p', { class: 'as-note err', role: 'alert' }, 'Could not load the order record. Reload the page to try again.'));
        return;
      }
      var T = global.CyndiTabs;
      var readOnly = !!(d.actions && d.actions.readOnly);
      if (step === 'brief') { global.CyndiAdminBrief.render(panel, d, { call: call, onSaved: function () { load(true); } }); return; }
      if (readOnly) { panel.appendChild(el('h2', { class: 'as-h2' }, STEP_NAMES[step])); panel.appendChild(el('p', { class: 'as-note' }, 'This project has no client, so there is no ' + STEP_NAMES[step] + ' to work on. You can still cancel or delete it.')); return; }
      if (step === 'order') {
        if (!global.CyndiAdminOrders) { panel.appendChild(el('p', { class: 'as-note err' }, 'This panel could not be loaded. Reload the page.')); return; }
        global.CyndiAdminOrders.render(panel, d, {
          order: q.order, call: call, openReceive: q.panel === 'receive',
          onSelect: function (no) { q.order = no; },
          refreshHeader: function () { load(true, true); },
          onComplete: function () { dialog('complete', st.data); },
        });
        return;
      }
      if ((step === 'shortlist' || step === 'mockups') && d.reviewPreviews && d.reviewPreviews.length && global.CyndiPreviews) {
        var previews = el('div', { class: 'as-previews' });
        panel.appendChild(previews);
        global.CyndiPreviews.render(previews, d.reviewPreviews, true);
        if (step === 'mockups') return;
      }
      if (step === 'mockups') {
        if (!global.CyndiAdminMockups) { panel.appendChild(el('p', { class: 'as-note err' }, 'This panel could not be loaded. Reload the page.')); return; }
        global.CyndiAdminMockups.render(panel, d, { mockup: q.mockup });
        return;
      }
      if (!T || !T.adminPanels) { panel.appendChild(el('p', { class: 'as-note err' }, 'This panel could not be loaded. Reload the page.')); return; }
      var holder = el('div', { class: 'tb-adm', role: 'tabpanel' });
      panel.appendChild(holder);
      var proj = { no: d.project.projectNo, name: d.project.title, clientId: d.client ? d.client.id : null, catalog: d.catalog || [] };
      if (step === 'showcase') T.adminPanels.showcase(holder, proj, { closed: CLOSED_PHASES.indexOf(d.project.phase) >= 0, focusRequests: q.panel === 'requests' });
      else T.adminPanels.shortlist(holder, proj, {});
    }
    function chrome(d, panelNode) {
      var grid = panelNode ? panelNode.parentNode : null;
      var sideNode = side(d);
      var headNode = header(d);
      if (grid && st.headEl && st.sideEl) {
        st.headEl.parentNode.replaceChild(headNode, st.headEl);
        grid.replaceChild(sideNode, st.sideEl);
        var cr = st.crumbEl; var crumbNode = crumbs(d);
        if (cr && cr.parentNode) cr.parentNode.replaceChild(crumbNode, cr);
        st.crumbEl = crumbNode;
      }
      st.headEl = headNode; st.sideEl = sideNode;
    }
    function render() {
      var d = st.data;
      if (!d) return;
      clear(root);
      var panel = el('section', { class: 'as-card as-panel', id: 'panel' });
      var sideNode = side(d);
      var grid = el('div', { class: 'as-pgrid' }, [panel, sideNode]);
      var headNode = header(d);
      var crumbNode = crumbs(d);
      [crumbNode, headNode, grid, live].forEach(function (n) { root.appendChild(n); });
      st.headEl = headNode; st.sideEl = sideNode; st.crumbEl = crumbNode; st.panelEl = panel;
      if (global.document) global.document.title = (d.project.title || d.project.projectNo) + ' | Cyndi Global Admin';
      renderPanel(d, panel);
    }
    function load(again, keepPanel) {
      if (!q.project) { notFound(); return Promise.resolve(); }
      var mine = ++seq;
      // the catalogue (products the Showcase editor can pick from) is only needed on the Showcase step; the first load does not know the default step yet
      var url = '/api/admin/projects/' + encodeURIComponent(q.project) + (!st.step || st.step === 'showcase' ? '?catalog=1' : '');
      return call('GET', url).then(function (r) {
        if (mine !== seq) return;
        if (r.status === 401 && global.AdminAuth && global.AdminAuth.requireLogin) { global.AdminAuth.requireLogin(); return; }
        if (r.status === 404) { notFound(); return; }
        if (!(r.ok && r.data && r.data.project)) { if (st.data && again) { say('Could not refresh the page. The last good data stays on screen.'); return; } failBox(function () { load(); }); return; }
        st.data = r.data;
        if (imported(r.data)) {
          st.step = q.step || 'invoice';
          render();
          return;
        }
        if (!st.step || st.step === 'invoice') st.step = r.data.defaultStep;
        if (st.step === 'showcase' && r.data.catalog === undefined) { load(again); return; }
        // a refresh that must not disturb the open panel (an open shipment editor, typed fees) only redraws the header, the chips and the side panel
        if (keepPanel && st.panelEl && st.headEl) { chrome(r.data, st.panelEl); return; }
        render();
      });
    }
    function begin() { return load(); }
    return { begin: begin, load: load, state: st, render: render };
  }
  global.CyndiAdminProject = { start: start, parseQuery: parseQuery, stepHref: stepHref, confirmCopy: confirmCopy, ERROR_TEXT: ERROR_TEXT };
})(typeof window !== 'undefined' ? window : globalThis);
