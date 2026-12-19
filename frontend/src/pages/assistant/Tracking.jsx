import { useRef, useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { parseOpen } from '../../lib/assistantStatus';
import { daysSince, routingWhere } from '../../lib/disbursements';
import { PAGE_SIZE, pageSlice } from '../../lib/pagination';
import { formatDate } from '../../lib/datetime';
import { TRACKING_NOTES, TRACKING_TYPE_ORDER, chipValue, filterByChip, statusChips, statusNotes, trackingLabel } from '../../lib/statusChips';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import Pagination from '../../components/common/Pagination';
import StatusChips, { StatusNotes } from '../../components/common/StatusChips';
import AssistantRecordPanel from '../../components/assistant/AssistantRecordPanel';
import SubmissionTable from '../../components/assistant/SubmissionTable';
import { useRecordActions } from '../../components/assistant/useRecordActions';

const typeLabel = (item) => item.type_label;
const typeKey = (item) => item.type;

/**
 * Where a record is, in one short line under its badge: the office and
 * for how long ("OVCRED · 3 days"). An older expense waiting for its check
 * has no office (its badge says it).
 */
function whereLine(item) {
  if (item.type === 'expense') return null;
  const where = routingWhere(item.routing);
  const days = daysSince(where.since);
  return days == null ? where.office : `${where.office} · ${days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'}`}`;
}

/** The badge's tooltip: since when it is at the office, then its next step. */
function trackingHint(item) {
  const where = item.type === 'expense' ? null : routingWhere(item.routing);
  const since = where?.since ? `At ${where.office} since ${formatDate(where.since)}.` : null;
  return [since && !String(item.next_step ?? '').startsWith('At ') ? since : null, item.next_step].filter(Boolean).join(' ') || null;
}

/**
 * Tracking (Research Assistant): their purchase requests and payroll in
 * routing (the office that has each one and since when), and older
 * expenses waiting for their check. Chips with counts filter by type
 * (?type=). A record opens in its side panel (?open=), where the next
 * office, the check, "Send back to draft" and "Enter check" are recorded.
 */
export default function Tracking() {
  const picker = useAssignedProject({ role: 'research-assistant' });
  const { get, update } = useUrlQuery();
  const open = parseOpen(get('open'));
  const page = Math.max(1, Number(get('page')) || 1);
  const [refreshKey, setRefreshKey] = useState(0);
  const top = useRef(null);

  // Every type at once: the chips count and filter them here.
  const list = useApiData(picker.projectId ? `${ENDPOINTS.mySubmissions(picker.projectId)}?tab=waiting` : null);
  const actions = useRecordActions({
    projectId: picker.projectId,
    onChanged: () => { list.retry(); setRefreshKey((value) => value + 1); },
  });
  const all = Array.isArray(list.data?.items) ? list.data.items : [];
  const chips = statusChips(all, typeLabel, TRACKING_TYPE_ORDER, typeKey);
  const type = chipValue(get('type'), chips);
  const items = filterByChip(all, type, typeLabel, typeKey);
  const notes = statusNotes(statusChips(items, trackingLabel), TRACKING_NOTES);
  const last = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const currentPage = Math.min(page, last);
  const shown = pageSlice(items, currentPage, PAGE_SIZE);

  return (
    <div className="ld-page" ref={top}>
      <ProjectHeader project={picker.project} page="Tracking" />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Tracking</h2>
          {picker.projectId && <p className="program-sub pl-meta">Your purchase requests and payroll moving through the offices, until the Cashier issues the check.</p>}
        </div>
      </div>

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        {actions.feedback && (
          <div className={`program-banner ${actions.feedback.tone}`} role="status" aria-live="polite">{actions.feedback.text}</div>
        )}

        <LoadState state={list} loadingText="Loading what you are tracking…" emptyText="Nothing of yours is in routing. Start the routing of a purchase request or payroll from its page." isEmpty={all.length === 0}>
          <section className="program-card ld-list-card">
            <StatusChips chips={chips} value={type} label="Filter by type" onChange={(key) => update({ type: key === 'all' ? '' : key, page: '' })} />
            <StatusNotes notes={notes} />
            <SubmissionTable
              items={shown}
              caption="Your records in routing"
              showType
              whereOf={whereLine}
              hintOf={trackingHint}
              onOpen={(item) => update({ open: item.key })}
              busyKey={actions.busyKey}
            />
            <Pagination page={currentPage} total={items.length} perPage={PAGE_SIZE} noun="records" scrollTarget={top} onChange={(next) => update({ page: next > 1 ? String(next) : '' })} />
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
