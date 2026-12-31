# Kaudi Pay sandbox (fictional) - API reference

Kaudi Pay is a **made-up** payment gateway. Its sandbox (`gateway/server.js`) runs on your own
computer, uses no real money and needs no account. It is modelled on how real Indian payment
gateways work (orders, a hosted checkout page, a signed return URL, signed webhooks, refunds), so
what you learn here carries over. Do not change the sandbox: the reviewer checks it is the kit's copy.

- `npm run gateway` runs it alone on `http://127.0.0.1:4010` and sends webhooks automatically to
  `http://127.0.0.1:3000/webhooks/kaudi` about 0.3 seconds after each payment or refund.
- `npm run demo` runs the shop **and** the sandbox together.
- The scenario runner and the tests start their own copy with **new random keys** each time, and
  decide exactly when each webhook is delivered.

Sandbox keys (defaults, also in `src/config.js`):

| Name | Default | Used for |
| --- | --- | --- |
| key id | `kp_test_khelbaadi` | Basic auth user name |
| key secret | `kp_test_secret_change_me` | Basic auth password, and the return URL signature |
| webhook secret | `whsec_test_change_me` | Webhook signatures |

## Server-to-server API

Every `/v1/...` call needs the header `Authorization: Basic base64("<key id>:<key secret>")`.
The provided `createKaudiClient()` in `src/gateway-client.js` does this for you. Amounts are whole
paise. Errors look like `{ "error": { "code": "...", "message": "..." } }`; a wrong key gives **401**.

### `POST /v1/orders`

Body: `{ "amount": 160000, "currency": "INR", "receipt": "<your id, 1-40 chars>", "callback_url": "http://...", "notes": {} }`

- **201** with a new order: `{ "id": "order_...", "entity": "order", "amount", "currency", "receipt", "status": "created", "attempts": 0, "callback_url", "notes", "created_at" }`.
- **200** with the **existing** order if an order with the same `receipt` already exists (same amount).
- **409** `RECEIPT_REUSED` if that receipt was used for a different amount.
- **503** `GATEWAY_BUSY` sometimes (it is a sandbox of a busy gateway). Nothing was created.
- Sometimes it is **slow**: it creates the order at once but answers seconds later.

### `GET /v1/orders/:id` and `GET /v1/payments/:id`

The order, or the payment:
`{ "id": "pay_...", "entity": "payment", "order_id", "amount", "currency", "status": "captured" | "failed" | "refunded", "method": "upi", "amount_refunded", "error_code", "created_at" }`.
An order can have several payments (a failed one and then a good one, or even two good ones).

### `POST /v1/payments/:id/refunds`

Header `Idempotency-Key: <your key>` (required). Body `{ "amount": 160000 }` (optional; default the
rest of the payment).

- **201** `{ "id": "rfnd_...", "entity": "refund", "payment_id", "amount", "currency", "status": "processed", "created_at" }`.
- **200** with the **same refund** if the same `Idempotency-Key` was used before. Nothing is refunded twice.
- **400** `REFUND_TOO_LARGE`, `NOT_CAPTURED` or `BAD_REQUEST`.

## The customer's side

1. Your shop sends the browser to `GET /checkout/:orderId`: a page with the amount and two buttons,
   "Pay with test UPI (success@kaudi)" and "Make the payment fail".
2. After either button the sandbox makes a payment (captured or failed), queues a webhook, and
   redirects the browser (**303**) to your `callback_url` with:

```
?order_id=order_...&payment_id=pay_...&status=captured&signature=<hex>
signature = hex( HMAC-SHA256( key secret, order_id + "|" + payment_id ) )
```

## Webhooks

`POST` to your webhook URL with a JSON body and two headers:

```
X-Kaudi-Signature: hex( HMAC-SHA256( webhook secret, <raw body bytes> ) )
X-Kaudi-Event-Id:  evt_...
```

```json
{ "id": "evt_...", "entity": "event", "type": "payment.captured", "created_at": 1797481200,
  "payload": { "payment": { "id": "pay_...", "order_id": "order_...", "amount": 160000, "status": "captured", "...": "..." } } }
```

| `type` | `payload` |
| --- | --- |
| `payment.captured` | `{ payment }` |
| `payment.failed` | `{ payment }` |
| `refund.processed` | `{ refund, payment }` |

Like real gateways, Kaudi may deliver an event **late**, **more than once**, or **before** the customer
is back on your site, and it may send event types you do not use. Any **2xx** answer means "received".

## Test controls (`sim`)

`createGateway()` returns `{ server, sim }`. Tests (and `tools/scenarios.js`) use `sim`:

| Call | What it does |
| --- | --- |
| `sim.pay(orderId, 'success' \| 'fail')` | Makes a payment as if the customer paid; returns `{ payment, event }` (the event is queued, not sent). |
| `sim.returnUrlFor(orderId, paymentId, { status, tamperSignature })` | The URL the browser would be sent back to; can change `status` or spoil the signature. |
| `await sim.deliver(eventId, { badSignature, tamperBody })` | Sends a queued event to your webhook URL; returns `{ status, body }` of your answer. |
| `await sim.deliverPending()` | Sends every event not sent yet. |
| `await sim.sendCustomEvent(type, payload)` | Sends a correctly signed event that Kaudi never really made. |
| `sim.failNextOrders(n)` | The next `n` order calls answer 503. |
| `sim.slowNextOrders(n, ms)` | The next `n` order calls answer after `ms` milliseconds. |
| `sim.ordersForReceipt(receipt)`, `sim.refundsForPayment(paymentId)` | What exists at Kaudi. |
| `sim.events` | Every queued event and its deliveries. |
