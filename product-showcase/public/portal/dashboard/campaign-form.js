/*
 * Portal campaign create / edit form, shared by the Public link tab (public-link-tab.js) and the Personal links tab (personal-links-tab.js).
 *   window.CyndiCampaignForm.create({ kind: 'public' | 'personal', prefix: 'pu' | 'pl', edit, statusWord, values, products, countries, loadStock, onSave, onCancel }) -> controller
 *   controller: { el, body(), dirty(), cancel(), setBusy(bool), setError(text), fieldError(key, text), setStock(rows) }
 * Three steps (Basics, Products and rules, Review) with the same step bar as the project page and the Shipping order flow (.ps-stepper), a white card per step and a live Summary card.
 * The form only changes how the choices are collected: body() has exactly the shape the tabs always sent to createPortal / updatePortal, and onSave(body) hands it to the tab,
 * which owns the request. The server decides every rule; the checks here only explain and keep the same messages as before.
 * Plain script, DOM API and textContent only (no innerHTML), every button is type=button. The form redraws only what changed, so the page never jumps inside a step.
 */
(function (global) {
  'use strict';
  var LIMITS = { name: 120, title: 200, desc: 1000, note: 300, signoff: 80 };
  var STEPS = [['Basics', 'Name, text, deadline'], ['Products and rules', 'What people can choose'], ['Review', 'Check and save']];
  var HOLDS = [3, 7, 14];
  var SIGNOFF_HELP = 'Shown at the end of every e-mail of this campaign. Plain text, up to 80 characters, no links. Leave empty for no sign-off.';
  var LABELS = {
    public: { type: 'Public link', name: 'Name', title: 'Page title', desc: 'Short text', needName: 'Enter a name for this public link.' },
    personal: { type: 'Personal links', name: 'Campaign name', title: 'Campaign title', desc: 'Campaign description', needName: 'Enter a campaign name.' },
  };

  function create(cfg) {
    var doc = cfg.doc || global.document;
    var kind = cfg.kind === 'personal' ? 'personal' : 'public';
    var pub = kind === 'public';
    var px = cfg.prefix || (pub ? 'pu' : 'pl');
    var L = LABELS[kind];
    var products = Array.isArray(cfg.products) ? cfg.products : [];
    var countries = Array.isArray(cfg.countries) ? cfg.countries : [];
    var v = cfg.values || {};
    var f = {
      name: s(v.name), title: s(v.title), desc: s(v.desc), endsOn: s(v.endsOn), note: s(v.note), signoff: s(v.signoff),
      hold: v.hold ? String(v.hold) : '7', perOrder: v.perOrder ? String(v.perOrder) : '5', totalUnits: s(v.totalUnits), totalOrders: s(v.totalOrders), notify: v.notify !== false,
      maxUnits: s(v.maxUnits), cap: s(v.cap), approval: !!v.approval, items: Object.assign({}, v.items || {}), countries: (v.countries || []).slice(),
    };
    var st = { step: 0, busy: false, error: '', stock: null, showCountries: false };
    var mail = { state: 'empty', data: null, error: '' }; // the e-mail preview card (Personal links, Basics): empty | loading | ok
    var marked = {};    // field key -> true once the field was left (or Next was pressed): from then on it re-checks on every input
    var serverErr = {}; // field key -> message the server gave for that field
    var cards = {}; // product id -> { sync, paintStock }
    var els = {};   // live nodes: summary values, counters, footer buttons
    function s(x) { return x == null ? '' : String(x); }
    function h(tag, attrs, kids) {
      var el = doc.createElement(tag);
      if (attrs) Object.keys(attrs).forEach(function (k) {
        var a = attrs[k];
        if (a == null || a === false) return;
        if (k === 'class') el.className = a;
        else if (k === 'text') el.textContent = String(a);
        else if (k === 'value') el.value = a;
        else if (k === 'disabled') el.disabled = true;
        else if (k === 'checked') el.checked = true;
        else el.setAttribute(k, a === true ? '' : String(a));
      });
      (Array.isArray(kids) ? kids : kids === undefined ? [] : [kids]).forEach(function add(k) {
        if (k == null || k === false) return;
        if (Array.isArray(k)) { k.forEach(add); return; }
        el.appendChild(typeof k === 'object' ? k : doc.createTextNode(String(k)));
      });
      return el;
    }
    function on(el, type, fn) { el.addEventListener(type, fn); return el; }
    function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
    function fmt(x) { var n = Number(x); return (isFinite(n) ? n : 0).toLocaleString('en-US'); }
    function id(k) { return px + '-f-' + k; }
    function btn(text, cls, fn, extra) {
      var b = h('button', Object.assign({ type: 'button', class: 'btn ' + (cls || ''), text: text }, extra || {}));
      return fn ? on(b, 'click', fn) : b;
    }
    function whole(x, min, max) { var t = String(x).trim(); return /^\d+$/.test(t) && Number(t) >= min && Number(t) <= max; }

    // ---------- the payload: exactly what the tabs sent before ----------
    function pickedIds() {
      if (pub) return Object.keys(f.items);
      return products.map(function (p) { return p.id; }).filter(function (pid) { return Object.prototype.hasOwnProperty.call(f.items, pid); });
    }
    function body() {
      var items = pickedIds().map(function (pid) { return { productId: pid, maxQty: String(f.items[pid]).trim() === '' ? null : Number(f.items[pid]) }; });
      var common = { name: f.name.trim(), customTitle: f.title.trim(), customDescription: f.desc.trim(), endsAt: f.endsOn.trim() || null, inviteNote: f.note, signoff: f.signoff };
      if (pub) {
        return Object.assign(common, {
          holdDays: Number(f.hold), maxUnitsPerOrder: Number(f.perOrder), maxTotalUnits: String(f.totalUnits).trim() === '' ? null : Number(f.totalUnits),
          maxTotalOrders: String(f.totalOrders).trim() === '' ? null : Number(f.totalOrders), notifyOnRequest: !!f.notify, countries: f.countries.length ? f.countries : null, items: items,
        });
      }
      return Object.assign(common, {
        maxUnitsPerPerson: String(f.maxUnits).trim() === '' ? null : Number(f.maxUnits), maxTotalOrders: String(f.cap).trim() === '' ? null : Number(f.cap),
        requiresApproval: !!f.approval, countries: f.countries.length ? f.countries : null, items: items,
      });
    }
    var initial = JSON.stringify(body());
    function dirty() { return JSON.stringify(body()) !== initial; }

    // ---------- checks: one message per field, shown under the field ----------
    var STEP0 = ['name', 'title', 'desc', 'endsOn', 'signoff', 'note'];
    function tooLong(k) { var len = String(f[k]).length; return len > LIMITS[k] ? 'At most ' + LIMITS[k] + ' characters (you entered ' + len + ').' : ''; }
    function optWhole(x, max, none) { return String(x).trim() === '' || whole(x, 1, max) ? '' : 'Enter a whole number from 1 to ' + fmt(max) + ', or leave empty for ' + none + '.'; }
    function msgFor(k) {
      if (k === 'name') return !f.name.trim() ? L.needName : tooLong('name');
      if (k === 'title' || k === 'desc' || k === 'note' || k === 'signoff') return tooLong(k);
      if (k === 'endsOn') return f.endsOn.trim() === '' || /^\d{4}-\d{2}-\d{2}$/.test(f.endsOn.trim()) ? '' : 'Enter a valid date.';
      if (k === 'products') return pub && !Object.keys(f.items).length ? 'Choose at least one product.' : '';
      if (k === 'perOrder') return pub && !whole(f.perOrder, 1, 100) ? 'Enter a whole number from 1 to 100.' : '';
      if (k === 'totalUnits') return optWhole(f.totalUnits, 1000000, 'no cap');
      if (k === 'totalOrders') return optWhole(f.totalOrders, 100000, 'no cap');
      if (k === 'maxUnits') return optWhole(f.maxUnits, 1000, 'no cap');
      if (k === 'cap') return optWhole(f.cap, 100000, 'no cap');
      if (k.indexOf('max-') === 0) { var pid = k.slice(4); return Object.prototype.hasOwnProperty.call(f.items, pid) ? optWhole(f.items[pid], 10000, 'no limit') : ''; }
      return '';
    }
    function keysOf(step) {
      if (step === 0) return STEP0.slice();
      if (step !== 1) return [];
      var maxes = pickedIds().map(function (pid) { return 'max-' + pid; });
      return pub ? ['products'].concat(maxes, ['perOrder', 'totalUnits', 'totalOrders']) : maxes.concat(['maxUnits', 'cap']);
    }
    function stepOfKey(k) { return STEP0.indexOf(k) >= 0 ? 0 : (k === 'products' || k === 'perOrder' || k === 'totalUnits' || k === 'totalOrders' || k === 'maxUnits' || k === 'cap' || k.indexOf('max-') === 0) ? 1 : -1; }
    function paintField(k) {
      var r = els.fields && els.fields[k];
      if (!r) return;
      var msg = serverErr[k] || (marked[k] ? msgFor(k) : '');
      if (msg) {
        if (!r.msg) {
          r.msg = h('small', { class: 'field-err', role: 'alert', id: id(k) + '-err' });
          var anchor = r.anchor || r.ctl, par = anchor.parentNode;
          if (par) par.insertBefore(r.msg, par.children[Array.prototype.indexOf.call(par.children, anchor) + 1] || null);
        }
        if (r.msg.textContent !== msg) r.msg.textContent = msg;
        r.ctl.setAttribute('aria-describedby', r.msg.id);
        if (!r.group) r.ctl.setAttribute('aria-invalid', 'true');
      } else if (r.msg) {
        if (r.msg.parentNode) r.msg.parentNode.removeChild(r.msg);
        r.msg = null;
        r.ctl.removeAttribute('aria-describedby'); r.ctl.removeAttribute('aria-invalid');
      }
    }
    function paintFields() { Object.keys(els.fields || {}).forEach(paintField); }
    function reg(k, ctl, anchor, group) { els.fields[k] = { ctl: ctl, anchor: anchor || null, group: !!group, msg: null }; }
    // Typing: a marked field re-checks at once (the red goes as soon as the value is valid). Leaving or changing a field marks it.
    function typed(k) { delete serverErr[k]; if (marked[k]) paintField(k); }
    function touched(k) { marked[k] = true; paintField(k); }
    function focusField(k) {
      var r = els.fields && els.fields[k];
      var t = r && (r.group ? r.ctl.querySelector('.cf-add') || r.ctl : r.ctl);
      if (!t) return;
      if (typeof t.scrollIntoView === 'function') t.scrollIntoView({ block: 'center' });
      if (t.focus) t.focus({ preventScroll: true });
    }
    // Marks every field of the step; returns true when all are fine, else focuses the first bad one.
    function checkStep(step) {
      var bad = '';
      keysOf(step).forEach(function (k) { marked[k] = true; if (!bad && (serverErr[k] || msgFor(k))) bad = k; });
      if (step === st.step) paintFields();
      if (bad && step === st.step) focusField(bad);
      return !bad;
    }

    // ---------- small texts ----------
    function countryNames() {
      var by = {};
      countries.forEach(function (c) { by[c.code] = c.name || c.code; });
      return f.countries.map(function (c) { return by[c] || c; });
    }
    function countriesText() {
      var n = countryNames();
      return !n.length ? 'All countries' : n.length <= 3 ? n.join(', ') : n.length + ' countries';
    }
    function productName(pid) {
      for (var i = 0; i < products.length; i++) if (products[i].id === pid) return products[i].name || pid;
      return pid;
    }
    function limitText(x, none) { return String(x).trim() === '' ? none : fmt(x); }
    function summaryRows() {
      var rows = [['type', 'Type', L.type], ['name', 'Name', f.name.trim() || '\u2014'], ['products', 'Products', pickedIds().length ? String(pickedIds().length) : 'None yet']];
      if (pub) {
        rows.push(['limit', 'Per order', f.perOrder.trim() ? f.perOrder.trim() + (Number(f.perOrder) === 1 ? ' item' : ' items') : '\u2014'], ['hold', 'Hold time', f.hold + ' days']);
      } else {
        rows.push(['limit', 'Per person', String(f.maxUnits).trim() === '' ? 'Per-product limits only' : f.maxUnits.trim() + ' items'], ['approval', 'Approval', f.approval ? 'On' : 'Off']);
      }
      rows.push(['deadline', 'Deadline', f.endsOn.trim() || 'No deadline'], ['countries', 'Countries', countriesText()]);
      return rows;
    }
    function reviewRows() {
      var rows = [['Campaign name', f.name.trim() || '\u2014'], ['Title on the request page', f.title.trim() || '\u2014'], ['Short text under the title', f.desc.trim() || '\u2014'],
        ['Last day', f.endsOn.trim() || 'No deadline'], ['E-mail sign-off', f.signoff || 'None'], ['Message in the e-mails', f.note || 'None']];
      if (!pub) rows.push(['Approval step', f.approval ? 'On' : 'Off']);
      rows.push(['Products', pickedIds().map(function (pid) { var m = String(f.items[pid]).trim(); return productName(pid) + (m ? ' (max ' + m + ' per person)' : ''); }).join(', ') || 'None']);
      if (pub) {
        rows.push(['Items per order', f.perOrder.trim() || '\u2014'], ['Hold time', f.hold + ' days'], ['Total items cap', limitText(f.totalUnits, 'No cap')], ['Total orders cap', limitText(f.totalOrders, 'No cap')],
          ['E-mail me when a request arrives', f.notify ? 'Yes' : 'No']);
      } else {
        rows.push(['Most items per person in total', limitText(f.maxUnits, 'No cap')], ['Total orders cap', limitText(f.cap, 'No cap')]);
      }
      rows.push(['Countries', countriesText()]);
      return rows;
    }

    // ---------- live parts (updated in place) ----------
    function paintSummary() {
      if (!els.sum) return;
      summaryRows().forEach(function (r) { var dd = els.sum[r[0]]; if (dd) dd.textContent = r[2]; });
    }
    function paintCounters() {
      Object.keys(els.counters || {}).forEach(function (k) {
        var len = String(f[k]).length, c = els.counters[k], over = len > LIMITS[k];
        c.textContent = len + ' / ' + LIMITS[k];
        c.className = 'cf-count' + (over ? ' over' : '');
      });
    }
    function paintFoot() {
      if (els.next) els.next.disabled = !!st.busy;
      if (els.save) { els.save.disabled = !!st.busy; els.save.textContent = st.busy ? 'Saving\u2026' : cfg.edit ? 'Save changes' : 'Save campaign'; }
      if (els.back) els.back.disabled = !!st.busy;
      if (els.cancel) els.cancel.disabled = !!st.busy;
      if (els.err) { els.err.textContent = st.error; if (st.error) els.err.removeAttribute('hidden'); else els.err.setAttribute('hidden', ''); }
    }
    function refresh() { paintSummary(); paintCounters(); paintFoot(); }

    // ---------- step bar: the same markup and classes as the project page and the Shipping order flow ----------
    function stepper() {
      var list = h('ol', { class: 'ps-stepper cf-stepper', 'aria-label': 'Steps' });
      STEPS.forEach(function (pair, i) {
        var no = i + 1, cur = st.step + 1, state = no < cur ? 'done' : no === cur ? 'current' : 'locked';
        var kids = [h('span', { class: 'ps-dot', text: state === 'done' ? '\u2713' : String(no) }), h('span', { class: 'ps-label', text: pair[0] }), h('span', { class: 'cf-step-sub', text: pair[1] }),
          h('span', { class: 'ps-vh', text: ' (' + (state === 'done' ? 'done' : state === 'current' ? 'current step' : 'not yet') + ')' })];
        var cls = 'ps-step ps-' + state + ' cf-step';
        var item;
        if (state === 'done') {
          item = h('button', { type: 'button', class: cls, title: pair[0], 'data-step': String(i) }, kids);
          on(item, 'click', function () { if (!st.busy) goStep(i, true); });
        } else item = h('span', { class: cls, 'aria-disabled': 'true', 'aria-current': state === 'current' ? 'step' : null, 'data-step': String(i) }, kids);
        list.appendChild(h('li', { class: no > 1 && no <= cur ? 'ps-on' : '', 'data-step': String(i) }, item));
      });
      return list;
    }

    // ---------- fields ----------
    function field(k, label, control, o) {
      o = o || {};
      var head = [h('label', { for: id(k), text: label })];
      if (o.counter) { var c = h('span', { class: 'cf-count', 'data-count': k }); els.counters[k] = c; head.push(c); }
      reg(k, control);
      return h('div', { class: 'field cf-field' + (o.full ? ' full' : '') }, [
        h('div', { class: 'cf-fhead' }, head), control, o.help ? h('small', { class: 'cf-help', text: o.help }) : null,
      ]);
    }
    function textInput(k, max, type) {
      var c = h('input', { id: id(k), 'data-k': k, type: type || 'text', maxlength: max ? String(max) : null, value: f[k] });
      els.inputs[k] = c;
      on(c, 'blur', function () { touched(k); });
      if (type === 'date') on(c, 'change', function () { f[k] = c.value; touched(k); refresh(); });
      return on(c, 'input', function () { f[k] = c.value; typed(k); refresh(); });
    }
    function numInput(k, ph, min, max) {
      var c = h('input', { id: id(k), 'data-k': k, type: 'number', min: String(min == null ? 1 : min), max: max ? String(max) : null, placeholder: ph || '', value: f[k] });
      on(c, 'blur', function () { touched(k); });
      on(c, 'change', function () { f[k] = c.value; touched(k); refresh(); });
      return on(c, 'input', function () { f[k] = c.value; typed(k); refresh(); });
    }
    function check(k, label, help) {
      var c = h('input', { type: 'checkbox', id: id(k), 'data-k': k });
      c.checked = !!f[k];
      on(c, 'change', function () { f[k] = c.checked; refresh(); });
      return h('div', { class: 'field cf-field cf-check full' }, [h('label', { class: 'cf-checklabel' }, [c, h('span', { text: ' ' + label })]), help ? h('small', { class: 'cf-help', text: help }) : null]);
    }
    function card(title, sub, content, cls) {
      return h('div', { class: 'section cf-card' + (cls ? ' ' + cls : '') }, [
        h('div', { class: 'cf-cardhead' }, [h('h2', { class: 'cf-cardtitle', text: title, tabindex: '-1' }), sub ? h('p', { class: 'cf-cardsub', text: sub }) : null]), h('div', { class: 'body cf-body' }, content),
      ]);
    }

    // ---------- e-mail preview (Personal links, step 1): the server renders the real invitation from the values typed so far ----------
    function previewControl() {
      els.mailBtn = btn('\u2709 Preview e-mail', 'line small cf-mailbtn ' + px + '-mailbtn', runMailPreview);
      els.mailBox = h('div', { class: 'cf-mailctl full' }, [els.mailBtn, h('small', { class: 'cf-help cf-mailhelp', text: 'Shows on the right. Nothing is sent.' })]);
      els.mailErr = null;
      paintMailBtn();
      return els.mailBox;
    }
    // The error sits under the button and exists only while there is one (red, like the field errors).
    function paintMailBtn() {
      if (els.mailBtn) { els.mailBtn.disabled = mail.state === 'loading'; els.mailBtn.setAttribute('aria-busy', mail.state === 'loading' ? 'true' : 'false'); els.mailBtn.classList.toggle('busy', mail.state === 'loading'); }
      if (!els.mailBox) return;
      if (mail.error) {
        if (!els.mailErr) { els.mailErr = h('small', { class: 'field-err cf-mailerr', role: 'alert', 'data-state': 'mail-error' }); els.mailBox.appendChild(els.mailErr); }
        els.mailErr.textContent = mail.error;
      } else if (els.mailErr) { if (els.mailErr.parentNode) els.mailErr.parentNode.removeChild(els.mailErr); els.mailErr = null; }
    }
    var MAIL_FIELD = { name: 'name', customTitle: 'title' };
    function runMailPreview() {
      if (mail.state === 'loading' || st.busy) return;
      if (!checkStep(0)) return; // same length limits and messages as saving
      var b = body();
      mail.state = 'loading'; mail.error = ''; paintMailBtn(); buildSide();
      var req = { action: 'previewInviteEmail', name: b.name, customTitle: b.customTitle, inviteNote: b.inviteNote, signoff: b.signoff, endsAt: b.endsAt };
      if (cfg.portalId) req.portalId = cfg.portalId;
      var done = function (x) {
        if (x && x.ok && x.data && typeof x.data.html === 'string') { mail.state = 'ok'; mail.data = x.data; mail.error = ''; }
        else {
          mail.state = mail.data ? 'ok' : 'empty';
          var d = x && x.data;
          if (d && d.code === 'TOO_LONG' && MAIL_FIELD[d.field]) { serverErr[MAIL_FIELD[d.field]] = d.error; marked[MAIL_FIELD[d.field]] = true; paintFields(); mail.error = ''; }
          else mail.error = (x && (x.message || (d && d.error))) || 'Could not show the preview. Try again.';
        }
        paintMailBtn(); buildSide();
      };
      var p;
      try { p = Promise.resolve(cfg.previewEmail(req)); } catch (e) { p = Promise.resolve(null); }
      p.then(done, function () { done(null); });
    }
    function buildMailCard() {
      clear(summaryHost);
      els.sum = null;
      summaryHost.setAttribute('aria-label', 'E-mail preview');
      summaryHost.appendChild(h('div', { class: 'cf-sumhead' }, [h('h2', { class: 'cf-sumtitle', text: 'E-mail preview' })]));
      if (mail.state === 'loading' && !mail.data) {
        summaryHost.appendChild(h('p', { class: 'cf-sumnote cf-mailempty', role: 'status', text: 'Loading the preview\u2026' }));
        return;
      }
      if (!mail.data) {
        summaryHost.appendChild(h('p', { class: 'cf-sumnote cf-mailempty', 'data-state': 'mail-empty', text: 'Click "Preview e-mail" to see what recipients will get.' }));
        return;
      }
      var d = mail.data;
      summaryHost.appendChild(h('div', { class: 'cf-mailhead' }, [
        h('div', { class: 'cf-mailrow', 'data-mail': 'to' }, [h('b', { text: 'To: ' }), h('span', { text: String(d.toName || '') })]),
        h('div', { class: 'cf-mailrow', 'data-mail': 'subject' }, [h('b', { text: 'Subject: ' }), h('span', { text: String(d.subject || '') })]),
      ]));
      summaryHost.appendChild(h('iframe', { class: 'cf-mailframe', sandbox: '', title: 'E-mail preview', srcdoc: d.html }));
    }
    // ---------- step 1: Basics ----------
    function stepBasics() {
      var note = h('textarea', { id: id('note'), 'data-k': 'note', maxlength: '300', value: f.note });
      els.inputs.note = note;
      on(note, 'input', function () { f.note = note.value; typed('note'); refresh(); });
      on(note, 'blur', function () { touched('note'); });
      var kids = [
        field('name', 'Campaign name', textInput('name', 120), { counter: true, help: 'Only you see this.' }),
        field('title', 'Title on the request page', textInput('title', 200), { counter: true }),
        field('desc', 'Short text under the title', textInput('desc', 1000), { counter: true, full: true }),
        field('endsOn', 'Last day (optional)', textInput('endsOn', 10, 'date'), { help: 'Until the end of that day (UTC). Empty = no deadline.' }),
        field('signoff', 'E-mail sign-off (optional)', textInput('signoff', 80), { counter: true, help: SIGNOFF_HELP }),
        field('note', 'Message in the e-mails (optional)', note, { counter: true, full: true, help: 'Plain text, no links.' }),
      ];
      if (!pub && typeof cfg.previewEmail === 'function') kids.push(previewControl());
      if (!pub) kids.push(check('approval', 'Approval step', 'On: every order waits for your approval before it goes to Cyndi. Off: orders go straight to Cyndi.'));
      return [card('Basics', 'Name your campaign and what people see.', h('div', { class: 'cfg-grid' }, kids))];
    }

    // ---------- step 2: products and rules ----------
    function swatches(p) {
      var T = global.CyndiThumb;
      var list = Array.isArray(p.colors) ? p.colors : [];
      if (!list.length) return null;
      return h('div', { class: 'cf-swatches', 'aria-label': 'Colours: ' + list.map(function (c) { return c.name; }).filter(Boolean).join(', ') },
        list.map(function (c) { return h('span', { class: 'cf-sw', title: c.name || null }, T && T.swatch ? T.swatch(c.hex, '') : null); }));
    }
    function sizeRange(p) {
      var z = Array.isArray(p.sizes) ? p.sizes.filter(Boolean) : [];
      return !z.length ? '' : z.length === 1 ? z[0] : z[0] + '\u2013' + z[z.length - 1];
    }
    var SIZE_RANK = ['XXS', 'XS', 'S', 'M', 'L', 'XL', '2XL', 'XXL', '3XL', 'XXXL', '4XL', '5XL', '6XL'];
    function sizeList(p, rec) {
      var list = (Array.isArray(p.sizes) ? p.sizes : []).map(String).filter(Boolean);
      if (list.length < 2) return []; // one size is a dimension or capacity, not a size run: shown as colour totals
      Object.keys(rec.rows).forEach(function (cid) { Object.keys(rec.rows[cid]).forEach(function (z) { if (z && list.indexOf(z) < 0) list.push(z); }); });
      var rank = function (z) { return SIZE_RANK.indexOf(String(z).toUpperCase()); };
      if (list.every(function (z) { return rank(z) >= 0; })) list.sort(function (a, b) { return rank(a) - rank(b); });
      return list;
    }
    // Product colours first (matched to the stock rows by colour id, else by name), then any stock colour the product no longer lists.
    function colourList(p, rec) {
      var used = {};
      var list = (Array.isArray(p.colors) ? p.colors : []).map(function (c) {
        var key = null;
        if (c.id && rec.rows[c.id]) key = c.id;
        else Object.keys(rec.rows).forEach(function (cid) { if (key === null && !used[cid] && !(p.colors || []).some(function (o) { return o.id === cid; }) && rec.names[cid] === c.name) key = cid; });
        if (key !== null) used[key] = true;
        return { id: key === null ? String(c.id || c.name || '') : key, name: c.name || '', hex: c.hex || '' };
      });
      Object.keys(rec.rows).forEach(function (cid) {
        if (!used[cid] && !list.some(function (c) { return c.id === cid; })) list.push({ id: cid, name: rec.names[cid] || '', hex: '' });
      });
      return list;
    }
    function productCard(p) {
      var T = global.CyndiThumb;
      var pid = p.id;
      var stockLine = h('div', { class: 'cf-stock' });
      var detail = h('div', { class: 'cf-stockdetail' });
      var slot = h('div', { class: 'cf-maxslot' });
      var add = h('button', { type: 'button', class: 'btn line cf-add', 'data-product': pid });
      var box = h('div', { class: 'cf-pcard', 'data-product-card': pid }, [
        h('div', { class: 'cf-ptop' }, [
          T && T.thumb ? T.thumb([p.image], 'cf-thumb') : null,
          h('div', { class: 'cf-pinfo' }, [h('b', { class: 'cf-pname', text: p.name || pid }), h('div', { class: 'cf-psku', text: [p.sku, sizeRange(p)].filter(Boolean).join(' \u00b7 ') }), swatches(p), stockLine]),
          add,
        ]),
        detail,
        slot,
      ]);
      // Stock numbers are display only: a product with 0 can still be added. Colours beyond the first three sit behind "Show all".
      var open = false;
      function paintStock() {
        stockLine.textContent = ''; clear(detail);
        if (!st.stock) return;
        var rec = st.stock[pid] || { units: 0, rows: {}, names: {} };
        stockLine.textContent = fmt(rec.units) + ' available in total';
        stockLine.className = 'cf-stock' + (rec.units > 0 ? '' : ' none');
        var cols = colourList(p, rec);
        if (!cols.length) return;
        var sizes = sizeList(p, rec);
        var num = function (n) { return h('span', { class: n > 0 ? 'cf-n' : 'cf-n z', text: fmt(n) }); };
        var items = cols.map(function (c, i) {
          var by = rec.rows[c.id] || {};
          var total = 0; Object.keys(by).forEach(function (k) { total += by[k]; });
          var extra = i >= 3;
          var name = c.name || '';
          var el;
          if (!sizes.length) {
            el = h('span', { class: 'cf-cc' + (extra ? ' cf-xtra' : '') + (total > 0 ? '' : ' off'), 'data-colour': c.id }, [name ? h('b', { text: name }) : null, name ? doc.createTextNode(' ') : null, num(total)]);
          } else {
            var line;
            if (total > 0) {
              line = h('div', { class: 'cf-sizes' }, [].concat.apply([], sizes.map(function (z, k) {
                return [k ? h('span', { class: 'cf-dot', text: ' \u00b7 ' }) : null, h('span', { class: 'cf-sz' }, [z + ' ', num(by[z] || 0)])];
              })));
            } else line = h('div', { class: 'cf-sizes z', text: 'All sizes 0 \u00b7 unavailable' });
            el = h('div', { class: 'cf-crow' + (extra ? ' cf-xtra' : '') + (total > 0 ? '' : ' off'), 'data-colour': c.id }, [
              name || c.hex ? h('div', { class: 'cf-cname' }, [T && T.swatch ? h('span', { class: 'cf-sw' }, T.swatch(c.hex, '')) : null, name ? h('b', { text: name + ' ' }) : null, num(total)]) : null, line]);
          }
          return { el: el, c: c, total: total, extra: extra };
        });
        var wrap = h('div', { class: sizes.length ? 'cf-cols' : 'cf-cols cf-inline' }, items.map(function (x) { return x.el; }));
        detail.appendChild(wrap);
        var hidden = items.filter(function (x) { return x.extra; });
        function apply() {
          hidden.forEach(function (x) { x.el.className = x.el.className.replace(/ ?cf-hide| ?cf-tint/g, '') + (open ? ' cf-tint' : ' cf-hide'); });
        }
        if (hidden.length) {
          var toggle = h('button', { type: 'button', class: 'cf-more', 'aria-expanded': 'false' });
          var peek = h('span', { class: 'cf-peek', text: '+ ' + hidden.map(function (x) { return (x.c.name || 'Other') + ' ' + fmt(x.total); }).join(', ') });
          var paintToggle = function () {
            toggle.textContent = open ? 'Show fewer \u25b4' : 'Show all ' + items.length + ' colours \u25be';
            toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            peek.className = 'cf-peek' + (open ? ' cf-hide' : '');
          };
          on(toggle, 'click', function () { open = !open; apply(); paintToggle(); });
          detail.appendChild(h('div', { class: 'cf-morerow' }, [toggle, peek]));
          apply(); paintToggle();
        }
      }
      function sync() {
        var added = Object.prototype.hasOwnProperty.call(f.items, pid);
        box.className = 'cf-pcard' + (added ? ' on' : '');
        add.textContent = added ? 'Remove' : '+ Add';
        add.setAttribute('aria-pressed', added ? 'true' : 'false');
        add.setAttribute('aria-label', (added ? 'Remove ' : 'Add ') + (p.name || pid));
        clear(slot);
        if (added) {
          var max = h('input', { type: 'number', min: '1', class: 'cf-max', 'data-max': pid, id: id('max-' + pid), 'aria-label': 'Max per person of ' + (p.name || pid), placeholder: 'No limit', value: f.items[pid] || '' });
          var mk = 'max-' + pid;
          on(max, 'input', function () { f.items[pid] = String(max.value || ''); typed(mk); refresh(); });
          on(max, 'blur', function () { touched(mk); });
          on(max, 'change', function () { f.items[pid] = String(max.value || ''); touched(mk); refresh(); });
          var row = h('label', { class: 'cf-maxrow', for: id('max-' + pid) }, [h('span', { text: 'Max per person' }), max]);
          slot.appendChild(row);
          if (els.fields) { reg(mk, max, row); paintField(mk); }
        }
      }
      on(add, 'click', function () {
        if (Object.prototype.hasOwnProperty.call(f.items, pid)) { delete f.items[pid]; delete els.fields['max-' + pid]; delete marked['max-' + pid]; delete serverErr['max-' + pid]; } else f.items[pid] = '';
        sync(); typed('products'); refresh();
      });
      cards[pid] = { paintStock: paintStock };
      sync(); paintStock();
      return box;
    }
    function segmented() {
      var group = h('div', { class: 'cf-seg', role: 'radiogroup', 'aria-label': 'Hold time', 'data-k': 'hold' });
      var buttons = HOLDS.map(function (d) {
        var b = h('button', { type: 'button', class: 'cf-segbtn', role: 'radio', 'data-hold': String(d), text: d + ' d', title: d + ' days' });
        on(b, 'click', function () { pick(d, false); });
        on(b, 'keydown', function (e) {
          var i = HOLDS.indexOf(d), k = e && e.key, to = -1;
          if (k === 'ArrowRight' || k === 'ArrowDown') to = (i + 1) % HOLDS.length; else if (k === 'ArrowLeft' || k === 'ArrowUp') to = (i + HOLDS.length - 1) % HOLDS.length;
          else if (k === 'Home') to = 0; else if (k === 'End') to = HOLDS.length - 1;
          if (to < 0) return;
          if (e.preventDefault) e.preventDefault();
          pick(HOLDS[to], true);
        });
        group.appendChild(b);
        return b;
      });
      function pick(d, focus) {
        f.hold = String(d);
        buttons.forEach(function (b, i) {
          var onNow = HOLDS[i] === d;
          b.className = 'cf-segbtn' + (onNow ? ' on' : '');
          b.setAttribute('aria-checked', onNow ? 'true' : 'false');
          b.setAttribute('tabindex', onNow ? '0' : '-1');
          if (onNow && focus && b.focus) b.focus({ preventScroll: true });
        });
        refresh();
      }
      pick(Number(f.hold) || 7, false);
      return group;
    }
    function countryChip() {
      var chip = h('button', { type: 'button', class: 'cf-chip', 'data-countries-toggle': '1', 'aria-expanded': st.showCountries ? 'true' : 'false' });
      var panel = h('div', { class: 'cf-countries' });
      var sel = h('select', { id: id('countries'), 'data-k': 'countries', multiple: true, size: '6', 'aria-label': 'Allowed countries (none selected = all)' }, countries.map(function (c) {
        var o = h('option', { value: c.code, text: c.name }); o.selected = f.countries.indexOf(c.code) !== -1; return o;
      }));
      on(sel, 'change', function () {
        f.countries = Array.prototype.slice.call(sel.children || []).filter(function (o) { return o.selected; }).map(function (o) { return o.value; });
        paintChip(); refresh();
      });
      panel.appendChild(h('small', { class: 'cf-help', text: 'Allowed countries. None selected = all countries.' }));
      panel.appendChild(sel);
      function paintChip() { chip.textContent = countriesText() + ' \u00b7 change'; }
      function paintPanel() { chip.setAttribute('aria-expanded', st.showCountries ? 'true' : 'false'); if (st.showCountries) panel.removeAttribute('hidden'); else panel.setAttribute('hidden', ''); }
      on(chip, 'click', function () { st.showCountries = !st.showCountries; paintPanel(); });
      paintChip(); paintPanel();
      return h('div', { class: 'field cf-field full' }, [h('div', { class: 'cf-fhead' }, h('label', { text: 'Countries' })), chip, panel]);
    }
    function stepProducts() {
      cards = {};
      var grid = h('div', { class: 'cf-products' }, products.map(productCard));
      if (!products.length) grid.appendChild(h('div', { class: 'cf-empty', text: 'No products in your showcase yet.' }));
      if (pub) reg('products', grid, null, true);
      var rules;
      if (pub) {
        rules = h('div', { class: 'cfg-grid' }, [
          field('perOrder', 'Items per order', numInput('perOrder', '1 to 100', 1, 100), { help: 'From 1 to 100.' }),
          h('div', { class: 'field cf-field' }, [h('div', { class: 'cf-fhead' }, h('label', { text: 'Hold time' })), segmented(), h('small', { class: 'cf-help', text: 'How long a request waits for you. After that it expires and the stock is released.' })]),
          field('totalUnits', 'Total items cap (optional)', numInput('totalUnits', 'e.g. 500'), { help: 'Empty = no cap on items.' }),
          field('totalOrders', 'Total orders cap (optional)', numInput('totalOrders', 'e.g. 200'), { help: 'Empty = no cap on orders.' }),
          countryChip(),
          check('notify', 'E-mail me when a request arrives'),
        ]);
      } else {
        rules = h('div', { class: 'cfg-grid' }, [
          field('maxUnits', 'Most items per person in total (optional)', numInput('maxUnits', 'e.g. 3'), { help: 'Empty = only the per-product limits.' }),
          field('cap', 'Total orders cap (optional)', numInput('cap', 'e.g. 200'), { help: 'Empty = no cap on orders.' }),
          countryChip(),
        ]);
      }
      var out = [card('Products', pub ? 'Choose what people can order. Add a limit per person if you want one.' : 'Choose what each recipient can order. Add a limit per person if you want one.', grid), card('Rules', null, rules)];
      return out;
    }

    // ---------- step 3: review ----------
    function stepReview() {
      var dl = h('dl', { class: 'cf-review' }, reviewRows().map(function (r) { return h('div', { class: 'cf-review-row' }, [h('dt', { text: r[0] }), h('dd', { text: r[1] })]); }));
      return [card('Review', 'Check everything, then save. Nothing goes live yet.', dl)];
    }

    // ---------- the frame ----------
    var el = h('div', { class: 'cf-form', 'data-form': kind });
    var stepHost = h('div', { class: 'cf-stephost' });
    var cardsHost = h('div', { class: 'cf-cards' });
    var errBox = h('div', { class: 'np-error', role: 'alert', 'data-state': 'form-error', hidden: true });
    var foot = h('div', { class: 'cf-foot' });
    var summaryHost = h('aside', { class: 'section cf-summary', 'aria-label': 'Summary' });
    el.appendChild(stepHost);
    var layout = h('div', { class: 'cf-layout' }, [h('div', { class: 'cf-main' }, [cardsHost, errBox, foot]), summaryHost]);
    el.appendChild(layout);
    els.err = errBox;

    // Right column: the e-mail preview on Basics of Personal links, the Summary everywhere else.
    function buildSide() {
      var mailSide = !pub && st.step === 0 && typeof cfg.previewEmail === 'function';
      layout.className = 'cf-layout' + (mailSide ? ' cf-layout-mail' : '');
      if (mailSide) buildMailCard(); else buildSummary();
    }
    function buildSummary() {
      summaryHost.setAttribute('aria-label', 'Summary');
      clear(summaryHost);
      els.sum = {};
      var status = cfg.statusWord || 'Draft';
      var pill = h('span', { class: 'pill ' + (global.CyndiStatus ? global.CyndiStatus.statusClass(status) : 'st-idle'), text: status });
      var dl = h('dl', { class: 'cf-sum' }, summaryRows().map(function (r) {
        var dd = h('dd', { 'data-sum': r[0], text: r[2] });
        els.sum[r[0]] = dd;
        return h('div', { class: 'cf-sum-row' }, [h('dt', { text: r[1] }), dd]);
      }));
      summaryHost.appendChild(h('div', { class: 'cf-sumhead' }, [h('h2', { class: 'cf-sumtitle', text: 'Summary' }), cfg.edit ? pill : null]));
      summaryHost.appendChild(dl);
      summaryHost.appendChild(h('p', { class: 'cf-sumnote', text: cfg.edit ? 'Your changes apply when you save. The campaign keeps its current status.' : 'Saved as Draft. You can test it or make it live from the campaign page.' }));
    }
    function buildFoot() {
      clear(foot);
      els.back = els.next = els.save = null;
      els.cancel = btn('Cancel', 'line cf-cancel ' + px + '-cancel', function () { cancel(); });
      var right = [];
      var last = st.step === STEPS.length - 1;
      if (st.step > 0) { els.back = btn('Back', 'line cf-back ' + px + '-prev', function () { if (!st.busy) goStep(st.step - 1, true); }); right.push(els.back); }
      if (last) {
        els.save = btn(cfg.edit ? 'Save changes' : 'Save campaign', 'cf-save ' + px + '-save', function () {
          if (st.busy) return;
          for (var i = 0; i < 2; i++) {
            if (keysOf(i).some(function (k) { return msgFor(k); })) { if (st.step !== i) goStep(i, false); checkStep(i); return; }
          }
          st.error = ''; serverErr = {}; paintFoot();
          if (typeof cfg.onSave === 'function') cfg.onSave(body());
        });
        right.push(els.save);
      } else {
        els.next = btn('Next', 'cf-next ' + px + '-next', function () { if (!st.busy && checkStep(st.step)) goStep(st.step + 1, true); });
        right.push(els.next);
      }
      foot.appendChild(els.cancel);
      foot.appendChild(h('div', { class: 'cf-foot-right' }, right));
    }
    function drawStep(scrollTop) {
      clear(stepHost); stepHost.appendChild(stepper());
      clear(cardsHost);
      els.counters = {}; els.inputs = {}; els.fields = {};
      (st.step === 0 ? stepBasics() : st.step === 1 ? stepProducts() : stepReview()).forEach(function (c) { cardsHost.appendChild(c); });
      buildSide();
      buildFoot();
      paintFields();
      refresh();
      if (scrollTop) {
        var head = cardsHost.querySelector('.cf-cardtitle');
        if (head && head.focus) head.focus({ preventScroll: true });
        if (typeof stepHost.scrollIntoView === 'function') stepHost.scrollIntoView({ block: 'start' });
      }
    }
    function goStep(i, scrollTop) {
      if (i === st.step || i < 0 || i >= STEPS.length) return;
      st.step = i; st.error = '';
      drawStep(scrollTop);
    }
    function cancel() {
      if (st.busy) return;
      if (dirty() && typeof global.confirm === 'function' && !global.confirm('Discard your changes to this campaign?')) return;
      if (typeof cfg.onCancel === 'function') cfg.onCancel();
    }

    drawStep(false);
    if (typeof cfg.loadStock === 'function') {
      try { Promise.resolve(cfg.loadStock()).then(function (rows) { if (rows) setStock(rows); }, function () {}); } catch { /* the stock numbers are optional */ }
    }

    // The client's own AVAILABLE stock per product, colour and size (the same number the Shipping order picker shows). Only for members who may see the inventory.
    function setStock(rows) {
      var map = {};
      (Array.isArray(rows) ? rows : []).forEach(function (r) {
        var pid = String(r.productId);
        var rec = map[pid] || (map[pid] = { units: 0, rows: {}, names: {} });
        var q = Math.max(0, Number(r.inStock) || 0);
        var cid = String(r.colorId || (r.colour ? 'name:' + r.colour : ''));
        var by = rec.rows[cid] || (rec.rows[cid] = {});
        var z = String(r.size || '');
        by[z] = (by[z] || 0) + q;
        rec.units += q;
        if (r.colour) rec.names[cid] = r.colour;
      });
      st.stock = map;
      Object.keys(cards).forEach(function (pid) { cards[pid].paintStock(); });
    }
    return {
      el: el, body: body, dirty: dirty, cancel: cancel, setStock: setStock, step: function () { return st.step; },
      setBusy: function (b) { st.busy = !!b; paintFoot(); },
      setError: function (text) { st.error = String(text || ''); paintFoot(); },
      fieldError: function (k, text) {
        var at = stepOfKey(k);
        if (at < 0) { st.error = String(text || ''); paintFoot(); return; }
        serverErr[k] = String(text || ''); marked[k] = true; st.error = '';
        st.step = at; drawStep(false);
        focusField(k);
      },
    };
  }
  global.CyndiCampaignForm = { create: create, limits: LIMITS };
})(typeof window !== 'undefined' ? window : globalThis);
