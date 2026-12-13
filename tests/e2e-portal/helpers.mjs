// Helpers for the local end-to-end HTTP scenarios. LOCAL ONLY: the base URL must be a loopback address.
// The server is started by start-server.sh (fresh local D1 in the sibling "-state" folder); seed.mjs wrote seed.json.
import { readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASE = process.env.E2E_BASE || 'http://127.0.0.1:8889';
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) throw new Error(`refusing non-local base URL ${BASE}`);
const here = dirname(fileURLToPath(import.meta.url));
export const STATE = process.env.E2E_STATE || resolve(here, '../../../cyndi-portal-testplan-state');
export const SEED = JSON.parse(readFileSync(resolve(STATE, 'seed.json'), 'utf8'));
export const PASSWORD = SEED.password;
export const LOG_FILE = resolve(STATE, 'server.log');
const DB_FILE = process.env.E2E_DB || (existsSync(resolve(STATE, 'db.path')) ? readFileSync(resolve(STATE, 'db.path'), 'utf8').trim() : '');
if (!/-state\//.test(DB_FILE)) throw new Error('refusing a database outside the state folder');

/** Read-only view of the local database for assertions (never written to). */
export function sql(query, ...args) {
  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  try { return db.prepare(query).all(...args); } finally { db.close(); }
}
export const one = (query, ...args) => sql(query, ...args)[0] || null;

let ipSeq = 0;
const runId = Math.floor(Math.random() * 200) + 20;
/** A fresh caller address per call so the per-address throttles of one scenario never hit another. */
export const freshIp = () => `10.${runId}.${Math.floor(++ipSeq / 250) % 250}.${(ipSeq % 250) + 1}`;

export class Client {
  constructor(label = 'anon', { ip } = {}) { this.label = label; this.jar = {}; this.ip = ip || freshIp(); }
  cookieHeader() { return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, path, { body, headers = {}, raw, ip, origin = true, contentType, noCookie } = {}) {
    const h = { 'CF-Connecting-IP': ip || this.ip, ...headers };
    const ck = this.cookieHeader();
    if (ck && !noCookie) h.Cookie = ck;
    let payload;
    if (raw !== undefined) { payload = raw; if (contentType !== null) h['Content-Type'] = contentType || 'application/json'; }
    else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = contentType || 'application/json'; }
    if (origin === true && method !== 'GET') h.Origin = BASE;
    else if (typeof origin === 'string') h.Origin = origin;
    const res = await fetch(BASE + path, { method, headers: h, body: payload, redirect: 'manual' });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of setCookies) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim(); const val = pair.slice(i + 1).trim();
      if (!val || /Max-Age=0/i.test(c)) delete this.jar[name]; else this.jar[name] = val;
    }
    return { status: res.status, headers: res.headers, setCookies, text, json };
  }
  get(path, opts) { return this.req('GET', path, opts); }
  post(path, body, opts) { return this.req('POST', path, { ...opts, body }); }
  async login(email, password = PASSWORD) {
    const r = await this.post('/api/login', { email, password });
    if (r.status !== 200) throw new Error(`login ${email} -> ${r.status} ${r.text}`);
    return r;
  }
}

/** Signed-in client for a seeded user key such as "adminA". Sessions are cached in the state folder so that the per-account
 *  login limit (every attempt counts, 10 per 15 minutes) is not used up by the harness itself. */
const SESS = resolve(STATE, 'sessions.json');
const readSess = () => { try { return JSON.parse(readFileSync(SESS, 'utf8')); } catch { return {}; } };
export async function as(key, { fresh = false } = {}) {
  const u = SEED.users[key];
  if (!u) throw new Error(`unknown user ${key}`);
  const c = new Client(key);
  c.user = u;
  const cached = readSess()[key];
  if (cached && !fresh) {
    c.jar.customer_session = cached;
    const r = await c.get('/api/me');
    if (r.json?.user) return c;
    c.jar = {};
  }
  await c.login(u.email);
  const all = readSess(); all[key] = c.jar.customer_session;
  writeFileSync(SESS, JSON.stringify(all));
  return c;
}
export async function staff() {
  const c = new Client('staff');
  const r = await c.post('/api/admin/login', { username: 'e2e-staff', password: PASSWORD });
  if (r.status !== 200) throw new Error(`admin login -> ${r.status} ${r.text}`);
  return c;
}

// ---- server log (mail log mode prints invite links and codes here) ----
export const logSize = () => (existsSync(LOG_FILE) ? statSync(LOG_FILE).size : 0);
export function logSince(offset) {
  const buf = readFileSync(LOG_FILE);
  return buf.subarray(offset).toString('utf8');
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Waits until `re` matches the server log written after `offset` (waitUntil mail work finishes after the response). */
export async function waitLog(offset, re, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const t = logSince(offset);
    const m = t.match(re);
    if (m) return m;
    if (Date.now() > end) return null;
    await sleep(100);
  }
}

// ---- seed data builders ----
export const DEST = (over = {}) => ({
  name: 'Rita Recipient', phone: '+1 555 0100', countryCode: 'US', state: 'CA', city: 'Springfield', postalCode: '90001',
  address1: '12 Example Street', address2: 'Suite 4', reference: 'GIFT-7', note: 'Please call first', ...over,
});
let keySeq = 0;
export const newKey = (p = 'k') => `${p}-${Date.now().toString(36)}-${String(++keySeq).padStart(5, '0')}-abcdefghij`.slice(0, 64);
export const stockOf = (sku) => one('SELECT available, reserved, incoming FROM inventory WHERE sku = ?', sku);
export const outbox = (where = '1=1', ...a) => sql(`SELECT kind, ref, to_email_norm, status, last_error FROM email_outbox WHERE ${where} ORDER BY id`, ...a);

// Hostile strings from the plan.
export const HOSTILE = ['=HYPERLINK("http://x.test","a")', '+1-555-0100', '-2+3', '@SUM(A1)', '\t=1+1', '\r=1+1', '<img src=x onerror=alert(1)>', '"quoted",comma'];
export const SEEDED_STREET_RE = /12 Example Street|Suite 4|\+1 555 0100|90001/;
export const sum = (arr) => arr.reduce((a, b) => a + b, 0);

// ---- case recorder: every case writes one line to results.jsonl (id, status, evidence) and still fails the node test on error ----
import { appendFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
export { assert };
const RESULTS = resolve(STATE, 'results.jsonl');
const rec = (o) => appendFileSync(RESULTS, JSON.stringify(o) + '\n');
/** Case: tc('AUTH-04', 'title', async (c) => { c.ev('POST /api/login -> 401'); ... }). c.blocked('why') marks it blocked. */
export function tc(id, title, fn) {
  return test(`${id} ${title}`, async (t) => {
    const evidence = [];
    let blockedReason = null;
    const c = {
      ev: (s) => evidence.push(String(s).slice(0, 400)),
      blocked: (why) => { blockedReason = why; },
      t,
    };
    try {
      await fn(c);
    } catch (e) {
      rec({ id, title, status: 'fail', evidence, error: String(e?.message || e).slice(0, 700) });
      throw e;
    }
    if (blockedReason) { rec({ id, title, status: 'blocked', evidence, error: blockedReason }); t.skip(blockedReason); return; }
    rec({ id, title, status: 'pass', evidence });
  });
}
/** Records a case that cannot be run here (no test would be executed). */
export function blockedCase(id, title, why) { rec({ id, title, status: 'blocked', evidence: [], error: why }); }
export const st = (r) => `${r.status}`;

/** Local-only write for test setup that no API offers (backdating, flags). Same file as the server; short transaction. */
export function exec(query, ...args) {
  const db = new DatabaseSync(DB_FILE);
  try { db.exec('PRAGMA busy_timeout = 5000'); return db.prepare(query).run(...args); } finally { db.close(); }
}

// ---- multipart upload helper (a 1x1 PNG is a valid image by leading bytes) ----
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
export function form(fields, file) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields || {})) f.append(k, v);
  if (file) f.append(file.field || 'file', new Blob([file.bytes], { type: file.type || 'image/png' }), file.name || 'a.png');
  return f;
}
export const upload = (client, path, fields, file) => client.req('POST', path, { raw: form(fields, file), contentType: null });
