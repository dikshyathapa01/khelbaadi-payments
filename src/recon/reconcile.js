// Settlement reconciliation: the shop's payments against Kaudi Pay's (fictional) settlement report.
// Rules R1-R7 in docs/reconciliation-rules.md. YOUR WORK.
//
// tools/reconcile.js (do not change it) calls:
//   reconcile(appCsvText, settlementCsvText, { settledUpTo: '2026-12-14' })
// and expects { lines, totals }:
//   lines:  one object per report line with exactly these fields (use null for an empty cell):
//           entity_id, kind ('payment' | 'refund'), payment_id, outcome, app_paise, settled_paise,
//           fee_paise, tax_paise, expected_fee_paise, expected_tax_paise, expected_settle_date
//           in the order R6 describes;
//   totals: { appPaymentsPaise, appRefundsPaise, settledGrossPaise, feePaise, taxPaise, netPaise,
//             inTransitPaise }, all whole numbers of paise (R7).
//
// parseCsv (src/csv.js) already reads quoted fields such as "1,600.00" and CRLF line endings.
// Check yourself with: npm run reconcile -- --sample   and   node --test test/recon-sample.test.js
import { parseCsv } from '../csv.js';

export function reconcile(appCsvText, settlementCsvText, { settledUpTo }) {
  throw new Error('reconcile() is not written yet');
}
