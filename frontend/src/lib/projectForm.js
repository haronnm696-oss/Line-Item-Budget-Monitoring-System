import { moneyError, moneyNumber } from './moneyInput.js';

/*
 * Display helpers for the New project / Edit project details dialog
 * (ProjectSetup.jsx ProjectFormDialog). Display only: they never change what
 * is validated or sent.
 */

/**
 * The grey line under "Edit project details": "{code} · {title}", either part
 * left out when blank; null when there is neither.
 */
export function projectSubtitle(project) {
  const parts = [project?.code, project?.title].map((part) => String(part ?? '').trim()).filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

/**
 * The MSU counterpart shown under the funding fields: Total − Grant.
 * null when either amount is not a valid number above zero (the box is hidden);
 * { over: true } when the grant is more than the total budget.
 */
export function counterpartPreview(total, grant) {
  if (moneyError(total, { positive: true }) || moneyError(grant, { positive: true })) return null;
  const amount = Math.round((moneyNumber(total) - moneyNumber(grant)) * 100) / 100;
  if (amount < 0) return { over: true, amount: null };
  return { over: false, amount };
}

/** How long the New project dialog waits after typing before checking the code. */
export const CODE_CHECK_DELAY_MS = 300;

/** The code as the server compares it: trimmed, lower case ("" when blank). */
export function codeKey(code) {
  return String(code ?? '').trim().toLowerCase();
}

/**
 * The warning under Project code from GET /api/program/projects/code-check
 * ({ available, project }), which checks every project ignoring case and
 * surrounding spaces; null when the code is free or the answer is unusable.
 * An early hint only: the create rule (App\Rules\UniqueProjectCode, same
 * message) decides.
 */
export function codeCheckMessage(result) {
  if (!result || result.available !== false || !result.project) return null;
  return `${String(result.project.code ?? '').trim()} is already used by "${result.project.title ?? ''}". Use a different code.`;
}

/** "More details" opens by itself when any field inside has a value or an error. */
export function moreDetailsFilled(form, errors, keys) {
  return keys.some((key) => String(form?.[key] ?? '').trim() !== '' || Boolean(errors?.[key]));
}

/**
 * The field errors to show: none of the dialog's own checks before the first
 * Create project / Save click (`submitted`), then the live ones. A server
 * error shows until its field is edited.
 */
export function visibleErrors({ submitted, local = {}, server = {}, edited = {} }) {
  const shown = Object.fromEntries(Object.entries(server).filter(([key, value]) => value && !edited[key]));
  return submitted ? { ...shown, ...local } : shown;
}
