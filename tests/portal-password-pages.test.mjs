// A05 / A06: the forgot-password and reset-password pages. The inline scripts run in node:vm against a tiny DOM and a scripted fetch.
// The server endpoints are unchanged; messages stay generic. Run: node --test tests/portal-password-pages.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { Node } from './helpers/tabs-dom-stub.mjs';
const PORTAL = new URL('../product-showcase/public/portal/', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, PORTAL), 'utf8');
const script = (rel) => /<script>([\s\S]*?)<\/script>/.exec(read(rel))[1];
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
// Builds the elements named by ids; `.msg` starts hidden by its stylesheet, like the page (display none unless .err / .ok).
function page(rel, { ids, search = '', stored = {}, routes }) {
  const doc = { createElement: (t) => new Node(t, doc), createTextNode(t) { const n = new Node('#text', doc); n.isText = true; n.text = String(t); return n; } };
  const el = {};
  for (const id of ids) { el[id] = new Node('div', doc); el[id].setAttribute('id', id); }
  const calls = []; const store = { ...stored };
  const hrefs = [];
  const sandbox = {
    document: { querySelector: (s) => el[s.slice(1)], activeElement: null },
    URLSearchParams, encodeURIComponent, setTimeout,
    sessionStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    location: { search, set href(v) { hrefs.push(v); }, get href() { return hrefs[hrefs.length - 1] || ''; } },
    fetch: (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); const r = routes(url); return Promise.resolve({ ok: r.status < 300, json: () => Promise.resolve(r.json) }); },
  };
  sandbox.document.querySelector = (s) => el[s.slice(1)];
  Object.values(el).forEach((n) => { n.focus = () => { sandbox.document.activeElement = n; }; });
  vm.createContext(sandbox);
  vm.runInContext(script(rel), sandbox);
  return { el, calls, hrefs, sandbox, store };
}
const submit = (p) => p.el.f.listeners.filter((l) => l.type === 'submit').forEach((l) => l.fn({ preventDefault() {} }));
const visible = (n) => n.style.display !== 'none' && /\b(err|ok)\b/.test(n.className);

test('A05: after the code is requested the message is visible and the Continue button is enabled and leads to the reset page with the e-mail', async () => {
  const p = page('forgot-password/index.html', { ids: ['f', 'msg', 'submit', 'email'], routes: () => ({ status: 200, json: { ok: true } }) });
  p.el.email.value = 'ann@example.com';
  submit(p); await flush();
  assert.deepEqual(p.calls.map((c) => [c.url, c.body]), [['/api/password-reset/request', { email: 'ann@example.com' }]]);
  assert.ok(visible(p.el.msg), 'the message is shown');
  assert.match(p.el.msg.textContent, /If an account exists/);
  assert.equal(p.el.submit.disabled, false, 'the button can be clicked');
  assert.equal(p.el.submit.textContent, 'Continue to verification');
  assert.equal(p.store.portalResetEmail, 'ann@example.com');
  p.el.submit.onclick();
  assert.deepEqual(p.hrefs, ['/portal/reset-password/?email=ann%40example.com']);
});
test('A05: a failed request shows the reason and lets the person try again', async () => {
  const p = page('forgot-password/index.html', { ids: ['f', 'msg', 'submit', 'email'], routes: () => ({ status: 429, json: { error: 'Too many requests' } }) });
  p.el.email.value = 'ann@example.com';
  submit(p); await flush();
  assert.ok(visible(p.el.msg)); assert.equal(p.el.msg.textContent, 'Too many requests');
  assert.equal(p.el.submit.disabled, false); assert.equal(p.el.submit.textContent, 'Send verification code');
});
const RESET_IDS = ['f', 'msg', 'submit', 'email', 'code', 'p1', 'p2', 'r8', 'ru', 'rn', 'rm', 'resend'];
test('A06: every reset error is visible and moves focus to the field that needs fixing; a wrong code offers a new code for the same e-mail', async () => {
  const p = page('reset-password/index.html', { ids: RESET_IDS, search: '?email=ann%40example.com', routes: () => ({ status: 400, json: { error: 'Invalid or expired code' } }) });
  assert.equal(p.el.email.value, 'ann@example.com');
  // bad code format
  p.el.code.value = '12';
  submit(p); await flush();
  assert.ok(visible(p.el.msg), 'format error is visible'); assert.match(p.el.msg.textContent, /6-digit code/);
  assert.equal(p.sandbox.document.activeElement, p.el.code);
  // password rules
  p.el.code.value = '123456'; p.el.p1.value = 'weak'; p.el.p2.value = 'weak';
  submit(p); await flush();
  assert.ok(visible(p.el.msg)); assert.match(p.el.msg.textContent, /password requirements/);
  assert.equal(p.sandbox.document.activeElement, p.el.p1);
  // server refuses the code
  p.el.p1.value = 'Strong123'; p.el.p2.value = 'Strong123';
  submit(p); await flush();
  assert.deepEqual(p.calls.map((c) => c.url), ['/api/password-reset/verify']);
  assert.ok(visible(p.el.msg)); assert.equal(p.el.msg.textContent, 'Invalid or expired code');
  assert.equal(p.sandbox.document.activeElement, p.el.code);
  assert.equal(p.el.submit.disabled, false);
  assert.equal(p.el.resend.style.display === 'none', false, 'the resend link is shown');
});
test('A06: the page markup has a resend link to the forgot-password page; no account is named in any message', () => {
  const html = read('reset-password/index.html');
  assert.match(html, /id="resend"[^>]*href="\/portal\/forgot-password\/"/);
  assert.match(script('reset-password/index.html'), /#resend[\s\S]{0,200}encodeURIComponent/);
  const src = script('reset-password/index.html') + script('forgot-password/index.html');
  assert.doesNotMatch(src, /no account|not registered|does not exist|unknown (user|email)/i);
  assert.doesNotMatch(src, /innerHTML/);
});
