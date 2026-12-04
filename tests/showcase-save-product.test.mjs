// saveProduct UPSERT: placeholder numbering must match the bound values (new, update, locked update).
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/showcase-save-product.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adminCookie, p2World, req } from './helpers/tenancy-fixture.mjs';
import { onRequestPost as adminShowcasePost } from '../functions/api/admin/showcase.js';

// Wrap env.DB so every INSERT INTO showcase_products records its SQL and bound values.
function spy(w) {
  const calls = [];
  const db = w.env.DB;
  const env = { ...w.env, DB: new Proxy(db, { get(t, k) {
    if (k !== 'prepare') return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
    return (sql) => {
      const st = t.prepare(sql);
      if (!/^\s*INSERT INTO showcase_products/.test(sql)) return st;
      return { ...st, bind: (...vals) => { calls.push({ sql, vals }); return st.bind(...vals); } };
    };
  } }) };
  return { env, calls };
}
const maxIndex = (sql) => Math.max(...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
const post = async (env, product) => adminShowcasePost({
  request: req('/api/admin/showcase', { method: 'POST', cookie: await adminCookie(), body: { op: 'saveProduct', clientId: 7, product } }),
  env, waitUntil: () => {},
});
const P = (extra = {}) => ({ id: 'pn1', categoryId: 'cat-a', name: 'Cap', colors: [{ id: 'blk', name: 'Black', hex: '#000' }], sizes: ['M'], ...extra });

test('saveProduct: new, update and locked update bind exactly the placeholders the SQL uses', async () => {
  const w = await p2World();
  const { env, calls } = spy(w);

  const created = await post(env, P());
  assert.equal(created.status, 200);
  const upd = await post(env, P({ name: 'Cap 2', hidden: true, compact: true }));
  assert.equal(upd.status, 200);
  assert.equal(calls.length, 2);

  // New product: 24 columns, no lock.
  assert.equal(calls[0].vals.length, 24);
  assert.equal(maxIndex(calls[0].sql), 24);
  // Update of an existing row: 24 columns + colours/sizes lock (+ stock fingerprint when tracked).
  const lockCount = calls[1].vals.length - 24;
  assert.ok(lockCount >= 2 && lockCount <= 3, String(lockCount));
  assert.equal(maxIndex(calls[1].sql), calls[1].vals.length);
  assert.match(calls[1].sql, /colors_json IS \?25 AND showcase_products\.sizes_json IS \?26/);

  const row = w.sqlite.prepare("SELECT name, hidden, compact, sort FROM showcase_products WHERE id = 'pn1'").get();
  assert.deepEqual({ name: row.name, hidden: row.hidden, compact: row.compact }, { name: 'Cap 2', hidden: 1, compact: 1 });
  const cl = w.sqlite.prepare("SELECT client_id FROM showcase_products WHERE id = 'pn1'").get();
  assert.equal(cl.client_id, 7, 'client scoping kept');
});

test('saveProduct: a locked update whose colours changed underneath is refused with 409', async () => {
  const w = await p2World();
  const { env, calls } = spy(w);
  assert.equal((await post(env, P())).status, 200);
  const realPrepare = env.DB.prepare;
  // Change the stored colours between the read and the write.
  env.DB = new Proxy(env.DB, { get(t, k) {
    if (k !== 'prepare') return t[k];
    return (sql) => {
      if (/^\s*INSERT INTO showcase_products/.test(sql)) w.sqlite.exec("UPDATE showcase_products SET colors_json = '[]' WHERE id = 'pn1'");
      return realPrepare(sql);
    };
  } });
  const res = await post(env, P({ name: 'Cap 3' }));
  assert.equal(res.status, 409);
  assert.equal(w.sqlite.prepare("SELECT name FROM showcase_products WHERE id = 'pn1'").get().name, 'Cap');
  assert.ok(calls.length >= 1);
});
