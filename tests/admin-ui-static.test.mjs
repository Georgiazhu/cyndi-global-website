// Static checks of the admin look and the new pages: one shared ?v= token on every reference, the responsive rules, the Portal tokens,
// no innerHTML with server data in the new scripts, the page skeletons. Run: node --test tests/admin-ui-static.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const DIR = new URL('../product-showcase/public/admin/', import.meta.url);
const read = (f) => readFileSync(new URL(f, DIR), 'utf8');
const NEW_SCRIPTS = ['admin-shell.js', 'admin-steps.js', 'admin-dashboard.js', 'admin-projects.js'];

test('every reference to the new admin scripts and the stylesheet carries the same ?v= token', () => {
  const tokens = new Set();
  let refs = 0;
  for (const f of readdirSync(DIR).filter((x) => x.endsWith('.html'))) {
    for (const m of read(f).matchAll(/(?:src|href)="\/admin\/(admin-ui\.css|admin-shell\.js|admin-steps\.js|admin-dashboard\.js|admin-projects\.js|product-requests\.js)(\?v=(\w+))?"/g)) {
      if (m[1] === 'product-requests.js' && !/index\.html/.test(f)) continue; // the older pages load it without a token
      refs += 1;
      assert.ok(m[3], `${f}: ${m[1]} has a ?v= token`);
      tokens.add(m[3]);
    }
  }
  assert.ok(refs >= 20, `found ${refs} references`);
  assert.equal(tokens.size, 1, `one shared token, got ${[...tokens]}`);
});

test('stylesheet: the Portal tokens, the four pills, the stepper states, and the responsive rules at 860 px (stacked rows, scrolling board)', () => {
  const css = read('admin-ui.css');
  for (const t of ['#F6F7F9', '#111418', '#E7E9EE', '#F59E0B', '#FFF7E6', '#B45309', '#3B82F6', '#EFF6FF', '#1D4ED8', '#22C55E', '#ECFDF3', '#15803D', '#9CA3AF']) assert.ok(css.includes(t), t);
  for (const sel of ['.as-pill.action', '.as-pill.wait', '.as-pill.done', '.as-pill.closed', '.as-mdot.done', '.as-mdot.current', '.as-mdot.waiting', '.as-board', '.as-tab.on', '.as-seg button.on']) assert.ok(css.includes(sel), sel);
  const m = /@media\(max-width:860px\)\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(m, 'a rule block at 860 px');
  assert.match(m[1], /\.as-table tr\{[^}]*display:block|\.as-table,\.as-table tbody,\.as-table tr,\.as-table td\{display:block/);
  assert.match(m[1], /\.as-board\{display:flex;overflow-x:auto;scroll-snap-type:x mandatory/);
  assert.match(css, /@media\(max-width:1100px\)/);
  assert.match(css, /@media\(max-width:480px\)/);
  assert.doesNotMatch(css, /!important/, 'later rules win by order, not by !important');
  assert.doesNotMatch(css, /@import|url\(\s*['"]?https?:/, 'no external request');
  assert.match(css, /:focus-visible/);
});

test('the new scripts write server text with textContent only (no innerHTML and friends)', () => {
  for (const f of NEW_SCRIPTS) {
    const code = read(f).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(code), f);
    assert.ok(!/\bon(click|error|load)\s*=/.test(code), f);
  }
});

test('page skeletons: Dashboard, Projects and Settings are new-style pages (header drawn by the shell, noindex, viewport)', () => {
  for (const f of ['index.html', 'projects.html', 'settings.html']) {
    const page = read(f);
    assert.match(page, /<body class="as-page" data-as-page/, f);
    assert.match(page, /<meta name="viewport" content="width=device-width,initial-scale=1">/, f);
    assert.match(page, /<meta name="robots" content="noindex,nofollow">/, f);
    assert.match(page, /<link rel="stylesheet" href="\/admin\/admin-ui\.css\?v=a1">/, f);
    assert.match(page, /AdminAuth\.require\(/, f);
    assert.doesNotMatch(page, /\son(click|change|submit|load|error)\s*=/i, f);
  }
  assert.match(read('index.html'), /data-as-feeds-badges/, 'the Dashboard feeds the badges itself');
  assert.match(read('projects.html'), /project-workbench\.html#create/, 'creating a project stays reachable');
});

test('the old project page is kept as the workbench and still has every old part; old URLs and pages are untouched', () => {
  const w = read('project-workbench.html');
  assert.match(w, /<title>Project workbench/);
  assert.match(w, /project-tabs\.js/);
  assert.match(w, /\/portal\/dashboard\/tabs\.css/);
  for (const f of ['customers.html', 'client-users.html']) assert.match(read(f), /location\.replace\('\/admin\/users\.html'/);
});
