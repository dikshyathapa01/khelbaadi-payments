// Provided tests: rule P3, checking signatures (src/gateway-client.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyReturnSignature, verifyWebhookSignature } from '../src/gateway-client.js';

const WEBHOOK_SECRET = 'whsec_unit_test_only';
const KEY_SECRET = 'kp_secret_unit_test_only';
const body = Buffer.from('{"id":"evt_A1","type":"payment.captured","payload":{"payment":{"id":"pay_B2","amount":160000}}}');
const sign = (secret, text) => createHmac('sha256', secret).update(text).digest('hex');

test('P3 a webhook signed with the webhook secret is accepted', () => {
  assert.equal(verifyWebhookSignature(body, sign(WEBHOOK_SECRET, body), WEBHOOK_SECRET), true);
});

test('P3 a webhook signed with another secret is refused', () => {
  assert.equal(verifyWebhookSignature(body, sign('some-other-secret', body), WEBHOOK_SECRET), false);
});

test('P3 a webhook whose body changed after signing is refused', () => {
  const changed = Buffer.from(body.toString().replace('160000', '16000'));
  assert.equal(verifyWebhookSignature(changed, sign(WEBHOOK_SECRET, body), WEBHOOK_SECRET), false);
});

test('P3 a missing or malformed webhook signature is refused, without crashing', () => {
  for (const bad of [undefined, '', 'not-hex', sign(WEBHOOK_SECRET, body).slice(0, 20), ['a', 'b']]) {
    assert.equal(verifyWebhookSignature(body, bad, WEBHOOK_SECRET), false);
  }
});

test('P3 a return signature covers "order_id|payment_id" with the key secret', () => {
  const sig = sign(KEY_SECRET, 'order_X1|pay_Y2');
  assert.equal(verifyReturnSignature('order_X1', 'pay_Y2', sig, KEY_SECRET), true);
  assert.equal(verifyReturnSignature('order_X1', 'pay_Y3', sig, KEY_SECRET), false);
  assert.equal(verifyReturnSignature('order_X1', 'pay_Y2', sign(WEBHOOK_SECRET, 'order_X1|pay_Y2'), KEY_SECRET), false);
});

test('P3 a return signature with missing parts is refused, without crashing', () => {
  const sig = sign(KEY_SECRET, 'order_X1|pay_Y2');
  assert.equal(verifyReturnSignature(undefined, 'pay_Y2', sig, KEY_SECRET), false);
  assert.equal(verifyReturnSignature('order_X1', undefined, sig, KEY_SECRET), false);
  assert.equal(verifyReturnSignature('order_X1', 'pay_Y2', undefined, KEY_SECRET), false);
});
