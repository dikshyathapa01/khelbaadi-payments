// Settlement reconciliation runner. DO NOT CHANGE THIS FILE: the reviewer checks it is the same as in the kit.
//
//   npm run reconcile                the pilot files  -> output/recon-report.csv and output/recon-summary.txt
//   npm run reconcile -- --sample    the sample files -> output/recon-sample-report.csv and output/recon-sample-summary.txt
//
// It reads the two CSV files, calls reconcile() from src/recon/reconcile.js (yours), checks the shape
// of what comes back, and writes the report and the summary. Rules: docs/reconciliation-rules.md.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reconcile } from '../src/recon/reconcile.js';

export const SETTLED_UP_TO = '2026-12-14';
export const OUTCOMES = ['MATCHED', 'FEE_MISMATCH', 'AMOUNT_MISMATCH', 'DUPLICATE_IN_SETTLEMENT', 'IN_TRANSIT', 'MISSING_IN_SETTLEMENT', 'NOT_IN_APP'];
export const REPORT_COLUMNS = ['entity_id', 'kind', 'payment_id', 'outcome', 'app_paise', 'settled_paise', 'fee_paise',
  'tax_paise', 'expected_fee_paise', 'expected_tax_paise', 'expected_settle_date'];
const TOTALS = ['appPaymentsPaise', 'appRefundsPaise', 'settledGrossPaise', 'feePaise', 'taxPaise', 'netPaise', 'inTransitPaise'];

const group = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
/** -123456 -> '-₹1,234.56'. Always two decimals. */
export function money2(paise) {
  const abs = Math.abs(paise);
  return `${paise < 0 ? '-' : ''}₹${group.format(Math.floor(abs / 100))}.${String(abs % 100).padStart(2, '0')}`;
}

export function summaryText(lines, totals) {
  const counts = Object.fromEntries(OUTCOMES.map((o) => [o, 0]));
  for (const l of lines) counts[l.outcome] += 1;
  return [
    'Khelbaadi settlement reconciliation - Kaudi Pay (fictional)',
    `settlements up to ${SETTLED_UP_TO}`,
    `report lines ${lines.length}`,
    ...OUTCOMES.map((o) => `${o} ${counts[o]}`),
    `payments in app ${money2(totals.appPaymentsPaise)}`,
    `refunds in app ${money2(totals.appRefundsPaise)}`,
    `settled gross ${money2(totals.settledGrossPaise)}`,
    `fees ${money2(totals.feePaise)}`,
    `GST on fees ${money2(totals.taxPaise)}`,
    `net settled ${money2(totals.netPaise)}`,
    `in transit ${money2(totals.inTransitPaise)}`,
  ].join('\n') + '\n';
}

export function reportCsv(lines) {
  const cell = (v) => (v === null || v === undefined ? '' : String(v));
  return [REPORT_COLUMNS.join(','), ...lines.map((l) => REPORT_COLUMNS.map((c) => cell(l[c])).join(','))].join('\n') + '\n';
}

function checkShape(result) {
  if (!result || !Array.isArray(result.lines) || typeof result.totals !== 'object') {
    throw new Error('reconcile() must return { lines: [...], totals: {...} }');
  }
  for (const [i, l] of result.lines.entries()) {
    for (const c of REPORT_COLUMNS) if (!(c in l)) throw new Error(`line ${i + 1} has no "${c}" (use null for an empty cell)`);
    if (!OUTCOMES.includes(l.outcome)) throw new Error(`line ${i + 1} has an unknown outcome "${l.outcome}"`);
    if (l.kind !== 'payment' && l.kind !== 'refund') throw new Error(`line ${i + 1} has kind "${l.kind}"`);
  }
  for (const t of TOTALS) if (!Number.isInteger(result.totals[t])) throw new Error(`totals.${t} must be a whole number of paise`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sample = process.argv.includes('--sample');
  const app = sample ? 'data/recon/sample-app-payments.csv' : 'data/recon/app-payments.csv';
  const settlements = sample ? 'data/recon/sample-settlements.csv' : 'data/recon/kaudi-settlements.csv';
  const result = reconcile(readFileSync(app, 'utf8'), readFileSync(settlements, 'utf8'), { settledUpTo: SETTLED_UP_TO });
  checkShape(result);
  mkdirSync('output', { recursive: true });
  const base = sample ? 'output/recon-sample' : 'output/recon';
  writeFileSync(`${base}-report.csv`, reportCsv(result.lines));
  const summary = summaryText(result.lines, result.totals);
  writeFileSync(`${base}-summary.txt`, summary);
  process.stdout.write(summary);
  console.log(`\nWrote ${base}-report.csv and ${base}-summary.txt`);
}
