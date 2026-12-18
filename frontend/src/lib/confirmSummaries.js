import { peso } from '../components/money.js';
import { formatDate } from './datetime.js';
import { moneyNumber } from './moneyInput.js';
import { durationInWords } from './projectAgreement.js';

/*
 * What the confirmation dialogs (components/assistant/ConfirmDialog.jsx)
 * show before an important or hard-to-undo action: summary rows
 * ({ label, value }), a title, the confirm button's label (the action
 * itself, never "OK") and one note. Display only: nothing here changes what
 * is validated or sent.
 *
 * Review → Confirm (`review: true`, second step over the form, "Back"):
 * Create project, Approve LIB, Save check, Terminate project, Archive and
 * Restore project, Deactivate user.
 */

export const REVIEW_STEP_TEXT = 'Step 2 of 2 · Review and confirm';

/** On open: the reason field when one is asked for, else Cancel / Back (Enter never confirms by accident). */
export function confirmFocusTarget({ reasonLabel = null } = {}) {
  return reasonLabel ? 'reason' : 'cancel';
}

/** The rows that have something to show (a blank value is left out). */
export function summaryRows(rows) {
  return (Array.isArray(rows) ? rows : []).filter((row) => (
    row && row.label && row.value != null && String(row.value).trim() !== ''
  ));
}

const text = (value) => String(value ?? '').trim();

/** "PRJ-01 · Title"; either part left out when blank. */
export function projectName(project) {
  const parts = [project?.code, project?.title].map(text).filter(Boolean);
  return parts.join(' · ');
}

function joinNames(names) {
  const list = names.map(text).filter(Boolean);
  if (list.length <= 1) return list[0] ?? '';
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

// ------------------------------------------------------------ Create project

/** New project, step 2: what will be created and who leads it. */
export function projectCreateConfirm(form, { funders = [], leaders = [] } = {}) {
  const funder = funders.find((row) => String(row.id) === String(form.funding_agency_id));
  const leader = leaders.find((row) => String(row.id) === String(form.project_leader_id));
  const total = moneyNumber(form.total_approved_budget);
  const grant = moneyNumber(form.funding_agency_amount);
  const counterpart = Number.isFinite(total) && Number.isFinite(grant) ? Math.round((total - grant) * 100) / 100 : null;
  const duration = durationInWords(form.start_date, form.end_date);
  const leaderName = text(leader?.name);

  return {
    title: 'Create this project?',
    confirmLabel: 'Create project',
    busyLabel: 'Creating…',
    review: true,
    summary: [
      { label: 'Project title', value: text(form.title) },
      { label: 'Project code', value: text(form.code) },
      { label: 'Project Leader', value: leaderName },
      { label: 'Funder', value: funder ? (funder.acronym ? `${funder.acronym} · ${funder.name}` : funder.name) : '' },
      { label: 'Total budget', value: Number.isFinite(total) ? peso(total) : '' },
      { label: 'Grant from the funder', value: Number.isFinite(grant) ? peso(grant) : '' },
      { label: 'MSU counterpart', value: counterpart != null && counterpart > 0 ? peso(counterpart) : '' },
      { label: 'Project period', value: form.start_date && form.end_date ? `${formatDate(form.start_date)} to ${formatDate(form.end_date)}${duration ? ` (${duration})` : ''}` : '' },
    ],
    note: leaderName
      ? `The project is created and ${leaderName} is assigned as its Project Leader.`
      : 'The project is created.',
  };
}

// ------------------------------------------------------------ Approvals

const APPROVE = {
  lib: ['Approve this Line-Item Budget?', 'Approve LIB', 'Approving locks the LIB; later changes go through realignment. The Project Leader is notified.'],
  fund_release: ['Approve this fund release?', 'Approve fund release', 'The release is marked released, so the project can spend it. The Project Leader is notified.'],
  realignment: ['Approve this realignment?', 'Approve realignment', 'The amount moves between the two line items at once. The Project Leader is notified.'],
  liquidation: ['Approve this liquidation?', 'Approve liquidation', 'The liquidation of this release is accepted. The Project Leader is notified.'],
};

function lineItemName(side) {
  if (!side) return '';
  return `${side.code ? `${side.code} ` : ''}${side.name ?? ''}`.trim();
}

/**
 * Approve in the review panel (Program Leader): Approve LIB is Review →
 * Confirm; a budget request (fund release, realignment, liquidation) gets a
 * confirmation with its summary. `itemCount`: the LIB's line items.
 */
export function approveConfirm(approval, { itemCount = null } = {}) {
  const kind = approval?.details?.kind;
  const details = approval?.details ?? {};
  const [title, confirmLabel, note] = APPROVE[kind]
    ?? [`Approve this ${text(approval?.type_label).toLowerCase() || 'request'}?`, 'Approve request', 'The requester is notified.'];
  const amount = approval?.amount != null ? peso(approval.amount) : '';
  const rows = [{ label: 'Project', value: projectName(approval?.project) }];

  if (kind === 'lib') {
    rows.push({ label: 'LIB total', value: amount });
    if (itemCount != null) rows.push({ label: 'Line items', value: String(itemCount) });
  } else if (kind === 'fund_release') {
    const tranche = details.tranche;
    rows.push({ label: 'Request', value: text(approval?.title) });
    rows.push({ label: 'Release', value: text(tranche?.name) });
    rows.push({ label: 'Amount', value: tranche?.amount != null ? peso(tranche.amount) : amount });
  } else if (kind === 'realignment') {
    rows.push({ label: 'Request', value: text(approval?.title) });
    rows.push({ label: 'Amount to move', value: details.amount != null ? peso(details.amount) : amount });
    rows.push({ label: 'From', value: lineItemName(details.from) });
    rows.push({ label: 'To', value: lineItemName(details.to) });
  } else {
    rows.push({ label: 'Request', value: text(approval?.title) });
    rows.push({ label: 'Amount', value: amount });
  }
  rows.push({ label: kind === 'lib' ? 'Submitted by' : 'Requested by', value: text(approval?.requested_by?.name) });

  return { title, confirmLabel, busyLabel: 'Approving…', review: kind === 'lib', summary: rows, note };
}

/** Return (reason step): one line saying what goes back to whom. */
export function returnSummaryText(approval) {
  const what = approval?.details?.kind === 'lib' ? 'This Line-Item Budget' : `“${text(approval?.title)}”`;
  const project = projectName(approval?.project);
  const who = text(approval?.requested_by?.name) || 'the requester';
  return `${what}${project ? ` (${project})` : ''} goes back to ${who} with your reason, to fix and resubmit.`;
}

// ------------------------------------------------------------ Checks

/** "This will be counted as spent under Supplies." (one line item) or each with its amount. */
export function spentUnderText(charges) {
  const rows = (Array.isArray(charges) ? charges : []).filter((row) => text(row?.line_item));
  if (rows.length === 0) return 'This will be counted as spent.';
  if (rows.length === 1) return `This will be counted as spent under ${text(rows[0].line_item)}.`;
  return `This will be counted as spent under ${joinNames(rows.map((row) => `${text(row.line_item)} (${peso(row.amount)})`))}.`;
}

/**
 * "Enter the check" (purchase request or payroll at the Cashier; also
 * "Add disbursement"), step 2. `record.routing.charges` (from the server)
 * lists the line items the check is charged to.
 */
export function checkConfirm(record, form) {
  return {
    title: 'Save this check?',
    confirmLabel: 'Save check',
    review: true,
    summary: [
      { label: 'Record', value: [record?.reference, record?.title].map(text).filter(Boolean).join(' · ') },
      { label: 'Payee', value: text(record?.payee ?? record?.routing?.payee) },
      { label: 'Amount', value: record?.amount != null ? peso(record.amount) : '' },
      { label: 'Check number', value: text(form?.check_no) },
      { label: 'Date issued', value: form?.date_issued ? formatDate(form.date_issued) : '' },
    ],
    note: `${spentUnderText(record?.routing?.charges)} It cannot be undone here.`,
  };
}

/** "Enter check" on an older expense (recorded before routing). */
export function expenseCheckConfirm(expense, form) {
  const charges = expense?.line_item ? [{ line_item: expense.line_item, amount: expense.amount }] : [];
  return {
    title: 'Save this check?',
    confirmLabel: 'Save check',
    summary: [
      { label: 'Expense', value: [expense?.reference ?? (expense?.id != null ? `EXP-${expense.id}` : ''), expense?.title ?? expense?.description].map(text).filter(Boolean).join(' · ') },
      { label: 'Amount', value: expense?.amount != null ? peso(expense.amount) : '' },
      { label: 'Check number', value: text(form?.check_no) },
      { label: 'Date issued', value: form?.date_issued ? formatDate(form.date_issued) : '' },
    ],
    note: `${spentUnderText(charges)} It cannot be undone here.`,
  };
}

// ------------------------------------------------------------ Project status

/** Record no-cost extension. */
export function extensionConfirm({ project, currentEndDate, form, fileName = '' }) {
  return {
    title: 'Record this extension?',
    confirmLabel: 'Record extension',
    summary: [
      { label: 'Project', value: projectName(project) },
      { label: 'Current end date', value: currentEndDate ? formatDate(currentEndDate) : '' },
      { label: 'New end date', value: form?.end_date ? formatDate(form.end_date) : '' },
      { label: 'Reference', value: text(form?.reference) },
      { label: 'Document', value: text(fileName) },
    ],
    note: 'The new end date replaces the current one for spending and reports.',
  };
}

/** Terminate project, step 2. */
export function terminationConfirm({ project, form, fileName = '' }) {
  return {
    title: 'Terminate this project?',
    confirmLabel: 'Terminate project',
    busyLabel: 'Terminating…',
    danger: true,
    review: true,
    summary: [
      { label: 'Project', value: projectName(project) },
      { label: 'Termination date', value: form?.terminated_at ? formatDate(form.terminated_at) : '' },
      { label: 'Reason', value: text(form?.reason) },
      { label: 'Reference', value: text(form?.reference) },
      { label: 'Document', value: text(fileName) },
    ],
    note: 'All new spending stops; liquidation of released funds stays allowed. You can reopen the project if this is a mistake.',
  };
}

const RECORD_NOUNS = [
  ['line_items', 'line item', 'line items'],
  ['releases', 'release', 'releases'],
  ['expenses', 'expense', 'expenses'],
  ['payroll', 'payroll', 'payrolls'],
  ['purchase_requests', 'purchase request', 'purchase requests'],
  ['budget_requests', 'budget request', 'budget requests'],
  ['liquidations', 'liquidation', 'liquidations'],
  ['documents', 'document', 'documents'],
];

/** "42 records (12 line items, 20 expenses, 10 documents)"; "No records" when there are none. */
export function recordsText(records) {
  const total = Number(records?.total) || 0;
  if (total === 0) return records ? 'No records' : '';
  const parts = RECORD_NOUNS
    .map(([key, one, many]) => [Number(records?.[key]) || 0, one, many])
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
  return `${total} record${total === 1 ? '' : 's'}${parts.length ? ` (${parts.join(', ')})` : ''}`;
}

/**
 * Archive / Restore project, step 2 (Review → Confirm). `lifecycle` is the
 * project payload's `lifecycle` (status, completed_at / terminated_at,
 * records); `reason` is the optional reason typed in step 1.
 */
export function archiveConfirm(kind, { project, lifecycle, reason = '' }) {
  const terminated = lifecycle?.status_key === 'terminated';
  const closedOn = terminated ? lifecycle?.terminated_at : lifecycle?.completed_at;
  const restore = kind === 'restore';
  return {
    title: restore ? 'Restore this project?' : 'Archive this project?',
    confirmLabel: restore ? 'Restore project' : 'Archive project',
    busyLabel: restore ? 'Restoring…' : 'Archiving…',
    danger: !restore,
    review: true,
    summary: [
      { label: 'Project', value: projectName(project) },
      { label: 'Status', value: text(lifecycle?.status) },
      { label: terminated ? 'Terminated on' : 'Completed on', value: closedOn ? formatDate(closedOn) : '' },
      { label: 'Records', value: recordsText(lifecycle?.records) },
      ...(restore && lifecycle?.archived_at
        ? [{ label: 'Archived', value: [formatDate(lifecycle.archived_at), text(lifecycle.archived_by)].filter(Boolean).join(' by ') }]
        : []),
      { label: 'Reason', value: text(reason) },
    ],
    note: restore
      ? 'It returns to the active lists, the switcher and the dashboards, and its records can be changed again. Its status stays the same.'
      : 'Nothing is deleted. Every record becomes read-only; the project stays in Projects › Archived, the Reports, its List of disbursements and the audit log. You can restore it later.',
  };
}

// ------------------------------------------------------------ Users

/** Deactivate account, step 2. */
export function deactivateConfirm(user, reason) {
  const projects = (Array.isArray(user?.assignments) ? user.assignments : []).map((row) => row?.project);
  return {
    title: 'Deactivate this user?',
    confirmLabel: 'Deactivate user',
    busyLabel: 'Deactivating…',
    danger: true,
    review: true,
    summary: [
      { label: 'Name', value: text(user?.name) },
      { label: 'Email', value: text(user?.email) },
      { label: 'Role', value: text(user?.role_label) },
      { label: 'Projects', value: joinNames(projects) || 'None' },
      { label: 'Reason', value: text(reason) },
    ],
    note: `${text(user?.name) || 'They'} will be signed out at once and can no longer log in. Their records and history are kept; you can reactivate the account later.`,
  };
}

/** Approve registration: the account and the projects it gets. */
export function registrationApproveConfirm(user, { roleLabel = '', projectNames = [] } = {}) {
  return {
    title: 'Approve this registration?',
    confirmLabel: 'Approve registration',
    busyLabel: 'Approving…',
    summary: [
      { label: 'Name', value: text(user?.name) },
      { label: 'Email', value: text(user?.email) },
      { label: 'Role', value: text(roleLabel) },
      { label: 'Projects', value: joinNames(projectNames) || 'None yet' },
    ],
    note: `${text(user?.name) || 'The applicant'} can log in once approved, and gets an email.`,
  };
}

/** Reject registration (reason step): one line saying who is told. */
export function rejectSummaryText(user) {
  const who = [text(user?.name), text(user?.email) ? `(${text(user.email)})` : ''].filter(Boolean).join(' ');
  return `${who || 'The applicant'} will not get an account and is emailed your reason.`;
}

// ------------------------------------------------------------ Budget requests

/** Withdraw a returned budget request (Project Leader). */
export function withdrawConfirm(row) {
  return {
    title: 'Withdraw this request?',
    confirmLabel: 'Withdraw request',
    busyLabel: 'Withdrawing…',
    danger: true,
    summary: [
      { label: 'Request', value: text(row?.title) },
      { label: 'Type', value: text(row?.type_label) },
      { label: 'Amount', value: row?.amount != null ? peso(row.amount) : '' },
    ],
    note: 'It is closed and cannot be resubmitted afterwards.',
  };
}
