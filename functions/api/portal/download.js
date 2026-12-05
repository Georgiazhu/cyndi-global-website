// GET /api/portal/download?productId=...&type=spec|info — 产品资料下载。
// P2：需要能力 catalog.download（client_admin、client_designer），且商品必须属于调用者自己的客户（client_id，
// 别家的商品 404）。服务端强制校验，前端隐藏按钮不是唯一防线。旧的 senior / portal_role 不再参与判断。
// 生成 UTF-8 文本资料（含 BOM，Excel 可直接打开），无需额外依赖或二进制打包。
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { withDbTiming } from '../../_lib/db-timing.js';
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'catalog.download');
  } catch (e) {
    return authErrorResponse(e, CLIENT_NO_STORE);
  }
  const cors = CLIENT_NO_STORE;
  const params = new URL(request.url).searchParams;
  const productId = (params.get('productId') || '').trim();
  if (!productId || productId.length > 200) return json({ error: 'Invalid productId' }, 400, cors);

  try {
    const p = await env.DB.prepare('SELECT * FROM showcase_products WHERE id = ?1 AND client_id = ?2 AND COALESCE(hidden, 0) = 0').bind(productId, ctx.clientId).first();
    if (!p) return json({ error: 'Product not found' }, 404, cors);
    const lines = [];
    lines.push('CYNDI GLOBAL — PRODUCT SPECIFICATION');
    lines.push('=====================================');
    lines.push(`Product : ${p.name || ''}`);
    lines.push(`SKU     : ${p.sku || productId}`);
    lines.push(`Category: ${p.category_id || ''}`);
    lines.push(`MOQ     : ${p.moq ?? ''}`);
    lines.push(`Lead time: ${p.lead_time ?? ''} working days`);
    lines.push(`Materials: ${p.materials || ''}`);
    if (p.description) lines.push('', 'DESCRIPTION', p.description);
    if (p.spec) lines.push('', 'SPECIFICATION', p.spec);
    if (p.size_chart) {
      lines.push('', 'SIZE CHART');
      try {
        const sc = typeof p.size_chart === 'string' ? JSON.parse(p.size_chart) : p.size_chart;
        if (Array.isArray(sc)) sc.forEach((row) => lines.push(typeof row === 'object' ? JSON.stringify(row) : String(row)));
        else lines.push(String(sc));
      } catch { lines.push(String(p.size_chart)); }
    }
    const parseArr = (v) => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
    const features = parseArr(p.features_json);
    if (features.length) lines.push('', 'FEATURES', ...features.map((f) => `- ${f}`));
    const colors = parseArr(p.colors_json).map((c) => (typeof c === 'object' ? c.name : c)).filter(Boolean);
    if (colors.length) lines.push('', 'COLOURS', colors.join(', '));
    const sizes = parseArr(p.sizes_json).map((s) => (typeof s === 'object' ? (s.name || s.label) : s)).filter(Boolean);
    if (sizes.length) lines.push('', 'SIZES', sizes.join(', '));
    if (p.image) lines.push('', 'MAIN IMAGE', p.image);
    const gallery = parseArr(p.gallery_json);
    if (gallery.length) lines.push('', 'IMAGE ASSETS', ...gallery.map((u, i) => `${i + 1}. ${u}`));
    lines.push('', `Generated: ${new Date().toISOString()}`, 'Confidential — for authorised recipients only.');

    const body = '\uFEFF' + lines.join('\r\n');
    const safe = (p.sku || p.id || 'product').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="CyndiGlobal_${safe}_spec.txt"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (e) {
    console.error('portal download:', e?.message);
    return json({ error: 'Could not generate download' }, 500, cors);
  }
  });
}
