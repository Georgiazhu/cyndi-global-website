// 统一物流查询入口（客户面向）
// GET /api/tracking?q=<单号或产品编号>&phone=<手机号后四位，可选>
//   - 顺丰运单号（SF 前缀）→ 服务端代理调用顺丰国际 EXP_RECE_SEARCH_ROUTES，归一化轨迹
//   - 纯 12 位数字 → 先查燕文，查不到且配置了顺丰凭证时再用顺丰兜底
//   - 燕文运单号 / 尾程单号 → 实时代理调用燕文 API，返回归一化轨迹
//   - 自有产品编号（如 CY-THERMOS-001）→ 查 D1 logistics_records
//   - 也兼容 ?trackingNo= / ?productNo= / ?nums= 旧参数名
//
// 凭证：Cloudflare Pages 环境变量 SF_PARTNER_ID / SF_CHECKWORD、YANWEN_AUTH_CODE。
// 凭证只在服务端使用，绝不下发到前端。

import { corsHeaders, json } from '../_lib/auth.js';
import { YANWEN_TRACK_URL, normalizeYanwen, looksLikeYanwenNo } from '../_lib/yanwen.js';
import { looksLikeSFNo, looksLikeSFPossibleNumeric, isSFConfigured, querySF } from '../_lib/sf.js';

const TIMEOUT_MS = 8000;

export async function onRequestGet({ request, env }) {
  const headers = corsHeaders(request);
  const url = new URL(request.url);
  const q = (url.searchParams.get('q')
    || url.searchParams.get('trackingNo')
    || url.searchParams.get('nums')
    || url.searchParams.get('productNo')
    || '').trim();
  const phone = (url.searchParams.get('phone')
    || url.searchParams.get('checkPhoneNo')
    || '').trim();

  if (!q) return json({ error: 'Please enter a tracking number or product number.' }, 400, headers);

  // 明确是顺丰单号：先查后台人工录入的静态记录；未命中再走顺丰实时通道。
  // 这样即使顺丰 API 尚未开通，已录入的 SF 单号也能在客服页查到轨迹。
  if (looksLikeSFNo(q)) {
    const local = await queryLocal(q, env);
    if (local.found) return respond(local, headers);
    return respond(await querySF({ trackingNo: q, phoneLast4: phone, env }), headers);
  }

  // 燕文通道（含纯数字尾程单号）
  if (looksLikeYanwenNo(q)) {
    const result = await queryYanwen(q, env);
    // 12 位纯数字在两家都可能成立：燕文查不到时再试顺丰
    if (!result.found && looksLikeSFPossibleNumeric(q) && isSFConfigured(env)) {
      const sfResult = await querySF({ trackingNo: q, phoneLast4: phone, env });
      if (sfResult.found) return respond(sfResult, headers);
      // 燕文未配置时不要把"未配置"错误展示给客户，改以顺丰查询结果为准
      if (result.code === 'LIVE_TRACKING_NOT_CONFIGURED' && sfResult.code !== 'SF_TRACKING_NOT_CONFIGURED') {
        return respond(sfResult, headers);
      }
      return respond({ ...result, alsoChecked: 'sf' }, headers);
    }
    return respond(result, headers);
  }

  return respond(await queryLocal(q, env), headers);
}

/** 按业务码决定 HTTP 状态；错误文案统一来自归一化结果。 */
function respond(result, headers) {
  let status = 200;
  if (result.found === false) {
    const code = String(result.code || '');
    if (code === 'LIVE_TRACKING_NOT_CONFIGURED' || code === 'SF_TRACKING_NOT_CONFIGURED' || code === 'DATABASE_NOT_CONFIGURED') status = 503;
    else if (code === 'TRACKING_TIMEOUT') status = 504;
    else if (code === 'DATABASE_ERROR' || code === 'TRACKING_UPSTREAM_ERROR'
      || code === 'TRACKING_NETWORK_ERROR' || code === 'SF_AUTH_FAILED' || /^SF_A\d{4}$/.test(code)) status = 502;
    else status = 404;
  } else if (!result.found && result.error) {
    status = 503;
  }
  return json(result, status, headers);
}

async function queryYanwen(trackingNo, env) {
  const auth = String(env.YANWEN_AUTH_CODE || '').trim();
  if (!auth) {
    return {
      found: false, source: 'live', query: trackingNo,
      code: 'LIVE_TRACKING_NOT_CONFIGURED',
      error: 'Live tracking is not configured yet. Please contact us.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const upstream = await fetch(`${YANWEN_TRACK_URL}?nums=${encodeURIComponent(trackingNo)}`, {
      method: 'GET',
      headers: { Authorization: auth, Accept: 'application/json' },
      signal: controller.signal,
    });

    if (!upstream.ok) {
      return {
        found: false, source: 'live', query: trackingNo,
        code: 'TRACKING_UPSTREAM_ERROR',
        error: `Tracking service returned ${upstream.status}`,
      };
    }

    const payload = await upstream.json().catch(() => null);
    return normalizeYanwen(payload, trackingNo);
  } catch (err) {
    const timedOut = err && err.name === 'AbortError';
    return {
      found: false, source: 'live', query: trackingNo,
      error: timedOut ? 'Tracking service timed out. Please try again.' : 'Unable to reach tracking service.',
      code: timedOut ? 'TRACKING_TIMEOUT' : 'TRACKING_NETWORK_ERROR',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function queryLocal(productNo, env) {
  const key = productNo.trim().toUpperCase();
  if (!env.DB) {
    return {
      found: false, source: 'cyndi', query: productNo,
      code: 'DATABASE_NOT_CONFIGURED', error: 'Database binding is not configured.',
    };
  }
  try {
    const row = await env.DB
      .prepare('SELECT data_json FROM logistics_records WHERE product_no = ?1')
      .bind(key)
      .first();

    if (!row) {
      return {
        found: false, source: 'cyndi', query: productNo,
        error: 'No logistics record found for this number.',
      };
    }

    const record = JSON.parse(row.data_json);
    // 统一结构：补齐 source / found 字段，保留自有库原有事件与仓库照片
    return {
      ...record,
      found: true,
      source: 'cyndi',
      // 面向客户一律显示为自有品牌，覆盖自有库中可能存在的承运商字段。
      carrier: 'Cyndi Global',
      query: productNo,
      statusLabel: record.statusLabel || '',
      statusLabelZh: record.statusLabelZh || '',
      trackingNo: record.trackingNo || '',
      events: Array.isArray(record.events) ? record.events : [],
      warehouseImages: Array.isArray(record.warehouseImages) ? record.warehouseImages : [],
    };
  } catch (err) {
    return {
      found: false, source: 'cyndi', query: productNo,
      code: 'DATABASE_ERROR', error: 'Unable to read logistics record.',
    };
  }
}
