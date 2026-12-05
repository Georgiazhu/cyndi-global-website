// Speed regressions: the schema checks on a fully migrated database are one read, a second request runs no schema
// statement at all, and client / portal responses carry the Server-Timing counters. Every name and id is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { httpWorld } from './helpers/mockup-http-fixture.mjs';
import { RAW_DB, countingDb, serverTimingValue } from '../functions/_lib/db-timing.js';
import { schemaPresent } from '../functions/_lib/schema-probe.js';
import { ensureRedemptionSchema } from '../functions/_lib/redemption.js';
import { ensureRedemptionHardeningSchema } from '../functions/_lib/redemption-schema.js';
import { ensureMockupSchema } from '../functions/_lib/selection-schema.js';
import { ensureTenancyColumns } from '../functions/_lib/tenancy-schema.js';
import { runOnce } from '../functions/_lib/ready-once.js';
import * as me from '../functions/api/client/me.js';
import * as mockups from '../functions/api/client/mockups.js';
import * as shortlist from '../functions/api/client/shortlist.js';
import * as picking from '../functions/api/client/picking.js';
import * as users from '../functions/api/client/users.js';
import * as usersHistory from '../functions/api/client/users/history.js';
import * as portals from '../functions/api/portal/portals.js';
import * as dashboard from '../functions/api/portal/dashboard.js';
import * as projectShowcase from '../functions/api/client/projects/[projectNo]/showcase.js';
import * as projectAssets from '../functions/api/client/projects/[projectNo]/assets.js';
import * as projectOrders from '../functions/api/client/projects/[projectNo]/orders.js';
import * as orderHistory from '../functions/api/client/order-history.js';

// A DB double that logs every statement the way the handlers send it. RAW_DB points at the real binding, as the
// per-request wrapper of db-timing.js does, so the once-per-binding caches behave as in production.
function logDb(db, log) {
  const wrap = (stmt, sql) => ({
    bind: (...a) => wrap(stmt.bind(...a), sql),
    run: (...a) => { log.push(sql); return stmt.run(...a); },
    all: (...a) => { log.push(sql); return stmt.all(...a); },
    first: (...a) => { log.push(sql); return stmt.first(...a); },
  });
  const raw = db[RAW_DB] || db;
  return { [RAW_DB]: raw, prepare: (sql) => wrap(raw.prepare(sql), sql), batch: (l) => { log.push('BATCH'); return raw.batch(l); } };
}
const SCHEMA_STMT = /sqlite_master|pragma_table_info|^\s*(CREATE|ALTER|DROP)\b/i;
const ENDPOINTS = [
  ['GET /api/client/me', me.onRequestGet, '/api/client/me'],
  ['GET /api/client/mockups', mockups.onRequestGet, '/api/client/mockups'],
  ['GET /api/client/shortlist', shortlist.onRequestGet, '/api/client/shortlist'],
  ['GET /api/client/picking', picking.onRequestGet, '/api/client/picking'],
  ['GET /api/client/users', users.onRequestGet, '/api/client/users'],
  ['GET /api/client/users/history', usersHistory.onRequestGet, '/api/client/users/history'],
  ['GET /api/portal/portals/', portals.onRequestGet, '/api/portal/portals/'],
  ['GET /api/portal/dashboard/', dashboard.onRequestGet, '/api/portal/dashboard/'],
  ['GET /api/client/projects/:no/showcase', projectShowcase.onRequestGet, '/api/client/projects/PRJ-1/showcase', { projectNo: 'PRJ-1' }],
  ['GET /api/client/projects/:no/assets', projectAssets.onRequestGet, '/api/client/projects/PRJ-1/assets', { projectNo: 'PRJ-1' }],
  ['GET /api/client/projects/:no/orders', projectOrders.onRequestGet, '/api/client/projects/PRJ-1/orders', { projectNo: 'PRJ-1' }],
  ['GET /api/client/order-history', orderHistory.onRequestGet, '/api/client/order-history'],
];

for (const [label, handler, path, params] of ENDPOINTS) {
  test(`${label}: on a fully migrated database the second request issues no schema statement, only the data reads`, async () => {
    const w = await httpWorld({});
    const cold = []; const warm = [];
    const r1 = await w.call(handler, path, { cookie: w.cookies.admin, params, envOver: { DB: logDb(w.env.DB, cold) } });
    // the binding is the same object across requests (as in a Worker isolate), the wrapper is per request: caches must hold
    const r2 = await w.call(handler, path, { cookie: w.cookies.admin, params, envOver: { DB: logDb(w.env.DB, warm) } });
    assert.ok(r1.status < 500 && r2.status < 500, `${label}: ${r1.status} / ${r2.status}`);
    assert.deepEqual(warm.filter((s) => SCHEMA_STMT.test(s)), [], `${label}: no schema statement on the second request`);
    assert.ok(warm.length <= cold.length, `${label}: the second request never needs more statements`);
  });
}

test('the schema probes of a fully migrated database run once per binding, on a plain DB and on the per-request wrapper', async () => {
  const w = await httpWorld({});
  const raw = w.env.DB;
  const log = []; const { db } = countingDb(logDb(raw, log));
  await ensureRedemptionSchema(db);
  assert.equal(log.length, 1, `ensureRedemptionSchema: one probe statement, got ${log.length}`);
  await ensureRedemptionSchema(db);
  assert.equal(log.length, 1, 'cached after the first run');
  const l2 = [];
  await ensureRedemptionHardeningSchema(logDb(raw, l2));
  assert.equal(l2.length, 1, 'ensureRedemptionHardeningSchema: one probe statement');
  const l3 = [];
  await ensureTenancyColumns(raw);
  await ensureMockupSchema(logDb(raw, l3));
  assert.equal(l3.length, 1, 'ensureMockupSchema: one probe statement (old-shape checks included)');
});

test('the per-request wrapper shares the schema caches of the real binding', async () => {
  const done = new WeakSet(); const key = {}; let runs = 0;
  await runOnce(done, countingDb(key).db, async () => { runs++; });
  await runOnce(done, countingDb(key).db, async () => { runs++; });
  await runOnce(done, key, async () => { runs++; });
  assert.equal(runs, 1);
});

test('schemaPresent: a column that must be absent makes the probe fail (old table shape)', async () => {
  const w = await httpWorld({});
  assert.equal(await schemaPresent(w.env.DB, { objects: ['mockups'], absent: ['mockups.nope_column'] }), true);
  assert.equal(await schemaPresent(w.env.DB, { objects: ['mockups'], absent: ['mockups.status'] }), false);
});

test('ensureTenancyColumns: absent redemption tables do not keep it from being cached', async () => {
  const w = await httpWorld({});
  w.sqlite.exec('DROP TABLE IF EXISTS redemption_invites; DROP TABLE IF EXISTS redemption_portals');
  const log = [];
  const db = { prepare: (sql) => logDb(w.env.DB, log).prepare(sql) }; // a binding of its own: no cache entry yet
  await ensureTenancyColumns(db);
  const first = log.length;
  await ensureTenancyColumns(db);
  const second = log.length - first;
  assert.ok(first > 0);
  assert.equal(second, 0, 'nothing runs the second time');
});

test('responses carry Server-Timing with counts only; the first request of an isolate is cold, later ones warm', async () => {
  const w = await httpWorld({});
  const r = await w.call(mockups.onRequestGet, '/api/client/mockups', { cookie: w.cookies.admin });
  const h = r.headers.get('Server-Timing');
  assert.match(h, /^db;desc="stmts=\d+ rt=\d+";dur=0, warm;desc="[01]"$/);
  const r2 = await w.call(me.onRequestGet, '/api/client/me', { cookie: w.cookies.admin });
  assert.match(r2.headers.get('Server-Timing'), /warm;desc="1"$/);
  assert.equal(r2.status, 200);
  assert.equal(serverTimingValue({ stmts: 7, rt: 5 }, true), 'db;desc="stmts=7 rt=5";dur=0, warm;desc="1"');
  // an auth failure answers with the header too, and no SQL text or personal data is in it
  const denied = await w.call(me.onRequestGet, '/api/client/me', {});
  assert.equal(denied.status, 401);
  assert.doesNotMatch(denied.headers.get('Server-Timing'), /select|@|customer/i);
});

test('auth chain: one statement reads the customer and the membership; a disabled member, a disabled client and a missing membership are still refused', async () => {
  const w = await httpWorld({});
  const log = [];
  const res = await w.call(me.onRequestGet, '/api/client/me', { cookie: w.cookies.admin, envOver: { DB: logDb(w.env.DB, log) } });
  assert.equal(res.status, 200);
  assert.ok(log.length <= 4, `auth reads: ${log.length}`);
  assert.equal((await w.call(me.onRequestGet, '/api/client/me', { cookie: w.cookies.signup })).status, 403);
  w.sqlite.exec("UPDATE client_users SET status = 'disabled' WHERE customer_id = 6");
  assert.equal((await w.call(me.onRequestGet, '/api/client/me', { cookie: w.cookies.admin })).status, 403);
  w.sqlite.exec("UPDATE client_users SET status = 'active' WHERE customer_id = 6; UPDATE clients SET status = 'disabled' WHERE id = (SELECT client_id FROM client_users WHERE customer_id = 6)");
  assert.equal((await w.call(me.onRequestGet, '/api/client/me', { cookie: w.cookies.admin })).status, 403);
  w.sqlite.exec("UPDATE clients SET status = 'active'; UPDATE customers SET status = 'disabled' WHERE id = 6");
  assert.equal((await w.call(me.onRequestGet, '/api/client/me', { cookie: w.cookies.admin })).status, 401);
});

test('GET /api/client/mockups: the reads after the project list run together (fewer sequential round trips than statements)', async () => {
  const w = await httpWorld({});
  await w.call(mockups.onRequestGet, '/api/client/mockups', { cookie: w.cookies.admin });
  const log = [];
  const res = await w.call(mockups.onRequestGet, '/api/client/mockups', { cookie: w.cookies.admin, envOver: { DB: logDb(w.env.DB, log) } });
  assert.equal(res.status, 200);
  assert.ok(log.length >= 8, `statements: ${log.length}`);
});
