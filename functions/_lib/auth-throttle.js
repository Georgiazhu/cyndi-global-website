// Rate limits for the customer sign-in, sign-up and password endpoints, on S1's D1 fixed-window throttle
// (redemption_throttle, public-guard.js throttleHit). Keys hold only a keyed hash of the IP address or of
// the identifier that is being tried, never the address or the e-mail itself.
//
// Failure mode: when the counter cannot be written the request is refused with 503 (fail closed), the
// same rule S1 applies to POSTs on the public redemption endpoint.
import { runOnce } from './ready-once.js';
import { ddlObjectNames, schemaPresent } from './schema-probe.js';
import { RDX_TABLES_DDL } from './redemption-schema.js';
import { clientIp, ipKey, throttleHit } from './public-guard.js';

export const AUTH_LIMITS = Object.freeze({
  // Sign-in: per address and per account that is being tried (a spread-out guess against one account).
  loginIp: { limit: 20, windowSec: 600 },
  loginId: { limit: 10, windowSec: 900 },
  // Account creation, code requests and resets: slower, they send mail or create rows.
  signupIp: { limit: 10, windowSec: 3600 },
  codeIp: { limit: 10, windowSec: 3600 },
  codeId: { limit: 5, windowSec: 3600 },
  resetIp: { limit: 20, windowSec: 3600 },
  passwordIp: { limit: 20, windowSec: 3600 },
  // Invitation acceptance (POST /api/public/invite): a burst cap, an hourly cap per address, and the
  // preview page (GET) separately so that looking at the page does not use up the attempts to accept.
  inviteBurst: { limit: 8, windowSec: 60 },
  inviteIp: { limit: 30, windowSec: 3600 },
  inviteViewIp: { limit: 60, windowSec: 600 },
  // Invitation mail: per client and per recipient address per day (spec §4.5 point 2).
  inviteClientDay: { limit: 20, windowSec: 86400 },
  inviteEmailDay: { limit: 3, windowSec: 86400 },
});

const THROTTLE_DDL = RDX_TABLES_DDL.filter((sql) => /redemption_throttle|idx_throttle_window/.test(sql));
const throttleDone = new WeakSet();
export async function ensureThrottleTable(db) {
  return runOnce(throttleDone, db, async () => {
    if (await schemaPresent(db, { objects: ddlObjectNames(THROTTLE_DDL) })) return; // one read, no DDL
    for (const sql of THROTTLE_DDL) await db.prepare(sql).run();
  });
}

/**
 * Count one attempt. `rules` = [[name, limitConfig, subject?]]: the IP rule uses the caller address, a rule
 * with a subject (an identifier) uses a keyed hash of it. Returns null when allowed, otherwise
 * { status: 429, retryAfter } or { status: 503 }.
 */
export async function authThrottle(env, request, scope, rules) {
  const ip = clientIp(request);
  if (!ip) return { status: 503 };
  try {
    await ensureThrottleTable(env.DB);
    const ipHash = await ipKey(env, ip);
    for (const [name, cfg, subject] of rules) {
      const who = subject == null ? ipHash : await ipKey(env, `subject:${scope}:${String(subject).toLowerCase().slice(0, 254)}`);
      const hit = await throttleHit(env.DB, `auth:${scope}:${name}:${who}`, cfg);
      if (hit.limited) return { status: 429, retryAfter: hit.retryAfter };
    }
    return null;
  } catch (e) {
    console.error('auth throttle unavailable:', String(e?.message || e).slice(0, 120));
    return { status: 503 };
  }
}

/** JSON response for a refused attempt (pass the `json` helper so this file stays free of cycles). */
export function throttleResponse(json, verdict, headers = {}) {
  if (verdict.status === 429) {
    return json({ error: 'Too many attempts. Please try again later.', code: 'RATE_LIMITED' }, 429,
      { ...headers, 'Retry-After': String(Math.max(1, Number(verdict.retryAfter) || 60)) });
  }
  return json({ error: 'Service temporarily unavailable' }, 503, headers);
}
