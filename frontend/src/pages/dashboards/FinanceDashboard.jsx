import { useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { pageUrl } from '../../lib/leaderOverviewLinks';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import LateReceipts from '../../components/finance/LateReceipts';
import RecentDisbursements from '../../components/disbursements/RecentDisbursements';
import DetailModal from '../../components/DetailModal';
import DocumentList from '../../components/leader/DocumentList';
import { formatPct, peso } from '../../components/money';
import { useReleases } from '../../lib/releasedFunds';
import KpiCard, { KPI_ICONS } from '../../components/program/KpiCard';

/**
 * Finance/Admin Overview (read only): the header's KPI row (ProjectKpiRow),
 * then what became spent this month and missing receipts, the newest disbursements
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

  return (
    <div className="ld-page">
      {/* The header's KPI row (ProjectKpiRow); this Overview's own cards are a second row in the same style. */}
      <ProjectHeader
        project={picker.project}
        page="Overview"
        funder={data?.project?.funder}
        greeting
        funds={funds}
        kpiLinks={{
          spent: `/transactions${q}`,
          routing: pageUrl('/disbursements', { tab: 'routing' }, picker.projectId),
        }}
        kpiExtra={kpis && (
          <>
            <Kpi to={pageUrl('/disbursements', {}, picker.projectId)} label={`Spent in ${kpis.month_label ?? 'this month'}`} icon={KPI_ICONS.verified} value={kpis.verified_this_month} format={peso}
              sub={`${plural(kpis.verified_this_month_expenses, 'expense')} · ${kpis.verified_this_month_payroll} payroll`} />
            <Kpi alert={kpis.missing_receipts > 0} to={`/transactions${q}${q ? '&' : '?'}receipt=missing`} label="Missing receipts" icon={KPI_ICONS.receipt} value={kpis.missing_receipts}
              sub={kpis.verified_expenses > 0
                ? `${formatPct(kpis.receipt_compliance_pct)} compliant`
                : 'No paid expenses yet'} />
          </>
        )}
      />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Overview</h2>
        </div>
      </div>

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <LoadState state={overview} loadingText="Loading project data…" skeleton="cards">
          {data && (
            <>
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
          <p className="ld-muted">A receipt was added after this expense was counted as spent. It stays counted; nothing is counted again.</p>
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

/** A KPI card of the second row that opens its page. */
function Kpi({ label, value, sub, to, format, icon = null, alert = false }) {
  return (
    <KpiCard
      to={to}
      alert={alert}
      icon={icon}
      label={label}
      // Exact value, never a counting animation.
      value={format ? format(value) : Number(value || 0).toLocaleString('en-PH')}
      sub={sub || null}
    />
  );
}
