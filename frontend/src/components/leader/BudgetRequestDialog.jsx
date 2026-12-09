import { useEffect, useState } from 'react';
import FileField from '../FileField';
import { FieldError, FormLabel, RequiredMark, RequiredNote } from '../FormField';
import ErrorSummary from '../ErrorSummary';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import { ENDPOINTS } from '../../api/endpoints';
import { errorText, fetchDocuments, fieldErrors, resubmitBudgetRequest, submitBudgetRequest } from '../../api/leader';
import { useAuth } from '../../context/AuthContext';
import { useApiData } from '../../lib/useApiData';
import {
  LIQUIDATION_RELEASE_REQUIRED, documentsAfter, fundReleaseOptions, initialForm, liquidationAmountError, liquidationAmountHint, liquidationReleaseOptions,
  liquidationTakenText, pendingTrancheIds, releaseBlockText, releaseField, requestFields,
} from '../../lib/budgetRequestForm';
import { peso } from '../money';
import { formatDate } from '../../lib/datetime';
import { requestFormWarning } from '../../lib/releasePlan';
import { COUNTERPART, FUNDER, effectiveSource, hasCounterpart, sourceAvailable, sourceName } from '../../lib/fundingSource';
import MoneyInput from '../MoneyInput';
import { moneyNumber, parseMoney } from '../../lib/moneyInput';

const TYPES = [
  ['fund_release', 'Fund release'],
  ['realignment', 'Realignment'],
  ['liquidation', 'Liquidation'],
];

/**
 * Submit a budget request to the Program Leader
 * (POST /api/projects/:id/budget-requests), or "Edit and resubmit" a
 * returned one (`request`, a row with `edit` values;
 * POST /api/budget-requests/:id/resubmit). Fund release picks an unreleased
 * release ("Release 2"; API fields say tranche); realignment moves money between line items and may not exceed
 * the source's available amount (balancing query; the server checks too);
 * liquidation names a released release with no pending or approved
 * liquidation (its own release stays selectable on a resubmit), for at most
 * that release's amount, and needs at least one document; with nothing
 * released it cannot be sent. Any type may carry supporting
 * documents (e.g. a work plan). On a resubmit the type stays, and the
 * maker's existing documents can be kept or removed.
 */
export default function BudgetRequestDialog({ projectId, initial = {}, request = null, requests = [], onClose, onSaved }) {
  const editing = Boolean(request?.edit);
  const { user } = useAuth();
  const tranches = useApiData(ENDPOINTS.projectTranches(projectId));
  const balancing = useApiData(ENDPOINTS.balancing(projectId));
  const [form, setForm] = useState(() => initialForm(editing ? request.edit : null, initial));
  const [files, setFiles] = useState([]);
  const [documents, setDocuments] = useState(editing ? null : []); // edit: the request's current documents
  const [toRemove, setToRemove] = useState([]);
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const { type, trancheId, fromId, toId, amount, title, justification } = form;
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));

  useEffect(() => {
    if (!editing) return undefined;
    let alive = true;
    fetchDocuments('approval', request.id)
      .then((data) => { if (alive) setDocuments(Array.isArray(data?.documents) ? data.documents : []); })
      .catch(() => { if (alive) setDocuments([]); });
    return () => { alive = false; };
  }, [editing, request?.id]);

  const pendingTranches = pendingTrancheIds(requests, editing ? request.id : null);
  const releases = releaseField(tranches.data?.items, { loading: tranches.status === 'loading', failed: tranches.status === 'error' });
  const { unreleased } = releases;
  // Fund release waits for scheduled releases; liquidation for a released one.
  const releaseBlock = releaseBlockText(type, releases);
  const blockedByReleases = releaseBlock !== null;
  // Liquidation: released releases only; one with a pending or approved
  // liquidation is disabled, except the release of the request being edited.
  const liquidationOptions = liquidationReleaseOptions(tranches.data?.items, editing ? request.edit.project_tranche_id : null);
  const liquidationRelease = type === 'liquidation' ? liquidationOptions.find((t) => String(t.id) === trancheId) ?? null : null;
  const overRelease = liquidationAmountError(amount, liquidationRelease);
  // A reminder, not a block: an earlier released release has no approved liquidation.
  const liquidationWarning = requestFormWarning(type, tranches.data?.summary);
  const lineItems = balancing.data?.line_items ?? [];
  const source = lineItems.find((item) => String(item.id) === fromId);
  const labels = balancing.data?.labels;
  const moneySource = effectiveSource(source, form.fundingSource);
  // Money moves within one source: its available amount is the limit.
  const available = source ? sourceAvailable(source, moneySource) : null;
  const overAvailable = type === 'realignment' && available != null && moneyNumber(amount) > available;
  const documentCount = documentsAfter(documents, toRemove, files);
  const filesLabel = editing ? 'Add supporting documents' : 'Supporting documents';
  const problems = useSubmitErrors({
    project_tranche_id: trancheId, from_lib_category_id: fromId, to_lib_category_id: toId, funding_source: form.fundingSource,
    amount, title, justification, files, documents: toRemove,
  }, validate);
  const { errors } = problems;
  const errorLines = errorList([
    ...(type === 'fund_release' ? [['project_tranche_id', 'ld-tranche', 'Release']] : []),
    ...(type === 'realignment' ? [
      ['from_lib_category_id', 'ld-from', 'From line item'],
      ...(hasCounterpart(source) ? [['funding_source', `ld-realign-source-${moneySource}`, 'Move money of']] : []),
      ['to_lib_category_id', 'ld-to', 'To line item'],
      ['amount', 'ld-amount', 'Amount (₱)'],
    ] : []),
    ...(type === 'liquidation' ? [
      ['title', 'ld-liq-title', 'Title'],
      ['amount', 'ld-liq-amount', 'Amount liquidated (₱)'],
      ['project_tranche_id', 'ld-liq-tranche', 'Release'],
    ] : []),
    ['files', 'ld-request-files', filesLabel],
    ['documents', 'ld-request-files', filesLabel],
    ['justification', 'ld-justification', 'Justification'],
  ], errors);

  function validate() {
    const next = {};
    if (!justification.trim()) next.justification = 'A justification is required.';
    if (type === 'fund_release' && !trancheId) next.project_tranche_id = 'Choose the release to request.';
    if (type === 'realignment') {
      if (!fromId || !toId) next.from_lib_category_id = 'Choose both line items.';
      else if (fromId === toId) next.to_lib_category_id = 'The source and destination line items must be different.';
      if (parseMoney(amount).error) next.amount = parseMoney(amount).error;
      else if (!(moneyNumber(amount) > 0)) next.amount = 'Enter an amount greater than zero.';
      else if (overAvailable) next.amount = `The source line item has only ${peso(available)} available.`;
    }
    if (type === 'liquidation') {
      if (parseMoney(amount).error) next.amount = parseMoney(amount).error;
      else if (!(moneyNumber(amount) > 0)) next.amount = 'Enter the amount liquidated.';
      else if (overRelease) next.amount = overRelease;
      if (documentCount === 0) next.files = 'Attach at least one supporting document.';
      if (!trancheId) next.project_tranche_id = LIQUIDATION_RELEASE_REQUIRED;
      else if (liquidationRelease?.disabled) next.project_tranche_id = liquidationTakenText(liquidationRelease);
    }
    return next;
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || !problems.check()) return;

    const fields = requestFields(form);
    setBusy(true);
    try {
      const data = editing
        ? await resubmitBudgetRequest(request.id, fields, files, toRemove)
        : await submitBudgetRequest(projectId, { type, ...fields }, files);
      onSaved?.(data?.budget_request);
    } catch (error) {
      const server = fieldErrors(error);
      const mapped = Object.fromEntries(Object.entries(server).map(([key, message]) => [
        key.startsWith('files') ? 'files' : key.startsWith('remove_document_ids') ? 'documents' : key,
        message,
      ]));
      problems.fail(mapped, errorText(error, editing ? 'Could not resubmit the request. Please try again.' : 'Could not send the request. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  // Too much is said while typing, before any submit (the send button is off).
  const moveAmountError = errors.amount || (overAvailable ? `More than the ${peso(available)} available.` : '');
  const liquidationError = errors.amount || overRelease;
  const loadingOptions = tranches.status === 'loading' || balancing.status === 'loading';
  const optionsFailed = tranches.status === 'error' || balancing.status === 'error';
  const typeLabel = TYPES.find(([value]) => value === type)?.[1] ?? type;

  return (
    <div className="program-modal-overlay" role="presentation" onClick={() => { if (!busy) onClose(); }}>
      <form
        className="program-modal wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ld-request-title"
        onClick={(event) => event.stopPropagation()}
        onSubmit={submit}
        noValidate
      >
        <div className="program-modal-head">
          <div>
            <div className="program-modal-title" id="ld-request-title">{editing ? 'Edit and resubmit' : 'Submit budget request'}</div>
            <div className="program-card-sub">
              {editing ? 'Goes back to the Program Leader for a decision.' : 'Sent to the Program Leader for a decision.'}
            </div>
          </div>
          <button type="button" className="program-icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>×</button>
        </div>
        <RequiredNote />

        {editing && request.review_notes && (
          <div className="program-banner error ld-return-banner" role="note">
            <b>Returned{request.reviewed_by ? ` by ${request.reviewed_by}` : ''}:</b> “{request.review_notes}”
          </div>
        )}
        {optionsFailed && (
          <div className="program-banner error" role="alert">
            Could not load the releases or line items.{' '}
            <button type="button" className="program-btn sm" onClick={() => { tranches.retry(); balancing.retry(); }}>Try again</button>
          </div>
        )}

        {editing ? (
          <div className="program-field">
            <span className="program-label">Type</span>
            <p className="ld-muted">{typeLabel} (the type stays the same; send a new request for another type)</p>
          </div>
        ) : (
          <fieldset className="ld-type-choice" disabled={busy}>
            <legend>Type<RequiredMark /></legend>
            {TYPES.map(([value, label]) => (
              <label key={value} className={type === value ? 'is-on' : ''}>
                <input type="radio" name="ld-request-type" value={value} checked={type === value} onChange={() => { setForm((current) => ({ ...current, type: value })); problems.reset(); }} />
                {label}
              </label>
            ))}
          </fieldset>
        )}

        {type === 'fund_release' && (
          <div className="program-field">
            <FormLabel htmlFor="ld-tranche" required>Release</FormLabel>
            <select id="ld-tranche" className="program-select" value={trancheId} onChange={set('trancheId')} disabled={busy || loadingOptions || releases.state === 'none'} {...invalidProps('ld-tranche', errors.project_tranche_id)}>
              <option value="">{loadingOptions ? 'Loading…' : releases.placeholder}</option>
              {/* Releases go out in order: only the next unreleased one can be chosen. */}
              {fundReleaseOptions(unreleased).map((t) => (
                <option key={t.id} value={t.id} disabled={!t.isNext || pendingTranches.has(String(t.id))}>
                  {t.name} · {peso(t.amount)} · planned {formatDate(t.planned_release_date)}
                  {t.afterText}
                  {t.isNext && pendingTranches.has(String(t.id)) ? ' (request pending)' : ''}
                </option>
              ))}
            </select>
            <FieldError id="ld-tranche" message={errors.project_tranche_id} />
            {liquidationWarning && (
              <p className="ld-waiting" role="status"><span aria-hidden="true">⚠</span> {liquidationWarning}</p>
            )}
          </div>
        )}

        {type === 'realignment' && (
          <div className="program-form-grid ld-grid-3">
            <div className="program-field">
              <FormLabel htmlFor="ld-from" required>From line item</FormLabel>
              <select
                id="ld-from"
                className="program-select"
                value={fromId}
                onChange={(event) => {
                  const value = event.target.value;
                  const item = lineItems.find((row) => String(row.id) === value);
                  setForm((current) => ({ ...current, fromId: value, fundingSource: effectiveSource(item, current.fundingSource) }));
                }}
                disabled={busy || loadingOptions}
                {...invalidProps('ld-from', errors.from_lib_category_id)}
              >
                <option value="">Choose</option>
                {lineItems.map((item) => <option key={item.id} value={item.id}>{item.type} · {item.name}</option>)}
              </select>
              {source && (
                <div className={`ld-hint${available <= 0 ? ' is-risk' : ''}`}>
                  Available{hasCounterpart(source) ? ` (${sourceName(moneySource, labels)})` : ''}: <b>{peso(available)}</b>
                </div>
              )}
              <FieldError id="ld-from" message={errors.from_lib_category_id} />
            </div>
            {hasCounterpart(source) && (
              <fieldset className="program-field full ld-funded-by">
                <legend className="program-label">Move money of</legend>
                {[FUNDER, COUNTERPART].map((value) => (
                  <label key={value} className="ld-radio">
                    <input
                      id={`ld-realign-source-${value}`}
                      {...invalidProps('ld-realign-source', errors.funding_source)}
                      type="radio"
                      name="ld-realign-source"
                      value={value}
                      checked={moneySource === value}
                      onChange={() => setForm((current) => ({ ...current, fundingSource: value }))}
                      disabled={busy}
                    />
                    <span>{sourceName(value, labels)} — {peso(sourceAvailable(source, value))} available</span>
                  </label>
                ))}
                <div className="ld-hint">The amount moves to the same source of the destination line item.</div>
                <FieldError id="ld-realign-source" message={errors.funding_source} />
              </fieldset>
            )}
            <div className="program-field">
              <FormLabel htmlFor="ld-to" required>To line item</FormLabel>
              <select id="ld-to" className="program-select" value={toId} onChange={set('toId')} disabled={busy || loadingOptions} {...invalidProps('ld-to', errors.to_lib_category_id)}>
                <option value="">Choose</option>
                {lineItems.filter((item) => String(item.id) !== fromId).map((item) => (
                  <option key={item.id} value={item.id}>{item.type} · {item.name}</option>
                ))}
              </select>
              <FieldError id="ld-to" message={errors.to_lib_category_id} />
            </div>
            <div className="program-field">
              <FormLabel htmlFor="ld-amount" required>Amount (₱)</FormLabel>
              <MoneyInput
                id="ld-amount"
                value={amount}
                onChange={set('amount')}
                {...invalidProps('ld-amount', moveAmountError)}
                disabled={busy}
              />
              <FieldError id="ld-amount" message={moveAmountError} />
            </div>
          </div>
        )}

        {type === 'liquidation' && (
          <div className="program-form-grid">
            <div className="program-field">
              <FormLabel htmlFor="ld-liq-title" optional>Title</FormLabel>
              <input id="ld-liq-title" className="program-input" autoComplete="off" value={title} maxLength={255} onChange={set('title')} disabled={busy} {...invalidProps('ld-liq-title', errors.title)} />
              <FieldError id="ld-liq-title" message={errors.title} />
            </div>
            <div className="program-field">
              <FormLabel htmlFor="ld-liq-amount" required>Amount liquidated (₱)</FormLabel>
              <MoneyInput
                id="ld-liq-amount"
                value={amount}
                onChange={set('amount')}
                disabled={busy}
                {...invalidProps('ld-liq-amount', liquidationError, liquidationRelease ? 'ld-liq-amount-hint' : undefined)}
              />
              {liquidationRelease && (
                <div id="ld-liq-amount-hint" className="ld-hint">{liquidationAmountHint(liquidationRelease)}</div>
              )}
              <FieldError id="ld-liq-amount" message={liquidationError} />
            </div>
            <div className="program-field">
              <FormLabel htmlFor="ld-liq-tranche" required>Release</FormLabel>
              <select
                id="ld-liq-tranche"
                className="program-select"
                value={trancheId}
                onChange={set('trancheId')}
                disabled={busy || loadingOptions || blockedByReleases}
                aria-required="true"
                {...invalidProps('ld-liq-tranche', errors.project_tranche_id, releaseBlock ? 'ld-liq-release-block' : undefined)}
              >
                <option value="">{loadingOptions ? 'Loading…' : releaseBlock ? 'No released release' : 'Choose a release'}</option>
                {liquidationOptions.map((t) => (
                  <option key={t.id} value={t.id} disabled={t.disabled}>{t.name} · {peso(t.amount)}{t.suffix}</option>
                ))}
              </select>
              {releaseBlock && <p id="ld-liq-release-block" className="ld-waiting" role="status"><span aria-hidden="true">⚠</span> {releaseBlock}</p>}
              <FieldError id="ld-liq-tranche" message={errors.project_tranche_id} />
            </div>
          </div>
        )}

        {editing && (
          <div className="program-field">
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
                        <span>{removing ? 'will be removed' : 'kept'}</span>
                      </div>
                      {mine && (
                        <div className="ld-doc-actions">
                          <button
                            type="button"
                            className="program-btn sm"
                            disabled={busy}
                            onClick={() => setToRemove(removing ? toRemove.filter((id) => id !== doc.id) : [...toRemove, doc.id])}
                          >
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
          <FileField
            id="ld-request-files"
            label={filesLabel}
            error={errors.files || errors.documents}
            required={type === 'liquidation' && !editing}
            optional={type !== 'liquidation'}
            note={type === 'liquidation' ? (editing ? 'Keep at least one document in total.' : null) : 'For example a work plan.'}
            multiple
            disabled={busy}
            onPreparing={setPreparing}
            onChange={(prepared, problem) => {
              setFiles(prepared);
              problems.note('files', problem);
            }}
          />
        </div>

        <div className="program-field">
          <FormLabel htmlFor="ld-justification" required>Justification</FormLabel>
          <textarea
            id="ld-justification"
            autoComplete="off"
            className="program-textarea"
            rows={4}
            maxLength={2000}
            value={justification}
            onChange={set('justification')}
            disabled={busy}
            placeholder={editing ? 'What you changed, and why this request is needed' : 'Why this request is needed'}
            {...invalidProps('ld-justification', errors.justification)}
          />
          <FieldError id="ld-justification" message={errors.justification} />
        </div>

        <ErrorSummary errors={errorLines} message={problems.message} attempt={problems.attempt} busy={busy} />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy || preparing || overAvailable || Boolean(overRelease) || blockedByReleases || (editing && documents === null)}>
            {busy ? 'Sending…' : editing ? 'Resubmit to Program Leader' : 'Send to Program Leader'}
          </button>
        </div>
      </form>
    </div>
  );
}
