import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// No JSX renderer is set up for node:test, so these check the component sources.
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** The JSX of the <input …/> whose id is `id` (not a wrapper with the same id prop). */
function inputTag(code, id) {
  const match = code.match(new RegExp(`<input\\s+id="${id}"[\\s\\S]*?/>`));
  assert.ok(match, `input #${id} exists`);
  return match[0];
}

test('Register: Middle name sits between First and Last name in one row, optional, with the hint', () => {
  const register = source('./Register.jsx');
  const row = register.slice(register.indexOf('<div className="signin-grid-3">'), register.indexOf('<div className="signin-grid-2">'));
  const first = row.indexOf('id="reg-first-name"');
  const middle = row.indexOf('id="reg-middle-name"');
  const last = row.indexOf('id="reg-last-name"');
  assert.ok(first >= 0 && first < middle && middle < last, 'First · Middle · Last in one row');

  const input = inputTag(register, 'reg-middle-name');
  assert.doesNotMatch(input, /\brequired\b/, 'not required');
  assert.match(input, /placeholder="Santos"/);
  assert.match(register, /label="Middle name"\s+icon="user"/, 'same icon as the other name fields');
  assert.match(register, /hint=\{MIDDLE_NAME_HINT\}/);
  assert.match(source('../lib/authValidation.js'), /MIDDLE_NAME_HINT = 'Leave blank if you have none\.'/);
  // Sent to the server and validated with the shared rule.
  assert.match(register, /middle_name: formData\.middleName\.trim\(\)/);
  assert.match(register, /case 'middleName':\s*\/\/ Optional: blank is fine\.\s*return middleNameError\(value\);/);
  assert.match(source('../api/auth.js'), /middle_name: cleanMiddleName/);
});

test('Register: three columns on desktop, one on mobile', () => {
  const css = source('../styles/global.css');
  assert.match(css, /\.signin-grid-3\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css, /@media \(max-width: 599px\)\{\s*\.signin-grid-2,\s*\.signin-grid-3\{\s*grid-template-columns:1fr;/);
});

test('Add user: optional Middle name between First and Last name', () => {
  const modal = source('../components/program/ProgramAddUserModal.jsx');
  const input = inputTag(modal, 'pu-middle');
  assert.doesNotMatch(input, /\brequired\b/);
  assert.match(input, /placeholder="Santos"/);
  assert.match(modal, /<FormLabel htmlFor="pu-middle" optional>Middle name<\/FormLabel>/);
  assert.ok(modal.indexOf('htmlFor="pu-first"') < modal.indexOf('htmlFor="pu-middle"'));
  assert.ok(modal.indexOf('htmlFor="pu-middle"') < modal.indexOf('htmlFor="pu-last"'));
  // Never in the required list or the "required" message.
  assert.match(modal, /for \(const key of \['first_name', 'last_name', 'email', 'position', 'role'\]\)/);
  assert.doesNotMatch(modal, /REQUIRED_MESSAGE = '[^']*[Mm]iddle/);
  assert.match(modal, /middle_name: form\.middleName\.trim\(\) \|\| null/);
});

test('Edit user: First / Middle / Last name fields, the middle one optional', () => {
  const manage = source('../components/program/ProgramUserManage.jsx');
  const edit = manage.slice(manage.indexOf('export function EditDetailsDialog'), manage.indexOf('export function ChangeRoleDialog'));
  assert.match(edit, /textField\('first_name', 'First name'/);
  assert.match(edit, /textField\('middle_name', 'Middle name', 'text', 'off', \{\s*optional: true, hint: MIDDLE_NAME_HINT/);
  assert.match(edit, /textField\('last_name', 'Last name'/);
  assert.doesNotMatch(edit, /textField\('name'/, 'the single Full name field is gone');
  assert.match(edit, /required=\{!extra\.optional\}/);
  assert.match(edit, /middle_name: form\.middle_name\.trim\(\) \|\| null/);
  // Opens with the saved parts, or an older name split.
  assert.match(edit, /nameParts\(user\)/);
});

test('Profile: the name parts are shown read-only, including Middle name', () => {
  const profile = source('./Profile.jsx');
  assert.match(profile, /<dt>First name<\/dt><dd>\{user\?\.first_name \|\| '—'\}<\/dd>/);
  assert.match(profile, /<dt>Middle name<\/dt><dd>\{user\?\.middle_name \|\| 'None'\}<\/dd>/);
  assert.match(profile, /<dt>Last name<\/dt><dd>\{user\?\.last_name \|\| '—'\}<\/dd>/);
  assert.doesNotMatch(profile, /middle_name[^\n]*<input/, 'not editable here');
});

test('Pending registration review shows the middle name', () => {
  assert.match(
    source('../components/program/RegistrationReviewPanel.jsx'),
    /<dt>Middle name<\/dt><dd>\{user\.middle_name \|\| 'None'\}<\/dd>/,
  );
});
