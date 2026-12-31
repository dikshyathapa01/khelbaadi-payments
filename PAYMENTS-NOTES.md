# Payment notes

Write in plain English for the owner of Khelbaadi Turfs (fictional) and the next developer. Short
sentences and tables are fine. Never paste keys, secrets or full phone numbers here.

## 1. How a payment flows

```text
Customer Browser                 Khelbaadi App                    Kaudi Pay
      |                               |                              |
      | POST /api/holds               |                              |
      |------------------------------>|                              |
      |<--- held hold and expiry -----|                              |
      |                               |                              |
      | POST /api/holds/:id/checkout  |                              |
      |------------------------------>| POST /v1/orders              |
      |                               |----------------------------->|
      |                               |<-- order (same receipt) -----|
      |<--- 201 checkout URL ---------|                              |
      |                               |                              |
      | open hosted checkout -------------------------------------->|
      |<---------------- 303 return link -------------------------|
      | GET /pay/return ------------------------------------------>|
      |                               | GET /v1/payments/:id         |
      |                               |----------------------------->|
      |                               |<-- real payment status ------|
      |                               | atomic payment decision      |
      |<--- booked or refund page ---|                              |
      |                               |<-- signed payment webhook ---|
      |                               | atomic dedupe + decision     |
```

The webhook and return page share the same payment-decision function. They may arrive in any order.
Duplicate events are ignored after the event id is committed, while an invalid signature causes no
database change.

## 2. Your migration (002)

Each table you added, its key columns, and which rule (P2-P7) each unique key protects.

| Table | Primary key / unique keys | Protects against |
| --- | --- | --- |
| `orders` | `hold_id` primary key; `order_id` unique | P2 duplicate checkout order and a second order for one hold |
| `payments` | `payment_id` primary key | P5 deciding each payment once |
| `refunds` | `payment_id` unique; `idempotency_key` unique; gateway refund id unique | P6/P7 no duplicate or over-refund and stable refund retry keys |
| `processed_webhook_events` | `event_id` primary key | P4 duplicate webhook delivery |
| Existing `bookings` | unique confirmed booking per slot | P5 concurrent slot races |

## 3. Five decisions

Five choices you made that the rules did not spell out, and why. For example: what you do when
Kaudi is down during a refund; how you handle a `refund.processed` event you cannot match.

1. A gateway call is retried only for 5xx, timeout or unreachable responses; a 4xx is not retried.
2. A timed-out order call is retried with the hold id as the receipt, allowing Kaudi to return the
   already-created order.
3. Refund rows are committed before a gateway refund call. If Kaudi is down, the requested row stays
   and is retried by a later payment, return or cancellation touch.
4. An unknown payment order and an unknown event type are acknowledged and ignored.
5. The booking UI uses the server's `canCancel` result rather than computing cancellation time in the browser.

## 4. Settlement reconciliation: what to do now

For every outcome other than `MATCHED` in `output/recon-report.csv`: how many lines, the entity ids,
what probably happened, and who should do what.

| Outcome | Lines | Entity ids | Probably | Action and owner |
| --- | --- | --- | --- | --- |
| FEE_MISMATCH | 3 | `pay_JNUFFpA5EEoJbU`, `pay_NR29nVv2MdEr0S`, `pay_uutO9qP2ECqM5x` | Fee, GST or net differs | Finance raises a Kaudi ticket; compare the settlement calculation and correct the shop/gateway record if needed |
| AMOUNT_MISMATCH | 1 | `pay_HE2tttdtSUCxVR` | Settlement gross differs from app capture | Finance raises a Kaudi ticket and confirms whether the customer was charged/refunded correctly |
| DUPLICATE_IN_SETTLEMENT | 1 | `pay_NmUHPIygk4ZYTc` | Payment appears twice in settlement | Finance raises a duplicate settlement ticket and asks Kaudi for reversal of the duplicate |
| IN_TRANSIT | 12 | `pay_7pYygraMa1m3fP`, `pay_FHohCg3H7Cy0nw`, `pay_KdY1rh1Jci2Wz1`, `pay_UhKi3MOY1wpOjP`, `pay_aToG2yrfbkjrex`, `pay_idv49VzgSrL6aT`, `pay_qs1dSaYBDy75D2`, `pay_x0ET9AHTUv5h5S`, `pay_xxJb33OHy3S8mJ`, `pay_y4anzcIrgMWiMx`, `rfnd_7Y3SlVTZEefAPb`, `rfnd_SH21fgGFGo858P` | Settlement date is after 14 December | Finance should take no exception action now and recheck after the expected settlement date |
| MISSING_IN_SETTLEMENT | 3 | `pay_OTzYUALaAodqvZ`, `pay_sKrElkBylfAEOs`, `rfnd_IXnbtOche3a2md` | Deadline passed with no matching line | Finance raises a missing settlement ticket with Kaudi and confirms whether the bank transfer should include the entity |
| NOT_IN_APP | 3 | `pay_abP6pVo4Fg8i0p`, `pay_z64DLfA8H1L76R`, `rfnd_Mv9O0rznMc7PUZ` | Settlement has no app row | Finance must compare against the earlier shop export; add/fix the shop record or ask Kaudi to explain why it settled |

## 5. Desk runbook: "I paid but I have no booking"

Numbered steps the desk follows when a customer says this, using only your app's pages and API
(no database access). Cover: the payment failed; the payment is captured but the webhook has not
arrived; the payment was refunded because the slot was taken.

1. Ask for the booking reference or payment card/UPI reference. Open `/booking.html?ref=...` and check
   whether a confirmed booking appears. Never alter the customer's hold directly.
2. If no booking is found, retry the return URL only if the customer has it. If the payment failed,
   explain that no charge was confirmed and offer a fresh checkout. If the payment status remains
   unknown or Kaudi is unavailable, tell the customer to refresh in one minute and not to pay again.
3. If a booking was captured but another booking owns the slot, or the hold expired while the slot
   was free, use the return page or payment webhook result. A refund-started page means no booking
   reference exists; confirm with the gateway refund view and give the customer the payment/hold id
   for follow-up if needed.

## 6. What you would do next

1. **Automated background reconciliation and alert jobs:** Schedule a daily worker to retry any `requested` refunds that failed while Kaudi Pay was unreachable and alert finance automatically on `FEE_MISMATCH`, `MISSING_IN_SETTLEMENT`, or `NOT_IN_APP` rows.
2. **Encrypted secret management and key rotation:** Move API and webhook secrets out of static config defaults into a managed secrets store (such as AWS Secrets Manager or Vault) with dual-secret webhook verification during key rotation.
3. **Rate limiting, audit logging, and persistent SQLite backups:** Add per-IP rate limiting on checkout/lookup endpoints, structured audit logs for all money-moving actions, and automated point-in-time backups of the SQLite database.
