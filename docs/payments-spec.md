# Khelbaadi online payments - the rules (P1-P10)

Khelbaadi Turfs (fictional) wants customers to **pay online when they book**, through the
payment gateway **Kaudi Pay (fictional)**. Until now customers held a slot online and paid at the desk.

This file is the specification. The scenario runner (`npm run scenarios`) checks most of it from the
outside, the way a real customer and a real gateway would. Where this file and your idea of "what
would be nicer" differ, follow this file and write your idea in `PAYMENTS-NOTES.md`.

The sandbox's own API is described in `docs/kaudi-sandbox.md`.

## The big picture

```
customer's browser          Khelbaadi shop (your code)              Kaudi Pay sandbox
------------------          --------------------------              ------------------
1 hold a slot   ----------> POST /api/holds
2 "Pay now"     ----------> POST /api/holds/:id/checkout  -------->  POST /v1/orders
                <---------- { checkoutUrl }               <--------  order
3 pays on Kaudi's page  ---------------------------------------->   /checkout/:orderId
4 sent back     ----------> GET /pay/return?order_id&payment_id&status&signature
                                   |-- asks Kaudi: GET /v1/payments/:id
5                           POST /webhooks/kaudi          <--------  payment.captured (signed)
```

Steps 4 and 5 can happen in **any order**, **more than once**, **minutes late**, or (for step 4)
**never** (the customer closes the tab). Your shop must give the same, correct result every time.

## P1 Holds (provided, already working)

- A hold keeps one slot for one customer for **10 minutes** while they pay (`src/holds.js`).
- One phone number may have at most **2** active holds. Slots must start at least **60 minutes**
  from now and at most **14 days** ahead. The price comes from `data/tariff.json`.
- Hold states:

| State | Meaning |
| --- | --- |
| `held` | Active, less than 10 minutes old. Nobody else can hold or book the slot. |
| `expired` | 10 minutes passed without a booking. (`GET /api/holds/:id` shows `expired` as soon as the time is up.) |
| `released` | The customer pressed "Release slot". |
| `booked` | A payment for this hold made a booking. |
| `refund_pending` | A payment arrived but could not make a booking (P5); a refund has been started. |
| `refunded` | That refund is processed. |
| `cancelled` | The booking made from this hold was cancelled (P7). |

## P2 Checkout - `POST /api/holds/:id/checkout`

1. Unknown hold: **404** `NO_SUCH_HOLD`. A hold that is not `held` right now: **409** `HOLD_NOT_ACTIVE`.
2. If this hold **already has a Kaudi order**, answer **200** with that same order. Never make a
   second order for one hold.
3. Otherwise create a Kaudi order (`POST /v1/orders`) with:
   - `amount` = the hold's amount in paise, `currency` = `"INR"`,
   - `receipt` = **the hold id** (Kaudi uses the receipt to recognise a repeated request; see P10),
   - `callback_url` = `config.publicBaseUrl + "/pay/return"`,
   - `notes` = `{ "slot_id": "<the slot id>" }`.
4. Save the order in your database (you design the table, see "Your migration" below).
5. Answer **201** `{ "orderId": "order_...", "amountPaise": 160000, "checkoutUrl": "<KAUDI_BASE_URL>/checkout/<orderId>" }`.

## P3 Signatures

Two kinds of message reach your shop from outside. Both are signed with HMAC-SHA256 and you must
check both in `src/gateway-client.js`:

| Message | Signed text | Key | Where the signature is |
| --- | --- | --- | --- |
| Webhook | the **raw request body bytes**, exactly as received | the **webhook secret** | header `X-Kaudi-Signature` (lowercase hex) |
| Return URL | the text `order_id + "|" + payment_id` | the **key secret** | query parameter `signature` (lowercase hex) |

- Check the webhook signature on the raw bytes **before** `JSON.parse`. Parsing and re-stringifying
  changes the bytes, and the signature will not match.
- Compare with `crypto.timingSafeEqual`, not `===`, and never crash on a missing, short or non-hex
  signature: return `false`.
- **The return signature does not cover `status`.** Anyone can change `status=failed` to
  `status=captured` in the address bar and the signature still matches. See P8.

## P4 Webhooks - `POST /webhooks/kaudi`

1. Wrong or missing signature: **401** `BAD_SIGNATURE`. Change nothing, and do not remember the event id
   (the genuine copy of the same event may still arrive).
2. Body that is not a Kaudi event (no `id` or `type`): **400**.
3. Handle **each event id at most once**. A repeated event id: **200**, change nothing.
4. `payment.captured` and `payment.failed`: decide the payment (P5) using `payload.payment`.
5. `refund.processed`: mark that refund processed (P6).
6. Any other event type, or a payment for an order you never made: **200** and ignore it, so Kaudi
   stops sending it.
7. If your code fails half-way, answer **500** so that Kaudi sends the event again, and make sure
   the retry can still be handled (do not mark the event as done before it is done).

## P5 Deciding what a payment means

The webhook (P4) and the return page (P8) must use **the same function** to decide. Each payment id
is decided **once**; looking at the same payment again returns the first decision.

- `failed`: write it down. Nothing else changes. If the hold is still `held`, the customer may try
  again on the same order and the same Kaudi page.
- `captured`: check these in order and take the **first** that applies.

| # | Situation | What happens | Hold becomes |
| --- | --- | --- | --- |
| a | The hold already has a booking (the customer paid twice) | Refund this payment in full. The booking stays. | stays `booked` |
| b | The payment amount is not the hold amount | Refund in full | `refund_pending` |
| c | The hold is `refund_pending`, `refunded` or `cancelled` | Refund in full | stays |
| d | The slot has already started | Refund in full | `refund_pending` |
| e | Someone else has a confirmed booking or an active hold on the slot | Refund in full | `refund_pending` |
| f | Otherwise | **Book**, even if the hold has expired or was released ("late payment") | `booked` |

- A booking reference is `KB-` plus 6 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, unique.
- The decision must be **atomic**: two copies of the same payment arriving at the same moment must
  not book twice or refund twice. Use `inTransaction()` from `src/holds.js` (it is synchronous: do
  not `await` inside it) and call Kaudi **after** the transaction. The provided migration also has a
  unique index that allows only one confirmed booking per slot.

## P6 Refunds

- Always the **full** amount of the payment, with `POST /v1/payments/:id/refunds` and an
  `Idempotency-Key` header that is **the same on every retry of the same refund**:
  `refund-<payment id>` for P5 refunds, `cancel-<booking ref>` for P7.
- **Write the refund down before calling Kaudi.** If the call fails, the refund stays "requested"
  and is sent again the next time that payment or booking is touched (a repeated webhook, the
  return page refreshed, the cancel button pressed again). Kaudi will not refund twice for one key.
- When Kaudi says the refund is processed (in its reply or in a `refund.processed` webhook), mark it
  processed. A hold in `refund_pending` becomes `refunded`.

## P7 Cancelling - `POST /api/bookings/:ref/cancel` with `{ "phone": "..." }`

1. The phone (read with `normalisePhone`) must be the one used for the hold. Unknown reference or
   wrong phone: **404** `NO_SUCH_BOOKING`, the same answer for both, so the API never tells a
   stranger which references exist.
2. The slot must start **24 hours or more** from now. Otherwise **422** `TOO_LATE_TO_CANCEL` and
   nothing changes.
3. The booking becomes `cancelled`, the hold becomes `cancelled`, the full amount is refunded (P6),
   and the slot is free again.
4. Cancelling a booking that is already cancelled: **200** with the same result and **no second refund**.
5. Answer **200** `{ "booking": <the same shape as GET /api/bookings/:ref> }`.

## P8 The return page - `GET /pay/return` (HTML)

Kaudi sends the customer's browser here with `order_id`, `payment_id`, `status` and `signature`.

1. Wrong signature: **400** page "We could not verify this payment". Change nothing.
2. **Do not trust `status`.** Ask Kaudi for the payment (`GET /v1/payments/:payment_id`). If Kaudi does
   not answer: **502** page that asks the customer to refresh in a minute and not to pay again.
   If the payment belongs to another order: **400**.
3. Decide the payment (P5), then show one of these pages (use `page()` and `escapeHtml()` from
   `src/pages.js`; escape every value):
   - booked: **200**, "Your slot is booked", the booking reference, the slot, the amount, and a link
     to `/booking.html?ref=<ref>`;
   - refunded: **200**, explain that the slot could not be booked and a full refund has started.
     Do **not** show a booking reference;
   - failed: **200**, "Your payment did not go through", and whether the hold is still active.

## P9 API summary

| Method and path | Answer |
| --- | --- |
| `GET /api/health` | `{ ok, today }` (provided) |
| `GET /api/venues`, `GET /api/slots?pitch=&date=` | provided |
| `POST /api/holds`, `GET /api/holds/:id`, `DELETE /api/holds/:id` | provided; `GET` shows `{ holdId, slotId, amountPaise, state, expiresAt, bookingRef }` |
| `POST /api/holds/:id/checkout` | P2 |
| `GET /pay/return` | P8 (HTML) |
| `POST /webhooks/kaudi` | P4 |
| `GET /api/bookings/:ref` | **200** `{ ref, slotId, amountPaise, state, startsAt, canCancel, refund }` where `state` is `confirmed` or `cancelled` and `refund` is `null` or `{ amountPaise, status }` (`requested` or `processed`). **404** `NO_SUCH_BOOKING`. No name or phone. |
| `POST /api/bookings/:ref/cancel` | P7 |

Errors always look like `{ "error": { "code": "...", "message": "..." } }` (the provided `ApiError` does this).

## P10 Talking to Kaudi

- Every call has a time limit. The provided client (`createKaudiClient`) uses `KAUDI_TIMEOUT_MS`
  (5000 ms by default; the scenario runner uses 800 ms).
- Creating an order: try **up to 3 times in total** when Kaudi answers with a 5xx status or does not
  answer in time, with a short wait between tries, and **the same receipt every time**. A slow
  Kaudi may have made the order even though your call timed out; the same receipt gets you that
  same order back instead of a second one. Do not retry a 4xx answer. After 3 failed tries answer
  **502** `GATEWAY_UNAVAILABLE`; the hold stays `held`.
- Keys and secrets come from environment variables through `src/config.js`. The defaults there are
  fake sandbox values. Never commit a `.env` file or real keys, and never log secrets.

## Your migration

Write `db/migrations/002_<name>.sql` for everything P2-P7 need to remember: orders, payments and
their decisions, refunds, and webhook event ids. Use primary keys and unique indexes so that the
database itself refuses a second order for one hold, a second decision for one payment, a second
refund for one idempotency key and a second copy of one event. Explain your tables in `PAYMENTS-NOTES.md`.
Do not change `001_create_tables.sql`.
