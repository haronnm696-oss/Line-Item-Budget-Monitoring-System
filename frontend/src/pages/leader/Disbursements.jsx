import { useState } from 'react';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { useAuth } from '../../context/AuthContext';
import { normalizeRole } from '../../lib/roles';
import { canEncode } from '../../lib/sharedRecords';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import DisbursementsView from '../../components/disbursements/DisbursementsView';
import AddDisbursementDialog from '../../components/disbursements/AddDisbursementDialog';

const QUERY_KEYS = ['tab', 'year', 'month', 'quarter', 'page'];

/**
 * List of disbursements (Project Leader, Finance/Admin, Research Assistant,
 * Researcher): what was paid on the project. Filters and the tab live in
 * the URL (?project=&tab=routing&year=&month=&quarter=&page=), so a
 * notification opens the right view. The "In routing" tab is not shown to
 * Researchers; payroll names come from the server for every role but them.
 *
 * The Research Assistant has "Add disbursement": the check of a purchase
 * request or payroll whose routing reached the Cashier (never one without
 * such a record). Every other role reads the list only.
 */
export default function Disbursements() {
  const picker = useAssignedProject();
  const role = normalizeRole(useAuth().user);
  const { get, update } = useUrlQuery();
  const query = Object.fromEntries(QUERY_KEYS.map((key) => [key, get(key)]));
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState('');
  // A new check: the list loads again (the view remounts).
  const [refreshKey, setRefreshKey] = useState(0);
  const canAdd = canEncode(role) && Boolean(picker.projectId);

  return (
    <div className="ld-page">
      <ProjectHeader project={picker.project} page="List of disbursements" />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">List of disbursements</h2>
          {picker.projectId && (
            <p className="program-sub pl-meta">
              {canAdd
                ? 'Each check issued for a purchase request or payroll is listed here and counted as spent.'
                : 'Read-only. Each check issued for a purchase request or payroll is listed here and counted as spent.'}
            </p>
          )}
        </div>
        {canAdd && (
          <div className="pl-head-actions">
            <button type="button" className="program-btn primary" onClick={() => { setNotice(''); setAdding(true); }}>Add disbursement</button>
          </div>
        )}
      </div>

      {notice && <div className="program-banner ok" role="status" aria-live="polite">{notice}</div>}

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        {picker.projectId && (
          <DisbursementsView
            key={`${picker.projectId}#${refreshKey}`}
            projectId={picker.projectId}
            role={role}
            query={query}
            onQuery={update}
            showRouting={role !== 'RES'}
          />
        )}
      </LoadState>

      {adding && canAdd && (
        <AddDisbursementDialog
          projectId={picker.projectId}
          onClose={() => setAdding(false)}
          onDone={(text) => { setAdding(false); setNotice(text); update({ tab: '', page: '' }); setRefreshKey((value) => value + 1); }}
        />
      )}
    </div>
  );
}
