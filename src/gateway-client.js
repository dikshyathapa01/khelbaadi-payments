// Talking to the Kaudi Pay sandbox (fictional). docs/kaudi-sandbox.md and docs/payments-spec.md rule P3.
import { createHmac, timingSafeEqual } from 'node:crypto';

export class GatewayError extends Error {
  constructor(code, message, status = 0) {
    super(message || code);
    this.code = code;
    this.status = status;
  }
}

/** A client for the gateway's server-to-server API. Every call has a timeout (rule P10). */
export function createKaudiClient({ baseUrl, keyId, keySecret, timeoutMs = 5000 }) {
  const auth = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;

  async function call(method, path, body, headers = {}) {
    let res;
    try {
      res = await fetch(new URL(path, baseUrl), {
        method,
        headers: { authorization: auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new GatewayError(err.name === 'TimeoutError' ? 'TIMEOUT' : 'UNREACHABLE', err.message);
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!res.ok) throw new GatewayError(data?.error?.code ?? `HTTP_${res.status}`, data?.error?.message, res.status);
    return data;
  }

  return {
    createOrder: ({ amountPaise, receipt, callbackUrl, notes }) => call('POST', '/v1/orders', {
      amount: amountPaise, currency: 'INR', receipt, callback_url: callbackUrl, notes,
    }),
    fetchOrder: (orderId) => call('GET', `/v1/orders/${encodeURIComponent(orderId)}`),
    fetchPayment: (paymentId) => call('GET', `/v1/payments/${encodeURIComponent(paymentId)}`),
    refund: (paymentId, { amountPaise, idempotencyKey }) => call('POST', `/v1/payments/${encodeURIComponent(paymentId)}/refunds`,
      { amount: amountPaise }, { 'idempotency-key': idempotencyKey }),
  };
}

/**
 * Rule P3: X-Kaudi-Signature = lowercase hex HMAC-SHA256 of the raw body bytes, keyed with the webhook secret.
 * Return true only if `signature` matches. Never throw: a missing or odd signature is simply false.
 * Use createHmac and timingSafeEqual from node:crypto (already imported above).
 */
export function verifyWebhookSignature(rawBody, signature, webhookSecret) {
  try {
    if (typeof signature !== 'string' || !/^[0-9a-f]+$/i.test(signature) || signature.length !== 64) return false;
    const expected = createHmac('sha256', webhookSecret).update(rawBody).digest();
    const supplied = Buffer.from(signature, 'hex');
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  } catch {
    return false;
  }
}

/**
 * Rule P3: the return URL signature = lowercase hex HMAC-SHA256 of `${orderId}|${paymentId}`,
 * keyed with the key secret. Return true only if it matches. Never throw.
 */
export function verifyReturnSignature(orderId, paymentId, signature, keySecret) {
  try {
    if (typeof orderId !== 'string' || typeof paymentId !== 'string' ||
        typeof signature !== 'string' || !/^[0-9a-f]+$/i.test(signature) || signature.length !== 64) return false;
    const expected = createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest();
    const supplied = Buffer.from(signature, 'hex');
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  } catch {
    return false;
  }
}
