// Portal test plan, part 3: sign-in page script and the other pages that read ?next= (UI-10, AUTH next handling, ERR-03).
// Run: SHOWCASE_DIR=<showcase checkout> ~/.nvm/versions/node/v24.15.0/bin/node --test tests/e2e-portal/login.dom.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { boot, J, read, click, fire, flush, setValue } from './dom-world.mjs';

const ORIGIN = 'https://app.example.com';
function scriptOf(rel) { const all = [...read(rel).matchAll(/<script>([\s\S]*?)<\/script>/g)]; return all[all.length - 1][1]; }
async function login(search, { reply } = {}) {
  const loc = { search, href: ORIGIN + '/portal/login/' + search, pathname: '/portal/login/', replace() {} };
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

for (const [name, evil] of [['backslash', '/\\evil.example/x'], ['tab', '/\t/evil.example/x'], ['newline', '/\n/evil.example/x']]) {
  test(`AUTH next (open redirect, ${name}): "${JSON.stringify(evil).slice(1, -1)}" must not send the browser to another origin`, { todo: 'D-AUTH-NEXT: only "//" is rejected; browsers treat "/\\\\host" and "/<tab>/host" as "//host". Login, register and setup-password all share the check' }, async () => {
    const t = await login('?next=' + encodeURIComponent(evil));
    await t.go();
    assert.ok(sameOrigin(t.loc.href), 'login redirected to ' + JSON.stringify(t.loc.href) + ' = ' + new URL(t.loc.href, ORIGIN).origin);
  });
}

test('AUTH next: register and setup-password apply the same prefix check (the same bypasses reach them)', () => {
  const reg = /const nextUrl = [^\n]+/.exec(read('register/index.html'))[0];
  const setup = /location\.href=(\(nextRaw && [^\n]+);/.exec(read('setup-password/index.html'));
  assert.ok(reg && setup, 'both checks found');
  const run = (code) => vm.runInNewContext(code, {});
  for (const evil of ['/\\evil.example', '//evil.example', 'https://evil.example']) {
    const a = run(`const requestedNext = ${JSON.stringify(evil)}; ${reg}; nextUrl`);
    const c = run(`const nextRaw = ${JSON.stringify(evil)}; ${setup[1]}`);
    if (evil.startsWith('/\\')) { assert.equal(a, evil, 'register accepts the backslash form'); assert.equal(c, evil, 'setup-password accepts the backslash form'); }
    else { assert.equal(a, '/portal/dashboard/'); assert.equal(c, '/portal/dashboard/'); }
  }
});

test('ERR-03: a 401 in a Portal tab sends the visitor to the sign-in page with ?next= pointing back at the SAME screen', { todo: 'D-ERR03: the Requisitions tabs, the dashboard payload and tabs-common send next=/portal/dashboard/ (always Projects); team-tab sends no next; only the Inventory tab keeps its screen' }, async () => {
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

test('ERR-03 (inventory): the Inventory tab does keep its screen in next', () => {
  assert.match(read('dashboard/inventory-tab.js'), /login\/\?next=\/portal\/dashboard\/%3Fview%3Dinventory/);
});
