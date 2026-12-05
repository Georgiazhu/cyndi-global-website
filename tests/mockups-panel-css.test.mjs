// Regression: the Mockups decision panel must fit its column (no fixed widths, border-box fields, wrapping action row, wrapping file hint).
// Run: node --test tests/mockups-panel-css.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const css = readFileSync(new URL('../product-showcase/public/portal/dashboard/tabs.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = (sel) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(',').some((x) => x.trim() === sel)).map((m) => m[2]);
const has = (sel, re) => rules(sel).some((b) => re.test(b));

test('panel grids have one shrinkable track', () => {
  for (const s of ['.mw-panel', '.mw-decide', '.mw-change']) assert.ok(has(s, /grid-template-columns:\s*minmax\(0,\s*1fr\)/), s);
});
test('panel children may shrink and are border-box', () => {
  assert.ok(has('.mw-panel *', /min-width:\s*0/) && has('.mw-panel *', /box-sizing:\s*border-box/) && has('.mw-panel *', /max-width:\s*100%/));
  assert.ok(has('.mw-panel textarea', /width:\s*100%/));
});
test('no fixed pixel width in panel rules', () => {
  const bad = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /\.mw-(panel|decide|change|actions)/.test(m[1]) && /(^|;)\s*(width|min-width):\s*\d+px/.test(m[2]));
  assert.deepEqual(bad.map((m) => m[1].trim()), []);
});
test('action row wraps; buttons never shrink below their text', () => {
  assert.ok(has('.mw-actions', /flex-wrap:\s*wrap/));
  assert.ok(has('.mw-actions .btn', /min-width:\s*max-content/) && has('.mw-actions .btn', /max-width:\s*100%/));
});
test('file hint wraps on its own line', () => {
  assert.ok(has('.mw-panel .tb-picker-compact .tb-hint', /flex:\s*1 1 100%/) && has('.mw-panel .tb-picker-compact .tb-hint', /white-space:\s*normal/));
});
