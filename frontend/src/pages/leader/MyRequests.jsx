import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ENDPOINTS } from '../../api/endpoints';
import { apiWrite } from '../../api/http';
import { errorText, withdrawBudgetRequest } from '../../api/leader';
import { useRoleBadges } from '../../layouts/roleBadges';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import HintBadge from '../../components/common/HintBadge';
import StatusChips, { StatusNotes } from '../../components/common/StatusChips';
import { REQUEST_NOTES, REQUEST_ORDER, chipValue, filterByChip, requestHint, requestLabel, statusChips, statusNotes } from '../../lib/statusChips';
import BudgetRequestDialog from '../../components/leader/BudgetRequestDialog';
import LibBanner from '../../components/LibBanner';
import { libApproved } from '../../lib/libStatus';
import { peso } from '../../components/money';
import { formatDate } from '../../lib/datetime';
import { withdrawConfirm } from '../../lib/confirmSummaries';
import ConfirmDialog from '../../components/assistant/ConfirmDialog';
import Pagination from '../../components/common/Pagination';
import { usePagedRows } from '../../lib/usePagedRows';

const NEW_TYPES = ['fund_release', 'realignment', 'liquidation'];

/**
 * Project requests (Project Leader; path /my-requests): the project's budget
 * requests sent to the Program Leader,
 * with the decision. ?new=fund_release&tranche=ID opens the dialog
 * pre-filled; ?request=ID highlights one row (from a notification);
 * ?edit=ID opens "Edit and resubmit" for a returned request. A returned
 * request can also be withdrawn.
 */
export default function MyRequests() {
  const picker = useAssignedProject({ role: 'project-leader' });
  const [searchParams, setSearchParams] = useSearchParams();
  const url = picker.projectId ? ENDPOINTS.budgetRequests(picker.projectId) : null;
  const list = useApiData(url);
  const [feedback, setFeedback] = useState(null);
  const [confirmWithdraw, setConfirmWithdraw] = useState(null); // row id
  const [withdrawing, setWithdrawing] = useState(false);
  const rows = Array.isArray(list.data?.budget_requests) ? list.data.budget_requests : [];
  const { setBadges } = useRoleBadges();
  const listShown = list.status === 'ready';
  const projectId = picker.projectId;

  // Once the list is shown, its decisions count as seen (clears the "Project requests" badge).
  useEffect(() => {
    if (!projectId || !listShown) return;
    apiWrite('post', ENDPOINTS.budgetRequestsSeen(projectId))
      .then((counts) => setBadges({ requests: Number(counts?.requests) || 0 }))
      .catch(() => {}); // the badge is a convenience
  }, [projectId, listShown, setBadges]);

  const rawNew = searchParams.get('new');
  const dialog = NEW_TYPES.includes(rawNew) ? { type: rawNew, trancheId: searchParams.get('tranche') } : null;
  const highlight = searchParams.get('request');
  // Status chips with counts (?status=); a chip goes back to page 1.
  const chips = statusChips(rows, requestLabel, REQUEST_ORDER);
  const status = chipValue(searchParams.get('status'), chips);
  const filtered = filterByChip(rows, status, requestLabel);
  const notes = statusNotes(chips.filter((chip) => status === 'all' || chip.key === status), REQUEST_NOTES);
  // PAGE_SIZE requests a page; a highlighted request (?request=) opens on its own page.
  const paged = usePagedRows(filtered, { resetKey: status, focus: highlight ? (row) => String(row.id) === highlight : null });
  const listTop = useRef(null);
  const editRow = rows.find((row) => String(row.id) === searchParams.get('edit') && row.can_resubmit && row.edit) ?? null;

  function setParams(changes) {
    const next = new URLSearchParams(searchParams);
    Object.entries(changes).forEach(([key, value]) => (value ? next.set(key, value) : next.delete(key)));
    setSearchParams(next, { replace: true });
  }

  // From the confirmation dialog: `fail` shows the error there.
  async function withdraw(row, fail) {
    if (withdrawing) return;
    setWithdrawing(true);
    setFeedback(null);
    try {
      await withdrawBudgetRequest(row.id);
      setFeedback({ tone: 'ok', text: `Withdrew “${row.title}”. It is closed and no longer waits for a decision.` });
      setConfirmWithdraw(null);
      list.retry();
    } catch (error) {
      fail({}, errorText(error, 'Could not withdraw the request. Please try again.'));
    } finally {
      setWithdrawing(false);
    }
  }

  return (
    <div className="ld-page">
      <ProjectHeader project={picker.project} page="Project requests" />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Project requests</h2>
        </div>
        <div className="pl-head-actions">
          {/* Release and realignment requests act on the approved LIB (LibBanner). */}
          {picker.projectId && libApproved(picker.project) && (
            <button type="button" className="program-btn primary" onClick={() => { setFeedback(null); setParams({ new: 'fund_release', tranche: '', edit: '' }); }}>
              Submit budget request
            </button>
          )}
        </div>
      </div>

      <LibBanner project={picker.project} what="Release and realignment requests" liquidation />

      {feedback && <div className={`program-banner ${feedback.tone}`} role="status" aria-live="polite">{feedback.text}</div>}

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <LoadState
          state={list}
          loadingText="Loading requests…"
          emptyText="No budget requests yet."
          isEmpty={rows.length === 0}
        >
          <section className="program-card" ref={listTop}>
            <StatusChips chips={chips} value={status} onChange={(key) => setParams({ status: key === 'all' ? '' : key })} />
            <StatusNotes notes={notes} />
            <div className="ra-table-wrap">
              {/* Compact: the decision (who, when, remark) is the status badge's tooltip. */}
              <table className="program-table ld-table ra-table is-compact rq-table">
                <caption className="pa-sr-only">Project requests</caption>
                <thead>
                  <tr>
                    <th scope="col">Request</th>
                    <th scope="col" className="num">Amount</th>
                    <th scope="col">Prepared by</th>
                    <th scope="col">Status</th>
                    <th scope="col"><span className="pa-sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {paged.shown.map((row) => {
                    const sub = `${row.type_label} · sent ${formatDate(row.created_at)}${row.documents_count > 0 ? ` · ${row.documents_count} document${row.documents_count === 1 ? '' : 's'}` : ''}`;
                    return (
                    <tr key={row.id} className={String(row.id) === highlight ? 'ld-highlight' : ''}>
                      <td data-label="Request" className="ra-desc-cell">
                        <div className="ra-desc" title={row.title}>{row.title}</div>
                        <div className="ra-details" title={sub}>{sub}</div>
                      </td>
                      <td data-label="Amount" className="num ld-amount">{row.amount != null ? peso(row.amount) : ''}</td>
                      <td data-label="Prepared by"><div className="ra-by" title={row.requested_by?.name ?? ''}>{row.requested_by?.name ?? '—'}</div></td>
                      <td data-label="Status" className="ra-status">
                        <HintBadge label={requestLabel(row)} hint={requestHint(row)} />
                      </td>
                      <td data-label="Actions" className="rq-actions">
                        {row.can_resubmit && confirmWithdraw !== row.id && (
                          <div className="ld-doc-actions">
                            <button type="button" className="program-btn sm primary" onClick={() => { setFeedback(null); setParams({ edit: String(row.id), new: '', tranche: '' }); }}>
                              Edit and resubmit
                            </button>
                            {row.can_withdraw && (
                              <button type="button" className="program-btn sm" onClick={() => setConfirmWithdraw(row.id)}>Withdraw</button>
                            )}
                          </div>
                        )}
                        {confirmWithdraw === row.id && (
                          <ConfirmDialog
                            {...withdrawConfirm(row)}
                            cancelLabel="Keep it"
                            busy={withdrawing}
                            onClose={() => setConfirmWithdraw(null)}
                            onConfirm={(_reason, fail) => withdraw(row, fail)}
                          />
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination {...paged.pager} scrollTarget={listTop} noun="requests" />
          </section>
        </LoadState>
      </LoadState>

      {dialog && picker.projectId && (
        <BudgetRequestDialog
          key={`${dialog.type}-${dialog.trancheId ?? ''}`}
          projectId={picker.projectId}
          initial={dialog}
          requests={rows}
          onClose={() => setParams({ new: '', tranche: '' })}
          onSaved={(saved) => {
            setFeedback({ tone: 'ok', text: `Sent “${saved?.title ?? 'request'}” to the Program Leader.` });
            setParams({ new: '', tranche: '', request: saved?.id ? String(saved.id) : '' });
            list.retry();
          }}
        />
      )}

      {editRow && !dialog && picker.projectId && (
        <BudgetRequestDialog
          key={`edit-${editRow.id}`}
          projectId={picker.projectId}
          request={editRow}
          requests={rows}
          onClose={() => setParams({ edit: '' })}
          onSaved={(saved) => {
            setFeedback({ tone: 'ok', text: `Resubmitted “${saved?.title ?? editRow.title}” to the Program Leader.` });
            setParams({ edit: '', request: String(editRow.id) });
            list.retry();
          }}
        />
      )}
    </div>
  );
}
