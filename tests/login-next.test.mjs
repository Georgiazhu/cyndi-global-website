import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const PORTAL = new URL('../product-showcase/public/portal/', import.meta.url);
const html = fs.readFileSync(new URL('login/index.html', PORTAL), 'utf8');
const helper = fs.readFileSync(new URL('portal-next.js', PORTAL), 'utf8');
const m = html.match(/const nextRaw = params\.get\('next'\);\nconst next = [^\n]+/);
assert.ok(m, 'login page next-target lines present');
// The login page line is run together with the real shared helper, in a sandbox on https://app.example.com.
function nextFor(search) {
  const ctx = { params: new URLSearchParams(search), URL, decodeURIComponent, location: { origin: 'https://app.example.com', pathname: '/portal/login/', search, hash: '' } };
  vm.createContext(ctx);
  vm.runInContext(helper, ctx);
  return vm.runInContext(m[0].replace(/^const /gm, 'var ') + '; next', ctx);
}
test('login: default destination is the Portal dashboard', () => {
  assert.equal(nextFor(''), '/portal/dashboard/');
});
test('login: explicit same-origin next is kept (Catalog return)', () => {
  assert.equal(nextFor('?next=' + encodeURIComponent('/showcase/?x=1')), '/showcase/?x=1');
});
test('login: protocol-relative or non-slash next falls back to the dashboard', () => {
  for (const v of ['//evil.test', 'https://evil.test/', 'evil', '']) {
    assert.equal(nextFor('?next=' + encodeURIComponent(v)), '/portal/dashboard/', v);
  }
});
test('login, register and setup-password take the destination from the one shared helper', () => {
  for (const p of ['login', 'register', 'setup-password']) {
    const src = fs.readFileSync(new URL(`${p}/index.html`, PORTAL), 'utf8');
    assert.match(src, /<script src="\/portal\/portal-next\.js"><\/script>/, p + ' loads the helper');
    assert.match(src, /PortalNext\.safe\(/, p + ' uses it');
    assert.doesNotMatch(src, /startsWith\('\/'\)/, p + ' has no private prefix check any more');
    assert.doesNotMatch(src, /: '\/showcase\/'/, p);
  }
});
