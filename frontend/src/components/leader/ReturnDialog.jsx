import { useState } from 'react';
import { FieldError, FormLabel } from '../FormField';
import ErrorSummary from '../ErrorSummary';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import { peso } from '../money';

/**
 * Return a record to its maker; the reason is required (the server checks it too).
 * onConfirm(reason, fail): call fail(fieldErrors, message) when the save fails.
 */
export default function ReturnDialog({ item, busy, onClose, onConfirm }) {
  const [reason, setReason] = useState('');
  const problems = useSubmitErrors({ reason }, () => (reason.trim() ? {} : { reason: 'A reason is required to return it.' }));
  const { errors } = problems;

  if (!item) return null;

  function submit(event) {
    event.preventDefault();
    if (problems.check()) onConfirm(reason.trim(), problems.fail);
  }

  return (
    <div className="program-modal-overlay" role="presentation" onClick={() => { if (!busy) onClose(); }}>
      <form
        className="program-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ld-return-title"
        onClick={(event) => event.stopPropagation()}
        onSubmit={submit}
      >
        <div className="program-modal-head">
          <div>
            <div className="program-modal-title" id="ld-return-title">Return {item.type_label.toLowerCase()}</div>
            <div className="program-card-sub">{item.title}{item.amount != null ? ` · ${peso(item.amount)}` : ''}</div>
          </div>
          <button type="button" className="program-icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>×</button>
        </div>

        <div className="program-field">
          <FormLabel htmlFor="ld-return-reason" required>Reason</FormLabel>
          <textarea
            id="ld-return-reason"
            autoComplete="off"
            className="program-textarea"
            rows={4}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="What must be corrected before it is submitted again"
            disabled={busy}
            {...invalidProps('ld-return-reason', errors.reason)}
            autoFocus
          />
          <FieldError id="ld-return-reason" message={errors.reason} />
        </div>
        <p className="ld-muted">{item.submitted_by?.name ?? 'The person who submitted it'} is notified with your reason.</p>
        <ErrorSummary errors={errorList([['reason', 'ld-return-reason', 'Reason']], errors)} message={problems.message} attempt={problems.attempt} busy={busy} />

        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Returning…' : 'Return'}</button>
        </div>
      </form>
    </div>
  );
}
