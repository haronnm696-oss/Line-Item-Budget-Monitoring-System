import { peso } from '../components/money.js';

/**
 * The Total budget card's muted line on the Program Leader's project page:
 * "DOST ₱X + MSU counterpart ₱Y" from setup.funding_totals (the same
 * line-item sums as the other Overviews' funder_share / counterpart).
 * The counterpart part is left out when it is 0; no totals = no line.
 */
export function budgetSplitText(setup, project) {
  const totals = setup?.funding_totals;
  if (!totals) return null;
  const funder = setup?.labels?.funder || project?.funder || 'Funder';
  const agency = setup?.labels?.implementing_agency || 'Implementing agency';
  const counterpart = Number(totals.implementing_agency) || 0;
  const funderPart = `${funder} ${peso(totals.funder)}`;
  return counterpart > 0 ? `${funderPart} + ${agency} counterpart ${peso(counterpart)}` : funderPart;
}

/** Remaining as a percent of the budget (display only, like the Overviews). */
export function remainingPct(project) {
  const budget = Number(project?.budget) || 0;
  return budget > 0 ? ((Number(project?.remaining) || 0) / budget) * 100 : 0;
}
