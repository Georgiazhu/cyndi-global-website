// Fixture for the S3a data-layer tests (tests/selection.test.mjs): a database shaped like production after
// 0020 (client tier), the 0021 migration helpers, two clients with catalogues, and a few shortcuts.
// Needs Node >= 22.5 (node:sqlite). Every name, address and id below is made up.
import { DatabaseSync } from 'node:sqlite';
import { d1 } from './d1.mjs';
import { applyOneByOne, applyWhole } from './apply-migration.mjs';
import { MIGRATIONS_0020, addAccounts, prodBefore0020 } from './tenancy-fixture.mjs';

export const MIGRATIONS_0021 = {
  A: '0021_workflow_documents.sql',
  B: '0021_workflow_documents_columns.sql',
  C: '0021_workflow_documents_finish.sql',
  D: '0021b_workflow_documents_after_deploy.sql',
  E: '0021c_mockups_after_deploy.sql',   // the second part-D file: state machine and freeze triggers of the mockup tables (S3b)
};
export const MIGRATIONS_0022 = {
  A: '0022_mockup_images.sql',
  B: '0022_mockup_images_columns.sql',
  C: '0022_mockup_images_finish.sql',
  D: '0022b_mockup_images_after_deploy.sql',  // replaces the file-freeze trigger of 0021c (reorder) and guards the comment images
};
export const MIGRATIONS_0023 = { A: '0023_mockup_comment_images_limit.sql' }; // comment images 3 -> 10 (table rebuild)
// New ordering flow: product-level Shortlist (A tables, copy = data copy, C swap) and the order price offers.
export const MIGRATIONS_0025 = { A: '0025_product_shortlist.sql', B: '0025_product_shortlist_copy.sql', C: '0025_product_shortlist_finish.sql' };
export const MIGRATIONS_0026 = { A: '0026_order_price_offers.sql', B: '0026_order_price_offers_columns.sql', C: '0026_order_price_offers_finish.sql' };
export const MIGRATIONS_0027 = { A: '0027_mockup_options.sql', B: '0027_mockup_options_columns.sql', C: '0027_mockup_options_finish.sql', D: '0027_mockup_options_after_deploy.sql' };
export const MIGRATIONS_0031 = { A: '0031_public_link_tables.sql', B: '0031_public_link_columns.sql', C: '0031_public_link_finish.sql' };
export const MIGRATIONS_0030 = { B: '0030_personal_links_columns.sql', C: '0030_personal_links_finish.sql' };
export const MIGRATIONS_0028 = { A: '0028_stock_receipts.sql', B: '0028_stock_receipts_columns.sql', C: '0028_stock_receipts_finish.sql' };
export const T0 = '2026-03-01T10:00:00.000Z';
// Accounts of tenancy-fixture: 6 admin-a (client 7), 8 viewer-a (client 7), 10 admin-b (client 8).
export const A_ADMIN = { kind: 'client_user', id: '6' };
export const B_ADMIN = { kind: 'client_user', id: '10' };
export const CYNDI = { kind: 'cyndi_admin', id: 'cyndi-test' };
export const CLIENT_A = 7;
export const CLIENT_B = 8;

/**
 * Catalogue. Client 7: p1 hoodie (1 colour, S/M), p2 cap (no colour, OS), p3 tote (no colour, no size),
 * p5 tee (2 colours, no sizes), p6 badge (colour without id), p7 mug (not in any Showcase). Client 8: q1.
 * Colours carry ids the way the admin showcase save assigns them.
 */
export function seedCatalogue(sqlite) {
  sqlite.exec('DELETE FROM inventory; DELETE FROM showcase_products; DELETE FROM showcase_categories;');
  sqlite.exec(`INSERT INTO showcase_categories (id, name, sort, updated_at, client_id) VALUES
    ('apparel', 'Apparel', 1, '2026-01-01', 7), ('drink', 'Drinkware', 2, '2026-01-01', 7), ('other-cat', 'Other client cat', 1, '2026-01-01', 8)`);
  const ins = sqlite.prepare(`INSERT INTO showcase_products (id, category_id, sku, name, image, colors_json, sizes_json, pricing_json, sort, updated_at, client_id)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, '2026-01-01', ?10)`);
  const tiers = (a, b) => JSON.stringify([{ quantity: 1, price: a }, { quantity: 100, price: b }]);
  ins.run('p1', 'apparel', 'HD-01', 'Hoodie', '/img/hd.png', '[{"id":"blk","name":"Black","hex":"#000000"}]', '["S","M"]', tiers(38, 30), 1, 7);
  ins.run('p2', 'apparel', 'CP-02', 'Cap', '', '[]', '["OS"]', tiers(14, 11), 2, 7);
  ins.run('p3', 'apparel', 'TB-03', 'Tote', '', '[]', '[]', tiers(9, 7), 3, 7);
  ins.run('p5', 'apparel', 'TE-05', 'Tee', '', '[{"id":"red","name":"Red"},{"id":"blu","name":"Blue"}]', '[]', tiers(20, 16), 5, 7);
  ins.run('p6', 'apparel', 'BD-06', 'Badge', '', '[{"name":"No id colour"}]', '[]', tiers(3, 2), 6, 7);
  ins.run('p7', 'drink', 'MG-07', 'Mug', '', '[]', '[]', tiers(8, 6), 7, 7);
  ins.run('q1', 'other-cat', 'XX-01', 'Other client item', '', '[]', '["OS"]', tiers(99, 90), 1, 8);
  sqlite.exec(`INSERT INTO inventory (sku, product_id, color_id, size, available, reserved, incoming, damaged, created_by, created_at, updated_at) VALUES
    ('HD-01-BLK-S', 'p1', 'blk', 'S', 5, 1, 40, 0, 'admin', '2026-01-01', '2026-01-01'),
    ('CP-02-OS', 'p2', '', 'OS', 12, 0, 0, 0, 'admin', '2026-01-01', '2026-01-01')`);
}

/** A database with 0020 A/B, the catalogue, and 0021 applied to the chosen parts (E = 0021c, off by default: the older tests edit mockup rows by hand; F = 0022 A/B/C, G = 0022b; P = 0025 + 0026, on by default when A is). */
export function selSqlite({ A = true, B = true, C = true, D = true, E = false, F = false, G = false, catalogue = true, P = true } = {}) {
  const sqlite = prodBefore0020();
  applyWhole(sqlite, MIGRATIONS_0020.A);
  applyOneByOne(sqlite, MIGRATIONS_0020.B);
  addAccounts(sqlite);
  if (catalogue) seedCatalogue(sqlite);
  if (A) applyWhole(sqlite, MIGRATIONS_0021.A);
  if (B) applyOneByOne(sqlite, MIGRATIONS_0021.B);
  if (C) applyWhole(sqlite, MIGRATIONS_0021.C);
  if (D) applyWhole(sqlite, MIGRATIONS_0021.D);
  if (E) applyWhole(sqlite, MIGRATIONS_0021.E);
  if (F) { applyWhole(sqlite, MIGRATIONS_0022.A); applyOneByOne(sqlite, MIGRATIONS_0022.B); applyWhole(sqlite, MIGRATIONS_0022.C); }
  // 0022 C installs the (0022 version of the) file-update trigger even where 0021c is not installed; the worlds that test the trigger-free code path want none
  if (F && !E) sqlite.exec('DROP TRIGGER IF EXISTS trg_mockup_files_frozen_upd');
  if (G) applyWhole(sqlite, MIGRATIONS_0022.D);
  if (P && A) {
    applyNewFlow(sqlite, { F, G });
    // 0025 C recreates the three line-freeze triggers of 0021b; a world without 0021b (D: false) must not have them
    if (!D) sqlite.exec('DROP TRIGGER IF EXISTS trg_selection_lines_frozen_ins; DROP TRIGGER IF EXISTS trg_selection_lines_frozen_upd; DROP TRIGGER IF EXISTS trg_selection_lines_frozen_del;');
    // 0027 C recreates the file-update trigger (like 0022 C): the trigger-free worlds want none
    if (F && !E) sqlite.exec('DROP TRIGGER IF EXISTS trg_mockup_files_frozen_upd');
  }
  return sqlite;
}
/**
 * 0025 (product-level Shortlist), 0026 (price offers) and 0027 (design options) on a database that has the 0021 line table and the
 * orders table. 0027 C needs the 0022 columns (F) and replaces the file trigger like 0022 C; its D triggers come with G.
 */
export function applyNewFlow(sqlite, { F = true, G = true } = {}) {
  applyWhole(sqlite, MIGRATIONS_0025.A);
  applyWhole(sqlite, MIGRATIONS_0025.B);
  applyWhole(sqlite, MIGRATIONS_0025.C);
  applyWhole(sqlite, MIGRATIONS_0026.A);
  applyOneByOne(sqlite, MIGRATIONS_0026.B);
  applyWhole(sqlite, MIGRATIONS_0026.C);
  applyWhole(sqlite, MIGRATIONS_0027.A);
  applyOneByOne(sqlite, MIGRATIONS_0027.B);
  if (F) applyWhole(sqlite, MIGRATIONS_0027.C);
  if (F && G) applyWhole(sqlite, MIGRATIONS_0027.D);
  // 0030 (personal links columns), so the redemption schema probe of a fully migrated database finds everything
  applyOneByOne(sqlite, MIGRATIONS_0030.B);
  applyWhole(sqlite, MIGRATIONS_0030.C);
  // 0031 (public link: e-mail check table, claim and campaign columns, duplicate-key index)
  applyWhole(sqlite, MIGRATIONS_0031.A);
  applyOneByOne(sqlite, MIGRATIONS_0031.B);
  applyWhole(sqlite, MIGRATIONS_0031.C);
  // 0033 (campaign preview: preview link table; retired TEST status back to DRAFT)
  applyWhole(sqlite, '0033_campaign_preview.sql');
}
export function selWorld(opts) {
  const sqlite = selSqlite(opts);
  return { sqlite, db: d1(sqlite) };
}
export { DatabaseSync, d1 };

/** Insert a project by SQL (legacy shape plus the 0021 columns left at their defaults). */
export function insertProject(sqlite, p = {}) {
  const row = {
    project_no: 'PRJ-26-901', user_id: '6', title: 'Fixture project', created_by: 'Fixture', status: 'active', stage: 1,
    shortlist_json: '[]', mockups_json: '[]', client_id: CLIENT_A, ...p,
  };
  sqlite.prepare(`INSERT INTO client_projects (project_no, user_id, title, created_by, created_at, stage, status, shortlist_json, mockups_json, updated_at, client_id)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?5, ?10)`).run(row.project_no, row.user_id, row.title, row.created_by, T0, row.stage, row.status,
    row.shortlist_json, row.mockups_json, row.client_id);
  return row.project_no;
}

export const count = (sqlite, table, where = '1=1', ...binds) => sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...binds).n;
export const one = (sqlite, sql, ...binds) => sqlite.prepare(sql).get(...binds);
export const rows = (sqlite, sql, ...binds) => sqlite.prepare(sql).all(...binds);
