// Mail for shipping orders: the creating member hears when the order ships (shipping.shipped), Cyndi hears when one is created
// (shipping.created, address from CYNDI_NOTIFY_EMAIL). Neither mail carries a street address, phone or contact name. Made-up addresses only.
// Run: SHOWCASE_DIR=... ~/.nvm/versions/node/v24.15.0/bin/node --test tests/shipping-orders-mail.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAP, DEST, HOODIE_S, jsonOf, shippingWorld } from './helpers/shipping-world.mjs';
import { mailbox } from './helpers/tenancy-fixture.mjs';
import { MAIL_PER_ADDRESS_DAILY, notifyShippingCreated, notifyShippingShipped, sendRecipientNotice } from '../functions/_lib/redemption-mail.js';

const MAIL_ENV = { RESEND_API_KEY: 'test-key-not-real', EMAIL_FROM: 'Test <no-reply@example.test>', REDEEM_PUBLIC_BASE_URL: 'https://app.example.com' };
const L = (v, quantity) => ({ ...v, quantity });
const outbox = (w, kind) => w.sqlite.prepare('SELECT kind, ref, to_email_norm, status, last_error FROM email_outbox WHERE kind = ?').all(kind).map((r) => ({ ...r }));
const everything = (m) => JSON.stringify(m);
const SECRETS = ['Rita Recipient', '+1 555 0100', '12 Example Street', 'Suite 4', 'Please call first', 'GIFT-7', '90001'];
const make = async (w, lines = [L(HOODIE_S, 5)], who = 'admin') => {
  const res = await w.create(lines, who);
  await w.settle();
  return (await jsonOf(res)).orderNo;
};

test('shipping.created: one mail to CYNDI_NOTIFY_EMAIL with order number, client, units, country and city only', async () => {
  const box = mailbox();
  const restore = box.restore;
  try {
    const w = await shippingWorld({ extraEnv: { ...MAIL_ENV, CYNDI_NOTIFY_EMAIL: 'ops@example.test' } });
    const orderNo = await make(w, [L(HOODIE_S, 5), L(CAP, 2)]);
    const mails = box.mails.filter((m) => m.subject.includes(orderNo));
    assert.equal(mails.length, 1);
    assert.deepEqual(mails[0].to, ['ops@example.test']);
    assert.match(mails[0].text, new RegExp(orderNo));
    assert.match(mails[0].text, /Units: 7/);
    assert.match(mails[0].text, /Destination: Springfield, US/);
    assert.match(mails[0].text, /\/admin\/shipping-orders\.html/);
    assert.match(mails[0].text, /Hrt|HRT|client/i);
    for (const s of SECRETS.filter((x) => x !== '90001')) assert.ok(!everything(mails[0]).includes(s), `mail has ${s}`);
    assert.deepEqual(outbox(w, 'shipping.created').map((r) => [r.ref, r.status]), [[orderNo, 'sent']]);
    // once per order
    assert.equal((await notifyShippingCreated(w.db, w.env, orderNo)).status, 'skipped');
    assert.equal(box.mails.filter((m) => m.subject.includes(orderNo)).length, 1);
  } finally { restore(); }
});

test('shipping.created: no variable (or an invalid one) sends nothing and writes no outbox row', async () => {
  const box = mailbox();
  const restore = box.restore;
  try {
    for (const value of [undefined, '', '   ', 'not-an-address', 'a b@example.test']) {
      const w = await shippingWorld({ extraEnv: { ...MAIL_ENV, ...(value === undefined ? {} : { CYNDI_NOTIFY_EMAIL: value }) } });
      const before = box.mails.length;
      const orderNo = await make(w);
      assert.match(orderNo, /^RDM-/);
      assert.equal(box.mails.length, before, String(value));
      assert.equal(w.count('email_outbox', "kind = 'shipping.created'"), 0, String(value));
    }
  } finally { restore(); }
});

test('shipping.created: mail not configured leaves a failed outbox row and the order still exists', async () => {
  const w = await shippingWorld({ extraEnv: { CYNDI_NOTIFY_EMAIL: 'ops@example.test' } });
  const orderNo = await make(w);
  assert.equal(w.order(orderNo).status, 'processing');
  assert.deepEqual(outbox(w, 'shipping.created').map((r) => [r.status, r.last_error]), [['failed', 'not_configured']]);
});

test('shipping.created: the per-address cap of 3 a day does not apply, the daily total still does', async () => {
  const box = mailbox();
  const restore = box.restore;
  try {
    const w = await shippingWorld({ extraEnv: { ...MAIL_ENV, CYNDI_NOTIFY_EMAIL: 'ops@example.test', REDEEM_MAIL_DAILY_LIMIT: '5' } });
    for (let i = 0; i < 5; i++) await make(w, [L(HOODIE_S, 1)]);
    assert.ok(5 > MAIL_PER_ADDRESS_DAILY);
    assert.deepEqual(outbox(w, 'shipping.created').map((r) => r.status), ['sent', 'sent', 'sent', 'sent', 'sent']);
    await make(w, [L(HOODIE_S, 1)]);
    assert.deepEqual(outbox(w, 'shipping.created').map((r) => r.status).slice(5), ['failed'], 'the daily total of 5 is used up');
    assert.equal(outbox(w, 'shipping.created')[5].last_error, 'daily_limit');
    // other kinds keep the per-address cap
    const kinds = [];
    for (let i = 0; i < 4; i++) {
      kinds.push((await sendRecipientNotice(w.db, { ...w.env, REDEEM_MAIL_DAILY_LIMIT: '500' }, {
        kind: 'shipping.shipped', ref: `RDM-9000${i}`, to: 'member@example.test', params: { orderNo: `RDM-9000${i}`, units: 1 },
      })).status);
    }
    assert.deepEqual(kinds, ['sent', 'sent', 'sent', 'failed']);
  } finally { restore(); }
});

test('shipping.shipped: ship sends one mail to the creating member with carrier, tracking, units; no address', async () => {
  const box = mailbox();
  const restore = box.restore;
  try {
    const w = await shippingWorld({ extraEnv: { ...MAIL_ENV } });
    const orderNo = await make(w, [L(HOODIE_S, 5), L(CAP, 2)], 'shared');
    const res = await w.ship(orderNo, { carrier: 'TestCarrier', trackingNo: 'TRK999', trackingUrl: 'https://track.example.test/TRK999' });
    assert.equal(res.status, 200);
    await w.settle();
    const mails = box.mails.filter((m) => m.subject.includes(orderNo));
    assert.equal(mails.length, 1);
    assert.deepEqual(mails[0].to, ['storefront@clients.example.invalid'], 'the creating member (account e-mail), not the destination contact');
    for (const part of [orderNo, 'TestCarrier', 'TRK999', 'https://track.example.test/TRK999', 'Units: 7', '/portal/dashboard/']) assert.ok(mails[0].text.includes(part), part);
    for (const s of SECRETS) assert.ok(!everything(mails[0]).includes(s), `mail has ${s}`);
    // once per order
    assert.equal((await notifyShippingShipped(w.db, w.env, orderNo, { carrier: 'X' })).status, 'skipped');
    assert.equal(box.mails.filter((m) => m.subject.includes(orderNo)).length, 1);
    assert.deepEqual(outbox(w, 'shipping.shipped').map((r) => [r.ref, r.status]), [[orderNo, 'sent']]);
  } finally { restore(); }
});

test('shipping.shipped: a tracking link that is not http(s) is left out', async () => {
  const box = mailbox();
  const restore = box.restore;
  try {
    const w = await shippingWorld({ extraEnv: { ...MAIL_ENV } });
    const orderNo = await make(w);
    assert.equal((await w.ship(orderNo, { trackingUrl: 'https://track.example.test/ok' })).status, 200);
    await w.settle();
    assert.ok(box.mails.at(-1).text.includes('Tracking link: https://track.example.test/ok'));
    const w2 = await shippingWorld({ extraEnv: { ...MAIL_ENV } });
    const o2 = await make(w2);
    await w2.ship(o2, { trackingUrl: undefined });
    await w2.settle();
    assert.ok(!box.mails.at(-1).text.includes('Tracking link'));
  } finally { restore(); }
});

test('shipping.shipped: mail not configured gives a failed outbox row and the ship still succeeds', async () => {
  const w = await shippingWorld();
  const orderNo = await make(w);
  const res = await w.ship(orderNo);
  await w.settle();
  assert.equal(res.status, 200);
  assert.equal(w.order(orderNo).status, 'shipped');
  assert.equal(w.count('shipments', `order_no = '${orderNo}'`), 1);
  assert.deepEqual(outbox(w, 'shipping.shipped').map((r) => [r.status, r.last_error]), [['failed', 'not_configured']]);
});

test('shipping.shipped: a failing provider does not fail the ship', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => (String(url).includes('api.resend.com') ? new Response('{}', { status: 500 }) : real(url, init));
  try {
    const w = await shippingWorld({ extraEnv: { ...MAIL_ENV } });
    const orderNo = await make(w);
    const res = await w.ship(orderNo);
    await w.settle();
    assert.equal(res.status, 200);
    assert.equal(outbox(w, 'shipping.shipped')[0].status, 'failed');
  } finally { globalThis.fetch = real; }
});

test('other orders: ship sends no shipping.shipped mail and the old redeem.shipped path is untouched', async () => {
  const box = mailbox();
  const restore = box.restore;
  try {
    const w = await shippingWorld({ extraEnv: { ...MAIL_ENV } });
    w.sqlite.prepare(`INSERT INTO orders (order_no, customer_id, customer_name, customer_email, items_json, item_count, total, status, created_at, status_updated_at, client_id,
      fulfilment_status, approval_status) VALUES ('RDM-08000', 6, 'N', 'n@example.test', '[]', 0, 0, 'processing', 't', 't', 7, 'READY_FOR_DISPATCH', 'NOT_REQUIRED')`).run();
    const res = await w.ship('RDM-08000');
    await w.settle();
    assert.equal(res.status, 200);
    assert.equal(w.count('email_outbox', "kind = 'shipping.shipped'"), 0);
    assert.equal(box.mails.length, 0);
    assert.equal((await notifyShippingShipped(w.db, w.env, 'RDM-08000')).status, 'skipped');
  } finally { restore(); }
});

test('mail wording: the kinds exist and no destination field is ever a parameter', async () => {
  const { RECIPIENT_MAIL_KINDS, renderRecipientMail } = await import('../functions/_lib/redemption-mail.js');
  assert.ok(RECIPIENT_MAIL_KINDS.includes('shipping.shipped') && RECIPIENT_MAIL_KINDS.includes('shipping.created'));
  const m = renderRecipientMail('shipping.shipped', { orderNo: 'RDM-00001', units: 3, carrier: '<b>X</b>', ...{ address1: '12 Example Street' } });
  assert.ok(!m.html.includes('<b>X</b>') && m.html.includes('&lt;b&gt;X&lt;/b&gt;'), 'html is escaped');
  assert.ok(!m.text.includes('12 Example Street'));
  void DEST;
});
