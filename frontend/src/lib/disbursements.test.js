import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DISBURSEMENT_TABS, QUARTERS, batchLink, daysSince, disbursementQuery, filterLabel, hasPeople,
  listTotal, payeeText, readFilters, routingKind, routingWhere,
} from './disbursements.js';
import { PAGE_SIZE } from './pagination.js';

// No JSX renderer is set up for node:test, so the view is checked by source.
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const view = source('../components/disbursements/DisbursementsView.jsx');

test('filters: year 2000–2100, month 1–12 or quarter 1–4; a quarter wins over a month', () => {
  assert.deepEqual(readFilters({ year: '2026', month: '3' }), { year: 2026, month: 3, quarter: null });
  assert.deepEqual(readFilters({ year: 2026, month: 3, quarter: 4 }), { year: 2026, month: null, quarter: 4 });
  assert.deepEqual(readFilters({ year: '1999', month: '13', quarter: '5' }), { year: null, month: null, quarter: null });
  assert.deepEqual(readFilters({ year: '2026.5', month: 'x' }), { year: null, month: null, quarter: null });
  assert.deepEqual(readFilters(), { year: null, month: null, quarter: null });
  assert.equal(QUARTERS.length, 4);
});

test('the API query carries only the valid filters', () => {
  assert.equal(disbursementQuery({}), '');
  assert.equal(disbursementQuery({ year: 2026 }), '?year=2026');
  assert.equal(disbursementQuery({ year: 2026, month: 3 }), '?year=2026&month=3');
  assert.equal(disbursementQuery({ year: 2026, month: 3, quarter: 4 }), '?year=2026&quarter=4');
  assert.equal(disbursementQuery({ quarter: 4 }), '?quarter=4');
});

test('the filter label reads like a period', () => {
  assert.equal(filterLabel({}), 'All dates');
  assert.equal(filterLabel({ year: 2026 }), '2026');
  assert.equal(filterLabel({ year: 2026, month: 3 }), 'March 2026');
  assert.equal(filterLabel({ year: 2026, quarter: 4 }), 'October–December 2026');
  assert.equal(filterLabel({ quarter: 1 }), 'January–March');
});

test('the total of the filtered list is summed to the centavo', () => {
  assert.equal(listTotal([{ amount: 0.1 }, { amount: 0.2 }]), 0.3);
  assert.equal(listTotal([{ amount: '1234.55' }, { amount: 765.45 }, { amount: null }]), 2000);
  assert.equal(listTotal([]), 0);
  assert.equal(listTotal(null), 0);
});

test('payroll names show when the server sends them; a Researcher sees only the combined payee', () => {
  const leader = { kind: 'payroll', payee: 'Personnel per payroll PAY-2026-10', people: ['Ana Cruz', 'Ben Lim'] };
  assert.equal(payeeText(leader), '2 people');
  assert.equal(hasPeople(leader), true);
  assert.equal(payeeText({ ...leader, people: ['Ana Cruz'] }), 'Ana Cruz');
  assert.equal(hasPeople({ ...leader, people: ['Ana Cruz'] }), false);
  // Researcher: no people key at all.
  const researcher = { kind: 'payroll', payee: 'Personnel per payroll PAY-2026-10' };
  assert.equal(payeeText(researcher), 'Personnel per payroll PAY-2026-10');
  assert.equal(hasPeople(researcher), false);
  // Purchase requests and older expenses use their payee.
  assert.equal(payeeText({ kind: 'purchase_request', payee: 'ILPI', people: ['x'] }), 'ILPI');
  assert.equal(payeeText({ kind: 'expense' }), '—');
});

test('a payroll row opens its batch only for the Research Assistant and Finance/Admin', () => {
  const row = { kind: 'payroll', payroll_batch_id: 9 };
  assert.equal(batchLink(row, 'RA', 4), '/payroll?project=4&open=payroll-9');
  assert.equal(batchLink(row, 'FIN', 4), '/payroll?project=4&open=payroll-9');
  // The Project Leader reads the Research Assistant's Payroll page.
  assert.equal(batchLink(row, 'PL', 4), '/payroll?project=4&open=payroll-9');
  for (const role of ['RES', 'PRG']) assert.equal(batchLink(row, role, 4), null, role);
  assert.equal(batchLink({ kind: 'purchase_request', payroll_batch_id: 9 }, 'RA', 4), null);
});

test('In routing: the current office and the day it received the record', () => {
  assert.deepEqual(
    routingWhere({ current_office_label: 'Budget Office', current_received_at: '2026-12-03' }),
    { office: 'Budget Office', since: '2026-12-03', waitingFirst: false },
  );
  assert.deepEqual(routingWhere({ current_office_label: null, current_received_at: '2026-12-03' }), { office: 'Not yet at an office', since: null, waitingFirst: true });
  assert.equal(daysSince('2026-12-03', new Date(2026, 11, 10)), 7);
  assert.equal(daysSince('2026-12-12', new Date(2026, 11, 10)), 0);
  assert.equal(daysSince(null), null);
  assert.equal(daysSince('12/03/2026'), null);
  assert.equal(routingKind({ kind: 'payroll' }), 'Payroll');
  assert.equal(routingKind({ kind: 'purchase_request' }), 'Purchase request');
});

test('the view: two tabs, the plan columns, the footer total, 10 rows a page, read only', () => {
  assert.deepEqual(DISBURSEMENT_TABS.map(([, label]) => label), ['Disbursements', 'In routing']);
  assert.equal(PAGE_SIZE, 10);
  assert.match(view, /pageSlice\(rows, currentPage, PAGE_SIZE\)/);
  for (const column of ['Date issued', 'Check no.', 'Payee', 'Purpose', 'Line item', 'Amount', 'Prepared by']) {
    assert.match(view, new RegExp(`>${column.replace('.', '\\.')}<`), column);
  }
  // The footer total is the server's total of the filtered list (ProjectFinancialService figures).
  // `scope`: the dates (filterLabel), with the project on the Program Leader's list.
  // "Total (all n · scope)": every filtered row, not only the page shown.
  assert.match(view, /<tfoot>[\s\S]*?Total \(all \{rows\.length\} · \{scope\}\)[\s\S]*?peso\(meta\?\.amount \?\? 0\)/);
  assert.match(view, /: filterLabel\(filters\);/);
  assert.match(view, /<Pagination\b/);
  assert.match(view, /ENDPOINTS\.disbursements\(/);
  assert.match(view, /ENDPOINTS\.projectRouting\(/);
  assert.doesNotMatch(view, /apiWrite/);
});
