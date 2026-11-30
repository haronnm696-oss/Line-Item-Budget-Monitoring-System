import { moneyError, moneyNumber } from './moneyInput.js';

/*
 * Display helpers for the New project / Edit project details dialog
 * (ProjectSetup.jsx ProjectFormDialog). Display only: they never change what
 * is validated or sent.
 */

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
