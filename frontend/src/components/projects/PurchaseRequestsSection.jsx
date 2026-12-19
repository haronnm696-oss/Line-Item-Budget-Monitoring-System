import { useRef, useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useReportCount } from '../../lib/useReportCount';
import { formatDate } from '../../lib/datetime';
import LoadState from '../LoadState';
import StagePill from '../assistant/StagePill';
import PurchaseRequestItemsTable from '../PurchaseRequestItemsTable';
import PurchaseRequestDownload from '../PurchaseRequestDownload';
import { peso } from '../money';
import Pagination from '../common/Pagination';
import { usePagedRows } from '../../lib/usePagedRows';

const NUMBERS = [['pr', 'PR'], ['sai', 'SAI'], ['alobs', 'ALOBS']];

/**
 * Purchase requests of one project (Program Leader's project page, read
 * only): purpose, stage (Partly fulfilled, Fulfilled, …), total, PR / SAI /
 * ALOBS numbers and, per request, the item table with each item's status
 * (Open, Linked (pending), Paid). `onCount` (optional): told the number of
 * requests shown once loaded.
 */
export default function PurchaseRequestsSection({ projectId, onCount = null }) {
  const list = useApiData(projectId ? ENDPOINTS.purchaseRequests(projectId) : null);
  const rows = (Array.isArray(list.data?.purchase_requests) ? list.data.purchase_requests : [])
    .filter((row) => row.workflow_status !== 'draft');
  useReportCount(onCount, list.status === 'ready' ? rows.length : null);
  // Its own ?requestsPage= (the project page has several paged tabs). The items of one request stay whole.
  const paged = usePagedRows(rows, { param: 'requestsPage' });
  const listTop = useRef(null);
  const [open, setOpen] = useState(() => new Set());
  const toggle = (id) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <section className="program-card" ref={listTop}>
      <div className="program-card-head">
        <div>
          <div className="program-card-title">Purchase requests</div>
        </div>
      </div>
      <LoadState state={list} loadingText="Loading purchase requests…" emptyText="No purchase request has been submitted." isEmpty={rows.length === 0}>
        <ul className="pr-item-list">
          {paged.shown.map((row) => {
            const numbers = NUMBERS
              .filter(([key]) => row[`${key}_no`] || row[`${key}_date`])
              .map(([key, label]) => `${label} ${row[`${key}_no`] || '—'}${row[`${key}_date`] ? ` (${formatDate(row[`${key}_date`])})` : ''}`);
            const count = row.items?.length ?? 1;
            return (
              <li key={row.id} className="pr-item">
                <div className="pl-head">
                  <div>
                    <b>{row.purpose ?? row.description}</b>
                    {row.reference && <div className="project-code">{row.reference}</div>}
                    <div className="ld-muted">
                      {count} {count === 1 ? 'item' : 'items'} · {row.line_item}{row.requested_by?.name ? ` · by ${row.requested_by.name}` : ''}
                      {numbers.length > 0 ? ` · ${numbers.join(' · ')}` : ''}
                    </div>
                  </div>
                  <div className="pl-head-actions">
                    <StagePill status={row.workflow_status} type="purchase_request" fulfilment={row.fulfilment} />
                    <b className="ld-amount">{peso(row.total ?? row.estimated_amount)}</b>
                    <button type="button" className="program-btn" aria-expanded={open.has(row.id)} onClick={() => toggle(row.id)}>
                      {open.has(row.id) ? 'Hide items' : 'Show items'}
                    </button>
                    <PurchaseRequestDownload requestId={row.id} reference={row.pr_no || row.reference || row.purpose || row.description} />
                  </div>
                </div>
                {open.has(row.id) && (
                  <PurchaseRequestItemsTable items={row.items} total={row.total} showStatus={['endorsed', 'fulfilled', 'cancelled'].includes(row.workflow_status)} />
                )}
              </li>
            );
          })}
        </ul>
        <Pagination {...paged.pager} scrollTarget={listTop} noun="purchase requests" />
      </LoadState>
    </section>
  );
}
