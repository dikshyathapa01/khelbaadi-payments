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
  const appRows = parseCsv(appCsvText);
  const settlementRows = parseCsv(settlementCsvText);

  const rupeesToPaise = (value) => {
    const s = String(value ?? '').trim().replace(/,/g, '');
    const sign = s.startsWith('-') ? -1 : 1;
    const unsigned = s.replace(/^[+-]/, '');
    const [whole = '0', fraction = ''] = unsigned.split('.');
    return sign * (Number(whole || '0') * 100 + Number((fraction + '00').slice(0, 2)));
  };
  const roundHalfUp = (numerator, denominator) =>
    Number.isInteger(numerator / denominator) ? numerator / denominator : Math.floor((numerator + denominator / 2) / denominator);

  const istDate = (utcText) => new Date(Date.parse(utcText) + 330 * 60 * 1000).toISOString().slice(0, 10);
  const addDays = (date, days) => {
    const ms = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
    return new Date(ms).toISOString().slice(0, 10);
  };

  const settlementByEntity = new Map();
  for (const row of settlementRows) {
    const list = settlementByEntity.get(row.entity_id) ?? [];
    list.push(row);
    settlementByEntity.set(row.entity_id, list);
  }

  const appEntities = new Set();
  const appPayments = new Map();
  const appRefunds = new Map();
  let appPaymentsPaise = 0;
  let appRefundsPaise = 0;

  for (const row of appRows) {
    const paymentId = row.payment_id;
    const amount = Number(row.amount_paise);
    appEntities.add(paymentId);
    appPayments.set(paymentId, row);
    appPaymentsPaise += amount;
    if (row.refund_id) {
      appEntities.add(row.refund_id);
      appRefunds.set(row.refund_id, row);
      appRefundsPaise += Number(row.refund_paise);
    }
  }

  let settledGrossPaise = 0;
  let feePaise = 0;
  let taxPaise = 0;
  let netPaise = 0;
  for (const row of settlementRows) {
    settledGrossPaise += rupeesToPaise(row.amount);
    feePaise += rupeesToPaise(row.fee);
    taxPaise += rupeesToPaise(row.tax);
    netPaise += rupeesToPaise(row.net);
  }

  const lines = [];
  let inTransitPaise = 0;

  for (const [entityId, row] of appPayments) {
    const found = settlementByEntity.get(entityId) ?? [];
    const appPaise = Number(row.amount_paise);
    const fee = roundHalfUp(appPaise * 2, 100);
    const tax = roundHalfUp(fee * 18, 100);
    const expectedDate = addDays(istDate(row.captured_at), 2);

    let settledPaise = null;
    let settledFee = null;
    let settledTax = null;
    let outcome;
    if (found.length >= 2) {
      outcome = 'DUPLICATE_IN_SETTLEMENT';
      settledPaise = found.reduce((n, r) => n + rupeesToPaise(r.amount), 0);
      settledFee = found.reduce((n, r) => n + rupeesToPaise(r.fee), 0);
      settledTax = found.reduce((n, r) => n + rupeesToPaise(r.tax), 0);
    } else if (found.length === 1) {
      const r = found[0];
      settledPaise = rupeesToPaise(r.amount);
      settledFee = rupeesToPaise(r.fee);
      settledTax = rupeesToPaise(r.tax);
      const settledNet = rupeesToPaise(r.net);
      if (settledPaise !== appPaise) outcome = 'AMOUNT_MISMATCH';
      else if (settledFee !== fee || settledTax !== tax || settledNet !== appPaise - fee - tax) outcome = 'FEE_MISMATCH';
      else outcome = 'MATCHED';
    } else if (expectedDate > settledUpTo) {
      outcome = 'IN_TRANSIT';
      inTransitPaise += appPaise;
    } else {
      outcome = 'MISSING_IN_SETTLEMENT';
    }

    lines.push({
      entity_id: entityId,
      kind: 'payment',
      payment_id: entityId,
      outcome,
      app_paise: appPaise,
      settled_paise: settledPaise,
      fee_paise: settledFee,
      tax_paise: settledTax,
      expected_fee_paise: fee,
      expected_tax_paise: tax,
      expected_settle_date: expectedDate,
    });
  }

  for (const [entityId, row] of appRefunds) {
    const found = settlementByEntity.get(entityId) ?? [];
    const appPaise = Number(row.refund_paise);
    const expectedDate = addDays(istDate(row.refunded_at), 2);
    let settledPaise = null;
    let settledFee = null;
    let settledTax = null;
    let outcome;
    if (found.length >= 2) {
      outcome = 'DUPLICATE_IN_SETTLEMENT';
      settledPaise = found.reduce((n, r) => n + rupeesToPaise(r.amount), 0);
      settledFee = found.reduce((n, r) => n + rupeesToPaise(r.fee), 0);
      settledTax = found.reduce((n, r) => n + rupeesToPaise(r.tax), 0);
    } else if (found.length === 1) {
      const r = found[0];
      settledPaise = rupeesToPaise(r.amount);
      settledFee = rupeesToPaise(r.fee);
      settledTax = rupeesToPaise(r.tax);
      const settledNet = rupeesToPaise(r.net);
      if (settledPaise !== -appPaise) outcome = 'AMOUNT_MISMATCH';
      else if (settledFee !== 0 || settledTax !== 0 || settledNet !== -appPaise) outcome = 'FEE_MISMATCH';
      else outcome = 'MATCHED';
    } else if (expectedDate > settledUpTo) {
      outcome = 'IN_TRANSIT';
      inTransitPaise -= appPaise;
    } else {
      outcome = 'MISSING_IN_SETTLEMENT';
    }

    lines.push({
      entity_id: entityId,
      kind: 'refund',
      payment_id: row.payment_id,
      outcome,
      app_paise: appPaise,
      settled_paise: settledPaise,
      fee_paise: settledFee,
      tax_paise: settledTax,
      expected_fee_paise: 0,
      expected_tax_paise: 0,
      expected_settle_date: expectedDate,
    });
  }

  for (const [entityId, found] of settlementByEntity) {
    if (appEntities.has(entityId)) continue;
    const kind = found[0].type === 'refund' ? 'refund' : 'payment';
    const amount = found.reduce((n, r) => n + rupeesToPaise(r.amount), 0);
    const fee = found.reduce((n, r) => n + rupeesToPaise(r.fee), 0);
    const tax = found.reduce((n, r) => n + rupeesToPaise(r.tax), 0);
    lines.push({
      entity_id: entityId,
      kind,
      payment_id: kind === 'refund' ? found[0].payment_id : entityId,
      outcome: 'NOT_IN_APP',
      app_paise: null,
      settled_paise: amount,
      fee_paise: fee,
      tax_paise: tax,
      expected_fee_paise: null,
      expected_tax_paise: null,
      expected_settle_date: null,
    });
  }

  const paymentLines = lines.filter((l) => l.kind === 'payment');
  const refundLines = lines.filter((l) => l.kind === 'refund');
  const byEntity = (a, b) => a.entity_id < b.entity_id ? -1 : a.entity_id > b.entity_id ? 1 : 0;
  const sorted = [...paymentLines.sort(byEntity), ...refundLines.sort(byEntity)];

  return {
    lines: sorted,
    totals: {
      appPaymentsPaise,
      appRefundsPaise,
      settledGrossPaise,
      feePaise,
      taxPaise,
      netPaise,
      inTransitPaise,
    },
  };
}
