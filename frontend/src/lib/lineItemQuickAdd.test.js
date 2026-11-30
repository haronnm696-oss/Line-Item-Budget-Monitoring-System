import assert from 'node:assert/strict';
import test from 'node:test';

import {
  OTHER, afterLineItemSave, anotherShortcutHint, duplicateLineItemForm, firstEmptyField, formForNextItem, groupLists,
  initialLineItemForm, lineItemBody, lineItemKeyAction, sameClassification, savedNextText,
} from './lineItemForm.js';
import { lineItemActions } from './projectRowActions.js';
import { canAddLineItems } from './libStatus.js';
import { createSubmitGuard } from './submitGuard.js';

const LISTS = groupLists({
  expense_groups: {
    groups: { PS: ['Honoraria'], MOOE: ['Traveling Expenses', 'Supplies and Materials Expenses', 'Utilities'] },
    subgroups: { 'Supplies and Materials Expenses': ['Office Supplies Expenses'] },
    other_max: 80,
  },
});

const FILLED = {
  category_type: 'MOOE', cost_type: 'Indirect', group_choice: 'Supplies and Materials Expenses', group_other: '',
  subgroup_choice: 'Office Supplies Expenses', subgroup_other: '', line_item_name: 'Bond paper', quantity: '10',
  rate: '250.00', rate_period: 'month', periods: '3', implementing_agency_amount: '1,000.00',
};

const ITEM = {
  id: 7, type: 'PS', cost_type: 'Direct', group: 'Honoraria', subgroup: null, name: 'Project Leader',
  quantity: 1, rate: 8800, rate_period: 'month', periods: 12, implementing_agency_amount: 500, funder_amount: 105600, allocated: 106100,
};

test('"Save and add another" keeps the classification and clears the item fields', () => {
  const after = afterLineItemSave(FILLED, { ok: true, another: true, name: 'Bond paper' });
  assert.equal(after.close, false);
  assert.deepEqual(after.form, {
    category_type: 'MOOE', cost_type: 'Indirect', group_choice: 'Supplies and Materials Expenses', group_other: '',
    subgroup_choice: 'Office Supplies Expenses', subgroup_other: '',
    line_item_name: '', quantity: '', rate: '', rate_period: '', periods: '', implementing_agency_amount: '',
  });
  assert.equal(after.flash, '✓ Saved: Bond paper — add the next one');
  assert.equal(savedNextText('  Fare '), '✓ Saved: Fare — add the next one');
  // An "Other" group typed by hand is kept too.
  const other = formForNextItem({ ...FILLED, group_choice: OTHER, group_other: 'Representation' });
  assert.equal(other.group_other, 'Representation');
  // Focus goes to Item.
  assert.equal(firstEmptyField(after.form), 'line_item_name');
});

test('the "(kept)" mark follows the classification', () => {
  const next = formForNextItem(FILLED);
  assert.equal(sameClassification(next, next), true);
  assert.equal(sameClassification({ ...next, line_item_name: 'Ink' }, next), true);
  assert.equal(sameClassification({ ...next, category_type: 'PS' }, next), false);
  assert.equal(sameClassification(next, null), false);
});

test('a failed save keeps every typed value; Add closes', () => {
  const failed = afterLineItemSave(FILLED, { ok: false, another: true, name: 'Bond paper' });
  assert.equal(failed.form, FILLED);
  assert.equal(failed.close, false);
  assert.equal(failed.flash, null);
  assert.deepEqual(afterLineItemSave(FILLED, { ok: true, another: false }), { form: FILLED, close: true, flash: null });
});

test('Duplicate pre-fills the Add dialog with " (copy)" and saves nothing', () => {
  const { form, notice } = duplicateLineItemForm(ITEM, LISTS);
  assert.equal(notice, null);
  assert.equal(form.line_item_name, 'Project Leader (copy)');
  assert.deepEqual(
    [form.category_type, form.cost_type, form.group_choice, form.quantity, form.rate, form.rate_period, form.periods, form.implementing_agency_amount],
    ['PS', 'Direct', 'Honoraria', '1', '8,800.00', 'month', '12', '500.00'],
  );
  // The same body as the original except the name.
  assert.deepEqual({ ...lineItemBody(form), line_item_name: ITEM.name }, lineItemBody(initialLineItemForm(ITEM, LISTS).form));
  // Kept within 150 characters.
  assert.equal(duplicateLineItemForm({ ...ITEM, name: 'x'.repeat(150) }, LISTS).form.line_item_name.length, 150);

  // The row menu only opens the dialog: no URL, nothing sent.
  const duplicate = lineItemActions(ITEM, { duplicate: true }).find((action) => action.key === 'duplicate');
  assert.deepEqual(duplicate.dialog, { kind: 'line', copyOf: ITEM });
  assert.equal('url' in duplicate.dialog, false);
});

test('Duplicate (and Import) are hidden when the LIB is Submitted or Approved', () => {
  assert.equal(canAddLineItems({ status: 'draft', can_edit: true }), true);
  assert.equal(canAddLineItems({ status: 'returned', can_edit: true }), true);
  assert.equal(canAddLineItems({ status: 'submitted', can_edit: false }), false);
  assert.equal(canAddLineItems({ status: 'approved', can_edit: false }), false);
  assert.equal(canAddLineItems({ status: 'submitted', can_edit: true }), false);
  assert.equal(canAddLineItems({ status: 'draft', can_edit: false }), false);
  assert.equal(canAddLineItems(null), false);
  const keys = (options) => lineItemActions(ITEM, options).map((action) => action.key);
  assert.deepEqual(keys({ duplicate: false }), ['edit', 'remove']);
  assert.deepEqual(keys({ duplicate: true }), ['edit', 'duplicate', 'remove']);
});

test('no double submit: a second save while one runs is refused', () => {
  const guard = createSubmitGuard();
  assert.equal(guard.start(), true);
  assert.equal(guard.start(), false);
  assert.equal(guard.running, true);
  guard.finish();
  assert.equal(guard.start(), true);
});

test('Enter = Add, Ctrl/Cmd+Enter = Save and add another', () => {
  const input = { tagName: 'INPUT', type: 'text' };
  assert.equal(lineItemKeyAction({ key: 'Enter', target: input }, { adding: true }), 'save');
  assert.equal(lineItemKeyAction({ key: 'Enter', ctrlKey: true, target: input }, { adding: true }), 'another');
  assert.equal(lineItemKeyAction({ key: 'Enter', metaKey: true, target: { tagName: 'SELECT' } }, { adding: true }), 'another');
  assert.equal(lineItemKeyAction({ key: 'Enter', ctrlKey: true, target: input }, { adding: false }), 'save');
  assert.equal(lineItemKeyAction({ key: 'Enter', target: { tagName: 'SELECT' } }, { adding: true }), null);
  assert.equal(lineItemKeyAction({ key: 'Enter', target: { tagName: 'BUTTON', type: 'button' } }, { adding: true }), null);
  assert.equal(lineItemKeyAction({ key: 'Enter', isComposing: true, target: input }, { adding: true }), null);
  assert.equal(lineItemKeyAction({ key: 'a', target: input }, { adding: true }), null);
  assert.equal(anotherShortcutHint('Win32'), 'Ctrl+Enter = add another');
  assert.equal(anotherShortcutHint('MacIntel'), '⌘+Enter = add another');
});

test('the dialog opens on the first empty required field', () => {
  assert.equal(firstEmptyField(initialLineItemForm(null, LISTS).form), 'expense_group');
  assert.equal(firstEmptyField({ ...FILLED, group_choice: OTHER, group_other: ' ' }), 'group_other');
  assert.equal(firstEmptyField({ ...FILLED, line_item_name: '' }), 'line_item_name');
  assert.equal(firstEmptyField({ ...FILLED, quantity: '' }), 'quantity');
  assert.equal(firstEmptyField({ ...FILLED, rate: '' }), 'rate');
  assert.equal(firstEmptyField({ ...FILLED, periods: '' }), 'periods');
  assert.equal(firstEmptyField({ ...FILLED, rate_period: '', periods: '' }), 'line_item_name');
});
