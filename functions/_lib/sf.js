// 顺丰国际（SF Express）路由查询工具
// 官方文档：
//   路由查询 EXP_RECE_SEARCH_ROUTES https://open.sf-express.com/Api/ApiDetails?level3=397
//   通用规范 / OAuth2 鉴权          https://open.sf-express.com/developSupport/976720
//   操作码与状态对照                https://open.sf-express.com/developSupport/734349
//
// 仅在 Cloudflare Worker（服务端）使用：顾客编码与校验码绝不下发浏览器。
// 前端统一消费与燕文通道相同的归一化结构。

const SERVICE_CODE = 'EXP_RECE_SEARCH_ROUTES';
const TIMEOUT_MS = 8000;

const ENDPOINTS = {
  production: {
    gateway: 'https://bspgw.sf-express.com/std/service',
    token: 'https://bspgw.sf-express.com/oauth2/accessToken',
  },
  hk: {
    gateway: 'https://sfapi-hk.sf-express.com/std/service',
    token: 'https://bspgw.sf-express.com/oauth2/accessToken',
  },
  sandbox: {
    gateway: 'https://sfapi-sbox.sf-express.com/std/service',
    token: 'https://sfapi-sbox.sf-express.com/oauth2/accessToken',
  },
};

// 顺丰平台结果码 → 面向客户的友好提示（不回传原始错误，避免泄露账号信息）
const PLATFORM_ERRORS = {
  A1001: 'Tracking request was rejected. Please check the number.',
  A1003: 'Online tracking is not available from this network yet. Please contact us.',
  A1004: 'Online tracking is not enabled for this account. Please contact us.',
  A1005: 'Too many tracking requests. Please try again shortly.',
  A1006: 'Tracking authentication failed. Please contact us.',
  A1009: 'Tracking service is temporarily unavailable. Please try again later.',
  A1011: 'Tracking authentication expired. Please try again later.',
  A1099: 'Tracking service is temporarily unavailable. Please try again later.',
};

// 顺丰一级状态码 → 前端统一状态
const FIRST_STATUS = {
  1: { state: 'in_transit', en: 'Picked up', zh: '已揽收' },
  2: { state: 'in_transit', en: 'In transit', zh: '运送中' },
  3: { state: 'out_for_delivery', en: 'Out for delivery', zh: '派送中' },
  4: { state: 'delivered', en: 'Delivered', zh: '已签收' },
  5: { state: 'closed', en: 'Voided', zh: '已作废' },
  6: { state: 'closed', en: 'Cancelled', zh: '已取消' },
  7: { state: 'pending', en: 'Awaiting pickup', zh: '待揽收' },
  10: { state: 'pending', en: 'Processing', zh: '仓库处理中' },
  11: { state: 'available_for_pickup', en: 'Ready for pickup', zh: '待取件' },
  13: { state: 'out_for_delivery', en: 'Out for delivery', zh: '待派送' },
};

// 常见路由操作码 → 中文节点名（language=en 时顺丰只返回英文 remark）
const OP_CODES_ZH = {
  10: '代理航班起飞', 11: '代理航班落地', 14: '货件已放行', 15: '海关查验',
  16: '正式报关待申报', 17: '海关待查', 18: '海关扣件', 30: '装车', 31: '卸车',
  33: '滞留件入仓', 34: '滞留件出仓', 36: '封车操作', 43: '收件入仓',
  44: '派件出仓', 46: '二程接驳收件', 50: '一票一件', 51: '一票多件子件',
  54: '上门收件', 64: '转出晨配', 65: '晨配转入', 70: '问题件', 77: '中转滞留',
  80: '签收', 88: '外资航空起飞', 89: '外资航空落地', 98: '代理路由信息',
  99: '退回单打印', 105: '航空起飞', 106: '航空落地', 114: '航空异常',
  119: '税金支付完成', 125: '快递员派件至丰巢/无人车',
  127: '寄件客户将快件放至丰巢', 129: '快递员从丰巢收件成功',
  135: '信息记录', 140: '国际件特殊通知', 151: '分配师傅', 154: '师傅上门',
  202: '出库', 204: '快件交接', 211: '星管家派件交接', 218: '快件到达临时自取点',
  230: '快件发出', 231: '快件到达', 302: '车辆发车', 306: '车辆异常',
  405: '船舶离港', 406: '船舶到港', 604: 'CFS 清关', 605: '运力抵达口岸',
  606: '清关完成', 610: '批量清关延误', 612: '暂存口岸待申报',
  613: '海关放行待补税', 614: '清关时效延长', 616: '货物放行待补税',
  621: '检疫扣件', 626: '到转第三方快递', 630: '落地配派件出仓',
  631: '新单退回', 632: '储物柜交接', 634: '港澳台二程接驳派件',
  642: '门市/顺丰站快件上架', 647: '寄方准备快件中', 649: '转运中',
  655: '合作点收件', 656: '合作点交接给顺丰', 657: '合作点从顺丰交接',
  658: '合作点已派件', 681: '到达待取', 701: '一票多件拍照收件',
  900: '订舱路由', 930: '外配装车', 931: '外配卸车', 933: '外配出仓',
  934: '外配异常', 935: '外配签收', 950: '快速收件', 980: '第三方签收',
};

let tokenCache = null; // { value, expiresAt } —— Worker isolate 内复用 2 小时令牌

/** 读取服务端配置；凭证只存在于 Worker 环境变量中。 */
export function sfConfig(env) {
  const environment = String(env.SF_ENV || 'production').toLowerCase();
  const preset = ENDPOINTS[environment] || ENDPOINTS.production;
  return {
    partnerID: String(env.SF_PARTNER_ID || '').trim(),
    secret: String(env.SF_CHECKWORD || env.SF_SECRET || '').trim(),
    gateway: String(env.SF_GATEWAY || '').trim() || preset.gateway,
    tokenUrl: String(env.SF_TOKEN_URL || '').trim() || preset.token,
  };
}

export function isSFConfigured(env) {
  const cfg = sfConfig(env);
  return Boolean(cfg.partnerID && cfg.secret);
}

function normalizeNo(value) {
  return String(value || '').trim().toUpperCase().replace(/[\s-]/g, '');
}

/** 明确带 SF 前缀的顺丰运单号（如 SF1011603494291） */
export function looksLikeSFNo(value) {
  return /^(SF|SFL)\d{8,16}[A-Z]{0,2}$/.test(normalizeNo(value));
}

/** 纯 12 位数字既可能是顺丰也可能是燕文尾程号：先查燕文，查不到再用顺丰兜底 */
export function looksLikeSFPossibleNumeric(value) {
  return /^\d{12}$/.test(normalizeNo(value));
}

async function postForm(url, params, timeoutMs = TIMEOUT_MS) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') body.append(key, String(value));
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Upstream HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/** OAuth2 accessToken 有效期 2 小时，提前 60 秒刷新；不落盘、不进日志。 */
async function getAccessToken(cfg) {
  if (tokenCache && tokenCache.value && Date.now() < tokenCache.expiresAt) return tokenCache.value;
  const data = await postForm(cfg.tokenUrl, {
    partnerID: cfg.partnerID,
    secret: cfg.secret,
    grantType: 'password',
  });
  if (data?.apiResultCode !== 'A1000' || !data.accessToken) {
    const err = new Error('SF authentication failed');
    err.code = 'SF_AUTH_FAILED';
    err.publicMessage = 'Tracking authentication failed. Please contact us.';
    throw err;
  }
  const ttl = Number(data.expiresIn) || 7200;
  tokenCache = { value: data.accessToken, expiresAt: Date.now() + Math.max(60, ttl - 60) * 1000 };
  return tokenCache.value;
}

/** 查询顺丰路由，返回与燕文通道一致的结构。 */
export async function querySF({ trackingNo, phoneLast4 = '', env }) {
  const cfg = sfConfig(env);
  const base = {
    found: false, source: 'live', query: trackingNo, trackingNo,
    carrier: 'Cyndi Global', events: [], warehouseImages: [],
  };
  if (!cfg.partnerID || !cfg.secret) {
    return { ...base, code: 'SF_TRACKING_NOT_CONFIGURED', error: 'SF live tracking is being set up. Please contact us.' };
  }

  const msgData = {
    language: 'en',
    trackingType: '1',
    trackingNumber: [normalizeNo(trackingNo)],
    methodType: '1',
  };
  const phone = String(phoneLast4 || '').trim();
  if (/^\d{4}$/.test(phone)) msgData.checkPhoneNo = phone;

  try {
    const accessToken = await getAccessToken(cfg);
    const payload = await postForm(cfg.gateway, {
      partnerID: cfg.partnerID,
      requestID: crypto.randomUUID(),
      serviceCode: SERVICE_CODE,
      timestamp: Date.now(),
      accessToken,
      msgData: JSON.stringify(msgData),
    });
    return normalizeSF(payload, trackingNo);
  } catch (err) {
    const timedOut = err?.name === 'AbortError';
    const code = err?.code || (timedOut ? 'TRACKING_TIMEOUT' : 'TRACKING_NETWORK_ERROR');
    return {
      ...base,
      code,
      error: err?.publicMessage || (timedOut
        ? 'Tracking service timed out. Please try again.'
        : 'Unable to reach tracking service.'),
    };
  }
}

function hasChinese(text) {
  return /[\u4e00-\u9fa5]/.test(String(text || ''));
}

/** 面向客户统一使用自有品牌，抹去上游承运商名称。 */
function scrubCarrier(text) {
  if (!text || typeof text !== 'string') return text;
  return text
    .replace(/SF\s*Express\s*International/gi, 'Cyndi Global')
    .replace(/SF\s*Express/gi, 'Cyndi Global')
    .replace(/顺丰速运/g, 'Cyndi Global')
    .replace(/顺丰/g, 'Cyndi Global')
    .replace(/\bSF\b/g, 'Cyndi Global');
}

function pad(value) {
  return String(value).padStart(2, '0');
}

/** 顺丰 acceptTime（YYYY-MM-DD HH:mm:ss，按北京时间）→ 毫秒时间戳 */
function parseSFTime(value) {
  if (!value) return 0;
  const raw = String(value).trim().replace(/\//g, '-');
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw)) return Date.parse(raw) || 0;
  const match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (!match) return Date.parse(raw) || 0;
  const [, year, month, day, hour = '00', minute = '00', second = '00'] = match;
  return Date.parse(`${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}+08:00`) || 0;
}

function sfTimeToISO(value) {
  const ms = parseSFTime(value);
  if (!ms) return '';
  return new Date(ms + 8 * 3600 * 1000).toISOString().replace('.000Z', '+08:00').replace('Z', '+08:00');
}

function statusOf(route) {
  const text = `${route.firstStatusName || ''} ${route.secondaryStatusName || ''} ${route.remark || ''}`;
  if (/退回|退件|return(ed)?/i.test(text)) return { state: 'returned', en: 'Returned', zh: '已退回' };
  if (/异常|遗失|破损|扣件|exception|damaged|lost/i.test(text)) return { state: 'exception', en: 'Exception', zh: '异常' };
  const code = String(route.firstStatusCode ?? '');
  if (FIRST_STATUS[code]) return FIRST_STATUS[code];
  if (/已签收|delivered/i.test(text)) return { state: 'delivered', en: 'Delivered', zh: '已签收' };
  if (/派送|out for delivery/i.test(text)) return { state: 'out_for_delivery', en: 'Out for delivery', zh: '派送中' };
  if (/待取|ready for pickup/i.test(text)) return { state: 'available_for_pickup', en: 'Ready for pickup', zh: '待取件' };
  return { state: 'unknown', en: 'Updating', zh: '更新中' };
}

/** 把顺丰响应归一化为前端统一结构。 */
export function normalizeSF(payload, queriedNo) {
  const base = {
    found: false, source: 'live', query: queriedNo, trackingNo: queriedNo,
    carrier: 'Cyndi Global', events: [], warehouseImages: [],
  };

  if (!payload || typeof payload !== 'object') {
    return { ...base, code: 'SF_BAD_RESPONSE', error: 'Tracking service returned an invalid response.' };
  }
  if (payload.apiResultCode && payload.apiResultCode !== 'A1000') {
    return {
      ...base,
      code: `SF_${payload.apiResultCode}`,
      error: PLATFORM_ERRORS[payload.apiResultCode] || 'Tracking service is temporarily unavailable. Please try again later.',
    };
  }
  if (payload.succ === 'fail' && !payload.apiResultCode) {
    return { ...base, code: 'SF_BAD_RESPONSE', error: 'Tracking service is temporarily unavailable. Please try again later.' };
  }

  let biz = payload.apiResultData;
  if (typeof biz === 'string') {
    try { biz = JSON.parse(biz); } catch { biz = null; }
  }
  if (!biz || typeof biz !== 'object') {
    return { ...base, code: 'SF_BAD_RESPONSE', error: 'Tracking service returned an invalid response.' };
  }
  if (biz.success === false) {
    return {
      ...base,
      code: 'SF_NOT_FOUND',
      error: scrubCarrier(biz.errorMsg) || 'No tracking record found for this number.',
    };
  }

  const responses = biz.msgData?.routeResps;
  if (!Array.isArray(responses) || responses.length === 0) {
    return { ...base, code: 'SF_NOT_FOUND', error: 'No tracking record found for this number.' };
  }
  const shipment = responses.find((item) => Array.isArray(item?.routes) && item.routes.length) || responses[0];
  const routes = Array.isArray(shipment?.routes) ? shipment.routes : [];
  if (routes.length === 0) {
    const reason = shipment?.reasonRemark;
    const detail = Array.isArray(reason) ? reason[0] : reason;
    return {
      ...base,
      code: 'SF_NOT_FOUND',
      error: scrubCarrier(detail) || 'No tracking record found. Please check the number or contact us.',
    };
  }

  const sorted = routes.slice().sort((a, b) => parseSFTime(a.acceptTime) - parseSFTime(b.acceptTime));
  const latest = sorted[sorted.length - 1];
  const status = statusOf(latest);

  const events = sorted.map((route, index) => {
    const current = index === sorted.length - 1;
    const opCode = String(route.opCode ?? '');
    const remark = scrubCarrier(route.remark) || '';
    const secondary = scrubCarrier(route.secondaryStatusName) || '';
    const zh = OP_CODES_ZH[opCode] || (hasChinese(secondary) ? secondary : '') || remark || '轨迹更新';
    return {
      time: sfTimeToISO(route.acceptTime),
      status: current ? 'current' : 'done',
      rawStatus: opCode,
      title: remark || secondary || zh,
      titleZh: zh,
      description: current ? status.en : '',
      descriptionZh: current ? status.zh : '',
      location: scrubCarrier(route.acceptAddress) || '',
      locationZh: scrubCarrier(route.acceptAddress) || '',
    };
  });

  return {
    ...base,
    found: true,
    trackingNo: shipment.mailNo || queriedNo,
    waybillNo: shipment.mailNo || '',
    status: status.state,
    statusLabel: status.en,
    statusLabelZh: status.zh,
    origin: '', originZh: '', destination: '', destinationZh: '',
    eta: '', packages: null, quantity: null,
    warehouseLocation: '', warehouseLocationZh: '', warehouseUpdated: '',
    lastUpdated: events[events.length - 1]?.time || '',
    events,
  };
}
