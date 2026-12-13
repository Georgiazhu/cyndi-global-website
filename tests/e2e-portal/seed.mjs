#!/usr/bin/env node
// LOCAL ONLY. Seeds two companies (Acme Test, Beta Test) with one account per role, a Cyndi staff password, catalogue,
// stock and two projects into the scratch local D1 file. Usage: node seed.mjs <sqlite-file> <out.json>
// Refuses any path that is not under a "-state" folder.
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { d1 } from '../../tests/helpers/d1.mjs';
import { hashPassword } from '../../functions/_lib/customer-auth.js';
import { hashAdminPassword } from '../../functions/_lib/auth.js';
import { createProject, publishShowcase, setShowcaseItems } from '../../functions/_lib/selection.js';
const [file, out] = process.argv.slice(2);
if (!file || !out || !/-state\//.test(resolve(file))) { console.error('usage: seed.mjs <sqlite under *-state/> <out.json>'); process.exit(2); }
const sqlite = new DatabaseSync(resolve(file));
sqlite.exec('PRAGMA foreign_keys = ON');
const db = d1(sqlite);
const T = new Date().toISOString();
export const PASSWORD = 'Passw0rd!Test1';
const env = { CUSTOMER_PBKDF2_ITERATIONS: '10000' };
const run = (sql, ...a) => sqlite.prepare(sql).run(...a);
const get = (sql, ...a) => sqlite.prepare(sql).get(...a);
const ids = { clients: {}, users: {}, products: {} };
for (const [key, code, name] of [['A', 'ACME', 'Acme Test'], ['B', 'BETA', 'Beta Test']]) {
  run('INSERT INTO clients (code, name, status, created_at, updated_at) VALUES (?,?,?,?,?)', code, name, 'active', T, T);
  ids.clients[key] = Number(get('SELECT id FROM clients WHERE code = ?', code).id);
}
const rec = await hashPassword(PASSWORD, env);
const roles = { admin: 'client_admin', designer: 'client_designer', buyer: 'client_buyer', viewer: 'client_viewer', shared: 'client_shared' };
for (const co of ['A', 'B']) {
  for (const [short, role] of Object.entries(roles)) {
    if (co === 'B' && !['admin', 'designer', 'buyer', 'viewer', 'shared'].includes(short)) continue;
    const email = `${short}-${co.toLowerCase()}@example.invalid`;
    run(`INSERT INTO customers (email, password_hash, password_salt, display_name, status, created_at, client_id, showcase_access, must_change_password)
      VALUES (?,?,?,?,'active',?,?,0,0)`, email, rec.hash, rec.salt, `${short} ${co}`, T, ids.clients[co]);
    const id = Number(get('SELECT id FROM customers WHERE email = ?', email).id);
    run(`INSERT INTO client_users (customer_id, client_id, role, status, expires_at, invited_by, created_at, updated_at) VALUES (?,?,?,'active',?,?,?,?)`,
      id, ids.clients[co], role, role === 'client_shared' ? new Date(Date.now() + 365 * 864e5).toISOString() : null, 'e2e-seed', T, T);
    ids.users[`${short}${co}`] = { id, email, role, client: ids.clients[co] };
  }
}
// n0: a customer account with no company membership.
run(`INSERT INTO customers (email, password_hash, password_salt, display_name, status, created_at, client_id, showcase_access, must_change_password)
  VALUES ('nobody@example.invalid',?,?, 'no member','active',?,NULL,0,0)`, rec.hash, rec.salt, T);
ids.users.n0 = { id: Number(get("SELECT id FROM customers WHERE email='nobody@example.invalid'").id), email: 'nobody@example.invalid' };
// Cyndi staff: a known password for the admin_users row 'e2e-staff' (the seeded 'admin' row is left alone).
const salt = 'e2e0123456789abcdef0123456789abc';
run(`INSERT OR REPLACE INTO admin_users (username, password_hash, password_salt, display_name, status, created_at, updated_at) VALUES ('e2e-staff', ?, ?, 'E2E Staff', 'active', ?, ?)`,
  await hashAdminPassword(PASSWORD, salt), salt, T, T);
// Catalogue and stock.
run(`INSERT INTO showcase_categories (id, name, sort, updated_at, client_id) VALUES ('cat-a','Apparel A',1,?,?),('cat-b','Apparel B',1,?,?)`, T, ids.clients.A, T, ids.clients.B);
const prod = sqlite.prepare(`INSERT INTO showcase_products (id, category_id, sku, name, description, features_json, image, gallery_json, colors_json, sizes_json, pricing_json,
  price_includes, price_notes_json, charges_json, currency, moq, lead_time, sort, updated_at, client_id) VALUES (?,?,?,?,?, '[]', '', '[]', ?, ?, ?, 'logo print', '[]', '[]', '$', 1, 10, ?, ?, ?)`);
const colors = JSON.stringify([{ id: 'blk', name: 'Black', hex: '#000000' }, { id: 'alu', name: 'Aluminum', hex: '#c0c0c0' }]);
const price = JSON.stringify([{ quantity: 1, price: 38.5 }, { quantity: 100, price: 30 }]);
const big = Array.from({ length: 300 }, (_, i) => `V${String(i + 1).padStart(3, '0')}`);
prod.run('a-p1', 'cat-a', 'HD-01', 'Seed Hoodie', 'A warm hoodie', colors, JSON.stringify(['S', 'M', 'L']), price, 1, T, ids.clients.A);
prod.run('a-p2', 'cat-a', 'CP-02', 'Seed Cap', 'A cap', '[]', JSON.stringify(['OS']), price, 2, T, ids.clients.A);
prod.run('a-big', 'cat-a', 'BG-03', 'Seed Big Range', 'Many sizes', '[]', JSON.stringify(big), price, 3, T, ids.clients.A);
prod.run('b-p1', 'cat-b', 'HD-01', 'Seed Hoodie', 'Beta hoodie', colors, JSON.stringify(['S', 'M', 'L']), price, 1, T, ids.clients.B);
prod.run('b-p2', 'cat-b', 'TB-09', 'Beta Tote', 'Beta tote', '[]', JSON.stringify(['OS']), price, 2, T, ids.clients.B);
const inv = sqlite.prepare(`INSERT INTO inventory (sku, product_id, color_id, size, available, reserved, incoming, damaged, created_by, created_at, updated_at) VALUES (?,?,?,?,?,0,?,0,'e2e-seed',?,?)`);
const stock = [
  ['HD-01-BLK-S', 'a-p1', 'blk', 'S', 20, 0], ['HD-01-BLK-M', 'a-p1', 'blk', 'M', 50, 0], ['HD-01-BLK-L', 'a-p1', 'blk', 'L', 0, 0],
  ['HD-01-ALU-S', 'a-p1', 'alu', 'S', 5, 0], ['HD-01-ALU-M', 'a-p1', 'alu', 'M', 10, 0], ['HD-01-ALU-L', 'a-p1', 'alu', 'L', 0, 40],
  ['CP-02-OS', 'a-p2', '', 'OS', 100000, 0],
  ['HD-01-BLK-M-B', 'b-p1', 'blk', 'M', 7, 0], ['HD-01-BLK-S-B', 'b-p1', 'blk', 'S', 3, 0], ['TB-09-OS', 'b-p2', '', 'OS', 500, 0],
  ...big.map((s) => [`BG-03-${s}`, 'a-big', '', s, 1000, 0]),
];
for (const [sku, p, c, s, a, inc] of stock) inv.run(sku, p, c, s, a, inc, T, T);
// Showcase meta (title block) per company.
for (const co of ['A', 'B']) {
  try {
    run('INSERT OR REPLACE INTO showcase_meta_client (client_id, data_json, updated_at) VALUES (?,?,?)', ids.clients[co],
      JSON.stringify({ title: `SHOWCASE ${co}`, subtitle: 'Seed', projectName: `Proj ${co}`, date: '1/1/26', recipients: [], disclaimer: 'All prices herein are pre-tax', jobs: [] }), T);
  } catch (e) { console.log('showcase_meta_client:', e.message); }
}
// One published project per company (through the repo's own library).
const CYNDI = { kind: 'cyndi_admin', id: 'e2e-staff' };
for (const [co, items, suffix] of [['A', ['a-p1'], ''], ['B', ['b-p1'], ''], ['A', ['a-p1', 'a-p2'], '2'], ['A', ['a-p1'], '3']]) {
  const { projectNo } = await createProject(db, { clientId: ids.clients[co], userId: String(ids.users[`admin${co}`].id), createdBy: 'Cyndi Global', fields: { title: `E2E Project ${co}${suffix}`, brief: 'seed' } });
  await setShowcaseItems(db, { projectNo, actor: CYNDI, items: items.map((productId) => ({ productId })) });
  await publishShowcase(db, { projectNo, actor: CYNDI });
  ids.products[`project${co}${suffix}`] = projectNo;
}
ids.password = PASSWORD;
writeFileSync(resolve(out), JSON.stringify(ids, null, 2));
console.log('seeded', JSON.stringify(ids.clients), Object.keys(ids.users).join(','), ids.products);
sqlite.close();
