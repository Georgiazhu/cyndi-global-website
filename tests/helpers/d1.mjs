// D1-compatible wrapper over node:sqlite with batch() support (same shape as the
// inline copy in tests/redemption.test.mjs). Needs Node >= 22.5.
// Option maxParams (or db.limits.maxParams set later): throws like D1 when one statement binds more than that many values (D1 allows 100).
export function d1(sqlite, { maxParams = null } = {}) {
  const limits = { maxParams };
  const check = (args) => {
    if (limits.maxParams != null && args.length > limits.maxParams) throw new Error(`D1_ERROR: too many SQL variables (${args.length} > ${limits.maxParams})`);
  };
  return {
    limits,
    prepare(sql) {
      return {
        sql,
        args: [],
        bind(...a) { this.args = a; return this; },
        async run() {
          check(this.args);
          const r = sqlite.prepare(sql).run(...this.args);
          return { success: true, meta: { changes: Number(r.changes || 0), last_row_id: Number(r.lastInsertRowid || 0) } };
        },
        async all() { check(this.args); return { results: sqlite.prepare(sql).all(...this.args) }; },
        async first() { check(this.args); return sqlite.prepare(sql).get(...this.args) || null; },
      };
    },
    async batch(stmts) {
      const results = [];
      sqlite.exec('BEGIN');
      try {
        for (const s of stmts) {
          check(s.args);
          if (/^\s*(SELECT|WITH)\b/i.test(s.sql)) { // a read in a batch returns its rows, as D1 does
            results.push({ success: true, results: sqlite.prepare(s.sql).all(...s.args), meta: { changes: 0 } });
            continue;
          }
          const r = sqlite.prepare(s.sql).run(...s.args);
          results.push({ success: true, meta: { changes: Number(r.changes || 0) } });
        }
        sqlite.exec('COMMIT');
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
      return results;
    },
  };
}
