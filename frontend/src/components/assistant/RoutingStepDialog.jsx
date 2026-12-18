import { useState } from 'react';
import { apiWrite } from '../../api/http';
import { errorText, fieldErrors } from '../../api/leader';
import { DATE_BOUNDS } from '../../lib/dateRange';
import { todayInManila } from '../../lib/datetime';
import { errorList, invalidProps } from '../../lib/formErrors';
import { lastStepDate, routingDateError, routingUrl } from '../../lib/routing';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import ErrorSummary from '../ErrorSummary';
import { FieldError, FormLabel, RequiredNote } from '../FormField';
import { useEscapeKey } from '../../lib/useEscapeKey';

/**
 * Record that the next office received the document (the offices have no
 * accounts: the Research Assistant records each one, in order). The first
 * office starts the routing; the server checks the quotation, the line
 * items and the released total then. No extra confirmation: it is done
 * often and "Remove the last office" undoes it. Focus starts on the date
 * received; Escape is Cancel.
 */
export default function RoutingStepDialog({ record, onClose, onDone }) {
  const routing = record.routing;
  const office = routing.next_office;
  const officeLabel = routing.next_office_label ?? office;
  const starting = record.workflow_status === 'draft';
  const today = todayInManila();
  const after = starting ? null : lastStepDate(routing);
  const [form, setForm] = useState({ received_at: today, remarks: '' });
  const [busy, setBusy] = useState(false);
  useEscapeKey(onClose, busy);
  const problems = useSubmitErrors(form, () => {
    const next = {};
    const dateError = routingDateError(form.received_at, { today, after, label: 'the date received' });
    if (dateError) next.received_at = dateError;
    if (form.remarks.length > 2000) next.remarks = 'Use at most 2,000 characters.';
    return next;
  });
  const { errors } = problems;

  async function save(event) {
    event.preventDefault();
    if (busy || !problems.check()) return;
    setBusy(true);
    try {
      const data = await apiWrite('post', routingUrl(record.type, record.id, 'routing-steps'), {
        office, received_at: form.received_at, remarks: form.remarks.trim() || null,
      });
      onDone(`${record.reference}: ${data?.message ?? `${officeLabel} received it on ${form.received_at}.`}`);
    } catch (failure) {
      const fields = fieldErrors(failure);
      // The server's money / document problems are shown in the summary.
      const message = fields.amount || fields.documents || fields.items || fields.rows || fields.project || fields.office || null;
      problems.fail(fields, message ?? errorText(failure, 'Could not save. Please try again.'));
      setBusy(false);
    }
  }

  return (
    <div className="program-modal-overlay" role="presentation" onClick={() => { if (!busy) onClose(); }}>
      <form className="program-modal" role="dialog" aria-modal="true" aria-labelledby="rt-step-title" onClick={(event) => event.stopPropagation()} onSubmit={save} noValidate>
        <div className="program-modal-head">
          <div>
            <div className="program-modal-title" id="rt-step-title">{starting ? 'Start routing' : 'Record the next office'}</div>
            <div className="program-card-sub">{record.reference} · {record.title}</div>
          </div>
          <button type="button" className="program-icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>×</button>
        </div>
        <RequiredNote />

        <div className="program-form-grid">
          <div className="program-field full">
            <span className="program-label">Office</span>
            <div><b>{officeLabel}</b></div>
            <p className="ld-hint">{starting
              ? 'The first office on the route. Offices follow in order; none can be skipped.'
              : `Next after ${routing.current_office_label ?? 'the last office'}.`}</p>
          </div>
          <div className="program-field">
            <FormLabel htmlFor="rt-step-date" required>Date received</FormLabel>
            <input id="rt-step-date" type="date" className="program-input" {...DATE_BOUNDS} max={today} min={after ?? DATE_BOUNDS.min}
              value={form.received_at} onChange={(event) => setForm({ ...form, received_at: event.target.value })} disabled={busy}
              {...invalidProps('rt-step-date', errors.received_at)} autoFocus />
            <FieldError id="rt-step-date" message={errors.received_at} />
          </div>
          <div className="program-field full">
            <FormLabel htmlFor="rt-step-remarks" optional>Remarks</FormLabel>
            <textarea id="rt-step-remarks" className="program-textarea" rows={2} maxLength={2000} autoComplete="off"
              value={form.remarks} onChange={(event) => setForm({ ...form, remarks: event.target.value })} disabled={busy}
              {...invalidProps('rt-step-remarks', errors.remarks)} />
            <FieldError id="rt-step-remarks" message={errors.remarks} />
          </div>
        </div>

        <ErrorSummary errors={errorList([['received_at', 'rt-step-date', 'Date received'], ['remarks', 'rt-step-remarks', 'Remarks']], errors)} message={problems.message} attempt={problems.attempt} busy={busy} />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Saving…' : starting ? `Start routing at ${officeLabel}` : `Record ${officeLabel}`}</button>
        </div>
      </form>
    </div>
  );
}
