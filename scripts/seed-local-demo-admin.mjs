#!/usr/bin/env node
// LOCAL DEMO ONLY (a copy of the local D1 state, never a real database). Seeds one demo project for every step of the stepper and for every
// "Needs Cyndi" situation of the admin Dashboard, through the real libraries (so every trigger and rule of the database applies).
// Re-runnable: it stops when projects titled "ADMIN DEMO ..." already exist.
//   ~/.nvm/versions/node/v24.15.0/bin/node scripts/seed-local-demo-admin.mjs <sqlite-file>
// Order of use: migrations up to 0027, scripts/seed-local-demo-new-flow.sql, this file, then re-run 0027_mockup_options_after_deploy.sql.
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { d1 } from '../tests/helpers/d1.mjs';
import { addLine, confirmSheet, ensureDraftSheet, createProject, getProjectSelection, publishShowcase, setShowcaseItems } from '../functions/_lib/selection.js';

const file = resolve(process.argv[2] || '');
if (!process.argv[2] || !/\/(state|tmp)\//.test(file)) { console.error('usage: seed-local-demo-admin.mjs <local sqlite copy under a state/ or tmp/ folder>'); process.exit(2); }
const sqlite = new DatabaseSync(file);
sqlite.exec('PRAGMA foreign_keys = ON');
const db = d1(sqlite);
if (sqlite.prepare("SELECT COUNT(*) AS n FROM client_projects WHERE title LIKE 'ADMIN DEMO%'").get().n > 0) { console.log('already seeded'); process.exit(0); }

const HRT = 1, OTHER = 2;
const CYNDI = { kind: 'cyndi_admin', id: 'admin' };
const CLIENT = { kind: 'client_user', id: '7' }; // hrt-admin
const day = (n) => new Date(Date.now() - n * 86400000).toISOString();
const map = [];
const note = (no, what) => { map.push(`${no}  ${what}`); return no; };
const run = (sql, ...a) => sqlite.prepare(sql).run(...a);

async function project(title, { clientId = HRT, items = null, publish = true, userId = clientId === HRT ? '7' : '10', phase, needed } = {}) {
  const { projectNo } = await createProject(db, { clientId, userId, createdBy: 'Cyndi Global', fields: { title: `ADMIN DEMO ${title}`, brief: 'Demo project for the admin Dashboard.', neededBy: needed || undefined } });
  if (items) {
    await setShowcaseItems(db, { projectNo, actor: CYNDI, items: items.map((productId) => ({ productId })) });
    if (publish) await publishShowcase(db, { projectNo, actor: CYNDI });
  }
  if (phase) run('UPDATE client_projects SET phase = ? WHERE project_no = ?', phase, projectNo);
  return projectNo;
}
async function confirmed(title, items, opts = {}) {
  const no = await project(title, { items, ...opts });
  await ensureDraftSheet(db, { clientId: opts.clientId || HRT, projectNo: no, actor: CLIENT });
  for (const productId of items) await addLine(db, { clientId: opts.clientId || HRT, projectNo: no, actor: CLIENT, productId, note: '' });
  const g = await getProjectSelection(db, { clientId: opts.clientId || HRT, projectNo: no });
  await confirmSheet(db, { clientId: opts.clientId || HRT, projectNo: no, actor: CLIENT, expectedRevision: g.sheet.revision, expectedHash: g.sheet.contentHash });
  return no;
}
const mockupId = (no, product) => sqlite.prepare('SELECT id FROM mockups WHERE project_no = ? AND product_id = ?').get(no, product).id;
function option(no, product, label, description) {
  const id = mockupId(no, product);
  const r = sqlite.prepare('SELECT round FROM mockups WHERE id = ?').get(id);
  return Number(run('INSERT INTO mockup_options (mockup_id, round, label, description, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, r.round, label, description, label === 'A' ? 0 : 1, 'admin', day(3)).lastInsertRowid);
}
function submit(no, product, at = day(3)) {
  run("UPDATE mockups SET status = 'submitted', round = 1, content_hash = 'demo', submitted_at = ?3 WHERE project_no = ?1 AND product_id = ?2", no, product, at);
}
function giveBack(no, product, reason) {
  submit(no, product);
  run("UPDATE mockups SET status = 'returned', decided_by = 7, decided_at = ?3, decision_note = ?4 WHERE project_no = ?1 AND product_id = ?2", no, product, day(2), reason);
  run("INSERT INTO mockup_comments (mockup_id, client_id, author_kind, author_id, body, created_at, kind) VALUES (?, ?, 'client_user', '7', ?, ?, 'return')", mockupId(no, product), HRT, reason, day(2));
}
function approve(no, product) {
  submit(no, product);
  const optionId = option(no, product, 'A', 'Front chest logo, 8 cm');
  run("UPDATE mockups SET picked_option_id = ?3, picked_by = 7, picked_at = ?4 WHERE project_no = ?1 AND product_id = ?2", no, product, optionId, day(2));
  run("UPDATE mockups SET status = 'approved', decided_by = 7, decided_at = ?3 WHERE project_no = ?1 AND product_id = ?2", no, product, day(2));
}
function comment(no, product, kind, body, at) {
  run("INSERT INTO mockup_comments (mockup_id, client_id, author_kind, author_id, body, created_at, kind) VALUES (?, ?, ?, ?, ?, ?, 'comment')", mockupId(no, product), HRT, kind, kind === 'client_user' ? '7' : 'admin', body, at);
}
let seq = 0;
function order(no, status, priceState, { at = day(4), qty = 100, unit = 30, product = 'demo-hoodie-001' } = {}) {
  const orderNo = `ORD-${no.slice(4, 6)}-${no.slice(-3)}-${String(++seq % 90 + 1).padStart(2, '0')}`;
  const items = JSON.stringify([{ id: product, sku: product.toUpperCase(), name: 'Demo item', quantity: qty, unitPrice: unit, selectedColor: 'Black', selectedSize: 'M' }]);
  run(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, project_no, client_id, price_state)
    VALUES (?1, 7, 'Demo client admin', 'hrt-admin@example.com', ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8, ?9)`, orderNo, items, qty, qty * unit, status, at, no, HRT, priceState);
  return orderNo;
}
const shipment = (orderNo, tracking, updated) => run("INSERT INTO shipments (order_no, carrier, tracking_no, status, created_by, created_at, updated_at) VALUES (?, 'DHL Express', ?, 'in_transit', 'admin', ?, ?)", orderNo, tracking, updated, updated);

// 1 Brief only: no Showcase list yet (Dashboard card 2, Showcase step Action needed)
note(await project('01 No Showcase list yet'), 'phase BRIEF, no list: card "waiting for a Showcase list"');
// 2 Published list with two pending product requests (card 1)
{
  const no = note(await project('02 Product requests', { items: ['demo-tee-001', 'demo-cap-001'], phase: 'SHOWCASE' }), 'published list, 2 pending product requests: card 1');
  for (const p of [['demo-hoodie-001', 'DEMO Heavyweight Hoodie', 'Also in navy please'], ['demo-notebook-001', 'DEMO A5 Notebook', '']]) {
    run("INSERT INTO project_product_requests (project_no, client_id, product_id, product_name, requested_by, requester, note, status, created_at) VALUES (?, ?, ?, ?, 7, 'hrt-admin', ?, 'pending', ?)", no, HRT, p[0], p[1], p[2], day(1));
  }
}
// 3 Client is picking (draft Shortlist with two lines): Pending client, "Shortlists to submit" strip
{
  const no = await project('03 Client picking', { items: ['demo-tee-001', 'demo-cap-001', 'demo-pin-001'], phase: 'SHOWCASE' });
  await ensureDraftSheet(db, { clientId: HRT, projectNo: no, actor: CLIENT });
  await addLine(db, { clientId: HRT, projectNo: no, actor: CLIENT, productId: 'demo-tee-001', note: 'Sample first' });
  await addLine(db, { clientId: HRT, projectNo: no, actor: CLIENT, productId: 'demo-cap-001', note: '' });
  note(no, 'draft Shortlist, client picking: Pending client');
}
// 4 Shortlist submitted, three mockups to prepare (card 3)
note(await confirmed('04 Mockups to prepare', ['demo-tee-001', 'demo-hoodie-001', 'demo-cap-001']), 'confirmed Shortlist, 3 todo mockups: card 3');
// 5 One returned with a reason, one submitted with options A and B and a pick, one approved (cards 4, Pending client mix)
{
  const no = await confirmed('05 Returned and submitted', ['demo-tee-001', 'demo-hoodie-001', 'demo-cap-001']);
  giveBack(no, 'demo-tee-001', 'Please make the logo bigger and move it 2 cm up.');
  submit(no, 'demo-hoodie-001');
  const a = option(no, 'demo-hoodie-001', 'A', 'Front chest logo, 8 cm'); option(no, 'demo-hoodie-001', 'B', 'Tone-on-tone print, 6 cm');
  run('UPDATE mockups SET picked_option_id = ?2, picked_by = 7, picked_at = ?3 WHERE id = ?1', mockupId(no, 'demo-hoodie-001'), a, day(1));
  approve(no, 'demo-cap-001');
  note(no, '1 returned with reason (card 4), 1 submitted with options A and B and a pick, 1 approved');
}
// 6 A client comment is the newest on a mockup (card 5)
{
  const no = await confirmed('06 New client comment', ['demo-tee-001', 'demo-pin-001']);
  approve(no, 'demo-tee-001'); submit(no, 'demo-pin-001');
  comment(no, 'demo-pin-001', 'cyndi_admin', 'Here is the first design.', day(3));
  comment(no, 'demo-pin-001', 'client_user', 'Can the pin be navy instead of black?', day(1));
  note(no, 'newest comment from the client: card 5');
}
// 7 Gate 2 met, no order yet (Pending client, "orders to place" strip)
{
  const no = await confirmed('07 Approved, no order yet', ['demo-tee-001', 'demo-cap-001']);
  approve(no, 'demo-tee-001'); approve(no, 'demo-cap-001');
  run("UPDATE client_projects SET phase = 'MOCKUP_APPROVED' WHERE project_no = ?", no);
  note(no, 'Gate 2 met, no order: Pending client');
}
// 8 Orders: estimate (card 6), final price offered (Pending client)
{
  const no = await project('08 Estimate and offered price', { items: ['demo-hoodie-001'], phase: 'ORDER_CONFIRMED' });
  order(no, 'confirmed', 'estimate', { at: day(5) });
  const o = order(no, 'confirmed', 'offered', { at: day(4) });
  run("INSERT INTO order_price_offers (order_no, version, items_json, goods, fees, shipping, total, status, estimate_total, offered_by, offered_at) SELECT order_no, 1, items_json, 3000, 200, 380, 3580, 'offered', 3000, 'admin', ?2 FROM orders WHERE order_no = ?1", o, day(1));
  run("UPDATE orders SET price_version = 1, shipping_charge = 380 WHERE order_no = ?", o);
  note(no, 'order 1 estimate only (card 6), order 2 final price offered (Pending client)');
}
// 9 A questioned price (card 7) and an order in production without a shipment (card 8)
{
  const no = await project('09 Questioned price', { items: ['demo-hoodie-001'], phase: 'ORDER_CONFIRMED' });
  const q = order(no, 'confirmed', 'questioned', { at: day(5) });
  run("INSERT INTO order_price_offers (order_no, version, items_json, goods, fees, shipping, total, status, estimate_total, offered_by, offered_at, decided_by, decided_at, reason) SELECT order_no, 1, items_json, 3000, 0, 500, 3500, 'questioned', 3000, 'admin', ?2, 'Demo client admin', ?3, 'Shipping looks high for this quantity, please re-check.' FROM orders WHERE order_no = ?1", q, day(4), day(2));
  run("UPDATE orders SET price_version = 1, shipping_charge = 500 WHERE order_no = ?", q);
  order(no, 'processing', 'accepted', { at: day(6) });
  note(no, 'questioned price (card 7), processing order with no shipment record (card 8)');
}
// 10 Shipped with tracking and clean; second shipped with no shipment record; third in transit, last update 10 days ago (card 9)
{
  const ok = await project('10 Shipped with tracking', { items: ['demo-hoodie-001'], phase: 'ORDER_CONFIRMED' });
  shipment(order(ok, 'shipped', 'accepted', { at: day(8) }), 'DHL1234567', day(1));
  note(ok, 'shipped with a fresh tracking number: no task');
  const gap = await project('11 Tracking to update', { items: ['demo-hoodie-001'], phase: 'ORDER_CONFIRMED' });
  order(gap, 'shipped', 'accepted', { at: day(9) });
  shipment(order(gap, 'in_transit', 'accepted', { at: day(14) }), 'SF9988776655', day(10));
  note(gap, 'shipped with no shipment record, and in transit with the last update 10 days ago (card 9)');
}
// 12 Price settled, production to start (card 8 b)
{
  const no = await project('12 Production to start', { items: ['demo-hoodie-001'], phase: 'ORDER_CONFIRMED' });
  order(no, 'confirmed', 'accepted', { at: day(2) });
  note(no, 'price accepted, production to start (card 8)');
}
// 13 All delivered: ready to complete (card 10)
{
  const no = await project('13 All delivered', { items: ['demo-hoodie-001'], phase: 'ORDER_CONFIRMED' });
  order(no, 'delivered', 'accepted', { at: day(30) });
  note(no, 'every order delivered: mark completed (card 10)');
}
// 14 Shortlist submitted, then all designs removed: Cyndi is preparing mockups (card 10, generic need)
{
  const no = await confirmed('14 Waiting for mockup preparation', ['demo-pin-001']);
  run("UPDATE mockups SET status = 'void' WHERE project_no = ?", no);
  note(no, 'confirmed Shortlist without a live mockup: Mockups step Action needed through the generic need (card 10)');
}
// 15 Completed and cancelled (Completed and Closed tabs)
note(await project('15 Completed', { items: ['demo-tee-001'], phase: 'COMPLETED' }), 'COMPLETED');
{
  const no = await project('16 Cancelled', { items: ['demo-tee-001'], phase: 'CANCELLED' });
  run("UPDATE client_projects SET status = 'cancelled' WHERE project_no = ?", no);
  note(no, 'CANCELLED');
}
// 17 A project of the second company with one need (Client filter)
note(await project('17 Other company', { clientId: OTHER, items: null }), 'second company, no list: Client filter');
console.log(map.join('\n'));
console.log(`seeded ${map.length} demo situations`);
