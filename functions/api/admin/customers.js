import { getAdminSecret, json, readSession } from '../../_lib/auth.js';
import { auditStatement, auditWrite } from '../../_lib/audit.js';
import { requestIpHash, snapshotOf, userAuditStatement } from '../../_lib/client-audit.js';
import { ensureUserSupport } from '../../_lib/client-users.js';
import { EMAIL_RE, USERNAME_RE, hashPassword, passwordFormat } from '../../_lib/customer-auth.js';
import { ensurePortalSchema } from '../../_lib/portal.js';

/**
 * /api/admin/customers — admin management of customer accounts (shop + Showcase) and clients.
 *
 *  GET  /api/admin/customers?resource=clients                 -> all clients
 *  GET  /api/admin/customers?q=&clientId=&page=&pageSize=     -> paged customer list
 *  GET  /api/admin/customers?id=123                           -> one customer
 *  POST /api/admin/customers {action, ...}
 *       createClient   {code, name}
 *       updateClient   {id, name?, status?}
 *       createCustomer {email, username?, displayName?, password, requirePasswordSetup?}
 *       updateCustomer {id, email?, username?, displayName?, status?}
 *       resetPassword  {id, password, requirePasswordSetup?}
 *  Company access (client, role, Showcase access) is NOT managed here any more: clientId, showcaseAccess and portalRole
 *  are refused with 400 USE_CLIENT_USERS (user-permission-design.md §5.4); use /admin/client-users.html. The list shows
 *  the member role read-only. The server never generates or returns a password: createCustomer and resetPassword need
 *  the password the admin typed, and a company member (except the transitional shared account) gets a reset link from
 *  Client users instead (409 USE_CLIENT_USERS). resetPassword and disabling an account revoke the account's sessions.
 *  Every write adds an audit_log row.
 *
 * Security: admin session (aud:'admin') on every method; same-origin only (no CORS);
 * no-store; parameterized SQL only; JSON body capped; password hashes are never returned.
 */

const NO_STORE = { 'Cache-Control': 'no-store', Vary: 'Cookie' };
const MAX_BODY_BYTES = 4 * 1024;
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_Q = 100;
const CLIENT_CODE_RE = /^[A-Za-z0-9_-]{2,20}$/;
const STATUSES = ['active', 'disabled'];

const reply = (data, status = 200) => json(data, status, NO_STORE);

async function requireAdmin(request, env) {
  return readSession(request, await getAdminSecret(env));
}

function toInt(raw, fallback) {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

function escapeLike(s) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const CUSTOMER_SELECT = `SELECT c.id, c.email, c.username, c.display_name, c.status, c.client_id, c.showcase_access,
         c.portal_role, c.must_change_password,
         c.created_at, c.password_hash, cl.code AS client_code, cl.name AS client_name, cl.status AS client_status,
         mu.role AS member_role, mu.status AS member_status, mu.client_id AS member_client_id,
         (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id) AS order_count
  FROM customers c LEFT JOIN clients cl ON cl.id = c.client_id LEFT JOIN client_users mu ON mu.customer_id = c.id`;

function rowToCustomer(r) {
  return {
    id: r.id,
    email: r.email,
    username: r.username || null,
    displayName: r.display_name || null,
    status: r.status,
    clientId: r.client_id ?? null,
    clientCode: r.client_code || null,
    clientName: r.client_name || null,
    clientStatus: r.client_status || null,
    showcaseAccess: Number(r.showcase_access) === 1,
    portalRole: r.portal_role === 'senior' ? 'senior' : 'viewer',
    mustChangePassword: Number(r.must_change_password) === 1,
    // Read-only: the company role comes from client_users (managed in Client users), not from the old columns above.
    memberRole: r.member_role || null,
    memberStatus: r.member_status || null,
    memberClientId: r.member_client_id ?? null,
    createdAt: r.created_at,
    orderCount: Number(r.order_count || 0),
    // Only the format, never the hash: 'pbkdf2' | 'legacy' | 'none'
    passwordFormat: passwordFormat(r.password_hash),
  };
}

function rowToClient(r) {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    customerCount: Number(r.customer_count || 0),
  };
}

async function loadCustomer(db, id) {
  const r = await db.prepare(`${CUSTOMER_SELECT} WHERE c.id = ?1`).bind(id).first();
  return r ? rowToCustomer(r) : null;
}

async function loadClient(db, id) {
  const r = await db.prepare(
    `SELECT cl.*, (SELECT COUNT(*) FROM customers c WHERE c.client_id = cl.id) AS customer_count FROM clients cl WHERE cl.id = ?1`
  ).bind(id).first();
  return r ? rowToClient(r) : null;
}

export async function onRequestGet({ request, env }) {
  if (!env.DB) return reply({ error: 'Database binding is not configured' }, 503);
  if (!await requireAdmin(request, env)) return reply({ error: 'Unauthorized' }, 401);
  await ensurePortalSchema(env.DB);
  await ensureUserSupport(env.DB); // client_users (read-only member role in the list), audit_log

  const params = new URL(request.url).searchParams;
  try {
    if (params.get('resource') === 'clients') {
      const res = await env.DB.prepare(
        `SELECT cl.*, (SELECT COUNT(*) FROM customers c WHERE c.client_id = cl.id) AS customer_count
         FROM clients cl ORDER BY cl.code ASC`
      ).all();
      return reply({ clients: (res.results || []).map(rowToClient) });
    }

    if (params.get('id') !== null) {
      const id = toInt(params.get('id'), 0);
      if (id < 1) return reply({ error: 'Invalid id' }, 400);
      const customer = await loadCustomer(env.DB, id);
      if (!customer) return reply({ error: 'Customer not found' }, 404);
      return reply({ customer });
    }

    const q = (params.get('q') || '').trim();
    if (q.length > MAX_Q) return reply({ error: `Search is too long (max ${MAX_Q} characters)` }, 400);
    const clientFilter = (params.get('clientId') || '').trim();
    const page = Math.max(1, toInt(params.get('page'), 1));
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, toInt(params.get('pageSize'), DEFAULT_PAGE_SIZE)));

    const where = [];
    const binds = [];
    const bind = (v) => { binds.push(v); return `?${binds.length}`; };
    if (q) {
      const p = bind(`%${escapeLike(q)}%`);
      where.push(`(c.email LIKE ${p} ESCAPE '\\' OR c.username LIKE ${p} ESCAPE '\\' OR c.display_name LIKE ${p} ESCAPE '\\')`);
    }
    if (clientFilter === 'none') where.push('c.client_id IS NULL');
    else if (clientFilter) {
      const cid = toInt(clientFilter, 0);
      if (cid < 1) return reply({ error: 'Invalid client filter' }, 400);
      where.push(`c.client_id = ${bind(cid)}`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const totalRow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM customers c ${w}`).bind(...binds).first();
    const total = Number(totalRow?.n || 0);
    const limitP = bind(pageSize);
    const offsetP = bind((page - 1) * pageSize);
    const res = await env.DB.prepare(`${CUSTOMER_SELECT} ${w} ORDER BY c.id DESC LIMIT ${limitP} OFFSET ${offsetP}`)
      .bind(...binds).all();
    return reply({ customers: (res.results || []).map(rowToCustomer), total, page, pageSize });
  } catch (e) {
    console.error('admin customers: read', e?.message);
    return reply({ error: 'Could not load customers' }, 500);
  }
}

async function readJsonBody(request) {
  const type = request.headers.get('Content-Type') || '';
  if (!type.toLowerCase().startsWith('application/json')) return { error: 'Content-Type must be application/json', status: 415 };
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BODY_BYTES) return { error: 'Request body too large', status: 413 };
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return { error: 'Request body too large', status: 413 };
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Invalid JSON body', status: 400 };
    return { body };
  } catch {
    return { error: 'Invalid JSON body', status: 400 };
  }
}

class InputError extends Error {
  constructor(message, status = 400, code = undefined) { super(message); this.status = status; this.code = code; }
}

// Company access fields that moved to client_users (spec §5.4, T18): any mention is refused, whatever the value.
const COMPANY_ACCESS_FIELDS = ['clientId', 'showcaseAccess', 'portalRole'];
function refuseCompanyAccessFields(body) {
  for (const key of COMPANY_ACCESS_FIELDS) {
    if (Object.hasOwn(body, key)) throw new InputError('Company access is managed under Client users (/admin/client-users.html), not here', 400, 'USE_CLIENT_USERS');
  }
}
async function memberOf(db, id) {
  return db.prepare('SELECT customer_id, client_id, role, status FROM client_users WHERE customer_id = ?1').bind(id).first();
}
// Audit row for an admin write (best effort unless it is part of a batch). Ids, states and field NAMES only; no address, no name.
const ACCOUNT_AUDIT = { actorKind: 'cyndi_admin', entity: 'customer' };
async function accountAudit(env, request, admin, p) {
  return {
    ...ACCOUNT_AUDIT, actorId: String(admin.username), clientId: p.clientId ?? null, entity: p.entity || 'customer', entityId: String(p.entityId),
    action: p.action, before: snapshotOf(p.before), after: snapshotOf(p.after), ipHash: await requestIpHash(env, request), note: p.note || null,
  };
}

function textField(raw, label, max) {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') throw new InputError(`${label} must be text`);
  const v = raw.trim();
  if (v.length > max) throw new InputError(`${label} is too long (max ${max} characters)`);
  return v || null;
}

async function normEmail(db, raw, exceptId = null) {
  if (typeof raw !== 'string') throw new InputError('Email is required');
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) throw new InputError('A valid email is required');
  const dup = await db.prepare('SELECT id FROM customers WHERE lower(email) = ?1 AND id != ?2').bind(email, exceptId ?? 0).first();
  if (dup) throw new InputError('Another customer already uses this email', 409);
  return email;
}

async function normUsername(db, raw, exceptId = null) {
  if (raw === undefined) return undefined;
  if (raw === null || (typeof raw === 'string' && !raw.trim())) return null;
  if (typeof raw !== 'string') throw new InputError('Username must be text');
  const username = raw.trim();
  if (!USERNAME_RE.test(username)) throw new InputError('Username must be 2–40 characters: letters, digits, dot, dash or underscore (no @)');
  // Unique regardless of case so "HRT" and "hrt" cannot both exist
  const dup = await db.prepare('SELECT id FROM customers WHERE lower(username) = lower(?1) AND id != ?2').bind(username, exceptId ?? 0).first();
  if (dup) throw new InputError('Another customer already uses this username', 409);
  return username;
}

async function normClientId(db, raw) {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '') return null;
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) throw new InputError('Invalid client');
  const row = await db.prepare('SELECT id FROM clients WHERE id = ?1').bind(id).first();
  if (!row) throw new InputError('Client not found');
  return id;
}

function normBool(raw, label) {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'boolean') throw new InputError(`${label} must be true or false`);
  return raw ? 1 : 0;
}

function normStatus(raw) {
  if (raw === undefined) return undefined;
  if (!STATUSES.includes(raw)) throw new InputError('status must be active or disabled');
  return raw;
}

const PORTAL_ROLES = ['senior', 'viewer'];
function normPortalRole(raw) {
  if (raw === undefined) return undefined;
  if (!PORTAL_ROLES.includes(raw)) throw new InputError('portalRole must be senior or viewer');
  return raw;
}

// The admin types the password. The server never invents one and never sends one back.
function normPassword(raw) {
  if (raw === undefined || raw === null || raw === '') throw new InputError('A password is required (the server no longer generates temporary passwords)');
  if (typeof raw !== 'string') throw new InputError('Password must be text');
  if (raw.length < 8) throw new InputError('Password must be at least 8 characters');
  if (raw.length > 128) throw new InputError('Password is too long (max 128 characters)');
  return { password: raw };
}

function requireId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) throw new InputError('Invalid id');
  return id;
}

const now = () => new Date().toISOString();

const actions = {
  async createClient(env, body, admin, request) {
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    if (!CLIENT_CODE_RE.test(code)) throw new InputError('Client code must be 2–20 letters, digits, dash or underscore');
    const name = textField(body.name, 'Name', 120);
    if (!name) throw new InputError('Name is required');
    const dup = await env.DB.prepare('SELECT id FROM clients WHERE upper(code) = ?1').bind(code).first();
    if (dup) throw new InputError('A client with this code already exists', 409);
    const ts = now();
    const res = await env.DB.prepare(
      "INSERT INTO clients (code, name, status, created_at, updated_at) VALUES (?1, ?2, 'active', ?3, ?3)"
    ).bind(code, name, ts).run();
    const id = res.meta?.last_row_id;
    await auditWrite(env.DB, await accountAudit(env, request, admin, { entity: 'client', entityId: id, clientId: id, action: 'client.create', after: { status: 'active' } }));
    return { client: await loadClient(env.DB, id) };
  },

  async updateClient(env, body, admin, request) {
    const id = requireId(body.id);
    const before = await loadClient(env.DB, id);
    if (!before) throw new InputError('Client not found', 404);
    const sets = [];
    const binds = [id];
    const set = (col, v) => { binds.push(v); sets.push(`${col} = ?${binds.length}`); };
    if (body.name !== undefined) {
      const name = textField(body.name, 'Name', 120);
      if (!name) throw new InputError('Name is required');
      set('name', name);
    }
    const status = normStatus(body.status);
    if (status !== undefined) set('status', status);
    if (!sets.length) throw new InputError('Nothing to update');
    set('updated_at', now());
    const entry = await accountAudit(env, request, admin, {
      entity: 'client', entityId: id, clientId: id, action: 'client.update', before: { status: before.status }, after: { status: status ?? before.status },
      note: `fields: ${[body.name !== undefined ? 'name' : null, status !== undefined ? 'status' : null].filter(Boolean).join(',')}`,
    });
    await env.DB.batch([env.DB.prepare(`UPDATE clients SET ${sets.join(', ')} WHERE id = ?1`).bind(...binds), auditStatement(env.DB, entry, 'changes() > 0')]);
    return { client: await loadClient(env.DB, id) };
  },

  async createCustomer(env, body, admin, request) {
    refuseCompanyAccessFields(body);
    const email = await normEmail(env.DB, body.email);
    const username = (await normUsername(env.DB, body.username)) ?? null;
    const displayName = textField(body.displayName, 'Display name', 60) ?? null;
    const requireSetup = body.requirePasswordSetup === true;
    const { password } = normPassword(body.password);
    const rec = await hashPassword(password, env);
    // A new account here is a plain shop account: no company, no Showcase access. Company access comes from an invitation.
    const res = await env.DB.prepare(
      `INSERT INTO customers (email, password_hash, password_salt, display_name, status, created_at, client_id, showcase_access, username, portal_role, must_change_password)
       VALUES (?1, ?2, ?3, ?4, 'active', ?5, NULL, 0, ?6, 'viewer', ?7)`
    ).bind(email, rec.hash, rec.salt, displayName, now(), username, requireSetup ? 1 : 0).run();
    const id = res.meta?.last_row_id;
    await auditWrite(env.DB, await accountAudit(env, request, admin, { entityId: id, action: 'account.create', after: { status: 'active' }, note: 'shop account, no company' }));
    return { customer: await loadCustomer(env.DB, id) };
  },

  async updateCustomer(env, body, admin, request) {
    refuseCompanyAccessFields(body);
    const id = requireId(body.id);
    const current = await loadCustomer(env.DB, id);
    if (!current) throw new InputError('Customer not found', 404);
    const sets = [];
    const binds = [id];
    const set = (col, v) => { binds.push(v); sets.push(`${col} = ?${binds.length}`); };
    if (body.email !== undefined) set('email', await normEmail(env.DB, body.email, id));
    const username = await normUsername(env.DB, body.username, id);
    if (username !== undefined) set('username', username);
    const displayName = textField(body.displayName, 'Display name', 60);
    if (displayName !== undefined) set('display_name', displayName);
    const status = normStatus(body.status);
    const disabling = status === 'disabled' && current.status !== 'disabled';
    if (status !== undefined) set('status', status);
    if (disabling) set('sessions_valid_after', Date.now()); // the account is signed out everywhere, also after a later re-enable
    if (!sets.length) throw new InputError('Nothing to update');
    // The last active client_admin of a company keeps their account (code check; trigger 0020b is the back-stop).
    const guard = disabling
      ? ` AND (NOT EXISTS (SELECT 1 FROM client_users m WHERE m.customer_id = customers.id AND m.role = 'client_admin' AND m.status = 'active')
          OR EXISTS (SELECT 1 FROM client_users m JOIN client_users o ON o.client_id = m.client_id AND o.customer_id <> m.customer_id
            JOIN customers oc ON oc.id = o.customer_id
            WHERE m.customer_id = customers.id AND o.role = 'client_admin' AND o.status = 'active' AND oc.status = 'active'))`
      : '';
    const fields = [body.email !== undefined ? 'email' : null, username !== undefined ? 'username' : null,
      displayName !== undefined ? 'displayName' : null, status !== undefined ? 'status' : null].filter(Boolean).join(',');
    const entry = await accountAudit(env, request, admin, {
      entityId: id, clientId: current.memberClientId, action: 'account.update',
      before: { status: current.status }, after: { status: status ?? current.status, sessionsRevoked: disabling || undefined }, note: `fields: ${fields}`,
    });
    let res;
    try {
      res = await env.DB.batch([
        env.DB.prepare(`UPDATE customers SET ${sets.join(', ')} WHERE id = ?1${guard}`).bind(...binds),
        auditStatement(env.DB, entry, 'changes() > 0'),
      ]);
    } catch (e) {
      if (/LAST_CLIENT_ADMIN/.test(`${e?.message} ${e?.cause?.message || ''}`)) throw new InputError('A company must keep at least one active administrator', 409, 'LAST_ADMIN');
      throw e;
    }
    if (!Number(res?.[0]?.meta?.changes)) throw new InputError('A company must keep at least one active administrator', 409, 'LAST_ADMIN');
    return { customer: await loadCustomer(env.DB, id) };
  },

  async resetPassword(env, body, admin, request) {
    const id = requireId(body.id);
    const current = await loadCustomer(env.DB, id);
    if (!current) throw new InputError('Customer not found', 404);
    // Company members get a reset LINK sent to their own address (Client users). The only exception is the transitional
    // shared storefront account, which has no real mailbox: Cyndi sets its password by hand (and tells HRT by phone).
    const member = await memberOf(env.DB, id);
    if (member && member.role !== 'client_shared') throw new InputError('Use "Reset access" in Client users: it sends a reset link to the user\'s own address', 409, 'USE_CLIENT_USERS');
    const requireSetup = body.requirePasswordSetup === true;
    const { password } = normPassword(body.password);
    const rec = await hashPassword(password, env);
    const ipHash = await requestIpHash(env, request);
    const audit = member
      ? userAuditStatement(env.DB, { actor: { actorKind: 'cyndi_admin', actorId: String(admin.username) }, clientId: member.client_id, customerId: id, action: 'access.reset',
        before: { role: member.role, status: member.status }, after: { role: member.role, status: member.status, sessionsRevoked: true }, ipHash, note: 'password set by Cyndi admin' }, 'changes() > 0')
      : auditStatement(env.DB, await accountAudit(env, request, admin, { entityId: id, action: 'account.password', after: { sessionsRevoked: true } }), 'changes() > 0');
    await env.DB.batch([
      env.DB.prepare('UPDATE customers SET password_hash = ?2, password_salt = ?3, must_change_password = ?4, sessions_valid_after = ?5 WHERE id = ?1')
        .bind(id, rec.hash, rec.salt, requireSetup ? 1 : 0, Date.now()),
      audit,
    ]);
    return { customer: await loadCustomer(env.DB, id) };
  },
};

export async function onRequestPost({ request, env }) {
  if (!env.DB) return reply({ error: 'Database binding is not configured' }, 503);
  const admin = await requireAdmin(request, env);
  if (!admin) return reply({ error: 'Unauthorized' }, 401);

  const parsed = await readJsonBody(request);
  if (parsed.error) return reply({ error: parsed.error }, parsed.status);
  const { body } = parsed;
  const handler = typeof body.action === 'string' && Object.hasOwn(actions, body.action) ? actions[body.action] : null;
  if (!handler) return reply({ error: 'Unknown action' }, 400);

  try {
    await ensureUserSupport(env.DB); // client_users (member check), audit_log
    const out = await handler(env, body, admin, request);
    console.log(`admin customers: ${admin.username} ${body.action} ${body.id ?? ''}`.trim());
    return reply({ ok: true, ...out });
  } catch (e) {
    if (e instanceof InputError) return reply({ error: e.message, ...(e.code ? { code: e.code } : {}) }, e.status);
    // UNIQUE constraint races (email / username / client code)
    if (/UNIQUE/i.test(e?.message || '')) return reply({ error: 'That value is already in use' }, 409);
    console.error('admin customers: write', e?.message);
    return reply({ error: 'Could not save changes' }, 500);
  }
}
