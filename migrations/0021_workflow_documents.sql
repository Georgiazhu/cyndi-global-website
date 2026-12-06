-- 0021_workflow_documents.sql — PART A of 4 (tables and their own indexes).
-- S3a (steps 1-3, Gate 1) of the six-step workflow: workflow-redesign.md §13.2, §13.3, §6.
-- Paste order (§13.3):  A  ->  B (ONE STATEMENT AT A TIME)  ->  C  ->  deploy code  ->  D (0021b).
-- PREREQUISITE: migration 0020 A, B and C are already applied (clients, customers, client_projects with
-- client_id, showcase_products.client_id). This file only creates tables.
-- Mirrors functions/_lib/selection-schema.js (SEL_TABLES_DDL); the functions create the same tables
-- defensively, so pasting this is safe either way.
--
-- RE-RUNNABLE: every statement is CREATE ... IF NOT EXISTS. Paste the whole file into D1 Studio.
-- Contains NO triggers, so the code that is live today keeps working after this part.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
-- AFTER MIGRATION 0025 C (product-level Shortlist): do not paste this file again; its variant index on selection_sheet_lines no
-- longer applies (the code creates the other tables defensively).
--
-- What is here: project_showcases + project_showcase_items (step 2), selection_sheets +
-- selection_sheet_lines (step 3).
-- SHOWCASE MODEL (owner decision D26, 2026-11-26): ONE Showcase list per project, NO versions. project_showcases
-- has one row per project (draft = hidden from the client, published = visible); Cyndi may add or remove products
-- at any time, also while published.
-- SELECTION SHEET MODEL (owner decision D27, 2026-11-27: "shortlist 没必要保留历史版本 只要最新的就可以"): ONE selection
-- sheet per project (project_no is the primary key), NO history of earlier versions, states draft and confirmed only.
-- Reopen = the same row goes confirmed -> draft in place (the lines stay and become editable again). To keep the
-- protections that used to depend on versions, the row carries `revision` (starts at 1, +1 on every confirm and on every
-- reopen) and content_hash (set at confirm, cleared at reopen). A mockup version or a quote binds to
-- (project, revision, content_hash) and can see that the selection changed afterwards.
--
-- IF YOU ALREADY RAN AN EARLIER VERSION OF THIS FILE ON A LOCAL OR SCRATCH DATABASE (a versioned project_showcases, or
-- a versioned selection_sheets with an id / version column, or selection_sheet_lines.sheet_id): CREATE TABLE IF NOT
-- EXISTS does NOT change a table that already exists, so that old shape would stay. The verification query at the end
-- reports it ('A leftover old-shape columns' must be 0). Fix: run scripts/reset-local-showcase-tables.sql
-- (LOCAL ONLY; production never had these tables), then paste A again.
--
-- The four mockup tables (steps 4-5: mockups, mockup_files, mockup_comments, project_assets) are created here
-- (workflow-redesign.md §13.3, §16.2). confirmSheet writes `mockups` (one `todo` per product of the confirmed selection, D33)
-- from the first day, and the Gate 1 trigger in 0021b guards mockups. The state-machine and freeze triggers of the mockup tables
-- are in 0021c (S3b, pasted after the code that writes the mockups is live).
--
-- IF YOU ALREADY PASTED AN EARLIER VERSION OF THIS FILE (the one with a table named mockup_versions, before D32): the mockup
-- tables changed shape and CREATE TABLE IF NOT EXISTS keeps the old ones. The verification query reports them
-- ('A leftover old-shape columns' must be 0). LOCAL fix: scripts/reset-local-mockup-tables.sql (drops only the
-- mockup tables), then paste A again, then 0021b and 0021c. Production never had them.
-- Product ids are plain TEXT (no foreign key to showcase_products): a document that was confirmed must
-- survive the catalogue row being edited or removed.
-- ---------------------------------------------------------------------------------------------
-- Step 2: the Showcase of a project. One row per project; status draft (client cannot see it) or published.
-- published_at = when it was last published (kept after an unpublish).
CREATE TABLE IF NOT EXISTS project_showcases (
  project_no   TEXT NOT NULL PRIMARY KEY REFERENCES client_projects(project_no),
  client_id    INTEGER NOT NULL REFERENCES clients(id),
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  published_at TEXT,
  updated_at   TEXT NOT NULL,
  updated_by   TEXT NOT NULL,
  CONSTRAINT showcase_published_at CHECK (status = 'draft' OR published_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_project_showcases_client ON project_showcases(client_id, project_no);
-- The products Cyndi recommends for the project. No version, no reuse marker; editable at any time.
CREATE TABLE IF NOT EXISTS project_showcase_items (
  project_no TEXT NOT NULL REFERENCES project_showcases(project_no),
  client_id  INTEGER NOT NULL REFERENCES clients(id),
  product_id TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_no, product_id)
);
-- Step 3: the selection sheet. ONE row per project (D27). draft = the client edits the lines; confirmed = frozen (0021b).
-- revision: starts at 1, +1 on every confirm and on every reopen. content_hash: set at confirm, NULL while a draft.
-- A draft has no confirmation fields; a confirmed sheet has all of them (history of who/when lives in audit_log).
CREATE TABLE IF NOT EXISTS selection_sheets (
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
);
CREATE INDEX IF NOT EXISTS idx_selection_sheets_client ON selection_sheets(client_id, project_no, status);
-- color_id and size follow the inventory convention: '' when the product has no colours / no sizes.
CREATE TABLE IF NOT EXISTS selection_sheet_lines (
  project_no TEXT NOT NULL REFERENCES selection_sheets(project_no) ON DELETE CASCADE,
  line_no    INTEGER NOT NULL CHECK (line_no >= 1),
  product_id TEXT NOT NULL,
  color_id   TEXT NOT NULL DEFAULT '' CHECK (length(color_id) <= 24),
  size       TEXT NOT NULL DEFAULT '' CHECK (length(size) <= 40),
  qty        INTEGER NOT NULL CONSTRAINT sel_line_qty CHECK (qty >= 1 AND qty <= 100000),
  note       TEXT NOT NULL DEFAULT '' CONSTRAINT sel_line_note CHECK (length(note) <= 300),
  PRIMARY KEY (project_no, line_no)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_selection_lines_variant
  ON selection_sheet_lines(project_no, product_id, color_id, size);
-- Steps 4-5 (D32, D33): ONE mockup per (project, product). No version rows: `round` counts the submissions.
-- The row is created by the system, in the same batch that confirms the selection sheet (confirmSheet in selection.js),
-- as status 'todo'; Cyndi uploads files and submits, the client approves or returns each one. status:
--   todo (Cyndi's to do, the client cannot see it) | submitted (waits for the client) | approved (locked)
--   | returned (back to Cyndi, with a reason; also her to do) | void (the product left the selection; kept read-only).
-- A mockup binds to the selection it was built on by (selection_revision, selection_hash) (D27); a re-confirmation of the
-- selection moves the pair of every mockup that is kept (D35). lines_hash = fingerprint of the product's selection lines at
-- submit time (only used to show "the selection changed after submit"). content_hash = fingerprint of the files of the
-- submitted round; the approve request has to carry it together with `round`.
-- decided_* describe the LAST decision (approved or returned); they are cleared when the mockup is submitted again.
-- Product ids are plain TEXT (like the other documents): a mockup survives an edit of the catalogue row.
CREATE TABLE IF NOT EXISTS mockups (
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
);
CREATE INDEX IF NOT EXISTS idx_mockups_client ON mockups(client_id, project_no, status);
CREATE INDEX IF NOT EXISTS idx_mockups_status ON mockups(status, updated_at);
-- Files of a mockup (Cyndi's design files). round NULL = still being prepared (only Cyndi sees it, she can delete it);
-- submitting stamps the round, from then on the row is read-only (0021c). Only PNG, JPEG and WebP, found by the file
-- signature (never by the declared type), stored in R2 only (no data in D1). Client brand files are NOT here:
-- they live at project level in project_assets.
CREATE TABLE IF NOT EXISTS mockup_files (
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
);
CREATE INDEX IF NOT EXISTS idx_mockup_files_mockup ON mockup_files(mockup_id, round);
-- One comment thread per mockup. Text only (the page escapes it), append-only (0021c).
CREATE TABLE IF NOT EXISTS mockup_comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  mockup_id   INTEGER NOT NULL REFERENCES mockups(id),
  client_id   INTEGER NOT NULL REFERENCES clients(id),
  author_kind TEXT NOT NULL CHECK (author_kind IN ('cyndi_admin','client_user')),
  author_id   TEXT NOT NULL,
  body        TEXT NOT NULL CHECK (length(body) >= 1 AND length(body) <= 2000),
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mockup_comments_mockup ON mockup_comments(mockup_id, id);
CREATE TABLE IF NOT EXISTS project_assets (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project_no   TEXT NOT NULL REFERENCES client_projects(project_no),
  client_id    INTEGER NOT NULL REFERENCES clients(id),
  r2_key       TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL CHECK (size_bytes > 0),
  file_name    TEXT NOT NULL DEFAULT '',
  uploaded_by  TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_assets_project ON project_assets(client_id, project_no);
-- VERIFICATION (read-only). Every row must have found = expected. (5 terms: the D1 limit for compound selects.)
SELECT 'A prerequisites (0020 tables)' AS check_name, COUNT(*) AS found, 3 AS expected
  FROM sqlite_master
  WHERE type = 'table' AND name IN ('clients', 'customers', 'client_projects')
UNION ALL
SELECT 'A tables', COUNT(*), 8
  FROM sqlite_master
  WHERE type = 'table' AND name IN ('project_showcases', 'project_showcase_items', 'selection_sheets',
    'selection_sheet_lines', 'mockups', 'mockup_files', 'mockup_comments', 'project_assets')
UNION ALL
SELECT 'A indexes', COUNT(*), 8
  FROM sqlite_master
  WHERE type = 'index' AND name IN ('idx_project_showcases_client', 'idx_selection_sheets_client', 'ux_selection_lines_variant',
    'idx_mockups_client', 'idx_mockups_status', 'idx_mockup_files_mockup', 'idx_mockup_comments_mockup',
    'idx_project_assets_project')
UNION ALL
SELECT 'A columns of the new shape (showcase 6, sheet 11, line 7, mockup binding 2)',
  (SELECT COUNT(*) FROM pragma_table_info('project_showcases')
    WHERE name IN ('project_no', 'client_id', 'status', 'published_at', 'updated_at', 'updated_by'))
  + (SELECT COUNT(*) FROM pragma_table_info('selection_sheets')
    WHERE name IN ('project_no', 'client_id', 'status', 'revision', 'content_hash', 'confirmed_by', 'confirmed_at',
      'confirmed_ip_hash', 'created_by', 'created_at', 'updated_at'))
  + (SELECT COUNT(*) FROM pragma_table_info('selection_sheet_lines')
    WHERE name IN ('project_no', 'line_no', 'product_id', 'color_id', 'size', 'qty', 'note'))
  + (SELECT COUNT(*) FROM pragma_table_info('mockups') WHERE name IN ('selection_revision', 'selection_hash')), 26
UNION ALL
SELECT 'A leftover old-shape (showcase id/version, sheet id/version/showcase_id, line sheet_id, table mockup_versions, mockup_version_id)',
  (SELECT COUNT(*) FROM pragma_table_info('project_showcases') WHERE name IN ('id', 'version', 'note', 'created_by'))
  + (SELECT COUNT(*) FROM pragma_table_info('project_showcase_items') WHERE name IN ('showcase_id', 'reused_from_quote_no'))
  + (SELECT COUNT(*) FROM pragma_table_info('selection_sheets') WHERE name IN ('id', 'version', 'showcase_id'))
  + (SELECT COUNT(*) FROM pragma_table_info('selection_sheet_lines') WHERE name = 'sheet_id')
  + (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'mockup_versions')
  + (SELECT COUNT(*) FROM pragma_table_info('mockup_files') WHERE name = 'mockup_version_id')
  + (SELECT COUNT(*) FROM pragma_table_info('mockup_comments') WHERE name = 'mockup_version_id'), 0;
