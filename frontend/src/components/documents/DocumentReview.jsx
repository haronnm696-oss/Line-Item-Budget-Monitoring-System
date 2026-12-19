import { useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { apiWrite } from '../../api/http';
import { errorText, fieldErrors } from '../../api/leader';
import { useRoleBadges } from '../../layouts/roleBadges';
import { RETURNED_HINT, RETURN_NOTE_REQUIRED, reviewActions, reviewByLine, reviewPill } from '../../lib/documentReview';
import ProgramPill from '../program/ProgramPill';
import ConfirmDialog from '../assistant/ConfirmDialog';

/**
 * The Project Leader's review of a Research Assistant's file: New,
 * Reviewed or Returned (text plus icon), who reviewed it and when, and the
 * note of a returned file. Nothing shows for a file that is not reviewed.
 * `hint`: the Research Assistant's line under a returned file.
 */
export function ReviewStatus({ review, hint = false }) {
  const pill = reviewPill(review);
  if (!pill) return null;
  const by = reviewByLine(review);
  return (
    <div className="doc-review">
      <ProgramPill value={pill.label} tone={pill.tone} icon={pill.icon} />
      {by && <div className="project-code">{by}</div>}
      {review.status === 'returned' && review.note && (
        <div className="doc-review-note"><span className="pa-sr-only">Note: </span>{review.note}</div>
      )}
      {hint && review.status === 'returned' && <div className="ld-hint">{RETURNED_HINT}</div>}
    </div>
  );
}

/**
 * "Mark reviewed" and "Return with note" (the Project Leader only: the
 * server sends can_review). Returning asks for a note in a confirmation.
 * onDone(message) after a change (the sidebar badge is reloaded too).
 */
export default function ReviewActions({ doc, onDone, onError }) {
  const actions = reviewActions(doc);
  const badges = useRoleBadges();
  const [busy, setBusy] = useState(false);
  const [returning, setReturning] = useState(false);
  if (!actions.markReviewed && !actions.returnWithNote) return null;

  async function send(body) {
    const data = await apiWrite('post', ENDPOINTS.documentReview(doc.id), body);
    badges.refreshBadges();
    onDone?.(data?.message ?? 'Saved.');
  }

  async function markReviewed() {
    setBusy(true);
    try {
      await send({ status: 'reviewed' });
    } catch (error) {
      onError?.(errorText(error, 'Could not save. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  async function returnWithNote(note, fail) {
    setBusy(true);
    try {
      await send({ status: 'returned', note });
      setReturning(false);
    } catch (error) {
      const errors = fieldErrors(error);
      fail(errors.note ? { reason: errors.note } : errors, errorText(error, 'Could not save. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {actions.markReviewed && (
        <button type="button" className="program-btn sm" disabled={busy} onClick={markReviewed}>
          {busy && !returning ? 'Saving…' : 'Mark reviewed'}<span className="pa-sr-only"> {doc.file_name}</span>
        </button>
      )}
      {actions.returnWithNote && (
        <button type="button" className="program-btn sm" disabled={busy} onClick={() => setReturning(true)}>
          Return with note<span className="pa-sr-only"> {doc.file_name}</span>
        </button>
      )}
      {returning && (
        <ConfirmDialog
          title="Return this document?"
          body={`${doc.file_name} goes back to ${doc.uploaded_by?.name ?? 'the Research Assistant'} with your note. It does not stop the routing or the check.`}
          reasonLabel="Note for the Research Assistant"
          reasonRequiredText={RETURN_NOTE_REQUIRED}
          confirmLabel="Return document"
          busyLabel="Returning…"
          busy={busy}
          onClose={() => setReturning(false)}
          onConfirm={returnWithNote}
        />
      )}
    </>
  );
}
