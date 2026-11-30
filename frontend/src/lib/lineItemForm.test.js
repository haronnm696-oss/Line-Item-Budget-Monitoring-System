import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  OTHER, amountsEdited, chosenGroups, computeLineItem, groupLists, groupOptions, initialLineItemForm, lineItemBody, lineItemChanges,
  lineItemErrors, lineItemLabels, lineItemSummary, periodsField, rateUnit, subgroupOptions, withCategory,
  withGroupChoice, withRatePeriod,
} from './lineItemForm.js';
import { formBHtml } from './formBPrint.js';
import { csvCell, csvRows } from './csv.js';

// The standard list as the server sends it (backend App\Support\ExpenseGroups).
const LISTS = groupLists({
  expense_groups: {
    groups: {
      PS: ['Honoraria'],
      MOOE: ['Traveling Expenses', 'Training Expenses', 'Supplies and Materials Expenses', 'Communication Expenses',
        'Professional Services', 'Other Maintenance and Operating Expenses', 'Utilities', 'Printing and Binding Expenses'],
    },
    subgroups: {
      'Supplies and Materials Expenses': ['Office Supplies Expenses', 'Semi-Expendable Machinery and Equipment Expenses'],
      'Professional Services': ['Other Professional Services'],
      'Other Maintenance and Operating Expenses': ['Subscription Expenses'],
    },
    other_max: 80,
  },
});

const SETUP = {
  total_budget: 1000000, allocated: 500000, funder_grant: 900000,
  funding_totals: { funder: 500000, implementing_agency: 0, total: 500000 },
  labels: { funder: 'MOST R&D', implementing_agency: 'MSU' },
};

const newForm = (overrides = {}) => ({
  ...initialLineItemForm(null, LISTS).form,
  category_type: 'PS', group_choice: 'Honoraria', line_item_name: 'Project Leader',
  quantity: '1', rate: '8,800.00', rate_period: 'month', periods: '12',
  ...overrides,
});

const dialog = readFileSync(new URL('../components/program/ProjectSetup.jsx', import.meta.url), 'utf8');
const dialogSource = dialog.slice(dialog.indexOf('export function LineItemDialog'), dialog.indexOf('// ------------------------------------------------------------------ tranches'));

test('the removed fields are gone from the dialog', () => {
  assert.ok(dialogSource.length > 1000, 'found the LineItemDialog source');
  assert.doesNotMatch(dialogSource, /Who or what/);
  assert.doesNotMatch(dialogSource, /unit_description/);
  assert.doesNotMatch(dialogSource, /Compute the/);
  assert.doesNotMatch(dialogSource, /optional<\/span>/);
  // No funder amount input: the funder share is only shown, never typed.
  assert.doesNotMatch(dialogSource, /ps-li-funder_amount/);
  assert.doesNotMatch(dialogSource, /form\.funder_amount/);
  assert.doesNotMatch(dialogSource, /MOST/);
  // One component for Add and Edit: only the title changes.
  assert.match(dialogSource, /title=\{editing \? 'Edit line item' : 'Add line item'\}/);
  assert.match(dialogSource, /'Save line item'/);
});

test('the request body never carries a funder or allocated amount', () => {
  const body = lineItemBody(newForm({ implementing_agency_amount: '1,000.00' }));
  assert.deepEqual(body, {
    category_type: 'PS', cost_type: 'Direct', expense_group: 'Honoraria', expense_subgroup: null,
    line_item_name: 'Project Leader', quantity: 1, rate: 8800, rate_period: 'month', periods: 12,
    implementing_agency_amount: 1000,
  });
  assert.ok(!('funder_amount' in body) && !('allocated_amount' in body) && !('unit_description' in body));
});

test('the periods field is shown only for Monthly and Quarterly', () => {
  assert.deepEqual(periodsField('month'), { label: 'Number of months', unit: 'months', one: 'month' });
  assert.equal(periodsField('quarter').label, 'Number of quarters');
  assert.equal(periodsField(''), null);
  assert.match(dialogSource, /\{periods && whole\('periods', periods\.label/);

  // One time counts as 1 and sends no periods.
  const oneTime = withRatePeriod(newForm(), '');
  assert.equal(oneTime.periods, '');
  assert.equal(lineItemBody(oneTime).periods, null);
  assert.equal(computeLineItem(oneTime).funder, 8800);
  // Back to Monthly starts at 1.
  assert.equal(withRatePeriod(oneTime, 'month').periods, '1');

  assert.equal(rateUnit('month'), '₱ per month');
  assert.equal(rateUnit('quarter'), '₱ per quarter');
  assert.equal(rateUnit(''), '₱ each');
});

test('labels use the funder acronym and the implementing agency counterpart funding', () => {
  const words = lineItemLabels(SETUP.labels);
  assert.equal(words.funderShare, 'MOST R&D share');
  // " (optional)" is added by the shared FormField, not the label text.
  assert.equal(words.counterpartField, 'MSU counterpart funding');
  assert.equal(words.counterpartHint, "Amount MSU itself shoulders for this item, e.g. the leader's regular salary or utilities. Leave blank if none.");
  // Another agency and funder: nothing is hard-coded.
  const other = lineItemLabels({ funder: 'DOST', implementing_agency: 'MSU-IIT' });
  assert.equal(other.funderShare, 'DOST share');
  assert.equal(other.counterpartField, 'MSU-IIT counterpart funding');
  assert.match(dialogSource, /label=\{words\.counterpartField\} optional/);
  assert.match(dialogSource, /words\.funderShare/);
});

test('the result and the budget summary', () => {
  const computed = computeLineItem(newForm({ implementing_agency_amount: '2,000' }));
  assert.equal(computed.formula, '1 × ₱8,800.00 × 12 months');
  assert.equal(computed.funder, 105600);
  assert.equal(computed.allocated, 107600);
  assert.equal(computeLineItem(newForm({ quantity: '2', rate: '40000', rate_period: '', periods: '' })).formula, '2 × ₱40,000.00 (one time)');
  assert.equal(computeLineItem(newForm({ periods: '1' })).formula, '1 × ₱8,800.00 × 1 month');

  // Adding: 500,000 + 107,600 of 1,000,000.
  const summary = lineItemSummary(computed, SETUP);
  assert.equal(summary.allocatedAfter, 607600);
  assert.equal(summary.left, 392400);
  assert.equal(summary.over, false);
  assert.equal(Math.round(summary.percent * 100) / 100, 60.76);
  assert.equal(summary.funderAfter, 605600);
  assert.equal(summary.funderOver, false);

  // Editing replaces the item's saved amounts.
  const item = { id: 1, allocated: 500000, funder_amount: 500000 };
  const edit = lineItemSummary(computeLineItem(newForm({ quantity: '1', rate: '950,000', rate_period: '', periods: '' })), SETUP, item);
  assert.equal(edit.allocatedAfter, 950000);
  assert.equal(edit.funderAfter, 950000);
  assert.equal(edit.funderOver, true); // over the 900,000 grant
  assert.equal(edit.over, false);

  // Over the total budget: shown while editing, and Submit is blocked.
  const over = lineItemSummary(computeLineItem(newForm({ rate: '600,000', rate_period: '', periods: '' })), SETUP);
  assert.equal(over.over, true);
  assert.equal(over.left, -100000);
  assert.match(lineItemErrors(newForm({ rate: '600,000', rate_period: '', periods: '' }), computeLineItem(newForm({ rate: '600,000', rate_period: '', periods: '' })), over).funder_amount,
    /more than the total budget of ₱1,000,000\.00\. ₱500,000\.00 is left to allocate\./);
  assert.match(dialogSource, /peso\(-summary\.left\)\} over/);
  assert.match(dialogSource, /left to allocate/);
});

test('ranges and text are checked before sending', () => {
  const check = (overrides) => {
    const form = newForm(overrides);
    const computed = computeLineItem(form);
    return lineItemErrors(form, computed, lineItemSummary(computed, SETUP));
  };
  assert.deepEqual(check({}), {});
  assert.ok(check({ quantity: '0' }).quantity);
  assert.ok(check({ quantity: '10000' }).quantity);
  assert.ok(check({ quantity: '1.5' }).quantity);
  assert.equal(check({ quantity: '9999', rate: '1', rate_period: '', periods: '' }).quantity, undefined);
  assert.ok(check({ rate: '0' }).rate);
  assert.ok(check({ rate: '1.234' }).rate);
  assert.ok(check({ rate: '100,000,000.00' }).rate);
  assert.ok(check({ periods: '121' }).periods);
  assert.ok(check({ periods: '' }).periods);
  assert.equal(check({ rate_period: '', periods: '' }).periods, undefined);
  assert.ok(check({ implementing_agency_amount: '-1' }).implementing_agency_amount);
  assert.equal(check({ implementing_agency_amount: '' }).implementing_agency_amount, undefined);
  assert.ok(check({ line_item_name: '   ' }).line_item_name);
  assert.ok(check({ line_item_name: 'x'.repeat(151) }).line_item_name);
  assert.ok(check({ line_item_name: 'Project\nLeader' }).line_item_name);
  assert.ok(check({ group_choice: '' }).expense_group);
  assert.ok(check({ group_choice: OTHER, group_other: '' }).expense_group);
  assert.ok(check({ group_choice: OTHER, group_other: 'g'.repeat(81) }).expense_group);
  assert.equal(check({ group_choice: OTHER, group_other: 'g'.repeat(80) }).expense_group, undefined);
  assert.ok(check({ subgroup_choice: OTHER, subgroup_other: '' }).expense_subgroup);
});

test('standard groups per category, Other text, and saved groups shown as saved', () => {
  assert.deepEqual(groupOptions('PS', LISTS), ['Honoraria']);
  assert.equal(groupOptions('MOOE', LISTS).length, 8);
  assert.deepEqual(subgroupOptions('Supplies and Materials Expenses', LISTS), ['Office Supplies Expenses', 'Semi-Expendable Machinery and Equipment Expenses']);
  assert.deepEqual(subgroupOptions('Utilities', LISTS), []);
  assert.match(dialogSource, /<option value=\{OTHER\}>Other…<\/option>/);
  assert.match(dialogSource, /maxLength=\{LIMITS\.other\}/);

  // A saved group that is not in the list shows as its saved text.
  const saved = { id: 9, type: 'MOOE', cost_type: 'Direct', group: 'Fuel, Oil and Lubricants', subgroup: 'Gasoline', name: 'Diesel', quantity: 1, rate: 5000, rate_period: null, periods: null, implementing_agency_amount: 0, funder_amount: 5000, allocated: 5000 };
  const { form } = initialLineItemForm(saved, LISTS);
  assert.equal(form.group_choice, 'Fuel, Oil and Lubricants');
  assert.ok(groupOptions('MOOE', LISTS, saved.group).includes('Fuel, Oil and Lubricants'));
  assert.equal(form.subgroup_choice, 'Gasoline');
  // Saved in another case: the standard option.
  assert.equal(initialLineItemForm({ ...saved, group: 'utilities', subgroup: null }, LISTS).form.group_choice, 'Utilities');
  // Unchanged: nothing is sent.
  assert.deepEqual(lineItemChanges(lineItemBody(form), saved), {});

  // Other… text is what is saved.
  const other = { ...newForm(), category_type: 'MOOE', group_choice: OTHER, group_other: '  Representation Expenses ', subgroup_choice: '' };
  assert.deepEqual(chosenGroups(other), { group: 'Representation Expenses', subgroup: '' });

  // Changing category clears a group not offered there; changing group clears its sub-group.
  const supplies = { ...newForm(), category_type: 'MOOE', group_choice: 'Supplies and Materials Expenses', subgroup_choice: 'Office Supplies Expenses' };
  assert.equal(withCategory(supplies, 'PS', LISTS).group_choice, '');
  assert.equal(withGroupChoice(supplies, 'Utilities', LISTS).subgroup_choice, '');
  assert.equal(withGroupChoice(supplies, 'Supplies and Materials Expenses', LISTS).subgroup_choice, 'Office Supplies Expenses');
});

test('older line items open as an equal computation', () => {
  // No computation: 1 x the saved funder share, one time.
  const legacy = { id: 2, type: 'MOOE', group: 'Supplies', name: 'Supplies', quantity: null, rate: null, rate_period: null, periods: null, implementing_agency_amount: 0, funder_amount: 500000, allocated: 500000 };
  const opened = initialLineItemForm(legacy, LISTS);
  assert.equal(opened.form.quantity, '1');
  assert.equal(opened.form.rate, '500,000.00');
  assert.equal(computeLineItem(opened.form).funder, 500000);
  assert.match(opened.notice, /saved without a computation/);
  // Saving sends the computation (same amount), so the row fits the new rules.
  assert.deepEqual(lineItemChanges(lineItemBody(opened.form), legacy), {
    quantity: 1, rate: 500000, rate_period: null, periods: null, implementing_agency_amount: 0,
  });
  // ...but not while amounts are locked by verified expenses.
  assert.deepEqual(lineItemChanges(lineItemBody(opened.form), legacy, { amountLocked: true }), {});
  // The dialog sends amounts only when one was changed (a rename keeps them as saved).
  assert.equal(amountsEdited({ ...opened.form, line_item_name: 'Lab supplies' }, opened.form), false);
  assert.equal(amountsEdited({ ...opened.form, rate: '400,000.00' }, opened.form), true);
  assert.match(dialogSource, /amountLocked \|\| !amountsEdited\(form, start\.form\)/);

  // Counterpart only (no funder share): opens as 1 × ₱0.00, the same amounts, and fits.
  const counterpartOnly = initialLineItemForm({ ...legacy, funder_amount: 0, implementing_agency_amount: 3000, allocated: 3000 }, LISTS);
  assert.equal(counterpartOnly.form.rate, '0.00');
  assert.equal(counterpartOnly.form.implementing_agency_amount, '3,000.00');
  assert.equal(counterpartOnly.notice, null);
  assert.equal(computeLineItem(counterpartOnly.form).counterpartOnly, true);
  // No amounts at all: a rate or a counterpart is needed to save them.
  const empty = initialLineItemForm({ ...legacy, funder_amount: 0, implementing_agency_amount: 0, allocated: 0 }, LISTS);
  assert.equal(empty.form.rate, '');
  assert.match(empty.notice, /no amounts/);

  // One time with a count above 1: folded into the quantity.
  const times = { ...legacy, quantity: 2, rate: 1000, periods: 3, funder_amount: 6000 };
  const folded = initialLineItemForm(times, LISTS);
  assert.equal(folded.form.quantity, '6');
  assert.equal(computeLineItem(folded.form).funder, 6000);
  assert.match(folded.notice, /2 × 3 times/);

  // An amount change sends every amount field (the server checks them together).
  const monthly = { ...legacy, quantity: 1, rate: 8800, rate_period: 'month', periods: 12, funder_amount: 105600 };
  const { form } = initialLineItemForm(monthly, LISTS);
  assert.equal(initialLineItemForm(monthly, LISTS).notice, null);
  assert.deepEqual(lineItemChanges(lineItemBody({ ...form, periods: '6' }), monthly), {
    quantity: 1, rate: 8800, rate_period: 'month', periods: 6, implementing_agency_amount: 0,
  });
  assert.deepEqual(lineItemChanges(lineItemBody({ ...form, line_item_name: 'Lead' }), monthly), { line_item_name: 'Lead' });
});

test('a counterpart-only item: rate ₱0 with MSU counterpart funding, never both zero', () => {
  const words = lineItemLabels(SETUP.labels);
  const check = (overrides) => {
    const form = newForm({ category_type: 'MOOE', group_choice: 'Utilities', line_item_name: 'Electricity', rate_period: '', periods: '', ...overrides });
    const computed = computeLineItem(form);
    return { computed, errors: lineItemErrors(form, computed, lineItemSummary(computed, SETUP), words), body: lineItemBody(form) };
  };

  // Accepted: rate 0 and a counterpart above zero.
  const utilities = check({ rate: '0', implementing_agency_amount: '24,000.00' });
  assert.deepEqual(utilities.errors, {});
  assert.equal(utilities.computed.funder, 0);
  assert.equal(utilities.computed.allocated, 24000);
  assert.equal(utilities.computed.counterpartOnly, true);
  assert.equal(utilities.body.rate, 0);
  assert.equal(utilities.body.implementing_agency_amount, 24000);
  assert.equal(words.fundedOnly, 'Funded by MSU only');
  assert.equal(lineItemLabels({ funder: 'DOST', implementing_agency: 'MSU-IIT' }).fundedOnly, 'Funded by MSU-IIT only');

  // Refused: both zero (blank counterpart counts as zero).
  for (const counterpart of ['', '0', '0.00']) {
    assert.equal(check({ rate: '0.00', implementing_agency_amount: counterpart }).errors.rate, 'Enter a rate or an MSU counterpart funding amount.');
  }
  // A rate above zero needs no counterpart; a negative rate is never allowed.
  assert.deepEqual(check({ rate: '100', implementing_agency_amount: '' }).errors, {});
  assert.equal(check({ rate: '100' }).computed.counterpartOnly, false);
  assert.ok(check({ rate: '-1', implementing_agency_amount: '100' }).errors.rate);

  // The result card says so, with the ₱0.00 funder share still shown.
  assert.match(dialogSource, /computed\.counterpartOnly && \(/);
  assert.match(dialogSource, /\{words\.fundedOnly\}/);
  assert.match(dialogSource, /lineItemErrors\(form, computed, summary, words\)/);
});

test('Form B print escapes line item names and groups', () => {
  const html = formBHtml({
    header: { form: 'R&D Form B', agency: 'MSU', title: 'Line-Item Budget', year: '2026' },
    details: [{ label: 'Project', value: 'Demo' }],
    columns: ['Particulars', 'Implementing Agency', 'MOST R&D'],
    rows: [
      { kind: 'group', level: 2, label: '<img src=x onerror=alert(1)>', implementing_agency: null, funder: null },
      { kind: 'item"><script>', level: 3, label: 'One (1) <script>alert("x")</script> @ ₱1.00', implementing_agency: 0, funder: 1 },
    ],
    footer: { title: '', columns: [], values: [] },
    signatories: [],
  });
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.match(html, /class="k-item&quot;&gt;&lt;script&gt;"/);
  // The official column headers stay.
  assert.match(html, /<th scope="col">Implementing Agency<\/th><th scope="col">MOST R&amp;D<\/th>/);
});

test('browser CSV cells cannot start a formula', () => {
  assert.equal(csvCell('=HYPERLINK("http://x")'), '"\'=HYPERLINK(""http://x"")"');
  assert.equal(csvCell('+cmd'), "'+cmd");
  assert.equal(csvCell('-2+3'), "'-2+3");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('\tx'), "'\tx");
  assert.equal(csvCell('  =1'), "'  =1");
  assert.equal(csvCell('-1500.00'), '-1500.00');
  assert.equal(csvCell(-1500.5), '-1500.5');
  assert.equal(csvCell('Project Leader, part-time'), '"Project Leader, part-time"');
  assert.equal(csvCell(null), '');
  assert.equal(csvRows([{ 'Line Item': '=1+1', Allocated: 100 }], ['Line Item', 'Allocated']), "Line Item,Allocated\n'=1+1,100");
});
