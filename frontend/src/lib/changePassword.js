// Change password on the Profile page (components/ChangePasswordCard.jsx).
// The server (POST /api/profile/password) checks the same rules as
// registration and reset (StrongPassword); these give early messages.
import { passwordRules } from './authValidation.js';

export const EMPTY_PASSWORD_FORM = { current_password: '', password: '', password_confirmation: '' };

export const PASSWORD_FIELDS = [
  { key: 'current_password', label: 'Current password', autoComplete: 'current-password' },
  { key: 'password', label: 'New password', autoComplete: 'new-password' },
  { key: 'password_confirmation', label: 'Confirm new password', autoComplete: 'new-password' },
];

export const PASSWORD_CHANGED_TEXT = 'Password changed. You were signed out on your other devices.';

/** First and last name from the display name, for the "not your name" rule. */
function nameParts(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  return [words[0] ?? '', words.length > 1 ? words[words.length - 1] : ''];
}

/** The registration rules for the new password ({ key, label, met }[]). */
export function newPasswordRules(password, user) {
  const [first, last] = nameParts(user?.name);
  return passwordRules(password, first, last, user?.email ?? '');
}

/** { field: message } for what is wrong before sending; {} when it can be sent. */
export function changePasswordErrors(form, user) {
  const errors = {};
  if (!form.current_password) errors.current_password = 'Enter your current password.';
  if (!form.password) {
    errors.password = 'Enter a new password.';
  } else if (newPasswordRules(form.password, user).some((rule) => !rule.met)) {
    errors.password = 'The password must be at least 8 characters and include a number and a symbol. It must not contain your name or email.';
  } else if (form.password === form.current_password) {
    errors.password = 'Choose a new password that is different from your current one.';
  }
  if (!form.password_confirmation) {
    errors.password_confirmation = 'Confirm the new password.';
  } else if (form.password && form.password !== form.password_confirmation) {
    errors.password_confirmation = 'The passwords do not match.';
  }
  return errors;
}

/** The server's 422 field errors as { field: message }; a "confirmed" error goes under the confirmation. */
export function serverPasswordErrors(error) {
  const errors = error?.cause?.response?.data?.errors ?? {};
  const out = {};
  for (const [field, messages] of Object.entries(errors)) {
    const message = Array.isArray(messages) ? messages[0] : messages;
    if (field === 'password' && /confirmation/i.test(String(message))) out.password_confirmation = message;
    else out[field] = message;
  }
  return out;
}
