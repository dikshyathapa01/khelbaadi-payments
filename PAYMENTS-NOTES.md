# Payment notes

Write in plain English for the owner of Khelbaadi Turfs (fictional) and the next developer. Short
sentences and tables are fine. Never paste keys, secrets or full phone numbers here.

## 1. How a payment flows

A Mermaid sequence diagram (GitHub draws it for you) of: hold, checkout, paying on Kaudi, the
return page and the webhook, including what happens when the webhook comes first.

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Khelbaadi shop
  participant K as Kaudi Pay (sandbox)
  B->>S: POST /api/holds
  Note over B,K: replace this with your full diagram
```

## 2. Your migration (002)

Each table you added, its key columns, and which rule (P2-P7) each unique key protects.

| Table | Primary key / unique keys | Protects against |
| --- | --- | --- |
|  |  |  |

## 3. Five decisions

Five choices you made that the rules did not spell out, and why. For example: what you do when
Kaudi is down during a refund; how you handle a `refund.processed` event you cannot match.

1.
2.
3.
4.
5.

## 4. Settlement reconciliation: what to do now

For every outcome other than `MATCHED` in `output/recon-report.csv`: how many lines, the entity ids,
what probably happened, and who should do what.

| Outcome | Lines | Entity ids | Probably | Action and owner |
| --- | --- | --- | --- | --- |
| FEE_MISMATCH |  |  |  |  |
| AMOUNT_MISMATCH |  |  |  |  |
| DUPLICATE_IN_SETTLEMENT |  |  |  |  |
| IN_TRANSIT |  |  |  |  |
| MISSING_IN_SETTLEMENT |  |  |  |  |
| NOT_IN_APP |  |  |  |  |

## 5. Desk runbook: "I paid but I have no booking"

Numbered steps the desk follows when a customer says this, using only your app's pages and API
(no database access). Cover: the payment failed; the payment is captured but the webhook has not
arrived; the payment was refunded because the slot was taken.

1.
2.
3.

## 6. What you would do next

Two or three things you would add before real customers pay real money.
