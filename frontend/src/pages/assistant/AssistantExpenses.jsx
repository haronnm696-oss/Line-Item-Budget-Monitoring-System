import { useRef, useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { SkeletonRows } from '../../components/Skeleton';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { parseOpen } from '../../lib/assistantStatus';
import { EXPENSE_NOTES, EXPENSE_ORDER, chipValue, expenseLabel, filterByChip, missingReceiptText, statusChips, statusNotes } from '../../lib/statusChips';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import LibBanner from '../../components/LibBanner';
import AssistantRecordPanel from '../../components/assistant/AssistantRecordPanel';
import SubmissionTable from '../../components/assistant/SubmissionTable';
import Pagination from '../../components/common/Pagination';
import StatusChips, { StatusNotes } from '../../components/common/StatusChips';
import { useRecordActions } from '../../components/assistant/useRecordActions';
import { useReleases } from '../../lib/releasedFunds';
import { PAGE_SIZE, pageSlice } from '../../lib/pagination';

const DEFAULTS = { status: 'all' };

/**
 * Expenses and receipts (Research Assistant). Expenses are no longer
 * recorded by hand: each one comes from a check (purchase request or
 * payroll). Listed: every expense of the project, with who prepared it.
 * Status chips with counts filter the list (?status=); a pill beside the
 * title says whether every paid expense has its receipt, and when some do
 * not, filters to them (?receipt=missing). ?open= shows an expense's side panel.
 */
export default function AssistantExpenses() {
  const picker = useAssignedProject({ role: 'research-assistant' });
  const { get, update } = useUrlQuery(DEFAULTS);
  const top = useRef(null);
  // Older notification links use ?expense=ID.
  const open = parseOpen(get('open')) ?? (get('expense') ? { type: 'expense', id: Number(get('expense')) } : null);
  const [refreshKey, setRefreshKey] = useState(0);

  const projectId = picker.projectId;
  // Every expense at once: the chips count and filter them here.
  const list = useApiData(projectId ? `${ENDPOINTS.mySubmissions(projectId)}?tab=all&type=expense` : null);
  // Funder money released so far (the same line as every spending page).
  const funds = useReleases(projectId);
  const reload = () => { list.retry(); funds.refresh(); setRefreshKey((value) => value + 1); };
  const actions = useRecordActions({ projectId, onChanged: reload });
  const all = Array.isArray(list.data?.items) ? list.data.items : [];
  const chips = statusChips(all, expenseLabel, EXPENSE_ORDER);
  const status = chipValue(get('status'), chips);
  // Paid expenses without a receipt (the server's receipt compliance rule).
  const missing = all.filter((item) => item.receipt_missing);
  const onlyMissing = get('receipt') === 'missing' && missing.length > 0;
  const items = onlyMissing ? missing : filterByChip(all, status, expenseLabel);
  const notes = statusNotes(onlyMissing ? statusChips(items, expenseLabel, EXPENSE_ORDER) : chips.filter((chip) => status === 'all' || chip.key === status), EXPENSE_NOTES);
  // The whole filtered list arrives at once (no server paging): page it here,
  // with the page in the URL like the Tracking and Purchase requests lists.
  const page = Math.max(1, Number(get('page')) || 1);
  const last = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const currentPage = Math.min(page, last);
  const shown = pageSlice(items, currentPage, PAGE_SIZE);

  return (
    <div className="ld-page" ref={top}>
      <ProjectHeader project={picker.project} page="Expenses and receipts" funds={funds} />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Expenses and receipts</h2>
          <p className="program-muted">New expenses come from a check: route a purchase request or payroll, then enter the Cashier&apos;s check.</p>
        </div>
      </div>

      <LibBanner project={picker.project} what="Expenses" />

      {actions.feedback && (
        <div className={`program-banner ${actions.feedback.tone}`} role="status" aria-live="polite">{actions.feedback.text}</div>
      )}

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <section className="program-card ra-expenses-card">
          <div className="program-card-head sc-head">
            {/* Every expense of the project (my-submissions); each row says who prepared it. */}
            <div className="program-card-title">Project expenses</div>
            {list.status === 'ready' && all.length > 0 && (missing.length === 0 ? (
              <span className="sc-receipts is-ok" role="status">
                <span aria-hidden="true">✓</span> Every paid expense has a receipt
              </span>
            ) : (
              <button
                type="button"
                className="sc-receipts is-missing"
                aria-pressed={onlyMissing}
                onClick={() => update(onlyMissing ? { receipt: '', page: '' } : { receipt: 'missing', status: '', page: '' })}
              >
                <span aria-hidden="true">!</span> {missingReceiptText(missing.length)}
              </button>
            ))}
          </div>
          {list.status === 'error' && (
            <div className="program-banner error" role="alert">
              {list.error?.message} <button type="button" className="program-btn sm" onClick={list.retry}>Try again</button>
            </div>
          )}
          {(list.status === 'loading' || list.status === 'idle') && <SkeletonRows rows={5} label="Loading expenses…" />}
          {list.status === 'ready' && all.length === 0 && <p className="ld-empty">No expense on this project yet.</p>}
          {all.length > 0 && (
            <>
              <StatusChips chips={chips} value={onlyMissing ? '' : status} onChange={(key) => update({ status: key, receipt: '', page: '' })} />
              <StatusNotes notes={notes} />
              <SubmissionTable items={shown} caption="Project expenses" onOpen={(item) => update({ open: item.key, expense: '' })} busyKey={actions.busyKey} />
              <Pagination page={currentPage} total={items.length} perPage={PAGE_SIZE} noun="expenses" scrollTarget={top} onChange={(next) => update({ page: next > 1 ? String(next) : '' })} />
            </>
          )}
        </section>

        {projectId && (
          <AssistantRecordPanel projectId={projectId} target={open} refreshKey={refreshKey} actions={actions} onClose={() => update({ open: '', expense: '' })} />
        )}
      </LoadState>

      {actions.dialog}
    </div>
  );
}
