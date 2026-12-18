import { Link } from 'react-router-dom';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { researcherOverviewLinks } from '../../lib/researcherOverviewLinks';
import { formatDate } from '../../lib/datetime';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import ReleasesKpi from '../../components/ReleasesKpi';
import { useReleases } from '../../lib/releasedFunds';
import AnimatedNumber from '../../components/program/AnimatedNumber';
import MonthlyExpenseTrend from '../../components/program/MonthlyExpenseTrend';
import PsMooeCard from '../../components/program/PsMooeCard';
import { formatPct, peso } from '../../components/money';
import Tip from '../../components/Tip';
import KpiCard, { KPI_ICONS } from '../../components/program/KpiCard';

/**
 * Researcher Overview (read-only): the project's budget, spending trend,
 * PS vs MOOE and the latest verified transactions (the Reports page is in
 * the sidebar). Every number
 * comes from GET /projects/:id/budget-summary (the same calls as the
 * Project Leader Overview). No control here changes data.
 */
export default function ResearcherDashboard() {
  const picker = useAssignedProject({ role: 'researcher' });
  const summary = useApiData(picker.projectId ? ENDPOINTS.budgetSummary(picker.projectId) : null);
  // Funder money released so far and what is still available from it (the releases KPI card).
  const funds = useReleases(picker.projectId);
  const data = summary.data;
  const q = picker.projectId ? `?project=${picker.projectId}` : '';
  const links = researcherOverviewLinks(picker.projectId);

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
        <LoadState state={summary} loadingText="Loading the budget…">
          {data && (
            <>
              <div className="pl-kpi-grid kpi-grid-5">
                <KpiCard
                  featured
                  icon={KPI_ICONS.budget}
                  label="Total budget"
                  value={<AnimatedNumber value={data.kpis.total_budget} format={peso} />}
                  sub={`${data.project.funder ?? 'Funder'} ${peso(data.kpis.funder_share)} + ${data.project.implementing_agency || 'Implementing agency'} counterpart ${peso(data.kpis.counterpart)}`}
                  bar={data.kpis.utilization_pct}
                  to={links.budget}
                />
                <KpiCard
                  icon={KPI_ICONS.spent}
                  label={<Tip>Total spent</Tip>}
                  value={<AnimatedNumber value={data.kpis.total_spent} format={peso} />}
                  sub={`${formatPct(data.kpis.utilization_pct)} of budget`}
                  bar={data.kpis.utilization_pct}
                  to={links.spent}
                  split
                />
                <KpiCard
                  icon={KPI_ICONS.remaining}
                  label="Remaining balance"
                  value={<AnimatedNumber value={data.kpis.remaining} format={peso} />}
                  sub={`${formatPct(data.kpis.total_budget > 0 ? (data.kpis.remaining / data.kpis.total_budget) * 100 : 0)} still available`}
                  to={links.remaining}
                />
                <ReleasesKpi releases={funds.releases} funder={data.project?.funder} />
                <KpiCard
                  icon={KPI_ICONS.verified}
                  label="Recorded transactions"
                  value={<AnimatedNumber value={data.kpis.verified_transactions} />}
                  sub={`${data.kpis.verified_with_receipt} with receipts on file`}
                  to={links.verified}
                />
              </div>

              <div className="pl-row pl-row-trend">
                <MonthlyExpenseTrend months={data.monthly_expenses} />
                <PsMooeCard
                  summary={data.category_summary}
                  action={<Link className="program-card-link" to={`/budget${q}`}>View every line item</Link>}
                />
              </div>

              <section className="program-card">
                <div className="program-card-head">
                  <div>
                    <div className="program-card-title">Transaction summary</div>
                  </div>
                  <Link className="program-card-link" to={`/transactions${q}`}>View all</Link>
                </div>
                {data.transactions.length === 0 ? (
                  <p className="ld-empty">No verified expenses or payroll yet.</p>
                ) : (
                  <TransactionTable rows={data.transactions} />
                )}
              </section>
            </>
          )}
        </LoadState>
      </LoadState>
    </div>
  );
}

/** Latest verified transactions: date, reference, description, category, amount. */
function TransactionTable({ rows }) {
  return (
    <div className="ra-table-wrap">
      <table className="program-table ld-table ra-table">
        <caption className="pa-sr-only">Latest verified transactions</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Reference</th>
            <th scope="col">Description</th>
            <th scope="col">Category</th>
            <th scope="col" className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td data-label="Date">{formatDate(row.date)}</td>
              <td data-label="Reference">{row.reference_no || '—'}</td>
              <td data-label="Description">{row.description}</td>
              <td data-label="Category">{row.category ? <span className="res-cat">{row.category}</span> : null}</td>
              <td data-label="Amount" className="num ld-amount">{peso(row.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
