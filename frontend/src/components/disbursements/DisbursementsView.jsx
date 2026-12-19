import { Fragment, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { formatDate } from '../../lib/datetime';
import { pageSlice } from '../../lib/pagination';
import {
  DISBURSEMENTS_PER_PAGE, DISBURSEMENT_TABS, MONTHS, QUARTERS,
  batchLink, daysSince, disbursementCsvHeaders, disbursementCsvRows, disbursementQuery, filterLabel, hasPeople,
  payeeText, programDisbursementQuery, projectLabel, readFilters, routingKind, routingWhere,
} from '../../lib/disbursements';
import { csvRows } from '../../lib/csv';
import { saveBlob } from '../../lib/download';
import LoadState from '../LoadState';
import Pagination from '../common/Pagination';
import { peso } from '../money';

/**
 * The List of disbursements of one project (read only): every amount paid,
 * newest first, with Date issued, Check no., Payee, Purpose, Line item,
 * Amount and Prepared by; filters by year, month or calendar quarter; the
 * total of the filtered list below. A payroll row lists the people paid for
 * the Project Leader, Finance/Admin, Research Assistant and Program Leader
 * (the server sends `people`); a Researcher sees the combined payee only.
 *
 * The "In routing" tab (not for Researchers) lists the purchase requests
 * and payroll moving through the offices: the office that has each one and
 * since when.
 *
 * Controlled: `query` ({ tab, year, month, quarter, page }) and
 * `onQuery(changes)` let a page keep them in the URL (List of
 * disbursements) or in its own state (Program Leader project tab).
 *
 * `allProjects` (Program Leader's List of disbursements): every project in
 * one list (GET /program/disbursements), with a Project column and filter
 * (query.project), no "In routing" tab. Every list has the total below
 * and "Export CSV" (the filtered rows).
 */
export default function DisbursementsView({ projectId, role, query, onQuery, showRouting = true, idPrefix = 'disb', allProjects = false }) {
  const tab = showRouting && !allProjects && query.tab === 'routing' ? 'routing' : 'list';
  const filters = readFilters(query);
  const page = Math.max(1, Number(query.page) || 1);
  const top = useRef(null);

  return (
    <div className="disb" ref={top}>
      {showRouting && !allProjects && (
        <div className="program-filter-row ld-controls">
          <div className="program-tabs" role="tablist" aria-label="List of disbursements">
            {DISBURSEMENT_TABS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={tab === value}
                className={`program-tab${tab === value ? ' active' : ''}`}
                onClick={() => onQuery({ tab: value === 'list' ? '' : value, page: '' })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {tab === 'routing'
        ? <RoutingList projectId={projectId} page={page} onPage={(next) => onQuery({ page: next > 1 ? String(next) : '' })} top={top} />
        : <DisbursementList projectId={projectId} role={role} filters={filters} page={page} onQuery={onQuery} top={top} idPrefix={idPrefix} allProjects={allProjects} projectFilter={allProjects ? String(query.project ?? '') : ''} />}
    </div>
  );
}

function DisbursementList({ projectId, role, filters, page, onQuery, top, idPrefix, allProjects, projectFilter }) {
  const url = allProjects
    ? `${ENDPOINTS.programDisbursements}${programDisbursementQuery({ ...filters, project: projectFilter })}`
    : projectId ? `${ENDPOINTS.disbursements(projectId)}${disbursementQuery(filters)}` : null;
  const state = useApiData(url);
  const [open, setOpen] = useState(() => new Set());
  const rows = Array.isArray(state.data?.disbursements) ? state.data.disbursements : [];
  const meta = state.data?.meta;
  const projects = Array.isArray(state.data?.projects) ? state.data.projects : [];
  const chosenProject = projectFilter ? projects.find((project) => String(project.id) === projectFilter) ?? null : null;
  const thisYear = new Date().getFullYear();
  const years = [...new Set([...(meta?.years ?? []), filters.year, thisYear].filter(Boolean))].sort((a, b) => b - a);
  const filtered = Boolean(filters.year || filters.month || filters.quarter || projectFilter);
  // "PRJ-001 · March 2026", or the dates alone.
  const scope = chosenProject ? `${chosenProject.code ?? projectLabel(chosenProject)} · ${filterLabel(filters)}` : filterLabel(filters);
  const columns = allProjects ? 8 : 7;
  function exportCsv() {
    const content = csvRows(disbursementCsvRows(rows, { withProject: allProjects }), disbursementCsvHeaders({ withProject: allProjects }));
    const stamp = new Date().toISOString().slice(0, 10);
    saveBlob(new Blob([content], { type: 'text/csv;charset=utf-8;' }), `list_of_disbursements_${stamp}.csv`);
  }
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / DISBURSEMENTS_PER_PAGE)));
  const shown = pageSlice(rows, currentPage, DISBURSEMENTS_PER_PAGE);
  const set = (changes) => onQuery({ ...changes, page: '' });
  const toggle = (id) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <>
      <div className="program-filter-row ld-controls">
        {allProjects && (
          <div className="program-field">
            <label htmlFor={`${idPrefix}-project`}>Project</label>
            <select id={`${idPrefix}-project`} className="program-select" value={projectFilter} onChange={(e) => set({ project: e.target.value })}>
              <option value="">All projects</option>
              {projects.map((project) => <option key={project.id} value={String(project.id)}>{projectLabel(project)}</option>)}
            </select>
          </div>
        )}
        <div className="program-field">
          <label htmlFor={`${idPrefix}-year`}>Year</label>
          <select id={`${idPrefix}-year`} className="program-select" value={filters.year ?? ''} onChange={(e) => set({ year: e.target.value })}>
            <option value="">All years</option>
            {years.map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
        </div>
        <div className="program-field">
          <label htmlFor={`${idPrefix}-quarter`}>Quarter</label>
          <select id={`${idPrefix}-quarter`} className="program-select" value={filters.quarter ?? ''} onChange={(e) => set({ quarter: e.target.value, month: '' })}>
            <option value="">All quarters</option>
            {QUARTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="program-field">
          <label htmlFor={`${idPrefix}-month`}>Month</label>
          <select id={`${idPrefix}-month`} className="program-select" value={filters.month ?? ''} onChange={(e) => set({ month: e.target.value, quarter: '' })}>
            <option value="">All months</option>
            {MONTHS.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}
          </select>
        </div>
        {filtered && (
          <button type="button" className="program-btn" onClick={() => set({ year: '', month: '', quarter: '', ...(allProjects ? { project: '' } : {}) })}>Clear filters</button>
        )}
      </div>
      {allProjects && !projectFilter && !filters.year && (
        <p className="ld-hint">Archived projects are left out. Choose a year (or the project) to include them.</p>
      )}

      <LoadState
        state={state}
        loadingText="Loading disbursements…"
        emptyText={filtered ? `No disbursement in ${scope}.` : 'No disbursement yet. A check issued for a purchase request or payroll is listed here.'}
        isEmpty={rows.length === 0}
      >
        <section className="program-card ld-list-card">
          <div className="program-card-head">
            <div>
              <div className="program-card-title">{meta?.count ?? rows.length} disbursement{(meta?.count ?? rows.length) === 1 ? '' : 's'}</div>
              <div className="program-card-sub">{scope}</div>
            </div>
            <button type="button" className="program-btn" onClick={exportCsv}>Export CSV</button>
          </div>
          <div className="program-scroll">
            <table className="program-table ld-table disb-table">
              <caption className="pa-sr-only">List of disbursements, {scope}</caption>
              <thead>
                <tr>
                  {allProjects && <th scope="col">Project</th>}
                  <th scope="col">Date issued</th>
                  <th scope="col">Check no.</th>
                  <th scope="col">Payee</th>
                  <th scope="col">Purpose</th>
                  <th scope="col">Line item</th>
                  <th scope="col" className="num">Amount</th>
                  <th scope="col">Prepared by</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => {
                  const expandable = hasPeople(row);
                  const isOpen = open.has(row.id);
                  const link = batchLink(row, role, projectId);
                  return (
                    <Fragment key={row.id}>
                      <tr>
                        {allProjects && (
                          <td data-label="Project">
                            <div className="project-name">{row.project?.code ?? '—'}</div>
                            {row.project?.title && <div className="project-code">{row.project.title}{row.project.archived ? ' (archived)' : ''}</div>}
                          </td>
                        )}
                        <td data-label="Date issued">{formatDate(row.date)}</td>
                        <td data-label="Check no.">{row.check_no || '—'}</td>
                        <td data-label="Payee">
                          {row.kind === 'payroll' && <span className="ra-type">Payroll</span>} {payeeText(row)}
                          {expandable && (
                            <div>
                              <button type="button" className="ld-link" aria-expanded={isOpen} onClick={() => toggle(row.id)}>
                                {isOpen ? 'Hide names' : `Show names (${row.people.length})`}
                              </button>
                            </div>
                          )}
                          {link && <div><Link className="ld-link" to={link}>Open payroll</Link></div>}
                        </td>
                        <td data-label="Purpose">
                          <div className="ra-desc">{row.purpose || '—'}</div>
                          {row.reference && <div className="project-code">{row.reference}</div>}
                        </td>
                        <td data-label="Line item">{row.line_item ?? '—'}{row.category && <div className="project-code">{row.category}</div>}</td>
                        <td data-label="Amount" className="num ld-amount">{peso(row.amount)}</td>
                        <td data-label="Prepared by">{row.prepared_by ?? '—'}</td>
                      </tr>
                      {expandable && isOpen && (
                        <tr className="disb-people">
                          <td colSpan={columns}>
                            <span className="pa-sr-only">People paid:</span>
                            <ul className="disb-people-list">
                              {row.people.map((name, index) => <li key={`${index}-${name}`}>{name}</li>)}
                            </ul>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="ld-total">
                  <th scope="row" colSpan={columns - 2}>Total ({scope})</th>
                  <td className="num">{peso(meta?.amount ?? 0)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
          <Pagination
            page={currentPage}
            total={rows.length}
            perPage={DISBURSEMENTS_PER_PAGE}
            noun="disbursements"
            scrollTarget={top}
            onChange={(next) => onQuery({ page: next > 1 ? String(next) : '' })}
          />
        </section>
      </LoadState>
    </>
  );
}

function RoutingList({ projectId, page, onPage, top }) {
  const state = useApiData(projectId ? ENDPOINTS.projectRouting(projectId) : null);
  const rows = Array.isArray(state.data?.routing) ? state.data.routing : [];
  const last = Math.max(1, Math.ceil(rows.length / DISBURSEMENTS_PER_PAGE));
  const currentPage = Math.min(page, last);
  const shown = pageSlice(rows, currentPage, DISBURSEMENTS_PER_PAGE);

  return (
    <LoadState state={state} loadingText="Loading what is in routing…" emptyText="Nothing is in routing: no purchase request or payroll is moving through the offices." isEmpty={rows.length === 0}>
      <section className="program-card ld-list-card">
        <div className="program-card-head">
          <div>
            <div className="program-card-title">{rows.length} in routing</div>
            <div className="program-card-sub">Not spent yet: the Cashier&apos;s check makes them disbursements.</div>
          </div>
        </div>
        <div className="program-scroll">
          <table className="program-table ld-table disb-table">
            <caption className="pa-sr-only">Purchase requests and payroll in routing</caption>
            <thead>
              <tr>
                <th scope="col">Reference</th>
                <th scope="col">Purpose</th>
                <th scope="col" className="num">Amount</th>
                <th scope="col">Current office</th>
                <th scope="col">Received there</th>
                <th scope="col">Prepared by</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => {
                const where = routingWhere(row);
                const days = daysSince(where.since);
                return (
                  <tr key={`${row.kind}-${row.id}`}>
                    <td data-label="Reference">
                      {row.reference}
                      <div className="ra-type">{routingKind(row)}</div>
                    </td>
                    <td data-label="Purpose"><div className="ra-desc">{row.title}</div>{row.payee && <div className="project-code">{row.payee}</div>}</td>
                    <td data-label="Amount" className="num ld-amount">{peso(row.amount)}</td>
                    <td data-label="Current office">
                      <span aria-hidden="true">{where.waitingFirst ? '•' : '◷'}</span> {where.office}
                    </td>
                    <td data-label="Received there">
                      {where.since ? (
                        <>
                          {formatDate(where.since)}
                          {days != null && <div className="project-code">{days === 0 ? 'Today' : `${days} day${days === 1 ? '' : 's'} ago`}</div>}
                        </>
                      ) : '—'}
                    </td>
                    <td data-label="Prepared by">{row.prepared_by ?? '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Pagination page={currentPage} total={rows.length} perPage={DISBURSEMENTS_PER_PAGE} noun="records" scrollTarget={top} onChange={onPage} />
      </section>
    </LoadState>
  );
}
