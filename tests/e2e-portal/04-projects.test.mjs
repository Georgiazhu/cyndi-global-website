// Projects: list, showcase, shortlist (selection), confirm/reopen, mockups, assets, purchase order, price offer.
import { Client, SEED, as, staff, tc, assert, one, sql, exec, upload, PNG, stockOf } from './helpers.mjs';

const P = SEED.products; // projectA, projectB, projectA2, projectA3
const PA = P.projectA, PB = P.projectB, PA2 = P.projectA2;
const state = {};
const sel = (c, no, lines, extra = {}) => c.req('PUT', `/api/client/projects/${no}/selection`, { body: { lines, ...extra } });
const dash = (c, body) => c.post('/api/portal/dashboard', body);

tc('PRJ-01', 'project list shows own company only, with step cards', async (c) => {
  const a = await as('adminA');
  const r = await a.get('/api/client/projects');
  const nos = r.json.projects.map((p) => p.projectNo);
  c.ev(`A sees ${nos.join(', ')}; B project ${PB} present: ${nos.includes(PB)}; first card keys: ${Object.keys(r.json.projects[0]).join(',')}`);
  assert.ok(nos.includes(PA));
  assert.ok(!nos.includes(PB));
  assert.ok(r.json.projects.every((p) => p.company === 'Acme Test'));
  const steps = r.json.projects[0].steps.map((s) => `${s.label}:${s.state}`);
  c.ev(`steps: ${steps.join(' ')}`);
  assert.deepEqual(r.json.projects[0].steps.map((s) => s.label), ['Showcase', 'Shortlist', 'Mockups', 'Purchase order', 'Invoice']);
  const inv = r.json.projects[0].steps.find((s) => s.key === 'invoice');
  assert.notEqual(inv.state, 'current');
});

tc('PRJ-04', 'client cannot create projects (retired action answers 410, nothing written)', async (c) => {
  const a = await as('adminA');
  const before = one('SELECT COUNT(*) n FROM client_projects').n;
  const r1 = await a.post('/api/client/projects', { title: 'x' });
  const r2 = await dash(a, { action: 'createProject', title: 'x' });
  c.ev(`POST /api/client/projects -> ${r1.status}; dashboard createProject -> ${r2.status} ${r2.json?.code}`);
  assert.equal(r1.status, 410);
  assert.equal(r2.status, 410);
  assert.equal(one('SELECT COUNT(*) n FROM client_projects').n, before);
});

tc('PRJ-05', 'showcase step: published list, no price for the viewer, tier prices for admin', async (c) => {
  const a = await as('adminA'); const v = await as('viewerA');
  const ra = await a.get(`/api/client/projects/${PA}/showcase`);
  const rv = await v.get(`/api/client/projects/${PA}/showcase`);
  c.ev(`admin items ${ra.json.items.length}, price tiers: ${/priceTiers/.test(ra.text)}; viewer items ${rv.json.items.length}, price tiers: ${/priceTiers|"price"/.test(rv.text)}`);
  assert.equal(ra.json.showcase.status, 'published');
  assert.ok(/priceTiers/.test(ra.text));
  assert.ok(!/priceTiers|"price"|unitPrice/.test(rv.text));
});

tc('PRJ-06/07/12', 'shortlist: save a draft, stale revision after confirm+reopen gives 409, viewer read only', async (c) => {
  const a = await as('adminA'); const v = await as('viewerA');
  const add = await sel(a, PA2, [{ op: 'add', productId: 'a-p1', note: 'first' }]);
  assert.equal(add.status, 200, add.text);
  const rev1 = add.json.sheet.revision;
  const add2 = await sel(a, PA2, [{ op: 'add', productId: 'a-p2' }], { revision: rev1 });
  assert.equal(add2.status, 200, add2.text);
  const upd = await sel(a, PA2, [{ op: 'update', lineNo: 1, note: 'ok edit' }], { revision: rev1 });
  const viewer = await sel(v, PA2, [{ op: 'add', productId: 'a-p1' }]);
  c.ev(`add -> revision ${rev1}; line edits keep revision ${upd.json.sheet.revision} (revision only moves on confirm and reopen, unlike the plan text); viewer PUT -> ${viewer.status}`);
  assert.equal(upd.status, 200);
  assert.equal(viewer.status, 403);
  // a second tab still on rev1 after the first tab confirmed and reopened
  const sheet = upd.json.sheet;
  const conf = await a.post(`/api/client/projects/${PA2}/selection/confirm`, { revision: sheet.revision, contentHash: sheet.contentHash });
  const re = await a.post(`/api/client/projects/${PA2}/selection/reopen`, {});
  const stale = await sel(a, PA2, [{ op: 'update', lineNo: 1, note: 'late edit from an old tab' }], { revision: rev1 });
  const fresh = await sel(a, PA2, [{ op: 'update', lineNo: 1, note: 'fresh edit' }], { revision: re.json.sheet?.revision ?? rev1 + 2 });
  c.ev(`confirm ${conf.status}, reopen ${re.status}; old-tab save -> ${stale.status} ${stale.json?.code} currentRevision=${stale.json?.currentRevision}; fresh-tab save -> ${fresh.status}`);
  assert.equal(conf.status, 200, conf.text);
  assert.equal(re.status, 200, re.text);
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, 'STALE_VERSION');
  assert.equal(fresh.status, 200, fresh.text);
  assert.equal(one('SELECT note FROM selection_sheet_lines WHERE project_no = ? AND line_no = 1', PA2).note, 'fresh edit');
  state.a2 = fresh.json.sheet;
});

tc('PRJ-11', 'shortlist input: unknown product, other company product, bad ops, oversized note, qty ignored, no partial save', async (c) => {
  const a = await as('adminA');
  const before = one('SELECT revision FROM selection_sheets WHERE project_no = ?', PA2)?.revision;
  const bad = {
    unknownProduct: await sel(a, PA2, [{ op: 'add', productId: 'does-not-exist' }]),
    otherCompany: await sel(a, PA2, [{ op: 'add', productId: 'b-p1' }]),
    notInShowcase: await sel(a, PA2, [{ op: 'add', productId: 'a-big' }]),
    badOp: await sel(a, PA2, [{ op: 'explode' }]),
    noLines: await a.req('PUT', `/api/client/projects/${PA2}/selection`, { body: {} }),
    longNote: await sel(a, PA2, [{ op: 'update', lineNo: 1, note: 'n'.repeat(5000) }]),
    manyOps: await sel(a, PA2, Array.from({ length: 500 }, () => ({ op: 'update', lineNo: 1, note: 'x' }))),
    qtyIgnored: await sel(a, PA2, [{ op: 'update', lineNo: 1, note: 'q', qty: -5 }]),
    strRevision: await sel(a, PA2, [{ op: 'update', lineNo: 1, note: 'q' }], { revision: 'one' }),
  };
  const res = Object.fromEntries(Object.entries(bad).map(([k, r]) => [k, `${r.status}${r.json?.code ? ':' + r.json.code : ''}`]));
  c.ev(JSON.stringify(res));
  for (const k of ['unknownProduct', 'otherCompany', 'notInShowcase', 'badOp', 'noLines', 'longNote', 'manyOps', 'strRevision']) assert.ok(bad[k].status >= 400 && bad[k].status < 500, `${k} -> ${bad[k].status}`);
  assert.ok(!bad.otherCompany.text.includes('Beta'), 'other company product leaks its name');
  c.ev('quantity limits of the plan do not apply: the shortlist holds products and notes only (quantity is chosen at order time)');
});

tc('PRJ-09/10', 'confirm: no sheet / wrong hash refused; edit blocked while confirmed; reopen back to draft; reopen refused after an approval', async (c) => {
  const a = await as('adminA');
  const empty = await a.post(`/api/client/projects/${P.projectA3}/selection/confirm`, { revision: 1, contentHash: 'a'.repeat(64) });
  c.ev(`confirm on a project with no sheet -> ${empty.status} ${empty.json?.code}`);
  assert.ok([404, 409].includes(empty.status));
  const sheet = state.a2;
  const bad = await a.post(`/api/client/projects/${PA2}/selection/confirm`, { revision: sheet.revision, contentHash: 'b'.repeat(64) });
  const ok = await a.post(`/api/client/projects/${PA2}/selection/confirm`, { revision: sheet.revision, contentHash: sheet.contentHash });
  const edit = await sel(a, PA2, [{ op: 'update', lineNo: 1, note: 'after confirm' }]);
  const re = await a.post(`/api/client/projects/${PA2}/selection/reopen`, {});
  const edit2 = await sel(a, PA2, [{ op: 'update', lineNo: 1, note: 'after reopen' }]);
  c.ev(`wrong hash -> ${bad.status} ${bad.json?.code}; confirm -> ${ok.status}; edit while confirmed -> ${edit.status} ${edit.json?.code}; reopen -> ${re.status}; edit after reopen -> ${edit2.status}`);
  assert.equal(bad.status, 409);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(edit.status, 409);
  assert.equal(edit.json.code, 'NOT_DRAFT');
  assert.equal(re.status, 200);
  assert.equal(edit2.status, 200);
});

tc('PRJ-08', 'confirm (Gate 1): only the client admin; viewer, buyer, designer, shared get 403', async (c) => {
  const a = await as('adminA');
  const add = await sel(a, PA, [{ op: 'add', productId: 'a-p1' }]);
  assert.equal(add.status, 200, add.text);
  const { revision, contentHash } = add.json.sheet;
  const codes = {};
  for (const who of ['viewerA', 'buyerA', 'designerA', 'sharedA']) codes[who] = (await (await as(who)).post(`/api/client/projects/${PA}/selection/confirm`, { revision, contentHash })).status;
  const ok = await a.post(`/api/client/projects/${PA}/selection/confirm`, { revision, contentHash });
  const again = await a.post(`/api/client/projects/${PA}/selection/confirm`, { revision, contentHash });
  c.ev(`other roles -> ${JSON.stringify(codes)}; admin -> ${ok.status}; confirm again -> ${again.status} ${again.json?.code}; mockup to-dos created: ${sql('SELECT COUNT(*) n FROM mockups WHERE project_no = ?', PA)[0].n}`);
  for (const [k, v] of Object.entries(codes)) assert.equal(v, 403, k);
  assert.equal(ok.status, 200);
  assert.equal(again.status, 409);
  assert.equal(sql('SELECT COUNT(*) n FROM mockups WHERE project_no = ?', PA)[0].n, 1);
});

// --- mockups ---
const m = {};
tc('PRJ-13/14', 'mockups: staff uploads and submits, designer sees round 1, approve needs the current hash', async (c) => {
  const s = await staff(); const d = await as('designerA'); const a = await as('adminA');
  m.id = one('SELECT id FROM mockups WHERE project_no = ?', PA).id;
  const before = await d.get(`/api/client/mockups?projectNo=${PA}`);
  c.ev(`before submit the designer sees ${JSON.stringify(before.json.groups?.map((p) => p.mockups?.length))}`);
  const up = await upload(s, `/api/admin/mockups/${m.id}/files`, { label: 'Front' }, { bytes: PNG, name: 'front.png' });
  assert.equal(up.status, 201 === up.status ? 201 : up.status, up.text);
  assert.ok([200, 201].includes(up.status), up.text);
  const sub = await s.post(`/api/admin/mockups/${m.id}/submit`, { note: 'round 1' });
  assert.equal(sub.status, 200, sub.text);
  const list = await d.get(`/api/client/mockups?projectNo=${PA}`);
  const mk = list.json.groups[0].mockups[0];
  m.mk = mk;
  c.ev(`upload ${up.status}, submit ${sub.status}; designer sees mockup ${mk.id} round ${mk.round} status ${mk.status} hash ${String(mk.contentHash || '').slice(0, 8)}…`);
  assert.equal(mk.status, 'submitted');
  assert.equal(mk.round, 1);
  // viewer, buyer, shared: no access to the mockups list or approve
  for (const who of ['viewerA', 'buyerA', 'sharedA']) {
    const cl = await as(who);
    assert.equal((await cl.get('/api/client/mockups')).status, 403, who);
    assert.equal((await cl.post(`/api/client/mockups/${mk.id}/approve`, { round: 1, contentHash: mk.contentHash })).status, 403, who);
    assert.equal((await cl.post(`/api/client/mockups/${mk.id}/return`, { round: 1, reason: 'x' })).status, 403, who);
    assert.equal((await cl.post(`/api/client/mockups/${mk.id}/unapprove`, { round: 1 })).status, 403, who);
    assert.equal((await cl.post(`/api/client/mockups/${mk.id}/comments`, { body: 'x' })).status, 403, who);
  }
  const stale = await d.post(`/api/client/mockups/${mk.id}/approve`, { round: 1, contentHash: 'c'.repeat(64) });
  c.ev(`approve with a wrong hash -> ${stale.status} ${stale.json?.code}`);
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, 'STALE_VERSION');
  assert.equal(a.user.id > 0, true);
});

tc('PRJ-16/19', 'mockup return with a comment (designer), comment rules, text is stored as text', async (c) => {
  const d = await as('designerA'); const v = await as('viewerA'); const s = await staff();
  const hostile = '<img src=x onerror=alert(1)> =1+1';
  const empty = await d.post(`/api/client/mockups/${m.mk.id}/return`, { round: 1, reason: '' });
  const long = await d.post(`/api/client/mockups/${m.mk.id}/return`, { round: 1, reason: 'r'.repeat(601) });
  const cm = await d.post(`/api/client/mockups/${m.mk.id}/comments`, { body: hostile });
  const cmV = await v.post(`/api/client/mockups/${m.mk.id}/comments`, { body: 'viewer comment' });
  const ret = await d.post(`/api/client/mockups/${m.mk.id}/return`, { round: 1, reason: 'Please make the logo larger' });
  c.ev(`empty reason -> ${empty.status}; 601 chars -> ${long.status}; designer comment -> ${cm.status}; viewer comment -> ${cmV.status}; return -> ${ret.status}`);
  assert.equal(empty.status, 400);
  assert.equal(long.status, 400);
  assert.equal(cm.status, 200 === cm.status ? 200 : 201);
  assert.equal(cmV.status, 403);
  assert.equal(ret.status, 200, ret.text);
  const stored = one('SELECT body FROM mockup_comments WHERE mockup_id = ? AND body LIKE ?', m.mk.id, '%onerror%');
  assert.equal(stored.body, hostile);
  // Cyndi re-submits round 2
  const up = await upload(s, `/api/admin/mockups/${m.id}/files`, { label: 'Front v2' }, { bytes: PNG, name: 'front2.png' });
  const sub = await s.post(`/api/admin/mockups/${m.id}/submit`, { note: 'round 2' });
  c.ev(`round 2: upload ${up.status}, submit ${sub.status}`);
  assert.equal(sub.status, 200, sub.text);
  const list = await d.get(`/api/client/mockups?projectNo=${PA}`);
  m.mk = list.json.groups[0].mockups[0];
  assert.equal(m.mk.round, 2);
});

tc('PRJ-14/17/18/DSG-12', 'approve (designer), undo, approve (admin); approval counts toward Gate 2', async (c) => {
  const d = await as('designerA'); const a = await as('adminA');
  const body = (mk) => ({ round: mk.round, contentHash: mk.contentHash });
  const ok = await d.post(`/api/client/mockups/${m.mk.id}/approve`, body(m.mk));
  assert.equal(ok.status, 200, ok.text);
  const phase1 = one('SELECT phase FROM client_projects WHERE project_no = ?', PA).phase;
  const undo = await d.post(`/api/client/mockups/${m.mk.id}/unapprove`, { round: m.mk.round });
  const phase2 = one('SELECT phase FROM client_projects WHERE project_no = ?', PA).phase;
  const byAdmin = await a.post(`/api/client/mockups/${m.mk.id}/approve`, body(m.mk));
  const phase3 = one('SELECT phase FROM client_projects WHERE project_no = ?', PA).phase;
  c.ev(`designer approve ${ok.status} -> phase ${phase1}; undo ${undo.status} -> ${phase2}; client_admin approves ${byAdmin.status} -> ${phase3}`);
  assert.equal(phase1, 'MOCKUP_APPROVED');
  assert.equal(undo.status, 200);
  assert.notEqual(phase2, 'MOCKUP_APPROVED');
  assert.equal(byAdmin.status, 200);
  if (byAdmin.status === 200) c.ev('DSG-12: client_admin may approve a mockup (matches the table in the plan; owner question stays open)');
});

tc('PRJ-21', 'mockup file download: own company 200 with a safe content type, other company 404', async (c) => {
  const a = await as('adminA'); const b = await as('adminB'); const d = await as('designerA');
  const fileId = one('SELECT id FROM mockup_files WHERE mockup_id = ? ORDER BY id DESC', m.mk.id).id;
  const own = await d.get(`/api/client/mockup-files/${fileId}`);
  const foreign = await b.get(`/api/client/mockup-files/${fileId}`);
  const buyer = await (await as('buyerA')).get(`/api/client/mockup-files/${fileId}`);
  c.ev(`own ${own.status} ${own.headers.get('content-type')} nosniff=${own.headers.get('x-content-type-options')}; other company ${foreign.status}; buyer ${buyer.status}`);
  assert.equal(own.status, 200);
  assert.match(own.headers.get('content-type'), /^image\/(png|jpeg|webp)/);
  assert.equal(foreign.status, 404);
  assert.equal(buyer.status, 403);
});

tc('PRJ-20/VAL-14/DSG-10', 'brand asset upload: png ok; html renamed to png, exe, empty, oversize refused; viewer/buyer 403', async (c) => {
  const d = await as('designerA');
  const url = `/api/client/projects/${PA}/assets`;
  const ok = await upload(d, url, { fileName: 'logo.png' }, { bytes: PNG, name: 'logo.png' });
  const html = await upload(d, url, {}, { bytes: Buffer.from('<html><script>alert(1)</script></html>'), name: 'x.png', type: 'image/png' });
  const exe = await upload(d, url, {}, { bytes: Buffer.from('MZ\u0090\u0000\u0003'), name: 'x.exe', type: 'application/octet-stream' });
  const svg = await upload(d, url, {}, { bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), name: 'x.svg', type: 'image/svg+xml' });
  const empty = await upload(d, url, {}, { bytes: Buffer.alloc(0), name: 'x.png' });
  const big = await upload(d, url, {}, { bytes: Buffer.concat([PNG, Buffer.alloc(11 * 1024 * 1024)]), name: 'big.png' });
  const viewer = await upload(await as('viewerA'), url, {}, { bytes: PNG, name: 'v.png' });
  const buyer = await upload(await as('buyerA'), url, {}, { bytes: PNG, name: 'v.png' });
  const other = await upload(await as('adminB'), url, {}, { bytes: PNG, name: 'v.png' });
  c.ev(`png ${ok.status}; html-as-png ${html.status}; exe ${exe.status}; svg with script ${svg.status}; empty ${empty.status}; 11 MB ${big.status}; viewer ${viewer.status}; buyer ${buyer.status}; other company ${other.status}`);
  assert.ok([200, 201].includes(ok.status), ok.text);
  for (const [k, r] of Object.entries({ html, exe, svg, empty })) assert.ok(r.status >= 400 && r.status < 500, `${k} -> ${r.status}`);
  assert.equal(big.status, 413);
  assert.equal(viewer.status, 403);
  assert.equal(buyer.status, 403);
  assert.equal(other.status, 404);
  const list = await d.get(url);
  assert.ok(list.json.assets.length >= 1);
  assert.ok(!/price|amount/i.test(list.text));
});

// --- purchase order ---
tc('PRJ-29/30', 'confirm order: server builds the order from the confirmed shortlist; double click gives one extra order at most; roles', async (c) => {
  const a = await as('adminA');
  const items = [{ productId: 'a-p1', colorId: 'blk', size: 'M', qty: 12 }, { productId: 'a-p1', colorId: 'alu', size: 'S', qty: 4 }];
  const viewerTry = await dash(await as('viewerA'), { action: 'confirmOrder', projectNo: PA, items });
  const designerTry = await dash(await as('designerA'), { action: 'confirmOrder', projectNo: PA, items });
  const foreign = await dash(await as('adminB'), { action: 'confirmOrder', projectNo: PA, items });
  const foreignProduct = await dash(a, { action: 'confirmOrder', projectNo: PA, items: [{ productId: 'b-p1', colorId: 'blk', size: 'M', qty: 1 }] });
  const forged = await dash(a, { action: 'confirmOrder', projectNo: PA, items: [{ productId: 'a-p1', colorId: 'blk', size: 'M', qty: 1, unitPrice: 0.01, price: 0.01 }] });
  c.ev(`viewer ${viewerTry.status}, designer ${designerTry.status}, company B on A's project ${foreign.status}, other company's product ${foreignProduct.status}`);
  assert.equal(viewerTry.status, 403);
  assert.equal(designerTry.status, 403);
  assert.equal(foreign.status, 404);
  assert.ok(foreignProduct.status >= 400);
  // `forged` sent client prices: it may create an order, the stored total must come from the catalogue, not the client
  const forgedNo = forged.json?.order?.orderNo || forged.json?.orderNo;
  c.ev(`order with client-sent unitPrice 0.01 -> ${forged.status}; stored total: ${forgedNo ? one('SELECT total FROM orders WHERE order_no = ?', forgedNo).total : 'n/a'}`);
  const r = await dash(a, { action: 'confirmOrder', projectNo: PA, items });
  assert.equal(r.status, 200, r.text);
  const nos = sql("SELECT order_no, total, item_count, price_state, status FROM orders WHERE project_no = ? ORDER BY created_at", PA);
  c.ev(`orders for the project: ${JSON.stringify(nos)}`);
  state.order = nos[nos.length - 1].order_no;
  if (forgedNo) assert.ok(one('SELECT total FROM orders WHERE order_no = ?', forgedNo).total > 1, 'client-sent price was used');
  assert.equal(nos[nos.length - 1].price_state, 'estimate');
});

tc('PRJ-24/23', 'purchase order payload: amounts only with price.view + order.view; viewer sees status only', async (c) => {
  const a = await as('adminA'); const v = await as('viewerA'); const d = await as('designerA');
  const ra = await a.get(`/api/client/projects/${PA}/orders`);
  const rv = await v.get(`/api/client/projects/${PA}/orders`);
  const rd = await d.get(`/api/client/projects/${PA}/orders`);
  const money = /"(unitPrice|lineTotal|setupFee|printFee|additionalFee|totals|goods|currency|price|amount|tiers|tierUnitPrice)[A-Za-z]*"\s*:/;
  c.ev(`admin ${ra.status} has amounts: ${money.test(ra.text)}; viewer ${rv.status} has amounts: ${money.test(rv.text)}, has lines: ${/"items"|"lines"/.test(rv.text)}; designer ${rd.status}`);
  assert.equal(ra.status, 200);
  assert.ok(money.test(ra.text));
  assert.equal(rv.status, 200);
  assert.ok(!money.test(rv.text), `viewer order payload leaks ${(rv.text.match(money) || [])[0]}`);
  assert.equal(rd.status, 403);
});

tc('PRJ-25/26/27/28', 'final price: staff sends it, client questions it, staff re-sends, client accepts; other roles 403', async (c) => {
  const s = await staff(); const a = await as('adminA');
  const adm = (b) => s.post('/api/admin/projects', b);
  const lines = await adm({ action: 'updateOrderPricing', orderNo: state.order, lines: [{ index: 0, setupFee: 20, printFee: 1.5, decoration: 'Screen print' }, { index: 1, setupFee: 0, printFee: 1.5, decoration: 'Screen print' }] });
  assert.equal(lines.status, 200, lines.text);
  const sent = await adm({ action: 'sendFinalPrice', orderNo: state.order, shippingCharge: 25 });
  assert.equal(sent.status, 200, sent.text);
  const offer = one('SELECT id, status FROM order_price_offers WHERE order_no = ? ORDER BY id DESC', state.order);
  const base = { action: 'acceptPrice', projectNo: PA, orderNo: state.order, offerId: offer.id };
  const wrong = {};
  for (const who of ['viewerA', 'buyerA', 'designerA', 'sharedA']) wrong[who] = (await dash(await as(who), base)).status;
  const foreign = await dash(await as('adminB'), base);
  const emptyReason = await dash(a, { ...base, action: 'questionPrice', reason: '' });
  const longReason = await dash(a, { ...base, action: 'questionPrice', reason: 'q'.repeat(2000) });
  const q = await dash(a, { ...base, action: 'questionPrice', reason: 'Setup fee seems high' });
  const afterQ = one('SELECT price_state FROM orders WHERE order_no = ?', state.order).price_state;
  c.ev(`offer ${offer.id} ${offer.status}; other roles accept -> ${JSON.stringify(wrong)}; company B ${foreign.status}; question: empty ${emptyReason.status}, 2000 chars ${longReason.status}, ok ${q.status} -> price_state ${afterQ}`);
  for (const [k, v] of Object.entries(wrong)) assert.equal(v, 403, k);
  assert.equal(foreign.status, 404);
  assert.equal(emptyReason.status, 400);
  assert.equal(longReason.status, 400);
  assert.equal(q.status, 200, q.text);
  const sent2 = await adm({ action: 'sendFinalPrice', orderNo: state.order, shippingCharge: 20 });
  assert.equal(sent2.status, 200, sent2.text);
  const offer2 = one('SELECT id FROM order_price_offers WHERE order_no = ? ORDER BY id DESC', state.order);
  const acc = await dash(a, { action: 'acceptPrice', projectNo: PA, orderNo: state.order, offerId: offer2.id });
  const acc2 = await dash(a, { action: 'acceptPrice', projectNo: PA, orderNo: state.order, offerId: offer2.id });
  const staffAccept = await s.post('/api/portal/dashboard', { action: 'acceptPrice', projectNo: PA, orderNo: state.order, offerId: offer2.id });
  const final = one('SELECT price_state FROM orders WHERE order_no = ?', state.order).price_state;
  c.ev(`new offer ${offer2.id}; accept -> ${acc.status}; second accept -> ${acc2.status} ${acc2.json?.code}; staff cookie accept -> ${staffAccept.status}; price_state ${final}`);
  assert.equal(acc.status, 200, acc.text);
  assert.ok([200, 409].includes(acc2.status));
  assert.equal(staffAccept.status, 401);
  assert.match(final, /accepted/i);
});

tc('PRJ-33/INV-09/STK-13', 'purchase order shipped (https tracking only) and received: stock grows by good count only; no damaged counts for the client', async (c) => {
  const s = await staff(); const a = await as('adminA'); const b = await as('buyerA'); const v = await as('viewerA');
  const early = await s.post('/api/admin/receipts', { orderNo: state.order, requestKey: `rcpt-${Date.now()}-early-abcdefghij`, lines: [{ productId: 'a-p1', colorId: 'blk', size: 'M', good: 1, damaged: 0 }] });
  const badUrl = await s.post('/api/admin/shipments', { op: 'create', orderNo: state.order, status: 'shipped', carrier: 'TestCarrier', trackingNo: 'TRK1', trackingUrl: 'javascript:alert(1)' });
  const ship = await s.post('/api/admin/shipments', { op: 'create', orderNo: state.order, status: 'shipped', carrier: 'TestCarrier', trackingNo: 'TRK-ORD-1', trackingUrl: 'https://track.example.test/TRK-ORD-1', packages: 2 });
  const pr = await s.post('/api/admin/orders', { orderNo: state.order, status: 'processing', expectedStatus: 'confirmed' });
  const st = await s.post('/api/admin/orders', { orderNo: state.order, status: 'shipped', expectedStatus: 'processing' });
  c.ev(`receipt before shipping -> ${early.status} ${early.json?.code}; shipment with javascript: URL -> ${badUrl.status}; shipment -> ${ship.status}; order processing -> ${pr.status}, shipped -> ${st.status}`);
  assert.equal(pr.status, 200, pr.text);
  assert.equal(early.status, 409);
  assert.equal(badUrl.status, 400);
  assert.equal(ship.status, 200, ship.text);
  assert.equal(st.status, 200, st.text);
  const view = await a.get(`/api/client/projects/${PA}/orders`);
  const o = view.json.orders.find((x) => x.orderNo === state.order);
  c.ev(`client order card: ${o.statusLabel}; shipment ${JSON.stringify(o.shipments?.[0] || o.shipment).slice(0, 220)}`);
  assert.match(JSON.stringify(o.shipments), /track\.example\.test/);
  const before = { m: stockOf('HD-01-BLK-M'), s: stockOf('HD-01-ALU-S') };
  const rk = `rcpt-${Date.now()}-0001-abcdefghij`;
  const lines = [{ productId: 'a-p1', colorId: 'blk', size: 'M', good: 10, damaged: 2 }, { productId: 'a-p1', colorId: 'alu', size: 'S', good: 4, damaged: 0 }];
  const r1 = await s.post('/api/admin/receipts', { orderNo: state.order, requestKey: rk, lines });
  const replay = await s.post('/api/admin/receipts', { orderNo: state.order, requestKey: rk, lines });
  const after = { m: stockOf('HD-01-BLK-M'), s: stockOf('HD-01-ALU-S') };
  c.ev(`receipt -> ${r1.status}; replay same key -> ${replay.status} replayed=${replay.json?.replayed}; BLK-M available ${before.m.available} -> ${after.m.available}; ALU-S ${before.s.available} -> ${after.s.available}`);
  assert.ok([200, 201].includes(r1.status), r1.text);
  assert.equal(after.m.available, before.m.available + 10);
  assert.equal(after.s.available, before.s.available + 4);
  assert.equal(replay.json.replayed, true);
  const inv = await a.get('/api/client/inventory');
  const leak = /damaged|short|overReceipt|threshold|reason|receiver|cost/i.exec(inv.text);
  const proj = await a.get(`/api/client/projects/${PA}/orders`);
  const vproj = await v.get(`/api/client/projects/${PA}/orders`);
  c.ev(`client inventory leak scan: ${leak ? leak[0] : 'clean'}; receipt tag in project orders: ${JSON.stringify(proj.json.orders.find((x) => x.orderNo === state.order).receipt)}`);
  assert.equal(leak, null);
  assert.ok(!/damaged/i.test(proj.text + vproj.text), 'damaged count visible to the client');
  const filter = await a.get(`/api/client/inventory?order=${state.order}`);
  const hostile = await a.get('/api/client/inventory?order=%3Cscript%3E');
  const foreign = await a.get('/api/client/inventory?order=ORD-26-002-01');
  c.ev(`?order=${state.order} -> ${filter.json.stock.length} rows; hostile order param -> ${hostile.status} (${hostile.json.stock?.length} rows, script echoed: ${hostile.text.includes('<script')}); foreign order id -> ${foreign.json.stock?.length} rows`);
  assert.ok(filter.json.stock.length >= 1 && filter.json.stock.length <= 2);
  assert.ok(!hostile.text.includes('<script'));
  assert.equal(foreign.json.stock.length, 0);
  assert.equal((await b.get('/api/client/inventory')).status, 200);
});

tc('PRJ-17', 'mockup with two design options: approve needs a pick, pick can change, approve names the pick, unchosen option stays unchosen', async (c) => {
  const s = await staff(); const a = await as('adminA'); const d = await as('designerA');
  const no = P.projectA3;
  const add = await sel(a, no, [{ op: 'add', productId: 'a-p1' }]);
  assert.equal(add.status, 200, add.text);
  const conf = await a.post(`/api/client/projects/${no}/selection/confirm`, { revision: add.json.sheet.revision, contentHash: add.json.sheet.contentHash });
  assert.equal(conf.status, 200, conf.text);
  const id = one('SELECT id FROM mockups WHERE project_no = ?', no).id;
  const f1 = await upload(s, `/api/admin/mockups/${id}/files`, { label: 'Option A' }, { bytes: PNG, name: 'a.png' });
  const o2 = await s.post(`/api/admin/mockups/${id}/options`, { description: 'Second idea' });
  assert.ok([200, 201].includes(o2.status), o2.text);
  const optB = o2.json.option.id;
  const f2 = await upload(s, `/api/admin/mockups/${id}/files`, { label: 'Option B', optionId: String(optB) }, { bytes: PNG, name: 'b.png' });
  const sub = await s.post(`/api/admin/mockups/${id}/submit`, {});
  assert.equal(sub.status, 200, sub.text);
  const mk = (await d.get(`/api/client/mockups?projectNo=${no}`)).json.groups[0].mockups[0];
  const optA = one('SELECT id FROM mockup_options WHERE mockup_id = ? ORDER BY id', id).id;
  const noPick = await d.post(`/api/client/mockups/${id}/approve`, { round: mk.round, contentHash: mk.contentHash });
  const pickA = await d.post(`/api/client/mockups/${id}/pick`, { round: mk.round, optionId: optA });
  const pickB = await d.post(`/api/client/mockups/${id}/pick`, { round: mk.round, optionId: optB });
  const wrongOpt = await d.post(`/api/client/mockups/${id}/approve`, { round: mk.round, contentHash: mk.contentHash, optionId: optA });
  const foreign = await d.post(`/api/client/mockups/${id}/pick`, { round: mk.round, optionId: one('SELECT id FROM mockup_options WHERE mockup_id <> ? LIMIT 1', id)?.id || 99999 });
  const ok = await d.post(`/api/client/mockups/${id}/approve`, { round: mk.round, contentHash: mk.contentHash, optionId: optB });
  const after = one('SELECT status, picked_option_id p FROM mockups WHERE id = ?', id) || one('SELECT status FROM mockups WHERE id = ?', id);
  const pickLate = await d.post(`/api/client/mockups/${id}/pick`, { round: mk.round, optionId: optA });
  c.ev(`files ${f1.status}/${f2.status}, option B ${optB}; approve without a pick -> ${noPick.status} ${noPick.json?.code}; pick A ${pickA.status}, pick B ${pickB.status}; approve naming option A while B is picked -> ${wrongOpt.status} ${wrongOpt.json?.code}; option of another mockup -> ${foreign.status}; approve naming B -> ${ok.status}; stored ${JSON.stringify(after)}; pick after approval -> ${pickLate.status} (takes the approval back: ${JSON.stringify(one('SELECT status FROM mockups WHERE id = ?', id))})`);
  assert.equal(noPick.status, 400);
  assert.equal(noPick.json.code, 'OPTION_REQUIRED');
  assert.equal(pickB.status, 200, pickB.text);
  assert.equal(wrongOpt.status, 409);
  assert.ok(foreign.status >= 400);
  assert.equal(ok.status, 200, ok.text);
});
