/**
 * Helpers for the "Record expense" form: line item grouping, the default
 * line item, and filling the form from a linked purchase request.
 */

import { moneyText } from './moneyInput.js';

export const LINE_ITEM_GROUPS = ['PS', 'MOOE'];

export const PS_NOTE = 'Salaries and honoraria are recorded through Payroll.';

/** Shown when honoraria lines are left out of the line item choices. */
export const HONORARIA_NOTE = 'Honoraria are paid through Payroll';

/**
 * Line items an expense may be charged to: every one except honoraria lines
 * (PS line items with personnel linked, `honoraria: true` from the
 * balancing query). They are paid through Payroll, so the same pay is never
 * counted twice. The server refuses them too.
 */
export function expenseLineItems(items) {
  return (Array.isArray(items) ? items : []).filter((item) => !item?.honoraria);
}

/** The honoraria lines left out of the choices (for the note). */
export function honorariaLineItems(items) {
  return (Array.isArray(items) ? items : []).filter((item) => item?.honoraria);
}

/** Available balance of a line item: allocated - spent - pending. */
export function lineItemAvailable(item) {
  if (item?.available != null) return Number(item.available) || 0;
  const allocated = Number(item?.allocated) || 0;
  const spent = Number(item?.spent) || 0;
  const pending = Number(item?.pending) || 0;
  return Math.round((allocated - spent - pending) * 100) / 100;
}

/**
 * Line items grouped as [{ type: 'PS', items }, { type: 'MOOE', items }],
 * keeping their order and leaving out empty groups. Items of another type
 * (not expected) go in a trailing group of their own.
 */
export function groupLineItems(items) {
  const list = Array.isArray(items) ? items : [];
  const types = [...LINE_ITEM_GROUPS, ...new Set(list.map((item) => item.type).filter((type) => !LINE_ITEM_GROUPS.includes(type)))];
  return types
    .map((type) => ({ type, items: list.filter((item) => item.type === type) }))
    .filter((group) => group.items.length > 0);
}

/** The id (string) to select automatically when there is only one line item, else ''. */
export function singleLineItemId(items) {
  return Array.isArray(items) && items.length === 1 ? String(items[0].id) : '';
}

function storageKey(userId, projectId) {
  return `lib:last-line-item:${userId ?? 'anon'}:${projectId}`;
}

/** The last line item chosen for the project in this browser, if it still exists. Never throws. */
export function rememberedLineItemId(storage, userId, projectId, items) {
  try {
    const id = storage?.getItem(storageKey(userId, projectId));
    if (!id) return '';
    return (items ?? []).some((item) => String(item.id) === id) ? id : '';
  } catch {
    return '';
  }
}

/** Remember the chosen line item for the project. Never throws. */
export function rememberLineItemId(storage, userId, projectId, id) {
  try {
    if (id) storage?.setItem(storageKey(userId, projectId), String(id));
  } catch {
    // Storage blocked or full: remembering is only a convenience.
  }
}

/** The line item to start a new expense with: the only one, else the remembered one. */
export function defaultLineItemId(items, remembered = '') {
  return singleLineItemId(items) || remembered || '';
}

/** A new expense says what was paid for in at least this many characters (the server checks too). */
export const DESCRIPTION_MIN = 10;
export const DESCRIPTION_PLACEHOLDER = 'Electricity bill for the field station, November 2026';
export const DESCRIPTION_HINT = 'Say what was paid for, where, and for which period.';
export const REFERENCE_HINT = 'Official receipt or voucher number.';

/**
 * Error for the description, or ''. A new expense (`original` undefined)
 * needs DESCRIPTION_MIN characters. An older record being edited is not
 * checked again unless its description changes.
 */
export function descriptionError(text, original) {
  const value = String(text ?? '').trim();
  if (!value) return 'Describe what was paid for.';
  if (original !== undefined && value === String(original ?? '').trim()) return '';
  // Characters, not UTF-16 units (the server counts the same way).
  if ([...value].length < DESCRIPTION_MIN) return `Describe what was paid for in at least ${DESCRIPTION_MIN} characters (what, where and for which period).`;
  return '';
}

/**
 * Error for the payee, or ''. Required for a new expense; an older record
 * without one can still be edited, but a payee on record cannot be cleared.
 */
export function payeeError(text, original) {
  if (String(text ?? '').trim()) return '';
  const needed = original === undefined || String(original ?? '').trim() !== '';
  return needed ? 'Enter the payee (who was paid).' : '';
}

function requestValues(request) {
  if (!request) return { lib_category_id: '', amount: '', payee: '', description: '' };
  return {
    lib_category_id: request.lib_category_id == null ? '' : String(request.lib_category_id),
    amount: request.estimated_amount == null ? '' : moneyText(request.estimated_amount),
    payee: request.supplier == null ? '' : String(request.supplier),
    description: request.description == null ? '' : String(request.description),
  };
}

/**
 * The form after linking `request` (or unlinking, when null). The line item
 * always follows the request. Amount, payee and description are filled when
 * blank or when they still hold the previously linked request's values, so
 * what the user typed is kept.
 */
export function prefillFromRequest(form, request, previous = null) {
  const from = requestValues(request);
  const old = requestValues(previous);
  const next = { ...form, purchase_request_id: request ? String(request.id) : '' };
  if (request) next.lib_category_id = from.lib_category_id;
  for (const key of ['amount', 'payee', 'description']) {
    const current = String(form[key] ?? '');
    const untouched = current.trim() === '' || (previous && current === old[key]);
    if (untouched) next[key] = request ? from[key] : '';
  }
  return next;
}
