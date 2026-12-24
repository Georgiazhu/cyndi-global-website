/*
 * Portal project pages: ONE Projects page (tasks on top, project table below), project overview with the five-step stepper.
 * Plain script, no bundler. Everything lives under window.CyndiPortal; it builds on window.CyndiTabs (tabs-common.js).
 *
 *   GET /api/client/projects        { projects:[{ projectNo, title, company, stage, steps[5], waitingOn, badge, nextAction, waitingText, progress, updatedAt }],
 *                                     tasks:[{ type, label, step, projectNo, title }], truncated }
 *   GET /api/client/projects/:no    { project (same fields + brief, deliveryCity), summary, activity[] }
 *   GET /api/client/projects/:no/orders   { project, access:{lines,money}, ordering:{ phase, completed, canOrder, canComplete, allOrdered, gate2?:{ok,approved,total}, pieces?:{confirmed,ordered,left}, lines? }, orders:[{ orderNo, status, statusLabel, createdAt, pieces, placedBy, receipt: null|'partly'|'received', shipment: null|{count,carrier,statusLabel}, lines?, totals?, shipments? }], progress }
 *   POST /api/portal/dashboard/           { action:'confirmOrder', projectNo, items:[{ lineNo, qty }] } places one batch of the confirmed Shortlist;
 *                                         { action:'completeProject', projectNo } closes the project by hand (both order.confirm; the server checks again)
 * Project payloads may carry orderProgress { label, orders } (status only, no amounts): shown in the list and the project header.
 * The server decides every step state, who the project waits on and the next action (functions/_lib/project-steps.js); this file only draws
 * them. Steps that are not actionable or wait for Cyndi are greyed: they are <span aria-disabled> with no click handler. Every action is still
 * checked by the server (capability, company, gates).
 *
 * URLs: /portal/dashboard/?project=PRJ-26-003&step=shortlist (steps: showcase shortlist mockups order invoice; none = overview).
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
  var STEP_KEYS = ['showcase', 'shortlist', 'mockups', 'order', 'invoice'];
  var TABS = [['all', 'All'], ['you', 'Action needed'], ['cyndi', 'Pending Cyndi'], ['done', 'Completed']];
  var STATUS_TEXT = { you: 'Action needed', cyndi: 'Pending Cyndi', completed: 'Completed', closed: 'Closed' };
  var CYNDI_TIP = 'Cyndi is working on this';
  var STEP_STATE_TEXT = { done: 'done', current: 'action needed', waiting: 'pending Cyndi', locked: 'not open yet', unavailable: 'not available yet' };
  var STEP_SUB = { done: 'Done', current: 'Action needed', waiting: 'Pending Cyndi', locked: 'Not open yet', unavailable: 'Not available yet' };
  var S = { caps: null, known: false, list: null, listFailed: false, listLoaded: 0, tab: 'all', q: '', view: '', detail: {}, orders: {}, ordersBusy: {}, moreBusy: {}, moreFailed: {}, cur: null, mounted: '', seq: 0, listSeq: 0, userKey: '', ui: {} };

  function can(c) { return !!S.caps && S.caps.has(c); }
  // The design team (approves mockups, has no Projects): its one screen is Mockups. Every project, step and view address opens it.
  function mockupsOnly() { return !!S.known && can('mockup.approve') && !can('shortlist.view'); }
  function nodeOf(id) { return doc.getElementById(id); }
  function dateOf(iso) { return iso ? String(iso).slice(0, 10) : ''; }
  function stepUrl(no, step) { return (loc.pathname || '/portal/dashboard/') + '?project=' + enc(no) + (step && step !== 'overview' ? '&step=' + enc(step) : ''); }
  function listUrl() { return loc.pathname || '/portal/dashboard/'; }
  function stepLabel(p, key) { var s = (p.steps || []).filter(function (x) { return x.key === key; })[0]; return s ? s.label : 'Overview'; }
  function stepOf(p, key) { return (p.steps || []).filter(function (x) { return x.key === key; })[0] || null; }

  // ---------- pieces ----------
  function statusPill(p) {
    var w = p.waitingOn;
    var cls = 'ps-st pill ' + SC().toneClass(w === 'you' ? 'action' : w === 'completed' ? 'done' : w === 'cyndi' ? 'cyndi' : 'grey');
    return h('span', { class: cls, text: STATUS_TEXT[w] || 'Closed' });
  }
  function statusBadge(p) {
    var b = p.badge || { text: '', tone: '' };
    return h('span', { class: 'ps-st pill ' + SC().toneClass(b.tone === 'action' || b.tone === 'done' || b.tone === 'wait' ? b.tone : 'grey'), text: b.text });
  }
  // Fill up to the first pending step, skipping any unavailable steps.
  function reachedIndex(steps) {
    var last = -1;
    for (var i = 0; i < steps.length; i++) {
      if (steps[i].state === 'done') last = i;
      else if (steps[i].state !== 'unavailable') return i;
    }
    return last;
  }
  // Short text under the stage name in the table: the next action, or what Cyndi is doing.
  function nextText(p) {
    if (p.nextAction) return p.nextAction.label;
    var w = String(p.waitingText || '');
    if (w) return w.replace(/^Waiting for Cyndi:\s*/, 'Cyndi ');
    return p.waitingOn === 'completed' ? 'All steps done' : p.waitingOn === 'closed' ? 'Project closed' : '';
  }
  // Compact stepper for a table row: five small dots joined by a line (done = check colour, current = accent, rest = grey outline),
  // then the stage name and, under it, the next action or waiting text. State also as hidden text and a tooltip.
  function miniProgress(p) {
    var steps = p.steps || [], reach = reachedIndex(steps);
    var dots = h('span', { class: 'ps-mini', role: 'img', 'aria-label': 'Progress: ' + (p.stage || '') });
    steps.forEach(function (s, i) {
      var txt = STEP_STATE_TEXT[s.state] || '';
      dots.appendChild(h('span', { class: 'ps-mdot ps-mdot-' + s.state + (i > 0 && i <= reach ? ' ps-mon' : ''), title: s.label + ': ' + (s.state === 'waiting' ? CYNDI_TIP : txt) }, h('span', { class: 'ps-vh', text: s.label + ' (' + txt + ')' })));
    });
    var nt = nextText(p);
    return h('div', { class: 'ps-prog' }, [dots, h('div', { class: 'ps-prog-txt' }, [h('b', { class: 'ps-prog-stage', text: p.stage || '' }), nt ? h('span', { class: 'ps-prog-next', text: nt }) : null,
      p.orderProgress && p.orderProgress.label ? h('span', { class: 'ps-prog-order', text: p.orderProgress.label }) : null])]);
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

  // "Mark as completed": a project-level action in the header, next to the status pill. Needs the order data of the project (the server says canComplete).
  function completeButton(p) {
    if (p.offline) return null;
    var os = S.orders[p.projectNo], data = os && os.data;
    if (!data || !data.ordering || !data.ordering.canComplete) return null;
    var icon = h('span', { class: 'ps-check', 'aria-hidden': 'true', text: '\u2713' });
    return h('button', { type: 'button', class: 'btn gray small ps-complete', onclick: function () { completeDialog(p); } }, [icon, 'Mark as completed']);
  }
  // ---------- project header: breadcrumb + title + stepper ----------
  function renderHeader(p, step, viewKey) {
    var box = nodeOf('projectHeader');
    if (!box) return;
    T.clear(box);
    var toList = function (e) { e.preventDefault(); leaveToProjects(); };
    box.appendChild(h('div', { class: 'ps-topbar' }, [
      h('nav', { class: 'ps-crumbs', 'aria-label': 'Breadcrumb' }, (function () {
        var c = [h('a', { href: listUrl(), class: 'ps-crumb', text: 'Projects', onclick: toList }), ' / '];
        if (step && step !== 'overview') c.push(h('a', { href: stepUrl(p.projectNo), class: 'ps-crumb', text: p.projectNo, onclick: function (e) { e.preventDefault(); go(p.projectNo, 'overview'); } }), ' / ', h('span', { class: 'ps-crumb-now', text: stepLabel(p, step) }));
        else c.push(h('span', { class: 'ps-crumb-now', text: p.projectNo }));
        return c;
      })())]));
    var meta = [p.projectNo, p.company, p.neededBy ? 'Delivery target ' + p.neededBy : ''].filter(Boolean).join(' \u00b7 ');
    box.appendChild(h('div', { class: 'ps-head' }, [h('span', { class: 'ps-avatar', 'aria-hidden': 'true', text: T.initials(p.title) }), h('div', { class: 'ps-head-main' }, [h('h1', { text: p.title }), h('div', { class: 'meta', text: meta }),
      p.orderProgress && p.orderProgress.label ? h('div', { class: 'ps-order-progress' }, [h('span', { class: 'ps-vh', text: 'Orders: ' }), h('span', { class: 'pill ' + SC().toneClass('cyndi'), text: p.orderProgress.label })]) : null]), h('div', { class: 'ps-head-side' }, [statusBadge(p), completeButton(p)])]));
    var steps = p.steps || [], reach = reachedIndex(steps);
    var list = h('ol', { class: 'ps-stepper' });
    steps.forEach(function (s, i) {
      var readInvoice = p.offline && s.key === 'invoice' && s.state === 'waiting';
      var live = readInvoice || s.state === 'done' || s.state === 'current';
      var kids = [h('span', { class: 'ps-dot', text: s.state === 'done' ? '\u2713' : s.state === 'waiting' ? '\u25F7' : String(i + 1) }), h('span', { class: 'ps-label', text: s.label }),
        h('span', { class: 'ps-vh', text: ' (' + (s.state === 'current' && !s.canAct ? 'in progress' : STEP_STATE_TEXT[s.state] || '') + ')' })];
      var cls = 'ps-step ps-' + s.state + ((viewKey || step) === s.key ? ' ps-viewing' : '');
      var item = live
        ? h('a', { class: cls + (readInvoice ? ' co-invoice-link' : ''), href: stepUrl(p.projectNo, s.key), title: s.label, 'aria-current': readInvoice || s.state === 'current' ? 'step' : null, onclick: function (e) { e.preventDefault(); go(p.projectNo, s.key); } }, kids)
        : h('span', { class: cls, 'aria-disabled': 'true', title: s.state === 'waiting' ? CYNDI_TIP + (s.reason ? '. ' + s.reason : '') : s.reason || '' }, kids);
      list.appendChild(h('li', { class: i > 0 && i <= reach ? 'ps-on' : '' }, item));
    });
    box.appendChild(list);
    box.appendChild(h('div', { class: 'ps-legend', 'aria-label': 'Legend' }, [['done', 'Done'], ['current', 'Action needed'], ['waiting', 'Pending Cyndi'], ['locked', 'Not yet']].map(function (k) {
      return h('span', { class: 'ps-leg ps-leg-' + k[0] }, [h('i', { class: 'ps-leg-dot', 'aria-hidden': 'true' }), k[1]]);
    })));
    T.show(box, true);
  }
  // ---------- project page panels (the view-project section) ----------
  function panel(title, body) { return h('div', { class: 'section' }, [h('h2', { text: title }), h('div', { class: 'body' }, body)]); }
  // The step whose content a project page shows when no step is in the address (Projects list, attention cards, breadcrumb): the step the project
  // is at. Action needed -> that step; pending Cyndi -> the step she is working on (a first mockup round with no design yet shows the submitted Shortlist
  // read-only, which is what there is to look at); completed or closed -> the last step that is done.
  function currentStepKey(p) {
    var steps = p.steps || [], a = p.nextAction;
    if (a && STEP_KEYS.indexOf(a.step) >= 0) return a.step;
    var wait = steps.filter(function (x) { return x.state === 'waiting'; })[0];
    if (wait) {
      var m = p.mockups;
      if (wait.key === 'mockups' && m && !(Number(m.submitted) + Number(m.approved) > 0) && stepOf(p, 'shortlist') && stepOf(p, 'shortlist').state === 'done') return 'shortlist';
      return wait.key;
    }
    for (var i = steps.length - 1; i >= 0; i--) if (steps[i].state === 'done') return steps[i].key;
    return 'showcase';
  }
  // "Project details" under the step content: the summary tiles and the recent activity, collapsed.
  function detailsNode(d) {
    var sum = d.summary || {};
    var kv = function (k, v) { return h('div', { class: 'ps-kv' }, [h('span', { class: 'ps-k', text: k }), h('b', { text: v })]); };
    var summary = h('div', { class: 'ps-kvs' }, [kv('Products shortlisted', String(sum.products || 0)), kv('Total quantity', String(sum.units || 0)),
      kv('Delivery target', sum.deliveryTarget || '\u2014'), kv('Delivery city', sum.deliveryCity || '\u2014')]);
    var acts = (d.activity || []).map(function (a) {
      return h('li', null, [h('span', { class: 'when', text: T.when(a.at) }), h('div', { class: 'ps-act-text' }, [h('b', { text: a.actor || 'Cyndi Global' }), ' \u00b7 ' + (a.detail || String(a.action || '').replace(/_/g, ' '))])]);
    });
    return h('details', { class: 'ps-details' }, [h('summary', { text: 'Project details' }), panel('Project summary', summary),
      panel('Recent activity', acts.length ? h('ul', { class: 'ps-activity' }, acts) : h('p', { class: 'hint', text: 'No activity yet.' }))]);
  }
  function showDetails(d) {
    var box = nodeOf('projectDetails');
    if (!box) return;
    T.clear(box);
    if (d) { box.appendChild(detailsNode(d)); T.show(box, true); } else T.show(box, false);
  }
  function showNote(text) {
    var box = nodeOf('projectNote');
    if (!box) return;
    T.clear(box);
    if (text) { box.appendChild(h('p', { class: 'tb-waiting-label ps-waitline', role: 'status', text: text })); T.show(box, true); } else T.show(box, false);
  }
  function showcasePanel(d) {
    var p = d.project, s = stepOf(p, 'showcase');
    if (s.state === 'waiting' || s.state === 'locked') return waitingPanel(s);
    var body = [h('p', { text: 'Cyndi curated this list of products for your project. Browse it and add the ones you want to your Shortlist.' })];
    if (s.state === 'current' && !s.canAct) body.push(h('p', { class: 'hint', text: s.reason || 'You can view the list; picking products needs edit access.' }));
    body.push(h('a', { class: 'btn', href: showcaseHref(p.projectNo), text: s.state === 'done' ? 'Open the Showcase' : 'Pick products' }));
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
      h('p', { class: 'hint', text: m ? m.submitted + ' to review' + (m.picked ? ' (' + m.picked + ' picked)' : '') + ' · ' + m.withCyndi + ' pending Cyndi · ' + m.approved + ' approved' : 'Designs are visible to members with mockup access.' })])];
  }

  // ---------- Purchase order step: one progress card, an order card per order (expands to lines and shipments), New order in a drawer ----------
  // One combined status pill per order (the server computes the stage from the order status and the price state; "Confirmed" is never shown).
  function SC() { return global.CyndiStatus || { toneClass: function () { return 'st-idle'; }, statusClass: function () { return 'st-idle'; } }; }
  function stageOf(o) { var g = o.stage; return g && typeof g === 'object' && g.label ? g : { key: '', label: o.statusLabel || o.status || '', tone: 'cyndi' }; }
  function orderPill(o) {
    var g = stageOf(o);
    var pill = h('span', { class: 'ps-st ' + 'pill ' + SC().toneClass(g.tone || 'cyndi'), text: g.label });
    return g.note ? h('span', { class: 'ps-stage' }, [pill, h('span', { class: 'ps-stage-note', text: g.note })]) : pill;
  }
  // Receipt tag from the derived state only ('partly' | 'received'); 'View in Inventory' only for a member who can see Inventory.
  var RECEIPT_TAG = { partly: ['Partly received', 'pill st-cyndi'], received: ['Received', 'pill st-done'] };
  function receiptPill(o) {
    var t = RECEIPT_TAG[o.receipt];
    return t ? h('span', { class: 'ps-st ps-receipt ' + t[1], 'data-receipt': o.receipt, text: t[0] }) : null;
  }
  function inventoryLink(o) {
    if (!RECEIPT_TAG[o.receipt] || !can('inventory.view')) return null;
    return h('a', { class: 'ps-ocard-inv', href: '/portal/dashboard/?view=inventory&order=' + encodeURIComponent(o.orderNo || ''), text: 'View in Inventory', onclick: function (e) {
      var nav = doc.querySelector('.mainnav [data-view="inventory"]');
      var inv = global.CyndiPortalInventory;
      if (nav && typeof nav.click === 'function') {
        e.preventDefault();
        if (inv && typeof inv.showOrder === 'function') inv.showOrder(o.orderNo);
        nav.click();
      }
    } });
  }
  function usd(n) { return (Number(n) || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function placedText(o) { var b = o.placedBy || {}; return b.by === 'cyndi' ? 'Cyndi Global, on your behalf' : (b.name || 'Your company'); }
  function loadOrders(no) {
    if (S.ordersBusy[no] || isRecorded(S.detail[no])) return;
    S.ordersBusy[no] = true;
    T.request('GET', '/api/client/projects/' + enc(no) + '/orders').then(function (r) {
      S.ordersBusy[no] = false;
      if (r.kind === 'auth') { T.goLogin(); return; }
      if (isRecorded(S.detail[no])) return;
      if (r.kind === 'ok' && r.data && Array.isArray(r.data.orders)) S.orders[no] = { data: r.data };
      else if (!S.orders[no] || !S.orders[no].data) S.orders[no] = { failed: r.kind || 'error' }; // keep the last good list on a failed refresh
      if (S.cur && S.cur.no === no && S.detail[no]) draw(S.detail[no]);
    });
  }
  // The next page of orders, appended to the loaded ones (an order already listed is not added twice).
  function loadMoreOrders(no) {
    var os = S.orders[no], data = os && os.data;
    if (!data || S.moreBusy[no]) return;
    S.moreBusy[no] = true; S.moreFailed[no] = false;
    if (S.cur && S.cur.no === no && S.detail[no]) draw(S.detail[no]);
    T.request('GET', '/api/client/projects/' + enc(no) + '/orders?offset=' + data.orders.length).then(function (r) {
      S.moreBusy[no] = false;
      if (r.kind === 'auth') { T.goLogin(); return; }
      var cur = S.orders[no] && S.orders[no].data;
      if (cur === data && r.kind === 'ok' && r.data && Array.isArray(r.data.orders)) {
        var have = {};
        data.orders.forEach(function (o) { have[o.orderNo] = 1; });
        data.orders = data.orders.concat(r.data.orders.filter(function (o) { return !have[o.orderNo]; }));
        data.page = r.data.page; data.summary = r.data.summary || data.summary;
      } else if (cur === data) S.moreFailed[no] = true;
      if (S.cur && S.cur.no === no && S.detail[no]) draw(S.detail[no]);
    });
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  // Progress: "n orders · k shipped · p pieces ordered" (counts only, every member). Orders have no cap, so there is no ratio.
  function progressOf(data) {
    var sm = data.summary;
    // Totals of EVERY order come from the server (the list holds one page only); an older answer without them is counted from the list.
    if (sm && sm.stages && typeof sm.orders === 'number') {
      var st = sm.stages, c = function (k) { return Number(st[k]) || 0; };
      return {
        orders: sm.orders, ordered: Number(sm.pieces) || 0, shipped: c('shipped') + c('in_transit'), delivered: c('delivered'), pricing: c('pricing_pending'),
        ready: c('final_ready'), questioned: c('questioned'), production: c('in_production')
      };
    }
    var live = data.orders.filter(function (o) { return o.status !== 'cancelled'; });
    return {
      orders: live.length,
      ordered: live.reduce(function (n, o) { return n + (Number(o.pieces) || 0); }, 0),
      shipped: live.filter(function (o) { return stageOf(o).key === 'shipped' || stageOf(o).key === 'in_transit'; }).length,
      delivered: live.filter(function (o) { return stageOf(o).key === 'delivered'; }).length,
      pricing: live.filter(function (o) { return stageOf(o).key === 'pricing_pending'; }).length,
      ready: live.filter(function (o) { return stageOf(o).key === 'final_ready'; }).length,
      questioned: live.filter(function (o) { return stageOf(o).key === 'questioned'; }).length,
      production: live.filter(function (o) { return stageOf(o).key === 'in_production'; }).length
    };
  }
  function progressText(g) {
    if (!g.orders) return 'No orders yet';
    var parts = [plural(g.orders, 'order', 'orders')];
    if (g.pricing) parts.push(g.pricing + ' pricing pending');
    if (g.ready) parts.push(g.ready + ' final price ready');
    if (g.questioned) parts.push(g.questioned + ' price questioned');
    if (g.production) parts.push(g.production + ' in production');
    if (g.shipped) parts.push(g.shipped + ' shipped');
    if (g.delivered) parts.push(g.delivered + ' delivered');
    parts.push(plural(g.ordered, 'piece', 'pieces') + ' ordered');
    return parts.join(' \u00b7 ');
  }
  function newOrderState(data) {
    var ord = data.ordering || {};
    if (!ord.products || !can('order.confirm') || ord.completed) return null;
    if (ord.gate2 && ord.gate2.ok === false) return { disabled: true, reason: 'Pick a design for every product first (' + (Number(ord.gate2.approved) || 0) + ' of ' + (Number(ord.gate2.total) || 0) + ' picked)' };
    if (ord.canOrder) return { disabled: false, reason: '' };
    return null;
  }
  function progressCard(p, data) {
    var g = progressOf(data), ord = data.ordering || {}, st = newOrderState(data);
    var stateText = ord.completed ? 'Completed' : g.orders ? 'Orders in progress' : '';
    var text = progressText(g);
    var head = [h('div', { class: 'ps-prog-text', text: text })];
    if (stateText) head.push(h('span', { class: 'ps-st pill ' + SC().toneClass(ord.completed ? 'done' : 'cyndi'), text: stateText }));
    var kids = [h('div', { class: 'ps-prog-head' }, head)];
    var acts = [];
    if (st) {
      var reasonId = 'psNoOrderWhy';
      var btn = h('button', { type: 'button', class: 'btn small ps-neworder', text: 'New order', disabled: st.disabled, 'aria-describedby': st.disabled ? reasonId : null, title: st.reason || null,
        onclick: function () { if (!btn.disabled) newOrderDrawer(p, data, btn); } });
      acts.push(btn);
      if (st.disabled) acts.push(h('span', { class: 'hint ps-why', id: reasonId, text: st.reason }));
    }
    if (acts.length) kids.push(h('div', { class: 'ps-prog-actions' }, acts));
    return h('div', { class: 'ps-progress' }, kids);
  }
  // ---- price state of an order (estimate -> final price offered by Cyndi -> accepted / questioned) ----
  var ESTIMATE_NOTE = 'Shipping and other charges will be confirmed by Cyndi. This total is an estimate.';
  function quoteOf(o) { return o.quote && typeof o.quote === 'object' ? o.quote : { state: 'fixed', stateLabel: '', estimate: false }; }
  function cardAmount(o) {
    var q = quoteOf(o), t = o.totals;
    if (!t) return null;
    if (q.state === 'offered' && q.offer) return 'Final ' + usd(q.offer.total);
    if (q.estimate) return 'Est. ' + usd(t.total);
    return usd(t.total);
  }
  function shipmentLine(o) { var s = o.shipment; return s ? [s.carrier, s.statusLabel || s.status].filter(Boolean).join(' \u00b7 ') : ''; }
  function orderCard(p, o, money, canOpen) {
    var open = canOpen && S.ui.order && S.ui.order.no === p.projectNo && S.ui.order.orderNo === o.orderNo;
    var meta = [h('span', { text: 'Placed ' + o.createdAt }), h('span', { text: placedText(o) })];
    var ship = shipmentLine(o);
    if (ship) meta.push(h('span', { class: 'ps-ocard-ship', text: ship }));
    var top = [h('b', { class: 'ps-ocard-no', text: o.orderNo }), orderPill(o), receiptPill(o), h('span', { class: 'ps-ocard-pcs', text: plural(Number(o.pieces) || 0, 'pc', 'pcs') })];
    if (money && o.totals) top.push(h('span', { class: 'ps-ocard-amt', text: cardAmount(o) }));
    var inner = [h('div', { class: 'ps-ocard-top' }, top), h('div', { class: 'ps-ocard-meta' }, meta)];
    var head;
    if (canOpen) {
      head = h('button', { type: 'button', class: 'ps-ocard-head', 'aria-expanded': open ? 'true' : 'false', 'aria-label': (open ? 'Hide ' : 'Show ') + o.orderNo + ' details',
        onclick: function () { S.ui.order = open ? null : { no: p.projectNo, orderNo: o.orderNo }; draw(S.detail[p.projectNo]); } }, inner);
    } else head = h('div', { class: 'ps-ocard-head' }, inner);
    var kids = [head];
    var invLink = inventoryLink(o);
    if (invLink) kids.push(h('div', { class: 'ps-ocard-links' }, invLink));
    if (open) kids.push(h('div', { class: 'ps-ocard-body' }, orderDetailBody(p, o, money)));
    return h('div', { class: 'ps-ocard' + (o.status === 'cancelled' ? ' ps-ocard-off' : '') + (open ? ' ps-ocard-on' : ''), 'data-order': o.orderNo }, kids);
  }
  function orderListPanel(p, data) {
    var money = !!(data.access && data.access.money), canOpen = !!(data.access && data.access.lines), ord = data.ordering || {};
    var nodes = [];
    if (ord.completed) nodes.push(h('div', { class: 'tb-banner tb-banner-confirmed', text: 'This project is completed. No further orders can be placed.' }));
    nodes.push(progressCard(p, data));
    // newest first, cancelled orders greyed at the end
    var list = data.orders.slice().reverse();
    var live = list.filter(function (o) { return o.status !== 'cancelled'; });
    // an order whose final price waits for an answer is on top (it is always on the first page the server sends)
    list = live.filter(function (o) { return stageOf(o).key === 'final_ready'; }).concat(live.filter(function (o) { return stageOf(o).key !== 'final_ready'; }), list.filter(function (o) { return o.status === 'cancelled'; }));
    var body = list.length
      ? [h('div', { class: 'ps-ocards' }, list.map(function (o) { return orderCard(p, o, money, canOpen); }))]
      : [h('p', { class: 'hint', text: 'No purchase order has been placed for this project yet.' })];
    var pg = data.page, total = pg && Number(pg.count) || 0;
    if (pg && pg.more && total > data.orders.length) {
      var busy = !!S.moreBusy[p.projectNo];
      var more = h('button', { type: 'button', class: 'btn gray small', text: busy ? 'Loading\u2026' : 'Show more', disabled: busy, onclick: function () { loadMoreOrders(p.projectNo); } });
      body.push(h('p', { class: 'hint', role: 'status' }, ['Showing ' + data.orders.length + ' of ' + total + ' orders. ', more, S.moreFailed[p.projectNo] ? ' Could not load more orders. Try again.' : '']));
    }
    nodes.push(panel('Purchase orders', body));
    if (!canOpen) nodes.push(h('p', { class: 'hint', text: 'Products and amounts are visible to your company admin.' }));
    return nodes;
  }
  function afterOrderChange(no) {
    delete S.orders[no];
    loadOrders(no);
    var my = ++S.seq;
    return fetchDetail(no).then(function (r) { if (my === S.seq && r.kind === 'ok' && S.cur && S.cur.no === no) draw(S.detail[no]); });
  }
  // ---- New order: a side drawer (focus stays inside, Esc and the overlay close it) with the per-line quantities and the review under them ----
  var drawerSeq = 0;
  function openDrawer(title, opener, build) {
    var titleId = 'psdr' + (++drawerSeq);
    var closeBtn = h('button', { type: 'button', class: 'ps-drawer-x', 'aria-label': 'Close', text: '\u00d7' });
    var body = h('div', { class: 'ps-drawer-body' });
    var aside = h('aside', { class: 'ps-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }, [
      h('div', { class: 'ps-drawer-head' }, [h('h2', { id: titleId, text: title }), closeBtn]), body]);
    var overlay = h('div', { class: 'ps-drawer-ov' }, aside);
    var busy = false;
    function close() {
      doc.removeEventListener('keydown', onKey, true);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (opener && opener.focus) opener.focus();
    }
    function onKey(e) {
      if (e.key === 'Escape' && !busy) { if (doc.querySelector('.tb-overlay')) return; e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      var items = aside.querySelectorAll('button,input,select,textarea'), list = [];
      for (var i = 0; i < items.length; i++) if (!items[i].disabled) list.push(items[i]);
      if (!list.length) return;
      var first = list[0], last = list[list.length - 1];
      if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    closeBtn.addEventListener('click', function () { if (!busy) close(); });
    overlay.addEventListener('click', function (e) { if (e.target === overlay && !busy) close(); });
    doc.addEventListener('keydown', onKey, true);
    doc.body.appendChild(overlay);
    build(body, { close: close, busy: function (v) { busy = !!v; } });
    closeBtn.focus();
    return { close: close };
  }
  // ---- New order: per approved Shortlist product a colour x size grid of quantities ("One size" when the product has no sizes,
  // a single field when it has neither), an optional note per line, live pieces and (price.view) the tier unit price, MOQ hint and
  // estimated line totals, a review list in the same drawer, then "Place order". Zero quantities are not sent. ----
  var MAX_QTY = 100000, MAX_LINE_NOTE = 300;
  function sizeLabel(sz) { return sz === 'OS' ? 'One size' : sz; }
  function tierFor(tiers, qty) {
    var list = (Array.isArray(tiers) ? tiers : []).slice().sort(function (a, b) { return a.quantity - b.quantity; });
    if (!list.length) return null;
    var price = Number(list[0].price);
    list.forEach(function (t) { if (qty >= Number(t.quantity)) price = Number(t.price); });
    return price;
  }
  function orderCells(prod) {
    var colours = (prod.colors || []).length ? prod.colors : [{ id: '', name: '' }];
    var sizes = (prod.sizes || []).length ? prod.sizes : [''];
    var out = [];
    colours.forEach(function (c) { sizes.forEach(function (sz) { out.push({ key: prod.productId + '|' + c.id + '|' + sz, productId: prod.productId, colorId: c.id, color: c.name, size: sz }); }); });
    return out;
  }
  // ---- product thumbnail and colour swatch (drawer, order detail): the picked design's main image (access-checked file route), else the
  // catalogue image, else a neutral line icon; a broken image falls through to the next one, never shows a broken icon ----
  function thumbCandidates(designFileId, image) {
    var out = [];
    if (designFileId != null && designFileId !== '') out.push('/api/client/mockup-files/' + enc(String(designFileId)));
    var u = T.safeUrl(image);
    if (u) out.push(u);
    return out;
  }
  function productThumb(cands, label) {
    var wrap = h('span', { class: 'ps-thumb' });
    function placeholder() { wrap.textContent = ''; wrap.appendChild(h('span', { class: 'ps-thumb-ph', 'aria-hidden': 'true' })); }
    function show(i) {
      wrap.textContent = '';
      if (i >= cands.length) { placeholder(); return; }
      var url = cands[i];
      var img = h('img', { src: url, alt: '', loading: 'lazy' });
      img.addEventListener('error', function () { show(i + 1); });
      var b = h('button', { type: 'button', class: 'ps-thumb-btn', 'aria-label': 'View larger: ' + label }, img);
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        T.openModal({ title: label, body: h('div', { class: 'tb-lightbox' }, h('img', { src: url, alt: label })), confirmLabel: 'Close', onConfirm: function () { return { ok: true }; } });
      });
      wrap.appendChild(b);
    }
    if (cands.length) show(0); else placeholder();
    return wrap;
  }
  function lightHex(hex) {
    var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return true;
    var v = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
    var r = parseInt(v.slice(0, 2), 16), g = parseInt(v.slice(2, 4), 16), b = parseInt(v.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) > 200;
  }
  // Round dot with a thin border; the catalogue hex first, else the swatch image, else a neutral grey. Light colours get a visible border.
  function colourDot(sw) {
    sw = sw || {};
    var hex = /^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(sw.hex || '').trim()) ? (String(sw.hex).trim().charAt(0) === '#' ? String(sw.hex).trim() : '#' + String(sw.hex).trim()) : '';
    var dot = h('span', { class: 'ps-swatch' + (!hex || lightHex(hex) ? ' ps-swatch-light' : ''), 'aria-hidden': 'true' });
    var img = !hex ? T.safeUrl(sw.image) : '';
    if (hex) dot.style.backgroundColor = hex;
    else if (img) dot.style.backgroundImage = 'url("' + String(img).replace(/["\\\n\r]/g, '') + '")';
    return dot;
  }
  function colourLabel(name, sw) { return h('span', { class: 'ps-colour' }, [colourDot(sw), h('span', { text: name })]); }
  function productHead(prod, extra) {
    var design = prod.design || null;
    var label = prod.name + (prod.sku ? ' (' + prod.sku + ')' : '');
    var text = [h('b', { text: prod.name }), h('span', { class: 'ps-row-sub', text: prod.sku })];
    if (design && design.label) text.push(h('span', { class: 'ps-pick-label', text: 'Design: option ' + design.label }));
    return h('span', { class: 'ps-prod-head' }, [productThumb(thumbCandidates(design && design.fileId, prod.image), label), h('span', { class: 'ps-prod-names' }, text)].concat(extra || []));
  }
  // One key per opening of the order form: the server returns the first order for the same key and refuses changed quantities under it.
  function newRequestKey() {
    var a = new Uint8Array(16);
    if (global.crypto && global.crypto.getRandomValues) global.crypto.getRandomValues(a);
    else for (var i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function newOrderDrawer(p, data, opener) {
    var products = data.ordering.products || [], qty = {}, notes = {};
    var showPrice = can('price.view');
    var requestKey = newRequestKey(), sending = false;
    openDrawer('New order', opener, function (body, ctl) {
      var totals = h('div', { class: 'ps-drawer-totals', role: 'status', 'aria-live': 'polite' });
      var reviewList = h('ul', { class: 'ps-review-list' });
      var err = h('div', { class: 'tb-msg tb-msg-err hidden', role: 'alert' });
      var okBtn = h('button', { type: 'button', class: 'btn small', text: 'Place order' });
      var cancelBtn = h('button', { type: 'button', class: 'btn gray small', text: 'Cancel', onclick: function () { ctl.close(); } });
      var perProduct = {};
      var cellsOf = {};
      products.forEach(function (prod) { cellsOf[prod.productId] = orderCells(prod); });
      function piecesOf(prod) { return cellsOf[prod.productId].reduce(function (n, c) { return n + (qty[c.key] || 0); }, 0); }
      function picked() {
        var out = [];
        products.forEach(function (prod) { cellsOf[prod.productId].forEach(function (c) { if (qty[c.key] > 0) out.push({ prod: prod, cell: c }); }); });
        return out;
      }
      function sync() {
        var sel = picked(), pieces = 0, est = 0, priced = showPrice;
        products.forEach(function (prod) {
          var n = piecesOf(prod), info = perProduct[prod.productId];
          pieces += n;
          var unit = showPrice ? tierFor(prod.tiers, n) : null;
          if (showPrice && n > 0) { if (unit === null) priced = false; else est += unit * n; }
          if (!info) return;
          var bits = [plural(n, 'piece', 'pieces')];
          if (showPrice && unit !== null && n > 0) bits.push(usd(unit) + ' / pc', 'est. ' + usd(unit * n));
          info.sum.textContent = bits.join(' \u00b7 ');
          if (info.moq) info.moq.textContent = showPrice && prod.moq && n > 0 && n < prod.moq ? 'Below the minimum order of ' + prod.moq + ' pcs; Cyndi will confirm the price.' : '';
        });
        totals.textContent = 'This order: ' + plural(pieces, 'piece', 'pieces') + (showPrice && pieces > 0 && priced ? ' \u00b7 Estimated total ' + usd(est) : '');
        while (reviewList.firstChild) reviewList.removeChild(reviewList.firstChild);
        if (!sel.length) reviewList.appendChild(h('li', { class: 'hint', text: 'Nothing entered yet.' }));
        sel.forEach(function (x) {
          reviewList.appendChild(h('li', { text: [x.prod.name, x.cell.color, sizeLabel(x.cell.size)].filter(Boolean).join(' \u00b7 ') + ' \u00d7 ' + qty[x.cell.key] + (notes[x.cell.key] ? ' \u2014 ' + notes[x.cell.key] : '') }));
        });
        okBtn.disabled = sending || pieces < 1;
      }
      // While the request runs, nothing of the form can change and the button cannot be pressed again.
      function lockForm(on) {
        sending = on;
        var fields = body.querySelectorAll('input,textarea');
        for (var i = 0; i < fields.length; i++) fields[i].disabled = on;
      }
      function qtyInput(c, label) {
        var inp = h('input', { type: 'number', min: '0', max: String(MAX_QTY), step: '1', value: '', placeholder: '0', class: 'ps-qty', 'aria-label': label });
        function clamp() { var v = Math.floor(Number(inp.value)); qty[c.key] = isFinite(v) && v > 0 ? Math.min(v, MAX_QTY) : 0; }
        inp.addEventListener('input', function () { clamp(); sync(); });
        inp.addEventListener('change', function () { clamp(); inp.value = qty[c.key] ? String(qty[c.key]) : ''; sync(); });
        return inp;
      }
      function noteInput(c, label) {
        var n = h('input', { type: 'text', class: 'tb-note ps-line-note', maxlength: String(MAX_LINE_NOTE), placeholder: 'Note (optional)', 'aria-label': label });
        n.addEventListener('input', function () { notes[c.key] = n.value.trim().slice(0, MAX_LINE_NOTE); sync(); });
        return n;
      }
      var blocks = products.map(function (prod) {
        var cells = cellsOf[prod.productId], hasC = (prod.colors || []).length > 0, hasS = (prod.sizes || []).length > 0;
        var sum = h('span', { class: 'ps-prod-sum' }), moq = h('p', { class: 'hint ps-moq' });
        perProduct[prod.productId] = { sum: sum, moq: moq };
        var grid;
        if (!hasC && !hasS) {
          var only = cells[0];
          grid = h('div', { class: 'ps-grid-one' }, [h('label', null, ['Quantity ', qtyInput(only, 'Quantity of ' + prod.name)]), noteInput(only, 'Note for ' + prod.name)]);
        } else {
          var sizes = hasS ? prod.sizes : [''];
          var colours = hasC ? prod.colors : [{ id: '', name: '' }];
          var headRow = h('tr', null, [h('th', { scope: 'col', text: hasC ? 'Colour' : '' })].concat(sizes.map(function (sz) { return h('th', { scope: 'col', text: sz ? sizeLabel(sz) : 'Qty' }); })));
          var bodyRows = colours.map(function (c) {
            return h('tr', null, [h('th', { scope: 'row' }, c.name ? colourLabel(c.name, c) : 'Quantity')].concat(sizes.map(function (sz) {
              var cell = cells.filter(function (x) { return x.colorId === c.id && x.size === sz; })[0];
              return h('td', { 'data-size': sz ? sizeLabel(sz) : 'Qty' }, qtyInput(cell, [prod.name, c.name, sizeLabel(sz)].filter(Boolean).join(' ') + ' quantity'));
            })));
          });
          grid = h('div', { class: 'ps-drawer-tbl ps-grid' }, h('table', null, [h('thead', null, headRow), h('tbody', null, bodyRows)]));
        }
        var tierNote = showPrice && (prod.tiers || []).length
          ? h('p', { class: 'hint ps-tiers', text: 'Quantity prices: ' + prod.tiers.map(function (t) { return t.quantity + '+ pcs ' + usd(t.price); }).join(' \u00b7 ') + (prod.moq ? ' \u00b7 MOQ ' + prod.moq + ' pcs' : '') })
          : null;
        var lineNote = (hasC || hasS) ? h('details', { class: 'ps-line-notes' }, [h('summary', { text: 'Notes per line (optional)' }), h('div', null, cells.map(function (c) {
          return h('label', { class: 'ps-line-note-row' }, [h('span', { text: [c.color, sizeLabel(c.size)].filter(Boolean).join(' \u00b7 ') }), noteInput(c, 'Note for ' + [prod.name, c.color, sizeLabel(c.size)].filter(Boolean).join(' '))]);
        }))]) : null;
        return h('details', { class: 'ps-prod-block', open: true }, [
          h('summary', null, [productHead(prod, [sum])]),
          prod.note ? h('p', { class: 'hint', text: 'Shortlist note: ' + prod.note }) : null, tierNote, grid, lineNote, moq]);
      });
      okBtn.addEventListener('click', function () {
        var items = picked().map(function (x) {
          var it = { productId: x.cell.productId, colorId: x.cell.colorId, size: x.cell.size, qty: qty[x.cell.key] };
          if (notes[x.cell.key]) it.note = notes[x.cell.key];
          return it;
        });
        if (!items.length || sending) return;
        err.textContent = ''; err.classList.add('hidden');
        lockForm(true); ctl.busy(true); okBtn.disabled = true; cancelBtn.disabled = true; okBtn.textContent = 'Working\u2026';
        T.request('POST', '/api/portal/dashboard/', { action: 'confirmOrder', projectNo: p.projectNo, items: items, requestKey: requestKey }).then(function (r) {
          lockForm(false); ctl.busy(false); cancelBtn.disabled = false; okBtn.textContent = 'Place order';
          if (r.kind === 'ok') { ctl.close(); afterOrderChange(p.projectNo); return; }
          if (r.kind === 'auth') { T.goLogin(); return; }
          if (r.kind === 'conflict') afterOrderChange(p.projectNo); // the data on screen is old: refresh it behind the drawer
          err.textContent = T.actionMessage(r, 'place this order') + (r.kind === 'conflict' ? ' Close this panel and open New order again.' : '');
          err.classList.remove('hidden'); sync();
        }, function () { lockForm(false); ctl.busy(false); cancelBtn.disabled = false; okBtn.textContent = 'Place order'; err.textContent = 'Could not place this order.'; err.classList.remove('hidden'); sync(); });
      });
      body.appendChild(h('p', { class: 'hint', text: 'Enter the quantities per colour and size for the products you want in this order. Products without a quantity are not part of it. You can place more orders later.' }));
      blocks.forEach(function (b) { body.appendChild(b); });
      if (!products.length) body.appendChild(h('p', { class: 'hint', text: 'No approved products to order.' }));
      body.appendChild(totals);
      body.appendChild(h('div', { class: 'ps-review' }, [h('h3', { text: 'Review' }), reviewList,
        showPrice ? h('p', { class: 'hint ps-estimate-note' }, [h('span', { class: 'pill ' + SC().toneClass('cyndi'), text: 'Estimate' }), ' ' + ESTIMATE_NOTE]) : null]));
      body.appendChild(err);
      body.appendChild(h('div', { class: 'ps-drawer-actions' }, [cancelBtn, okBtn]));
      sync();
    });
  }
  function completeDialog(p) {
    var kids = [h('p', { text: 'Mark this project as completed? You can still view everything, but no new orders can be placed.' })];
    T.openModal({
      title: 'Mark project as completed', confirmLabel: 'Mark as completed', body: h('div', null, kids),
      onConfirm: function () {
        return T.request('POST', '/api/portal/dashboard/', { action: 'completeProject', projectNo: p.projectNo }).then(function (r) {
          if (r.kind === 'ok') { afterOrderChange(p.projectNo); return { ok: true }; }
          if (r.kind === 'auth') { T.goLogin(); return { ok: true }; }
          return { ok: false, message: T.actionMessage(r, 'complete this project') };
        });
      }
    });
  }
  // Accept or question the final price Cyndi sent (client admin, order.confirm). Every server string goes in as text.
  function acceptDialog(p, o) {
    var q = quoteOf(o), f = q.offer || {};
    var rows = [['Final price', usd(f.total)]];
    T.openModal({
      title: 'Accept final price', confirmLabel: 'Accept final price',
      body: h('div', null, [h('p', { text: 'Accept the final price of ' + o.orderNo + '?' }), h('div', { class: 'ps-order-summary' }, rows.map(function (r) { return h('div', { class: 'ps-sum-row' }, [h('span', { text: r[0] }), h('span', { text: r[1] })]); }))]),
      onConfirm: function () {
        return T.request('POST', '/api/portal/dashboard/', { action: 'acceptPrice', projectNo: p.projectNo, orderNo: o.orderNo, offerId: q.offerId }).then(function (r) {
          if (r.kind === 'ok') { afterOrderChange(p.projectNo); return { ok: true }; }
          if (r.kind === 'auth') { T.goLogin(); return { ok: true }; }
          if (r.kind === 'conflict') afterOrderChange(p.projectNo);
          return { ok: false, message: T.actionMessage(r, 'accept this price') };
        });
      }
    });
  }
  function questionDialog(p, o) {
    var q = quoteOf(o);
    var area = h('textarea', { rows: '4', maxlength: '600', class: 'tb-note', 'aria-label': 'What does not look right?' });
    T.openModal({
      title: 'Question the price', confirmLabel: 'Send to Cyndi',
      body: h('div', null, [h('p', { text: 'Tell Cyndi what does not look right. Cyndi will check it and send the price again.' }), h('label', { class: 'field' }, [h('span', { text: 'Reason (required)' }), area])]),
      onConfirm: function () {
        var reason = String(area.value || '').trim();
        if (!reason) return Promise.resolve({ ok: false, message: 'Enter a reason.' });
        if (reason.length > 600) return Promise.resolve({ ok: false, message: 'The reason can have at most 600 characters.' });
        return T.request('POST', '/api/portal/dashboard/', { action: 'questionPrice', projectNo: p.projectNo, orderNo: o.orderNo, offerId: q.offerId, reason: reason }).then(function (r) {
          if (r.kind === 'ok') { afterOrderChange(p.projectNo); return { ok: true }; }
          if (r.kind === 'auth') { T.goLogin(); return { ok: true }; }
          if (r.kind === 'conflict') afterOrderChange(p.projectNo);
          return { ok: false, message: T.actionMessage(r, 'send this') };
        });
      }
    });
  }
  // Shipments of an order (factory to warehouse): status, carrier, tracking number / link, status timeline (newest first), photos. Text only goes in as text; URLs go through h() / safeUrl.
  var SHIP_TONE = { delivered: 'done', exception: 'error' };
  function dayOf(v) { return String(v || '').slice(0, 10); }
  function shipmentCard(sh) {
    var kv = function (k, v) { return h('div', { class: 'ps-kv' }, [h('span', { class: 'ps-k', text: k }), (v && typeof v === 'object') ? v : h('b', { text: v })]); };
    var info = [kv('Carrier', sh.carrier || '\u2014')];
    if (sh.trackingNo) info.push(kv('Tracking number', sh.trackingUrl ? h('a', { href: sh.trackingUrl, target: '_blank', rel: 'noopener noreferrer', text: sh.trackingNo }) : sh.trackingNo));
    if (sh.shippedAt) info.push(kv('Shipped', dayOf(sh.shippedAt)));
    if (sh.deliveredAt) info.push(kv('Delivered', dayOf(sh.deliveredAt)));
    else if (sh.eta) info.push(kv('Expected', dayOf(sh.eta)));
    if (sh.origin || sh.destination) info.push(kv('Route', [sh.origin, sh.destination].filter(Boolean).join(' \u2192 ')));
    var kids = [h('div', { class: 'ps-ship-head' }, [h('b', { text: 'Shipment ' + sh.index }), h('span', { class: 'ps-st ' + 'pill ' + SC().toneClass(SHIP_TONE[sh.status] || 'cyndi'), text: sh.statusLabel || sh.status })]),
      h('div', { class: 'ps-kvs' }, info)];
    if (sh.note) kids.push(h('p', { class: 'hint', text: sh.note }));
    if (sh.events && sh.events.length) {
      kids.push(h('ol', { class: 'ps-ship-tl' }, sh.events.map(function (e) {
        return h('li', null, [h('b', { text: e.title }), h('span', { class: 'ps-row-sub', text: [dayOf(e.time), e.location, e.statusLabel].filter(Boolean).join(' \u00b7 ') }),
          e.description ? h('span', { class: 'hint', text: e.description }) : null]);
      })));
    }
    if (sh.photos && sh.photos.length) {
      kids.push(h('div', { class: 'ps-ship-photos' }, sh.photos.map(function (ph) {
        var img = h('img', { src: ph.url, alt: ph.caption || 'Shipment photo', loading: 'lazy' });
        return h('a', { href: ph.url, target: '_blank', rel: 'noopener noreferrer', title: ph.caption || 'Shipment photo' }, img);
      })));
    }
    return h('div', { class: 'ps-ship' }, kids);
  }
  function shipmentsBlock(o) {
    var list = o.shipments || [];
    return h('div', { class: 'ps-ship-block' }, [h('h3', { class: 'ps-sub', text: 'Shipments' })].concat(list.length ? list.map(shipmentCard) : [h('p', { class: 'hint', text: 'No shipment has been recorded for this order yet.' })]));
  }
  function orderDetailBody(p, o, money) {
    var q = quoteOf(o);
    var cols = ['Product', 'Colour', 'Size', 'Pcs'].concat(money ? ['Unit price', 'Setup fee', 'Print fee / pc', 'Additional fee', 'Line total'] : []);
    var withProofs = (o.lines || []).some(function (line) { return line.previewUrl || line.proofs; });
    var tableWrap = h('div', { class: 'ps-drawer-tbl' + (withProofs ? ' co-record' : '') });
    var rows = (o.lines || []).map(function (l) {
      var sub = [l.sku, l.decoration, l.note].filter(Boolean).join(' \u00b7 ');
      var images = null;
      if ((l.previewUrl || l.proofs) && global.CyndiOffline && typeof global.CyndiOffline.pictures === 'function') {
        images = global.CyndiOffline.pictures(Object.assign({}, l, { variant: l.color }), { designUrl: l.designUrl }, tableWrap);
      }
      return h('tr', null, [h('td', null, h('span', { class: 'ps-prod-head' }, [images || productThumb(thumbCandidates(l.design && l.design.fileId, l.image), l.name + (l.sku ? ' (' + l.sku + ')' : '')),
        h('span', { class: 'ps-prod-names' }, [h('b', { text: l.name }), h('span', { class: 'ps-row-sub', text: sub })])])),
        h('td', null, l.color ? colourLabel(l.color, l.swatch) : '\u2014'), h('td', { text: l.size ? sizeLabel(l.size) : '\u2014' }), h('td', { text: String(l.qty) })]
        .concat(money ? [h('td', { text: usd(l.unitPrice) }), h('td', { text: usd(l.setupFee) }), h('td', { text: usd(l.printFee) }), h('td', { text: usd(l.additionalFee) }), h('td', { text: usd(l.lineTotal) })] : []));
    });
    var kv = function (k, v) { return h('div', { class: 'ps-kv' }, [h('span', { class: 'ps-k', text: k }), h('b', { text: v })]); };
    var sh = o.shipTo, info = [];
    if (sh) info.push(kv('Deliver to', [sh.name, sh.address1, sh.address2, sh.city, sh.state, sh.postalCode, sh.countryCode].filter(Boolean).join(', ')));
    var body = [];
    if (info.length) body.push(h('div', { class: 'ps-kvs' }, info));
    tableWrap.appendChild(h('table', null, [h('thead', null, h('tr', null, cols.map(function (t) { return h('th', { text: t }); }))), h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: String(cols.length), class: 'hint', text: 'No lines.' })))]));
    body.push(tableWrap);
    var sumRow = function (k, v, cls) { return h('div', { class: 'ps-sum-row' + (cls ? ' ' + cls : '') }, [h('span', null, k), h('span', { text: v })]); };
    if (money && o.totals) {
      var t = o.totals, sum = [];
      if (q.estimate) {
        sum.push(sumRow('Products', usd(t.goods)), sumRow('Shipping', 'To be confirmed'));
        sum.push(sumRow('Estimated total', usd(t.total), 'ps-sum-total'));
        body.push(h('div', { class: 'ps-order-summary' }, sum));
        body.push(h('p', { class: 'hint ps-estimate-note', text: ESTIMATE_NOTE }));
      } else {
        [['Products', t.goods], ['Setup fees', t.setupFees], ['Print fees', t.printFees], ['Additional fees', t.additionalFees]].forEach(function (r, i) { if (i === 0 || Number(r[1]) > 0) sum.push(sumRow(r[0], usd(r[1]))); });
        if (t.shipping != null) sum.push(sumRow('Shipping', usd(t.shipping)));
        sum.push(sumRow('Order total', usd(t.total), 'ps-sum-total'));
        body.push(h('div', { class: 'ps-order-summary' }, sum));
      }
    }
    body.push(priceBlock(p, o, money));
    body.push(shipmentsBlock(o));
    return body;
  }
  // The price state under the totals: what is offered and the client admin's two actions, or the state text for the other roles.
  function priceBlock(p, o, money) {
    var q = quoteOf(o);
    if (q.state === 'fixed') return null;
    if (o.status === 'cancelled') return null; // a cancelled order has no price to accept or question
    var kids = [];
    if (q.state === 'estimate') kids.push(h('p', { class: 'ps-next-title', text: 'Pricing pending' }), h('p', { class: 'hint', text: 'Pending Cyndi: Cyndi confirms the fees and the shipping charge, then sends you the final price.' }));
    if (q.state === 'questioned') {
      kids.push(h('p', { class: 'ps-next-title', text: 'Pending Cyndi' }), h('p', { class: 'hint', text: 'You questioned the final price. Cyndi will check it and send it again.' }));
      if (q.question && q.question.reason) kids.push(h('p', { class: 'hint', text: 'Your reason: ' + q.question.reason }));
    }
    if (q.state === 'offered') {
      kids.push(h('p', { class: 'ps-next-title', text: 'Final price ready' }));
      if (q.offer && money) {
        var f = q.offer;
        var sumRow = function (k, v, cls) { return h('div', { class: 'ps-sum-row' + (cls ? ' ' + cls : '') }, [h('span', { text: k }), h('span', { text: v })]); };
        kids.push(h('div', { class: 'ps-order-summary' }, [sumRow('Products', usd(f.goods)), sumRow('Fees', usd(f.fees)), sumRow('Shipping', usd(f.shipping)),
          sumRow('Final price', usd(f.total), 'ps-sum-total')]));
      }
      if (can('order.confirm') && q.offer) {
        kids.push(h('div', { class: 'ps-price-actions' }, [
          h('button', { type: 'button', class: 'btn small', text: 'Accept final price', onclick: function () { acceptDialog(p, o); } }),
          h('button', { type: 'button', class: 'btn gray small', text: 'Question the price', onclick: function () { questionDialog(p, o); } })]));
      } else kids.push(h('p', { class: 'hint', text: 'Final price ready, waiting for your company admin.' }));
    }
    if (q.state === 'accepted') kids.push(h('p', { class: 'hint ps-accepted', text: 'Price accepted' + (q.acceptedAt ? ' on ' + dateOf(q.acceptedAt) : '') + (q.acceptedBy ? ' by ' + q.acceptedBy : '') + '.' }));
    return h('div', { class: 'ps-price-block' }, kids);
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
  function isRecorded(d) { return !!(d && (d.offlineRecord || d.project.offline)); }
  function listedProject(no) { return ((S.list && S.list.projects) || []).filter(function (x) { return x.projectNo === no; })[0]; }

  // The Showcase step is the full-page Showcase app in project mode (/showcase/?project=..&return=<this project>): the top window goes there.
  // A waiting or locked Showcase keeps its greyed panel; a role without shortlist.view has no project Showcase.
  function showcaseOpen(no) {
    if (!can('shortlist.view')) return false;
    var d = S.detail[no];
    var listed = listedProject(no);
    var p = d ? d.project : listed;
    if (isRecorded(d) || (listed && listed.offline)) return false;
    var s = p ? stepOf(p, 'showcase') : null;
    return !s || s.state === 'done' || s.state === 'current';
  }
  function showcaseHref(no) { return T.showcaseUrl(no, stepUrl(no, 'overview')); }
  function go(no, step) {
    if (mockupsOnly()) { setView('mockups'); return; }
    if (step === 'showcase' && PROJECT_NO.test(String(no || '')) && showcaseOpen(no)) { T.navigate(showcaseHref(no)); return; }
    try { if (global.history && global.history.pushState) global.history.pushState(null, '', stepUrl(no, step)); } catch { /* the page still opens */ }
    openProject(no, step);
  }
  function leaveToProjects() {
    try { if (global.history && global.history.pushState) global.history.pushState(null, '', (loc.pathname || '/portal/dashboard/')); } catch { /* ignore */ }
    setView('projects');
  }
  function leaveProject() { S.cur = null; S.mounted = ''; T.show(nodeOf('projectHeader'), false); showNote(''); showDetails(null); }

  function fetchDetail(no) {
    return T.request('GET', '/api/client/projects/' + enc(no)).then(function (r) {
      if (r.kind === 'auth') { T.goLogin(); return r; }
      if (r.kind === 'ok' && r.data && r.data.project) {
        if (isRecorded(r.data)) delete S.orders[no];
        S.detail[no] = r.data;
      }
      return r;
    });
  }
  // The project request starts at once on load, in parallel with the "who am I" answer, and is used by the first openProject of that
  // project (once, and only within 10 s). Every later open or refresh asks again, so nothing stale is shown after a write.
  // Only for a browser that already knew it has project access (a hint saved by an earlier visit): the design team and a first visit
  // make no project request before the capabilities are known.
  var ACCESS_HINT = 'cyndi.portal.projectAccess';
  function accessHint() { try { return !!global.localStorage && global.localStorage.getItem(ACCESS_HINT) === '1'; } catch { return false; } }
  function saveAccessHint(on) { try { if (global.localStorage) global.localStorage.setItem(ACCESS_HINT, on ? '1' : '0'); } catch { /* storage may be off */ } }
  function prefetchDetail() {
    if (!accessHint()) return;
    var no = new URLSearchParams(loc.search || '').get('project');
    if (no && PROJECT_NO.test(no)) S.pre = { no: no, at: Date.now(), p: fetchDetail(no) };
  }
  function takeDetail(no) {
    var pre = S.pre;
    S.pre = null;
    return pre && pre.no === no && Date.now() - pre.at < 10000 ? pre.p : fetchDetail(no);
  }
  function openProject(no, step) {
    if (mockupsOnly()) { setView('mockups'); return; }
    // Brief is no longer a client step: an old ?step=brief address opens the project at the step it is at (and the address is rewritten).
    if (step === 'brief') {
      step = 'overview';
      try { if (global.history && global.history.replaceState) global.history.replaceState(null, '', stepUrl(no)); } catch { /* the page still opens */ }
    }
    if (STEP_KEYS.indexOf(step) < 0) step = 'overview';
    if (!PROJECT_NO.test(String(no || ''))) { S.cur = null; setView('project', { project: String(no || 'none').slice(0, 40) }); notFoundPanel(); return; }
    if (!S.cur || S.cur.no !== no || S.cur.step !== step) S.mounted = '';
    S.cur = { no: no, step: step };
    remember(no);
    setView('project', { project: no, step: step });
    var cached = S.detail[no];
    var listed = listedProject(no);
    // On direct links let project detail determine which renderer owns this step.
    if (listed && listed.offline && !isRecorded(cached)) cached = null;
    if (step === 'order' && (cached || (listed && !listed.offline))) loadOrders(no);
    if (cached) draw(cached);
    else { fillProjectView([T.skeleton(3)]); T.show(nodeOf('projectHeader'), false); }
    var my = ++S.seq;
    return takeDetail(no).then(function (r) {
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
    var p = d.project, asked = S.cur.step;
    // Historical records have their own read-only workflow. Never open the live
    // catalog, approval, or ordering controls, even if the attachment load fails.
    if (isRecorded(d)) {
      if (!p.offline) p = Object.assign({}, p, { offline: true });
      var selected = asked === 'overview' ? currentStepKey(p) : asked;
      var target = nodeOf('view-project');
      var signature = JSON.stringify([p.projectNo, selected, d.offlineRecord, p.updatedAt]);
      if (S.mounted === signature && target && target.querySelector('.co-record')) return;
      renderHeader(p, asked, selected);
      showNote('');
      if (!global.CyndiOffline || !d.offlineRecord) {
        S.mounted = '';
        showDetails(null);
        fillProjectView([T.emptyBox('Order details unavailable', 'Refresh the page to try again.')]);
        return;
      }
      var summary = Object.assign({}, d.summary);
      if (d.offlineRecord.pieces != null) summary.units = d.offlineRecord.pieces;
      if (!summary.products) summary.products = new Set((d.offlineRecord.lines || []).map(function (line) { return line.name; })).size;
      showDetails(asked === 'overview' && summary.units && summary.products ? Object.assign({}, d, { summary: summary }) : null);
      S.mounted = signature;
      global.CyndiOffline.render(target, d.offlineRecord, selected);
      return;
    }
    if (asked !== 'order' && !S.orders[p.projectNo] && can('order.confirm') && p.orderProgress && p.orderProgress.active > 0) loadOrders(p.projectNo); // the header button needs to know if the project can be completed
    var step = asked === 'overview' ? currentStepKey(p) : asked; // no step in the address: show the step the project is at, right under the stepper
    renderHeader(p, asked, step);
    if (d.reviewPreviews?.length && (step === 'shortlist' || step === 'mockups') && global.CyndiPreviews && nodeOf('projectHeader')) {
      var art = h('div', { class: 'ps-review' });
      nodeOf('projectHeader').appendChild(art);
      global.CyndiPreviews.render(art, d.reviewPreviews, false);
    }
    var s = stepOf(p, step);
    var live = s && (s.state === 'done' || s.state === 'current');
    var key = p.projectNo + '|' + step;
    var mount = null;
    if (step === 'shortlist' && live && can('shortlist.view')) mount = 'shortlist';
    else if (step === 'mockups' && (live || (s && s.state === 'waiting')) && can('mockup.view')) mount = 'mockups';
    var ord = null; // the Purchase order step: the orders of the project, or the confirm screen while there is none
    if (step === 'order' && live) {
      var os = S.orders[p.projectNo];
      if (!os) { loadOrders(p.projectNo); ord = [T.skeleton(3)]; }
      else if (os.data) ord = orderListPanel(p, os.data);
      else ord = [T.stateBox(os.failed, { onRetry: function () { delete S.orders[p.projectNo]; draw(S.detail[p.projectNo]); } })];
    }
    // the grey "Waiting for Cyndi: ..." line (project-level text) above content that is read-only because Cyndi has the turn
    showNote(asked === 'overview' && p.waitingOn === 'cyndi' && p.waitingText ? p.waitingText : '');
    showDetails(asked === 'overview' ? d : null);
    if (mount) {
      if (S.mounted !== key) { S.mounted = key; mountLegacy(mount, p.projectNo, asked); }
      return;
    }
    S.mounted = '';
    if (activeSection() !== 'view-project') setView('project', { project: p.projectNo, step: asked }); // no scroll jump on a refresh; no step in the address stays none
    var nodes;
    if (ord) nodes = ord;
    else if (step === 'showcase') nodes = showcasePanel(d);
    else if (step === 'mockups' && live) nodes = mockupsStatusPanel(p, s);
    else if (s) nodes = waitingPanel(s);
    else nodes = [T.emptyBox('Nothing to show yet', 'This step has no content yet.')];
    fillProjectView(nodes);
  }
  function mountLegacy(which, no, urlStep) {
    if (which === 'order') { if (typeof global.openOrderForm === 'function') global.openOrderForm(no); return; }
    var mod = T.modules[which];
    if (mod && mod.select) mod.select(no);
    setView(which === 'shortlist' ? 'tab-shortlist' : 'tab-mockups', { project: no, step: urlStep || which });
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

  // ---------- Projects page: status board above the project list ----------
  function matchesTab(p, tab) { return tab === 'all' || (tab === 'done' ? p.waitingOn === 'completed' || p.waitingOn === 'closed' : p.waitingOn === tab); }
  var VIEW_KEY = function () { return 'cyndi.projectsView.' + S.userKey; };
  function viewMode() {
    if (S.view) return S.view;
    var v = '';
    try { v = global.localStorage && S.userKey ? global.localStorage.getItem(VIEW_KEY()) : ''; } catch { /* storage may be off */ }
    S.view = v === 'board' ? 'board' : 'list';
    return S.view;
  }
  function setViewMode(v) {
    S.view = v === 'board' ? 'board' : 'list';
    try { if (global.localStorage && S.userKey) global.localStorage.setItem(VIEW_KEY(), S.view); } catch { /* storage may be off */ }
    renderProjects();
  }
  var COLUMNS = [['you', 'Action needed'], ['cyndi', 'Pending Cyndi'], ['done', 'Completed']];
  function columnOf(p) { return p.waitingOn === 'you' ? 'you' : p.waitingOn === 'cyndi' ? 'cyndi' : 'done'; }
  function boardCard(p) {
    var open = function () { go(p.projectNo, 'overview'); };
    var card = h('div', { class: 'ps-card', tabindex: '0', role: 'link', 'aria-label': 'Open ' + p.title }, [
      h('div', { class: 'ps-card-title', text: p.title }), h('div', { class: 'ps-row-sub', text: p.projectNo }),
      miniProgress(p),
      h('div', { class: 'ps-card-foot' }, [p.waitingOn === 'closed' ? statusPill(p) : null, h('span', { class: 'ps-card-date', text: 'Updated ' + dateOf(p.updatedAt) })])]);
    card.classList.add('b-' + columnOf(p));
    card.style.setProperty('--completion', ((reachedIndex(p.steps || []) + 1) * 100 / Math.max(1, (p.steps || []).length)) + '%');
    card.addEventListener('click', open);
    card.addEventListener('keydown', function (e) { if (e.key === 'Enter') open(); });
    return card;
  }
  function renderBoard(body, list) {
    var cols = h('div', { class: 'ps-board', role: 'group', 'aria-label': 'Projects by status' });
    COLUMNS.forEach(function (c) {
      var items = list.filter(function (p) { return columnOf(p) === c[0]; });
      var kids = items.length ? items.map(boardCard) : [h('p', { class: 'hint ps-empty', text: 'Nothing here' })];
      cols.appendChild(h('section', { class: 'ps-col ps-col-' + c[0], 'aria-label': c[1] }, [
        h('header', { class: 'ps-col-head' }, [h('i', { class: 'ps-col-dot', 'aria-hidden': 'true' }), h('b', { text: c[1] }), h('span', { class: 'ps-count', text: String(items.length) })]),
        h('div', { class: 'ps-col-body', tabindex: '0', role: 'region', 'aria-label': c[1] + ' projects; scroll for more' }, kids)]));
    });
    body.appendChild(cols);
  }
  var ORDER = { you: 0, cyndi: 1, completed: 2, closed: 3 };
  function renderProjects() {
    var sec = nodeOf('view-projects');
    if (!sec) return;
    T.clear(sec);
    sec.appendChild(h('div', { class: 'band' }, [h('h1', { text: 'Projects' }), h('div', { class: 'meta', text: 'Projects are set up by Cyndi Global. Each one moves through Showcase, Shortlist, Mockups, Purchase order and Invoice.' })]));
    if (S.list && S.list.noAccess) { sec.appendChild(T.emptyBox('No projects for your role', 'Use the menu above for the parts of the Portal you can open.')); return; }
    if (!S.list) { sec.appendChild(S.listFailed ? listProblem(refreshList) : T.skeleton(4)); return; }
    if (S.listFailed) sec.appendChild(h('div', { class: 'tb-msg tb-msg-warn', role: 'status', text: 'Could not refresh. Showing the last data.' }));
    var all = S.list.projects || [];
    sec.appendChild(h('div', { class: 'ps-board-heading' }, [h('h2', { class: 'section-title', text: 'Project overview' }), h('span', { class: 'hint', text: 'Scroll within a column to see more' })]));
    var overview = all.slice().sort(function (a, b) { return String(b.updatedAt).localeCompare(String(a.updatedAt)); });
    renderBoard(sec, overview);
    sec.appendChild(h('h2', { class: 'section-title ps-list-heading', text: 'All projects' }));
    var tabs = h('div', { class: 'ps-tabs', role: 'tablist' }, TABS.map(function (t) {
      var n = all.filter(function (p) { return matchesTab(p, t[0]); }).length;
      return h('button', { type: 'button', role: 'tab', class: 'ps-tab' + (S.tab === t[0] ? ' on' : ''), 'aria-selected': S.tab === t[0] ? 'true' : 'false', onclick: function () { S.tab = t[0]; renderProjects(); } }, [t[1] + ' ', h('span', { class: 'ps-count', text: String(n) })]);
    }));
    var search = h('input', { type: 'search', id: 'psSearch', class: 'ps-search', placeholder: 'Search by name or number', 'aria-label': 'Search projects', value: S.q });
    search.addEventListener('input', function () { S.q = search.value; renderProjectRows(); });
    sec.appendChild(h('div', { class: 'ps-toolbar' }, [tabs, h('div', { class: 'ps-toolbar-right' }, [search])]));
    S.ui.rows = h('div', { class: 'section' }, h('div', { class: 'body tight' }));
    sec.appendChild(S.ui.rows);
    if (S.list.truncated) sec.appendChild(h('p', { class: 'hint', text: 'Showing your 200 newest projects.' }));
    renderProjectRows();
  }
  function renderProjectRows() {
    if (!S.ui.rows) return;
    var q = S.q.trim().toLowerCase();
    var list = (S.list.projects || []).filter(function (p) { return matchesTab(p, S.tab) && (!q || (p.title + ' ' + p.projectNo).toLowerCase().indexOf(q) >= 0); });
    // Active projects first (Action needed, then Pending Cyndi), then Completed and Closed; newest first inside each group.
    list.sort(function (a, b) { return (ORDER[a.waitingOn] === undefined ? 9 : ORDER[a.waitingOn]) - (ORDER[b.waitingOn] === undefined ? 9 : ORDER[b.waitingOn]) || String(b.updatedAt).localeCompare(String(a.updatedAt)); });
    var body = S.ui.rows.querySelector('.body');
    T.clear(body);
    if (!list.length) {
      if (q) {
        var term = S.q.trim().slice(0, 60);
        body.appendChild(h('p', { class: 'hint ps-empty ps-nomatch' }, ['No projects match \u201c' + term + '\u201d. ', h('a', { href: '#', class: 'ps-clear', text: 'Clear search', onclick: function (e) { e.preventDefault(); S.q = ''; renderProjects(); } })]));
      } else body.appendChild(h('p', { class: 'hint ps-empty', text: (S.list.projects || []).length ? 'No project matches.' : 'No projects yet. Cyndi Global sets up your projects.' }));
      return;
    }
    var head = h('tr', null, ['Project', 'Progress', 'Status', 'Updated'].map(function (t) { return h('th', { text: t }); }));
    var trs = list.map(function (p) {
      var open = function () { go(p.projectNo, 'overview'); };
      var tr = h('tr', { class: 'ps-tr' + (p.waitingOn === 'you' ? '' : ' ps-tr-wait'), tabindex: '0', role: 'link', 'aria-label': 'Open ' + p.title }, [
        h('td', null, [h('b', { text: p.title }), h('div', { class: 'ps-row-sub', text: p.projectNo })]), h('td', null, miniProgress(p)),
        h('td', null, statusPill(p)), h('td', { text: dateOf(p.updatedAt) })]);
      tr.classList.add('b-' + columnOf(p));
      tr.style.setProperty('--completion', ((reachedIndex(p.steps || []) + 1) * 100 / Math.max(1, (p.steps || []).length)) + '%');
      tr.addEventListener('click', open);
      tr.addEventListener('keydown', function (e) { if (e.key === 'Enter') open(); });
      return tr;
    });
    body.appendChild(h('table', null, [h('thead', null, head), h('tbody', null, trs)]));
  }
  // ---------- refresh, routing, start ----------
  function activeSection() { var a = doc.querySelector('.view.active'); return a ? a.id : ''; }
  function refreshList() {
    return loadList().then(function () { if (activeSection() === 'view-projects') renderProjects(); });
  }
  function refreshOpen() {
    var a = activeSection();
    if (S.cur) {
      var no = S.cur.no, my = ++S.seq;
      if (S.cur.step === 'order' && S.detail[no]) loadOrders(no);
      return fetchDetail(no).then(function (r) { if (my === S.seq && r.kind === 'ok' && S.cur && S.cur.no === no) draw(S.detail[no]); });
    }
    if (a === 'view-projects') return refreshList();
    return Promise.resolve();
  }
  function route() {
    var q = new URLSearchParams(loc.search || '');
    if (global.CyndiHrtInsights && q.get('view') === 'insights' && !q.has('project')) {
      setView('insights'); return;
    }
    if (mockupsOnly()) { setView('mockups'); return; }
    if (/^#(shortlist|mockups)\?project=/.test(loc.hash || '')) return; // the hash route of tabs-common opens it
    var no = q.get('project');
    if (no !== null) { openProject(no, q.get('step') || 'overview'); return; }
    var v = q.get('view') || 'projects';
    if (v === 'tab-shortlist' || v === 'tab-mockups' || v === 'showcase') {
      var last = remembered(), step = v === 'tab-shortlist' ? 'shortlist' : v === 'tab-mockups' ? 'mockups' : 'showcase';
      if (last) { openProject(last, step); return; }
      setView('projects');
      return;
    }
    if (v === 'purchase-orders' || v === 'orders') { legacyOrderLink(q.get('order') || q.get('orderNo') || ''); return; } // the Purchase Orders tab is gone
    var target = v === 'requisitions' ? 'portals' : v;
    var screens = { projects: 1, portals: 1, inventory: 1, team: 1 };
    setView(Object.prototype.hasOwnProperty.call(screens, target) ? target : 'projects'); // the old Dashboard address opens Projects
  }
  // Old ?view=purchase-orders / ?view=orders links open Projects. A link to one order (?order=ORD-26-012-01) opens that order's project when the
  // company has it (the order number ends with the project's last digits). A Catalog order (SHOWCASE- / SC-, it has no project), an unknown number or no
  // order number opens Projects.
  function legacyOrderLink(orderNo) {
    if (/^(SHOWCASE|SC)-/i.test(String(orderNo || ''))) { setView('projects'); return; }
    var m = /^ORD-\d{2}-(\d{3,})-\d{2,}$/.exec(String(orderNo || '').toUpperCase());
    if (!m || (S.known && !can('shortlist.view'))) { setView('projects'); return; }
    var find = function () { return ((S.list && S.list.projects) || []).filter(function (p) { return String(p.projectNo).split('-').pop() === m[1]; })[0]; };
    var open = function () {
      var hit = find();
      if (!hit) { setView('projects'); return; }
      S.ui.order = { no: hit.projectNo, orderNo: String(orderNo).toUpperCase() };
      go(hit.projectNo, 'order');
    };
    if (S.list) { open(); return; }
    loadList().then(open);
  }
  var started = false;
  function observe(id, fn) {
    var sec = nodeOf(id);
    if (!sec || typeof global.MutationObserver !== 'function') return;
    new global.MutationObserver(function () { if (sec.classList.contains('active')) fn(); }).observe(sec, { attributes: true, attributeFilter: ['class'] });
  }
  function start() {
    if (started || !nodeOf('view-projects')) return;
    started = true;
    prefetchDetail();
    T.getMe().then(function (me) {
      // getMe has already sent a signed-out visitor to login with the current URL.
      // A fallback to Projects would replace the requested tab before that navigation finishes.
      if (me.status === 'auth') return;
      S.known = me.status === 'ok';
      S.caps = me.caps;
      if (S.known) saveAccessHint(me.caps.has('shortlist.view'));
      S.me = me.me || null;
      global.CyndiHrtInsights = !!(S.known && S.me && S.me.client && String(S.me.client.code).toUpperCase() === 'HRT');
      S.userKey = me.me && me.me.user && me.me.user.email ? String(me.me.user.email).toLowerCase() : '';
      observe('view-projects', function () { renderProjects(); refreshList(); });
      T.onWrite(function () { refreshOpen(); });
      if (global.addEventListener) {
        global.addEventListener('popstate', route);
        global.addEventListener('visibilitychange', function () { if (!doc.hidden) refreshOpen(); });
      }
      global.setInterval(function () { if (!doc.hidden) refreshOpen(); }, 30000);
      var first = new URLSearchParams(loc.search || '');
      if (mockupsOnly()) { global.CyndiMockupsOnly = true; route(); return; }
      if (first.get('project') === null && (!first.get('view') || first.get('view') === 'projects' || first.get('view') === 'dashboard')) { renderProjects(); refreshList(); }
      route();
    });
  }
  global.CyndiPortal = { legacyOrderLink: legacyOrderLink, openProject: function (no, step) { return openProject(no, step); }, go: go, leaveProject: leaveProject, route: route, start: start, stepUrl: stepUrl, state: S };
  if (doc && doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', function () { setTimeout(start, 0); });
  else if (doc) setTimeout(start, 0);
})(typeof window !== 'undefined' ? window : globalThis);
