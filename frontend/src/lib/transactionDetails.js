/**
 * What the Transactions detail dialog shows: where the money went (what
 * for, to whom, when, from which source) and who recorded it, approved it
 * and entered its check, with earlier returns and their reason. The rows come from
 * GET /projects/{id}/transactions (`trail`, see ProjectLeaderService).
 * Payroll shows the period and head count only, never pay per person.
 */

import { formatDate, formatDateTime } from './datetime.js';
import { FUNDER, sourceName } from './fundingSource.js';

export const DASH = '—';

/** The text, or "—" when it is empty. */
export function orDash(value) {
  const text = value == null ? '' : String(value).trim();
  return text === '' ? DASH : text;
}

/** "Expense EXP-12 · Nov 10, 2026" or "Payroll PAY-… · Oct 31, 2026". */
export function transactionEyebrow(row) {
  if (row?.kind === 'payroll') {
    return ['Payroll', row.reference_no].filter(Boolean).join(' ') + ` · ${formatDate(row.date)}`;
  }
  return `Expense EXP-${row?.id} · ${formatDate(row?.expense_date ?? row?.date)}`;
}

/** "DOST" or "MSU counterpart" for an expense; null for payroll. */
export function fundedBy(row, labels) {
  if (row?.kind === 'payroll') return null;
  return sourceName(row?.funding_source || FUNDER, labels);
}

/** "PR-2026-11-004 · Reagents for the soil tests", or "—" when not linked. */
export function purchaseRequestText(request) {
  if (!request) return DASH;
  return [request.reference ?? (request.pr_no || `PR-${request.id}`), request.purpose].filter((part) => part && String(part).trim()).join(' · ');
}

function personnelText(count) {
  if (count == null) return DASH;
  return `${count} ${Number(count) === 1 ? 'person' : 'people'}`;
}

/** The details grid as [label, value] pairs ("—" for empty values). */
export function detailFields(row, labels) {
  const lineItem = orDash([row?.category, row?.line_item].filter(Boolean).join(' · '));
  if (row?.kind === 'payroll') {
    return [
      ['Period', orDash(row.period)],
      ['Personnel', personnelText(row.people)],
      ['Line item', lineItem],
      ['Reference', orDash(row.reference_no)],
    ];
  }
  return [
    ['Line item', lineItem],
    ['Payee', orDash(row?.payee)],
    ['OR / voucher no.', orDash(row?.reference_no)],
    ['Expense date', formatDate(row?.expense_date ?? row?.date)],
    ['Funded by', orDash(fundedBy(row, labels))],
    ['Purchase request', purchaseRequestText(row?.purchase_request)],
  ];
}

// Nobody verifies a record by hand any more: the step the server still calls
// `verified` is the check being entered, so it reads "Check recorded by"
// (label only; the data and older audit log entries are unchanged).
const STEP = {
  returned: { icon: '↩', label: 'Returned by' },
  submitted: { icon: '✎', label: 'Recorded and submitted by' },
  approved: { icon: '✓', label: 'Approved by' },
  verified: { icon: '✔', label: 'Check recorded by' },
};

/**
 * "Recorded by Ana Cruz" under a Transactions row: who encoded it, else who
 * entered its check (the server's `verified_by`); null when neither is known.
 */
export function recordedByText(row) {
  const name = String(row?.recorded_by ?? '').trim() || String(row?.verified_by ?? '').trim();
  return name ? `Recorded by ${name}` : null;
}

/** "Ana Cruz (Research Assistant)", or null. */
export function personText(person) {
  if (!person?.name) return null;
  return person.role ? `${person.name} (${person.role})` : person.name;
}

/**
 * The approval trail in order, one line per step:
 * { key, step, icon, label, who, when, reason, note }. `who` / `when` are
 * "—" when not on record; `note` replaces them (a Project Leader's own
 * record skips their approval).
 */
export function trailSteps(row) {
  const steps = Array.isArray(row?.trail) ? row.trail : [];
  return steps.map((step, index) => {
    const meta = STEP[step.step] ?? { icon: '•', label: step.step };
    let label = meta.label;
    if (step.step === 'submitted' && row?.kind === 'payroll') label = 'Prepared and submitted by';
    const submitter = personText(step.submitted_by);
    return {
      key: `${step.step}-${index}`,
      step: step.step,
      icon: meta.icon,
      label,
      who: [personText(step.by) ?? DASH, submitter && `submitted by ${submitter}`].filter(Boolean).join('; '),
      when: step.at ? formatDateTime(step.at) : DASH,
      reason: step.reason ? String(step.reason) : null,
      note: !step.by && step.note ? step.note : null,
    };
  });
}
