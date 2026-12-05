import { RAW_DB } from './db-timing.js';
// Schema probes run once per binding, but only a SETTLED result is cached.
// Never store an in-flight promise at module level: in a Worker, I/O started by one request cannot be
// awaited by another, so a second request that awaits the first one's promise can hang forever.
// Concurrent callers each run their own (idempotent) work until one of them has finished it.
/** done: WeakSet; key: an object (the D1 binding). work() may return false to say "not complete, run again next time". */
export async function runOnce(done, key, work) {
  // a per-request counting wrapper of env.DB (db-timing.js) shares the cache of the real binding
  const id = (key && typeof key === 'object' && key[RAW_DB]) || key;
  if (done.has(id)) return;
  const complete = await work();
  if (complete !== false) done.add(id);
}
