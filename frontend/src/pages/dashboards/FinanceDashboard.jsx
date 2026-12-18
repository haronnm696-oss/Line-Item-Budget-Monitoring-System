import { useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { pageUrl } from '../../lib/leaderOverviewLinks';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import ReleasesKpi from '../../components/ReleasesKpi';
import LateReceipts from '../../components/finance/LateReceipts';
import RecentDisbursements from '../../components/disbursements/RecentDisbursements';
import DetailModal from '../../components/DetailModal';
import DocumentList from '../../components/leader/DocumentList';
import { formatPct, peso } from '../../components/money';
import { useReleases } from '../../lib/releasedFunds';
import Tip, { SPENT_RULE } from '../../components/Tip';
import KpiCard, { KPI_ICONS } from '../../components/program/KpiCard';

/**
 * Finance/Admin Overview (read only): what is in routing, what became spent
 * this month, missing receipts and Total spent, the newest disbursements
 * and receipts added after an expense was counted (late receipts). Nothing
 * waits for Finance/Admin any more: the Research Assistant routes purchase
 * requests and payroll and enters the Cashier's check.
 *
 * KPI figures are shown as the exact server values (ProjectFinancialService),
 * never a counting animation: an animation paused mid-way (background tab,
 * printing) once showed ₱365.00 for a ₱500.00 Total spent.
 */
export default function FinanceDashboard() {
  const picker = useAssignedProject({ role: 'finance-admin' });
  const overview = useApiData(picker.projectId ? ENDPOINTS.financeOverview(picker.projectId) : null);
  const funds = useReleases(picker.projectId);
  const [lateOpen, setLateOpen] = useState(null); // a late receipt row

  const data = overview.data;
  const kpis = data?.kpis;
  const q = picker.projectId ? `?project=${picker.projectId}` : '';
  const inRouting = Number(kpis?.in_routing) || 0;

  return (
    <div className="ld-page">
      {/* The releases are a KPI card below (ReleasesKpi), so the header has no summary bar here. */}
      <ProjectHeader project={picker.project} page="Overview" funder={data?.project?.funder} greeting summary={false} />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Overview</h2>
        </div>
      </div>

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <LoadState state={overview} loadingText="Loading project data…">
          {data && (
            <>
              <div className="pl-kpi-grid fin-kpi-grid kpi-grid-5">
                <Kpi hero to={pageUrl('/disbursements', { tab: 'routing' }, picker.projectId)} label="In routing" icon={KPI_ICONS.time} value={inRouting}
                  sub={inRouting > 0 ? `${peso(kpis.in_routing_amount)} moving through the offices` : 'Nothing moving through the offices'} />
                <Kpi to={pageUrl('/disbursements', {}, picker.projectId)} label={`Spent in ${kpis.month_label ?? 'this month'}`} icon={KPI_ICONS.verified} value={kpis.verified_this_month} format={peso}
                  sub={`${plural(kpis.verified_this_month_expenses, 'expense')} · ${kpis.verified_this_month_payroll} payroll`} />
                <Kpi alert={kpis.missing_receipts > 0} to={`/transactions${q}${q ? '&' : '?'}receipt=missing`} label="Missing receipts" icon={KPI_ICONS.receipt} value={kpis.missing_receipts}
                  sub={kpis.verified_expenses > 0
                    ? `${formatPct(kpis.receipt_compliance_pct)} compliant`
                    : 'No verified expenses yet'} />
                <Kpi to={`/transactions${q}`} label="Total spent" icon={KPI_ICONS.spent} tip={SPENT_RULE} value={kpis.total_spent} format={peso}
                  sub={`${formatPct(kpis.utilization_pct)} of ${peso(kpis.total_budget)}`} />
                <ReleasesKpi releases={funds.releases} funder={data.project?.funder ?? picker.project?.agency} />
              </div>

              <RecentDisbursements rows={data.disbursements} listHref={pageUrl('/disbursements', {}, picker.projectId)} />

              {data.late_receipts?.length > 0 && (
                <section className="program-card">
                  <LateReceipts items={data.late_receipts} onOpen={setLateOpen} />
                </section>
              )}
            </>
          )}
        </LoadState>
      </LoadState>

      {lateOpen && (
        <DetailModal
          titleId="fin-late-title"
          title={lateOpen.title}
          eyebrow={`Expense · ${lateOpen.reference}`}
          icon="▤"
          amount={lateOpen.amount}
          onClose={() => setLateOpen(null)}
        >
          <p className="ld-muted">A receipt was added after this expense was counted as spent. It stays counted; nothing is verified again.</p>
          <h3 className="ld-panel-sub">Documents</h3>
          <DocumentList type="expense" id={lateOpen.expense_id} />
        </DetailModal>
      )}
    </div>
  );
}

function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * A KPI card that opens its page. With `tip`, the label explains itself
 * (Tip); the label then sits outside the link (a link cannot hold a
 * button) and the figure below it opens the page.
 */
function Kpi({ label, value, sub, to, format, icon = null, tip = null, alert = false, hero = false }) {
  return (
    <KpiCard
      to={to}
      split={Boolean(tip)}
      featured={hero}
      alert={alert}
      icon={icon}
      label={tip ? <Tip text={tip}>{label}</Tip> : label}
      // Exact value, never a counting animation.
      value={format ? format(value) : Number(value || 0).toLocaleString('en-PH')}
      sub={sub || null}
    />
  );
}
