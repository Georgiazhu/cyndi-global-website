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
    { colorId: 'blk', colorName: 'Black', size: 'S' },
    { colorId: 'blk', colorName: 'Black', size: 'M' },
    { colorId: 'blk', colorName: 'Black', size: 'L' },
  ],
};
const COUNTRIES = [{ code: 'US', name: 'United "States"' }, { code: 'NL', name: 'Netherlands' }, { code: 'X"><img src=x onerror=alert(1)>', name: 'Evil' }];
const PERSONAL = {
  portal: { title: 'Spring <b>gifts</b>', description: 'Pick something nice', type: 'PERSONAL_LINK', requiresApproval: false, clientName: 'Example Corp <i>Ltd</i>', endsAt: '2099-01-31T23:59:59.999Z', maxUnitsPerPerson: 3 },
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
  assert.equal(page.get('heroTitle').textContent, 'Gift from Example Corp <i>Ltd</i>', 'set as text, never as HTML');
  assert.equal(page.get('heroCampaign').textContent, 'Spring <b>gifts</b>');
  assert.match(page.get('heroDesc').textContent, /Pick something nice/);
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
  assert.equal(page.get('previewBar').classList.contains('hidden'), true, 'no preview banner on a real link');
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
test('no availability anywhere on the recipient page: no markers, no sold-out state, quantity limited only by the campaign rules', async () => {
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }] });
  await flush();
  assert.equal(page.q('[data-avail]'), null);
  assert.equal(page.q('[data-role="all-out"]'), null);
  page.q('[data-size="0-0"]').value = 'L'; fire(page.q('[data-size="0-0"]'), 'change');
  assert.equal(page.q('[data-qty="0-0"]').max, 3, 'the smaller of the product maximum (4) and the per-person limit (3)');
  const shown = text(page.get('productList'));
  assert.doesNotMatch(shown, /available|out of stock|sold out|in stock|\$|price/i);
  for (const word of ['orderableMax', 'inStock', 'maxSelectable', 'Out of stock', 'data-avail']) assert.ok(!html.includes(word), word);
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
  assert.equal(page.q('[data-qty="0-0"]').value, '3', 'the box is held at the campaign limit');
  click(page.q('[data-add="0"]'));
  page.q('[data-size="0-1"]').value = 'M'; fire(page.q('[data-size="0-1"]'), 'change');
  page.q('[data-qty="0-1"]').value = '1'; fire(page.q('[data-qty="0-1"]'), 'input'); fire(page.q('[data-qty="0-1"]'), 'change');
  await page.next();
  assert.match(page.get('chooseMsg').textContent, /at most 3 items in total|up to 3 item/);
  click(page.q('[data-remove="0-1"]'));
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
test('text limits: the delivery inputs carry the server limits as maxlength; a value over a limit is named next to its field and goes nowhere', async () => {
  const limits = { vName: 120, vEmail: 254, fName: 120, fEmail: 254, fPhone: 40, fState: 80, fAddress1: 200, fAddress2: 200, fCity: 120, fPostal: 40 };
  for (const [id, max] of Object.entries(limits)) {
    assert.match(html, new RegExp(`id="${id}"[^>]*maxlength="${max}"`), `${id} maxlength ${max}`);
  }
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }] });
  await flush();
  await chooseOne(page, { size: 'S', qty: '1' });
  await page.next();
  await fillDelivery(page, { fName: 'Ann Person', fCountry: 'US', fState: 'CA', fAddress1: 'a'.repeat(201), fCity: 'c'.repeat(121), fPostal: '90001' });
  await page.next();
  assert.equal(page.get('stepDelivery').classList.contains('hidden'), false, 'not on to the review');
  assert.equal(page.get('err-fAddress1').textContent, 'Address line 1: at most 200 characters (you entered 201).');
  assert.equal(page.get('err-fCity').textContent, 'City: at most 120 characters (you entered 121).');
  assert.equal(page.get('err-fName').textContent, '');
  assert.equal(page.doc.activeElement, page.get('fAddress1'));
});
// ---------------- Public link mode ----------------
const SITE_KEY = '1x00000000000000000000AA';
const PUB_PAGE = {
  ...PERSONAL, portal: { ...PERSONAL.portal, type: 'OPEN_PORTAL', clientName: '', endsAt: '2099-01-31T23:59:59.999Z', maxUnitsPerPerson: null, requiresApproval: true,
    maxUnitsPerOrder: 5, holdDays: 7, note: 'Please choose one size <b>only</b>' },
  recipient: null, captcha: { siteKey: SITE_KEY }, captchaUnavailable: false, emailCheck: true,
  // A Public link payload has no availability of any kind.
  products: [{ ...PRODUCT, variants: PRODUCT.variants.map(({ colorId, colorName, size }) => ({ colorId, colorName, size })) }],
};
const SENT = { status: 200, body: { ok: true, resendAfter: 60 } };
const VERIFIED = { status: 200, body: { ok: true, ticket: `EC-${'a'.repeat(24)}.${'b'.repeat(48)}`, expiresInMinutes: 60 } };
const posted = (page) => page.fetchCalls.filter((c) => c.method === 'POST').map((c) => c.body);
function makePublic(responses, search = OPEN) {
  const page = makePage({ search, responses: [{ status: 200, body: PUB_PAGE }, ...responses] });
  return page;
}
function solveCaptcha(page, token = 'tok-1') {
  let cb;
  page.sandbox.window.turnstile = { render: (sel, opts) => { cb = opts.callback; return 3; }, reset() { cb = null; } };
  page.sandbox.window.__onTurnstileLoad();
  cb(token);
}
async function checkEmail(page, { email = 'alex@example.test', code = '123456' } = {}) {
  solveCaptcha(page);
  page.setVal('vName', 'Alex Person'); page.setVal('vEmail', email);
  await page.next();
  page.setVal('vCode', code);
  await page.next();
}
test('public link: intro shows the deadline, the note and the limits as text; the e-mail step comes first; four steps', async () => {
  const page = makePublic([]);
  await flush();
  assert.equal(page.get('heroNote').textContent, 'Please choose one size <b>only</b>');
  assert.equal(page.get('heroDeadline').classList.contains('hidden'), false);
  assert.match(page.get('limitNote').textContent, /Up to 5 items per request\. .* within 7 days is released/);
  assert.equal(page.get('stepVerify').classList.contains('hidden'), false);
  assert.equal(page.get('stepChoose').classList.contains('hidden'), true);
  assert.deepEqual(['stepTab0', 'stepTab1', 'stepTab2', 'stepTab3', 'stepTab4'].map((id) => page.get(id).textContent), ['1 Verify e-mail', '2 Choose items', '3 Details', '4 Review', '5 Done']);
  assert.equal(page.get('submitBtn').textContent, 'Send code');
  assert.equal(page.get('backBtn').classList.contains('hidden'), true);
  assert.equal(page.headScripts.length, 1, 'the captcha is loaded for the code step');
  assert.equal(page.get('captchaBox').classList.contains('hidden'), false);
  assert.doesNotMatch(JSON.stringify(PUB_PAGE), /"(\w*stock\w*|avail\w*|maxSelectable|soldOut)"\s*:/i);
});
test('public link: no code is sent without a name, a valid e-mail and a solved captcha', async () => {
  const page = makePublic([SENT]);
  await flush();
  await page.next();
  assert.equal(page.get('err-vName').textContent, 'Full name is required.');
  assert.equal(page.doc.activeElement, page.get('vName'));
  page.setVal('vName', 'Alex'); page.setVal('vEmail', 'nope');
  await page.next();
  assert.equal(page.get('err-vEmail').textContent, 'Enter a valid e-mail address.');
  page.setVal('vEmail', 'alex@example.test');
  await page.next();
  assert.match(page.get('toast').textContent, /verification/i);
  assert.equal(posted(page).length, 0, 'nothing is sent');
});
test('public link: send code, resend timer, check code, then the products; the e-mail is locked and the captcha is gone', async () => {
  const page = makePublic([SENT, VERIFIED]);
  await flush();
  solveCaptcha(page);
  page.setVal('vName', 'Alex Person'); page.setVal('vEmail', 'alex@example.test');
  await page.next();
  assert.deepEqual(posted(page)[0], { action: 'sendCode', open: 'a'.repeat(48), email: 'alex@example.test', captchaToken: 'tok-1' });
  assert.equal(page.get('row-vCode').classList.contains('hidden'), false);
  assert.equal(page.get('vEmail').readOnly, true);
  assert.match(page.get('verifyMsg').textContent, /code is on its way/);
  assert.equal(page.get('resendBtn').disabled, true);
  assert.match(page.get('resendBtn').textContent, /^New code in \d+ s$/);
  assert.equal(page.get('submitBtn').textContent, 'Check code');
  page.setVal('vCode', '12ab');
  await page.next();
  assert.equal(page.get('err-vCode').textContent, 'Enter the 6-digit code.');
  assert.equal(posted(page).length, 1);
  page.setVal('vCode', '123456');
  await page.next();
  assert.deepEqual(posted(page)[1], { action: 'verifyCode', open: 'a'.repeat(48), email: 'alex@example.test', code: '123456' });
  assert.equal(page.get('stepChoose').classList.contains('hidden'), false);
  assert.equal(page.get('captchaBox').classList.contains('hidden'), true);
  assert.equal(page.get('fEmail').value, 'alex@example.test');
  assert.equal(page.get('fEmail').readOnly, true);
  assert.equal(page.get('fName').value, 'Alex Person');
  assert.equal(page.get('backBtn').classList.contains('hidden'), true, 'no way back into the finished check');
});
test('public link: a wrong code shows the generic server message and keeps the page on the code step', async () => {
  const page = makePublic([SENT, { status: 400, body: { error: 'That code is not valid or has expired. Please request a new one.', code: 'CODE_INVALID' } }]);
  await flush();
  await checkEmail(page);
  assert.equal(page.get('err-vCode').textContent, 'That code is not valid or has expired. Please request a new one.');
  assert.equal(page.get('stepVerify').classList.contains('hidden'), false);
  assert.equal(page.get('stepChoose').classList.contains('hidden'), true);
});
test('public link: rate limit and mail failure are shown; another e-mail can be used after the code was sent', async () => {
  const limited = makePublic([{ status: 429, headers: { 'Retry-After': '1800' }, body: { error: 'Too many codes were requested. Please try again later.', code: 'RATE_LIMITED' } }]);
  await flush();
  solveCaptcha(limited);
  limited.setVal('vName', 'Alex'); limited.setVal('vEmail', 'alex@example.test');
  await limited.next();
  assert.equal(limited.get('toast').textContent, 'Too many requests. Please try again in 30 minutes.');
  assert.equal(limited.get('row-vCode').classList.contains('hidden'), true);
  const page = makePublic([SENT]);
  await flush();
  solveCaptcha(page);
  page.setVal('vName', 'Alex'); page.setVal('vEmail', 'alex@example.test');
  await page.next();
  click(page.get('changeEmailBtn'));
  assert.equal(page.get('vEmail').readOnly, false);
  assert.equal(page.get('row-vCode').classList.contains('hidden'), true);
  assert.equal(page.get('submitBtn').textContent, 'Send code');
});
test('public link: delivery has an optional phone, a required postal code only where the country uses one, and a locked e-mail', async () => {
  const page = makePublic([SENT, VERIFIED]);
  await flush();
  await checkEmail(page);
  assert.equal(page.get('phoneLabel').textContent, 'Phone (optional)');
  await chooseOne(page, { size: 'S', qty: '1' });
  await page.next();
  await fillDelivery(page, { fPhone: '', fCountry: 'US', fState: 'NY', fPostal: '' });
  await page.next();
  assert.equal(page.get('err-fPostal').textContent, 'Postal code is required.');
  assert.equal(page.get('err-fPhone').textContent, '');
  assert.equal(page.get('err-fEmail').textContent, '');
  page.get('fCountry').value = 'X"><img src=x onerror=alert(1)>';
  await fillDelivery(page, { fCountry: 'X"><img src=x onerror=alert(1)>', fPostal: '' });
  await page.next();
  assert.equal(page.get('stepReview').classList.contains('hidden'), false);
});
test('public link: the per-order limit is enforced on the page and no stock numbers are drawn', async () => {
  const free = { ...PUB_PAGE.products[0], maxQty: null };
  const page = makePage({ search: OPEN, responses: [{ status: 200, body: { ...PUB_PAGE, products: [free] } }, SENT, VERIFIED] });
  await flush();
  await checkEmail(page);
  await chooseOne(page, { size: 'S', qty: '4' });
  page.q('[data-size="0-0"]').value = 'L'; fire(page.q('[data-size="0-0"]'), 'change');
  const drawn = text(page.get('productList'));
  assert.equal(page.q('[data-avail]'), null, 'no availability marker in Public link mode');
  assert.doesNotMatch(drawn, /available|out of stock|sold out|in stock|\bleft\b/i);
  assert.equal(page.q('[data-role="all-out"]'), null);
  assert.equal(page.get('productList').querySelectorAll('[data-pill]').length, 3, 'every size is a pill');
  page.q('[data-size="0-0"]').value = 'S'; fire(page.q('[data-size="0-0"]'), 'change');
  page.q('[data-qty="0-0"]').value = '4'; fire(page.q('[data-qty="0-0"]'), 'input'); fire(page.q('[data-qty="0-0"]'), 'change');
  const second = page.q('[data-add="0"]');
  click(second);
  page.q('[data-size="0-1"]').value = 'M'; fire(page.q('[data-size="0-1"]'), 'change');
  page.q('[data-qty="0-1"]').value = '2'; fire(page.q('[data-qty="0-1"]'), 'input'); fire(page.q('[data-qty="0-1"]'), 'change');
  await page.next();
  assert.equal(page.get('chooseMsg').textContent, 'You can choose up to 5 items in total.');
  assert.equal(page.get('stepChoose').classList.contains('hidden'), false);
});
async function placePublic(page) {
  await checkEmail(page);
  await chooseOne(page, { size: 'S', qty: '1' });
  await page.next();
  await fillDelivery(page, { fPhone: '' });
  await page.next();
  await page.next();
}
test('public link: a shortage found at submit shows the friendly answer without numbers and keeps the person\'s choices', async () => {
  const msg = 'Some items are not available right now. Please review your choice.';
  const page = makePublic([SENT, VERIFIED, { status: 409, body: { error: msg, code: 'UNAVAILABLE', shortages: [{ name: 'Hoodie', colorName: 'Black', size: 'S' }] } }]);
  await flush();
  await placePublic(page);
  assert.equal(page.get('toast').textContent, msg);
  assert.doesNotMatch(page.get('toast').textContent, /\d/);
  assert.equal(page.get('receipt').classList.contains('hidden'), true);
  assert.equal(page.get('stepReview').classList.contains('hidden'), false, 'the form stays as it was');
  assert.notEqual(page.get('fAddress1').value, '', 'the delivery fields keep their values');
});
test('public link: submit carries the ticket and no captcha token; the confirmation offers Cancel only while waiting, with two clicks', async () => {
  const page = makePublic([SENT, VERIFIED, WAITING, { status: 200, body: { ok: true, state: 'cancelled' } }]);
  await flush();
  await placePublic(page);
  const submit = posted(page)[2];
  assert.equal(submit.ticket, VERIFIED.body.ticket);
  assert.equal(submit.captchaToken, undefined);
  assert.equal(submit.open, 'a'.repeat(48));
  assert.equal(submit.contact.email, 'alex@example.test');
  assert.equal(submit.shipping.phone, '');
  assert.equal(page.get('receipt').classList.contains('hidden'), false);
  const btn = page.get('receiptCancel');
  assert.equal(btn.classList.contains('hidden'), false);
  assert.equal(btn.textContent, 'Cancel my request');
  click(btn);
  assert.equal(btn.textContent, 'Yes, cancel my request');
  assert.equal(posted(page).length, 3, 'the first click only asks');
  click(btn);
  await flush();
  assert.deepEqual(posted(page)[3], { action: 'cancel', track: 'b'.repeat(32) });
  assert.equal(page.get('receiptMsg').textContent, 'Your request was cancelled.');
  assert.equal(page.get('receiptTitle').textContent, 'Request cancelled');
  assert.equal(btn.classList.contains('hidden'), true);
});
test('public link: an approved request has no cancel button; a refused cancel shows the server message', async () => {
  const approved = makePublic([SENT, VERIFIED, { status: 201, body: { ...WAITING.body, approvalStatus: 'NOT_REQUIRED' } }]);
  await flush();
  await placePublic(approved);
  assert.equal(approved.get('receiptCancel').classList.contains('hidden'), true);
  const late = makePublic([SENT, VERIFIED, WAITING, { status: 409, body: { error: 'This request can no longer be cancelled here. Please contact the person who shared the link.', code: 'NOT_PENDING' } }]);
  await flush();
  await placePublic(late);
  click(late.get('receiptCancel')); click(late.get('receiptCancel'));
  await flush();
  assert.match(late.get('receiptMsg').textContent, /no longer be cancelled/);
  assert.equal(late.get('receiptCancel').classList.contains('hidden'), true);
});
test('public link: an expired ticket sends the person back to the e-mail step', async () => {
  const page = makePublic([SENT, VERIFIED, { status: 403, body: { error: 'Please verify your e-mail address first.', code: 'TICKET_INVALID' } }]);
  await flush();
  await placePublic(page);
  assert.equal(page.get('stepVerify').classList.contains('hidden'), false);
  assert.equal(page.get('receipt').classList.contains('hidden'), true);
  assert.equal(page.get('vEmail').readOnly, false);
  assert.equal(page.get('submitBtn').textContent, 'Send code');
});
test('public link: status page shows Cancel only while waiting and redraws the timeline; expired and cancelled are shown', async () => {
  const waiting = makePage({ search: `?track=${'c'.repeat(32)}`, responses: [{ status: 200, body: { orderNo: 'RDM-00020', state: 'awaiting_approval', canCancel: true, shipments: [] } }, { status: 200, body: { ok: true } }] });
  await flush();
  const btn = waiting.get('trackCancel');
  assert.equal(btn.classList.contains('hidden'), false);
  click(btn); click(btn);
  await flush();
  assert.deepEqual(posted(waiting)[0], { action: 'cancel', track: 'c'.repeat(32) });
  assert.deepEqual(waiting.get('trackTimeline').querySelectorAll('li').map((li) => text(li)), ['Order received', 'Cancelled']);
  assert.equal(btn.classList.contains('hidden'), true);
  for (const [state, last] of [['preparing', null], ['expired', 'Expired'], ['cancelled', 'Cancelled'], ['rejected', 'Not approved']]) {
    const t = makePage({ search: `?track=${'d'.repeat(32)}`, responses: [{ status: 200, body: { orderNo: 'RDM-00021', state, canCancel: false, shipments: [] } }] });
    await flush();
    assert.equal(t.get('trackCancel').classList.contains('hidden'), true, state);
    if (last) assert.equal(text(t.get('trackTimeline').querySelectorAll('li').pop()), last);
  }
});
test('public link: a campaign whose captcha is not configured shows a friendly page and no form', async () => {
  const page = makePage({ search: OPEN, responses: [{ status: 200, body: { ...PUB_PAGE, captcha: null, captchaUnavailable: true } }] });
  await flush();
  assert.equal(page.get('error').textContent, 'This page is paused for maintenance. Please try again later.');
  assert.equal(page.get('content').classList.contains('hidden'), true);
  assert.equal(page.headScripts.length, 0);
});
test('public link: an ended campaign shows the server message and no form', async () => {
  const page = makePage({ search: OPEN, responses: [{ status: 410, body: { error: 'This offer has ended.', code: 'ENDED' } }] });
  await flush();
  assert.equal(page.get('error').textContent, 'This offer has ended.');
  assert.equal(page.get('content').classList.contains('hidden'), true);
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
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }, { status: 500, body: { error: 'x' } }, OK_ORDER] });
  await flush();
  await toReview(page);
  fire(page.get('redeemForm'), 'submit');
  fire(page.get('redeemForm'), 'submit');
  await flush();
  const posts = () => page.fetchCalls.filter((c) => c.method === 'POST');
  assert.equal(posts().length, 1, 'the double click produced one request');
  const key1 = posts()[0].body.idemKey;
  assert.match(key1, /^[A-Za-z0-9_-]{16,64}$/);
  assert.ok(page.sessionData.has(`rdm-idem:${'f'.repeat(64)}`), 'a 500 keeps the key for the retry');
  assert.equal(page.get('submitBtn').disabled, false);
  assert.equal(page.get('receipt').classList.contains('hidden'), true);
  await page.next();
  assert.equal(posts().length, 2);
  assert.equal(posts()[1].body.idemKey, key1, 'the retry replays the same key');
  assert.equal(page.sessionData.size, 0, 'a final answer spends the key');
  assert.equal(posts()[0].body.token, 'f'.repeat(64));
  assert.equal(page.get('receiptOrder').textContent, 'RDM-00001');
});
test('a request that waits for approval says so; a 409 is final; a network failure keeps the key', async () => {
  const waiting = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }, WAITING] });
  await flush();
  await toReview(waiting);
  await waiting.next();
  assert.equal(waiting.get('receiptTitle').textContent, 'Request submitted for approval');
  assert.match(waiting.get('receiptText').textContent, /waiting for approval/);
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }, new Error('offline'), { status: 409, body: { error: 'There is already an open request for this email address.', code: 'EMAIL_USED' } }] });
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
  const none = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }] });
  await flush();
  assert.equal(none.headScripts.length, 0, 'no Turnstile script without a captcha payload');
  assert.equal(none.get('captchaBox').classList.contains('hidden'), true);
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: { ...PERSONAL, captcha: { siteKey: '1x00000000000000000000AA' } } }, OK_ORDER] });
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
  const t = makePage({ search: `?track=${'c'.repeat(32)}`, responses: [{ status: 200, body: { orderNo: 'RDM-00009', state: 'awaiting_approval', label: 'Waiting for approval', shipments: [] } }] });
  await flush();
  assert.equal(t.fetchCalls[0].url, `/api/public/redeem?track=${'c'.repeat(32)}`);
  assert.equal(t.get('trackOrder').textContent, 'RDM-00009');
  assert.deepEqual(t.get('trackTimeline').querySelectorAll('li').map((li) => text(li)), ['Order received', 'Waiting for approval', 'Shipped']);
  assert.equal(t.get('tracking').classList.contains('hidden'), false);
  assert.equal(t.get('previewBar').classList.contains('hidden'), true);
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
// ---------------- product detail card and colour legend ----------------
const RICH = {
  ...PRODUCT, image: '/img/hood.jpg', gallery: ['/img/hood-2.jpg', 'javascript:alert(1)'], description: `Soft fleece ${EVIL}\nSecond line`,
  features: ['Kangaroo pocket', 'Brushed inside'], materials: '80% cotton', sizeChart: 'https://example.test/size.png',
  colors: [{ id: 'blk', name: 'Black', hex: '#000000', image: '' }, { id: 'wht', name: 'Off white', hex: '#FAFAFA', image: '/img/hood-white.jpg' }, { id: 'red', name: 'Red', hex: '#c00', image: '' }],
  sizes: ['S', 'M'],
  variants: ['blk', 'wht', 'red'].flatMap((c) => ['S', 'M'].map((size) => ({ colorId: c, colorName: c, size }))),
};
const richPage = (extra = {}, search = TOKEN) => makePage({ search, responses: [{ status: 200, body: { ...PERSONAL, products: [RICH], ...extra } }] });
test('colour legend: round swatches always shown (no dropdown), names as label and title, selected ring, colour image swaps the product picture', async () => {
  const page = richPage();
  await flush();
  const sw = page.get('productList').querySelectorAll('[data-sw]');
  assert.equal(sw.length, 3, 'every colour is a swatch');
  assert.deepEqual(sw.map((b) => b.getAttribute('title')), ['Black', 'Off white', 'Red']);
  assert.deepEqual(sw.map((b) => b.getAttribute('aria-label')), ['Black', 'Off white', 'Red']);
  assert.equal(page.get('productList').querySelectorAll('select').length, 0, 'no dropdown for colour or size');
  assert.deepEqual(sw.map((b) => b.getAttribute('aria-checked')), ['true', 'false', 'false']);
  assert.equal(text(page.q('[data-cname="0-0"]')), 'Black');
  assert.ok(sw[1].querySelector('img'), 'a colour with its own picture shows a thumbnail');
  assert.equal(sw[0].style.background, '#000000');
  assert.match(sw[2].style.background, /#c00/);
  click(sw[1]);
  assert.deepEqual(page.get('productList').querySelectorAll('[data-sw]').map((b) => b.getAttribute('aria-checked')), ['false', 'true', 'false']);
  assert.equal(text(page.q('[data-cname="0-0"]')), 'Off white');
  assert.equal(page.q('[data-color="0-0"]').value, 'wht');
  assert.equal(page.q('.phead img').getAttribute('src'), '/img/hood-white.jpg');
  click(page.q('[data-sw="0-0:red"]'));
  assert.equal(page.q('.phead img').getAttribute('src'), '/img/hood.jpg', 'a colour without a picture shows the product picture');
  const pills = page.get('productList').querySelectorAll('[data-pill]');
  assert.deepEqual(pills.map((b) => text(b)), ['S', 'M']);
  click(pills[1]);
  assert.equal(page.q('[data-size="0-0"]').value, 'M');
  assert.equal(page.q('[data-pill="0-0:M"]').getAttribute('aria-checked'), 'true');
});
test('colour legend: two lines of one product keep their own colour and size', async () => {
  const page = richPage();
  await flush();
  click(page.q('[data-sw="0-0:red"]'));
  click(page.q('[data-add="0"]'));
  assert.equal(page.get('productList').querySelectorAll('[data-sw]').length, 6);
  click(page.q('[data-sw="0-1:wht"]')); click(page.q('[data-pill="0-1:M"]'));
  assert.equal(page.q('[data-color="0-0"]').value, 'red');
  assert.equal(page.q('[data-color="0-1"]').value, 'wht');
  assert.equal(page.q('[data-size="0-1"]').value, 'M');
});
test('detail card: opens from the product, shows only existing fields as text, closes with Esc / Close / backdrop, returns focus', async () => {
  const page = richPage();
  await flush();
  const opener = page.q('[data-detail="0"]');
  assert.equal(page.q('[data-dialog]'), null);
  click(opener);
  const dlg = page.q('[data-dialog="0"]');
  assert.ok(dlg);
  assert.equal(dlg.getAttribute('role'), 'dialog');
  assert.equal(dlg.getAttribute('aria-modal'), 'true');
  assert.equal(page.doc.activeElement, page.q('[data-dclose]'), 'focus moves into the card');
  const shown = text(dlg);
  assert.match(shown, /Soft fleece <img src=x onerror=alert\(1\)> Second line/, 'description is text');
  assert.equal(allNodes(dlg).filter((n) => 'onerror' in n.attrs).length, 0);
  assert.match(shown, /Kangaroo pocket/); assert.match(shown, /Brushed inside/); assert.match(shown, /80% cotton/); assert.match(shown, /Size guide/);
  assert.equal(page.q('[data-dmain]').getAttribute('src'), '/img/hood.jpg');
  const srcs = allNodes(dlg).filter((n) => n.tag === 'img').map((n) => n.getAttribute('src'));
  assert.ok(!srcs.some((u) => /javascript:/i.test(u || '')), 'an unsafe picture address never reaches the page');
  assert.ok(srcs.includes('/img/hood-2.jpg'));
  assert.doesNotMatch(shown, /\$|price|cost|stock|available/i);
  click(page.q('[data-dialog="0"] [data-thumb="1"]'));
  assert.equal(page.q('[data-dmain]').getAttribute('src'), '/img/hood-2.jpg');
  fire(dlg, 'keydown', { key: 'Escape' });
  assert.equal(page.q('[data-dialog]'), null);
  assert.equal(page.doc.activeElement, opener, 'focus returns to the product');
  click(opener); click(page.q('[data-dclose]'));
  assert.equal(page.q('[data-dialog]'), null);
  click(opener); click(page.q('[data-ddone]'));
  assert.equal(page.q('[data-dialog]'), null);
  click(opener); fire(page.q('[data-dialog-bg]'), 'click');
  assert.equal(page.q('[data-dialog]'), null, 'a click on the backdrop closes');
});
test('detail card: Tab stays inside; the choices and quantity use the campaign limits and update the page', async () => {
  const page = richPage();
  await flush();
  click(page.q('[data-detail="0"]'));
  const dlg = page.q('[data-dialog="0"]');
  const closeBtn = page.q('[data-dclose]'), done = page.q('[data-ddone]');
  done.focus();
  fire(dlg, 'keydown', { key: 'Tab' });
  assert.equal(page.doc.activeElement, closeBtn, 'Tab from the last control wraps to the first');
  fire(dlg, 'keydown', { key: 'Tab', shiftKey: true });
  assert.equal(page.doc.activeElement, done, 'Shift+Tab from the first wraps to the last');
  click(page.q('[data-dialog="0"] [data-sw="d0:wht"]'));
  assert.equal(page.q('[data-color="0-0"]').value, 'wht', 'the line behind the card follows');
  assert.equal(page.q('[data-dmain]').getAttribute('src'), '/img/hood-white.jpg', 'the colour picture shows in the card');
  assert.equal(text(page.q('[data-dcname="0"]')), 'Off white');
  click(page.q('[data-dialog="0"] [data-pill="d0:M"]'));
  const q = page.q('[data-dqty="0"]');
  q.value = '9'; fire(q, 'change');
  assert.equal(q.value, '3', 'held at the smaller of the product maximum (4) and the per-person limit (3)');
  assert.equal(page.q('[data-qty="0-0"]').value, '3');
  assert.equal(page.get('summaryText').textContent, '3 items selected');
});
test('detail card: a product with no description, features, gallery or colours shows only what exists', async () => {
  const bare = { id: 'p9', sku: 'X-1', name: 'Plain cap', image: '', maxQty: null, colors: [], sizes: [], variants: [{ colorId: '', colorName: '', size: 'OS' }], gallery: [], description: '', features: [], materials: '', sizeChart: '' };
  const page = makePage({ search: OPEN, responses: [{ status: 200, body: { ...PUB_PAGE, products: [bare] } }] });
  await flush();
  assert.equal(page.get('productList').querySelectorAll('[data-sw]').length, 0, 'no swatches without colours');
  click(page.q('[data-detail="0"]'));
  const dlg = page.q('[data-dialog="0"]');
  assert.equal(dlg.querySelectorAll('[data-sec]').length, 0);
  assert.equal(page.q('[data-dmain]'), null);
  assert.equal(text(page.q('[data-dialog] h2')), 'Plain cap');
  assert.equal(allNodes(dlg).filter((n) => n.tag === 'img').length, 0);
  assert.equal(dlg.querySelectorAll('[data-pill]').length, 1, 'OS');
});
test('detail card and swatches also work on a public link', async () => {
  const page = makePage({ search: OPEN, responses: [{ status: 200, body: { ...PUB_PAGE, products: [RICH] } }] });
  await flush();
  assert.equal(page.get('productList').querySelectorAll('[data-sw]').length, 3);
  click(page.q('[data-detail="0"]'));
  assert.ok(page.q('[data-dialog="0"]'));
});
test('the page script never writes server values with innerHTML', () => {
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});
// ---------------- campaign preview (?preview=) ----------------
const PREVIEW = `?preview=${'c'.repeat(64)}`;
const PV_DONE = { status: 200, body: { ok: true, preview: true, orderNo: '', status: 'preview', approvalStatus: 'NOT_REQUIRED', trackToken: '', message: 'Preview: this request was not saved. No stock was used, nothing will be shipped.' } };
test('preview (personal): yellow banner, the same steps, greeting name from the server, the request carries the preview token and no ticket', async () => {
  const body = { ...PERSONAL, preview: true, recipient: { name: 'Ann', email: 'preview@example.com' }, portal: { ...PERSONAL.portal, endsAt: null } };
  const page = makePage({ search: PREVIEW, responses: [{ status: 200, body }, PV_DONE] });
  await flush();
  assert.equal(page.fetchCalls[0].url, `/api/public/redeem?preview=${'c'.repeat(64)}`);
  const bar = page.get('previewBar');
  assert.equal(bar.classList.contains('hidden'), false);
  assert.match(html, /<div id="previewBar"[^>]*>Preview &middot; nothing is ordered or sent &middot; link works for 7 days<\/div>/);
  assert.equal(page.get('stepChoose').classList.contains('hidden'), false);
  assert.equal(page.get('fName').value, 'Ann');
  await chooseOne(page, { size: 'S', qty: '1' });
  await page.next();
  await fillDelivery(page, { fName: 'Ann' });
  await page.next();
  await page.next();
  const submit = posted(page)[0];
  assert.equal(submit.preview, 'c'.repeat(64));
  assert.equal(submit.token, undefined);
  assert.equal(submit.open, undefined);
  assert.equal(submit.ticket, undefined);
  assert.equal(page.get('receipt').classList.contains('hidden'), false);
  const line = page.get('receiptPreview');
  assert.equal(line.classList.contains('hidden'), false);
  assert.equal(line.textContent, 'Preview: this request was not saved. No stock was used, nothing will be shipped.');
  assert.equal(page.get('receiptTrack').classList.contains('hidden'), true, 'a preview has no tracking page');
  assert.equal(page.get('receiptCancel').classList.contains('hidden'), true);
});
test('preview (public link): the e-mail step is shown as skipped, the page starts at the items, no captcha, no code', async () => {
  const body = { ...PUB_PAGE, preview: true, captcha: null, emailCheck: false };
  const page = makePage({ search: PREVIEW, responses: [{ status: 200, body }, PV_DONE] });
  await flush();
  assert.equal(page.get('previewBar').classList.contains('hidden'), false);
  assert.equal(page.get('stepVerify').classList.contains('hidden'), true);
  assert.equal(page.get('stepChoose').classList.contains('hidden'), false);
  assert.equal(page.get('stepTab0').className, 'skipped');
  assert.match(page.get('stepTab0').textContent, /Verify e-mail.*skipped in preview/);
  assert.equal(page.get('backBtn').classList.contains('hidden'), true);
  assert.equal(page.get('captchaBox').classList.contains('hidden'), true);
  assert.equal(page.headScripts.length, 0, 'the captcha script is not loaded for a preview');
  await chooseOne(page, { size: 'S', qty: '1' });
  await page.next();
  await fillDelivery(page, { fPhone: '' });
  page.setVal('fEmail', 'alex@example.test');
  await page.next();
  await page.next();
  const submit = posted(page)[0];
  assert.equal(submit.preview, 'c'.repeat(64));
  assert.equal(submit.ticket, undefined, 'no ticket in a preview');
  assert.equal(submit.captchaToken, undefined);
  assert.equal(page.get('receipt').classList.contains('hidden'), false);
  assert.equal(page.get('receiptPreview').classList.contains('hidden'), false);
});
test('preview: an expired or unknown preview shows the normal not-available message and no form', async () => {
  const page = makePage({ search: PREVIEW, responses: [{ status: 404, body: { error: 'This page is not available.' } }] });
  await flush();
  assert.equal(page.get('error').textContent, 'This page is not available.');
  assert.equal(page.get('error').classList.contains('hidden'), false);
  assert.equal(page.get('content').classList.contains('hidden'), true);
  assert.equal(page.get('previewBar').classList.contains('hidden'), true);
});
test('R02 page: a 409 REQUEST_CONFLICT shows the saved order (its number and lines), not what was typed this time', async () => {
  const saved = { orderNo: 'RDM-00007', trackToken: 'b'.repeat(32), approvalStatus: 'NOT_REQUIRED', lines: [{ name: 'Hoodie', colorName: 'Black', size: 'M', quantity: 2 }], address: { address1: '1 Saved Street' } };
  const page = makePage({ search: TOKEN, responses: [{ status: 200, body: PERSONAL }, { status: 409, body: { error: 'This request was already saved as RDM-00007. Start a new request for different details.', code: 'REQUEST_CONFLICT', saved } }] });
  await flush();
  await chooseOne(page, { size: 'S', qty: '1' });
  await page.next();
  await fillDelivery(page, { fPhone: '' });
  await page.next();
  await page.next();
  assert.equal(page.get('receipt').classList.contains('hidden'), false);
  assert.equal(page.get('receiptOrder').textContent, 'RDM-00007');
  assert.match(text(page.get('receiptItems')), /^2 × Hoodie.*Black \/ M$/);
  assert.match(page.get('receiptText').textContent, /already saved as RDM-00007/);
});
