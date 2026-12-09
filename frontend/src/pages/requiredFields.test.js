import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { academicUnitErrors } from '../lib/academicUnits.js';

// Panel comments: a red "*" on every required field (none on optional ones),
// and the college / unit placeholder is not an option in the list. No JSX
// renderer is set up for node:test, so components are checked as source.
const SRC = fileURLToPath(new URL('..', import.meta.url));
const source = (path) => readFileSync(join(SRC, path), 'utf8');

/** Each <AuthField …> opening tag in a page, keyed by its id. */
function authFields(text) {
  const fields = {};
  for (const match of text.matchAll(/<AuthField\b([\s\S]*?)>/g)) {
    const id = match[1].match(/\bid="([^"]+)"/)?.[1];
    if (id) fields[id] = match[1];
  }
  return fields;
}
const isRequired = (props) => /(^|\s)required(\s|$)/.test(props);

test('one required marker: FormLabel and the sign-in AuthField both use RequiredMark', () => {
  const field = source('components/FormField.jsx');
  assert.match(field, /export function RequiredMark\(\) \{\s*return <><span className="form-label-required" aria-hidden="true"> \*<\/span><span className="pa-sr-only"> \(required\)<\/span><\/>;/);
  assert.match(field, /\{required && <RequiredMark \/>\}/);
  const auth = source('components/auth/AuthPage.jsx');
  assert.match(auth, /<label className="signin-label" htmlFor=\{id\}>\{label\}\{required && <RequiredMark \/>\}<\/label>/);
});

test('Create account: every required field has "*", Middle name has none', () => {
  const page = source('pages/Register.jsx');
  const fields = authFields(page);
  const required = ['reg-first-name', 'reg-last-name', 'reg-email', 'reg-contact', 'reg-position', 'reg-college', 'reg-department', 'reg-office', 'reg-password', 'reg-confirm-password'];
  for (const id of required) {
    assert.ok(fields[id], `${id} is on the page`);
    assert.ok(isRequired(fields[id]), `${id} is marked required`);
  }
  assert.ok(fields['reg-middle-name'], 'Middle name is on the page');
  assert.equal(isRequired(fields['reg-middle-name']), false, 'Middle name is optional: no "*"');
  // Every AuthField on the page is either listed above or Middle name.
  assert.deepEqual(Object.keys(fields).sort(), [...required, 'reg-middle-name'].sort());
  // The terms checkbox is required too, and the note sits above the form.
  assert.match(page, /\(Data Privacy Act of 2012\)\.\s*<RequiredMark \/>/);
  assert.match(page, /<form className="signin-form signin-form--register"[^>]*>\s*<RequiredNote className="signin-hint" \/>/);
});

test('Sign in and Forgot password: the email, code and new passwords have "*"', () => {
  const login = authFields(source('pages/Login.jsx'));
  assert.ok(isRequired(login['login-email']));
  assert.ok(isRequired(login['login-password']));
  const forgotText = source('pages/ForgotPassword.jsx');
  const forgot = authFields(forgotText);
  for (const id of ['forgot-email', 'reset-password', 'reset-confirm-password']) assert.ok(isRequired(forgot[id]), id);
  assert.match(forgotText, /htmlFor="reset-code">Enter code<RequiredMark \/><\/label>/);
});

test('"Fields marked * are required." above each long form', () => {
  assert.match(source('components/FormField.jsx'), /Fields marked <span className="form-label-required" aria-hidden="true">\*<\/span>/);
  for (const path of [
    'pages/Register.jsx',
    'components/program/ProgramAddUserModal.jsx',
    'components/program/ProjectSetup.jsx',
    'components/leader/RecordExpenseDialog.jsx',
    'components/assistant/PurchaseRequestDialog.jsx',
    'components/leader/BudgetRequestDialog.jsx',
  ]) {
    assert.match(source(path), /<RequiredNote\b/, path);
  }
});

test('college / unit: the placeholder is blank and never an option in the list', () => {
  const register = source('pages/Register.jsx');
  const shared = source('components/AcademicUnitFields.jsx');
  for (const [path, text] of [['pages/Register.jsx', register], ['components/AcademicUnitFields.jsx', shared]]) {
    assert.doesNotMatch(text, /Select a college or unit/, path);
  }
  // Disabled + hidden: shown as the empty value, not in the opened list. No college is pre-chosen.
  assert.match(register, /<option value="" disabled hidden>\{units \? '' : 'Loading colleges and units…'\}<\/option>/);
  assert.match(register, /college: '',/);
  assert.match(shared, /required \? <option value="" disabled hidden><\/option> : <option value=""><\/option>/);
});

test('dashboards: big peso KPIs, wallet amounts and long names stay inside their boxes', () => {
  const css = source('styles/global.css');
  // KPI value sized by its card (container query), not the window.
  assert.match(css, /\.program-shell \.pl-kpi\{[^}]*min-width:0;container-type:inline-size\}/);
  assert.match(css, /\.pl-kpi \.pl-kpi-value\{font-size:clamp\(19px,11\.5cqi,34px\)\}/);
  // Funding sources: Allocated / Released wrap instead of spilling out.
  assert.match(css, /\.pl-wallet-split\{display:flex;flex-wrap:wrap;/);
  // Header chip: long names end in an ellipsis; hidden on small screens (the rule must win over span:not(.program-avatar)).
  assert.match(css, /\.program-user-chip \.program-user-chip-text>b,\s*\.program-user-chip \.program-user-chip-text>span\{overflow:hidden;text-overflow:ellipsis\}/);
  assert.match(css, /\.program-shell \.program-user-chip \.program-user-chip-text\{display:none\}/);
  assert.match(source('layouts/RoleShell.jsx'), /className="program-user-chip"\s*title=\{user\?\.name \?\? fallbackName\}/);
  assert.match(source('pages/dashboards/ProjectLeaderDashboard.jsx'), /<span title=\{item\.description\}>\{item\.description\}<\/span>/);
});

test('college / unit is still required: blank gives the same error as before', () => {
  const list = { units: [{ name: 'College of Law', departments: [], other: false }], other: { name: 'Other office / unit', office_label: 'Office or unit name', office_max: 150 } };
  assert.deepEqual(academicUnitErrors({ college: '', department: '', officeName: '' }, list), { college: 'Select your college or unit.' });
  // Register still runs that rule on submit.
  assert.match(source('pages/Register.jsx'), /return academicUnitErrors\(data, units\)\[UNIT_ERROR_KEY\[name\]\] \?\? '';/);
});
