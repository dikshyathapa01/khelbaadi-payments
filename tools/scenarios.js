// The payment scenario runner. DO NOT CHANGE THIS FILE: the reviewer checks it is the same as in the kit.
//
//   npm run scenarios
//
// For each of the 12 scenarios below it starts a fresh copy of your app (empty in-memory database)
// and a fresh Kaudi Pay sandbox (fictional), with new random keys, and plays one real-life story:
// customers paying, webhooks arriving twice or late, forged requests, a busy gateway, refunds.
// It only talks to your app over HTTP, like a real browser and a real gateway would.
// It prints PASS or FAIL for each scenario and writes the same text to output/scenarios.txt.
// It runs in the America/Los_Angeles time zone on purpose: your app must not depend on the computer's zone.
process.env.TZ = 'America/Los_Angeles';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createGateway } from '../gateway/server.js';
import { createApp } from '../src/app.js';
import { clock } from '../src/clock.js';

const START = Date.parse('2026-12-17T10:00:00+05:30'); // Thursday 17 Dec 2026, 10 am in India
const MINUTE = 60 * 1000;
const REF_RE = /KB-[A-Z2-9]{6}/;

class Check extends Error {}
function expect(condition, message) {
  if (!condition) throw new Check(message);
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function setup() {
  clock.setFake(START);
  const keys = {
    keyId: `kp_test_${randomBytes(4).toString('hex')}`,
    keySecret: randomBytes(16).toString('hex'),
    webhookSecret: `whsec_${randomBytes(16).toString('hex')}`,
  };
  const gw = createGateway({ ...keys, autoDeliver: false });
  const gwBase = await listen(gw.server);
  const app = createApp({ dbPath: ':memory:', publicBaseUrl: 'http://127.0.0.1', gateway: { baseUrl: gwBase, ...keys, timeoutMs: 800 } });
  const base = await listen(app.server);
  app.config.publicBaseUrl = base;
  gw.sim.setWebhookUrl(`${base}/webhooks/kaudi`);

  async function call(method, path, body) {
    const res = await fetch(new URL(path, base), {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* HTML or empty */ }
    return { status: res.status, json, text };
  }

  const env = {
    sim: gw.sim,
    call,
    async hold(slotId, phone, name = 'Scenario Player') {
      const r = await call('POST', '/api/holds', { slotId, phone, name });
      expect(r.status === 201, `could not hold ${slotId} (POST /api/holds answered ${r.status})`);
      return r.json.holdId;
    },
    async checkout(holdId) {
      const r = await call('POST', `/api/holds/${holdId}/checkout`);
      expect(r.status === 200 || r.status === 201, `checkout answered ${r.status} (expected 201)`);
      expect(typeof r.json?.orderId === 'string' && gw.sim.orders.has(r.json.orderId), 'checkout did not return the gateway orderId');
      expect(typeof r.json?.checkoutUrl === 'string' && r.json.checkoutUrl.endsWith(`/checkout/${r.json.orderId}`), 'checkoutUrl does not point at the Kaudi checkout page for this order');
      return r.json.orderId;
    },
    async holdState(holdId) {
      const r = await call('GET', `/api/holds/${holdId}`);
      expect(r.status === 200, `GET /api/holds/:id answered ${r.status}`);
      return r.json;
    },
    async visitReturn(url) {
      const r = await fetch(url.replace(/^http:\/\/[^/]+/, base), { redirect: 'manual' });
      const text = await r.text();
      return { status: r.status, text, ref: REF_RE.exec(text)?.[0] ?? null };
    },
    async deliver(eventId, options) {
      return gw.sim.deliver(eventId, options);
    },
    async slotStatus(slotId) {
      const m = /^([A-Z]+-[A-Z]\d)-(\d{4}-\d{2}-\d{2})-(\d{2})$/.exec(slotId);
      const r = await call('GET', `/api/slots?pitch=${m[1]}&date=${m[2]}`);
      return r.json?.slots?.find((s) => s.slotId === slotId)?.status;
    },
    refundsOf(paymentId) { return gw.sim.refundsForPayment(paymentId); },
    async close() {
      for (const s of [app.server, gw.server]) {
        s.closeAllConnections?.();
        await new Promise((resolve) => { s.close(() => resolve()); });
      }
      try { app.db.close(); } catch { /* already closed */ }
      clock.clearFake();
    },
  };
  return env;
}

const ok2xx = (status) => status >= 200 && status < 300;
const is4xx = (status) => status >= 400 && status < 500;

/** Books a slot the normal way and returns everything about it. */
async function payAndBook(env, slotId, phone) {
  const holdId = await env.hold(slotId, phone);
  const orderId = await env.checkout(holdId);
  const { payment, event } = env.sim.pay(orderId, 'success');
  const page = await env.visitReturn(env.sim.returnUrlFor(orderId, payment.id));
  expect(page.status === 200 && page.ref, 'the return page after a good payment shows no booking reference');
  const hook = await env.deliver(event.id);
  expect(ok2xx(hook.status), `the webhook answered ${hook.status}`);
  return { holdId, orderId, payment, ref: page.ref };
}

const scenarios = [
  ['S01', 'Pay, see the return page, then the webhook arrives', async (env) => {
    const slot = 'VN-C1-2026-12-19-18';
    const holdId = await env.hold(slot, '9000000101');
    const orderId = await env.checkout(holdId);
    expect(env.sim.orders.get(orderId).amount === 160000, 'the gateway order is not for the price of the slot (₹1,600)');
    const { payment, event } = env.sim.pay(orderId, 'success');
    const page = await env.visitReturn(env.sim.returnUrlFor(orderId, payment.id));
    expect(page.status === 200, `the return page answered ${page.status}`);
    expect(page.ref, 'the return page does not show a booking reference like KB-7QX2MD');
    const h = await env.holdState(holdId);
    expect(h.state === 'booked' && h.bookingRef === page.ref, 'the hold is not "booked" with the reference shown on the page');
    const hook = await env.deliver(event.id);
    expect(ok2xx(hook.status), `the webhook answered ${hook.status}`);
    const b = await env.call('GET', `/api/bookings/${page.ref}`);
    expect(b.status === 200 && b.json.state === 'confirmed' && b.json.amountPaise === 160000, 'GET /api/bookings/:ref does not show a confirmed ₹1,600 booking');
    expect(await env.slotStatus(slot) === 'booked', 'the slot grid does not show the slot as booked');
    expect(env.refundsOf(payment.id).length === 0, 'a refund was made for a good payment');
  }],

  ['S02', 'The webhook arrives before the customer comes back', async (env) => {
    const holdId = await env.hold('VN-C2-2026-12-19-19', '9000000102');
    const orderId = await env.checkout(holdId);
    const { payment, event } = env.sim.pay(orderId, 'success');
    const hook = await env.deliver(event.id);
    expect(ok2xx(hook.status), `the webhook answered ${hook.status}`);
    const h = await env.holdState(holdId);
    expect(h.state === 'booked' && REF_RE.test(h.bookingRef ?? ''), 'the webhook alone did not book the slot');
    const page = await env.visitReturn(env.sim.returnUrlFor(orderId, payment.id));
    expect(page.status === 200 && page.ref === h.bookingRef, 'the return page does not show the same booking reference');
    expect(env.refundsOf(payment.id).length === 0, 'a refund was made for a good payment');
  }],

  ['S03', 'The same webhook arrives three times, plus odd events', async (env) => {
    const holdId = await env.hold('VN-C1-2026-12-19-20', '9000000103');
    const orderId = await env.checkout(holdId);
    const { payment, event } = env.sim.pay(orderId, 'success');
    for (let i = 0; i < 3; i += 1) {
      const hook = await env.deliver(event.id);
      expect(ok2xx(hook.status), `delivery ${i + 1} of the same webhook answered ${hook.status}`);
    }
    const first = await env.holdState(holdId);
    const again = await env.visitReturn(env.sim.returnUrlFor(orderId, payment.id));
    expect(first.state === 'booked' && again.ref === first.bookingRef, 'repeated deliveries changed the booking');
    expect(env.refundsOf(payment.id).length === 0, 'a repeated webhook caused a refund');
    const unknown = await env.sim.sendCustomEvent('payment.captured', { payment: { id: 'pay_NotOurs000000001', entity: 'payment', order_id: 'order_NotOurs00000001', amount: 90000, currency: 'INR', status: 'captured' } });
    expect(ok2xx(unknown.status), `a signed event for an order we never made answered ${unknown.status} (it should be accepted and ignored)`);
    const other = await env.sim.sendCustomEvent('payment.dispute_opened', { note: 'not used by Khelbaadi' });
    expect(ok2xx(other.status), `an event type we do not use answered ${other.status} (it should be accepted and ignored)`);
    expect((await env.holdState(holdId)).bookingRef === first.bookingRef, 'odd events changed the booking');
  }],

  ['S04', 'Forged and changed webhooks are refused', async (env) => {
    const holdId = await env.hold('RAU-C1-2026-12-19-18', '9000000104');
    const orderId = await env.checkout(holdId);
    const { event } = env.sim.pay(orderId, 'success');
    const forged = await env.deliver(event.id, { badSignature: true });
    expect(is4xx(forged.status), `a webhook signed with the wrong secret answered ${forged.status} (expected 401)`);
    expect((await env.holdState(holdId)).state === 'held', 'a forged webhook changed the hold');
    const changed = await env.deliver(event.id, { tamperBody: true });
    expect(is4xx(changed.status), `a webhook whose body was changed answered ${changed.status} (expected 401)`);
    expect((await env.holdState(holdId)).state === 'held', 'a changed webhook changed the hold');
    const real = await env.deliver(event.id);
    expect(ok2xx(real.status), `the genuine webhook answered ${real.status} after the forged ones`);
    expect((await env.holdState(holdId)).state === 'booked', 'the genuine webhook did not book the slot after the forged ones were refused');
  }],

  ['S05', 'A forged return page books nothing', async (env) => {
    const holdId = await env.hold('RAU-F1-2026-12-19-19', '9000000105');
    const orderId = await env.checkout(holdId);
    const { payment, event } = env.sim.pay(orderId, 'success');
    const page = await env.visitReturn(env.sim.returnUrlFor(orderId, payment.id, { tamperSignature: true }));
    expect(is4xx(page.status), `a return URL with a wrong signature answered ${page.status} (expected 400)`);
    expect(!page.ref, 'a return URL with a wrong signature showed a booking reference');
    expect((await env.holdState(holdId)).state === 'held', 'a return URL with a wrong signature changed the hold');
    expect(ok2xx((await env.deliver(event.id)).status), 'the genuine webhook was refused');
    expect((await env.holdState(holdId)).state === 'booked', 'the genuine webhook did not book the slot');
  }],

  ['S06', 'The status in the address bar is not trusted', async (env) => {
    const slot = 'PL-F1-2026-12-19-20';
    const holdId = await env.hold(slot, '9000000106');
    const orderId = await env.checkout(holdId);
    const failed = env.sim.pay(orderId, 'fail');
    const page = await env.visitReturn(env.sim.returnUrlFor(orderId, failed.payment.id, { status: 'captured' }));
    expect(!page.ref, 'a failed payment with "status=captured" typed into the address bar was booked');
    expect((await env.holdState(holdId)).state === 'held', 'a failed payment changed the hold');
    expect(ok2xx((await env.deliver(failed.event.id)).status), 'the payment.failed webhook was refused');
    expect((await env.holdState(holdId)).state === 'held', 'the payment.failed webhook changed the hold');
    expect(await env.slotStatus(slot) === 'held', 'the slot is not shown as held after a failed payment');
    const second = env.sim.pay(orderId, 'success');
    const retry = await env.visitReturn(env.sim.returnUrlFor(orderId, second.payment.id));
    expect(retry.status === 200 && retry.ref, 'a second, good payment on the same order was not booked');
  }],

  ['S07', 'The customer pays twice for one slot', async (env) => {
    const holdId = await env.hold('VN-C2-2026-12-20-08', '9000000107');
    const orderId = await env.checkout(holdId);
    const one = env.sim.pay(orderId, 'success');
    const two = env.sim.pay(orderId, 'success');
    expect(ok2xx((await env.deliver(one.event.id)).status), 'the first webhook was refused');
    expect(ok2xx((await env.deliver(two.event.id)).status), 'the second webhook was refused');
    expect(ok2xx((await env.deliver(two.event.id)).status), 'a repeat of the second webhook was refused');
    const h = await env.holdState(holdId);
    expect(h.state === 'booked' && REF_RE.test(h.bookingRef ?? ''), 'the slot was not booked');
    expect(env.refundsOf(one.payment.id).length === 0, 'the payment that made the booking was refunded');
    const r = env.refundsOf(two.payment.id);
    expect(r.length === 1 && r[0].amount === two.payment.amount, `the second payment should get exactly one full refund, it got ${r.length}`);
  }],

  ['S08', 'Payment lands after the hold ended, slot still free', async (env) => {
    const holdId = await env.hold('VN-C1-2026-12-20-09', '9000000108');
    const orderId = await env.checkout(holdId);
    clock.setFake(START + 11 * MINUTE);
    expect((await env.holdState(holdId)).state === 'expired', 'the hold should read "expired" after 11 minutes');
    const { payment, event } = env.sim.pay(orderId, 'success');
    expect(ok2xx((await env.deliver(event.id)).status), 'the late webhook was refused');
    const h = await env.holdState(holdId);
    expect(h.state === 'booked' && REF_RE.test(h.bookingRef ?? ''), 'a late payment for a slot that is still free was not booked');
    const page = await env.visitReturn(env.sim.returnUrlFor(orderId, payment.id));
    expect(page.ref === h.bookingRef, 'the return page does not show the booking reference');
    expect(env.refundsOf(payment.id).length === 0, 'a late payment for a free slot was refunded');
  }],

  ['S09', 'Payment lands after someone else booked the slot', async (env) => {
    const slot = 'VN-C1-2026-12-20-07';
    const holdA = await env.hold(slot, '9000000109', 'Customer A');
    const orderA = await env.checkout(holdA);
    clock.setFake(START + 11 * MINUTE);
    const b = await payAndBook(env, slot, '9000000110');
    clock.setFake(START + 13 * MINUTE);
    const late = env.sim.pay(orderA, 'success');
    expect(ok2xx((await env.deliver(late.event.id)).status), 'the late webhook was refused');
    const a = await env.holdState(holdA);
    expect(!a.bookingRef, 'customer A was booked into a slot that customer B already booked');
    expect(a.state === 'refund_pending' || a.state === 'refunded', `customer A's hold should be "refund_pending" or "refunded", it is "${a.state}"`);
    const r = env.refundsOf(late.payment.id);
    expect(r.length === 1 && r[0].amount === late.payment.amount, `customer A should get exactly one full refund, got ${r.length}`);
    const page = await env.visitReturn(env.sim.returnUrlFor(orderA, late.payment.id));
    expect(page.status === 200 && !page.ref, 'customer A\'s return page should explain the refund and show no booking reference');
    const refundEvent = env.sim.events.find((e) => e.event.type === 'refund.processed' && e.event.payload.refund.payment_id === late.payment.id);
    expect(refundEvent, 'no refund was made at the gateway');
    expect(ok2xx((await env.deliver(refundEvent.event.id)).status), 'the refund.processed webhook was refused');
    expect((await env.holdState(holdA)).state === 'refunded', 'customer A\'s hold is not "refunded" after refund.processed');
    const booking = await env.call('GET', `/api/bookings/${b.ref}`);
    expect(booking.json?.state === 'confirmed', 'customer B\'s booking is no longer confirmed');
    expect(env.refundsOf(b.payment.id).length === 0, 'customer B was refunded');
  }],

  ['S10', 'The gateway is busy when the order is made', async (env) => {
    const holdId = await env.hold('RAU-C1-2026-12-20-18', '9000000111');
    env.sim.failNextOrders(2);
    const orderId = await env.checkout(holdId);
    expect(env.sim.ordersForReceipt(holdId).length === 1, 'there should be exactly one gateway order with this hold as its receipt');
    const again = await env.checkout(holdId);
    expect(again === orderId, 'a second checkout for the same hold returned a different order');
    expect(env.sim.ordersForReceipt(holdId).length === 1, 'a second checkout made a second gateway order');
  }],

  ['S11', 'The gateway is slow and the first call times out', async (env) => {
    const holdId = await env.hold('PL-F1-2026-12-20-19', '9000000112');
    env.sim.slowNextOrders(1, 1600);
    const orderId = await env.checkout(holdId);
    const orders = env.sim.ordersForReceipt(holdId);
    expect(orders.length === 1, `a timed-out call was retried in a way that made ${orders.length} gateway orders (expected 1)`);
    expect(orders[0].id === orderId, 'the app kept a different order from the one at the gateway');
    const { payment } = env.sim.pay(orderId, 'success');
    const page = await env.visitReturn(env.sim.returnUrlFor(orderId, payment.id));
    expect(page.ref, 'the payment after the slow checkout was not booked');
  }],

  ['S12', 'Cancelling: 24 hours or more ahead refunds once; later is refused', async (env) => {
    const slot = 'VN-C2-2026-12-19-21';
    const far = await payAndBook(env, slot, '9000000113');
    const wrong = await env.call('POST', `/api/bookings/${far.ref}/cancel`, { phone: '9000000199' });
    expect(wrong.status === 404 || wrong.status === 403, `cancelling with someone else's mobile number answered ${wrong.status}`);
    const ok = await env.call('POST', `/api/bookings/${far.ref}/cancel`, { phone: '+91 90000 00113' });
    expect(ok.status === 200, `cancelling 59 hours ahead answered ${ok.status}`);
    const view = await env.call('GET', `/api/bookings/${far.ref}`);
    expect(view.json?.state === 'cancelled', 'the booking is not "cancelled"');
    const twice = await env.call('POST', `/api/bookings/${far.ref}/cancel`, { phone: '9000000113' });
    expect(twice.status === 200, `cancelling a second time answered ${twice.status}`);
    const r = env.refundsOf(far.payment.id);
    expect(r.length === 1 && r[0].amount === far.payment.amount, `a cancelled booking should get exactly one full refund, it got ${r.length}`);
    expect(await env.slotStatus(slot) === 'free', 'the cancelled slot is not free again');
    const near = await payAndBook(env, 'VN-C1-2026-12-17-21', '9000000114');
    const late = await env.call('POST', `/api/bookings/${near.ref}/cancel`, { phone: '9000000114' });
    expect(late.status === 422 && late.json?.error?.code === 'TOO_LATE_TO_CANCEL', `cancelling 11 hours ahead answered ${late.status} ${late.json?.error?.code ?? ''}`.trim());
    expect(env.refundsOf(near.payment.id).length === 0, 'a booking that cannot be cancelled was refunded');
    expect((await env.call('GET', `/api/bookings/${near.ref}`)).json?.state === 'confirmed', 'a refused cancellation changed the booking');
  }],
];

const lines = ['Khelbaadi payment scenarios - Kaudi Pay sandbox (fictional)'];
let passed = 0;
for (const [id, title, run] of scenarios) {
  let env = null;
  let verdict;
  try {
    env = await setup();
    await Promise.race([
      run(env),
      new Promise((_, reject) => { setTimeout(() => reject(new Check('took longer than 15 seconds')), 15000).unref(); }),
    ]);
    verdict = 'PASS';
    passed += 1;
  } catch (err) {
    verdict = `FAIL  ${err instanceof Check ? err.message : `crashed: ${err.message}`}`;
  } finally {
    if (env) await env.close().catch(() => {});
  }
  const line = `${id} ${verdict.startsWith('PASS') ? 'PASS' : 'FAIL'}  ${title}${verdict.startsWith('FAIL') ? `\n      ${verdict.slice(6)}` : ''}`;
  lines.push(line);
  console.log(line);
}
lines.push(`SCORE ${passed}/${scenarios.length}`);
console.log(lines.at(-1));
mkdirSync('output', { recursive: true });
writeFileSync('output/scenarios.txt', `${lines.join('\n')}\n`);
process.exitCode = passed === scenarios.length ? 0 : 1;
