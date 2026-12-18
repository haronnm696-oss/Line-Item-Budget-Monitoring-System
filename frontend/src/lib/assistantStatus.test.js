import assert from 'node:assert/strict';
import test from 'node:test';

import { canResubmit, parseOpen, returnedLine, sentBackLine, stagePill } from './assistantStatus.js';

test('every stage has a text label and an icon (never colour alone)', () => {
  for (const status of ['draft', 'submitted', 'endorsed', 'returned', 'verified', 'fulfilled', 'cancelled', 'routing', 'paid']) {
    const pill = stagePill(status);
    assert.ok(pill.label.length > 0, status);
    assert.ok(pill.icon.length > 0, status);
  }
  assert.equal(stagePill('routing', 'purchase_request').label, 'In routing');
  assert.deepEqual(stagePill('paid'), { label: 'Paid (check issued)', tone: 'healthy', icon: '✓' });
  // An older request approved before routing keeps its own name.
  assert.equal(stagePill('endorsed', 'purchase_request').label, 'Approved (before routing)');
  assert.equal(stagePill('endorsed').label, 'Approved');
});

test('a record with its check entered (server status `verified`) reads "Paid", never "Verified"', () => {
  assert.deepEqual(stagePill('verified'), { label: 'Paid', tone: 'healthy', icon: '✓' });
  assert.equal(stagePill('verified', 'expense').label, 'Paid');
  assert.equal(stagePill('verified', 'purchase_request').label, 'Paid');
});

test('a draft an office sent back shows the remarks', () => {
  assert.equal(sentBackLine({ workflow_status: 'draft', routing: { return_reason: 'Missing signature.' } }), 'An office sent it back: “Missing signature.”');
  assert.equal(sentBackLine({ workflow_status: 'draft', routing: { return_reason: null } }), null);
  assert.equal(sentBackLine({ workflow_status: 'routing', routing: { return_reason: 'x' } }), null);
});

test('a returned record names the reviewer and the reason', () => {
  assert.equal(
    returnedLine({ workflow_status: 'returned', returned_by: { name: 'Dr. A' }, return_reason: 'Unclear receipt.' }),
    'Dr. A: “Unclear receipt.”',
  );
  assert.equal(returnedLine({ workflow_status: 'submitted' }), null);
});

test('?open= keys parse to a record, anything else to null', () => {
  assert.deepEqual(parseOpen('purchase_request-14'), { type: 'purchase_request', id: 14 });
  assert.equal(parseOpen('approval-2'), null);
  assert.equal(parseOpen(null), null);
});

test('Edit and resubmit is offered on a returned row for its maker only', () => {
  // can_edit (my submissions) / can_resubmit (finance expense list) are true only for the maker.
  assert.equal(canResubmit({ workflow_status: 'returned', can_edit: true }), true);
  assert.equal(canResubmit({ workflow_status: 'returned', can_resubmit: true }), true);
  assert.equal(canResubmit({ workflow_status: 'returned', can_edit: false }), false);
  assert.equal(canResubmit({ workflow_status: 'returned', can_resubmit: false }), false);
  assert.equal(canResubmit({ workflow_status: 'returned' }), false);
  assert.equal(canResubmit({ workflow_status: 'draft', can_edit: true }), false);
  assert.equal(canResubmit({ workflow_status: 'submitted', can_edit: true }), false);
  assert.equal(canResubmit(null), false);
});
