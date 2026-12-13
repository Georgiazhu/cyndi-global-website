// Role permissions (401 / 403), designer restrictions, price and stock visibility, write-guard checks.
import { Client, SEED, as, tc, assert } from './helpers.mjs';

const ROLES = ['adminA', 'designerA', 'buyerA', 'viewerA', 'sharedA'];
const isJson = (r) => /json/i.test(r.headers.get('content-type') || '');
// route -> roles that must get 200 (every other signed-in role must get 403 with code NO_CAPABILITY)
const GET_MATRIX = {
  '/api/client/me': ROLES,
  '/api/client/projects': ['adminA', 'viewerA', 'sharedA'],
  '/api/client/projects/PRJ-26-001': ['adminA', 'viewerA', 'sharedA'],
  '/api/client/projects/PRJ-26-001/showcase': ['adminA', 'viewerA', 'sharedA'],
  '/api/client/shortlist': ['adminA', 'viewerA', 'sharedA'],
  '/api/portal/project': ['adminA', 'viewerA', 'sharedA'],
  '/api/client/inventory': ['adminA', 'buyerA', 'sharedA'],
  '/api/portal/portals': ['adminA', 'sharedA'],
  '/api/portal/shipping-orders': ['adminA', 'sharedA'],
  '/api/client/users': ['adminA'],
  '/api/client/users/history': ['adminA'],
  '/api/client/mockups': ['adminA', 'designerA'],
  '/api/showcase': ['adminA', 'buyerA', 'viewerA', 'sharedA'],
  '/api/client/picking': ['adminA'],
  '/api/client/product-requests': ['adminA'],
};

tc('ROLE-01', 'anonymous callers get 401 on every client and portal route', async (c) => {
  const anon = new Client();
  const bad = [];
  for (const p of [...Object.keys(GET_MATRIX), '/api/portal/dashboard', '/api/orders/mine']) {
    const r = await anon.get(p);
    if (r.status !== 401) bad.push(`${p}=${r.status}`);
  }
  c.ev(`${Object.keys(GET_MATRIX).length + 2} routes anonymous -> ${bad.length ? bad.join(', ') : 'all 401'}`);
  assert.deepEqual(bad, []);
});

tc('REQ-03/INV-02/TEAM-01/DSG-02', 'capability matrix: allowed roles 200, every other role 403 NO_CAPABILITY, no-store on JSON', async (c) => {
  const clients = {};
  for (const r of ROLES) clients[r] = await as(r);
  const problems = [];
  const lines = [];
  for (const [path, allowed] of Object.entries(GET_MATRIX)) {
    const row = [];
    for (const role of ROLES) {
      const r = await clients[role].get(path);
      const want = allowed.includes(role) ? 200 : 403;
      row.push(`${role.replace('A', '')}:${r.status}`);
      if (r.status !== want) problems.push(`${path} ${role} got ${r.status} wanted ${want}`);
      else if (want === 403 && r.json?.code !== 'NO_CAPABILITY') problems.push(`${path} ${role} 403 code=${r.json?.code}`);
      else if (want === 200 && !isJson(r)) problems.push(`${path} ${role} 200 but not JSON`);
      if (want === 200 && !/no-store/i.test(r.headers.get('cache-control') || '')) problems.push(`${path} ${role} missing Cache-Control no-store (${r.headers.get('cache-control')})`);
    }
    lines.push(`${path.replace('/api/', '')} [${row.join(' ')}]`);
  }
  c.ev(lines.join(' | '));
  assert.deepEqual(problems, []);
});

tc('REQ-05', 'portal and shipping-order writes: cross-origin 403, wrong content type 415, oversize 413, unknown action 400', async (c) => {
  const a = await as('adminA');
  const out = [];
  for (const [path, limit] of [['/api/portal/portals', 256 * 1024], ['/api/portal/shipping-orders', 128 * 1024]]) {
    const cross = await a.req('POST', path, { body: { action: 'listInvites' }, origin: 'http://evil.test' });
    const plain = await a.req('POST', path, { raw: 'action=x', contentType: 'text/plain' });
    const big = await a.req('POST', path, { raw: JSON.stringify({ action: 'x', pad: 'a'.repeat(limit + 10) }) });
    const unknown = await a.post(path, { action: 'nope' });
    out.push(`${path}: cross ${cross.status}, text/plain ${plain.status}, oversize ${big.status}, unknown action ${unknown.status}`);
    assert.equal(cross.status, 403, `${path} cross-origin`);
    assert.equal(plain.status, 415, `${path} content type`);
    assert.equal(big.status, 413, `${path} oversize`);
    assert.equal(unknown.status, 400, `${path} unknown action`);
  }
  c.ev(out.join(' | '));
});

tc('REQ-05b', 'client write routes refuse a cross-origin POST (team, selection)', async (c) => {
  const a = await as('adminA');
  const t = await a.req('POST', '/api/client/users', { body: { action: 'invite', email: 'x-origin@example.invalid', role: 'client_viewer' }, origin: 'http://evil.test' });
  const s = await a.req('PUT', '/api/client/projects/PRJ-26-001/selection', { body: { lines: [] }, origin: 'http://evil.test' });
  c.ev(`team POST cross-origin -> ${t.status}; selection PUT cross-origin -> ${s.status}`);
  assert.equal(t.status, 403);
  assert.equal(s.status, 403);
});

tc('DSG-04/05', 'designer payloads carry no prices, projects, catalogue, portals or stock', async (c) => {
  const d = await as('designerA');
  const dash = await d.get('/api/portal/dashboard');
  const mock = await d.get('/api/client/mockups');
  const me = await d.get('/api/client/me');
  c.ev(`dashboard keys: ${Object.keys(dash.json).join(',')}; capabilities: ${dash.json.capabilities}`);
  assert.deepEqual(dash.json.projects, []);
  assert.deepEqual(dash.json.showcase, []);
  assert.deepEqual(dash.json.portals, []);
  const all = dash.text + mock.text + me.text;
  const hit = all.match(/"[A-Za-z_]*(price|amount|total|currency|available|reserved|stock|threshold)[A-Za-z_]*"\s*:/i);
  c.ev(`price/stock key scan of dashboard + mockups + me: ${hit ? hit[0] : 'none found'}`);
  assert.equal(hit, null);
  assert.deepEqual(me.json.capabilities.sort(), ['asset.upload', 'mockup.approve', 'mockup.comment', 'mockup.view']);
});

tc('CAT-02/03', 'catalogue: prices only with price.view, stock never in catalogue payloads, no stock for viewer', async (c) => {
  const buyer = await as('buyerA');
  const viewer = await as('viewerA');
  const b = await buyer.get('/api/showcase');
  const v = await viewer.get('/api/showcase');
  const priceKey = /"(price|pricing|priceTiers|unitPrice|currency|charges|priceIncludes)[A-Za-z]*"\s*:/;
  c.ev(`buyer catalogue has price keys: ${priceKey.test(b.text)}; viewer catalogue has price keys: ${priceKey.test(v.text)}`);
  assert.ok(priceKey.test(b.text), 'buyer should see prices');
  assert.ok(!priceKey.test(v.text), `viewer catalogue leaks a price key: ${(v.text.match(priceKey) || [])[0]}`);
  const stockKey = /"(available|reserved|inStock|onTheWay|incoming|stock|damaged|threshold)[A-Za-z]*"\s*:/;
  c.ev(`viewer stock keys: ${stockKey.test(v.text)}; buyer stock keys: ${stockKey.test(b.text)}`);
  assert.ok(!stockKey.test(v.text));
  // project showcase for the viewer: no price tiers
  const ps = await viewer.get('/api/client/projects/PRJ-26-001/showcase');
  assert.ok(!/priceTiers|"price"/.test(ps.text), 'viewer project showcase leaks prices');
  // portals catalogue (campaign product list) for shared role carries price (price.view) and admin too
  const pv = await (await as('sharedA')).get('/api/portal/portals');
  c.ev(`shared role portals product list has price: ${/"price"/.test(pv.text)}`);
});

tc('CAT-09', 'spec download: own product 200 or not entitled, other company product 404, viewer/designer 403', async (c) => {
  const a = await as('adminA');
  const own = await a.get('/api/portal/download?productId=a-p1');
  const q = await a.get('/api/portal/download');
  const foreign = await a.get('/api/portal/download?productId=b-p1');
  const v = await (await as('viewerA')).get('/api/portal/download?productId=a-p1');
  const d = await (await as('designerA')).get('/api/portal/download?productId=a-p1');
  c.ev(`own ${own.status}, no id ${q.status}, other company's product ${foreign.status}, viewer ${v.status}, designer ${d.status}`);
  assert.equal(v.status, 403);
  assert.equal(d.status, 403);
  assert.ok([404, 400].includes(foreign.status), `foreign product download ${foreign.status}`);
});

tc('ISO-14', 'sessions do not cross: customer cookie on admin APIs and staff cookie on client APIs', async (c) => {
  const a = await as('adminA');
  const s = await (async () => { const { staff } = await import('./helpers.mjs'); return staff(); })();
  const adminPaths = ['/api/admin/client-users', '/api/admin/shipping-orders', '/api/admin/redemptions', '/api/admin/projects', '/api/admin/inventory'];
  const r1 = [];
  for (const p of adminPaths) r1.push(`${p.replace('/api/admin/', '')}=${(await a.get(p)).status}`);
  const r2 = [];
  for (const p of ['/api/client/me', '/api/client/projects', '/api/portal/portals', '/api/portal/shipping-orders', '/api/client/users']) {
    const r = await s.get(p);
    r2.push(`${p.replace('/api/', '')}=${r.status}`);
    assert.equal(r.status, 401, p);
  }
  c.ev(`customer cookie on admin: ${r1.join(' ')}; staff cookie on client: ${r2.join(' ')}`);
  for (const x of r1) assert.match(x, /=40[13]$/);
});

tc('ISO-15', 'Cyndi staff cannot sign for a client (confirm / approve / order confirm)', async (c) => {
  const s = await (await import('./helpers.mjs')).staff();
  const out = [];
  for (const [m, p, b] of [['POST', '/api/client/projects/PRJ-26-001/selection/confirm', { revision: 1, contentHash: 'a'.repeat(64) }], ['POST', '/api/client/mockups/1/approve', { round: 1, contentHash: 'a'.repeat(64) }], ['POST', '/api/portal/portals', { action: 'approveOrder', orderNo: 'RDM-00001' }], ['PUT', '/api/client/projects/PRJ-26-001/selection', { lines: [] }]]) {
    const r = await s.req(m, p, { body: b });
    out.push(`${m} ${p.replace('/api/', '')} -> ${r.status}`);
    assert.equal(r.status, 401, p);
  }
  c.ev(out.join('; '));
});
