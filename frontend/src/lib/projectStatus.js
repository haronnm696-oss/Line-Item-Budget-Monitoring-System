// Project status lifecycle (ProjectLifecycleService on the server).
//   Planning      today is before the start date
//   Ongoing       within the period
//   Extended      within the period, with a recorded no-cost extension
//   For closeout  past the (extended) end date, not yet marked Completed
//   Completed     the Program Leader marked it complete
//   Terminated    the Program Leader terminated it
// Every project payload carries `status` (label), `status_key` and
// `status_note` ("Extended to Mar 31, 2027"). The server decides; these
// helpers only display it and hide actions the server would refuse.

import { DATE_RANGE_ERROR, inDateRange } from './dateRange.js';
import { libApproved } from './libStatus.js';

/** The Status filter options, in lifecycle order. */
export const PROJECT_STATUSES = ['Planning', 'Ongoing', 'Extended', 'For closeout', 'Completed', 'Terminated'];

export const STATUS_KEYS = {
  Planning: 'planning',
  Ongoing: 'ongoing',
  Extended: 'extended',
  'For closeout': 'for_closeout',
  Completed: 'completed',
  Terminated: 'terminated',
};

/** No new spending (expenses, payroll, purchase requests, release and realignment requests). */
export const NO_SPENDING_KEYS = ['for_closeout', 'completed', 'terminated'];

/** Closed by the Program Leader: no longer counts as the Project Leader's active project. */
export const CLOSED_KEYS = ['completed', 'terminated'];

/**
 * Pill per status: text plus icon, never color alone. Planning neutral,
 * Ongoing / Extended green, For closeout amber, Completed grey, Terminated red.
 */
export const STATUS_PILLS = {
  Planning: { tone: 'neutral', icon: '•' },
  Ongoing: { tone: 'healthy', icon: '▶' },
  Extended: { tone: 'healthy', icon: '↗' },
  'For closeout': { tone: 'amber', icon: '◷' },
  Completed: { tone: 'neutral', icon: '✓' },
  Terminated: { tone: 'risk', icon: '✕' },
};

/** The status key of a project payload (status_key, else from the label). */
export function statusKey(project) {
  if (project?.status_key) return String(project.status_key);
  const label = String(project?.status ?? '');
  return STATUS_KEYS[label] ?? label.toLowerCase().replace(/\s+/g, '_');
}

/** The line shown for a status: "Extended to Mar 31, 2027" for Extended, else the label. */
export function statusText(project) {
  if (!project?.status) return '';
  if (statusKey(project) === 'extended' && project.status_note) return project.status_note;
  return project.status;
}

/** { label, tone, icon } for <ProgramPill>. */
export function statusPill(project) {
  const preset = STATUS_PILLS[project?.status] ?? { tone: 'neutral', icon: '' };
  return { label: statusText(project), ...preset };
}

export function isClosedProject(project) {
  return CLOSED_KEYS.includes(statusKey(project));
}

export function spendingBlocked(project) {
  return NO_SPENDING_KEYS.includes(statusKey(project));
}

/** The server's refusal, word for word. */
export function noSpendingText(project) {
  return `This project is ${String(project?.status ?? '').toLowerCase()}; no new spending can be recorded.`;
}

/** Liquidation stays allowed while For closeout or Terminated (not once Completed). */
export function liquidationAllowed(project) {
  return !['completed'].includes(statusKey(project));
}

/**
 * Pages that record spending show their "Record…" / "New…" actions only
 * when the LIB is approved and the project is not For closeout, Completed
 * or Terminated (the server refuses both).
 */
export function canRecordSpending(project) {
  return libApproved(project) && !spendingBlocked(project);
}

/**
 * The project page's timeline: Start → End (struck through when extended)
 * → Extended end → Completed / Terminated. `lifecycle` is the payload's
 * `lifecycle` (ProjectLifecycleService::summary).
 */
export function lifecycleTimeline(lifecycle) {
  if (!lifecycle) return [];
  const steps = [{ key: 'start', label: 'Start', date: lifecycle.start_date }];
  steps.push({ key: 'end', label: 'End', date: lifecycle.end_date, superseded: Boolean(lifecycle.extended_end_date) });
  if (lifecycle.extended_end_date) {
    steps.push({ key: 'extended', label: 'Extended end', date: lifecycle.extended_end_date, note: lifecycle.extension_reference || null });
  }
  if (lifecycle.status_key === 'completed') {
    steps.push({ key: 'completed', label: 'Completed', date: lifecycle.completed_at, note: lifecycle.completed_by ? `by ${lifecycle.completed_by}` : null });
  } else if (lifecycle.status_key === 'terminated') {
    steps.push({ key: 'terminated', label: 'Terminated', date: lifecycle.terminated_at, note: lifecycle.terminated_by ? `by ${lifecycle.terminated_by}` : null });
  }
  return steps;
}

/** Closeout checklist rows: ✓ / ✗ with a word for screen readers. */
export function checklistRows(checks) {
  return (Array.isArray(checks) ? checks : []).map((check) => ({
    ...check,
    mark: check.ok ? '✓' : '✗',
    state: check.ok ? 'Done' : 'Not yet',
  }));
}

/** True only when every closeout check passes (the server checks again). */
export function closeoutReady(checks) {
  const rows = Array.isArray(checks) ? checks : [];
  return rows.length > 0 && rows.every((check) => check.ok);
}

const blank = (value) => String(value ?? '').trim() === '';

/** Record extension: new end date after the current one, reference required. */
export function extensionErrors(form, currentEnd) {
  const errors = {};
  if (blank(form.end_date)) errors.end_date = 'Enter the new end date.';
  else if (!inDateRange(form.end_date)) errors.end_date = DATE_RANGE_ERROR;
  else if (currentEnd && String(form.end_date) <= String(currentEnd)) errors.end_date = 'The new end date must be after the current end date.';
  if (blank(form.reference)) errors.reference = 'Enter the reference (e.g. the funder letter number).';
  return errors;
}

/** Terminate: date not in the future (and not before the start), reason required. */
export function terminationErrors(form, today, startDate = null) {
  const errors = {};
  if (blank(form.terminated_at)) errors.terminated_at = 'Enter the termination date.';
  else if (!inDateRange(form.terminated_at)) errors.terminated_at = DATE_RANGE_ERROR;
  else if (today && String(form.terminated_at) > String(today)) errors.terminated_at = 'The termination date cannot be in the future.';
  else if (startDate && String(form.terminated_at) < String(startDate)) errors.terminated_at = 'The termination date cannot be before the start date.';
  if (blank(form.reason)) errors.reason = 'Enter the reason for terminating the project.';
  return errors;
}

export function reopenErrors(form) {
  return blank(form.reason) ? { reason: 'Enter the reason for reopening the project.' } : {};
}

/**
 * The short line beside the project page's status badges: "Runs until
 * Dec 31, 2026", or what the status says instead ("Terminated on …").
 * `lifecycle` is the payload's `lifecycle`; without one, the project's own
 * end date. `formatDate` turns a date into display text.
 */
export function lifecycleHeadline(lifecycle, project, formatDate) {
  const key = lifecycle?.status_key ?? statusKey(project);
  const end = lifecycle?.current_end_date ?? project?.end_date ?? null;
  switch (key) {
    case 'planning': return `Starts on ${formatDate(lifecycle?.start_date ?? project?.start_date)}`;
    case 'for_closeout': return `Ended on ${formatDate(end)}`;
    case 'completed': return lifecycle?.completed_at ? `Completed on ${formatDate(lifecycle.completed_at)}` : 'Completed';
    case 'terminated': return lifecycle?.terminated_at ? `Terminated on ${formatDate(lifecycle.terminated_at)}` : 'Terminated';
    default: return end ? `Runs until ${formatDate(end)}` : '';
  }
}

/**
 * The project page's "More" menu: the lifecycle actions the server allows
 * (lifecycle.actions), in this order. Mark completed stays in the menu but
 * disabled, with the reason, until every closeout check passes.
 */
export function lifecycleMenuItems(lifecycle) {
  const actions = lifecycle?.actions ?? {};
  const ready = closeoutReady(lifecycle?.checks);
  const items = [];
  if (actions.extend) items.push({ key: 'extend', label: 'Record extension' });
  if (actions.complete) {
    items.push({
      key: 'complete',
      label: 'Mark completed',
      disabled: !ready,
      note: ready ? undefined : 'Available once all three closeout checks pass.',
    });
  }
  if (actions.reopen) items.push({ key: 'reopen', label: 'Reopen' });
  if (actions.terminate) items.push({ key: 'terminate', label: 'Terminate', danger: true });
  return items;
}
