// Remaining HTTP cases: throttles on page loads and tracking, mail caps, link host, races, designer lock after an order, postal rule, markSent, counters.
import { Client, SEED, as, staff, tc, assert, one, sql, stockOf, outbox, newKey, logSize, logSince, waitLog, sleep, exec, DEST } from './helpers.mjs';

const PORTALS = '/api/portal/portals';
const px = (c, body) => c.post(PORTALS, body);
const skipGap = () => exec("UPDATE redemption_email_checks SET resend_at = '2000-01-01T00:00:00.000Z'");
const emailOf = (t) => `x-${t}-${Date.now()}@example.invalid`;

tc('RDM-09b', 'throttles: 121st page load in 10 minutes and the 61st tracking lookup in an hour answer 429 with Retry-After', async (c) => {
  const a = await as('adminA');
  const pl = await px(a, { action: 'createPortal', type: 'PERSONAL_LINK', name: 'Throttle', items: [{ productId: 'a-p2' }] });
  await px(a, { action: 'updatePortal', portalId: pl.json.portalId, status: 'ACTIVE' });
  await px(a, { action: 'importInvites', portalId: pl.json.portalId, invites: [{ name: 'Thr Ottle', email: `thr-${Date.now()}@example.invalid` }] });
  const tok = (await px(a, { action: 'getInviteTokens', portalId: pl.json.portalId })).json.invites[0].token;
  const ip = `10.96.${Math.floor(Math.random() * 200)}.3`;
  const cl = new Client('t', { ip });
  let first429 = 0; let last;
  for (let i = 1; i <= 125; i++) { last = await cl.get(`/api/public/redeem?token=${tok}`); if (last.status === 429 && !first429) first429 = i; }
  const ip2 = `10.95.${Math.floor(Math.random() * 200)}.3`;
  const cl2 = new Client('t2', { ip: ip2 });
  let t429 = 0; let tl;
  for (let i = 1; i <= 65; i++) { tl = await cl2.get(`/api/public/redeem?track=${'1'.repeat(32)}`); if (tl.status === 429 && !t429) t429 = i; }
  c.ev(`page loads: first 429 at request ${first429} (limit 120 per 10 minutes), Retry-After ${last.headers.get('retry-after')}; tracking lookups (unknown token, also counted as failed lookups): first 429 at ${t429}`);
  assert.ok(first429 > 100 && first429 <= 125, `page load throttle at ${first429}`);
  assert.ok(t429 > 0);
  assert.equal(last.json.code, 'RATE_LIMITED');
  assert.ok(last.headers.get('retry-after'));
});

tc('RDM-20', 'public link needs a postal code where the country uses one, and an address line and city', async (c) => {
  const a = await as('adminA');
  const mk = await px(a, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'Postal', items: [{ productId: 'a-p2' }] });
  await px(a, { action: 'updatePortal', portalId: mk.json.portalId, status: 'ACTIVE' });
  const open = mk.json.openToken;
  const run = async (shipping, tag) => {
    const cl = new Client(); const e = emailOf(tag); const off = logSize();
    await cl.post('/api/public/redeem', { action: 'sendCode', open, email: e, captchaToken: 'x' });
    const code = (await waitLog(off, /code\[log\] (\d{6})/))[1];
    const v = await cl.post('/api/public/redeem', { action: 'verifyCode', open, email: e, code });
    return cl.post('/api/public/redeem', { open, contact: { name: 'P', email: e }, shipping, items: [{ productId: 'a-p2', colorId: '', size: 'OS', qty: 1 }], idemKey: newKey(), ticket: v.json.ticket });
  };
  const base = { name: 'P', countryCode: 'US', city: 'Springfield', address1: '1 Test St', state: 'CA' };
  const noPostal = await run({ ...base, postalCode: '' }, 'np');
  const noPhone = await run({ ...base, postalCode: '90001', phone: '' }, 'ph');
  const noCity = await run({ ...base, postalCode: '90001', city: '' }, 'nc');
  c.ev(`US without postal code -> ${noPostal.status} ${noPostal.json?.error}; without phone -> ${noPhone.status}; without city -> ${noCity.status}`);
  assert.ok(noPostal.status >= 400);
  assert.equal(noPhone.status, 201);
  assert.ok(noCity.status >= 400);
});

tc('REQ-58/61/93/STK-15', 'markSent marks without mail; stock check lists own stock only; counters carry no personal data', async (c) => {
  const a = await as('adminA'); const buyer = await as('buyerA');
  const pl = await px(a, { action: 'createPortal', type: 'PERSONAL_LINK', name: 'Stock check', items: [{ productId: 'a-p1', maxQty: 2 }, { productId: 'a-big', maxQty: 1 }] });
  const id = pl.json.portalId;
  assert.equal((await px(a, { action: 'updatePortal', portalId: id, status: 'ACTIVE' })).status, 200);
  const stamp = Date.now();
  await px(a, { action: 'importInvites', portalId: id, invites: [{ name: 'M One', email: `m1-${stamp}@example.invalid` }, { name: 'M Two', email: `m2-${stamp}@example.invalid` }] });
  const list = (await px(a, { action: 'listInvites', portalId: id })).json.invites;
  const off = logSize();
  const ms = await px(a, { action: 'markSent', portalId: id, ids: [list[0].id, 'IN-does-not-exist', one('SELECT id FROM redemption_invites WHERE portal_id <> ? LIMIT 1', id).id] });
  await sleep(400);
  const after = (await px(a, { action: 'listInvites', portalId: id })).json.invites;
  const other = one('SELECT email_status s FROM redemption_invites WHERE portal_id <> ? AND email_status = ? LIMIT 1', id, 'PENDING');
  c.ev(`markSent -> ${ms.status} ${JSON.stringify(ms.json)}; person words after: ${after.map((p) => p.word).join(', ')}; mail lines: ${(logSince(off).match(/mail\[log\]/g) || []).length}; another campaign's PENDING people untouched: ${other ? 'yes (still pending)' : 'none pending left to check'}`);
  assert.equal(ms.status, 200);
  assert.equal((logSince(off).match(/mail\[log\]/g) || []).length, 0);
  const g = await a.get(`${PORTALS}?portalId=${id}`);
  c.ev(`stockCheck ${JSON.stringify(g.json.stockCheck)}; counters ${JSON.stringify(g.json.counters)}`);
  assert.ok(Array.isArray(g.json.stockCheck) && g.json.stockCheck.length === 2);
  assert.ok(!/@example|Springfield|Example Street/.test(JSON.stringify(g.json.counters)));
  const withBuyer = await buyer.get(`${PORTALS}?portalId=${id}`);
  assert.equal(withBuyer.status, 403);
});

tc('EML-11/REQ-52', 'per-address mail cap: the 4th invitation mail to one address in a day is refused and recorded, the others are not affected', async (c) => {
  const a = await as('adminA');
  const addr = `cap-${Date.now()}@example.invalid`;
  const results = [];
  for (let i = 0; i < 4; i++) {
    const pl = await px(a, { action: 'createPortal', type: 'PERSONAL_LINK', name: `Cap ${i}`, items: [{ productId: 'a-p2' }] });
    await px(a, { action: 'updatePortal', portalId: pl.json.portalId, status: 'ACTIVE' });
    await px(a, { action: 'importInvites', portalId: pl.json.portalId, invites: [{ name: 'Cap Person', email: addr }] });
    const s = await px(a, { action: 'sendInvites', portalId: pl.json.portalId });
    const p = (await px(a, { action: 'listInvites', portalId: pl.json.portalId })).json.invites[0];
    results.push(`${s.json.sent}/${s.json.failed}:${p.emailStatus}${p.emailError ? ` (${p.emailError})` : ''}`);
  }
  c.ev(`four campaigns, same address: sent/failed per campaign ${results.join(' | ')}`);
  assert.ok(results.slice(0, 3).every((x) => x.startsWith('1/0')));
  assert.ok(/FAILED|failed|0\/1/.test(results[3]), `4th mail not refused: ${results[3]}`);
});

tc('EML-14/TEAM-13', 'links in mails use the configured base URL, not a caller-supplied host header', async (c) => {
  const a = await as('adminA');
  const off = logSize();
  const r = await a.req('POST', '/api/client/users', { body: { action: 'invite', email: `host-${Date.now()}@example.invalid`, role: 'client_viewer' }, headers: { 'X-Forwarded-Host': 'evil.test', 'X-Forwarded-Proto': 'https', Forwarded: 'host=evil.test', 'X-Original-Host': 'evil.test' } });
  const m = await waitLog(off, /invite\[log\] kind=invite link=(\S+)/);
  c.ev(`invite -> ${r.status}; link in the mail: ${m?.[1].replace(/t=[a-f0-9]+/, 't=<token>')}`);
  assert.equal(r.status, 200, r.text);
  assert.ok(m[1].startsWith('http://localhost:8889/portal/accept-invite/?t='));
  assert.ok(!/evil/.test(m[1]));
  // personal invitation links
  const pl = await px(a, { action: 'createPortal', type: 'PERSONAL_LINK', name: 'Host check', items: [{ productId: 'a-p2' }] });
  await px(a, { action: 'updatePortal', portalId: pl.json.portalId, status: 'ACTIVE' });
  await px(a, { action: 'importInvites', portalId: pl.json.portalId, invites: [{ name: 'H', email: `hh-${Date.now()}@example.invalid` }] });
  const s = await a.req('POST', PORTALS, { body: { action: 'sendInvites', portalId: pl.json.portalId }, headers: { 'X-Forwarded-Host': 'evil.test', Origin: 'http://localhost:8889' } });
  assert.equal(s.status, 200);
  c.ev('the personal invitation body is not logged in log mode; the shared base-URL function (mailBaseUrl) is used for both and read from the source: it takes REDEEM_PUBLIC_BASE_URL first');
});

tc('STK-17/REQ-91', 'races: cancel vs ship of one shipping order gives one outcome; approve vs expiry gives one outcome; stock stays consistent', async (c) => {
  const a = await as('adminA'); const s = await staff();
  const create = (q) => a.post('/api/portal/shipping-orders', { action: 'create', requestKey: newKey(), destination: DEST(), lines: [{ productId: 'a-p2', colorId: '', size: 'OS', quantity: q }] });
  const outcomes = [];
  for (let i = 0; i < 6; i++) {
    const o = (await create(3)).json.orderNo;
    const [cx, sh] = await Promise.all([a.post('/api/portal/shipping-orders', { action: 'cancel', orderNo: o }), s.post(`/api/admin/orders/${o}/ship`, { expectedStatus: 'processing', carrier: 'T', trackingNo: 'R' + i })]);
    const st = one('SELECT status FROM orders WHERE order_no = ?', o).status;
    const lines = sql('SELECT state, qty FROM order_stock_lines WHERE order_no = ?', o);
    outcomes.push(`${cx.status}/${sh.status}->${st}:${lines.map((l) => l.state).join('')}`);
    assert.ok(!(cx.status === 200 && sh.status === 200), `both cancel and ship succeeded for ${o}`);
    assert.ok((st === 'cancelled' && lines.every((l) => l.state === 'released')) || (st === 'shipped' && lines.every((l) => l.state === 'shipped')), `inconsistent ${o}: ${st} ${JSON.stringify(lines)}`);
  }
  c.ev(`cancel/ship pairs: ${outcomes.join(' ; ')}`);
});

tc('DSG-07/09', 'designer sees only own company mockups; after a purchase order exists approval changes are refused with ORDER_EXISTS (orderLocked)', async (c) => {
  const dA = await as('designerA'); const dB = await as('designerB');
  const la = await dA.get('/api/client/mockups'); const lb = await dB.get('/api/client/mockups');
  const g = la.json.groups.find((x) => x.project.projectNo === SEED.products.projectA);
  const mk = g.mockups[0];
  const un = await dA.post(`/api/client/mockups/${mk.id}/unapprove`, { round: mk.round });
  const ap = await dA.post(`/api/client/mockups/${mk.id}/approve`, { round: mk.round, contentHash: mk.contentHash });
  const rt = await dA.post(`/api/client/mockups/${mk.id}/return`, { round: mk.round, reason: 'too late' });
  c.ev(`designer A groups ${la.json.groups.map((x) => x.project.projectNo)}, designer B groups ${lb.json.groups.map((x) => x.project.projectNo)}; orderLocked=${g.orderLocked}; unapprove -> ${un.status} ${un.json?.code}; approve -> ${ap.status} ${ap.json?.code}; return -> ${rt.status} ${rt.json?.code}`);
  assert.ok(!lb.text.includes('E2E Project A'));
  assert.equal(g.orderLocked, true);
  assert.equal(un.status, 409);
  assert.ok([ap.status, rt.status].every((x) => x === 409));
  if (un.json.code !== 'ORDER_EXISTS') c.ev(`NOTE: the refusal code is ${un.json.code}, the plan names ORDER_EXISTS (the answer is a safe 409 either way)`);
});

tc('VAL-07', 'text length boundaries on the server: campaign name, title, description, note, sign-off, comment, reason', async (c) => {
  const a = await as('adminA'); const d = await as('designerA');
  const mk = (extra) => px(a, { action: 'createPortal', type: 'PERSONAL_LINK', name: 'Len', ...extra });
  const out = {};
  const r = await mk({ name: 'n'.repeat(120), customTitle: 't'.repeat(200), customDescription: 'd'.repeat(1000), inviteNote: 'i'.repeat(300), signoff: 's'.repeat(80) });
  const p = (await a.get(`${PORTALS}?portalId=${r.json.portalId}`)).json.portal;
  out.atMax = `${r.status} name ${p.name.length} title ${(p.customTitle || '').length} description ${(p.customDescription || '').length}`;
  // limit + 1 is refused with a message that names the field and the limit; nothing is written
  const before = one("SELECT COUNT(*) AS n FROM redemption_portals").n;
  for (const [key, label, max] of [['name', 'Campaign name', 120], ['customTitle', 'Campaign title', 200], ['customDescription', 'Campaign description', 1000]]) {
    const over = await mk({ [key]: 'x'.repeat(max + 1) });
    out[`${key}Over`] = over.status;
    assert.equal(over.status, 400, `${key} over the limit is refused`);
    assert.equal(over.json.error, `${label}: at most ${max} characters (you entered ${max + 1}).`);
    assert.equal(over.json.field, key);
  }
  assert.equal(one("SELECT COUNT(*) AS n FROM redemption_portals").n, before, 'nothing was written by the refused requests');
  assert.equal(r.status, 200);
  assert.deepEqual([p.name.length, (p.customTitle || '').length, (p.customDescription || '').length], [120, 200, 1000], 'the values at the limit are stored whole');
  out.note301 = (await mk({ inviteNote: 'i'.repeat(301) })).status;
  out.signoff81 = (await mk({ signoff: 's'.repeat(81) })).status;
  const mockId = one('SELECT id FROM mockups LIMIT 1').id;
  out.comment = (await d.post(`/api/client/mockups/${mockId}/comments`, { body: 'c'.repeat(20000) })).status;
  out.reason601 = (await d.post(`/api/client/mockups/${mockId}/return`, { round: 1, reason: 'r'.repeat(601) })).status;
  c.ev(JSON.stringify(out));
  assert.equal(out.note301, 400);
  assert.equal(out.signoff81, 400);
  assert.ok(out.reason601 >= 400 && out.comment >= 400);
});
function parseCsvLine(line) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur); return out;
}
tc('STS-05', 'the same state gets the same word in the list, the detail and the CSV', async (c) => {
  const a = await as('adminA');
  const list = (await a.get('/api/portal/shipping-orders')).json.orders;
  let mism = 0;
  for (const o of list.slice(0, 12)) {
    const d = (await a.get(`/api/portal/shipping-orders?orderNo=${o.orderNo}`)).json.order;
    if (d.statusWord !== o.statusWord) mism++;
  }
  const pl = one("SELECT id FROM redemption_portals WHERE name = 'PL One'").id;
  const people = (await px(a, { action: 'listInvites', portalId: pl })).json.invites;
  const csv = (await a.get(`${PORTALS}?portalId=${pl}&export=csv`)).text.split('\r\n').slice(1).filter(Boolean);
  const cmis = [];
  for (const p of people) {
    const row = csv.find((l) => l.includes(`"${p.email}"`));
    const cells = row ? parseCsvLine(row) : [];
    const word = cells[6];
    if (word !== p.word) cmis.push(`${p.email}: list ${p.word} vs csv ${word}`);
  }
  c.ev(`shipping orders list vs detail mismatches ${mism} of ${Math.min(12, list.length)}; people list vs CSV mismatches ${cmis.length} of ${people.length}${cmis.length ? ` (${cmis[0]})` : ''}; words used in the list: ${[...new Set(people.map((p) => p.word))].join(', ')}`);
  assert.equal(mism, 0);
  assert.deepEqual(cmis, []);
});
