-- 0021_workflow_documents_finish.sql — PART C of 4 (index on the new column + backfill).
-- Paste ONLY after part B succeeded (the verification query of B returns found = expected).
-- RE-RUNNABLE: the index is IF NOT EXISTS; the backfill only touches rows whose phase is still the
-- column default 'BRIEF' and that carry legacy content, so a second run changes no row.
-- Contains NO triggers: the code that is live today keeps working.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.
--
-- Backfill rules (workflow-redesign.md §13.4, §13.5; owner decision D12 = option B):
--   * status = 'completed' (an old ORD- order was placed)            -> phase ORDER_CONFIRMED
--   * every other in-progress project with content (stage >= 2, or a non-empty shortlist_json)
--                                                                      -> phase SHOWCASE (it walks the new flow again)
--   * stage = 1 with an empty shortlist                               -> stays BRIEF
--   * the old stage, shortlist_json and mockups_json columns are NOT changed (old pages still read them).
--   * NO selection sheet, mockup or "legacy" header row is created and there is no legacy column: the old
--     shortlist has no colour, size or quantity, so nothing can be written that satisfies the new
--     tables. The client chooses again once Cyndi has published a Showcase for the project.
--   * a project without client_id gets its phase too; it cannot get a Showcase until Cyndi assigns a client.
--
-- BEFORE PASTING (read-only, run it ALONE; the owner confirms the count, decision D12):
--   SELECT stage, COUNT(*) FROM client_projects WHERE status = 'active' GROUP BY stage;
-- Index on the part B column
CREATE INDEX IF NOT EXISTS idx_client_projects_phase ON client_projects(phase);
-- 1. Finished projects: an ORD- order was placed under the old flow.
UPDATE client_projects SET phase = 'ORDER_CONFIRMED'
  WHERE phase = 'BRIEF' AND status = 'completed';
-- 2. In-progress projects that already hold something: back to the Showcase step.
UPDATE client_projects SET phase = 'SHOWCASE'
  WHERE phase = 'BRIEF' AND status <> 'completed'
    AND (stage >= 2 OR shortlist_json NOT IN ('', '[]'));
-- VERIFICATION (read-only). Every row must have found = expected.
SELECT 'C phase index' AS check_name, COUNT(*) AS found, 1 AS expected
  FROM sqlite_master WHERE type = 'index' AND name = 'idx_client_projects_phase'
UNION ALL
SELECT 'C legacy projects that are still BRIEF', COUNT(*), 0
  FROM client_projects
  WHERE phase = 'BRIEF' AND (status = 'completed' OR stage >= 2 OR shortlist_json NOT IN ('', '[]'))
UNION ALL
SELECT 'C projects with an unknown phase', COUNT(*), 0
  FROM client_projects
  WHERE phase NOT IN ('BRIEF', 'SHOWCASE', 'SELECTION_CONFIRMED', 'MOCKUP_APPROVED', 'ORDER_CONFIRMED', 'COMPLETED', 'CANCELLED')
UNION ALL
SELECT 'C confirmed sheets without lines (no header-only legacy rows)', COUNT(*), 0
  FROM selection_sheets s
  WHERE s.status <> 'draft' AND NOT EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = s.project_no);
-- REPORT (read-only, information only, no expected value): phase split after the backfill.
--   SELECT phase, COUNT(*) FROM client_projects GROUP BY phase;
-- And the projects that went back to the Showcase step but have no client yet (Cyndi assigns them by hand):
--   SELECT project_no, title FROM client_projects WHERE phase = 'SHOWCASE' AND client_id IS NULL;
