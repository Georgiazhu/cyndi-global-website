// The staff Dashboard ("Needs Cyndi") and the Projects list overview: every card with its own seeded situation and its exclusions, the
// per-project statement bound, and the list rows. Real libraries against the in-memory D1 stand-in with the real migrations.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-dashboard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CARDS, ROWS_PER_CARD, getAdminDashboard } from '../functions/_lib/admin-dashboard.js';
import { MAX_ADMIN_PROJECTS, loadAdminOverview, shapeListRow } from '../functions/_lib/admin-project-overview.js';
import { countingDb } from '../functions/_lib/db-timing.js';
import { ensureMockupSchema } from '../functions/_lib/selection-schema.js';
import { reopenSheet, createProject, publishShowcase, setShowcaseItems } from '../functions/_lib/selection.js';
import * as cReq from '../functions/api/client/product-requests.js';
import * as cSelection from '../functions/api/client/projects/[projectNo]/selection.js';
import * as cConfirm from '../functions/api/client/projects/[projectNo]/selection/confirm.js';
import * as cShortlist from '../functions/api/client/shortlist.js';
import { CLIENT_A, CLIENT_B, CYNDI, jsonOf, selHttpWorld } from './helpers/selection-http-fixture.mjs';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const T = '2026-12-01T10:00:00.000Z';
const OLD = '2026-11-20T10:00:00.000Z'; // more than 7 days before NOW
const SHIPMENTS_DDL = readFileSync(new URL('../migrations/0012_shipments.sql', import.meta.url), 'utf8');

async function mk(w, title, { clientId = CLIENT_A, userId = '6', phase, showcase = true } = {}) {
  const { projectNo } = await createProject(w.db, { clientId, userId, createdBy: 'Cyndi Global', fields: { title } });
  if (showcase) { await setShowcaseItems(w.db, { projectNo, actor: CYNDI, items: [{ productId: clientId === CLIENT_A ? 'p1' : 'q1' }, ...(clientId === CLIENT_A ? [{ productId: 'p3' }] : [])] }); await publishShowcase(w.db, { projectNo, actor: CYNDI }); }
  if (phase) w.sqlite.prepare('UPDATE client_projects SET phase = ? WHERE project_no = ?').run(phase, projectNo);
  return projectNo;
}
/** A confirmed Shortlist (two todo mockups: p1 and p3) through the real endpoints. */
async function confirmed(w, title) {
  const no = await mk(w, title);
  const put = await w.call(cSelection.onRequestPut, `/api/client/projects/${no}/selection`, { cookie: w.cookies.admin, method: 'PUT', params: { projectNo: no }, body: { lines: [{ op: 'add', productId: 'p1', qty: 10, colorId: 'blk', size: 'S' }, { op: 'add', productId: 'p3', qty: 5 }] } });
  assert.equal(put.status, 200, JSON.stringify(await jsonOf(put)));
  const g = (await jsonOf(await w.call(cShortlist.onRequestGet, `/api/client/shortlist?projectNo=${no}`, { cookie: w.cookies.admin }))).projects[0].sheet;
  const res = await w.call(cConfirm.onRequestPost, `/api/client/projects/${no}/selection/confirm`, { cookie: w.cookies.admin, method: 'POST', params: { projectNo: no }, body: { revision: g.revision, contentHash: g.contentHash } });
  assert.equal(res.status, 200, JSON.stringify(await jsonOf(res)));
  return no;
}
const setMockup = (w, no, product, status) => {
  if (status === 'returned') {
    setMockup(w, no, product, 'submitted');
    w.sqlite.prepare("UPDATE mockups SET status = 'returned', round = 1, content_hash = 'c', submitted_at = ?3, decided_by = 6, decided_at = ?3, decision_note = 'Please make the logo bigger and move it up' WHERE project_no = ?1 AND product_id = ?2").run(no, product, T);
  } else if (status === 'submitted') w.sqlite.prepare("UPDATE mockups SET status = 'submitted', round = 1, content_hash = 'c', submitted_at = ?3 WHERE project_no = ?1 AND product_id = ?2").run(no, product, T);
};
let orderSeq = 0;
function addOrder(w, no, status, priceState = 'fixed', { clientId = CLIENT_A, at = T } = {}) {
  const suffix = no.slice(-3);
  const orderNo = `ORD-26-${suffix}-${String(++orderSeq).padStart(2, '0')}`;
  w.sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, project_no, client_id, price_state)
    VALUES (?1, 6, 'x', 'x@example.com', '[]', 0, 100, ?2, ?3, ?3, ?4, ?5, ?6)`).run(orderNo, status, at, no, clientId, priceState);
  return orderNo;
}
const addShipment = (w, orderNo, { tracking = 'TRK1', updated = T } = {}) => w.sqlite.prepare("INSERT INTO shipments (order_no, tracking_no, status, created_at, updated_at) VALUES (?1, ?2, 'in_transit', ?3, ?3)").run(orderNo, tracking, updated);

/** One project per situation (names say which). */
async function world() {
  const w = await selHttpWorld({ showcase: ['p1', 'p3'] });
  w.sqlite.exec(SHIPMENTS_DDL);
  await ensureMockupSchema(w.db); // the 0022 columns (mockup_comments.kind) the fixture does not apply
  w.p = {};
  w.p.requests = w.projectNo; // published list, picking
  const ask = await w.call(cReq.onRequestPost, '/api/client/product-requests', { cookie: w.cookies.designer, method: 'POST', body: { projectNo: w.projectNo, productId: 'p7', note: 'for the new hires' } });
  assert.equal(ask.status, 200, JSON.stringify(await jsonOf(ask)));
  w.p.noShowcase = await mk(w, 'No list yet', { showcase: false });
  w.p.todo = await confirmed(w, 'Todo kit');
  w.p.returned = await confirmed(w, 'Returned kit'); setMockup(w, w.p.returned, 'p1', 'returned'); setMockup(w, w.p.returned, 'p3', 'submitted');
  w.p.comment = await confirmed(w, 'Comment kit'); setMockup(w, w.p.comment, 'p1', 'submitted'); setMockup(w, w.p.comment, 'p3', 'submitted');
  w.sqlite.prepare("INSERT INTO mockup_comments (mockup_id, client_id, author_kind, author_id, body, created_at, kind) SELECT id, 7, 'client_user', '6', 'Can the cap be navy instead?', ?2, 'comment' FROM mockups WHERE project_no = ?1 AND product_id = 'p1'").run(w.p.comment, T);
  w.p.replied = await confirmed(w, 'Replied kit'); setMockup(w, w.p.replied, 'p1', 'submitted'); setMockup(w, w.p.replied, 'p3', 'submitted');
  w.sqlite.prepare("INSERT INTO mockup_comments (mockup_id, client_id, author_kind, author_id, body, created_at, kind) SELECT id, 7, 'client_user', '6', 'A question', '2026-12-01T10:00:00.000Z', 'comment' FROM mockups WHERE project_no = ?1 AND product_id = 'p1'").run(w.p.replied);
  w.sqlite.prepare("INSERT INTO mockup_comments (mockup_id, client_id, author_kind, author_id, body, created_at, kind) SELECT id, 7, 'cyndi_admin', 'admin', 'Answered', '2026-12-02T10:00:00.000Z', 'comment' FROM mockups WHERE project_no = ?1 AND product_id = 'p1'").run(w.p.replied);
  w.p.returnReason = await confirmed(w, 'Return reason only'); setMockup(w, w.p.returnReason, 'p1', 'returned'); setMockup(w, w.p.returnReason, 'p3', 'submitted');
  w.sqlite.prepare("INSERT INTO mockup_comments (mockup_id, client_id, author_kind, author_id, body, created_at, kind) SELECT id, 7, 'client_user', '6', 'Please change it', ?2, 'return' FROM mockups WHERE project_no = ?1 AND product_id = 'p1'").run(w.p.returnReason, T);
  w.p.estimate = await mk(w, 'Estimate kit', { phase: 'ORDER_CONFIRMED' }); addOrder(w, w.p.estimate, 'confirmed', 'estimate');
  w.p.questioned = await mk(w, 'Questioned kit', { phase: 'ORDER_CONFIRMED' }); addOrder(w, w.p.questioned, 'confirmed', 'questioned');
  w.sqlite.prepare("INSERT INTO order_price_offers (order_no, version, items_json, goods, fees, shipping, total, status, estimate_total, offered_by, offered_at, decided_by, decided_at, reason) SELECT order_no, 1, '[]', 90, 0, 10, 100, 'questioned', 90, 'admin', ?2, 'x', ?2, 'Shipping looks too high' FROM orders WHERE project_no = ?1").run(w.p.questioned, T);
  w.p.offered = await mk(w, 'Offered kit', { phase: 'ORDER_CONFIRMED' }); addOrder(w, w.p.offered, 'confirmed', 'offered');
  w.p.processing = await mk(w, 'Processing kit', { phase: 'ORDER_CONFIRMED' }); addOrder(w, w.p.processing, 'processing', 'accepted');
  w.p.accepted = await mk(w, 'Accepted kit', { phase: 'ORDER_CONFIRMED' }); addOrder(w, w.p.accepted, 'confirmed', 'accepted');
  w.p.shippedNoRecord = await mk(w, 'Shipped without record', { phase: 'ORDER_CONFIRMED' }); addOrder(w, w.p.shippedNoRecord, 'shipped', 'accepted');
  w.p.shippedStale = await mk(w, 'Shipped stale', { phase: 'ORDER_CONFIRMED' }); addShipment(w, addOrder(w, w.p.shippedStale, 'in_transit', 'accepted'), { updated: OLD });
  w.p.shippedFresh = await mk(w, 'Shipped fresh', { phase: 'ORDER_CONFIRMED' }); addShipment(w, addOrder(w, w.p.shippedFresh, 'shipped', 'accepted'), { updated: '2026-12-09T10:00:00.000Z' });
  w.p.producing = await mk(w, 'In production', { phase: 'ORDER_CONFIRMED' }); addShipment(w, addOrder(w, w.p.producing, 'processing', 'accepted'));
  w.p.delivered = await mk(w, 'All delivered', { phase: 'ORDER_CONFIRMED' }); addOrder(w, w.p.delivered, 'delivered', 'accepted');
  w.p.completed = await mk(w, 'Completed kit', { phase: 'COMPLETED' }); addOrder(w, w.p.completed, 'confirmed', 'estimate');
  w.p.cancelled = await mk(w, 'Cancelled kit', { phase: 'CANCELLED', showcase: false });
  w.p.otherClient = await mk(w, 'Other client kit', { clientId: CLIENT_B, userId: '10', showcase: false });
  w.p.noClient = await mk(w, 'Legacy kit', { showcase: false });
  w.sqlite.prepare('UPDATE client_projects SET client_id = NULL WHERE project_no = ?').run(w.p.noClient);
  return w;
}
const card = (d, key) => d.cards.find((c) => c.key === key);
const inCards = (d, projectNo) => d.cards.filter((c) => c.rows.some((r) => r.projectNo === projectNo)).map((c) => c.key).sort();

test('Dashboard: ten cards, each seeded situation appears in exactly its card and in no other', async () => {
  const w = await world();
  const d = await getAdminDashboard(w.db, { now: NOW });
  assert.deepEqual(d.cards.map((c) => c.key), CARDS.map((c) => c.key));
  assert.equal(d.cards.length, 10);
  const want = {
    requests: ['product_requests'], noShowcase: ['showcase_missing'], todo: ['mockups_todo'], returned: ['mockups_returned'], comment: ['client_comments'],
    returnReason: ['mockups_returned'], estimate: ['orders_to_price'], questioned: ['price_questioned'], processing: ['orders_to_ship'], accepted: ['orders_to_ship'],
    shippedNoRecord: ['tracking_gap'], shippedStale: ['tracking_gap'], shippedFresh: [], producing: [], delivered: ['other_cyndi'], offered: [],
    completed: [], cancelled: [], otherClient: ['showcase_missing'], noClient: [],
  };
  for (const [name, cards] of Object.entries(want)) assert.deepEqual(inCards(d, w.p[name]), [...cards].sort(), `${name} ${w.p[name]}`);
  // the newest comment decides: a reply from Cyndi and a return reason are not "new client comments"
  assert.ok(!card(d, 'client_comments').rows.some((r) => r.projectNo === w.p.replied));
  assert.ok(!card(d, 'client_comments').rows.some((r) => r.projectNo === w.p.returnReason));
  // an offered price waits for the client: not a need
  assert.ok(!d.cards.some((c) => c.rows.some((r) => r.projectNo === w.p.offered)));
});

test('Dashboard: every card with a seeded situation has a non-empty preview row (a column error cannot hide behind "unavailable")', async () => {
  const w = await world();
  const d = await getAdminDashboard(w.db, { now: NOW });
  assert.deepEqual(d.unavailable, []);
  for (const c of d.cards) {
    assert.equal(c.available, true, c.key);
    assert.ok(c.rows.length > 0, `${c.key} has rows`);
    assert.ok(c.rows.length <= ROWS_PER_CARD);
    assert.ok(c.items >= c.rows.length, c.key);
  }
  const q = card(d, 'price_questioned').rows[0];
  assert.match(q.label, /Shipping looks too high/);
  assert.deepEqual(q.link, { step: 'order', order: q.label.split(':')[0] });
  assert.match(card(d, 'mockups_returned').rows.find((r) => r.projectNo === w.p.returned).label, /Please make the logo bigger/);
  const t = card(d, 'tracking_gap').rows;
  assert.deepEqual(t.map((r) => r.projectNo).sort(), [w.p.shippedNoRecord, w.p.shippedStale].sort());
  assert.ok(card(d, 'orders_to_ship').rows.every((r) => r.link.step === 'order' && /^ORD-/.test(r.link.order)));
  const req = card(d, 'product_requests').rows[0];
  assert.deepEqual(Object.keys(req).sort(), ['clientId', 'clientName', 'createdAt', 'id', 'link', 'note', 'productId', 'productName', 'projectNo', 'projectTitle', 'requester', 'sku', 'status']);
  assert.deepEqual(req.link, { step: 'showcase', panel: 'requests' });
});

test('Dashboard: totals equal the per-project needs; cards 8 and 9 never share an order; card 10 plus the others equal the needs of the list', async () => {
  const w = await world();
  const d = await getAdminDashboard(w.db, { now: NOW });
  const ov = await loadAdminOverview(w.db, { now: NOW });
  const needs = ov.projects.flatMap((p) => p.view.needs);
  assert.equal(d.counts.total, d.cards.reduce((s, c) => s + c.items, 0));
  assert.equal(d.counts.projects, ov.projects.filter((p) => p.view.needs.length).length);
  assert.equal(d.counts.actionProjects, ov.projects.filter((p) => p.view.waitingOn === 'cyndi').length);
  for (const p of ov.projects.filter((x) => x.view.waitingOn === 'cyndi')) assert.ok(p.view.needs.length >= 1, p.row.project_no);
  assert.equal(card(d, 'mockups_todo').items, 2, 'two products of the confirmed Shortlist');
  assert.equal(card(d, 'mockups_returned').items, 2);
  assert.equal(card(d, 'other_cyndi').items, needs.filter((n) => ['step_waiting', 'ready_to_complete'].includes(n.key)).length, 'card 10 counts the projects with a generic need');
  const ship = card(d, 'orders_to_ship').rows.map((r) => r.link.order);
  const track = card(d, 'tracking_gap').rows.map((r) => r.link.order);
  assert.deepEqual(ship.filter((o) => track.includes(o)), []);
  // card 1 = pending requests of open, client-bearing projects only
  assert.equal(card(d, 'product_requests').items, 1);
  w.sqlite.prepare("INSERT INTO project_product_requests (project_no, client_id, product_id, product_name, requester, note, status, created_at) VALUES (?1, 7, 'p6', 'Badge', 'x', '', 'pending', ?2)").run(w.p.cancelled, T);
  w.sqlite.prepare("INSERT INTO project_product_requests (project_no, client_id, product_id, product_name, requester, note, status, created_at) VALUES (?1, 7, 'p6', 'Badge', 'x', '', 'pending', ?2)").run(w.p.noClient, T);
  assert.equal((await getAdminDashboard(w.db, { now: NOW })).cards[0].items, 1, 'requests of a cancelled and of a client-less project are not counted');
});

test('Dashboard: a reply from Cyndi clears the comment card; a reopened Shortlist is not "mockups to prepare"', async () => {
  const w = await world();
  const before = card(await getAdminDashboard(w.db, { now: NOW }), 'client_comments');
  assert.ok(before.rows.some((r) => r.projectNo === w.p.comment));
  w.sqlite.prepare("INSERT INTO mockup_comments (mockup_id, client_id, author_kind, author_id, body, created_at, kind) SELECT id, 7, 'cyndi_admin', 'admin', 'Done', '2026-12-05T10:00:00.000Z', 'comment' FROM mockups WHERE project_no = ?1 AND product_id = 'p1'").run(w.p.comment);
  assert.ok(!card(await getAdminDashboard(w.db, { now: NOW }), 'client_comments').rows.some((r) => r.projectNo === w.p.comment));
  await reopenSheet(w.db, { clientId: CLIENT_A, projectNo: w.p.todo, actor: { kind: 'client_user', id: '6' } });
  const d = await getAdminDashboard(w.db, { now: NOW });
  assert.ok(!card(d, 'mockups_todo').rows.some((r) => r.projectNo === w.p.todo), 'a reopened Shortlist: Cyndi cannot act');
  assert.equal(card(d, 'mockups_todo').items, 0);
});

test('Dashboard: the waiting-on-clients strip counts what the clients still have to do', async () => {
  const w = await world();
  const d = await getAdminDashboard(w.db, { now: NOW });
  assert.equal(d.waiting.designsToApprove, 6, 'submitted mockups of the returned (1), comment (2), replied (2) and return-reason (1) projects');
  assert.equal(d.waiting.pricesToAccept, 1);
  assert.equal(d.waiting.shortlistToSubmit, 0);
});

test('statement bound: 8 for countOnly and exactly 14 for the full Dashboard, for 5 and for 50 projects', async () => {
  const w = await selHttpWorld();
  w.sqlite.exec(SHIPMENTS_DDL);
  await getAdminDashboard(w.db, { now: NOW }); // warms the once-per-binding schema DDL
  const run = async (opts) => { const { db, stats } = countingDb(w.db); await getAdminDashboard(db, { now: NOW, ...opts }); return stats.stmts; };
  for (let i = 0; i < 4; i++) await mk(w, `P${i}`);
  assert.equal(await run({ countOnly: true }), 8);
  assert.equal(await run({}), 14);
  for (let i = 0; i < 45; i++) await mk(w, `Q${i}`, { showcase: false });
  assert.equal(await run({ countOnly: true }), 8);
  assert.equal(await run({}), 14);
});

test('a database without the shipments tables still serves the Dashboard; the missing parts are reported', async () => {
  const w = await selHttpWorld();
  await mk(w, 'No shipping tables', { showcase: false });
  const d = await getAdminDashboard(w.db, { now: NOW });
  assert.ok(d.unavailable.includes('shipping'));
  assert.equal(d.cards.length, 10);
  assert.equal(card(d, 'showcase_missing').items, 1);
});

test('Projects list rows: steps, waiting on, needs and clients for every project; client-less projects are listed; cap with truncated flag', async () => {
  const w = await world();
  const ov = await loadAdminOverview(w.db, { now: NOW });
  const rows = ov.projects.map(shapeListRow);
  const by = (no) => rows.find((r) => r.projectNo === no);
  assert.equal(rows.length, 1 + Object.keys(w.p).length - 1 + 0, 'every project');
  assert.equal(by(w.p.noClient).noClient, true);
  assert.equal(by(w.p.noClient).clientName, '');
  assert.equal(by(w.p.completed).waitingOn, 'completed');
  assert.equal(by(w.p.cancelled).waitingOn, 'closed');
  assert.equal(by(w.p.producing).waitingOn, 'client');
  assert.equal(by(w.p.offered).waitingOn, 'client');
  assert.equal(by(w.p.estimate).waitingOn, 'cyndi');
  assert.equal(by(w.p.otherClient).clientName.length > 0, true);
  assert.deepEqual(by(w.p.requests).steps.map((s) => s.key), ['brief', 'showcase', 'shortlist', 'mockups', 'order', 'invoice']);
  assert.ok(rows.every((r) => !Object.keys(r).some((k) => /price|total|amount/i.test(k))), 'no prices in the list');
  assert.equal(ov.truncated, false);
  assert.equal(MAX_ADMIN_PROJECTS, 500);
});
