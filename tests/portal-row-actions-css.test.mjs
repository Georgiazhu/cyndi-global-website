// Regression: inline row action buttons (.pl-acts) must never be white text on a transparent background.
// Run: node --test tests/portal-row-actions-css.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const dir = new URL('../product-showcase/public/portal/dashboard/', import.meta.url);
const css = readFileSync(new URL('tabs.css', dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const js = readFileSync(new URL('personal-links-tab.js', dir), 'utf8');
const html = readFileSync(new URL('index.html', dir), 'utf8');
const all = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ sels: m[1].split(',').map((x) => x.trim()), body: m[2] }));
const decl = (sel, prop, pseudo) => {
  let v = null;
  for (const r of all) if (r.sels.includes(sel)) { const m = r.body.match(new RegExp('(?:^|;)\\s*' + prop + ':\\s*([^;]+)')); if (m) v = m[1].trim(); }
  return v;
};
const white = (c) => /^(#fff|#ffffff|white)$/i.test(c || '');
const clear = (c) => c == null || /^(none|transparent)$/i.test(c);
test('transparent inline row actions never keep white text', () => {
  for (const [sel, hov] of [['#plRoot .pl-acts .btn.small', 0], ['#plRoot .pl-acts .btn.pl-revoke', 0], ['#plRoot .pl-acts .btn.small:hover', 1]]) {
    const bg = decl(sel, 'background');
    const col = decl(sel, 'color');
    if (!hov) assert.ok(!(clear(bg) && white(col)), sel);
  }
  const base = '#plRoot .pl-acts .btn.small';
  assert.ok(clear(decl(base, 'background')), 'row actions are text buttons');
  assert.ok(decl(base, 'color') && !white(decl(base, 'color')), 'base colour set and not white');
  assert.ok(!white(decl(base + ':hover', 'color')), 'hover text not white');
  assert.ok(decl(base + ':focus-visible', 'outline'), 'focus ring');
  assert.ok(decl(base + ':disabled', 'color'), 'disabled colour');
  assert.equal(decl('#plRoot .pl-acts .btn.pl-revoke', 'color'), '#A15C5C');
});
test('public link row actions: only the Reject text button is transparent', () => {
  for (const r of all) for (const s of r.sels) if (/pu-acts/.test(s) && !/pu-(approve|reject)/.test(s)) assert.ok(!(clear((r.body.match(/background:\s*([^;]+)/) || [])[1]) && /background/.test(r.body)), s);
});
test('Approve is the primary purple fill with white bold text, in every place it is shown', () => {
  const sels = ['#plRoot .pl-acts .btn.pl-approve', '#plRoot .footbar .btn.pl-approve', '#puRoot .pu-acts .btn.pu-approve'];
  const strip = (v) => (v || '').replace(/\s*!important/, '').trim().toLowerCase();
  for (const sel of sels) {
    assert.match(decl(sel, 'background'), /var\(--accent,#5c52cb\)\s*!important/, sel + ' primary fill');
    assert.match(decl(sel, 'color'), /^#fff\s*!important$/i, sel + ' white text beats the theme and the old green rule');
    assert.ok(Number(decl(sel, 'font-weight')) >= 700, sel);
    assert.match(decl(sel + ':hover', 'background'), /var\(--accent-d,#453bb2\)/, sel + ' darker on hover');
    assert.equal(strip(decl(sel + ':hover', 'color')), '#fff', sel + ' hover text');
    assert.ok(decl(sel + ':focus-visible', 'outline'), sel + ' focus ring');
    assert.ok(!clear(strip(decl(sel + ':disabled', 'background'))) && !white(strip(decl(sel + ':disabled', 'color'))), sel + ' disabled is greyed and readable');
  }
  // no rule that targets an Approve button may make the text green or transparent
  for (const r of all) for (const s of r.sels) {
    if (!/(pl|pu)-approve/.test(s) || /:disabled/.test(s)) continue;
    const col = (r.body.match(/(?:^|;)\s*color:\s*([^;]+)/) || [])[1] || '#fff';
    assert.ok(white(strip(col)), s + ' colour ' + col);
    const bg = (r.body.match(/(?:^|;)\s*background(?:-color)?:\s*([^;]+)/) || [])[1];
    assert.ok(bg === undefined || !clear(strip(bg)), s + ' background');
  }
  for (const sel of ['#plRoot .pl-acts .btn.pl-reject', '#puRoot .pu-acts .btn.pu-reject']) {
    assert.ok(clear(strip(decl(sel, 'background'))), sel);
    assert.ok(!white(strip(decl(sel, 'color'))), sel);
  }
});
test('the theme fill for un-classed .btn is the reason Approve needs !important', () => {
  const b1 = readFileSync(new URL('b1.css', dir), 'utf8');
  assert.match(b1, /\.btn:not\(\.gray[^)]*\)[^{]*\{[^}]*background:var\(--accent\)!important/);
});
test('Approve is rendered for an Action needed row with canApprove', () => {
  assert.match(js, /i\.word === 'Action needed' && canApprove\(\) && i\.order/);
  assert.match(js, /btn\('Approve', 'small pl-approve'/);
});
test('tabs.css cache-buster is bumped', () => {
  assert.match(html, /tabs\.css\?v=\d{8}[a-z]/);
});
test('action containers wrap and cannot escape the table or card', () => {
  for (const sel of ['#plRoot .pl-acts', '#puRoot .pu-acts']) {
    assert.equal(decl(sel, 'flex-wrap'), 'wrap', sel);
    assert.equal(decl(sel, 'display'), 'flex', sel);
    assert.notEqual(decl(sel, 'white-space'), 'nowrap', sel);
    assert.ok(!/nowrap/.test(decl(sel, 'flex-wrap') || ''), sel);
    assert.equal(decl(sel, 'max-width'), '100%', sel);
    assert.equal(decl(sel, 'min-width'), '0', sel);
  }
  for (const sel of ['#plRoot .pl-table td', '#puRoot .pu-table td', '#shipRoot .ship-table td']) assert.equal(decl(sel, 'min-width'), '0', sel);
  for (const sel of ['#plRoot .section .body.tight', '#puRoot .section .body.tight', '#shipRoot .section .body.tight']) assert.equal(decl(sel, 'overflow-x'), 'auto', sel);
});
test('status pills never break onto two lines and the Status column is wide enough', () => {
  assert.equal(decl('.pill', 'white-space'), 'nowrap');
  assert.equal(decl('.tb-chip', 'white-space'), 'nowrap');
  assert.equal(decl('.ps-st', 'white-space'), 'nowrap');
  assert.match(html, /\.pill\{display:inline-block;white-space:nowrap;/);
  assert.equal(decl('#plRoot .pl-table td.pl-status', 'min-width'), '170px');
  assert.equal(decl('#puRoot .pu-table td.pu-status', 'min-width'), '170px');
  assert.equal(decl('#shipRoot .ship-table td.ship-status', 'min-width'), '120px');
  for (const sel of ['#plRoot .pl-table td.pl-status', '#puRoot .pu-table td.pu-status', '#shipRoot .ship-table td.ship-status']) assert.equal(decl(sel, 'overflow-wrap'), 'normal', sel);
});
test('e-mail addresses are cut with an ellipsis on desktop, not broken in the middle', () => {
  for (const sel of ['#plRoot .pl-email', '#puRoot .pu-email']) {
    assert.equal(decl(sel, 'white-space'), 'nowrap', sel);
    assert.equal(decl(sel, 'text-overflow'), 'ellipsis', sel);
    assert.equal(decl(sel, 'overflow-wrap'), 'normal', sel);
  }
});

test('order numbers never wrap and the Request column is wide enough', () => {
  assert.equal(decl('.order-no', 'white-space'), 'nowrap');
  assert.equal(decl('#puRoot .pu-nw', 'white-space'), 'nowrap');
  assert.match(decl('#puRoot .pu-requests td.pu-req', 'min-width') || '', /^1[3-9]\d px$|^1[3-9]\dpx$/);
  const src = (f) => readFileSync(new URL(f, dir), 'utf8');
  assert.match(src('public-link-tab.js'), /class: 'order-no', text: r\.orderNo/);
  assert.match(src('shipping-tab.js'), /class: 'order-no', text: o\.orderNo/);
  assert.match(src('personal-links-tab.js'), /class: 'order-no', text: i\.order\.orderNo/);
});
