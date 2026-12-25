// POST /api/client/assistant. A single general question, never a portal query or conversation.
import { json } from '../../_lib/auth.js';
import { ANY_MEMBER } from '../../_lib/capabilities.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { authThrottle, throttleResponse } from '../../_lib/auth-throttle.js';
import { readCappedJson, sameOriginOk } from '../../_lib/public-guard.js';
import { withDbTiming } from '../../_lib/db-timing.js';

const fail = (code, status) => json({ code }, status, CLIENT_NO_STORE);
const offline = () => fail('AI_OFFLINE', 503);
const instructions = [
  'Answer briefly in plain text. Give general information only.',
  'You have no access to portal records, files, tools or live information. Never invent Cyndi policies, prices, status, links, guarantees or actions.',
  'For account, order, contact or project information, refer the user to the secure portal. Do not request or repeat private information. Do not include links.',
].join(' ');

// Only provision this dedicated key after independently verifying a no-overage
// funding source. A date and a key cannot establish a remaining credit balance.
// Stop before the current grant's expiry date begins in Asia/Shanghai.
// An optional earlier cutoff can shorten but never extend this verified window.
const verifiedUntil = '2027-01-12T16:00:00Z';
function promoKey(env) {
  const key = env.CYNDI_PROMO_OPENAI_KEY, until = env.CYNDI_PROMO_UNTIL ?? verifiedUntil;
  if (typeof key !== 'string' || !/^[\x21-\x7e]+$/.test(key) || typeof until !== 'string') return null;
  if (!/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z)?$/.test(until)) return null;
  const end = Date.parse(until), remaining = Math.min(end, Date.parse(verifiedUntil)) - Date.now();
  if (!(remaining > 15000 && remaining <= 32 * 86400000)) return null;
  return new Date(end).toISOString().slice(0, 10) === until.slice(0, 10) ? key : null;
}

// Conservative screening, including pasted references without labels. This is
// not a guarantee of anonymisation. The UI also keeps portal lookups local.
const privatePatterns = [
  /[\p{Cf}\p{Cs}\x00-\x1f\x7f@<>]|(?:https?|ftp):|www\.|\b[\w-]+\.(?:com|net|org|cn|hk|io|co|ai|app|dev)\b/iu,
  /\b(?:email|e-mail|phone|mobile|tel|wechat|whatsapp|telegram|contact|address|postcode|zip code|recipient|consignee|passport|ssn|dob|date of birth|full name|my name|i am called)\b|\b(?:name|to|from|attn)\s*[:=]|(?:\b[\w.+-]+\s*(?:\[at\]|\(at\)| at )\s*[\w-]+(?:\s+dot\s+|\.)\w+)/i,
  /(?:\d[\s()+./-]*){7}|\b\d+\s+[\w .'-]{1,55}\b(?:st|street|ave|avenue|road|rd|lane|ln|drive|dr|way|blvd|suite|apt|floor)\b/i,
  /\b(?:Mr|Mrs|Ms|Dr|Miss)\.?\s+[A-Z]|\b(?:I am|I'm|for|to|from|with|called)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b|^[A-Z][a-z]+\s+[A-Z][a-z]+[.!?]?$/,
  /姓名|名字|我叫|本人|我姓|我是|收件|收货|联系人|联系方|电话|手机|邮箱|邮件地址|微信|住址|地址|邮编|身份证|护照|出生日期|先生|女士|小姐|[\p{Script=Han}]{2,}(?:街道|路|弄|巷|小区|公寓|大厦|花园)\s*\d|\d+\s*(?:室|号楼|单元|幢|栋)/u,
  /^(?:[王李张刘陈杨黄赵吴周徐孙马朱胡郭何林高罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程魏苏吕丁任沈姚卢姜崔钟陆汪范金石廖贾夏韦傅方白邹孟熊秦邱江尹薛阎段雷侯龙史陶贺顾毛郝龚邵万钱严赖覃洪武莫孔汤向常温康施]|欧阳|司马)\p{Script=Han}{1,2}(?:$|[，,：:\s]|的(?:手机|住址|信息|资料))/u,
  /(?:项目|客户|库存|批次|员工|工号|单据|合同|编号|报价单|货号|保单).{0,10}\d|\b(?:project|batch|ticket|contract|client|customer|employee|reference|quote|tracking)\s*(?:id|no\.?|number)?\s*[#:=_-]?\s*\d|\b(?:recipient|customer|staff|member|client|employee|project|contact)\s*[:=]/i,
  /\b(?:prj|ord|rdm|quo|inv|sc|po|sku|ref|awb|so|showcase)[#:\s_-]*\d|\b(?:prj|ord|rdm|quo|sc|showcase|inv|sku|po)[_-]|#\s*\d|[a-z]{2,}[-_]\d{2,}|\b[A-Z]{2,}\d{3,}\b/i,
  /\b(?:orders?|ordered|tracking|shipments?|invoices?|payments?|payouts?|balances?|quotes?|inventory|stock|client data|customer data|project status|our projects?|my projects?|our company|my company|HRT|Hudson River Trading)\b/i,
  /订单|单号|运单|快递|收据|物流|发票|付款|支付|库存|报价|余额|客户资料|客户信息|项目进度|我的项目|我们的项目|我们公司|发货|收货|剩余数量/,
  /[$€£¥₹₩₽]|(?:\d|[零一二三四五六七八九十百千万亿])\s*(?:元|块|万|美金|美元|港币|英镑|欧元|人民币|日元|件|箱|套)|金额|单价|总价|成本|预算|(?:USD|CNY|RMB|GBP|HKD|EUR|JPY|SGD|CAD|AUD|INR)\s*\d|\d\s*(?:USD|CNY|RMB|GBP|HKD|EUR|JPY|SGD|CAD|AUD|INR|dollars?|euros?|pounds?|yuan|pcs|pieces|units)|\b(?:amount|budget|paid|price|pricing|cost)\b/i,
  /\b(?:account|username|login id|user id|password|passcode|pin|otp|token|secret|authorization|bearer|credential|cookie|session id|api[\s_-]*key|bank|credit card|debit card|iban|swift code)\b|(?:sk|pk|rk|ghp|xoxb)[-_]|[a-z\d_-]{28,}|密钥|密码|验证码|秘钥|口令|令牌|账号|账户|用户[名号]|银行卡|卡号|税号|私人|隐私/i,
];

async function answer(question, key, language) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model: 'gpt-5.4-mini', store: false, max_output_tokens: 550,
        reasoning: { effort: 'none' }, text: { verbosity: 'low' },
        instructions: instructions + (language === 'zh'
          ? ' Always reply in Simplified Chinese, regardless of the question language.'
          : ' Always reply in English, regardless of the question language.'),
        input: question,
      }),
    });
    if (response.status === 429) {
      const detail = await response.json().catch(() => null);
      return ['credit_balance_exhausted', 'insufficient_quota'].includes(detail?.error?.code)
        ? offline() : fail('RATE_LIMITED', 429);
    }
    if (!response.ok) return offline();
    const result = await response.json();
    if (result.status !== 'completed' || result.error || !Array.isArray(result.output)) return offline();
    const text = result.output.filter(item => item.type === 'message' && item.role === 'assistant')
      .flatMap(item => item.content).filter(part => part.type === 'output_text' && typeof part.text === 'string')
      .map(part => part.text).join('\n').trim();
    if (!text || text.length > 4500 || /(?:https?:|www\.|mailto:|<[^>]+>)/i.test(text)) return offline();
    return json({ text }, 200, CLIENT_NO_STORE);
  } catch {
    return offline();
  } finally {
    clearTimeout(timer);
  }
}

export async function onRequestPost(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
    let ctx;
    try {
      ctx = await requireClientCapability(request, env, ANY_MEMBER);
    } catch (error) {
      return authErrorResponse(error);
    }
    if (!request.headers.get('Origin') || !sameOriginOk(request)) return fail('CROSS_ORIGIN', 403);
    if (!promoKey(env)) return offline();
    try {
      const parsed = await readCappedJson(request, 4096);
      if (parsed.error) return fail(parsed.status === 413 ? 'BODY_TOO_LARGE' : 'INVALID_BODY', parsed.status);
      const { question, language = 'en' } = parsed.body;
      if (Object.keys(parsed.body).some(k => k !== 'question' && k !== 'language') ||
          (language !== 'en' && language !== 'zh') || typeof question !== 'string' ||
          !question.trim() || Array.from(question).length > 500) return fail('INVALID_INPUT', 400);
      const clean = question.trim().normalize('NFKC');
      if (Array.from(clean).length > 500 || privatePatterns.some(re => re.test(clean))) return fail('PRIVATE', 400);
      const verdict = await authThrottle(env, request, 'client-assistant', [
        ['minute', { limit: 6, windowSec: 60 }, ctx.customer.id],
        ['day', { limit: 60, windowSec: 86400 }, ctx.customer.id],
      ]);
      if (verdict) return verdict.status === 429 ? throttleResponse(json, verdict, CLIENT_NO_STORE) : offline();
      const key = promoKey(env);
      return key ? await answer(question.trim(), key, language) : offline();
    } catch {
      return offline();
    }
  });
}
