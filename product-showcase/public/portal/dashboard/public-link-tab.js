/*
 * Portal "Public link" (inside the Requisitions tab): one shared link, every request waits for the client's approval.
 *   GET  /api/portal/portals/                          -> { portals[], products[], countries[], canApprove, captchaConfigured }
 *   GET  /api/portal/portals/?portalId=                -> the same plus { portal (with openLink and items), counters }
 *   GET  /api/portal/portals/?portalId=&export=csv&kind=requests  -> the requests as a CSV file (no street, phone or postal code)
 *   GET  /api/portal/portals/?portalId=&export=items  -> the ordered items (product, colour, size by status) as a CSV file
 *   POST /api/portal/portals/ { action: createPortal | updatePortal | rotateOpenToken | closeCampaign | clearTestData |
 *                               listRequests | reviewBulk | approveOrder }
 * Needs redemption.manage for the campaign; the request list and the decisions need redemption.approve (without it only the counters show).
 * Rejections use a preset reason only (no free text). The server decides everything (company, rights, limits); hiding a button is a convenience.
 *
 * One mount function with its own state and the CSS prefix pu-, so the tab can move into another page later.
 * Plain script, no bundler. Server values go in with textContent / createTextNode / setAttribute only, never as markup. No inline handlers.
 */
(function () {
  'use strict';
  function loginUrl() { return typeof PortalNext === 'object' ? PortalNext.loginUrl() : '/portal/login/'; }
  var API = '/api/portal/portals/';
  var PAGE = 25;
  var BULK_MAX = 10;
  // All wording in one place (a second language is a text change).
  var T = {
    signoffLabel: 'E-mail sign-off (optional)', signoffHelp: 'Shown at the end of every e-mail of this campaign. Plain text, up to 80 characters, no links. Leave empty for no sign-off.',
    title: 'Public link', newCampaign: 'New public link campaign', refresh: 'Refresh', loading: 'Loading\u2026', back: 'Back to public links',
    none: 'No public links yet.', noRight: 'Your role cannot manage public links.', loadFail: 'Public links could not be loaded right now.',
    sub: 'One shared link. Anyone with it can ask; you approve each request before Cyndi ships.',
    status: { DRAFT: 'Draft', TEST: 'Test', ACTIVE: 'Live', PAUSED: 'Paused', CLOSED: 'Closed' },
    steps: ['Basics', 'Products and rules', 'Review'],
    words: ['Action needed', 'Pending Cyndi', 'Shipped', 'Delivered', 'Closed'],
    reasons: { OUT_OF_STOCK: 'Out of stock', NOT_ELIGIBLE: 'Not eligible', OVER_LIMIT: 'Over the limit', DUPLICATE: 'Duplicate request', OTHER: 'Other' },
    failures: { NOT_FOUND: 'not found', FORBIDDEN: 'not allowed', ALREADY_REVIEWED: 'already decided', ERROR: 'error' },
    states: { awaiting_approval: 'Waiting for your approval', preparing: 'Approved, preparing', shipped: 'Shipped', in_transit: 'In transit', delivered: 'Delivered', cancelled: 'Cancelled by requester', rejected: 'Not approved', expired: 'Expired' },
    holds: [3, 7, 14],
  };
  function mount(root, view) {
    var doc = root.ownerDocument || document;
    var state = {
      loaded: false, loading: false, data: null, error: '', mode: 'list', id: '', detail: null, form: null, formError: '', busy: '', message: '', messageErr: false,
      stateError: '', closing: false, reqs: { rows: [], total: 0, offset: 0, status: '', older: 0, q: '', loaded: false, loading: false, error: '' }, picked: {}, reason: '', summary: '', summaryErr: false,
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
    // A 400 TOO_LONG carries the server field name; show its message next to the field it belongs to (all three sit on step 1).
    var FIELD_KEY = { name: 'name', customTitle: 'title', customDescription: 'desc' };
    function fieldProblem(x) {
      var d = x && x.data;
      return d && d.code === 'TOO_LONG' && FIELD_KEY[d.field] ? { k: FIELD_KEY[d.field], msg: d.error } : null;
    }
    function errText(x, fallback) { return (x && (x.message || (x.data && x.data.error))) || fallback; }
    function say(text, err) { state.message = text || ''; state.messageErr = !!err; }
    function canApprove() { return !!(state.data && state.data.canApprove); }
    function campaigns() { return ((state.data && state.data.portals) || []).filter(function (p) { return p.type === 'OPEN_PORTAL'; }); }
    function put(el) { if (el) root.appendChild(el); }
    function notice() {
      return state.message ? h('div', { class: state.messageErr ? 'np-error' : 'info', role: state.messageErr ? 'alert' : 'status', 'data-state': 'message', text: state.message }) : null;
    }
    function sc(word) { return window.CyndiStatus ? window.CyndiStatus.statusClass(word) : 'st-idle'; }
    function tile(label) { return window.CyndiStatus ? window.CyndiStatus.tileClass(label) : ''; }
    function chip(word) {
      return h('span', { class: 'pill ' + sc(word) + (word === 'Action needed' ? ' pu-act' : ''), text: word });
    }
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    function endsText(p, c) {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(p.endsOn || ''));
      if (!m) return p.endsOn ? 'until ' + p.endsOn + (p.ended ? ' (ended)' : '') : 'no deadline';
      var day = (+m[3]) + ' ' + (MONTHS[+m[2] - 1] || m[2]) + (+m[1] === new Date().getUTCFullYear() ? '' : ' ' + m[1]);
      if (p.ended) return 'ended ' + day;
      var left = c && c.daysLeft != null ? n(c.daysLeft) : null;
      return 'ends ' + day + (left == null ? '' : ' (' + fmt(left) + (left === 1 ? ' day' : ' days') + ' left)');
    }
    function limitsText(p, c) {
      return [
        (p.maxUnitsPerOrder || 5) + ' per order', (p.holdDays || 7) + '-day hold',
        p.maxTotalUnits ? fmt(p.maxTotalUnits) + ' units in total' : 'no unit cap', p.maxTotalOrders ? fmt(p.maxTotalOrders) + ' orders in total' : 'no order cap',
        endsText(p, c),
      ].join(' \u00b7 ');
    }
    // ---------- list ----------
    function renderList() {
      put(notice());
      var cards = sortedCampaigns().map(campaignCard);
      if (!cards.length) cards = [h('div', { class: 'pu-empty', text: T.none })];
      root.appendChild(h('div', { class: 'pu-cards' }, cards));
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
      return [
        p.endsOn ? 'Ends ' + p.endsOn : 'No end date', (p.maxUnitsPerOrder || 5) + ' per order', (p.holdDays || 7) + '-day hold',
        p.maxTotalUnits ? fmt(p.maxTotalUnits) + ' unit cap' : 'no unit cap',
      ].join(' \u00b7 ');
    }
    function progressLine(p) {
      return 'Requests ' + fmt(p.requestCount) + ' \u00b7 Waiting ' + fmt(p.pendingCount) + ' \u00b7 With Cyndi ' + fmt(p.withCyndiCount) + ' \u00b7 Shipped ' + fmt(p.shippedCount) + ' \u00b7 Delivered ' + fmt(p.deliveredCount)
        + (p.maxTotalUnits ? ' \u00b7 Units used ' + fmt(p.unitsUsed) + ' of ' + fmt(p.maxTotalUnits) : '');
    }
    function campaignCard(p) {
      var closed = p.status === 'CLOSED';
      var acts = [];
      if (p.status === 'ACTIVE' && p.openLink) acts.push(btn('Copy link', 'line pu-copy', function () { copyLink(location.origin + p.openLink); }));
      var open = btn('Open', 'pu-open', function () { openCampaign(p.id); });
      open.setAttribute('data-campaign', p.id);
      acts.push(open);
      return h('div', { class: 'pu-card' + (closed ? ' pu-closed' : ''), 'data-campaign': p.id }, [
        h('div', { class: 'pu-card-main' }, [
          h('div', { class: 'pu-card-head' }, [h('b', { class: 'pu-card-name', text: p.name || p.id }), h('span', { class: 'pu-st pu-st-' + String(p.status || '').toLowerCase() + ' ' + sc(T.status[p.status] || p.status), text: T.status[p.status] || p.status })]),
          h('div', { class: 'pu-sub pu-card-set', text: settingsLine(p) }),
          h('div', { class: 'pu-card-prog', text: progressLine(p) }),
          n(p.pendingCount) > 0 ? h('div', { class: 'pu-card-chips' }, h('span', { class: 'pill st-action pu-chip pu-chip-wait', text: fmt(p.pendingCount) + ' waiting' })) : null,
        ]),
        h('div', { class: 'pu-card-acts' }, acts),
      ]);
    }
    // ---------- create / edit: three steps ----------
    function startForm(p) {
      var items = {};
      ((p && p.items) || []).forEach(function (it) { items[it.productId] = it.maxQty == null ? '' : String(it.maxQty); });
      state.form = {
        step: 0, id: p ? p.id : '', name: p ? p.name : '', title: p ? p.customTitle : '', desc: p ? p.customDescription : '', endsOn: p ? p.endsOn : '', note: p ? p.inviteNote : '', signoff: p ? p.signoff || '' : '',
        hold: p && p.holdDays ? String(p.holdDays) : '7', perOrder: p && p.maxUnitsPerOrder ? String(p.maxUnitsPerOrder) : '5',
        totalUnits: p && p.maxTotalUnits ? String(p.maxTotalUnits) : '', totalOrders: p && p.maxTotalOrders ? String(p.maxTotalOrders) : '',
        notify: p ? p.notifyOnRequest !== false : true, items: items, countries: (p && p.countries) || [],
      };
      state.formError = ''; state.fieldErr = null; if (state.mode === 'list') pushStep(); state.mode = 'form'; render();
    }
    function whole(v, min, max) { var s = String(v).trim(); return /^\d+$/.test(s) && Number(s) >= min && Number(s) <= max; }
    function checkStep(f, step) {
      if (step >= 0 && !f.name.trim()) return 'Enter a name for this public link.';
      if (step >= 1) {
        if (!Object.keys(f.items).length) return 'Choose at least one product.';
        if (!whole(f.perOrder, 1, 100)) return 'Items per order must be a whole number from 1 to 100.';
        if (String(f.totalUnits).trim() !== '' && !whole(f.totalUnits, 1, 1000000)) return 'Total units must be a whole number, or empty for no cap.';
        if (String(f.totalOrders).trim() !== '' && !whole(f.totalOrders, 1, 100000)) return 'Total orders must be a whole number, or empty for no cap.';
      }
      return '';
    }
    function formBody(f) {
      var items = Object.keys(f.items).map(function (id) { return { productId: id, maxQty: String(f.items[id]).trim() === '' ? null : Number(f.items[id]) }; });
      return {
        name: f.name.trim(), customTitle: f.title.trim(), customDescription: f.desc.trim(), endsAt: f.endsOn.trim() || null, inviteNote: f.note, signoff: f.signoff,
        holdDays: Number(f.hold), maxUnitsPerOrder: Number(f.perOrder), maxTotalUnits: String(f.totalUnits).trim() === '' ? null : Number(f.totalUnits),
        maxTotalOrders: String(f.totalOrders).trim() === '' ? null : Number(f.totalOrders), notifyOnRequest: !!f.notify,
        countries: f.countries.length ? f.countries : null, items: items,
      };
    }
    function stepper(f) {
      return h('ol', { class: 'pu-steps', 'aria-label': 'Steps' }, T.steps.map(function (label, i) {
        var cls = 'pu-step' + (i === f.step ? ' on' : i < f.step ? ' done' : '');
        return h('li', { class: cls, 'data-step': String(i), 'aria-current': i === f.step ? 'step' : null }, [h('span', { class: 'pu-stepno', text: String(i + 1) }), h('span', { text: label })]);
      }));
    }
    function field(label, control, extra, cls) {
      var k = control.getAttribute('data-k'), bad = state.fieldErr && state.fieldErr.k === k ? state.fieldErr.msg : '';
      if (bad) control.setAttribute('aria-invalid', 'true');
      return h('div', { class: 'field' + (cls ? ' ' + cls : '') }, [h('label', { for: 'pu-f-' + k, text: label }), control, bad ? h('small', { class: 'field-err', role: 'alert', text: bad }) : null, extra || null]);
    }
    function formStep0(f) {
      function text(k, v, max, type) { var c = h('input', { id: 'pu-f-' + k, 'data-k': k, type: type || 'text', maxlength: max ? String(max) : null, value: v || '' }); on(c, 'input', function () { f[k] = c.value; }); return c; }
      var note = h('textarea', { id: 'pu-f-note', 'data-k': 'note', maxlength: '300', value: f.note || '' });
      var left = h('small', { class: 'pu-sub' });
      function count() { left.textContent = (300 - note.value.length) + ' characters left. Plain text, no links.'; }
      on(note, 'input', function () { f.note = note.value; count(); }); count();
      var signoffIn = text('signoff', f.signoff, 80);
      return h('div', { class: 'cfg-grid' }, [
        field('Name (internal) *', text('name', f.name, 120)),
        field('Page title (shown to visitors)', text('title', f.title, 200)),
        field('Short text for visitors', text('desc', f.desc, 1000), null, 'full'),
        field('Deadline: the last day the link works', text('endsOn', f.endsOn, 10, 'date'), h('small', { class: 'pu-sub', text: 'Until the end of that day (UTC). Empty = no deadline.' })),
        field('Message on the page (optional)', note, left, 'full'),
        field(T.signoffLabel, signoffIn, h('small', { class: 'pu-sub', text: T.signoffHelp }), 'full'),
      ]);
    }
    function formStep1(f) {
      var data = state.data || {};
      var hold = h('select', { id: 'pu-f-hold', 'data-k': 'hold' }, T.holds.map(function (d) { var o = h('option', { value: String(d), text: d + ' days' }); o.selected = String(d) === f.hold; return o; }));
      on(hold, 'change', function () { f.hold = hold.value; });
      function num(k, v, ph) { var c = h('input', { id: 'pu-f-' + k, 'data-k': k, type: 'number', min: '1', placeholder: ph || '', value: v || '' }); on(c, 'input', function () { f[k] = c.value; }); return c; }
      var notify = h('input', { type: 'checkbox', id: 'pu-f-notify', 'data-k': 'notify' });
      notify.checked = !!f.notify; on(notify, 'change', function () { f.notify = notify.checked; });
      var sel = h('select', { id: 'pu-f-countries', 'data-k': 'countries', multiple: true, size: '5' }, (data.countries || []).map(function (c) {
        var o = h('option', { value: c.code, text: c.name }); o.selected = f.countries.indexOf(c.code) !== -1; return o;
      }));
      on(sel, 'change', function () { f.countries = Array.prototype.slice.call(sel.children || []).filter(function (o) { return o.selected; }).map(function (o) { return o.value; }); });
      var picker = h('div', { class: 'pu-products' }, (data.products || []).map(function (p) {
        var box = h('input', { type: 'checkbox', 'data-product': p.id, 'aria-label': 'Include ' + p.name });
        box.checked = Object.prototype.hasOwnProperty.call(f.items, p.id);
        var max = h('input', { type: 'number', min: '1', class: 'pu-max', 'data-max': p.id, placeholder: 'max per person', 'aria-label': 'Most per person of ' + p.name, value: f.items[p.id] || '' });
        on(box, 'change', function () { if (box.checked) f.items[p.id] = String(max.value || ''); else delete f.items[p.id]; });
        on(max, 'input', function () { if (box.checked) f.items[p.id] = String(max.value || ''); });
        return h('label', { class: 'pu-pick' }, [box, h('span', { class: 'pu-pname', text: p.name || p.id }), h('span', { class: 'pu-sub', text: p.sku || '' }), max]);
      }));
      if (!picker.children.length) picker.appendChild(h('div', { class: 'pu-empty', text: 'No products in your showcase yet.' }));
      return h('div', null, [
        h('div', { class: 'cfg-grid' }, [
          field('Hold time: how long a request waits for you', hold, h('small', { class: 'pu-sub', text: 'After that the request expires and the stock is released.' })),
          field('Most items per order *', num('perOrder', f.perOrder, '1 to 100'), h('small', { class: 'pu-sub', text: 'From 1 to 100.' })),
          field('Most items in total (optional)', num('totalUnits', f.totalUnits, 'e.g. 500'), h('small', { class: 'pu-sub', text: 'Empty = no cap on units.' })),
          field('Most orders in total (optional)', num('totalOrders', f.totalOrders, 'e.g. 200'), h('small', { class: 'pu-sub', text: 'Empty = no cap on orders.' })),
          field('Allowed countries (none selected = all)', sel),
          h('div', { class: 'field' }, [h('label', null, [notify, ' E-mail me when a request arrives'])]),
        ]),
        h('h3', { text: 'Products people can choose from' }), picker,
      ]);
    }
    function formStep2(f) {
      var body = formBody(f);
      var names = {};
      ((state.data && state.data.products) || []).forEach(function (p) { names[p.id] = p.name || p.id; });
      var rows = [
        ['Name', body.name], ['Deadline', body.endsAt || 'No deadline'], ['Hold time', body.holdDays + ' days'], ['Items per order', String(body.maxUnitsPerOrder)],
        ['Items in total', body.maxTotalUnits ? fmt(body.maxTotalUnits) : 'No cap'], ['Orders in total', body.maxTotalOrders ? fmt(body.maxTotalOrders) : 'No cap'],
        ['Countries', body.countries ? body.countries.join(', ') : 'All'], ['E-mail me on each request', body.notifyOnRequest ? 'Yes' : 'No'], ['E-mail sign-off', body.signoff || 'None'],
        ['Products', body.items.map(function (it) { return (names[it.productId] || it.productId) + (it.maxQty ? ' (max ' + it.maxQty + ')' : ''); }).join(', ')],
      ];
      return h('div', null, [
        h('dl', { class: 'pu-review' }, rows.map(function (r) { return h('div', { class: 'pu-review-row' }, [h('dt', { text: r[0] }), h('dd', { text: r[1] })]); })),
        h('p', { class: 'pu-sub', text: 'The link starts as a draft. A public link needs the bot check (Turnstile) set up before it can go live.' }),
      ]);
    }
    function renderForm() {
      var f = state.form;
      var last = f.step === 2;
      var next = btn(last ? (state.busy === 'save' ? 'Saving\u2026' : 'Save public link') : 'Next', last ? 'pu-save' : 'pu-next', function () {
        state.fieldErr = null;
        var bad = checkStep(f, f.step);
        if (bad) { state.formError = bad; render(); return; }
        state.formError = '';
        var over = [['name', 'Name', 120], ['title', 'Page title', 200], ['desc', 'Short text', 1000]].filter(function (r) { return String(f[r[0]] || '').trim().length > r[2]; })[0];
        if (over) { f.step = 0; state.fieldErr = { k: over[0], msg: over[1] + ': at most ' + over[2] + ' characters (you entered ' + String(f[over[0]]).trim().length + ').' }; render(); return; }
        if (!last) { f.step += 1; render(); return; }
        var body = formBody(f);
        state.busy = 'save'; render();
        var req = f.id ? Object.assign({ action: 'updatePortal', portalId: f.id }, body) : Object.assign({ action: 'createPortal', type: 'OPEN_PORTAL' }, body);
        post(req).then(function (x) {
          state.busy = '';
          if (x.status === 401) { location.replace(loginUrl()); return; }
          var fp = !x.ok && fieldProblem(x);
          if (fp) { f.step = 0; state.fieldErr = fp; state.formError = ''; render(); return; }
          if (!x.ok) { state.formError = errText(x, 'Could not save the public link.'); render(); return; }
          var id = f.id || (x.data && x.data.portalId);
          say('Public link saved.', false);
          load(true).then(function () { if (id) openCampaign(id); });
        });
      }, state.busy ? { disabled: true } : null);
      var prev = f.step > 0 ? btn('Back', 'gray pu-prev', function () { f.step -= 1; state.formError = ''; render(); }) : null;
      root.appendChild(h('div', { class: 'pu-bar' }, btn(T.back, 'gray pu-back', function () { state.mode = f.id ? 'campaign' : 'list'; state.formError = ''; render(); })));
      root.appendChild(h('div', { class: 'section' }, [h('h2', { text: f.id ? 'Edit public link' : T.newCampaign }), h('div', { class: 'body' }, [
        stepper(f), f.step === 0 ? formStep0(f) : f.step === 1 ? formStep1(f) : formStep2(f),
        state.formError ? h('div', { class: 'np-error', role: 'alert', text: state.formError }) : null,
        h('div', { class: 'footbar' }, [prev, next]),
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
        out.push(btn('Edit', 'gray small pu-edit', function () { startForm(p); }));
        out.push(btn('Rotate link', 'gray small pu-rotate', rotate, state.busy ? { disabled: true } : null));
        out.push(btn('Close public link', 'gray small pu-close', function () { state.closing = true; render(); }));
      }
      return out;
    }
    function linkBox(p) {
      if (p.status === 'CLOSED' || !p.openLink) return null;
      var url = location.origin + p.openLink;
      return h('div', { class: 'pu-linkbox' }, [h('code', { class: 'pu-link', text: url }), btn('Copy link', 'line small pu-copy', function () { copyLink(url); })]);
    }
    // ---------- QR code of the link ----------
    // Built in the browser from the exact link shown (vendor/qrcode.js, MIT). The link is never sent to any other service.
    var QR_QUIET = 4;
    var QR_NOTES = { DRAFT: 'Draft: the link is not live yet', TEST: 'Test: scanning opens the test page', PAUSED: 'Paused: scanning shows a paused page' };
    function qrMatrix(url) {
      var Q = window.qrcode;
      if (typeof Q !== 'function') return null;
      try {
        var q = Q(0, 'M');
        q.addData(url); q.make();
        var size = q.getModuleCount(), rows = [];
        for (var r = 0; r < size; r++) { var row = []; for (var c = 0; c < size; c++) row.push(!!q.isDark(r, c)); rows.push(row); }
        return { size: size, rows: rows };
      } catch { return null; }
    }
    // One path with a horizontal run per line of dark modules, shifted by the quiet zone.
    function qrPath(m) {
      var d = [];
      for (var r = 0; r < m.size; r++) {
        var c = 0;
        while (c < m.size) {
          if (!m.rows[r][c]) { c++; continue; }
          var s = c;
          while (c < m.size && m.rows[r][c]) c++;
          d.push('M' + (s + QR_QUIET) + ' ' + (r + QR_QUIET) + 'h' + (c - s) + 'v1h-' + (c - s) + 'z');
        }
      }
      return d.join('');
    }
    var SVG_NS = 'http://www.w3.org/2000/svg';
    function svgEl(tag, attrs) {
      var el = doc.createElementNS ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
      Object.keys(attrs).forEach(function (k) { el.setAttribute(k, String(attrs[k])); });
      return el;
    }
    function qrSvgNode(m, px) {
      var t = m.size + 2 * QR_QUIET;
      var svg = svgEl('svg', { xmlns: SVG_NS, viewBox: '0 0 ' + t + ' ' + t, width: px, height: px, role: 'img', 'aria-label': 'QR code of the public link', 'shape-rendering': 'crispEdges', class: 'pu-qr-svg' });
      svg.appendChild(svgEl('rect', { width: t, height: t, fill: '#fff' }));
      svg.appendChild(svgEl('path', { d: qrPath(m), fill: '#000' }));
      return svg;
    }
    function qrSvgText(m) {
      var t = m.size + 2 * QR_QUIET;
      return '<svg xmlns="' + SVG_NS + '" viewBox="0 0 ' + t + ' ' + t + '" width="' + t * 8 + '" height="' + t * 8 + '" shape-rendering="crispEdges"><rect width="' + t + '" height="' + t + '" fill="#fff"/><path d="' + qrPath(m) + '" fill="#000"/></svg>';
    }
    function qrSlug(name) { return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'campaign'; }
    function saveBlob(blob, name) {
      var U = window.URL;
      if (!blob || !U || typeof U.createObjectURL !== 'function') { say('Download is not available in this browser.', true); render(); return; }
      var href = U.createObjectURL(blob);
      var a = doc.createElement('a');
      a.setAttribute('href', href); a.setAttribute('download', name);
      (doc.body || root).appendChild(a);
      if (typeof a.click === 'function') a.click();
      if (a.parentNode) a.parentNode.removeChild(a);
      setTimeout(function () { if (typeof U.revokeObjectURL === 'function') U.revokeObjectURL(href); }, 1000);
    }
    function qrDownloadSvg(m, name) { saveBlob(new window.Blob([qrSvgText(m)], { type: 'image/svg+xml' }), name + '.svg'); }
    // PNG: the modules are drawn straight on a canvas (about 1024 px), so nothing is loaded from anywhere.
    function qrDownloadPng(m, name) {
      var t = m.size + 2 * QR_QUIET, cell = Math.max(1, Math.floor(1024 / t));
      var cv = doc.createElement('canvas');
      cv.width = cell * t; cv.height = cell * t;
      var g = typeof cv.getContext === 'function' ? cv.getContext('2d') : null;
      if (!g || typeof cv.toBlob !== 'function') { say('PNG download is not available in this browser.', true); render(); return; }
      g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
      g.fillStyle = '#000';
      for (var r = 0; r < m.size; r++) for (var c = 0; c < m.size; c++) if (m.rows[r][c]) g.fillRect((c + QR_QUIET) * cell, (r + QR_QUIET) * cell, cell, cell);
      cv.toBlob(function (blob) { saveBlob(blob, name + '.png'); }, 'image/png');
    }
    // Shown for a link that exists. Draft, test and paused links are greyed with what scanning does; a closed link has no QR code.
    function qrBlock(p) {
      if (p.status === 'CLOSED' || !p.openLink) return null;
      var url = location.origin + p.openLink;
      var m = qrMatrix(url);
      if (!m) return null;
      var name = 'public-link-' + qrSlug(p.name);
      var note = QR_NOTES[p.status];
      return h('div', { class: 'pu-qr' + (p.status === 'ACTIVE' ? '' : ' pu-qr-off'), 'data-qr': p.status, 'data-qr-link': url }, [
        qrSvgNode(m, 100),
        h('div', { class: 'pu-qr-side' }, [
        h('div', { class: 'pu-sub pu-qr-hint', text: 'Scan to open the request page.' }),
        note ? h('div', { class: 'pu-sub pu-qr-note', 'data-qr-note': '1', text: note }) : null,
        h('div', { class: 'pu-qr-dl' }, [
          btn('Download PNG', 'pu-qr-btn pu-qr-png', function () { qrDownloadPng(m, name); }),
          btn('Download SVG', 'pu-qr-btn pu-qr-svg-dl', function () { qrDownloadSvg(m, name); }),
        ]),
        ]),
      ]);
    }
    function counters(c) {
      if (!c) return null;
      var items = [['Received', fmt(c.received)], ['Action needed', fmt(c.actionNeeded)], ['Pending Cyndi', fmt(c.pendingCyndi)], ['Shipped', fmt(c.shipped)], ['Delivered', fmt(c.delivered)], ['Closed', fmt(c.closed)],
        ['Units used', fmt(c.unitsUsed) + (c.maxTotalUnits ? ' of ' + fmt(c.maxTotalUnits) : '')], ['Orders used', fmt(c.ordersUsed) + (c.maxTotalOrders ? ' of ' + fmt(c.maxTotalOrders) : '')]];
      var split = n(c.closed) ? h('div', { class: 'pu-sub', 'data-closed-split': '1', text: 'Closed: ' + fmt(c.notApproved) + ' not approved, ' + fmt(c.expired) + ' expired, ' + fmt(c.cancelled) + ' cancelled by the requester' }) : null;
      return h('div', null, [h('div', { class: 'pu-counters' }, items.map(function (i) { return h('div', { class: 'pu-counter' + (tile(i[0]) ? ' st-tile ' + tile(i[0]) : ''), 'data-counter': i[0] }, [h('b', { text: i[1] }), h('span', { text: i[0] })]); })), split]);
    }
    function closePanel(p) {
      if (!state.closing) return null;
      return h('div', { class: 'pu-closebox', role: 'group', 'aria-label': 'Close public link' }, [
        h('p', { text: 'New visitors will see that the offer has ended. Requests that are already waiting stay in your list and expire normally. A closed link cannot be reopened.' }),
        h('div', { class: 'footbar' }, [
          btn(state.busy === 'close' ? 'Closing\u2026' : 'Close public link', 'pu-close-go', function () { closeCampaign(p); }, state.busy ? { disabled: true } : null),
          btn('Keep it open', 'gray', function () { state.closing = false; render(); }),
        ]),
      ]);
    }
    function trackingLine(r) {
      var label = [r.carrier, r.trackingNo].filter(Boolean).join(' ');
      if (!label) return null;
      return /^https?:\/\//i.test(r.trackingUrl || '') ? h('a', { href: r.trackingUrl, target: '_blank', rel: 'noopener noreferrer', text: label }) : h('span', { text: label });
    }
    function requestRow(r) {
      var sh = r.shipping || {};
      var waiting = r.state === 'awaiting_approval';
      var pick = null;
      if (canApprove() && waiting) {
        pick = h('input', { type: 'checkbox', class: 'pu-tick', 'data-pick': r.orderNo, 'aria-label': 'Select ' + r.orderNo });
        pick.checked = !!state.picked[r.orderNo];
        on(pick, 'change', function () { if (pick.checked) state.picked[r.orderNo] = true; else delete state.picked[r.orderNo]; render(); });
      }
      var items = (r.items || []).map(function (it) { return n(it.qty) + ' \u00d7 ' + (it.name || 'Product') + [it.color, it.size].filter(Boolean).map(function (x, k) { return (k ? ' / ' : ' \u00b7 ') + x; }).join(''); }).join('; ');
      var where = waiting ? [sh.address1, sh.address2, sh.city, sh.state, sh.postalCode, sh.countryCode].filter(Boolean).join(', ') : [sh.city, sh.countryCode].filter(Boolean).join(', ');
      var acts = [];
      if (canApprove() && waiting) {
        var dis = state.busy ? { disabled: true } : null;
        acts.push(btn('Approve', 'small pu-approve', function () { decide([r.orderNo], 'APPROVE'); }, dis));
        acts.push(btn('Reject', 'gray small pu-reject', function () { decide([r.orderNo], 'REJECT'); }, dis));
      }
      return h('tr', { 'data-order': r.orderNo }, [
        h('td', null, pick), h('td', { class: 'pu-req' }, [h('b', { class: 'order-no', text: r.orderNo }), h('div', { class: 'pu-sub' }, [h('span', { class: 'pu-nw', text: ymd(r.created) }), r.expiresAt && waiting ? ' ' : null, r.expiresAt && waiting ? h('span', { class: 'pu-nw', text: 'expires ' + ymd(r.expiresAt) }) : null])]),
        h('td', null, [h('b', { text: r.name || '' }), h('div', { class: 'pu-sub pu-email', title: r.email || '', text: r.email || '' })]),
        h('td', { class: 'pu-status' }, [chip(r.statusWord), h('div', { class: 'pu-sub', text: T.states[r.state] || r.state || '' })]),
        h('td', { class: 'pu-sub', text: items + (n(r.itemCount) ? ' (' + n(r.itemCount) + ' item' + (n(r.itemCount) === 1 ? '' : 's') + ')' : '') }), h('td', { class: 'pu-sub' }, [h('div', { text: where }), trackingLine(r)]), h('td', null, h('div', { class: 'pu-acts' }, acts)),
      ]);
    }
    function requestsBlock(p) {
      if (!canApprove()) return h('div', { class: 'pu-sub', 'data-state': 'no-approve', text: 'Your role can follow the numbers but cannot see or decide requests (it needs the approve right).' });
      var q = state.reqs;
      var statusSel = h('select', { class: 'pu-filter-status', 'aria-label': 'Status' }, [h('option', { value: '', text: 'All statuses' })].concat(T.words.map(function (w) { return h('option', { value: w, text: w }); })));
      statusSel.value = q.status; on(statusSel, 'change', function () { q.status = statusSel.value; q.offset = 0; state.picked = {}; loadRequests(p.id); });
      var olderSel = h('select', { class: 'pu-filter-older', 'aria-label': 'Age' }, [['0', 'Any age'], ['3', 'Waiting 3+ days'], ['7', 'Waiting 7+ days']].map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
      olderSel.value = String(q.older); on(olderSel, 'change', function () { q.older = n(olderSel.value); q.offset = 0; state.picked = {}; loadRequests(p.id); });
      var search = h('input', { type: 'search', class: 'pu-search', placeholder: 'Search name, e-mail or order', 'aria-label': 'Search requests', maxlength: '80', value: q.q });
      var timer = null;
      on(search, 'input', function () { if (timer) clearTimeout(timer); timer = setTimeout(function () { q.q = search.value; q.offset = 0; state.picked = {}; state.focusSearch = true; loadRequests(p.id); }, 300); });
      if (state.focusSearch) { state.focusSearch = false; Promise.resolve().then(function () { if (search.focus) search.focus(); }); }
      var picked = Object.keys(state.picked);
      var reasonSel = h('select', { class: 'pu-reason', 'aria-label': 'Reason for rejecting' }, [h('option', { value: '', text: 'Reason for rejecting\u2026' })].concat(Object.keys(T.reasons).map(function (k) { return h('option', { value: k, text: T.reasons[k] }); })));
      reasonSel.value = state.reason; on(reasonSel, 'change', function () { state.reason = reasonSel.value; });
      var off = state.busy || !picked.length ? { disabled: true } : null;
      var bulk = h('div', { class: 'pu-row pu-bulk' }, [
        h('span', { class: 'pu-sub', 'data-picked': '1', text: picked.length ? picked.length + ' selected' : 'Tick requests to decide several at once' }),
        btn('Approve selected', 'small pu-bulk-approve', function () { decide(picked, 'APPROVE'); }, off),
        btn('Reject selected', 'gray small pu-bulk-reject', function () { decide(picked, 'REJECT'); }, off), reasonSel,
      ]);
      var rows = q.rows.map(requestRow);
      if (!rows.length) rows = [h('tr', null, h('td', { colspan: 7, class: 'pu-empty', text: q.loading ? T.loading : q.error || (q.status || q.q || q.older ? 'No request matches.' : 'No requests yet.') }))];
      var all = h('input', { type: 'checkbox', class: 'pu-tick-all', 'aria-label': 'Select all waiting requests on this page' });
      var waitingRows = q.rows.filter(function (r) { return r.state === 'awaiting_approval'; });
      all.checked = waitingRows.length > 0 && waitingRows.every(function (r) { return state.picked[r.orderNo]; });
      on(all, 'change', function () { waitingRows.forEach(function (r) { if (all.checked) state.picked[r.orderNo] = true; else delete state.picked[r.orderNo]; }); render(); });
      var from = q.total ? q.offset + 1 : 0, to = Math.min(q.total, q.offset + PAGE);
      var pager = h('div', { class: 'pu-pager' }, [
        btn('Previous', 'gray small pu-prev-page', function () { q.offset = Math.max(0, q.offset - PAGE); loadRequests(p.id); }, q.offset === 0 ? { disabled: true } : null),
        h('span', { class: 'pu-sub', text: q.total ? 'Showing ' + fmt(from) + ' to ' + fmt(to) + ' of ' + fmt(q.total) : 'No requests' }),
        btn('Next', 'gray small pu-next-page', function () { q.offset += PAGE; loadRequests(p.id); }, to >= q.total ? { disabled: true } : null),
      ]);
      return h('div', null, [
        h('h3', { text: 'Requests' }),
        h('div', { class: 'pu-row' }, [search, statusSel, olderSel, h('a', { class: 'btn gray small pu-export', href: API + '?portalId=' + encodeURIComponent(p.id) + '&export=csv&kind=requests', download: 'public-link-requests.csv', text: 'Export CSV' })]),
        bulk,
        state.summary ? h('div', { class: state.summaryErr ? 'np-error' : 'info', role: 'status', 'data-state': 'summary', text: state.summary }) : null,
        h('table', { class: 'pu-table pu-requests' }, [h('thead', null, h('tr', null, [h('th', null, all)].concat(['Request', 'Requester', 'Status', 'Items', 'Ship to', ''].map(function (t) { return h('th', { scope: 'col', text: t }); })))), h('tbody', null, rows)]),
        pager,
      ]);
    }
    function renderCampaign() {
      var p = state.detail && state.detail.portal;
      root.appendChild(crumb(T.title, p ? p.name : state.id, toList, { at: state.updatedAt, busy: state.loading, fn: function () { openCampaign(state.id, true); } }));
      if (!p) { root.appendChild(h('div', { class: 'info', 'data-state': 'loading', text: state.error || T.loading })); return; }
      var captchaOff = state.data && state.data.captchaConfigured === false && (p.status === 'DRAFT' || p.status === 'TEST' || p.status === 'PAUSED');
      root.appendChild(h('div', { class: 'section' }, [h('h2', null, [p.name, ' ', h('span', { class: 'badge ' + String(p.status).toLowerCase() + ' pill ' + sc(T.status[p.status] || p.status), text: T.status[p.status] || p.status })]), h('div', { class: 'body' }, [
        h('div', { class: 'pu-top' }, [h('div', { class: 'pu-top-main' }, [
          h('div', { class: 'pu-sub pu-limits', text: limitsText(p, state.detail.counters) + (p.notifyOnRequest === false ? '' : ' \u00b7 e-mail on each request') + (p.signoff ? ' \u00b7 e-mail sign-off: ' + p.signoff : '') }),
          linkBox(p),
          captchaOff ? h('div', { class: 'pu-sub', 'data-state': 'captcha', text: 'The bot check (Turnstile) is not set up yet, so this link cannot go live. Ask Cyndi to finish the setup.' }) : null,
          h('div', { class: 'footbar' }, stateButtons(p)),
          p.status !== 'CLOSED' && p.openLink ? h('div', { class: 'pu-sub pu-rotate-note', text: 'Old QR codes stop working after Rotate link.' }) : null,
          state.stateError ? h('div', { class: 'np-error', role: 'alert', text: state.stateError }) : null,
          closePanel(p)]), qrBlock(p)]),
        notice(), counters(state.detail.counters),
      ])]));
      root.appendChild(h('div', { class: 'section' }, h('div', { class: 'body' }, requestsBlock(p))));
      if (state.detail.orderedItems && window.CyndiOrderedItems) root.appendChild(window.CyndiOrderedItems.card(state.detail.orderedItems, API + '?portalId=' + encodeURIComponent(p.id) + '&export=items', { csvHref: API + '?portalId=' + encodeURIComponent(p.id) + '&export=shipped', load: function () { return call('GET', API + '?portalId=' + encodeURIComponent(p.id) + '&shipped=1'); } }));
    }
    // ---------- actions ----------
    function refreshCampaign() { return load(true).then(function () { return openCampaign(state.id, true); }); }
    function changeStatus(to) {
      state.busy = 'status'; state.stateError = ''; render();
      post({ action: 'updatePortal', portalId: state.id, status: to }).then(function (x) {
        state.busy = '';
        if (!x.ok) {
          var det = x.data && x.data.details;
          state.stateError = errText(x, 'Could not change the public link.') + (Array.isArray(det) && det.length ? '\nMissing a stock record: ' + det.map(function (d) { return [d.name, [d.colorName, d.size].filter(Boolean).join(' / ')].filter(Boolean).join(' '); }).join('; ') : '');
          render(); return;
        }
        say('The public link is now ' + String(T.status[to] || to).toLowerCase() + '.', false);
        refreshCampaign();
      });
    }
    function clearTest() {
      state.busy = 'status'; render();
      post({ action: 'clearTestData', portalId: state.id }).then(function (x) {
        state.busy = ''; say(x.ok ? fmt(x.data.removedOrders) + ' test order(s) removed.' : errText(x, 'Could not clear the test data.'), !x.ok);
        refreshCampaign();
      });
    }
    function rotate() {
      if (typeof window.confirm === 'function' && !window.confirm('Create a new link? The current link and its QR code stop working at once and must be shared again.')) return Promise.resolve();
      state.busy = 'status'; render();
      return post({ action: 'rotateOpenToken', portalId: state.id }).then(function (x) {
        state.busy = ''; say(x.ok ? 'New link created. The old link and old QR codes no longer work.' : errText(x, 'Could not create a new link.'), !x.ok);
        return refreshCampaign();
      });
    }
    function closeCampaign(p) {
      state.busy = 'close'; render();
      post({ action: 'closeCampaign', portalId: p.id, alsoRejectPending: false }).then(function (x) {
        state.busy = ''; state.closing = false;
        say(x.ok ? 'The public link is closed. Requests that were waiting stay in your list.' : errText(x, 'Could not close the public link.'), !x.ok);
        refreshCampaign();
      });
    }
    function copyLink(url) {
      var nav = window.navigator;
      if (nav && nav.clipboard && nav.clipboard.writeText) nav.clipboard.writeText(url).then(function () { say('Link copied.', false); render(); }, function () { say('Copy failed.', true); render(); });
      else { say('Copying is not available in this browser.', true); render(); }
    }
    // Decisions go out in groups of BULK_MAX; every group is guarded row by row on the server, so one failure never undoes the others.
    function decide(orderNos, decision) {
      if (!orderNos.length) return Promise.resolve();
      if (decision === 'REJECT' && !state.reason) { state.summary = 'Choose a reason first. The requester gets it in the e-mail.'; state.summaryErr = true; render(); return Promise.resolve(); }
      if (decision === 'REJECT' && typeof window.confirm === 'function' && !window.confirm('Reject ' + orderNos.length + ' request(s)? The reserved stock is released.')) return Promise.resolve();
      state.busy = 'review'; state.summary = ''; render();
      var done = 0, failed = {}, failCount = 0, groups = [];
      for (var i = 0; i < orderNos.length; i += BULK_MAX) groups.push(orderNos.slice(i, i + BULK_MAX));
      function step(k) {
        if (k >= groups.length) return Promise.resolve();
        return post({ action: 'reviewBulk', orderNos: groups[k], decision: decision, reason: decision === 'REJECT' ? state.reason : undefined }).then(function (x) {
          if (!x.ok) { failCount += groups[k].length; var code = x.status === 403 ? 'FORBIDDEN' : 'ERROR'; failed[code] = (failed[code] || 0) + groups[k].length; return step(k + 1); }
          done += n(x.data.approved) + n(x.data.rejected);
          (x.data.failed || []).forEach(function (f) { failCount += 1; failed[f.code] = (failed[f.code] || 0) + 1; });
          return step(k + 1);
        });
      }
      return step(0).then(function () {
        state.busy = ''; state.picked = {};
        var why = Object.keys(failed).map(function (c) { return failed[c] + ' ' + (T.failures[c] || 'error'); }).join(', ');
        state.summary = done + ' ' + (decision === 'APPROVE' ? 'approved' : 'rejected') + ', ' + failCount + ' failed' + (why ? ' (' + why + ')' : '') + '.';
        state.summaryErr = failCount > 0;
        return refreshCampaign();
      });
    }
    // ---------- load and render ----------
    // Tab header (heading, one-line explanation, "+ New" button) is only for the list view; other views show a breadcrumb instead.
    function setHead(on) { var e = doc.getElementById('puHead'); if (e) e.classList[on ? 'remove' : 'add']('hidden'); }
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
    function toList() { state.goTop = true; state.mode = 'list'; state.detail = null; state.closing = false; say('', false); state.summary = ''; render(); }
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
        root.appendChild(h('div', { class: 'info', role: 'alert', 'data-state': 'error' }, [state.error + ' ', btn('Try again', 'gray pu-retry', function () { load(true); })]));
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
    function loadRequests(id) {
      var q = state.reqs;
      if (!canApprove()) { q.rows = []; q.total = 0; render(); return Promise.resolve(); }
      q.loading = true; q.error = ''; render();
      var body = { action: 'listRequests', portalId: id, offset: q.offset, limit: PAGE };
      if (q.status) body.status = q.status;
      if (q.older) body.olderThanDays = q.older;
      if (q.q) body.q = q.q;
      return post(body).then(function (x) {
        q.loading = false;
        if (x.ok && x.data && Array.isArray(x.data.requests)) { q.rows = x.data.requests; q.total = n(x.data.total); q.error = ''; }
        else { q.rows = []; q.total = 0; q.error = errText(x, 'The requests could not be loaded.'); }
        render();
      });
    }
    function openCampaign(id, keep) {
      if (!keep) state.goTop = true;
      if (!keep) { state.closing = false; state.stateError = ''; state.picked = {}; state.summary = ''; state.reqs = { rows: [], total: 0, offset: 0, status: '', older: 0, q: '', loaded: false, loading: false, error: '' }; }
      if (state.mode === 'list') pushStep();
      state.mode = 'campaign'; state.id = id; if (!keep) state.detail = null; state.loading = true; render();
      return call('GET', API + '?portalId=' + encodeURIComponent(id)).then(function (x) {
        state.loading = false;
        if (x.status === 401) { location.replace(loginUrl()); return; }
        if (x.ok && x.data && x.data.portal) {
          state.detail = { portal: x.data.portal, counters: x.data.counters, orderedItems: x.data.orderedItems };
          state.data = Object.assign({}, state.data, { portals: x.data.portals || state.data.portals, canApprove: x.data.canApprove, captchaConfigured: x.data.captchaConfigured });
          state.error = ''; state.updatedAt = Date.now();
          return loadRequests(id);
        }
        state.error = 'This public link could not be loaded.';
        render();
      });
    }
    function active() { return !view || (view.classList && view.classList.contains('active')); }
    if (view && typeof MutationObserver === 'function') new MutationObserver(function () { if (active()) load(false); }).observe(view, { attributes: true, attributeFilter: ['class'] });
    var card = doc.getElementById('puNewBtn');
    if (card) on(card, 'click', function () { var go = function () { startForm(null); }; if (!state.loaded) load(true).then(go); else go(); if (root.scrollIntoView) root.scrollIntoView(); });
    if (active()) load(false);
    else render();
    root.setAttribute('data-ready', '1');
    return { load: load, render: render, state: state, open: openCampaign };
  }
  var root = document.getElementById('puRoot');
  var view = document.getElementById('view-portals');
  window.CyndiPublicLinkTab = { mount: mount };
  if (root && view) window.CyndiPortalPublicLink = mount(root, view);
})();
