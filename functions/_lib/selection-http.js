// HTTP helpers for the steps 1-3 endpoints (S3a wiring): error mapping, rate limits, body checks and the shape of the
// selection-sheet write request. The domain rules live in selection.js; nothing here decides who may do what (the endpoint
// calls requireClientCapability / requireCyndiAdmin on its first line).
//
//   selectionErrorResponse(e, headers)   SelectionError -> { error, code, ...safe details } with the library's status
//   selectionThrottle(...)               per member / per Cyndi user rate limit (D1 fixed window), counted after authentication
//   projectNoFrom(params)                the :projectNo path parameter, or null (the endpoint answers 404, like an unknown project)
//   readJsonBody(request, maxBytes, h)   same-origin + JSON + size cap, as { body } or { response }
//   parseLineOps(body)                   PUT /selection body -> { expectedRevision, expectedHash, ops }, throws INVALID_INPUT
import { json } from './auth.js';
import { authThrottle, throttleResponse } from './auth-throttle.js';
import { CLIENT_NO_STORE } from './client-auth.js';
import { readCappedJson, sameOriginOk } from './public-guard.js';
import { LIMITS, PROJECT_NO_RE, SelectionError } from './selection.js';

export const ADMIN_NO_STORE = Object.freeze({ 'Cache-Control': 'no-store', Vary: 'Cookie' });
export const BODY_BYTES = Object.freeze({ small: 4 * 1024, fields: 8 * 1024, ops: 64 * 1024, items: 64 * 1024 });
// Per member / per Cyndi user, counted after authentication (the key is a keyed hash of the id, never the id itself).
export const SEL_RATE = Object.freeze({
  clientWrite: { limit: 120, windowSec: 600 },
  clientCreate: { limit: 20, windowSec: 3600 },
  adminWrite: { limit: 240, windowSec: 600 },
});
export const MAX_OPS = 50;

// Only these detail keys (ids, counts, states) ever leave the server; the library puts nothing else in `details` for a client.
const SAFE_DETAIL_KEYS = ['field', 'reason', 'currentRevision', 'lineNos', 'productIds', 'ids', 'latestStatus', 'phase'];
const safeValue = (v) => {
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.slice(0, 120);
  if (Array.isArray(v)) return v.slice(0, 100).map((x) => (typeof x === 'number' ? x : String(x).slice(0, 120)));
  return undefined;
};

/** Domain error -> response. Only the code, the (fixed) message and a few safe details leave the server. */
export function selectionErrorResponse(e, headers = CLIENT_NO_STORE, extra = {}) {
  if (e instanceof SelectionError) {
    if (e.status >= 500) {
      console.error('selection endpoint:', e.code);
      return json({ error: 'The service is not ready yet, please try again later', code: e.code, ...extra }, e.status, headers);
    }
    const body = { error: e.message, code: e.code, ...extra };
    const d = e.details && typeof e.details === 'object' ? e.details : {};
    for (const k of SAFE_DETAIL_KEYS) {
      const v = safeValue(d[k]);
      if (v !== undefined) body[k] = v;
    }
    return json(body, e.status, headers);
  }
  console.error('selection endpoint failure:', String(e?.message || e).slice(0, 160));
  return json({ error: 'Service error', code: 'SERVER_ERROR', ...extra }, 500, headers);
}

export const notFoundResponse = (headers = CLIENT_NO_STORE) => json({ error: 'Not found', code: 'NOT_FOUND' }, 404, headers);
export const crossOriginResponse = (headers = CLIENT_NO_STORE) => json({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403, headers);

/** null when allowed, else the 429 / 503 response. `subject` (customer id or admin name) is hashed by authThrottle. */
export async function selectionThrottle(env, request, scope, cfg, subject, headers = CLIENT_NO_STORE) {
  const verdict = await authThrottle(env, request, scope, [['user', cfg, String(subject)]]);
  return verdict ? throttleResponse(json, verdict, headers) : null;
}

/** The :projectNo path parameter when it has the project-number format, else null. */
export function projectNoFrom(params) {
  const v = params?.projectNo;
  return typeof v === 'string' && PROJECT_NO_RE.test(v) ? v : null;
}

/** Same-origin check plus a capped JSON object body. { body } or { response }. */
export async function readJsonBody(request, maxBytes, headers = CLIENT_NO_STORE) {
  if (!sameOriginOk(request)) return { response: crossOriginResponse(headers) };
  const parsed = await readCappedJson(request, maxBytes);
  if (parsed.error) return { response: json({ error: parsed.error, code: parsed.status === 413 ? 'BODY_TOO_LARGE' : 'INVALID_BODY' }, parsed.status, headers) };
  return { body: parsed.body };
}

const bad = (field, reason) => new SelectionError('INVALID_INPUT', `Invalid ${field}`, { details: { field, reason } });
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const wholeNumber = (v, field, min, max) => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw bad(field, 'range');
  return v;
};
const textField = (v, field, max) => {
  if (typeof v !== 'string' || v.length > max) throw bad(field, 'type');
  return v;
};
const exactKeys = (obj, allowed, field) => {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) throw bad(`${field}.${k.slice(0, 40)}`, 'unknown');
};

/**
 * Body of PUT /api/client/projects/:no/selection:
 *   { revision?: int, baseHash?: 64 hex (content hash of the draft the page loaded), lines: [ {op:'add', productId, note?}
 *                            | {op:'update', lineNo, note}
 *                            | {op:'remove', lineNo} ] }       1..MAX_OPS operations, applied in order.
 * The Shortlist holds products only. An older cached app may still send colorId, size, qty or useDefaults on an add (and
 * qty, colorId, size on an update): they are checked for type and then ignored.
 * Strict: unknown keys, wrong types and an empty update are INVALID_INPUT; the domain re-checks every value against the data.
 */
function parseColors(ids, field) {
  if (!Array.isArray(ids) || ids.length > 300) throw bad(field, 'count');
  return ids.map(id => textField(id, field, LIMITS.COLOUR_ID));
}
export function parseLineOps(body) {
  exactKeys(body, ['revision', 'baseHash', 'lines'], 'body');
  const expectedRevision = body.revision === undefined ? undefined : wholeNumber(body.revision, 'revision', 1, 2147483647);
  if (body.baseHash !== undefined && (typeof body.baseHash !== 'string' || !/^[a-f0-9]{64}$/.test(body.baseHash))) throw bad('baseHash', 'format');
  const expectedHash = body.baseHash;
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > MAX_OPS) throw bad('lines', 'count');
  const ops = body.lines.map((raw, i) => {
    const f = `lines[${i}]`;
    if (!isObj(raw)) throw bad(f, 'type');
    if (raw.op === 'add') {
      exactKeys(raw, ['op', 'productId', 'colorIds', 'colorId', 'size', 'qty', 'note', 'useDefaults'], f);
      if (raw.useDefaults !== undefined && raw.useDefaults !== true) throw bad(`${f}.useDefaults`, 'type');
      if (raw.qty !== undefined) wholeNumber(raw.qty, `${f}.qty`, 1, LIMITS.QTY);
      if (raw.colorId !== undefined) textField(raw.colorId, `${f}.colorId`, LIMITS.COLOUR_ID);
      if (raw.size !== undefined) textField(raw.size, `${f}.size`, LIMITS.SIZE);
      const out = { op: 'add', productId: textField(raw.productId, `${f}.productId`, LIMITS.PRODUCT_ID) };
      if (raw.colorIds === undefined) out.colorIds = raw.colorId ? [raw.colorId] : [];
      if (!out.productId) throw bad(`${f}.productId`, 'required');
      if (raw.colorIds !== undefined) out.colorIds = parseColors(raw.colorIds, f + '.colorIds');
      if (raw.note !== undefined) out.note = textField(raw.note, `${f}.note`, LIMITS.NOTE * 2);
      return out;
    }
    if (raw.op === 'update') {
      exactKeys(raw, ['op', 'lineNo', 'colorIds', 'qty', 'note', 'colorId', 'size'], f);
      if (raw.qty !== undefined) wholeNumber(raw.qty, `${f}.qty`, 1, LIMITS.QTY);
      if (raw.colorId !== undefined) textField(raw.colorId, `${f}.colorId`, LIMITS.COLOUR_ID);
      if (raw.size !== undefined) textField(raw.size, `${f}.size`, LIMITS.SIZE);
      const out = { op: 'update', lineNo: wholeNumber(raw.lineNo, `${f}.lineNo`, 1, 2147483647) };
      if (raw.colorIds !== undefined) out.colorIds = parseColors(raw.colorIds, f + '.colorIds');
      if (raw.note !== undefined) out.note = textField(raw.note, `${f}.note`, LIMITS.NOTE * 2);
      if (Object.keys(out).length === 2) throw bad(f, 'empty');
      return out;
    }
    if (raw.op === 'remove') {
      exactKeys(raw, ['op', 'lineNo'], f);
      return { op: 'remove', lineNo: wholeNumber(raw.lineNo, `${f}.lineNo`, 1, 2147483647) };
    }
    throw bad(`${f}.op`, 'enum');
  });
  return { expectedRevision, expectedHash, ops };
}

/** Validates a positive integer id given as a decimal string (admin clientId query parameter). null = absent, NaN-like = invalid. */
export function parseIdParam(v) {
  if (v === null || v === undefined || v === '') return { value: null };
  if (typeof v !== 'string' || !/^[1-9]\d{0,11}$/.test(v)) return { invalid: true };
  return { value: Number(v) };
}
