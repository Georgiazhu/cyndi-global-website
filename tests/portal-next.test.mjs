// The shared "next" helper of the Portal pages (open redirect after sign-in, 401 return path).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const helper = fs.readFileSync(new URL('../product-showcase/public/portal/portal-next.js', import.meta.url), 'utf8');
const ORIGIN = 'https://app.example.com';
function load(location = { origin: ORIGIN, pathname: '/portal/dashboard/', search: '', hash: '' }) {
  const ctx = { URL, decodeURIComponent, encodeURIComponent, location };
  vm.createContext(ctx);
  vm.runInContext(helper, ctx);
  return ctx.PortalNext;
}
const DEFAULT = '/portal/dashboard/';
test('PortalNext.safe: same-site relative paths are kept', () => {
  const N = load();
  for (const ok of ['/showcase/?x=1', '/portal/dashboard/?view=inventory', '/portal/dashboard/?view=requisitions&sub=personal#top', '/a?q=a%20b', '/']) {
    assert.equal(N.safe(ok), ok);
  }
});
test('PortalNext.safe: every way to reach another site, or a script, falls back to the dashboard', () => {
  const N = load();
  const bad = [
    '//evil.example', '///evil.example', '/\\evil.example', '/\\\\evil.example', '/\t/evil.example', '/\n/evil.example', '/\r/evil.example', '/ /evil.example',
    '\t//evil.example', ' /x', '/x\ny', '/x\\y', '/%5Cevil.example', '/%2F%2Fevil.example', '/%09/evil.example', '/%0a/evil.example',
    '%2F%2Fevil.example', '%5Cevil.example', 'javascript:alert(1)', 'https://evil.example', 'https://evil.example/x', 'http://evil.example', 'data:text/html,x',
    'evil.example', 'portal/dashboard/', '', null, undefined, 42, {}, '/%E0%A4%A', '/' + 'a'.repeat(2100),
  ];
  for (const v of bad) assert.equal(N.safe(v), DEFAULT, JSON.stringify(v));
});
test('PortalNext.safe: a value that resolves to another origin is refused even if it looks like a path', () => {
  const N = load();
  // A browser resolves these against the page origin; the helper checks the resolved origin as well as the shape.
  for (const v of ['/\\evil.example', '/\t/evil.example', '//evil.example']) assert.notEqual(new URL(v, ORIGIN).origin, ORIGIN, 'precondition: a browser sends ' + JSON.stringify(v) + ' to another site');
  for (const v of ['/\\evil.example', '/\t/evil.example', '//evil.example']) assert.equal(N.safe(v), DEFAULT);
});
test('PortalNext.here / loginUrl: the 401 return path keeps path, query and hash', () => {
  const N = load({ origin: ORIGIN, pathname: '/portal/dashboard/', search: '?view=requisitions&sub=public', hash: '#x' });
  assert.equal(N.here(), '/portal/dashboard/?view=requisitions&sub=public#x');
  assert.equal(N.loginUrl(), '/portal/login/?next=' + encodeURIComponent('/portal/dashboard/?view=requisitions&sub=public#x'));
  const plain = load();
  assert.equal(plain.loginUrl(), '/portal/login/?next=' + encodeURIComponent('/portal/dashboard/'));
});
test('PortalNext.loginUrl: a page whose own address would not pass the check sends the default', () => {
  const N = load({ origin: ORIGIN, pathname: '/portal/dash board/', search: '', hash: '' });
  assert.equal(N.loginUrl(), '/portal/login/?next=' + encodeURIComponent(DEFAULT));
});
