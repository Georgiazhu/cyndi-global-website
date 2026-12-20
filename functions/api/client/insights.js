// Store only ciphertext in the public repository. The AES key is sealed to this
// portal's private D1 key. Always check the current tenant before reading a file.
import { requireClientCapability, authErrorResponse, CLIENT_NO_STORE } from '../../_lib/client-auth.js';
import { assets, envelope } from '../../_lib/insights-release.js';

const unbase64 = text => Uint8Array.from(atob(text), char => char.charCodeAt(0));
const headers = {
  ...CLIENT_NO_STORE,
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};

async function openKey(db) {
  const encoded = await db.prepare('SELECT private_pkcs8 FROM portal_insights_keys WHERE id=1').first('private_pkcs8');
  const recipient = await crypto.subtle.importKey(
    'pkcs8', unbase64(encoded), {name:'RSA-OAEP', hash:'SHA-256'}, false, ['unwrapKey']
  );
  return crypto.subtle.unwrapKey('raw', unbase64(envelope), recipient, 'RSA-OAEP', 'AES-GCM', false, ['decrypt']);
}

// Only a non-extractable CryptoKey is reused. Neither credentials nor unsealed
// responses are shared between requests.
let releaseKey;
export async function onRequestGet({request, env}) {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'catalog.view');
  } catch (error) {
    return authErrorResponse(error);
  }
  if (String(ctx.membership.clientCode).toUpperCase() !== 'HRT')
    return new Response('Access denied', {status:403, headers});

  const url = new URL(request.url);
  const asset = url.searchParams.get('asset');
  if (!assets.has(asset)) return new Response('Not found', {status:404, headers});
  try {
    const response = await env.ASSETS.fetch(new Request(new URL('/portal/research/' + asset + '.bin', url)));
    if (!response.ok) throw new Error('Missing asset');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!releaseKey) releaseKey = await openKey(env.DB);
    const plain = await crypto.subtle.decrypt({
      name:'AES-GCM', iv:bytes.subarray(0, 12),
      additionalData:new TextEncoder().encode('HRT/' + asset),
    }, releaseKey, bytes.subarray(12));
    return new Response(plain, {
      headers:{...headers, 'Content-Type':asset.endsWith('.json') ? 'application/json; charset=utf-8' : 'image/webp'}
    });
  } catch {
    return new Response('Swag Insights is temporarily unavailable.', {status:503, headers});
  }
}
