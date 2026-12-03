import { useState } from 'react';
import { FieldError, FormLabel } from '../FormField';
import ErrorSummary from '../ErrorSummary';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';

/**
 * Confirmation dialog. With `reasonLabel` a reason is required (for example
 * cancelling an approved purchase request); the server checks it too.
 * onConfirm(reason, fail): call fail(fieldErrors, message) when the save fails.
 */
export default function ConfirmDialog({ title, body, confirmLabel, busyLabel = 'Saving…', danger = false, reasonLabel = null, busy, onClose, onConfirm }) {
  const [reason, setReason] = useState('');
  const problems = useSubmitErrors({ reason }, () => {
    if (reasonLabel && !reason.trim()) return { reason: 'A reason is required.' };
    return {};
  });
  const { errors } = problems;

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
        aria-labelledby="ra-confirm-title"
        onClick={(event) => event.stopPropagation()}
        onSubmit={submit}
        noValidate
      >
        <div className="program-modal-head">
          <div>
            <div className="program-modal-title" id="ra-confirm-title">{title}</div>
            {body && <div className="program-card-sub">{body}</div>}
          </div>
          <button type="button" className="program-icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>×</button>
        </div>

        {reasonLabel && (
          <div className="program-field">
            <FormLabel htmlFor="ra-confirm-reason" required>{reasonLabel}</FormLabel>
            <textarea
              id="ra-confirm-reason"
              autoComplete="off"
              className="program-textarea"
              rows={3}
              maxLength={2000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={busy}
              {...invalidProps('ra-confirm-reason', errors.reason)}
              autoFocus
            />
            <FieldError id="ra-confirm-reason" message={errors.reason} />
          </div>
        )}
        <ErrorSummary errors={errorList([['reason', 'ra-confirm-reason', reasonLabel]], errors)} message={problems.message} attempt={problems.attempt} busy={busy} />

        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Keep it</button>
          <button type="submit" className={`program-btn ${danger ? 'danger' : 'primary'}`} disabled={busy}>{busy ? busyLabel : confirmLabel}</button>
        </div>
      </form>
    </div>
  );
}
