// Provided tests: the reconciliation rules (docs/reconciliation-rules.md) on the sample files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reconcile } from '../src/recon/reconcile.js';
import { reportCsv, SETTLED_UP_TO } from '../tools/reconcile.js';

const read = (name) => readFileSync(new URL(`../data/recon/${name}`, import.meta.url), 'utf8');
const APP = read('sample-app-payments.csv');
const SETTLE = read('sample-settlements.csv');
const EXPECTED = read('sample-expected-report.csv').replace(/\r\n/g, '\n');

test('R1-R6 the sample report matches the expected report line by line', () => {
  const got = reportCsv(reconcile(APP, SETTLE, { settledUpTo: SETTLED_UP_TO }).lines).split('\n');
  const want = EXPECTED.split('\n');
  for (let i = 0; i < Math.max(got.length, want.length); i += 1) {
    assert.equal(got[i], want[i], `first difference on report line ${i + 1}`);
  }
});

test('R7 the sample totals', () => {
  const { totals } = reconcile(APP, SETTLE, { settledUpTo: SETTLED_UP_TO });
  assert.deepEqual(totals, {
    appPaymentsPaise: 1575700,
    appRefundsPaise: 375100,
    settledGrossPaise: 1146200,
    feePaise: 28384,
    taxPaise: 5108,
    netPaise: 1112708,
    inTransitPaise: 164400,
  });
});

test('R1 files saved with Windows line endings give the same result', () => {
  const crlf = (s) => s.replace(/\r?\n/g, '\r\n');
  const a = reconcile(APP, SETTLE, { settledUpTo: SETTLED_UP_TO });
  const b = reconcile(crlf(APP), crlf(SETTLE), { settledUpTo: SETTLED_UP_TO });
  assert.deepEqual(b, a);
});
