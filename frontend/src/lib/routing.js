// Document routing of purchase requests (MOOE) and payroll batches (PS):
// the Research Assistant records each office in order, then the Cashier's
// check (DisbursementRoutingService on the server). Kept free of JSX so it
// can be tested; the server decides every rule again.

import { dateRangeError, inDateRange } from './dateRange.js';
import { formatDate } from './datetime.js';
import { peso } from '../components/money.js';

/** API base of each routable record type. */
const BASE = {
  purchase_request: (id) => `/api/purchase-requests/${id}`,
  payroll: (id) => `/api/payroll-batches/${id}`,
};

/** POST url of a routing action: routing-steps | back-to-draft | cancel | issue-check. */
export function routingUrl(type, id, action) {
  const base = BASE[type];
  if (!base) throw new Error(`No routing for ${type}.`);
  return `${base(id)}/${action}`;
}

/** PATCH / DELETE url of one recorded step. */
export function routingStepUrl(stepId) {
  return `/api/routing-steps/${stepId}`;
}

/**
 * The route as rows for the timeline: each office with its state
 * (done: received on a date; current: has it now; next: the one to record;
 * upcoming), and the check once issued. Status is text plus an icon.
 */
export function timelineRows(routing) {
  if (!routing || !Array.isArray(routing.route)) return [];
  const steps = Array.isArray(routing.steps) ? routing.steps : [];
  const paid = routing.workflow_status === 'paid';
  const moving = routing.workflow_status === 'routing';
  const rows = routing.route.map((office, index) => {
    const step = steps.find((s) => s.office === office.office) ?? null;
    let state = 'upcoming';
    // Only a record still in routing has an office holding it now.
    if (step) state = moving && office.office === routing.current_office ? 'current' : 'done';
    else if (office.office === routing.next_office && ['draft', 'routing'].includes(routing.workflow_status)) state = 'next';
    return {
      key: office.office,
      label: office.office_label ?? office.office,
      state,
      stateLabel: STATE_LABEL[state],
      icon: STATE_ICON[state],
      date: step?.received_at ?? null,
      remarks: step?.remarks ?? null,
      recordedBy: step?.recorded_by ?? null,
      // When it was entered in the system (the date above is the office's day).
      recordedAt: step?.recorded_at ?? null,
      number: index + 1,
    };
  });
  rows.push({
    key: 'CHECK',
    label: 'Check issued',
    state: paid ? 'done' : 'upcoming',
    stateLabel: paid ? `Check ${routing.check_no}` : 'Not yet',
    icon: paid ? STATE_ICON.done : STATE_ICON.upcoming,
    date: paid ? routing.date_issued : null,
    remarks: null,
    recordedBy: paid ? routing.issued_by ?? null : null,
    recordedAt: paid ? routing.issued_at ?? null : null,
    number: rows.length + 1,
  });
  return rows;
}

const STATE_LABEL = { done: 'Received', current: 'Has it now', next: 'Next', upcoming: 'Not yet' };
const STATE_ICON = { done: '✓', current: '◉', next: '→', upcoming: '○' };

/** The date of the last office in this round (a new step cannot be earlier), or null. */
export function lastStepDate(routing) {
  const steps = Array.isArray(routing?.steps) ? routing.steps : [];
  return steps.length ? steps[steps.length - 1].received_at ?? null : null;
}

/**
 * Error for a "received on" / "date issued" value: required, a real date in
 * 2000–2100, not in the future, not before the previous office got it.
 */
export function routingDateError(value, { today, after = null, label = 'the date' } = {}) {
  const text = String(value ?? '').trim();
  if (!text) return `Enter ${label}.`;
  if (!inDateRange(text) || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return dateRangeError(text) ?? 'Enter a valid date.';
  if (today && text > today) return 'The date cannot be in the future.';
  if (after && text < after) return `The date cannot be before the previous office received it (${after}).`;
  return null;
}

/**
 * The hint under a purchase request's line item: what a new request may
 * still use (available_for_new), and the money waiting in routing.
 */
export function newRequestHint(amountForNew, inRouting) {
  const routing = Number(inRouting) || 0;
  return `Available for a new purchase request: ${peso(Number(amountForNew) || 0)}${routing > 0 ? ` (${peso(routing)} in routing)` : ''}`;
}

/**
 * The one-line header of the collapsed card on the Purchase requests page:
 * "What a new purchase request can use (16 line items)".
 */
export function newRequestCardLabel(count) {
  const n = Number(count) || 0;
  return `What a new purchase request can use (${n} ${n === 1 ? 'line item' : 'line items'})`;
}

/** available_for_new and in_routing of a balancing row for one funding source. */
export function forNewRequest(item, source) {
  const bucket = item?.sources?.[source];
  if (bucket && bucket.available_for_new != null) {
    return { available: Number(bucket.available_for_new) || 0, inRouting: Number(bucket.in_routing) || 0 };
  }
  return { available: Number(item?.available_for_new ?? item?.available ?? 0) || 0, inRouting: Number(item?.in_routing) || 0 };
}

/**
 * The Cashier's check of a paid record (its routing summary): Check no.,
 * Date issued and Recorded by (who entered it). Empty until a check is
 * entered (an older payroll verified before routing has none).
 */
export function checkRows(routing) {
  if (!routing?.check_no) return [];
  return [
    { label: 'Check no.', value: routing.check_no },
    { label: 'Date issued', value: routing.date_issued ? formatDate(routing.date_issued) : '—' },
    { label: 'Recorded by', value: routing.issued_by || '—' },
  ];
}
