// Regression: a schema probe must never cache an in-flight promise across requests (a request that awaits
// another request's promise can hang forever in a Worker). Concurrent callers each run their own work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { runOnce } from '../functions/_lib/ready-once.js';

test('runOnce: concurrent callers each run their own work, later callers skip it', async () => {
  const done = new WeakSet(); const key = {}; let runs = 0;
  await Promise.all([1, 2, 3].map(() => runOnce(done, key, async () => { runs++; await Promise.resolve(); })));
  assert.equal(runs, 3);
  await runOnce(done, key, async () => { runs++; });
  assert.equal(runs, 3);
});
test('runOnce: failure or incomplete work is not cached', async () => {
  const done = new WeakSet(); const key = {}; let runs = 0;
  await assert.rejects(runOnce(done, key, async () => { runs++; throw new Error('x'); }));
  await runOnce(done, key, async () => { runs++; return false; });
  await runOnce(done, key, async () => { runs++; });
  await runOnce(done, key, async () => { runs++; });
  assert.equal(runs, 3);
});
test('no module under functions/ stores a schema promise at module level', () => {
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
  const bad = walk(new URL('../functions', import.meta.url).pathname).filter((f) => f.endsWith('.js'))
    .filter((f) => /^(let \w*(ready|schema)\w* = null|const \w*(ByDb|Ready)\w* = new (Weak)?Map)/im.test(readFileSync(f, 'utf8')));
  assert.deepEqual(bad, []);
});
