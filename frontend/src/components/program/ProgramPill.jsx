const PILL = {
  Healthy: ['healthy', '✓'],
  Watch: ['watch', '⚠'],
  'At risk': ['risk', '✕'],
  // No funds released yet (and none overdue): not a risk, so not red.
  'Awaiting release': ['neutral', '◷'],
  Closed: ['neutral', '✓'],
  // Past the end date, not yet marked completed (health; the reason lists what is missing).
  Closeout: ['amber', '◷'],
  // Project statuses (lib/projectStatus.js STATUS_PILLS).
  Completed: ['neutral', '✓'],
  Ongoing: ['healthy', '▶'],
  Extended: ['healthy', '↗'],
  'For closeout': ['amber', '◷'],
  Active: ['healthy', '✓'],
  Inactive: ['neutral', '⊘'],
  Overdue: ['risk', '✕'],
  'On track': ['healthy', '✓'],
  'Final pending': ['watch', '⚠'],
  Approved: ['healthy', '✓'],
  Rejected: ['risk', '✕'],
  Pending: ['watch', '⚠'],
  'Fund release': ['amber', '₱'],
  Realignment: ['amber', '⇄'],
  Liquidation: ['neutral', '▤'],
  'Budget change': ['amber', '₱'],
  Planning: ['neutral', '•'],
  Terminated: ['risk', '✕'],
  Payroll: ['amber', '₱'],
  // Project Leader pages: record types and workflow stages.
  Expense: ['neutral', '▤'],
  'Purchase request': ['neutral', '◇'],
  Draft: ['neutral', '•'],
  Submitted: ['watch', '⚠'],
  Returned: ['risk', '↩'],
  Withdrawn: ['neutral', '⊘'],
  'Approved by Project Leader': ['healthy', '✓'],
  'Approved without Project Leader step (made by the Project Leader)': ['healthy', '✓'],
  'Waiting for Finance/Admin verification': ['watch', '⚠'],
  Verified: ['healthy', '✓'],
  Fulfilled: ['healthy', '✓'],
  Cancelled: ['neutral', '⊘'],
  'Not yet requested': ['neutral', '•'],
  'Over budget': ['risk', '!'],
};

export function pillTone(value) {
  return PILL[value]?.[0] ?? 'neutral';
}

export default function ProgramPill({ value, label, tone, icon, className = '' }) {
  const preset = PILL[value] ?? ['neutral', ''];
  const resolvedTone = tone ?? preset[0];
  const resolvedIcon = icon ?? preset[1];
  const text = label ?? value;

  return (
    <span className={`program-pill ${resolvedTone} ${className}`.trim()}>
      {text}
      {resolvedIcon && <span aria-hidden="true">{resolvedIcon}</span>}
    </span>
  );
}
