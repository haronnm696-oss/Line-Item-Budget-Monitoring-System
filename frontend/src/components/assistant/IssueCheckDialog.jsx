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
import { peso } from '../money';
import { checkConfirm, spentUnderText } from '../../lib/confirmSummaries';
import { useEscapeKey } from '../../lib/useEscapeKey';
import ConfirmDialog from './ConfirmDialog';

/**
 * The Cashier issued the check: enter its number and date, then review
 * (Review → Confirm: record, amount, check, the line items it is counted
 * as spent under) and "Save check". The server then
 * creates the verified expenses (one per line item) and the record becomes
 * Paid. Escape is Cancel (Back on the review step). It refuses a check that would overspend a line item or pass the
 * released total, or a check number already used on this project.
 */
export default function IssueCheckDialog({ record, onClose, onDone }) {
  const today = todayInManila();
  const after = lastStepDate(record.routing);
  const [form, setForm] = useState({ check_no: '', date_issued: today });
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  useEscapeKey(onClose, busy);
  const problems = useSubmitErrors(form, () => {
    const next = {};
    if (!form.check_no.trim()) next.check_no = 'Enter the check number.';
    else if (form.check_no.trim().length > 100) next.check_no = 'Use at most 100 characters.';
    const dateError = routingDateError(form.date_issued, { today, after, label: 'the date issued' });
    if (dateError) next.date_issued = dateError.replace('the previous office received it', 'the Cashier received it');
    return next;
  });
  const { errors } = problems;

  // Review → Confirm: "Review check" shows the summary; "Save check" there saves.
  function review(event) {
    event.preventDefault();
    if (busy || !problems.check()) return;
    setReviewing(true);
  }

  async function save() {
    setReviewing(false);
    setBusy(true);
    try {
      const data = await apiWrite('post', routingUrl(record.type, record.id, 'issue-check'), {
        check_no: form.check_no.trim(), date_issued: form.date_issued,
      });
      const count = Array.isArray(data?.expenses) ? data.expenses.length : 0;
      onDone(`${record.reference}: check ${form.check_no.trim()} recorded. ${count === 1 ? 'One verified expense was' : `${count} verified expenses were`} created; it is now paid.`);
    } catch (failure) {
      const fields = fieldErrors(failure);
      problems.fail(fields, fields.amount || fields.period || errorText(failure, 'Could not save. Please try again.'));
      setBusy(false);
    }
  }

  return (
    <div className="program-modal-overlay" role="presentation" onClick={() => { if (!busy) onClose(); }}>
      <form className="program-modal" role="dialog" aria-modal="true" aria-labelledby="rt-check-title" onClick={(event) => event.stopPropagation()} onSubmit={review} noValidate>
        <div className="program-modal-head">
          <div>
            <div className="program-modal-title" id="rt-check-title">Enter the check</div>
            <div className="program-card-sub">{record.reference} · {record.title}{record.amount != null ? ` · ${peso(record.amount)}` : ''}</div>
          </div>
          <button type="button" className="program-icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>×</button>
        </div>
        <RequiredNote />
        <p className="ld-hint">{spentUnderText(record.routing?.charges)} It cannot be undone here.</p>

        <div className="program-form-grid">
          <div className="program-field">
            <FormLabel htmlFor="rt-check-no" required>Check number</FormLabel>
            <input id="rt-check-no" className="program-input" autoComplete="off" maxLength={100}
              value={form.check_no} onChange={(event) => setForm({ ...form, check_no: event.target.value })} disabled={busy}
              {...invalidProps('rt-check-no', errors.check_no)} autoFocus />
            <FieldError id="rt-check-no" message={errors.check_no} />
          </div>
          <div className="program-field">
            <FormLabel htmlFor="rt-check-date" required>Date issued</FormLabel>
            <input id="rt-check-date" type="date" className="program-input" {...DATE_BOUNDS} max={today} min={after ?? DATE_BOUNDS.min}
              value={form.date_issued} onChange={(event) => setForm({ ...form, date_issued: event.target.value })} disabled={busy}
              {...invalidProps('rt-check-date', errors.date_issued)} />
            <FieldError id="rt-check-date" message={errors.date_issued} />
          </div>
        </div>

        <ErrorSummary errors={errorList([['check_no', 'rt-check-no', 'Check number'], ['date_issued', 'rt-check-date', 'Date issued']], errors)} message={problems.message} attempt={problems.attempt} busy={busy} />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Review check'}</button>
        </div>
      </form>
      {reviewing && (
        <ConfirmDialog
          {...checkConfirm(record, { check_no: form.check_no.trim(), date_issued: form.date_issued })}
          onClose={() => setReviewing(false)}
          onConfirm={save}
        />
      )}
    </div>
  );
}
