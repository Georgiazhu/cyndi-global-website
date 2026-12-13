/*
 * Portal "Personal links" (inside the Requisitions tab): one campaign = one set of products, a list of named recipients and one unique link per recipient.
 *   GET  /api/portal/portals/                          -> { portals[], products[], countries[], pending[], canApprove, mailConfigured }
 *   GET  /api/portal/portals/?portalId=&offset=&limit=&q=  -> the same plus { portal, invites[], invitesTotal, summary, stockCheck }
 *   GET  /api/portal/portals/?portalId=&export=csv      -> the recipients as a CSV file (no street, phone or postal code)
 *   POST /api/portal/portals/ { action: createPortal | updatePortal | importInvites (dryRun) | sendInvites | resendInvite | remindInvites |
 *                               revokeInvite | replaceInviteEmail | closeCampaign | clearTestData | getInviteTokens | approveOrder | rejectOrder }
 * What the client sees in the table: Not sent, Waiting for recipient, and (after they ordered) the words Action needed, Pending Cyndi, Shipped, Delivered, Closed.
 * There is deliberately no button that cancels or reopens an order after it was submitted: only Cyndi can cancel. The client can reject a request
 * that is still waiting for approval (Action needed) and can close a campaign.
 * The server decides everything (company, rights, limits); hiding a button is a convenience. Needs redemption.manage; approving needs redemption.approve.
 *
 * Plain script, no bundler. Server values go in with textContent / createTextNode / setAttribute only, never innerHTML. No inline handlers.
 * The data is read the first time the Requisitions tab opens and again with Refresh.
 */
(function () {
  'use strict';
  function loginUrl() { return typeof PortalNext === 'object' ? PortalNext.loginUrl() : '/portal/login/'; }
  var doc = document;
  var root = doc.getElementById('plRoot');
  var view = doc.getElementById('view-portals');
  if (!root || !view) return;
  var API = '/api/portal/portals/';
  var PAGE = 50;
  var MAX_FILE_BYTES = 1024 * 1024;
  var MAX_PER_FILE = 1000;
  var MAX_PER_CAMPAIGN = 2000;
  // All wording in one place (a second language is a text change).
  var T = {
    remindTip: 'Reminders go to recipients invited 3 or more days ago who have not ordered yet. At most 2 per recipient.',
    signoffLabel: 'E-mail sign-off (optional)', signoffHelp: 'Shown at the end of every e-mail of this campaign. Plain text, up to 80 characters, no links. Leave empty for no sign-off.',
    title: 'Personal links', newCampaign: 'New personal links campaign', refresh: 'Refresh', loading: 'Loading\u2026', back: 'Back to campaigns',
    none: 'No personal links campaigns yet.', noRight: 'Your role cannot manage personal links.', loadFail: 'Personal links could not be loaded right now.',
    sub: 'One unique link per person. Each person chooses their items and address.',
    status: { DRAFT: 'Draft', TEST: 'Test', ACTIVE: 'Live', PAUSED: 'Paused', CLOSED: 'Closed' },
    words: ['Not sent', 'Waiting for recipient', 'Action needed', 'Pending Cyndi', 'Shipped', 'Delivered', 'Closed'],
    deadline: 'Deadline', noDeadline: 'No deadline', until: function (d) { return 'until the end of ' + d + ' (UTC)'; },
  };
  var state = {
    loaded: false, loading: false, data: null, error: '', mode: 'list', id: '', detail: null, form: null, formError: '', busy: '', message: '', messageErr: false,
    offset: 0, q: '', filter: '', adding: false, check: null, paste: '', confirmed: false, closing: false, closeReject: true, replacing: '', stateError: '', approvals: {},
  };
  function h(tag, attrs, kids) {
    var el = doc.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'value') el.value = v;
      else if (k === 'disabled') el.disabled = true;
      else if (k === 'checked') el.checked = true;
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    (Array.isArray(kids) ? kids : kids === undefined ? [] : [kids]).forEach(function add(k) {
      if (k == null || k === false) return;
      if (Array.isArray(k)) { k.forEach(add); return; }
      el.appendChild(typeof k === 'object' ? k : doc.createTextNode(String(k)));
    });
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function n(v) { var x = Number(v); return isFinite(x) ? x : 0; }
  function fmt(v) { return n(v).toLocaleString('en-US'); }
  function ymd(v) { return String(v || '').slice(0, 10); }
  function on(el, type, fn) { el.addEventListener(type, fn); return el; }
  function btn(text, cls, fn, extra) {
    var b = h('button', Object.assign({ type: 'button', class: 'btn ' + (cls || ''), text: text }, extra || {}));
    return fn ? on(b, 'click', fn) : b;
  }
  function httpHref(u) { return typeof u === 'string' && /^https?:\/\//i.test(u) ? u : ''; }
  function sc(word) { return window.CyndiStatus ? window.CyndiStatus.statusClass(word) : 'st-idle'; }
  function tile(label) { return window.CyndiStatus ? window.CyndiStatus.tileClass(label) : ''; }
  function chip(word) {
    return h('span', { class: 'pill ' + (window.CyndiStatus ? window.CyndiStatus.statusClass(word) : 'st-idle') + (word === 'Action needed' ? ' pl-act' : ''), text: word });
  }
  // One read or write. CyndiTabs.request also serves the ?preview=1 sample data; without it a plain fetch does the same.
  function call(method, url, body) {
    var C = window.CyndiTabs;
    if (C && typeof C.request === 'function') return C.request(method, url, body);
    var init = { method: method, cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } };
    if (body) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    return fetch(url, init).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (data) { return { status: r.status, ok: r.ok && !!data, data: data, code: data && data.code || '', message: data && data.error || '' }; });
    }, function () { return { status: 0, ok: false, data: null, code: '', message: '' }; });
  }
  function post(body) { return call('POST', API, body); }
  // A 400 TOO_LONG carries the server field name; show its message next to the field it belongs to.
  var FIELD_KEY = { name: 'name', customTitle: 'title', customDescription: 'desc' };
  function fieldProblem(x) {
    var d = x && x.data;
    return d && d.code === 'TOO_LONG' && FIELD_KEY[d.field] ? { k: FIELD_KEY[d.field], msg: d.error } : null;
  }
  function errText(x, fallback) { return (x && (x.message || (x.data && x.data.error))) || fallback; }
  function say(text, err) { state.message = text || ''; state.messageErr = !!err; }
  function canApprove() { return !!(state.data && state.data.canApprove); }
  function campaigns() { return ((state.data && state.data.portals) || []).filter(function (p) { return p.type === 'PERSONAL_LINK'; }); }
  function pendingOf(id) { return ((state.data && state.data.pending) || []).filter(function (o) { return o.portalId === id; }); }
  function put(el) { if (el) root.appendChild(el); }
  function notice() {
    return state.message ? h('div', { class: state.messageErr ? 'np-error' : 'info', role: state.messageErr ? 'alert' : 'status', 'data-state': 'message', text: state.message }) : null;
  }
  // ---------- list ----------
  function renderList() {
    put(notice());
    var cards = sortedCampaigns().map(campaignCard);
    if (!cards.length) cards = [h('div', { class: 'pl-empty', text: T.none })];
    root.appendChild(h('div', { class: 'pl-cards' }, cards));
  }
  // Newest first, closed campaigns last (the server already returns newest first; the sort keeps that order inside each group).
  function sortedCampaigns() {
    return campaigns().map(function (p, i) { return { p: p, i: i }; }).sort(function (a, b) {
      var ca = a.p.status === 'CLOSED' ? 1 : 0, cb = b.p.status === 'CLOSED' ? 1 : 0;
      if (ca !== cb) return ca - cb;
      var da = String(a.p.created || ''), db = String(b.p.created || '');
      return da === db ? a.i - b.i : da < db ? 1 : -1;
    }).map(function (x) { return x.p; });
  }
  function settingsLine(p) {
    var parts = [p.endsOn ? 'Ends ' + p.endsOn : 'No end date'];
    if (p.maxUnitsPerPerson) parts.push(p.maxUnitsPerPerson + ' per person');
    parts.push(p.requiresApproval ? 'Approval on' : 'Approval off');
    return parts.join(' \u00b7 ');
  }
  function progressLine(p) {
    return 'Recipients ' + fmt(p.inviteCount) + ' \u00b7 Sent ' + fmt(p.sentCount) + ' \u00b7 Ordered ' + fmt(p.redeemedCount) + ' \u00b7 Shipped ' + fmt(p.shippedCount) + ' \u00b7 Delivered ' + fmt(p.deliveredCount);
  }
  function campaignCard(p) {
    var closed = p.status === 'CLOSED';
    var open = btn('Open', 'pl-open', function () { openCampaign(p.id); });
    open.setAttribute('data-campaign', p.id);
    var chips = [];
    if (n(p.pendingCount) > 0) chips.push(h('span', { class: 'pill st-action pl-chip pl-chip-wait', text: fmt(p.pendingCount) + ' waiting' }));
    if (n(p.failedCount) > 0) chips.push(h('span', { class: 'pill st-error pl-chip pl-chip-failed', text: fmt(p.failedCount) + ' not delivered' }));
    return h('div', { class: 'pl-card' + (closed ? ' pl-closed' : ''), 'data-campaign': p.id }, [
      h('div', { class: 'pl-card-main' }, [
        h('div', { class: 'pl-card-head' }, [h('b', { class: 'pl-card-name', text: p.name || p.id }), h('span', { class: 'pl-st pl-st-' + String(p.status || '').toLowerCase() + ' ' + sc(T.status[p.status] || p.status), text: T.status[p.status] || p.status })]),
        h('div', { class: 'pl-sub pl-card-set', text: settingsLine(p) }),
        h('div', { class: 'pl-card-prog', text: progressLine(p) }),
        chips.length ? h('div', { class: 'pl-card-chips' }, chips) : null,
      ]),
      h('div', { class: 'pl-card-acts' }, open),
    ]);
  }
  // ---------- create / edit ----------
  function startForm(p) {
    var items = {};
    ((p && p.items) || []).forEach(function (it) { items[it.productId] = it.maxQty == null ? '' : String(it.maxQty); });
    state.form = {
      id: p ? p.id : '', name: p ? p.name : '', title: p ? p.customTitle : '', desc: p ? p.customDescription : '', endsOn: p ? p.endsOn : '', note: p ? p.inviteNote : '', signoff: p ? p.signoff || '' : '',
      maxUnits: p && p.maxUnitsPerPerson ? String(p.maxUnitsPerPerson) : '', cap: p && p.maxTotalOrders ? String(p.maxTotalOrders) : '', approval: !!(p && p.requiresApproval),
      items: items, countries: (p && p.countries) || [],
    };
    state.formError = ''; state.fieldErr = null; if (state.mode === 'list') pushStep(); state.mode = 'form'; render();
  }
  function renderForm() {
    var f = state.form;
    var inputs = {};
    function field(label, control, extra, cls) {
      var k = control.getAttribute('data-k'), bad = state.fieldErr && state.fieldErr.k === k ? state.fieldErr.msg : '';
      if (bad) control.setAttribute('aria-invalid', 'true');
      return h('div', { class: 'field' + (cls ? ' ' + cls : '') }, [h('label', { for: 'pl-f-' + k, text: label }), control, bad ? h('small', { class: 'field-err', role: 'alert', text: bad }) : null, extra || null]);
    }
    function text(k, v, max, type) { var c = h('input', { id: 'pl-f-' + k, 'data-k': k, type: type || 'text', maxlength: max ? String(max) : null, value: v || '' }); inputs[k] = c; return c; }
    var note = h('textarea', { id: 'pl-f-note', 'data-k': 'note', maxlength: '300', value: f.note || '' });
    inputs.note = note;
    var signoff = h('input', { id: 'pl-f-signoff', 'data-k': 'signoff', type: 'text', maxlength: '80', value: f.signoff || '' });
    inputs.signoff = signoff;
    var left = h('small', { class: 'pl-sub' });
    function count() { left.textContent = (300 - note.value.length) + ' characters left. Plain text, no links.'; }
    on(note, 'input', count); count();
    var approval = h('input', { type: 'checkbox', id: 'pl-f-approval', 'data-k': 'approval' });
    approval.checked = !!f.approval; inputs.approval = approval;
    var sel = h('select', { id: 'pl-f-countries', 'data-k': 'countries', multiple: true, size: '5' }, ((state.data && state.data.countries) || []).map(function (c) {
      var o = h('option', { value: c.code, text: c.name }); o.selected = f.countries.indexOf(c.code) !== -1; return o;
    }));
    inputs.countries = sel;
    var boxes = {}, maxes = {};
    var picker = h('div', { class: 'pl-products' }, ((state.data && state.data.products) || []).map(function (p) {
      var box = h('input', { type: 'checkbox', 'data-product': p.id, 'aria-label': 'Include ' + p.name });
      box.checked = Object.prototype.hasOwnProperty.call(f.items, p.id);
      var max = h('input', { type: 'number', min: '1', class: 'pl-max', 'data-max': p.id, placeholder: 'max per person', 'aria-label': 'Most per person of ' + p.name, value: f.items[p.id] || '' });
      boxes[p.id] = box; maxes[p.id] = max;
      return h('label', { class: 'pl-pick' }, [box, h('span', { class: 'pl-pname', text: p.name || p.id }), h('span', { class: 'pl-sub', text: p.sku || '' }), max]);
    }));
    if (!picker.children.length) picker.appendChild(h('div', { class: 'pl-empty', text: 'No products in your showcase yet.' }));
    function collect() {
      var items = [];
      Object.keys(boxes).forEach(function (id) { if (boxes[id].checked) items.push({ productId: id, maxQty: String(maxes[id].value).trim() === '' ? null : Number(maxes[id].value) }); });
      var countries = Array.prototype.slice.call(sel.children || []).filter(function (o) { return o.selected; }).map(function (o) { return o.value; });
      var body = {
        name: inputs.name.value.trim(), customTitle: inputs.title.value.trim(), customDescription: inputs.desc.value.trim(), endsAt: inputs.endsOn.value.trim() || null,
        inviteNote: note.value, signoff: signoff.value, maxUnitsPerPerson: String(inputs.maxUnits.value).trim() === '' ? null : Number(inputs.maxUnits.value),
        maxTotalOrders: String(inputs.cap.value).trim() === '' ? null : Number(inputs.cap.value), requiresApproval: approval.checked, countries: countries.length ? countries : null, items: items,
      };
      return body;
    }
    var save = btn(state.busy === 'save' ? 'Saving\u2026' : 'Save campaign', 'pl-save', function () {
      var body = collect();
      state.fieldErr = null;
      if (!body.name) { state.formError = 'Enter a campaign name.'; render(); return; }
      var over = [['name', 'Campaign name', 120, body.name], ['title', 'Campaign title', 200, body.customTitle], ['desc', 'Campaign description', 1000, body.customDescription]].filter(function (r) { return r[3].length > r[2]; })[0];
      if (over) { state.fieldErr = { k: over[0], msg: over[1] + ': at most ' + over[2] + ' characters (you entered ' + over[3].length + ').' }; state.formError = ''; render(); return; }
      state.form = { id: f.id, name: body.name, title: body.customTitle, desc: body.customDescription, endsOn: body.endsAt || '', note: body.inviteNote, signoff: body.signoff, maxUnits: body.maxUnitsPerPerson ? String(body.maxUnitsPerPerson) : '',
        cap: body.maxTotalOrders ? String(body.maxTotalOrders) : '', approval: body.requiresApproval, items: Object.fromEntries(body.items.map(function (it) { return [it.productId, it.maxQty == null ? '' : String(it.maxQty)]; })), countries: body.countries || [] };
      state.busy = 'save'; state.formError = ''; render();
      var req = f.id ? Object.assign({ action: 'updatePortal', portalId: f.id }, body) : Object.assign({ action: 'createPortal', type: 'PERSONAL_LINK' }, body);
      post(req).then(function (x) {
        state.busy = '';
        if (x.status === 401) { location.replace(loginUrl()); return; }
        var fp = !x.ok && fieldProblem(x);
        if (fp) { state.fieldErr = fp; state.formError = ''; render(); return; }
        if (!x.ok) { state.formError = errText(x, 'Could not save the campaign.'); render(); return; }
        var id = f.id || (x.data && x.data.portalId);
        say('Campaign saved.', false);
        load(true).then(function () { if (id) openCampaign(id); });
      });
    }, state.busy ? { disabled: true } : null);
    root.appendChild(h('div', { class: 'pl-bar' }, btn(T.back, 'gray pl-back', function () { state.mode = f.id ? 'campaign' : 'list'; state.formError = ''; render(); })));
    root.appendChild(h('div', { class: 'section' }, [h('h2', { text: f.id ? 'Edit campaign' : T.newCampaign }), h('div', { class: 'body' }, [
      h('div', { class: 'cfg-grid' }, [
        field('Campaign name (internal) *', text('name', f.name, 120)),
        field('Page title (shown to the person)', text('title', f.title, 200)),
        field('Short text for the person', text('desc', f.desc, 1000), null, 'full'),
        field('Deadline: the last day the links work', text('endsOn', f.endsOn, 10, 'date'), h('small', { class: 'pl-sub', text: 'Until the end of that day (UTC). Empty = no deadline.' })),
        field('Most items per person in total', text('maxUnits', f.maxUnits, 4, 'number'), h('small', { class: 'pl-sub', text: 'Empty = only the per-product limits below.' })),
        field('Message in the invitation e-mail (optional)', note, left, 'full'),
        field(T.signoffLabel, signoff, h('small', { class: 'pl-sub', text: T.signoffHelp }), 'full'),
        h('div', { class: 'field full' }, [h('label', null, [approval, ' Require your approval before an order goes to Cyndi'])]),
        field('Total order limit (optional)', text('cap', f.cap, 6, 'number')),
        field('Allowed countries (none selected = all)', sel),
      ]),
      h('h3', { text: 'Products recipients can choose from' }), picker,
      state.formError ? h('div', { class: 'np-error', role: 'alert', text: state.formError }) : null,
      h('div', { class: 'footbar' }, [save]),
    ])]));
  }
  // ---------- campaign page ----------
  function stateButtons(p) {
    var out = [];
    var go = function (label, to, cls) { out.push(btn(label, (cls || 'gray') + ' small', function () { changeStatus(to); }, state.busy ? { disabled: true } : null)); };
    if (p.status === 'DRAFT') { go('Start test', 'TEST', 'line'); go('Activate', 'ACTIVE', ''); }
    if (p.status === 'TEST') { out.push(btn('Clear test data', 'line small', clearTest)); go('Activate', 'ACTIVE', ''); }
    if (p.status === 'ACTIVE') go('Pause', 'PAUSED', '');
    if (p.status === 'PAUSED') go('Resume', 'ACTIVE', '');
    if (p.status !== 'CLOSED') {
      out.push(btn('Edit', 'gray small pl-edit', function () { startForm(p); }));
      out.push(btn('Close campaign', 'gray small pl-close', function () { state.closing = true; render(); }));
    }
    return out;
  }
  function counters(s) {
    var items = [['Recipients', s.people], ['Not sent', s.notSent], ['Waiting for recipient', s.waiting], ['Action needed', s.actionNeeded], ['Pending Cyndi', s.pendingCyndi], ['Shipped', s.shipped], ['Delivered', s.delivered], ['Closed', s.closed]];
    return h('div', { class: 'pl-counters' }, items.map(function (c) { return h('div', { class: 'pl-counter' + (tile(c[0]) ? ' st-tile ' + tile(c[0]) : ''), 'data-counter': c[0] }, [h('b', { text: fmt(c[1]) }), h('span', { text: c[0] })]); }));
  }
  function closePanel(p) {
    if (!state.closing) return null;
    var reject = h('input', { type: 'checkbox', id: 'pl-close-reject', 'data-k': 'rejectWaiting' });
    reject.checked = state.closeReject;
    on(reject, 'change', function () { state.closeReject = reject.checked; });
    return h('div', { class: 'pl-closebox', role: 'group', 'aria-label': 'Close campaign' }, [
      h('p', { text: 'Closing stops every link that was not used yet. Orders that were already approved still go to Cyndi.' }),
      canApprove() ? h('label', null, [reject, ' Also reject requests still waiting for approval and release their stock']) : h('p', { class: 'pl-sub', text: 'Requests waiting for approval stay as they are (you cannot approve or reject).' }),
      h('div', { class: 'footbar' }, [
        btn(state.busy === 'close' ? 'Closing\u2026' : 'Close campaign', 'pl-close-go', function () { closeCampaign(p); }, state.busy ? { disabled: true } : null),
        btn('Keep it open', 'gray', function () { state.closing = false; render(); }),
      ]),
    ]);
  }
  function stockCard(list) {
    if (!list || !list.length) return null;
    return h('div', { class: 'section' }, [h('h2', { text: 'Stock check' }), h('div', { class: 'body tight' }, h('table', { class: 'pl-table pl-stock' }, [
      h('thead', null, h('tr', null, ['Product', 'Variants with stock', 'Units in stock'].map(function (t) { return h('th', { scope: 'col', text: t }); }))),
      h('tbody', null, list.map(function (s) {
        var warn = s.inStock < s.variants;
        return h('tr', null, [h('td', { text: s.name }), h('td', { class: warn ? 'pl-warn' : '', text: s.inStock + ' of ' + s.variants + (warn ? ' (the others show as Out of stock)' : '') }), h('td', { class: 'pl-num', text: fmt(s.units) })]);
      })),
    ]))]);
  }
  // Adding people: paste or CSV file -> check (nothing stored) -> add.
  function parseLine(line) {
    var s = String(line).replace(/\r$/, '');
    var m = /^\s*"((?:[^"]|"")*)"\s*[,;\t]\s*"?([^"]*)"?\s*$/.exec(s);
    if (m) return { name: m[1].replace(/""/g, '"').trim(), email: m[2].trim() };
    var tab = s.indexOf('\t');
    var i = tab >= 0 ? tab : Math.max(s.lastIndexOf(','), s.lastIndexOf(';'));
    return i > 0 ? { name: s.slice(0, i).trim(), email: s.slice(i + 1).trim() } : { name: s.trim(), email: '' };
  }
  function parsePeople(textValue) {
    var out = [];
    String(textValue || '').split('\n').forEach(function (raw, i) {
      if (!raw.trim()) return;
      var p = parseLine(raw);
      // A first line that looks like the header of a file (name, e-mail) is skipped.
      if (i === 0 && /^"?name"?$/i.test(p.name) && /e-?mail/i.test(p.email)) return;
      out.push({ line: i + 1, name: p.name, email: p.email });
    });
    return out;
  }
  function peopleBlock(p) {
    var area = h('textarea', { id: 'pl-paste', class: 'pl-paste', placeholder: 'Jane Doe, jane@example.com\nJohn Smith, john@example.com', 'aria-label': 'Paste recipients, one per line: name, e-mail', value: state.paste });
    on(area, 'input', function () { state.paste = area.value; state.check = null; });
    var file = h('input', { type: 'file', id: 'pl-file', accept: '.csv,.txt,text/csv,text/plain', 'aria-label': 'Choose a CSV file' });
    on(file, 'change', function () {
      var f = file.files && file.files[0];
      if (!f) return;
      if (f.size > MAX_FILE_BYTES) { say('That file is larger than 1 MB.', true); render(); return; }
      Promise.resolve(f.text()).then(function (t) { state.paste = t; state.check = null; say('', false); render(); }, function () { say('That file could not be read.', true); render(); });
    });
    var check = btn(state.busy === 'check' ? 'Checking\u2026' : 'Check the list', 'line small pl-check', function () {
      var list = parsePeople(area.value);
      state.paste = area.value;
      if (!list.length) { say('Paste at least one person, or choose a file.', true); render(); return; }
      if (list.length > MAX_PER_FILE) { say('A paste or file can hold at most ' + fmt(MAX_PER_FILE) + ' recipients. Split it into smaller parts.', true); render(); return; }
      state.busy = 'check'; say('', false); render();
      post({ action: 'importInvites', portalId: p.id, invites: list, dryRun: true }).then(function (x) {
        state.busy = '';
        if (!x.ok) { say(errText(x, 'Could not check the list.'), true); state.check = null; }
        else { state.check = Object.assign({ list: list }, x.data); state.confirmed = false; }
        render();
      });
    }, state.busy ? { disabled: true } : null);
    var out = [h('h3', { text: 'Add recipients' }), h('p', { class: 'pl-sub', text: 'One recipient per line: name, e-mail. Or a CSV file with the columns name and email (at most 1 MB). Up to ' + fmt(MAX_PER_FILE) + ' recipients at a time, ' + fmt(MAX_PER_CAMPAIGN) + ' per campaign.' }),
      area, h('div', { class: 'pl-row' }, [file, check])];
    var c = state.check;
    if (c) {
      out.push(h('div', { class: 'info pl-check-result', 'data-state': 'checked', role: 'status', text: fmt(c.ready) + ' ready, ' + fmt(c.duplicates) + ' duplicate' + (c.duplicates === 1 ? '' : 's') + ', ' + fmt(c.invalid) + ' invalid.' }));
      if (c.problems && c.problems.length) {
        out.push(h('ul', { class: 'pl-problems' }, c.problems.map(function (pr) { return h('li', { text: 'Line ' + pr.line + ': ' + pr.reason }); })));
        if (c.invalid + c.duplicates > c.problems.length) out.push(h('div', { class: 'pl-sub', text: 'Only the first ' + c.problems.length + ' problems are listed.' }));
      }
      if (c.ready > 0) {
        var ok = h('input', { type: 'checkbox', id: 'pl-confirm' });
        ok.checked = state.confirmed;
        var add = btn(state.busy === 'import' ? 'Adding\u2026' : 'Add ' + fmt(c.ready) + ' recipients', 'pl-add', function () {
          state.busy = 'import'; render();
          post({ action: 'importInvites', portalId: p.id, invites: c.list, confirmed: true }).then(function (x) {
            state.busy = '';
            if (!x.ok) { say(errText(x, 'Could not add the recipients.'), true); render(); return; }
            say(fmt(x.data.added) + ' added' + (x.data.skipped ? ', ' + fmt(x.data.skipped) + ' skipped' : '') + '.', false);
            state.check = null; state.paste = ''; state.confirmed = false; state.offset = 0; state.adding = false;
            load(true).then(function () { openCampaign(p.id, true); });
          });
        }, ok.checked && !state.busy ? null : { disabled: true });
        on(ok, 'change', function () { state.confirmed = ok.checked; add.disabled = !ok.checked || !!state.busy; });
        out.push(h('div', { class: 'pl-row' }, [h('label', null, [ok, ' These recipients expect to hear from us about this offer.']), add]));
      }
    }
    return out;
  }
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function shortDate(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
    return m ? Number(m[3]) + ' ' + (MONTHS[Number(m[2]) - 1] || '') : '';
  }
  // Why a send button is off (empty = it is on). The server decides everything; this only explains.
  function sendReason(p, count, kind) {
    if (p.status === 'CLOSED') return 'The campaign is closed.';
    if (p.status !== 'ACTIVE' && p.status !== 'TEST') return 'Start the test or activate the campaign first.';
    if (state.data && state.data.mailConfigured === false) return 'The mail service is not configured yet. Copy the links instead.';
    if (kind === 'remind' && p.status === 'TEST') return 'Reminders are not sent in test mode.';
    if (!count) return kind === 'remind' ? 'Nobody is due a reminder yet.' : 'Everyone has been invited.';
    return '';
  }
  function tip(textValue) {
    var id = 'pl-tip-' + Math.random().toString(36).slice(2, 8);
    var i = h('span', { class: 'pl-tipmark', tabindex: '0', role: 'img', 'aria-label': textValue, 'aria-describedby': id, title: textValue, text: 'i' });
    return h('span', { class: 'pl-tip' }, [i, h('span', { id: id, class: 'pl-tipbox', role: 'tooltip', text: textValue })]);
  }
  function toolbar(p, s) {
    var busy = !!state.busy;
    var sendWhy = sendReason(p, s.notSent, 'send'), remWhy = sendReason(p, s.canRemind, 'remind');
    var add = btn('+ Add recipients', 'pl-add-toggle', function () { state.adding = !state.adding; render(); }, p.status === 'CLOSED' ? { disabled: true } : { 'aria-expanded': state.adding ? 'true' : 'false' });
    var send = btn(state.busy === 'send' ? 'Sending\u2026' : 'Send invitations (' + fmt(s.notSent) + ')', 'pl-blue pl-send', function () { sendLoop(p, 'sendInvites', 'send', {}); }, sendWhy || busy ? { disabled: true, title: sendWhy } : null);
    var remind = btn(state.busy === 'remind' ? 'Sending\u2026' : 'Send reminders (' + fmt(s.canRemind) + ')', 'line pl-remind', function () { sendLoop(p, 'remindInvites', 'remind', {}); }, remWhy || busy ? { disabled: true, title: remWhy } : null);
    var reason = sendWhy === remWhy ? sendWhy : [sendWhy, remWhy].filter(Boolean).join(' ');
    return h('div', { class: 'pl-toolbar' }, [
      h('div', { class: 'pl-toolbar-main' }, [add, send, remind, tip(T.remindTip)]),
      h('a', { class: 'btn gray small pl-export', href: API + '?portalId=' + encodeURIComponent(p.id) + '&export=csv', download: 'personal-links.csv', text: 'Export CSV' }),
      reason ? h('div', { class: 'pl-sub pl-why', 'data-state': 'send-reason', text: reason }) : null,
    ]);
  }
  function chips(s) {
    var defs = [['', 'All', s.people], ['notsent', 'Not sent', s.notSent], ['notordered', 'Not ordered yet', s.notOrdered], ['needs', 'Needs you', s.actionNeeded], ['ordered', 'Ordered', s.ordered]];
    return h('div', { class: 'pl-chips', role: 'group', 'aria-label': 'Filter recipients' }, defs.map(function (d) {
      var on_ = state.filter === d[0];
      var b = h('button', { type: 'button', class: 'pl-fchip' + (d[0] === 'needs' ? ' pl-fchip-amber' : '') + (on_ ? ' on' : ''), 'data-filter': d[0] || 'all', 'aria-pressed': on_ ? 'true' : 'false', text: d[1] + ' ' + fmt(d[2]) });
      return on(b, 'click', function () { state.filter = d[0]; state.offset = 0; openCampaign(state.id, true); });
    }));
  }
  function inviteCell(i) {
    var sent = i.emailSentAt ? 'Sent ' + shortDate(i.emailSentAt) : '';
    var rem = i.remindCount ? ' \u00b7 reminded ' + i.remindCount + 'x' : '';
    if (i.linkState === 'not_sent') return h('span', { class: 'pill ' + sc('Not sent'), text: 'Not sent' });
    if (i.linkState === 'failed') return h('span', { class: 'pill ' + sc('Send failed'), text: 'Send failed' });
    if (i.linkState === 'revoked') return h('span', { class: 'pl-sub', text: 'Link revoked' });
    if (i.linkState === 'expired') return h('span', { class: 'pl-sub', text: 'Link expired' });
    return h('span', { class: 'pl-sub', text: (sent || (i.redeemed ? 'Sent' : 'Sending\u2026')) + rem });
  }
  function rowActions(p, i) {
    var acts = [];
    var busy = state.busy ? { disabled: true } : null;
    if (!i.redeemed && i.linkState !== 'revoked' && p.status !== 'CLOSED') {
      var canMail = p.status === 'ACTIVE' && i.linkState !== 'expired' && !(state.data && state.data.mailConfigured === false);
      var again = i.linkState === 'sent' || i.linkState === 'sending';
      if (canMail) acts.push(btn(again ? 'Resend' : 'Send', 'gray small ' + (again ? 'pl-resend' : 'pl-send-one'), function () { resend(p, i); }, busy));
      acts.push(btn('Copy link', 'gray small pl-copy', function () { copyLink(p, i); }, busy));
      acts.push(btn('Replace e-mail', 'gray small pl-replace', function () { state.replacing = i.id; render(); }, busy));
      acts.push(btn('Revoke link', 'gray small pl-revoke', function () { revoke(p, i); }, busy));
    }
    if (i.word === 'Action needed' && canApprove() && i.order) {
      acts.push(btn('Approve', 'small pl-approve', function () { review(i.order.orderNo, 'approveOrder'); }, busy));
      acts.push(btn('Reject', 'gray small pl-reject', function () { review(i.order.orderNo, 'rejectOrder'); }, busy));
    }
    return h('div', { class: 'pl-acts' }, acts);
  }
  function shippedLoader(id) { return { csvHref: API + '?portalId=' + encodeURIComponent(id) + '&export=shipped', load: function () { return call('GET', API + '?portalId=' + encodeURIComponent(id) + '&shipped=1'); } }; }
  function peopleTable(p, s) {
    var d = state.detail;
    var rows = d.invites.map(function (i) {
      var order = i.order ? h('span', { class: 'pl-sub' }, [h('span', { class: 'order-no', text: i.order.orderNo }), (i.order.units ? ' \u00b7 ' + i.order.units + ' item' + (i.order.units === 1 ? '' : 's') : '') + (i.order.city || i.order.country ? ' \u00b7 ' + [i.order.city, i.order.country].filter(Boolean).join(', ') : ''), ' ',
        i.order.trackingNo || i.order.carrier ? (httpHref(i.order.trackingUrl)
          ? h('a', { href: i.order.trackingUrl, target: '_blank', rel: 'noopener noreferrer', text: [i.order.carrier, i.order.trackingNo].filter(Boolean).join(' ') })
          : h('span', { text: [i.order.carrier, i.order.trackingNo].filter(Boolean).join(' ') })) : null]) : null;
      var orderCell = i.redeemed || i.word === 'Closed' && i.order ? h('div', null, [chip(i.word), order ? h('div', null, order) : null]) : h('span', { class: 'pl-sub', text: '\u2014' });
      var main = h('tr', { 'data-person': i.id }, [
        h('td', null, [h('b', { text: i.name }), i.isTest ? h('span', { class: 'badge test', text: ' test' }) : null]), h('td', { class: 'pl-emailcell' }, h('span', { class: 'pl-email', title: i.email || '', text: i.email })), h('td', null, inviteCell(i)), h('td', { class: 'pl-status' }, orderCell), h('td', null, rowActions(p, i)),
      ]);
      if (state.replacing !== i.id) return [main];
      var input = h('input', { type: 'email', id: 'pl-replace-email', maxlength: '254', 'aria-label': 'New e-mail for ' + i.name, placeholder: 'new@address' });
      var go = btn('Replace and send a new link later', 'small pl-replace-go', function () { replaceEmail(p, i, input.value); });
      return [main, h('tr', { class: 'pl-replace-row' }, h('td', { colspan: 5 }, [h('span', { text: 'New e-mail for ' + i.name + ': ' }), input, ' ', go, ' ',
        btn('Never mind', 'gray small', function () { state.replacing = ''; render(); }), h('div', { class: 'pl-sub', text: 'The old link stops working and a new one is made. The recipient goes back to Not sent.' })]))];
    });
    var flat = [];
    rows.forEach(function (r) { r.forEach(function (x) { flat.push(x); }); });
    if (!flat.length) flat = [h('tr', null, h('td', { colspan: 5, class: 'pl-empty', text: state.q || state.filter ? 'No recipient matches.' : 'No recipients yet.' }))];
    var total = d.total, from = total ? state.offset + 1 : 0, to = Math.min(total, state.offset + PAGE);
    var search = h('input', { type: 'search', class: 'pl-search', placeholder: 'Search name or e-mail', 'aria-label': 'Search recipients', maxlength: '40', value: state.q });
    var timer = null;
    on(search, 'input', function () { if (timer) clearTimeout(timer); timer = setTimeout(function () { state.q = search.value; state.offset = 0; state.focusSearch = true; openCampaign(p.id, true); }, 300); });
    // The page is drawn again after a search: put the cursor back in the box once it is on the page.
    if (state.focusSearch) { state.focusSearch = false; Promise.resolve().then(function () { if (search.focus) search.focus(); }); }
    var pager = h('div', { class: 'pl-pager' }, [
      h('span', { class: 'pl-sub', text: total ? 'Showing ' + fmt(from) + '-' + fmt(to) + ' of ' + fmt(total) : 'No recipients' }),
      btn('Previous', 'gray small pl-prev', function () { state.offset = Math.max(0, state.offset - PAGE); openCampaign(p.id, true); }, state.offset === 0 ? { disabled: true } : null),
      btn('Next', 'gray small pl-next', function () { state.offset += PAGE; openCampaign(p.id, true); }, to >= total ? { disabled: true } : null),
    ]);
    return [h('div', { class: 'pl-row pl-filters' }, [chips(s), search]),
      h('table', { class: 'pl-table pl-people' }, [h('thead', null, h('tr', null, ['Name', 'E-mail', 'Invitation', 'Order', ''].map(function (t) { return h('th', { scope: 'col', text: t }); }))), h('tbody', null, flat)]), pager];
  }
  function approvals(p) {
    var list = pendingOf(p.id);
    if (!list.length || !canApprove()) return null;
    return h('div', { class: 'section' }, [h('h2', { text: 'Waiting for your approval' }), h('div', { class: 'body' }, list.map(function (o) {
      var sh = o.shipping || {};
      return h('div', { class: 'pl-approval', 'data-order': o.orderNo }, [
        h('div', null, [h('b', { class: 'order-no', text: o.orderNo }), ' ', h('span', { text: o.name || '' }), o.expiresAt ? h('span', { class: 'pl-sub', text: ' \u00b7 expires ' + ymd(o.expiresAt) }) : null]),
        h('div', { class: 'pl-sub', text: [sh.address1, sh.address2, sh.city, sh.state, sh.postalCode, sh.countryCode].filter(Boolean).join(', ') }),
        h('ul', null, (o.items || []).map(function (it) { return h('li', { text: n(it.qty) + ' \u00d7 ' + (it.name || 'Product') + [it.color, it.size].filter(Boolean).map(function (x, k) { return (k ? ' / ' : ' \u00b7 ') + x; }).join('') }); })),
        h('div', { class: 'footbar' }, [btn('Approve', 'small pl-approve', function () { review(o.orderNo, 'approveOrder'); }, state.busy ? { disabled: true } : null),
          btn('Reject and release stock', 'gray small pl-reject', function () { review(o.orderNo, 'rejectOrder'); }, state.busy ? { disabled: true } : null)]),
      ]);
    }))]);
  }
  function renderCampaign() {
    var p = state.detail && state.detail.portal;
    root.appendChild(crumb(T.title, p ? p.name : state.id, toList, { at: state.updatedAt, busy: state.loading, fn: function () { openCampaign(state.id, true); } }));
    if (!p) { root.appendChild(h('div', { class: 'info', 'data-state': 'loading', text: state.error || T.loading })); return; }
    var s = state.detail.summary || { people: 0, notSent: 0, waiting: 0, actionNeeded: 0, pendingCyndi: 0, shipped: 0, delivered: 0, closed: 0, ordered: 0, notOrdered: 0, canRemind: 0 };
    root.appendChild(h('div', { class: 'section' }, [h('h2', null, [p.name, ' ', h('span', { class: 'badge ' + String(p.status).toLowerCase() + ' pill ' + sc(T.status[p.status] || p.status), text: T.status[p.status] || p.status })]), h('div', { class: 'body' }, [
      h('div', { class: 'pl-sub', text: [p.endsOn ? T.deadline + ': ' + T.until(p.endsOn) + (p.ended ? ' (ended)' : '') : T.noDeadline, p.maxUnitsPerPerson ? 'Most ' + p.maxUnitsPerPerson + ' items per person' : '', p.requiresApproval ? 'You approve each order' : 'No approval step', p.signoff ? 'E-mail sign-off: ' + p.signoff : ''].filter(Boolean).join(' \u00b7 ') }),
      h('div', { class: 'footbar' }, stateButtons(p)),
      state.stateError ? h('div', { class: 'np-error', role: 'alert', text: state.stateError }) : null,
      closePanel(p), notice(), counters(s),
    ])]));
    put(approvals(p));
    // Order on the page: header and counters, approvals, Recipients, Stock check, Ordered items.
    var head = h('div', { class: 'pl-rechead' }, [h('h2', { text: 'Recipients' }),
      h('span', { class: 'pl-sub pl-headline', 'data-state': 'headline', text: fmt(s.people) + ' recipients \u00b7 ' + fmt(s.notSent) + ' not sent \u00b7 ' + fmt(s.notOrdered) + ' have not ordered yet' })]);
    root.appendChild(h('div', { class: 'section pl-recipients' }, h('div', { class: 'body' }, [head, toolbar(p, s), state.adding && p.status !== 'CLOSED' ? h('div', { class: 'pl-addpanel' }, peopleBlock(p)) : null].concat(peopleTable(p, s)))));
    put(stockCard(state.detail.stockCheck));
    if (state.detail.orderedItems && window.CyndiOrderedItems) put(window.CyndiOrderedItems.card(state.detail.orderedItems, API + '?portalId=' + encodeURIComponent(p.id) + '&export=items', shippedLoader(p.id)));
  }
  // ---------- actions ----------
  function changeStatus(to) {
    state.busy = 'status'; state.stateError = ''; render();
    post({ action: 'updatePortal', portalId: state.id, status: to }).then(function (x) {
      state.busy = '';
      if (!x.ok) {
        var det = x.data && x.data.details;
        state.stateError = errText(x, 'Could not change the campaign.') + (Array.isArray(det) && det.length ? '\nMissing a stock record: ' + det.map(function (d) { return [d.name, [d.colorName, d.size].filter(Boolean).join(' / ')].filter(Boolean).join(' '); }).join('; ') : '');
        render(); return;
      }
      say('The campaign is now ' + String(T.status[to] || to).toLowerCase() + '.', false);
      load(true).then(function () { openCampaign(state.id, true); });
    });
  }
  function clearTest() {
    state.busy = 'status'; render();
    post({ action: 'clearTestData', portalId: state.id }).then(function (x) {
      state.busy = ''; say(x.ok ? fmt(x.data.removedOrders) + ' test order(s) removed.' : errText(x, 'Could not clear the test data.'), !x.ok);
      load(true).then(function () { openCampaign(state.id, true); });
    });
  }
  // Closing runs 25 rejections per call: repeat while the server reports more waiting.
  function closeCampaign(p) {
    var reject = canApprove() && state.closeReject;
    state.busy = 'close'; render();
    var rejected = 0;
    function step(round) {
      return post({ action: 'closeCampaign', portalId: p.id, alsoRejectPending: reject }).then(function (x) {
        if (!x.ok) { state.busy = ''; state.closing = false; say(errText(x, 'Could not close the campaign.'), true); load(true).then(function () { openCampaign(p.id, true); }); return; }
        rejected += n(x.data.rejected);
        if (n(x.data.remaining) > 0 && n(x.data.rejected) > 0 && round < 200) return step(round + 1);
        state.busy = ''; state.closing = false;
        say('The campaign is closed.' + (reject ? ' ' + fmt(rejected) + ' waiting request(s) were rejected and their stock released.' : ''), false);
        load(true).then(function () { openCampaign(p.id, true); });
      });
    }
    step(0);
  }
  function sendLoop(p, action, busy, extra) {
    state.busy = busy; say('', false); render();
    var sent = 0, failed = 0, reason = '';
    function step(round) {
      return post(Object.assign({ action: action, portalId: p.id }, extra)).then(function (x) {
        if (!x.ok) { say(errText(x, 'Could not send.'), true); return; }
        sent += n(x.data.sent); failed += n(x.data.failed); reason = x.data.reason || reason;
        var stop = reason === 'not_configured' || reason === 'daily_limit' || reason === 'test_mode' || !(n(x.data.remaining) > 0) || !(n(x.data.sent) + n(x.data.failed)) || round >= 200;
        if (!stop) return step(round + 1);
        if (reason === 'not_configured') say('The mail service is not configured yet. Copy the links instead.', true);
        else if (reason === 'daily_limit') say(sent + ' sent. Today\'s mail limit was reached, try again tomorrow.', true);
        else if (reason === 'test_mode') say('Test mode: ' + sent + ' test e-mail(s) were sent to you only.', false);
        else say(sent + ' sent' + (failed ? ', ' + failed + ' failed' : '') + '.', failed > 0);
      });
    }
    return step(0).then(function () { state.busy = ''; return load(true); }).then(function () { return openCampaign(p.id, true); });
  }
  function one(p, body, okText, failText) {
    state.busy = 'row'; render();
    return post(body).then(function (x) {
      state.busy = '';
      say(x.ok ? okText : errText(x, failText), !x.ok);
      return load(true).then(function () { return openCampaign(p.id, true); });
    });
  }
  function resend(p, i) { return one(p, { action: 'resendInvite', portalId: p.id, inviteId: i.id }, 'The invitation was sent again.', 'Could not resend the invitation.'); }
  function revoke(p, i) {
    if (typeof window.confirm === 'function' && !window.confirm('Revoke the link of ' + i.name + '? It stops working at once.')) return Promise.resolve();
    return one(p, { action: 'revokeInvite', portalId: p.id, inviteId: i.id }, 'The link was revoked.', 'Could not revoke the link.');
  }
  function replaceEmail(p, i, value) {
    state.replacing = '';
    return one(p, { action: 'replaceInviteEmail', portalId: p.id, inviteId: i.id, email: String(value || '').trim() }, 'The e-mail was replaced. Send the new link when you are ready.', 'Could not replace the e-mail.');
  }
  function review(orderNo, action) {
    if (action === 'rejectOrder' && typeof window.confirm === 'function' && !window.confirm('Reject ' + orderNo + '? The reserved stock is released.')) return Promise.resolve();
    state.busy = 'row'; render();
    return post({ action: action, orderNo: orderNo }).then(function (x) {
      state.busy = '';
      say(x.ok ? (action === 'approveOrder' ? 'Approved. The order goes to Cyndi.' : 'Rejected. The stock was released.') : errText(x, 'Could not save the decision.'), !x.ok);
      return load(true).then(function () { return openCampaign(state.id, true); });
    });
  }
  function copyLink(p, i) {
    return post({ action: 'getInviteTokens', portalId: p.id }).then(function (x) {
      var inv = x.ok && x.data && (x.data.invites || []).filter(function (t) { return t.id === i.id; })[0];
      if (!inv) { say('The link could not be found.', true); render(); return; }
      var link = location.origin + '/redeem/?token=' + encodeURIComponent(inv.token);
      var nav = window.navigator;
      if (nav && nav.clipboard && nav.clipboard.writeText) nav.clipboard.writeText(link).then(function () { say('Link copied.', false); render(); }, function () { say('Copy failed.', true); render(); });
      else { say('Copying is not available in this browser.', true); render(); }
    });
  }
  // ---------- load and render ----------
  // Tab header (heading, one-line explanation, "+ New" button) is only for the list view; other views show a breadcrumb instead.
  function setHead(on) { var e = doc.getElementById('plHead'); if (e) e.classList[on ? 'remove' : 'add']('hidden'); }
  function crumb(first, last, back, reload) {
    var kids = [btn(first, 'req-crumb-link', back), h('span', { class: 'req-crumb-sep', 'aria-hidden': 'true', text: ' \u203a ' }), h('span', { class: 'req-crumb-last', 'aria-current': 'page', text: last })];
    if (reload) kids.push(btn(reload.busy ? '\u21bb Updating\u2026' : '\u21bb Updated ' + clock(reload.at), 'req-crumb-reload', reload.fn, { 'aria-label': 'Reload', 'data-reload': '1', disabled: !!reload.busy }));
    return h('nav', { class: 'req-crumb', 'aria-label': 'Breadcrumb', 'data-state': 'crumb' }, kids);
  }
  // Local time HH:MM of the last successful load.
  function clock(ms) { var d = new Date(ms || Date.now()); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  // One history entry per step away from the list, so the browser Back button returns to the list.
  function pushStep() { state.goTop = true;  try { if (window.history && window.history.pushState) window.history.pushState(null, '', window.location.href); } catch { /* the page still works */ } }
  if (typeof window.addEventListener === 'function') window.addEventListener('popstate', function () { if (state.mode !== 'list' && active()) { toList(); } });
  function toList() { state.goTop = true; state.mode = 'list'; state.detail = null; state.closing = false; state.replacing = ''; say('', false); render(); }
  function render() { keepView(renderNow); }
  // Redraws the whole root but keeps the reader where they were: the page scroll, the focused control and the root height (so the page does not shrink and clamp the scroll).
  // Real navigation (list, campaign, form, detail) sets goTop and then scrolls to the top of the tab content. Paging (Previous / Next) does not move the page at all.
  function focusSig() {
    var a = doc.activeElement;
    if (!a || !a.tagName || a === doc.body || typeof root.contains !== 'function' || !root.contains(a)) return null;
    return { tag: String(a.tagName).toLowerCase(), id: a.id || '', cls: a.className || '', txt: String(a.tagName).toUpperCase() === 'BUTTON' ? a.textContent : '' };
  }
  function focusBack(sig) {
    if (!sig) return;
    var all = root.querySelectorAll(sig.tag);
    for (var i = 0; i < all.length; i++) {
      var e = all[i];
      if (sig.id ? e.id === sig.id : (e.className === sig.cls && (!sig.txt || e.textContent === sig.txt))) { if (e.focus) e.focus({ preventScroll: true }); return; }
    }
  }
  function keepView(fn) {
    var y = window.pageYOffset || 0, hh = root.offsetHeight || 0, sig = focusSig(), top = state.goTop;
    state.goTop = false;
    if (hh && root.style) root.style.minHeight = hh + 'px';
    fn();
    focusBack(sig);
    var release = function () {
      if (root.style) root.style.minHeight = '';
      if (top) { if (root.scrollIntoView) root.scrollIntoView(); }
      else if ((window.pageYOffset || 0) !== y && typeof window.scrollTo === 'function') window.scrollTo(0, y);
    };
    if (typeof window.requestAnimationFrame === 'function' && hh) window.requestAnimationFrame(release); else release();
  }
  function renderNow() {
    clear(root);
    setHead(state.mode === 'list');
    if (state.error && !state.data) {
      root.appendChild(h('div', { class: 'info', role: 'alert', 'data-state': 'error' }, [state.error + ' ', btn('Try again', 'gray pl-retry', function () { load(true); })]));
      return;
    }
    if (!state.data) { root.appendChild(h('div', { class: 'info', 'data-state': 'loading', text: T.loading })); return; }
    if (state.mode === 'form') renderForm();
    else if (state.mode === 'campaign') renderCampaign();
    else renderList();
  }
  function load(force) {
    if (state.loading || (state.loaded && !force)) return Promise.resolve();
    state.loading = true; state.error = '';
    if (!state.data) render();
    return call('GET', API).then(function (x) {
      state.loading = false;
      if (x.status === 401) { location.replace(loginUrl()); return; }
      if (x.ok && x.data && Array.isArray(x.data.portals)) { state.data = x.data; state.loaded = true; state.error = ''; }
      else state.error = x.status === 403 ? T.noRight : T.loadFail;
      render();
    });
  }
  function openCampaign(id, keep) {
    if (!keep) state.goTop = true;
    if (!keep) { state.offset = 0; state.q = ''; state.filter = ''; state.adding = false; state.check = null; state.closing = false; state.replacing = ''; state.stateError = ''; }
    if (state.mode === 'list') pushStep();
    state.mode = 'campaign'; state.id = id; if (!keep) state.detail = null; state.loading = true; render();
    var qs = '?portalId=' + encodeURIComponent(id) + '&offset=' + state.offset + '&limit=' + PAGE + (state.q ? '&q=' + encodeURIComponent(state.q) : '') + (state.filter ? '&filter=' + encodeURIComponent(state.filter) : '');
    return call('GET', API + qs).then(function (x) {
      state.loading = false;
      if (x.status === 401) { location.replace(loginUrl()); return; }
      if (x.ok && x.data && x.data.portal) {
        state.detail = { portal: x.data.portal, invites: x.data.invites || [], total: n(x.data.invitesTotal), summary: x.data.summary, stockCheck: x.data.stockCheck, orderedItems: x.data.orderedItems };
        state.data = Object.assign({}, state.data, { pending: x.data.pending || [], portals: x.data.portals || state.data.portals, canApprove: x.data.canApprove, mailConfigured: x.data.mailConfigured });
        state.error = ''; state.updatedAt = Date.now();
      } else state.error = 'This campaign could not be loaded.';
      render();
    });
  }
  function active() { return view.classList && view.classList.contains('active'); }
  if (typeof MutationObserver === 'function') new MutationObserver(function () { if (active()) load(false); }).observe(view, { attributes: true, attributeFilter: ['class'] });
  var card = doc.getElementById('plNewBtn');
  if (card) on(card, 'click', function () { var go = function () { startForm(null); }; if (!state.loaded) load(true).then(go); else go(); if (root.scrollIntoView) root.scrollIntoView(); });
  if (active()) load(false);
  else render();
  root.setAttribute('data-ready', '1');
  window.CyndiPortalPersonalLinks = { load: load, render: render, state: state, open: openCampaign };
})();
