import assert from 'node:assert/strict';
import test from 'node:test';
import { createEscapeStack, escapeAction } from './escapeStack.js';
import {
  REVIEW_STEP_TEXT, approveConfirm, checkConfirm, confirmFocusTarget, deactivateConfirm, expenseCheckConfirm,
  extensionConfirm, projectCreateConfirm, projectName, registrationApproveConfirm, rejectSummaryText,
  returnSummaryText, spentUnderText, summaryRows, terminationConfirm, withdrawConfirm,
} from './confirmSummaries.js';

const rows = (confirm) => Object.fromEntries(summaryRows(confirm.summary).map((row) => [row.label, row.value]));

// ------------------------------------------------------------ Escape and focus

test('Escape closes only the dialog on top; while saving it is swallowed', () => {
  const stack = createEscapeStack();
  const form = {};
  const confirm = {};
  stack.push(form);
  stack.push(confirm);
  assert.equal(stack.isTop(confirm), true);
  assert.equal(stack.isTop(form), false);
  assert.equal(escapeAction('Escape', { top: stack.isTop(confirm) }), 'close');
  assert.equal(escapeAction('Escape', { top: stack.isTop(form) }), 'ignore');
  assert.equal(escapeAction('Escape', { top: true, busy: true }), 'swallow');
  assert.equal(escapeAction('Enter', { top: true }), 'ignore');
  // Closing the confirmation puts the form back on top.
  stack.remove(confirm);
  assert.equal(stack.isTop(form), true);
  stack.remove(confirm);
  assert.equal(stack.size, 1);
});

test('on open the reason field has focus when there is one, else Cancel / Back', () => {
  assert.equal(confirmFocusTarget({ reasonLabel: 'Reason' }), 'reason');
  assert.equal(confirmFocusTarget({ reasonLabel: null }), 'cancel');
  assert.equal(confirmFocusTarget(), 'cancel');
});

test('summary rows leave out blank values', () => {
  assert.deepEqual(summaryRows([{ label: 'A', value: 'x' }, { label: 'B', value: '' }, { label: 'C', value: null }, null, { label: 'D', value: 0 }]),
    [{ label: 'A', value: 'x' }, { label: 'D', value: 0 }]);
  assert.deepEqual(summaryRows(null), []);
  assert.equal(projectName({ code: 'PRJ-1', title: 'Seaweed' }), 'PRJ-1 · Seaweed');
  assert.equal(projectName({ title: 'Seaweed' }), 'Seaweed');
  assert.equal(REVIEW_STEP_TEXT, 'Step 2 of 2 · Review and confirm');
});

// ------------------------------------------------------------ Create project

test('Create project: Review → Confirm with title, code, leader, funder, amounts and period', () => {
  const confirm = projectCreateConfirm({
    title: ' Seaweed farming ', code: 'PRJ-26', project_leader_id: '7', funding_agency_id: '3',
    total_approved_budget: '₱3,178,376.00', funding_agency_amount: '3,000,000', start_date: '2027-01-01', end_date: '2027-12-31',
  }, { funders: [{ id: 3, name: 'Department of Science and Technology', acronym: 'DOST' }], leaders: [{ id: 7, name: 'Ana Reyes' }] });
  assert.equal(confirm.confirmLabel, 'Create project');
  assert.equal(confirm.review, true);
  assert.deepEqual(rows(confirm), {
    'Project title': 'Seaweed farming',
    'Project code': 'PRJ-26',
    'Project Leader': 'Ana Reyes',
    Funder: 'DOST · Department of Science and Technology',
    'Total budget': '₱3,178,376.00',
    'Grant from the funder': '₱3,000,000.00',
    'MSU counterpart': '₱178,376.00',
    'Project period': 'Jan 1, 2027 to Dec 31, 2027 (Twelve (12) months)',
  });
  assert.match(confirm.note, /Ana Reyes is assigned as its Project Leader/);
});

// ------------------------------------------------------------ Approvals

const project = { code: 'PRJ-26', title: 'Seaweed farming' };

test('Approve LIB: Review → Confirm with project, LIB total, line items and who submitted it', () => {
  const confirm = approveConfirm({ project, amount: 1500000, details: { kind: 'lib' }, requested_by: { name: 'Ana Reyes' } }, { itemCount: 12 });
  assert.equal(confirm.title, 'Approve this Line-Item Budget?');
  assert.equal(confirm.confirmLabel, 'Approve LIB');
  assert.equal(confirm.review, true);
  assert.deepEqual(rows(confirm), { Project: 'PRJ-26 · Seaweed farming', 'LIB total': '₱1,500,000.00', 'Line items': '12', 'Submitted by': 'Ana Reyes' });
  assert.match(confirm.note, /locks the LIB/);
});

test('Approve a budget request: the action is named and the summary shows what moves or is released', () => {
  const release = approveConfirm({
    project, title: 'Second release', amount: 500000, requested_by: { name: 'Ana Reyes' },
    details: { kind: 'fund_release', tranche: { name: 'Release 2', amount: 450000 } },
  });
  assert.equal(release.confirmLabel, 'Approve fund release');
  assert.equal(release.review, false);
  assert.deepEqual(rows(release), { Project: 'PRJ-26 · Seaweed farming', Request: 'Second release', Release: 'Release 2', Amount: '₱450,000.00', 'Requested by': 'Ana Reyes' });
  assert.match(release.note, /marked released/);

  const move = approveConfirm({
    project, title: 'Move to travel', amount: 20000,
    details: { kind: 'realignment', amount: 20000, from: { code: 'M1', name: 'Supplies' }, to: { name: 'Travel' } },
  });
  assert.equal(move.confirmLabel, 'Approve realignment');
  assert.equal(rows(move)['Amount to move'], '₱20,000.00');
  assert.equal(rows(move).From, 'M1 Supplies');
  assert.equal(rows(move).To, 'Travel');

  const liquidation = approveConfirm({ project, title: 'Liquidation of Release 1', amount: 300000, details: { kind: 'liquidation' } });
  assert.equal(liquidation.confirmLabel, 'Approve liquidation');
  assert.equal(rows(liquidation).Amount, '₱300,000.00');
  for (const confirm of [release, move, liquidation]) assert.notEqual(confirm.confirmLabel, 'OK');
});

test('Return and Reject say what goes back to whom', () => {
  assert.equal(
    returnSummaryText({ project, title: 'Second release', requested_by: { name: 'Ana Reyes' }, details: { kind: 'fund_release' } }),
    '“Second release” (PRJ-26 · Seaweed farming) goes back to Ana Reyes with your reason, to fix and resubmit.',
  );
  assert.match(returnSummaryText({ project, details: { kind: 'lib' } }), /^This Line-Item Budget \(PRJ-26 · Seaweed farming\) goes back to the requester/);
  assert.equal(rejectSummaryText({ name: 'Ben Cruz', email: 'ben@example.edu' }), 'Ben Cruz (ben@example.edu) will not get an account and is emailed your reason.');
});

// ------------------------------------------------------------ Checks

test('"counted as spent under <line item>", never "verified expenses"', () => {
  assert.equal(spentUnderText([{ line_item: 'Supplies', amount: 4500 }]), 'This will be counted as spent under Supplies.');
  assert.equal(spentUnderText([{ line_item: 'Supplies', amount: 2500 }, { line_item: 'Travel', amount: 3000 }]),
    'This will be counted as spent under Supplies (₱2,500.00) and Travel (₱3,000.00).');
  assert.equal(spentUnderText([]), 'This will be counted as spent.');
  assert.equal(spentUnderText(undefined), 'This will be counted as spent.');
});

test('Save check (Add disbursement / Enter the check): Review → Confirm with record, amount, check and line item', () => {
  const record = { reference: 'PR-2027-001', title: 'Glassware', amount: 4500, routing: { payee: 'Iligan Lab Supply', charges: [{ line_item: 'Supplies', amount: 4500 }] } };
  const confirm = checkConfirm(record, { check_no: 'CHK-77', date_issued: '2027-03-05' });
  assert.equal(confirm.confirmLabel, 'Save check');
  assert.equal(confirm.review, true);
  assert.deepEqual(rows(confirm), {
    Record: 'PR-2027-001 · Glassware', Payee: 'Iligan Lab Supply', Amount: '₱4,500.00', 'Check number': 'CHK-77', 'Date issued': 'Mar 5, 2027',
  });
  assert.equal(confirm.note, 'This will be counted as spent under Supplies. It cannot be undone here.');
  assert.doesNotMatch(JSON.stringify(confirm), /verified expense/i);
});

test('Enter check on an older expense: counted as spent under its line item, with the amount', () => {
  const confirm = expenseCheckConfirm({ id: 9, title: 'Fuel', amount: 1200, line_item: 'Travel' }, { check_no: 'C-1', date_issued: '2027-02-01' });
  assert.equal(confirm.confirmLabel, 'Save check');
  assert.deepEqual(rows(confirm), { Expense: 'EXP-9 · Fuel', Amount: '₱1,200.00', 'Check number': 'C-1', 'Date issued': 'Feb 1, 2027' });
  assert.equal(confirm.note, 'This will be counted as spent under Travel. It cannot be undone here.');
  assert.doesNotMatch(JSON.stringify(confirm), /verified expense/i);
});

// ------------------------------------------------------------ Project status and users

test('Record extension and Terminate project summaries', () => {
  const extend = extensionConfirm({ project, currentEndDate: '2027-12-31', form: { end_date: '2028-06-30', reference: 'Memo 12' }, fileName: 'memo.pdf' });
  assert.equal(extend.confirmLabel, 'Record extension');
  assert.deepEqual(rows(extend), { Project: 'PRJ-26 · Seaweed farming', 'Current end date': 'Dec 31, 2027', 'New end date': 'Jun 30, 2028', Reference: 'Memo 12', Document: 'memo.pdf' });

  const end = terminationConfirm({ project, form: { terminated_at: '2027-05-01', reason: 'Funder withdrew', reference: '' } });
  assert.equal(end.confirmLabel, 'Terminate project');
  assert.equal(end.review, true);
  assert.equal(end.danger, true);
  assert.deepEqual(rows(end), { Project: 'PRJ-26 · Seaweed farming', 'Termination date': 'May 1, 2027', Reason: 'Funder withdrew' });
});

test('Deactivate user: Review → Confirm with the person, role, projects and reason', () => {
  const confirm = deactivateConfirm({ name: 'Ben Cruz', email: 'ben@example.edu', role_label: 'Researcher', assignments: [{ project: 'Seaweed' }, { project: 'Mangrove' }] }, 'Left the university');
  assert.equal(confirm.confirmLabel, 'Deactivate user');
  assert.equal(confirm.review, true);
  assert.deepEqual(rows(confirm), { Name: 'Ben Cruz', Email: 'ben@example.edu', Role: 'Researcher', Projects: 'Seaweed and Mangrove', Reason: 'Left the university' });
  assert.match(confirm.note, /signed out at once/);
  assert.equal(rows(deactivateConfirm({ name: 'X', assignments: [] }, 'r')).Projects, 'None');
});

test('Approve registration and Withdraw request summaries', () => {
  const approve = registrationApproveConfirm({ name: 'Ben Cruz', email: 'ben@example.edu' }, { roleLabel: 'Researcher', projectNames: ['PRJ-1 · A', 'PRJ-2 · B', 'PRJ-3 · C'] });
  assert.equal(approve.confirmLabel, 'Approve registration');
  assert.equal(rows(approve).Projects, 'PRJ-1 · A, PRJ-2 · B and PRJ-3 · C');
  assert.equal(rows(registrationApproveConfirm({ name: 'X' }, { roleLabel: 'Researcher' })).Projects, 'None yet');

  const withdraw = withdrawConfirm({ title: 'Second release', type_label: 'Fund release', amount: 500000 });
  assert.equal(withdraw.confirmLabel, 'Withdraw request');
  assert.deepEqual(rows(withdraw), { Request: 'Second release', Type: 'Fund release', Amount: '₱500,000.00' });
});
