import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  REQUEST_GONE,
  canApprove,
  emailVerified,
  formatContactDisplay,
  nameInitials,
  submittedText,
} from './registrationReview.js';

// No JSX renderer is set up for node:test, so the layout is checked through the sources.
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const panel = source('../components/program/RegistrationReviewPanel.jsx');
const usersPage = source('../pages/program/ProgramUsers.jsx');

test('initials come from the name', () => {
  assert.equal(nameInitials('Nora Applicant'), 'NA');
  assert.equal(nameInitials('  maria  de la cruz '), 'MC');
  assert.equal(nameInitials('Nora'), 'NO');
  assert.equal(nameInitials(''), '?');
});

test('the contact number is shown as +63 9XX XXX XXXX, other values as they are', () => {
  assert.equal(formatContactDisplay('09171234567'), '+63 917 123 4567');
  assert.equal(formatContactDisplay('+639171234567'), '+63 917 123 4567');
  assert.equal(formatContactDisplay('(082) 123-4567'), '(082) 123-4567');
  assert.equal(formatContactDisplay(''), '—');
  assert.equal(formatContactDisplay(null), '—');
});

test('"Submitted" says today, yesterday or the date, with the time (Philippine time)', () => {
  const now = new Date('2026-11-29T06:00:00Z'); // 2:00 PM in Manila
  assert.match(submittedText('2026-11-29T01:30:00Z', now), /^Submitted today, 9:30\sAM$/);
  assert.match(submittedText('2026-11-28T08:05:00Z', now), /^Submitted yesterday, 4:05\sPM$/);
  assert.match(submittedText('2026-11-14T02:30:00Z', now), /^Submitted Nov 14, 2026, 10:30\sAM$/);
  // 11:30 PM on the 28th UTC is the 29th in Manila.
  assert.match(submittedText('2026-11-28T23:30:00Z', now), /^Submitted today, 7:30\sAM$/);
  assert.equal(submittedText(null, now), 'Submitted —');
});

test('Approve needs an assignable role and no request in flight (the server rule)', () => {
  assert.equal(canApprove(''), false);
  assert.equal(canApprove('program-leader'), false);
  assert.equal(canApprove('admin'), false);
  for (const role of ['project-leader', 'research-assistant', 'researcher', 'finance-admin']) {
    assert.equal(canApprove(role), true, role);
    assert.equal(canApprove(role, true), false, `${role} while saving`);
  }
});

test('the Verified badge shows only when the data says the email was verified', () => {
  assert.equal(emailVerified({ email_verified: true }), true);
  assert.equal(emailVerified({ email_verified: false }), false);
  // Today's registrations payload has no such flag: no badge.
  assert.equal(emailVerified({ email: 'a@b.co', created_at: '2026-11-29T00:00:00Z' }), false);
  assert.equal(emailVerified(null), false);
  assert.match(panel, /\{emailVerified\(user\) && \(\s*<span className="rr-verified">/);
});

test('the modal has no Employee ID, no Registration chip and no "waiting since" text', () => {
  assert.doesNotMatch(panel, /Employee ID|employee_id/);
  assert.doesNotMatch(panel, /label="Registration"|waitedText|Date submitted/);
  assert.match(panel, /eyebrow="Pending registration"/);
  assert.match(panel, /icon=\{nameInitials\(user\.name\)\}/);
  assert.match(panel, /<ProgramPill value="Pending" \/>\s*<span className="dm-wait">\{submittedText\(user\.created_at\)\}<\/span>/);
});

test('the details are a 2x2 grid: Email | Contact number, Position | College · Department', () => {
  const order = ['<dt>Email</dt>', '<dt>Contact number</dt>', '<dt>Position</dt>', '<dt>College · Department</dt>'];
  const at = order.map((label) => panel.indexOf(label));
  assert.ok(at.every((index) => index > 0), 'all four fields');
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in this order');
  assert.match(panel, /formatContactDisplay\(user\.contact_number\)/);
});

test('one "Role *" label under an "Approve as" divider, no "Account role" heading', () => {
  assert.match(panel, /<span>Approve as<\/span>/);
  // The shared FormLabel adds the red "*" (and "(required)" for screen readers).
  assert.equal(panel.match(/<FormLabel htmlFor="rr-role"/g).length, 1);
  assert.match(panel, /<FormLabel htmlFor="rr-role" required>Role<\/FormLabel>/);
  assert.doesNotMatch(panel, /Account role/);
  assert.doesNotMatch(panel, /Project assignments \(optional\)|No projects yet|ONE_PROJECT_HELP|oversees every project/);
  assert.match(panel, /Optional — you can also add projects later from Manage\./);
  assert.match(panel, /className="program-btn rr-add-btn"/);
});

test('Approve is disabled until a role is chosen; both buttons are disabled while saving', () => {
  assert.match(panel, /const approveEnabled = canApprove\(role, busy\);/);
  assert.match(panel, /className="program-btn primary"\s+disabled=\{!approveEnabled\}/);
  assert.match(panel, /className="program-btn is-danger-outline" disabled=\{busy\} onClick=\{\(\) => \{ setRejecting\(true\);[^\n]*\n\s*Reject\n/);
  assert.match(panel, /if \(busy\) return;/);
  assert.match(panel, /hint="The applicant gets an email either way\."/);
});

test('a request decided elsewhere (409) or gone (404) closes with "no longer available"', () => {
  assert.equal(REQUEST_GONE, 'This request is no longer available');
  assert.match(panel, /status === 409 \|\| status === 404[\s\S]*?onGone\?\.\(REQUEST_GONE\)/);
  assert.match(usersPage, /onGone=\{handleGone\}/);
  assert.match(usersPage, /if \(!reviewGone\) return;\s*setGoneNotice\(REQUEST_GONE\);[\s\S]*?next\.delete\('review'\)/);
  assert.doesNotMatch(usersPage, /already approved or rejected\./);
});

test('applicant text is never rendered as HTML', () => {
  assert.doesNotMatch(panel, /dangerouslySetInnerHTML/);
  assert.doesNotMatch(usersPage, /dangerouslySetInnerHTML/);
});

test('the pending card shows the email once, and the search says "Name or email"', () => {
  const card = usersPage.slice(usersPage.indexOf('pending.map((user)'), usersPage.indexOf('program-pending-actions'));
  assert.equal(card.match(/user\.email/g).length, 1);
  assert.doesNotMatch(card, /employee_id/);
  assert.ok(card.indexOf('user.email') < card.indexOf('user.position'), 'position under the email');
  assert.match(usersPage, /placeholder="Name or email"/);
  assert.doesNotMatch(usersPage, /Name or employee ID/);
});
