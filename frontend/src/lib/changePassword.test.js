import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EMPTY_PASSWORD_FORM, PASSWORD_FIELDS, changePasswordErrors, newPasswordRules, serverPasswordErrors,
} from './changePassword.js';

const user = { name: 'Ana Cruz', email: 'ana@msumain.edu.ph' };
const form = (overrides) => ({ ...EMPTY_PASSWORD_FORM, ...overrides });
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('three password fields: current, new and confirm', () => {
  assert.deepEqual(PASSWORD_FIELDS.map((f) => f.key), ['current_password', 'password', 'password_confirmation']);
  assert.deepEqual(PASSWORD_FIELDS.map((f) => f.autoComplete), ['current-password', 'new-password', 'new-password']);
});

test('nothing filled: every field asks for a value', () => {
  assert.deepEqual(Object.keys(changePasswordErrors(form({}), user)), ['current_password', 'password', 'password_confirmation']);
});

test('the new password follows the registration rules', () => {
  const base = { current_password: 'Old-pass1!' };
  assert.ok(changePasswordErrors(form({ ...base, password: 'short1!', password_confirmation: 'short1!' }), user).password);
  assert.ok(changePasswordErrors(form({ ...base, password: 'NoSymbol123', password_confirmation: 'NoSymbol123' }), user).password);
  assert.ok(changePasswordErrors(form({ ...base, password: 'Ana-secret1!', password_confirmation: 'Ana-secret1!' }), user).password, 'contains the name');
  assert.deepEqual(changePasswordErrors(form({ ...base, password: 'Fresh-pass2!', password_confirmation: 'Fresh-pass2!' }), user), {});
  assert.deepEqual(newPasswordRules('Fresh-pass2!', user).map((r) => r.met), [true, true, true, true]);
});

test('the new password must differ from the current one and be confirmed', () => {
  assert.equal(
    changePasswordErrors(form({ current_password: 'Old-pass1!', password: 'Old-pass1!', password_confirmation: 'Old-pass1!' }), user).password,
    'Choose a new password that is different from your current one.',
  );
  assert.equal(
    changePasswordErrors(form({ current_password: 'Old-pass1!', password: 'Fresh-pass2!', password_confirmation: 'Fresh-pass3!' }), user).password_confirmation,
    'The passwords do not match.',
  );
});

test('server errors map to the fields (a wrong current password, a confirmation)', () => {
  const error = (errors) => ({ cause: { response: { status: 422, data: { errors } } } });
  assert.deepEqual(serverPasswordErrors(error({ current_password: ['Your current password is incorrect.'] })), {
    current_password: 'Your current password is incorrect.',
  });
  assert.deepEqual(serverPasswordErrors(error({ password: ['The password confirmation does not match.'] })), {
    password_confirmation: 'The password confirmation does not match.',
  });
  assert.deepEqual(serverPasswordErrors(new Error('offline')), {});
});

test('the Profile page shows the Change password card under the photo card', () => {
  const page = source('../pages/Profile.jsx');
  const photo = page.indexOf('aria-label="Your profile"');
  const card = page.indexOf('<ChangePasswordCard');
  assert.ok(photo > 0 && card > photo, 'card after the photo card');

  const component = source('../components/ChangePasswordCard.jsx');
  assert.match(component, />Change password</);
  assert.match(component, /type=\{shown\[key\] \? 'text' : 'password'\}/);
  assert.match(component, /\{shown\[key\] \? 'Hide' : 'Show'\}/);
  assert.match(component, /type="submit"[^>]*>\s*\{saving \? 'Saving…' : 'Save'\}/);
  assert.match(source('../api/profile.js'), /ENDPOINTS\.profilePassword/);
  assert.match(source('../api/endpoints.js'), /profilePassword: '\/api\/profile\/password'/);
});
