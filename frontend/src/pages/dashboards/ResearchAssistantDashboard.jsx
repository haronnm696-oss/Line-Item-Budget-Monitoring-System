import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { parseOpen } from '../../lib/assistantStatus';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import ReleasesKpi from '../../components/ReleasesKpi';
import AnimatedNumber from '../../components/program/AnimatedNumber';
import KpiCard, { KPI_ICONS } from '../../components/program/KpiCard';
import AssistantRecordPanel from '../../components/assistant/AssistantRecordPanel';
import StagePill from '../../components/assistant/StagePill';
import { useRecordActions } from '../../components/assistant/useRecordActions';
import BalancingCheck from '../../components/assistant/BalancingCheck';
import { peso } from '../../components/money';
import { useReleases } from '../../lib/releasedFunds';
import { formatDate } from '../../lib/datetime';
import { preparedByText } from '../../lib/sharedRecords';

const RECENT_LIMIT = 5;

/**
 * Research Assistant Overview: what they encoded and where it is now, and
 * the balancing query for one line item. It has no create buttons: each
 * page (Purchase requests, Payroll) has its own, and documents are attached
 * inside each record. The "Tracking" KPI (in routing or waiting for a
 * check) and the sidebar badge use the same server query
 * (assistant-overview); "Missing receipts" opens Expenses and receipts.
 * The project is in the project header (ProjectHeader); the top-bar
 * switcher changes it.
 */
export default function ResearchAssistantDashboard() {
  const picker = useAssignedProject({ role: 'research-assistant' });
  const overview = useApiData(picker.projectId ? ENDPOINTS.assistantOverview(picker.projectId) : null);
  const { get, update } = useUrlQuery();
  const open = parseOpen(get('open'));
  const [refreshKey, setRefreshKey] = useState(0);
  const funds = useReleases(picker.projectId);
  const reload = () => { overview.retry(); funds.refresh(); setRefreshKey((value) => value + 1); };
  const actions = useRecordActions({ projectId: picker.projectId, onChanged: reload });

  const data = overview.data;
  const q = picker.projectId ? `?project=${picker.projectId}` : '';

  return (
    <div className="ld-page">
      {/* The releases are a KPI card below (ReleasesKpi), so the header has no summary bar here. */}
      <ProjectHeader project={picker.project} page="Overview" funder={data?.project?.funder} greeting summary={false}>
        {data?.project?.project_leader && <p className="program-sub pl-meta">Project Leader: {data.project.project_leader}</p>}
      </ProjectHeader>
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Overview</h2>
        </div>
      </div>

      {actions.feedback && (
        <div className={`program-banner ${actions.feedback.tone}`} role="status" aria-live="polite">{actions.feedback.text}</div>
      )}

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <LoadState state={overview} loadingText="Loading your submissions…">
          {data && (
            <>
              <div className="pl-kpi-grid ra-kpi-grid">
                <TrackingKpi value={data.kpis.waiting} to={`/tracking${q}`} />
                <Kpi to={`/purchase-requests${q}`} label="Drafts not yet routed" value={data.kpis.drafts} icon={KPI_ICONS.waiting} />
                <Kpi to={`/expenses${q}`} label="Missing receipts" value={data.kpis.missing_receipts} icon={KPI_ICONS.receipt} />
                <ReleasesKpi releases={funds.releases} funder={data.project?.funder ?? picker.project?.agency} />
              </div>

              <section className="program-card">
                <div className="program-card-head">
                  <div>
                    {/* The newest records of the project (assistant-overview); each row says who prepared it. */}
                    <div className="program-card-title">Latest project records</div>
                  </div>
                  <Link className="program-card-link" to={`/tracking${q}`}>Tracking</Link>
                </div>
                {data.submissions.length === 0 ? (
                  <p className="ld-empty">Nothing has been encoded on this project yet. <Link to={`/purchase-requests${q}`}>Prepare a purchase request</Link> to start.</p>
                ) : (
                  <RecentList items={data.submissions.slice(0, RECENT_LIMIT)} onOpen={(item) => update({ open: item.key })} />
                )}
              </section>

              <BalancingCheck projectId={picker.projectId} />
            </>
          )}
        </LoadState>
      </LoadState>

      {picker.projectId && (
        <AssistantRecordPanel projectId={picker.projectId} target={open} refreshKey={refreshKey} actions={actions} onClose={() => update({ open: '' })} />
      )}
      {actions.dialog}
    </div>
  );
}

function Kpi({ label, value, to, icon }) {
  return <KpiCard to={to} icon={icon} label={label} value={<AnimatedNumber value={value} />} />;
}

/** The hero card: the whole card opens Tracking, at any count. */
function TrackingKpi({ value, to }) {
  return (
    <KpiCard
      featured
      to={to}
      icon={KPI_ICONS.time}
      label="Tracking"
      value={<AnimatedNumber value={value} />}
      sub={value > 0 ? 'In routing or waiting for a check' : 'Nothing in routing'}
    />
  );
}

/** The newest submissions (the server sends them newest first). */
function RecentList({ items, onOpen }) {
  return (
    <ul className="ra-recent" aria-label="Latest project records">
      {items.map((item) => (
        <li key={item.key} className="ra-recent-row">
          <div className="ra-recent-main">
            <button type="button" className="ld-link ra-recent-title" onClick={() => onOpen(item)}>{item.title || item.reference}</button>
            <div className="ra-recent-meta">{item.line_item || item.type_label} · Prepared by {preparedByText(item)}</div>
          </div>
          <StagePill status={item.workflow_status} type={['purchase_request', 'expense'].includes(item.type) ? item.type : null} fulfilment={item.fulfilment} />
          <span className="ra-recent-date">{formatDate(item.updated_at ?? item.submitted_at)}</span>
          <span className="ra-recent-amount">{item.amount != null ? peso(item.amount) : ''}</span>
        </li>
      ))}
    </ul>
  );
}
