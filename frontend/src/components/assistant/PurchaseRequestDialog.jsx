import { useEffect, useState } from 'react';
import FileField from '../FileField';
import { FieldError, FormLabel, RequiredNote } from '../FormField';
import ErrorSummary from '../ErrorSummary';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import { ENDPOINTS } from '../../api/endpoints';
import { apiWrite } from '../../api/http';
import { errorText, fetchDocuments, fieldErrors } from '../../api/leader';
import { uploadDocument } from '../../api/assistant';
import { useAuth } from '../../context/AuthContext';
import { useApiData } from '../../lib/useApiData';
import { peso } from '../money';
import MoneyInput from '../MoneyInput';
import { NoReleaseHint } from '../ReleasedFunds';
import { noFundsReleased } from '../../lib/releasedFunds';
import { COUNTERPART, FUNDER, effectiveSource, hasCounterpart, sourceName } from '../../lib/fundingSource';
import { forNewRequest, newRequestHint } from '../../lib/routing';
import {
  UNITS, emptyItem, itemCost, itemErrors, itemsPayload, itemsToForm, itemsTotal, purchaseRequestLineItems, totalsByLine,
} from '../../lib/purchaseRequestItems';

const SUPPORTING = ['quotation', 'invoice'];
const TYPE_LABEL = { quotation: 'Quotation', invoice: 'Invoice', other: 'Other' };
// Item fields in form order: [error key, control id part, label].
const ITEM_FIELDS = [
  ['lib_category_id', 'line', 'Line item'],
  ['description', 'desc', 'Description'],
  ['quantity', 'qty', 'Quantity'],
  ['unit', 'unit', 'Unit'],
  ['unit_cost', 'cost', 'Est. unit cost (₱)'],
];

function toForm(values) {
  return {
    purpose: values?.purpose == null ? '' : String(values.purpose),
    supplier: values?.supplier == null ? '' : String(values.supplier),
    funding_source: values?.funding_source || FUNDER,
    items: itemsToForm(values?.items),
  };
}

function payload(form, before = null) {
  const value = {
    purpose: form.purpose.trim(),
    supplier: form.supplier.trim() || null,
    funding_source: form.funding_source || FUNDER,
    items: itemsPayload(form.items),
  };
  if (!before) return value;
  const old = payload(before);
  return Object.fromEntries(Object.entries(value).filter(([key, v]) => JSON.stringify(v) !== JSON.stringify(old[key])));
}

/**
 * Create a purchase request, or edit a draft / returned one (`request` with
 * `edit` values), as MSU's Purchase Request form: purpose, supplier, funding
 * source and one or more items, each charged to its own line item
 * (MOOE only: Personal Services are paid through Payroll). Estimated
 * cost = quantity x unit cost, read-only; the total shows live. Save as
 * draft, or save + attach the quotation ready for routing. Nothing is
 * submitted for review: the Research Assistant prints it and records each
 * office (routing needs a quotation or invoice; the server checks it and
 * each line item's balance when routing starts). Each line item shows what
 * a new request may still use: what is available less what is in routing.
 * If a step fails, "Try again" resumes from that step; a new draft is kept
 * unless "Discard draft" is chosen.
 */
export default function PurchaseRequestDialog({ projectId, request = null, onClose, onDone }) {
  const editing = Boolean(request);
  const { user } = useAuth();
  const balancing = useApiData(ENDPOINTS.balancing(projectId));
  // MOOE only: Personal Services go through Payroll (the server refuses PS too).
  const lineItems = purchaseRequestLineItems(balancing.data?.line_items ?? []);
  const labels = balancing.data?.labels;
  // Nothing released yet: a draft can be saved, routing waits for the first release (the server decides).
  const noRelease = noFundsReleased(balancing.data?.releases);
  // What a new request may use on a line item: available less what is in routing.
  const forNew = (line) => forNewRequest(line, effectiveSource(line, form.funding_source));
  const [form, setForm] = useState(editing ? toForm(request.edit) : toForm(null));
  const [file, setFile] = useState(null);
  const [fileType, setFileType] = useState('quotation');
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [saved, setSaved] = useState(editing ? { id: request.id, patched: false, removed: [], uploaded: false } : null);
  const [documents, setDocuments] = useState(null);
  const [toRemove, setToRemove] = useState([]);

  useEffect(() => {
    if (!editing) return undefined;
    let alive = true;
    fetchDocuments('purchase_request', request.id)
      .then((data) => { if (alive) setDocuments(Array.isArray(data?.documents) ? data.documents : []); })
      .catch(() => { if (alive) setDocuments([]); });
    return () => { alive = false; };
  }, [editing, request?.id]);

  const keptSupporting = (documents ?? []).filter((doc) => SUPPORTING.includes(doc.document_type) && !toRemove.includes(doc.id));
  const set = (key) => (event) => setForm({ ...form, [key]: event.target.value });
  const setItem = (index, key) => (event) => {
    const items = form.items.map((item, i) => (i === index ? { ...item, [key]: event.target.value } : item));
    setForm({ ...form, items });
  };
  const addItem = () => setForm({ ...form, items: [...form.items, emptyItem()] });
  const removeItem = (index) => {
    setForm({ ...form, items: form.items.filter((_, i) => i !== index) });
    problems.fail({}); // server errors are tied to the old item numbers
  };

  const total = itemsTotal(form.items);
  const byLine = totalsByLine(form.items);
  const chosenLines = lineItems.filter((item) => byLine[String(item.id)] !== undefined);
  const fundedByShown = chosenLines.some((item) => hasCounterpart(item));
  // Line items whose items add up to more than a new request may use (the server checks too).
  const overBudget = chosenLines
    .map((item) => ({ item, amount: byLine[String(item.id)], ...forNew(item) }))
    .filter((row) => row.amount > row.available);

  const itemValues = Object.fromEntries(form.items.flatMap((item, index) => Object.entries(item).map(([key, value]) => [`items.${index}.${key}`, value])));
  const problems = useSubmitErrors({ ...form, ...itemValues, description: form.purpose, file, documents: file }, validate);
  const { errors } = problems;
  const purposeError = errors.description || errors.purpose;
  const errorLines = errorList([
    ['description', 'ra-pr-purpose', 'Purpose / remarks'],
    ['purpose', 'ra-pr-purpose', 'Purpose / remarks'],
    ['supplier', 'ra-pr-supplier', 'Supplier / payee'],
    ...(fundedByShown ? [['funding_source', `ra-pr-source-${form.funding_source}`, 'Funded by']] : []),
    ...form.items.flatMap((_, index) => ITEM_FIELDS.map(([key, part, label]) => [`items.${index}.${key}`, `ra-pr-${part}-${index}`, `Item ${index + 1}: ${label}`])),
    ['items', 'ra-pr-line-0', 'Items'],
    ['file', 'ra-pr-file', 'Quotation or invoice'],
    ['documents', 'ra-pr-file', 'Quotation or invoice'],
  ], errors);

  function validate(submitting) {
    const next = {};
    if (!form.purpose.trim()) next.description = 'Enter the purpose of this request.';
    if (form.supplier.trim().length > 255) next.supplier = 'Use at most 255 characters.';
    if (form.items.length === 0) next.items = 'Add at least one item.';
    itemErrors(form.items).forEach((rowErrors, index) => {
      for (const [key, message] of Object.entries(rowErrors)) next[`items.${index}.${key}`] = message;
    });
    const hasSupporting = (file && SUPPORTING.includes(fileType)) || (saved?.uploaded && SUPPORTING.includes(fileType)) || keptSupporting.length > 0;
    if (submitting && !hasSupporting) next.file = 'Attach a quotation or invoice before routing.';
    return next;
  }

  async function run(submitting) {
    if (busy || !problems.check(submitting)) return;

    setBusy(true);
    let step = saved;
    try {
      if (!step) {
        const data = await apiWrite('post', ENDPOINTS.purchaseRequests(projectId), payload(form));
        step = { id: data.purchase_request.id, reference: data.purchase_request.reference, patched: true, removed: [], uploaded: false };
        setSaved(step);
      }
      if (editing && !step.patched) {
        const changes = payload(form, toForm(request.edit));
        if (Object.keys(changes).length > 0) await apiWrite('patch', ENDPOINTS.purchaseRequest(step.id), changes);
        step = { ...step, patched: true };
        setSaved(step);
      }
      for (const id of toRemove.filter((docId) => !step.removed.includes(docId))) {
        await apiWrite('delete', ENDPOINTS.document(id));
        step = { ...step, removed: [...step.removed, id] };
        setSaved(step);
      }
      if (file && !step.uploaded) {
        await uploadDocument('purchase_request', step.id, file, fileType);
        step = { ...step, uploaded: true };
        setSaved(step);
      }
      const count = form.items.length;
      // "PR-2026-004 “Reagents” (2 items, ₱1,500.00)": the reference the server gave it.
      const reference = step.reference ?? request?.reference ?? null;
      const what = `${reference ? `${reference} ` : ''}“${form.purpose.trim()}” (${count} ${count === 1 ? 'item' : 'items'}, ${peso(total)})`;
      if (!submitting) {
        onDone?.(editing ? `Saved your changes to ${what}.` : `Saved ${what} as a draft.`);
        return;
      }
      // Nothing is submitted: the form is printed and carried to the offices.
      onDone?.(`Saved ${what}, ready for routing. Print it, then open it and record the first office when you hand it over.`);
    } catch (error) {
      const message = errorText(error, 'Could not save. Please try again.');
      problems.fail(fieldErrors(error), !editing && step
        ? `${message} The request is saved as a draft: “Try again” continues from here, “Discard draft” deletes it.`
        : `${message}${step ? ' “Try again” continues from here.' : ''}`);
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    if (busy || !saved || editing) return;
    setBusy(true);
    try {
      await apiWrite('delete', ENDPOINTS.purchaseRequest(saved.id));
      onClose();
    } catch (error) {
      problems.fail({}, errorText(error, 'Could not discard the draft. Please try again.'));
      setBusy(false);
    }
  }

  const close = () => { if (!busy) onClose(); };
  const locked = busy || (editing ? Boolean(saved?.patched) : Boolean(saved));
  const discardable = !editing && Boolean(saved);
  const retrying = editing ? Boolean(saved?.patched) : Boolean(saved);
  const returned = editing && request.workflow_status === 'returned';

  return (
    <div className="program-modal-overlay" role="presentation" onClick={close}>
      <form
        className="program-modal wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ra-pr-title"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => { event.preventDefault(); run(true); }}
        noValidate
      >
        <div className="program-modal-head">
          <div>
            <div className="program-modal-title" id="ra-pr-title">{editing ? `Edit purchase request${request.reference ? ` ${request.reference}` : ''}` : 'New purchase request'}</div>
            <div className="program-card-sub">Print it and route it: Office of the President, OVCRED, Budget, Accounting, then the Cashier.</div>
          </div>
          <button type="button" className="program-icon-btn" onClick={close} aria-label="Close" disabled={busy}>×</button>
        </div>
        <RequiredNote />

        {returned && request.return_reason && (
          <div className="program-banner error ld-return-banner" role="note">
            <b>Returned{request.returned_by?.name ? ` by ${request.returned_by.name}` : ''}:</b> “{request.return_reason}”
          </div>
        )}
        {balancing.status === 'error' && (
          <div className="program-banner error" role="alert">
            Could not load the line items. <button type="button" className="program-btn sm" onClick={balancing.retry}>Try again</button>
          </div>
        )}

        <div className="program-form-grid">
          <div className="program-field full">
            <FormLabel htmlFor="ra-pr-purpose" required>Purpose / remarks</FormLabel>
            <input id="ra-pr-purpose" className="program-input" autoComplete="off" maxLength={500} value={form.purpose} onChange={set('purpose')} disabled={locked} {...invalidProps('ra-pr-purpose', purposeError)} />
            <FieldError id="ra-pr-purpose" message={purposeError} />
          </div>
          <div className="program-field full">
            <FormLabel htmlFor="ra-pr-supplier" optional>Supplier / payee</FormLabel>
            <input id="ra-pr-supplier" className="program-input" autoComplete="off" maxLength={255} value={form.supplier} onChange={set('supplier')} disabled={locked} {...invalidProps('ra-pr-supplier', errors.supplier)} />
            <div className="ld-hint">Fills the payee when an expense is linked to this request.</div>
            <FieldError id="ra-pr-supplier" message={errors.supplier} />
          </div>
          {fundedByShown && (
            <fieldset className="program-field full ld-funded-by">
              <legend className="program-label">Funded by</legend>
              {[FUNDER, COUNTERPART].map((value) => (
                <label key={value} className="ld-radio">
                  <input id={`ra-pr-source-${value}`} {...invalidProps('ra-pr-source', errors.funding_source)} type="radio" name="ra-pr-source" value={value} checked={form.funding_source === value}
                    onChange={() => setForm({ ...form, funding_source: value })} disabled={locked} />
                  <span>{sourceName(value, labels)}</span>
                </label>
              ))}
              <div className="ld-hint">Items on a line item without a counterpart are charged to the funder.</div>
              <FieldError id="ra-pr-source" message={errors.funding_source} />
            </fieldset>
          )}

          <div className="program-field full">
            <span className="program-label" id="ra-pr-items-label">Items</span>
            <ol className="pr-item-list" aria-labelledby="ra-pr-items-label">
              {form.items.map((item, index) => {
                const id = (key) => `ra-pr-${key}-${index}`;
                const message = (key) => errors[`items.${index}.${key}`];
                const e = (part, key) => <FieldError id={id(part)} message={message(key)} />;
                const a11y = (part, key) => invalidProps(id(part), message(key));
                // An error on the items as a whole marks their line items.
                const lineA11y = errors.items && !message('lib_category_id') ? invalidProps('ra-pr-items', errors.items) : a11y('line', 'lib_category_id');
                return (
                  <li key={index}>
                    <fieldset className="pr-item">
                      <legend>Item {index + 1}</legend>
                      <div className="pr-item-grid">
                        <div className="program-field full">
                          <FormLabel htmlFor={id('line')} required>Line item</FormLabel>
                          <select id={id('line')} className="program-select" value={item.lib_category_id} onChange={setItem(index, 'lib_category_id')} disabled={locked || balancing.status !== 'ready'} {...lineA11y}>
                            <option value="">{balancing.status === 'ready' ? 'Choose a line item' : 'Loading…'}</option>
                            {lineItems.map((line) => (
                              <option key={line.id} value={line.id}>{line.type} · {line.name} — {peso(forNew(line).available)} available</option>
                            ))}
                          </select>
                          {(() => {
                            const chosen = lineItems.find((line) => String(line.id) === String(item.lib_category_id));
                            if (!chosen) return null;
                            const room = forNew(chosen);
                            return <div className="ld-hint">{newRequestHint(room.available, room.inRouting)}</div>;
                          })()}
                          {e('line', 'lib_category_id')}
                        </div>
                        <div className="program-field full">
                          <FormLabel htmlFor={id('desc')} required>Description</FormLabel>
                          <input id={id('desc')} className="program-input" autoComplete="off" maxLength={500} value={item.description} onChange={setItem(index, 'description')} disabled={locked} {...a11y('desc', 'description')} />
                          {e('desc', 'description')}
                        </div>
                        <div className="program-field">
                          <FormLabel htmlFor={id('qty')} required>Quantity</FormLabel>
                          <input id={id('qty')} className="program-input" autoComplete="off" type="number" min="1" step="1" value={item.quantity} onChange={setItem(index, 'quantity')} disabled={locked} {...a11y('qty', 'quantity')} />
                          {e('qty', 'quantity')}
                        </div>
                        <div className="program-field">
                          <FormLabel htmlFor={id('unit')} required>Unit</FormLabel>
                          <select id={id('unit')} className="program-select" value={item.unit} onChange={setItem(index, 'unit')} disabled={locked} {...a11y('unit', 'unit')}>
                            {UNITS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                          </select>
                          {e('unit', 'unit')}
                        </div>
                        <div className="program-field">
                          <FormLabel htmlFor={id('cost')} required>Est. unit cost (₱)</FormLabel>
                          <MoneyInput id={id('cost')} value={item.unit_cost} onChange={setItem(index, 'unit_cost')} disabled={locked} {...a11y('cost', 'unit_cost')} />
                          {e('cost', 'unit_cost')}
                        </div>
                        <div className="program-field pr-item-cost">
                          <span className="program-label" id={id('est-label')}>Est. cost</span>
                          <output aria-labelledby={id('est-label')}>{peso(itemCost(item))}</output>
                        </div>
                      </div>
                      {form.items.length > 1 && (
                        <div className="pr-item-foot">
                          <button type="button" className="program-btn" onClick={() => removeItem(index)} disabled={locked} aria-label={`Remove item ${index + 1}`}>Remove item</button>
                        </div>
                      )}
                    </fieldset>
                  </li>
                );
              })}
            </ol>
            <div className="pr-items-total">
              <button type="button" className="program-btn" onClick={addItem} disabled={locked || form.items.length >= 100}>+ Add item</button>
              <div>
                <span className="program-label" id="ra-pr-total-label">Total </span>
                <output aria-labelledby="ra-pr-total-label" aria-live="polite">{peso(total)}</output>
              </div>
            </div>
            {overBudget.map(({ item, amount, available, inRouting }) => (
              <div key={item.id} className="ld-hint is-risk" role="status">
                ⚠ Items on {item.name} total {peso(amount)}, more than the {peso(available)} a new request can use{inRouting > 0 ? ` (${peso(inRouting)} is in routing)` : ''}.
              </div>
            ))}
            <FieldError id="ra-pr-items" message={errors.items} />
          </div>

          {editing && (
            <div className="program-field full">
              <span className="program-label">Attached documents</span>
              {documents === null ? (
                <p className="ld-muted" aria-busy="true">Loading documents…</p>
              ) : documents.length === 0 ? (
                <p className="ld-muted">No documents attached.</p>
              ) : (
                <ul className="ld-doc-list">
                  {documents.map((doc) => {
                    const removing = toRemove.includes(doc.id);
                    const mine = Number(doc.uploaded_by?.id) === Number(user?.id);
                    return (
                      <li key={doc.id} className="ld-doc">
                        <div className="ld-doc-main">
                          <b className={removing ? 'ld-struck' : ''}>{doc.file_name}</b>
                          <span>{TYPE_LABEL[doc.document_type] ?? doc.document_type}{removing ? ' · will be removed' : ''}</span>
                        </div>
                        {mine && !saved?.removed.includes(doc.id) && (
                          <div className="ld-doc-actions">
                            <button type="button" className="program-btn sm" disabled={busy}
                              onClick={() => setToRemove(removing ? toRemove.filter((docId) => docId !== doc.id) : [...toRemove, doc.id])}>
                              {removing ? 'Keep' : 'Remove'}
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          <div className="program-field">
            <FormLabel htmlFor="ra-pr-filetype">Document type</FormLabel>
            <select id="ra-pr-filetype" className="program-select" value={fileType} onChange={(event) => setFileType(event.target.value)} disabled={busy || saved?.uploaded}>
              {Object.entries(TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          <div className="program-field">
            <FileField
              id="ra-pr-file"
              label="Quotation or invoice"
              required={!(editing && keptSupporting.length > 0)}
              optional={editing && keptSupporting.length > 0}
              note={editing && keptSupporting.length > 0 ? 'One is already kept.' : 'Needed to route it; a draft can be saved without it.'}
              disabled={busy || saved?.uploaded}
              error={errors.file || errors.documents}
              onPreparing={setPreparing}
              onChange={(prepared, problem) => {
                setFile(prepared);
                problems.note('file', problem);
              }}
            />
            {saved?.uploaded && <div className="ld-hint">Document attached.</div>}
          </div>
        </div>

        <ErrorSummary errors={errorLines} message={problems.message} attempt={problems.attempt} busy={busy} />
        <div className="program-modal-actions">
          {discardable ? (
            <button type="button" className="program-btn danger" onClick={discard} disabled={busy}>Discard draft</button>
          ) : (
            <button type="button" className="program-btn" onClick={close} disabled={busy}>Cancel</button>
          )}
          <button type="button" className="program-btn" onClick={() => run(false)} disabled={busy || preparing || (editing && documents === null)}>
            {editing ? 'Save changes' : saved ? 'Save draft' : 'Save as draft'}
          </button>
          <button type="submit" className="program-btn primary" disabled={busy || preparing || (editing && documents === null)}>
            {busy ? 'Saving…' : retrying ? 'Try again' : 'Save, ready for routing'}
          </button>
        </div>
        <NoReleaseHint show={noRelease} />
      </form>
    </div>
  );
}
