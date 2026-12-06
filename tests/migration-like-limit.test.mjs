// D1 refuses a LIKE or GLOB pattern longer than 50 bytes ("LIKE or GLOB pattern too complex"). Every migration is checked so a long
// pattern cannot come back; use instr(column, 'text') > 0 for longer text.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/migration-like-limit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const dir = fileURLToPath(new URL('../migrations/', import.meta.url));
const MAX = 50;
/** Every literal that follows LIKE or GLOB, with `--` comments removed and '' unescaped to '. */
export function patterns(sql) {
  const code = sql.split('\n').map((l) => { const i = l.indexOf('--'); return i < 0 ? l : l.slice(0, i); }).join('\n');
  const found = [];
  const re = /\b(?:LIKE|GLOB)\s+'((?:[^']|'')*)'/gi;
  let m;
  while ((m = re.exec(code))) found.push(m[1].replace(/''/g, "'"));
  return found;
}
test('patterns(): unescapes quotes and skips comments', () => {
  assert.deepEqual(patterns("-- x LIKE 'abc'\nSELECT 1 WHERE a LIKE '%it''s%'"), ["%it's%"]);
});
test('no migration has a LIKE or GLOB pattern over 50 bytes', () => {
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql'));
  assert.ok(files.length > 10);
  for (const f of files) {
    for (const p of patterns(readFileSync(dir + f, 'utf8'))) {
      assert.ok(Buffer.byteLength(p, 'utf8') <= MAX, `${f}: pattern of ${Buffer.byteLength(p, 'utf8')} bytes: ${p}`);
    }
  }
});
test('the old 54-byte 0027 pattern would have failed this guard', () => {
  const old = "SELECT 1 WHERE sql LIKE '%OLD.status = ''approved'' AND NEW.status = ''submitted''%'";
  assert.ok(Buffer.byteLength(patterns(old)[0]) > MAX);
});
