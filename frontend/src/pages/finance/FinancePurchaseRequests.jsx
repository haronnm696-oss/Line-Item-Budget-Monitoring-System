import { useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { apiWrite } from '../../api/http';
import { errorText, fieldErrors } from '../../api/leader';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { formatDate } from '../../lib/datetime';
import { DATE_BOUNDS, dateRangeError } from '../../lib/dateRange';
import LoadState from '../../components/LoadState';
import ErrorSummary from '../../components/ErrorSummary';
import { FieldError, FormLabel } from '../../components/FormField';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import ProjectLine from '../../components/ProjectLine';
import StagePill from '../../components/assistant/StagePill';
import PurchaseRequestItemsTable from '../../components/PurchaseRequestItemsTable';
import PurchaseRequestDownload from '../../components/PurchaseRequestDownload';
import { peso } from '../../components/money';

const STATUS = [
  ['endorsed', 'Approved, open'],
  ['fulfilled', 'Fulfilled'],
  ['', 'All stages'],
];
const NUMBERS = [
  ['pr', 'PR No.'],
  ['sai', 'SAI No.'],
  ['alobs', 'ALOBS No.'],
];
const EDITABLE = ['endorsed', 'fulfilled'];

function numberText(row, key) {
  const no = row[`${key}_no`];
  const date = row[`${key}_date`];
  if (!no && !date) return null;
  return `${no || '—'}${date ? ` · ${formatDate(date)}` : ''}`;
}

/**
 * Purchase requests (Finance/Admin): approved requests of the project with
 * their items and total. Finance/Admin fills in the PR No., SAI No. and
 * ALOBS No. with their dates (PATCH /purchase-requests/:id/numbers).
 */
export default function FinancePurchaseRequests() {
  const picker = useAssignedProject({ role: 'finance-admin' });
  const { get, update } = useUrlQuery({ status: 'endorsed' });
  const status = STATUS.some(([value]) => value === get('status')) ? get('status') : 'endorsed';
  const [editing, setEditing] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [expanded, setExpanded] = useState(() => new Set());

  const projectId = picker.projectId;
  const list = useApiData(projectId ? `${ENDPOINTS.purchaseRequests(projectId)}${status ? `?workflow_status=${status}` : ''}` : null);
  const rows = Array.isArray(list.data?.purchase_requests) ? list.data.purchase_requests : [];
  const toggle = (id) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div className="ld-page">
      <div className="pl-head">
        <div>
          <h1 className="program-h1">Purchase requests</h1>
          <ProjectLine picker={picker} />
          {projectId && <p className="program-sub pl-meta">Fill in the PR, SAI and ALOBS numbers of approved requests.</p>}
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

      {feedback && <div className={`program-banner ${feedback.tone}`} role="status" aria-live="polite">{feedback.text}</div>}

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <LoadState state={list} loadingText="Loading purchase requests…" emptyText="No purchase request in this stage." isEmpty={rows.length === 0}>
          <div className="pr-item-list">
            {rows.map((row) => (
              <section key={row.id} className="program-card">
                <div className="pl-head">
                  <div>
                    <div className="program-eyebrow">{[row.pr_no, row.requested_by?.name].filter(Boolean).join(' · ')}</div>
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
                  {NUMBERS.map(([key, label]) => (
                    <div key={key}><dt>{label}</dt><dd>{numberText(row, key)}</dd></div>
                  ))}
                </dl>
                <div className="ld-panel-actions">
                  <button type="button" className="program-btn" aria-expanded={expanded.has(row.id)} onClick={() => toggle(row.id)}>
                    {expanded.has(row.id) ? 'Hide items' : 'Show items'}
                  </button>
                  {EDITABLE.includes(row.workflow_status) && (
                    <button type="button" className="program-btn primary" onClick={() => { setFeedback(null); setEditing(row); }}>
                      {NUMBERS.some(([key]) => numberText(row, key)) ? 'Edit PR / SAI / ALOBS' : 'Set PR / SAI / ALOBS'}
                    </button>
                  )}
                  <PurchaseRequestDownload requestId={row.id} reference={row.pr_no || row.purpose || row.description} align="start" />
                </div>
                {expanded.has(row.id) && <PurchaseRequestItemsTable items={row.items} total={row.total} />}
              </section>
            ))}
          </div>
        </LoadState>
      </LoadState>

      {editing && (
        <NumbersDialog
          request={editing}
          onClose={() => setEditing(null)}
          onDone={(text) => { setEditing(null); setFeedback({ tone: 'ok', text }); list.retry(); }}
        />
      )}
    </div>
  );
}

function NumbersDialog({ request, onClose, onDone }) {
  const [form, setForm] = useState(() => Object.fromEntries(NUMBERS.flatMap(([key]) => [
    [`${key}_no`, request[`${key}_no`] ?? ''],
    [`${key}_date`, request[`${key}_date`] ?? ''],
  ])));
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) => setForm({ ...form, [key]: event.target.value });

  function validate() {
    const next = {};
    for (const [key] of NUMBERS) {
      if (form[`${key}_no`].trim().length > 100) next[`${key}_no`] = 'Use at most 100 characters.';
      const dateError = form[`${key}_date`] ? dateRangeError(form[`${key}_date`]) : null;
      if (dateError) next[`${key}_date`] = dateError;
    }
    return next;
  }

  const problems = useSubmitErrors(form, validate);
  const { errors } = problems;

  async function save(event) {
    event.preventDefault();
    if (busy || !problems.check()) return;
    setBusy(true);
    try {
      const body = Object.fromEntries(Object.entries(form).map(([key, value]) => [key, String(value).trim() || null]));
      await apiWrite('patch', ENDPOINTS.purchaseRequestStep(request.id, 'numbers'), body);
      onDone(`Saved the PR, SAI and ALOBS details of “${request.pr_no || request.purpose || request.description}”.`);
    } catch (error) {
      problems.fail(fieldErrors(error), errorText(error, 'Could not save. Please try again.'));
      setBusy(false);
    }
  }

  const close = () => { if (!busy) onClose(); };

  return (
    <div className="program-modal-overlay" role="presentation" onClick={close}>
      <form className="program-modal" role="dialog" aria-modal="true" aria-labelledby="fin-pr-numbers-title" onClick={(event) => event.stopPropagation()} onSubmit={save} noValidate>
        <div className="program-modal-head">
          <div>
            <div className="program-modal-title" id="fin-pr-numbers-title">PR, SAI and ALOBS</div>
            <div className="program-card-sub">{request.purpose ?? request.description} · {peso(request.total ?? request.estimated_amount)}</div>
          </div>
          <button type="button" className="program-icon-btn" onClick={close} aria-label="Close" disabled={busy}>×</button>
        </div>
        <div className="program-form-grid">
          {NUMBERS.map(([key, label]) => (
            <div key={key} className="program-field full">
              <div className="program-form-grid">
                <div className="program-field">
                  <FormLabel htmlFor={`fin-pr-${key}-no`} optional>{label}</FormLabel>
                  <input id={`fin-pr-${key}-no`} className="program-input" autoComplete="off" maxLength={100} value={form[`${key}_no`]} onChange={set(`${key}_no`)} disabled={busy} {...invalidProps(`fin-pr-${key}-no`, errors[`${key}_no`])} />
                  <FieldError id={`fin-pr-${key}-no`} message={errors[`${key}_no`]} />
                </div>
                <div className="program-field">
                  <FormLabel htmlFor={`fin-pr-${key}-date`} optional>{label.replace(' No.', '')} date</FormLabel>
                  <input id={`fin-pr-${key}-date`} className="program-input" type="date" {...DATE_BOUNDS} value={form[`${key}_date`]} onChange={set(`${key}_date`)} disabled={busy} {...invalidProps(`fin-pr-${key}-date`, errors[`${key}_date`])} />
                  <FieldError id={`fin-pr-${key}-date`} message={errors[`${key}_date`]} />
                </div>
              </div>
            </div>
          ))}
        </div>
        <ErrorSummary
          errors={errorList(NUMBERS.flatMap(([key, label]) => [
            [`${key}_no`, `fin-pr-${key}-no`, label],
            [`${key}_date`, `fin-pr-${key}-date`, `${label.replace(' No.', '')} date`],
          ]), errors)}
          message={problems.message}
          attempt={problems.attempt}
          busy={busy}
        />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={close} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  );
}
