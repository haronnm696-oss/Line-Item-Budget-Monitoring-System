import assert from 'node:assert/strict';
import test from 'node:test';

import { readFileSync } from 'node:fs';
import {
  filterReportMonth, filterReportRows, isReportMonth, ledgerPendingNote, monthKeyOf, MONTH_BOUNDS, REPORT_PERIODS,
  reportMonthLabel, verifiedRows,
} from './reportRows.js';

test('the Monthly financial summary covers one month: picker helpers', () => {
  assert.equal(monthKeyOf('2026-11-30'), '2026-11');
  assert.deepEqual(MONTH_BOUNDS, { min: '2000-01', max: '2100-12' });
  assert.equal(isReportMonth('2026-11'), true);
  assert.equal(isReportMonth('2026-13'), false);
  assert.equal(isReportMonth('1999-12'), false);
  assert.equal(isReportMonth('2101-01'), false);
  assert.equal(isReportMonth(''), false);
  assert.equal(reportMonthLabel('2026-11'), 'November 2026');
  assert.equal(reportMonthLabel('nope'), '');
});

test('the month filter keeps only that month, with the category', () => {
  const rows = [
    { date: '2026-10-31', amount: 1, type: 'MOOE' },
    { date: '2026-11-01', amount: 2, type: 'MOOE' },
    { date: '2026-11-30', amount: 3, type: 'PS' },
    { date: '2026-12-01', amount: 4, type: 'PS' },
    { date: '2025-11-15', amount: 5, type: 'PS' },
  ];
  assert.deepEqual(filterReportMonth(rows, { month: '2026-11', category: 'PS and MOOE' }).map((r) => r.amount), [3, 2]);
  assert.deepEqual(filterReportMonth(rows, { month: '2026-11', category: 'PS only' }).map((r) => r.amount), [3]);
  assert.deepEqual(filterReportMonth(rows, { month: '2026-09', category: 'PS and MOOE' }), []);
  // The other reports keep their period options.
  assert.deepEqual(REPORT_PERIODS, ['All dates', 'Current year', 'Last 90 days']);
});

test('the Reports page: a month picker on the Monthly summary card, default the current month', () => {
  const page = readFileSync(new URL('../pages/Reports.jsx', import.meta.url), 'utf8');
  assert.match(page, /useState\(\(\) => monthKeyOf\(todayInManila\(\)\)\)/);
  assert.match(page, /type="month"/);
  assert.match(page, /min=\{MONTH_BOUNDS\.min\}/);
  assert.match(page, /\{r\.key === 'monthly-summary' && monthField\(true, true\)\}/);
  assert.match(page, /\{r\.key === 'monthly-summary' && monthField\(false\)\}/);
  assert.match(page, /filterReportMonth\(expenseRows, \{ month: summaryMonth, category: selectedCategory \}\)/);
  assert.match(page, /key === 'monthly-summary' \? `Month: \$\{reportMonthLabel\(summaryMonth\)\}` : `Period: \$\{selectedPeriod\}`/);
  // The shared Period select stays for the other reports.
  assert.match(page, /id="report-param-period"/);
});

const rows = [
  { kind: 'expense', date: '2026-10-02', desc: 'Paper', type: 'MOOE', amount: 1000, status: 'Verified' },
  { kind: 'expense', date: '2026-10-05', desc: 'Ink', type: 'MOOE', amount: 500, status: 'Pending' },
  { kind: 'expense', date: '2026-10-06', desc: 'Returned', type: 'MOOE', amount: 300, status: 'Rejected' },
  { kind: 'payroll', date: '2026-10-31', desc: 'Payroll October 2026', type: 'PS', amount: 8800, status: 'Verified' },
  { kind: 'expense', date: '2025-03-01', desc: 'Old', type: 'MOOE', amount: 50, status: 'Verified' },
];

test('the Expense Ledger lists verified expenses and verified payroll only', () => {
  const listed = verifiedRows(rows).map((r) => r.desc);
  assert.deepEqual(listed, ['Paper', 'Payroll October 2026', 'Old']);
  assert.ok(!listed.includes('Ink') && !listed.includes('Returned'));
  assert.deepEqual(verifiedRows(undefined), []);
});

test('the pending note is shown only when records are waiting for verification', () => {
  assert.equal(ledgerPendingNote([]), '');
  assert.equal(ledgerPendingNote(undefined), '');
  assert.equal(
    ledgerPendingNote([{ amount: 500 }, { amount: 30000 }]),
    'Only verified expenses and verified payroll are included. 2 records still pending verification (₱30,500.00) are not counted.',
  );
  assert.equal(
    ledgerPendingNote([{ amount: 1234.5 }]),
    'Only verified expenses and verified payroll are included. 1 record still pending verification (₱1,234.50) is not counted.',
  );
});

test('period and category filters (pending entries are filtered the same way)', () => {
  const today = new Date('2026-11-26T00:00:00Z');
  assert.deepEqual(filterReportRows(rows, { period: 'Current year', category: 'PS and MOOE' }, today).map((r) => r.desc),
    ['Payroll October 2026', 'Returned', 'Ink', 'Paper']);
  assert.deepEqual(filterReportRows(rows, { period: 'All dates', category: 'PS only' }, today).map((r) => r.desc), ['Payroll October 2026']);
  assert.equal(filterReportRows(rows, { period: 'All dates', category: 'MOOE only' }, today).length, 4);
  assert.deepEqual(filterReportRows(null, { period: 'All dates', category: 'PS and MOOE' }), []);
});
