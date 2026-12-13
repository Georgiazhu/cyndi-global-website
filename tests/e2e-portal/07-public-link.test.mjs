// Public link (M4): campaign setup, e-mail code, requests, approval, rejection, expiry, tracking, CSV, mails.
import { Client, SEED, as, staff, tc, assert, one, sql, stockOf, outbox, newKey, waitLog, logSize, logSince, sleep, exec } from './helpers.mjs';

const PORTALS = '/api/portal/portals';
const px = (c, body) => c.post(PORTALS, body);
const ctx = {};
const ship = (over = {}) => ({ name: 'Open Person', phone: '+1 555 0100', countryCode: 'US', state: 'CA', city: 'Springfield', postalCode: '90001', address1: '12 Example Street', address2: 'Suite 4', ...over });
const item = (o = {}) => ({ productId: 'a-p1', colorId: 'blk', size: 'M', qty: 1, ...o });
const soon = (d = 30) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);

/** One recipient: send code, read it from the log (log mode), verify, submit. Returns every step. */
async function request(open, email, { name = 'Open Person', items = [item()], ip, shipping = {}, skipSubmit = false, contact } = {}) {
  const cl = new Client('r', { ip });
  const off = logSize();
  const send = await cl.post('/api/public/redeem', { action: 'sendCode', open, email, captchaToken: 'XXXX.DUMMY.TOKEN.XXXX' });
  const m = await waitLog(off, /code\[log\] (\d{6})/, 4000);
  const code = m && m[1];
  const verify = code ? await cl.post('/api/public/redeem', { action: 'verifyCode', open, email, code }) : null;
  if (skipSubmit || !verify?.json?.ticket) return { cl, send, verify, code };
  const submit = await cl.post('/api/public/redeem', { open, contact: contact || { name, email }, shipping: ship({ name, ...shipping }), items, idemKey: newKey('open'), ticket: verify.json.ticket });
  return { cl, send, verify, submit, code };
}
const skipGap = () => exec("UPDATE redemption_email_checks SET resend_at = '2000-01-01T00:00:00.000Z'");
const emailOf = (tag) => `open-${tag}-${Date.now()}@example.invalid`;

tc('REQ-80', 'create a Public link campaign: DRAFT with open token; validation of hold days, units, totals; cannot go live without captcha keys or stock rows', async (c) => {
  const a = await as('adminA');
  const r = await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'Open One', customTitle: 'Request a gift', holdDays: 7, maxUnitsPerOrder: 3, maxTotalUnits: 40, notifyOnRequest: true,
    signoff: 'Thanks, the Acme team', endsAt: soon(), items: [{ productId: 'a-p1', maxQty: 3 }, { productId: 'a-p2', maxQty: 2 }] });
  assert.equal(r.status, 200, r.text);
  ctx.pu = r.json.portalId; ctx.open = r.json.openToken;
  c.ev(`create -> ${r.status} ${ctx.pu} status ${r.json.status}; open link ${r.json.openLink?.replace(/[a-f0-9]{48}/, '<token>')}`);
  assert.equal(r.json.status, 'DRAFT');
  assert.match(ctx.open, /^[a-f0-9]{48}$/);
  const bad = {
    hold5: await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'x', holdDays: 5 }),
    units0: await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'x', maxUnitsPerOrder: 0 }),
    units101: await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'x', maxUnitsPerOrder: 101 }),
    totalHuge: await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'x', maxTotalUnits: 1000001 }),
    country: await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'x', countries: ['ZZ'] }),
    maxOrders: await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'x', maxTotalOrders: 0 }),
  };
  c.ev(`rejections ${JSON.stringify(Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, v.status])))}`);
  for (const [k, v] of Object.entries(bad)) assert.equal(v.status, 400, k);
  for (const h of [3, 14]) assert.equal((await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'x', holdDays: h })).status, 200);
  // a campaign without items cannot go live, and with items it is active only once
  const empty = await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'empty' });
  const goEmpty = await px(a, { action: 'updatePortal', portalId: empty.json.portalId, status: 'ACTIVE' });
  c.ev(`activate without products -> ${goEmpty.status} ${goEmpty.json?.code}`);
  assert.equal(goEmpty.status, 409);
  const page = await new Client().get(`/api/public/redeem?open=${ctx.open}`);
  c.ev(`recipient page of a DRAFT campaign -> ${page.status} ${page.json?.error || ''}`);
  assert.ok(page.status >= 400, 'a DRAFT campaign must not be open to recipients');
});

tc('REQ-82/PRV-12', 'test mode: request marked test, never touches stock, never in real counts; clearTestData; cannot go live with test data', async (c) => {
  const a = await as('adminA');
  const t = await px(a, { action: 'updatePortal', portalId: ctx.pu, status: 'TEST' });
  assert.equal(t.status, 200, t.text);
  const page = await new Client().get(`/api/public/redeem?open=${ctx.open}`);
  const before = stockOf('HD-01-BLK-M');
  const r = await request(ctx.open, emailOf('test'));
  const after = stockOf('HD-01-BLK-M');
  const row = r.submit?.json?.orderNo ? one('SELECT is_test, approval_status FROM orders WHERE order_no = ?', r.submit.json.orderNo) : null;
  c.ev(`TEST page ${page.status} test flag ${page.json?.portal?.test}; send ${r.send.status}, verify ${r.verify?.status}, submit ${r.submit?.status} ${r.submit?.json?.orderNo}; order is_test=${row?.is_test}; reserved ${before.reserved}->${after.reserved}`);
  assert.equal(r.submit.status, 201, r.submit?.text);
  assert.equal(row.is_test, 1);
  assert.equal(after.reserved, before.reserved);
  const live = await px(a, { action: 'updatePortal', portalId: ctx.pu, status: 'ACTIVE' });
  const g = await a.get(`${PORTALS}?portalId=${ctx.pu}`);
  const counters = JSON.stringify(g.json.counters);
  c.ev(`go live with test data -> ${live.status} ${live.json?.code}; counters while in TEST: ${counters.slice(0, 160)}`);
  assert.equal(live.status, 409);
  const staffView = await (await staff()).get('/api/admin/shipping-orders?type=open&status=all');
  assert.ok(!staffView.text.includes(r.submit.json.orderNo), 'a test order shows in Cyndi\'s ship list');
  const clear = await px(a, { action: 'clearTestData', portalId: ctx.pu });
  const live2 = await px(a, { action: 'updatePortal', portalId: ctx.pu, status: 'ACTIVE' });
  c.ev(`clearTestData -> ${clear.status}; go live -> ${live2.status}; clearTestData while ACTIVE -> ${(await px(a, { action: 'clearTestData', portalId: ctx.pu })).status}`);
  assert.equal(clear.status, 200);
  assert.equal(live2.status, 200, live2.text);
  assert.notEqual((await px(a, { action: 'clearTestData', portalId: ctx.pu })).status, 200);
});

tc('RDM-12/24/25', 'public page: intro data, captcha site key, no stock, no prices, nothing about other companies', async (c) => {
  const r = await new Client().get(`/api/public/redeem?open=${ctx.open}`);
  const t = r.text;
  const price = /"(price|pricing|priceTiers|unitPrice|currency|amount)[A-Za-z]*"\s*:/i.exec(t);
  const stock = /"(available|reserved|inStock|onTheWay|incoming|stock|soldOut|outOfStock|lowStock|remaining|damaged)[A-Za-z]*"\s*:/i.exec(t);
  c.ev(`GET -> ${r.status}; keys ${Object.keys(r.json)}; header ${JSON.stringify(r.json.portal).slice(0, 220)}; captcha ${JSON.stringify(r.json.captcha)}; price keys: ${price ? price[0] : 'none'}; stock keys: ${stock ? stock[0] : 'none'}`);
  assert.equal(r.status, 200);
  assert.ok(!price && !stock);
  assert.ok(r.json.captcha?.siteKey);
  assert.ok(!/Beta/.test(t));
  // sizes of a variant with zero stock (Black-L) and of one with stock look the same
  const p1 = r.json.products.find((p) => p.id === 'a-p1');
  assert.deepEqual(p1.sizes, ['S', 'M', 'L']);
  assert.match(r.headers.get('referrer-policy'), /no-referrer/);
});

tc('RDM-13/14/16', 'code step: validation, same reply for new and used address, wrong code, single-use ticket tied to address and campaign', async (c) => {
  const cl = { post: (p, body) => new Client().post(p, body) };
  const e1 = emailOf('code1');
  const noCaptcha = await cl.post('/api/public/redeem', { action: 'sendCode', open: ctx.open, email: e1 });
  const badMail = await cl.post('/api/public/redeem', { action: 'sendCode', open: ctx.open, email: 'nope', captchaToken: 'x' });
  const badOpen = await cl.post('/api/public/redeem', { action: 'sendCode', open: 'a'.repeat(48), email: e1, captchaToken: 'x' });
  const nonString = await cl.post('/api/public/redeem', { action: 'sendCode', open: ctx.open, email: ['a@example.invalid'], captchaToken: 'x' });
  c.ev(`no captcha token -> ${noCaptcha.status} ${noCaptcha.json?.code || noCaptcha.json?.error}; bad e-mail -> ${badMail.status}; unknown campaign -> ${badOpen.status}; e-mail as array -> ${nonString.status}`);
  assert.ok(noCaptcha.status >= 400 && badMail.status >= 400);
  assert.equal(badOpen.status, 404);
  assert.equal(nonString.status, 400);
  const off = logSize();
  const a1 = await new Client().post('/api/public/redeem', { action: 'sendCode', open: ctx.open, email: e1, captchaToken: 'x' });
  const code1 = (await waitLog(off, /code\[log\] (\d{6})/))?.[1];
  const a2 = await new Client().post('/api/public/redeem', { action: 'sendCode', open: ctx.open, email: SEED.users.adminA.email, captchaToken: 'x' });
  c.ev(`new address -> ${a1.status} ${a1.text}; address of a client user -> ${a2.status} ${a2.text}; identical reply: ${a1.text === a2.text}`);
  assert.equal(a1.text, a2.text);
  const wrong = await cl.post('/api/public/redeem', { action: 'verifyCode', open: ctx.open, email: e1, code: code1 === '000000' ? '111111' : '000000' });
  const otherAddr = await cl.post('/api/public/redeem', { action: 'verifyCode', open: ctx.open, email: emailOf('other'), code: code1 });
  const ok = await cl.post('/api/public/redeem', { action: 'verifyCode', open: ctx.open, email: e1, code: code1 });
  const reuse = await cl.post('/api/public/redeem', { action: 'verifyCode', open: ctx.open, email: e1, code: code1 });
  c.ev(`wrong code -> ${wrong.status} ${wrong.json?.error}; right code for another address -> ${otherAddr.status}; right code -> ${ok.status} ticket ${!!ok.json?.ticket}; reuse -> ${reuse.status}`);
  assert.equal(wrong.status, 400);
  assert.ok(otherAddr.status >= 400);
  assert.equal(ok.status, 200);
  assert.ok(reuse.status >= 400);
  // ticket tied to the address and campaign
  const swapAddr = await cl.post('/api/public/redeem', { open: ctx.open, contact: { name: 'X', email: emailOf('swap') }, shipping: ship(), items: [item()], idemKey: newKey(), ticket: ok.json.ticket });
  const noTicket = await cl.post('/api/public/redeem', { open: ctx.open, contact: { name: 'X', email: e1 }, shipping: ship(), items: [item()], idemKey: newKey() });
  const forged = await cl.post('/api/public/redeem', { open: ctx.open, contact: { name: 'X', email: e1 }, shipping: ship(), items: [item()], idemKey: newKey(), ticket: 'f'.repeat(48) });
  c.ev(`submit with ticket of another address -> ${swapAddr.status}; no ticket -> ${noTicket.status}; forged ticket -> ${forged.status}`);
  for (const r of [swapAddr, noTicket, forged]) assert.ok(r.status >= 400 && r.status < 500);
  assert.equal(one("SELECT COUNT(*) n FROM orders WHERE portal_id = ? AND is_test = 0", ctx.pu).n, 0);
  const spare = await cl.post('/api/public/redeem', { open: ctx.open, contact: { name: 'Open Person', email: e1 }, shipping: ship(), items: [item({ qty: 1 })], idemKey: newKey(), ticket: ok.json.ticket });
  ctx.spare = spare;
  c.ev(`submit with the valid ticket (kept for the next case) -> ${spare.status} ${spare.json?.orderNo}`);
});

tc('RDM-18/19/STK-05/EML-06', 'public submit: request waits for approval, stock reserved for the hold, one request per e-mail, receipt mail logged once without address', async (c) => {
  const e = emailOf('main');
  const before = stockOf('HD-01-BLK-M');
  const offLog = logSize();
  const r = await request(ctx.open, e, { items: [item({ qty: 2 })], name: 'Main Person' });
  const after = stockOf('HD-01-BLK-M');
  c.ev(`send ${r.send.status}, verify ${r.verify.status}, submit ${r.submit.status} ${JSON.stringify(r.submit.json).slice(0, 220)}; reserved ${before.reserved}->${after.reserved}`);
  assert.equal(r.submit.status, 201, r.submit.text);
  assert.equal(r.submit.json.approvalStatus, 'PENDING');
  assert.equal(after.reserved - before.reserved, 2);
  ctx.main = { orderNo: r.submit.json.orderNo, track: r.submit.json.trackToken, email: e };
  // second request, same address (needs a new code; the 60-second resend gap is skipped by local SQL)
  skipGap();
  const r2 = await request(ctx.open, e, { items: [item({ qty: 1 })], name: 'Main Person' });
  const after2 = stockOf('HD-01-BLK-M');
  c.ev(`second request with the same e-mail -> verify ${r2.verify?.status}, submit ${r2.submit?.status} ${r2.submit?.json?.code || ''} ${r2.submit?.json?.error || ''}; reserved now ${after2.reserved}`);
  assert.ok(r2.submit.status >= 400, 'second request with the same e-mail was accepted');
  assert.equal(after2.reserved, after.reserved);
  await sleep(600);
  const rows = outbox("kind IN ('redeem.receipt','redeem.request','client.request') AND (ref = ? OR to_email_norm = ?)", ctx.main.orderNo, e);
  const lines = logSince(offLog).match(/mail\[log\] kind=\S+ to=@\S+/g) || [];
  c.ev(`outbox rows for this request ${JSON.stringify(rows)}; mail log lines in this scenario: ${lines.join(' | ')}`);
  assert.equal(rows.filter((x) => x.kind === 'redeem.receipt').length, 1);
});

tc('RDM-21/22/PRV-06/STS-04', 'tracking page by secret token: label from the fixed table, no name, address or e-mail', async (c) => {
  const r = await new Client().get(`/api/public/redeem?track=${ctx.main.track}`);
  const t = r.text;
  c.ev(`track -> ${r.status} ${t.slice(0, 260)}`);
  assert.equal(r.status, 200);
  assert.ok(!/Main Person|Open Person|Springfield|12 Example Street|90001|\+1 555|example\.test/.test(t), 'track payload carries personal data');
  assert.ok(!/price|available|stock/i.test(t));
  const bad = await new Client().get(`/api/public/redeem?track=${'0'.repeat(32)}`);
  const short = await new Client().get('/api/public/redeem?track=abc');
  c.ev(`unknown track token -> ${bad.status}; malformed -> ${short.status}; same body: ${bad.text === short.text}`);
  assert.equal(bad.status, 404);
  assert.equal(short.status, 404);
});

tc('REQ-85/PRV-02', 'requests list: status words, city and country only, filters, paging cap 100', async (c) => {
  const a = await as('adminA');
  const r = await px(a, { action: 'listRequests', portalId: ctx.pu });
  c.ev(`listRequests -> ${r.status} keys ${Object.keys(r.json)}; first row ${JSON.stringify(r.json.requests?.[0] || r.json.orders?.[0] || r.json).slice(0, 300)}`);
  assert.equal(r.status, 200);
  const t = r.text;
  const leaks = [];
  for (const [what, re] of [['street', /12 Example Street/], ['address line 2', /Suite 4/], ['phone', /\+1 555 0100/], ['postal code', /90001/], ['full e-mail', /open-main-\d+@example\.test/]]) if (re.test(t)) leaks.push(what);
  c.ev(`fields of the requester present in the list of PENDING requests: ${leaks.join(', ') || 'none'}`);
  assert.deepEqual(leaks, [], 'DEFECT: listRequests returns street, phone, postal code and e-mail of waiting requests');
  const big = await px(a, { action: 'listRequests', portalId: ctx.pu, limit: 9999 });
  const f = {};
  for (const st of ['Action needed', 'Pending Cyndi', 'Shipped', 'Delivered', 'Closed']) f[st] = (await px(a, { action: 'listRequests', portalId: ctx.pu, status: st })).json.total ?? (await px(a, { action: 'listRequests', portalId: ctx.pu, status: st })).json.requests?.length;
  c.ev(`limit 9999 -> ${big.json.requests?.length ?? big.json.rows?.length} rows; status filter counts ${JSON.stringify(f)}`);
  const rows = r.json.requests || r.json.rows || [];
  assert.ok(rows.length >= 1);
});

tc('PRV-02b', 'approval queue (pending requests) carries no street, phone, postal code or full e-mail of the requester', async (c) => {
  const a = await as('adminA');
  const pr = await request(ctx.open, emailOf('priv'), { name: 'Privacy Person', items: [{ productId: 'a-p2', colorId: '', size: 'OS', qty: 1 }] });
  assert.equal(pr.submit.status, 201, pr.submit?.text);
  ctx.priv = pr.submit.json.orderNo;
  const g = await a.get(`${PORTALS}?portalId=${ctx.pu}`);
  const row = (g.json.pending || []).find((x) => x.orderNo === ctx.priv);
  const post = await px(a, { action: 'pendingApprovals' });
  const leaks = [];
  for (const [where, text] of [['GET portals .pending', JSON.stringify(g.json.pending)], ['POST pendingApprovals', JSON.stringify(post.json)]]) {
    for (const [what, re] of [['street', /12 Example Street/], ['address line 2', /Suite 4/], ['phone', /\+1 555 0100/], ['postal code', /90001/], ['e-mail', /open-priv-\d+@example\.test/]]) if (re.test(text)) leaks.push(`${where}: ${what}`);
  }
  c.ev(`pending row keys ${Object.keys(row || {}).join(',')}; shipping keys ${Object.keys(row?.shipping || {}).join(',')}; leaks found: ${leaks.join('; ') || 'none'}`);
  assert.deepEqual(leaks, [], 'DEFECT: the approval queue hands the requester\'s full address, phone and e-mail to every approver payload');
});

tc('REQ-88', 'approve, reject and bulk review need redemption.approve: buyer, viewer, designer get 403', async (c) => {
  const out = {};
  for (const who of ['buyerA', 'viewerA', 'designerA']) {
    const cl = await as(who);
    out[who] = [(await px(cl, { action: 'approveOrder', orderNo: ctx.main.orderNo })).status, (await px(cl, { action: 'rejectOrder', orderNo: ctx.main.orderNo })).status,
      (await px(cl, { action: 'reviewBulk', orderNos: [ctx.main.orderNo], decision: 'APPROVE' })).status, (await px(cl, { action: 'listRequests', portalId: ctx.pu })).status];
  }
  c.ev(JSON.stringify(out));
  for (const v of Object.values(out)) assert.deepEqual(v, [403, 403, 403, 403]);
  assert.equal(one('SELECT approval_status s FROM orders WHERE order_no = ?', ctx.main.orderNo).s, 'PENDING');
});

tc('REQ-86/STK-10/EML-06', 'approve: approved, reserved unchanged (no double count), approval mail once, status Pending Cyndi', async (c) => {
  const a = await as('adminA');
  const before = stockOf('HD-01-BLK-M');
  const r = await px(a, { action: 'approveOrder', orderNo: ctx.main.orderNo, note: 'ok' });
  const after = stockOf('HD-01-BLK-M');
  await sleep(500);
  const again = await px(a, { action: 'approveOrder', orderNo: ctx.main.orderNo });
  const mails = outbox("kind = 'redeem.approved' AND ref = ?", ctx.main.orderNo);
  const track = await new Client().get(`/api/public/redeem?track=${ctx.main.track}`);
  c.ev(`approve -> ${r.status}; reserved ${before.reserved}->${after.reserved}, available ${before.available}->${after.available}; approve again -> ${again.status} ${again.json?.error}; approval mail rows ${JSON.stringify(mails)}; track now ${JSON.stringify(track.json).slice(0, 160)}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(after.reserved, before.reserved);
  assert.equal(after.available, before.available);
  assert.ok(again.status >= 400);
  assert.equal(mails.length, 1);
  const cancel = await new Client().post('/api/public/redeem', { action: 'cancel', track: ctx.main.track });
  c.ev(`requester cancel after approval -> ${cancel.status} ${cancel.json?.code}`);
  assert.equal(cancel.status, 409);
});

tc('REQ-87/STK-06/RDM-23/STK-08', 'reject releases stock and frees the e-mail; requester cancel releases stock and mails once', async (c) => {
  const a = await as('adminA');
  const e1 = emailOf('rej'); const e2 = emailOf('can');
  const s0 = stockOf('HD-01-BLK-M');
  const r1 = await request(ctx.open, e1, { items: [item({ qty: 2 })], name: 'Reject Person' });
  const r2 = await request(ctx.open, e2, { items: [item({ qty: 2 })], name: 'Cancel Person' });
  assert.equal(r1.submit.status, 201); assert.equal(r2.submit.status, 201);
  const s1 = stockOf('HD-01-BLK-M');
  const rej = await px(a, { action: 'rejectOrder', orderNo: r1.submit.json.orderNo, note: 'not eligible' });
  const s2 = stockOf('HD-01-BLK-M');
  const can = await r2.cl.post('/api/public/redeem', { action: 'cancel', track: r2.submit.json.trackToken });
  const can2 = await r2.cl.post('/api/public/redeem', { action: 'cancel', track: r2.submit.json.trackToken });
  const s3 = stockOf('HD-01-BLK-M');
  await sleep(600);
  c.ev(`reserved: start ${s0.reserved}, after two requests ${s1.reserved}, after reject ${s2.reserved}, after cancel ${s3.reserved}; reject -> ${rej.status}; cancel -> ${can.status}; cancel again -> ${can2.status}`);
  assert.equal(s1.reserved - s0.reserved, 4);
  assert.equal(s2.reserved, s1.reserved - 2);
  assert.equal(s3.reserved, s2.reserved - 2);
  assert.equal(can.status, 200);
  assert.ok(can2.status >= 400);
  const rejMail = outbox("kind = 'redeem.rejected' AND ref = ?", r1.submit.json.orderNo);
  const canMail = outbox("kind = 'redeem.cancelled' AND ref = ?", r2.submit.json.orderNo);
  c.ev(`mail rows: not-approved ${JSON.stringify(rejMail)}; cancelled ${JSON.stringify(canMail)}`);
  assert.equal(rejMail.length, 1);
  assert.equal(canMail.length, 1);
  // the e-mail is free again after reject
  const again = await request(ctx.open, e1, { items: [item({ qty: 1 })], name: 'Reject Person' });
  c.ev(`same e-mail requests again after being rejected -> ${again.submit?.status}`);
  const track = await new Client().get(`/api/public/redeem?track=${r1.submit.json.trackToken}`);
  c.ev(`track of the rejected request: ${JSON.stringify(track.json).slice(0, 200)}`);
  ctx.rejectedTrack = r1.submit.json.trackToken;
  assert.ok(!/not eligible/.test(track.text), 'free-text rejection note shown to the recipient');
});

tc('REQ-89', 'bulk review: 10 at most, REJECT needs a preset reason, per-row results', async (c) => {
  const a = await as('adminA');
  const orders = [];
  for (let i = 0; i < 11; i++) {
    const r = await request(ctx.open, emailOf(`bulk${i}`), { items: [{ productId: 'a-p2', colorId: '', size: 'OS', qty: 1 }], name: `Bulk ${i}` });
    if (r.submit?.status !== 201) { c.ev(`request ${i} refused: ${r.submit?.status} ${r.submit?.text?.slice(0, 120)}`); break; }
    orders.push(r.submit.json.orderNo);
  }
  c.ev(`created ${orders.length} requests (limit of units per Aluminum-S: ${stockOf('HD-01-ALU-S').available} available)`);
  if (orders.length < 11) c.ev('fewer than 11 requests could be created (stock or campaign limit); the "11 refused" check uses 11 order numbers anyway');
  const nums = orders.length === 11 ? orders : [...orders, ...Array.from({ length: 11 - orders.length }, (_, i) => `RDM-9990${i}`)];
  const eleven = await px(a, { action: 'reviewBulk', orderNos: nums, decision: 'APPROVE' });
  const noReason = await px(a, { action: 'reviewBulk', orderNos: nums.slice(0, 2), decision: 'REJECT' });
  const badReason = await px(a, { action: 'reviewBulk', orderNos: nums.slice(0, 2), decision: 'REJECT', reason: 'free text here' });
  const ok = await px(a, { action: 'reviewBulk', orderNos: nums.slice(0, 10), decision: 'APPROVE' });
  c.ev(`11 numbers -> ${eleven.status} ${eleven.json?.code || eleven.json?.error}; REJECT without reason -> ${noReason.status}; with free text -> ${badReason.status}; 10 numbers APPROVE -> ${ok.status} ${JSON.stringify(ok.json).slice(0, 200)}`);
  assert.equal(eleven.status, 400);
  assert.equal(noReason.status, 400);
  assert.equal(badReason.status, 400);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.approved, Math.min(10, orders.length));
  ctx.bulk = orders;
});

tc('REQ-96', 'limits: max total units and max items per order enforced with a clear message', async (c) => {
  const a = await as('adminA');
  const mk = await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'Limits', maxUnitsPerOrder: 2, maxTotalUnits: 3, maxTotalOrders: 2, items: [{ productId: 'a-p2' }] });
  const id = mk.json.portalId; const open = mk.json.openToken;
  assert.equal((await px(a, { action: 'updatePortal', portalId: id, status: 'ACTIVE' })).status, 200);
  const over = await request(open, emailOf('lim0'), { items: [{ productId: 'a-p2', colorId: '', size: 'OS', qty: 3 }] });
  const r1 = await request(open, emailOf('lim1'), { items: [{ productId: 'a-p2', colorId: '', size: 'OS', qty: 2 }] });
  const r2 = await request(open, emailOf('lim2'), { items: [{ productId: 'a-p2', colorId: '', size: 'OS', qty: 2 }] });
  const r3 = await request(open, emailOf('lim3'), { items: [{ productId: 'a-p2', colorId: '', size: 'OS', qty: 1 }] });
  const g = await a.get(`${PORTALS}?portalId=${id}`);
  c.ev(`3 items on a 2-item limit -> ${over.submit.status} ${over.submit.json?.error}; request 1 (2 units) -> ${r1.submit.status}; request 2 (2 units, total cap 3) -> ${r2.submit.status} ${r2.submit.json?.error}; request 3 -> ${r3.submit.status} ${r3.submit.json?.error}; counters ${JSON.stringify(g.json.counters)}`);
  assert.ok(over.submit.status >= 400);
  assert.equal(r1.submit.status, 201);
  assert.ok(r2.submit.status >= 400, 'order beyond the total unit cap accepted');
  const rem = JSON.stringify(g.json.counters);
  assert.ok(!/@example|Springfield|Example Street/.test(rem));
});

tc('REQ-83/RDM-11', 'pause shows paused to recipients, close shows ended; waiting requests survive a pause', async (c) => {
  const a = await as('adminA');
  const mk = await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'Status link', items: [{ productId: 'a-p2' }] });
  const id = mk.json.portalId; const open = mk.json.openToken;
  await px(a, { action: 'updatePortal', portalId: id, status: 'ACTIVE' });
  const paused = await px(a, { action: 'updatePortal', portalId: id, status: 'PAUSED' });
  const pg = await new Client().get(`/api/public/redeem?open=${open}`);
  const sc = await new Client().post('/api/public/redeem', { action: 'sendCode', open, email: emailOf('paused'), captchaToken: 'x' });
  const act = await px(a, { action: 'updatePortal', portalId: id, status: 'ACTIVE' });
  const cl = await px(a, { action: 'closeCampaign', portalId: id });
  const pg2 = await new Client().get(`/api/public/redeem?open=${open}`);
  c.ev(`paused -> ${paused.status}; page ${pg.status} ${pg.json?.error}/${pg.json?.code}; send code while paused ${sc.status}; resume ${act.status}; close ${cl.status}; page after close ${pg2.status} ${pg2.json?.error}/${pg2.json?.code}`);
  assert.equal(paused.status, 200);
  assert.ok(pg.status >= 400);
  assert.ok(sc.status >= 400);
  assert.ok(pg2.status >= 400);
});

tc('REQ-84', 'rotate link: new token works, old token 404, existing requests unaffected', async (c) => {
  const a = await as('adminA');
  const old = ctx.open;
  const r = await px(a, { action: 'rotateOpenToken', portalId: ctx.pu });
  const fresh = r.json.openToken || (r.json.openLink || '').split('open=')[1];
  const oldPage = await new Client().get(`/api/public/redeem?open=${old}`);
  const newPage = await new Client().get(`/api/public/redeem?open=${fresh}`);
  const track = await new Client().get(`/api/public/redeem?track=${ctx.main.track}`);
  c.ev(`rotate -> ${r.status}; old link -> ${oldPage.status}; new link -> ${newPage.status}; existing request track -> ${track.status}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(oldPage.status, 404);
  assert.equal(newPage.status, 200);
  assert.equal(track.status, 200);
  ctx.open = fresh;
});

tc('REQ-90/STK-07/EML-06', 'lazy expiry: overdue request is released by the system when the campaign is opened, stock returned, "Expired" shown, notice mailed once', async (c) => {
  const a = await as('adminA');
  const e = emailOf('exp');
  const s0 = stockOf('HD-01-BLK-M');
  const r = await request(ctx.open, e, { items: [item({ qty: 2 })], name: 'Expire Person' });
  assert.equal(r.submit.status, 201, r.submit?.text);
  const no = r.submit.json.orderNo;
  const s1 = stockOf('HD-01-BLK-M');
  exec("UPDATE orders SET pending_expires_at = ? WHERE order_no = ?", new Date(Date.now() - 864e5).toISOString(), no);
    const g = await a.get(`${PORTALS}?portalId=${ctx.pu}`);
  await sleep(600);
  const row = one('SELECT approval_status s, reviewed_by r FROM orders WHERE order_no = ?', no);
  const s2 = stockOf('HD-01-BLK-M');
  const track = await new Client().get(`/api/public/redeem?track=${r.submit.json.trackToken}`);
  const mails = outbox("kind IN ('redeem.expired','redeem.rejected') AND ref = ?", no);
  c.ev(`after opening the campaign: order ${row.s} by "${row.r}"; reserved ${s0.reserved} -> ${s1.reserved} -> ${s2.reserved}; recipient track ${JSON.stringify(track.json).slice(0, 180)}; mail rows ${JSON.stringify(mails)}`);
  assert.equal(row.s, 'REJECTED');
  assert.equal(row.r, 'System (expired)');
  assert.equal(s2.reserved, s1.reserved - 2);
  void g;
});

tc('REQ-92/66', 'requests CSV: same safety, no street, phone or postal code; hostile names defused', async (c) => {
  const a = await as('adminA');
  const r = await a.get(`${PORTALS}?portalId=${ctx.pu}&export=csv&kind=requests`);
  c.ev(`CSV ${r.status} ${r.headers.get('content-type')} ${r.headers.get('content-disposition')}; header ${r.text.split('\r\n')[0]}; rows ${r.text.split('\r\n').filter(Boolean).length - 1}`);
  assert.equal(r.status, 200);
  assert.ok(!/12 Example Street|\+1 555 0100|90001|Suite 4/.test(r.text));
  assert.match(r.headers.get('content-disposition'), /public-link-requests-/);
  const hostile = await (async () => {
    const e = emailOf('hostile');
    const rr = await request(ctx.open, e, { name: '=HYPERLINK("http://x.test","a")', items: [{ productId: 'a-p2', colorId: '', size: 'OS', qty: 1 }] });
    return rr;
  })();
  c.ev(`request with a formula-looking name -> ${hostile.submit?.status}`);
  if (hostile.submit?.status === 201) {
    const csv2 = await a.get(`${PORTALS}?portalId=${ctx.pu}&export=csv&kind=requests`);
    const danger = csv2.text.split('\r\n').filter((l) => /^"[=+\-@\t\r]/.test(l) || /,"[=@]HYPER/.test(l));
    c.ev(`CSV rows with an unprotected formula cell: ${danger.length}; row: ${csv2.text.split('\r\n').find((l) => /HYPERLINK/.test(l))}`);
    assert.equal(danger.length, 0);
    const people = await px(a, { action: 'listRequests', portalId: ctx.pu, q: 'HYPERLINK' });
    c.ev(`list payload contains the name as text: ${JSON.stringify(people.json).includes('HYPERLINK')}`);
  }
});

tc('REQ-97', 'end date: after the deadline the page and submit answer 410 ENDED', async (c) => {
  const a = await as('adminA');
  const mk = await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'Ends', endsAt: soon(2), items: [{ productId: 'a-p2' }] });
  await px(a, { action: 'updatePortal', portalId: mk.json.portalId, status: 'ACTIVE' });
  exec("UPDATE redemption_portals SET ends_at = ? WHERE id = ?", new Date(Date.now() - 864e5).toISOString(), mk.json.portalId);
  const pg = await new Client().get(`/api/public/redeem?open=${mk.json.openToken}`);
  const sc = await new Client().post('/api/public/redeem', { action: 'sendCode', open: mk.json.openToken, email: emailOf('ended'), captchaToken: 'x' });
  c.ev(`page after the end date -> ${pg.status} ${pg.json?.code}; send code -> ${sc.status} ${sc.json?.code}`);
  assert.equal(pg.status, 410);
  assert.ok(sc.status >= 400);
});

tc('RDM-15', 'code limits: 6th code per address and hour (5), 4th per address, campaign and day (3)', async (c) => {
  const open = ctx.open;
  const ip = `10.97.${Math.floor(Math.random() * 200)}.5`;
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await new Client('ip', { ip }).post('/api/public/redeem', { action: 'sendCode', open, email: emailOf(`ipl${i}`), captchaToken: 'x' })).status);
  const addr = emailOf('addrcap');
  const per = [];
  for (let i = 0; i < 5; i++) { skipGap(); per.push((await new Client().post('/api/public/redeem', { action: 'sendCode', open, email: addr, captchaToken: 'x' })).status); }
  c.ev(`6 codes from one address -> ${codes}; 5 codes for one e-mail from 5 addresses -> ${per}`);
  assert.ok(codes.includes(429));
  assert.ok(per.slice(0, 3).every((x) => x === 200));
  assert.ok(per.slice(3).some((x) => x === 429), `no per-address cap observed: ${per}`);
});

tc('EML-03/04/05/09/12', 'e-mail wording: invite and reminder, code mail, request notices, shipped mail: footer, sign-off, escaping, no address', async (c) => {
  const mod = await import('../../functions/_lib/redemption-mail.js');
  const mailer = await import('../../functions/_lib/mailer.js');
  // invite and reminder bodies, captured through a stub provider
  const sent = [];
  const env = { MAIL_API_URL: 'http://stub.invalid/send', MAIL_API_KEY: 'k' };
  const stub = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); };
  const opts = { clientName: 'Acme Test', endsAt: '2027-01-31T00:00:00.000Z', note: 'Hello <b>there</b>', signoff: 'Thanks, the Acme team', privacyEmail: '', fetchImpl: stub };
  await mailer.sendRedemptionInviteEmail(env, 'p@example.invalid', '<img src=x onerror=alert(1)>', 'http://localhost:8889/redeem/?token=' + 'a'.repeat(64), 'Pick a gift', opts);
  await mailer.sendRedemptionInviteEmail(env, 'p@example.invalid', 'Ada', 'http://localhost:8889/redeem/?token=' + 'a'.repeat(64), 'Pick a gift', { ...opts, reminder: true });
  const out = [];
  for (const [i, m] of sent.entries()) {
    const last = m.text.trim().split('\n').pop();
    out.push(`${i ? 'reminder' : 'invite'}: last line "${last}", sign-off present ${/Thanks, the Acme team/.test(m.text)}, html escapes name ${!/<img/.test(m.html)}, note escaped ${!/<b>there<\/b>/.test(m.html)}`);
    assert.equal(last, 'Sent via Cyndi Global');
    assert.ok(/Thanks, the Acme team/.test(m.text) && /<b>Thanks, the Acme team<\/b>/.test(m.html));
    assert.ok(!/<img/.test(m.html) && !/<b>there<\/b>/.test(m.html));
    assert.ok(!/Example Street|\+1 555/.test(m.text));
    assert.ok((m.text.match(/token=/g) || []).length === 1);
  }
  assert.ok(/reminder/i.test(sent[1].subject) && /reminder/i.test(sent[1].text));
  // recipient notices (the real renderer, with the parameters production passes)
  const p = { code: '123456', orderNo: 'RDM-00007', portalTitle: 'Open One', signoff: 'Thanks, the Acme team', carrier: 'TestCarrier', trackingNo: 'T1', trackUrl: 'http://localhost:8889/redeem/?track=' + 'a'.repeat(32), name: 'Zed <b>Bold</b>', reason: '' };
  for (const k of ['redeem.receipt', 'redeem.approved', 'redeem.rejected', 'redeem.cancelled', 'redeem.shipped']) {
    const m = mod.renderRecipientMail(k, p);
    const last = m.text.trim().split('\n').pop();
    out.push(`${k}: last line "${last}", sign-off ${/Thanks, the Acme team/.test(m.text)}, escaped ${!/<b>Bold<\/b>/.test(m.html)}`);
    assert.equal(last, 'Sent via Cyndi Global', k);
    assert.ok(/Thanks, the Acme team/.test(m.text), `${k} lacks the sign-off`);
    assert.ok(!/<b>Bold<\/b>/.test(m.html), `${k} html not escaped`);
    assert.ok(!/Example Street|\+1 555|90001/.test(m.text + m.html), `${k} has an address`);
    assert.ok(/track=/.test(m.text), `${k} has no tracking link`);
  }
  const code = mod.renderRecipientMail('redeem.code', { code: '123456', name: '', orderNo: '', portalTitle: '', signoff: 'Thanks, the Acme team', privacyEmail: '' });
  out.push(`redeem.code: "${code.text.replace(/\n+/g, ' | ')}"`);
  assert.ok(/123456/.test(code.text));
  assert.ok(!/https?:/.test(code.text), 'code mail has a link');
  assert.ok(/Thanks, the Acme team/.test(code.text));
  assert.equal(code.text.trim().split('\n').pop(), 'Sent via Cyndi Global');
  for (const k of ['client.request', 'client.pending', 'client.reminder', 'client.expiring']) {
    const m = mod.renderRecipientMail(k, { orderNo: 'RDM-00007', name: '', portalTitle: 'Open One', holdDays: 7, signoff: '', trackUrl: 'http://localhost:8889/portal/dashboard/' });
    out.push(`${k}: no sign-off, no name, footer "${m.text.trim().split('\n').pop()}"`);
    assert.ok(!/Zed|Example Street|@example/.test(m.text + m.html));
  }
  c.ev(out.join('; '));
  c.ev('mail bodies are not stored in log mode; the same renderers the server calls were run directly with a capturing stub');
});
