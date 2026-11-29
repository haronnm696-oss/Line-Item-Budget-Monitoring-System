import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// No JSX renderer is set up for node:test, so these check the component sources.
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const register = source('./Register.jsx');
const successStart = register.indexOf('if (success) {');
const formStart = register.indexOf('<AuthHead eyebrow="Request access" title="Create an account">');
const successBlock = register.slice(successStart, register.indexOf('\n  }\n', successStart));
const formBlock = register.slice(register.lastIndexOf('<AuthPage', formStart), formStart);

test('the registration success state has exactly one "Back to sign in" control', () => {
  assert.ok(successStart > 0 && successBlock.includes('Registration submitted'));
  // The left panel gets no call to action here...
  assert.match(successBlock, /<AuthPage[^>]*brand=\{SUCCESS_BRAND\}/);
  assert.match(register, /const SUCCESS_BRAND = \{\};/);
  // ...so the right-side button is the only "Back to sign in".
  assert.equal(successBlock.match(/Back to sign in/g)?.length, 1);
  assert.match(successBlock, /<AuthPillButton[\s\S]*Back to sign in[\s\S]*<\/AuthPillButton>/);
});

test('the left panel button still shows on the register form', () => {
  assert.match(formBlock, /<AuthPage[^>]*brand=\{BRAND\}/);
  assert.match(register, /const BRAND = \{\s*cta: \{ to: '\/login', label: 'Back to sign in' \},\s*\};/);
  // The panel renders the call to action whenever one is given.
  assert.match(source('../components/auth/AuthPage.jsx'), /\{cta && \(\s*<Link to=\{cta\.to\} className="signin-brand__cta">/);
});

test('the submitted email is plain escaped text that wraps', () => {
  assert.match(successBlock, /<strong className="signin-success__email">\{submittedEmail\}<\/strong>/);
  assert.doesNotMatch(register, /dangerouslySetInnerHTML/);
  assert.match(source('../styles/global.css'), /\.signin-success__email\{[^}]*overflow-wrap:anywhere;/);
});
