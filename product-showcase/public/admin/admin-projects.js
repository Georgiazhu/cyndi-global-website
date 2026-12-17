/*
 * Admin Projects list (projects.html): every project of every client, List and Board views, filters, search.
 *   GET /api/admin/project-list  ->  { projects[], clients[], counts, truncated }   (the server decides steps, needs and Waiting on)
 * Filtering, sorting, counting and the view switch run here. URL: ?client=<id|none>&waiting=cyndi|client|completed|closed&step=<key>
 *   &needs=<key,key>&q=<text>&view=list|board  (the Dashboard links land on a filtered list). Old links are understood:
 *   #project=PRJ-26-002&tab=showcase|shortlist|mockups|orders -> the project, #mockup-todo -> needs=mockups_todo,mockups_returned, #create -> the New project drawer.
 * Server values go in with textContent or an attribute, never innerHTML.
 *   CyndiAdminProjects.start(root).begin()      CyndiAdminProjects.filterRows(rows, state), .parseQuery(search), .oldHashTarget(hash)
 */
(function (global) {
  'use strict';
  var doc = global.document;
  var URL_LIST = '/api/admin/project-list';
  var TABS = [['all', 'All open'], ['cyndi', 'Action needed'], ['client', 'Pending client'], ['completed', 'Completed'], ['closed', 'Closed']];
  var STEP_KEYS = ['brief', 'showcase', 'shortlist', 'mockups', 'order', 'invoice'];
  var STEP_NAMES = { brief: 'Brief', showcase: 'Showcase', shortlist: 'Shortlist', mockups: 'Mockups', order: 'Purchase order', invoice: 'Invoice' };
  var SORTS = [['updated', 'Updated'], ['created', 'Created'], ['client', 'Client'], ['step', 'Step']];
  var WAITING = ['cyndi', 'client', 'completed', 'closed'];
  var NEEDS_KEYS = ['showcase_missing', 'product_requests', 'mockups_todo', 'mockups_returned', 'client_comments', 'orders_to_price', 'price_questioned', 'orders_to_ship', 'tracking_gap', 'ready_to_complete', 'step_waiting'];
  var el = function (t, a, k) { return global.CyndiAdminSteps.el(t, a, k); };
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function parseQuery(search) {
    var st = { tab: 'all', client: '', step: '', needs: [], q: '', view: '' };
    var p = new global.URLSearchParams(String(search || '').replace(/^\?/, ''));
    var w = p.get('waiting');
    if (WAITING.indexOf(w) >= 0) st.tab = w;
    var c = p.get('client');
    if (c === 'none' || /^\d+$/.test(c || '')) st.client = c;
    var s = p.get('step');
    if (STEP_KEYS.indexOf(s) >= 0) st.step = s;
    st.needs = String(p.get('needs') || '').split(',').filter(function (k) { return NEEDS_KEYS.indexOf(k) >= 0; });
    st.q = String(p.get('q') || '').slice(0, 80);
    var v = p.get('view');
    if (v === 'list' || v === 'board') st.view = v;
    return st;
  }
  // Where an old workbench link goes. Returns { kind: 'project', projectNo, step } | { kind: 'needs', needs } | { kind: 'create' } | null.
  function oldHashTarget(hash) {
    var h = String(hash || '');
    if (h === '#mockup-todo') return { kind: 'needs', needs: ['mockups_todo', 'mockups_returned'] };
    if (h === '#create') return { kind: 'create' };
    var m = /^#project=(PRJ-\d{2}-\d{3,})(?:&tab=(showcase|shortlist|mockups|orders))?$/.exec(h);
    if (!m) return null;
    return { kind: 'project', projectNo: m[1], step: m[2] ? (m[2] === 'orders' ? 'order' : m[2]) : null };
  }
  // The step a project opens on: the first Action needed step, else the first Pending client step, else the last finished one.
  function defaultStep(p) {
    if (p.offline) return 'invoice';
    var steps = (p.steps || []).filter(function (s) { return s.key !== 'invoice' && STEP_KEYS.indexOf(s.key) >= 0; });
    var cur = steps.filter(function (s) { return s.state === 'current'; })[0] || steps.filter(function (s) { return s.state === 'waiting'; })[0];
    if (cur) return cur.key;
    var done = steps.filter(function (s) { return s.state === 'done'; });
    return done.length ? done[done.length - 1].key : 'brief';
  }
  function stepIndex(p) { var i = STEP_KEYS.indexOf(defaultStep(p)); return i < 0 ? 0 : i; }
  function tabOf(p) { return p.waitingOn; }
  function filterRows(rows, st) {
    var q = String(st.q || '').trim().toLowerCase();
    return rows.filter(function (p) {
      if (st.tab !== '*' && (st.tab === 'all' ? !(p.waitingOn === 'cyndi' || p.waitingOn === 'client') : tabOf(p) !== st.tab)) return false; // '*': the board shows every column
      if (st.client === 'none' ? !p.noClient : st.client && String(p.clientId) !== String(st.client)) return false;
      if (st.step && defaultStep(p) !== st.step) return false;
      if (st.needs && st.needs.length && !(p.needs || []).some(function (n) { return st.needs.indexOf(n.key) >= 0; })) return false;
      if (q && (p.projectNo + ' ' + p.title + ' ' + (p.clientName || '')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  function sortRows(rows, sort) {
    var by = {
      updated: function (a, b) { return String(b.updatedAt).localeCompare(String(a.updatedAt)); },
      created: function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); },
      client: function (a, b) { return String(a.clientName).localeCompare(String(b.clientName)) || String(b.updatedAt).localeCompare(String(a.updatedAt)); },
      step: function (a, b) { return stepIndex(a) - stepIndex(b) || String(b.updatedAt).localeCompare(String(a.updatedAt)); },
    };
    return rows.slice().sort(by[sort] || by.updated);
  }
  function counts(rows, st) {
    // tab counts respect every filter except the tab itself
    var c = { all: 0, cyndi: 0, client: 0, completed: 0, closed: 0 };
    rows.forEach(function (p) {
      var one = filterRows([p], { tab: p.waitingOn, client: st.client, step: st.step, needs: st.needs, q: st.q });
      if (one.length) { c[p.waitingOn] += 1; if (p.waitingOn === 'cyndi' || p.waitingOn === 'client') c.all += 1; }
    });
    return c;
  }
  function viewKey() {
    var u = global.AdminAuth && typeof global.AdminAuth.user === 'function' ? global.AdminAuth.user() : null;
    return 'cyndi-admin-projects-view:' + (u && u.username ? u.username : 'admin');
  }
  function remembered() { try { var v = global.localStorage && global.localStorage.getItem(viewKey()); return v === 'board' ? 'board' : 'list'; } catch { return 'list'; } }
  function remember(v) { try { if (global.localStorage) global.localStorage.setItem(viewKey(), v); } catch { /* private mode */ } }
  function call(url) {
    return global.fetch(url, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) { return { status: r.status, ok: r.ok, data: d }; });
    }, function () { return { status: 0, ok: false, data: null }; });
  }
  function start(root) {
    var shell = function () { return global.CyndiAdminShell; };
    var S = function () { return global.CyndiAdminSteps; };
    var st = parseQuery(global.location && global.location.search);
    var data = null, started = false;
    var userView = st.view;
    var err = el('div', { class: 'as-note err', role: 'alert' }); err.hidden = true;
    var trunc = el('div', { class: 'as-note', role: 'status' }, 'Showing the newest 500 projects.'); trunc.hidden = true;
    var toolbar = el('div', { class: 'as-toolbar' });
    var chips = el('div', { class: 'as-filters' });
    var body = el('div', { class: 'as-body' });
    var live = el('p', { class: 'as-vh', role: 'status', 'aria-live': 'polite' });
    [err, trunc, toolbar, chips, body, live].forEach(function (n) { root.appendChild(n); });
    var tabsBox = el('div', { class: 'as-tabs', role: 'group', 'aria-label': 'Waiting on' });
    var filters = el('div', { class: 'as-filters' });
    var clientSel = el('select', { 'aria-label': 'Client' });
    var stepSel = el('select', { 'aria-label': 'Step' });
    var sortSel = el('select', { 'aria-label': 'Sort by' });
    var search = el('input', { type: 'search', placeholder: 'Search project, number or client', 'aria-label': 'Search projects' });
    var segList = el('button', { type: 'button', 'data-view': 'list' }, 'List');
    var segBoard = el('button', { type: 'button', 'data-view': 'board' }, 'Board');
    var seg = el('div', { class: 'as-seg', role: 'group', 'aria-label': 'View' }, [segList, segBoard]);
    [clientSel, stepSel, sortSel, search].forEach(function (n) { filters.appendChild(n); });
    toolbar.appendChild(tabsBox);
    var right = el('div', { class: 'as-filters' }, [filters, seg]);
    toolbar.appendChild(right);
    function optionList(sel, items, current) {
      clear(sel);
      items.forEach(function (it) { sel.appendChild(el('option', { value: it[0] }, it[1])); });
      sel.value = current;
    }
    function currentView() { return st.view === 'board' || st.view === 'list' ? st.view : remembered(); }
    function writeUrl() {
      var q = [];
      if (st.tab !== 'all') q.push('waiting=' + st.tab);
      if (st.client) q.push('client=' + encodeURIComponent(st.client));
      if (st.step) q.push('step=' + st.step);
      if (st.needs.length) q.push('needs=' + st.needs.join(','));
      if (st.q) q.push('q=' + encodeURIComponent(st.q));
      if (userView) q.push('view=' + userView);
      try { if (global.history && global.history.replaceState) global.history.replaceState(null, '', (global.location.pathname || '/admin/projects.html') + (q.length ? '?' + q.join('&') : '')); } catch { /* not essential */ }
    }
    function rowUrl(p) {
      if (p.offline) return '/admin/project.html?project=' + encodeURIComponent(p.projectNo) + '&step=invoice';
      return shell() ? shell().projectUrl(p.projectNo, defaultStep(p), {}) : '/admin/projects.html';
    }
    function clientCell(p) {
      return p.noClient ? el('span', { class: 'as-tag' }, 'No client') : doc.createTextNode(String(p.clientName || ''));
    }
    function stepCell(p) {
      return el('div', { class: 'as-stepcell' }, [S().mini(p.steps), el('div', null, [el('div', { class: 'as-stage' }, p.stage), el('div', { class: 'as-next' }, p.nextText)])]);
    }
    function renderTable(rows) {
      var thead = el('thead', null, el('tr', null, ['Project', 'Client', 'Step', 'Waiting on', 'Delivery target', 'Updated'].map(function (h) { return el('th', { scope: 'col' }, h); })));
      var tbody = el('tbody');
      rows.forEach(function (p) {
        var href = rowUrl(p);
        var tr = el('tr', { class: 'as-tr', tabindex: '0', 'data-project': p.projectNo });
        function open() { if (global.location) global.location.href = href; }
        tr.addEventListener('click', function (e) { if (e && e.target && e.target.closest && e.target.closest('a')) return; open(); });
        tr.addEventListener('keydown', function (e) { if (e.key === 'Enter') open(); });
        var title = el('a', { class: 'as-ptitle', href: href }, p.title || p.projectNo);
        [el('td', { 'data-label': 'Project' }, [title, el('div', { class: 'as-pno' }, p.projectNo)]),
          el('td', { 'data-label': 'Client' }, clientCell(p)),
          el('td', { 'data-label': 'Step' }, stepCell(p)),
          el('td', { 'data-label': 'Waiting on' }, [S().pill(p.badge)]),
          el('td', { 'data-label': 'Delivery target' }, p.neededBy ? S().dateOnly(p.neededBy) : ''),
          el('td', { 'data-label': 'Updated' }, S().dateOnly(p.updatedAt))].forEach(function (td) { tr.appendChild(td); });
        tbody.appendChild(tr);
      });
      return el('div', { class: 'as-card as-tablewrap' }, el('table', { class: 'as-table' }, [thead, tbody]));
    }
    function boardCard(p) {
      var href = rowUrl(p);
      return el('a', { class: 'as-bcard', href: href, 'data-project': p.projectNo }, [
        el('span', { class: 'as-ptitle' }, p.title || p.projectNo),
        el('span', { class: 'as-pno' }, p.projectNo + ' · ' + (p.noClient ? 'No client' : p.clientName)),
        S().mini(p.steps), el('div', { class: 'as-stage' }, p.stage), el('div', { class: 'as-next' }, p.nextText),
        el('div', { class: 'as-next' }, 'Updated ' + S().dateOnly(p.updatedAt)),
      ]);
    }
    function renderBoard(rows) {
      var cols = [['c-action', 'Action needed', ['cyndi']], ['c-wait', 'Pending client', ['client']], ['c-done', 'Completed and closed', ['completed', 'closed']]];
      var board = el('div', { class: 'as-board' });
      cols.forEach(function (c) {
        var list = rows.filter(function (p) { return c[2].indexOf(p.waitingOn) >= 0; });
        var col = el('section', { class: 'as-col ' + c[0], 'data-col': c[0] }, [el('h3', null, [c[1], el('span', { class: 'as-count' }, String(list.length))])]);
        if (!list.length) col.appendChild(el('p', { class: 'as-muted' }, 'Nothing here'));
        list.forEach(function (p) { col.appendChild(boardCard(p)); });
        board.appendChild(col);
      });
      return board;
    }
    function render() {
      if (!data) return;
      var view = currentView();
      var c = counts(data.projects, st);
      clear(tabsBox);
      TABS.forEach(function (t) {
        var b = el('button', { type: 'button', class: 'as-tab' + (st.tab === t[0] ? ' on' : ''), 'data-tab': t[0], 'aria-pressed': st.tab === t[0] ? 'true' : 'false' }, [t[1], el('span', { class: 'as-count' }, String(c[t[0]]))]);
        b.addEventListener('click', function () { st.tab = t[0]; writeUrl(); render(); });
        tabsBox.appendChild(b);
      });
      segList.className = view === 'list' ? 'on' : ''; segBoard.className = view === 'board' ? 'on' : '';
      segList.setAttribute('aria-pressed', view === 'list' ? 'true' : 'false'); segBoard.setAttribute('aria-pressed', view === 'board' ? 'true' : 'false');
      optionList(clientSel, [['', 'All clients']].concat(data.clients.map(function (x) { return [String(x.id), x.name]; })).concat([['none', 'No client']]), st.client);
      var includeInvoice = st.step === 'invoice' || data.projects.some(function (p) { return p.offline; });
      optionList(stepSel, [['', 'Any step']].concat(STEP_KEYS.filter(function (k) { return k !== 'invoice' || includeInvoice; }).map(function (k) { return [k, STEP_NAMES[k]]; })), st.step);
      optionList(sortSel, SORTS, st.sort || 'updated');
      clear(chips);
      st.needs.forEach(function (k) {
        var x = el('button', { type: 'button', 'aria-label': 'Remove filter ' + k }, '×');
        x.addEventListener('click', function () { st.needs = st.needs.filter(function (n) { return n !== k; }); writeUrl(); render(); });
        chips.appendChild(el('span', { class: 'as-chip', 'data-need': k }, [needLabel(k), x]));
      });
      tabsBox.hidden = view === 'board'; // the board has one column per waiting-on state, so no tabs
      var rows = sortRows(filterRows(data.projects, view === 'board' ? { tab: '*', client: st.client, step: st.step, needs: st.needs, q: st.q } : st), st.sort || 'updated');
      trunc.hidden = !data.truncated;
      clear(body);
      if (!rows.length) {
        var clr = el('button', { type: 'button', class: 'as-btn ghost' }, 'Clear filters');
        clr.addEventListener('click', function () { st.client = ''; st.step = ''; st.needs = []; st.q = ''; st.tab = 'all'; search.value = ''; writeUrl(); render(); });
        body.appendChild(el('div', { class: 'as-card as-empty' }, [el('div', null, 'No projects match'), clr]));
      } else body.appendChild(view === 'board' ? renderBoard(rows) : renderTable(rows));
      live.textContent = rows.length + (rows.length === 1 ? ' project' : ' projects');
    }
    function needLabel(k) {
      var map = { showcase_missing: 'Showcase list to prepare', product_requests: 'Product requests', mockups_todo: 'Mockups to prepare', mockups_returned: 'Mockups returned', client_comments: 'New client comments',
        orders_to_price: 'Orders to price', price_questioned: 'Questioned prices', orders_to_ship: 'Orders to ship', tracking_gap: 'Tracking to update', ready_to_complete: 'Ready to complete', step_waiting: 'Waiting for Cyndi' };
      return map[k] || k;
    }
    clientSel.addEventListener('change', function () { st.client = clientSel.value; writeUrl(); render(); });
    stepSel.addEventListener('change', function () { st.step = stepSel.value; writeUrl(); render(); });
    sortSel.addEventListener('change', function () { st.sort = sortSel.value; render(); });
    search.addEventListener('input', function () { st.q = String(search.value || '').slice(0, 80); writeUrl(); render(); });
    function setView(v) { st.view = v; userView = v; remember(v); writeUrl(); render(); }
    segList.addEventListener('click', function () { setView('list'); });
    segBoard.addEventListener('click', function () { setView('board'); });
    function load() {
      return call(URL_LIST).then(function (r) {
        if (r.status === 401 && global.AdminAuth && global.AdminAuth.requireLogin) { global.AdminAuth.requireLogin(); return; }
        if (r.ok && r.data && Array.isArray(r.data.projects)) { data = r.data; err.hidden = true; render(); }
        else {
          err.hidden = false; clear(err);
          err.appendChild(doc.createTextNode(data ? 'Could not refresh the list. The last good rows stay on screen. ' : 'Could not load the projects. '));
          var retry = el('button', { type: 'button', class: 'as-btn ghost' }, 'Try again');
          retry.addEventListener('click', load);
          err.appendChild(retry);
        }
      });
    }
    // The New project drawer; after creating, the new project opens on its Brief step.
    function newProject() {
      if (!global.CyndiAdminNewProject) return;
      global.CyndiAdminNewProject.open({ onCreated: function (no) { if (global.location) global.location.href = shell().projectUrl(no, 'brief', {}); } });
    }
    function begin() {
      var target = oldHashTarget(global.location && global.location.hash);
      if (target && !started) {
        if (target.kind === 'project' && global.CyndiAdminShell) { global.location.replace(shell().projectUrl(target.projectNo, target.step, {})); return; }
        if (target.kind === 'create') newProject();
        if (target.kind === 'needs') st.needs = target.needs;
      }
      if (!started) { started = true; search.value = st.q; if (global.document) doc.addEventListener('visibilitychange', function () { if (doc.visibilityState === 'visible') load(); }); }
      return load();
    }
    return { begin: begin, load: load, state: st, render: render, newProject: newProject };
  }
  global.CyndiAdminProjects = { start: start, filterRows: filterRows, parseQuery: parseQuery, oldHashTarget: oldHashTarget, defaultStep: defaultStep, sortRows: sortRows };
})(typeof window !== 'undefined' ? window : globalThis);
