import { useRef, useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { SUBMISSION_TABS, parseOpen } from '../../lib/assistantStatus';
import LoadState from '../../components/LoadState';
import ProjectLine from '../../components/ProjectLine';
import LibBanner from '../../components/LibBanner';
import { canRecordSpending } from '../../lib/projectStatus';
import AssistantRecordPanel from '../../components/assistant/AssistantRecordPanel';
import PurchaseRequestDialog from '../../components/assistant/PurchaseRequestDialog';
import SubmissionTable from '../../components/assistant/SubmissionTable';
import Pagination from '../../components/common/Pagination';
import { useRecordActions } from '../../components/assistant/useRecordActions';
import { ReleasedLine } from '../../components/ReleasedFunds';
import { useReleases } from '../../lib/releasedFunds';
import { purchaseRequestLineItems } from '../../lib/purchaseRequestItems';
import { pageSlice } from '../../lib/pagination';
import { forNewRequest, newRequestCardLabel } from '../../lib/routing';
import { peso } from '../../components/money';
import { useAuth } from '../../context/AuthContext';
import { normalizeRole } from '../../lib/roles';
import { canEncode } from '../../lib/sharedRecords';

// The purchase request's own names for the shared tabs.
const TAB_LABEL = { waiting: 'In routing', approved: 'Approved (before routing)', completed: 'Paid, fulfilled or cancelled' };
const STATUS = [
  ['all', 'All'],
  ...SUBMISSION_TABS.map(([value, label]) => [value, TAB_LABEL[value] ?? label]),
];
const DEFAULTS = { status: 'all' };
// Both the line-item panel and the list page eight rows at a time.
const PER_PAGE = 8;

/**
 * Purchase requests (Research Assistant): create (draft, or save with the
 * quotation ready for routing), print it, record each office in order
 * (Office of the President, OVCRED, Budget, Accounting, Cashier), enter the
 * Cashier's check (creates the verified expenses), send back to draft when
 * an office returns it, cancel (the maker, with a reason). Above the list,
 * a collapsed card: what a new request can still use on each line item and
 * what is in routing (opens on click). ?open= (also from a notification)
 * shows the side panel.
 *
 * Every purchase request of the project is listed, with who prepared it;
 * only its maker gets the edit, cancel and routing buttons (the server's
 * can_* flags). The Project Leader opens this same page read only: the
 * list and each request's items, files, routing and check, with no "New
 * purchase request" and no action.
 */
export default function PurchaseRequests() {
  const encode = canEncode(normalizeRole(useAuth().user));
  const picker = useAssignedProject();
  const { get, update } = useUrlQuery(DEFAULTS);
  const top = useRef(null);
  const status = STATUS.some(([value]) => value === get('status')) ? get('status') : 'all';
  // Older notification links use ?request=ID.
  const open = parseOpen(get('open')) ?? (get('request') ? { type: 'purchase_request', id: Number(get('request')) } : null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [creating, setCreating] = useState(false);
  // "What a new purchase request can use": collapsed until opened.
  const [roomOpen, setRoomOpen] = useState(false);
  const [roomPage, setRoomPage] = useState(1);

  const projectId = picker.projectId;
  const list = useApiData(projectId ? `${ENDPOINTS.mySubmissions(projectId)}?tab=${status}&type=purchase_request` : null);
  // What a new request can use: only for the one who makes requests.
  const balancing = useApiData(projectId && encode ? ENDPOINTS.balancing(projectId) : null);
  // Drafts can be saved before a release; routing waits for one (the server decides).
  const funds = useReleases(projectId);
  const reload = () => { list.retry(); balancing.retry(); funds.refresh(); setRefreshKey((value) => value + 1); };
  // MOOE only: Personal Services go through Payroll.
  const lines = purchaseRequestLineItems(balancing.data?.line_items ?? []).filter((line) => Number(line.allocated) > 0);
  const actions = useRecordActions({ projectId, onChanged: reload });
  const items = Array.isArray(list.data?.items) ? list.data.items : [];
  // The whole filtered list arrives at once (no server paging): page it here,
  // with the page in the URL like the Tracking list.
  const page = Math.max(1, Number(get('page')) || 1);
  const last = Math.max(1, Math.ceil(items.length / PER_PAGE));
  const currentPage = Math.min(page, last);
  const shown = pageSlice(items, currentPage, PER_PAGE);
  const roomLast = Math.max(1, Math.ceil(lines.length / PER_PAGE));
  const roomCurrent = Math.min(roomPage, roomLast);
  const roomShown = pageSlice(lines, roomCurrent, PER_PAGE);

  return (
    <div className="ld-page" ref={top}>
      <div className="pl-head">
        <div>
          <h1 className="program-h1">Purchase requests</h1>
          <ProjectLine picker={picker} />
          <ReleasedLine releases={funds.releases} />
        </div>
        {projectId && (
          <div className="pl-head-actions">
            <div className="program-field">
              <label htmlFor="ra-pr-status">Status</label>
              <select id="ra-pr-status" className="program-select" value={status} onChange={(event) => update({ status: event.target.value, page: '' })}>
                {STATUS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            {encode && canRecordSpending(picker.project) && (
              <button type="button" className="program-btn primary" onClick={() => { actions.setFeedback(null); setCreating(true); }}>New purchase request</button>
            )}
          </div>
        )}
      </div>

      <LibBanner project={picker.project} what="Purchase requests" />

      {actions.feedback && (
        <div className={`program-banner ${actions.feedback.tone}`} role="status" aria-live="polite">{actions.feedback.text}</div>
      )}

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        {lines.length > 0 && (
          <section className="program-card pr-room-card">
            {/* Collapsed by default: one line; the list opens on click. The PR dialog keeps its own hint per line item. */}
            <h2 className="pr-room-heading">
              <button
                type="button"
                className="pr-room-toggle"
                aria-expanded={roomOpen}
                aria-controls="ra-pr-room-list"
                onClick={() => {
                  if (!roomOpen) setRoomPage(1);
                  setRoomOpen((value) => !value);
                }}
              >
                <svg className="pr-room-chevron" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
                  <path d="m9 6 6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>{newRequestCardLabel(lines.length)}</span>
              </button>
            </h2>
            <div id="ra-pr-room-list" className="pr-room-body" hidden={!roomOpen}>
              <p className="program-card-sub">Available less what is already in routing. Checked again when routing starts and at the Cashier.</p>
              <ul className="ld-mini-list pr-room-grid">
                {roomShown.map((line) => {
                  const room = forNewRequest(line, null);
                  return (
                    <li key={line.id}>
                      <div>
                        <b>{line.name}</b>
                        <span>{line.type}{room.inRouting > 0 ? ` · ${peso(room.inRouting)} in routing` : ''}</span>
                      </div>
                      <div className="ld-mini-side">
                        <b className={room.available < 0 ? 'is-risk' : ''}>{room.available < 0 ? '⚠ ' : ''}{peso(room.available)}</b>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {lines.length > PER_PAGE && (
                <Pagination page={roomCurrent} total={lines.length} perPage={PER_PAGE} noun="line items" onChange={setRoomPage} />
              )}
            </div>
          </section>
        )}
        <LoadState
          state={list}
          loadingText="Loading purchase requests…"
          emptyText={status === 'all' ? 'No purchase request on this project yet.' : 'No purchase request in this status.'}
          isEmpty={items.length === 0}
        >
          <section className="program-card ld-list-card pr-list-card">
            <SubmissionTable items={shown} pillType="purchase_request" caption="Project purchase requests" onOpen={(item) => update({ open: item.key, request: '' })} onResubmit={encode ? actions.resubmit : null} busyKey={actions.busyKey} />
            <Pagination page={currentPage} total={items.length} perPage={PER_PAGE} noun="purchase requests" scrollTarget={top} onChange={(next) => update({ page: next > 1 ? String(next) : '' })} />
          </section>
        </LoadState>

        {projectId && (
          <AssistantRecordPanel projectId={projectId} target={open} refreshKey={refreshKey} actions={actions} onClose={() => update({ open: '', request: '' })} />
        )}
      </LoadState>

      {actions.dialog}
      {creating && projectId && (
        <PurchaseRequestDialog
          projectId={projectId}
          onClose={() => { setCreating(false); reload(); }}
          onDone={(text) => { setCreating(false); actions.setFeedback({ tone: 'ok', text }); reload(); }}
        />
      )}
    </div>
  );
}
