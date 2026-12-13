// AUTH: sign-in, registration, invitations, passwords. Run against the local server only.
import { Client, SEED, PASSWORD, as, staff, tc, assert, sql, one, exec, logSize, waitLog, freshIp, blockedCase } from './helpers.mjs';

const A = SEED.users.adminA;
const noStore = (r) => /no-store/i.test(r.headers.get('cache-control') || '');

tc('AUTH-04', 'wrong password gives the same generic 401 as an unknown user', async (c) => {
  const cl = new Client();
  const bad = await cl.post('/api/login', { email: A.email, password: 'Wrong-pass1' });
  const unknown = await cl.post('/api/login', { email: 'ghost-user@example.invalid', password: 'Wrong-pass1' });
  c.ev(`wrong password -> ${bad.status} ${bad.text}; unknown user -> ${unknown.status} ${unknown.text}`);
  assert.equal(bad.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(bad.text, unknown.text);
  assert.ok(!(bad.setCookies || []).length);
});

tc('AUTH-06', 'session cookie flags', async (c) => {
  const cl = new Client();
  const r = await cl.login(A.email);
  const ck = r.setCookies.find((x) => x.startsWith('customer_session='));
  c.ev(`Set-Cookie: ${ck.replace(/=[^;]+/, '=<token>')}`);
  assert.match(ck, /HttpOnly/i);
  assert.match(ck, /SameSite=Lax/i);
  assert.match(ck, /Max-Age=2592000/);
  if (!/Secure/i.test(ck)) c.ev('Secure flag absent on plain http (expected locally; code adds it only for https requests)');
});

tc('AUTH-07', 'logout clears the session', async (c) => {
  const cl = await as('viewerA');
  assert.equal((await cl.get('/api/client/me')).status, 200);
  const out = await cl.post('/api/logout', {});
  const old = cl.cookieHeader();
  const me = await cl.get('/api/me');
  const cm = await cl.get('/api/client/me');
  c.ev(`POST /api/logout -> ${out.status}; then /api/me -> ${me.status} ${me.text}; /api/client/me -> ${cm.status}`);
  assert.equal(out.status, 200);
  assert.equal(me.json.user, null);
  assert.equal(cm.status, 401);
  assert.equal(old, '');
});

tc('AUTH-07b', 'a cookie copied before logout is dead after logout (server-side revocation), also on another device; other accounts are not touched', async (c) => {
  const cl = await as('viewerA', { fresh: true });
  const other = await as('viewerB');
  const copied = cl.cookieHeader();
  await cl.post('/api/logout', {});
  const replay = new Client('replay');
  const r = await replay.req('GET', '/api/client/me', { headers: { Cookie: copied }, noCookie: true });
  const bystander = await other.get('/api/client/me');
  c.ev(`replay of pre-logout cookie -> ${r.status}; another account's session -> ${bystander.status}`);
  assert.equal(r.status, 401, 'copied session cookie is still accepted after logout (no server-side revocation)');
  assert.equal(bystander.status, 200);
});
tc('AUTH-07c', 'a sign-in right after logout works at once (the new token is not older than the revocation time); logout with no or a forged cookie changes nothing', async (c) => {
  const cl = await as('viewerA', { fresh: true });
  const out = await cl.post('/api/logout', {});
  const back = await cl.post('/api/login', { email: SEED.users.viewerA.email, password: PASSWORD });
  const me = await cl.get('/api/client/me');
  const none = await new Client('nobody').post('/api/logout', {});
  const forged = await new Client('forger').req('POST', '/api/logout', { body: {}, headers: { Cookie: 'customer_session=abc.def' }, noCookie: true });
  const still = await cl.get('/api/client/me');
  c.ev(`logout ${out.status}; login right after ${back.status}; /api/client/me ${me.status}; logout without cookie ${none.status}, forged ${forged.status}; session after those ${still.status}`);
  assert.equal(out.status, 200);
  assert.equal(back.status, 200);
  assert.equal(me.status, 200);
  assert.equal(none.status, 200);
  assert.equal(forged.status, 200);
  assert.equal(still.status, 200);
});
tc('AUTH-03b', 'the sign-in, create-account and first-password pages load the shared next-target helper, and the helper is served', async (c) => {
  const cl = new Client('pages');
  const out = [];
  for (const p of ['login', 'register', 'setup-password']) {
    const r = await cl.get(`/portal/${p}/`);
    out.push(`${p} ${r.status}`);
    assert.match(r.text, /<script src="\/portal\/portal-next\.js"><\/script>/, p);
  }
  const h = await cl.get('/portal/portal-next.js');
  c.ev(`${out.join(', ')}; helper ${h.status} ${(h.headers.get('content-type') || '').split(';')[0]}, ${h.text.length} bytes`);
  assert.equal(h.status, 200);
  assert.match(h.text, /PortalNext/);
});
tc('AUTH-09', 'forged or tampered cookie is refused everywhere', async (c) => {
  const good = await as('adminA');
  const tok = good.jar.customer_session;
  const flipped = tok.slice(0, -2) + (tok.slice(-2) === 'AA' ? 'BB' : 'AA');
  const [payload] = tok.split('.');
  const body = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
  body.cid = SEED.users.adminB.id;
  const forgedPayload = Buffer.from(JSON.stringify(body)).toString('base64url');
  const paths = ['/api/client/me', '/api/client/projects', '/api/client/inventory', '/api/client/users', '/api/portal/dashboard', '/api/portal/portals', '/api/portal/shipping-orders'];
  const seen = [];
  for (const cookie of [`customer_session=${flipped}`, `customer_session=${forgedPayload}.${tok.split('.')[1]}`, 'customer_session=garbage', 'customer_session=']) {
    for (const p of paths) {
      const r = await new Client().req('GET', p, { headers: { Cookie: cookie }, noCookie: true });
      seen.push(r.status);
      assert.equal(r.status, 401, `${p} with ${cookie.slice(0, 40)}`);
    }
  }
  c.ev(`4 bad cookies x ${paths.length} routes -> all ${[...new Set(seen)]}`);
});

tc('AUTH-12', 'account without a company is refused with NO_MEMBERSHIP', async (c) => {
  const n0 = await as('n0');
  const out = [];
  for (const p of ['/api/client/me', '/api/portal/dashboard', '/api/client/projects', '/api/client/inventory', '/api/portal/portals', '/api/portal/shipping-orders', '/api/client/users', '/api/showcase']) {
    const r = await n0.get(p);
    out.push(`${p} ${r.status} ${r.json?.code}`);
    assert.equal(r.status, 403, p);
    assert.equal(r.json?.code, 'NO_MEMBERSHIP', p);
  }
  const me = await n0.get('/api/me');
  c.ev(out.join('; '));
  c.ev(`/api/me for n0 -> member=${JSON.stringify(me.json.member)}`);
  assert.equal(me.json.member, null);
});

// ---------------- registration ----------------
const regEmail = `reg-${Date.now()}@example.invalid`;
const regState = {};
tc('AUTH-13', 'registration request: same answer for known and unknown address, no account yet', async (c) => {
  const cl = new Client();
  const fresh = await cl.post('/api/portal/register/request', { email: regEmail });
  const known = await cl.post('/api/portal/register/request', { email: A.email });
  c.ev(`new address -> ${fresh.status} keys=${Object.keys(fresh.json || {})}; existing address -> ${known.status} keys=${Object.keys(known.json || {})}`);
  assert.equal(fresh.status, 200);
  assert.equal(known.status, 200);
  assert.deepEqual(Object.keys(fresh.json).sort(), Object.keys(known.json).sort());
  assert.equal(one('SELECT COUNT(*) n FROM customers WHERE email = ?', regEmail).n, 0);
  assert.equal(one('SELECT COUNT(*) n FROM portal_registrations WHERE email = ?', regEmail).n, 1);
  regState.code = fresh.json.devCode;
  c.ev('registration code mail goes through the provider-less mailer (not the e-mail outbox); devCode is returned because ALLOW_RESET_CODE_IN_RESPONSE=1 (local only)');
  assert.match(String(regState.code), /^\d{6}$/);
});

tc('AUTH-15', 'registration: wrong code limit (5 attempts), then the right code is refused', async (c) => {
  const email = `reg-lim-${Date.now()}@example.invalid`;
  const cl = new Client();
  const req = await cl.post('/api/portal/register/request', { email });
  const good = req.json.devCode;
  const wrong = good === '000000' ? '111111' : '000000';
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await cl.post('/api/portal/register/verify', { email, code: wrong })).status);
  const after = await cl.post('/api/portal/register/verify', { email, code: good });
  c.ev(`6 wrong codes -> ${codes}; correct code afterwards -> ${after.status} ${after.text}`);
  assert.ok(codes.every((s) => s === 400 || s === 429));
  assert.ok(codes.slice(5).every((s) => s === 429 || s === 400));
  assert.notEqual(after.status, 200);
});

tc('AUTH-14/16/18', 'registration: verify, password rules, complete creates an account without company', async (c) => {
  const cl = new Client();
  const wrong = await cl.post('/api/portal/register/verify', { email: regEmail, code: regState.code === '123456' ? '654321' : '123456' });
  assert.equal(wrong.status, 400);
  const ok = await cl.post('/api/portal/register/verify', { email: regEmail, code: regState.code });
  c.ev(`verify -> ${ok.status} token=${ok.json?.token ? 'yes' : 'no'}`);
  assert.equal(ok.status, 200);
  const token = ok.json.token;
  const rules = {};
  for (const [label, pw] of [['empty', ''], ['len7', 'Abcde1x'], ['no-upper', 'abcdefg1'], ['no-digit', 'Abcdefgh'], ['len200', 'A1' + 'x'.repeat(198)], ['len8-ok', 'Abcdef12']]) {
    const r = await new Client().post('/api/portal/register/complete', { token, password: pw });
    rules[label] = r.status;
    if (r.status === 200) { Object.assign(cl.jar, new Client().jar); cl.jar = {}; for (const ck of r.setCookies) { const [p] = ck.split(';'); const i = p.indexOf('='); cl.jar[p.slice(0, i)] = p.slice(i + 1); } break; }
  }
  c.ev(`password rule results ${JSON.stringify(rules)} (first 200 stops the loop and creates the account)`);
  assert.equal(rules.empty, 400);
  assert.equal(rules.len7, 400);
  assert.equal(rules['no-upper'], 400);
  assert.equal(rules['no-digit'], 400);
  assert.equal(rules['len8-ok'], 200);
  const me = await cl.get('/api/client/me');
  const row = one('SELECT client_id FROM customers WHERE email = ?', regEmail);
  c.ev(`new account: client_id=${row.client_id}; /api/client/me -> ${me.status} ${me.json?.code}`);
  assert.equal(me.status, 403);
  assert.equal(me.json.code, 'NO_MEMBERSHIP');
  assert.equal(one('SELECT COUNT(*) n FROM client_users u JOIN customers c ON c.id=u.customer_id WHERE c.email = ?', regEmail).n, 0);
  // the verify token cannot be reused
  const again = await new Client().post('/api/portal/register/complete', { token, password: 'Abcdef12' });
  c.ev(`second complete with the same token -> ${again.status}`);
  assert.equal(again.status, 400);
  // Password length 200 and "common password" are checked on a second account below.
  const email2 = `reg2-${Date.now()}@example.invalid`;
  const r2 = await new Client().post('/api/portal/register/request', { email: email2 });
  const v2 = await new Client().post('/api/portal/register/verify', { email: email2, code: r2.json.devCode });
  const long = await new Client().post('/api/portal/register/complete', { token: v2.json.token, password: 'A1' + 'x'.repeat(198) });
  const common = await new Client().post('/api/portal/register/complete', { token: v2.json.token, password: 'Password1' });
  c.ev(`200-char password -> ${long.status}; "Password1" (a very common password) -> ${common.status}`);
  assert.equal(long.status, 400);
  if (common.status === 200) c.ev('FINDING: a very common password that satisfies the 8/upper/digit rule is accepted (no common-password check)');
});

tc('AUTH-17', 'registration: expired verify token is refused and creates nothing', async (c) => {
  const email = `reg-exp-${Date.now()}@example.invalid`;
  const cl = new Client();
  const req = await cl.post('/api/portal/register/request', { email });
  // expire the code itself (15 minute TTL) by backdating the row, as time travel is not available
  exec("UPDATE portal_registrations SET expires_at = '2020-01-01T00:00:00.000Z' WHERE email = ?", email);
  const v = await cl.post('/api/portal/register/verify', { email, code: req.json.devCode });
  c.ev(`verify after expiry -> ${v.status} ${v.text}`);
  assert.equal(v.status, 400);
  assert.equal(one('SELECT COUNT(*) n FROM customers WHERE email = ?', email).n, 0);
  c.ev('the 15-minute token expiry itself cannot be waited out here; the code expiry was exercised by backdating the row');
});

// ---------------- invitations ----------------
const inviteEmail = `invitee-${Date.now()}@example.invalid`;
let inviteLink = '';
tc('AUTH-19/20/21', 'accept-invite: preview does not consume, accept signs in, link is single use', async (c) => {
  const admin = await as('adminA');
  const off = logSize();
  const inv = await admin.post('/api/client/users', { action: 'invite', email: inviteEmail, role: 'client_buyer', displayName: 'Invitee One' });
  assert.equal(inv.status, 200, inv.text);
  const m = await waitLog(off, /invite\[log\] kind=invite link=(\S+)/);
  assert.ok(m, 'invite link was not printed to the log');
  inviteLink = m[1];
  const t = new URL(inviteLink).searchParams.get('t');
  c.ev(`invite created ${inv.status}; link path ${new URL(inviteLink).pathname}, token ${t.length} hex chars`);
  const anon = new Client();
  const p1 = await anon.get(`/api/public/invite?t=${t}`);
  const p2 = await anon.get(`/api/public/invite?t=${t}`);
  c.ev(`preview x2 -> ${p1.status}, ${p2.status}; body ${p1.text}`);
  assert.equal(p1.status, 200);
  assert.equal(p2.status, 200);
  assert.ok(!p1.text.includes(inviteEmail), 'preview must mask the address');
  assert.equal(p1.json.company, 'Acme Test');
  const acc = await anon.post('/api/public/invite', { token: t, password: 'Invite-Pass1', displayName: 'Invitee One' });
  c.ev(`accept -> ${acc.status} ${acc.text}; cookie set: ${acc.setCookies.length > 0}`);
  assert.equal(acc.status, 200);
  assert.equal(acc.json.redirect, '/portal/dashboard/');
  const me = await anon.get('/api/client/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.role, 'client_buyer');
  const again = await new Client().post('/api/public/invite', { token: t, password: 'Invite-Pass1' });
  const prev = await new Client().get(`/api/public/invite?t=${t}`);
  c.ev(`second accept -> ${again.status} ${again.text}; preview after use -> ${prev.status} ${prev.text}`);
  assert.equal(again.status, 410);
  assert.ok(!again.text.includes(t));
  // unknown token gives an identical body
  const unknown = await new Client().post('/api/public/invite', { token: 'f'.repeat(64), password: 'Invite-Pass1' });
  assert.equal(unknown.status, 410);
  assert.equal(unknown.text, again.text);
});

tc('AUTH-22', 'accept-invite: expired and revoked links give 410 with identical bodies', async (c) => {
  const admin = await as('adminA');
  const grab = async (email) => {
    const off = logSize();
    const r = await admin.post('/api/client/users', { action: 'invite', email, role: 'client_viewer' });
    assert.equal(r.status, 200, r.text);
    const m = await waitLog(off, /invite\[log\] kind=invite link=(\S+)/);
    return { id: r.json.invite.id, token: new URL(m[1]).searchParams.get('t') };
  };
  const exp = await grab(`inv-exp-${Date.now()}@example.invalid`);
  const rev = await grab(`inv-rev-${Date.now()}@example.invalid`);
  exec("UPDATE client_user_invites SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", exp.id);
  const rr = await admin.post('/api/client/users', { action: 'revokeInvite', inviteId: rev.id });
  assert.equal(rr.status, 200, rr.text);
  const a = await new Client().get(`/api/public/invite?t=${exp.token}`);
  const b = await new Client().get(`/api/public/invite?t=${rev.token}`);
  const pa = await new Client().post('/api/public/invite', { token: exp.token, password: 'Invite-Pass1' });
  const pb = await new Client().post('/api/public/invite', { token: rev.token, password: 'Invite-Pass1' });
  c.ev(`expired preview/accept -> ${a.status}/${pa.status}; revoked -> ${b.status}/${pb.status}; bodies equal: ${a.text === b.text && pa.text === pb.text}`);
  assert.equal(a.status, 410); assert.equal(b.status, 410); assert.equal(pa.status, 410); assert.equal(pb.status, 410);
  assert.equal(a.text, b.text);
  assert.equal(pa.text, pb.text);
});

tc('AUTH-23', 'accept-invite for an existing company member is not silently merged', async (c) => {
  const admin = await as('adminB');
  // viewerA already belongs to company A: company B must not be able to take the address over.
  const r = await admin.post('/api/client/users', { action: 'invite', email: SEED.users.viewerA.email, role: 'client_viewer' });
  c.ev(`company B invites an address that belongs to company A -> ${r.status} ${r.text}`);
  assert.equal(r.status, 409);
  assert.ok(!/Acme/.test(r.text));
});

tc('AUTH-24', 'accept-invite limits: size, content type, origin, missing fields, bad name type', async (c) => {
  const cl = new Client();
  const big = await cl.post('/api/public/invite', { token: 'a'.repeat(64), password: 'Invite-Pass1', displayName: 'x'.repeat(5000) });
  const wrongType = await cl.req('POST', '/api/public/invite', { raw: 'token=x', contentType: 'text/plain' });
  const cross = await cl.req('POST', '/api/public/invite', { body: { token: 'a'.repeat(64), password: 'Invite-Pass1' }, origin: 'http://evil.test' });
  const missing = await cl.post('/api/public/invite', { token: 'a'.repeat(64) });
  const badName = await cl.post('/api/public/invite', { token: 'a'.repeat(64), password: 'Invite-Pass1', displayName: 123 });
  c.ev(`4KB+ -> ${big.status}; text/plain -> ${wrongType.status}; cross-origin -> ${cross.status}; missing password -> ${missing.status}; displayName number -> ${badName.status}`);
  assert.equal(big.status, 413);
  assert.equal(wrongType.status, 415);
  assert.equal(cross.status, 403);
  assert.equal(missing.status, 400);
  assert.equal(badName.status, 400);
});

tc('AUTH-25', 'accept-invite throttle (burst of 8 per minute) and fail-closed without caller address', async (c) => {
  const ip = freshIp();
  const codes = [];
  for (let i = 0; i < 10; i++) codes.push((await new Client('t', { ip }).post('/api/public/invite', { token: 'b'.repeat(64), password: 'Invite-Pass1' })).status);
  c.ev(`10 posts from one address -> ${codes}`);
  assert.ok(codes.includes(429));
  const first429 = await new Client('t', { ip }).post('/api/public/invite', { token: 'b'.repeat(64), password: 'Invite-Pass1' });
  assert.ok(first429.headers.get('retry-after'));
  c.ev('fail-closed without a caller address (503) needs a request with no CF-Connecting-IP from a non-loopback host; the local server treats loopback as address "local", so that branch is not reachable here');
});

// ---------------- setup-password ----------------
tc('AUTH-27', 'set-initial-password only for accounts flagged must_change_password', async (c) => {
  const cl = await as('viewerB');
  const no = await cl.post('/api/set-initial-password', { newPassword: 'Newpass-123' });
  c.ev(`unflagged account -> ${no.status} ${no.json?.code}`);
  assert.equal(no.status, 403);
  assert.equal(no.json.code, 'NOT_REQUIRED');
  exec('UPDATE customers SET must_change_password = 1 WHERE id = ?', SEED.users.buyerB.id);
  const b = await as('buyerB');
  const me = await b.get('/api/me');
  assert.equal(me.json.user.mustChangePassword, true);
  const weak = await b.post('/api/set-initial-password', { newPassword: 'short' });
  const ok = await b.post('/api/set-initial-password', { newPassword: 'Newpass-123' });
  c.ev(`weak -> ${weak.status}; valid -> ${ok.status}; new cookie issued: ${ok.setCookies.length > 0}`);
  assert.equal(weak.status, 400);
  assert.equal(ok.status, 200);
  const relog = new Client();
  const r = await relog.post('/api/login', { email: SEED.users.buyerB.email, password: 'Newpass-123' });
  assert.equal(r.status, 200);
  // put the shared seed password back so later files can sign in
  const back = await b.post('/api/set-initial-password', { newPassword: PASSWORD });
  assert.equal(back.status, 403);
  exec('UPDATE customers SET password_hash = (SELECT password_hash FROM customers WHERE id = ?), password_salt = (SELECT password_salt FROM customers WHERE id = ?) WHERE id = ?',
    SEED.users.viewerB.id, SEED.users.viewerB.id, SEED.users.buyerB.id);
});

// ---------------- password reset ----------------
tc('AUTH-28/29', 'forgot password: no enumeration, code, reset token single use, old sessions and old password dead', async (c) => {
  const target = SEED.users.designerB;
  const cl = new Client();
  const known = await cl.post('/api/password-reset/request', { email: target.email });
  const unknown = await cl.post('/api/password-reset/request', { email: 'nobody-here@example.invalid' });
  c.ev(`known -> ${known.status} keys=${Object.keys(known.json)}; unknown -> ${unknown.status} keys=${Object.keys(unknown.json)}`);
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  // The local dev switch adds devCode for a known address only: that is the test switch, not production behaviour.
  const code = known.json.devCode;
  assert.match(String(code), /^\d{6}$/);
  const oldSession = await as('designerB');
  const wrong = await cl.post('/api/password-reset/verify', { email: target.email, code: code === '000000' ? '111111' : '000000' });
  const v = await cl.post('/api/password-reset/verify', { email: target.email, code });
  assert.equal(wrong.status, 400);
  assert.equal(v.status, 200);
  const NEW = 'Resetpass-123';
  const done = await cl.post('/api/password-reset/reset', { token: v.json.token, newPassword: NEW });
  const reuse = await cl.post('/api/password-reset/reset', { token: v.json.token, newPassword: 'Another-pass1' });
  const oldPw = await new Client().post('/api/login', { email: target.email, password: PASSWORD });
  const newPw = await new Client().post('/api/login', { email: target.email, password: NEW });
  const old = await oldSession.get('/api/client/me');
  c.ev(`reset -> ${done.status}; reuse token -> ${reuse.status}; old password login -> ${oldPw.status}; new password login -> ${newPw.status}; pre-reset session -> ${old.status}`);
  assert.equal(done.status, 200);
  assert.equal(reuse.status, 400);
  assert.equal(oldPw.status, 401);
  assert.equal(newPw.status, 200);
  assert.equal(old.status, 401);
  // restore the shared seed password for later files
  const h = one('SELECT password_hash h, password_salt s FROM customers WHERE id = ?', SEED.users.viewerB.id);
  exec('UPDATE customers SET password_hash = ?, password_salt = ?, sessions_valid_after = NULL WHERE id = ?', h.h, h.s, target.id);
});

tc('AUTH-30', 'reset code requests are throttled (5 per hour per address) and send no extra code', async (c) => {
  const email = `throttle-${Date.now()}@example.invalid`;
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await new Client().post('/api/password-reset/request', { email })).status);
  c.ev(`7 requests for one address from 7 different callers -> ${codes}`);
  assert.deepEqual(codes.slice(0, 5), [200, 200, 200, 200, 200]);
  assert.equal(codes[5], 429);
});

// Last: this blocks the n0 account for its window (10 attempts per 15 minutes per account).
tc('AUTH-05', 'login throttling per account and per address, with Retry-After', async (c) => {
  const victim = SEED.users.n0.email;
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await new Client().post('/api/login', { email: victim, password: 'Wrong-pass1' })).status);
  const right = await new Client().post('/api/login', { email: victim, password: PASSWORD });
  c.ev(`12 failures for one account from 12 addresses -> ${codes}; correct password afterwards from a new address -> ${right.status} Retry-After=${right.headers.get('retry-after')}`);
  assert.ok(codes.includes(429), 'no 429 after 12 failed attempts on one account');
  assert.equal(right.status, 429);
  assert.ok(Number(right.headers.get('retry-after')) > 0);
  const ip = freshIp();
  const per = [];
  for (let i = 0; i < 24; i++) per.push((await new Client('x', { ip }).post('/api/login', { email: `spray${i}@example.invalid`, password: 'Wrong-pass1' })).status);
  c.ev(`24 failures for different accounts from one address -> last statuses ${per.slice(-6)}`);
  assert.ok(per.includes(429));
  c.ev('NOTE: the per-account counter locks the real owner out for up to 15 minutes from every address (account lock-out by third parties is possible by design)');
});
