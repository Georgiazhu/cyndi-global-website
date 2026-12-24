// Run on Node 24: node --test tests/portal-insights.test.mjs
// Exercise the real endpoint, tenant checks, role matrix and WebCrypto with
// ephemeral keys and synthetic files. No deployed assets, keys or network calls.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const endpoint = new URL('../functions/api/client/insights.js', import.meta.url);
const lib = new URL('../../_lib/', endpoint);
const jsonName = 'gallery.json';
const edition = 'editions.json';
const photoName = 'img-1471.webp';
const content = new Map([
  [jsonName, Buffer.from('{"items":["Example"]}')],
  ['voices.json', Buffer.from('[{"quote":"A sample"}]')],
  [edition, Buffer.from('{"issues":[{"title":"Sample issue"}]}')],
  [photoName, Buffer.from('RIFF....WEBP')],
  ['features.json', Buffer.from('{"issues":[]}')],
  ['feature-01.json', Buffer.from('{"html":"<!doctype html><p>Article</p>"}')],
  ['feature-01.webp', Buffer.from('RIFF....WEBPfeature')],
  ['gallery-cover.webp', Buffer.from('RIFF....WEBPcover')],
]);
const encrypted = new Map();
let pkcs8, get, coldStart;

before(async () => {
  const rsa = await crypto.subtle.generateKey({
    name: 'RSA-OAEP', hash: 'SHA-256', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1),
  }, true, ['wrapKey', 'unwrapKey']);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const editorialKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const featureKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const featureEnvelope = Buffer.from(await crypto.subtle.wrapKey('raw', featureKey, rsa.publicKey, 'RSA-OAEP')).toString('base64');
  pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', rsa.privateKey)).toString('base64');
  const envelope = Buffer.from(await crypto.subtle.wrapKey('raw', key, rsa.publicKey, 'RSA-OAEP')).toString('base64');
  const editionsEnvelope = Buffer.from(await crypto.subtle.wrapKey('raw', editorialKey, rsa.publicKey, 'RSA-OAEP')).toString('base64');
  for (const [name, plain] of content) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const keyForFile = name.startsWith('feature') ? featureKey : [edition, 'voices.json', 'gallery-cover.webp'].includes(name) ? editorialKey : key;
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: Buffer.from('HRT/' + name) }, keyForFile, plain);
    encrypted.set(name, Buffer.concat([iv, Buffer.from(data)]));
  }

  // Stub only session/storage dependencies. The real client-auth module checks
  // membership, status and role before insights.js checks clientCode.
  const stubs = new Map(Object.entries({
    'auth.js': `export const json = (v, status, headers) => Response.json(v, {status, headers}),
      readSession = () => null, getAdminSecret = () => null;`,
    'customer-auth.js': `export const NOT_CONFIGURED_ERROR='Not configured', customerSessionsConfigured=()=>true,
      readCustomerSession = (_, env) => env.session;`,
    'tenancy-schema.js': 'export const ensureTenancyColumns=()=>{}, ensureTenancySchema=()=>{};',
    'client-audit.js': 'export const userExpiryAuditWrite=()=>{};',
    'insights-release.js': `export const assets = new Set(${JSON.stringify([...content.keys()])}),
      featureAssets = new Set(['features.json','feature-01.json','feature-01.webp']),
      featureEnvelope = ${JSON.stringify(featureEnvelope)},
      envelope = ${JSON.stringify(envelope)}, editionsEnvelope = ${JSON.stringify(editionsEnvelope)};`,
  }).map(([name, source]) => [new URL(name, lib).href, source]));
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('.') && context.parentURL) {
        const stub = stubs.get(new URL(specifier, context.parentURL).href);
        if (stub) return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stub) };
      }
      return next(specifier, context);
    },
  });
  try {
    get = (await import(endpoint)).onRequestGet;
    coldStart = (await import(endpoint.href + '?recovery')).onRequestGet;
  } finally {
    hooks.deregister();
  }
});

function fixture(handler = get) {
  const requests = [], reads = [];
  const env = {
    session: {
      customer: { id: 1 },
      membership: { role: 'client_viewer', client_code: 'HRT', client_id: 2, status: 'active', client_status: 'active' },
    },
    DB: { prepare: sql => ({ first(field) { reads.push({ sql, field }); return pkcs8; } }) },
    ASSETS: { fetch(request) {
      requests.push(request);
      const name = new URL(request.url).pathname.split('/').pop().replace(/\.bin$/, '');
      return new Response(encrypted.get(name));
    } },
  };
  async function hit(name = jsonName, rawQuery = '?asset=' + encodeURIComponent(name)) {
    const request = new Request('https://portal.example/api/client/insights' + rawQuery, { headers: { Cookie: 'example=1' } });
    const response = await handler({ request, env });
    assert.match(response.headers.get('cache-control'), /private/i);
    assert.match(response.headers.get('cache-control'), /no-store/i);
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.equal(response.headers.has('access-control-allow-origin'), false);
    return response;
  }
  return { env, hit, requests, reads };
}

test('anonymous, non-member, disabled, expired, unknown-role and non-HRT requests are denied before asset or key access', async () => {
  const { env, hit, reads, requests } = fixture();
  const { customer, membership } = env.session;
  for (const [session, status] of [
    [{}, 401], [{ customer }, 403],
    ...[{ status: 'disabled' }, { client_status: 'disabled' }, { role: 'unknown' }, { expires_at: '2020-01-01T00:00:00Z' },
      { role: 'client_designer', client_code: 'OTHER' },
      { client_code: 'CYT' }, { client_code: 'OTHER', role: 'client_admin' }].map(change =>
      [{ customer, membership: { ...membership, ...change } }, 403]),
  ]) {
    env.session = session;
    assert.equal((await hit(jsonName, '?asset=gallery.json&client=HRT')).status, status);
    assert.equal((await hit(edition)).status, status);
    assert.equal((await hit('gallery-cover.webp')).status, status);
    assert.equal((await hit('voices.json')).status, status);
    assert.equal((await hit('features.json')).status, status);
    assert.equal((await hit('feature-01.json')).status, status);
    assert.equal((await hit('feature-01.webp')).status, status);
  }
  assert.deepEqual(requests, []);
  assert.deepEqual(reads, []);
});

test('missing, unlisted, nested and encoded paths never reach storage', async () => {
  const { hit, requests, reads } = fixture();
  for (const q of ['', '?asset=', '?asset=unlisted.webp', '?asset=gallery.json.bin', '?asset=..%2Fgallery.json',
    '?asset=%2Fgallery.json', '?asset=nested%2Fgallery.json', '?asset=__proto__']) {
    assert.equal((await hit(null, q)).status, 404);
  }
  assert.deepEqual(requests, []);
  assert.deepEqual(reads, []);
});

test('the source library and editions can each recover independently from a missing key', async () => {
  const { env, hit } = fixture(coldStart);
  env.DB.prepare = () => ({ first: async () => null });
  const res = await hit();
  assert.equal(res.status, 503);
  assert.equal(await res.text(), 'Swag Insights is temporarily unavailable.');
  const valid = fixture(coldStart);
  assert.equal((await valid.hit()).status, 200);
  assert.equal((await hit(edition)).status, 503);
  assert.equal((await hit(photoName)).status, 200);
  assert.equal((await hit('voices.json')).status, 503);
  assert.equal((await valid.hit(edition)).status, 200);
  assert.equal((await hit(edition)).status, 200);
  assert.equal((await hit('voices.json')).status, 200);
  assert.equal((await hit('gallery-cover.webp')).status, 200);
  assert.equal(valid.reads.length, 2);
});

test('all active HRT roles can read Swag Insights independently of Catalog', async () => {
  const { env, hit } = fixture();
  const { ROLES, capsForRole } = await import('../functions/_lib/capabilities.js');
  assert.equal(capsForRole('client_designer').has('catalog.view'), false);
  for (const role of ROLES) {
    env.session.membership.role = role;
    for (const name of content.keys()) {
      assert.equal((await hit(name)).status, 200, role + ' ' + name);
    }
  }
});

test('HRT members receive exact JSON and WebP bytes, without forwarding their session', async () => {
  const { env, hit, requests } = fixture();
  for (const [name, data] of content) {
    const response = await hit(name);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), name.endsWith('.json') ? 'application/json; charset=utf-8' : 'image/webp');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), data);
    const req = requests.at(-1);
    assert.equal(req.url, 'https://portal.example/portal/research/' + name + '.bin');
    assert.equal(req.headers.has('cookie'), false);
  }
  env.session.membership.client_code = 'OTHER';
  assert.equal((await hit()).status, 403);
  assert.equal((await hit(edition)).status, 403);
  assert.equal(requests.length, content.size, 'the cached key must never bypass the tenant check');
});

test('unavailable assets, damaged files and mismatched file names give the same generic failure', async () => {
  const { env, hit } = fixture();
  const damaged = Buffer.from(encrypted.get(jsonName));
  damaged[damaged.length - 1] ^= 1;
  for (const fetch of [
    () => new Response('missing', { status: 404 }),
    () => { throw new Error('internal storage details'); },
    () => new Response(damaged),
    () => new Response(encrypted.get('voices.json')),
    () => new Response('short'),
  ]) {
    env.ASSETS.fetch = fetch;
    const response = await hit();
    assert.equal(response.status, 503);
    assert.equal(await response.text(), 'Swag Insights is temporarily unavailable.');
  }
});

test('Swag Insights keeps the requested tab during sign-in and only opens for eligible HRT members', async () => {
  const {readFileSync} = await import('node:fs');
  const {runInNewContext} = await import('node:vm');
  const script = readFileSync(new URL('../product-showcase/public/portal/dashboard/project-views.js', import.meta.url), 'utf8');
  for (const [status, code, access, expected] of [
    ['auth', '', false, []], // login has started, leave next= untouched
    ['ok', 'HRT', true, ['insights']],
    ['ok', 'HRT', false, ['insights']],
    ['ok', 'OTHER', false, ['mockups']],
    ['ok', 'CYT', true, ['projects']],
  ]) {
    const views = [];
    let started = false;
    const scope = {
      document: { getElementById: id => id === 'view-projects' ? {} : null },
      location: { search: '?view=insights&insightReport=neurips-2026-global-community-voices' },
      setView: name => views.push(name),
      setTimeout: callback => callback(),
      setInterval() {},
      URLSearchParams,
      CyndiTabs: {
        getMe: async () => {
          started = true;
          return {status, caps: new Set(access ? ['catalog.view'] : ['mockup.approve']), me: {client: {code}}};
        },
        onWrite() {},
      },
    };
    runInNewContext(script, scope);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(started);
    assert.deepEqual(views, expected);
  }
});
