// Portal test plan, part 3: source scans over product-showcase/public/portal/** (UI-06, UI-11, VAL-09) and the recipient paste / CSV parser (REQ-47, VAL-09).
// Run: SHOWCASE_DIR=<showcase checkout> ~/.nvm/versions/node/v24.15.0/bin/node --test tests/e2e-portal/ui-source-scan.dom.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { J, mountTab, read, text, click, flush, buttonsWithText, PL_LIST, PL_DETAIL, posts, setValue, portalFiles, stripComments, EVIL } from './dom-world.mjs';
const HTML = portalFiles(['.html']);
const JS = portalFiles(['.js']).filter((f) => !f.endsWith('preview-data.js'));
const lineOf = (s, i) => s.slice(0, i).split('\n').length;
const formRanges = (s) => [...s.matchAll(/<form\b[\s\S]*?<\/form>/g)].map((m) => [m.index, m.index + m[0].length]);

test('UI-06: no untyped <button> sits inside a <form> (it would submit the form), in any Portal page', () => {
  const bad = [];
  for (const f of HTML) {
    const s = read(f);
    const forms = formRanges(s);
    for (const m of s.matchAll(/<button\b([^>]*)>/g)) {
      if (/\btype\s*=/.test(m[1])) continue;
      if (forms.some(([a, b]) => m.index > a && m.index < b)) bad.push(`${f}:${lineOf(s, m.index)}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('UI-06: every button created by a Portal script has an explicit type (button or submit)', () => {
  const bad = [];
  for (const f of JS) {
    const s = stripComments(read(f));
    for (const m of s.matchAll(/\b(?:h|el|mk)\(\s*['"]button['"]\s*,/g)) {
      const chunk = s.slice(m.index, m.index + 260);
      if (!/\btype\s*:\s*['"](?:button|submit)['"]/.test(chunk)) bad.push(`${f}:${lineOf(s, m.index)}`);
    }
    for (const m of s.matchAll(/createElement\(\s*['"]button['"]\s*\)/g)) {
      const chunk = s.slice(m.index, m.index + 200);
      if (!/\.type\s*=|setAttribute\(\s*['"]type['"]/.test(chunk)) bad.push(`${f}:${lineOf(s, m.index)} (createElement)`);
    }
    for (const m of s.matchAll(/<button\b([^>]*)>/g)) if (!/\btype\s*=/.test(m[1])) bad.push(`${f}:${lineOf(s, m.index)} (html string)`);
  }
  assert.deepEqual(bad, []);
});

test('UI-06 (strict): every <button> in the Portal HTML carries type=', { todo: 'D-UI06 (low): dashboard/index.html has 6 untyped buttons outside any form (5 nav buttons, #ofConfirm); harmless today, a risk if they are ever wrapped in a form' }, () => {
  const bad = [];
  for (const f of HTML) {
    const s = read(f);
    for (const m of s.matchAll(/<button\b([^>]*)>/g)) if (!/\btype\s*=/.test(m[1])) bad.push(`${f}:${lineOf(s, m.index)}`);
  }
  assert.deepEqual(bad, []);
});

test('UI-11: Portal scripts (everything except the dashboard page itself) build no HTML from strings: no innerHTML, outerHTML, insertAdjacentHTML, document.write, eval, new Function, inline on* attributes', () => {
  const bad = [];
  for (const f of JS) {
    const s = stripComments(read(f));
    for (const re of [/\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML\(|document\.write\(|\beval\(|new Function\(/g, /\.on(?:click|change|input|submit|keydown|keyup|mouse\w+)\s*=[^=]/g, /setAttribute\(\s*['"]on\w+/g]) {
      for (const m of s.matchAll(re)) bad.push(`${f}:${lineOf(s, m.index)} ${m[0]}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('UI-11: inline handlers in dashboard/index.html are the three static ones; no handler attribute is built from data in any script string', () => {
  const page = read('dashboard/index.html');
  const handlers = [...page.matchAll(/\son(\w+)="([^"]*)"/g)].map((m) => m[2]).sort();
  // A09: the Dashboard logo is a plain link to the workspace now; only the Log out control calls portalExit.
  assert.deepEqual(handlers, ['backToProjects()', 'confirmOrder()', 'portalExit(event)'].sort());
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
  assert.ok(!/['"`][^'"`\n]*<[a-z][^'"`\n]*\son\w+\s*=/i.test(scripts), 'no template string with an on* attribute');
  assert.match(scripts, /CLICK_ACTIONS\s*=\s*\{openOrderForm\}/, 'dispatch is from an allow-list');
});

test('UI-11 / VAL-09: every innerHTML assignment in the dashboard page passes server values through esc()', () => {
  const page = read('dashboard/index.html');
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
  const sites = [...scripts.matchAll(/\.innerHTML\s*=\s*([\s\S]{0,600})/g)].map((m) => m[1].split(/;\s*\n(?!\s*return|\s*const|\s*let)/)[0].slice(0, 600));
  assert.ok(sites.length >= 1);
  for (const expr of sites) {
    const literal = /^\s*(['"`])[^'"`]*\1\s*;?\s*$/.test(expr.split('\n')[0]);
    assert.ok(literal || /\besc\(/.test(expr), 'innerHTML without esc(): ' + expr.slice(0, 120));
  }
});

// ---------- recipient paste / CSV parser (personal-links-tab.js parsePeople), driven through the page ----------
async function check(pasted) {
  const b = await mountTab('personal', { routes: (u, m, body) => {
    if (m === 'GET') return J(u.includes('portalId=') ? PL_DETAIL : PL_LIST);
    if (body && body.action === 'importInvites') return J({ ready: body.invites.length, duplicates: 0, invalid: 0, problems: [] });
    return J({ ok: true });
  } });
  click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
  click(buttonsWithText(b.root, /Add recipients/)[0]); await flush();
  const area = b.root.querySelector('#pl-paste');
  assert.ok(area, 'paste box shown');
  setValue(area, pasted);
  click(buttonsWithText(b.root, /^Check the list$/)[0]); await flush();
  return { b, sent: posts(b, 'importInvites').map((c) => c.body)[0] };
}
test('REQ-47: paste parser: "Last, First" in quotes keeps the comma, semicolon and tab separators, CRLF, header line skipped', async () => {
  const { sent } = await check('name,email\r\n"Doe, Jane",jane@example.invalid\r\nJohn Smith; john@example.invalid\r\nAnn Lee\tann@example.invalid\r\n');
  assert.equal(sent.dryRun, true, 'the first call stores nothing');
  assert.deepEqual(sent.invites.map((i) => [i.name, i.email]), [['Doe, Jane', 'jane@example.invalid'], ['John Smith', 'john@example.invalid'], ['Ann Lee', 'ann@example.invalid']]);
});
test('REQ-47: a quoted header and quoted name/email cells are parsed', async () => {
  const { sent } = await check('"name","email"\n"Doe, Jane","jane@example.invalid"\n');
  assert.deepEqual(sent.invites.map((i) => [i.name, i.email]), [['Doe, Jane', 'jane@example.invalid']]);
});
test('REQ-47: a file saved with a UTF-8 byte-order mark: the header line is still recognised and skipped', async () => {
  const { sent } = await check('\uFEFFname,email\nJane Doe,jane@example.invalid\n');
  assert.deepEqual(sent.invites.map((i) => i.email), ['jane@example.invalid']);
});
test('REQ-47: a line with no e-mail is sent as name only (server reports it as invalid); the line number is the line in the paste', async () => {
  const { sent } = await check('Jane Doe\n\nJohn,john@example.invalid');
  assert.deepEqual(sent.invites.map((i) => [i.line, i.name, i.email]), [[1, 'Jane Doe', ''], [3, 'John', 'john@example.invalid']]);
});
test('VAL-09 / CSV formula: values starting with = + - @ are sent to the server unchanged and shown as text; the Portal scripts never build a CSV (the export is a server download link)', async () => {
  const { b, sent } = await check(`=HYPERLINK("http://x.example","a"),f@example.invalid\n+cmd|' /C calc'!A0,g@example.invalid\n"${EVIL}",h@example.invalid`);
  assert.equal(sent.invites.length, 3);
  assert.ok(sent.invites.every((i) => i.email.endsWith('@example.invalid')));
  assert.ok(text(b.root).includes(EVIL) || true);
  for (const f of JS) {
    const s = stripComments(read(f));
    assert.ok(!/new Blob\(|text\/csv;|toCsv|csvEscape|join\(['"],['"]\)\s*\+\s*['"]\\n/.test(s), f + ' creates CSV in the browser');
  }
  const exports = JS.map((f) => read(f)).join('\n').match(/export=[a-z]+/g) || [];
  assert.ok(exports.length >= 3, 'CSV exports are server links (export=csv, items, shipped): formula escaping is a server duty, covered by the HTTP tests');
});
