// Kaudi Pay sandbox (fictional). A small, fake payment gateway that runs on your own
// computer, so you can practise a real payment integration without real money.
// Its API is described in docs/kaudi-sandbox.md. DO NOT CHANGE THIS FILE: the reviewer
// checks that it is the same as in the kit.
//
//   npm run gateway      start it alone on http://127.0.0.1:4010 (webhooks are sent automatically)
//
// The scenario runner (tools/scenarios.js) starts it in "manual" mode and uses the `sim`
// object below to decide exactly when each webhook is delivered.
import http from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function newId(prefix) {
  const bytes = randomBytes(14);
  let s = '';
  for (const b of bytes) s += ID_CHARS[b % ID_CHARS.length];
  return `${prefix}_${s}`;
}
const hmacHex = (secret, text) => createHmac('sha256', secret).update(text).digest('hex');
const nowSec = () => Math.floor(Date.now() / 1000);

function send(res, status, body, headers = {}) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
}
const fail = (res, status, code, message) => send(res, status, { error: { code, message } });

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rupees = (paise) => `₹${new Intl.NumberFormat('en-IN').format(Math.floor(paise / 100))}${paise % 100 ? `.${String(paise % 100).padStart(2, '0')}` : ''}`;

export function createGateway({
  keyId = 'kp_test_khelbaadi',
  keySecret = 'kp_test_secret_change_me',
  webhookSecret = 'whsec_test_change_me',
  webhookUrl = null,
  autoDeliver = false,
  autoDeliverDelayMs = 300,
} = {}) {
  const orders = new Map();
  const payments = new Map();
  const refunds = new Map();
  const refundKeys = new Map();
  const receipts = new Map();
  const events = [];
  let failOrders = 0;
  let slowOrders = { count: 0, ms: 0 };
  let hookUrl = webhookUrl;

  const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;

  function queueEvent(type, payload) {
    const event = { id: newId('evt'), entity: 'event', type, created_at: nowSec(), payload };
    const body = JSON.stringify(event);
    const entry = { event, body, deliveries: [] };
    events.push(entry);
    if (autoDeliver) setTimeout(() => { sim.deliver(event.id).catch(() => {}); }, autoDeliverDelayMs);
    return event;
  }

  function capture(order, outcome) {
    const payment = {
      id: newId('pay'), entity: 'payment', order_id: order.id, amount: order.amount, currency: order.currency,
      status: outcome === 'success' ? 'captured' : 'failed', method: 'upi',
      vpa: outcome === 'success' ? 'success@kaudi' : 'failure@kaudi', amount_refunded: 0,
      error_code: outcome === 'success' ? null : 'PAYMENT_DECLINED', created_at: nowSec(),
    };
    payments.set(payment.id, payment);
    order.attempts += 1;
    if (payment.status === 'captured') order.status = 'paid';
    else if (order.status !== 'paid') order.status = 'attempted';
    const event = queueEvent(payment.status === 'captured' ? 'payment.captured' : 'payment.failed', { payment: { ...payment } });
    return { payment: { ...payment }, event };
  }

  function returnUrl(order, payment, { status, tamperSignature = false } = {}) {
    let signature = hmacHex(keySecret, `${order.id}|${payment.id}`);
    if (tamperSignature) signature = signature.slice(0, -4) + (signature.endsWith('0000') ? '1111' : '0000');
    const u = new URL(order.callback_url);
    u.searchParams.set('order_id', order.id);
    u.searchParams.set('payment_id', payment.id);
    u.searchParams.set('status', status ?? payment.status);
    u.searchParams.set('signature', signature);
    return u.toString();
  }

  async function post(body, signature, extraHeaders = {}) {
    if (!hookUrl) throw new Error('Kaudi sandbox: no webhook URL set');
    const res = await fetch(hookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-kaudi-signature': signature, ...extraHeaders },
      body,
    });
    const text = await res.text();
    return { status: res.status, body: text };
  }

  const sim = {
    orders, payments, refunds, events,
    setWebhookUrl(url) { hookUrl = url; },
    /** Simulates the customer paying (outcome 'success') or the payment failing ('fail'). */
    pay(orderId, outcome = 'success') {
      const order = orders.get(orderId);
      if (!order) throw new Error(`Kaudi sandbox: no order ${orderId}`);
      return capture(order, outcome);
    },
    /** The address the customer's browser is sent back to after paying. */
    returnUrlFor(orderId, paymentId, options) {
      return returnUrl(orders.get(orderId), payments.get(paymentId), options);
    },
    /** Delivers a queued event to the webhook URL. Options: { tamperBody, badSignature }. */
    async deliver(eventId, { tamperBody = false, badSignature = false } = {}) {
      const entry = events.find((e) => e.event.id === eventId);
      if (!entry) throw new Error(`Kaudi sandbox: no event ${eventId}`);
      let body = entry.body;
      const signature = badSignature ? hmacHex('wrong-secret', body) : hmacHex(webhookSecret, body);
      if (tamperBody) body = body.replace(/"amount":(\d+)/, (_, n) => `"amount":${Number(n) - 100}`);
      const result = await post(body, signature, { 'x-kaudi-event-id': entry.event.id });
      entry.deliveries.push(result.status);
      return result;
    },
    /** Delivers every event that has not been delivered yet, oldest first. */
    async deliverPending() {
      const results = [];
      for (const e of events) if (e.deliveries.length === 0) results.push(await sim.deliver(e.event.id));
      return results;
    },
    /** Sends a correctly signed event that the gateway never really created (for odd cases). */
    async sendCustomEvent(type, payload) {
      const event = { id: newId('evt'), entity: 'event', type, created_at: nowSec(), payload };
      const body = JSON.stringify(event);
      return post(body, hmacHex(webhookSecret, body), { 'x-kaudi-event-id': event.id });
    },
    /** The next n POST /v1/orders calls answer 503 GATEWAY_BUSY without creating anything. */
    failNextOrders(n) { failOrders = n; },
    /** The next n POST /v1/orders calls create the order but answer only after ms milliseconds. */
    slowNextOrders(n, ms) { slowOrders = { count: n, ms }; },
    ordersForReceipt(receipt) { return [...orders.values()].filter((o) => o.receipt === receipt); },
    refundsForPayment(paymentId) { return [...refunds.values()].filter((r) => r.payment_id === paymentId); },
  };

  function checkoutPage(order) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kaudi Pay sandbox - pay ${escapeHtml(rupees(order.amount))}</title>
<style>body{font-family:system-ui,sans-serif;background:#f3f0fa;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;padding:1.5rem;border-radius:12px;max-width:24rem;box-shadow:0 8px 30px rgba(0,0,0,.12)}
h1{font-size:1.2rem;margin:0 0 .25rem}.amt{font-size:2rem;font-weight:700;margin:.5rem 0}
.note{background:#fff7d6;padding:.5rem .7rem;border-radius:8px;font-size:.9rem}
button{font:inherit;padding:.6rem .9rem;border-radius:8px;border:1px solid #5b3fa6;margin:.25rem .25rem 0 0;cursor:pointer}
.ok{background:#5b3fa6;color:#fff}.bad{background:#fff;color:#5b3fa6}</style></head>
<body><main><h1>Kaudi Pay <small>(fictional sandbox)</small></h1>
<p>Order ${escapeHtml(order.id)}<br>Receipt ${escapeHtml(order.receipt)}</p>
<p class="amt">${escapeHtml(rupees(order.amount))}</p>
<p class="note">Sandbox only. No real money moves. Choose what the "bank" should do.</p>
<form method="post" action="/checkout/${encodeURIComponent(order.id)}/pay">
<button class="ok" name="outcome" value="success">Pay with test UPI (success@kaudi)</button>
<button class="bad" name="outcome" value="fail">Make the payment fail</button>
</form></main></body></html>`;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean);
    try {
      // ---- hosted checkout (what the customer's browser sees)
      if (parts[0] === 'checkout' && parts.length === 2 && req.method === 'GET') {
        const order = orders.get(parts[1]);
        if (!order) return fail(res, 404, 'NO_SUCH_ORDER', 'No such order.');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(checkoutPage(order));
      }
      if (parts[0] === 'checkout' && parts[2] === 'pay' && req.method === 'POST') {
        const order = orders.get(parts[1]);
        if (!order) return fail(res, 404, 'NO_SUCH_ORDER', 'No such order.');
        const outcome = new URLSearchParams(await readBody(req)).get('outcome') === 'success' ? 'success' : 'fail';
        const { payment } = capture(order, outcome);
        res.writeHead(303, { location: returnUrl(order, payment) });
        return res.end();
      }

      // ---- server-to-server API (needs the key id and secret)
      if (parts[0] !== 'v1') return fail(res, 404, 'NOT_FOUND', 'Not found.');
      if (req.headers.authorization !== authHeader) return fail(res, 401, 'UNAUTHORISED', 'Wrong or missing API key.');

      if (req.method === 'POST' && parts[1] === 'orders' && parts.length === 2) {
        if (failOrders > 0) { failOrders -= 1; return fail(res, 503, 'GATEWAY_BUSY', 'The gateway is busy. Try again.'); }
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { return fail(res, 400, 'BAD_REQUEST', 'Body must be JSON.'); }
        const { amount, currency, receipt, callback_url: callbackUrl, notes } = body ?? {};
        if (!Number.isInteger(amount) || amount < 100) return fail(res, 400, 'BAD_REQUEST', 'amount must be whole paise, at least 100.');
        if (currency !== 'INR') return fail(res, 400, 'BAD_REQUEST', 'currency must be INR.');
        if (typeof receipt !== 'string' || receipt.length < 1 || receipt.length > 40) return fail(res, 400, 'BAD_REQUEST', 'receipt must be 1 to 40 characters.');
        if (typeof callbackUrl !== 'string' || !/^https?:\/\//.test(callbackUrl)) return fail(res, 400, 'BAD_REQUEST', 'callback_url must be an http(s) URL.');
        let order = orders.get(receipts.get(receipt));
        let status = 200;
        if (order) {
          if (order.amount !== amount) return fail(res, 409, 'RECEIPT_REUSED', 'This receipt was used for a different amount.');
        } else {
          order = { id: newId('order'), entity: 'order', amount, currency, receipt, status: 'created', attempts: 0,
            callback_url: callbackUrl, notes: notes ?? {}, created_at: nowSec() };
          orders.set(order.id, order);
          receipts.set(receipt, order.id);
          status = 201;
        }
        const reply = () => send(res, status, order);
        if (slowOrders.count > 0) { slowOrders.count -= 1; setTimeout(reply, slowOrders.ms); return undefined; }
        return reply();
      }
      if (req.method === 'GET' && parts[1] === 'orders' && parts.length === 3) {
        const order = orders.get(parts[2]);
        return order ? send(res, 200, order) : fail(res, 404, 'NO_SUCH_ORDER', 'No such order.');
      }
      if (req.method === 'GET' && parts[1] === 'payments' && parts.length === 3) {
        const payment = payments.get(parts[2]);
        return payment ? send(res, 200, payment) : fail(res, 404, 'NO_SUCH_PAYMENT', 'No such payment.');
      }
      if (req.method === 'POST' && parts[1] === 'payments' && parts[3] === 'refunds' && parts.length === 4) {
        const payment = payments.get(parts[2]);
        if (!payment) return fail(res, 404, 'NO_SUCH_PAYMENT', 'No such payment.');
        const key = req.headers['idempotency-key'];
        if (!key) return fail(res, 400, 'BAD_REQUEST', 'An Idempotency-Key header is required for refunds.');
        if (refundKeys.has(key)) return send(res, 200, refunds.get(refundKeys.get(key)));
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { return fail(res, 400, 'BAD_REQUEST', 'Body must be JSON.'); }
        if (payment.status !== 'captured' && payment.status !== 'refunded') return fail(res, 400, 'NOT_CAPTURED', 'Only captured payments can be refunded.');
        const amount = body?.amount ?? payment.amount - payment.amount_refunded;
        if (!Number.isInteger(amount) || amount < 1) return fail(res, 400, 'BAD_REQUEST', 'amount must be whole paise.');
        if (amount > payment.amount - payment.amount_refunded) return fail(res, 400, 'REFUND_TOO_LARGE', 'More than the payment has left to refund.');
        const refund = { id: newId('rfnd'), entity: 'refund', payment_id: payment.id, amount, currency: 'INR', status: 'processed', created_at: nowSec() };
        refunds.set(refund.id, refund);
        refundKeys.set(key, refund.id);
        payment.amount_refunded += amount;
        if (payment.amount_refunded === payment.amount) payment.status = 'refunded';
        queueEvent('refund.processed', { refund: { ...refund }, payment: { ...payment } });
        return send(res, 201, refund);
      }
      return fail(res, 404, 'NOT_FOUND', 'Not found.');
    } catch (err) {
      return fail(res, 500, 'SANDBOX_ERROR', err.message);
    }
  });

  return { server, sim };
}
