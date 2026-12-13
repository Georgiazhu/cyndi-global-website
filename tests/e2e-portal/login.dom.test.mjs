// Portal test plan, part 3: sign-in page script and the other pages that read ?next= (UI-10, AUTH next handling, ERR-03).
// Run: SHOWCASE_DIR=<showcase checkout> ~/.nvm/versions/node/v24.15.0/bin/node --test tests/e2e-portal/login.dom.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { boot, J, read, click, fire, flush, setValue } from './dom-world.mjs';

const ORIGIN = 'https://app.example.com';
function scriptOf(rel) { const all = [...read(rel).matchAll(/<script>([\s\S]*?)<\/script>/g)]; return all[all.length - 1][1]; }
async function login(search, { reply } = {}) {
  const loc = { search, hash: '', origin: ORIGIN, href: ORIGIN + '/portal/login/' + search, pathname: '/portal/login/', replace() {} };
  const b = boot({ page: 'portal', files: [], routes: (u, m, body) => (u === '/api/login' ? (reply || J({ ok: true, user: { mustChangePassword: false } })) : undefined), globals: { location: loc, AbortController, Promise } });
  const mk = (tag, id, extra = {}) => { const n = b.doc.createElement(tag); n.setAttribute('id', id); Object.assign(n, extra); b.doc.body.appendChild(n); return n; };
  const form = mk('form', 'f'); const email = mk('input', 'email'); const pw = mk('input', 'pw');
  const submit = mk('button', 'submit'); submit.textContent = 'Sign in';
  const create = mk('a', 'createAccount'); const msg = mk('div', 'msg'); msg.style = {};
  vm.runInContext(scriptOf('login/index.html'), b.sandbox, { filename: 'login/index.html' });
  email.value = 'a@example.invalid'; pw.value = 'x';
  const go = async () => { fire(form, 'submit'); await flush(); };
  return { b, loc, create, submit, msg, go };
}
const sameOrigin = (target) => { try { return new URL(target, ORIGIN + '/portal/login/').origin === ORIGIN; } catch { return false; } };

test('UI-10: sign in with no next lands on /portal/dashboard/ and the "Create account" link keeps the same default', async () => {
  const t = await login('');
  assert.equal(t.create.href, '/portal/register/?next=' + encodeURIComponent('/portal/dashboard/'));
  await t.go();
  assert.equal(t.loc.href, '/portal/dashboard/');
});

test('UI-10: a same-origin ?next= is honoured (deep link back to the screen), also after a forced password change', async () => {
  const t = await login('?next=' + encodeURIComponent('/portal/dashboard/?view=inventory'));
  await t.go();
  assert.equal(t.loc.href, '/portal/dashboard/?view=inventory');
  const u = await login('?next=' + encodeURIComponent('/portal/dashboard/?view=team'), { reply: J({ ok: true, user: { mustChangePassword: true } }) });
  await u.go();
  assert.equal(u.loc.href, '/portal/setup-password/?next=' + encodeURIComponent('/portal/dashboard/?view=team'));
});

test('AUTH next: absolute, protocol-relative and script URLs are ignored in favour of /portal/dashboard/', async () => {
  for (const evil of ['https://evil.example/x', '//evil.example', 'javascript:alert(1)', 'portal/dashboard/']) {
    const t = await login('?next=' + encodeURIComponent(evil));
    await t.go();
    assert.equal(t.loc.href, '/portal/dashboard/', evil);
  }
});

for (const [name, evil] of [['backslash', '/\\evil.example/x'], ['tab', '/\t/evil.example/x'], ['newline', '/\n/evil.example/x'], ['encoded slashes', '%2F%2Fevil.example'], ['encoded backslash', '/%5Cevil.example'], ['encoded slash pair', '/%2F%2Fevil.example']]) {
  test(`AUTH next (open redirect, ${name}): "${JSON.stringify(evil).slice(1, -1)}" must not send the browser to another origin`, async () => {
    const t = await login('?next=' + encodeURIComponent(evil));
    await t.go();
    assert.ok(sameOrigin(t.loc.href), 'login redirected to ' + JSON.stringify(t.loc.href) + ' = ' + new URL(t.loc.href, ORIGIN).origin);
  });
}

test('AUTH next: valid same-site paths are kept (Catalog return, Portal deep links)', async () => {
  for (const ok of ['/showcase/?x=1', '/portal/dashboard/?view=inventory']) {
    const t = await login('?next=' + encodeURIComponent(ok));
    await t.go();
    assert.equal(t.loc.href, ok);
  }
});
test('AUTH next: register and setup-password take the destination from the same shared helper as sign-in', async () => {
  const helper = read('portal-next.js');
  for (const page of ['login', 'register', 'setup-password']) assert.match(read(page + '/index.html'), /<script src="\/portal\/portal-next\.js"><\/script>/, page);
  const reg = /const nextUrl = [^\n]+/.exec(read('register/index.html'))[0];
  const setup = /location\.href=(PortalNext\.safe\(nextRaw\));/.exec(read('setup-password/index.html'));
  assert.ok(reg && setup, 'both uses found');
  const run = (code) => { const ctx = { URL, decodeURIComponent, location: { origin: ORIGIN, pathname: '/portal/register/', search: '', hash: '' } }; vm.createContext(ctx); vm.runInContext(helper, ctx); return vm.runInContext(code, ctx); };
  const cases = { '/\\evil.example': '/portal/dashboard/', '/\t/evil.example': '/portal/dashboard/', '%2F%2Fevil.example': '/portal/dashboard/', '/%5Cevil.example': '/portal/dashboard/',
    'javascript:alert(1)': '/portal/dashboard/', 'https://evil.example': '/portal/dashboard/', '//evil.example': '/portal/dashboard/', '/showcase/?x=1': '/showcase/?x=1', '/portal/dashboard/?view=inventory': '/portal/dashboard/?view=inventory' };
  for (const [input, want] of Object.entries(cases)) {
    assert.equal(run(`var requestedNext = ${JSON.stringify(input)}; ${reg.replace(/^const /, 'var ')}; nextUrl`), want, 'register: ' + JSON.stringify(input));
    assert.equal(run(`var nextRaw = ${JSON.stringify(input)}; ${setup[1]}`), want, 'setup-password: ' + JSON.stringify(input));
  }
});
test('ERR-03: a 401 in a Portal tab sends the visitor to the sign-in page with ?next= pointing back at the SAME screen', async () => {
  const targets = [];
  for (const kind of ['shipping', 'personal', 'public']) {
    const { mountTab } = await import('./dom-world.mjs');
    const b = await mountTab(kind, { search: '?view=requisitions', routes: () => J({ error: 'not signed in' }, 401) });
    targets.push(b.replaced[0]);
  }
  for (const t of targets) {
    assert.ok(t && /^\/portal\/login\/\?next=/.test(t), 'redirected to login: ' + t);
    assert.match(decodeURIComponent(t), /view=requisitions/, 'next keeps the screen: ' + t);
  }
});

test('ERR-03 (every 401 path): no Portal script or page sends the visitor to a fixed screen; all use the shared helper', () => {
  for (const f of ['dashboard/index.html', 'dashboard/tabs-common.js', 'dashboard/team-tab.js', 'dashboard/shipping-tab.js', 'dashboard/personal-links-tab.js', 'dashboard/public-link-tab.js']) {
    const code = read(f);
    assert.doesNotMatch(code, /login\/\?next=\/portal\/dashboard\/'/, f + ' has a fixed next');
    assert.match(code, /PortalNext/, f + ' uses the helper');
    if (f !== 'dashboard/index.html') assert.doesNotMatch(code, /replace\('\/portal\/login\/'\)/, f + ' has a login redirect without next');
  }
  const page = read('dashboard/index.html');
  assert.match(page, /<script src="\/portal\/portal-next\.js[^"]*"><\/script>/);
  assert.equal((page.match(/location\.replace\(PortalNext\.loginUrl\(\)\)/g) || []).length, 3, 'payload 401, no session, session guard error');
});
test('ERR-03 (inventory): the Inventory tab does keep its screen in next', () => {
  assert.match(read('dashboard/inventory-tab.js'), /login\/\?next=\/portal\/dashboard\/%3Fview%3Dinventory/);
});
