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
import AssistantRecordPanel from '../../components/assistant/AssistantRecordPanel';
import SubmissionTable from '../../components/assistant/SubmissionTable';
import Pagination from '../../components/common/Pagination';
import { useRecordActions } from '../../components/assistant/useRecordActions';
import { peso } from '../../components/money';
import { ReleasedLine } from '../../components/ReleasedFunds';
import { useReleases } from '../../lib/releasedFunds';
import { pageSlice } from '../../lib/pagination';

const STATUS = [['all', 'All'], ...SUBMISSION_TABS];
const DEFAULTS = { status: 'all' };
// The list pages eight rows at a time so the page height stays bounded.
const PER_PAGE = 8;

/**
 * Expenses and receipts (Research Assistant). Expenses are no longer
 * recorded by hand: each one comes from a check (purchase request or
 * payroll). Listed: the expenses they recorded earlier, with their next
 * step ("Enter check" on one submitted or approved before routing; archived
 * ones are not counted), and the project's verified expenses still missing a
 * receipt. ?open= shows an expense's side panel.
 */
export default function AssistantExpenses() {
  const picker = useAssignedProject({ role: 'research-assistant' });
  const { get, update } = useUrlQuery(DEFAULTS);
  const top = useRef(null);
  const status = STATUS.some(([value]) => value === get('status')) ? get('status') : 'all';
  // Older notification links use ?expense=ID.
  const open = parseOpen(get('open')) ?? (get('expense') ? { type: 'expense', id: Number(get('expense')) } : null);
  const [refreshKey, setRefreshKey] = useState(0);

  const projectId = picker.projectId;
  const list = useApiData(projectId ? `${ENDPOINTS.mySubmissions(projectId)}?tab=${status}&type=expense` : null);
  const compliance = useApiData(projectId ? ENDPOINTS.projectCompliance(projectId) : null);
  // Funder money released so far (the same line as every spending page).
  const funds = useReleases(projectId);
  const reload = () => { list.retry(); compliance.retry(); funds.refresh(); setRefreshKey((value) => value + 1); };
  const actions = useRecordActions({ projectId, onChanged: reload });
  const items = Array.isArray(list.data?.items) ? list.data.items : [];
  // The whole filtered list arrives at once (no server paging): page it here,
  // with the page in the URL like the Tracking and Purchase requests lists.
  const page = Math.max(1, Number(get('page')) || 1);
  const last = Math.max(1, Math.ceil(items.length / PER_PAGE));
  const currentPage = Math.min(page, last);
  const shown = pageSlice(items, currentPage, PER_PAGE);
  const missing = compliance.data?.missing_items ?? [];
  const missingCount = Number(compliance.data?.missing_receipt) || 0;

  return (
    <div className="ld-page" ref={top}>
      <div className="pl-head">
        <div>
          <h1 className="program-h1">Expenses and receipts</h1>
          <ProjectLine picker={picker} />
          <ReleasedLine releases={funds.releases} />
          <p className="program-muted">New expenses come from a check: route a purchase request or payroll, then enter the Cashier&apos;s check.</p>
        </div>
      </div>

      <LibBanner project={picker.project} what="Expenses" />

      {actions.feedback && (
        <div className={`program-banner ${actions.feedback.tone}`} role="status" aria-live="polite">{actions.feedback.text}</div>
      )}

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <div className="pl-row pl-row-main ra-expenses-layout">
          <section className="program-card ra-expenses-card">
            <div className="program-card-head">
              <div>
                <div className="program-card-title">Project expenses</div>
                {/* The list holds the expenses this user recorded on the project (my-submissions). */}
                <div className="program-card-sub">Recorded by you</div>
              </div>
              <div className="program-field ra-inline-field">
                <label htmlFor="ra-expenses-status">Status</label>
                <select id="ra-expenses-status" className="program-select" value={status} onChange={(event) => update({ status: event.target.value, page: '' })}>
                  {STATUS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </div>
            </div>
            {list.status === 'error' && (
              <div className="program-banner error" role="alert">
                {list.error?.message} <button type="button" className="program-btn sm" onClick={list.retry}>Try again</button>
              </div>
            )}
            {(list.status === 'loading' || list.status === 'idle') && <p className="ld-muted" aria-busy="true">Loading your expenses…</p>}
            {list.status === 'ready' && items.length === 0 && (
              <p className="ld-empty">{status === 'all' ? 'You have no expense recorded before document routing.' : 'No expense in this status.'}</p>
            )}
            {items.length > 0 && <SubmissionTable items={shown} caption="Project expenses recorded by you" onOpen={(item) => update({ open: item.key, expense: '' })} busyKey={actions.busyKey} />}
            {items.length > 0 && <Pagination page={currentPage} total={items.length} perPage={PER_PAGE} noun="expenses" scrollTarget={top} onChange={(next) => update({ page: next > 1 ? String(next) : '' })} />}
          </section>

          <section className="program-card">
            <div className="program-card-head">
              <div>
                <div className="program-card-title">Missing receipts</div>
              </div>
            </div>
            {compliance.status === 'error' && (
              <div className="program-banner error" role="alert">
                {compliance.error?.message} <button type="button" className="program-btn sm" onClick={compliance.retry}>Try again</button>
              </div>
            )}
            {compliance.status === 'ready' && missing.length === 0 && <p className="ld-empty">✓ Every verified expense has a receipt.</p>}
            {missing.length > 0 && (
              <ul className="ld-mini-list">
                {missing.map((row) => (
                  <li key={row.id}>
                    <div>
                      <b>{row.reference_no ? `${row.reference_no} · ` : ''}{peso(row.amount)}</b>
                      <span>{row.description}{row.category ? ` · ${row.category}` : ''}</span>
                    </div>
                    <button
                      type="button"
                      className="program-btn sm"
                      onClick={() => actions.upload({
                        key: `expense-${row.id}`, type: 'expense', id: row.id, type_label: 'Expense',
                        reference: row.reference_no || null, title: row.description, amount: row.amount,
                      }, { types: ['receipt'], title: 'Upload missing receipt' })}
                    >
                      Upload
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {missingCount > missing.length && <p className="ld-muted">+{missingCount - missing.length} more</p>}
          </section>
        </div>

        {projectId && (
          <AssistantRecordPanel projectId={projectId} target={open} refreshKey={refreshKey} actions={actions} onClose={() => update({ open: '', expense: '' })} />
        )}
      </LoadState>

      {actions.dialog}
    </div>
  );
}
