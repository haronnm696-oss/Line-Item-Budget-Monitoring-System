import { peso } from '../components/money.js';
import { expenseLineItems } from './expenseForm.js';
import { COUNTERPART, hasCounterpart, sourceName } from './fundingSource.js';

/**
 * Funder money released so far (GET /projects/:id/balancing -> releases,
 * from ProjectFinancialService::releaseSummary). Nothing can be charged to
 * the funder before the first release, and spending cannot go over what has
 * been released; the counterpart is not limited by releases. The server
 * decides, the page only explains. (Pure rules; the hook is useReleases()
 * in releasedFunds.js.)
 */
export const NO_RELEASE_HINT = 'No funds have been released for this project yet. Spending can start once the Program Leader approves the first fund release.';

/** "Only MSU counterpart can be spent until the first fund release." (the label comes from the API). */
export function counterpartOnlyHint(labels) {
  return `Only ${sourceName(COUNTERPART, labels)} can be spent until the first fund release.`;
}

/** The text of the released line ("From the funder: released ₱X · spent and pending ₱Y · left to spend ₱Z"). */
export function releasedLineText(releases) {
  return `From the funder: released ${peso(releases.released)} · spent and pending ${peso(releases.spent_pending)} · left to spend ${peso(releases.left)}`;
}

/** True only once the releases are known and nothing has been released (loading or errors never block). */
export function noFundsReleased(releases) {
  return Boolean(releases) && !releases.has_release;
}

/** Line items an expense may use that have a counterpart above 0 (honoraria lines are paid through Payroll). */
export function counterpartLineItems(items) {
  return expenseLineItems(items).filter((item) => hasCounterpart(item));
}

/**
 * Recording an expense: blocked only while nothing is released AND no line
 * item has a counterpart (the counterpart can be spent before a release).
 */
export function recordBlocked(releases, lineItems) {
  return noFundsReleased(releases) && counterpartLineItems(lineItems).length === 0;
}

/** A record drawing from the funder: payroll always; expenses and purchase requests unless charged to the counterpart. */
export function chargedToFunder(item) {
  if (!item) return false;
  if (item.type === 'payroll') return true;
  return (item.edit?.funding_source ?? 'funder') !== COUNTERPART;
}

/**
 * Why a draft cannot be submitted yet, or null: charged to the funder while
 * nothing is released, or more than is left of the released total (the
 * server's words). A draft expense linked to a purchase request already
 * counts as pending (it took over the request's money), so only the release
 * applies to it. Counterpart drafts are never held back.
 */
export function submitBlockReason(item, releases) {
  if (!releases || !chargedToFunder(item)) return null;
  if (!releases.has_release) return NO_RELEASE_HINT;
  if (item.type === 'expense' && item.edit?.purchase_request_id) return null;
  const amount = Number(item.amount) || 0;
  if (amount > (Number(releases.left) || 0) + 0.004) {
    return `This would bring spending to ${peso((Number(releases.spent_pending) || 0) + amount)}, more than the ${peso(releases.released)} released so far. Ask the Project Leader to request the next release.`;
  }
  return null;
}
