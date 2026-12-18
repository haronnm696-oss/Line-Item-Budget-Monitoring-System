import { Fragment } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import { peso } from '../../components/money';

const GROUPS = [
  ['PS', 'Personal Services (PS)'],
  ['MOOE', 'Maintenance and Other Operating Expenses (MOOE)'],
];

function sum(rows, key) {
  return Math.round(rows.reduce((total, row) => total + (Number(row[key]) || 0), 0) * 100) / 100;
}

function Money({ value }) {
  const negative = Number(value) < 0;
  return <span className={negative ? 'ld-neg' : ''}>{negative ? '⚠ ' : ''}{peso(value)}</span>;
}

/** Older records still waiting (expenses before routing, payroll, approved requests): the legacy "pending". */
function legacyPending(row) {
  return Math.round(((Number(row.pending_expenses) || 0) + (Number(row.pending_purchase_requests) || 0) + (Number(row.pending_payroll) || 0)) * 100) / 100;
}

/**
 * Balancing query (Research Assistant): every line item of the project,
 * grouped by PS and MOOE with subtotals and the project total: Allocated,
 * Spent, In routing (purchase requests and payroll moving through the
 * offices, not spent yet) and Available. Older records still waiting
 * (expenses recorded before routing, waiting for their check) show in their
 * own column only while there are any. Figures come from GET
 * /projects/:id/balancing; ?line_item= highlights one row.
 */
export default function BalancingQuery() {
  const picker = useAssignedProject({ role: 'research-assistant' });
  const { get } = useUrlQuery();
  const state = useApiData(picker.projectId ? ENDPOINTS.balancing(picker.projectId) : null);
  const rows = state.data?.line_items ?? [];
  const totals = state.data?.totals;
  const highlight = get('line_item');
  const showLegacy = rows.some((row) => legacyPending(row) > 0);
  const columns = showLegacy ? 6 : 5;

  return (
    <div className="ld-page">
      <ProjectHeader project={picker.project} page="Balancing query" />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Balancing query</h2>
        </div>
      </div>

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <LoadState state={state} loadingText="Loading line items…" emptyText="This project has no line items yet." isEmpty={rows.length === 0}>
          <section className="program-card">
            <div className="ra-table-scroll">
              <table className="program-table ld-table">
                <caption className="pa-sr-only">Balancing per line item</caption>
                <thead>
                  <tr>
                    <th scope="col">Line item</th>
                    <th scope="col" className="num">Allocated</th>
                    <th scope="col" className="num">Spent</th>
                    <th scope="col" className="num">In routing</th>
                    {showLegacy && <th scope="col" className="num">Older, waiting</th>}
                    <th scope="col" className="num">Available</th>
                  </tr>
                </thead>
                <tbody>
                  {GROUPS.map(([type, label]) => {
                    const group = rows.filter((row) => row.type === type);
                    if (group.length === 0) return null;
                    return (
                      <Fragment key={type}>
                        <tr className="ld-group-row"><th colSpan={columns} scope="colgroup">{label}</th></tr>
                        {group.map((row) => (
                          <tr key={row.id} className={String(row.id) === highlight ? 'ld-highlight' : ''}>
                            <td>
                              <div className="project-name">{row.name}</div>
                              {row.code && <div className="project-code">{row.code}</div>}
                              {row.honoraria && <div className="project-code">Honoraria: paid through Payroll</div>}
                            </td>
                            <td className="num">{peso(row.allocated)}</td>
                            <td className="num">{peso(row.spent)}</td>
                            <td className="num">{peso(row.in_routing ?? 0)}</td>
                            {showLegacy && <td className="num">{peso(legacyPending(row))}</td>}
                            <td className="num ld-amount"><Money value={row.available} /></td>
                          </tr>
                        ))}
                        <tr className="ld-subtotal">
                          <th scope="row">{type} subtotal</th>
                          <td className="num">{peso(sum(group, 'allocated'))}</td>
                          <td className="num">{peso(sum(group, 'spent'))}</td>
                          <td className="num">{peso(sum(group, 'in_routing'))}</td>
                          {showLegacy && <td className="num">{peso(sum(group.map((row) => ({ value: legacyPending(row) })), 'value'))}</td>}
                          <td className="num"><Money value={sum(group, 'available')} /></td>
                        </tr>
                      </Fragment>
                    );
                  })}
                  {totals && (
                    <tr className="ld-total">
                      <th scope="row">Project total</th>
                      <td className="num">{peso(totals.allocated)}</td>
                      <td className="num">{peso(totals.spent)}</td>
                      <td className="num">{peso(totals.in_routing ?? 0)}</td>
                      {showLegacy && <td className="num">{peso(totals.pending)}</td>}
                      <td className="num"><Money value={totals.available} /></td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="ld-muted">
              Spent = what the Cashier&apos;s checks paid (paid expenses and recorded payroll). In routing = purchase requests and payroll moving through the offices: not spent yet, and a new purchase request can use only what is left after them.
              {showLegacy && ' Older, waiting = expenses recorded before document routing that wait for their check, and older payroll or approved requests; they are held from Available until paid.'}
            </p>
          </section>
        </LoadState>
      </LoadState>
    </div>
  );
}
