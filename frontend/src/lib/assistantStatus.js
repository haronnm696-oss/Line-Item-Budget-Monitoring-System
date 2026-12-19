// Status wording for the Research Assistant pages. Status is always text
// plus an icon (never colour alone). Kept free of JSX so it can be tested.

/** workflow_status -> [label, tone, icon] for lists (Overview, My submissions). */
const STAGE = {
  draft: ['Draft', 'neutral', '•'],
  submitted: ['Submitted', 'watch', '◷'],
  endorsed: ['Approved', 'healthy', '✓'],
  returned: ['Returned', 'risk', '✕'],
  // A record with its check entered (the server still says `verified`): label only.
  verified: ['Paid', 'healthy', '✓'],
  fulfilled: ['Fulfilled', 'healthy', '✓'],
  cancelled: ['Cancelled', 'neutral', '⊘'],
  // Document routing of purchase requests and payroll.
  routing: ['In routing', 'watch', '◷'],
  paid: ['Paid (check issued)', 'healthy', '✓'],
};

/** Purchase request page: the request's own stage names. */
const PURCHASE_REQUEST_STAGE = {
  ...STAGE,
  endorsed: ['Approved (before routing)', 'healthy', '✓'],
};

/**
 * Expenses are no longer recorded by hand: an older one submitted or
 * approved waits for its check; an older draft or returned one is archived.
 */
const EXPENSE_STAGE = {
  ...STAGE,
  submitted: ['Waiting for the check', 'watch', '◷'],
  endorsed: ['Waiting for the check', 'watch', '◷'],
  // "Not counted" is said once above the list (lib/statusChips.js EXPENSE_NOTES).
  archived: ['Archived', 'neutral', '⊘'],
};

/**
 * After approval a purchase request follows its items (`fulfilment` from the
 * API: full | partial | none): Partly fulfilled while some items have an
 * expense and not all are paid, Fulfilled when all are paid, and Cancelled
 * (partly fulfilled) when a cancelled request kept linked items.
 */
const PARTLY_FULFILLED = ['Partly fulfilled', 'watch', '◑'];
const CANCELLED_PARTLY = ['Cancelled (partly fulfilled)', 'neutral', '⊘'];

export function stagePill(status, type = null, fulfilment = null) {
  if (type === 'purchase_request' && fulfilment && fulfilment !== 'none') {
    const pill = status === 'cancelled'
      ? CANCELLED_PARTLY
      : ['endorsed', 'fulfilled'].includes(status) ? (fulfilment === 'full' ? STAGE.fulfilled : PARTLY_FULFILLED) : null;
    if (pill) return { label: pill[0], tone: pill[1], icon: pill[2] };
  }
  const table = type === 'purchase_request' ? PURCHASE_REQUEST_STAGE : type === 'expense' ? EXPENSE_STAGE : STAGE;
  const [label, tone, icon] = table[status] ?? [String(status ?? '—'), 'neutral', '•'];
  return { label, tone, icon };
}

/** Tabs of My submissions, in order. */
export const SUBMISSION_TABS = [
  ['drafts', 'Drafts'],
  ['waiting', 'Pending'],
  ['returned', 'Returned'],
  ['approved', 'Approved'],
  // Finished records: verified expenses and payroll, fulfilled or cancelled
  // purchase requests. Each row keeps its own status pill.
  ['completed', 'Completed'],
];

export const SUBMISSION_TYPES = [
  ['', 'All types'],
  ['expense', 'Expense'],
  ['purchase_request', 'Purchase request'],
  ['payroll', 'Payroll'],
];

/** "Dr. Aminah Macarambon: “reason”" for a returned record, else null. */
export function returnedLine(item) {
  if (!item || item.workflow_status !== 'returned') return null;
  const who = item.returned_by?.name ?? 'Reviewer';
  return item.return_reason ? `${who}: “${item.return_reason}”` : `Returned by ${who}`;
}

/** A row's own explanation (its status badge's tooltip): the reviewer's reason when returned, else its next step. */
export function rowHint(item) {
  if (!item) return null;
  return returnedLine(item) ?? item.next_step ?? null;
}

/** “remarks” of a routed draft an office sent back (back to draft), else null. */
export function sentBackLine(item) {
  if (!item || item.workflow_status !== 'draft') return null;
  const remarks = item.routing?.return_reason;
  return remarks ? `An office sent it back: “${remarks}”` : null;
}

/**
 * "Edit and resubmit" on a list row: only a returned record the server says
 * this user may edit (can_edit / can_resubmit are true for the maker only).
 */
export function canResubmit(item) {
  return Boolean(item && item.workflow_status === 'returned' && (item.can_edit === true || item.can_resubmit === true));
}

/** ?open=expense-12 -> { type: 'expense', id: 12 } (null when not a record key). */
export function parseOpen(value) {
  const match = /^(expense|payroll|purchase_request)-(\d+)$/.exec(value ?? '');
  return match ? { type: match[1], id: Number(match[2]) } : null;
}

/** The page that owns a record type (its panel opens with ?open=). */
export const RECORD_PAGE = {
  expense: '/expenses',
  purchase_request: '/purchase-requests',
  payroll: '/payroll',
};
