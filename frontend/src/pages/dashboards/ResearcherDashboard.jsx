import { Link } from 'react-router-dom';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { researcherOverviewLinks } from '../../lib/researcherOverviewLinks';
import { formatDate } from '../../lib/datetime';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import { useReleases } from '../../lib/releasedFunds';
import MonthlyExpenseTrend from '../../components/program/MonthlyExpenseTrend';
import PsMooeCard from '../../components/program/PsMooeCard';
import { peso } from '../../components/money';
import KpiCard, { KPI_ICONS } from '../../components/program/KpiCard';

/**
 * Researcher Overview (read-only): the project's budget, spending trend,
 * PS vs MOOE and the latest verified transactions (the Reports page is in
 * the sidebar). The KPI row is the header's (ProjectKpiRow, GET
 * /balancing); the rest comes from GET /projects/:id/budget-summary. No
 * control here changes data.
 */
export default function ResearcherDashboard() {
  const picker = useAssignedProject({ role: 'researcher' });
  const summary = useApiData(picker.projectId ? ENDPOINTS.budgetSummary(picker.projectId) : null);
  // The KPI row's figures (GET /balancing), passed to the header.
  const funds = useReleases(picker.projectId);
  const data = summary.data;
  const q = picker.projectId ? `?project=${picker.projectId}` : '';
  const links = researcherOverviewLinks(picker.projectId);

  return (
    <div className="ld-page">
      {/* The header's KPI row (ProjectKpiRow); this Overview's own card is a second row in the same style. */}
      <ProjectHeader
        project={picker.project}
        page="Overview"
        funder={data?.project?.funder}
        greeting
        funds={funds}
        kpiLinks={links}
        kpiExtra={data && (
          <KpiCard
            icon={KPI_ICONS.verified}
            label="Recorded transactions"
            value={Number(data.kpis.verified_transactions || 0).toLocaleString('en-PH')}
            sub={`${data.kpis.verified_with_receipt} with receipts on file`}
            to={links.verified}
          />
        )}
      />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Overview</h2>
        </div>
      </div>

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <LoadState state={summary} loadingText="Loading the budget…" skeleton="cards">
          {data && (
            <>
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
                  <p className="ld-empty">No paid expenses or recorded payroll yet.</p>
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
        <caption className="pa-sr-only">Latest recorded transactions</caption>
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
