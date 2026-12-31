# Settlement reconciliation - the rules (R1-R7)

From 30 November to 13 December 2026 Khelbaadi ran a **pilot** of online payments at the Vijay Nagar
venue, with an earlier, simpler version of the shop. Kaudi Pay (fictional) pays the money it collects
into Khelbaadi's bank account two days later, minus its fee, and sends a **settlement report**.

The owner's question: "Did we receive every rupee we should have, and nothing we should not have?"
You answer it by **reconciling** the shop's records against Kaudi's report, line by line, with
`src/recon/reconcile.js`. `npm run reconcile` runs it on the pilot files; `npm run reconcile -- --sample`
runs it on the small sample, whose correct report is `data/recon/sample-expected-report.csv`.

## R1 The two files

`data/recon/app-payments.csv`: one row per **captured** payment the shop recorded.

| Column | Meaning |
| --- | --- |
| `payment_id`, `order_id` | Kaudi ids |
| `booking_ref` | The booking it made; empty if the payment was refunded because the slot was taken |
| `slot_id` | The slot that was paid for |
| `captured_at` | When the payment was captured, in **UTC** (`2026-12-12T19:10:00Z`) |
| `amount_paise` | The amount, in **paise** |
| `refund_id`, `refund_paise`, `refunded_at` | The refund the shop made for this payment (UTC); empty if none |

`data/recon/kaudi-settlements.csv`: one row per line of Kaudi's settlement report.

| Column | Meaning |
| --- | --- |
| `settlement_id`, `settled_on` | The bank transfer the line was part of, and its date (India) |
| `type` | `payment` or `refund` |
| `entity_id` | The payment id (`pay_...`) or the refund id (`rfnd_...`) |
| `payment_id`, `order_id` | The payment the line belongs to (for a refund: the payment refunded) |
| `amount`, `fee`, `tax`, `net` | In **rupees** with 2 decimals; 1,000 and more are written with a comma (`"1,600.00"`); refunds are **negative** |

Read money exactly: turn every amount into whole paise before you compare or add anything.
The files may come with Windows (CRLF) line endings.

## R2 Dates

- Every date in these rules is a date **in India** (IST, UTC+05:30). A payment captured at
  `2026-12-12T19:10:00Z` was captured on **13 December** in India.
- Kaudi settles a payment captured on India date D on **D + 2**. A refund made on India date D is
  taken back on **D + 2** as well. This is the line's `expected_settle_date`.
- The report covers settlements **up to and including 2026-12-14** (`settledUpTo`).

## R3 Fees

- For each payment Kaudi keeps a fee of **2%** of the amount, and **18% GST** on that fee.
- Both are rounded to whole paise, **half up**: `fee = round(amount x 2 / 100)`, `tax = round(fee x 18 / 100)`.
  Example: ₹744.00 = 74400 paise, fee 1488 paise, tax 267.84 -> **268** paise.
- `net` must be `amount - fee - tax`.
- Refund lines carry **no** fee and no tax (`0.00`), and `net` = `amount`. Kaudi does not return the fee
  it kept on a refunded payment.

## R4 What to compare

Make one report line for:

1. every payment in the app file (kind `payment`, entity = the payment id);
2. every refund in the app file (kind `refund`, entity = the refund id);
3. every entity id in the settlement file that is not covered by 1 or 2 (kind = its `type`).

Find the settlement lines whose `entity_id` is that entity. Compare a payment with `amount`, and a
refund with **minus** the refund amount (refund lines are negative).

## R5 Outcomes (take the first that applies)

For entities in the app file:

| # | Settlement lines found | Outcome |
| --- | --- | --- |
| 1 | 2 or more | `DUPLICATE_IN_SETTLEMENT` |
| 2 | 1, amount differs | `AMOUNT_MISMATCH` |
| 3 | 1, amount right, fee, tax or net not as R3 says | `FEE_MISMATCH` |
| 4 | 1, everything right | `MATCHED` |
| 5 | none, `expected_settle_date` after `settledUpTo` | `IN_TRANSIT` (not a problem yet) |
| 6 | none, `expected_settle_date` on or before `settledUpTo` | `MISSING_IN_SETTLEMENT` |

For entities only in the settlement file: `NOT_IN_APP`.

## R6 The report

`reconcile(appCsvText, settlementCsvText, { settledUpTo })` returns `{ lines, totals }`. Each line has
these fields (the runner writes them as `output/recon-report.csv` in this column order):

| Field | Value |
| --- | --- |
| `entity_id`, `kind`, `payment_id`, `outcome` | as above (`payment_id`: for a refund, the payment it refunds) |
| `app_paise` | the app's amount (payment amount, or refund amount as a **positive** number); `null` for `NOT_IN_APP` |
| `settled_paise`, `fee_paise`, `tax_paise` | the **sum** over the settlement lines found, in paise (refunds negative); `null` if none |
| `expected_fee_paise`, `expected_tax_paise` | R3 for app payments, `0` and `0` for app refunds; `null` for `NOT_IN_APP` |
| `expected_settle_date` | R2 for app entities (`YYYY-MM-DD`); `null` for `NOT_IN_APP` |

Order the lines: all `payment` lines first, then all `refund` lines; within each kind by `entity_id`,
comparing character codes (`"Z" < "a"`; this is what `<` does on strings in JavaScript).

## R7 Totals (whole paise)

| Field | Sum of |
| --- | --- |
| `appPaymentsPaise` | `amount_paise` of every app row |
| `appRefundsPaise` | `refund_paise` of every app row that has a refund |
| `settledGrossPaise`, `feePaise`, `taxPaise`, `netPaise` | `amount`, `fee`, `tax`, `net` of **every** settlement line (duplicates included) |
| `inTransitPaise` | `app_paise` of `IN_TRANSIT` payments **minus** `app_paise` of `IN_TRANSIT` refunds |

## After the numbers

A report is only useful if someone acts on it. In `PAYMENTS-NOTES.md`, for every outcome other than
`MATCHED`, write who should do what (raise a ticket with Kaudi, refund or book a customer, fix the
shop), with the entity ids. Do not change the input files to make lines match.
