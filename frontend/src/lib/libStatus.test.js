import assert from 'node:assert/strict';
import test from 'node:test';

import { grantCheckText, libApproved, libBannerText, libCard, libPageView, libStatusPill, libSummary, LIB_NOT_APPROVED, moneyLockHint } from './libStatus.js';

test('the grant amount and total budget lock while the LIB is Submitted or Approved', () => {
  assert.match(moneyLockHint({ status: 'submitted' }), /Return the LIB to change it/);
  assert.match(moneyLockHint({ status: 'approved' }), /approved/);
  assert.equal(moneyLockHint({ status: 'draft' }), null);
  assert.equal(moneyLockHint({ status: 'returned' }), null);
  assert.equal(moneyLockHint(null), null);
});

const peso = (value) => `₱${Number(value).toFixed(2)}`;

const lib = (extra) => ({ line_items: 3, funder_total: 500000, counterpart_total: 100000, total: 600000, grant: 500000, total_budget: 600000, can_submit: true, ...extra });

test('LIB summary rows: matches, short, over (bar capped at 100%), not entered', () => {
  const ok = libSummary(lib(), 'DOST', peso);
  assert.deepEqual(ok.rows.map((row) => [row.label, row.figures, row.status, row.percent]), [
    ['DOST share vs MOA grant', '₱500000.00 / ₱500000.00', '✓ Matches', 100],
    ['Allocated vs total budget', '₱600000.00 / ₱600000.00', '✓ Matches', 100],
  ]);
  assert.deepEqual(ok.submit, { ready: true, text: 'Ready to send to the Program Leader.' });

  const off = libSummary(lib({ funder_total: 450000, total: 650000, total_budget: 600000, can_submit: false }), 'DOST', peso);
  assert.equal(off.rows[0].status, '⚠ ₱50000.00 short');
  assert.equal(off.rows[0].percent, 90);
  assert.equal(off.rows[1].status, '⚠ ₱50000.00 over');
  assert.equal(off.rows[1].percent, 100);

  const unset = libSummary(lib({ grant: null, can_submit: false, submit_blocker: 'The MOA grant amount is not entered yet.' }), 'DOST', peso);
  assert.equal(unset.rows[0].status, '⚠ MOA grant not entered');
  assert.equal(unset.rows[0].figures, '₱500000.00 / —');
  assert.equal(unset.submit.text, 'The MOA grant amount is not entered yet.');
});

test('LIB summary: one sentence beside a disabled Submit, the bigger fix first', () => {
  const text = (extra) => libSummary(lib({ can_submit: false, ...extra }), 'DOST', peso).submit.text;
  assert.equal(text({ line_items: 0 }), 'Add at least one line item.');
  assert.equal(text({ total: 554000, funder_total: 500000 }), 'Add ₱46000.00 more in line items before you can submit.');
  assert.equal(text({ total: 610000, funder_total: 500000 }), 'Remove ₱10000.00 from line items before you can submit.');
  assert.equal(text({ total: 600000, funder_total: 520000 }), 'Remove ₱20000.00 from the DOST share before you can submit.');
  // Both off: the bigger one leads.
  assert.equal(text({ total: 554000, funder_total: 480000 }), 'Add ₱46000.00 more in line items (DOST share ₱20000.00 short) before you can submit.');
  assert.equal(text({ total: 590000, funder_total: 470000 }), 'Add ₱30000.00 more to the DOST share (allocated total ₱10000.00 short) before you can submit.');
});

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
