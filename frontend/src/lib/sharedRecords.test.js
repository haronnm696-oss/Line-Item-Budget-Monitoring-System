import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  canAddDocument, canEncode, checkRecord, disbursementSources, madeBy, othersCheckText, preparedByText, uploaderText, waitingText,
} from './sharedRecords.js';

// No JSX renderer is set up for node:test, so the pages are checked by source.
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('only the Research Assistant encodes; both the Research Assistant and the Project Leader add documents', () => {
  assert.equal(canEncode('RA'), true);
  for (const role of ['PL', 'FIN', 'RES', 'PRG', undefined]) assert.equal(canEncode(role), false, String(role));
  assert.equal(canAddDocument('RA'), true);
  assert.equal(canAddDocument('PL'), true);
  for (const role of ['FIN', 'RES', 'PRG']) assert.equal(canAddDocument(role), false, role);
});

test('Project Leader: no "Add payroll" on Payroll (the prepare controls are behind canEncode and batch.can_edit)', () => {
  const page = source('pages/assistant/AssistantPayroll.jsx');
  assert.match(page, /const encode = canEncode\(normalizeRole\(user\)\);/);
  assert.match(page, /const editable = batch \? Boolean\(batch\.can_edit\) : encode;/);
  // With no batch the Project Leader reads a note, never the prepare form.
  assert.match(page, /\{!encode \? \(\s*<p className="ld-empty" role="note">No payroll for \{label\} yet\./);
  assert.match(page, /Prepared by \{batch\.prepared_by\?\.name \?\? '—'\}/);
  // The same page for both roles: the project follows the active workspace.
  assert.match(page, /const picker = useAssignedProject\(\);/);
});

test('Project Leader: no "New purchase request" and no resubmit on Purchase requests', () => {
  const page = source('pages/assistant/PurchaseRequests.jsx');
  assert.match(page, /\{encode && canRecordSpending\(picker\.project\) && \(/);
  assert.match(page, /onResubmit=\{encode \? actions\.resubmit : null\}/);
  assert.match(page, /const picker = useAssignedProject\(\);/);
});

test('Project Leader: no "Add disbursement"; the Research Assistant has it', () => {
  const page = source('pages/leader/Disbursements.jsx');
  assert.match(page, /const canAdd = canEncode\(role\) && Boolean\(picker\.projectId\);/);
  assert.match(page, /\{canAdd && \(\s*<div className="pl-head-actions">\s*<button[^\n]*>Add disbursement<\/button>/);
  assert.match(page, /\{adding && canAdd && \(/);
});

test('Project Leader and Research Assistant: "Add document" on Documents; Delete only on their own uploads', () => {
  const page = source('pages/assistant/Documents.jsx');
  assert.match(page, /\{picker\.projectId && canAddDocument\(role\) && \(/);
  assert.match(page, />Add document<\/button>/);
  // Delete is in the row's actions only when the server says the file is yours (can_delete).
  assert.match(source('lib/documentReview.js'), /if \(doc\?\.can_delete\) list\.push\(\{ key: 'delete'/);
  assert.match(page, /else if \(key === 'delete'\) \{ setNotice\(null\); setRemoving\(doc\); \}/);
  assert.match(page, /<ConfirmDialog\s+title="Delete this document\?"/);
  assert.match(page, /apiWrite\('delete', ENDPOINTS\.document\(doc\.id\)\)/);
});

test('Add disbursement: only your own records at the Cashier take a check; yours on the way show where they wait', () => {
  const rows = [
    { kind: 'purchase_request', id: 3, reference: 'PR-3', title: 'Reagents', amount: 1200, current_office: 'CASHIER', current_office_label: 'Cashier', maker_id: 7 },
    { kind: 'payroll', id: 9, reference: 'PAY-9', title: 'Payroll Nov 2026', amount: 50000, current_office: 'BUDGET', current_office_label: 'Budget Office', next_office_label: 'Accounting', maker_id: 7 },
    { kind: 'purchase_request', id: 4, reference: 'PR-4', title: 'Paper', current_office: null, current_office_label: null, next_office_label: 'Office of the President', maker_id: 7 },
  ];
  const { ready, waiting, others } = disbursementSources(rows, 7);
  assert.deepEqual(ready.map((row) => row.id), [3]);
  assert.deepEqual(waiting.map((row) => row.id), [9, 4]);
  assert.deepEqual(others, []);
  assert.deepEqual(disbursementSources(null, 7), { ready: [], waiting: [], others: [] });
  assert.equal(waitingText(rows[1]), 'At Budget Office: waiting for Accounting, then the Cashier');
  assert.equal(waitingText({ current_office_label: 'Accounting', next_office_label: 'Cashier' }), 'At Accounting: waiting for the Cashier');
  assert.equal(waitingText(rows[2]), 'Not yet at an office: waiting for Office of the President, then the Cashier');
  assert.deepEqual(checkRecord(rows[0]), {
    key: 'purchase_request-3', type: 'purchase_request', id: 3, reference: 'PR-3', title: 'Reagents', amount: 1200, routing: rows[0],
  });
});

test("Add disbursement: another Research Assistant's records are shown, never selectable, with who prepared them", () => {
  const rows = [
    { kind: 'purchase_request', id: 3, current_office: 'CASHIER', maker_id: 7, prepared_by: 'Ana' },
    { kind: 'payroll', id: 9, current_office: 'CASHIER', maker_id: 8, prepared_by: 'Ben' },
    { kind: 'purchase_request', id: 5, current_office: 'BUDGET', maker_id: 8, prepared_by: 'Ben' },
    // An older row with no maker: anyone of the project (the server agrees).
    { kind: 'purchase_request', id: 6, current_office: 'CASHIER', maker_id: null, prepared_by: null },
  ];
  const ana = disbursementSources(rows, 7);
  assert.deepEqual(ana.ready.map((row) => row.id), [3, 6]);
  assert.deepEqual(ana.others.map((row) => row.id), [9, 5]);
  const ben = disbursementSources(rows, '8');
  assert.deepEqual(ben.ready.map((row) => row.id), [9, 6]);
  assert.deepEqual(ben.waiting.map((row) => row.id), [5]);
  assert.deepEqual(ben.others.map((row) => row.id), [3]);
  // Without a user, nothing that has a maker is theirs.
  assert.deepEqual(disbursementSources(rows, null).ready.map((row) => row.id), [6]);
  assert.equal(othersCheckText(rows[1]), 'Prepared by Ben — only they can enter the check');
  assert.equal(madeBy({ maker_id: 7 }, 7), true);
  assert.equal(madeBy({ maker_id: 7 }, 8), false);
  // The dialog lists only the user's own as choices, the others as a note.
  const dialog = source('components/disbursements/AddDisbursementDialog.jsx');
  assert.match(dialog, /disbursementSources\(state\.data\?\.routing, user\?\.id\)/);
  assert.match(dialog, /\{ready\.map\(\(row\) => \{/);
  assert.match(dialog, /\{othersCheckText\(row\)\}/);
  assert.doesNotMatch(dialog.slice(dialog.indexOf('{others.length > 0')), /type="radio"/);
});

test('"Prepared by" and "Uploaded by" texts', () => {
  assert.equal(preparedByText({ prepared_by: { id: 2, name: 'Ana' } }), 'Ana');
  assert.equal(preparedByText({ prepared_by: 'Ben' }), 'Ben');
  assert.equal(preparedByText({ submitted_by: { name: 'Cy' } }), 'Cy');
  assert.equal(preparedByText({}), '—');
  assert.equal(uploaderText({ uploaded_by: { name: 'Ana', role: 'Research Assistant' } }), 'Ana (Research Assistant)');
  assert.equal(uploaderText({ uploaded_by: { name: 'Ana' } }), 'Ana');
  assert.equal(uploaderText({}), '—');
});
