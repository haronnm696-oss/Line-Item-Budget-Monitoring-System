import { useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { apiWrite } from '../../api/http';
import { errorText, fieldErrors } from '../../api/leader';
import { DATE_BOUNDS, dateRangeError } from '../../lib/dateRange';
import { todayInManila } from '../../lib/datetime';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import ErrorSummary from '../ErrorSummary';
import { FieldError, FormLabel, RequiredNote } from '../FormField';
import { peso } from '../money';
import { expenseCheckConfirm } from '../../lib/confirmSummaries';
import { useEscapeKey } from '../../lib/useEscapeKey';
import ConfirmDialog from './ConfirmDialog';

/**
 * "Enter check" on an older expense that was submitted or approved before
 * document routing: the Research Assistant enters the check number and the
 * date issued, and the expense becomes verified (spent). POST
 * /api/expenses/:id/enter-check. The server refuses a check of a terminated
 * project dated after its termination. "Review check" first shows what
 * will be counted as spent under which line item; Escape is Cancel / Back.
 */
export default function EnterExpenseCheckDialog({ expense, onClose, onDone }) {
  const today = todayInManila();
  const [form, setForm] = useState({ check_no: '', date_issued: today });
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  useEscapeKey(onClose, busy);
  const problems = useSubmitErrors(form, () => {
    const next = {};
    if (!form.check_no.trim()) next.check_no = 'Enter the check number.';
    else if (form.check_no.trim().length > 50) next.check_no = 'Use at most 50 characters.';
    if (!form.date_issued) next.date_issued = 'Enter the date issued.';
    else if (dateRangeError(form.date_issued)) next.date_issued = dateRangeError(form.date_issued);
    return next;
  });
  const { errors } = problems;
  const label = expense.reference ?? `EXP-${expense.id}`;

  // "Review check" shows the summary; "Save check" there saves.
  function review(event) {
    event.preventDefault();
    if (busy || !problems.check()) return;
    setReviewing(true);
  }

  async function save() {
    setReviewing(false);
    setBusy(true);
    try {
      const data = await apiWrite('post', ENDPOINTS.enterExpenseCheck(expense.id), {
        check_no: form.check_no.trim(), date_issued: form.date_issued,
      });
      onDone(data?.message ?? `Check ${form.check_no.trim()} recorded. It is now spent.`);
    } catch (failure) {
      problems.fail(fieldErrors(failure), errorText(failure, 'Could not save. Please try again.'));
      setBusy(false);
    }
  }

  return (
    <div className="program-modal-overlay" role="presentation" onClick={() => { if (!busy) onClose(); }}>
      <form className="program-modal" role="dialog" aria-modal="true" aria-labelledby="ex-check-title" onClick={(event) => event.stopPropagation()} onSubmit={review} noValidate>
        <div className="program-modal-head">
          <div>
            <div className="program-modal-title" id="ex-check-title">Enter check</div>
            <div className="program-card-sub">{label} · {expense.title ?? expense.description}{expense.amount != null ? ` · ${peso(expense.amount)}` : ''}</div>
          </div>
          <button type="button" className="program-icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>×</button>
        </div>
        <RequiredNote />
        <p className="ld-hint">This expense was recorded before document routing. Saving the Cashier&apos;s check counts it as spent. It cannot be undone here.</p>

        <div className="program-form-grid">
          <div className="program-field">
            <FormLabel htmlFor="ex-check-no" required>Check number</FormLabel>
            <input id="ex-check-no" className="program-input" autoComplete="off" maxLength={50}
              value={form.check_no} onChange={(event) => setForm({ ...form, check_no: event.target.value })} disabled={busy}
              {...invalidProps('ex-check-no', errors.check_no)} autoFocus />
            <FieldError id="ex-check-no" message={errors.check_no} />
          </div>
          <div className="program-field">
            <FormLabel htmlFor="ex-check-date" required>Date issued</FormLabel>
            <input id="ex-check-date" type="date" className="program-input" {...DATE_BOUNDS}
              value={form.date_issued} onChange={(event) => setForm({ ...form, date_issued: event.target.value })} disabled={busy}
              {...invalidProps('ex-check-date', errors.date_issued)} />
            <FieldError id="ex-check-date" message={errors.date_issued} />
          </div>
        </div>

        <ErrorSummary errors={errorList([['check_no', 'ex-check-no', 'Check number'], ['date_issued', 'ex-check-date', 'Date issued']], errors)} message={problems.message} attempt={problems.attempt} busy={busy} />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Review check'}</button>
        </div>
      </form>
      {reviewing && (
        <ConfirmDialog
          {...expenseCheckConfirm(expense, { check_no: form.check_no.trim(), date_issued: form.date_issued })}
          cancelLabel="Back"
          onClose={() => setReviewing(false)}
          onConfirm={save}
        />
      )}
    </div>
  );
}
