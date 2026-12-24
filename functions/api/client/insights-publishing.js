// Read only the existing public recipient for this Swag Insights release.
// No key creation, key replacement, or access to private client content.
export async function onRequestGet({ request, env }) {
  const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const unavailable = () => new Response('Unavailable', { status: 404, headers });
  if (new URL(request.url).hostname !== 'www.cyndiglobal.com' || !env.DB) return unavailable();
  try {
    const spki = await env.DB.prepare('SELECT public_spki FROM portal_insights_keys WHERE id=1').first('public_spki');
    if (!spki || !/^[A-Za-z0-9+/]+=*$/.test(spki)) return unavailable();
    return new Response('Swag Insights publishing key (public)\n' + spki, { headers });
  } catch {
    return unavailable();
  }
}
