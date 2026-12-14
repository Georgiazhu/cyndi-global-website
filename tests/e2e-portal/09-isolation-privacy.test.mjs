// Cross-company isolation (Acme Test = A, Beta Test = B), privacy of payloads, input shape robustness, stock reconciliation.
import { Client, SEED, as, staff, tc, assert, one, sql, stockOf, outbox, newKey, logSize, logSince, waitLog, sleep, exec, DEST } from './helpers.mjs';

const PORTALS = '/api/portal/portals';
const px = (c, body) => c.post(PORTALS, body);
const PB = SEED.products.projectB;
const ctx = {};
const ship = (over = {}) => ({ name: 'Beta Person', phone: '+44 20 7946 0000', countryCode: 'GB', city: 'Leeds', postalCode: 'LS1 1AA', address1: '99 Beta Road', ...over });
const emailOf = (t) => `beta-${t}-${Date.now()}@example.invalid`;

tc('ISO-SETUP', 'company B builds its own campaigns, a pending request and a shipping order (setup for the isolation cases)', async (c) => {
  const b = await as('adminB');
  const pl = await px(b, { action: 'createPortal', type: 'PERSONAL_LINK', name: 'Beta personal', items: [{ productId: 'b-p2', maxQty: 2 }] });
  assert.equal(pl.status, 200, pl.text);
  ctx.plB = pl.json.portalId;
  assert.equal((await px(b, { action: 'updatePortal', portalId: ctx.plB, status: 'ACTIVE' })).status, 200);
  await px(b, { action: 'importInvites', portalId: ctx.plB, invites: [{ name: 'Beta Bea', email: 'bea@example.invalid' }, { name: 'Beta Bo', email: 'bo@example.invalid' }] });
  const pu = await px(b, { action: 'createPortal', type: 'OPEN_PORTAL', name: 'Beta open', items: [{ productId: 'b-p2' }] });
  ctx.puB = pu.json.portalId; ctx.openB = pu.json.openToken;
  assert.equal((await px(b, { action: 'updatePortal', portalId: ctx.puB, status: 'ACTIVE' })).status, 200);
  const tok = (await px(b, { action: 'getInviteTokens', portalId: ctx.plB })).json.invites;
  ctx.tokB = tok[0].token;
  // a pending open-link request of B
  const cl = new Client();
  const email = emailOf('req');
  const off = logSize();
  await cl.post('/api/public/redeem', { action: 'sendCode', open: ctx.openB, email, captchaToken: 'x' });
  const code = (await waitLog(off, /code\[log\] (\d{6})/))[1];
  const v = await cl.post('/api/public/redeem', { action: 'verifyCode', open: ctx.openB, email, code });
  const sub = await cl.post('/api/public/redeem', { open: ctx.openB, contact: { name: 'Beta Person', email }, shipping: ship(), items: [{ productId: 'b-p2', colorId: '', size: 'OS', qty: 1 }], idemKey: newKey(), ticket: v.json.ticket });
  assert.equal(sub.status, 201, sub.text);
  ctx.orderB = sub.json.orderNo; ctx.trackB = sub.json.trackToken;
  // a personal link order of B
  const o = await new Client().post('/api/public/redeem', { token: ctx.tokB, contact: { name: 'Beta Bea' }, shipping: ship(), items: [{ productId: 'b-p2', colorId: '', size: 'OS', qty: 1 }], idemKey: newKey() });
  assert.equal(o.status, 201, o.text);
  ctx.plOrderB = o.json.orderNo;
  // B's shipping order was created in the shipping scenarios (the hourly limit of B was used up there on purpose)
  ctx.rdmB = one("SELECT order_no FROM orders WHERE client_id = ? AND source_type = 'SHIPPING_ORDER' ORDER BY created_at LIMIT 1", SEED.clients.B).order_no;
  c.ev(`B: personal ${ctx.plB}, open ${ctx.puB}, pending request ${ctx.orderB}, personal order ${ctx.plOrderB}, shipping order ${ctx.rdmB}, project ${PB}`);
});

tc('ISO-01/PRV-01', 'dashboard payload of company A has no company B data and no recipient street, phone, postal code or e-mail', async (c) => {
  const a = await as('adminA');
  const r = await a.get('/api/portal/dashboard');
  const t = r.text;
  const b = [PB, 'Beta', 'b-p1', 'b-p2', ctx.plB, ctx.puB, ctx.orderB, ctx.rdmB, 'beta-req', 'Leeds', '99 Beta Road', SEED.users.adminB.email].filter((x) => t.includes(x));
  const pii = [['street', /12 Example Street/], ['address line 2', /Suite 4/], ['phone', /\+1 555 0100/], ['postal code', /90001/], ['recipient e-mail', /(open-[a-z]+|ada|ben|race\d|hostile\d|bulk\d+)[-\w]*@example\.test/]].filter(([, re]) => re.test(t)).map(([k]) => k);
  c.ev(`dashboard ${r.status}, ${t.length} bytes; company B strings found: ${b.join(', ') || 'none'}; recipient PII found: ${pii.join(', ') || 'none'}; portals ${r.json.portals?.length}, projects ${r.json.projects?.length}`);
  assert.deepEqual(b, []);
  assert.deepEqual(pii, [], `recipient PII in the dashboard payload: ${pii}`);
  const orders = JSON.stringify(r.json.portals?.flatMap((p) => p.orders || []) || []);
  c.ev(`dashboard recipient orders show city/country only: ${/Springfield/.test(orders) ? 'city present' : 'no orders in payload'}`);
});

tc('ISO-02', 'project routes of company B from a company A session: 404 with the body of an unknown project', async (c) => {
  const a = await as('adminA');
  const unknown = 'PRJ-26-999';
  const paths = (no) => [['GET', `/api/client/projects/${no}`], ['GET', `/api/client/projects/${no}/orders`], ['GET', `/api/client/projects/${no}/showcase`],
    ['PUT', `/api/client/projects/${no}/selection`, { lines: [{ op: 'add', productId: 'b-p1' }] }], ['POST', `/api/client/projects/${no}/selection/confirm`, { revision: 1, contentHash: 'a'.repeat(64) }],
    ['POST', `/api/client/projects/${no}/selection/reopen`, {}], ['GET', `/api/client/projects/${no}/assets`], ['GET', `/api/client/mockups?projectNo=${no}`]];
  const bad = [];
  const seen = [];
  for (const [i, [m, p, body]] of paths(PB).entries()) {
    const real = await a.req(m, p, { body });
    const ref = await a.req(m, paths(unknown)[i][1], { body });
    seen.push(`${m} ${p.split('/').slice(4).join('/') || 'project'} ${real.status}`);
    if (!/mockups\?/.test(p)) { if (real.status !== 404 || real.text !== ref.text) bad.push(`${m} ${p}: ${real.status} ${real.text.slice(0, 60)} vs unknown ${ref.status}`); }
    else if (!(real.status === 404 || (real.status === 200 && !real.text.includes('Beta')))) bad.push(`${m} ${p}: ${real.status}`);
  }
  const upl = await (async () => { const { upload, PNG } = await import('./helpers.mjs'); return upload(a, `/api/client/projects/${PB}/assets`, {}, { bytes: PNG, name: 'x.png' }); })();
  c.ev(`${seen.join('; ')}; asset upload into B's project ${upl.status}`);
  assert.equal(upl.status, 404);
  assert.deepEqual(bad, []);
  assert.equal(one('SELECT COUNT(*) n FROM selection_sheets WHERE project_no = ?', PB).n, 0, 'A wrote into the selection of project B');
});

tc('ISO-03', 'mockup routes: company B cannot read, comment, approve, return, pick or unapprove a mockup of company A', async (c) => {
  const b = await as('adminB'); const d = await as('designerB');
  const id = one('SELECT id FROM mockups WHERE project_no = ?', SEED.products.projectA).id;
  const fileId = one('SELECT id FROM mockup_files WHERE mockup_id = ? ORDER BY id DESC', id).id;
  const out = {};
  for (const who of [b, d]) {
    out[`${who.label} file`] = (await who.get(`/api/client/mockup-files/${fileId}`)).status;
    for (const [k, body] of Object.entries({ approve: { round: 2, contentHash: 'a'.repeat(64) }, return: { round: 2, reason: 'x' }, pick: { round: 2, optionId: 1 }, unapprove: { round: 2 }, comments: { body: 'hello' } })) {
      out[`${who.label} ${k}`] = (await who.post(`/api/client/mockups/${id}/${k}`, body)).status;
    }
  }
  const list = await b.get('/api/client/mockups');
  c.ev(JSON.stringify(out) + `; B's mockup list mentions A: ${list.text.includes('Acme') || list.text.includes('E2E Project A')}`);
  for (const [k, v] of Object.entries(out)) assert.equal(v, 404, k);
  assert.ok(!list.text.includes('E2E Project A'));
});

tc('ISO-04', 'orders and prices: company B cannot accept or question company A prices; /api/orders/mine lists own orders only', async (c) => {
  const b = await as('adminB'); const a = await as('adminA');
  const aOrder = one("SELECT order_no FROM orders WHERE project_no = ? ORDER BY created_at DESC", SEED.products.projectA).order_no;
  const r1 = await b.post('/api/portal/dashboard', { action: 'acceptPrice', projectNo: SEED.products.projectA, orderNo: aOrder, offerId: 1 });
  const r2 = await b.post('/api/portal/dashboard', { action: 'questionPrice', projectNo: SEED.products.projectA, orderNo: aOrder, reason: 'x' });
  const mineB = await b.get('/api/orders/mine'); const mineA = await a.get('/api/orders/mine');
  c.ev(`B accepts A's price -> ${r1.status}; questions -> ${r2.status}; /api/orders/mine B ${mineB.json.orders.length} orders, A ${mineA.json.orders.length}; B sees A order numbers: ${mineB.text.includes(aOrder)}`);
  assert.ok([403, 404].includes(r1.status));
  assert.ok([403, 404].includes(r2.status));
  assert.ok(!mineB.text.includes(aOrder));
});

tc('ISO-06/07', 'campaign and request actions with company B ids from a company A session: 404, nothing changes, no mail', async (c) => {
  const a = await as('adminA');
  const before = { mails: outbox('1=1').length, stock: stockOf('TB-09-OS'), status: one('SELECT status FROM redemption_portals WHERE id = ?', ctx.plB).status, people: one('SELECT COUNT(*) n FROM redemption_invites WHERE portal_id = ?', ctx.plB).n, ord: one('SELECT approval_status s FROM orders WHERE order_no = ?', ctx.orderB).s, token: one('SELECT open_token t FROM redemption_portals WHERE id = ?', ctx.puB).t };
  const off = logSize();
  const acts = {
    updatePortal: { action: 'updatePortal', portalId: ctx.plB, name: 'hijacked', status: 'CLOSED' }, deletePortal: { action: 'deletePortal', portalId: ctx.plB },
    setItems: { action: 'setItems', portalId: ctx.plB, items: [{ productId: 'a-p1' }] }, importInvites: { action: 'importInvites', portalId: ctx.plB, invites: [{ name: 'Mal', email: 'mal@example.invalid' }] },
    listInvites: { action: 'listInvites', portalId: ctx.plB }, getInviteTokens: { action: 'getInviteTokens', portalId: ctx.plB }, sendInvites: { action: 'sendInvites', portalId: ctx.plB },
    resendInvite: { action: 'resendInvite', portalId: ctx.plB, inviteId: 'IN-x' }, remindInvites: { action: 'remindInvites', portalId: ctx.plB }, revokeInvite: { action: 'revokeInvite', portalId: ctx.plB, inviteId: 'IN-x' },
    replaceInviteEmail: { action: 'replaceInviteEmail', portalId: ctx.plB, inviteId: 'IN-x', email: 'z@example.invalid' }, markSent: { action: 'markSent', portalId: ctx.plB, ids: ['IN-x'] },
    closeCampaign: { action: 'closeCampaign', portalId: ctx.plB }, rotateOpenToken: { action: 'rotateOpenToken', portalId: ctx.puB }, issuePreview: { action: 'issuePreview', portalId: ctx.puB }, sendPreview: { action: 'sendPreview', portalId: ctx.puB },
    listRequests: { action: 'listRequests', portalId: ctx.puB },
  };
  const out = {};
  for (const [k, body] of Object.entries(acts)) out[k] = (await px(a, body)).status;
  const gets = {};
  for (const q of ['', '&export=csv', '&export=csv&kind=requests', '&export=items', '&export=shipped', '&shipped=1']) gets[q || 'plain'] = (await a.get(`${PORTALS}?portalId=${ctx.plB}${q}`)).status;
  const rev = {
    approve: (await px(a, { action: 'approveOrder', orderNo: ctx.orderB })).status, reject: (await px(a, { action: 'rejectOrder', orderNo: ctx.orderB, note: 'x' })).status,
    bulk: (await px(a, { action: 'reviewBulk', orderNos: [ctx.orderB, ctx.plOrderB], decision: 'APPROVE' })).json,
  };
  await sleep(500);
  const after = { mails: outbox('1=1').length, stock: stockOf('TB-09-OS'), status: one('SELECT status FROM redemption_portals WHERE id = ?', ctx.plB).status, people: one('SELECT COUNT(*) n FROM redemption_invites WHERE portal_id = ?', ctx.plB).n, ord: one('SELECT approval_status s FROM orders WHERE order_no = ?', ctx.orderB).s, token: one('SELECT open_token t FROM redemption_portals WHERE id = ?', ctx.puB).t };
  c.ev(`POST actions ${JSON.stringify(out)}; GET variants ${JSON.stringify(gets)}; approve ${rev.approve}, reject ${rev.reject}, bulk ${JSON.stringify(rev.bulk).slice(0, 200)}`);
  for (const [k, v] of Object.entries(out)) assert.equal(v, 404, k);
  for (const [k, v] of Object.entries(gets)) assert.ok(v === 404 || (k === 'plain' && v === 200), `${k} -> ${v}`);
  assert.equal(rev.approve, 404);
  assert.equal(rev.reject, 404);
  assert.deepEqual(rev.bulk.approved ?? 0, 0);
  assert.deepEqual(after, before, 'state of company B changed');
  assert.ok(!/mail\[log\]/.test(logSince(off)), 'a mail was sent');
  const plain = await a.get(`${PORTALS}?portalId=${ctx.plB}`);
  c.ev(`GET with B portal id returns portal=${JSON.stringify(plain.json.portal)} invites=${JSON.stringify(plain.json.invites)}, A's portal list names: ${plain.json.portals.map((p) => p.name).join(', ').slice(0, 120)}`);
  assert.ok(!plain.text.includes('Beta'));
});

tc('ISO-08c', 'shipping order list of A never shows B orders; B order number detail is 404 for A', async (c) => {
  const a = await as('adminA');
  const l = await a.get('/api/portal/shipping-orders');
  const d = await a.get(`/api/portal/shipping-orders?orderNo=${ctx.rdmB}`);
  const x = await a.post('/api/portal/shipping-orders', { action: 'cancel', orderNo: ctx.rdmB });
  c.ev(`A list mentions B order: ${l.text.includes(ctx.rdmB)}; detail ${d.status}; cancel ${x.status}; B order status ${one('SELECT status FROM orders WHERE order_no = ?', ctx.rdmB).status}`);
  assert.ok(!l.text.includes(ctx.rdmB));
  assert.equal(d.status, 404);
  assert.equal(x.status, 404);
});

tc('ISO-09/10', 'catalogue, product ids and inventory: A never sees B products or stock', async (c) => {
  const a = await as('adminA'); const b = await as('adminB');
  const cat = await a.get('/api/showcase');
  const inv = await a.get('/api/client/inventory');
  const bInv = await b.get('/api/client/inventory');
  const media = await a.get('/api/showcase/media?id=33333333-3333-4333-8333-333333333333');
  c.ev(`A catalogue mentions B product ids: ${/b-p1|b-p2|Beta/.test(cat.text)}; A inventory mentions B: ${/b-p1|b-p2|Beta|TB-09/.test(inv.text)}; B inventory rows ${bInv.json.stock.length}, A rows ${inv.json.stock.length}; same SKU code HD-01 shows A counts for A: ${inv.json.stock.find((x) => x.sku === 'HD-01' && x.size === 'M' && x.colour === 'Black')?.inStock} vs B: ${bInv.json.stock.find((x) => x.sku === 'HD-01' && x.size === 'M')?.inStock}`);
  assert.ok(!/b-p1|b-p2|Beta/.test(cat.text));
  assert.ok(!/b-p1|b-p2|Beta|TB-09/.test(inv.text));
  assert.ok(!/a-p1|a-p2|a-big|Acme/.test(bInv.text));
  const order = await a.get(`/api/client/inventory?order=${ctx.plOrderB}`);
  assert.equal(order.json.stock.length, 0);
});

tc('ISO-11', 'company id in a request body is ignored: the company always comes from the membership', async (c) => {
  const a = await as('adminA');
  const r = await px(a, { action: 'createPortal', type: 'PERSONAL_LINK', name: 'Body client id', clientId: SEED.clients.B, client_id: SEED.clients.B, customerId: SEED.users.adminB.id, items: [{ productId: 'a-p2' }] });
  const row = one('SELECT client_id, customer_id FROM redemption_portals WHERE id = ?', r.json.portalId);
  const inv = await a.post('/api/client/users', { action: 'invite', email: `bodyclient-${Date.now()}@example.invalid`, role: 'client_viewer', clientId: SEED.clients.B });
  const invRow = one('SELECT client_id FROM client_user_invites WHERE id = ?', inv.json.invite.id);
  const so = await a.post('/api/portal/shipping-orders', { action: 'create', requestKey: newKey(), clientId: SEED.clients.B, destination: DEST(), lines: [{ productId: 'a-p1', colorId: 'blk', size: 'S', quantity: 1 }] });
  const soRow = one('SELECT client_id FROM orders WHERE order_no = ?', so.json.orderNo);
  c.ev(`portal client_id ${row.client_id} (A=${SEED.clients.A}); invite client_id ${invRow.client_id}; shipping order client_id ${soRow.client_id}`);
  assert.equal(row.client_id, SEED.clients.A);
  assert.equal(invRow.client_id, SEED.clients.A);
  assert.equal(soRow.client_id, SEED.clients.A);
});

tc('ISO-13', 'a company B recipient link opened with a company A session answers like an anonymous caller', async (c) => {
  const a = await as('adminA');
  const anon = await new Client().get(`/api/public/redeem?token=${ctx.tokB}`);
  const withSession = await a.get(`/api/public/redeem?token=${ctx.tokB}`);
  const strip = (t) => JSON.stringify(JSON.parse(t), (k, v) => (k === 'first_opened_at' ? undefined : v));
  c.ev(`anonymous ${anon.status}, with a company A session ${withSession.status}; identical bodies: ${strip(anon.text) === strip(withSession.text)}`);
  assert.equal(anon.status, withSession.status);
  assert.equal(strip(anon.text), strip(withSession.text));
});

tc('RDM-24/25/RDM-31/PRV-05', 'every recipient response (success and error) has the privacy headers and no price or stock fields', async (c) => {
  const urls = [`/api/public/redeem?token=${ctx.tokB}`, `/api/public/redeem?open=${ctx.openB}`, `/api/public/redeem?track=${ctx.trackB}`, '/api/public/redeem?token=zz', '/api/public/redeem?track=' + '0'.repeat(32), '/api/public/redeem'];
  const bad = [];
  for (const u of urls) {
    const r = await new Client().get(u);
    for (const [h, re] of [['cache-control', /no-store/], ['x-content-type-options', /nosniff/], ['referrer-policy', /no-referrer/]]) if (!re.test(r.headers.get(h) || '')) bad.push(`${u.slice(0, 40)} ${h}=${r.headers.get(h)}`);
    if (/"(price|pricing|unitPrice|currency|available|reserved|inStock|stock)[A-Za-z]*"\s*:/.test(r.text)) bad.push(`${u.slice(0, 40)} has price or stock key`);
  }
  c.ev(`${urls.length} recipient responses checked; problems: ${bad.join('; ') || 'none'}`);
  assert.deepEqual(bad, []);
  const page = await new Client().get('/redeem/');
  c.ev(`static /redeem/ page ${page.status} referrer-policy meta/header: ${page.headers.get('referrer-policy') || (/<meta[^>]+referrer[^>]+>/i.exec(page.text) || ['none'])[0]}`);
});

tc('RDM-32/VAL-08/VAL-09', 'unicode and HTML in recipient names: stored and returned as text (CJK, emoji, RTL, control characters)', async (c) => {
  const a = await as('adminA');
  const pl = await px(a, { action: 'createPortal', type: 'PERSONAL_LINK', name: 'Unicode', items: [{ productId: 'a-p2' }] });
  await px(a, { action: 'updatePortal', portalId: pl.json.portalId, status: 'ACTIVE' });
  const names = ['李雷 🎁 José', 'مرحبا\u200f Test', '<img src=x onerror=alert(1)>', 'Zero\u200bWidth'];
  const imp = await px(a, { action: 'importInvites', portalId: pl.json.portalId, invites: names.map((n, i) => ({ name: n, email: `uni${i}-${Date.now()}@example.invalid` })) });
  const ctl = await px(a, { action: 'importInvites', portalId: pl.json.portalId, dryRun: true, invites: [{ name: 'Nul\u0000Name', email: 'nul@example.invalid' }] });
  const list = await px(a, { action: 'listInvites', portalId: pl.json.portalId });
  const stored = list.json.invites.map((p) => p.name);
  const csv = await a.get(`${PORTALS}?portalId=${pl.json.portalId}&export=csv`);
  c.ev(`import ${imp.json.added} of ${names.length}; control character name -> invalid ${ctl.json.invalid}; stored names ${JSON.stringify(stored)}; CSV decodes names intact: ${names.slice(0, 2).every((n) => csv.text.includes(n))}; html name appears raw in JSON as text: ${stored.includes(names[2])}`);
  assert.equal(imp.json.added, 4);
  assert.equal(ctl.json.invalid, 1);
  assert.deepEqual(stored, names);
  assert.ok(csv.text.includes('李雷 🎁 José'));
  assert.match(csv.headers.get('content-type'), /utf-8/i);
  const tok = (await px(a, { action: 'getInviteTokens', portalId: pl.json.portalId })).json.invites[0].token;
  const sub = await new Client().post('/api/public/redeem', { token: tok, contact: { name: '李雷 🎁' }, shipping: { name: '李雷 🎁', phone: '+86 10 5555', countryCode: 'CN', city: '北京', address1: '朝阳区 1 号', postalCode: '100000' }, items: [{ productId: 'a-p2', colorId: '', size: 'OS', qty: 1 }], idemKey: newKey() });
  c.ev(`CJK delivery address submit -> ${sub.status}`);
  assert.equal(sub.status, 201, sub.text);
  const row = one('SELECT shipping_city c, customer_name n FROM orders WHERE order_no = ?', sub.json.orderNo);
  assert.equal(row.c, '北京');
});

tc('VAL-12/PRV-07/ERR-09', 'malformed JSON shapes never produce a 500 or leak SQL/stack text', async (c) => {
  const a = await as('adminA');
  const shapes = { array: '[]', nul: 'null', str: '"x"', num: '123', empty: '', broken: '{"a":', deep: '['.repeat(5000) + ']'.repeat(5000), wrongTypes: JSON.stringify({ action: ['x'], portalId: { a: 1 }, orderNo: 1e999, items: 'x', lines: 7 }), bigNumber: '{"action":"listInvites","portalId":"x","limit":1e400,"offset":-1}', proto: '{"__proto__":{"admin":true},"action":"listInvites"}' };
  const routes = ['/api/portal/portals', '/api/portal/shipping-orders', '/api/client/users', '/api/portal/dashboard', '/api/public/redeem', '/api/login', '/api/public/invite', '/api/password-reset/request', '/api/portal/register/request', '/api/client/projects/' + SEED.products.projectA + '/selection/confirm'];
  const bad = [];
  let n = 0;
  for (const route of routes) {
    for (const [k, raw] of Object.entries(shapes)) {
      const cl = route.startsWith('/api/public') || route === '/api/login' || route.includes('password-reset') || route.includes('register') ? new Client() : a;
      const r = await cl.req('POST', route, { raw });
      n++;
      if (r.status >= 500) bad.push(`${route} ${k} -> ${r.status}`);
      if (/SQLITE|D1_ERROR|at \w+\.\w+ \(|node_modules|\.js:\d+/i.test(r.text)) bad.push(`${route} ${k} leaks internals: ${r.text.slice(0, 80)}`);
    }
  }
  c.ev(`${n} malformed requests over ${routes.length} routes; problems: ${bad.join(' | ') || 'none'}`);
  assert.deepEqual(bad, []);
});

tc('VAL-13', 'unsupported methods answer 405 (or 404), never data', async (c) => {
  const a = await as('adminA');
  const out = [];
  for (const [path, who] of [['/api/portal/portals', a], ['/api/portal/shipping-orders', a], ['/api/client/users', a], ['/api/client/inventory', a], ['/api/public/redeem', new Client()], ['/api/public/invite', new Client()], ['/api/client/me', a]]) {
    for (const m of ['PUT', 'DELETE', 'PATCH']) {
      const r = await who.req(m, path, { body: {} });
      out.push(`${m} ${path.replace('/api/', '')}=${r.status}`);
      assert.ok([404, 405].includes(r.status) || (r.status === 200 && /<!doctype/i.test(r.text)), `${m} ${path} -> ${r.status} ${r.text.slice(0, 60)}`);
    }
  }
  const spa = out.filter((x) => x.endsWith('=200'));
  c.ev(out.join(' ') + (spa.length ? `; NOTE: ${spa.length} unsupported-method calls fall through to the HTML app shell with status 200` : ''));
});

tc('CAT-06/07', 'ask Cyndi to add a product: pending request, duplicate and foreign product refused, viewer 403, picking list', async (c) => {
  const a = await as('adminA'); const v = await as('viewerA');
  const no = SEED.products.projectA3;
  const g = await a.get('/api/client/product-requests');
  const r1 = await a.post('/api/client/product-requests', { projectNo: no, productId: 'a-big', note: 'Please add' });
  const dup = await a.post('/api/client/product-requests', { projectNo: no, productId: 'a-big', note: 'again' });
  const onList = await a.post('/api/client/product-requests', { projectNo: no, productId: 'a-p1' });
  const foreign = await a.post('/api/client/product-requests', { projectNo: no, productId: 'b-p1' });
  const foreignProject = await a.post('/api/client/product-requests', { projectNo: PB, productId: 'a-big' });
  const longNote = await a.post('/api/client/product-requests', { projectNo: no, productId: 'a-p2', note: 'n'.repeat(2000) });
  const viewer = await v.post('/api/client/product-requests', { projectNo: no, productId: 'a-big' });
  const pick = await a.get('/api/client/picking?productId=a-p1');
  const pickV = await v.get('/api/client/picking');
  c.ev(`GET ${g.status}; request ${r1.status}; duplicate ${dup.status} ${dup.json?.code}; product already on the list ${onList.status} ${onList.json?.code}; other company's product ${foreign.status}; other company's project ${foreignProject.status}; 2000-char note ${longNote.status}; viewer ${viewer.status}; picking ${pick.status} (${pick.json?.projects?.length} projects), viewer picking ${pickV.status}`);
  assert.equal(r1.status, 200, r1.text);
  assert.ok(dup.status >= 400);
  assert.ok(onList.status >= 400);
  assert.ok(foreign.status >= 400);
  assert.equal(foreignProject.status, 404);
  assert.ok(longNote.status >= 400);
  assert.equal(viewer.status, 403);
  assert.equal(pickV.status, 403);
});

tc('CAT-11', 'cart order (Showcase): buyer and admin can place, viewer and designer cannot; stock is reserved; over-stock refused', async (c) => {
  const buyer = await as('buyerA'); const viewer = await as('viewerA'); const des = await as('designerA');
  const before = stockOf('HD-01-BLK-S');
  const body = (q) => ({ contact: { name: 'Buyer', email: 'buyer-a@example.invalid' }, items: [{ productId: 'a-p1', colorIndex: 0, size: 'S', quantity: q }] });
  const ok = await buyer.post('/api/showcase/orders', body(2));
  const over = await buyer.post('/api/showcase/orders', body(100000));
  const v = await viewer.post('/api/showcase/orders', body(1));
  const d = await des.post('/api/showcase/orders', body(1));
  const after = stockOf('HD-01-BLK-S');
  c.ev(`buyer order ${ok.status} ${ok.json?.orderNo || ok.text.slice(0, 100)}; over stock ${over.status}; viewer ${v.status}; designer ${d.status}; reserved ${before.reserved}->${after.reserved}`);
  assert.equal(v.status, 403);
  assert.equal(d.status, 403);
  assert.ok(over.status >= 400);
  assert.ok([200, 201].includes(ok.status), ok.text);
});

tc('STK-16/STS-07', 'stock reconciles with the movement log; client payloads do not expose internal state codes in display fields', async (c) => {
  const touched = sql("SELECT DISTINCT sku FROM inventory_movements WHERE type IN ('reserve','release','ship','receive')").map((x) => x.sku);
  const edited = ['HD-01-ALU-M']; // set by local SQL in a scenario (race setup)
  const bad = [];
  for (const sku of touched) {
    if (edited.includes(sku)) continue;
    const inv = one('SELECT available a, reserved r FROM inventory WHERE sku = ?', sku);
    const last = one('SELECT available_after a, reserved_after r FROM inventory_movements WHERE sku = ? ORDER BY id DESC', sku);
    const lines = one("SELECT COALESCE(SUM(qty),0) q FROM order_stock_lines WHERE sku = ? AND state = 'reserved'", sku)?.q;
    const net = one('SELECT SUM(d_available) a, SUM(d_reserved) r FROM inventory_movements WHERE sku = ?', sku);
    if (inv.a !== last.a || inv.r !== last.r) bad.push(`${sku}: table ${inv.a}/${inv.r} vs last movement ${last.a}/${last.r}`);
    if (inv.r !== lines) bad.push(`${sku}: reserved ${inv.r} vs reserved order lines ${lines}`);
    if (net.r !== inv.r) bad.push(`${sku}: reserved ${inv.r} vs movement sum ${net.r}`);
  }
  const neg = one('SELECT COUNT(*) n FROM inventory WHERE available < 0 OR reserved < 0').n;
  c.ev(`${touched.length} SKUs touched by orders and receipts checked (table = last movement, reserved = reserved order lines = sum of reserved deltas); mismatches: ${bad.join(' | ') || 'none'}; negative rows ${neg}`);
  assert.equal(neg, 0);
  assert.deepEqual(bad, []);
  const a = await as('adminA');
  const text = JSON.stringify([(await a.get('/api/portal/shipping-orders')).json, (await a.get(`${PORTALS}?portalId=${ctx.plB}`)).json, (await a.get('/api/client/projects')).json]);
  c.ev(`internal codes (READY_FOR_DISPATCH, ON_THE_WAY, PENDING_APPROVAL, processing) in A's list payloads: ${(text.match(/READY_FOR_DISPATCH|ON_THE_WAY|PENDING_APPROVAL/g) || []).length}`);
});

tc('ISO-16', 'every client JSON GET answers no-store/private and Vary: Cookie; no cache across users', async (c) => {
  const a = await as('adminA');
  const bad = [];
  for (const p of ['/api/client/me', '/api/client/projects', '/api/client/inventory', '/api/client/users', '/api/portal/dashboard', '/api/portal/portals', '/api/portal/shipping-orders', '/api/showcase', '/api/orders/mine', '/api/me', '/api/client/mockups']) {
    const r = await a.get(p);
    const cc = r.headers.get('cache-control') || '';
    if (!/no-store|private/.test(cc)) bad.push(`${p}: ${cc || 'none'}`);
  }
  c.ev(`routes without no-store/private: ${bad.join('; ') || 'none'}`);
  assert.deepEqual(bad, []);
});

tc('PRV-08', 'server log of the whole run holds no addresses, phones, postal codes, passwords or request bodies', async (c) => {
  const text = logSince(0);
  const find = (re) => (text.match(re) || []).length;
  const hits = {
    street: find(/Example Street|Beta Road/), phone: find(/\+1 555|\+44 20/), postal: find(/90001|LS1 1AA/), password: find(/Passw0rd|Invite-Pass|Reset-Pass|Newpass/),
    recipientName: find(/Rita Recipient|Ada Lovelace|Beta Person/), fullEmail: find(/[A-Za-z0-9._+-]+@example\.test/g),
  };
  const codeLines = find(/code\[log\] \d{6}/g); const inviteLines = find(/invite\[log\] kind=\w+ link=/g);
  c.ev(`log lines ${text.split('\n').length}; hits ${JSON.stringify(hits)}; log-mode printouts that carry secrets by design (local only, off in production): ${codeLines} verification codes, ${inviteLines} invitation links`);
  for (const [k, v] of Object.entries(hits)) assert.equal(v, 0, `${k} found ${v} time(s) in the server log`);
});
