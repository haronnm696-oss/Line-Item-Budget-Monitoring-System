import assert from 'node:assert/strict';
import test from 'node:test';

import { budgetCheckText, grantCheckText, libApproved, libBannerText, libCard, libPageView, libStatusPill, LIB_NOT_APPROVED, moneyLockHint } from './libStatus.js';

test('the grant amount and total budget lock while the LIB is Submitted or Approved', () => {
  assert.match(moneyLockHint({ status: 'submitted' }), /Return the LIB to change it/);
  assert.match(moneyLockHint({ status: 'approved' }), /approved/);
  assert.equal(moneyLockHint({ status: 'draft' }), null);
  assert.equal(moneyLockHint({ status: 'returned' }), null);
  assert.equal(moneyLockHint(null), null);
});

test('allocated total against the total budget', () => {
  const peso = (value) => `₱${Number(value).toFixed(2)}`;
  assert.equal(budgetCheckText(650000, 650000, peso), 'Matches the total budget of ₱650000.00.');
  assert.equal(budgetCheckText(500000, 600000, peso), '₱100000.00 short of the total budget of ₱600000.00.');
  assert.equal(budgetCheckText(650000, 600000, peso), '₱50000.00 over the total budget of ₱600000.00.');
});

const peso = (value) => `₱${Number(value).toFixed(2)}`;

test('the Line-item budget page: editor for Draft / Returned, read-only Form B for Submitted, balances for Approved', () => {
  // A Draft project with zero line items gets the editor, not the empty balances table.
  assert.equal(libPageView('draft'), 'editor');
  assert.equal(libPageView('returned'), 'editor');
  assert.equal(libPageView('submitted'), 'readonly');
  assert.equal(libPageView('approved'), 'balances');
  // Unknown (still loading): nothing is guessed, and never "approved".
  assert.equal(libPageView(undefined), null);
  assert.equal(libPageView(''), null);
});

test('only an approved LIB allows recording; a missing status is never read as approved', () => {
  assert.equal(libApproved({ lib_status: 'approved' }), true);
  assert.equal(libApproved({}), false);
  assert.equal(libApproved(null), false);
  for (const status of ['draft', 'submitted', 'returned']) {
    assert.equal(libApproved({ lib_status: status }), false, status);
  }
  assert.equal(LIB_NOT_APPROVED, 'The LIB is not yet approved');
});

test('the banner says why recording waits', () => {
  assert.match(libBannerText('submitted'), /waiting for the Program Leader's approval/);
  assert.match(libBannerText('returned'), /returned it for changes/);
  assert.match(libBannerText('draft', 'Expenses'), /^The Project Leader is still preparing it\. Expenses can be recorded/);
});

test('status pills carry text and an icon', () => {
  for (const status of ['draft', 'submitted', 'approved', 'returned']) {
    const pill = libStatusPill(status);
    assert.ok(pill.label && pill.icon, status);
  }
});

test('Project Leader card: Prepare LIB, Submit for approval, return reason', () => {
  assert.equal(libCard(null), null);
  assert.deepEqual(
    [libCard({ status: 'draft', can_submit: false, submit_blocker: 'Add at least one line item before submitting the LIB.' })].map((c) => [c.title, c.action, c.blocker]),
    [['Prepare the LIB', 'prepare', 'Add at least one line item before submitting the LIB.']],
  );
  assert.equal(libCard({ status: 'draft', can_submit: true }).action, 'submit');
  const returned = libCard({ status: 'returned', can_submit: true, return_reason: 'Split Supplies.' });
  assert.deepEqual([returned.title, returned.action, returned.reason], ['LIB returned for changes', 'submit', 'Split Supplies.']);
  assert.equal(libCard({ status: 'submitted' }).action, null);
  assert.equal(libCard({ status: 'approved' }).action, null);
});

test('funder total against the MOA grant', () => {
  assert.equal(grantCheckText(500000, 500000, peso), 'Matches the MOA grant of ₱500000.00.');
  assert.equal(grantCheckText(400000, 500000, peso), '₱100000.00 short of the MOA grant of ₱500000.00.');
  assert.equal(grantCheckText(500000.5, 500000, peso), '₱0.50 over the MOA grant of ₱500000.00.');
  assert.equal(grantCheckText(1, null, peso), 'The MOA grant amount is not entered yet.');
});
