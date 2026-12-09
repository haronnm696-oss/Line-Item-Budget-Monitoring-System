import { useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { apiWrite } from '../../api/http';
import { errorText, fieldErrors } from '../../api/leader';
import { DATE_BOUNDS, dateRangeError } from '../../lib/dateRange';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import ErrorSummary from '../ErrorSummary';
import { FieldError, FormLabel } from '../FormField';
import { peso } from '../money';

const PR_NUMBERS = [
  ['pr', 'PR No.'],
  ['sai', 'SAI No.'],
  ['alobs', 'ALOBS No.'],
];

/**
 * PR No., SAI No. and ALOBS No. with their dates, all optional, entered by
 * the Research Assistant from the offices' stamps
 * (PATCH /purchase-requests/:id/numbers; the server allows a Research
 * Assistant of the project only). `values` holds the current
 * { pr_no, pr_date, … }.
 */
export default function PurchaseRequestNumbersDialog({ requestId, title, amount = null, values = {}, onClose, onDone }) {
  const [form, setForm] = useState(() => Object.fromEntries(PR_NUMBERS.flatMap(([key]) => [
    [`${key}_no`, values?.[`${key}_no`] ?? ''],
    [`${key}_date`, values?.[`${key}_date`] ?? ''],
  ])));
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) => setForm({ ...form, [key]: event.target.value });

  function validate() {
    const next = {};
    for (const [key] of PR_NUMBERS) {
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
      await apiWrite('patch', ENDPOINTS.purchaseRequestStep(requestId, 'numbers'), body);
      onDone(`Saved the PR, SAI and ALOBS details of “${title}”.`);
    } catch (error) {
      problems.fail(fieldErrors(error), errorText(error, 'Could not save. Please try again.'));
      setBusy(false);
    }
  }

  const close = () => { if (!busy) onClose(); };

  return (
    <div className="program-modal-overlay" role="presentation" onClick={close}>
      <form className="program-modal" role="dialog" aria-modal="true" aria-labelledby="pr-numbers-title" onClick={(event) => event.stopPropagation()} onSubmit={save} noValidate>
        <div className="program-modal-head">
          <div>
            <div className="program-modal-title" id="pr-numbers-title">PR, SAI and ALOBS</div>
            <div className="program-card-sub">{title}{amount != null ? ` · ${peso(amount)}` : ''}</div>
          </div>
          <button type="button" className="program-icon-btn" onClick={close} aria-label="Close" disabled={busy}>×</button>
        </div>
        <div className="program-form-grid">
          {PR_NUMBERS.map(([key, label]) => (
            <div key={key} className="program-field full">
              <div className="program-form-grid">
                <div className="program-field">
                  <FormLabel htmlFor={`pr-${key}-no`} optional>{label}</FormLabel>
                  <input id={`pr-${key}-no`} className="program-input" autoComplete="off" maxLength={100} value={form[`${key}_no`]} onChange={set(`${key}_no`)} disabled={busy} {...invalidProps(`pr-${key}-no`, errors[`${key}_no`])} />
                  <FieldError id={`pr-${key}-no`} message={errors[`${key}_no`]} />
                </div>
                <div className="program-field">
                  <FormLabel htmlFor={`pr-${key}-date`} optional>{label.replace(' No.', '')} date</FormLabel>
                  <input id={`pr-${key}-date`} className="program-input" type="date" {...DATE_BOUNDS} value={form[`${key}_date`]} onChange={set(`${key}_date`)} disabled={busy} {...invalidProps(`pr-${key}-date`, errors[`${key}_date`])} />
                  <FieldError id={`pr-${key}-date`} message={errors[`${key}_date`]} />
                </div>
              </div>
            </div>
          ))}
        </div>
        <ErrorSummary
          errors={errorList(PR_NUMBERS.flatMap(([key, label]) => [
            [`${key}_no`, `pr-${key}-no`, label],
            [`${key}_date`, `pr-${key}-date`, `${label.replace(' No.', '')} date`],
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
