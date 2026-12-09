// Display helpers for the Pending registration Review modal
// (components/program/RegistrationReviewPanel.jsx).

import { PH_TIME_ZONE } from './datetime.js';
import { ACCOUNT_ROLE_OPTIONS } from './roles.js';

/** ?review= for a request that is decided, unknown or gone (409 / 404). */
export const REQUEST_GONE = 'This request is no longer available';

/** "Nora Applicant" -> "NA", "Nora" -> "NO", "" -> "?". */
export function nameInitials(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * "09171234567" -> "+63 917 123 4567", for display only (the stored value
 * is unchanged). Anything that is not an 11-digit 09 number (older data)
 * is shown as it is; empty -> "—".
 */
export function formatContactDisplay(value) {
  const text = String(value ?? '').trim();
  if (!text) return '—';
  const digits = text.replace(/\D/g, '');
  const local = /^639\d{9}$/.test(digits) ? `0${digits.slice(2)}` : digits;
  if (!/^09\d{9}$/.test(local)) return text;
  return `+63 ${local.slice(1, 4)} ${local.slice(4, 7)} ${local.slice(7)}`;
}

const dayKey = (date) => new Intl.DateTimeFormat('en-CA', {
  timeZone: PH_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(date);

/**
 * "Submitted today, 10:30 AM", "Submitted yesterday, 4:05 PM" or
 * "Submitted Nov 14, 2026, 10:30 AM", in Philippine time.
 */
export function submittedText(value, now = new Date()) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return 'Submitted —';
  const time = new Intl.DateTimeFormat('en-PH', { timeZone: PH_TIME_ZONE, hour: 'numeric', minute: '2-digit' }).format(date);
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  let day;
  if (dayKey(date) === dayKey(now)) day = 'today';
  else if (dayKey(date) === dayKey(yesterday)) day = 'yesterday';
  else day = new Intl.DateTimeFormat('en-PH', { timeZone: PH_TIME_ZONE, month: 'short', day: 'numeric', year: 'numeric' }).format(date);
  return `Submitted ${day}, ${time}`;
}

const ASSIGNABLE = new Set(ACCOUNT_ROLE_OPTIONS.map((option) => option.slug));

/** Approve needs one of the assignable roles (the server rule) and no request in flight. */
export function canApprove(role, busy = false) {
  return !busy && ASSIGNABLE.has(role);
}

export const CHOSEN_ROLE_HELP = 'If this is wrong, reject it, or change the role later from Manage.';

/**
 * The role the applicant chose on Create account, as { slug, label }, or
 * null for older requests (the Program Leader then chooses one). A slug
 * that cannot be assigned (never sent by the server) counts as none. The
 * label comes from the shared role list when the server sends none.
 */
export function requestedRole(user) {
  const slug = user?.requested_role?.slug;
  if (!ASSIGNABLE.has(slug)) return null;
  const label = user.requested_role.label || ACCOUNT_ROLE_OPTIONS.find((option) => option.slug === slug)?.label;
  return { slug, label };
}

/**
 * Show "✓ Verified" only when the server says the email was verified. The
 * registrations API sends no such flag today (registration stamps
 * email_verified_at itself, which proves nothing), so no badge is shown.
 */
export function emailVerified(user) {
  return user?.email_verified === true;
}
