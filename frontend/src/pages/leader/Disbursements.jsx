import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { useAuth } from '../../context/AuthContext';
import { normalizeRole } from '../../lib/roles';
import LoadState from '../../components/LoadState';
import ProjectLine from '../../components/ProjectLine';
import DisbursementsView from '../../components/disbursements/DisbursementsView';

const QUERY_KEYS = ['tab', 'year', 'month', 'quarter', 'page'];

/**
 * List of disbursements (Project Leader, Finance/Admin, Research Assistant,
 * Researcher): what was paid on the project, read only. Filters and the tab
 * live in the URL (?project=&tab=routing&year=&month=&quarter=&page=), so a
 * notification opens the right view. The "In routing" tab is not shown to
 * Researchers; payroll names come from the server for every role but them.
 */
export default function Disbursements() {
  const picker = useAssignedProject();
  const role = normalizeRole(useAuth().user);
  const { get, update } = useUrlQuery();
  const query = Object.fromEntries(QUERY_KEYS.map((key) => [key, get(key)]));

  return (
    <div className="ld-page">
      <div className="pl-head">
        <div>
          <h1 className="program-h1">List of disbursements</h1>
          <ProjectLine picker={picker} />
          {picker.projectId && (
            <p className="program-sub pl-meta">Read-only. Each check issued for a purchase request or payroll is listed here and counted as spent.</p>
          )}
        </div>
      </div>

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        {picker.projectId && (
          <DisbursementsView
            key={picker.projectId}
            projectId={picker.projectId}
            role={role}
            query={query}
            onQuery={update}
            showRouting={role !== 'RES'}
          />
        )}
      </LoadState>
    </div>
  );
}
