import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forNewRequest, lastStepDate, newRequestHint, routingDateError, routingStepUrl, routingUrl, timelineRows } from './routing.js';

const route = [
  { office: 'OVCRED', office_label: 'OVCRED' },
  { office: 'BUDGET', office_label: 'Budget Office' },
  { office: 'ACCOUNTING', office_label: 'Accounting Office' },
  { office: 'CASHIER', office_label: 'Cashier' },
];

test('routing actions go to the record type\'s own route', () => {
  assert.equal(routingUrl('purchase_request', 7, 'routing-steps'), '/api/purchase-requests/7/routing-steps');
  assert.equal(routingUrl('payroll', 3, 'issue-check'), '/api/payroll-batches/3/issue-check');
  assert.equal(routingUrl('payroll', 3, 'cancel'), '/api/payroll-batches/3/cancel');
  assert.equal(routingStepUrl(12), '/api/routing-steps/12');
  assert.throws(() => routingUrl('expense', 1, 'cancel'));
});

test('the timeline marks received offices, the one that has it, the next and the check', () => {
  const rows = timelineRows({
    workflow_status: 'routing', route, current_office: 'BUDGET', next_office: 'ACCOUNTING',
    steps: [
      { office: 'OVCRED', received_at: '2026-11-02', remarks: null, recorded_by: 'Ana' },
      { office: 'BUDGET', received_at: '2026-11-04', remarks: 'Signed', recorded_by: 'Ana' },
    ],
  });
  assert.deepEqual(rows.map((row) => [row.key, row.state, row.icon, row.date]), [
    ['OVCRED', 'done', '✓', '2026-11-02'],
    ['BUDGET', 'current', '◉', '2026-11-04'],
    ['ACCOUNTING', 'next', '→', null],
    ['CASHIER', 'upcoming', '○', null],
    ['CHECK', 'upcoming', '○', null],
  ]);
  // Status is text too, never the icon alone.
  assert.deepEqual(rows.map((row) => row.stateLabel), ['Received', 'Has it now', 'Next', 'Not yet', 'Not yet']);
  assert.equal(rows[1].remarks, 'Signed');
});

test('a draft shows the first office as next; a paid record shows every office and the check done', () => {
  const draft = timelineRows({ workflow_status: 'draft', route, current_office: null, next_office: 'OVCRED', steps: [] });
  assert.equal(draft[0].state, 'next');
  const paid = timelineRows({
    workflow_status: 'paid', route, current_office: 'CASHIER', next_office: null, check_no: 'CHK-1', date_issued: '2026-11-09', issued_by: 'Ana',
    steps: route.map((office, index) => ({ office: office.office, received_at: `2026-11-0${index + 2}` })),
  });
  assert.ok(paid.every((row) => row.state === 'done'));
  assert.deepEqual([paid[4].stateLabel, paid[4].date, paid[4].recordedBy], ['Check CHK-1', '2026-11-09', 'Ana']);
  assert.deepEqual(timelineRows(null), []);
});

test('a cancelled record shows the offices it reached as received, none holding it', () => {
  const rows = timelineRows({
    workflow_status: 'cancelled', route, current_office: 'BUDGET', next_office: null,
    steps: [{ office: 'OVCRED', received_at: '2026-11-02' }, { office: 'BUDGET', received_at: '2026-11-03' }],
  });
  assert.deepEqual(rows.map((row) => row.state), ['done', 'done', 'upcoming', 'upcoming', 'upcoming']);
});

test('a step date is required, within 2000–2100, not in the future and not before the last office', () => {
  const today = '2026-11-10';
  assert.equal(routingDateError('', { today, label: 'the date received' }), 'Enter the date received.');
  assert.equal(routingDateError('222222-01-01', { today }), 'Enter a date between 2000 and 2100.');
  assert.equal(routingDateError('2026-11-11', { today }), 'The date cannot be in the future.');
  assert.equal(routingDateError('2026-11-01', { today, after: '2026-11-03' }), 'The date cannot be before the previous office received it (2026-11-03).');
  assert.equal(routingDateError('2026-11-03', { today, after: '2026-11-03' }), null);
  assert.equal(lastStepDate({ steps: [{ received_at: '2026-11-01' }, { received_at: '2026-11-03' }] }), '2026-11-03');
  assert.equal(lastStepDate({ steps: [] }), null);
});

test('the new purchase request hint shows what is left and what is in routing', () => {
  assert.equal(newRequestHint(12000, 3500), 'Available for a new purchase request: ₱12,000.00 (₱3,500.00 in routing)');
  assert.equal(newRequestHint(12000, 0), 'Available for a new purchase request: ₱12,000.00');
  const line = { available: 9000, sources: { funder: { available: 9000, available_for_new: 6000, in_routing: 3000 } } };
  assert.deepEqual(forNewRequest(line, 'funder'), { available: 6000, inRouting: 3000 });
  assert.deepEqual(forNewRequest({ available: 500 }, 'funder'), { available: 500, inRouting: 0 });
});
