// The public redemption page (S1): no prices, one request key per link, captcha widget only on demand,
// double-click guard, tracking views. There is no browser here, so the real page script runs in node:vm
// with a small recording DOM. Run: node --test tests/redeem-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../product-showcase/public/redeem/index.html', import.meta.url), 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('/api/public/redeem'));

function makePage({ search, responses }) {
  const els = new Map();
  const queries = new Map();
  const headScripts = [];
  const sessionData = new Map();
  const makeEl = (id) => {
    const classes = new Set(html.includes(`id="${id}" class="`) ? (html.match(new RegExp(`id="${id}" class="([^"]*)"`))?.[1] || '').split(/\s+/).filter(Boolean) : []);
    const listeners = {};
    const el = {
      id, value: '', textContent: '', disabled: false, href: '', dataset: {}, style: {}, max: '', listeners,
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
      addEventListener: (type, fn) => { listeners[type] = fn; },
      appendChild() {}, setAttribute() {}, remove() {},
    };
    let inner = '';
    Object.defineProperty(el, 'innerHTML', { get: () => inner, set: (v) => { inner = String(v); el.writes = (el.writes || 0) + 1; } });
    return el;
  };
  const get = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const fetchCalls = [];
  const sandbox = {
    document: {
      getElementById: get,
      querySelector: (sel) => {
        if (!queries.has(sel)) {
          const el = makeEl(sel);
          el.value = { '[data-color="0"]': 'blk', '[data-size="0"]': 'S' }[sel] ?? ''; // a <select> starts on its first option
          queries.set(sel, el);
        }
        return queries.get(sel);
      },
      createElement: () => makeEl('created'),
      head: { appendChild: (s) => headScripts.push(s) },
    },
    window: { scrollTo() {}, turnstile: null },
    location: { search, origin: 'https://app.example.com' },
    sessionStorage: { getItem: (k) => sessionData.get(k) ?? null, setItem: (k, v) => sessionData.set(k, String(v)), removeItem: (k) => sessionData.delete(k) },
    crypto, btoa, URLSearchParams, JSON, Promise, Number, String, Array, Object, Math, console,
    setTimeout: (fn) => { void fn; return 0; }, clearTimeout() {},
    fetch: (url, opts) => {
      fetchCalls.push({ url: String(url), method: opts?.method || 'GET', body: opts?.body ? JSON.parse(opts.body) : null });
      const next = responses.shift();
      if (!next) return new Promise(() => {});
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve({ ok: next.status < 400, status: next.status, json: async () => next.body });
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox);
  return { sandbox, get, queries, headScripts, sessionData, fetchCalls };
}
const settle = () => new Promise((r) => setImmediate(r));

const PAGE = {
  portal: { title: 'Holiday <b>gifts</b>', description: '', type: 'OPEN_PORTAL', test: false, requiresApproval: true },
  redeemed: false, recipient: null, captcha: null,
  countries: [{ code: 'US', name: 'United "States"' }, { code: 'X"><img src=x onerror=alert(1)>', name: 'Evil' }],
  products: [{
    id: 'p1', sku: 'HD-01', name: 'Hoodie', image: '', maxQty: 2,
    colors: [{ id: 'blk', name: 'Black' }], sizes: ['S', 'M'],
    variants: [
      { colorId: 'blk', colorName: 'Black', size: 'S', inStock: true, orderableMax: 2 },
      { colorId: 'blk', colorName: 'Black', size: 'M', inStock: false, orderableMax: 0 },
    ],
  }],
};
const OK_ORDER = { status: 201, body: { ok: true, orderNo: 'RDM-00001', approvalStatus: 'PENDING', trackToken: 'a'.repeat(32), message: 'Your request is submitted' } };
const OPEN = `?open=${'a'.repeat(48)}`;

async function fill(page, qty = '1') {
  page.get('fName').value = 'Alex'; page.get('fEmail').value = 'alex@example.com'; page.get('fPhone').value = '+1 555';
  page.get('fCountry').value = 'US'; page.get('fAddress1').value = '1 Main'; page.get('fCity').value = 'NYC';
  page.queries.get('[data-qty="0"]').value = qty;
  page.queries.get('[data-color="0"]').value = 'blk';
  page.queries.get('[data-size="0"]').value = 'S';
}
const submit = (page) => page.get('redeemForm').listeners.submit({ preventDefault() {} });

test('page: shows no prices or stock numbers; options and names are escaped; quantity is capped by orderableMax', async () => {
  const page = makePage({ search: OPEN, responses: [{ status: 200, body: PAGE }] });
  await settle();
  const markup = page.get('productList').innerHTML + page.get('fCountry').innerHTML;
  assert.doesNotMatch(markup, /\$\d|price|total/i);
  assert.doesNotMatch(page.get('summaryText').textContent + page.get('summaryTotal')?.textContent, /\$/);
  assert.ok(!html.includes('summaryTotal'), 'the price total element is gone');
  assert.doesNotMatch(markup, /<img src=x/, 'country codes are escaped in option values');
  assert.match(page.get('fCountry').innerHTML, /United &quot;States&quot;/);
  assert.equal(page.get('heroTitle').textContent, 'Holiday <b>gifts</b>', 'title is set as text, never as HTML');
  assert.match(page.get('stock-0').textContent, /In stock/);
  assert.doesNotMatch(page.get('stock-0').textContent, /\d/);
  assert.equal(page.queries.get('[data-qty="0"]').max, 2);
  assert.equal(page.get('content').classList.contains('hidden'), false);
  assert.equal(page.get('testBar').classList.contains('hidden'), true);
});

test('page: a TEST channel shows the banner', async () => {
  const page = makePage({ search: OPEN, responses: [{ status: 200, body: { ...PAGE, portal: { ...PAGE.portal, test: true } } }] });
  await settle();
  assert.equal(page.get('testBar').classList.contains('hidden'), false);
});

test('page: one request key per link, reused on retry, cleared after the server answered; double click sends once', async () => {
  const page = makePage({ search: OPEN, responses: [{ status: 200, body: PAGE }, { status: 500, body: { error: 'x' } }, OK_ORDER] });
  await settle();
  await fill(page);
  // Double click: the second submit while the first is in flight is ignored.
  const first = submit(page);
  const dup = submit(page);
  await Promise.all([first, dup]);
  const posts = () => page.fetchCalls.filter((c) => c.method === 'POST');
  assert.equal(posts().length, 1, 'the double click produced one request');
  const key1 = posts()[0].body.idemKey;
  assert.match(key1, /^[A-Za-z0-9_-]{16,64}$/);
  assert.ok(page.sessionData.has(`rdm-idem:${'a'.repeat(48)}`), 'a 500 keeps the key for the retry');
  await submit(page);
  assert.equal(posts().length, 2);
  assert.equal(posts()[1].body.idemKey, key1, 'the retry replays the same key');
  assert.equal(page.sessionData.size, 0, 'a final answer spends the key');
  assert.equal(posts()[0].body.open, 'a'.repeat(48));
  assert.equal(posts()[0].body.items[0].productId, 'p1');
  assert.equal(page.get('receiptOrder').textContent, 'RDM-00001');
  assert.equal(page.get('receipt').classList.contains('hidden'), false);
  assert.equal(page.get('receiptTrack').href, `/redeem/?track=${'a'.repeat(32)}`);
  assert.match(page.get('receiptTitle').textContent, /approval/);
});

test('page: a 409 is final too; a network failure keeps the key', async () => {
  const page = makePage({ search: OPEN, responses: [{ status: 200, body: PAGE }, new Error('offline'), { status: 409, body: { error: 'There is already an open request for this email address.', code: 'EMAIL_USED' } }] });
  await settle();
  await fill(page);
  await submit(page);
  assert.equal(page.sessionData.size, 1);
  await submit(page);
  assert.equal(page.sessionData.size, 0);
  assert.match(page.get('toast').textContent, /already an open request/);
  assert.equal(page.get('receipt').classList.contains('hidden'), true);
});

test('page: the captcha widget is requested only when the payload has captcha, and a token is required', async () => {
  const none = makePage({ search: OPEN, responses: [{ status: 200, body: PAGE }] });
  await settle();
  assert.equal(none.headScripts.length, 0, 'no Turnstile script without a captcha payload');
  assert.equal(none.get('captchaBox').classList.contains('hidden'), true);

  const page = makePage({ search: OPEN, responses: [{ status: 200, body: { ...PAGE, captcha: { siteKey: '1x00000000000000000000AA' } } }, OK_ORDER] });
  await settle();
  assert.equal(page.headScripts.length, 1);
  assert.match(page.headScripts[0].src, /^https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js\?render=explicit/);
  assert.equal(page.get('captchaBox').classList.contains('hidden'), false);
  await fill(page);
  await submit(page);
  assert.equal(page.fetchCalls.filter((c) => c.method === 'POST').length, 0, 'no token yet: nothing is sent');
  assert.match(page.get('toast').textContent, /verification/i);
  let rendered;
  page.sandbox.window.turnstile = { render: (sel, opts) => { rendered = { sel, opts }; return 7; }, reset() {} };
  page.sandbox.window.__onTurnstileLoad();
  assert.equal(rendered.opts.sitekey, '1x00000000000000000000AA');
  rendered.opts.callback('token-123');
  await submit(page);
  assert.equal(page.fetchCalls.find((c) => c.method === 'POST').body.captchaToken, 'token-123');
});

test('page: a redeemed personal link shows tracking status and no address; ?track= shows status only', async () => {
  const redeemed = { portal: PAGE.portal, redeemed: true, orderId: 'RDM-00007', recipientName: 'Jane',
    track: { label: 'Shipped', shipments: [{ carrier: 'DHL', trackingNo: 'JD01', trackingUrl: 'javascript:alert(1)', eta: '2026-12-01' }] } };
  const page = makePage({ search: `?token=${'b'.repeat(64)}`, responses: [{ status: 200, body: redeemed }] });
  await settle();
  assert.equal(page.get('redeemed').classList.contains('hidden'), false);
  assert.equal(page.get('redeemedOrder').textContent, 'RDM-00007');
  assert.equal(page.get('redeemedState').textContent, 'Shipped');
  assert.match(page.get('redeemedShip').textContent, /^$/, 'shipment lines are DOM nodes, not markup');

  const t = makePage({ search: `?track=${'c'.repeat(32)}`, responses: [{ status: 200, body: { orderNo: 'RDM-00009', label: 'Waiting for approval', isTest: true, shipments: [] } }] });
  await settle();
  assert.equal(t.fetchCalls[0].url, `/api/public/redeem?track=${'c'.repeat(32)}`);
  assert.equal(t.get('trackOrder').textContent, 'RDM-00009');
  assert.equal(t.get('trackState').textContent, 'Waiting for approval');
  assert.equal(t.get('tracking').classList.contains('hidden'), false);
  assert.equal(t.get('testBar').classList.contains('hidden'), false);
  assert.equal(t.get('content').classList.contains('hidden'), true, 'no order form in tracking mode');

  const bad = makePage({ search: '?slug=hrt-open-portal', responses: [] });
  await settle();
  assert.equal(bad.fetchCalls.length, 0, 'the old slug links are not even sent to the server');
  assert.match(bad.get('error').textContent, /valid gift link/);
});

test('page: source guards (no inline handlers fed by server values, no money formatting)', () => {
  assert.doesNotMatch(html, /onchange=|onclick=/);
  assert.doesNotMatch(html, /const money|\bmoney\(|tiers/);
  assert.doesNotMatch(html, /slug/i);
});
