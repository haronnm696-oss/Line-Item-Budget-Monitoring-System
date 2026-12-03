import assert from 'node:assert/strict';
import test from 'node:test';
import {
  editedSince, errorList, fieldRows, generalMessage, invalidProps, pickFirstInvalid, revealFirstError, summaryTitle,
} from './formErrors.js';

const FIELDS = [
  ['date', 'x-date', 'Date'],
  ['amount', 'x-amount', 'Amount'],
  ['payee', 'x-payee', 'Payee'],
];

test('the summary counts the wrong fields', () => {
  assert.equal(summaryTitle(errorList(FIELDS, { date: 'a' })), '1 field needs attention:');
  assert.equal(summaryTitle(errorList(FIELDS, { date: 'a', amount: 'b', payee: 'c' })), '3 fields need attention:');
});

test('the lines follow the order of the form, not of the errors', () => {
  assert.deepEqual(errorList(FIELDS, { payee: 'c', date: 'a' }), [
    { id: 'x-date', label: 'Date' },
    { id: 'x-payee', label: 'Payee' },
  ]);
});

test('a fixed field leaves the summary, and no errors means no lines', () => {
  assert.equal(errorList(FIELDS, { date: 'a', amount: 'b' }).length, 2);
  assert.equal(errorList(FIELDS, { date: '', amount: 'b' }).length, 1);
  assert.deepEqual(errorList(FIELDS, { date: '', amount: undefined }), []);
  assert.equal(summaryTitle([]), '');
});

test('an error without a field is a line without a link and is not counted', () => {
  const lines = errorList(FIELDS, { project: 'The project is closed.', date: 'a' });
  assert.deepEqual(lines, [{ id: 'x-date', label: 'Date' }, { id: null, label: 'The project is closed.' }]);
  assert.equal(summaryTitle(lines), '1 field needs attention:');
});

test('two keys of one control give one line', () => {
  const rows = [['a', 'x-file', 'File'], ['b', 'x-file', 'File']];
  assert.equal(errorList(rows, { a: '1', b: '2' }).length, 1);
});

test('fieldRows, generalMessage, editedSince and invalidProps', () => {
  assert.deepEqual(fieldRows('pn-', [['bank', 'Bank']]), [['bank', 'pn-bank', 'Bank']]);
  // The message a field already shows is not repeated.
  assert.equal(generalMessage('Too large.', { amount: 'Too large.' }), '');
  assert.equal(generalMessage('Server is down.', {}), 'Server is down.');
  assert.deepEqual(editedSince({ a: '1', b: '2' }, { a: '1', b: '3' }), { b: true });
  assert.deepEqual(invalidProps('x', 'Wrong'), { 'aria-invalid': true, 'aria-describedby': 'x-error' });
  assert.deepEqual(invalidProps('x', '', 'x-hint'), { 'aria-invalid': undefined, 'aria-describedby': 'x-hint' });
});

test('the first wrong field is the first one that can take the focus', () => {
  const off = { disabled: true };
  const first = { disabled: false };
  assert.equal(pickFirstInvalid([off, first, { disabled: false }]), first);
  assert.equal(pickFirstInvalid([]), null);
});

test('revealFirstError scrolls to the first wrong field, then focuses it', (t) => {
  t.after(() => { delete globalThis.window; });
  globalThis.window = {};
  const calls = [];
  const control = (name) => ({
    disabled: false,
    closest: () => null,
    scrollIntoView: (options) => calls.push([name, 'scroll', options.block]),
    focus: (options) => calls.push([name, 'focus', options.preventScroll]),
  });
  const container = (found) => ({
    querySelectorAll(selector) {
      assert.equal(selector, '[aria-invalid="true"]');
      return found;
    },
  });
  assert.equal(revealFirstError(container([control('date'), control('amount')])), true);
  assert.deepEqual(calls, [['date', 'scroll', 'center'], ['date', 'focus', true]]);
  assert.equal(revealFirstError(container([])), false);
  assert.equal(revealFirstError(null), false);
  assert.equal(calls.length, 2);
});
