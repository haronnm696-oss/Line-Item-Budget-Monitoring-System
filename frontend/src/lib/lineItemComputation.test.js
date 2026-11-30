import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computedAmount, describeComputation, leadingCount, leadingCountHint, numberWords, unitAfterCount,
} from './lineItemComputation.js';

test('computes quantity x rate x periods (the Form B rows)', () => {
  assert.equal(computedAmount({ quantity: 1, rate: 8800, rate_period: 'month', periods: 12 }), 105600);
  assert.equal(computedAmount({ quantity: 1, rate: 7500, periods: 12 }), 90000);
  assert.equal(computedAmount({ quantity: 2, rate: 6000, periods: 12 }), 144000);
  assert.equal(computedAmount({ quantity: 2, rate: 1500, rate_period: 'quarter', periods: 4 }), 12000);
  assert.equal(computedAmount({ quantity: 1, rate: 56070, periods: 5 }), 280350);
  assert.equal(computedAmount({ quantity: 1, rate: 33130, periods: 5 }), 165650);
  assert.equal(computedAmount({ quantity: 1, rate: 16950, periods: 3 }), 50850);
});

test('periods default to 1; no computation without quantity and rate', () => {
  assert.equal(computedAmount({ quantity: '3', rate: '10.50' }), 31.5);
  assert.equal(computedAmount({ quantity: '', rate: 100 }), null);
  assert.equal(computedAmount({ quantity: 2 }), null);
});

test('describes the computation like Form B', () => {
  assert.equal(
    describeComputation({ quantity: 1, unit_description: 'Project Leader', rate: 8800, rate_period: 'month', periods: 12 }),
    'One (1) Project Leader @ ₱8,800.00/mo. x 12 mos.',
  );
  assert.equal(
    describeComputation({ quantity: 2, unit_description: 'M&E Staff', rate: 1500, rate_period: 'quarter', periods: 4 }),
    'Two (2) M&E Staff @ ₱1,500.00/qtr. x 4 qtrs.',
  );
  assert.equal(describeComputation({ quantity: 1, unit_description: 'lot', rate: 56070, periods: 5 }), 'One (1) lot @ ₱56,070.00 x 5');
  assert.equal(describeComputation({ quantity: 1, rate: 100, rate_period: 'month', periods: 1 }), 'One (1) @ ₱100.00/mo. x 1 mo.');
  assert.equal(describeComputation({ quantity: '', rate: 100 }), null);
});

test('a name that already starts with the matching count is not counted twice', () => {
  const row = { quantity: 1, unit_description: 'One (1) Project Leader', rate: 8800, rate_period: 'month', periods: 12 };
  assert.equal(describeComputation(row), 'One (1) Project Leader @ ₱8,800.00/mo. x 12 mos.');
  assert.equal(
    describeComputation({ ...row, quantity: 21, unit_description: 'Twenty-one (21) enumerators' }),
    'Twenty-one (21) enumerators @ ₱8,800.00/mo. x 12 mos.',
  );
  assert.equal(
    describeComputation({ ...row, quantity: 100, unit_description: 'One hundred (100) chairs' }),
    'One hundred (100) chairs @ ₱8,800.00/mo. x 12 mos.',
  );
  // Any case, extra spaces.
  assert.equal(describeComputation({ ...row, quantity: 2, unit_description: '  two (2)   M&E Staff ' }), 'Two (2) M&E Staff @ ₱8,800.00/mo. x 12 mos.');
  // The row object is not changed (stored data stays as typed).
  assert.equal(row.unit_description, 'One (1) Project Leader');
});

test('a count that does not match the quantity, or is not a leading count, stays in the name', () => {
  const row = { quantity: 2, rate: 100, periods: 1 };
  assert.equal(describeComputation({ ...row, unit_description: 'One (1) Project Leader' }), 'Two (2) One (1) Project Leader @ ₱100.00 x 1');
  // The word must be the number in words: "Laptop (2)" is part of the name.
  assert.equal(describeComputation({ ...row, unit_description: 'Laptop (2) units' }), 'Two (2) Laptop (2) units @ ₱100.00 x 1');
  assert.equal(describeComputation({ ...row, unit_description: 'Three (2) chairs' }), 'Two (2) Three (2) chairs @ ₱100.00 x 1');
  assert.equal(describeComputation({ ...row, quantity: 1, unit_description: 'One (1)' }), 'One (1) One (1) @ ₱100.00 x 1');
  assert.equal(describeComputation({ ...row, quantity: 1, unit_description: 'One (1)x' }), 'One (1) One (1)x @ ₱100.00 x 1');
  assert.equal(describeComputation({ ...row, quantity: 1, unit_description: 'Bond paper (1) ream' }), 'One (1) Bond paper (1) ream @ ₱100.00 x 1');
});

test('leadingCount and unitAfterCount', () => {
  assert.deepEqual(leadingCount('One (1) Project Leader'), { text: 'One (1)', count: 1, rest: 'Project Leader' });
  assert.deepEqual(leadingCount('Twenty-one (21) enumerators'), { text: 'Twenty-one (21)', count: 21, rest: 'enumerators' });
  assert.deepEqual(leadingCount('One (1)'), { text: 'One (1)', count: 1, rest: '' });
  assert.equal(leadingCount('Project Leader'), null);
  assert.equal(leadingCount('One(1) Project Leader'), null);
  assert.equal(leadingCount('Laptop (2) units'), null);
  assert.equal(leadingCountHint('Laptop (2) units'), null);
  assert.equal(leadingCount(null), null);
  assert.equal(unitAfterCount('One (1) Project Leader', 1), 'Project Leader');
  assert.equal(unitAfterCount('One (1) Project Leader', 3), 'One (1) Project Leader');
});

test('the dialog hint when the name starts with "<Word> (<n>)"', () => {
  assert.equal(
    leadingCountHint('One (1) Project Leader'),
    "The count is added from Quantity — you can remove 'One (1)' from the name.",
  );
  // Shown whatever the quantity is (the name is not changed for the user).
  assert.equal(leadingCountHint('Three (3) laptops'), "The count is added from Quantity — you can remove 'Three (3)' from the name.");
  assert.equal(leadingCountHint('Project Leader'), null);
  assert.equal(leadingCountHint(''), null);
});

test('the Add/Edit line item dialog shows the hint under Item', async () => {
  const { readFileSync } = await import('node:fs');
  const dialog = readFileSync(new URL('../components/program/ProjectSetup.jsx', import.meta.url), 'utf8');
  assert.match(dialog, /hint=\{leadingCountHint\(form\.line_item_name\) \?\? 'For example Project Leader, Laptop or Bond paper'\}/);
});

test('number words', () => {
  assert.equal(numberWords(21), 'twenty-one');
  assert.equal(numberWords(105600), 'one hundred five thousand six hundred');
});
