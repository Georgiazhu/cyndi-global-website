// Every link the Dashboard cards, the Projects list and the request list can emit opens a page that exists in this release.
// Links go through CyndiAdminShell.projectUrl; SHIPPED_STEPS says which step pages exist. Run: node --test tests/admin-links.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { CARDS } from '../functions/_lib/admin-dashboard.js';
import { NEED_KEYS } from '../functions/_lib/admin-project-steps.js';
import { boot, src } from './helpers/tabs-dom-stub.mjs';

const ADMIN = new URL('../product-showcase/public/admin/', import.meta.url);
const exists = (p) => existsSync(new URL(p.replace(/^\/admin\//, ''), ADMIN));
const STEPS = ['brief', 'showcase', 'shortlist', 'mockups', 'order'];
const EXTRAS = [{}, { mockup: 3 }, { order: 'ORD-26-002-01' }, { panel: 'requests' }, { mockup: 3, anchor: 'thread' }];
// the hash the old workbench understands: the regular expression of openFromHash in project-tabs.js
const tabsSrc = readFileSync(new URL('project-tabs.js', ADMIN), 'utf8');
const hashRe = new RegExp(/var m = \/(.+?)\/\.exec\(String\(\(global\.location/.exec(tabsSrc)[1]);

function shell(shipped = {}) {
  const b = boot({ page: 'admin', files: [], globals: { AdminAuth: { user: () => null } } });
  vm.runInContext(src('admin/admin-shell.js'), b.sandbox, { filename: 'admin-shell.js' });
  Object.assign(b.sandbox.CyndiAdminShell.SHIPPED_STEPS, shipped);
  return b.sandbox.CyndiAdminShell;
}

test('phase A: every project link from every step and extra opens an existing page; workbench hashes match the old page regular expression', () => {
  const S = shell();
  for (const step of STEPS) for (const extra of EXTRAS) {
    const url = S.projectUrl('PRJ-26-002', step, extra);
    const [pathAndQuery, hash = ''] = url.split('#');
    const path = pathAndQuery.split('?')[0];
    assert.ok(exists(path), `${url}: ${path} exists`);
    if (path.endsWith('project-workbench.html')) assert.match('#' + hash, hashRe, url);
  }
  assert.ok(hashRe.test('#project=PRJ-26-002&tab=orders'), 'the workbench accepts tab=orders');
});

test('every footer link of a card opens an existing page with filter keys the list understands', () => {
  const pageSrc = readFileSync(new URL('admin-projects.js', ADMIN), 'utf8');
  for (const c of CARDS) {
    const href = c.href || `/admin/projects.html?needs=${c.needs.join(',')}`;
    const [path, query = ''] = href.split('?');
    assert.ok(exists(path), href);
    for (const k of new URLSearchParams(query).get('needs')?.split(',') || []) {
      assert.ok(NEED_KEYS.includes(k), `${k} is a need key`);
      assert.ok(pageSrc.includes(`'${k}'`), `${k} is a filter key of the list`);
    }
  }
  assert.deepEqual(CARDS.map((c) => c.key).length, 10);
});

test('the steps the Dashboard rows name are real steps; the strip links open the list', () => {
  const lib = readFileSync(new URL('../functions/_lib/admin-dashboard.js', import.meta.url), 'utf8');
  for (const m of lib.matchAll(/link: \{ step: '(\w+)'/g)) assert.ok(STEPS.includes(m[1]), m[1]);
  for (const m of lib.matchAll(/step: '(\w+)'/g)) assert.ok(STEPS.includes(m[1]), m[1]);
  const page = readFileSync(new URL('admin-dashboard.js', ADMIN), 'utf8');
  assert.ok(exists('/admin/projects.html'));
  for (const m of page.matchAll(/href: '(\/admin\/[\w.-]+)/g)) assert.ok(exists(m[1]), m[1]);
});

test('later phases: a step in SHIPPED_STEPS links to project.html, so SHIPPED_STEPS may only name steps once that page exists', () => {
  const S = shell({ showcase: true });
  assert.equal(S.projectUrl('PRJ-26-002', 'showcase', { panel: 'requests' }), '/admin/project.html?project=PRJ-26-002&step=showcase&panel=requests');
  const shipped = Object.keys(shell().SHIPPED_STEPS);
  if (shipped.length) assert.ok(exists('/admin/project.html'), `SHIPPED_STEPS names ${shipped} but project.html does not exist`);
});
test('phase B: every step opens project.html; the Mockups and Purchase order placeholders link to workbench hashes the old page understands', () => {
  const S = shell({ brief: true, showcase: true, shortlist: true, mockups: true, order: true });
  for (const step of STEPS) for (const extra of EXTRAS) {
    const url = S.projectUrl('PRJ-26-002', step, extra);
    assert.ok(url.startsWith('/admin/project.html?project=PRJ-26-002&step=' + step), url);
    assert.ok(exists(url.split('?')[0]), url);
  }
  for (const step of [undefined, 'brief', 'showcase', 'shortlist', 'mockups', 'order']) {
    const url = S.workbenchUrl('PRJ-26-002', step);
    assert.ok(exists(url.split('#')[0]), url);
    assert.match(url.slice(url.indexOf('#')), hashRe, url);
  }
  assert.equal(S.projectUrl('PRJ-26-002'), '/admin/project.html?project=PRJ-26-002');
  assert.deepEqual(Object.keys(shell().SHIPPED_STEPS).sort(), ['brief', 'mockups', 'order', 'shortlist', 'showcase']);
  const page = readFileSync(new URL('admin-project.js', ADMIN), 'utf8');
  for (const m of page.matchAll(/'(\/admin\/[\w.-]+\.html)/g)) assert.ok(exists(m[1]), m[1]);
});
