// Fixture for the endpoint tests of steps 4-5 (tests/mockup-endpoints.test.mjs): the mockupWorld of phase 1 (client A, a CONFIRMED
// selection, three todo mockups, 0021 A-D and 0021c installed) plus the memberships and cookies of every role and an `env` with the
// in-memory R2 stand-in as MEDIA. `call` runs a Pages function handler the way the platform does ({ request, env, params }).
// Accounts (customers.id): 6 admin-a, 7 designer-a, 8 viewer-a, 9 buyer-a, 3 shared storefront (client 7); 10 admin-b, 11 viewer-b (client 8);
// 4 public sign-up without a membership. Cyndi admin cookie: `cyndi`. Every name and id is made up.
import { SECRET, ADMIN_SECRET, BASE, MEMBERS, addMemberships, adminCookie, customerCookie } from './tenancy-fixture.mjs';
import { mockupWorld } from './mockup-fixture.mjs';

export { BASE };
export const IP = '203.0.113.5';

export async function httpWorld({ noBucket = false, world = {}, ...rest } = {}) {
  const w = await mockupWorld({ world: { E: true, ...world }, ...rest });
  addMemberships(w.sqlite);
  const env = { DB: w.db, CUSTOMER_SESSION_SECRET: SECRET, LOGISTICS_SESSION_SECRET: ADMIN_SECRET, ...(noBucket ? {} : { MEDIA: w.bucket }) };
  const cookies = {};
  for (const [name, [id]] of Object.entries(MEMBERS)) cookies[name] = await customerCookie(env, id);
  cookies.signup = await customerCookie(env, 4);
  cookies.cyndi = await adminCookie('ops-a');
  const call = (handler, path, { cookie, method = 'GET', body, form, params, headers = {}, ip = IP, rawBody, contentType, envOver } = {}) => {
    const h = { ...(cookie ? { Cookie: cookie } : {}), ...(ip ? { 'CF-Connecting-IP': ip } : {}), ...headers };
    let payload;
    if (form) payload = form;
    else if (rawBody !== undefined) { payload = rawBody; h['Content-Type'] = contentType || 'application/json'; }
    else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    const init = { method, headers: h };
    if (payload !== undefined) init.body = payload;
    const request = new Request(`${BASE}${path}`, init);
    return handler({ request, env: envOver ? { ...env, ...envOver } : env, params: params || {}, waitUntil: () => {} });
  };
  return { ...w, env, cookies, call };
}
export const jsonOf = async (res) => res.clone().json().catch(() => null);
export const formOf = (bytes, { name = 'design.png', type = 'image/png', fields = {} } = {}) => {
  const form = new FormData();
  form.append('file', new File([bytes], name, { type }));
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return form;
};
