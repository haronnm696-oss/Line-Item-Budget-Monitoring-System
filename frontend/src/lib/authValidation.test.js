import assert from 'node:assert/strict';
import test from 'node:test';

import {
  friendlyRegisterError,
  isPersonalPassword,
  isValidEmployeeId,
  isEmailFormat,
  isValidLoginEmail,
  contactNumberCounter,
  contactNumberError,
  formatContactNumber,
  CONTACT_NUMBER_MESSAGE,
  isValidContactNumber,
  mapRegisterFieldErrors,
  nameError,
  NAME_MESSAGE,
  pasteContactNumber,
  sanitizeContactNumber,
  passwordRules,
  positionError,
  POSITION_MESSAGE,
} from './authValidation.js';
import { readFileSync } from 'node:fs';

test('a contact number is shown as 09XX XXX XXXX (the stored value stays digits)', () => {
  assert.equal(formatContactNumber('09171234567'), '0917 123 4567');
  assert.equal(formatContactNumber('0917123'), '0917 123');
  assert.equal(formatContactNumber('09171'), '0917 1');
  assert.equal(formatContactNumber('0917'), '0917');
  assert.equal(formatContactNumber(''), '');
  assert.equal(formatContactNumber(null), '');
  // An older saved value that is not digits only is shown as it is.
  assert.equal(formatContactNumber('+63 917 123 4567'), '+63 917 123 4567');
  // Typing into the grouped field gives the digits back.
  assert.equal(sanitizeContactNumber('0917 123 45678'), '09171234567');
});

test('a name uses letters, spaces, periods, commas, apostrophes and hyphens (same rule as the server)', () => {
  assert.equal(NAME_MESSAGE, 'Use letters, spaces, periods, commas, apostrophes and hyphens only.');
  for (const value of ['Ma. Cristina', 'Dela Cruz', 'Dela Cruz, Jr.', 'Juan Cruz, PhD', "O'Neil", 'O’Neil', 'Niño', 'Niño', 'Al-Rashid', '  Ana  ']) {
    assert.equal(nameError(value), '', value);
  }
  for (const value of ['Hafsah333???', 'Ga(4556)??', '...', ',,,', '123', "-'-", 'Ana_Cruz', 'Ana@Cruz']) {
    assert.equal(nameError(value), NAME_MESSAGE, value);
  }
  // Empty: the form's own "required" message.
  assert.equal(nameError(''), '');
  // Edit details: a saved name is kept while unchanged.
  assert.equal(nameError('Hafsah333???', { original: 'Hafsah333???' }), '');
  assert.equal(nameError('Hafsah333??', { original: 'Hafsah333???' }), NAME_MESSAGE);
});

test('Create account, Add user and Edit details check the name before sending', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const register = read('../pages/Register.jsx');
  assert.match(register, /'Enter your first name\.'/);
  assert.equal(register.match(/return value \? nameError\(value\) :/g).length, 2);
  assert.match(read('../components/program/ProgramAddUserModal.jsx'), /for \(const key of \['first_name', 'last_name'\]\) \{\s*const message = nameError\(values\[key\]\);/);
  // Edit details: First / Middle / Last name, each kept while unchanged.
  const manage = read('../components/program/ProgramUserManage.jsx');
  assert.match(manage, /nameError\(form\.first_name, \{ original: initialNames\.first \}\)/);
  assert.match(manage, /middleNameError\(form\.middle_name, \{ original: initialNames\.middle \}\)/);
  assert.match(manage, /nameError\(form\.last_name, \{ original: initialNames\.last \}\)/);
});

test('position must be a 2-100 character job title, never an email (same rule as the server)', () => {
  assert.equal(POSITION_MESSAGE, 'Enter your job position, e.g. Instructor I');
  for (const value of ['', '   ', 'nora@example.com', 'Instructor@CNSM']) {
    assert.equal(positionError(value), POSITION_MESSAGE, JSON.stringify(value));
  }
  assert.equal(positionError('a'), 'Position must be 2 to 100 characters.');
  assert.equal(positionError('a'.repeat(101)), 'Position must be 2 to 100 characters.');
  const charsMessage = "Position may use letters, numbers, spaces and . , - ' ( ) / & only.";
  assert.equal(positionError('Instructor <b>'), charsMessage);
  assert.equal(positionError('Dean; DROP'), charsMessage);
  // "&" is allowed; "@" still is not.
  assert.equal(positionError('R&D Officer'), '');
  assert.equal(positionError('R&D@Officer'), POSITION_MESSAGE);
  assert.equal(positionError('&'), 'Position must be 2 to 100 characters.');
  for (const value of ['Instructor I', 'Professor VI', 'Asst. Prof. (Part-time)', "Dean's Office Staff / Clerk", 'Señor Researcher, CNSM', '  Instructor I  ', 'R&D Officer', 'Research & Extension Staff']) {
    assert.equal(positionError(value), '', value);
  }
});

test('Create account asks for the role on the project instead of a position', () => {
  const register = readFileSync(new URL('../pages/Register.jsx', import.meta.url), 'utf8');
  // No Position field, state, check or payload.
  assert.doesNotMatch(register, /reg-position|positionError|POSITION_MAX|position:|'position'|"Position"/);
  // A required select with the placeholder first, then the roles from lib/roles.
  assert.match(register, /id="reg-role"\s+label="Role on the project"\s+required/);
  assert.match(register, /<option value="">Choose your role<\/option>\s*\{REGISTER_ROLE_OPTIONS\.map/);
  assert.match(register, /import \{ REGISTER_ROLE_OPTIONS \} from '\.\.\/lib\/roles';/);
  // No helper text under the role field; only the error describes it.
  assert.doesNotMatch(register, /ROLE_HELP|reg-role-hint|Your role on the research project/);
  assert.match(register, /aria-describedby=\{describedBy\('role', 'reg-role-error'\)\}/);
  // The placeholder is not an answer.
  assert.match(register, /case 'role':[^\n]*\n[^\n]*\n\s*return ROLE_SLUGS\.has\(value\) \? '' : CHOOSE_ROLE;/);
  assert.match(register, /const CHOOSE_ROLE = 'Choose your role\.';/);
  // Sent as the role slug, mapped back for server errors.
  assert.match(register, /role: formData\.role,/);
  assert.match(register, /role: 'role',/);
});

test('registration and admin-created accounts accept any valid email address', () => {
  for (const email of ['name@s.msumain.edu.ph', 'name@msumain.edu.ph', 'name@gmail.com', 'name@yahoo.com']) {
    assert.equal(isEmailFormat(email), true, email);
  }
  assert.equal(isEmailFormat('not-an-email'), false);
  assert.equal(isEmailFormat('name@nodot'), false);
  assert.equal(isEmailFormat(''), false);
});

test('login accepts any valid email address', () => {
  assert.equal(isValidLoginEmail('name@gmail.com'), true);
  assert.equal(isValidLoginEmail('name@yahoo.com'), true);
  assert.equal(isValidLoginEmail('name@s.msumain.edu.ph'), true);
  assert.equal(isValidLoginEmail('name@msumain.edu.ph'), true);
  assert.equal(isValidLoginEmail('not-an-email'), false);
  assert.equal(isValidLoginEmail(''), false);
});

test('contact number: exactly 11 digits starting with 09', () => {
  assert.equal(isValidContactNumber('09171234567'), true);
  assert.equal(isValidContactNumber('0917123456'), false); // 10 digits
  assert.equal(isValidContactNumber('091712345678'), false); // 12 digits
  assert.equal(isValidContactNumber('0917123456a'), false); // letters
  assert.equal(isValidContactNumber('19171234567'), false); // not 09
  assert.equal(isValidContactNumber('08171234567'), false);
  assert.equal(isValidContactNumber('+639171234567'), false);
  assert.equal(isValidContactNumber(''), false);
});

test('the input keeps digits only and stops at 11', () => {
  assert.equal(sanitizeContactNumber('0917-123-4567'), '09171234567'); // pasted
  assert.equal(sanitizeContactNumber('0917 123 4567'), '09171234567');
  assert.equal(sanitizeContactNumber('09a17b1234567'), '09171234567');
  assert.equal(sanitizeContactNumber('0917123456789'), '09171234567');
  assert.equal(sanitizeContactNumber('+63 917 123 4567'), '09171234567');
  assert.equal(sanitizeContactNumber(''), '');
  assert.equal(contactNumberCounter('0917123'), '7/11');
  assert.equal(contactNumberCounter(''), '0/11');
});

test('contact number errors: optional stays optional, legacy kept only while unchanged', () => {
  assert.equal(contactNumberError('09171234567'), '');
  assert.equal(contactNumberError(''), '');
  assert.equal(contactNumberError('', { required: true }), 'Enter your contact number.');
  assert.equal(contactNumberError('0917123456'), CONTACT_NUMBER_MESSAGE);
  assert.equal(CONTACT_NUMBER_MESSAGE, 'Enter an 11-digit mobile number starting with 09');
  // Edit: an unchanged legacy number is allowed; a changed one must match.
  assert.equal(contactNumberError('+63 917 123 4567', { original: '+63 917 123 4567' }), '');
  assert.equal(contactNumberError('639171234', { original: '+63 917 123 4567' }), CONTACT_NUMBER_MESSAGE);
  assert.equal(contactNumberError('09181234567', { original: '+63 917 123 4567' }), '');
});

test('requires employee IDs in MSU-##### format', () => {
  assert.equal(isValidEmployeeId('MSU-04182'), true);
  assert.equal(isValidEmployeeId('msu-04182'), false);
  assert.equal(isValidEmployeeId('MSU-4182'), false);
  assert.equal(isValidEmployeeId('MSU-041820'), false);
});

test('rejects passwords containing the user name or email local part', () => {
  assert.equal(isPersonalPassword('Juan123!', 'Juan', 'Dela Cruz', 'juan@msumain.edu.ph'), false);
  assert.equal(isPersonalPassword('DelaCruz123!', 'Juan', 'Dela Cruz', 'juan@msumain.edu.ph'), false);
  assert.equal(isPersonalPassword('juan123!', 'Juan', 'Dela Cruz', 'juan@msumain.edu.ph'), false);
  assert.equal(isPersonalPassword('SafePass123!', 'Juan', 'Dela Cruz', 'juan@msumain.edu.ph'), true);
  assert.equal(isPersonalPassword('', 'Juan', 'Dela Cruz', 'juan@msumain.edu.ph'), false);
});

test('returns the four required password rules with exact labels', () => {
  const rules = passwordRules('SafePass123!', 'Juan', 'Dela Cruz', 'juan@msumain.edu.ph');
  assert.deepEqual(
    rules.map((rule) => rule.label),
    ['8+ characters', 'A number', 'A symbol', 'Not your name or email'],
  );
  assert.equal(rules.every((rule) => rule.met), true);
  assert.equal(
    passwordRules('short', 'Juan', 'Dela Cruz', 'juan@msumain.edu.ph').map((rule) => rule.met).join(','),
    'false,false,false,true',
  );
});

test('maps duplicate server messages to clear field errors', () => {
  assert.equal(
    friendlyRegisterError('email', 'The email has already been taken.'),
    'An account with this email already exists.',
  );
  assert.equal(
    friendlyRegisterError('employee_id', 'The employee id has already been taken.'),
    'This employee ID is already registered.',
  );
  assert.equal(
    friendlyRegisterError('contact_number', 'Any server text'),
    'Enter an 11-digit mobile number starting with 09',
  );
  assert.equal(
    friendlyRegisterError('email', 'The email field format is invalid.'),
    'Enter a valid email address.',
  );
  assert.equal(friendlyRegisterError('first_name', 'The first name is required.'), 'The first name is required.');
});

test('maps the backend error bag to friendly per-field messages', () => {
  const mapped = mapRegisterFieldErrors({
    email: ['The email has already been taken.'],
    first_name: ['The first name field is required.'],
  });
  assert.deepEqual(mapped, {
    email: 'An account with this email already exists.',
    first_name: 'The first name field is required.',
  });
});

test('a pasted "0917-123-4567" becomes 09171234567 (before maxLength can cut it)', () => {
  assert.equal(pasteContactNumber('', '0917-123-4567', 0, 0), '09171234567');
  assert.equal(pasteContactNumber('0917', '-123-4567', 4, 4), '09171234567');
  assert.equal(pasteContactNumber('09999999999', '0917-123-4567', 0, 11), '09171234567'); // replaces a selection
  assert.equal(pasteContactNumber('', '+63 917 123 4567'), '09171234567');
});
