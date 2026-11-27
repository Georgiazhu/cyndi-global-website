// S1 shared libraries: guardStmt, throttle, Turnstile, same-origin, capped JSON, audit, schema ensure.
// Run: node --test tests/s1-libs.test.mjs   (Node >= 22.5)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1 } from './helpers/d1.mjs';
import { fixture } from './helpers/redemption-fixture.mjs';
import { guardStmt, isBatchGuardError, rdxBind } from '../functions/_lib/batch-guard.js';
import {
  THROTTLE_LIMITS, clientIp, ipAuditHash, ipKey, readCappedJson, sameOriginOk, throttleAdd, throttleHit,
  throttlePeek, verifyTurnstile, TURNSTILE_VERIFY_URL,
} from '../functions/_lib/public-guard.js';
import { auditStatement, auditWrite } from '../functions/_lib/audit.js';
import { ensureRedemptionSchema } from '../functions/_lib/redemption.js';
import { isRedemptionOrderNo } from '../functions/_lib/orders.js';

test('guardStmt: a true condition passes, a false one aborts the batch and rolls everything back', async () => {
  const { db, sqlite } = await fixture();
  sqlite.exec('CREATE TABLE t (n INTEGER)');
  await db.batch([db.prepare('INSERT INTO t VALUES (1)'), guardStmt(db, '?1 = 1', [1])]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM t').get().n, 1);
  await assert.rejects(
    () => db.batch([db.prepare('INSERT INTO t VALUES (2)'), guardStmt(db, '?1 = 1', [2]), db.prepare('INSERT INTO t VALUES (3)')]),
    (e) => isBatchGuardError(e),
  );
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM t').get().n, 1, 'the earlier INSERT was rolled back too');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM batch_guard').get().n, 0, 'sentinel table stays empty');
});

test('guardStmt: a NULL condition fails closed (it must not silently pass)', async () => {
  const { db, sqlite } = await fixture();
  sqlite.exec('CREATE TABLE t (n INTEGER)');
  await assert.rejects(
    () => db.batch([db.prepare('INSERT INTO t VALUES (1)'), guardStmt(db, 'NULL')]),
    (e) => isBatchGuardError(e),
  );
  await assert.rejects(
    () => db.batch([db.prepare('INSERT INTO t VALUES (1)'), guardStmt(db, '(SELECT n FROM t WHERE n = 99) = 1')]),
    (e) => isBatchGuardError(e),
  );
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM t').get().n, 0);
});

test('rdxBind binds only up to the highest ?N the SQL uses', async () => {
  const { db } = await fixture();
  const row = await rdxBind(db, 'SELECT ?1 AS a, ?3 AS c', [1, 2, 3, 4, 5]).first();
  assert.deepEqual({ ...row }, { a: 1, c: 3 });
});

test('throttle: counts per window, rolls over, peek does not count, add never limits', async () => {
  const { db } = await fixture();
  const cfg = { limit: 3, windowSec: 60 };
  const t0 = Date.UTC(2026, 0, 1, 12, 0, 10);
  const hits = [];
  for (let i = 0; i < 4; i++) hits.push(await throttleHit(db, 'k', cfg, t0));
  assert.deepEqual(hits.map((h) => h.count), [1, 2, 3, 4]);
  assert.deepEqual(hits.map((h) => h.limited), [false, false, false, true]);
  assert.equal(hits[3].retryAfter, 50, 'seconds until the window ends');
  assert.equal(await throttlePeek(db, 'k', 60, t0), 4, 'peek reads without counting');
  assert.equal(await throttlePeek(db, 'k', 60, t0), 4);
  assert.equal((await throttleHit(db, 'k', cfg, t0 + 61_000)).count, 1, 'next window starts again');
  assert.equal((await throttleHit(db, 'other', cfg, t0)).count, 1, 'keys are independent');
  await throttleAdd(db, 'day', 86400, 5, t0);
  await throttleAdd(db, 'day', 86400, 3, t0);
  assert.equal(await throttlePeek(db, 'day', 86400, t0), 8);
});

test('throttle: a missing table throws, so callers can fail closed', async () => {
  const db = d1(new DatabaseSync(':memory:'));
  await assert.rejects(() => throttleHit(db, 'k', { limit: 1, windowSec: 60 }), /no such table/i);
});

test('verifyTurnstile: success, failure, provider error, missing token, missing keys', async () => {
  const env = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };
  const calls = [];
  const fetchOk = async (url, init) => { calls.push({ url, body: String(init.body) }); return { ok: true, json: async () => ({ success: true }) }; };
  assert.deepEqual(await verifyTurnstile(env, 'tok', '203.0.113.9', fetchOk), { ok: true });
  assert.equal(calls[0].url, TURNSTILE_VERIFY_URL);
  assert.match(calls[0].body, /secret=1x0+AA/);
  assert.match(calls[0].body, /response=tok/);
  assert.match(calls[0].body, /remoteip=203\.0\.113\.9/);
  const fetchFail = async () => ({ ok: true, json: async () => ({ success: false }) });
  assert.deepEqual(await verifyTurnstile(env, 'tok', 'local', fetchFail), { ok: false, reason: 'failed' });
  const fetchDown = async () => { throw new Error('network'); };
  assert.deepEqual(await verifyTurnstile(env, 'tok', 'local', fetchDown), { ok: false, reason: 'unavailable' });
  const fetch500 = async () => ({ ok: false, status: 500, json: async () => ({}) });
  assert.deepEqual(await verifyTurnstile(env, 'tok', 'local', fetch500), { ok: false, reason: 'unavailable' });
  let called = 0;
  const spy = async () => { called++; return { ok: true, json: async () => ({ success: true }) }; };
  assert.deepEqual(await verifyTurnstile(env, '', 'local', spy), { ok: false, reason: 'missing' });
  assert.deepEqual(await verifyTurnstile(env, '   ', 'local', spy), { ok: false, reason: 'missing' });
  assert.deepEqual(await verifyTurnstile(env, 'x'.repeat(3000), 'local', spy), { ok: false, reason: 'missing' });
  assert.equal(called, 0, 'an empty or oversized token never reaches the network');
  assert.deepEqual(await verifyTurnstile({}, 'tok', 'local', spy), { ok: false, reason: 'unavailable' });
  assert.equal(called, 0);
});

test('sameOriginOk / clientIp / ipKey / readCappedJson', async () => {
  const mk = (headers = {}, url = 'https://www.example.com/api/public/redeem') => new Request(url, { method: 'POST', headers, body: '{}' });
  assert.equal(sameOriginOk(mk()), true, 'no Origin header (non-browser client)');
  assert.equal(sameOriginOk(mk({ Origin: 'https://www.example.com' })), true);
  assert.equal(sameOriginOk(mk({ Origin: 'https://evil.example' })), false);
  assert.equal(sameOriginOk(mk({ Origin: 'http://www.example.com' })), false, 'scheme must match');
  assert.equal(sameOriginOk(mk({ Origin: 'null' })), false);

  assert.equal(clientIp(mk({ 'CF-Connecting-IP': '203.0.113.9' })), '203.0.113.9');
  assert.equal(clientIp(mk({ 'X-Forwarded-For': '203.0.113.9' })), null, 'X-Forwarded-For is client controlled and ignored');
  assert.equal(clientIp(mk({}, 'https://www.example.com/x')), null, 'no IP header on a real host -> refuse');
  assert.equal(clientIp(mk({}, 'http://127.0.0.1:8788/x')), 'local');
  assert.equal(clientIp(mk({}, 'http://localhost:8788/x')), 'local');

  const a = await ipKey({}, '203.0.113.9');
  assert.match(a, /^[a-f0-9]{32}$/);
  assert.equal(a, await ipKey({}, '203.0.113.9'));
  assert.notEqual(a, await ipKey({ AUDIT_IP_SECRET: 's' }, '203.0.113.9'));
  assert.equal(await ipAuditHash({}, '203.0.113.9'), null, 'no secret -> no stored IP hash');
  assert.match(await ipAuditHash({ AUDIT_IP_SECRET: 's' }, '203.0.113.9'), /^[a-f0-9]{32}$/);

  const json = (body, headers = { 'Content-Type': 'application/json' }) => new Request('https://x.example/', { method: 'POST', headers, body });
  assert.deepEqual((await readCappedJson(json('{"a":1}'))).body, { a: 1 });
  assert.equal((await readCappedJson(json('{"a":1}', { 'Content-Type': 'text/plain' }))).status, 415);
  assert.equal((await readCappedJson(json(`{"a":"${'x'.repeat(20000)}"}`))).status, 413);
  assert.equal((await readCappedJson(json('{"a":1}', { 'Content-Type': 'application/json', 'Content-Length': '99999' }))).status, 413);
  assert.equal((await readCappedJson(json('[1]'))).status, 400);
  assert.equal((await readCappedJson(json('not json'))).status, 400);
  assert.equal(THROTTLE_LIMITS.burst.limit, 5);
});

test('audit: statement writes only while its condition holds; auditWrite is best effort; no PII columns', async () => {
  const { db, sqlite } = await fixture();
  await db.batch([auditStatement(db, { actorKind: 'system', entity: 'channel', entityId: 'PT-1', action: 'x', after: { n: 1 } })]);
  await db.batch([auditStatement(db, { actorKind: 'system', entity: 'channel', entityId: 'PT-2', action: 'y' },
    'EXISTS (SELECT 1 FROM orders WHERE order_no = ?12)', ['RDM-NOPE'])]);
  const rows = sqlite.prepare('SELECT entity_id, action, after_json, actor_kind FROM audit_log ORDER BY id').all();
  assert.equal(rows.length, 1, 'the guarded row vanished with its failed condition');
  assert.equal(rows[0].after_json, '{"n":1}');
  await auditWrite(db, { actorKind: 'hacker', entity: 'channel', entityId: 'PT-3', action: 'z' });
  assert.equal(sqlite.prepare("SELECT actor_kind FROM audit_log WHERE entity_id = 'PT-3'").get().actor_kind, 'system', 'unknown actor kind falls back to system');
  sqlite.exec('DROP TABLE audit_log');
  await auditWrite(db, { actorKind: 'system', entity: 'channel', entityId: 'PT-4', action: 'z' }); // must not throw
});

test('ensureRedemptionSchema is idempotent, creates no triggers and changes no business rows', async () => {
  const { db, sqlite } = await fixture();
  sqlite.prepare(`INSERT INTO redemption_portals (id,customer_id,name,type,status,created_by,created_at,updated_at)
    VALUES ('PT-X','1','x','OPEN_PORTAL','ACTIVE','t','2026-01-01','2026-01-01')`).run();
  const before = JSON.stringify(sqlite.prepare('SELECT * FROM redemption_portals').all());
  const db2 = d1(sqlite); // a new binding re-runs the whole ensure path against the same database
  await ensureRedemptionSchema(db2);
  await ensureRedemptionSchema(db2);
  assert.equal(JSON.stringify(sqlite.prepare('SELECT * FROM redemption_portals').all()), before, 'no backfill from the functions');
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger'").get().n, 0);
  assert.equal(sqlite.prepare('SELECT requires_approval, captcha_required, open_token FROM redemption_portals').get().open_token, null);
});

test('isRedemptionOrderNo accepts RDM- numbers only', () => {
  for (const ok of ['RDM-00001', 'RDM-PL-00009', 'RDM-OP-12345', 'RDM-123456']) assert.equal(isRedemptionOrderNo(ok), true, ok);
  for (const bad of ['ORD-26-001-01', 'SW-20260101-ABC', 'RDM-1', 'rdm-00001', '', null, 'RDM-00001; DROP']) assert.equal(isRedemptionOrderNo(bad), false, String(bad));
});
