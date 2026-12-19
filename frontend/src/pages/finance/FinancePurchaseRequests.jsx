import { useRef, useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { formatDate } from '../../lib/datetime';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import StagePill from '../../components/assistant/StagePill';
import RoutingTimeline from '../../components/assistant/RoutingTimeline';
import PurchaseRequestItemsTable from '../../components/PurchaseRequestItemsTable';
import PurchaseRequestDownload from '../../components/PurchaseRequestDownload';
import { peso } from '../../components/money';
import Pagination from '../../components/common/Pagination';
import { usePagedRows } from '../../lib/usePagedRows';

const STATUS = [
  ['routing', 'In routing'],
  ['paid', 'Paid (check issued)'],
  ['endorsed', 'Approved before routing'],
  ['fulfilled', 'Fulfilled'],
  ['', 'All stages'],
];
const PR_NUMBERS = [
  ['pr', 'PR No.'],
  ['sai', 'SAI No.'],
  ['alobs', 'ALOBS No.'],
];

function numberText(row, key) {
  const no = row[`${key}_no`];
  const date = row[`${key}_date`];
  if (!no && !date) return null;
  return `${no || '—'}${date ? ` · ${formatDate(date)}` : ''}`;
}

/**
 * Purchase requests (Finance/Admin, read-only): the project's requests with
 * their items, total, PR / SAI / ALOBS numbers (entered by the Research
 * Assistant), where each one is in routing and the Cashier's check once
 * paid. Nothing is decided here.
 */
export default function FinancePurchaseRequests() {
  const picker = useAssignedProject({ role: 'finance-admin' });
  const { get, update } = useUrlQuery({ status: 'routing' });
  const status = STATUS.some(([value]) => value === get('status')) ? get('status') : 'routing';
  const [expanded, setExpanded] = useState(() => new Set());

  const projectId = picker.projectId;
  const list = useApiData(projectId ? `${ENDPOINTS.purchaseRequests(projectId)}${status ? `?workflow_status=${status}` : ''}` : null);
  const rows = Array.isArray(list.data?.purchase_requests) ? list.data.purchase_requests : [];
  // PAGE_SIZE requests a page (?page=); the Status filter goes back to page 1.
  const paged = usePagedRows(rows, { resetKey: status });
  const listTop = useRef(null);
  const toggle = (id) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div className="ld-page">
      <ProjectHeader project={picker.project} page="Purchase requests" />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Purchase requests</h2>
          {projectId && <p className="program-sub pl-meta">Read-only. The Research Assistant routes each request and enters the Cashier&apos;s check.</p>}
        </div>
        {projectId && (
          <div className="pl-head-actions">
            <div className="program-field">
              <label htmlFor="fin-pr-status">Status</label>
              <select id="fin-pr-status" className="program-select" value={status} onChange={(event) => update({ status: event.target.value })}>
                {STATUS.map(([value, label]) => <option key={value || 'all'} value={value}>{label}</option>)}
              </select>
            </div>
          </div>
        )}
      </div>

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <LoadState state={list} loadingText="Loading purchase requests…" emptyText="No purchase request in this stage." isEmpty={rows.length === 0}>
          <div className="pr-item-list" ref={listTop}>
            {paged.shown.map((row) => (
              <section key={row.id} className="program-card">
                <div className="pl-head">
                  <div>
                    <div className="program-eyebrow">{[row.pr_no || row.reference, row.requested_by?.name].filter(Boolean).join(' · ')}</div>
                    <h2 className="program-card-title">{row.purpose ?? row.description}</h2>
                    <div className="program-card-sub">
                      {row.items?.length ?? 1} {(row.items?.length ?? 1) === 1 ? 'item' : 'items'} · {row.line_item}{row.supplier ? ` · ${row.supplier}` : ''}
                    </div>
                  </div>
                  <div className="pl-head-actions">
                    <StagePill status={row.workflow_status} type="purchase_request" fulfilment={row.fulfilment} />
                    <b className="ld-amount">{peso(row.total ?? row.estimated_amount)}</b>
                  </div>
                </div>
                <dl className="ld-fields">
                  {PR_NUMBERS.map(([key, label]) => (
                    <div key={key}><dt>{label}</dt><dd>{numberText(row, key) ?? '—'}</dd></div>
                  ))}
                  {row.check_no && <div><dt>Check no.</dt><dd>{row.check_no}{row.date_issued ? ` · ${formatDate(row.date_issued)}` : ''}</dd></div>}
                </dl>
                <div className="ld-panel-actions">
                  <button type="button" className="program-btn" aria-expanded={expanded.has(row.id)} onClick={() => toggle(row.id)}>
                    {expanded.has(row.id) ? 'Hide items and routing' : 'Show items and routing'}
                  </button>
                  <PurchaseRequestDownload requestId={row.id} reference={row.pr_no || row.reference || row.purpose || row.description} align="start" />
                </div>
                {expanded.has(row.id) && (
                  <>
                    <PurchaseRequestItemsTable items={row.items} total={row.total} />
                    {row.routing?.routed_at || (row.routing?.steps ?? []).length > 0 ? <RoutingTimeline routing={row.routing} /> : null}
                  </>
                )}
              </section>
            ))}
          </div>
          <Pagination {...paged.pager} scrollTarget={listTop} noun="purchase requests" />
        </LoadState>
      </LoadState>
    </div>
  );
}
