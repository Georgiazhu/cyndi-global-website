/*
 * Portal "Team" tab (P3): a client_admin invites people, changes roles, deactivates users and resets access.
 * Visible only with the capability users.manage (GET /api/client/me); the server refuses /api/client/users to everybody
 * else (403 NO_CAPABILITY), so hiding the tab is a convenience, not the control.
 *
 * Plain script, no bundler. Server values (names, masked addresses, company text) are written ONLY with
 * textContent / createTextNode / setAttribute, never with innerHTML. No inline event handlers. The invitation link
 * is never shown anywhere: the server e-mails it.
 */
(function () {
  'use strict';
  function loginUrl() { return typeof PortalNext === 'object' ? PortalNext.loginUrl() : '/portal/login/'; }
  var doc = document;
  var ROLE_NAMES = { client_admin: 'Admin', client_buyer: 'Buyer', client_designer: 'Designer', client_viewer: 'Viewer', client_shared: 'Shared login' };
  var ROLES = ['client_admin', 'client_buyer', 'client_designer', 'client_viewer'];
  var nav = doc.getElementById('navTabTeam');
  var view = doc.getElementById('view-team');
  if (!nav || !view) return;
  var state = { loaded: false, started: false, data: null, events: [], busy: false, note: null, me: null };

  function h(tag, attrs, kids) {
    var el = doc.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'disabled') el.disabled = !!v;
      else if (k === 'value') el.value = v;
      else if (/^on/i.test(k)) { if (typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v); }
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    (Array.isArray(kids) ? kids : [kids]).forEach(function add(k) {
      if (k == null || k === false) return;
      if (Array.isArray(k)) { k.forEach(add); return; }
      el.appendChild(typeof k === 'object' ? k : doc.createTextNode(String(k)));
    });
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function when(iso) { return iso ? String(iso).slice(0, 16).replace('T', ' ') : '—'; }
  function roleName(r) { return ROLE_NAMES[r] || String(r || ''); }
  var CODE_TEXT = {
    LAST_ADMIN: 'Your company needs at least one active administrator.',
    ALREADY_MEMBER: 'This person is already a member of your company.',
    CANNOT_INVITE: 'This person cannot be invited. Please contact Cyndi Global.',
    INVITE_PENDING: 'An invitation to this address is already pending. Use "Resend" instead.',
    INVITE_QUOTA: 'Too many invitations were sent today. Please try again tomorrow.',
    NOT_CONFIGURED: 'Invitation e-mail is not set up yet. Please contact Cyndi Global.',
    CONFLICT: 'This changed in the meantime. The list was reloaded.',
  };

  function api(path, body) {
    var opts = { credentials: 'same-origin', cache: 'no-store' };
    if (body) { opts.method = 'POST'; opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, ok: r.ok, data: d || {} }; });
    });
  }
  function say(kind, text) { state.note = text ? { kind: kind, text: text } : null; render(); }
  function act(body, okText) {
    if (state.busy) return;
    state.busy = true;
    api('/api/client/users', body).then(function (x) {
      state.busy = false;
      if (x.status === 401) { location.replace(loginUrl()); return; }
      if (x.ok) {
        var text = typeof okText === 'function' ? okText(x.data) : okText;
        return reload(function () { say('ok', text); });
      }
      var code = x.data && x.data.code;
      return reload(function () { say('err', CODE_TEXT[code] || x.data.error || 'Could not complete this action'); });
    }).catch(function () { state.busy = false; say('err', 'Could not reach the server. Please try again.'); });
  }
  function reload(after) {
    return Promise.all([api('/api/client/users'), api('/api/client/users/history')]).then(function (rs) {
      if (rs[0].ok) { state.data = rs[0].data; } else { state.data = null; }
      state.events = rs[1].ok && Array.isArray(rs[1].data.events) ? rs[1].data.events : [];
      state.loaded = true;
      if (after) after(); else render();
    });
  }

  function memberRow(m) {
    var acts = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' });
    var roleCell;
    if (m.shared) {
      roleCell = h('span', { class: 'pill company', text: 'Shared login' });
      acts.appendChild(h('span', { class: 'meta', style: 'color:#6B7280', text: 'Transitional login, managed by Cyndi' + (m.expiresAt ? ' · ends ' + when(m.expiresAt).slice(0, 10) : '') }));
    } else {
      var sel = h('select', { 'aria-label': 'Role of ' + (m.displayName || 'user'), disabled: !!m.lastAdmin || state.busy, title: m.lastAdmin ? 'Keep at least one administrator' : null });
      ROLES.forEach(function (r) { sel.appendChild(h('option', { value: r, text: roleName(r) })); });
      sel.value = m.role;
      sel.addEventListener('change', function () { if (sel.value !== m.role) act({ action: 'setRole', customerId: m.customerId, role: sel.value }, 'Role changed'); });
      roleCell = sel;
      acts.appendChild(h('button', {
        type: 'button', class: 'btn gray small', disabled: (m.lastAdmin && m.status === 'active') || state.busy, title: m.lastAdmin ? 'Keep at least one administrator' : null,
        text: m.status === 'active' ? 'Deactivate' : 'Activate',
        onclick: function () {
          if (m.status === 'active' && !window.confirm('Deactivate ' + (m.displayName || 'this user') + '? They are signed out and lose access to the portal.')) return;
          act({ action: 'setStatus', customerId: m.customerId, status: m.status === 'active' ? 'disabled' : 'active' }, m.status === 'active' ? 'User deactivated' : 'User activated');
        },
      }));
      acts.appendChild(h('button', {
        type: 'button', class: 'btn gray small', disabled: m.status !== 'active' || state.busy, text: 'Reset access',
        onclick: function () {
          if (!window.confirm('Send a password reset link to ' + (m.displayName || 'this user') + '?')) return;
          act({ action: 'resetAccess', customerId: m.customerId }, function (d) { return d.mailSent ? 'Reset link sent' : 'Reset created, but the e-mail could not be sent. Use "Resend" in the list below.'; });
        },
      }));
    }
    return h('tr', null, [
      h('td', { text: m.displayName || '—' }),
      h('td', null, roleCell),
      h('td', null, h('span', { class: 'pill ' + (window.CyndiStatus ? window.CyndiStatus.statusClass(m.status === 'active' ? 'Active' : 'Deactivated') : 'st-idle'), text: m.status === 'active' ? 'Active' : 'Deactivated' })),
      h('td', null, acts),
    ]);
  }
  function inviteRow(i) {
    return h('tr', null, [
      h('td', { text: i.email }),
      h('td', { text: i.kind === 'reset' ? 'Reset access' : 'Invitation' }),
      h('td', { text: roleName(i.role) }),
      h('td', null, h('span', { class: 'pill ' + (window.CyndiStatus ? window.CyndiStatus.statusClass(i.status === 'expired' ? 'Expired' : 'Pending') : 'st-idle'), text: i.status === 'expired' ? 'Expired' : 'Pending' })),
      h('td', { text: when(i.expiresAt) }),
      h('td', null, h('div', { style: 'display:flex;gap:6px' }, [
        h('button', { type: 'button', class: 'btn gray small', disabled: state.busy, text: 'Resend',
          onclick: function () { act({ action: 'resendInvite', inviteId: i.id }, function (d) { return d.mailSent ? 'Sent again. The old link no longer works.' : 'Renewed, but the e-mail could not be sent.'; }); } }),
        h('button', { type: 'button', class: 'btn gray small', disabled: state.busy, text: 'Revoke',
          onclick: function () { if (window.confirm('Revoke this invitation?')) act({ action: 'revokeInvite', inviteId: i.id }, 'Invitation revoked'); } }),
      ])),
    ]);
  }
  function table(head, rows, emptyText) {
    var tbody = h('tbody');
    if (!rows.length) tbody.appendChild(h('tr', null, h('td', { colspan: String(head.length), style: 'color:#6B7280;padding:16px', text: emptyText })));
    rows.forEach(function (r) { tbody.appendChild(r); });
    return h('table', null, [h('thead', null, h('tr', null, head.map(function (t) { return h('th', { scope: 'col', text: t }); }))), tbody]);
  }
  function inviteForm() {
    var email = h('input', { type: 'email', maxlength: '254', required: true, autocomplete: 'off', id: 'teamEmail', style: 'width:100%;padding:7px 9px' });
    var name = h('input', { type: 'text', maxlength: '60', autocomplete: 'off', id: 'teamName', style: 'width:100%;padding:7px 9px' });
    var role = h('select', { id: 'teamRole', style: 'width:100%;padding:7px 9px' }, ROLES.map(function (r) { return h('option', { value: r, text: roleName(r) }); }));
    role.value = 'client_viewer';
    var field = function (label, id, control) { return h('div', { style: 'flex:1 1 200px;min-width:160px' }, [h('label', { for: id, style: 'display:block;font-size:10.5px;color:#6B7280;margin-bottom:4px', text: label }), control]); };
    var f = h('form', { style: 'display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end', novalidate: true }, [
      field('Email', 'teamEmail', email), field('Name (optional)', 'teamName', name), field('Role', 'teamRole', role),
      h('button', { type: 'submit', class: 'btn', disabled: state.busy, text: 'Send invitation' }),
    ]);
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!email.value.trim()) { say('err', 'Enter an email address.'); return; }
      act({ action: 'invite', email: email.value.trim(), displayName: name.value.trim() || null, role: role.value },
        function (d) { return d.mailSent ? 'Invitation sent.' : 'Invitation created, but the e-mail could not be sent. Use "Resend" once e-mail is set up.'; });
    });
    return f;
  }
  function render() {
    clear(view);
    view.appendChild(h('div', { class: 'band' }, [
      h('h1', { text: 'Team' }),
      h('div', { class: 'meta', text: 'People in your company who can use the portal. Roles decide what each person can see and do; the server checks it on every request. Invitation links are e-mailed and work once.' }),
    ]));
    if (state.note) view.appendChild(h('div', { class: 'info', role: state.note.kind === 'err' ? 'alert' : 'status', style: state.note.kind === 'err' ? 'background:#FFF4F1;color:#B42318' : null, text: state.note.text }));
    if (!state.loaded) { view.appendChild(h('div', { class: 'info', text: 'Loading…' })); return; }
    if (!state.data) { view.appendChild(h('div', { class: 'info', role: 'alert', text: 'The team list is not available right now.' })); return; }
    var members = state.data.members || [];
    var invites = state.data.invites || [];
    if (state.data.noDesigner === true) {
      view.appendChild(h('div', { class: 'info', role: 'status', 'data-no-designer': '1', text: 'You have no designer yet. Mockups can only be approved by a client admin. Add a designer or change a member\'s role to Designer.' }));
    }
    view.appendChild(h('div', { class: 'section' }, [h('h2', { text: 'Members' }),
      h('div', { class: 'body tight' }, table(['Name', 'Role', 'Status', ''], members.map(memberRow), 'No members yet.'))]));
    view.appendChild(h('div', { class: 'section' }, [h('h2', { text: 'Invite a person' }), h('div', { class: 'body' }, inviteForm())]));
    view.appendChild(h('div', { class: 'section' }, [h('h2', { text: 'Pending invitations' }),
      h('div', { class: 'body tight' }, table(['Email', 'Type', 'Role', 'State', 'Expires', ''], invites.map(inviteRow), 'Nothing pending.'))]));
    var rows = state.events.map(function (x) {
      return h('tr', null, [h('td', { text: when(x.at) }), h('td', { text: x.action }), h('td', { text: x.actor }), h('td', { text: x.subject })]);
    });
    view.appendChild(h('div', { class: 'section' }, [h('h2', { text: 'Recent team records' }),
      h('div', { class: 'body tight' }, table(['When', 'Action', 'By', 'About'], rows, 'No records yet.'))]));
  }

  // Show the tab only for users.manage; load lazily on first open.
  (typeof window !== 'undefined' && window.CyndiMeRaw ? window.CyndiMeRaw : fetch('/api/client/me', { cache: 'no-store', credentials: 'same-origin' })
    .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d || {} }; }); }))
    .then(function (x) {
      var caps = x.status === 200 && Array.isArray(x.data.capabilities) ? x.data.capabilities : [];
      if (caps.indexOf('users.manage') === -1) return;
      state.me = x.data;
      nav.classList.remove('hidden');
      // Load once: on the first click, or at once when Team is already the screen shown (direct link or reload).
      function start() { if (state.started) return; state.started = true; render(); reload(); }
      nav.addEventListener('click', start);
      if (view.classList.contains('active')) start();
    })
    .catch(function () { /* stay hidden */ });
})();
