import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FieldError, FormLabel } from '../FormField';
import ErrorSummary from '../ErrorSummary';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { REVIEW_STEP_TEXT, confirmFocusTarget, summaryRows } from '../../lib/confirmSummaries';

const FOCUSABLE = 'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), a[href]';

/**
 * Confirmation dialog for an action that saves an important decision or is
 * hard to undo. The confirm button names the action ("Create project",
 * never "OK").
 *
 * - `summary`: rows of { label, value } (lib/confirmSummaries.js): what will
 *   happen (project, amount, line item, to whom). `note`: one line under it.
 * - `review`: the second step of Review → Confirm, over a form: shows
 *   "Step 2 of 2" and the cancel button reads "Back" (the form, with what
 *   was typed, is under it).
 * - With `reasonLabel` a reason is required (for example cancelling an
 *   approved purchase request); the server checks it too.
 *   `reasonRequiredText` is the message when it is left empty.
 * - Accessibility: on open the reason field, else Cancel / Back, has focus,
 *   so Enter never confirms by accident; Escape is Cancel / Back (only this
 *   dialog closes, not the form or panel under it); Tab stays inside; focus
 *   returns to the opener on close.
 *
 * onConfirm(reason, fail): call fail(fieldErrors, message) when the save fails.
 * Rendered into document.body, so it is never a form inside a form; its
 * events do not reach the components under it.
 */
export default function ConfirmDialog({
  title,
  body = null,
  summary = null,
  note = null,
  review = false,
  confirmLabel,
  busyLabel = 'Saving…',
  cancelLabel = review ? 'Back' : 'Cancel',
  danger = false,
  reasonLabel = null,
  reasonRequiredText = 'A reason is required.',
  busy = false,
  onClose,
  onConfirm,
}) {
  const [reason, setReason] = useState('');
  const panelRef = useRef(null);
  const cancelRef = useRef(null);
  const reasonRef = useRef(null);
  // Where focus goes on open, decided once (the dialog mounts when it opens).
  const focusTarget = useRef(confirmFocusTarget({ reasonLabel }));
  const problems = useSubmitErrors({ reason }, () => {
    if (reasonLabel && !reason.trim()) return { reason: reasonRequiredText };
    return {};
  });
  const { errors } = problems;
  const rows = summaryRows(summary);

  useEscapeKey(onClose, busy);

  // Focus inside on open (reason, else Cancel); back to the opener on close.
  useEffect(() => {
    const opener = document.activeElement;
    const target = focusTarget.current === 'reason' ? reasonRef.current : cancelRef.current;
    target?.focus();
    return () => {
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
    };
  }, []);

  function submit(event) {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    if (problems.check()) onConfirm(reason.trim(), problems.fail);
  }

  // Tab and Shift+Tab stay inside the dialog.
  function onKeyDown(event) {
    event.stopPropagation();
    if (event.key !== 'Tab' || !panelRef.current) return;
    const nodes = [...panelRef.current.querySelectorAll(FOCUSABLE)];
    if (nodes.length === 0) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const stop = (event) => event.stopPropagation();

  return createPortal(
    <div
      className="program-modal-overlay cd-overlay"
      role="presentation"
      onClick={(event) => { event.stopPropagation(); if (!busy) onClose(); }}
      onMouseDown={stop}
      onKeyDown={onKeyDown}
    >
      <form
        ref={panelRef}
        className="program-modal cd-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ra-confirm-title"
        aria-describedby={body ? 'ra-confirm-body' : undefined}
        onClick={stop}
        onSubmit={submit}
        noValidate
      >
        <div className="program-modal-head">
          <div>
            {review && <div className="cd-step">{REVIEW_STEP_TEXT}</div>}
            <div className="program-modal-title" id="ra-confirm-title">{title}</div>
            {body && <div className="program-card-sub" id="ra-confirm-body">{body}</div>}
          </div>
          <button type="button" className="program-icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>×</button>
        </div>

        {rows.length > 0 && (
          <dl className="cd-summary">
            {rows.map((row) => (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {note && <p className="cd-note"><span aria-hidden="true">ⓘ</span> {note}</p>}

        {reasonLabel && (
          <div className="program-field">
            <FormLabel htmlFor="ra-confirm-reason" required>{reasonLabel}</FormLabel>
            <textarea
              ref={reasonRef}
              id="ra-confirm-reason"
              autoComplete="off"
              className="program-textarea"
              rows={3}
              maxLength={2000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={busy}
              {...invalidProps('ra-confirm-reason', errors.reason)}
            />
            <FieldError id="ra-confirm-reason" message={errors.reason} />
          </div>
        )}
        <ErrorSummary errors={errorList([['reason', 'ra-confirm-reason', reasonLabel]], errors)} message={problems.message} attempt={problems.attempt} busy={busy} />

        <div className="program-modal-actions">
          <button ref={cancelRef} type="button" className="program-btn" onClick={onClose} disabled={busy}>{cancelLabel}</button>
          <button type="submit" className={`program-btn ${danger ? 'danger' : 'primary'}`} disabled={busy}>{busy ? busyLabel : confirmLabel}</button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
