// Request-scoped D1 statement counter and the Server-Timing header built from it.
//
//   export async function onRequestGet(ctx) { return withDbTiming(ctx, async ({ request, env }) => { ... }); }
//
// The handler gets an env whose DB is a thin wrapper that counts the statements it executes. The counter lives in that
// wrapper (one per request), never at module level, so concurrent requests cannot mix their numbers. The wrapper is
// transparent for the once-per-binding schema caches (ready-once.js unwraps it through RAW_DB).
//
// Header (no SQL text, no personal data, nothing but numbers):
//   Server-Timing: db;desc="stmts=7 rt=5";dur=0, warm;desc="1"
// stmts = statements executed (a batch counts each statement), rt = D1 round trips (a batch is one), warm = 1 when this
// isolate had served a request before (0 on its first one). dur is always 0: the header carries counts, not times.
export const RAW_DB = Symbol('rawDb');
const RAW_STMT = Symbol('rawStmt');

/** { db, stats } where db wraps `raw` and counts every statement execution of the request. */
export function countingDb(raw) {
  const stats = { stmts: 0, rt: 0 };
  const count = (n) => { stats.stmts += n; stats.rt += 1; };
  // A statement is wrapped, never modified: the wrapper counts run / all / first / raw and hands out wrapped bind() results.
  // db.batch() gets the real statements back through RAW_STMT.
  const wrap = (stmt) => {
    if (!stmt || typeof stmt !== 'object') return stmt;
    return new Proxy(stmt, {
      get(target, prop) {
        if (prop === RAW_STMT) return target;
        if (prop === 'bind') return (...a) => wrap(target.bind(...a));
        if (prop === 'run' || prop === 'all' || prop === 'first' || prop === 'raw') return (...a) => { count(1); return target[prop](...a); };
        const v = target[prop];
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  };
  const unwrap = (s) => (s && s[RAW_STMT]) || s;
  const db = new Proxy(raw, {
    get(target, prop) {
      if (prop === RAW_DB) return target[RAW_DB] || target; // a wrapper of a wrapper resolves to the real binding
      if (prop === 'prepare') return (sql) => wrap(target.prepare(sql));
      if (prop === 'batch') return (list, ...rest) => { count(Array.isArray(list) ? list.length : 1); return target.batch(Array.isArray(list) ? list.map(unwrap) : list, ...rest); };
      if (prop === 'exec') return (...a) => { count(1); return target.exec(...a); };
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { db, stats };
}

// Set by the first request this isolate serves. A flag, not a statement counter: it is only read to say "warm" or "cold".
let served = false;

/** The Server-Timing value for a finished request. */
export function serverTimingValue(stats, warm) {
  return `db;desc="stmts=${stats.stmts} rt=${stats.rt}";dur=0, warm;desc="${warm ? 1 : 0}"`;
}

/**
 * Run a Pages Functions handler body with a counting env.DB and add the Server-Timing header to its response:
 *   export async function onRequestGet(ctx) { return withDbTiming(ctx, async ({ request, env }) => { ... }); }
 */
export async function withDbTiming(context, handler) {
  const env = context?.env;
  if (!env || !env.DB || typeof env.DB.prepare !== 'function') return handler(context);
  const warm = served;
  served = true;
  const { db, stats } = countingDb(env.DB);
  const res = await handler({ ...context, env: { ...env, DB: db } });
  if (!(res instanceof Response)) return res;
  try {
    const out = new Response(res.body, res);
    out.headers.append('Server-Timing', serverTimingValue(stats, warm));
    return out;
  } catch {
    return res;
  }
}
