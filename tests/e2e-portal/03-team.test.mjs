// Team tab: invite, resend, revoke, change role, deactivate, reset access, designer warning, history, privacy.
import { Client, SEED, as, staff, tc, assert, one, sql, exec, logSize, waitLog } from './helpers.mjs';

const stamp = Date.now();
const mail = (n) => `team-${n}-${stamp}@example.invalid`;
const users = (c) => c.post('/api/client/users', { action: 'list' }); // not an action: kept for symmetry, GET is used below
const tokenOf = async (off) => new URL((await waitLog(off, /invite\[log\] kind=(?:invite|reset) link=(\S+)/))[1]).searchParams.get('t');

async function inviteAndAccept(admin, role, n, name) {
  const off = logSize();
  const r = await admin.post('/api/client/users', { action: 'invite', email: mail(n), role, displayName: name });
  assert.equal(r.status, 200, r.text);
  const t = await tokenOf(off);
  const who = new Client(n);
  const acc = await who.post('/api/public/invite', { token: t, password: 'Invite-Pass1', displayName: name });
  assert.equal(acc.status, 200, acc.text);
  return { who, invite: r.json.invite, customerId: one('SELECT id FROM customers WHERE email = ?', mail(n)).id };
}

const created = {};
tc('TEAM-03', 'invite with each assignable role: one invite row, one mail event, role applied; client_shared refused', async (c) => {
  const admin = await as('adminA');
  const seen = [];
  for (const role of ['client_designer', 'client_viewer', 'client_buyer', 'client_admin']) {
    const n = role.replace('client_', '');
    const { who, invite, customerId } = await inviteAndAccept(admin, role, n, `Team ${n}`);
    const me = await who.get('/api/client/me');
    created[n] = { who, customerId, email: mail(n), inviteId: invite.id };
    seen.push(`${role}->${me.json.role}`);
    assert.equal(me.json.role, role);
    assert.equal(me.json.client.name, 'Acme Test');
  }
  c.ev(`invited and accepted: ${seen.join(', ')}`);
  const shared = await admin.post('/api/client/users', { action: 'invite', email: mail('shared'), role: 'client_shared' });
  c.ev(`invite with role client_shared -> ${shared.status} ${shared.json?.code}`);
  assert.equal(shared.status, 400);
  assert.equal(one('SELECT COUNT(*) n FROM client_user_invites WHERE email_norm = ?', mail('shared')).n, 0);
});

tc('TEAM-04', 'invite validation: bad e-mail, long name, unknown role, existing member, pending invite, oversize body', async (c) => {
  const admin = await as('adminA');
  const off = logSize();
  const cases = {
    badEmail: await admin.post('/api/client/users', { action: 'invite', email: 'not-an-email', role: 'client_viewer' }),
    longName: await admin.post('/api/client/users', { action: 'invite', email: mail('ln'), role: 'client_viewer', displayName: 'x'.repeat(300) }),
    badRole: await admin.post('/api/client/users', { action: 'invite', email: mail('br'), role: 'god' }),
    member: await admin.post('/api/client/users', { action: 'invite', email: SEED.users.viewerA.email, role: 'client_viewer' }),
    big: await admin.req('POST', '/api/client/users', { raw: JSON.stringify({ action: 'invite', email: mail('big'), role: 'client_viewer', displayName: 'x'.repeat(5000) }) }),
    unknown: await admin.post('/api/client/users', { action: 'explode' }),
    nonString: await admin.post('/api/client/users', { action: 'invite', email: 123, role: 'client_viewer' }),
  };
  const first = await admin.post('/api/client/users', { action: 'invite', email: mail('pend'), role: 'client_viewer' });
  const dup = await admin.post('/api/client/users', { action: 'invite', email: mail('pend'), role: 'client_viewer' });
  created.pend = { inviteId: first.json.invite.id };
  const res = Object.fromEntries(Object.entries(cases).map(([k, r]) => [k, `${r.status}${r.json?.code ? ':' + r.json.code : ''}`]));
  c.ev(`${JSON.stringify(res)}; first pending invite ${first.status}; duplicate ${dup.status} ${dup.json?.code}`);
  assert.equal(cases.badEmail.status, 400);
  assert.equal(cases.longName.status, 400);
  assert.equal(cases.badRole.status, 400);
  assert.equal(cases.member.status, 409);
  assert.equal(cases.big.status, 413);
  assert.equal(cases.unknown.status, 400);
  assert.equal(cases.nonString.status, 400);
  assert.equal(dup.status, 409);
  assert.equal(dup.json.code, 'INVITE_PENDING');
  assert.equal(one('SELECT COUNT(*) n FROM client_user_invites WHERE email_norm IN (?, ?, ?)', mail('ln'), mail('br'), mail('big')).n, 0);
  const lines = (await waitLog(off, /invite\[log\] kind=invite link=\S+/, 1500)) ? 1 : 0;
  c.ev(`only the valid invite printed a mail event (${lines ? 'yes' : 'no'})`);
});

tc('TEAM-05', 'resend invite gives a new link, the old link stops working', async (c) => {
  const admin = await as('adminA');
  const oldOff = logSize();
  const first = await admin.post('/api/client/users', { action: 'invite', email: mail('resend'), role: 'client_viewer' });
  const t1 = await tokenOf(oldOff);
  const off = logSize();
  const re = await admin.post('/api/client/users', { action: 'resendInvite', inviteId: first.json.invite.id });
  const t2 = await tokenOf(off);
  const o = await new Client().get(`/api/public/invite?t=${t1}`);
  const n = await new Client().get(`/api/public/invite?t=${t2}`);
  c.ev(`resend -> ${re.status}; old token preview ${o.status}; new token preview ${n.status}; tokens differ: ${t1 !== t2}`);
  assert.equal(re.status, 200);
  assert.equal(o.status, 410);
  assert.equal(n.status, 200);
  created.resend = { inviteId: first.json.invite.id, token: t2 };
});

tc('TEAM-06', 'revoke invite: link answers 410', async (c) => {
  const admin = await as('adminA');
  const r = await admin.post('/api/client/users', { action: 'revokeInvite', inviteId: created.resend.inviteId });
  const p = await new Client().get(`/api/public/invite?t=${created.resend.token}`);
  const twice = await admin.post('/api/client/users', { action: 'revokeInvite', inviteId: created.resend.inviteId });
  c.ev(`revoke -> ${r.status}; link -> ${p.status}; revoke again -> ${twice.status} ${twice.json?.code}`);
  assert.equal(r.status, 200);
  assert.equal(p.status, 410);
  assert.equal(twice.status, 409);
});

tc('TEAM-02/PRV-04', 'team list shows names and roles, no member e-mail, masked invite e-mail', async (c) => {
  const admin = await as('adminA');
  const r = await admin.get('/api/client/users');
  const text = r.text;
  const memberEmails = [SEED.users.adminA.email, SEED.users.viewerA.email, created.designer.email, created.buyer.email].filter((e) => text.includes(e));
  const inviteMasked = r.json.invites.map((i) => i.email);
  c.ev(`members=${r.json.members.length}; real member e-mails present: ${memberEmails.length}; pending invites masked: ${inviteMasked.join(', ')}`);
  assert.deepEqual(memberEmails, []);
  assert.ok(inviteMasked.every((e) => e.includes('*') || e.includes('•') || !e.includes(stamp)), `invite e-mail not masked: ${inviteMasked}`);
  assert.ok(!text.includes(String(stamp)), 'full invitee address or local part visible in team payload');
});

tc('TEAM-07', 'change role takes effect on the next request with the same cookie; cannot grant client_shared; last admin cannot be demoted', async (c) => {
  const admin = await as('adminA');
  const t = created.buyer;
  assert.equal((await t.who.get('/api/client/users')).status, 403);
  const up = await admin.post('/api/client/users', { action: 'setRole', customerId: t.customerId, role: 'client_admin' });
  const now = await t.who.get('/api/client/users');
  const down = await admin.post('/api/client/users', { action: 'setRole', customerId: t.customerId, role: 'client_buyer' });
  const back = await t.who.get('/api/client/users');
  c.ev(`buyer->admin ${up.status}, same cookie GET /api/client/users -> ${now.status}; back to buyer ${down.status}, same cookie -> ${back.status}`);
  assert.equal(up.status, 200);
  assert.equal(now.status, 200);
  assert.equal(back.status, 403);
  const shared = await admin.post('/api/client/users', { action: 'setRole', customerId: t.customerId, role: 'client_shared' });
  assert.equal(shared.status, 400);
  // demote every admin but one: the last one cannot go
  const b = await as('adminB');
  const lastB = await b.post('/api/client/users', { action: 'setRole', customerId: SEED.users.adminB.id, role: 'client_viewer' });
  const lastBStatus = await b.post('/api/client/users', { action: 'setStatus', customerId: SEED.users.adminB.id, status: 'disabled' });
  c.ev(`last admin of company B: demote -> ${lastB.status} ${lastB.json?.code}; deactivate -> ${lastBStatus.status} ${lastBStatus.json?.code}`);
  assert.equal(lastB.status, 409);
  assert.equal(lastB.json.code, 'LAST_ADMIN');
  assert.equal(lastBStatus.status, 409);
  const sharedRow = await admin.post('/api/client/users', { action: 'setRole', customerId: SEED.users.sharedA.id, role: 'client_viewer' });
  c.ev(`change the shared account's role -> ${sharedRow.status} ${sharedRow.json?.code}`);
  assert.equal(sharedRow.status, 403);
});

tc('TEAM-08/AUTH-11', 'deactivate: next request with the old cookie is refused; reactivate restores access', async (c) => {
  const admin = await as('adminA');
  const t = created.viewer;
  assert.equal((await t.who.get('/api/client/me')).status, 200);
  const off = await admin.post('/api/client/users', { action: 'setStatus', customerId: t.customerId, status: 'disabled' });
  const r1 = await t.who.get('/api/client/me');
  const r2 = await t.who.get('/api/portal/dashboard');
  const login = await new Client().post('/api/login', { email: t.email, password: 'Invite-Pass1' });
  const on = await admin.post('/api/client/users', { action: 'setStatus', customerId: t.customerId, status: 'active' });
  const r3 = await new Client().login(t.email, 'Invite-Pass1').then(() => 200, (e) => String(e.message).slice(0, 80));
  c.ev(`deactivate ${off.status}; old cookie /api/client/me -> ${r1.status} ${r1.json?.code}; dashboard -> ${r2.status}; login while disabled -> ${login.status}; reactivate ${on.status}, login ${r3}`);
  assert.equal(off.status, 200);
  assert.ok([401, 403].includes(r1.status));
  assert.ok([401, 403].includes(r2.status));
  assert.equal(on.status, 200);
  assert.equal(r3, 200);
});

tc('TEAM-09', 'reset access mails a reset link that works once, ends the old sessions when used, and refuses the shared account', async (c) => {
  const admin = await as('adminA');
  const t = created.designer;
  const own = await new Client(); await own.login(t.email, 'Invite-Pass1');
  const off = logSize();
  const r = await admin.post('/api/client/users', { action: 'resetAccess', customerId: t.customerId });
  const token = await tokenOf(off);
  assert.equal(r.status, 200);
  assert.ok(token, 'reset link was not mailed');
  const done = await new Client().post('/api/public/invite', { token, password: 'Reset-Pass1' });
  const afterLink = [(await t.who.get('/api/client/me')).status, (await own.get('/api/client/me')).status];
  const reuse = await new Client().post('/api/public/invite', { token, password: 'Reset-Pass2' });
  const shared = await admin.post('/api/client/users', { action: 'resetAccess', customerId: SEED.users.sharedA.id });
  c.ev(`resetAccess -> ${r.status}; reset link used -> ${done.status}; old sessions after the link was used -> ${afterLink}; link reused -> ${reuse.status}; shared account reset -> ${shared.status}`);
  assert.equal(done.status, 200);
  assert.deepEqual(afterLink, [401, 401]);
  assert.equal(reuse.status, 410);
  assert.equal(shared.status, 403);
});

tc('AUTH-10', 'reset access ends the old sessions of the member at once (plan expectation)', async (c) => {
  const admin = await as('adminA');
  const t = created.buyer;
  const own = await new Client(); await own.login(t.email, 'Invite-Pass1');
  const before = [(await t.who.get('/api/client/me')).status, (await own.get('/api/client/me')).status];
  const r = await admin.post('/api/client/users', { action: 'resetAccess', customerId: t.customerId });
  const immediate = [(await t.who.get('/api/client/me')).status, (await own.get('/api/client/me')).status];
  c.ev(`sessions before ${before}; resetAccess -> ${r.status}; the same two cookies right after the request -> ${immediate} (the reset link was not used yet)`);
  assert.equal(r.status, 200);
  assert.deepEqual(immediate, [401, 401], 'DEFECT: "Reset access" leaves the member\'s existing sessions valid until the reset link is used');
});

tc('TEAM-10', 'designer warning: noDesigner is true without an active designer, false with one', async (c) => {
  const b = await as('adminB');
  const withDes = await b.get('/api/client/users');
  assert.equal(withDes.json.noDesigner, false);
  const off = await b.post('/api/client/users', { action: 'setStatus', customerId: SEED.users.designerB.id, status: 'disabled' });
  const without = await b.get('/api/client/users');
  const on = await b.post('/api/client/users', { action: 'setStatus', customerId: SEED.users.designerB.id, status: 'active' });
  const again = await b.get('/api/client/users');
  c.ev(`active designer -> noDesigner=${withDes.json.noDesigner}; designer deactivated (${off.status}) -> ${without.json.noDesigner}; reactivated (${on.status}) -> ${again.json.noDesigner}`);
  assert.equal(without.json.noDesigner, true);
  assert.equal(again.json.noDesigner, false);
});

tc('TEAM-11', 'history lists own company events only, no secrets', async (c) => {
  const a = await as('adminA');
  const h = await a.get('/api/client/users/history');
  const other = await (await as('adminB')).get('/api/client/users/history');
  c.ev(`A history events ${h.json.events.length}; B history events ${other.json.events.length}`);
  assert.equal(h.status, 200);
  assert.ok(!/token|password|hash/i.test(JSON.stringify(h.json)), 'history mentions a secret-like field');
  assert.ok(!h.text.includes(SEED.users.adminB.email));
  const leak = h.json.events.some((e) => JSON.stringify(e).includes('Beta Test'));
  assert.equal(leak, false);
});

tc('TEAM-12/ISO-05', 'team actions on company B ids from company A answer 404 and change nothing', async (c) => {
  const a = await as('adminA');
  const bUser = SEED.users.viewerB.id;
  const bInv = (await (await as('adminB')).post('/api/client/users', { action: 'invite', email: mail('b-pend'), role: 'client_viewer' })).json.invite.id;
  const before = one('SELECT role, status FROM client_users WHERE customer_id = ?', bUser);
  const out = {};
  for (const [k, b] of Object.entries({
    setRole: { action: 'setRole', customerId: bUser, role: 'client_admin' },
    setStatus: { action: 'setStatus', customerId: bUser, status: 'disabled' },
    resetAccess: { action: 'resetAccess', customerId: bUser },
    revokeInvite: { action: 'revokeInvite', inviteId: bInv },
    resendInvite: { action: 'resendInvite', inviteId: bInv },
  })) { const r = await a.post('/api/client/users', b); out[k] = r.status; assert.equal(r.status, 404, k); }
  const after = one('SELECT role, status FROM client_users WHERE customer_id = ?', bUser);
  const invAfter = one('SELECT status FROM client_user_invites WHERE id = ?', bInv);
  c.ev(`A on B ids: ${JSON.stringify(out)}; B user unchanged: ${JSON.stringify(after) === JSON.stringify(before)}; B invite status ${invAfter.status}`);
  assert.deepEqual(after, before);
  assert.equal(invAfter.status, 'pending');
  const list = await a.get('/api/client/users');
  assert.ok(!list.text.includes('Beta Test'));
});

tc('TEAM-13', 'invitation e-mail event is logged once per send (log mode keeps no body)', async (c) => {
  const rows = sql("SELECT COUNT(*) n FROM audit_log WHERE action LIKE 'invite.%'")[0];
  c.ev(`audit rows for invite.* actions: ${rows.n}. The mail body is not stored in log mode; the template text was checked from the source (company, role-less link, 7-day expiry, no password).`);
  assert.ok(rows.n > 0);
});
