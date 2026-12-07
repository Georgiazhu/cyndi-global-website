// Static checks of the admin look and the new pages: one shared ?v= token on every reference, the responsive rules, the Portal tokens,
// no innerHTML with server data in the new scripts, the page skeletons. Run: node --test tests/admin-ui-static.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const DIR = new URL('../product-showcase/public/admin/', import.meta.url);
const read = (f) => readFileSync(new URL(f, DIR), 'utf8');
const NEW_SCRIPTS = ['admin-shell.js', 'admin-steps.js', 'admin-dashboard.js', 'admin-projects.js', 'admin-project.js', 'admin-brief-panel.js', 'admin-new-project.js'];

test('every reference to the new admin scripts and the stylesheet carries the same ?v= token', () => {
  const tokens = new Set();
  let refs = 0;
  for (const f of readdirSync(DIR).filter((x) => x.endsWith('.html'))) {
    for (const m of read(f).matchAll(/(?:src|href)="\/admin\/(admin-ui\.css|admin-shell\.js|admin-steps\.js|admin-dashboard\.js|admin-projects\.js|admin-project\.js|admin-brief-panel\.js|admin-mockups\.js|admin-shipments-panel\.js|admin-receipts-panel\.js|admin-orders-panel\.js|admin-new-project\.js|product-requests\.js)(\?v=(\w+))?"/g)) {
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
    assert.match(page, /<link rel="stylesheet" href="\/admin\/admin-ui\.css\?v=e1">/, f);
    assert.match(page, /AdminAuth\.require\(/, f);
    assert.doesNotMatch(page, /\son(click|change|submit|load|error)\s*=/i, f);
  }
  assert.match(read('index.html'), /data-as-feeds-badges/, 'the Dashboard feeds the badges itself');
  assert.match(read('projects.html'), /id="newProject"/, 'creating a project stays reachable (the New project drawer)');
  assert.match(read('projects.html'), /admin-new-project\.js\?v=e1/);
});

test('old URLs: the workbench, customers and client-users pages are redirect stubs; the badge scripts and the workbench wiring are deleted', () => {
  const w = read('project-workbench.html');
  assert.match(w, /location\.replace\('\/admin\/projects\.html' \+ location\.search \+ location\.hash\)/);
  assert.doesNotMatch(w, /<script src=/, 'the stub loads no script');
  for (const f of ['customers.html', 'client-users.html']) assert.match(read(f), /location\.replace\('\/admin\/users\.html'/);
  for (const f of ['mockup-badge.js', 'request-badge.js']) assert.ok(!existsSync(new URL(f, DIR)), f + ' is deleted');
  const tabs = read('project-tabs.js');
  assert.doesNotMatch(tabs, /getElementById\('(detail|projList|tabBody)'\)|todoCard|previewCard|openFromHash|MutationObserver/, 'the legacy page wiring is gone');
});
test('project.html: Portal panel styles first, admin-ui.css last, the panel scripts in order, one ?v= token on every admin script it loads, project-tabs.js included', () => {
  const page = read('project.html');
  assert.match(page, /<body class="as-page" data-as-page/);
  assert.match(page, /<meta name="robots" content="noindex,nofollow">/);
  assert.match(page, /<meta name="viewport" content="width=device-width,initial-scale=1">/);
  assert.doesNotMatch(page, /\son(click|change|submit|load|error)\s*=/i);
  const css = [...page.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(css, ['/portal/dashboard/tabs.css', '/admin/admin-ui.css?v=e1'], 'tabs.css first, admin-ui.css last');
  const js = [...page.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1].replace(/\?v=\w+$/, ''));
  assert.deepEqual(js, ['/admin/admin-auth.js', '/admin/admin-shell.js', '/admin/admin-steps.js', '/portal/dashboard/tabs-common.js', '/portal/dashboard/item-views.js',
    '/admin/project-tabs.js', '/admin/admin-brief-panel.js', '/admin/admin-mockups.js', '/admin/admin-shipments-panel.js', '/admin/admin-receipts-panel.js', '/admin/admin-orders-panel.js', '/admin/admin-project.js']);
  for (const m of page.matchAll(/<script src="\/admin\/(?!admin-auth)([^"?]+)(\?v=\w+)?"/g)) assert.equal(m[2], '?v=e1', m[1]);
  assert.match(page, /AdminAuth\.require\(/);
});
test('project.html loads project-tabs.js with the shared version token', () => {
  assert.equal(/project-tabs\.js\?v=(\w+)/.exec(read('project.html'))[1], 'e1');
});
test('project page styles: stepper states, panel grid, the 860 px stacking and the 1100 px single column', () => {
  const css = read('admin-ui.css');
  for (const sel of ['.as-stepper', '.as-sdot.done', '.as-sdot.current', '.as-sdot.waiting', '.as-st.on', '.as-pgrid', '.as-phead', '.as-nchip', '.as-drawer', '.as-menu']) assert.ok(css.includes(sel), sel);
  const m = /@media\(max-width:860px\)\{([\s\S]*?)\n\}/.exec(css);
  assert.match(m[1], /\.as-stepper\{grid-template-columns:repeat\(3/);
  assert.match(css, /@media\(max-width:1100px\)\{\.as-pgrid\{grid-template-columns:1fr\}\}/);
});
