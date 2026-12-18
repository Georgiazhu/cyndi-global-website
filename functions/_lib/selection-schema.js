// Schema for the S3a documents: migration 0021 (A: tables, B: columns, C: indexes on new columns).
// The SQL files in migrations/ mirror these constants; tests/selection.test.mjs compares both.
//
// Like redemption-schema.js and tenancy-schema.js: the function creates tables, adds missing columns and
// creates indexes defensively, so the code keeps working before the owner pastes the migration. It NEVER
// creates triggers (0021b is pasted by the owner after deploy), never DELETEs or UPDATEs business rows and
// never backfills (the phase backfill is the owner's part C).
//
// Older drafts of 0021 created project_showcases WITH versions, selection_sheets WITH a showcase_id / id / version
// column (several sheet rows per project, a 'superseded' state) and selection_sheet_lines keyed by sheet_id.
// CREATE TABLE IF NOT EXISTS never changes an existing table, so the helper does not try: it detects that shape and
// throws SCHEMA_OUTDATED (selection.js maps it to a 503 SelectionError). Fix for a LOCAL database:
// scripts/reset-local-showcase-tables.sql, then paste migration 0021 A and D again. Production never had them.
//
// The mockup tables of 0021 A (steps 4-5, D32): `mockups` is created by ensureSelectionSchema (confirmSheet writes it);
// mockup_files, mockup_comments and project_assets are created by ensureMockupSchema (functions/_lib/mockups.js).
// The table `mockup_versions` of the earlier draft is gone: nothing reads or creates it any more. A LOCAL database that
// still has it and the old mockup_files / mockup_comments shape (column mockup_version_id) gets SCHEMA_OUTDATED from
// ensureMockupSchema only; the S3a functions are not blocked by it (reset: scripts/reset-local-mockup-tables.sql).
import { runOnce } from './ready-once.js';
import { RAW_DB } from './db-timing.js';
import { RDX_TABLES_DDL } from './redemption-schema.js';
import { ensureTenancyColumns, tenAddMissingColumns } from './tenancy-schema.js';
import { ddlObjectNames, schemaPresent } from './schema-probe.js';

export const SEL_TABLES_DDL = [
  // Showcase (D26): one row per project, no versions. draft = hidden from the client, published = visible.
  `CREATE TABLE IF NOT EXISTS project_showcases (
    project_no   TEXT NOT NULL PRIMARY KEY REFERENCES client_projects(project_no),
    client_id    INTEGER NOT NULL REFERENCES clients(id),
    status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
    published_at TEXT,
    updated_at   TEXT NOT NULL,
    updated_by   TEXT NOT NULL,
    CONSTRAINT showcase_published_at CHECK (status = 'draft' OR published_at IS NOT NULL)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_project_showcases_client ON project_showcases(client_id, project_no)',
  `CREATE TABLE IF NOT EXISTS project_showcase_items (
    project_no TEXT NOT NULL REFERENCES project_showcases(project_no),
    client_id  INTEGER NOT NULL REFERENCES clients(id),
    product_id TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_no, product_id)
  )`,
  // Selection sheet (D27): ONE row per project, states draft and confirmed only, revision + content_hash instead of versions.
  `CREATE TABLE IF NOT EXISTS selection_sheets (
    project_no        TEXT NOT NULL PRIMARY KEY REFERENCES client_projects(project_no),
    client_id         INTEGER NOT NULL REFERENCES clients(id),
    status            TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed')),
    revision          INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
    content_hash      TEXT,
    confirmed_by      INTEGER REFERENCES customers(id),
    confirmed_at      TEXT,
    confirmed_ip_hash TEXT,
    created_by        TEXT NOT NULL,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    CONSTRAINT sheet_confirmed_fields CHECK (
      (status = 'draft' AND content_hash IS NULL AND confirmed_by IS NULL AND confirmed_at IS NULL)
      OR (status = 'confirmed' AND content_hash IS NOT NULL AND confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL))
  )`,
  'CREATE INDEX IF NOT EXISTS idx_selection_sheets_client ON selection_sheets(client_id, project_no, status)',
  // New ordering flow (migration 0025): the Shortlist holds products only; colour, size and quantity are chosen when an order is placed.
  `CREATE TABLE IF NOT EXISTS selection_sheet_lines (
    project_no TEXT NOT NULL REFERENCES selection_sheets(project_no) ON DELETE CASCADE,
    line_no    INTEGER NOT NULL CHECK (line_no >= 1),
    product_id TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '' CONSTRAINT sel_line_note CHECK (length(note) <= 300),
    PRIMARY KEY (project_no, line_no),
    UNIQUE (project_no, product_id)
  )`,
  // The old variant rows (colour, size, quantity) of Shortlists that were migrated; read only (triggers in 0025 C).
  `CREATE TABLE IF NOT EXISTS selection_line_archive (
    project_no  TEXT NOT NULL,
    line_no     INTEGER NOT NULL,
    product_id  TEXT NOT NULL,
    color_id    TEXT NOT NULL DEFAULT '',
    size        TEXT NOT NULL DEFAULT '',
    qty         INTEGER NOT NULL,
    note        TEXT NOT NULL DEFAULT '',
    archived_at TEXT NOT NULL,
    PRIMARY KEY (project_no, line_no)
  )`,
];

// Steps 4-5 (D32, D33). `mockups` is part of the S3a schema because confirmSheet writes one `todo` row per product in the
// same batch that confirms the selection. The files, comments and assets tables are only used by functions/_lib/mockups.js:
// ensureMockupSchema() below creates them (and refuses an old shape), so the S3a functions keep working on a local
// database that still has the old mockup_versions-era tables.
export const SEL_MOCKUPS_DDL = [
  `CREATE TABLE IF NOT EXISTS mockups (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    project_no         TEXT NOT NULL REFERENCES client_projects(project_no),
    client_id          INTEGER NOT NULL REFERENCES clients(id),
    product_id         TEXT NOT NULL,
    status             TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','submitted','approved','returned','void')),
    round              INTEGER NOT NULL DEFAULT 0 CHECK (round >= 0),
    selection_revision INTEGER NOT NULL CHECK (selection_revision >= 1),
    selection_hash     TEXT NOT NULL,
    lines_hash         TEXT,
    note               TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 600),
    content_hash       TEXT,
    submitted_at       TEXT,
    decided_by         INTEGER REFERENCES customers(id),
    decided_at         TEXT,
    decided_ip_hash    TEXT,
    decision_note      TEXT CHECK (decision_note IS NULL OR length(decision_note) <= 600),
    created_by         TEXT NOT NULL,
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL,
    UNIQUE (project_no, product_id),
    CONSTRAINT mockup_round_with_status CHECK (status IN ('todo','void') OR round >= 1),
    CONSTRAINT mockup_submitted_fields CHECK (status NOT IN ('submitted','approved','returned') OR (content_hash IS NOT NULL AND submitted_at IS NOT NULL)),
    CONSTRAINT mockup_decision_fields CHECK (
      (status = 'approved' AND decided_by IS NOT NULL AND decided_at IS NOT NULL)
      OR (status = 'returned' AND decided_by IS NOT NULL AND decided_at IS NOT NULL AND decision_note IS NOT NULL AND length(decision_note) >= 1)
      OR status = 'void'
      OR (status IN ('todo','submitted') AND decided_by IS NULL AND decided_at IS NULL AND decision_note IS NULL))
  )`,
  'CREATE INDEX IF NOT EXISTS idx_mockups_client ON mockups(client_id, project_no, status)',
  'CREATE INDEX IF NOT EXISTS idx_mockups_status ON mockups(status, updated_at)',
];
export const MOCKUP_FILES_DDL = [
  `CREATE TABLE IF NOT EXISTS mockup_files (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    mockup_id    INTEGER NOT NULL REFERENCES mockups(id),
    label        TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 80),
    r2_key       TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/png','image/jpeg','image/webp')),
    size_bytes   INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
    sha256       TEXT NOT NULL CHECK (length(sha256) = 64),
    round        INTEGER CHECK (round IS NULL OR round >= 1),
    uploaded_by  TEXT NOT NULL,
    created_at   TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_mockup_files_mockup ON mockup_files(mockup_id, round)',
  `CREATE TABLE IF NOT EXISTS mockup_comments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    mockup_id   INTEGER NOT NULL REFERENCES mockups(id),
    client_id   INTEGER NOT NULL REFERENCES clients(id),
    author_kind TEXT NOT NULL CHECK (author_kind IN ('cyndi_admin','client_user')),
    author_id   TEXT NOT NULL,
    body        TEXT NOT NULL CHECK (length(body) >= 1 AND length(body) <= 2000),
    created_at  TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_mockup_comments_mockup ON mockup_comments(mockup_id, id)',
  `CREATE TABLE IF NOT EXISTS project_assets (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_no   TEXT NOT NULL REFERENCES client_projects(project_no),
    client_id    INTEGER NOT NULL REFERENCES clients(id),
    r2_key       TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL,
    size_bytes   INTEGER NOT NULL CHECK (size_bytes > 0),
    file_name    TEXT NOT NULL DEFAULT '',
    uploaded_by  TEXT NOT NULL,
    created_at   TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_project_assets_project ON project_assets(client_id, project_no)',
];
// Migration 0022 A: images attached to a comment (comments and return reasons), same checks as mockup_files.
export const MOCKUP_IMAGES_DDL = [
  `CREATE TABLE IF NOT EXISTS mockup_comment_images (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    comment_id   INTEGER NOT NULL REFERENCES mockup_comments(id),
    mockup_id    INTEGER NOT NULL REFERENCES mockups(id),
    client_id    INTEGER NOT NULL REFERENCES clients(id),
    position     INTEGER NOT NULL CHECK (position BETWEEN 1 AND 10),
    r2_key       TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/png','image/jpeg','image/webp')),
    size_bytes   INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
    sha256       TEXT NOT NULL CHECK (length(sha256) = 64),
    created_at   TEXT NOT NULL,
    UNIQUE (comment_id, position)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_mockup_comment_images_comment ON mockup_comment_images(comment_id, position)',
];
// Migration 0022 B: [table, column, definition] added to the 0021 mockup tables.
export const MOCKUP_COLUMNS = [
  ['mockup_files', 'position', 'INTEGER NOT NULL DEFAULT 0'],
  ['mockup_comments', 'kind', "TEXT NOT NULL DEFAULT 'comment'"],
];

// Migration 0027 A: design options of a mockup (several per product and round; the client picks one).
export const MOCKUP_OPTIONS_DDL = [
  `CREATE TABLE IF NOT EXISTS mockup_options (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  mockup_id   INTEGER NOT NULL REFERENCES mockups(id),
  round       INTEGER CHECK (round IS NULL OR round >= 1),
  label       TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 4),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  position    INTEGER NOT NULL DEFAULT 0,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL
)`,
  'CREATE INDEX IF NOT EXISTS idx_mockup_options_mockup ON mockup_options(mockup_id, round, position)',
];
// Migration 0027 B: [table, column, definition].
export const MOCKUP_OPTION_COLUMNS = [
  ['mockup_files', 'option_id', 'INTEGER'],
  ['mockups', 'picked_option_id', 'INTEGER'],
  ['mockups', 'picked_by', 'INTEGER'],
  ['mockups', 'picked_at', 'TEXT'],
];

// Part B: [table, column, definition]. Names and definitions are fixed literals (never user input).
export const SEL_COLUMNS = [
  ['client_projects', 'phase', "TEXT NOT NULL DEFAULT 'BRIEF'"],
  ['client_projects', 'categories_json', "TEXT NOT NULL DEFAULT '[]'"],
  ['client_projects', 'qty_estimate', 'INTEGER'],
  ['client_projects', 'needed_by', 'TEXT'],
  ['client_projects', 'budget_note', "TEXT NOT NULL DEFAULT ''"],
  ['client_projects', 'created_for', 'TEXT'],
];

// Part C index (it sits on a part B column, so it is created after the columns).
export const SEL_INDEXES_AFTER_COLUMNS = [
  'CREATE INDEX IF NOT EXISTS idx_client_projects_phase ON client_projects(phase)',
];

// batch_guard (the sentinel table of guardStmt) and audit_log come from 0019 A; selection.js writes to both.
const SHARED_FROM_0019 = RDX_TABLES_DDL.filter((sql) => /\b(batch_guard|audit_log)\b/.test(sql));

/** Old-shape columns that must not exist any more: [table, column]. */
export const SEL_OLD_SHAPE_COLUMNS = [
  ['project_showcases', 'id'],
  ['project_showcases', 'version'],
  ['project_showcase_items', 'showcase_id'],
  ['project_showcase_items', 'reused_from_quote_no'],
  ['selection_sheets', 'showcase_id'],
  // D27 (2026-11-27): one selection sheet per project, no versions, lines keyed by project_no
  ['selection_sheets', 'id'],
  ['selection_sheets', 'version'],
  ['selection_sheet_lines', 'sheet_id'],
  // 0025 (2026-12): product-level lines. The old variant columns must be gone (paste 0025 C); until then the Shortlist answers 503.
  ['selection_sheet_lines', 'qty'],
  ['selection_sheet_lines', 'color_id'],
  ['selection_sheet_lines', 'size'],
];
/** Old shape of the mockup tables (before D32: files and comments pointed at mockup_versions). Only ensureMockupSchema looks at it. */
export const MOCKUP_OLD_SHAPE_COLUMNS = [
  ['mockup_files', 'mockup_version_id'],
  ['mockup_comments', 'mockup_version_id'],
];
async function assertNotOldShape(db, list = SEL_OLD_SHAPE_COLUMNS) {
  const found = [];
  // One read for the whole list. The tables are fixed literals above, never input.
  const tables = [...new Set(list.map(([t]) => t))];
  const res = await db.prepare(`SELECT t.name || '.' || p.name AS n FROM sqlite_master t, pragma_table_info(t.name) p
    WHERE t.type = 'table' AND t.name IN (${tables.map((_, i) => `?${i + 1}`).join(',')})`).bind(...tables).all();
  const have = new Set((res.results || []).map((r) => r.n));
  for (const [table, column] of list) if (have.has(`${table}.${column}`)) found.push(`${table}.${column}`);
  if (found.length) {
    const mockupShape = list === MOCKUP_OLD_SHAPE_COLUMNS;
    const err = new Error(mockupShape
      ? `The mockup tables have an old shape (one row per version, before D32) (${found.join(', ')}). Local database: run scripts/reset-local-mockup-tables.sql, then paste migration 0021 A, 0021b and 0021c again.`
      : `The workflow tables have an old shape (versioned Showcase or versioned selection sheets) (${found.join(', ')}). Local database: run scripts/reset-local-showcase-tables.sql, then paste migration 0021 A and D again. A database with colour / size / quantity lines needs migration 0025 (A, copy, C).`);
    err.code = 'SCHEMA_OUTDATED';
    err.columns = found;
    throw err;
  }
}

// Optional color choices for one product. Old lines and their hashes are untouched.
const SHORTLIST_COLORS = `CREATE TABLE IF NOT EXISTS shortlist_colors (
  project_no TEXT NOT NULL,
  product_id TEXT NOT NULL,
  colors_json TEXT NOT NULL,
  PRIMARY KEY (project_no, product_id),
  FOREIGN KEY (project_no, product_id) REFERENCES selection_sheet_lines(project_no, product_id) ON DELETE CASCADE
)`;
const SELECTION_PROBE = {
  objects: ddlObjectNames([...SHARED_FROM_0019, SHORTLIST_COLORS, ...SEL_TABLES_DDL, ...SEL_MOCKUPS_DDL, ...SEL_INDEXES_AFTER_COLUMNS, ...MOCKUP_OPTIONS_DDL]),
  columns: [...SEL_COLUMNS, ...MOCKUP_OPTION_COLUMNS.filter(([t]) => t === 'mockups')].map(([t, c]) => `${t}.${c}`),
  absent: SEL_OLD_SHAPE_COLUMNS.map(([t, c]) => `${t}.${c}`),
};
const MOCKUP_PROBE = {
  objects: [...SELECTION_PROBE.objects, ...ddlObjectNames([...MOCKUP_FILES_DDL, ...MOCKUP_IMAGES_DDL])],
  columns: [...SELECTION_PROBE.columns, ...[...MOCKUP_COLUMNS, ...MOCKUP_OPTION_COLUMNS.filter(([t]) => t === 'mockup_files')].map(([t, c]) => `${t}.${c}`)],
  absent: [...SELECTION_PROBE.absent, ...MOCKUP_OLD_SHAPE_COLUMNS.map(([t, c]) => `${t}.${c}`)],
};
// Per-binding cache: previews and tests use several D1 bindings in one isolate.
const schemaDone = new WeakSet();
/**
 * Tables, project columns and indexes of 0021 A/B/C (plus the 0019/0020 pieces they stand on:
 * batch_guard, audit_log, client_projects.client_id). No triggers, no data changes, no backfill.
 */
export function ensureSelectionSchema(db) {
  return runOnce(schemaDone, db, async () => {
      await ensureTenancyColumns(db);
      // Fast path (one read): every table, index and column already exists and no old-shape column is left, so no DDL
      // runs on a cold isolate. An old-shape table has the same names, so the probe also asks for those columns to be absent;
      // when one is there the slow path below runs and assertNotOldShape throws SCHEMA_OUTDATED.
      if (await schemaPresent(db, SELECTION_PROBE)) return;
      for (const sql of SHARED_FROM_0019) await db.prepare(sql).run();
      await assertNotOldShape(db); // before the DDL: an index on a new column would fail on an old-shape table
      for (const sql of SEL_TABLES_DDL) await db.prepare(sql).run();
      await db.prepare(SHORTLIST_COLORS).run();
      for (const sql of SEL_MOCKUPS_DDL) await db.prepare(sql).run();
      // Gate 2 (confirmSheet moves the phase with it) reads the picks and the options of 0027
      for (const sql of MOCKUP_OPTIONS_DDL) await db.prepare(sql).run();
      await tenAddMissingColumns(db, SEL_COLUMNS);
      await tenAddMissingColumns(db, MOCKUP_OPTION_COLUMNS.filter(([t]) => t === 'mockups'));
      for (const sql of SEL_INDEXES_AFTER_COLUMNS) {
        try { await db.prepare(sql).run(); } catch (e) { console.error('selection schema (index):', e?.message); }
      }
  });
}

const mockupSchemaDone = new WeakSet();
/**
 * Everything ensureSelectionSchema does, plus the tables of the mockup files, comments and the client brand assets.
 * Throws SCHEMA_OUTDATED when the mockup tables still have the shape of the earlier draft (mockup_version_id columns):
 * CREATE TABLE IF NOT EXISTS would keep them and every later statement would fail with "no such column". No triggers.
 */
export function ensureMockupSchema(db) {
  return runOnce(mockupSchemaDone, db, async () => {
      // Fast path: ONE read tells that the selection and the mockup tables, indexes and columns exist and no old-shape
      // column is left. (The tenancy columns come first; that check is cached after the first request.)
      await ensureTenancyColumns(db);
      if (await schemaPresent(db, MOCKUP_PROBE)) { schemaDone.add(db[RAW_DB] || db); return; }
      await ensureSelectionSchema(db);
      await assertNotOldShape(db, MOCKUP_OLD_SHAPE_COLUMNS); // before the DDL: the index on mockup_id fails on an old mockup_files
      for (const sql of MOCKUP_FILES_DDL) await db.prepare(sql).run();
      for (const sql of MOCKUP_IMAGES_DDL) await db.prepare(sql).run();
      await tenAddMissingColumns(db, MOCKUP_COLUMNS); // a database that only has 0021 (no 0022 B yet) gets the columns here
      await tenAddMissingColumns(db, MOCKUP_OPTION_COLUMNS.filter(([t]) => t === 'mockup_files')); // 0027 B (the mockups columns come with ensureSelectionSchema)
  });
}
