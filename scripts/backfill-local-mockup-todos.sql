-- backfill-local-mockup-todos.sql
-- LOCAL DATABASES ONLY. Run it AFTER 0021 A (new mockup tables), and 0021b / 0021c if you want the triggers (it works without them).
-- Why: before 2026-11-27 confirming a selection sheet created no mockups. A sheet that was confirmed then (demo data) has no `todo`
-- mockup, so Cyndi has nothing to design and Gate 2 can never pass. This gives every product of every CONFIRMED sheet one `todo`
-- mockup bound to the sheet's current (revision, content_hash): exactly what confirmSheet / ensureMockupTodos create from now on.
-- RE-RUNNABLE: a product that already has a mockup row (any status) is skipped, so a second run inserts nothing.
-- It changes no project phase: a project at SELECTION_CONFIRMED stays there (it now has todo mockups, so Gate 2 is false, which is right).
-- Production never had a confirmed sheet before this change, so there is nothing to backfill there; do not paste this into production.
INSERT INTO mockups (project_no, client_id, product_id, status, round, selection_revision, selection_hash, created_by, created_at, updated_at)
SELECT DISTINCT s.project_no, s.client_id, l.product_id, 'todo', 0, s.revision, s.content_hash, 'system',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM selection_sheets s JOIN selection_sheet_lines l ON l.project_no = s.project_no
WHERE s.status = 'confirmed'
  AND NOT EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = s.project_no AND m.product_id = l.product_id)
ORDER BY s.project_no, l.product_id;
-- Check (read-only): both numbers must be equal.
--   SELECT (SELECT COUNT(DISTINCT s.project_no || '|' || l.product_id) FROM selection_sheets s JOIN selection_sheet_lines l ON l.project_no = s.project_no WHERE s.status = 'confirmed') AS wanted,
--          (SELECT COUNT(*) FROM mockups WHERE status <> 'void') AS live;
