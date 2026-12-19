import { useRef } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { parseOpen } from '../../lib/assistantStatus';
import { formatDateTime } from '../../lib/datetime';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import StagePill from '../../components/assistant/StagePill';
import CheckDetails from '../../components/assistant/CheckDetails';
import { checkRows } from '../../lib/routing';
import RoutingTimeline from '../../components/assistant/RoutingTimeline';
import DetailModal from '../../components/DetailModal';
import DocumentList from '../../components/leader/DocumentList';
import { peso } from '../../components/money';
import PersonnelSection from '../../components/personnel/PersonnelSection';
import Pagination from '../../components/common/Pagination';
import { usePagedRows } from '../../lib/usePagedRows';

/**
 * Payroll (Finance/Admin, read-only): every pay-period batch of the project
 * with its stage and next step; a batch opens in a detail view with its
 * routing timeline (offices, check) and payroll files. The Research
 * Assistant routes it through the offices and enters the Cashier's check,
 * which records the verified expenses: Finance/Admin never verifies or
 * returns payroll. The Personnel section (read-only; the Program Leader
 * keeps it) shows who is paid and their honorarium.
 */
export default function FinancePayroll() {
  const picker = useAssignedProject({ role: 'finance-admin' });
  const { get, update } = useUrlQuery();
  const open = parseOpen(get('open'));
  const list = useApiData(picker.projectId ? ENDPOINTS.payrollBatches(picker.projectId) : null);
  const batches = Array.isArray(list.data?.batches) ? list.data.batches : [];
  const opened = open?.type === 'payroll' ? batches.find((batch) => batch.id === open.id) ?? null : null;
  const paged = usePagedRows(batches);
  const listTop = useRef(null);

  return (
    <div className="ld-page">
      <ProjectHeader project={picker.project} page="Payroll" />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Payroll</h2>
          {picker.projectId && <p className="program-sub pl-meta">Read-only. The Research Assistant routes each payroll and enters the Cashier&apos;s check.</p>}
        </div>
      </div>

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <LoadState state={list} loadingText="Loading payroll…" emptyText="No payroll has been prepared for this project yet." isEmpty={batches.length === 0}>
          <section className="program-card ld-list-card" ref={listTop}>
            <div className="ra-table-wrap">
              <table className="program-table ld-table ra-table">
                <caption className="pa-sr-only">Payroll batches</caption>
                <thead>
                  <tr>
                    <th scope="col">Pay period</th>
                    <th scope="col">People</th>
                    <th scope="col" className="num">Gross</th>
                    <th scope="col">Status and next step</th>
                  </tr>
                </thead>
                <tbody>
                  {paged.shown.map((batch) => (
                    <tr key={batch.key}>
                      <td data-label="Pay period">
                        <button type="button" className="ld-link" onClick={() => update({ open: batch.key })}>{batch.reference}</button>
                        <div className="ra-type">{batch.title}</div>
                      </td>
                      <td data-label="People">{batch.details}</td>
                      <td data-label="Gross" className="num ld-amount">{peso(batch.amount)}</td>
                      <td data-label="Status">
                        <StagePill status={batch.workflow_status} />
                        {batch.blocked_text
                          ? <div className="ra-next fin-blocked">⊘ {batch.blocked_text}</div>
                          : batch.next_step && <div className="ra-next">{batch.next_step}</div>}
                        {/* Paid: the check, on the row too. */}
                        {checkRows(batch.routing).length > 0 && (
                          <div className="project-code">{checkRows(batch.routing).map((row) => `${row.label} ${row.value}`).join(' · ')}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination {...paged.pager} scrollTarget={listTop} noun="payroll batches" />
          </section>
        </LoadState>

        {picker.projectId && <PersonnelSection key={picker.projectId} projectId={picker.projectId} />}

        {opened && (
          <DetailModal
            titleId="fin-payroll-title"
            title={opened.title}
            eyebrow={`Payroll · ${opened.reference}`}
            icon="₱"
            chips={<StagePill status={opened.workflow_status} />}
            amount={opened.amount}
            amountCaption="Total gross pay"
            onClose={() => update({ open: '' })}
          >
            <dl className="ld-fields">
              <div><dt>People</dt><dd>{opened.details}</dd></div>
              <div><dt>Prepared by</dt><dd>{opened.submitted_by?.name ?? '—'}</dd></div>
              {opened.routing?.routed_at && <div><dt>Routing started</dt><dd>{formatDateTime(opened.routing.routed_at)}</dd></div>}
            </dl>
            <CheckDetails routing={opened.routing} />
            {opened.next_step && <p className="ld-waiting"><span aria-hidden="true">◷</span> {opened.next_step}</p>}
            {opened.routing && (opened.routing.routed_at || (opened.routing.steps ?? []).length > 0) && <RoutingTimeline routing={opened.routing} />}
            <h3 className="ld-panel-sub">Payroll files</h3>
            <DocumentList type="payroll" id={opened.id} />
          </DetailModal>
        )}
      </LoadState>
    </div>
  );
}
