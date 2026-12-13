// The vendored QR encoder (product-showcase/public/portal/dashboard/vendor/qrcode.js, MIT, Kazuhiko Arase) as the Public link page uses it:
// error correction level M, version picked by the data. Checks size, finder / timing patterns, the format bits, and decodes the data back.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/qr-encoder.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const code = readFileSync(new URL('../product-showcase/public/portal/dashboard/vendor/qrcode.js', import.meta.url), 'utf8');
const ctx = vm.createContext({});
vm.runInContext(code, ctx);
const make = (text) => {
  const q = ctx.qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount();
  return { n, m: Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => !!q.isDark(r, c))) };
};
const URL36 = 'https://example.test/redeem/?open=abcdef'; // 40 bytes: version 3 at level M (one data block, 44 data codewords)
const MASKS = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];
function decode({ n, m }) {
  // format information: 15 bits around the top-left finder, XOR 0x5412 -> 2 bits level (00 = M), 3 bits mask
  const bits = [];
  for (let i = 0; i <= 5; i++) bits.push(m[8][i]); bits.push(m[8][7]); bits.push(m[8][8]); bits.push(m[7][8]);
  for (let i = 5; i >= 0; i--) bits.push(m[i][8]);
  const raw = bits.reduce((a, b) => (a << 1) | (b ? 1 : 0), 0) ^ 0x5412;
  const level = (raw >> 13) & 3, mask = (raw >> 10) & 7;
  const fn = (r, c) => (r < 9 && c < 9) || (r < 9 && c >= n - 8) || (r >= n - 8 && c < 9) || r === 6 || c === 6 || (n === 29 && r >= 20 && r <= 24 && c >= 20 && c <= 24);
  const out = [];
  let up = true;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let k = 0; k < n; k++) {
      const r = up ? n - 1 - k : k;
      for (const c of [col, col - 1]) if (!fn(r, c)) out.push(m[r][c] !== MASKS[mask](r, c));
    }
    up = !up;
  }
  const byte = (i) => out.slice(i * 8, i * 8 + 8).reduce((a, b) => (a << 1) | (b ? 1 : 0), 0);
  const stream = Array.from({ length: 44 }, (_, i) => byte(i));
  const bitsAt = (from, len) => { let v = 0; for (let i = 0; i < len; i++) v = (v << 1) | (out[from + i] ? 1 : 0); return v; };
  const mode = bitsAt(0, 4), len = bitsAt(4, 8);
  const text = String.fromCharCode(...Array.from({ length: len }, (_, i) => bitsAt(12 + i * 8, 8)));
  return { level, mask, mode, len, text, stream };
}
test('sample link: version 3 (29 x 29 modules) at level M', () => {
  const { n } = make(URL36);
  assert.equal(n, 29);
});
test('finder patterns sit in three corners, with timing patterns and the dark module', () => {
  const { n, m } = make(URL36);
  const finder = (r0, c0) => { for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) { const edge = r === 0 || r === 6 || c === 0 || c === 6, core = r >= 2 && r <= 4 && c >= 2 && c <= 4; assert.equal(m[r0 + r][c0 + c], edge || core, `finder ${r0},${c0} at ${r},${c}`); } };
  finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
  assert.equal(m[n - 8][8], true, 'dark module');
  for (let i = 8; i < n - 8; i++) { assert.equal(m[6][i], i % 2 === 0, 'timing row'); assert.equal(m[i][6], i % 2 === 0, 'timing column'); }
  assert.equal(m[n - 8][0], false, 'bottom-left separator is light');
});
test('round trip: format bits say level M and the data decodes back to the exact link', () => {
  const d = decode(make(URL36));
  assert.equal(d.level, 0, 'level M');
  assert.equal(d.mode, 4, 'byte mode');
  assert.equal(d.len, URL36.length);
  assert.equal(d.text, URL36);
});
test('a longer link gets a larger version; the module grid stays square', () => {
  const a = make(URL36), b = make(URL36 + '/more/path/segments/that/make/it/longer');
  assert.ok(b.n > a.n);
  assert.equal(b.m.length, b.n); assert.ok(b.m.every((row) => row.length === b.n));
});
