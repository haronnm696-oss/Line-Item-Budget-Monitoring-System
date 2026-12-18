import { useEffect, useState } from 'react';
import { fetchMyItem } from '../../api/assistant';
import { returnedLine, sentBackLine } from '../../lib/assistantStatus';
import { preparedByText } from '../../lib/sharedRecords';
import { formatDate, formatDateTime } from '../../lib/datetime';
import DocumentList from '../leader/DocumentList';
import { peso } from '../money';
import PurchaseRequestItemsTable from '../PurchaseRequestItemsTable';
import PurchaseRequestDownload from '../PurchaseRequestDownload';
import DetailModal, { DetailNote } from '../DetailModal';
import StagePill from './StagePill';
import RoutingTimeline from './RoutingTimeline';

const TYPE_ICON = { expense: '▤', payroll: '₱', purchase_request: '◇' };

function fieldValue(field) {
  if (field.value == null || field.value === '') return '—';
  if (field.kind === 'money') return peso(field.value);
  if (field.kind === 'date') return formatDate(field.value);
  return field.value;
}

/**
 * Detail modal with one record of the project (loaded fresh, any stage) and
 * its documents. The buttons follow the server's can_* flags; each one
 * calls the page's useRecordActions(). Expenses are read only, except
 * "Enter check" on an older one and a missing receipt. The Project Leader
 * (and a Research Assistant who did not prepare it) gets every flag false:
 * the same details, routing and files, with no button.
 */
export default function AssistantRecordPanel({ projectId, target, refreshKey, actions, onClose }) {
  const key = target ? `${target.type}-${target.id}#${refreshKey}` : '';
  const [result, setResult] = useState(null); // { key, item } | { key, error }

  useEffect(() => {
    if (!key) return undefined;
    let alive = true;
    fetchMyItem(projectId, target.type, target.id)
      .then((data) => { if (alive) setResult({ key, item: data.item }); })
      .catch((error) => {
        if (!alive) return;
        setResult({ key, error: error?.status === 404 ? 'This record is not part of this project.' : 'Could not load this record. Please try again.' });
      });
    return () => { alive = false; };
  }, [key, projectId, target?.type, target?.id]);

  if (!target) return null;
  const item = result?.key === key ? result.item : null;
  const error = result?.key === key ? result.error : null;
  const busy = Boolean(item && actions.busyKey === item.key);
  const returned = returnedLine(item);
  const sentBack = sentBackLine(item);
  const routable = item && ['purchase_request', 'payroll'].includes(item.type);
  const editable = item && (item.can_edit || item.can_delete || item.can_cancel || item.can_attach_receipt || item.can_enter_check
    || item.can_route || item.can_issue_check || item.can_back_to_draft || item.can_undo_step || item.can_set_numbers);
  const starting = item?.workflow_status === 'draft';

  const footer = editable ? (
    <>
      {item.can_delete && (
        <button type="button" className="program-btn danger" disabled={busy} onClick={() => actions.remove(item)}>Delete</button>
      )}
      {item.can_cancel && (
        <button type="button" className="program-btn danger" disabled={busy} onClick={() => actions.cancel(item)}>{item.type === 'payroll' ? 'Cancel payroll' : 'Cancel request'}</button>
      )}
      {item.can_set_numbers && (
        <button type="button" className="program-btn" disabled={busy} onClick={() => actions.setNumbers(item)}>PR / SAI / ALOBS</button>
      )}
      {item.can_undo_step && (
        <button type="button" className="program-btn" disabled={busy} onClick={() => actions.undoStep(item)}>Undo last office</button>
      )}
      {item.can_back_to_draft && (
        <button type="button" className="program-btn" disabled={busy} onClick={() => actions.backToDraft(item)}>Send back to draft</button>
      )}
      {item.can_route && (
        <button type="button" className={`program-btn${starting ? '' : ' primary'}`} disabled={busy} onClick={() => actions.route(item)}>
          {starting ? `Start routing (${item.routing?.next_office_label ?? 'first office'})` : `Record ${item.routing?.next_office_label ?? 'next office'}`}
        </button>
      )}
      {item.can_issue_check && (
        <button type="button" className="program-btn primary" disabled={busy} onClick={() => actions.issueCheck(item)}>Enter check</button>
      )}
      {/* An older expense submitted or approved before routing: its check makes it spent. */}
      {item.can_enter_check && (
        <button type="button" className="program-btn primary" disabled={busy} onClick={() => actions.enterExpenseCheck(item)}>Enter check</button>
      )}
      {item.can_attach_receipt && (
        <button type="button" className="program-btn primary" disabled={busy} onClick={() => actions.upload(item, { types: ['receipt'], title: 'Upload missing receipt' })}>
          Upload receipt
        </button>
      )}
      {item.can_edit && (
        <button type="button" className={`program-btn${item.can_route ? '' : ' primary'}`} disabled={busy} onClick={() => actions.edit(item)}>
          {item.workflow_status === 'returned' ? 'Edit and resubmit' : (item.type === 'payroll' ? 'Open payroll' : 'Edit')}
        </button>
      )}
    </>
  ) : null;

  return (
    <DetailModal
      titleId="ra-panel-title"
      title={item?.title ?? 'Loading…'}
      eyebrow={item ? `${item.type_label} · ${item.reference}` : 'Record'}
      icon={TYPE_ICON[item?.type ?? target.type] ?? '▤'}
      chips={item && (
        <StagePill status={item.workflow_status} type={['purchase_request', 'expense'].includes(item.type) ? item.type : null} fulfilment={item.fulfilment} />
      )}
      amount={item?.amount ?? null}
      hint={!editable ? '' : returned ? 'Fix what was returned, then resubmit.' : routable
        ? 'Record each office the day it receives the printed form, in order.'
        : item?.can_enter_check ? 'Recorded before document routing: enter the check when the Cashier issues it.' : ''}
      actions={footer}
      onClose={onClose}
    >
      {error && <div className="program-banner error" role="alert">{error}</div>}
      {!item && !error && <p className="ld-muted" aria-busy="true">Loading…</p>}

      {item && (
        <>
          <dl className="ld-fields">
            <div><dt>Prepared by</dt><dd>{preparedByText(item)}</dd></div>
            {/* Purchase requests and payroll are never submitted: show when routing started, if it has. */}
            {!routable && <div><dt>Submitted</dt><dd>{formatDateTime(item.submitted_at)}</dd></div>}
            {routable && item.routing?.routed_at && <div><dt>Routing started</dt><dd>{formatDateTime(item.routing.routed_at)}</dd></div>}
            {item.fields.map((field) => (
              <div key={field.label}><dt>{field.label}</dt><dd>{fieldValue(field)}</dd></div>
            ))}
          </dl>
          {returned
            ? <DetailNote label="Returned" tone="risk">{returned}</DetailNote>
            : sentBack
              ? <DetailNote label="Sent back" tone="risk">{sentBack} {item.next_step}</DetailNote>
              : item.next_step && <p className="ld-waiting"><span aria-hidden="true">◷</span> {item.next_step}</p>}

          {routable && item.routing && <RoutingTimeline routing={item.routing} />}

          {Array.isArray(item.pr_items) && (
            <PurchaseRequestItemsTable items={item.pr_items} total={item.pr_total} showStatus={['endorsed', 'fulfilled', 'cancelled', 'paid'].includes(item.workflow_status)} />
          )}
          {item.type === 'purchase_request' && (
            <div className="ld-panel-actions pr-download">
              <PurchaseRequestDownload requestId={item.id} reference={item.reference} fixed align="start" />
            </div>
          )}

          <h3 className="ld-panel-sub">Documents</h3>
          <DocumentList key={`${item.key}#${refreshKey}`} type={item.type} id={item.id} />
        </>
      )}
    </DetailModal>
  );
}
