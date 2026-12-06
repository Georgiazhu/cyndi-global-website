/*
 * Cyndi's overview of the pending "Ask Cyndi to add to a project" requests of all clients (landing page card and the full list page).
 *   CyndiRequests.mount(el, { limit: 20, full: false })
 *   GET  /api/admin/product-requests?list=1&limit=..&offset=..&client=..&project=..   (admin cookie)
 *   POST /api/admin/projects/:no/product-requests/:id  { action: 'add' | 'dismiss' }    (the same endpoint as the project's Showcase tab)
 * Every server value goes in with textContent or an attribute, never innerHTML. After an action the row disappears and the counts refresh.
 */
(function (global) {
  'use strict';
  var doc = global.document;
  if (!doc) return;
  var LIST_URL = '/api/admin/product-requests';
  var PROJECT_NO_RE = /^PRJ-\d{2}-\d{3,}$/;
  function el(tag, attrs, kids) {
    var n = doc.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { if (attrs[k] !== null && attrs[k] !== undefined) n.setAttribute(k, attrs[k]); });
    (kids === undefined ? [] : Array.isArray(kids) ? kids : [kids]).forEach(function (c) { if (c !== null && c !== undefined) n.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c); });
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function when(v) { var s = String(v || ''); return s ? s.slice(0, 16).replace('T', ' ') : ''; }
  function call(method, url, body) {
    var init = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
    if (body) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    return global.fetch(url, init).then(function (r) { return r.json().catch(function () { return null; }).then(function (d) { return { status: r.status, ok: r.ok, data: d }; }); }, function () { return { status: 0, ok: false, data: null }; });
  }
  // The link to a request's project: through the shell's one link builder (project page, or the workbench until that page exists).
  function projectLink(projectNo) {
    var S = global.CyndiAdminShell;
    if (S && typeof S.projectUrl === 'function') return S.projectUrl(projectNo, 'showcase', { panel: 'requests' });
    return '/admin/project-workbench.html#project=' + encodeURIComponent(projectNo) + '&tab=showcase';
  }
  /*
   * opts.source: an optional function returning a promise of { status, ok, data } in the shape of the list endpoint. The Dashboard passes
   * one so the card's rows and its total come from the same payload as every other card (the card does not ask the endpoint itself).
   */
  function mount(root, opts) {
    opts = opts || {};
    var limit = opts.limit || 20, full = !!opts.full;
    var st = { client: '', project: '', offset: 0, seq: 0 };
    var live = el('p', { class: 'rq-live', role: 'status', 'aria-live': 'polite' });
    var filters = el('div', { class: 'rq-filters' });
    var box = el('div', { class: 'rq-box' });
    var more = el('div', { class: 'rq-more' });
    var count = el('span', { class: 'rq-count' });
    var clientSel = el('select', { id: 'rqClient', 'aria-label': 'Client' });
    var projectIn = el('input', { type: 'text', id: 'rqProject', placeholder: 'Project number, e.g. PRJ-26-002', 'aria-label': 'Project number' });
    if (full) {
      clientSel.addEventListener('change', function () { st.client = clientSel.value; st.offset = 0; load(); });
      projectIn.addEventListener('change', function () {
        var v = String(projectIn.value || '').trim().toUpperCase();
        if (v && !PROJECT_NO_RE.test(v)) { live.textContent = 'Project number looks like PRJ-26-002.'; return; }
        st.project = v; st.offset = 0; load();
      });
      filters.appendChild(el('label', null, ['Client ', clientSel]));
      filters.appendChild(el('label', null, ['Project ', projectIn]));
    }
    clear(root);
    root.appendChild(filters); root.appendChild(live); root.appendChild(box); root.appendChild(more);
    function url() {
      var q = ['list=1', 'status=pending', 'limit=' + limit, 'offset=' + st.offset];
      if (st.client) q.push('client=' + encodeURIComponent(st.client));
      if (st.project) q.push('project=' + encodeURIComponent(st.project));
      return LIST_URL + '?' + q.join('&');
    }
    function fillClients(list) {
      if (!full) return;
      var keep = st.client;
      clear(clientSel);
      var all = el('option', { value: '' }, 'All clients'); clientSel.appendChild(all);
      (list || []).forEach(function (c) { var o = el('option', { value: String(c.id) }, String(c.name || 'Client ' + c.id)); if (String(c.id) === keep) o.setAttribute('selected', ''); clientSel.appendChild(o); });
      clientSel.value = keep;
    }
    function row(q) {
      var tr = el('tr', { 'data-request-id': String(q.id) });
      var proj = PROJECT_NO_RE.test(String(q.projectNo)) ? el('a', { href: projectLink(q.projectNo) }, q.projectNo + ' · ' + (q.projectTitle || '')) : el('span', null, String(q.projectNo || ''));
      var name = q.productName || q.productId || '';
      var addB = el('button', { type: 'button', class: 'rq-add', 'aria-label': 'Add ' + name + ' to the project Showcase' }, 'Add to project Showcase');
      var disB = el('button', { type: 'button', class: 'rq-dismiss', 'aria-label': 'Dismiss the request for ' + name }, 'Dismiss');
      function act(action, okText) {
        addB.disabled = true; disB.disabled = true;
        call('POST', '/api/admin/projects/' + encodeURIComponent(q.projectNo) + '/product-requests/' + encodeURIComponent(String(q.id)), { action: action }).then(function (r) {
          if (r.status === 401 && global.AdminAuth && global.AdminAuth.requireLogin) { global.AdminAuth.requireLogin(); return; }
          if (r.ok) { live.textContent = okText; if (tr.parentNode) tr.parentNode.removeChild(tr); load(); if (global.CyndiRequestBadge) global.CyndiRequestBadge.refresh(); return; }
          // 409: already handled elsewhere. Reload so the row goes away; other errors keep the buttons.
          live.textContent = (r.data && r.data.error) || 'Could not save. Try again.';
          if (r.status === 409 || r.status === 404) load(); else { addB.disabled = false; disB.disabled = false; }
        });
      }
      addB.addEventListener('click', function () { act('add', name + ' added to the Showcase.'); });
      disB.addEventListener('click', function () { act('dismiss', 'Request dismissed.'); });
      [el('td', { 'data-label': 'Client' }, q.clientName || ''), el('td', { 'data-label': 'Project' }, proj),
        el('td', { 'data-label': 'Product' }, [el('b', null, name), el('div', { class: 'rq-sku' }, q.sku || '')]),
        el('td', { 'data-label': 'Requested by' }, q.requester || ''), el('td', { 'data-label': 'Note' }, q.note || ''),
        el('td', { 'data-label': 'Date' }, when(q.createdAt)), el('td', { 'data-label': '' }, el('div', { class: 'rq-actions' }, [addB, disB]))].forEach(function (td) { tr.appendChild(td); });
      return tr;
    }
    function load() {
      var my = ++st.seq;
      return (opts.source ? opts.source() : call('GET', url())).then(function (r) {
        if (my !== st.seq) return;
        clear(box); clear(more);
        if (r.status === 401) { if (global.AdminAuth && global.AdminAuth.requireLogin) global.AdminAuth.requireLogin(); return; }
        if (!r.ok || !r.data || !Array.isArray(r.data.requests)) { live.textContent = 'Could not load the product requests.'; return; }
        var d = r.data;
        count.textContent = String(d.pendingTotal !== undefined ? d.pendingTotal : d.total);
        if (opts.onCount) opts.onCount(d.pendingTotal !== undefined ? d.pendingTotal : d.total);
        fillClients(d.clients);
        if (!d.requests.length) { box.appendChild(el('p', { class: 'rq-empty' }, 'No pending product requests.')); return; }
        var tbody = el('tbody');
        d.requests.forEach(function (q) { tbody.appendChild(row(q)); });
        box.appendChild(el('table', { class: 'rq-table' }, [el('thead', null, el('tr', null, ['Client', 'Project', 'Product', 'Requested by', 'Note', 'Date', ''].map(function (t) { return el('th', { scope: 'col' }, t); }))), tbody]));
        if (full) {
          if (st.offset > 0) { var prev = el('button', { type: 'button', class: 'rq-prev' }, 'Newer'); prev.addEventListener('click', function () { st.offset = Math.max(0, st.offset - limit); load(); }); more.appendChild(prev); }
          if (d.hasMore) { var next = el('button', { type: 'button', class: 'rq-next' }, 'Older'); next.addEventListener('click', function () { st.offset += limit; load(); }); more.appendChild(next); }
        } else if (d.hasMore) {
          more.appendChild(el('a', { class: 'rq-viewall', href: '/admin/product-requests.html' }, 'View all (' + d.total + ')'));
        }
      });
    }
    return { load: load, count: count };
  }
  global.CyndiRequests = { mount: mount };
})(typeof window !== 'undefined' ? window : globalThis);
