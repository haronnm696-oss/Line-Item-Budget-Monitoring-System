import assert from 'node:assert/strict';
import test from 'node:test';
import { displayName, middleInitial, nameParts } from './displayName.js';
import { MIDDLE_NAME_MAX, NAME_MESSAGE, middleNameError, passwordRules } from './authValidation.js';

test('the display name is "First M. Last", or "First Last" with no middle name', () => {
  assert.equal(displayName('Juan', 'Domingo', 'Dela Cruz'), 'Juan D. Dela Cruz');
  assert.equal(displayName('Juan', '', 'Dela Cruz'), 'Juan Dela Cruz');
  assert.equal(displayName('Juan', null, 'Dela Cruz'), 'Juan Dela Cruz');
  assert.equal(displayName('Juan', '   ', 'Dela Cruz'), 'Juan Dela Cruz');
  assert.equal(displayName('  Ana  Maria ', ' reyes ', ' Lim '), 'Ana Maria R. Lim');
});

test('a two-word middle name gives one initial', () => {
  assert.equal(middleInitial('De la Paz'), 'D.');
  assert.equal(displayName('Maria', 'De la Paz', 'Santos'), 'Maria D. Santos');
  assert.equal(middleInitial('élan'), 'É.');
  assert.equal(middleInitial(''), '');
});

test('Edit user opens with saved name parts, or splits an older full name without losing words', () => {
  assert.deepEqual(
    nameParts({ name: 'Juan D. Dela Cruz', first_name: 'Juan', middle_name: 'Domingo', last_name: 'Dela Cruz' }),
    { first: 'Juan', middle: 'Domingo', last: 'Dela Cruz' },
  );
  assert.deepEqual(nameParts({ name: 'Maria Clara Santos' }), { first: 'Maria Clara', middle: '', last: 'Santos' });
  assert.deepEqual(nameParts({ name: 'Madonna' }), { first: 'Madonna', middle: '', last: '' });
  // Rebuilt from the split parts, the name is unchanged.
  const parts = nameParts({ name: 'Maria Clara Santos' });
  assert.equal(displayName(parts.first, parts.middle, parts.last), 'Maria Clara Santos');
});

test('the middle name is optional but uses the name characters and a 100-character cap', () => {
  assert.equal(middleNameError(''), '');
  assert.equal(middleNameError('   '), '');
  assert.equal(middleNameError('De la Paz'), '');
  assert.equal(middleNameError("O'Neil-Santos"), '');
  assert.equal(middleNameError('D0mingo'), NAME_MESSAGE);
  assert.equal(middleNameError('Domingo!'), NAME_MESSAGE);
  assert.match(middleNameError('a'.repeat(MIDDLE_NAME_MAX + 1)), /100 characters/);
  // A saved value is accepted while unchanged.
  assert.equal(middleNameError('X1', { original: 'X1' }), '');
});

test('a password containing the middle name fails the "Not your name or email" rule', () => {
  const personal = (password, middle) => passwordRules(password, 'Juan', 'Dela Cruz', 'juan@example.com', middle)
    .find((rule) => rule.key === 'personal').met;
  assert.equal(personal('Xdomingo#2026', 'Domingo'), false);
  assert.equal(personal('Qdelapaz#2026', 'De la Paz'), false);
  assert.equal(personal('Vq7#mLp2!xRt9z', 'Domingo'), true);
  // Without a middle name the rule is as before.
  assert.equal(personal('Xdomingo#2026', ''), true);
});
