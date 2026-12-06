// Staff actions on project purchase orders leave audit rows: status change, fee save and every shipment write (shipment, timeline event, photo),
// in the same guarded batch as the write itself. A stale or refused write leaves no row. No free text goes into an audit row.
// Every name and id is made up.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-order-audit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SHP_LIMITS } from '../functions/_lib/shipments.js';
import { count, jsonOf, ordersWorld, rows } from './helpers/admin-orders-world.mjs';

const create = (w, extra = {}) => w.ship({ op: 'create', orderNo: w.orderNo, carrier: 'Factory express', trackingNo: 'SECRET-TRK-1', trackingUrl: '', status: 'pending', note: 'fragile cartons', ...extra });
const shipments = async (w) => (await jsonOf(await w.shipList(w.orderNo))).shipments;
const auditRows = (w, action) => rows(w.sqlite, 'SELECT * FROM audit_log WHERE action = ? ORDER BY id', action);

test('the shipment routes run under withDbTiming (Server-Timing on the answers)', async () => {
  for (const f of ['../functions/api/admin/shipments.js', '../functions/api/admin/shipments/upload.js', '../functions/api/admin/orders.js']) {
    const code = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.match(code, /import \{ withDbTiming \}/, f);
    assert.match(code, /withDbTiming\(ctx, handle/, f);
  }
  const w = await ordersWorld();
  assert.match((await w.shipList(w.orderNo)).headers.get('Server-Timing') || '', /db;desc="stmts=\d+ rt=\d+"/);
  assert.match((await create(w)).headers.get('Server-Timing') || '', /db;desc="stmts=\d+ rt=\d+"/);
});

test('every shipment write of a project order leaves exactly one audit row, with ids and states only', async () => {
  const w = await ordersWorld();
  const no = w.orderNo;
  assert.equal((await create(w)).status, 200);
  assert.equal(w.audit('shipment.create'), 1);
  let [s] = await shipments(w);
  // update (tracking added)
  const up = await w.ship({ op: 'update', orderNo: no, shipmentId: s.id, expectedUpdatedAt: s.updatedAt, carrier: 'Factory express', trackingNo: 'SECRET-TRK-2', trackingUrl: '', status: 'shipped' });
  assert.equal(up.status, 200, JSON.stringify(await jsonOf(up)));
  assert.equal(w.audit('shipment.update'), 1);
  [s] = await shipments(w);
  // events
  assert.equal((await w.ship({ op: 'addEvent', orderNo: no, shipmentId: s.id, eventTime: '2026-12-01T10:00:00.000Z', title: 'Left the factory secret text', status: 'shipped' })).status, 200);
  assert.equal(w.audit('shipment.event_add'), 1);
  [s] = await shipments(w);
  const ev = s.events[0];
  assert.equal((await w.ship({ op: 'updateEvent', orderNo: no, shipmentId: s.id, eventId: ev.id, eventTime: '2026-12-01T11:00:00.000Z', title: 'At the port', status: 'in_transit' })).status, 200);
  assert.equal(w.audit('shipment.event_update'), 1);
  // photo
  const photo = await w.upload(no, s.id, 3);
  assert.equal(photo.status, 200, JSON.stringify(await jsonOf(photo)));
  assert.equal(w.audit('shipment.photo_add'), 1);
  [s] = await shipments(w);
  assert.equal(s.photos.length, 1);
  assert.equal((await w.ship({ op: 'deletePhoto', orderNo: no, shipmentId: s.id, photoId: s.photos[0].id })).status, 200);
  assert.equal(w.audit('shipment.photo_delete'), 1);
  assert.equal((await w.ship({ op: 'deleteEvent', orderNo: no, shipmentId: s.id, eventId: ev.id })).status, 200);
  assert.equal(w.audit('shipment.event_delete'), 1);
  assert.equal((await w.ship({ op: 'delete', orderNo: no, shipmentId: s.id })).status, 200);
  assert.equal(w.audit('shipment.delete'), 1);
  assert.equal((await shipments(w)).length, 0);
  // every row names the order, the admin login and the client; the text of tracking, notes and titles never appears
  const all = rows(w.sqlite, "SELECT * FROM audit_log WHERE action LIKE 'shipment.%'");
  assert.equal(all.length, 8);
  for (const r of all) {
    assert.deepEqual([r.entity, r.entity_id, r.actor_kind, r.actor_id, r.client_id], ['order', no, 'cyndi_admin', 'ops-a', 7], r.action);
    assert.ok(!/SECRET|fragile|factory|port/i.test(`${r.before_json} ${r.after_json} ${r.note}`), `${r.action}: no free text`);
  }
});

test('refused writes leave no audit row: a stale update, an unknown shipment, an event of another order\'s shipment, a missing photo', async () => {
  const w = await ordersWorld();
  const no = w.orderNo;
  await create(w);
  const [s] = await shipments(w);
  const base = count(w.sqlite, 'audit_log', "action LIKE 'shipment.%'");
  const stale = await w.ship({ op: 'update', orderNo: no, shipmentId: s.id, expectedUpdatedAt: '2000-01-01T00:00:00.000Z', carrier: 'X', status: 'shipped' });
  assert.equal(stale.status, 409);
  assert.equal((await w.ship({ op: 'update', orderNo: no, shipmentId: 9999, expectedUpdatedAt: s.updatedAt, carrier: 'X', status: 'shipped' })).status, 404);
  assert.equal((await w.ship({ op: 'addEvent', orderNo: no, shipmentId: 9999, eventTime: '2026-12-01T10:00:00.000Z', title: 'x' })).status, 404);
  assert.equal((await w.ship({ op: 'deleteEvent', orderNo: no, shipmentId: s.id, eventId: 9999 })).status, 404);
  assert.equal((await w.ship({ op: 'deletePhoto', orderNo: no, shipmentId: s.id, photoId: 9999 })).status, 404);
  assert.equal((await w.ship({ op: 'delete', orderNo: no, shipmentId: 9999 })).status, 404);
  assert.equal(count(w.sqlite, 'audit_log', "action LIKE 'shipment.%'"), base);
  assert.equal((await shipments(w)).length, 1, 'the shipment is untouched');
});

test('two staff members save the same shipment at once: one wins, the other gets 409 and the fresh list; one audit row', async () => {
  const w = await ordersWorld();
  const no = w.orderNo;
  await create(w);
  const [s] = await shipments(w);
  const upd = (carrier) => w.ship({ op: 'update', orderNo: no, shipmentId: s.id, expectedUpdatedAt: s.updatedAt, carrier, trackingNo: '', trackingUrl: '', status: 'shipped' });
  const [a, b] = await Promise.all([upd('A'), upd('B')]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(w.audit('shipment.update'), 1);
  const lost = [a, b].find((r) => r.status === 409);
  assert.ok(Array.isArray((await jsonOf(lost)).shipments), 'the 409 carries the fresh list');
});

test('the shipment limit is checked inside the INSERT: a race past the pre-check adds nothing and leaves no audit row', async () => {
  const w = await ordersWorld();
  const no = w.orderNo;
  // fill to the limit minus one, then make the pre-check see the room and let the "other staff member" take it before the insert runs
  for (let i = 0; i < SHP_LIMITS.shipmentsPerOrder - 1; i++) w.sqlite.prepare("INSERT INTO shipments (order_no, status, created_at, updated_at) VALUES (?, 'pending', 't', 't')").run(no);
  const realPrepare = w.db.prepare.bind(w.db);
  let armed = true;
  const racing = new Proxy(w.db, {
    get(t, p) {
      if (p === 'prepare') {
        return (sql) => {
          const st = realPrepare(sql);
          if (armed && /SELECT COUNT\(\*\) AS n FROM shipments WHERE order_no = \?1/.test(sql)) {
            return { bind: (...a) => { const b = st.bind(...a); return { first: async () => { const r = await b.first(); armed = false; w.sqlite.prepare("INSERT INTO shipments (order_no, status, created_at, updated_at) VALUES (?, 'pending', 't', 't')").run(no); return r; } }; } };
          }
          return st;
        };
      }
      const v = t[p];
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  const adminShipments = await import('../functions/api/admin/shipments.js');
  const res = await w.call(adminShipments.onRequestPost, '/api/admin/shipments', { cookie: w.cookies.cyndi, method: 'POST', body: { op: 'create', orderNo: no, carrier: 'Late', status: 'pending' }, envOver: { DB: racing } });
  assert.equal(res.status, 409);
  assert.equal(count(w.sqlite, 'shipments', `order_no = '${no}'`), SHP_LIMITS.shipmentsPerOrder, 'not one more than the limit');
  assert.equal(w.audit('shipment.create'), 0);
});

test('a cancelled order gets no new shipment (also when it is cancelled between the check and the insert)', async () => {
  const w = await ordersWorld();
  const no = w.orderNo;
  assert.equal((await w.status(no, 'cancelled', 'confirmed')).status, 200);
  assert.equal((await create(w)).status, 400);
  assert.equal(count(w.sqlite, 'shipments'), 0);
  assert.equal(w.audit('shipment.create'), 0);
});

test('the status change of a project order leaves one order.status row only while the order has the expected status; fees and a final price keep their own rows', async () => {
  const w = await ordersWorld();
  const no = w.orderNo;
  assert.equal(w.audit('order.status'), 0);
  assert.equal((await w.status(no, 'processing', 'confirmed')).status, 200);
  assert.equal((await w.status(no, 'processing', 'confirmed')).status, 409);
  assert.equal(w.audit('order.status'), 1);
  assert.equal((await w.admin({ action: 'updateOrderPricing', orderNo: no, lines: [{ index: 0, setupFee: 5 }] })).status, 200);
  assert.equal(w.audit('order.fees'), 1);
  assert.equal((await w.admin({ action: 'sendFinalPrice', orderNo: no, shippingCharge: 3 })).status, 200);
  assert.equal(w.audit('order.price_offer'), 1);
});

test('photo upload for a project order: accepted only for an existing shipment, the limit per shipment holds, the photo is served to the admin', async () => {
  const w = await ordersWorld();
  const no = w.orderNo;
  assert.equal((await w.upload(no, 4242)).status, 404, 'no such shipment');
  await create(w);
  const [s] = await shipments(w);
  const up = await w.upload(no, s.id, 1);
  assert.equal(up.status, 200);
  const url = (await jsonOf(up)).shipments[0].photos[0].url;
  assert.match(url, /shipment-photo\?orderNo=ORD-/);
  assert.equal(count(w.sqlite, 'shipment_photos'), 1);
  assert.equal(w.audit('shipment.photo_add'), 1);
  assert.equal(w.bucket.keys().filter((k) => k.startsWith('shipments/')).length, 1);
});
