/*
 * Shortlist / Mockups tabs: shared helpers (front-end shell, S3a/S3b).
 * Plain script, no bundler. Everything lives under window.CyndiTabs; no globals are declared, so it cannot
 * clash with the page's own `esc` / `safeUrl` constants.
 *
 * Rules this file enforces for the two tab files and the admin tab file:
 *  - Server values are only ever written with createTextNode / textContent / setAttribute. There is no
 *    innerHTML with data anywhere (innerHTML is not used at all). esc() and safeUrl() are the same two
 *    functions the dashboard uses; URLs are passed through safeUrl() inside h().
 *  - No inline event handlers: h() refuses on* attributes and takes functions through addEventListener.
 *  - Every response ends in a visible state (data, empty, "Not available yet", "Could not load",
 *    "no access"). A 200 with a non-JSON body (the static fallback page) counts as "Not available yet".
 *  - Preview mode (?preview=1) makes no network call; sample data is loaded on demand from preview-data.js.
 */
(function (global) {
  'use strict';
  var doc = global.document;
  var loc = global.location || { search: '', hash: '', pathname: '/' };

  // Same escaping and URL rules as the dashboard (index.html). Kept for parity and for later jobs.
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); };
  var safeUrl = function (u) { var v = String(u == null ? '' : u).trim(); if (/^https?:\/\//i.test(v)) return v; if (/^[\\/\\\\]{2}/.test(v) || /^[^/?#]*:/.test(v)) return ''; return v; };

  var search = new URLSearchParams(loc.search || '');
  var preview = search.get('preview') === '1';
  var seq = 0;

  // ---------- tiny DOM builder ----------
  var PROP_KEYS = { value: 1, checked: 1, disabled: 1, selected: 1 };
  function h(tag, attrs, kids) {
    var el = doc.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = String(v);
        else if (k === 'href' || k === 'src') { var u = safeUrl(v); if (u) el.setAttribute(k, u); }
        else if (/^on/i.test(k)) { if (typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v); }
        else if (PROP_KEYS[k]) el[k] = v;
        else el.setAttribute(k, v === true ? '' : String(v));
      });
    }
    add(el, kids);
    return el;
  }
  function add(el, kids) {
    if (kids == null || kids === false) return el;
    if (!Array.isArray(kids)) kids = [kids];
    kids.forEach(function (k) {
      if (k == null || k === false) return;
      if (Array.isArray(k)) add(el, k);
      else if (typeof k === 'string' || typeof k === 'number') el.appendChild(doc.createTextNode(String(k)));
      else el.appendChild(k);
    });
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function show(el, on) { if (on) el.classList.remove('hidden'); else el.classList.add('hidden'); }

  // ---------- formatting; absent values render nothing, never "0" or an empty price ----------
  function when(iso) { return iso ? String(iso).slice(0, 16).replace('T', ' ') : ''; }
  function money(v) {
    if (v == null || v === '' || typeof v === 'boolean') return null;
    var n = Number(v);
    return Number.isFinite(n) ? '$' + n.toFixed(2) : null;
  }
  function bytes(n) {
    n = Number(n);
    if (!Number.isFinite(n) || n <= 0) return '';
    return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  }
  function initials(s) { return String(s == null ? '' : s).replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '·'; }

  // ---------- results of a request ----------
  // kind: ok | auth | forbidden | unavailable | notfound | conflict | invalid | network | error
  function classify(status, ok, data) {
    var code = data && typeof data.code === 'string' ? data.code : '';
    if (ok) return data === null ? 'unavailable' : 'ok';
    if (status === 0) return 'network';
    if (status === 401) return 'auth';
    if (status === 403) return 'forbidden';
    if (status === 409) return 'conflict';
    if (status === 400 || status === 422) return 'invalid';
    if (status === 404 || status === 405 || status === 501) return code && status === 404 ? 'notfound' : 'unavailable';
    return 'error';
  }
  function result(status, ok, data) {
    var d = data && typeof data === 'object' ? data : null;
    return {
      ok: ok && d !== null, status: status, data: d, kind: classify(status, ok, d),
      code: d && typeof d.code === 'string' ? d.code : '',
      message: d && typeof d.error === 'string' ? d.error : ''
    };
  }

  var previewLoading = null;
  function loadPreview() {
    if (global.CyndiPreview) return Promise.resolve(global.CyndiPreview);
    if (!previewLoading) {
      previewLoading = new Promise(function (resolve) {
        var s = doc.createElement('script');
        s.src = '/portal/dashboard/preview-data.js';
        s.onload = function () { resolve(global.CyndiPreview || null); };
        s.onerror = function () { resolve(null); };
        doc.head.appendChild(s);
      });
    }
    return previewLoading;
  }

  // Listeners told after every successful write (any non-GET call). The project page uses it to refetch its stepper and next action.
  var writeListeners = [];
  function onWrite(fn) { if (typeof fn === 'function') writeListeners.push(fn); }
  function request(method, url, body) {
    return rawRequest(method, url, body).then(function (r) {
      if (r && r.ok && String(method).toUpperCase() !== 'GET') writeListeners.forEach(function (fn) { try { fn(method, url); } catch { /* a listener never breaks the caller */ } });
      return r;
    });
  }
  // One entry point for every call. In preview mode nothing goes to the network.
  function rawRequest(method, url, body) {
    if (preview) {
      return loadPreview().then(function (P) {
        if (!P) return result(0, false, null);
        return Promise.resolve(P.handle(method, url, body)).then(function (r) {
          return result(r.status, r.status >= 200 && r.status < 300, r.data === undefined ? {} : r.data);
        });
      });
    }
    var init = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
    if (body !== undefined && body !== null) {
      if (typeof FormData !== 'undefined' && body instanceof FormData) init.body = body;
      else { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    }
    return Promise.resolve().then(function () { return global.fetch(url, init); }).then(function (r) {
      var ct = (r.headers && r.headers.get && r.headers.get('content-type')) || '';
      var p = /json/i.test(ct) ? r.json().catch(function () { return null; }) : Promise.resolve(null);
      return p.then(function (data) { return result(r.status, r.ok, data === null && r.status === 204 ? {} : data); });
    }, function () { return result(0, false, null); });
  }

  // 401 handling: the portal goes to its login page (same as the dashboard); the admin page swaps in its handler.
  var authHandler = function () { try { var to = typeof PortalNext === 'object' ? PortalNext.loginUrl() : '/portal/login/'; if (loc.replace) loc.replace(to); else loc.href = to; } catch { /* ignore */ } };
  function goLogin() { authHandler(); }
  function setAuthHandler(fn) { if (typeof fn === 'function') authHandler = fn; }

  // ---------- who am I: GET /api/client/me ----------
  var mePromise = null;
  function getMe() {
    if (!mePromise) {
      // The page's access script already asked once (window.CyndiMeRaw); read its answer instead of a third request.
      var shared = !preview && global.CyndiMeRaw && typeof global.CyndiMeRaw.then === 'function' ? global.CyndiMeRaw.then(function (x) { return result(x.status, x.status >= 200 && x.status < 300, x.data); }, function () { return result(0, false, null); }) : null;
      mePromise = (shared || request('GET', '/api/client/me')).then(function (r) {
        if (r.kind === 'ok' && r.data && Array.isArray(r.data.capabilities)) {
          return { status: 'ok', caps: new Set(r.data.capabilities.map(String)), me: r.data };
        }
        if (r.kind === 'auth') { goLogin(); return { status: 'auth', caps: new Set() }; }
        if (r.kind === 'forbidden') return { status: 'denied', caps: new Set(), code: r.code };
        // 404 / 405 / 501 / network / 5xx: the endpoint is not there (yet). Capabilities unknown.
        return { status: 'missing', caps: new Set() };
      });
    }
    return mePromise;
  }
  // caps.has() is false for everything when capabilities are unknown, so action buttons stay hidden.
  function capsApi(me) {
    return { known: me.status === 'ok', has: function (c) { return me.caps.has(c); }, status: me.status };
  }

  // ---------- small UI pieces ----------
  // Status pill: the Portal's own .pill classes (index.html approvalPill / project cards: .pill.ok .pill.wait .pill.company);
  // on the admin page the admin page's own .pill variants (.done .s1 .s2). .tb-warn / .tb-muted are two small additions in tabs.css.
  var CHIPS = {
    draft: ['Draft', '', 's2'], confirmed: ['Confirmed', '', 'done'], superseded: ['Superseded', '', ''],
    submitted: ['Needs review', '', 's1'], approved: ['Approved', '', 'done'], returned: ['Returned', '', 'tb-warn'],
    published: ['Published', '', 'done'], todo: ['New', '', 's2'], void: ['Removed', '', '']
  };
  function isAdmin() { return !!(doc && doc.body && doc.body.classList && doc.body.classList.contains('tb-admin-page')); }
  function chip(status) {
    var key = String(status || '').toLowerCase();
    var c = CHIPS[key] || [key ? key.charAt(0).toUpperCase() + key.slice(1) : 'Unknown', '', ''];
    var cls = isAdmin() ? c[2] : (global.CyndiStatus ? global.CyndiStatus.statusClass(c[0]) : 'st-idle');
    return h('span', { class: 'pill' + (cls ? ' ' + cls : ''), text: c[0] });
  }

  function skeleton(rows) {
    var box = h('div', { class: 'tb-skel-wrap', 'aria-hidden': 'true' });
    for (var i = 0; i < (rows || 3); i++) box.appendChild(h('div', { class: 'tb-skel' }));
    return box;
  }

  var STATE_TEXT = {
    forbidden: ['You do not have access to this section', 'Ask your company admin if you need access.', false],
    unavailable: ['Not available yet', 'This part of the portal is not connected yet. Nothing is wrong with your account.', true],
    network: ['Could not load', 'The server did not answer. Check your connection and try again.', true],
    error: ['Could not load', 'Something went wrong on our side. Please try again in a moment.', true],
    invalid: ['Could not load', 'The filters were not accepted.', true],
    notfound: ['Nothing found', 'No matching item was found.', true]
  };
  // Full-width empty/error state with a short sentence and (where it makes sense) a Retry button.
  function stateBox(kind, opts) {
    opts = opts || {};
    var t = STATE_TEXT[kind] || STATE_TEXT.error;
    var kids = [h('b', { class: 'tb-state-title', text: t[0] }), h('p', { class: 'tb-state-text', text: opts.message || t[1] })];
    if (t[2] && opts.onRetry) kids.push(h('button', { type: 'button', class: 'btn line small', text: 'Retry', onclick: opts.onRetry }));
    return h('div', { class: 'tb-state tb-state-' + kind, role: kind === 'forbidden' ? 'status' : 'alert' }, kids);
  }
  function emptyBox(title, text, extra) {
    return h('div', { class: 'tb-state tb-state-empty', role: 'status' }, [h('b', { class: 'tb-state-title', text: title }), h('p', { class: 'tb-state-text', text: text }), extra || null]);
  }

  function field(id, label, control, hint) {
    return h('div', { class: 'field tb-field' }, [h('label', { for: id, text: label }), control, hint ? h('div', { class: 'tb-hint', text: hint }) : null]);
  }
  function selectEl(id, options, value, onChange) {
    var s = h('select', { id: id });
    options.forEach(function (o) { s.appendChild(h('option', { value: o[0], text: o[1], selected: String(o[0]) === String(value) })); });
    s.value = value;
    if (onChange) s.addEventListener('change', function () { onChange(s.value); });
    return s;
  }

  // Status line shared by every panel: polite for results, assertive for errors.
  function liveRegion() {
    var el = h('div', { class: 'tb-live', role: 'status', 'aria-live': 'polite' });
    return {
      el: el,
      say: function (msg, kind) {
        el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
        el.setAttribute('aria-live', kind === 'err' ? 'assertive' : 'polite');
        el.className = 'tb-live' + (msg ? ' tb-live-' + (kind || 'ok') : '');
        el.textContent = msg || '';
      }
    };
  }

  // ---------- modal dialog (approve / return / confirm) ----------
  function openModal(opts) {
    var opener = doc.activeElement;
    var titleId = 'tbm' + (++seq);
    var busy = false;
    var err = h('div', { class: 'tb-msg tb-msg-err hidden', role: 'alert' });
    var okBtn = h('button', { type: 'button', class: 'btn small', text: opts.confirmLabel || 'Confirm' });
    var cancelBtn = h('button', { type: 'button', class: 'btn gray small', text: 'Cancel' });
    var dlg = h('div', { class: 'tb-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }, [
      h('h3', { id: titleId, text: opts.title }), opts.body || null, err,
      h('div', { class: 'tb-dialog-actions' }, [cancelBtn, okBtn])
    ]);
    var overlay = h('div', { class: 'tb-overlay' }, dlg);
    function close() {
      doc.removeEventListener('keydown', onKey, true);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (opener && opener.focus) opener.focus();
    }
    function onKey(e) {
      if (e.key === 'Escape' && !busy) { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      var items = dlg.querySelectorAll('button,input,textarea,select');
      var list = [];
      for (var i = 0; i < items.length; i++) if (!items[i].disabled) list.push(items[i]);
      if (!list.length) return;
      var first = list[0], last = list[list.length - 1];
      if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    function showErr(msg) { err.textContent = msg || ''; show(err, !!msg); }
    cancelBtn.addEventListener('click', function () { if (!busy) close(); });
    overlay.addEventListener('click', function (e) { if (e.target === overlay && !busy) close(); });
    okBtn.addEventListener('click', function () {
      if (busy) return;
      showErr('');
      busy = true; okBtn.disabled = true; cancelBtn.disabled = true; okBtn.textContent = 'Working…';
      Promise.resolve(opts.onConfirm ? opts.onConfirm() : { ok: true }).then(function (r) {
        busy = false; okBtn.disabled = false; cancelBtn.disabled = false; okBtn.textContent = opts.confirmLabel || 'Confirm';
        if (r && r.ok === false) { showErr(r.message || 'Could not complete this action.'); return; }
        close();
      }, function () {
        busy = false; okBtn.disabled = false; cancelBtn.disabled = false; okBtn.textContent = opts.confirmLabel || 'Confirm';
        showErr('Could not complete this action.');
      });
    });
    doc.addEventListener('keydown', onKey, true);
    doc.body.appendChild(overlay);
    var focusTarget = opts.focus || cancelBtn;
    if (focusTarget.focus) focusTarget.focus();
    return { close: close, error: showErr };
  }

  // Turns a failed action result into one sentence for the user. `what` = e.g. "confirm the selection".
  function actionMessage(r, what) {
    if (r.kind === 'conflict') {
      if (r.code === 'STALE_VERSION') return 'Content changed, refresh.';
      return r.message || 'This could not be done in the current state. Refresh and try again.';
    }
    if (r.kind === 'forbidden') return 'You do not have permission to ' + what + '.';
    if (r.kind === 'unavailable') return 'Not available yet: this action is not connected to the server.';
    if (r.kind === 'network') return 'Could not reach the server. Nothing was changed.';
    if (r.kind === 'invalid') return r.message || 'The request was not accepted. Check the values and try again.';
    if (r.kind === 'notfound') return r.message || 'That item no longer exists. Refresh the list.';
    return 'Could not ' + what + '. Please try again.';
  }

  // Runs an action with the given buttons disabled for the duration. Handles 401 for every caller.
  function runAction(buttons, call) {
    buttons.forEach(function (b) { if (b) { b.disabled = true; b.setAttribute('aria-busy', 'true'); } });
    return Promise.resolve().then(call).then(function (r) {
      if (r && r.kind === 'auth') goLogin();
      return r;
    }).then(function (r) {
      buttons.forEach(function (b) { if (b) { b.disabled = false; b.removeAttribute('aria-busy'); } });
      return r;
    }, function () {
      buttons.forEach(function (b) { if (b) { b.disabled = false; b.removeAttribute('aria-busy'); } });
      return result(0, false, null);
    });
  }

  // ---------- link from the Shortlist tab to the Showcase page (D41) ----------
  // Products are added to a selection sheet only on the Showcase page, never inside the Shortlist tab.
  // These names are reserved for the Showcase app (showcase/ repo, S3a wiring): it reads ?project= and ?return=,
  // and its "Back to Shortlist" link goes to back + the encoded project number.
  var SHOWCASE_LINK = Object.freeze({ path: '/showcase/', projectParam: 'project', returnParam: 'return', returnShortlist: 'shortlist', back: '/portal/dashboard/#shortlist?project=' });
  // returnPath (optional, a Portal path such as /portal/dashboard/?project=PRJ-..&step=shortlist): where the Showcase's "Back to PRJ-.." goes;
  // without it the old value "shortlist" is sent (the Showcase maps it to the project's Shortlist step).
  function showcaseUrl(projectNo, returnPath) {
    var u = new URLSearchParams();
    u.set(SHOWCASE_LINK.projectParam, String(projectNo == null ? '' : projectNo));
    u.set(SHOWCASE_LINK.returnParam, typeof returnPath === 'string' && returnPath ? returnPath : SHOWCASE_LINK.returnShortlist);
    return SHOWCASE_LINK.path + '?' + u.toString();
  }
  // Full page navigation to a same-origin path; the URL still goes through safeUrl().
  function navigate(url) {
    var u = safeUrl(url);
    if (!u) return;
    if (typeof loc.assign === 'function') loc.assign(u); else loc.href = u;
  }

  // ---------- panel registry, nav visibility, hash routing ----------
  var modules = {};
  var NAV = { shortlist: { view: 'tab-shortlist', cap: 'shortlist.view', nav: 'navTabShortlist' }, mockups: { view: 'tab-mockups', cap: 'mockup.view', nav: 'navTabMockups' } };
  function register(name, mod) { modules[name] = mod; }

  function parseHash() {
    var raw = String(loc.hash || '').replace(/^#/, '');
    var q = raw.indexOf('?');
    var name = q < 0 ? raw : raw.slice(0, q);
    var p = new URLSearchParams(q < 0 ? '' : raw.slice(q + 1));
    return { name: name, project: p.get('project') || '' };
  }
  function switchView(view) {
    if (typeof global.setView === 'function') { global.setView(view); return; }
    var all = doc.querySelectorAll('.view');
    for (var i = 0; i < all.length; i++) { if (all[i].id === 'view-' + view) all[i].classList.add('active'); else all[i].classList.remove('active'); }
  }

  function previewBanner(opts) {
    var role = (search.get('role') || 'admin').toLowerCase();
    var links = (opts && opts.noRoles ? [] : ['admin', 'designer', 'viewer']).map(function (r) {
      var u = new URLSearchParams(search); u.set('preview', '1'); u.set('role', r);
      return h('a', { href: (loc.pathname || '/') + '?' + u.toString() + (loc.hash || ''), class: role === r ? 'on' : '', text: r === 'admin' ? 'client_admin' : 'client_' + r });
    });
    var states = ['', 'empty', 'slow', '403', '404', '501', 'error'].map(function (s) {
      var u = new URLSearchParams(search); u.set('preview', '1'); if (s) u.set('state', s); else u.delete('state');
      return h('a', { href: (loc.pathname || '/') + '?' + u.toString() + (loc.hash || ''), class: (search.get('state') || '') === s ? 'on' : '', text: s || 'sample data' });
    });
    return h('div', { class: 'tb-preview', role: 'status' }, [
      h('b', { text: 'PREVIEW – sample data, not saved' }),
      h('span', { text: ' No network call is made and nothing is persisted.' + (opts && opts.noRoles ? '' : ' Role: ') }), links,
      h('span', { text: (opts && opts.noRoles ? ' Screen state: ' : ' · Screen state: ') }), states
    ]);
  }

  function bootstrap() {
    if (!doc.getElementById('view-tab-shortlist')) return; // other pages (admin) only borrow the helpers
    var wrap = doc.querySelector('.wrap');
    if (preview && wrap && wrap.parentNode) wrap.parentNode.insertBefore(previewBanner(), wrap);
    getMe().then(function (me) {
      var caps = capsApi(me);
      var sections = {};
      Object.keys(NAV).forEach(function (name) {
        var n = NAV[name];
        var btn = doc.getElementById(n.nav);
        // Visible when the capability is present, or when /api/client/me does not exist yet (owner review).
        var visible = me.status === 'ok' ? me.caps.has(n.cap) : me.status === 'missing';
        if (btn) show(btn, visible);
        var section = doc.getElementById('view-' + n.view);
        if (!section) return;
        sections[name] = { section: section, visible: visible };
        if (!visible) return;
        var mod = modules[name];
        if (!mod) return;
        mod.init({ section: section, caps: caps, meUnknown: me.status !== 'ok', preview: preview });
        if (typeof global.MutationObserver === 'function') {
          new global.MutationObserver(function () { if (section.classList.contains('active')) mod.show(); }).observe(section, { attributes: true, attributeFilter: ['class'] });
        }
        if (section.classList.contains('active')) mod.show();
      });
      function route() {
        var hsh = parseHash();
        var n = NAV[hsh.name];
        if (!n) return;
        var s = sections[hsh.name];
        // A hidden panel opens Projects; the design team has no Projects and lands on Mockups.
        if (!s || !s.visible) { if (hsh.name) switchView(me.status === 'ok' && me.caps.has('mockup.approve') && !me.caps.has('shortlist.view') ? 'tab-mockups' : 'projects'); return; }
        // Old links (#shortlist?project=PRJ-..) open the same step inside the project page; the page decides what the step may show.
        if (hsh.project && global.CyndiPortal && typeof global.CyndiPortal.openProject === 'function') { global.CyndiPortal.openProject(hsh.project, hsh.name); return; }
        if (hsh.project && modules[hsh.name] && modules[hsh.name].select) modules[hsh.name].select(hsh.project);
        switchView(n.view);
        if (modules[hsh.name]) modules[hsh.name].show();
      }
      route();
      if (global.addEventListener) global.addEventListener('hashchange', route);
    });
  }

  // ---- "Action needed" / "Waiting for Cyndi" wording, ONE place. The shared CSS class for every waiting element is .tb-waiting (greyed). ----
  var WAITING_PREFIX = 'Waiting for Cyndi: ';
  var TURN_PREFIX = 'Action needed: ';
  var WAITING_CLASS = 'tb-waiting';
  // Mockup states in which the client has done their part: todo (first design in progress) and returned (Cyndi is revising).
  function mockupWaitingText(status) {
    if (status === 'todo') return WAITING_PREFIX + 'first design in progress';
    if (status === 'returned') return WAITING_PREFIX + 'revising after your feedback';
    return '';
  }
  // Whose turn is it on a Projects-tab project (fields from /api/portal/dashboard: phase, sheetStatus, sheetLines, showcasePublished,
  // mockupCounts). Returns { kind: 'your' | 'wait', text } or null (closed projects keep their "Closed" badge; unknown phase says nothing).
  function projectTurn(p) {
    if (!p || p.done || p.closed || !p.phase) return null;
    var c = p.mockupCounts && typeof p.mockupCounts === 'object' ? p.mockupCounts : {};
    var n = function (k) { return Number(c[k]) || 0; };
    var your = function (t) { return { kind: 'your', text: TURN_PREFIX + t }; };
    var wait = function (t) { return { kind: 'wait', text: WAITING_PREFIX + t }; };
    var phase = String(p.phase);
    if (phase === 'BRIEF' || (phase === 'SHOWCASE' && p.showcasePublished !== true)) return wait('preparing the project Showcase');
    if (phase === 'SHOWCASE') return your(p.sheetStatus === 'draft' && Number(p.sheetLines) > 0 ? 'confirm your Shortlist' : 'pick products for your Shortlist');
    if (phase === 'SELECTION_CONFIRMED') {
      if (p.sheetStatus === 'draft') return your('confirm your Shortlist again');
      if (n('submitted') > 0) return your('review ' + n('submitted') + (n('submitted') === 1 ? ' mockup' : ' mockups'));
      if (n('returned') > 0) return wait('revisions after your feedback');
      return wait('first designs');
    }
    if (phase === 'MOCKUP_APPROVED') {
      // The phase can be ahead of the designs (Gate 2 is checked by the server when the order is placed): a design that is not approved keeps this at the mockup step.
      if (n('submitted') > 0) return your('review ' + n('submitted') + (n('submitted') === 1 ? ' mockup' : ' mockups'));
      if (n('todo') + n('returned') > 0) return wait(n('returned') > 0 ? 'revisions after your feedback' : 'first designs');
      return your('create a purchase order');
    }
    return null;
  }
  // The Shortlist cannot be picked yet: the server (selection.js awaitsShowcaseList) sets the flag, this is the only place the portal reads it.
  var SHOWCASE_WAIT_TEXT = WAITING_PREFIX + 'preparing the products for this project';
  function awaitingShowcase(p) { return !!p && p.awaitingShowcase === true; }
  global.CyndiTabs = {
    awaitingShowcase: awaitingShowcase, SHOWCASE_WAIT_TEXT: SHOWCASE_WAIT_TEXT,
    WAITING_CLASS: WAITING_CLASS, mockupWaitingText: mockupWaitingText, projectTurn: projectTurn, WAITING_PREFIX: WAITING_PREFIX,
    preview: preview, esc: esc, safeUrl: safeUrl, h: h, add: add, clear: clear, show: show,
    when: when, money: money, bytes: bytes, initials: initials,
    request: request, onWrite: onWrite, getMe: getMe, goLogin: goLogin, setAuthHandler: setAuthHandler, previewBanner: previewBanner, classify: classify,
    chip: chip, isAdmin: isAdmin, skeleton: skeleton, stateBox: stateBox, emptyBox: emptyBox, field: field, selectEl: selectEl,
    liveRegion: liveRegion, openModal: openModal, actionMessage: actionMessage, runAction: runAction,
    register: register, bootstrap: bootstrap, modules: modules, params: search,
    SHOWCASE_LINK: SHOWCASE_LINK, showcaseUrl: showcaseUrl, navigate: navigate
  };

  if (doc && doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', function () { setTimeout(bootstrap, 0); });
  else if (doc) setTimeout(bootstrap, 0);
})(typeof window !== 'undefined' ? window : globalThis);
