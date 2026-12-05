/*
 * Portal project pages: Dashboard, Projects list, project overview with the six-step stepper.
 * Plain script, no bundler. Everything lives under window.CyndiPortal; it builds on window.CyndiTabs (tabs-common.js).
 *
 *   GET /api/client/projects        { projects:[{ projectNo, title, company, stage, steps[6], waitingOn, badge, nextAction, waitingText, progress, updatedAt }],
 *                                     tasks:[{ type, label, step, projectNo, title }], truncated }
 *   GET /api/client/projects/:no    { project (same fields + brief, deliveryCity), summary, activity[] }
 * The server decides every step state, who the project waits on and the next action (functions/_lib/project-steps.js); this file only draws
 * them. Steps that are not actionable or wait for Cyndi are greyed: they are <span aria-disabled> with no click handler. Every action is still
 * checked by the server (capability, company, gates).
 *
 * URLs: /portal/dashboard/?project=PRJ-26-003&step=shortlist (steps: brief showcase shortlist mockups order invoice; none = overview).
 * The Shortlist, Mockups and Purchase order steps mount the existing Shortlist tab, Mockups tab and order screen under the project header.
 * Server values are only written with textContent / createTextNode (via T.h). No innerHTML in this file. No module-level promise is kept.
 */
(function (global) {
  'use strict';
  var T = global.CyndiTabs;
  if (!T) return;
  var h = T.h;
  var doc = global.document;
  var loc = global.location || { search: '', hash: '', pathname: '/portal/dashboard/' };
  var enc = encodeURIComponent;
  var PROJECT_NO = /^PRJ-\d{2}-\d{3,}$/;
  var STEP_KEYS = ['brief', 'showcase', 'shortlist', 'mockups', 'order', 'invoice'];
  var TABS = [['all', 'All'], ['you', 'Needs you'], ['cyndi', 'With Cyndi'], ['done', 'Completed']];
  var STEP_SUB = { done: 'Done', current: 'Your turn', waiting: 'With Cyndi', locked: 'Not open yet', unavailable: 'Not available yet' };
  var S = { caps: null, known: false, list: null, listFailed: false, listLoaded: 0, tab: 'all', q: '', detail: {}, cur: null, mounted: '', seq: 0, listSeq: 0, userKey: '', ui: {} };

  function can(c) { return !!S.caps && S.caps.has(c); }
  function nodeOf(id) { return doc.getElementById(id); }
  function dateOf(iso) { return iso ? String(iso).slice(0, 10) : ''; }
  function stepUrl(no, step) { return (loc.pathname || '/portal/dashboard/') + '?project=' + enc(no) + (step && step !== 'overview' ? '&step=' + enc(step) : ''); }
  function stepLabel(p, key) { var s = (p.steps || []).filter(function (x) { return x.key === key; })[0]; return s ? s.label : 'Overview'; }
  function stepOf(p, key) { return (p.steps || []).filter(function (x) { return x.key === key; })[0] || null; }

  // ---------- pieces ----------
  function waitingPill(p) {
    var w = p.waitingOn;
    var text = w === 'you' ? 'You' : w === 'cyndi' ? 'Cyndi' : w === 'completed' ? 'Completed' : 'Closed';
    var cls = w === 'you' ? 'pill orange' : w === 'completed' ? 'pill green' : 'pill tb-muted';
    return h('span', { class: cls, text: text });
  }
  function statusBadge(p) {
    var b = p.badge || { text: '', tone: '' };
    return h('span', { class: 'pill ' + (b.tone === 'action' ? 'orange' : b.tone === 'done' ? 'green' : 'tb-muted'), text: b.text });
  }
  // Six segments: done steps full, the current step half.
  function segments(p) {
    var box = h('span', { class: 'ps-seg-bar', role: 'img', 'aria-label': 'Progress: ' + Math.floor(p.progress || 0) + ' of 6 steps done' });
    for (var i = 0; i < 6; i++) {
      var left = (p.progress || 0) - i;
      box.appendChild(h('span', { class: 'ps-seg' + (left >= 1 ? ' full' : left > 0 ? ' half' : '') }));
    }
    return box;
  }
  function openBtn(no, step, text, cls, enabled, reason) {
    if (!enabled) return h('button', { type: 'button', class: 'btn ' + (cls || '') + ' ps-greyed', disabled: true, title: reason || '', text: text });
    return h('button', { type: 'button', class: 'btn ' + (cls || ''), text: text, onclick: function () { go(no, step); } });
  }
  function nextOrWaiting(p, compact) {
    var a = p.nextAction;
    if (a) return openBtn(p.projectNo, a.step, a.label, compact ? 'small' : '', a.canAct, a.reason);
    return h('span', { class: 'tb-waiting ps-wait', text: p.waitingText || p.badge.text });
  }

  // ---------- project header: breadcrumb + title + stepper ----------
  function renderHeader(p, step) {
    var box = nodeOf('projectHeader');
    if (!box) return;
    T.clear(box);
    var crumbs = [h('a', { href: (loc.pathname || '/portal/dashboard/') + '?view=projects', class: 'ps-crumb', text: 'Projects', onclick: function (e) { e.preventDefault(); leaveToProjects(); } }), ' / '];
    if (step && step !== 'overview') {
      crumbs.push(h('a', { href: stepUrl(p.projectNo), class: 'ps-crumb', text: p.projectNo, onclick: function (e) { e.preventDefault(); go(p.projectNo, 'overview'); } }), ' / ', h('span', { class: 'ps-crumb-now', text: stepLabel(p, step) }));
    } else crumbs.push(h('span', { class: 'ps-crumb-now', text: p.projectNo }));
    var meta = [p.company, p.neededBy ? 'Needed by ' + p.neededBy : ''].filter(Boolean).join(' · ');
    box.appendChild(h('nav', { class: 'ps-crumbs', 'aria-label': 'Breadcrumb' }, crumbs));
    box.appendChild(h('div', { class: 'ps-head' }, [
      h('div', null, [h('h1', { text: p.title }), h('div', { class: 'meta', text: p.projectNo + (meta ? ' · ' + meta : '') })]),
      statusBadge(p)
    ]));
    var list = h('ol', { class: 'ps-stepper' });
    (p.steps || []).forEach(function (s, i) {
      var live = s.state === 'done' || s.state === 'current';
      var kids = [h('span', { class: 'ps-dot', text: s.state === 'done' ? '✓' : String(i + 1) }), h('span', { class: 'ps-label', text: s.label }),
        h('span', { class: 'ps-sub', text: s.state === 'current' && !s.canAct ? 'In progress' : STEP_SUB[s.state] || '' })];
      var cls = 'ps-step ps-' + s.state + (step === s.key ? ' ps-viewing' : '');
      var item = live
        ? h('a', { class: cls, href: stepUrl(p.projectNo, s.key), 'aria-current': s.state === 'current' ? 'step' : null, onclick: function (e) { e.preventDefault(); go(p.projectNo, s.key); } }, kids)
        : h('span', { class: cls, 'aria-disabled': 'true', title: s.reason || '' }, kids);
      list.appendChild(h('li', null, item));
    });
    box.appendChild(list);
    T.show(box, true);
  }

  // ---------- project page panels (the view-project section) ----------
  function panel(title, body) { return h('div', { class: 'section' }, [h('h2', { text: title }), h('div', { class: 'body' }, body)]); }
  function overviewPanels(d) {
    var p = d.project, sum = d.summary || {};
    var step;
    if (p.nextAction) {
      step = [h('p', { class: 'ps-next-title', text: p.nextAction.label }),
        p.nextAction.note ? h('p', { class: 'hint', text: p.nextAction.note }) : null,
        nextOrWaiting(p, false),
        !p.nextAction.canAct && p.nextAction.reason ? h('p', { class: 'hint', text: p.nextAction.reason }) : null];
    } else step = [h('p', { class: 'ps-next-title tb-waiting', text: p.waitingText || p.badge.text })];
    var kv = function (k, v) { return h('div', { class: 'ps-kv' }, [h('span', { class: 'ps-k', text: k }), h('b', { text: v })]); };
    var summary = h('div', { class: 'ps-kvs' }, [kv('Products shortlisted', String(sum.products || 0)), kv('Total quantity', String(sum.units || 0)),
      kv('Delivery target', sum.deliveryTarget || '—'), kv('Delivery city', sum.deliveryCity || '—')]);
    var acts = (d.activity || []).map(function (a) {
      return h('li', null, [h('b', { text: a.actor || 'Cyndi Global' }), ' · ' + (a.detail || String(a.action || '').replace(/_/g, ' ')) + ' ', h('span', { class: 'when', text: T.when(a.at) })]);
    });
    return [panel('Your next step', step), panel('Project summary', summary),
      panel('Recent activity', acts.length ? h('ul', { class: 'ps-activity' }, acts) : h('p', { class: 'hint', text: 'No activity yet.' }))];
  }
  function briefPanel(d) {
    var p = d.project, sum = d.summary || {};
    var row = function (k, v) { return h('div', { class: 'ps-kv' }, [h('span', { class: 'ps-k', text: k }), h('b', { text: v || '—' })]); };
    return [panel('Brief', [h('p', { class: 'hint', text: 'Projects are set up by Cyndi Global. This is the brief as Cyndi entered it.' }),
      h('div', { class: 'ps-kvs' }, [row('Project', p.title), row('Brief', p.brief), row('Delivery city', sum.deliveryCity), row('Delivery target', sum.deliveryTarget)])])];
  }
  function showcasePanel(d) {
    var p = d.project, s = stepOf(p, 'showcase');
    if (s.state === 'waiting' || s.state === 'locked') return waitingPanel(s);
    var body = [h('p', { text: 'Cyndi curated this list of products for your project. Browse it and add the ones you want to your Shortlist.' })];
    if (s.state === 'current' && !s.canAct) body.push(h('p', { class: 'hint', text: s.reason || 'You can view the list; picking products needs edit access.' }));
    body.push(h('a', { class: 'btn', href: T.showcaseUrl(p.projectNo), text: s.state === 'done' ? 'Open the Showcase' : 'Pick products' }));
    return [panel('Showcase', body)];
  }
  function waitingPanel(s) {
    var greyed = s.state === 'waiting' || s.state === 'locked' || s.state === 'unavailable';
    return [panel(s.label, h('div', { class: greyed ? 'tb-waiting ps-wait-panel' : 'ps-wait-panel' }, [
      h('p', { class: 'ps-next-title', text: STEP_SUB[s.state] || '' }), h('p', { class: 'hint', text: s.reason || '' })]))];
  }
  function mockupsStatusPanel(p, s) {
    var m = p.mockups;
    return [panel('Mockups', [h('p', { class: 'ps-next-title', text: STEP_SUB[s.state] || '' }),
      h('p', { class: 'hint', text: m ? m.submitted + ' to review · ' + m.withCyndi + ' with Cyndi · ' + m.approved + ' approved' : 'Designs are visible to members with mockup access.' })])];
  }

  function fillProjectView(nodes) {
    var sec = nodeOf('view-project');
    if (!sec) return;
    T.clear(sec);
    nodes.forEach(function (n) { if (n) sec.appendChild(n); });
  }
  function notFoundPanel() {
    T.show(nodeOf('projectHeader'), false);
    fillProjectView([T.emptyBox('Project not found', 'This project does not exist or is not part of your company.',
      h('button', { type: 'button', class: 'btn line small', text: 'Back to Projects', onclick: leaveToProjects }))]);
  }

  // ---------- opening a project ----------
  function remember(no) { try { if (global.localStorage && S.userKey) global.localStorage.setItem('cyndi.lastProject.' + S.userKey, no); } catch { /* storage may be off */ } }
  function remembered() { try { var v = global.localStorage && S.userKey ? global.localStorage.getItem('cyndi.lastProject.' + S.userKey) : ''; return PROJECT_NO.test(String(v || '')) ? v : ''; } catch { return ''; } }
  function setView(v, opts) { if (typeof global.setView === 'function') global.setView(v, opts); }

  function go(no, step) {
    try { if (global.history && global.history.pushState) global.history.pushState(null, '', stepUrl(no, step)); } catch { /* the page still opens */ }
    openProject(no, step);
  }
  function leaveToProjects() {
    try { if (global.history && global.history.pushState) global.history.pushState(null, '', (loc.pathname || '/portal/dashboard/') + '?view=projects'); } catch { /* ignore */ }
    setView('projects');
  }
  function leaveProject() { S.cur = null; S.mounted = ''; T.show(nodeOf('projectHeader'), false); }

  function fetchDetail(no) {
    return T.request('GET', '/api/client/projects/' + enc(no)).then(function (r) {
      if (r.kind === 'auth') { T.goLogin(); return r; }
      if (r.kind === 'ok' && r.data && r.data.project) S.detail[no] = r.data;
      return r;
    });
  }
  function openProject(no, step) {
    if (STEP_KEYS.indexOf(step) < 0) step = 'overview';
    if (!PROJECT_NO.test(String(no || ''))) { S.cur = null; setView('project', { project: String(no || 'none').slice(0, 40) }); notFoundPanel(); return; }
    if (!S.cur || S.cur.no !== no || S.cur.step !== step) S.mounted = '';
    S.cur = { no: no, step: step };
    remember(no);
    setView('project', { project: no, step: step });
    var cached = S.detail[no];
    if (cached) draw(cached);
    else { fillProjectView([T.skeleton(3)]); T.show(nodeOf('projectHeader'), false); }
    var my = ++S.seq;
    return fetchDetail(no).then(function (r) {
      if (my !== S.seq || !S.cur || S.cur.no !== no) return;
      if (r.kind === 'ok') { draw(S.detail[no]); return; }
      if (r.kind === 'notfound' || r.kind === 'forbidden') { delete S.detail[no]; notFoundPanel(); return; }
      if (cached) return; // keep the last good data on screen
      T.show(nodeOf('projectHeader'), false);
      fillProjectView([T.stateBox(r.kind, { onRetry: function () { openProject(no, step); } })]);
    });
  }
  // Draws header + the step. The legacy screens (Shortlist tab, Mockups tab, order screen) are mounted once per project and step.
  function draw(d) {
    if (!S.cur || S.cur.no !== d.project.projectNo) return;
    var p = d.project, step = S.cur.step;
    renderHeader(p, step);
    var s = stepOf(p, step);
    var live = s && (s.state === 'done' || s.state === 'current');
    var key = p.projectNo + '|' + step;
    var mount = null;
    if (step === 'shortlist' && live && can('shortlist.view')) mount = 'shortlist';
    else if (step === 'mockups' && live && can('mockup.view')) mount = 'mockups';
    else if (step === 'order' && live) mount = 'order';
    if (mount) {
      if (S.mounted !== key) { S.mounted = key; mountLegacy(mount, p.projectNo); }
      return;
    }
    S.mounted = '';
    if (activeSection() !== 'view-project') setView('project', { project: p.projectNo, step: step }); // no scroll jump on a refresh
    var nodes;
    if (step === 'overview') nodes = overviewPanels(d);
    else if (step === 'brief') nodes = briefPanel(d);
    else if (step === 'showcase') nodes = showcasePanel(d);
    else if (step === 'mockups' && live) nodes = mockupsStatusPanel(p, s);
    else nodes = waitingPanel(s);
    fillProjectView(nodes);
  }
  function mountLegacy(which, no) {
    if (which === 'order') { if (typeof global.openOrderForm === 'function') global.openOrderForm(no); return; }
    var mod = T.modules[which];
    if (mod && mod.select) mod.select(no);
    setView(which === 'shortlist' ? 'tab-shortlist' : 'tab-mockups', { project: no, step: which });
    if (mod && mod.show) mod.show();
  }

  // ---------- project list data ----------
  function loadList() {
    if (S.known && !can('shortlist.view')) { S.list = { projects: [], tasks: [], truncated: false, noAccess: true }; return Promise.resolve(); }
    var my = ++S.listSeq;
    return T.request('GET', '/api/client/projects').then(function (r) {
      if (my !== S.listSeq) return;
      if (r.kind === 'auth') { T.goLogin(); return; }
      if (r.kind === 'ok' && Array.isArray(r.data.projects)) { S.list = r.data; S.listFailed = false; S.listLoaded = Date.now(); } else { S.listFailed = r.kind || 'error'; }
    });
  }
  function listProblem(retry) {
    return S.listFailed ? T.stateBox(S.listFailed, { onRetry: retry }) : null;
  }

  // ---------- Dashboard ----------
  function renderDashboard() {
    var sec = nodeOf('view-dashboard');
    if (!sec) return;
    T.clear(sec);
    var name = S.me && S.me.user && S.me.user.displayName ? String(S.me.user.displayName).split(' ')[0] : '';
    sec.appendChild(h('div', { class: 'band' }, [h('h1', { text: name ? 'Hello, ' + name : 'Hello' }), h('div', { class: 'meta', text: 'What needs you, and where each project stands.' })]));
    if (S.list && S.list.noAccess) {
      sec.appendChild(T.emptyBox('No projects for your role', 'Use the menu above for the parts of the Portal you can open.'));
      return;
    }
    if (!S.list) { sec.appendChild(S.listFailed ? listProblem(refreshList) : T.skeleton(3)); return; }
    if (S.listFailed) sec.appendChild(h('div', { class: 'tb-msg tb-msg-warn', role: 'status', text: 'Could not refresh. Showing the last data.' }));
    var tasks = S.list.tasks || [];
    var rows = tasks.map(function (t) {
      return h('div', { class: 'ps-task' }, [h('div', { class: 'ps-task-main' }, [h('b', { text: t.label }), h('span', { class: 'ps-task-sub', text: t.title + ' · ' + t.projectNo })]),
        h('button', { type: 'button', class: 'btn small', text: 'Open', onclick: function () { go(t.projectNo, t.step); } })]);
    });
    var cyndi = (S.list.projects || []).filter(function (p) { return p.waitingOn === 'cyndi'; }).length;
    sec.appendChild(h('h2', { class: 'section-title', text: 'Needs your attention' }));
    sec.appendChild(rows.length ? h('div', { class: 'ps-tasks' }, rows)
      : T.emptyBox('You are all caught up', cyndi ? cyndi + (cyndi === 1 ? ' project is' : ' projects are') + ' with Cyndi right now.' : 'Nothing needs you right now.'));
    var active = (S.list.projects || []).filter(function (p) { return !p.closed && p.waitingOn !== 'completed'; }).slice(0, 6);
    sec.appendChild(h('h2', { class: 'section-title', text: 'Active projects' }));
    sec.appendChild(active.length ? h('div', { class: 'ps-compact' }, active.map(compactRow))
      : T.emptyBox('No active projects', 'Cyndi Global sets up your projects. They appear here once they exist.'));
    sec.appendChild(h('p', null, h('a', { class: 'tb-link', href: (loc.pathname || '/portal/dashboard/') + '?view=projects', text: 'View all projects →', onclick: function (e) { e.preventDefault(); leaveToProjects(); } })));
  }
  function compactRow(p) {
    return h('div', { class: 'ps-row' + (p.waitingOn === 'you' ? '' : ' ps-row-wait') }, [
      h('div', { class: 'ps-row-main' }, [h('a', { class: 'ps-row-title', href: stepUrl(p.projectNo), text: p.title, onclick: function (e) { e.preventDefault(); go(p.projectNo, 'overview'); } }), h('span', { class: 'ps-row-sub', text: p.projectNo + ' · ' + p.stage })]),
      segments(p), h('div', { class: 'ps-row-next' }, nextOrWaiting(p, true))]);
  }

  // ---------- Projects list ----------
  function matchesTab(p, tab) { return tab === 'all' || (tab === 'done' ? p.waitingOn === 'completed' || p.waitingOn === 'closed' : p.waitingOn === tab); }
  function renderProjects() {
    var sec = nodeOf('view-projects');
    if (!sec) return;
    T.clear(sec);
    sec.appendChild(h('div', { class: 'band' }, [h('h1', { text: 'Projects' }), h('div', { class: 'meta', text: 'Projects are set up by Cyndi Global. Each one moves through Brief, Showcase, Shortlist, Mockups, Purchase order and Invoice.' })]));
    if (S.list && S.list.noAccess) { sec.appendChild(T.stateBox('forbidden')); return; }
    if (!S.list) { sec.appendChild(S.listFailed ? listProblem(refreshList) : T.skeleton(4)); return; }
    var all = S.list.projects || [];
    var tabs = h('div', { class: 'ps-tabs', role: 'tablist' }, TABS.map(function (t) {
      var n = all.filter(function (p) { return matchesTab(p, t[0]); }).length;
      return h('button', { type: 'button', role: 'tab', class: 'ps-tab' + (S.tab === t[0] ? ' on' : ''), 'aria-selected': S.tab === t[0] ? 'true' : 'false', text: t[1] + ' (' + n + ')', onclick: function () { S.tab = t[0]; renderProjects(); } });
    }));
    var search = h('input', { type: 'search', id: 'psSearch', class: 'ps-search', placeholder: 'Search by name or number', 'aria-label': 'Search projects', value: S.q });
    search.addEventListener('input', function () { S.q = search.value; renderProjectRows(); });
    sec.appendChild(h('div', { class: 'ps-toolbar' }, [tabs, search]));
    S.ui.rows = h('div', { class: 'section' }, h('div', { class: 'body tight' }));
    sec.appendChild(S.ui.rows);
    if (S.list.truncated) sec.appendChild(h('p', { class: 'hint', text: 'Showing your 200 newest projects.' }));
    renderProjectRows();
  }
  function renderProjectRows() {
    if (!S.ui.rows) return;
    var q = S.q.trim().toLowerCase();
    var list = (S.list.projects || []).filter(function (p) { return matchesTab(p, S.tab) && (!q || (p.title + ' ' + p.projectNo).toLowerCase().indexOf(q) >= 0); });
    list.sort(function (a, b) { return (b.waitingOn === 'you') - (a.waitingOn === 'you') || String(b.updatedAt).localeCompare(String(a.updatedAt)); });
    var body = S.ui.rows.querySelector('.body');
    T.clear(body);
    if (!list.length) { body.appendChild(h('p', { class: 'hint ps-empty', text: (S.list.projects || []).length ? 'No project matches.' : 'No projects yet. Cyndi Global sets up your projects.' })); return; }
    var head = h('tr', null, ['Project', 'Stage', 'Progress', 'Waiting on', 'Updated'].map(function (t) { return h('th', { text: t }); }));
    var trs = list.map(function (p) {
      var open = function () { go(p.projectNo, 'overview'); };
      var tr = h('tr', { class: 'ps-tr' + (p.waitingOn === 'you' ? '' : ' ps-tr-wait'), tabindex: '0', role: 'link', 'aria-label': 'Open ' + p.title }, [
        h('td', null, [h('b', { text: p.title }), h('div', { class: 'ps-row-sub', text: p.projectNo })]), h('td', { text: p.stage }), h('td', null, segments(p)),
        h('td', null, waitingPill(p)), h('td', { text: dateOf(p.updatedAt) })]);
      tr.addEventListener('click', open);
      tr.addEventListener('keydown', function (e) { if (e.key === 'Enter') open(); });
      return tr;
    });
    body.appendChild(h('table', null, [h('thead', null, head), h('tbody', null, trs)]));
  }

  // ---------- refresh, routing, start ----------
  function activeSection() { var a = doc.querySelector('.view.active'); return a ? a.id : ''; }
  function refreshList() {
    return loadList().then(function () { var a = activeSection(); if (a === 'view-dashboard') renderDashboard(); else if (a === 'view-projects') renderProjects(); });
  }
  function refreshOpen() {
    var a = activeSection();
    if (S.cur) {
      var no = S.cur.no, my = ++S.seq;
      return fetchDetail(no).then(function (r) { if (my === S.seq && r.kind === 'ok' && S.cur && S.cur.no === no) draw(S.detail[no]); });
    }
    if (a === 'view-dashboard' || a === 'view-projects') return refreshList();
    return Promise.resolve();
  }
  function route() {
    var q = new URLSearchParams(loc.search || '');
    if (/^#(shortlist|mockups)\?project=/.test(loc.hash || '')) return; // the hash route of tabs-common opens it
    var no = q.get('project');
    if (no !== null) { openProject(no, q.get('step') || 'overview'); return; }
    var v = q.get('view') || 'dashboard';
    if (v === 'tab-shortlist' || v === 'tab-mockups' || v === 'showcase') {
      var last = remembered(), step = v === 'tab-shortlist' ? 'shortlist' : v === 'tab-mockups' ? 'mockups' : 'showcase';
      if (last) { openProject(last, step); return; }
      setView('projects');
      return;
    }
    var target = v === 'purchase-orders' ? 'orders' : v === 'requisitions' ? 'portals' : v;
    var screens = { dashboard: 1, projects: 1, orders: 1, portals: 1, inventory: 1, team: 1 };
    setView(Object.prototype.hasOwnProperty.call(screens, target) ? target : 'dashboard');
  }
  var started = false;
  function observe(id, fn) {
    var sec = nodeOf(id);
    if (!sec || typeof global.MutationObserver !== 'function') return;
    new global.MutationObserver(function () { if (sec.classList.contains('active')) fn(); }).observe(sec, { attributes: true, attributeFilter: ['class'] });
  }
  function start() {
    if (started || !nodeOf('view-dashboard')) return;
    started = true;
    T.getMe().then(function (me) {
      S.known = me.status === 'ok';
      S.caps = me.caps;
      S.me = me.me || null;
      S.userKey = me.me && me.me.user && me.me.user.email ? String(me.me.user.email).toLowerCase() : '';
      observe('view-dashboard', function () { renderDashboard(); refreshList(); });
      observe('view-projects', function () { renderProjects(); refreshList(); });
      T.onWrite(function () { refreshOpen(); });
      if (global.addEventListener) {
        global.addEventListener('popstate', route);
        global.addEventListener('visibilitychange', function () { if (!doc.hidden) refreshOpen(); });
      }
      global.setInterval(function () { if (!doc.hidden) refreshOpen(); }, 30000);
      var first = new URLSearchParams(loc.search || '');
      if (first.get('project') === null && !first.get('view')) { renderDashboard(); refreshList(); }
      route();
    });
  }
  global.CyndiPortal = { openProject: function (no, step) { return openProject(no, step); }, go: go, leaveProject: leaveProject, route: route, start: start, stepUrl: stepUrl, state: S };
  if (doc && doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', function () { setTimeout(start, 0); });
  else if (doc) setTimeout(start, 0);
})(typeof window !== 'undefined' ? window : globalThis);
