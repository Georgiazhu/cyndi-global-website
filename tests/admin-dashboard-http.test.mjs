// GET /api/admin/dashboard and GET /api/admin/project-list: admin cookie only, no-store, Server-Timing, countOnly, shapes.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-dashboard-http.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as dash from '../functions/api/admin/dashboard.js';
import * as plist from '../functions/api/admin/project-list.js';
import { jsonOf, keysOf, selHttpWorld } from './helpers/selection-http-fixture.mjs';

const SHIPMENTS_DDL = readFileSync(new URL('../migrations/0012_shipments.sql', import.meta.url), 'utf8');
const get = (w, handler, path, who) => w.call(handler.onRequestGet, path, { cookie: who ? w.cookies[who] : undefined });

test('both endpoints: no cookie, a customer session of every role and a signed-up user are 401; the admin gets 200', async () => {
  const w = await selHttpWorld();
  for (const [h, path] of [[dash, '/api/admin/dashboard'], [dash, '/api/admin/dashboard?countOnly=1'], [plist, '/api/admin/project-list']]) {
    for (const who of [undefined, 'admin', 'designer', 'viewer', 'buyer', 'signup']) {
      const res = await get(w, h, path, who);
      assert.equal(res.status, 401, `${path} ${who}`);
      assert.deepEqual(await jsonOf(res), await jsonOf(await get(w, h, path, undefined)), 'the same body as no cookie');
    }
    assert.equal((await get(w, h, path, 'cyndi')).status, 200, path);
  }
});

test('dashboard: no-store, Server-Timing with a statement count, ten cards; countOnly returns just the counts', async () => {
  const w = await selHttpWorld();
  w.sqlite.exec(SHIPMENTS_DDL);
  await get(w, dash, '/api/admin/dashboard', 'cyndi'); // warm
  const res = await get(w, dash, '/api/admin/dashboard', 'cyndi');
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.match(res.headers.get('Server-Timing'), /db;desc="stmts=15 rt=3"/);
  const body = await jsonOf(res);
  assert.equal(body.cards.length, 10);
  assert.deepEqual(Object.keys(body.counts).sort(), ['actionProjects', 'projects', 'requests', 'total']);
  const c = await get(w, dash, '/api/admin/dashboard?countOnly=1', 'cyndi');
  // 9 statements for the counts plus 2 for the release of overdue approvals (schema probe and one read) that the poll now also runs
  assert.match(c.headers.get('Server-Timing'), /stmts=11 rt=4/);
  assert.deepEqual(Object.keys(await jsonOf(c)), ['counts']);
});

test('project-list: every project with six steps and waiting on; clients for the filter; no price keys', async () => {
  const w = await selHttpWorld();
  const projB = await w.projectB();
  const res = await get(w, plist, '/api/admin/project-list', 'cyndi');
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.ok(res.headers.get('Server-Timing'));
  const body = await jsonOf(res);
  assert.equal(body.projects.length, 2);
  assert.deepEqual(body.projects.map((p) => p.projectNo).sort(), [w.projectNo, projB].sort());
  assert.equal(body.projects[0].steps.length, 6);
  assert.equal(body.clients.length, 2);
  assert.deepEqual(body.counts, { all: 2, cyndi: 0, client: 2, completed: 0, closed: 0 });
  assert.equal(body.truncated, false);
  assert.deepEqual([...keysOf(body)].filter((k) => /price|total$|amount/i.test(k)), []);
});
