// Atomic-batch helpers (workflow-redesign.md §3 hard rule).
// D1 db.batch() only rolls back when a statement ERRORS; an UPDATE that touches 0 rows does not.
// guardStmt() turns a false (or NULL) condition into an error, which rolls the whole batch back,
// so later statements never run on a stale precondition and nothing is checked after the commit.

// D1 rejects binding more values than the highest ?N the SQL uses, so bind only up to that index.
export function rdxBind(db, sql, args = []) {
  let max = 0;
  for (const m of sql.matchAll(/\?(\d+)/g)) max = Math.max(max, Number(m[1]));
  return db.prepare(sql).bind(...args.slice(0, max));
}

/**
 * INSERT INTO batch_guard that fails (CHECK batch_guard_ok) unless condSql is true.
 * condSql is a trusted SQL fragment written in code (numbered ?N placeholders), never user input;
 * all values go through `binds`. COALESCE makes a NULL condition fail instead of passing.
 */
export function guardStmt(db, condSql, binds = []) {
  return rdxBind(db, `INSERT INTO batch_guard(ok) SELECT 0 WHERE NOT COALESCE((${condSql}), 0)`, binds);
}

/** True when the error comes from a failed guardStmt(). */
export function isBatchGuardError(e) {
  const msg = `${String(e?.message || e || '')} ${String(e?.cause?.message || '')}`;
  return msg.includes('batch_guard_ok') || /CHECK constraint failed: batch_guard/i.test(msg);
}
