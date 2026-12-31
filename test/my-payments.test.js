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
