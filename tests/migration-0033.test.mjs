// Migration 0033 (campaign preview): the new table and its indexes, TEST -> DRAFT, and the clean-up of the old test data of the
// campaigns it moves. Also proves that old is_test rows can never be mailed or counted, even when a migration did not remove them.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/migration-0033.test.mjs   Every name and address is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RDX_TABLES_DDL } from '../functions/_lib/redemption-schema.js';
import { sendPortalInvites } from '../functions/_lib/redemption-mail.js';
import { listPendingApprovals, listPortals, updatePortal } from '../functions/_lib/redemption.js';
import { applyWhole, readMigration, snapshot as dbSnapshot, verificationRows } from './helpers/apply-migration.mjs';
import { count, fixture, makeChannel, withTenancy } from './helpers/redemption-fixture.mjs';
const F = '0033_campaign_preview.sql';
const ENV = { RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Cyndi <no-reply@example.test>' };

/** A database as it was before 0033 ran: the full redemption schema, but without the preview table. */
async function before0033() {
  const fx = await withTenancy(await fixture());
  fx.sqlite.exec('DROP TABLE redemption_previews');
  return fx;
}
const order = (sqlite, no, portalId, { test, approval = 'PENDING', counts = 1, invite = null, stockLine = false } = {}) => {
  sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at,
    source_type, portal_id, invite_id, approval_status, fulfilment_status, is_test) VALUES (?, 1, 'Pat', 'pat@example.test', '[]', 1, 0, 'pending',
    '2026-01-02T00:00:00.000Z', 'PERSONAL_LINK', ?, ?, ?, 'PENDING_APPROVAL', ?)`).run(no, portalId, invite, approval, test ? 1 : 0);
  sqlite.prepare(`INSERT INTO redemption_claims (order_no, portal_id, invite_id, counts, track_token, submitted_at)
    VALUES (?, ?, ?, ?, ?, '2026-01-02T00:00:00.000Z')`).run(no, portalId, invite, counts, `trk-${no}`);
  if (stockLine) {
    sqlite.prepare("INSERT INTO order_stock_lines (order_no, sku, qty, state, created_at, updated_at) VALUES (?, 'CP-02-OS', 1, 'reserved', '2026-01-02', '2026-01-02')").run(no);
  }
};
const inviteRow = (sqlite, id, portalId, { test = 0, redeemed = 0, orderId = null, status = 'PENDING', sentAt = null } = {}) => {
  sqlite.prepare(`INSERT INTO redemption_invites (id, portal_id, recipient_name, recipient_email, token, email_status, created_at, email_norm,
    is_test, is_redeemed, redeemed_at, order_id, email_sent_at, client_id) VALUES (?, ?, ?, ?, ?, ?, '2026-01-01T00:00:00.000Z', ?, ?, ?, ?, ?, ?, 7)`)
    .run(id, portalId, `Name ${id}`, `${id}@example.test`, `${id}-token`.padEnd(64, 'a'), status, `${id}@example.test`, test, redeemed,
      redeemed ? '2026-01-02T00:00:00.000Z' : null, orderId, sentAt);
};
/** Legacy test data: a TEST Personal links campaign (and a TEST Public link) with every kind of leftover row, plus rows that must stay. */
async function legacyWorld() {
  const fx = await before0033();
  const { sqlite, customer } = fx;
  const personal = await makeChannel(fx.db, customer, { type: 'PERSONAL_LINK', status: 'TEST', items: [{ productId: 'p2', maxQty: null }], invites: [
    { name: 'Real Rita', email: 'rita@example.test' }, { name: 'Real Rob', email: 'rob@example.test' }, { name: 'Real Ray', email: 'ray@example.test' }] });
  const open = await makeChannel(fx.db, customer, { type: 'OPEN_PORTAL', status: 'TEST', captcha: true, items: [{ productId: 'p2', maxQty: null }] });
  const live = await makeChannel(fx.db, customer, { type: 'PERSONAL_LINK', status: 'ACTIVE', items: [{ productId: 'p2', maxQty: null }], invites: [{ name: 'Lena', email: 'lena@example.test' }] });
  const P = personal.portalId;
  const [rita, rob, ray] = personal.invites.map((i) => i.id);
  // Test invites: one redeemed by a test order, one never used.
  inviteRow(sqlite, 'T1', P, { test: 1, redeemed: 1, orderId: 'RDM-T1', status: 'SENT', sentAt: '2026-01-01T00:00:00.000Z' });
  inviteRow(sqlite, 'T2', P, { test: 1 });
  order(sqlite, 'RDM-T1', P, { test: true, counts: 0, invite: 'T1', stockLine: true });
  // A real invite that a TEST order redeemed: it must be handed back unused.
  sqlite.prepare("UPDATE redemption_invites SET is_redeemed = 1, redeemed_at = '2026-01-02', order_id = 'RDM-T2', email_status = 'SENT', email_sent_at = '2026-01-01', send_count = 1 WHERE id = ?").run(rita);
  order(sqlite, 'RDM-T2', P, { test: true, counts: 0, invite: rita });
  // A PENDING test order that nobody redeemed an invite with.
  order(sqlite, 'RDM-T3', P, { test: true, counts: 0 });
  // A real order of a real invite inside the same campaign: never deleted.
  sqlite.prepare("UPDATE redemption_invites SET is_redeemed = 1, redeemed_at = '2026-01-03', order_id = 'RDM-L1' WHERE id = ?").run(rob);
  order(sqlite, 'RDM-L1', P, { test: false, invite: rob, approval: 'NOT_REQUIRED' });
  // The Public link: a PENDING test order.
  order(sqlite, 'RDM-T4', open.portalId, { test: true, counts: 0 });
  // A campaign that is NOT in TEST keeps whatever it has (the migration does not touch it).
  inviteRow(sqlite, 'T9', live.portalId, { test: 1 });
  order(sqlite, 'RDM-T9', live.portalId, { test: true, counts: 0 });
  return { ...fx, personal, open, live, rita, rob, ray };
}

test('0033: TEST campaigns become DRAFT, other statuses stay, the table and both indexes exist, a replay changes nothing', async () => {
  const w = await legacyWorld();
  const statuses = () => JSON.stringify(w.sqlite.prepare('SELECT id, status FROM redemption_portals ORDER BY id').all().map((r) => [r.id, r.status]));
  assert.deepEqual(verificationRows(w.sqlite, F).map((r) => [r.check_name, r.found, r.expected]), [
    ['preview table', 0, 1], ['preview index', 0, 1], ['preview expiry index', 0, 1], ['campaigns still in TEST', 2, 0], ['test orders or invites left in draft campaigns', 0, 0]]);
  const before = JSON.parse(statuses());
  applyWhole(w.sqlite, F);
  assert.deepEqual(verificationRows(w.sqlite, F).map((r) => r.found === r.expected), [true, true, true, true, true]);
  const after = JSON.parse(statuses());
  assert.deepEqual(after.map(([id, s]) => [id, before.find(([i]) => i === id)[1] === 'TEST' ? 'DRAFT' : s]), after, 'only TEST changed, and it became DRAFT');
  assert.deepEqual(after.filter(([id]) => [w.personal.portalId, w.open.portalId].includes(id)).map((r) => r[1]), ['DRAFT', 'DRAFT']);
  assert.equal(after.find(([id]) => id === w.live.portalId)[1], 'ACTIVE');
  const done = dbSnapshot(w.sqlite);
  applyWhole(w.sqlite, F);
  assert.equal(dbSnapshot(w.sqlite), done, 'idempotent: a second paste changes nothing');
});
test('0033: the old test data of the moved campaigns is removed; real rows and other campaigns stay; real invites a test order used are handed back', async () => {
  const w = await legacyWorld();
  const { sqlite } = w;
  const tokenBefore = sqlite.prepare('SELECT token FROM redemption_invites WHERE id = ?').get(w.rita).token;
  applyWhole(sqlite, F);
  const orders = sqlite.prepare('SELECT order_no FROM orders ORDER BY order_no').all().map((r) => r.order_no);
  assert.deepEqual(orders, ['RDM-L1', 'RDM-T9'], 'test orders of the moved campaigns are gone; the real one and the other campaign stay');
  assert.deepEqual(sqlite.prepare('SELECT order_no FROM redemption_claims ORDER BY order_no').all().map((r) => r.order_no), ['RDM-L1', 'RDM-T9']);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM order_stock_lines').get().n, 0, 'the test stock line is gone');
  assert.deepEqual(sqlite.prepare("SELECT id FROM redemption_invites WHERE is_test = 1 ORDER BY id").all().map((r) => r.id), ['T9'], 'test invites of the moved campaign are gone');
  const rita = sqlite.prepare('SELECT * FROM redemption_invites WHERE id = ?').get(w.rita);
  assert.deepEqual([rita.is_redeemed, rita.redeemed_at, rita.order_id, rita.email_status, rita.email_sent_at, rita.send_count], [0, null, null, 'PENDING', null, 0]);
  assert.notEqual(rita.token, tokenBefore, 'a token that a test used is never used again');
  assert.match(rita.token, /^[a-f0-9]{64}$/);
  const rob = sqlite.prepare('SELECT is_redeemed, order_id FROM redemption_invites WHERE id = ?').get(w.rob);
  assert.deepEqual([rob.is_redeemed, rob.order_id], [1, 'RDM-L1'], 'a real redemption is not touched');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM redemption_invites WHERE portal_id = ?').get(w.personal.portalId).n, 3, 'the three real invites remain');
});
test('0033: after the migration and Activate, sending mails nobody from the old test rows, and the cards and the queue show nothing', async () => {
  const w = await legacyWorld();
  applyWhole(w.sqlite, F);
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => '' }; };
  try {
    await updatePortal(w.db, w.customer, w.personal.portalId, { status: 'ACTIVE' }, 'admin', ENV);
    const out = await sendPortalInvites(w.db, ENV, w.customer, w.personal.portalId, { requestUrl: 'https://app.example.com/' });
    assert.equal(out.ok, true);
    assert.deepEqual(sent.flatMap((m) => m.to).sort(), ['ray@example.test', 'rita@example.test'],
      'only the real, unredeemed people are mailed (Rob already redeemed for real)');
    assert.ok(!sent.some((m) => /^(T1|T2|T9)@/.test(m.to[0])), 'no test address got a link');
    const card = (await listPortals(w.db, w.customer)).find((p) => p.id === w.personal.portalId);
    assert.deepEqual([card.pendingCount, card.requestCount, card.inviteCount], [0, 1, 3]);
    assert.deepEqual(await listPendingApprovals(w.db, null, { clientId: 7 }), [], 'no test request waits in the queue');
  } finally { globalThis.fetch = realFetch; }
});
test('0033 (defence in depth): old is_test rows that are still there are never mailed (send, resend, remind), never counted, never queued', async () => {
  const w = await legacyWorld();
  const { sqlite } = w;
  // The live campaign (no migration touched it) holds a test invite that was mailed long ago and a PENDING test order.
  const L = w.live.portalId;
  inviteRow(sqlite, 'T8', L, { test: 1, status: 'SENT', sentAt: '2020-01-01T00:00:00.000Z' });
  inviteRow(sqlite, 'T7', L, { test: 1, status: 'FAILED' });
  order(sqlite, 'RDM-T8', L, { test: true, counts: 0 });
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => '' }; };
  try {
    const go = (mode, ids) => sendPortalInvites(w.db, ENV, w.customer, L, { requestUrl: 'https://app.example.com/', mode, ids });
    assert.equal((await go('send')).sent, 1, 'only Lena');
    assert.deepEqual(sent.flatMap((m) => m.to), ['lena@example.test']);
    sent.length = 0;
    assert.equal((await go('resend', ['T8'])).sent, 0, 'resend of a test invite claims nothing');
    assert.equal((await go('resend', ['T7'])).sent, 0);
    sqlite.prepare("UPDATE redemption_invites SET email_sent_at = '2020-01-01T00:00:00.000Z' WHERE id IN (SELECT id FROM redemption_invites WHERE portal_id = ?)").run(L);
    const remind = await go('remind');
    assert.deepEqual(sent.flatMap((m) => m.to), ['lena@example.test'], 'a reminder reaches the real person only');
    assert.equal(remind.remaining, 0);
    const card = (await listPortals(w.db, w.customer)).find((p) => p.id === L);
    assert.deepEqual([card.pendingCount, card.requestCount, card.inviteCount], [0, 0, 1]);
    assert.ok(!(await listPendingApprovals(w.db, null, { clientId: 7 })).some((r) => /^RDM-T/.test(r.orderNo)), 'no test order in the approval queue');
    assert.equal(await count(w.db, 'orders', "is_test = 1 AND approval_status = 'PENDING'") > 0, true, 'the rows are still there; they are only kept out');
  } finally { globalThis.fetch = realFetch; }
});

test('0033: only the preview table, two indexes, the clean-up of TEST campaigns and one status update; never a drop, an alter or an insert', () => {
  const text = readMigration(F);
  const code = text.replace(/--.*$/gm, '');
  assert.ok(!/\b(DROP\s+TABLE|ALTER\s+TABLE|INSERT\s+INTO)\b/i.test(code));
  assert.equal((code.match(/\bUPDATE\b/gi) || []).length, 2, 'the invite reset and the status change');
  const deletes = [...code.matchAll(/DELETE\s+FROM\s+(\w+)/gi)].map((m) => m[1]);
  assert.deepEqual(deletes, ['redemption_claims', 'order_stock_lines', 'orders', 'redemption_invites']);
  for (const stmt of code.split(';').filter((s) => /\b(DELETE|UPDATE)\b/i.test(s))) {
    assert.match(stmt, /status = 'TEST'/, 'every change is limited to campaigns still in TEST');
  }
  for (const stmt of code.split(';').filter((s) => /\bDELETE\b/i.test(s))) {
    assert.match(stmt, /is_test = 1|order_no IN \(SELECT order_no FROM orders WHERE is_test = 1/, 'only test rows are deleted');
  }
  assert.match(text, /Never use `wrangler d1 \.\.\. --remote` or `migrations apply`/);
  assert.match(text, /ROLLBACK/);
  assert.match(text, /tests\/migration-0033\.test\.mjs/);
});
test('0033: the clean-up of expired preview links and the lookup by campaign both use an index', async () => {
  const db = (await before0033()).sqlite;
  applyWhole(db, F);
  const plan = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join(' | ');
  assert.match(plan("DELETE FROM redemption_previews WHERE expires_at < '2026-01-01'"), /idx_previews_expires/);
  assert.match(plan("SELECT 1 FROM redemption_previews WHERE portal_id = 'PT-1' AND expires_at > '2026-01-01'"), /idx_previews_portal/);
});
test('0033: the file mirrors the code schema (table columns and both indexes)', () => {
  const code = readMigration(F).replace(/--.*$/gm, '');
  const ddl = RDX_TABLES_DDL.find((s) => /redemption_previews/.test(s) && /CREATE TABLE/.test(s));
  assert.ok(ddl, 'the runtime schema creates the same table');
  const cols = (sql) => [...sql.matchAll(/^\s*(\w+)\s+(TEXT|INTEGER)/gm)].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(cols(ddl), cols(code.slice(code.indexOf('CREATE TABLE'), code.indexOf(');') + 2)));
  for (const name of ['idx_previews_portal', 'idx_previews_expires']) {
    assert.ok(RDX_TABLES_DDL.some((s) => s.includes(name)), `${name} is in the runtime schema`);
    assert.ok(code.includes(name), `${name} is in the migration`);
  }
  assert.ok(RDX_TABLES_DDL.some((s) => /idx_previews_expires ON redemption_previews\(expires_at\)/.test(s)), 'the clean-up predicate has its own index');
});
