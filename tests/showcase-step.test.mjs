// The Portal Showcase step (phase 2): product cards, search and category filter, the right-side drawer with one quantity per colour and
// size, the operations it sends, and the draft summary. The real script runs in node:vm against the tiny DOM of tests/helpers/tabs-dom-stub.mjs.
// Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/showcase-step.test.mjs   Every name below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { boot, click, fire, flush, allNodes, buttonsWithText } from './helpers/tabs-dom-stub.mjs';
const PUBLIC = new URL('../product-showcase/public/', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, PUBLIC), 'utf8');
const J = (json, status = 200) => ({ status, json });
const NO = 'PRJ-26-004';
const COL = (id, name, hex) => ({ id, name, hex });
const ITEMS = [
  { productId: 'tee', sku: 'TEE-1', name: 'Cotton Tee', image: '', note: 'best seller', sort: 0, categoryId: 'apparel', category: 'Apparel', moq: 25, leadTime: 21,
    colors: [COL('black', 'Black', '#111111'), COL('white', 'White', '#f5f5f5')], sizes: ['S', 'M'], priceTiers: [{ quantity: 25, price: 12 }, { quantity: 100, price: 9.5 }] },
  { productId: 'cap', sku: 'CAP-1', name: 'Dad Cap', image: '', note: '', sort: 1, categoryId: 'apparel', category: 'Apparel', colors: [COL('navy', 'Navy', '#1e3a5f')], sizes: [] },
  { productId: 'pad', sku: 'PAD-1', name: 'Notebook <b>x</b>', image: '', note: '', sort: 2, categoryId: 'office', category: 'Office', colors: [], sizes: [] },
];
const sheetOf = (lines, status = 'draft', revision = 3) => ({ status, revision, contentHash: status === 'confirmed' ? 'h' : null, lines });
const LINES = [
  { lineNo: 1, productId: 'tee', colorId: 'black', size: 'S', qty: 40, note: '' },
  { lineNo: 2, productId: 'tee', colorId: 'white', size: 'M', qty: 10, note: '' },
];
const CAPS = (...c) => ({ has: (x) => c.includes(x) });
const ADMIN = CAPS('catalog.view', 'shortlist.view', 'selection.edit', 'selection.confirm', 'price.view');
const VIEWER = CAPS('catalog.view', 'shortlist.view');
async function show({ caps = ADMIN, sheet = sheetOf(LINES), items = ITEMS, put, showcaseStatus = 200 } = {}) {
  let current = sheet;
  const route = (url, method, body) => {
    if (url === `/api/client/projects/${NO}/showcase`) {
      if (showcaseStatus !== 200) return J({ error: 'x', code: 'NO_PUBLISHED_SHOWCASE' }, showcaseStatus);
      return J({ project: { projectNo: NO }, showcase: { status: 'published' }, items, sheet: current ? { status: current.status, revision: current.revision } : null });
    }
    if (url.startsWith('/api/client/shortlist')) return J({ projects: [{ projectNo: NO, sheet: current }] });
    if (url === `/api/client/projects/${NO}/selection` && method === 'PUT') return put ? put(body, (s) => { current = s; }) : J({ ok: true });
    return undefined;
  };
  const ctx = boot({ routes: route, files: ['portal/dashboard/tabs-common.js', 'portal/dashboard/showcase-step.js'] });
  const box = ctx.doc.createElement('div');
  ctx.doc.body.appendChild(box);
  const went = [];
  const mounted = ctx.sandbox.CyndiShowcaseStep.mount(box, { projectNo: NO, can: (c) => caps.has(c), goStep: (s) => went.push(s) });
  await flush(); await flush();
  const t = (n) => n.textContent.replace(/\s+/g, ' ').trim();
  return { ...ctx, box, went, mounted, t, puts: () => ctx.calls.filter((c) => c.method === 'PUT'), cards: () => allNodes(box).filter((n) => n.hasClass('sc-card')) };
}
test('cards, categories with counts, search and category filter; hostile names are text', async () => {
  const p = await show();
  assert.equal(p.cards().length, 3);
  const pills = allNodes(p.box).filter((n) => n.hasClass('sc-pill'));
  assert.deepEqual(pills.map((n) => p.t(n)), ['All 3', 'Apparel 2', 'Office 1']);
  assert.match(p.t(p.cards()[0]), /Cotton Tee/);
  assert.match(p.t(p.cards()[0]), /TEE-1 · Apparel · MOQ 25 · 21 days/);
  assert.match(p.t(p.cards()[0]), /From \$9\.50/, 'lowest tier price with price.view');
  assert.match(p.t(p.cards()[0]), /In draft · 50 pcs/);
  assert.ok(!/In draft/.test(p.t(p.cards()[1])));
  const out = allNodes(p.box).filter((n) => n.hasClass('sc-name')).map((n) => n.textContent);
  assert.ok(out.includes('Notebook <b>x</b>') && !allNodes(p.box).some((n) => n.tag === 'b' && n.textContent === 'x'), 'text, never markup');
  click(pills[2]);
  assert.deepEqual(p.cards().map((c) => allNodes(c).find((n) => n.hasClass('sc-name')).textContent), ['Notebook <b>x</b>']);
  click(allNodes(p.box).filter((n) => n.hasClass('sc-pill'))[0]);
  const input = allNodes(p.box).find((n) => n.attrs.id === 'scSearch');
  input.value = 'cap'; fire(input, 'input');
  assert.equal(p.cards().length, 1);
  input.value = 'zzz'; fire(input, 'input');
  assert.equal(p.cards().length, 0);
  assert.match(p.t(p.box), /No products match your search\. Clear filters/);
  click(allNodes(p.box).find((n) => n.hasClass('ps-clear')));
  assert.equal(p.cards().length, 3);
});
test('no price without price.view; viewers get View buttons and a disabled drawer', async () => {
  const p = await show({ caps: VIEWER });
  assert.ok(!/From \$/.test(p.t(p.box)));
  assert.match(p.t(p.box), /Picking products needs edit access/);
  const view = buttonsWithText(p.cards()[0], /^View$/)[0];
  click(view);
  const inputs = allNodes(p.box).filter((n) => n.hasClass('sc-qty'));
  assert.ok(inputs.length === 4 && inputs.every((i) => i.disabled));
  assert.ok(buttonsWithText(p.box, /Save to draft/)[0].disabled);
  assert.equal(p.puts().length, 0);
});
test('the drawer shows one quantity per colour and size, prefilled from the draft; saving sends update, remove and add and reloads', async () => {
  const p = await show({ put: (body, set) => { set(sheetOf([{ lineNo: 1, productId: 'tee', colorId: 'black', size: 'S', qty: 60, note: '' }, { lineNo: 3, productId: 'tee', colorId: 'black', size: 'M', qty: 5, note: '' }], 'draft', 4)); return J({ ok: true }); } });
  click(buttonsWithText(p.cards()[0], /^Edit quantities$/)[0]);
  const drawer = allNodes(p.box).find((n) => n.hasClass('sc-drawer'));
  assert.equal(drawer.attrs.role, 'dialog'); assert.equal(drawer.attrs['aria-modal'], 'true');
  assert.deepEqual(allNodes(drawer).filter((n) => n.tag === 'th').map((n) => n.textContent), ['Colour', 'S', 'M', 'Black', 'White']);
  const q = allNodes(drawer).filter((n) => n.hasClass('sc-qty'));
  assert.deepEqual(q.map((i) => i.value), ['40', '', '', '10'], 'black/S = 40, white/M = 10, others empty');
  assert.equal(p.t(allNodes(drawer).find((n) => n.hasClass('sc-dr-sum'))), 'Total 50 pcs');
  q[0].value = '60'; fire(q[0], 'input');   // update line 1
  q[3].value = '0'; fire(q[3], 'input');    // remove line 2
  q[1].value = '5'; fire(q[1], 'input');    // add black / M
  assert.equal(p.t(allNodes(drawer).find((n) => n.hasClass('sc-dr-sum'))), 'Total 65 pcs');
  click(buttonsWithText(drawer, /^Save to draft$/)[0]); await flush(); await flush();
  assert.deepEqual(p.puts()[0].body, { revision: 3, lines: [{ op: 'update', lineNo: 1, qty: 60 }, { op: 'remove', lineNo: 2 }, { op: 'add', productId: 'tee', qty: 5, colorId: 'black', size: 'M' }] });
  assert.ok(!allNodes(p.box).some((n) => n.hasClass('sc-drawer')), 'the drawer closes after saving');
  assert.match(p.t(allNodes(p.box).find((n) => n.hasClass('sc-summary'))), /1 product65 piecesCotton Tee65/);
});
test('products without colours or sizes get one plain quantity and no colour or size in the add', async () => {
  const p = await show({ sheet: null });
  click(buttonsWithText(p.cards()[2], /^Select$/)[0]);
  const drawer = allNodes(p.box).find((n) => n.hasClass('sc-drawer'));
  const q = allNodes(drawer).filter((n) => n.hasClass('sc-qty'));
  assert.equal(q.length, 1);
  q[0].value = '12'; fire(q[0], 'input');
  click(buttonsWithText(drawer, /^Save to draft$/)[0]); await flush();
  assert.deepEqual(p.puts()[0].body, { lines: [{ op: 'add', productId: 'pad', qty: 12 }] }, 'no revision for a first pick, no colour, no size');
});
test('invalid quantities are refused before any request; a stale draft explains and reloads', async () => {
  const p = await show({ put: () => J({ error: 'x', code: 'STALE_VERSION' }, 409) });
  click(buttonsWithText(p.cards()[1], /^Select$/)[0]);
  let drawer = allNodes(p.box).find((n) => n.hasClass('sc-drawer'));
  let q = allNodes(drawer).filter((n) => n.hasClass('sc-qty'));
  q[0].value = '2.5'; fire(q[0], 'input');
  click(buttonsWithText(drawer, /^Save to draft$/)[0]); await flush();
  assert.match(p.t(drawer), /whole numbers from 0 to 100000/);
  assert.equal(p.puts().length, 0);
  q[0].value = '4'; fire(q[0], 'input');
  click(buttonsWithText(drawer, /^Save to draft$/)[0]); await flush(); await flush(); await flush();
  assert.equal(p.puts().length, 1);
  drawer = allNodes(p.box).find((n) => n.hasClass('sc-drawer'));
  assert.ok(drawer, 'the drawer stays open');
  assert.match(p.t(drawer), /Your draft changed in the meantime/);
});
test('a submitted (confirmed) Shortlist is read-only here; the summary leads to the Shortlist step', async () => {
  const p = await show({ sheet: sheetOf(LINES, 'confirmed') });
  assert.match(p.t(p.box), /was submitted to Cyndi\. It is read-only here/);
  assert.ok(buttonsWithText(p.cards()[0], /^View$/)[0]);
  const go = buttonsWithText(p.box, /^View Shortlist$/)[0];
  click(go);
  assert.deepEqual(p.went, ['shortlist']);
  const draft = await show();
  click(buttonsWithText(draft.box, /^Review Shortlist$/)[0]);
  assert.deepEqual(draft.went, ['shortlist']);
  assert.match(draft.t(allNodes(draft.box).find((n) => n.hasClass('sc-summary'))), /Your company admin submits|submit the Shortlist to Cyndi/);
  const designer = await show({ caps: CAPS('catalog.view', 'shortlist.view', 'selection.edit') });
  assert.match(designer.t(allNodes(designer.box).find((n) => n.hasClass('sc-summary'))), /Your company admin submits the Shortlist to Cyndi/);
});
test('an unpublished Showcase says Cyndi is preparing it', async () => {
  const p = await show({ showcaseStatus: 404 });
  assert.match(p.t(p.box), /Cyndi is preparing your showcase/);
  assert.equal(p.cards().length, 0);
});
test('static: DOM built with textContent only, no inner HTML, Escape and focus handling for the drawer', () => {
  const code = read('portal/dashboard/showcase-step.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function/.test(code));
  assert.ok(!/new Promise|\bready\s*=/.test(code));
  assert.match(code, /e\.key === 'Escape'/);
  assert.match(code, /aria-modal/);
  const page = read('portal/dashboard/index.html');
  assert.match(page, /<script src="\/portal\/dashboard\/showcase-step\.js\?v=\w+"><\/script>/);
  assert.ok(page.indexOf('showcase-step.js') > page.indexOf('project-views.js'));
});
