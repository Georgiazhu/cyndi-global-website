// Showcase product flags `hidden` and `compact` on top of the permission and tenancy model.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/showcase-flags.test.mjs
// Every address and value below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adminCookie, p2World, req } from './helpers/tenancy-fixture.mjs';
import { onRequestGet as showcaseGet } from '../functions/api/showcase.js';
import { onRequestGet as adminShowcaseGet, onRequestPost as adminShowcasePost } from '../functions/api/admin/showcase.js';
import { onRequestGet as portalsGet, onRequestPost as portalsPost } from '../functions/api/portal/portals.js';
import { onRequestGet as downloadGet } from '../functions/api/portal/download.js';
import { onRequestPost as scOrdersPost } from '../functions/api/showcase/orders.js';

const callOf = (handler, env) => (path, { cookie, method = 'GET', body } = {}) => handler({
  request: req(path, { method, cookie, body }), env, waitUntil: () => {},
});
const jsonOf = async (res) => res.clone().json().catch(() => null);
const idsOf = (sc) => sc.categories.flatMap((c) => c.products.map((p) => p.id)).sort();
const adminPost = async (w, body) => callOf(adminShowcasePost, w.env)('/api/admin/showcase', { cookie: await adminCookie(), method: 'POST', body });

test('a hidden product is absent from /api/showcase for client_admin and viewer (the design team gets no catalogue at all); other products stay', async () => {
  const w = await p2World();
  w.sqlite.exec("UPDATE showcase_products SET hidden = 1 WHERE id = 'pa2'");
  assert.equal((await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.designer })).status, 403);
  for (const who of ['admin', 'viewer']) {
    const sc = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies[who] }));
    assert.deepEqual(idsOf(sc), ['pa1'], who);
  }
  w.sqlite.exec("UPDATE showcase_products SET hidden = 0 WHERE id = 'pa2'");
  const back = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.admin }));
  assert.deepEqual(idsOf(back), ['pa1', 'pa2']);
});

test('a hidden product is absent from the Portal catalogue for client_admin and is refused as a channel item', async () => {
  const w = await p2World();
  w.sqlite.exec("UPDATE showcase_products SET hidden = 1 WHERE id = 'pa1'");
  const list = await jsonOf(await callOf(portalsGet, w.env)('/api/portal/portals/', { cookie: w.cookies.admin }));
  assert.deepEqual(list.products.map((p) => p.id), ['pa2']);
  const set = await callOf(portalsPost, w.env)('/api/portal/portals/', {
    cookie: w.cookies.admin, method: 'POST', body: { action: 'setItems', portalId: w.portalA, items: [{ productId: 'pa1' }] },
  });
  assert.equal(set.status, 400, 'a hidden product cannot be added to a channel');
  for (const who of ['designer', 'viewer']) {
    const res = await callOf(portalsGet, w.env)('/api/portal/portals/', { cookie: w.cookies[who] });
    assert.ok([200, 403].includes(res.status), `${who}: ${res.status}`);
    if (res.status === 200) assert.ok(!(await jsonOf(res)).products?.some((p) => p.id === 'pa1'), who);
  }
});

test('a hidden product has no spec download and cannot be ordered; visible ones still work', async () => {
  const w = await p2World();
  w.sqlite.exec("UPDATE showcase_products SET hidden = 1 WHERE id = 'pa1'");
  const dl = (id) => callOf(downloadGet, w.env)(`/api/portal/download?productId=${id}`, { cookie: w.cookies.admin });
  assert.equal((await dl('pa1')).status, 404);
  assert.equal((await dl('pa2')).status, 200);
  const order = await callOf(scOrdersPost, w.env)('/api/showcase/orders', {
    cookie: w.cookies.buyer, method: 'POST',
    body: { contact: { name: 'Buyer', email: 'buyer@example.com' }, items: [{ productId: 'pa1', colorIndex: 0, size: 'S', quantity: 10 }] },
  });
  const ob = await jsonOf(order);
  assert.ok(order.status >= 400 && order.status < 500, `ordering a hidden product is refused (${order.status})`);
  assert.match(ob.error, /product not found/);
});

test('compact flag is in the payload as a boolean for every role', async () => {
  const w = await p2World();
  w.sqlite.exec("UPDATE showcase_products SET compact = 1 WHERE id = 'pa2'");
  for (const who of ['admin', 'viewer']) {
    const sc = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies[who] }));
    const prods = Object.fromEntries(sc.categories.flatMap((c) => c.products).map((p) => [p.id, p]));
    assert.equal(prods.pa2.compact, true, who);
    assert.equal(prods.pa1.compact, false, who);
  }
});

test('admin setHidden and setCompact: booleans only, 404 for an unknown product, flags reach the admin list and the saved row', async () => {
  const w = await p2World();
  for (const [op, key] of [['setHidden', 'hidden'], ['setCompact', 'compact']]) {
    assert.equal((await adminPost(w, { op, id: 'pa1', [key]: 'yes' })).status, 400, `${op} string`);
    assert.equal((await adminPost(w, { op, id: 'pa1', [key]: 2 })).status, 400, `${op} number`);
    assert.equal((await adminPost(w, { op, id: 'pa1' })).status, 400, `${op} missing`);
    assert.equal((await adminPost(w, { op, [key]: true })).status, 400, `${op} no id`);
    assert.equal((await adminPost(w, { op, id: 'nope', [key]: true })).status, 404, `${op} unknown`);
    const ok = await adminPost(w, { op, id: 'pa1', [key]: true });
    assert.equal(ok.status, 200, op);
    assert.equal(w.sqlite.prepare(`SELECT ${key} AS v FROM showcase_products WHERE id = 'pa1'`).get().v, 1);
  }
  const list = await jsonOf(await callOf(adminShowcaseGet, w.env)('/api/admin/showcase?clientId=7', { cookie: await adminCookie() }));
  const row = list.products.find((p) => p.id === 'pa1');
  assert.equal(row.hidden, true);
  assert.equal(row.compact, true);
  assert.equal((await adminPost(w, { op: 'setHidden', id: 'pa1', hidden: false })).status, 200);
  assert.equal(w.sqlite.prepare("SELECT hidden AS v FROM showcase_products WHERE id = 'pa1'").get().v, 0);
});

test('cross-client isolation is unchanged: hiding a product of client A changes nothing for client B', async () => {
  const w = await p2World();
  w.sqlite.exec("UPDATE showcase_products SET hidden = 1 WHERE id = 'pa1'");
  const b = await jsonOf(await callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies.viewerB }));
  assert.deepEqual(idsOf(b), ['pb1']);
  assert.doesNotMatch(JSON.stringify(b), /pa1|pa2|Hoodie|Rita/);
  const dl = await callOf(downloadGet, w.env)('/api/portal/download?productId=pa2', { cookie: w.cookies.adminB });
  assert.equal(dl.status, 404, 'other client product: 404');
  const p = await callOf(portalsPost, w.env)('/api/portal/portals/', {
    cookie: w.cookies.adminB, method: 'POST', body: { action: 'setItems', portalId: w.portalB, items: [{ productId: 'pa2' }] },
  });
  assert.equal(p.status, 400);
});

test('price and stock keys stay omitted for the viewer, present for client_admin, with the flags on', async () => {
  const w = await p2World();
  w.sqlite.exec("UPDATE showcase_products SET compact = 1 WHERE id = 'pa1'; UPDATE showcase_products SET hidden = 1 WHERE id = 'pa2'");
  const sc = (who) => callOf(showcaseGet, w.env)('/api/showcase', { cookie: w.cookies[who] }).then(jsonOf);
  const admin = await sc('admin');
  const hoodie = admin.categories[0].products.find((p) => p.id === 'pa1');
  assert.ok(hoodie.pricing && hoodie.stock && hoodie.compact === true);
  for (const who of ['viewer']) {
    const body = await sc(who);
    const h = body.categories[0].products.find((p) => p.id === 'pa1');
    assert.equal(h.compact, true, who);
    for (const k of ['pricing', 'priceIncludes', 'priceNotes', 'currency', 'stock']) assert.ok(!(k in h), `${who}: ${k}`);
    assert.doesNotMatch(JSON.stringify(body), /"pricing"|"stock"|"available"/);
  }
});

test('admin save keeps the flags and the replay of the run-time column adds is harmless', async () => {
  const w = await p2World();
  const saved = await adminPost(w, { op: 'saveProduct', clientId: 7, product: {
    id: 'pa1', categoryId: 'cat-a', name: 'Hoodie', sku: 'HD-01', hidden: true, compact: true, pricing: [{ quantity: 1, price: 38 }],
    colors: [{ id: 'blk', name: 'Black', hex: '#000' }], sizes: ['S', 'M'],
  } });
  assert.equal(saved.status, 200, JSON.stringify(await jsonOf(saved)));
  const row = w.sqlite.prepare("SELECT hidden, compact FROM showcase_products WHERE id = 'pa1'").get();
  assert.deepEqual({ hidden: row.hidden, compact: row.compact }, { hidden: 1, compact: 1 });
  const again = await jsonOf(await callOf(adminShowcaseGet, w.env)('/api/admin/showcase?clientId=7', { cookie: await adminCookie() }));
  assert.equal(again.products.find((x) => x.id === 'pa1').hidden, true);
});
