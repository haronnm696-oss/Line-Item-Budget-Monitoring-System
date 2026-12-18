/**
 * What still needs fixing in a Draft / Returned LIB, as Form B shows it
 * (components/projects/FormBTable.jsx). Display only: the server works the
 * issues out live (backend LibIssueService) and refuses the submit while
 * any is left; it sends none for a Submitted or Approved LIB.
 *
 *   form_b.sections[…].items[…].issues: [{ code, field, message }]
 *   form_b.issue_count: line items with at least one issue
 *   form_b.lib_issues: [{ code, message }] (totals against the budget and grant)
 */

/** "1 line item needs fixing" / "3 line items need fixing". */
export function issueCountText(count) {
  return count === 1 ? '1 line item needs fixing' : `${count} line items need fixing`;
}

/** The issues of one Form B line item, when the table shows issues. */
export function rowIssues(item, show = true) {
  return show && Array.isArray(item?.issues) ? item.issues : [];
}

/** The Edit dialog's fields an issue can point at (LibIssueService `field`). */
const DIALOG_FIELDS = ['line_item_name', 'quantity', 'rate', 'rate_period', 'periods'];

/**
 * The issue messages of a line item by the Edit dialog field they go
 * under: { rate: ['No amount: …'], … }. Periods are shown only for Monthly /
 * Quarterly, so a periods issue goes under "Paid" when that field is hidden
 * (a one-time item with periods). An unknown field goes under the item name.
 */
export function issuesByField(issues, { periodsShown = true } = {}) {
  const out = {};
  for (const issue of issues ?? []) {
    if (!issue?.message) continue;
    let field = DIALOG_FIELDS.includes(issue.field) ? issue.field : 'line_item_name';
    if (field === 'periods' && !periodsShown) field = 'rate_period';
    (out[field] ??= []).push(issue.message);
  }
  return out;
}

/**
 * The red box above the table, or null when nothing needs fixing:
 * "N line items need fixing before you can submit the LIB for approval."
 * then the LIB checks (allocated vs total budget, funder vs MOA grant).
 */
export function issuesAlert(formB) {
  const count = Number(formB?.issue_count) || 0;
  const lines = (formB?.lib_issues ?? []).map((issue) => issue.message).filter(Boolean);
  if (count === 0 && lines.length === 0) return null;
  return {
    title: count > 0
      ? `${issueCountText(count)} before you can submit the LIB for approval.`
      : 'Fix the LIB totals before you can submit it for approval.',
    lines,
  };
}
