// LIB (Form B) approval status of a project (LibApprovalService on the
// server): draft -> submitted -> approved, or returned (editable again).
// The Project Leader prepares and submits the LIB; the Program Leader
// approves or returns it. Until it is approved, expenses, purchase
// requests, payroll and release requests of the project are refused by the
// server (422); pages show LIB_NOT_APPROVED and hide those actions.

export const LIB_NOT_APPROVED = 'The LIB is not yet approved';

export const LIB_STATUS_LABELS = {
  draft: 'Draft',
  submitted: 'Submitted',
  approved: 'Approved',
  returned: 'Returned',
};

/**
 * True only when the project's LIB is approved. A missing `lib_status` is
 * never read as approved: every project payload carries it, and actions
 * that need an approved LIB stay hidden until it says so.
 */
export function libApproved(project) {
  return project?.lib_status === 'approved';
}

/**
 * What the Project Leader's Line-item budget page shows for a LIB status
 * (from GET /projects/:id/lib): the editor (Add line item / Submit) while
 * Draft or Returned, the read-only Form B while Submitted, the balances
 * (allocated, spent, pending, available) once Approved. Null while the
 * status is not known yet (still loading): nothing is guessed.
 */
export function libPageView(status) {
  if (status === 'draft' || status === 'returned') return 'editor';
  if (status === 'submitted') return 'readonly';
  if (status === 'approved') return 'balances';
  return null;
}

/** Banner text under LIB_NOT_APPROVED for the pages that record spending. */
export function libBannerText(status, what = 'Expenses, purchase requests, payroll and release requests') {
  if (status === 'submitted') return `It is waiting for the Program Leader's approval. ${what} can be recorded once it is approved.`;
  if (status === 'returned') return `The Program Leader returned it for changes. ${what} can be recorded once it is approved.`;
  return `The Project Leader is still preparing it. ${what} can be recorded once the Program Leader approves it.`;
}

/** Status pill: text plus icon (never color alone). */
export function libStatusPill(status) {
  switch (status) {
    case 'approved': return { label: 'Approved', icon: '✓', tone: 'healthy' };
    case 'submitted': return { label: 'Submitted', icon: '•', tone: 'watch' };
    case 'returned': return { label: 'Returned', icon: '↩', tone: 'risk' };
    default: return { label: 'Draft', icon: '✎', tone: 'neutral' };
  }
}

/**
 * The Project Leader's LIB card (dashboard and Line-item budget page):
 * title, text and the one action offered ("prepare" | "submit" | null).
 * `lib` is GET /projects/:id/lib -> lib.
 */
export function libCard(lib) {
  if (!lib) return null;
  const status = lib.status ?? 'draft';
  if (status === 'approved') {
    return { status, title: 'LIB approved', text: 'The Line-Item Budget is approved and locked. Change allocations through a realignment request.', action: null };
  }
  if (status === 'submitted') {
    return { status, title: 'LIB submitted', text: "Waiting for the Program Leader's approval. The line items cannot change meanwhile.", action: null };
  }
  const returned = status === 'returned';
  const ready = Boolean(lib.can_submit);
  return {
    status,
    title: returned ? 'LIB returned for changes' : 'Prepare the LIB',
    text: returned
      ? 'Edit the line items and submit the LIB again.'
      : 'Add the line items of Form B, then submit the LIB to the Program Leader for approval.',
    reason: returned ? (lib.return_reason || null) : null,
    action: ready ? 'submit' : 'prepare',
    blocker: ready ? null : (lib.submit_blocker || null),
  };
}

/**
 * Hint for the grant amount and total budget fields of Edit details, or
 * null when they can change. The LIB was checked against them, so they are
 * locked while it is Submitted or Approved (the server refuses a change).
 */
export function moneyLockHint(lib) {
  if (!lib) return null;
  const status = lib.status ?? 'draft';
  if (status === 'submitted') return 'Locked while the LIB waits for approval. Return the LIB to change it.';
  if (status === 'approved') return 'Locked: the LIB is approved.';
  return null;
}

/**
 * Duplicate a line item and Import from file: only while the viewer can
 * edit the LIB (lib.can_edit, the Project Leader) and it is Draft or
 * Returned; hidden when Submitted or Approved.
 */
export function canAddLineItems(lib) {
  return Boolean(lib?.can_edit) && (lib.status === 'draft' || lib.status === 'returned');
}

/**
 * "Delete all line items": shown to the Project Leader while the LIB is
 * Draft or Returned and has line items; disabled with the server's reason
 * (lib.delete_all, the same check as Replace in the import) when anything
 * is linked. Returns { shown, disabled, reason, count, total }.
 */
export function deleteAllLineItems(lib) {
  const state = lib?.delete_all ?? {};
  const count = Number(state.count) || 0;
  const shown = canAddLineItems(lib) && Boolean(state.shown) && count > 0;
  return {
    shown,
    disabled: shown && !state.allowed,
    reason: shown && !state.allowed ? (state.reason || 'Something is already linked to these line items, so they cannot all be deleted.') : null,
    count,
    total: Number(state.total) || 0,
  };
}

/** The second confirmation: the project code typed exactly (spaces around it ignored). */
export function projectCodeMatches(typed, code) {
  const expected = String(code ?? '').trim();
  return expected !== '' && String(typed ?? '').trim() === expected;
}

/**
 * One summary row: a value against its target (null target = not
 * entered): "✓ Matches" or "⚠ ₱X short" / "⚠ ₱X over". Also used by the
 * Form B import's check line.
 */
export function summaryRow(label, value, target, formatPeso, unsetText) {
  const amount = Number(value) || 0;
  const goal = target == null ? 0 : Number(target) || 0;
  if (!(goal > 0)) {
    return { label, amount, target: null, state: 'unset', percent: 0, shortfall: 0, figures: `${formatPeso(amount)} / —`, status: `⚠ ${unsetText}` };
  }
  const difference = Math.round((amount - goal) * 100) / 100;
  const state = Math.abs(difference) < 0.005 ? 'match' : (difference > 0 ? 'over' : 'short');
  const gap = Math.abs(difference);
  return {
    label,
    amount,
    target: goal,
    state,
    // Capped at 100% when over (the text says by how much).
    percent: Math.min(100, Math.max(0, (amount / goal) * 100)),
    shortfall: state === 'match' ? 0 : gap,
    figures: `${formatPeso(amount)} / ${formatPeso(goal)}`,
    status: state === 'match' ? '✓ Matches' : `⚠ ${formatPeso(gap)} ${state}`,
  };
}

/**
 * The LIB summary card of the Line-item budget page (display only; the
 * server decides can_submit): the funder share against the MOA grant, the
 * allocated total against the total budget, and the one sentence beside
 * Submit for approval. `funder` is the funder's short name ("DOST").
 */
export function libSummary(lib, funder, formatPeso) {
  const grant = summaryRow(`${funder} share vs MOA grant`, lib.funder_total, lib.grant, formatPeso, 'MOA grant not entered');
  const budget = summaryRow('Allocated vs total budget', lib.total, lib.total_budget, formatPeso, 'Total budget not set');
  return { rows: [grant, budget], submit: submitText(lib, funder, grant, budget, formatPeso) };
}

/** Why Submit is disabled (the bigger fix first), or that it is ready. */
function submitText(lib, funder, grant, budget, formatPeso) {
  if (lib.can_submit) return { ready: true, text: 'Ready to send to the Program Leader.' };
  if (!(Number(lib.line_items) > 0)) return { ready: false, text: 'Add at least one line item.' };
  // Rows marked red come first: the server refuses the submit while any is left.
  if (Number(lib.issue_count) > 0) return { ready: false, text: lib.submit_blocker || 'Fix the line items marked red first.' };
  const fixes = [
    { row: budget, add: 'more in line items', remove: 'from line items', name: 'allocated total' },
    { row: grant, add: `more to the ${funder} share`, remove: `from the ${funder} share`, name: `${funder} share` },
  ].filter((fix) => fix.row.state === 'short' || fix.row.state === 'over')
    .sort((a, b) => b.row.shortfall - a.row.shortfall);
  if (fixes.length === 0) return { ready: false, text: lib.submit_blocker || 'The LIB cannot be submitted yet.' };
  const [first, second] = fixes;
  const amount = formatPeso(first.row.shortfall);
  let text = first.row.state === 'short' ? `Add ${amount} ${first.add}` : `Remove ${amount} ${first.remove}`;
  if (second) text += ` (${second.name} ${formatPeso(second.row.shortfall)} ${second.row.state})`;
  return { ready: false, text: `${text} before you can submit.` };
}

/**
 * The funder total against the MOA grant, as one sentence:
 * "Matches the MOA grant", or how much over / short it is.
 */
export function grantCheckText(funderTotal, grant, formatPeso) {
  const total = Number(funderTotal) || 0;
  if (grant == null || !(Number(grant) > 0)) return 'The MOA grant amount is not entered yet.';
  const difference = Math.round((total - Number(grant)) * 100) / 100;
  if (Math.abs(difference) < 0.005) return `Matches the MOA grant of ${formatPeso(grant)}.`;
  return `${formatPeso(Math.abs(difference))} ${difference > 0 ? 'over' : 'short of'} the MOA grant of ${formatPeso(grant)}.`;
}
