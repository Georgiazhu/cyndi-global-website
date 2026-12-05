// Cheap "is the schema already there?" probe for the run-time ensure functions.
//
// The ensure functions create tables, add columns and create indexes defensively. On a cold isolate that was
// 40+ sequential D1 statements per request path (every CREATE ... IF NOT EXISTS and every failing ALTER is a
// write-path call). One read tells the common case: everything exists, so the DDL is skipped. If the probe
// fails or finds anything missing, the caller runs its normal DDL exactly as before.
const MAX_PARAMS = 90; // D1 allows 100 bound parameters per statement
/** Names of the tables and indexes that a list of CREATE ... IF NOT EXISTS statements creates. */
export function ddlObjectNames(ddl) {
  const out = [];
  for (const sql of ddl) {
    const m = /CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+IF\s+NOT\s+EXISTS\s+([A-Za-z_][A-Za-z0-9_]*)/i.exec(sql);
    if (m) out.push(m[1]);
  }
  return out;
}
/**
 * true only when every object (table or index) and every 'table.column' exists. Never throws.
 * `objects`: table / index names. `columns`: 'table.column' strings (table names are fixed literals of the caller).
 * `absent`: 'table.column' strings that must NOT exist (old table shapes); the same single statement reads them.
 */
export async function schemaPresent(db, { objects = [], columns = [], absent = [] }) {
  try {
    const wantObjects = [...new Set(objects)];
    const wantColumns = [...new Set(columns)];
    const wantAbsent = [...new Set(absent)];
    const tables = [...new Set([...wantColumns, ...wantAbsent].map((c) => c.split('.')[0]))];
    if (wantObjects.length + tables.length > MAX_PARAMS) return false;
    const marks = (n, from) => Array.from({ length: n }, (_, i) => `?${from + i}`).join(',');
    const sql = `SELECT name AS n FROM sqlite_master WHERE name IN (${marks(wantObjects.length || 1, 1)})
      UNION ALL
      SELECT t.name || '.' || p.name AS n FROM sqlite_master t, pragma_table_info(t.name) p
        WHERE t.type = 'table' AND t.name IN (${marks(tables.length || 1, 1 + (wantObjects.length || 1))})`;
    const binds = [...(wantObjects.length ? wantObjects : ['']), ...(tables.length ? tables : [''])];
    const res = await db.prepare(sql).bind(...binds).all();
    const have = new Set((res.results || []).map((r) => r.n));
    return wantObjects.every((o) => have.has(o)) && wantColumns.every((c) => have.has(c)) && wantAbsent.every((c) => !have.has(c));
  } catch {
    return false;
  }
}
