import { useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { apiWrite } from '../../api/http';
import { errorText, fieldErrors } from '../../api/leader';
import { useRoleBadges } from '../../layouts/roleBadges';
import { RETURN_NOTE_REQUIRED } from '../../lib/documentReview';
import ConfirmDialog from '../assistant/ConfirmDialog';

/**
 * "Mark reviewed" and "Return with note" for any document of a list (the
 * Project Leader only: the server sends can_review). Returning asks for a
 * note in a confirmation. onDone(message) after a change; the sidebar
 * badge is reloaded too. The page renders `dialog` once, so the row
 * buttons and the "⋯" menu share it.
 */
export function useDocumentReview({ onDone, onError }) {
  const badges = useRoleBadges();
  const [busyId, setBusyId] = useState(null);
  const [returning, setReturning] = useState(null);

  async function send(doc, body) {
    const data = await apiWrite('post', ENDPOINTS.documentReview(doc.id), body);
    badges.refreshBadges();
    onDone?.(data?.message ?? 'Saved.');
  }

  async function markReviewed(doc) {
    setBusyId(doc.id);
    try {
      await send(doc, { status: 'reviewed' });
    } catch (error) {
      onError?.(errorText(error, 'Could not save. Please try again.'));
    } finally {
      setBusyId(null);
    }
  }

  async function returnWithNote(note, fail) {
    const doc = returning;
    setBusyId(doc.id);
    try {
      await send(doc, { status: 'returned', note });
      setReturning(null);
    } catch (error) {
      const errors = fieldErrors(error);
      fail(errors.note ? { reason: errors.note } : errors, errorText(error, 'Could not save. Please try again.'));
    } finally {
      setBusyId(null);
    }
  }

  const dialog = returning && (
    <ConfirmDialog
      title="Return this document?"
      body={`${returning.file_name} goes back to ${returning.uploaded_by?.name ?? 'the Research Assistant'} with your note. It does not stop the routing or the check.`}
      reasonLabel="Note for the Research Assistant"
      reasonRequiredText={RETURN_NOTE_REQUIRED}
      confirmLabel="Return document"
      busyLabel="Returning…"
      busy={busyId === returning.id}
      onClose={() => setReturning(null)}
      onConfirm={returnWithNote}
    />
  );

  return { busyId, markReviewed, startReturn: (doc) => setReturning(doc), dialog };
}
