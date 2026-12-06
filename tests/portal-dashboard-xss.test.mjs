// S0a fix 3: every innerHTML in the portal dashboard that concatenates server data goes through esc().
// There is no browser test here, so this runs the real page script in node:vm with a recording DOM stub,
// feeds it hostile server data and inspects every innerHTML the page wrote.
// Run: node --test tests/portal-dashboard-xss.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = new URL('../product-showcase/public/portal/dashboard/index.html', import.meta.url);
const html = readFileSync(PAGE, 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const mainScript = scripts.find((s) => s.includes('const DEMO'));

// Hostile values for text fields (must come out escaped) and for URL fields (must be dropped).
const EVIL = [
  '<img src=x onerror=alert(1)>',
  '"><svg onload=alert(1)>',
  "' onmouseover='alert(1)",
];
const EVIL_URL = 'javascript:alert(1)';

function makeContext() {
  const written = [];
  const clickHandlers = [];
  const elements = new Map();
  const calls = { alert: 0, fetch: [] };
  const created = [];
  const makeEl = (id) => {
    const el = {
      id, dataset: {}, hidden: false, value: '', files: [], style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {}, focus() {}, scrollIntoView() {}, addEventListener() {}, remove() {}, closest: () => null,
      querySelector: () => null, querySelectorAll: () => [], appendChild() {}, select() {},
    };
    let inner = '';
    Object.defineProperty(el, 'innerHTML', {
      get: () => inner,
      set: (v) => { inner = String(v); written.push({ id, html: inner }); },
    });
    el.textContent = '';
    return el;
  };
  const document = {
    hidden: false,
    getElementById: (id) => { if (!elements.has(id)) elements.set(id, makeEl(id)); return elements.get(id); },
    querySelector: (sel) => makeEl(sel),
    querySelectorAll: () => [],
    addEventListener: (type, fn) => { if (type === 'click') clickHandlers.push(fn); },
    createElement: (tag) => { const el = makeEl(`created:${tag}`); el.tag = tag; created.push(el); return el; },
    body: { appendChild() {}, classList: { toggle() {}, add() {}, remove() {} } },
    execCommand: () => true,
  };
  const sandbox = {
    document,
    window: { scrollTo() {} },
    location: { protocol: 'https:', search: '', origin: 'https://example.test', replace() {} },
    navigator: {},
    CSS: { escape: (s) => String(s) },
    URLSearchParams, FormData, console,
    fetch: (url, opts) => { calls.fetch.push({ url, body: opts?.body }); return new Promise(() => {}); }, // never resolves: the page keeps its stub data
    setInterval() {}, setTimeout() {}, clearTimeout() {},
    alert: () => { calls.alert += 1; },
    confirm: () => true,
  };
  vm.createContext(sandbox);
  return { ctx: sandbox, written, clickHandlers, calls, elements, created };
}

const hostileState = () => {
  const [a, b, c] = EVIL;
  const project = {
    id: a, name: b, creator: c, created: a, stage: 2, done: false, orderCount: a, deliveryCity: b,
    shortlist: [[a, b, 10, EVIL_URL], [c, a, 12, '/ok.png']],
    mockups: [
      { label: a, image: EVIL_URL, by: b, sku: c, kind: 'pdf', pdfUrl: EVIL_URL },
      { label: b, image: EVIL_URL, by: c },
      a,
    ],
    latest: { actor: b, detail: a, action: 'x', at: c },
    activity: [],
  };
  const done = { ...project, id: b, done: true, stage: 3 };
  const order = {
    id: a, project: b, created: c, status: a, channel: a, total: 5, kind: 'PURCHASE_ORDER',
    items: [[a, b, c, a, b, 3, 4, a, b]],
  };
  const req = {
    id: b, project: '', created: a, status: c, channel: b, total: 5, kind: 'REQUISITION', portalId: 'p',
    approvalStatus: 'PENDING', shipping: { city: a, countryCode: b }, items: [[a, b, c, a, b]],
  };
  return {
    user: { email: a },
    projects: [project, done],
    orders: [order, req],
    inventory: [{ sku: a, name: b, color: c, size: a, purchaseOrders: a, requisitions: b, onHand: c }],
    showcase: [{ id: a, sku: b, name: c, image: EVIL_URL, price: 5, colors: [{ name: a }], sizes: [b] }],
    showcases: [], portals: [],
  };
};

function runHostile() {
  const env = makeContext();
  vm.runInContext(mainScript, env.ctx);
  env.written.length = 0;
  env.ctx.__state = hostileState();
  const [a, b, c] = EVIL;
  vm.runInContext(`
    apply(__state);
    portalData = {
      portals: [{ id: ${JSON.stringify(a)}, name: ${JSON.stringify(b)}, type: ${JSON.stringify(c)}, status: ${JSON.stringify(a)},
        slug: ${JSON.stringify(b)}, created: ${JSON.stringify(c)}, inviteCount: ${JSON.stringify(a)},
        redeemedCount: ${JSON.stringify(b)}, pendingCount: ${JSON.stringify(c)},
        openLink: ${JSON.stringify(a)}, requiresApproval: true, maxTotalOrders: ${JSON.stringify(b)}, testOrderCount: ${JSON.stringify(c)} }],
      products: [{ id: ${JSON.stringify(a)}, sku: ${JSON.stringify(b)}, name: ${JSON.stringify(c)}, image: ${JSON.stringify(EVIL_URL)}, price: 3 }],
      pending: [{ orderNo: ${JSON.stringify(a)}, name: ${JSON.stringify(b)}, created: ${JSON.stringify(c)}, total: 4, channel: ${JSON.stringify(a)},
        email: ${JSON.stringify(b)}, phone: ${JSON.stringify(c)},
        isTest: true, expiresAt: ${JSON.stringify(a)},
        shipping: { address1: ${JSON.stringify(a)}, city: ${JSON.stringify(b)}, countryCode: ${JSON.stringify(c)} },
        items: [{ name: ${JSON.stringify(a)}, color: ${JSON.stringify(b)}, size: ${JSON.stringify(c)}, qty: ${JSON.stringify(a)} }] }],
      countries: [],
    };
    renderPortals();
    renderRequisitions();
    renderItemPicker([{ productId: ${JSON.stringify(a)}, maxQty: ${JSON.stringify(b)} }]);
    renderInvites([{ id: ${JSON.stringify(a)}, name: ${JSON.stringify(b)}, email: ${JSON.stringify(c)}, redeemed: false, emailStatus: 'SENT', isTest: true },
      { id: ${JSON.stringify(b)}, name: ${JSON.stringify(c)}, email: ${JSON.stringify(a)}, redeemed: false, emailStatus: ${JSON.stringify(a)} }]);
    activePortal = portalData.portals[0];
    openPortalDetail(${JSON.stringify(a)});
  `, env.ctx);
  return env;
}

const tagsOf = (s) => s.match(/<[a-zA-Z][^>]*>/g) || [];

test('dashboard page: the first inline script is found and parses', () => {
  assert.ok(mainScript && mainScript.length > 1000);
  assert.doesNotThrow(() => new vm.Script(mainScript));
});

test('dashboard page: hostile project/order/portal/invite data never becomes markup', () => {
  const { written } = runHostile();
  assert.ok(written.length >= 12, `expected the render functions to run, saw ${written.length} writes`);
  const targets = new Set(written.map((w) => w.id));
  for (const id of [
    'reqPending', 'reqRows', 'invRows', 'portalRows', 'portalPending', 'ptItems',
    'ptInviteRows', 'ptDetailLinks']) {
    assert.ok(targets.has(id), `${id} was rendered`);
  }
  for (const { id, html: out } of written) {
    for (const evil of EVIL) assert.ok(!out.includes(evil), `${id}: raw payload ${evil} present`);
    assert.ok(!/<img src=x/i.test(out), `${id}: injected <img>`);
    assert.ok(!/<svg/i.test(out), `${id}: injected <svg>`);
    for (const tag of tagsOf(out)) {
      for (const [, name, raw] of tag.matchAll(/\s([a-zA-Z_:-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g)) {
        const value = raw.replace(/^["']|["']$/g, '');
        if (/^on/i.test(name)) {
          // Only the page's own static/client-id handlers may exist; none may carry the payload.
          assert.ok(['onclick', 'onchange'].includes(name.toLowerCase()), `${id}: unexpected ${name} in ${tag}`);
          assert.ok(!/alert\(1\)/.test(value), `${id}: payload inside ${name} in ${tag}`);
        }
        if (/^(href|src)$/i.test(name)) assert.ok(!/^\s*javascript:/i.test(value), `${id}: javascript: ${name} in ${tag}`);
      }
      assert.ok(!/\s(onerror|onload|onmouseover)\s*=/i.test(tag.replace(/"[^"]*"|'[^']*'/g, '""')), `${id}: injected handler in ${tag}`);
    }
  }
  // Not vacuous: the payload is shown as text, in escaped form (the pending requisitions are data this page still draws with innerHTML).
  const projectsHtml = written.filter((w) => w.id === 'reqPending' || w.id === 'portalRows').map((w) => w.html).join('');
  assert.ok(projectsHtml.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(projectsHtml.includes('&quot;&gt;&lt;svg onload=alert(1)&gt;'));
});

test('dashboard page: server ids travel in escaped data-* attributes, not inline handlers', () => {
  const { written } = runHostile();
  const portals = written.filter((w) => w.id === 'portalRows').map((w) => w.html).join('');
  assert.match(portals, /data-act="openPortalDetail" data-id="&lt;img/);
  const pending = written.filter((w) => w.id === 'reqPending').map((w) => w.html).join('');
  assert.match(pending, /data-review="approve" data-order="&lt;img/);
  const invites = written.filter((w) => w.id === 'ptInviteRows').map((w) => w.html).join('');
  assert.match(invites, /data-act="copyInviteLink" data-id="&lt;img/);
});

test('dashboard page: delegated click handler only dispatches allow-listed actions', () => {
  const env = makeContext();
  vm.runInContext(mainScript, env.ctx);
  assert.equal(env.clickHandlers.length, 1, 'one delegated click listener');
  env.calls.fetch.length = 0;
  const click = (matches) => env.clickHandlers[0]({ target: { closest: (sel) => matches[sel] || null } });
  click({ '[data-act]': { dataset: { act: 'alert', id: 'x' } } });
  click({ '[data-act]': { dataset: { act: 'constructor', id: 'x' } } });
  click({ '[data-act]': { dataset: { act: '__proto__', id: 'x' } } });
  click({ '[data-act]': { dataset: { act: 'reviewOrder', id: 'x' } } });
  click({ '[data-review]': { dataset: { review: 'eval', order: 'RDM-00001' } } });
  assert.equal(vm.runInContext('currentProject', env.ctx), null, 'nothing was dispatched');
  assert.equal(env.calls.fetch.length, 0);
  click({ '[data-act]': { dataset: { act: 'openOrderForm', id: 'PRJ-1' } } });
  assert.equal(vm.runInContext('currentProject', env.ctx), null, 'the order form is gone: clients do not place orders');
  assert.doesNotMatch(mainScript, /openOrderForm|confirmOrder|view-orderform|Confirm Purchase Order/);
  click({ '[data-review]': { dataset: { review: 'approve', order: 'RDM-00001' } } });
  assert.equal(env.calls.fetch.length, 1);
  assert.deepEqual(JSON.parse(env.calls.fetch[0].body), { action: 'approveOrder', orderNo: 'RDM-00001' });
  assert.equal(env.calls.alert, 0);
});

test('dashboard page: esc() escapes quotes and safeUrl() drops script and protocol-relative URLs', () => {
  const env = makeContext();
  vm.runInContext(mainScript, env.ctx);
  const esc = vm.runInContext('esc', env.ctx);
  const safeUrl = vm.runInContext('safeUrl', env.ctx);
  assert.equal(esc(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;');
  assert.equal(esc(null), '');
  for (const ok of ['/showcase/images/a.png', 'https://cdn.example/a.png', 'http://x/y', '/api/media?key=warehouse%2FP%2Fa.png', 'images/a.png']) {
    assert.equal(safeUrl(ok), ok);
  }
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' java\tscript:alert(1)', 'data:text/html,x', '//evil.example/a', '/\\evil.example/a', '\\\\evil', 'vbscript:x', '', null]) {
    assert.equal(safeUrl(bad), '', String(bad));
  }
});

test('dashboard page: M2 shell is closed in the UI', () => {
  assert.ok(!/startPortal\('REWARDS_STORE'\)/.test(html), 'no button starts REWARDS_STORE');
  const env = makeContext();
  vm.runInContext(mainScript, env.ctx);
  vm.runInContext('startPortal("REWARDS_STORE")', env.ctx);
  assert.equal(vm.runInContext('editingPortal', env.ctx), null, 'editor is not opened for M2');
  assert.match(env.elements.get('toast').textContent, /not available yet/);
});

test('dashboard page: source guard on innerHTML sites and inline handlers', () => {
  // Classification table lives in .agents/tasks/s0a-s1/s0a-notes.md. A new innerHTML site must be classified there.
  const sites = (html.match(/innerHTML\s*=/g) || []).length;
  // S3a: 22 -> 19, the three sites of the retired per-project Shortlist page (slMeta, slRows, slPicker) are gone.
  // close-legacy-gates: 19 -> 16 (the old Mockup page, the editable order lines and the order-form total are gone: mkMeta, mkRows, ofRows lines).
  // portal-redesign: 16 -> 13 (the project cards and the Projects and Past Projects lists moved to project-views.js, which builds DOM nodes only;
  // the new-project form and its start-picking prompt are gone).
  // purchase-orders-in-projects: 13 -> 11 (the Purchase Orders tab, orderRows and idInfo, is gone; orders are drawn by project-views.js as DOM nodes).
  // no-client-ordering: 11 -> 9 (the order confirm screen, ofMeta and ofRows, is gone).
  assert.equal(sites, 9, 'innerHTML assignments across the page (re-classify if this changes)');
  // Inline handlers built by concatenation may only embed client-generated values: order-line ids, loop indexes and fixed field names.
  const dynamic = [...mainScript.matchAll(/\son[a-z]+=\\?"([^"]*)"/g)].map((m) => m[1]).filter((v) => /\+|\$\{/.test(v));
  // close-legacy-gates: the editable order lines were the last inline handlers built by concatenation; none is left, and the loop below still
  // fails the moment one appears with anything but a client-generated value.
  for (const attr of dynamic) {
    const vars = [...attr.matchAll(/\+\s*([A-Za-z_.]+)\s*\+/g)].map((m) => m[1]).concat([...attr.matchAll(/\$\{([^}]+)\}/g)].map((m) => m[1]));
    for (const v of vars) assert.ok(['ln.id', 'i', 'field'].includes(v), `inline handler embeds ${v}: ${attr}`);
  }
});

test('dashboard page (S1): channel state buttons are built with the DOM API; errors and options use textContent only', () => {
  const env = makeContext();
  vm.runInContext(mainScript, env.ctx);
  const [a, b, c] = EVIL;
  env.ctx.__p = { id: a, status: 'TEST', type: 'OPEN_PORTAL' };
  env.written.length = 0;
  vm.runInContext('renderPortalState(__p)', env.ctx);
  const buttons = env.created.filter((e) => e.tag === 'button');
  assert.deepEqual(buttons.map((x) => x.textContent), ['Clear test data', 'Activate', 'Rotate link', 'Close channel']);
  assert.ok(buttons.every((x) => x.dataset.id === a), 'the id travels in a data attribute set through the DOM');
  assert.deepEqual(buttons.map((x) => x.dataset.act), ['clearTest', 'portalState', 'rotateLink', 'portalState']);
  assert.equal(env.written.length, 0, 'no innerHTML written for the state buttons');
  assert.match(env.elements.get('ptTestBar').textContent, /TEST/);

  env.ctx.__e = { message: a, code: 'MISSING_STOCK_ROWS', details: [{ name: b, colorName: c, size: a }] };
  vm.runInContext('showStateError(__e)', env.ctx);
  const err = env.elements.get('ptStateErr');
  assert.ok(err.textContent.includes(a) && err.textContent.includes('Missing a stock record'), 'shown as plain text');
  assert.equal(env.written.filter((w) => w.id === 'ptStateErr').length, 0, 'never through innerHTML');

  env.ctx.__c = [{ code: 'US', name: a }, { code: 'CA', name: b }];
  vm.runInContext('portalData.countries = __c; setupEditorFields({ type: "PERSONAL_LINK", requiresApproval: false, maxTotalOrders: 5, countries: ["US"] })', env.ctx);
  const opts = env.created.filter((e) => e.tag === 'option');
  assert.deepEqual(opts.map((o) => o.textContent), [a, b]);
  assert.deepEqual(opts.map((o) => o.selected), [true, false]);
  assert.equal(env.elements.get('ptCap').value, '5');
  assert.equal(env.written.filter((w) => w.id === 'ptCountries').length, 0);
  // M4: the approval switch is on and locked.
  vm.runInContext('setupEditorFields({ type: "OPEN_PORTAL", requiresApproval: false })', env.ctx);
  const box = env.elements.get('ptApproval');
  assert.equal(box.checked, true);
  assert.equal(box.disabled, true);
  vm.runInContext('setupEditorFields({ type: "PERSONAL_LINK", requiresApproval: false })', env.ctx);
  assert.equal(env.elements.get('ptApproval').checked, false);
  assert.equal(env.elements.get('ptApproval').disabled, false);
});

test('dashboard page (S1): the click handler only sends known target states for the open channel', () => {
  const env = makeContext();
  vm.runInContext(mainScript, env.ctx);
  vm.runInContext('activePortal = { id: "PT-1", status: "ACTIVE", type: "OPEN_PORTAL" }', env.ctx);
  const click = (dataset) => env.clickHandlers[0]({ target: { closest: (sel) => (sel === '[data-act]' ? { dataset } : null) } });
  env.calls.fetch.length = 0;
  click({ act: 'portalState', id: 'PT-1', to: 'DRAFT' });         // not an allowed target
  click({ act: 'portalState', id: 'PT-1', to: '<img>' });
  click({ act: 'portalState', id: 'PT-OTHER', to: 'PAUSED' });    // not the open channel
  click({ act: 'portalState', id: 'PT-1', to: undefined });
  assert.equal(env.calls.fetch.length, 0);
  click({ act: 'portalState', id: 'PT-1', to: 'PAUSED' });
  assert.equal(env.calls.fetch.length, 1);
  assert.deepEqual(JSON.parse(env.calls.fetch[0].body), { action: 'updatePortal', portalId: 'PT-1', status: 'PAUSED' });
  click({ act: 'clearTest', id: 'PT-OTHER' });
  assert.equal(env.calls.fetch.length, 1);
  click({ act: 'rotateLink', id: 'PT-1' });
  assert.deepEqual(JSON.parse(env.calls.fetch[1].body), { action: 'rotateOpenToken', portalId: 'PT-1' });
  assert.equal(env.calls.alert, 0);
  assert.ok(!/ptSlug|\?slug=/.test(html), 'the guessable slug link is gone from the page');
  assert.ok(!/togglePortalStatus/.test(html));
});
