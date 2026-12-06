// SQL builders of steps 4-5 (one mockup per product, D32-D35) that BOTH selection.js (the confirm batch) and mockups.js need.
// This file imports only batch-guard.js and audit.js, never selection.js or mockups.js, so there is no import cycle:
//   selection.js -> mockup-sql.js <- mockups.js (which also imports selection.js).
//
// What lives here:
//   gate2ConditionSql(projectNo, revision, hash)    the Gate 2 predicate (D34), same text as the 0021 trigger of quotes will use
//   mockupsConsistentSql(projectNo, revision, hash) result check of a re-confirmation (every product has a live mockup, ...)
//   planMockupSync(db, args)                        read: how many todo / revived / voided / kept (numbers for the audit row)
//   mockupSyncStatements(db, args)                  the four writes of the confirm batch, in the REQUIRED order
//   mockupSyncAuditStatement(db, args)              the audit row (ids and counts only)
// Every statement is parameterized; the only interpolated pieces are placeholders like '?3' that the callers pass as literals.
import { auditStatement } from './audit.js';
import { rdxBind } from './batch-guard.js';

export const MOCKUP_STATUSES = Object.freeze(['todo', 'submitted', 'approved', 'returned', 'void']);
/** The states that are "the ball is in Cyndi's court" (her to do list, D33). */
export const MOCKUP_TODO_STATUSES = Object.freeze(['todo', 'returned']);
/** What a client may ever see: todo is Cyndi's own work list. */
export const MOCKUP_CLIENT_STATUSES = Object.freeze(['submitted', 'approved', 'returned', 'void']);

const PLACEHOLDER_RE = /^\?\d{1,3}$/;
function checkPlaceholders(...params) {
  for (const p of params) if (!PLACEHOLDER_RE.test(String(p))) throw new Error('mockup-sql: placeholders only');
}

/**
 * Gate 2 (D34): the project's selection sheet is confirmed at exactly (revision, hash), there is at least one live (non-void)
 * mockup, EVERY live mockup is approved and bound to that same pair, and every product of the sheet has a live mockup.
 * Design options (0027): an approved mockup whose round has options also needs a picked option (a design approved before
 * options existed has none and counts as it always did; part C of 0027 gives those a pick anyway).
 * A returned mockup does not stop the others from being approved; it only keeps this predicate false.
 * The three parameters are placeholders like '?1', never values.
 */
export function gate2ConditionSql(projectNoParam, revisionParam, hashParam) {
  checkPlaceholders(projectNoParam, revisionParam, hashParam);
  return `EXISTS (SELECT 1 FROM selection_sheets s WHERE s.project_no = ${projectNoParam}
    AND s.status = 'confirmed' AND s.revision = ${revisionParam} AND s.content_hash = ${hashParam}
    AND EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = s.project_no AND m.status <> 'void')
    AND NOT EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = s.project_no AND m.status <> 'void'
      AND (m.status <> 'approved' OR m.selection_revision <> s.revision OR m.selection_hash <> s.content_hash
        OR (m.picked_option_id IS NULL AND EXISTS (SELECT 1 FROM mockup_options o WHERE o.mockup_id = m.id AND o.round = m.round))))
    AND NOT EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = s.project_no
      AND NOT EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = s.project_no AND m.product_id = l.product_id AND m.status <> 'void')))`;
}

/**
 * After a (re-)confirmation: every product of the sheet has a live mockup, no live mockup is for a product that left
 * the sheet, and every live mockup carries the new (revision, hash). The last statement of the confirm batch checks it.
 */
export function mockupsConsistentSql(projectNoParam, revisionParam, hashParam) {
  checkPlaceholders(projectNoParam, revisionParam, hashParam);
  return `NOT EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = ${projectNoParam}
      AND NOT EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = ${projectNoParam} AND m.product_id = l.product_id AND m.status <> 'void'))
    AND NOT EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = ${projectNoParam} AND m.status <> 'void'
      AND NOT EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = ${projectNoParam} AND l.product_id = m.product_id))
    AND NOT EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = ${projectNoParam} AND m.status <> 'void'
      AND (m.selection_revision <> ${revisionParam} OR m.selection_hash <> ${hashParam}))`;
}

/**
 * What the sync will do, from a read before the batch (only used for the audit numbers; the statements themselves are
 * conditional and idempotent, so a race changes the numbers at most, never the result).
 */
export async function planMockupSync(db, { projectNo, clientId, productIds }) {
  const wanted = new Set(productIds);
  const res = await db.prepare('SELECT product_id, status FROM mockups WHERE project_no = ?1 AND client_id = ?2').bind(projectNo, clientId).all();
  const plan = { created: 0, revived: 0, voided: 0, kept: 0 };
  const have = new Set();
  for (const r of res.results || []) {
    have.add(r.product_id);
    if (r.status === 'void') { if (wanted.has(r.product_id)) plan.revived += 1; }
    else if (wanted.has(r.product_id)) plan.kept += 1;
    else plan.voided += 1;
  }
  for (const id of wanted) if (!have.has(id)) plan.created += 1;
  return plan;
}

/**
 * The four writes of a (re-)confirmation (D33, D35), in the order that matters. The caller puts them AFTER the statement that
 * turned the sheet into 'confirmed' with this revision and hash (the Gate 1 trigger of 0021b looks at that state):
 *   1. void   the live mockups of products that left the selection (files, comments and decision stay, read-only)
 *   2. keep   the other live mockups keep their status and move to the new (revision, hash); updated_at is NOT touched,
 *             because Cyndi's "waiting since" of a todo must not restart at every re-confirmation
 *   3. revive a void mockup whose product is back: the SAME row goes back to todo (round and files stay, decision cleared)
 *   4. create one todo for every product of the sheet that has no mockup row yet (distinct products, created_by 'system')
 * ?1 project_no, ?2 client_id, ?3 revision, ?4 hash, ?5 now. Idempotent: running them twice changes nothing the second time.
 */
export function mockupSyncStatements(db, { projectNo, clientId, revision, hash, now }) {
  return [
    rdxBind(db, `UPDATE mockups SET status = 'void', updated_at = ?5
      WHERE project_no = ?1 AND client_id = ?2 AND status <> 'void'
        AND product_id NOT IN (SELECT product_id FROM selection_sheet_lines WHERE project_no = ?1)`,
    [projectNo, clientId, revision, hash, now]),
    rdxBind(db, `UPDATE mockups SET selection_revision = ?3, selection_hash = ?4
      WHERE project_no = ?1 AND client_id = ?2 AND status <> 'void' AND (selection_revision <> ?3 OR selection_hash <> ?4)`,
    [projectNo, clientId, revision, hash]),
    rdxBind(db, `UPDATE mockups SET status = 'todo', selection_revision = ?3, selection_hash = ?4, content_hash = NULL, lines_hash = NULL,
        submitted_at = NULL, decided_by = NULL, decided_at = NULL, decided_ip_hash = NULL, decision_note = NULL, updated_at = ?5
      WHERE project_no = ?1 AND client_id = ?2 AND status = 'void'
        AND product_id IN (SELECT product_id FROM selection_sheet_lines WHERE project_no = ?1)`,
    [projectNo, clientId, revision, hash, now]),
    rdxBind(db, `INSERT INTO mockups (project_no, client_id, product_id, status, round, selection_revision, selection_hash, created_by, created_at, updated_at)
      SELECT DISTINCT l.project_no, ?2, l.product_id, 'todo', 0, ?3, ?4, 'system', ?5, ?5
      FROM selection_sheet_lines l
      WHERE l.project_no = ?1
        AND NOT EXISTS (SELECT 1 FROM mockups m WHERE m.project_no = l.project_no AND m.product_id = l.product_id)
      ORDER BY l.product_id`,
    [projectNo, clientId, revision, hash, now]),
  ];
}

/** audit_log row of the sync: ids and counts only, written only while the sheet really is confirmed at `revision`. */
export function mockupSyncAuditStatement(db, { projectNo, clientId, actor, revision, plan, now }) {
  return auditStatement(db, {
    at: now, ...actor, clientId, entity: 'mockup', entityId: projectNo, action: 'mockups.sync',
    after: { revision, created: plan.created, revived: plan.revived, voided: plan.voided, kept: plan.kept },
  }, "EXISTS (SELECT 1 FROM selection_sheets WHERE project_no = ?12 AND status = 'confirmed' AND revision = ?13)", [projectNo, revision]);
}
