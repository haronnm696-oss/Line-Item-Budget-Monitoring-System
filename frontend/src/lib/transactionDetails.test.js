import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DASH, detailFields, fundedBy, purchaseRequestText, trailSteps, transactionEyebrow,
} from './transactionDetails.js';
import {
  DESCRIPTION_HINT, DESCRIPTION_MIN, DESCRIPTION_PLACEHOLDER, REFERENCE_HINT, descriptionError, payeeError,
} from './expenseForm.js';

// No JSX renderer is set up for node:test, so the components are checked by source.
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const page = source('../pages/leader/Transactions.jsx');
const form = source('../components/leader/RecordExpenseDialog.jsx');

const labels = { funder: 'DOST', implementing_agency: 'MSU' };
const person = (name, role) => ({ id: 1, name, role });

const expense = {
  kind: 'expense',
  id: 42,
  date: '2026-11-10',
  expense_date: '2026-11-10',
  description: 'Electricity bill for the field station, November 2026',
  payee: 'ILPI',
  reference_no: 'OR-1001',
  line_item: 'Utilities',
  category: 'MOOE',
  amount: 2500,
  funding_source: 'funder',
  purchase_request: { id: 7, pr_no: 'PR-2026-11-004', reference: 'PR-2026-11-004', purpose: 'Power for the field station' },
  trail: [
    { step: 'returned', by: person('Leo Santos', 'Project Leader'), at: '2026-11-11T01:00:00+00:00', reason: 'Attach the OR.' },
    { step: 'submitted', by: person('Ana Cruz', 'Research Assistant'), at: '2026-11-12T02:30:00+00:00' },
    { step: 'approved', by: person('Leo Santos', 'Project Leader'), at: '2026-11-12T05:00:00+00:00', note: null },
    { step: 'verified', by: person('Fe Reyes', 'Finance/Admin Staff'), at: '2026-11-13T03:15:00+00:00' },
  ],
};

test('the header names the expense EXP-<id> and its date, and where the money came from', () => {
  assert.equal(transactionEyebrow(expense), 'Expense EXP-42 · Nov 10, 2026');
  assert.equal(fundedBy(expense, labels), 'DOST');
  assert.equal(fundedBy({ ...expense, funding_source: 'implementing_agency' }, labels), 'MSU counterpart');
  assert.equal(fundedBy({ kind: 'payroll' }, labels), null);
  assert.match(transactionEyebrow({ kind: 'payroll', reference_no: 'PAY-2026-10', date: '2026-10-31' }), /^Payroll PAY-2026-10 · Oct 31, 2026$/);
});

test('the details grid lists line item, payee, OR / voucher no., date, source and purchase request, "—" when empty', () => {
  assert.deepEqual(detailFields(expense, labels), [
    ['Line item', 'MOOE · Utilities'],
    ['Payee', 'ILPI'],
    ['OR / voucher no.', 'OR-1001'],
    ['Expense date', 'Nov 10, 2026'],
    ['Funded by', 'DOST'],
    ['Purchase request', 'PR-2026-11-004 · Power for the field station'],
  ]);
  const bare = detailFields({ ...expense, payee: null, reference_no: '  ', purchase_request: null }, labels);
  assert.deepEqual(bare.filter(([label]) => ['Payee', 'OR / voucher no.', 'Purchase request'].includes(label)).map(([, v]) => v), [DASH, DASH, DASH]);
  assert.equal(purchaseRequestText({ id: 9, pr_no: null, purpose: 'Glassware' }), 'PR-9 · Glassware');
});

test('the trail lists returns, recorded and submitted, approved and verified with name, role, date and time', () => {
  const steps = trailSteps(expense);
  assert.deepEqual(steps.map((s) => s.label), ['Returned by', 'Recorded and submitted by', 'Approved by', 'Verified by']);
  assert.equal(steps[0].who, 'Leo Santos (Project Leader)');
  assert.equal(steps[0].reason, 'Attach the OR.');
  assert.equal(steps[1].who, 'Ana Cruz (Research Assistant)');
  assert.equal(steps[3].who, 'Fe Reyes (Finance/Admin Staff)');
  assert.match(steps[1].when, /Nov 12, 2026.*10:30/);
  steps.forEach((s) => assert.ok(s.icon, 'status is text plus icon'));
});

test("a Project Leader's own expense says it went straight to Finance; a step not on record shows —", () => {
  const steps = trailSteps({
    ...expense,
    trail: [
      { step: 'submitted', by: person('Leo Santos', 'Project Leader'), at: null },
      { step: 'approved', by: null, at: null, note: 'Recorded by the Project Leader; sent straight to Finance' },
      { step: 'verified', by: null, at: null },
    ],
  });
  assert.equal(steps[0].when, DASH);
  assert.equal(steps[1].note, 'Recorded by the Project Leader; sent straight to Finance');
  assert.equal(steps[2].who, DASH);
});

test('payroll shows period, personnel count, line item and the prepared / approved / verified trail', () => {
  const payroll = {
    kind: 'payroll', id: 'payroll-3-5', period: 'October 2026', people: 2, line_item: 'Honoraria', category: 'PS', reference_no: 'PAY-2026-10',
    trail: [
      { step: 'submitted', by: person('Ana Cruz', 'Research Assistant'), at: '2026-11-01T00:00:00+00:00' },
      { step: 'approved', by: person('Leo Santos', 'Project Leader'), at: '2026-11-02T00:00:00+00:00' },
      { step: 'verified', by: person('Fe Reyes', 'Finance/Admin Staff'), at: '2026-11-03T00:00:00+00:00' },
    ],
  };
  assert.deepEqual(detailFields(payroll, labels), [
    ['Period', 'October 2026'], ['Personnel', '2 people'], ['Line item', 'PS · Honoraria'], ['Reference', 'PAY-2026-10'],
  ]);
  assert.deepEqual(trailSteps(payroll).map((s) => s.label), ['Prepared and submitted by', 'Approved by', 'Verified by']);
});

test('the Transactions dialog shows the details grid, the approval trail and the documents', () => {
  assert.match(page, /eyebrow=\{transactionEyebrow\(docsFor\)\}/);
  assert.match(page, /chips=\{<ProgramPill value="Verified" \/>\}/);
  assert.match(page, /amountCaption=\{fundedBy\(docsFor, labels\)/);
  assert.match(page, /detailFields\(docsFor, labels\)\.map/);
  assert.match(page, />Approval trail<\/h3>/);
  assert.match(page, /trailSteps\(docsFor\)\.map/);
  assert.match(page, /step\.reason && <div className="tx-trail-reason">/);
  assert.match(page, /<DocumentList type="expense" id=\{docsFor\.id\} \/>/);
  // Every row opens it, payroll included; Researchers never get payroll files.
  assert.match(page, /className="ld-link tx-open" onClick=\{\(\) => setDocsFor\(row\)\}/);
  assert.match(page, /readOnly\s*\?\s*<p className="ld-muted">Payroll files are not shown to Researchers\.<\/p>/);
});

test('Record expense: description says what it is for (10+ characters), payee is required, OR / voucher no. has a hint', () => {
  assert.equal(DESCRIPTION_MIN, 10);
  assert.match(form, />Description \(what it is for\)<\/FormLabel>/);
  assert.match(form, /placeholder=\{DESCRIPTION_PLACEHOLDER\}/);
  assert.equal(DESCRIPTION_PLACEHOLDER, 'Electricity bill for the field station, November 2026');
  assert.equal(DESCRIPTION_HINT, 'Say what was paid for, where, and for which period.');
  assert.match(form, /<FormHint id="ld-exp-desc-hint">\{DESCRIPTION_HINT\}<\/FormHint>/);
  assert.match(form, /<FormLabel htmlFor="ld-exp-payee" required=\{payeeNeeded\} optional=\{!payeeNeeded\}>Payee<\/FormLabel>/);
  assert.match(form, /<FormLabel htmlFor="ld-exp-ref" optional>OR \/ voucher no\.<\/FormLabel>/);
  assert.equal(REFERENCE_HINT, 'Official receipt or voucher number.');
  assert.match(form, /<FormHint id="ld-exp-ref-hint">\{REFERENCE_HINT\}<\/FormHint>/);
  assert.match(form, /descriptionError\(form\.description, editing \? expense\.edit\?\.description : undefined\)/);
  assert.match(form, /payeeError\(form\.payee, editing \? expense\.edit\?\.payee : undefined\)/);
  assert.match(form, /<ErrorSummary errors=\{errorLines\}/);
});

test('a new expense needs 10 characters and a payee; an older record is checked only on what changes', () => {
  assert.match(descriptionError(''), /Describe what was paid for/);
  assert.match(descriptionError('Fuel'), /at least 10 characters/);
  assert.match(descriptionError('123456789'), /at least 10/);
  assert.equal(descriptionError('1234567890'), '');
  assert.equal(descriptionError('  Fuel  ', 'Fuel'), '');
  assert.match(descriptionError('Gas', 'Fuel'), /at least 10/);

  assert.match(payeeError(''), /Enter the payee/);
  assert.match(payeeError('   '), /Enter the payee/);
  assert.equal(payeeError('ILPI'), '');
  assert.equal(payeeError('', null), '');
  assert.match(payeeError('', 'ILPI'), /Enter the payee/);
});
