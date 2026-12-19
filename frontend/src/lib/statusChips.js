// Compact lists (Expenses, Purchase requests, Tracking, Project requests):
// status chips with counts, and one short note per status shown once above
// the table instead of on every row. Kept free of JSX so it can be tested.

import { stagePill } from './assistantStatus.js';
import { statusLabel } from './budgetRequestForm.js';
import { formatDate } from './datetime.js';

/**
 * A budget request's own decision, as its status badge's tooltip (the
 * former Decided by, Decision date and Remark columns), or null.
 */
export function requestHint(row) {
  if (!row) return null;
  const on = (date) => (date ? ` on ${formatDate(date)}` : '');
  const quote = (text) => (text ? `“${text}”` : null);
  const parts = [];
  if (row.status === 'pending') {
    if (row.resubmitted_at) parts.push(`Resubmitted${on(row.resubmitted_at)}.`);
    if (row.last_return_reason) parts.push(`Returned earlier: ${quote(row.last_return_reason)}`);
  } else if (row.status === 'withdrawn') {
    parts.push(`Withdrawn${on(row.withdrawn_at)}.`);
    if (row.review_notes) parts.push(`Reason: ${quote(row.review_notes)}`);
  } else {
    const verb = statusLabel(row.status);
    parts.push(`${verb}${row.reviewed_by ? ` by ${row.reviewed_by}` : ''}${on(row.reviewed_at)}.`);
    if (row.review_notes) parts.push(row.status === 'approved' ? quote(row.review_notes) : `Reason: ${quote(row.review_notes)}`);
  }
  return parts.join(' ') || null;
}

/** "Waiting for the check" -> "waiting-for-the-check" (the ?status= value). */
export function chipKey(label) {
  return String(label ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'other';
}

/**
 * [{ key: 'all', label: 'All', count }, …one chip per status present].
 * `labelOf(item)` names an item's status; `order` lists labels that come
 * first (in that order); the others follow in order of first appearance.
 * A status with no item gets no chip. `keyOf` (default: the label as a
 * slug) keeps an older ?type= value such as `purchase_request`.
 */
export function statusChips(items, labelOf, order = [], keyOf = null) {
  const list = Array.isArray(items) ? items : [];
  const groups = new Map();
  list.forEach((item) => {
    const label = labelOf(item);
    const key = keyOf ? keyOf(item) : chipKey(label);
    const group = groups.get(key) ?? { key, label, count: 0 };
    group.count += 1;
    groups.set(key, group);
  });
  const rank = (group) => {
    const index = order.indexOf(group.label);
    return index === -1 ? order.length : index;
  };
  const chips = [...groups.values()]
    .map((group, index) => ({ ...group, index }))
    .sort((a, b) => rank(a) - rank(b) || a.index - b.index)
    .map(({ key, label, count }) => ({ key, label, count }));
  return [{ key: 'all', label: 'All', count: list.length }, ...chips];
}

/** The chip in the URL when it is one of `chips`, else 'all'. */
export function chipValue(raw, chips) {
  return chips.some((chip) => chip.key === raw) ? raw : 'all';
}

/** The items of one chip ('all': every item). */
export function filterByChip(items, key, labelOf, keyOf = null) {
  const list = Array.isArray(items) ? items : [];
  const of = keyOf ?? ((item) => chipKey(labelOf(item)));
  return key === 'all' ? list : list.filter((item) => of(item) === key);
}

/** [{ label, text }]: the note of each status in the list, once each, in chip order. */
export function statusNotes(chips, notes) {
  return chips
    .filter((chip) => chip.key !== 'all' && notes[chip.label])
    .map((chip) => ({ label: chip.label, text: notes[chip.label] }));
}

/** "3 paid expenses without a receipt" (1: "1 paid expense without a receipt"). */
export function missingReceiptText(count) {
  return `${count} paid expense${count === 1 ? '' : 's'} without a receipt`;
}

// ---------------------------------------------------------------- labels

/** A record's stage label, as its badge shows it. */
export const expenseLabel = (item) => stagePill(item.workflow_status, 'expense').label;
export const purchaseRequestLabel = (item) => stagePill(item.workflow_status, 'purchase_request', item.fulfilment).label;
export const trackingLabel = (item) => stagePill(item.workflow_status, ['purchase_request', 'expense'].includes(item.type) ? item.type : null).label;
export const requestLabel = (row) => statusLabel(row.status);

export const TRACKING_TYPE_ORDER = ['Purchase request', 'Payroll', 'Expense'];
export const EXPENSE_ORDER =['Waiting for the check', 'Paid', 'Archived'];
export const PURCHASE_REQUEST_ORDER = ['Draft', 'In routing', 'Returned', 'Approved (before routing)', 'Paid (check issued)', 'Partly fulfilled', 'Fulfilled'];
export const REQUEST_ORDER = ['Pending', 'Returned', 'Approved', 'Withdrawn'];

/** What each status means: one line above the table (only for statuses in the list). */
export const EXPENSE_NOTES = {
  'Waiting for the check': 'Recorded before document routing. Enter the check number and date issued when the Cashier issues it.',
  Paid: 'Counted in the budget.',
  Archived: 'Expenses are no longer recorded by hand. Not counted in the budget.',
  Draft: 'Not counted.',
  Returned: 'Not counted.',
};

export const PURCHASE_REQUEST_NOTES = {
  Draft: 'Attach a quotation, then record the first office when you hand it to the Office of the President.',
  'In routing': 'Moving through the offices; record each office in order until the Cashier issues the check.',
  Returned: 'Correct it, then route it.',
  'Approved (before routing)': 'Record the expense and tick the items it pays.',
  'Paid (check issued)': 'Counted in spent.',
  'Partly fulfilled': 'Some items have an expense; the others are still open.',
  Fulfilled: 'Every item has an expense.',
  Cancelled: 'Not counted.',
  'Cancelled (partly fulfilled)': 'Items already linked stay with their expenses.',
};

export const TRACKING_NOTES = {
  'In routing': 'With an office: record each office in order until the Cashier issues the check.',
  Submitted: 'Waiting for its first office.',
  'Waiting for the check': 'An older expense recorded before document routing: enter the check when the Cashier issues it.',
};

export const REQUEST_NOTES = {
  Pending: 'Waiting for the Program Leader’s decision.',
  Approved: 'Approved by the Program Leader.',
  Returned: 'Sent back with a reason: edit and resubmit it, or withdraw it.',
  Withdrawn: 'Closed; it no longer waits for a decision.',
};
