// Fixture for the endpoint tests of steps 1-3 (tests/selection-endpoints.test.mjs): the selection world of selection-fixture.mjs
// (0020 + 0021 A-D + 0021c, two companies with catalogues) plus the memberships and cookies of every role, a Cyndi admin cookie
// and `call`, which runs a Pages function handler the way the platform does ({ request, env, params }).
// Accounts (customers.id): 6 admin-a, 7 designer-a, 8 viewer-a, 9 buyer-a, 3 shared storefront (company 7); 10 admin-b, 11 viewer-b
// (company 8); 4 public sign-up without a membership. Cyndi admin cookie: `cyndi`. Every name and id is made up.
import { ADMIN_SECRET, BASE, MEMBERS, SECRET, addMemberships, adminCookie, customerCookie } from './tenancy-fixture.mjs';
import { CLIENT_A, CLIENT_B, CYNDI, d1, selSqlite } from './selection-fixture.mjs';
import { createProject, publishShowcase, setShowcaseItems } from '../../functions/_lib/selection.js';

export { BASE, CLIENT_A, CLIENT_B, CYNDI };
export const IP = '203.0.113.7';

export const jsonOf = async (res) => res.clone().json().catch(() => null);
/** Every key name of a JSON value, at any depth. */
export const keysOf = (v, acc = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, acc));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { acc.add(k); keysOf(x, acc); }
  return acc;
};

/**
 * `showcase`: product ids Cyndi puts on the Showcase of the first project of company A and publishes (null = no Showcase at all,
 * [] is not allowed by the domain). The first project is created through the library, like the endpoint does.
 */
export async function selHttpWorld({ showcase = ['p1', 'p2', 'p3', 'p5'], publish = true, extraEnv = {} } = {}) {
  const sqlite = selSqlite({ E: true });
  addMemberships(sqlite);
  const db = d1(sqlite);
  const env = { DB: db, CUSTOMER_SESSION_SECRET: SECRET, LOGISTICS_SESSION_SECRET: ADMIN_SECRET, ...extraEnv };
  const cookies = {};
  for (const [name, [id]] of Object.entries(MEMBERS)) cookies[name] = await customerCookie(env, id);
  cookies.signup = await customerCookie(env, 4);
  cookies.cyndi = await adminCookie('ops-a');
  const call = (handler, path, { cookie, method = 'GET', body, params, headers = {}, ip = IP, rawBody, contentType, envOver } = {}) => {
    const h = { ...(cookie ? { Cookie: cookie } : {}), ...(ip ? { 'CF-Connecting-IP': ip } : {}), ...headers };
    let payload;
    if (rawBody !== undefined) { payload = rawBody; h['Content-Type'] = contentType || 'application/json'; }
    else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = contentType || 'application/json'; }
    const init = { method, headers: h };
    if (payload !== undefined) init.body = payload;
    const request = new Request(`${BASE}${path}`, init);
    return handler({ request, env: envOver ? { ...env, ...envOver } : env, params: params || {}, waitUntil: () => {} });
  };
  const out = { sqlite, db, env, cookies, call };
  const first = await createProject(db, { clientId: CLIENT_A, userId: '6', createdBy: 'admin-a', fields: { title: 'Autumn kit' } });
  out.projectNo = first.projectNo;
  if (showcase) {
    await setShowcaseItems(db, { projectNo: out.projectNo, actor: CYNDI, items: showcase.map((productId) => ({ productId })) });
    if (publish) await publishShowcase(db, { projectNo: out.projectNo, actor: CYNDI });
  }
  /** A project of company B with a published Showcase of q1. */
  out.projectB = async () => {
    const p = await createProject(db, { clientId: CLIENT_B, userId: '10', createdBy: 'admin-b', fields: { title: 'Other kit' } });
    await setShowcaseItems(db, { projectNo: p.projectNo, actor: CYNDI, items: [{ productId: 'q1' }] });
    await publishShowcase(db, { projectNo: p.projectNo, actor: CYNDI });
    return p.projectNo;
  };
  return out;
}
