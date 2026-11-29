import { LIB_NOT_APPROVED, libApproved, libBannerText } from '../lib/libStatus';

/**
 * "The LIB is not yet approved" banner for pages that record spending
 * (expenses, purchase requests, payroll, release requests). Renders nothing
 * once the project's LIB is approved. The server refuses those actions too.
 */
export default function LibBanner({ project, what }) {
  if (!project || libApproved(project)) return null;
  return (
    <div className="program-banner warn" role="status">
      <b><span aria-hidden="true">⚠ </span>{LIB_NOT_APPROVED}.</b> {libBannerText(project.lib_status, what)}
    </div>
  );
}
