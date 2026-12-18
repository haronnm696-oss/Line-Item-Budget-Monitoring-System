import { useRef, useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { SUBMISSION_TYPES, parseOpen } from '../../lib/assistantStatus';
import { DISBURSEMENTS_PER_PAGE, daysSince, routingWhere } from '../../lib/disbursements';
import { pageSlice } from '../../lib/pagination';
import { formatDate } from '../../lib/datetime';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import Pagination from '../../components/common/Pagination';
import AssistantRecordPanel from '../../components/assistant/AssistantRecordPanel';
import StagePill from '../../components/assistant/StagePill';
import { useRecordActions } from '../../components/assistant/useRecordActions';
import { peso } from '../../components/money';

/** Where an item is: the office and since when (routing), or waiting for its check (older expense). */
function whereText(item) {
  if (item.type === 'expense') return { office: 'Waiting for the check', since: null };
  return routingWhere(item.routing);
}

/**
 * Tracking (Research Assistant): their purchase requests and payroll in
 * routing (the office that has each one and since when), and older
 * expenses waiting for their check. A record opens in its side panel
 * (?open=), where the next office, the check, "Send back to draft" and
 * "Enter check" are recorded.
 */
export default function Tracking() {
  const picker = useAssignedProject({ role: 'research-assistant' });
  const { get, update } = useUrlQuery();
  const type = SUBMISSION_TYPES.some(([value]) => value === get('type')) ? get('type') : '';
  const open = parseOpen(get('open'));
  const page = Math.max(1, Number(get('page')) || 1);
  const [refreshKey, setRefreshKey] = useState(0);
  const top = useRef(null);

  const query = new URLSearchParams({ tab: 'waiting', ...(type ? { type } : {}) }).toString();
  const list = useApiData(picker.projectId ? `${ENDPOINTS.mySubmissions(picker.projectId)}?${query}` : null);
  const actions = useRecordActions({
    projectId: picker.projectId,
    onChanged: () => { list.retry(); setRefreshKey((value) => value + 1); },
  });
  const items = Array.isArray(list.data?.items) ? list.data.items : [];
  const last = Math.max(1, Math.ceil(items.length / DISBURSEMENTS_PER_PAGE));
  const currentPage = Math.min(page, last);
  const shown = pageSlice(items, currentPage, DISBURSEMENTS_PER_PAGE);

  return (
    <div className="ld-page" ref={top}>
      <ProjectHeader project={picker.project} page="Tracking" />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Tracking</h2>
          {picker.projectId && <p className="program-sub pl-meta">Your purchase requests and payroll moving through the offices, until the Cashier issues the check.</p>}
        </div>
        {picker.projectId && (
          <div className="pl-head-actions">
            <div className="program-field">
              <label htmlFor="ra-tracking-type">Type</label>
              <select id="ra-tracking-type" className="program-select" value={type} onChange={(event) => update({ type: event.target.value, page: '' })}>
                {SUBMISSION_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
          </div>
        )}
      </div>

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        {actions.feedback && (
          <div className={`program-banner ${actions.feedback.tone}`} role="status" aria-live="polite">{actions.feedback.text}</div>
        )}

        <LoadState state={list} loadingText="Loading what you are tracking…" emptyText="Nothing of yours is in routing. Start the routing of a purchase request or payroll from its page." isEmpty={items.length === 0}>
          <section className="program-card ld-list-card">
            <div className="ra-table-wrap">
              <table className="program-table ld-table ra-table">
                <caption className="pa-sr-only">Your records in routing</caption>
                <thead>
                  <tr>
                    <th scope="col">Reference</th>
                    <th scope="col">Description</th>
                    <th scope="col" className="num">Amount</th>
                    <th scope="col">Where it is now</th>
                    <th scope="col">Next step</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((item) => {
                    const where = whereText(item);
                    const days = daysSince(where.since);
                    return (
                      <tr key={item.key}>
                        <td data-label="Reference">
                          <button type="button" className="ld-link" onClick={() => update({ open: item.key })}>{item.reference}</button>
                          <div className="ra-type">{item.type_label}</div>
                        </td>
                        <td data-label="Description">
                          <div className="ra-desc">{item.title}</div>
                          {item.details && <div className="ra-details">{item.details}</div>}
                        </td>
                        <td data-label="Amount" className="num ld-amount">{item.amount != null ? peso(item.amount) : ''}</td>
                        <td data-label="Where it is now">
                          <StagePill status={item.workflow_status} type={['purchase_request', 'expense'].includes(item.type) ? item.type : null} />
                          <div className="ra-next">{where.office}</div>
                          {where.since && (
                            <div className="project-code">Since {formatDate(where.since)}{days != null ? ` (${days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'}`})` : ''}</div>
                          )}
                        </td>
                        <td data-label="Next step"><div className="ra-next">{item.next_step ?? '—'}</div></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination page={currentPage} total={items.length} perPage={DISBURSEMENTS_PER_PAGE} noun="records" scrollTarget={top} onChange={(next) => update({ page: next > 1 ? String(next) : '' })} />
          </section>
        </LoadState>

        {picker.projectId && (
          <AssistantRecordPanel projectId={picker.projectId} target={open} refreshKey={refreshKey} actions={actions} onClose={() => update({ open: '' })} />
        )}
      </LoadState>

      {actions.dialog}
    </div>
  );
}
