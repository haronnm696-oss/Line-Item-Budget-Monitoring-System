import { LIB_NOT_APPROVED, libApproved, libBannerText } from '../lib/libStatus';
import { liquidationAllowed, noSpendingText, spendingBlocked } from '../lib/projectStatus';

/**
 * Banner for pages that record spending (expenses, purchase requests,
 * payroll, release requests):
 *   - the project is For closeout, Completed or Terminated: "This project is
 *     … ; no new spending can be recorded." (`liquidation`: the page also
 *     takes liquidation requests, which stay allowed unless Completed);
 *   - else "The LIB is not yet approved" until the LIB is approved.
 * Renders nothing otherwise. The server refuses those actions too.
 */
export default function LibBanner({ project, what, liquidation = false }) {
  if (!project) return null;
  if (spendingBlocked(project)) {
    return (
      <div className="program-banner warn" role="status">
        <b><span aria-hidden="true">⊘ </span>{noSpendingText(project)}</b>
        {liquidation && liquidationAllowed(project) ? ' Liquidation requests are still allowed.' : ''}
      </div>
    );
  }
  if (libApproved(project)) return null;
  return (
    <div className="program-banner warn" role="status">
      <b><span aria-hidden="true">⚠ </span>{LIB_NOT_APPROVED}.</b> {libBannerText(project.lib_status, what)}
    </div>
  );
}
