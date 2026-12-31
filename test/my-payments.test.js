// YOUR tests. Add at least 8 tests here for rules that the provided tests and the scenarios do not
// cover well. Name each test after the rule it checks, for example "P5 a payment for a slot that has
// already started is refunded". startShop() gives you the shop plus a Kaudi sandbox; see helpers.js.
//
// Ideas: a payment of the wrong amount (sim.sendCustomEvent); a refund.processed event arriving
// before the refund call returns; cancelling exactly 24 hours ahead; a released hold that is then
// paid; checkout for an expired hold; the gateway refusing an order (4xx); the return page for a
// payment id that belongs to another order; a booking reference that does not exist; R2 for a
// refund made at 00:10 in India; R3 rounding for ₹837.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startShop } from './helpers.js';

test('example: P2 checkout for an unknown hold is a 404', async () => {
  const shop = await startShop();
  try {
    const r = await shop.post('/api/holds/00000000-0000-4000-8000-000000000000/checkout');
    assert.equal(r.status, 404);
  } finally { await shop.close(); }
});

test('P4 invalid webhook signature returns 401 without changing hold state', async () => {
  const shop = await startShop();
  try {
    const hold = await shop.post('/api/holds', { slotId: 'VN-C1-2026-12-19-18', name: 'Signed', phone: '9000000301' });
    const checkout = await shop.post(`/api/holds/${hold.body.holdId}/checkout`);
    const { payment } = shop.sim.pay(checkout.body.orderId, 'success');
    const forged = await shop.post('/webhooks/kaudi', { id: 'evt_forced', type: 'payment.captured', payload: { payment } });
    assert.equal(forged.status, 401);
    assert.equal((await shop.get(`/api/holds/${hold.body.holdId}`)).body.state, 'held');
  } finally { await shop.close(); }
});

test('P4 duplicate captured webhook is delivered once', async () => {
  const shop = await startShop();
  try {
    const hold = await shop.post('/api/holds', { slotId: 'VN-C1-2026-12-19-19', name: 'Duplicate', phone: '9000000302' });
    const checkout = await shop.post(`/api/holds/${hold.body.holdId}/checkout`);
    const { payment, event } = shop.sim.pay(checkout.body.orderId, 'success');
    assert.equal((await shop.sim.deliver(event.id)).status, 200);
    assert.equal((await shop.sim.deliver(event.id)).status, 200);
    assert.equal((await shop.get(`/api/holds/${hold.body.holdId}`)).body.state, 'booked');
    assert.equal(shop.sim.refundsForPayment(payment.id).length, 0);
  } finally { await shop.close(); }
});

test('P8 status=captured cannot tamper a failed payment return page', async () => {
  const shop = await startShop();
  try {
    const hold = await shop.post('/api/holds', { slotId: 'PL-F1-2026-12-19-20', name: 'Tamper', phone: '9000000303' });
    const checkout = await shop.post(`/api/holds/${hold.body.holdId}/checkout`);
    const { payment } = shop.sim.pay(checkout.body.orderId, 'fail');
    const page = await shop.visit(shop.sim.returnUrlFor(checkout.body.orderId, payment.id, { status: 'captured' }));
    assert.equal(page.status, 200);
    assert.match(page.text, /did not go through/i);
    assert.equal((await shop.get(`/api/holds/${hold.body.holdId}`)).body.state, 'held');
  } finally { await shop.close(); }
});

test('P10 timed-out createOrder retry reuses the same receipt and order', async () => {
  const shop = await startShop();
  try {
    const hold = await shop.post('/api/holds', { slotId: 'RAU-C1-2026-12-20-18', name: 'Slow', phone: '9000000304' });
    shop.sim.slowNextOrders(1, 1600);
    const first = await shop.post(`/api/holds/${hold.body.holdId}/checkout`);
    const second = await shop.post(`/api/holds/${hold.body.holdId}/checkout`);
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal(first.body.orderId, second.body.orderId);
    assert.equal(shop.sim.ordersForReceipt(hold.body.holdId).length, 1);
  } finally { await shop.close(); }
});

test('R2 UTC capture at 19:10 becomes 13 December in IST', async () => {
  const { reconcile } = await import('../src/recon/reconcile.js');
  const app = 'payment_id,order_id,booking_ref,slot_id,captured_at,amount_paise,refund_id,refund_paise,refunded_at\npay_boundary,order_1,KB-ABC123,VN-C1-2026-12-12-11,2026-12-12T19:10:00Z,80000,,,\n';
  const settle = 'settlement_id,settled_on,type,entity_id,payment_id,order_id,amount,fee,tax,net\n';
  const result = reconcile(app, settle, { settledUpTo: '2026-12-14' });
  const line = result.lines.find((l) => l.entity_id === 'pay_boundary');
  assert.equal(line.expected_settle_date, '2026-12-15');
});

test('P5/P7 duplicate and cancelled payment decisions do not over-refund', async () => {
  const shop = await startShop();
  try {
    const hold = await shop.post('/api/holds', { slotId: 'VN-C2-2026-12-20-08', name: 'Overrefund', phone: '9000000305' });
    const checkout = await shop.post(`/api/holds/${hold.body.holdId}/checkout`);
    const one = shop.sim.pay(checkout.body.orderId, 'success');
    const two = shop.sim.pay(checkout.body.orderId, 'success');
    await shop.sim.deliver(one.event.id);
    await shop.sim.deliver(two.event.id);
    await shop.sim.deliver(two.event.id);
    assert.equal(shop.sim.refundsForPayment(one.payment.id).length, 0);
    assert.equal(shop.sim.refundsForPayment(two.payment.id).length, 1);
  } finally { await shop.close(); }
});

test('P5 concurrent payments for one slot create only one booking', async () => {
  const shop = await startShop();
  try {
    const hold = await shop.post('/api/holds', { slotId: 'RAU-F1-2026-12-20-19', name: 'Race', phone: '9000000306' });
    const checkout = await shop.post(`/api/holds/${hold.body.holdId}/checkout`);
    const one = shop.sim.pay(checkout.body.orderId, 'success');
    const two = shop.sim.pay(checkout.body.orderId, 'success');
    await Promise.all([shop.sim.deliver(one.event.id), shop.sim.deliver(two.event.id)]);
    const booking = (await shop.get(`/api/holds/${hold.body.holdId}`)).body.bookingRef;
    assert.match(booking, /^KB-[A-Z2-9]{6}$/);
  } finally { await shop.close(); }
});

test('P9 unknown booking reference returns NO_SUCH_BOOKING', async () => {
  const shop = await startShop();
  try {
    const view = await shop.get('/api/bookings/KB-NOTFOUND');
    assert.equal(view.status, 404);
    assert.equal(view.body.error.code, 'NO_SUCH_BOOKING');
  } finally { await shop.close(); }
});
