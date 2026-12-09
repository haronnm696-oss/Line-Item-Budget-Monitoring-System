import { useState } from 'react';
import { nextStep } from '../../lib/submitMessage';
import { useNavigate } from 'react-router-dom';
import { ENDPOINTS } from '../../api/endpoints';
import { apiWrite } from '../../api/http';
import { errorText, fieldErrors } from '../../api/leader';
import { fetchMyItem } from '../../api/assistant';
import { useRoleBadges } from '../../layouts/roleBadges';
import { peso } from '../money';
import RecordExpenseDialog from '../leader/RecordExpenseDialog';
import ConfirmDialog from './ConfirmDialog';
import PurchaseRequestDialog from './PurchaseRequestDialog';
import UploadDialog from './UploadDialog';
import RoutingStepDialog from './RoutingStepDialog';
import IssueCheckDialog from './IssueCheckDialog';
import PurchaseRequestNumbersDialog from './PurchaseRequestNumbersDialog';
import { routingStepUrl, routingUrl } from '../../lib/routing';

// Only expenses are submitted for review; purchase requests and payroll go
// through document routing instead (routing steps and the Cashier's check).
const SUBMIT_URL = {
  expense: ENDPOINTS.submitExpense,
};

const DELETE_URL = {
  expense: ENDPOINTS.expense,
  purchase_request: ENDPOINTS.purchaseRequest,
};

const UPLOAD_TYPES = {
  expense: ['receipt', 'invoice', 'other'],
  purchase_request: ['quotation', 'invoice', 'other'],
  payroll: ['other'],
};

function what(item) {
  return `${item.reference ?? item.type_label} “${item.title}”${item.amount != null ? ` (${peso(item.amount)})` : ''}`;
}

/**
 * Actions on the Research Assistant's own records: submit an expense,
 * delete (own draft / returned expense, own draft request), upload a
 * document, edit (expense / purchase request dialogs; payroll opens its
 * month), and document routing of purchase requests and payroll: record the
 * next office, enter the Cashier's check, send back to draft (remarks),
 * undo the last office, and cancel (the maker only, with a reason).
 * `onChanged` reloads the page's data; the sidebar badge is refreshed too.
 */
export function useRecordActions({ projectId, onChanged }) {
  const navigate = useNavigate();
  const { refreshBadges } = useRoleBadges();
  const [feedback, setFeedback] = useState(null);
  const [busyKey, setBusyKey] = useState(null);
  const [modal, setModal] = useState(null); // { kind, item }

  function changed(text, tone = 'ok') {
    setFeedback({ tone, text });
    refreshBadges();
    onChanged?.();
  }

  async function submit(item) {
    setFeedback(null);
    setBusyKey(item.key);
    try {
      const data = await apiWrite('post', SUBMIT_URL[item.type](item.id));
      // The server says where it went (Project Leader, Finance/Admin or Program Leader).
      changed(`Submitted ${what(item)}. ${nextStep(data?.message)}`);
    } catch (error) {
      setFeedback({ tone: 'error', text: errorText(error, 'Could not submit. Please try again.') });
    } finally {
      setBusyKey(null);
    }
  }

  async function confirm(reason, fail) {
    const { kind, item } = modal;
    setBusyKey(item.key);
    try {
      if (kind === 'delete') {
        await apiWrite('delete', DELETE_URL[item.type](item.id));
        setModal(null);
        changed(`Deleted ${what(item)}.`);
      } else if (kind === 'cancel') {
        await apiWrite('post', routingUrl(item.type, item.id, 'cancel'), { reason });
        setModal(null);
        changed(`Cancelled ${what(item)}. Its amount is no longer held on the line item.`);
      } else if (kind === 'back-to-draft') {
        await apiWrite('post', routingUrl(item.type, item.id, 'back-to-draft'), { remarks: reason });
        setModal(null);
        changed(`${what(item)} is back to draft. Fix it, then record the first office again.`);
      } else if (kind === 'undo-step') {
        const steps = item.routing?.steps ?? [];
        await apiWrite('delete', routingStepUrl(steps[steps.length - 1].id));
        setModal(null);
        changed(`Removed the last office of ${what(item)}.`);
      }
    } catch (error) {
      fail(fieldErrors(error), errorText(error, 'Could not save. Please try again.'));
    } finally {
      setBusyKey(null);
    }
  }

  function edit(item) {
    setFeedback(null);
    if (item.type === 'payroll') {
      navigate(`/payroll?project=${projectId}${item.month ? `&month=${item.month}` : ''}`);
      return;
    }
    setModal({ kind: 'edit', item });
  }

  // "Edit and resubmit" from a list row: list rows carry no edit fields, so
  // load the full record first (payroll opens its month instead).
  async function resubmit(item) {
    setFeedback(null);
    if (item.type === 'payroll') {
      edit(item);
      return;
    }
    setBusyKey(item.key);
    try {
      const data = await fetchMyItem(projectId, item.type, item.id);
      if (data?.item?.can_edit) setModal({ kind: 'edit', item: data.item });
      else setFeedback({ tone: 'error', text: 'This record can no longer be edited.' });
    } catch (error) {
      setFeedback({ tone: 'error', text: errorText(error, 'Could not load this record. Please try again.') });
    } finally {
      setBusyKey(null);
    }
  }

  const close = () => setModal(null);
  const done = (text) => { setModal(null); changed(text); };
  const busy = Boolean(modal && busyKey === modal.item.key);

  let dialog = null;
  if (modal?.kind === 'delete') {
    dialog = (
      <ConfirmDialog
        title={`Delete this ${modal.item.type_label.toLowerCase()}?`}
        body={`${what(modal.item)} and its documents are removed from your submissions. This cannot be undone.`}
        confirmLabel="Delete"
        busyLabel="Deleting…"
        danger
        busy={busy}
        onClose={close}
        onConfirm={confirm}
      />
    );
  } else if (modal?.kind === 'cancel') {
    const noun = modal.item.type === 'payroll' ? 'payroll' : 'purchase request';
    dialog = (
      <ConfirmDialog
        title={`Cancel this ${noun}?`}
        body={`${what(modal.item)} stops here and no check is issued for it. This cannot be undone.`}
        confirmLabel={`Cancel ${noun}`}
        busyLabel="Cancelling…"
        danger
        reasonLabel="Reason"
        busy={busy}
        onClose={close}
        onConfirm={confirm}
      />
    );
  } else if (modal?.kind === 'back-to-draft') {
    dialog = (
      <ConfirmDialog
        title="Send back to draft?"
        body={`An office sent ${what(modal.item)} back. It returns to draft so it can be fixed; its offices so far are kept as earlier routing.`}
        confirmLabel="Send back to draft"
        busyLabel="Saving…"
        reasonLabel="Remarks (what the office asked to fix)"
        busy={busy}
        onClose={close}
        onConfirm={confirm}
      />
    );
  } else if (modal?.kind === 'undo-step') {
    const steps = modal.item.routing?.steps ?? [];
    const last = steps[steps.length - 1];
    dialog = (
      <ConfirmDialog
        title="Remove the last office?"
        body={`${last?.office_label ?? 'The last office'} (received ${last?.received_at ?? '—'}) is removed from ${what(modal.item)}. Use this to fix a step recorded by mistake.`}
        confirmLabel="Remove office"
        busyLabel="Removing…"
        danger
        busy={busy}
        onClose={close}
        onConfirm={confirm}
      />
    );
  } else if (modal?.kind === 'numbers') {
    dialog = <PurchaseRequestNumbersDialog requestId={modal.item.id} title={modal.item.title} amount={modal.item.amount} values={modal.item.numbers} onClose={close} onDone={done} />;
  } else if (modal?.kind === 'route') {
    dialog = <RoutingStepDialog record={modal.item} onClose={close} onDone={done} />;
  } else if (modal?.kind === 'check') {
    dialog = <IssueCheckDialog record={modal.item} onClose={close} onDone={done} />;
  } else if (modal?.kind === 'upload') {
    dialog = (
      <UploadDialog
        record={modal.item}
        types={modal.types ?? UPLOAD_TYPES[modal.item.type]}
        title={modal.title}
        onClose={close}
        onDone={done}
      />
    );
  } else if (modal?.kind === 'edit' && modal.item.type === 'expense') {
    dialog = <RecordExpenseDialog assistant projectId={projectId} expense={modal.item} onClose={() => { close(); onChanged?.(); }} onDone={done} />;
  } else if (modal?.kind === 'edit' && modal.item.type === 'purchase_request') {
    dialog = <PurchaseRequestDialog projectId={projectId} request={modal.item} onClose={() => { close(); onChanged?.(); }} onDone={done} />;
  }

  return {
    feedback,
    setFeedback,
    busyKey,
    dialog,
    submit,
    edit,
    resubmit,
    remove: (item) => { setFeedback(null); setModal({ kind: 'delete', item }); },
    cancel: (item) => { setFeedback(null); setModal({ kind: 'cancel', item }); },
    route: (item) => { setFeedback(null); setModal({ kind: 'route', item }); },
    issueCheck: (item) => { setFeedback(null); setModal({ kind: 'check', item }); },
    backToDraft: (item) => { setFeedback(null); setModal({ kind: 'back-to-draft', item }); },
    undoStep: (item) => { setFeedback(null); setModal({ kind: 'undo-step', item }); },
    setNumbers: (item) => { setFeedback(null); setModal({ kind: 'numbers', item }); },
    upload: (item, options = {}) => { setFeedback(null); setModal({ kind: 'upload', item, ...options }); },
  };
}
