// The public redemption page (personal links and open links): the real page script runs in node:vm against the tiny DOM of
// tests/helpers/tabs-dom-stub.mjs. Covers: several lines per product (two sizes of one shirt), Available / Out of stock only, read-only e-mail,
// optional phone for a personal link, deadline, privacy notice, field errors with focus, steps, one request key per link, captcha on demand,
// confirmation and tracking pages. Run: ~/.nvm/versions/node/v24.15.0/bin/node --test tests/redeem-page.test.mjs  Every name is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { allNodes, boot, buttonsWithText, click, fire, flush } from './helpers/tabs-dom-stub.mjs';
const html = readFileSync(new URL('../product-showcase/public/redeem/index.html', import.meta.url), 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('/api/public/redeem'));
const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();
const EVIL = '<img src=x onerror=alert(1)>';
/** The page skeleton: one element for every tag of the HTML that has an id (flat, which is all the script needs). */
function skeleton(doc) {
  const body = doc.body;
  for (const m of html.matchAll(/<(\w+)([^>]*\bid="([\w-]+)"[^>]*)>/g)) {
    if (m[1] === 'script') continue;
    const el = doc.createElement(m[1]);
    el.setAttribute('id', m[3]);
    el.className = (m[2].match(/\bclass="([^"]*)"/) || [])[1] || '';
    if (/\breadonly\b/.test(m[2])) el.readOnly = true;
    body.appendChild(el);
  }
}
function makePage({ search, responses, env = {} }) {
  const b = boot({ page: 'admin', files: [], globals: {} });
  skeleton(b.doc);
  const fetchCalls = [];
  const headScripts = [];
  const sessionData = new Map();
  const queue = [...responses];
  b.doc.head.appendChild = (s) => { headScripts.push(s); return s; };
  Object.assign(b.sandbox, {
    location: { search, origin: 'https://app.example.com' },
    sessionStorage: { getItem: (k) => sessionData.get(k) ?? null, setItem: (k, v) => sessionData.set(k, String(v)), removeItem: (k) => sessionData.delete(k) },
    crypto, btoa, scrollTo() {},
    fetch: (url, opts) => {
      fetchCalls.push({ url: String(url), method: opts?.method || 'GET', body: opts?.body ? JSON.parse(opts.body) : null });
      const next = queue.shift();
      if (!next) return new Promise(() => {});
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve({ ok: next.status < 400, status: next.status, headers: { get: (n) => (next.headers || {})[n] ?? null }, json: async () => next.body });
    },
    ...env,
  });
  b.sandbox.window.turnstile = null;
  vm.runInContext(script, b.sandbox, { filename: 'redeem/index.html' });
  const page = {
    ...b, headScripts, sessionData, fetchCalls, get: (id) => b.doc.getElementById(id),
    q: (sel) => b.doc.querySelector(sel),
    setVal: (id, v) => { page.get(id).value = v; },
    next: async () => { fire(page.get('redeemForm'), 'submit'); await flush(); },
  };
  return page;
}
const PRODUCT = {
  id: 'p1', sku: 'HD-01', name: `Hoodie ${EVIL}`, image: '', maxQty: 4,
  colors: [{ id: 'blk', name: 'Black' }], sizes: ['S', 'M', 'L'],
  variants: [
    { colorId: 'blk', colorName: 'Black', size: 'S', inStock: true, maxSelectable: 4 },
    { colorId: 'blk', colorName: 'Black', size: 'M', inStock: true, maxSelectable: 4 },
    { colorId: 'blk', colorName: 'Black', size: 'L', inStock: false, maxSelectable: 0 },
  ],
};
const COUNTRIES = [{ code: 'US', name: 'United "States"' }, { code: 'NL', name: 'Netherlands' }, { code: 'X"><img src=x onerror=alert(1)>', name: 'Evil' }];
const PERSONAL = {
  portal: { title: 'Spring <b>gifts</b>', description: 'Pick something nice', type: 'PERSONAL_LINK', test: false, requiresApproval: false, clientName: 'Example Corp <i>Ltd</i>', endsAt: '2099-01-31T23:59:59.999Z', maxUnitsPerPerson: 3 },
  redeemed: false, recipient: { name: 'Ann Person', email: 'ann@example.test' }, captcha: null, countries: COUNTRIES, products: [PRODUCT],
  privacy: { contactEmail: '' },
};
const OPEN_PAGE = { ...PERSONAL, portal: { ...PERSONAL.portal, type: 'OPEN_PORTAL', clientName: '', endsAt: null, maxUnitsPerPerson: null, requiresApproval: true }, recipient: null };
const OK_ORDER = { status: 201, body: { ok: true, orderNo: 'RDM-00001', approvalStatus: 'NOT_REQUIRED', trackToken: 'a'.repeat(32), message: 'Your order is submitted and will be prepared for dispatch.' } };
const WAITING = { status: 201, body: { ok: true, orderNo: 'RDM-00002', approvalStatus: 'PENDING', trackToken: 'b'.repeat(32), message: 'waiting' } };
const TOKEN = `?token=${'f'.repeat(64)}`;
const OPEN = `?open=${'a'.repeat(48)}`;
async function fillDelivery(page, over = {}) {
  const v = { fName: 'Ann Person', fPhone: '', fCountry: 'NL', fState: '', fAddress1: '1 Main Street', fAddress2: '', fCity: 'Amsterdam', fPostal: '1011', ...over };
  for (const [id, val] of Object.entries(v)) page.setVal(id, val);
}
async function chooseOne(page, { size = 'S', qty = '1' } = {}) {
  page.q('[data-size="0-0"]').value = size; fire(page.q('[data-size="0-0"]'), 'change');
  page.q('[data-qty="0-0"]').value = qty; fire(page.q('[data-qty="0-0"]'), 'input'); fire(page.q('[data-qty="0-0"]'), 'change');
}
// ---------------- the page itself ----------------
test('personal link: client name, deadline, read-only e-mail, optional phone, privacy notice without a contact line, all as text', async () => {
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }] });
  await flush();
  assert.equal(page.get('heroTitle').textContent, 'Example Corp <i>Ltd</i> sent you a gift', 'set as text, never as HTML');
  assert.match(page.get('heroDesc').textContent, /Spring <b>gifts<\/b>\. Pick something nice/);
  assert.match(text(page.get('heroDeadline')), /^Choose by 31 January/);
  assert.equal(page.get('heroDeadline').classList.contains('hidden'), false);
  assert.equal(page.get('fEmail').value, 'ann@example.test');
  assert.equal(page.get('fEmail').readOnly, true);
  assert.ok(page.get('fEmail').hasAttribute('readonly'));
  assert.equal(page.get('fName').value, 'Ann Person');
  assert.equal(page.get('phoneLabel').textContent, 'Phone (optional)');
  assert.match(page.get('emailHint').textContent, /go to this address/);
  assert.match(page.get('privacyText').textContent, /used only to send you this gift/);
  assert.match(page.get('privacyText').textContent, /Example Corp <i>Ltd<\/i>, Cyndi Global \(packing\) and the carrier/);
  assert.equal(page.get('privacyContact').classList.contains('hidden'), true, 'no contact line when the address is not configured');
  assert.equal(page.get('privacyContact').children.length, 0);
  assert.equal(page.get('content').classList.contains('hidden'), false);
  assert.equal(page.get('testBar').classList.contains('hidden'), true);
  assert.equal(allNodes(page.get('productList')).filter((n) => n.tag === 'img').length, 0, 'hostile names stay text');
  assert.ok(text(page.get('productList')).includes(EVIL));
  const opts = allNodes(page.get('fCountry')).filter((n) => n.tag === 'option');
  assert.deepEqual(opts.map((o) => o.getAttribute('value')), ['', 'US', 'NL', 'X"><img src=x onerror=alert(1)>']);
  assert.equal(page.get('stepTab0').className, 'on');
});
test('privacy contact line appears only when the server sends the configured address', async () => {
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: { ...PERSONAL, privacy: { contactEmail: 'privacy@example.test' } } }] });
  await flush();
  const box = page.get('privacyContact');
  assert.equal(box.classList.contains('hidden'), false);
  assert.match(text(box), /Questions or requests about your data: privacy@example\.test/);
  const link = allNodes(box).find((n) => n.tag === 'a');
  assert.equal(link.getAttribute('href'), 'mailto:privacy@example.test');
});
test('availability: only Available or Out of stock, no stock numbers, quantity limited by the configured cap', async () => {
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }] });
  await flush();
  const avail = () => text(page.q('[data-avail="0-0"]'));
  assert.equal(avail(), 'Available');
  page.q('[data-size="0-0"]').value = 'L'; fire(page.q('[data-size="0-0"]'), 'change');
  assert.equal(avail(), 'Out of stock');
  assert.equal(page.q('[data-qty="0-0"]').value, '0');
  assert.equal(page.q('[data-qty="0-0"]').max, 0);
  page.q('[data-size="0-0"]').value = 'M'; fire(page.q('[data-size="0-0"]'), 'change');
  assert.equal(page.q('[data-qty="0-0"]').max, 4, 'the configured limit, not the stock');
  const shown = text(page.get('productList'));
  assert.doesNotMatch(shown.replace(EVIL, '').replace(/HD-01|Max \d+ per person/g, ''), /\d/, 'no number except the quantity box: no stock count, no price');
  assert.doesNotMatch(shown, /\$|price|in stock \(/i);
  assert.ok(!html.includes('orderableMax'), 'the page no longer reads the old stock field');
});
test('everything out of stock: the person is told to contact the sender', async () => {
  const body = { ...PERSONAL, products: [{ ...PRODUCT, variants: PRODUCT.variants.map((v) => ({ ...v, inStock: false, maxSelectable: 0 })) }] };
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body }] });
  await flush();
  assert.match(text(page.q('[data-role="all-out"]')), /out of stock at the moment.*contact the person who sent you this link/);
});
test('two sizes of one shirt: a second line, three steps, phone left empty, one request with both lines', async () => {
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }, OK_ORDER] });
  await flush();
  await chooseOne(page, { size: 'S', qty: '1' });
  click(page.q('[data-add="0"]'));
  assert.ok(page.q('[data-line="0-1"]'), 'a second line for the same product');
  page.q('[data-size="0-1"]').value = 'M'; fire(page.q('[data-size="0-1"]'), 'change');
  page.q('[data-qty="0-1"]').value = '1'; fire(page.q('[data-qty="0-1"]'), 'input'); fire(page.q('[data-qty="0-1"]'), 'change');
  assert.equal(page.get('summaryText').textContent, '2 items selected');
  await page.next();
  assert.equal(page.get('stepDelivery').classList.contains('hidden'), false);
  assert.equal(page.get('stepChoose').classList.contains('hidden'), true);
  assert.equal(page.get('submitBtn').textContent, 'Review order');
  await fillDelivery(page, { fPhone: '' });
  await page.next();
  assert.equal(page.get('stepReview').classList.contains('hidden'), false);
  assert.equal(page.get('submitBtn').textContent, 'Place order');
  assert.equal(page.get('backBtn').textContent, 'Edit');
  assert.match(text(page.get('reviewItems')), /1 × Hoodie.*Black \/ S.*1 × Hoodie.*Black \/ M/);
  assert.match(page.get('reviewAddress').textContent, /Ann Person · 1 Main Street · Amsterdam, 1011 · Netherlands/);
  assert.equal(page.get('reviewEmail').textContent, 'ann@example.test');
  assert.equal(page.fetchCalls.filter((c) => c.method === 'POST').length, 0, 'nothing is sent before the last step');
  await page.next();
  const post = page.fetchCalls.find((c) => c.method === 'POST');
  assert.deepEqual(post.body.items, [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 1 }, { productId: 'p1', colorId: 'blk', size: 'M', qty: 1 }]);
  assert.equal(post.body.token, 'f'.repeat(64));
  assert.equal(post.body.shipping.phone, '', 'an empty phone is sent as is');
  assert.equal(post.body.contact.email, 'ann@example.test');
  assert.equal(page.get('receipt').classList.contains('hidden'), false);
  assert.equal(page.get('content').classList.contains('hidden'), true);
  assert.equal(page.get('receiptOrder').textContent, 'RDM-00001');
  assert.match(text(page.get('receiptItems')), /1 × Hoodie.*Black \/ S.*1 × Hoodie.*Black \/ M/);
  assert.equal(page.get('receiptTitle').textContent, 'Order submitted');
  assert.match(page.get('receiptNote').textContent, /e-mail you when it ships/);
  assert.equal(page.get('receiptTrack').href, `/redeem/?track=${'a'.repeat(32)}`);
});
test('the same variant on two lines is merged; Back and Edit go one step back; a removed line is gone', async () => {
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }, OK_ORDER] });
  await flush();
  await chooseOne(page, { size: 'S', qty: '1' });
  click(page.q('[data-add="0"]'));
  page.q('[data-qty="0-1"]').value = '1'; fire(page.q('[data-qty="0-1"]'), 'input'); fire(page.q('[data-qty="0-1"]'), 'change');
  assert.equal(page.get('summaryText').textContent, '2 items selected');
  click(page.q('[data-remove="0-1"]'));
  assert.equal(page.q('[data-line="0-1"]'), null);
  assert.equal(page.get('summaryText').textContent, '1 item selected');
  click(page.q('[data-add="0"]'));
  page.q('[data-qty="0-1"]').value = '2'; fire(page.q('[data-qty="0-1"]'), 'input'); fire(page.q('[data-qty="0-1"]'), 'change');
  await page.next();
  await fillDelivery(page);
  await page.next();
  click(page.get('backBtn')); await flush();
  assert.equal(page.get('stepDelivery').classList.contains('hidden'), false, 'Edit returns to the delivery step');
  click(page.get('backBtn')); await flush();
  assert.equal(page.get('stepChoose').classList.contains('hidden'), false);
  assert.equal(page.get('fCity').value, 'Amsterdam', 'the typed values are still there');
  await page.next(); await fillDelivery(page); await page.next(); await page.next();
  assert.deepEqual(page.fetchCalls.find((c) => c.method === 'POST').body.items, [{ productId: 'p1', colorId: 'blk', size: 'S', qty: 3 }], 'merged into one line of 3');
});
test('limits on the page: per product, in total, and out of stock; the first problem is shown and focused', async () => {
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }] });
  await flush();
  await page.next();
  assert.equal(page.get('chooseMsg').textContent, 'Choose at least one item.');
  assert.equal(page.get('stepChoose').classList.contains('hidden'), false, 'stays on step 1');
  assert.equal(page.doc.activeElement, page.q('[data-qty="0-0"]'), 'focus goes to the quantity');
  await chooseOne(page, { size: 'S', qty: '4' });
  await page.next();
  assert.match(page.get('chooseMsg').textContent, /at most 3 items in total|up to 3 item/);
  await chooseOne(page, { size: 'S', qty: '3' });
  await page.next();
  assert.equal(page.get('chooseMsg').textContent, '');
  assert.equal(page.get('stepDelivery').classList.contains('hidden'), false);
});
test('field errors: required fields are named, focus moves to the first one, the other values stay', async () => {
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }] });
  await flush();
  await chooseOne(page, { size: 'S', qty: '1' });
  await page.next();
  await fillDelivery(page, { fName: '', fCountry: 'US', fState: '', fAddress1: '', fCity: 'Springfield', fPostal: '' });
  await page.next();
  assert.equal(page.get('stepDelivery').classList.contains('hidden'), false, 'not on to the review');
  assert.equal(page.doc.activeElement, page.get('fName'), 'focus on the first invalid field');
  assert.equal(page.get('err-fName').textContent, 'Full name is required.');
  assert.equal(page.get('err-fState').textContent, 'State / province is required.');
  assert.equal(page.get('err-fAddress1').textContent, 'Street address is required.');
  assert.equal(page.get('err-fPostal').textContent, 'Postal code is required.');
  assert.equal(page.get('err-fPhone').textContent, '', 'the phone is optional for a personal link');
  assert.equal(page.get('err-fEmail').textContent, '', 'the e-mail is read-only and never an error');
  assert.ok(page.get('row-fName').classList.contains('bad'));
  assert.equal(page.get('fCity').value, 'Springfield', 'what was typed stays');
  assert.match(page.get('toast').textContent, /highlighted fields/);
  page.setVal('fName', 'Ann Person'); page.setVal('fAddress1', '9 Elm'); page.setVal('fState', 'CA'); page.setVal('fPostal', '90001');
  await page.next();
  assert.equal(page.get('stepReview').classList.contains('hidden'), false);
  assert.equal(page.get('err-fName').textContent, '', 'the message is cleared once fixed');
  assert.ok(!page.get('row-fName').classList.contains('bad'));
  page.get('fCountry').value = 'US'; fire(page.get('fCountry'), 'change');
  assert.equal(page.get('stateLabel').textContent, 'State / province *');
  page.get('fCountry').value = 'NL'; fire(page.get('fCountry'), 'change');
  assert.equal(page.get('stateLabel').textContent, 'State / province');
});
test('open link: the phone and the e-mail stay required and editable (unchanged behaviour)', async () => {
  const page = makePage({ search: OPEN, responses: [{ status: 200, body: OPEN_PAGE }] });
  await flush();
  assert.equal(page.get('fEmail').readOnly, undefined);
  assert.notEqual(page.get('phoneLabel').textContent, 'Phone (optional)', 'the label keeps its required wording');
  assert.equal(page.get('heroTitle').textContent, 'Spring <b>gifts</b>');
  assert.equal(page.get('heroDeadline').classList.contains('hidden'), true);
  await chooseOne(page, { size: 'S', qty: '1' });
  await page.next();
  await fillDelivery(page, { fPhone: '' });
  page.setVal('fEmail', 'not-an-address');
  await page.next();
  assert.equal(page.doc.activeElement, page.get('fEmail'));
  assert.equal(page.get('err-fEmail').textContent, 'Enter a valid e-mail address.');
  assert.equal(page.get('err-fPhone').textContent, 'Phone is required.');
});
// ---------------- request key, double click, captcha ----------------
async function toReview(page) {
  await chooseOne(page, { size: 'S', qty: '1' });
  await page.next();
  await fillDelivery(page, { fPhone: '+31 20 555 0100' });
  if (!page.get('fEmail').value) page.setVal('fEmail', 'alex@example.test');
  await page.next();
}
test('one request key per link, reused on retry, cleared after the server answered; a double click sends once', async () => {
  const page = makePage({ search: OPEN, responses: [{ status: 200, body: OPEN_PAGE }, { status: 500, body: { error: 'x' } }, OK_ORDER] });
  await flush();
  await toReview(page);
  fire(page.get('redeemForm'), 'submit');
  fire(page.get('redeemForm'), 'submit');
  await flush();
  const posts = () => page.fetchCalls.filter((c) => c.method === 'POST');
  assert.equal(posts().length, 1, 'the double click produced one request');
  const key1 = posts()[0].body.idemKey;
  assert.match(key1, /^[A-Za-z0-9_-]{16,64}$/);
  assert.ok(page.sessionData.has(`rdm-idem:${'a'.repeat(48)}`), 'a 500 keeps the key for the retry');
  assert.equal(page.get('submitBtn').disabled, false);
  assert.equal(page.get('receipt').classList.contains('hidden'), true);
  await page.next();
  assert.equal(posts().length, 2);
  assert.equal(posts()[1].body.idemKey, key1, 'the retry replays the same key');
  assert.equal(page.sessionData.size, 0, 'a final answer spends the key');
  assert.equal(posts()[0].body.open, 'a'.repeat(48));
  assert.equal(page.get('receiptOrder').textContent, 'RDM-00001');
});
test('a request that waits for approval says so; a 409 is final; a network failure keeps the key', async () => {
  const waiting = makePage({ search: OPEN, responses: [{ status: 200, body: OPEN_PAGE }, WAITING] });
  await flush();
  await toReview(waiting);
  await waiting.next();
  assert.equal(waiting.get('receiptTitle').textContent, 'Request submitted for approval');
  assert.match(waiting.get('receiptText').textContent, /waiting for approval/);
  const page = makePage({ search: OPEN, responses: [{ status: 200, body: OPEN_PAGE }, new Error('offline'), { status: 409, body: { error: 'There is already an open request for this email address.', code: 'EMAIL_USED' } }] });
  await flush();
  await toReview(page);
  await page.next();
  assert.equal(page.sessionData.size, 1);
  await page.next();
  assert.equal(page.sessionData.size, 0);
  assert.match(page.get('toast').textContent, /already an open request/);
  assert.equal(page.get('receipt').classList.contains('hidden'), true);
});
test('the captcha widget is requested only when the payload has captcha, and a token is required', async () => {
  const none = makePage({ search: OPEN, responses: [{ status: 200, body: OPEN_PAGE }] });
  await flush();
  assert.equal(none.headScripts.length, 0, 'no Turnstile script without a captcha payload');
  assert.equal(none.get('captchaBox').classList.contains('hidden'), true);
  const page = makePage({ search: OPEN, responses: [{ status: 200, body: { ...OPEN_PAGE, captcha: { siteKey: '1x00000000000000000000AA' } } }, OK_ORDER] });
  await flush();
  assert.equal(page.headScripts.length, 1);
  assert.match(page.headScripts[0].src, /^https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js\?render=explicit/);
  assert.equal(page.get('captchaBox').classList.contains('hidden'), false);
  await toReview(page);
  await page.next();
  assert.equal(page.fetchCalls.filter((c) => c.method === 'POST').length, 0, 'no token yet: nothing is sent');
  assert.match(page.get('toast').textContent, /verification/i);
  let rendered;
  page.sandbox.window.turnstile = { render: (sel, opts) => { rendered = { sel, opts }; return 7; }, reset() {} };
  page.sandbox.window.__onTurnstileLoad();
  assert.equal(rendered.opts.sitekey, '1x00000000000000000000AA');
  rendered.opts.callback('token-123');
  await page.next();
  assert.equal(page.fetchCalls.find((c) => c.method === 'POST').body.captchaToken, 'token-123');
});
// ---------------- errors, redeemed, tracking ----------------
test('errors: a revoked or ended link, a rate limit with the wait, an unknown link; the form is not shown', async () => {
  const ended = makePage({ search: TOKEN, responses: [{ status: 410, body: { error: 'This offer has ended.', code: 'ENDED' } }] });
  await flush();
  assert.equal(ended.get('error').textContent, 'This offer has ended.');
  assert.equal(ended.get('error').classList.contains('hidden'), false);
  assert.equal(ended.get('content').classList.contains('hidden'), true);
  assert.equal(ended.doc.activeElement, ended.get('error'), 'the message is focused for screen readers');
  const revoked = makePage({ search: TOKEN, responses: [{ status: 410, body: { error: 'This link is no longer valid. Please ask the person who sent it to you.', code: 'REVOKED' } }] });
  await flush();
  assert.match(revoked.get('error').textContent, /no longer valid/);
  const busy = makePage({ search: TOKEN, responses: [{ status: 429, headers: { 'Retry-After': '600' }, body: { error: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' } }] });
  await flush();
  assert.equal(busy.get('error').textContent, 'Too many requests. Please try again in 10 minutes.');
  const bad = makePage({ search: '?slug=hrt-open-portal', responses: [] });
  await flush();
  assert.equal(bad.fetchCalls.length, 0, 'the old slug links are not even sent to the server');
  assert.match(bad.get('error').textContent, /valid gift link/);
});
test('a redeemed personal link shows a status timeline and no address; ?track= shows the same timeline', async () => {
  const redeemed = { portal: PERSONAL.portal, redeemed: true, orderId: 'RDM-00007', recipientName: 'Jane',
    track: { state: 'shipped', label: 'Shipped', shipments: [{ carrier: 'DHL', trackingNo: 'JD01', trackingUrl: 'javascript:alert(1)', eta: '2026-12-01' }, { carrier: 'UPS', trackingNo: 'Z9', trackingUrl: 'https://track.example.test/Z9', eta: '' }] } };
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: redeemed }] });
  await flush();
  assert.equal(page.get('redeemed').classList.contains('hidden'), false);
  assert.equal(page.get('redeemedOrder').textContent, 'RDM-00007');
  assert.equal(page.get('redeemedText').textContent, 'Your order was already submitted by Jane.');
  const items = page.get('redeemedTimeline').querySelectorAll('li');
  assert.deepEqual(items.map((li) => li.className), ['done', 'done', 'now', '']);
  assert.match(text(items[2]), /Shipped.*DHL · JD01 · ETA 2026-12-01.*UPS · Z9/);
  const links = allNodes(items[2]).filter((n) => n.tag === 'a');
  assert.deepEqual(links.map((a) => a.getAttribute('href')), ['https://track.example.test/Z9'], 'a javascript: link is not a link');
  const t = makePage({ search: `?track=${'c'.repeat(32)}`, responses: [{ status: 200, body: { orderNo: 'RDM-00009', state: 'awaiting_approval', label: 'Waiting for approval', isTest: true, shipments: [] } }] });
  await flush();
  assert.equal(t.fetchCalls[0].url, `/api/public/redeem?track=${'c'.repeat(32)}`);
  assert.equal(t.get('trackOrder').textContent, 'RDM-00009');
  assert.deepEqual(t.get('trackTimeline').querySelectorAll('li').map((li) => text(li)), ['Order received', 'Waiting for approval', 'Shipped']);
  assert.equal(t.get('tracking').classList.contains('hidden'), false);
  assert.equal(t.get('testBar').classList.contains('hidden'), false);
  assert.equal(t.get('content').classList.contains('hidden'), true, 'no order form in tracking mode');
  const done = makePage({ search: `?track=${'d'.repeat(32)}`, responses: [{ status: 200, body: { orderNo: 'RDM-00010', state: 'delivered', shipments: [] } }] });
  await flush();
  assert.deepEqual(done.get('trackTimeline').querySelectorAll('li').map((li) => li.className), ['done', 'done', 'done', 'now']);
  const no = makePage({ search: `?track=${'e'.repeat(32)}`, responses: [{ status: 200, body: { orderNo: 'RDM-00011', state: 'rejected', shipments: [] } }] });
  await flush();
  assert.deepEqual(no.get('trackTimeline').querySelectorAll('li').map((li) => text(li)), ['Order received', 'Not approved']);
});
test('source guards: no innerHTML or inline handlers, no money or stock fields, no old slug links, strings in one object', () => {
  const code = script;
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(code), 'server values are only ever written as text');
  assert.doesNotMatch(html, /onchange=|onclick=|oninput=|onsubmit=/);
  assert.doesNotMatch(html, /const money|\bmoney\(|tiers|orderableMax/);
  assert.doesNotMatch(html, /slug/i);
  assert.match(code, /const T=\{/);
  assert.match(html, /<meta name="viewport"/);
  assert.match(html, /<title>Your gift \| Cyndi Global<\/title>/);
});
