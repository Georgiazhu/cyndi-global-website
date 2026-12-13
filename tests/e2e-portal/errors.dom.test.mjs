// Portal test plan, part 3: error states as the Portal pages render them (offline, 401, 403, 409 stale and shortage, 429 throttle, 500) and a retry.
// Cases: ERR-01 ERR-02 ERR-03 ERR-04 ERR-05 ERR-06 ERR-07 ERR-09, UI-12 (re-enabled on error).
// Run: SHOWCASE_DIR=<showcase checkout> ~/.nvm/versions/node/v24.15.0/bin/node --test tests/e2e-portal/errors.dom.test.mjs
import { test } from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { boot, J, src, mountTab, text, click, flush, buttonsWithText, SHIP_LIST, SHIP_PREVIEW, shippingToReview, PL_LIST, PL_DETAIL, PU_LIST, PU_DETAIL, posts } from './dom-world.mjs';

const LIST = { shipping: SHIP_LIST, personal: PL_LIST, public: PU_LIST };
const DETAIL = { personal: PL_DETAIL, public: PU_DETAIL };

test('ERR-01: offline on load: each Requisitions tab shows "could not be loaded" with a Try again button (no blank page); Try again recovers', async () => {
  for (const kind of ['shipping', 'personal', 'public']) {
    let offline = true;
    const b = await mountTab(kind, { routes: (u, m) => (offline ? { network: true } : J(LIST[kind])) });
    const box = b.root.querySelector('[data-state="error"]');
    assert.ok(box, kind + ': error box shown');
    assert.equal(box.getAttribute('role'), 'alert');
    assert.match(text(box), /could not be loaded/i);
    offline = false;
    click(buttonsWithText(b.root, /^Try again$/)[0]); await flush();
    assert.equal(b.root.querySelector('[data-state="error"]'), null, kind + ': recovered');
    assert.ok(text(b.root).length > 20);
  }
});

async function teamTab(mode) {
  const b = boot({ page: 'portal', files: [], routes: (u) => (u === '/api/client/me' ? J({ capabilities: ['users.manage'] }) : mode === 'network' ? { network: true } : J({ error: 'x', code: 'X' }, Number(mode))), globals: { confirm: () => true } });
  const nav = b.doc.createElement('button'); nav.setAttribute('id', 'navTabTeam'); nav.className = 'hidden'; b.doc.body.appendChild(nav);
  const view = b.doc.createElement('section'); view.setAttribute('id', 'view-team'); b.doc.body.appendChild(view);
  vm.runInContext(src('portal/dashboard/team-tab.js'), b.sandbox, { filename: 'team-tab.js' });
  await flush(); click(nav); await flush(); await new Promise((r) => setTimeout(r, 10));
  return view;
}
test('ERR-01 (Team): a 500 / 403 on the list shows "The team list is not available right now."', async () => {
  for (const code of ['500', '403']) assert.match(text(await teamTab(code)), /team list is not available/, code);
});
test('ERR-01 (Team): offline on load shows a message, not "Loading…" for ever', { todo: 'D-ERR01-TEAM: reload() has no catch; with the network down the tab stays on "Loading…" and the promise rejection is unhandled' }, async () => {
  const seen = [];
  const h = (e) => seen.push(String(e)); process.on('unhandledRejection', h);
  const view = await teamTab('network');
  process.off('unhandledRejection', h);
  assert.ok(!/Loading…/.test(text(view)), 'still loading: ' + text(view).slice(-40));
  assert.deepEqual(seen, [], 'unhandled rejection');
});

test('ERR-02: offline on an action (personal links Resend): message shown, buttons usable again, nothing marked as sent; a retry after reconnecting works', async () => {
  let offline = false;
  const routes = (u, m, body) => {
    if (m === 'GET') return J(u.includes('portalId=') ? PL_DETAIL : PL_LIST);
    return offline ? { network: true } : J({ ok: true, message: 'sent' });
  };
  const b = await mountTab('personal', { routes });
  click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
  offline = true;
  click(buttonsWithText(b.root, /^Resend$/)[0]); await flush();
  assert.match(text(b.root), /Could not resend the invitation/);
  assert.ok(!/The invitation was sent again/.test(text(b.root)), 'not marked done');
  const again = buttonsWithText(b.root, /^Resend$/)[0];
  assert.ok(again && !again.disabled, 'button re-enabled');
  offline = false;
  click(again); await flush();
  assert.match(text(b.root), /The invitation was sent again/);
  assert.equal(posts(b, 'resendInvite').length, 2);
});

test('ERR-02 / UI-12: offline on shipping create: error text, button enabled, data kept, the retry uses the same requestKey (idempotent)', async () => {
  let offline = true;
  const routes = (u, m, body) => {
    if (m === 'GET') return J(SHIP_LIST);
    if (body.action === 'preview') return J(SHIP_PREVIEW);
    return offline ? { network: true } : J({ orderNo: 'RDM-00099', statusWord: 'Pending' }, 201);
  };
  const b = await mountTab('shipping', { routes });
  const go = await shippingToReview(b);
  click(go); await flush();
  const again = buttonsWithText(b.root, /Generate shipping order/)[0];
  assert.ok(again && !again.disabled);
  assert.ok(b.root.querySelector('[role="alert"]'), 'an alert is shown');
  assert.match(text(b.root), /Rita Example/);
  offline = false;
  click(again); await flush();
  const keys = posts(b, 'create').map((c) => c.body.requestKey);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.match(text(b.root), /RDM-00099/);
});

test('ERR-04: 403 on load: the tab says the role cannot use it; 403 on an action shows the server message, no crash', async () => {
  for (const [kind, re] of [['shipping', /Your role cannot create shipping orders/], ['personal', /Your role cannot manage personal links/], ['public', /Your role cannot manage/i]]) {
    const b = await mountTab(kind, { routes: () => J({ error: 'No permission', code: 'NO_CAPABILITY' }, 403) });
    assert.match(text(b.root), re, kind);
  }
  const b = await mountTab('personal', { routes: (u, m) => (m === 'GET' ? J(u.includes('portalId=') ? PL_DETAIL : PL_LIST) : J({ error: 'Your role may not do this.', code: 'NO_CAPABILITY' }, 403)) });
  click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
  click(buttonsWithText(b.root, /^Resend$/)[0]); await flush();
  assert.match(text(b.root), /Your role may not do this/);
});

// ---------- shared request layer (Shortlist, Mockups, project pages) ----------
async function failure(status, body, headers) {
  const b = boot({ routes: () => J(body, status, headers) });
  const r = await b.T.request('POST', '/api/client/anything', { x: 1 });
  return { r, msg: b.T.actionMessage(r, 'save the draft') };
}
test('ERR-04 / ERR-05 / ERR-09 / ERR-02: shared action messages: 403 permission, 409 stale -> refresh, network, 500 generic', async () => {
  assert.equal((await failure(403, { error: 'x', code: 'NO_CAPABILITY' })).msg, 'You do not have permission to save the draft.');
  assert.equal((await failure(409, { error: 'x', code: 'STALE_VERSION' })).msg, 'Content changed, refresh.');
  assert.equal((await failure(409, { error: 'The design was withdrawn.', code: 'NOT_DRAFT' })).msg, 'The design was withdrawn.');
  const net = boot({ routes: () => ({ network: true }) });
  assert.equal(net.T.actionMessage(await net.T.request('POST', '/api/x', {}), 'save'), 'Could not reach the server. Nothing was changed.');
  const f = await failure(500, { error: 'SQLITE_ERROR: no such column secret_col' });
  assert.equal(f.msg, 'Could not save the draft. Please try again.');
  assert.ok(!/SQLITE|secret_col/.test(f.msg), 'internal text is not shown on a 500');
});

test('ERR-07: 429 throttle: the message tells the user how long to wait (Retry-After) and the page keeps working', { todo: 'D-ERR07: request() drops the Retry-After header and classifies 429 as a generic "error"; the user sees "Could not <action>. Please try again." with no wait time' }, async () => {
  const { r, msg } = await failure(429, { error: 'Too many attempts. Please try again later.', code: 'RATE_LIMITED' }, { 'Retry-After': '37' });
  assert.match(msg + ' ' + (r.message || ''), /37|second|minute/i);
});

test('ERR-07 (what works today): a 429 on a Requisitions action shows the server text and re-enables the button', async () => {
  const routes = (u, m, body) => {
    if (m === 'GET') return J(SHIP_LIST);
    if (body.action === 'preview') return J(SHIP_PREVIEW);
    return J({ error: 'Too many attempts. Please try again later.', code: 'RATE_LIMITED' }, 429, { 'Retry-After': '30' });
  };
  const b = await mountTab('shipping', { routes });
  click(await shippingToReview(b)); await flush();
  assert.match(text(b.root), /Too many attempts/);
  assert.equal(buttonsWithText(b.root, /Generate shipping order/)[0].disabled, false);
});

test('ERR-06: 409 shortage on shipping create: the page goes back to the product step, names the item, keeps the quantities typed', async () => {
  const routes = (u, m, body) => {
    if (m === 'GET') return J(SHIP_LIST);
    if (body.action === 'preview') return J(SHIP_PREVIEW);
    return J({ error: 'Not enough stock', code: 'INSUFFICIENT_STOCK', details: { shortages: [{ productId: 'p1', name: 'Hoodie', colorName: 'Black', size: 'S', requested: 2, available: 1 }] } }, 409);
  };
  const b = await mountTab('shipping', { routes });
  click(await shippingToReview(b)); await flush();
  assert.ok(b.root.querySelector('input.ship-qty'), 'back on the product step');
  assert.equal(b.root.querySelector('input.ship-qty').value, '2', 'quantity kept');
  assert.match(text(b.root), /Hoodie/);
  assert.match(text(b.root), /Black|only 1|1 available|short/i);
});

test('ERR-05: 409 stale on a Requisitions campaign action shows the server message and reloads the data instead of overwriting it', async () => {
  let stale = true;
  const routes = (u, m, body) => {
    if (m === 'GET') return J(u.includes('portalId=') ? PL_DETAIL : PL_LIST);
    return stale ? J({ error: 'This campaign changed. Reload and try again.', code: 'STALE_VERSION' }, 409) : J({ ok: true });
  };
  const b = await mountTab('personal', { routes });
  click(buttonsWithText(b.root, /^Open$/)[0]); await flush();
  click(buttonsWithText(b.root, /^Resend$/)[0]); await flush();
  assert.match(text(b.root), /changed/i);
  assert.equal(posts(b, 'resendInvite').length, 1, 'one attempt, no blind retry');
});

test('ERR-09: 500 on load shows a generic message with no server internals; a non-JSON 502 page does not crash the tab', async () => {
  for (const kind of ['shipping', 'personal', 'public']) {
    const b = await mountTab(kind, { routes: () => J({ error: 'SQLITE_ERROR: no such column secret_col' }, 500) });
    assert.ok(!/SQLITE|secret_col/.test(text(b.root)), kind);
    assert.match(text(b.root), /could not be loaded/i);
    const h = await mountTab(kind, { routes: () => ({ status: 502, html: true }) });
    assert.match(text(h.root), /could not be loaded/i, kind + ' (HTML 502)');
  }
});

test('ERR-03: 401 on load in every Requisitions tab redirects to the sign-in page (no data left on screen)', async () => {
  for (const kind of ['shipping', 'personal', 'public']) {
    const b = await mountTab(kind, { routes: () => J({ error: 'not signed in' }, 401) });
    assert.equal(b.replaced.length, 1, kind);
    assert.match(b.replaced[0], /^\/portal\/login\//);
  }
});
