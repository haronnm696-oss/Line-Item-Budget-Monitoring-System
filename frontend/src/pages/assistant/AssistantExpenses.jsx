import { useState } from 'react';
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
import RecordExpenseDialog from '../../components/leader/RecordExpenseDialog';
import AssistantRecordPanel from '../../components/assistant/AssistantRecordPanel';
import SubmissionTable from '../../components/assistant/SubmissionTable';
import { useRecordActions } from '../../components/assistant/useRecordActions';
import { peso } from '../../components/money';
import { NoReleaseHint, ReleasedLine } from '../../components/ReleasedFunds';
import { useReleases } from '../../lib/releasedFunds';

const STATUS = [['all', 'All'], ...SUBMISSION_TABS];
const DEFAULTS = { status: 'all' };

/**
 * Expenses and receipts (Research Assistant): record an expense (draft, or
 * save + attach + submit), the expenses they recorded with their next step,
 * and the project's verified expenses still missing a receipt. ?open=
 * shows an expense's side panel (edit and resubmit, delete, submit).
 */
export default function AssistantExpenses() {
  const picker = useAssignedProject({ role: 'research-assistant' });
  const { get, update } = useUrlQuery(DEFAULTS);
  const status = STATUS.some(([value]) => value === get('status')) ? get('status') : 'all';
  // Older notification links use ?expense=ID.
  const open = parseOpen(get('open')) ?? (get('expense') ? { type: 'expense', id: Number(get('expense')) } : null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [recording, setRecording] = useState(false);

  const projectId = picker.projectId;
  const list = useApiData(projectId ? `${ENDPOINTS.mySubmissions(projectId)}?tab=${status}&type=expense` : null);
  const compliance = useApiData(projectId ? ENDPOINTS.projectCompliance(projectId) : null);
  // Funder money released so far. Before the first release only the counterpart can be
  // spent: Record expense stays enabled when a line item has one (the server decides).
  const funds = useReleases(projectId);
  const reload = () => { list.retry(); compliance.retry(); funds.refresh(); setRefreshKey((value) => value + 1); };
  const actions = useRecordActions({ projectId, onChanged: reload });
  const items = Array.isArray(list.data?.items) ? list.data.items : [];
  const missing = compliance.data?.missing_items ?? [];
  const missingCount = Number(compliance.data?.missing_receipt) || 0;

  return (
    <div className="ld-page">
      <div className="pl-head">
        <div>
          <h1 className="program-h1">Expenses and receipts</h1>
          <ProjectLine picker={picker} />
          <ReleasedLine releases={funds.releases} />
        </div>
        {/* Until the LIB is approved, expenses cannot be recorded (LibBanner). */}
        {projectId && canRecordSpending(picker.project) && (
          <div className="pl-head-actions">
            <button type="button" className="program-btn primary" disabled={funds.recordBlocked} onClick={() => { actions.setFeedback(null); setRecording(true); }}>Record expense</button>
            <NoReleaseHint show={funds.recordBlocked} />
          </div>
        )}
      </div>

      <LibBanner project={picker.project} what="Expenses" />

      {actions.feedback && (
        <div className={`program-banner ${actions.feedback.tone}`} role="status" aria-live="polite">{actions.feedback.text}</div>
      )}

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <div className="pl-row pl-row-main">
          <section className="program-card">
            <div className="program-card-head">
              <div>
                <div className="program-card-title">My expenses</div>
              </div>
              <div className="program-field ra-inline-field">
                <label htmlFor="ra-expenses-status">Status</label>
                <select id="ra-expenses-status" className="program-select" value={status} onChange={(event) => update({ status: event.target.value })}>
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
              <div className="ld-empty-block">
                <p className="ld-empty">{status === 'all' ? 'You have not recorded an expense yet.' : 'No expense in this status.'}</p>
                {/* Same rule as the header button: only once the LIB is approved. */}
                {projectId && canRecordSpending(picker.project) && (
                  <>
                    <button type="button" className="program-btn primary" disabled={funds.recordBlocked} onClick={() => { actions.setFeedback(null); setRecording(true); }}>Record expense</button>
                    <NoReleaseHint show={funds.recordBlocked} />
                  </>
                )}
              </div>
            )}
            {items.length > 0 && <SubmissionTable items={items} caption="My expenses" onOpen={(item) => update({ open: item.key, expense: '' })} onResubmit={actions.resubmit} busyKey={actions.busyKey} />}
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
      {recording && projectId && (
        <RecordExpenseDialog
          assistant
          projectId={projectId}
          onClose={() => { setRecording(false); reload(); }}
          onDone={(text) => { setRecording(false); actions.setFeedback({ tone: 'ok', text }); reload(); }}
        />
      )}
    </div>
  );
}
