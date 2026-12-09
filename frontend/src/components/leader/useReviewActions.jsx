import { useState } from 'react';
import { decideItem, errorText, fieldErrors } from '../../api/leader';
import ReturnDialog from './ReturnDialog';
import { useRoleBadges } from '../../layouts/roleBadges';

const NEXT = {
  expense: 'Finance/Admin will verify it next.',
};

/**
 * Approve / Return for queue records (expenses), through the existing
 * workflow routes. Purchase requests and payroll go through document
 * routing, which the Project Leader only views. `onDone()` reloads the page
 * data after a decision. Returns the busy key, the feedback banner,
 * handlers, and the dialog elements to render.
 */
export function useReviewActions(onDone) {
  const { refreshBadges } = useRoleBadges();
  const [busyKey, setBusyKey] = useState(null);
  const [feedback, setFeedback] = useState(null); // { tone, text }
  const [returning, setReturning] = useState(null);
  const [returnBusy, setReturnBusy] = useState(false);

  async function approve(item) {
    if (busyKey) return;
    setBusyKey(item.key);
    setFeedback(null);
    try {
      await decideItem(item, 'approve');
      setFeedback({ tone: 'ok', text: `Approved “${item.title}”. ${NEXT[item.type] ?? ''}`.trim() });
      refreshBadges();
      await onDone?.();
    } catch (error) {
      setFeedback({ tone: 'error', text: errorText(error, 'Could not approve. Please try again.') });
    } finally {
      setBusyKey(null);
    }
  }

  function openReturn(item) {
    setReturning(item);
  }

  async function confirmReturn(reason, fail) {
    if (!returning || returnBusy) return;
    setReturnBusy(true);
    try {
      await decideItem(returning, 'return', reason);
      const who = returning.submitted_by?.name;
      setFeedback({ tone: 'ok', text: `Returned “${returning.title}”${who ? ` to ${who}` : ''} with your reason.` });
      setReturning(null);
      refreshBadges();
      await onDone?.();
    } catch (error) {
      fail(fieldErrors(error), errorText(error, 'Could not return it. Please try again.'));
    } finally {
      setReturnBusy(false);
    }
  }

  const dialog = (
    <ReturnDialog
      key={returning?.key ?? 'closed'}
      item={returning}
      busy={returnBusy}
      onClose={() => { if (!returnBusy) setReturning(null); }}
      onConfirm={confirmReturn}
    />
  );

  return { busyKey, feedback, setFeedback, approve, openReturn, dialog };
}
