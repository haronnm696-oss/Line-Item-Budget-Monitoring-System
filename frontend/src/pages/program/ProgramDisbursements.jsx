import { useUrlQuery } from '../../lib/useUrlQuery';
import DisbursementsView from '../../components/disbursements/DisbursementsView';

const QUERY_KEYS = ['project', 'year', 'month', 'quarter', 'page'];

/**
 * List of disbursements (Program Leader, read only): what every project
 * paid, in one list. It uses the same view as the other roles' List of
 * disbursements (components/disbursements/DisbursementsView.jsx, allProjects)
 * with a Project column and filter, the Year / Quarter / Month filters, the
 * total below and Export (CSV). The filters live in the URL
 * (?project=&year=&month=&quarter=&page=). Archived projects are listed
 * when their year (or the project) is chosen.
 */
export default function ProgramDisbursements() {
  const { get, update } = useUrlQuery();
  const query = Object.fromEntries(QUERY_KEYS.map((key) => [key, get(key)]));

  return (
    <>
      <div className="program-page-head">
        <div>
          <h1 className="program-h1">List of disbursements</h1>
          <p className="program-sub">Read-only. Every check issued for a purchase request or payroll, on every project.</p>
        </div>
      </div>
      <DisbursementsView projectId={null} role="PRG" query={query} onQuery={update} allProjects idPrefix="prg-disb" />
    </>
  );
}
