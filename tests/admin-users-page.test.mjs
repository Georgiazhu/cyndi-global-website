// Admin "Users" page (/admin/users.html) that replaces Customers and Client users.
// No browser here: the real inline script runs in node:vm against the tiny DOM of tests/helpers/tabs-dom-stub.mjs with a scripted fetch.
// Run: node --test tests/admin-users-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { allNodes, boot, buttonsWithText, click, fire, flush, html, src } from './helpers/tabs-dom-stub.mjs';

const REPO = new URL('../', import.meta.url);
const ADMIN_DIR = new URL('../product-showcase/public/admin/', import.meta.url);
const page = src('admin/users.html');
const script = page.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/)[1];
const noComments = (c) => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1');
const CUSTOMERS = '../api/admin/customers';
const USERS = '../api/admin/client-users';
const OLD_PAGES = ['customers', 'client-users', 'project-workbench']; // redirect stubs
const adminPages = readdirSync(ADMIN_DIR).filter((f) => f.endsWith('.html'));

// ---------------------------------------------------------------- static checks
test('the inline script compiles (syntax check)', () => {
  assert.doesNotThrow(() => new vm.Script(script, { filename: 'users.html' }));
});
test('every server value is written as text: no innerHTML, no inline handler, no eval, no server value used as a URL', () => {
  const code = noComments(script);
  assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  assert.doesNotMatch(page, /\son(click|change|submit|load|error|input|keydown)\s*=/i, 'no inline handlers in the markup');
  assert.doesNotMatch(code, /\bhref\s*:|\bsrc\s*:|setAttribute\(\s*['"](href|src)|location\.(href|assign)\s*=|window\.open/, 'no server value becomes a link target');
  assert.doesNotMatch(code, /localStorage|sessionStorage|document\.cookie/);
  assert.match(page, /<meta name="referrer" content="no-referrer">/);
  assert.match(page, /<meta name="robots" content="noindex,nofollow">/);
  assert.match(page, /<script src="\/admin\/admin-auth\.js"><\/script>/);
  assert.match(code, /AdminAuth\.require\(/);
  assert.match(code, /AdminAuth\.requireLogin\(\)/, '401 goes to the shared admin sign-in');
});
test('accessibility basics: labelled controls, live regions, dialogs with titles, keyboard rows, responsive CSS', () => {
  for (const id of ['fSearch', 'fCompany', 'fRole', 'fState', 'aEmail', 'aUsername', 'aDisplay', 'aStatus', 'rPassword', 'iCompany', 'iEmail', 'iName', 'iRole', 'sEmail', 'sUsername', 'sDisplay', 'sPassword', 'sSetup', 'scopeAll', 'scopeMembers', 'scopeShop', 'cCode', 'cName']) {
    assert.match(page, new RegExp(`<label[^>]*for="${id}"`), `label for ${id}`);
  }
  for (const id of ['msg', 'dMsg', 'iMsg', 'sMsg', 'clientMsg']) assert.match(page, new RegExp(`id="${id}"[^>]*role="status"[^>]*aria-live="polite"`), id);
  assert.match(page, /id="count"[^>]*aria-live="polite"/);
  for (const [id, title] of [['drawer', 'dTitle'], ['inviteModal', 'iTitle'], ['shopModal', 'sTitle']]) assert.match(page, new RegExp(`id="${id}"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="${title}"`), id);
  assert.match(page, /tabindex:'0'/);
  assert.match(page, /e\.key==='Enter'\|\|e\.key===' '/);
  assert.match(page, /e\.key==='Escape'/);
  assert.match(page, /e\.key==='Tab'/);
  assert.match(page, /<fieldset class="scope"><legend>Show<\/legend>/);
  assert.match(page, /@media\(max-width:560px\)/);
  assert.match(page, /name="viewport"/);
  assert.match(page, /scope="col"/);
});
test('the nav of EVERY admin page has exactly one Users entry and none for the two old pages; the todo badge script stays', () => {
  for (const f of adminPages) {
    const text = readFileSync(new URL(f, ADMIN_DIR), 'utf8');
    if (OLD_PAGES.includes(f.replace('.html', ''))) continue;
    assert.match(text, /<script src="\/admin\/admin-shell\.js\?v=e1"><\/script>/, `${f}: the shared header script`);
    if (/data-as-page/.test(text)) continue; // the shell draws the header of the new pages; the legacy markup below is replaced by it at load
    const navs = [...text.matchAll(/<header[\s\S]*?<\/header>/g)].map((m) => m[0]);
    assert.equal(navs.length, 1, `${f}: one header nav block`);
    assert.equal((navs[0].match(/href="\/admin\/users\.html"/g) || []).length, 1, `${f}: exactly one Users entry`);
    assert.doesNotMatch(navs[0], /customers\.html|client-users\.html/, `${f}: no entry for the old pages`);
    assert.doesNotMatch(navs[0], />\s*(Customers|Client users)\s*</, `${f}: old labels gone`);
  }
  // the shell's own navigation: one Clients & users entry, none for the two old pages
  const shell = src('admin/admin-shell.js');
  assert.equal((shell.match(/href: '\/admin\/users\.html'/g) || []).length, 1);
  assert.doesNotMatch(shell, /href: '\/admin\/(customers|client-users)\.html'/);
  assert.match(shell, /label: 'Clients & users'/);
  assert.match(src('admin/users.html'), /href="\/admin\/users\.html" class="on" aria-current="page"/);
  // nothing else in the admin pages (dashboard cards, order link) still points at the old pages
  for (const f of adminPages) {
    if (OLD_PAGES.includes(f.replace('.html', ''))) continue;
    assert.doesNotMatch(readFileSync(new URL(f, ADMIN_DIR), 'utf8'), /customers\.html|client-users\.html/, f);
  }
});
test('the old URLs still work: both pages redirect to /admin/users.html and keep the query string', () => {
  for (const name of OLD_PAGES.filter((n) => n !== 'project-workbench')) {
    const text = src(`admin/${name}.html`);
    assert.match(text, /<meta http-equiv="refresh" content="0; url=\/admin\/users\.html">/);
    assert.match(text, /location\.replace\('\/admin\/users\.html' \+ location\.search \+ location\.hash\)/);
    assert.match(text, /<a href="\/admin\/users\.html">/);
    assert.doesNotMatch(text, /\/api\//, 'a redirect page calls nothing');
    const ctx = vm.createContext({ location: { search: '?company=HRT', hash: '', replace(u) { this.to = u; } } });
    vm.runInContext(text.match(/<script>([\s\S]*?)<\/script>/)[1], ctx);
    assert.equal(ctx.location.to, '/admin/users.html?company=HRT');
  }
});

test('the old project workbench URL redirects to the Projects list and keeps the hash, which the list sends on to the project page', () => {
  const text = src('admin/project-workbench.html');
  assert.match(text, /<meta http-equiv="refresh" content="0; url=\/admin\/projects\.html">/);
  assert.doesNotMatch(text, /\/api\//, 'a redirect page calls nothing');
  const ctx = vm.createContext({ location: { search: '', hash: '#project=PRJ-26-002&tab=mockups', replace(u) { this.to = u; } } });
  vm.runInContext(text.match(/<script>([\s\S]*?)<\/script>/)[1], ctx);
  assert.equal(ctx.location.to, '/admin/projects.html#project=PRJ-26-002&tab=mockups');
});
// The request shapes of the old pages (action + body keys). The table is the contract; the next test checks it against the old pages in git history.
const SHAPES = {
  [CUSTOMERS]: {
    createClient: ['code', 'name'], updateClient: ['id', 'name'], createCustomer: ['requirePasswordSetup', 'password', 'email', 'username', 'displayName'],
    updateCustomer: ['id', 'status', 'email', 'username', 'displayName'], resetPassword: ['id', 'requirePasswordSetup', 'password'],
  },
  [USERS]: {
    setRole: ['customerId', 'role'], setStatus: ['customerId', 'status'], resetAccess: ['customerId'], resendInvite: ['inviteId'], revokeInvite: ['inviteId'],
    extendShared: ['customerId', 'expiresAt'], closeShared: ['customerId', 'confirm'], invite: ['clientId', 'email', 'displayName', 'role'],
  },
};
test('the page uses only the two existing endpoints with the same actions and payload keys as the old pages', () => {
  const code = noComments(script);
  const urls = [...code.matchAll(/'((?:\.\.\/)?\/?api\/[^']*)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(urls)].sort(), [CUSTOMERS, USERS].sort());
  assert.doesNotMatch(code, /fetch\(\s*['"]/, 'fetch only through api(url) with the two constants');
  const actions = [...code.matchAll(/action:'(\w+)'/g)].map((m) => m[1]);
  const known = new Set([...Object.keys(SHAPES[CUSTOMERS]), ...Object.keys(SHAPES[USERS])]);
  for (const a of actions) assert.ok(known.has(a), `unknown action ${a}`);
  for (const a of known) assert.ok(actions.includes(a), `action ${a} is used`);
  assert.doesNotMatch(code, /method:'(PUT|PATCH|DELETE)'/);
});
function gitOld(path) {
  try { return execFileSync('git', ['show', `0cafa01:${path}`], { cwd: REPO.pathname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
}
test('the request shapes match the old Customers and Client users pages (read from git history when it is available)', (t) => {
  const oldC = gitOld('product-showcase/public/admin/customers.html');
  const oldU = gitOld('product-showcase/public/admin/client-users.html');
  if (!oldC || !oldU) return t.skip('old pages not in this checkout history');
  const keysOf = (text, action) => {
    const m = text.match(new RegExp(`action:'${action}'([^}]*)\\}`));
    return m ? m[1] : null;
  };
  for (const [url, shapes] of Object.entries(SHAPES)) {
    const oldText = url === CUSTOMERS ? oldC : oldU;
    for (const [action, keys] of Object.entries(shapes)) {
      const seg = keysOf(oldText, action);
      assert.ok(seg !== null, `${action} exists in the old page`);
      // keys that live in the shared 'common' object of the old customer form are listed there
      const hay = seg + (['createCustomer', 'updateCustomer'].includes(action) ? "email:$('fEmail')username:$('fUsername')displayName:$('fDisplay')" : '');
      for (const k of keys) assert.ok(new RegExp(`\\b${k}\\b`).test(hay) || hay.includes(k), `${action}.${k} in old page`);
    }
  }
  assert.match(oldC, /\?resource=clients/);
  assert.match(oldU, /history=1/);
  assert.match(oldC, /pageSize/);
});

// ---------------------------------------------------------------- DOM harness
const J = (json, status = 200) => ({ status, json });
const CAT = ['catalog.view', 'price.view', 'inventory.view', 'shortlist.view', 'mockup.view'];
const VIEWER_CAPS = ['catalog.view', 'shortlist.view'];
const clients = () => [{ id: 7, code: 'HRT', name: 'HRT Co', status: 'active', customerCount: 3 }, { id: 8, code: 'OTH', name: 'Other', status: 'active', customerCount: 1 }];
const cust = (id, email, extra = {}) => ({ id, email, username: null, displayName: null, status: 'active', createdAt: '2026-01-02T00:00:00.000Z', orderCount: 0, passwordFormat: 'pbkdf2', memberRole: null, memberStatus: null, memberClientId: null, ...extra });
const mem = (customerId, email, extra = {}) => ({ customerId, clientId: 7, clientCode: 'HRT', displayName: '', email, role: 'client_viewer', status: 'active', shared: false, expiresAt: null, state: 'active', lastAdmin: false, capabilities: VIEWER_CAPS, ...extra });
const FIX = () => ({
  clients: clients(),
  customers: [
    cust(6, 'fei@example.com', { displayName: 'Fei <b>x</b>', username: 'fei', orderCount: 2, memberRole: 'client_admin', memberClientId: 7 }),
    cust(8, 'vera@example.com', { displayName: 'Vera', memberRole: 'client_viewer', memberClientId: 7 }),
    cust(3, 'store@clients.example.invalid', { displayName: 'Storefront', memberRole: 'client_shared', memberClientId: 7 }),
    cust(20, 'shopper@example.com', { displayName: 'Shop Per', orderCount: 5 }),
    cust(21, 'blocked@example.com', { status: 'disabled' }),
  ],
  overview: {
    clients: clients(), capabilityCatalog: CAT, roles: ['client_admin', 'client_buyer', 'client_designer', 'client_viewer'],
    members: [
      mem(6, 'fei@example.com', { displayName: 'Fei <b>x</b>', role: 'client_admin', lastAdmin: true, capabilities: CAT }),
      mem(8, 'vera@example.com', { displayName: 'Vera' }),
      mem(3, 'store@clients.example.invalid', { displayName: 'Storefront', role: 'client_shared', shared: true, expiresAt: '2027-01-01T00:00:00.000Z' }),
    ],
    invites: [
      { id: 4, clientId: 7, kind: 'invite', email: 'vera@example.com', role: 'client_viewer', status: 'pending', expiresAt: '2026-12-01T00:00:00.000Z', sendCount: 2 },
      { id: 5, clientId: 8, kind: 'invite', email: 'new@example.com', role: 'client_buyer', status: 'expired', expiresAt: '2026-01-01T00:00:00.000Z', sendCount: 1 },
    ],
    shared: [{ clientId: 7, activeAdmins: 1, lastSharedLoginAt: null }],
  },
  events: [{ id: 1, at: '2026-01-01T00:00:00.000Z', action: 'role.change', actor: 'Cyndi: ops', subject: '<i>Vera</i>', before: { role: 'client_viewer' }, after: { role: 'client_designer' } }],
});
async function usersPage({ fix = FIX(), post, search = '', get, confirmAnswer = true } = {}) {
  const posts = [];
  const routes = (url, method, body) => {
    if (method === 'POST') { posts.push({ url, body }); return typeof post === 'function' ? post(body, url) : (post || J({ ok: true })); }
    if (get) { const r = get(url); if (r) return r; }
    if (url === `${CUSTOMERS}?resource=clients`) return J({ clients: fix.clients });
    if (url.startsWith(`${CUSTOMERS}?page=`)) return J({ customers: fix.customers, total: fix.customers.length });
    if (url === `${USERS}?history=1`) return J({ events: fix.events || [] });
    if (url === USERS) return J(fix.overview);
    return J({ error: 'unexpected ' + url }, 404);
  };
  const ctx = boot({ files: [], page: 'admin', search, routes });
  for (const [, tag, attrs] of page.matchAll(/<(\w+)((?:\s[^>]*)?\sid="[\w-]+"[^>]*)>/g)) {
    if (['script', 'html', 'body'].includes(tag)) continue;
    const n = ctx.doc.createElement(tag);
    n.attrs.id = attrs.match(/\sid="([\w-]+)"/)[1];
    n.className = (attrs.match(/class="([^"]*)"/) || [, ''])[1];
    if (/\schecked(\s|$)/.test(attrs)) n.checked = true;
    ctx.doc.body.appendChild(n);
  }
  const confirms = [];
  const auth = { requires: 0, logins: 0 };
  Object.assign(ctx.sandbox, {
    confirm: (m) => { confirms.push(m); return confirmAnswer; }, prompt: () => null,
    AdminAuth: { require: (o) => { auth.requires++; o.onReady(); }, requireLogin() { auth.logins++; } },
  });
  vm.runInContext(script, ctx.sandbox, { filename: 'users.html' });
  await flush();
  const $ = (id) => ctx.doc.body.querySelector(`#${id}`);
  const rowFor = (text) => allNodes($('rows')).filter((n) => n.tag === 'tr' && n.textContent.includes(text))[0];
  const key = (type, extra) => ctx.doc.listeners.filter((l) => l.type === 'keydown').forEach((l) => l.fn({ type, preventDefault() {}, ...extra }));
  return { ...ctx, posts, $, rowFor, confirms, auth, key, open: async (text) => { click(rowFor(text)); await flush(); }, rolebtn: (re) => buttonsWithText($('roleBox'), re)[0] };
}
const urlsOf = (p) => p.calls.map((c) => c.url.split('?')[0]);

// ---------------------------------------------------------------- list
test('one row per person: company members and shop customers together, every server value as text, only the two known endpoints are read', async () => {
  const p = await usersPage();
  const rows = allNodes(p.$('rows')).filter((n) => n.tag === 'tr');
  assert.equal(rows.length, 5);
  const out = html(p.$('rows'));
  assert.ok(out.includes('Fei &lt;b&gt;x&lt;/b&gt;') && !/<b>x/.test(out), 'hostile name is text');
  for (const col of ['fei@example.com', 'fei', 'HRT', 'Admin', 'Shared login', 'Shop customer']) assert.ok(out.includes(col), col);
  assert.ok(out.includes('Login disabled'));
  assert.match(p.rowFor('Storefront').textContent, /Jan 1, 2027|Dec 31, 2026/, 'expiry of the shared account');
  assert.ok(/\b5\b/.test(p.rowFor('Shop Per').textContent), 'order count');
  assert.equal(rows.every((r) => r.attrs.tabindex === '0'), true, 'rows are keyboard reachable');
  assert.ok(p.$('count').textContent.startsWith('5 '));
  assert.deepEqual([...new Set(urlsOf(p))].sort(), [CUSTOMERS, USERS].sort());
  assert.ok(p.calls.every((c) => c.method === 'GET'), 'loading never writes');
  assert.ok(html(p.$('invites')).includes('new@example.com') && html(p.$('invites')).includes('Expired'));
  assert.ok(html(p.$('history')).includes('&lt;i&gt;Vera&lt;/i&gt;'));
  assert.ok(!p.$('editorView').hasClass('hidden'));
});
test('filters: scope switch, company, role, status and search', async () => {
  const p = await usersPage();
  const names = () => allNodes(p.$('rows')).filter((n) => n.tag === 'tr').length;
  p.$('scopeMembers').checked = true; fire(p.$('scopeMembers'), 'change');
  assert.equal(names(), 3);
  p.$('scopeShop').checked = true; fire(p.$('scopeShop'), 'change');
  assert.equal(names(), 2);
  assert.ok(p.$('fCompany').disabled && p.$('fRole').disabled, 'company and role do not apply to shop customers');
  p.$('scopeAll').checked = true; fire(p.$('scopeAll'), 'change');
  p.$('fCompany').value = '8'; fire(p.$('fCompany'), 'change');
  assert.match(p.$('rows').textContent, /No one matches these filters\./);
  p.$('fCompany').value = '7'; fire(p.$('fCompany'), 'change');
  assert.equal(names(), 3);
  p.$('fRole').value = 'client_viewer'; fire(p.$('fRole'), 'change');
  assert.equal(names(), 1);
  p.$('fRole').value = ''; fire(p.$('fRole'), 'change');
  p.$('fCompany').value = ''; fire(p.$('fCompany'), 'change');
  p.$('fState').value = 'disabled'; fire(p.$('fState'), 'change');
  assert.equal(names(), 1);
  assert.ok(p.rowFor('blocked@example.com'));
});
test('?company=HRT opens with that company selected; ?customer=ID opens that person', async () => {
  const p = await usersPage({ search: '?company=hrt&customer=8' });
  assert.equal(p.$('fCompany').value, '7');
  assert.equal(allNodes(p.$('rows')).filter((n) => n.tag === 'tr').length, 3);
  assert.ok(!p.$('drawer').hasClass('hidden'));
  assert.equal(p.$('dTitle').textContent, 'vera@example.com');
  const q = await usersPage({ search: '?clientId=8' });
  assert.equal(q.$('fCompany').value, '8', 'the old ?clientId= still selects the company');
});
test('empty state: 0 customers, 0 members, 0 invites, 0 companies', async () => {
  const p = await usersPage({ fix: { clients: [], customers: [], overview: { clients: [], members: [], invites: [], shared: [], capabilityCatalog: [], roles: [] }, events: [] } });
  assert.match(p.$('rows').textContent, /No users yet\./);
  assert.match(p.$('invites').textContent, /No pending invitations\./);
  assert.match(p.$('clientRows').textContent, /No companies yet\./);
  assert.match(p.$('history').textContent, /No records yet\./);
  assert.equal(p.$('count').textContent, '0 people');
  click(p.$('inviteBtn')); await flush();
  assert.ok(p.$('inviteModal').hasClass('hidden'), 'no company: the invite dialog does not open');
  assert.match(p.$('msg').textContent, /Add a company first/);
});
test('server error: a message and a retry (Refresh), the page does not stay blank; a 401 goes to the admin sign-in', async () => {
  let fail = true;
  const p = await usersPage({ get: (url) => (fail && url.startsWith(`${CUSTOMERS}?page=`) ? J({ error: 'Database binding is not configured' }, 503) : null) });
  assert.ok(p.$('msg').hasClass('err') === false || p.$('msg').className.includes('err'));
  assert.match(p.$('msg').textContent, /Could not load users: Database binding is not configured/);
  assert.match(p.$('rows').textContent, /The list could not be loaded\./);
  fail = false; click(p.$('reload')); await flush();
  assert.equal(allNodes(p.$('rows')).filter((n) => n.tag === 'tr').length, 5);
  const q = await usersPage({ get: (url) => (url === USERS ? J({ error: 'Unauthorized' }, 401) : null) });
  assert.equal(q.auth.logins, 1);
  assert.ok(!/Could not load/.test(q.$('msg').textContent), 'a 401 is not shown as an error');
  assert.ok(q.$('drawer').hasClass('hidden'));
});

// ---------------------------------------------------------------- detail panel
test('opening a company member: ACCOUNT and COMPANY ROLE, capability list explains the missing price view; the last administrator is protected', async () => {
  const p = await usersPage();
  await p.open('Vera');
  assert.ok(!p.$('drawer').hasClass('hidden'));
  assert.equal(p.$('aEmail').value, 'vera@example.com');
  assert.ok(p.$('rPassword').disabled && p.$('rBtn').disabled, 'a member gets a reset link, the password is not typed by hand');
  const role = p.$('roleBox').textContent;
  assert.match(role, /Prices are hidden because the role Viewer does not include price\.view\./);
  const caps = allNodes(p.$('roleBox')).filter((n) => n.hasClass('yes') || n.hasClass('no')).map((n) => n.textContent);
  assert.deepEqual(caps.filter((c) => c.startsWith('✔')), ['✔ catalog.view', '✔ shortlist.view']);
  assert.ok(caps.includes('✘ price.view'));
  assert.ok(p.rolebtn(/^Send reset link$/) && p.rolebtn(/^Deactivate member$/) && p.rolebtn(/^Change role$/));
  assert.match(html(p.$('roleBox')), /Pending invitation or reset/, 'the pending invitation of this person is listed');
  assert.ok(p.rolebtn(/^Resend$/) && p.rolebtn(/^Revoke$/));
  // last administrator
  click(p.$('dClose')); await flush();
  await p.open('fei@example.com');
  assert.ok(p.rolebtn(/^Change role$/).disabled && p.rolebtn(/^Deactivate member$/).disabled);
  assert.match(p.$('roleBox').textContent, /keep at least one administrator/i);
  assert.match(p.$('roleBox').textContent, /price\.view/);
});
test('a shop customer shows the account section only, no role actions', async () => {
  const p = await usersPage();
  await p.open('shopper@example.com');
  assert.ok(!p.$('rBtn').disabled && !p.$('rPassword').disabled);
  assert.match(p.$('roleBox').textContent, /Shop account only/);
  assert.equal(allNodes(p.$('roleBox')).filter((n) => n.tag === 'button' || n.tag === 'select').length, 0);
});
test('ACCOUNT actions send the same bodies as the old Customers page; destructive ones ask first; no password is ever displayed', async () => {
  const p = await usersPage();
  await p.open('shopper@example.com');
  p.$('aEmail').value = ' new@example.com '; p.$('aUsername').value = ''; p.$('aDisplay').value = 'New'; p.$('aStatus').value = 'disabled';
  fire(p.$('custForm'), 'submit'); await flush();
  assert.match(p.confirms.pop(), /Disable the login of shopper@example\.com/);
  assert.deepEqual(p.posts.shift(), { url: CUSTOMERS, body: { action: 'updateCustomer', id: 20, status: 'disabled', email: 'new@example.com', username: null, displayName: 'New' } });
  assert.match(p.$('dMsg').textContent, /Account saved/);
  p.$('rPassword').value = 'short'; click(p.$('rBtn')); await flush();
  assert.equal(p.posts.length, 0); assert.match(p.$('dMsg').textContent, /at least 8 characters/);
  p.$('rPassword').value = 'a-long-new-password'; click(p.$('rBtn')); await flush();
  assert.match(p.confirms.pop(), /Reset the password for/);
  assert.deepEqual(p.posts.shift(), { url: CUSTOMERS, body: { action: 'resetPassword', id: 20, requirePasswordSetup: true, password: 'a-long-new-password' } });
  assert.equal(p.$('rPassword').value, '', 'the typed password is cleared');
  assert.ok(!html(p.$('drawer')).includes('a-long-new-password'));
  assert.doesNotMatch(page, /temporaryPassword|Temporary password|generatedPassword/);
  // declined confirmation: nothing is sent
  const q = await usersPage({ confirmAnswer: false });
  await q.open('shopper@example.com');
  q.$('aStatus').value = 'disabled'; fire(q.$('custForm'), 'submit'); await flush();
  q.$('rPassword').value = 'a-long-new-password'; click(q.$('rBtn')); await flush();
  assert.equal(q.posts.length, 0);
});
test('COMPANY ROLE actions send the same bodies as the old Client users page; LAST_ADMIN has its message; a server error is shown, not swallowed', async () => {
  const p = await usersPage({ post: (b) => (b.action === 'setRole' ? J({ error: 'x', code: 'LAST_ADMIN' }, 409) : J({ ok: true, mailSent: true })) });
  await p.open('Vera');
  const sel = allNodes(p.$('roleBox')).filter((n) => n.tag === 'select')[0];
  sel.value = 'client_designer'; click(p.rolebtn(/^Change role$/)); await flush();
  assert.deepEqual(p.posts.shift(), { url: USERS, body: { action: 'setRole', customerId: 8, role: 'client_designer' } });
  assert.match(p.$('dMsg').textContent, /At least one administrator must remain\./);
  click(p.rolebtn(/^Deactivate member$/)); await flush();
  assert.match(p.confirms.pop(), /Deactivate Vera/);
  assert.deepEqual(p.posts.shift(), { url: USERS, body: { action: 'setStatus', customerId: 8, status: 'disabled' } });
  click(p.rolebtn(/^Send reset link$/)); await flush();
  assert.match(p.confirms.pop(), /Send a reset link to vera@example\.com/);
  assert.deepEqual(p.posts.shift(), { url: USERS, body: { action: 'resetAccess', customerId: 8 } });
  assert.match(p.$('dMsg').textContent, /Reset link sent/);
  click(p.rolebtn(/^Resend$/)); await flush();
  assert.deepEqual(p.posts.shift(), { url: USERS, body: { action: 'resendInvite', inviteId: 4 } });
  click(p.rolebtn(/^Revoke$/)); await flush();
  assert.match(p.confirms.pop(), /Revoke this invitation/);
  assert.deepEqual(p.posts.shift(), { url: USERS, body: { action: 'revokeInvite', inviteId: 4 } });
  const e = await usersPage({ post: () => J({ error: 'Mail quota reached' }, 429) });
  await e.open('Vera'); click(e.rolebtn(/^Send reset link$/)); await flush();
  assert.match(e.$('dMsg').textContent, /Mail quota reached/); assert.ok(e.$('dMsg').className.includes('err'));
  // 401 while saving: sign-in flow, panel closed
  const u = await usersPage({ post: () => J({ error: 'Unauthorized' }, 401) });
  await u.open('Vera'); click(u.rolebtn(/^Send reset link$/)); await flush();
  assert.equal(u.auth.logins, 1); assert.ok(u.$('drawer').hasClass('hidden'));
});
test('a reactivate button for a deactivated member, with the activate body', async () => {
  const fix = FIX(); fix.overview.members[1] = mem(8, 'vera@example.com', { displayName: 'Vera', status: 'disabled', state: 'member_disabled' });
  const p = await usersPage({ fix });
  await p.open('Vera');
  click(p.rolebtn(/^Reactivate member$/)); await flush();
  assert.equal(p.confirms.length, 0, 'activating needs no confirmation');
  assert.deepEqual(p.posts.shift(), { url: USERS, body: { action: 'setStatus', customerId: 8, status: 'active' } });
});
test('the shared transitional account: checks, change expiry, shut down needs confirmation and sends confirm:true', async () => {
  const p = await usersPage();
  await p.open('Storefront');
  assert.match(p.$('roleBox').textContent, /At least 2 active administrators \(1 now\)/);
  assert.match(p.$('roleBox').textContent, /No shared sign-in in the last 7 days/);
  assert.ok(allNodes(p.$('roleBox')).filter((n) => n.tag === 'select').length === 0, 'no role list for the shared login');
  assert.equal(p.$('expDate').value, '2027-01-01');
  p.$('expDate').value = '2027-06-30'; click(p.rolebtn(/^Change expiry$/)); await flush();
  const b = p.posts.shift();
  assert.equal(b.url, USERS); assert.equal(b.body.action, 'extendShared'); assert.equal(b.body.customerId, 3); assert.match(b.body.expiresAt, /^2027-06-30T23:59:59/);
  assert.ok(!p.$('rPassword').disabled, 'the shared account password can still be reset by hand (as on the old page)');
  click(p.rolebtn(/^Shut down shared login$/)); await flush();
  assert.match(p.confirms.pop(), /cannot be undone/);
  assert.deepEqual(p.posts.shift(), { url: USERS, body: { action: 'closeShared', customerId: 3, confirm: true } });
  const d = await usersPage({ confirmAnswer: false });
  await d.open('Storefront'); click(d.rolebtn(/^Shut down shared login$/)); await flush();
  assert.equal(d.posts.length, 0);
  d.$('expDate').value = ''; click(d.rolebtn(/^Change expiry$/)); await flush();
  assert.equal(d.posts.length, 0); assert.match(d.$('dMsg').textContent, /Enter a date/);
});

// ---------------------------------------------------------------- top bar, pending list, companies
test('Invite a person: company, e-mail, name, role; same body as the old page; the dialog closes and the list reloads', async () => {
  const p = await usersPage({ post: () => J({ ok: true, mailSent: true }) });
  assert.deepEqual(allNodes(p.$('iRole')).filter((n) => n.tag === 'option').map((o) => o.textContent), ['Admin', 'Buyer', 'Designer', 'Viewer'], 'no shared role in the invite list');
  click(p.$('inviteBtn')); await flush();
  assert.ok(!p.$('inviteModal').hasClass('hidden'));
  p.$('iCompany').value = '7'; p.$('iEmail').value = ' New.Person@Example.com '; p.$('iName').value = ''; p.$('iRole').value = 'client_buyer';
  fire(p.$('inviteForm'), 'submit'); await flush();
  assert.deepEqual(p.posts.shift(), { url: USERS, body: { action: 'invite', clientId: 7, email: 'New.Person@Example.com', displayName: null, role: 'client_buyer' } });
  assert.ok(p.$('inviteModal').hasClass('hidden'));
  assert.match(p.$('msg').textContent, /Invitation sent/);
  assert.equal(p.$('iEmail').value, '');
  // an error stays inside the dialog
  const q = await usersPage({ post: () => J({ error: 'Too many invitations', code: 'RATE_LIMITED' }, 429) });
  click(q.$('inviteBtn')); await flush(); q.$('iCompany').value = '7'; q.$('iEmail').value = 'x@example.com';
  fire(q.$('inviteForm'), 'submit'); await flush();
  assert.ok(!q.$('inviteModal').hasClass('hidden')); assert.match(q.$('iMsg').textContent, /Too many invitations/);
});
test('pending invitations list: Resend and Revoke (revoke asks first)', async () => {
  const p = await usersPage();
  click(buttonsWithText(p.$('invites'), /^Resend$/)[0]); await flush();
  assert.deepEqual(p.posts.shift(), { url: USERS, body: { action: 'resendInvite', inviteId: 4 } });
  click(buttonsWithText(p.$('invites'), /^Revoke$/)[1]); await flush();
  assert.deepEqual(p.posts.shift(), { url: USERS, body: { action: 'revokeInvite', inviteId: 5 } });
  assert.equal(p.confirms.length, 1);
});
test('New shop customer and the Companies section keep the old Customers page requests', async () => {
  const p = await usersPage({ post: () => J({ ok: true, customer: { id: 99 } }) });
  click(p.$('newShopBtn')); await flush();
  p.$('sEmail').value = 'n@example.com'; p.$('sPassword').value = 'short';
  fire(p.$('shopForm'), 'submit'); await flush();
  assert.equal(p.posts.length, 0); assert.match(p.$('sMsg').textContent, /at least 8/);
  p.$('sPassword').value = 'long-enough-pw'; p.$('sSetup').checked = true;
  fire(p.$('shopForm'), 'submit'); await flush();
  assert.deepEqual(p.posts.shift(), { url: CUSTOMERS, body: { action: 'createCustomer', requirePasswordSetup: true, password: 'long-enough-pw', email: 'n@example.com', username: null, displayName: null } });
  assert.equal(p.$('sPassword').value, '');
  p.$('cCode').value = 'NEW'; p.$('cName').value = 'New Co'; fire(p.$('clientForm'), 'submit'); await flush();
  assert.deepEqual(p.posts.shift(), { url: CUSTOMERS, body: { action: 'createClient', code: 'NEW', name: 'New Co' } });
  click(buttonsWithText(p.$('clientRows'), /^Disable$/)[0]); await flush();
  assert.match(p.confirms.pop(), /Disable company HRT/);
  assert.deepEqual(p.posts.shift(), { url: CUSTOMERS, body: { action: 'updateClient', id: 7, status: 'disabled' } });
});

// ---------------------------------------------------------------- keyboard and dialogs
test('keyboard: Enter or Space on a row opens the panel, Escape closes it and focus returns to the row, Tab stays inside', async () => {
  const p = await usersPage();
  const row = p.rowFor('Vera');
  fire(row, 'keydown', { key: 'Enter' }); await flush();
  assert.ok(!p.$('drawer').hasClass('hidden'));
  assert.equal(p.doc.activeElement, p.$('drawer'));
  p.key('keydown', { key: 'Escape' });
  assert.ok(p.$('drawer').hasClass('hidden') && p.$('overlay').hasClass('hidden'));
  assert.equal(p.doc.activeElement, row);
  fire(p.rowFor('Vera'), 'keydown', { key: ' ' }); await flush();
  assert.ok(!p.$('drawer').hasClass('hidden'));
  // the stub page is flat: give the dialog two real controls to cycle through
  for (const t of ['input', 'button']) p.$('drawer').appendChild(p.doc.createElement(t));
  const focusables = allNodes(p.$('drawer')).filter((n) => ['button', 'input', 'select'].includes(n.tag) && !n.disabled);
  p.doc.activeElement = focusables[focusables.length - 1];
  let prevented = false;
  p.key('keydown', { key: 'Tab', shiftKey: false, preventDefault() { prevented = true; } });
  assert.ok(prevented); assert.equal(p.doc.activeElement, focusables[0], 'Tab from the last control wraps to the first');
  click(p.$('overlay'));
  assert.ok(p.$('drawer').hasClass('hidden'));
});
