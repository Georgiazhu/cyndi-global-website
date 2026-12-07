// Item 11: inventory.html in the new admin look, with a Stock view (client column and filter) and a Receipts view.
// Static checks of the page and its script (the page logic is the existing inline script, only extended).
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/admin-inventory-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const page = readFileSync(new URL('../product-showcase/public/admin/inventory.html', import.meta.url), 'utf8');
const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];
const css = page.match(/<style>([\s\S]*?)<\/style>/)[1];
test('the page uses the admin shell: as-page body, empty header, shell and admin-ui.css, no old hard-coded navigation or old palette', () => {
  assert.match(page, /<body class="as-page" data-as-page>\s*<header><\/header>/);
  assert.match(page, /<script src="\/admin\/admin-shell\.js\?v=e1"><\/script>/);
  assert.match(page, /<link rel="stylesheet" href="\/admin\/admin-ui\.css\?v=e1">/);
  assert.ok(page.indexOf('admin-ui.css') < page.indexOf('<style>'), 'the page rules come after the shared sheet');
  assert.doesNotMatch(page, /<a href="\/admin\/(products|orders|users|showcase|logistics)\.html"/);
  assert.doesNotMatch(page, /CYNDI GLOBAL — ADMIN|data-admin-auth-slot/);
  for (const old of ['--navy', '--sky', '#0f1f3a', '--orange', 'Arial']) assert.ok(!css.includes(old), `old palette: ${old}`);
  assert.match(css, /var\(--as-line\)/);
  assert.ok(!/^(button|input|table|th|td|label)\b/m.test(css), 'element rules are scoped to .inv-scope, the shell header is untouched');
  assert.match(page, /<main class="as-main inv-scope">/);
});
test('two tabs: Stock and Receipts, with the waiting count; the Receipts view has the waiting list and the recent receipts with a search box', () => {
  assert.match(page, /id="tabStock"[^>]*role="tab"/);
  assert.match(page, /id="tabReceipts"[^>]*role="tab"/);
  for (const id of ['receiptsView', 'waitRows', 'histRows', 'rcvSearch', 'waitCount']) assert.ok(page.includes(`id="${id}"`), id);
  assert.match(page, /Waiting to be received/);
  assert.match(page, /Recent receipts/);
  assert.match(script, /api\('\/api\/admin\/receipts\?view=waiting'/);
  assert.match(script, /api\('\/api\/admin\/receipts\?view=history'/);
  assert.match(script, /CyndiAdminShell\.projectUrl\(o\.projectNo,'order',\{order:o\.orderNo,panel:'receive'\}\)/);
  assert.match(page, /Marking an order Delivered never adds stock/);
});
test('the Stock view has a Client column in both lists, a client filter sent as clientId, and the "Not shown in Catalog" tag', () => {
  assert.match(script, /PRODUCT_HEAD=\[\['Product',''\],\['Client',''\]/);
  assert.match(script, /SKU_HEAD=\[\['Product',''\],\['Client',''\]/);
  assert.match(script, /PRODUCT_COLS=9,SKU_COLS=11/);
  assert.match(page, /id="clientFilter"/);
  assert.match(script, /'clientId='\+encodeURIComponent\(state\.clientId\)/);
  assert.match(script, /Not shown in Catalog/);
  assert.match(script, /s\.catalogHidden/);
  assert.match(script, /v\.catalogHidden/);
});
test('server values stay text: no innerHTML or inline handler in the script; the script parses; every API path exists', () => {
  const code = script.replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(code));
  assert.doesNotThrow(() => new Function(script));
  const urls = new Set([...script.matchAll(/['"`](\/api\/[^'"`?]*)/g)].map((m) => m[1]));
  assert.deepEqual([...urls].sort(), ['/api/admin/inventory', '/api/admin/receipts']);
  assert.doesNotMatch(page, /\son(click|change|input)=/i);
  assert.doesNotMatch(script, /Incoming and Damaged are read-only for now/);
  assert.match(script, /Damaged comes from stock receipts/);
});
