// Provision a single receiver for the private photo collection. The signing-in portal
// uses its normal tenant checks, and the publishing side needs only the PUBLIC key.
// No request supplies key material, a workspace name, or a way to replace a key.
const headers = { 'Content-Type':'text/plain; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' };
export async function onRequestGet({ env, request }) {
  if (new URL(request.url).hostname !== 'www.cyndiglobal.com' || !env.DB) return new Response('Not available', {status:404, headers});
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS portal_insights_keys (id INTEGER PRIMARY KEY CHECK (id=1), public_spki TEXT NOT NULL, private_pkcs8 TEXT NOT NULL)').run();
  const getPublic = () => env.DB.prepare('SELECT public_spki FROM portal_insights_keys WHERE id=1').first('public_spki');
  let publicKey = await getPublic();
  if (!publicKey) {
    const pair = await crypto.subtle.generateKey({
      name:'RSA-OAEP', modulusLength:2048, publicExponent:new Uint8Array([1,0,1]), hash:'SHA-256'
    }, true, ['encrypt', 'decrypt']);
    const exportPart = async (format, key) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey(format, key))));
    await env.DB.prepare('INSERT OR IGNORE INTO portal_insights_keys(id, public_spki, private_pkcs8) VALUES(1, ?, ?)')
      .bind(await exportPart('spki', pair.publicKey), await exportPart('pkcs8', pair.privateKey)).run();
    publicKey = await getPublic();
  }
  return new Response('Swag Insights publishing key (public)\n' + publicKey, {headers});
}
