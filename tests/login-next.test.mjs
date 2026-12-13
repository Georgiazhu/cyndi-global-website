import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../product-showcase/public/portal/login/index.html', import.meta.url), 'utf8');
const m = html.match(/const nextRaw = params\.get\('next'\);\nconst next = [^\n]+/);
assert.ok(m, 'login page next-target lines present');

function nextFor(search) {
  const ctx = { params: new URLSearchParams(search) };
  return vm.runInNewContext(m[0].replace(/^const /gm, 'var ') + '; next', ctx);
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

test('other portal pages default to the dashboard, not the Catalog', () => {
  for (const p of ['register', 'setup-password', 'login']) {
    const src = fs.readFileSync(new URL(`../product-showcase/public/portal/${p}/index.html`, import.meta.url), 'utf8');
    assert.match(src, /: '\/portal\/dashboard\/'/, p);
    assert.doesNotMatch(src, /: '\/showcase\/'/, p);
  }
});
