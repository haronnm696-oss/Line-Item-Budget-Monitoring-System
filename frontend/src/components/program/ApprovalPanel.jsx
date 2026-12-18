import { useEffect, useState } from 'react';
import { decideApproval, fetchApprovalDetail } from '../../api/program';
import { apiUrl, errorText } from '../../api/leader';
import DocumentList from '../leader/DocumentList';
import ErrorSummary from '../ErrorSummary';
import { FieldError, FormLabel } from '../FormField';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import ProgramPill from './ProgramPill';
import { peso } from '../money';
import { formatDate, formatDateTime } from '../../lib/datetime';
import { reviewPanelWarning } from '../../lib/releasePlan';
import { waitedText } from '../../lib/waited';
import DetailModal, { DetailNote } from '../DetailModal';
import { CheckTile, CheckTiles, FormBFullTable, FormBSummaryTable } from '../projects/LibChecks';
import { formBSummary, libCheckTiles, libNoteText, relativeDays } from '../../lib/libChecks';
import { exportFormBPdf } from '../../lib/formBExport';
import { approveConfirm, returnSummaryText } from '../../lib/confirmSummaries';
import ConfirmDialog from '../assistant/ConfirmDialog';

const KIND_ICON = { expense: '▤', fund_release: '₱', realignment: '⇄', liquidation: '▤', payroll: '₱', lib: '▦' };
const TRANCHE_STATUS = { released: 'Released', due: 'Due', pending: 'Not yet due', overdue: 'Overdue' };

function messageFor(error, fallback) {
  return error?.response?.data?.errors?.remarks?.[0] || error?.response?.data?.message || fallback;
}

/** "Release 2": the API gives each release its stored number (fields keep "tranche"). */
function releaseName(tranche) {
  return tranche.name;
}

function FundRelease({ details }) {
  const { tranche, released, budget } = details;
  return (
    <>
      <dl className="ld-fields">
        <div><dt>Release</dt><dd>{tranche ? releaseName(tranche) : '—'}</dd></div>
        <div><dt>Release amount</dt><dd>{tranche ? peso(tranche.amount) : '—'}</dd></div>
        <div><dt>Planned date</dt><dd>{tranche?.planned_release_date ? formatDate(tranche.planned_release_date) : '—'}</dd></div>
        <div><dt>Release status</dt><dd>{tranche ? TRANCHE_STATUS[tranche.status] ?? tranche.status : '—'}</dd></div>
        <div><dt>Already released</dt><dd>{peso(released.total)}{released.tranches.length ? ` · ${released.tranches.length} release${released.tranches.length === 1 ? '' : 's'}` : ''}</dd></div>
        <div><dt>Project budget</dt><dd>{peso(budget.budget)}</dd></div>
        <div><dt>Spent (verified)</dt><dd>{peso(budget.spent)}</dd></div>
        <div><dt>Remaining budget</dt><dd><b>{peso(budget.remaining)}</b></dd></div>
      </dl>
      {released.tranches.length > 0 && (
        <ul className="pa-history">
          {released.tranches.map((row) => (
            <li key={row.id}>{releaseName(row)}: {peso(row.amount)}{row.released_at ? ` · released ${formatDate(row.released_at)}` : ''}</li>
          ))}
        </ul>
      )}
    </>
  );
}

const FIGURES = [['allocated', 'Allocated'], ['spent', 'Spent'], ['pending', 'Pending'], ['available', 'Available']];

function FigureValue({ before, after }) {
  if (before === after) return <dd><span className="dm-new">{peso(after)}</span></dd>;
  const direction = Number(after) < Number(before) ? 'down' : 'up';
  return (
    <dd>
      <span className="dm-old"><span className="pa-sr-only">Before: </span>{peso(before)}</span>
      <span className={`dm-new is-${direction}`}>
        <span className="pa-sr-only">After ({direction === 'down' ? 'goes down' : 'goes up'}): </span>{peso(after)}
      </span>
    </dd>
  );
}

function LineItemMove({ side, label }) {
  if (!side) {
    return (
      <div className="dm-move-card">
        <div className="dm-move-tag">{label}</div>
        <p className="ld-muted">This line item no longer exists.</p>
      </div>
    );
  }
  return (
    <div className="dm-move-card">
      <div className="dm-move-tag">{label}</div>
      <div className="dm-move-name">{side.code ? `${side.code} ` : ''}{side.name}{side.type ? ` (${side.type})` : ''}</div>
      <dl className="dm-move-rows">
        {FIGURES.map(([key, text]) => (
          <div key={key}>
            <dt>{text}</dt>
            <FigureValue before={side.before[key]} after={side.after[key]} />
          </div>
        ))}
      </dl>
    </div>
  );
}

function Realignment({ details }) {
  return (
    <>
      <p className="ld-muted">
        Moves {peso(details.amount)}. {details.applied ? 'Approved: the move is already in the allocations.' : 'Nothing moves until it is approved.'}
      </p>
      <div className="dm-move">
        <LineItemMove side={details.from} label="From" />
        <span className="dm-move-arrow" aria-hidden="true">→</span>
        <LineItemMove side={details.to} label="To" />
      </div>
    </>
  );
}

function Liquidation({ details }) {
  const { tranche, period, expenses } = details;
  return (
    <>
      <dl className="ld-fields">
        <div><dt>Release liquidated</dt><dd>{tranche ? releaseName(tranche) : 'No release linked'}</dd></div>
        <div><dt>Released amount</dt><dd>{tranche?.status === 'released' ? `${peso(details.released_amount)}${tranche.released_at ? ` · ${formatDate(tranche.released_at)}` : ''}` : 'Not released'}</dd></div>
      </dl>
      {period && (
        <p className="ld-muted">
          Period: {formatDate(period.from)} – {period.to ? formatDate(period.to) : 'today'}
        </p>
      )}
      {expenses.length === 0 ? (
        <p className="ld-muted">{period ? 'No verified expenses or payroll in this period.' : 'Spending is shown once the funds for this release are released.'}</p>
      ) : (
        <div className="ra-table-wrap">
          <table className="program-table ld-table">
            <caption className="pa-sr-only">Verified expenses and payroll charged against the release</caption>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Reference</th>
                <th scope="col">Payee / line item</th>
                <th scope="col" className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {expenses.map((row) => (
                <tr key={`${row.kind ?? 'expense'}-${row.id}`}>
                  <td>{formatDate(row.date)}</td>
                  <td>{row.reference_no ?? '—'}</td>
                  <td>{row.payee ?? row.description ?? '—'}{row.line_item ? <div className="project-code">{row.line_item}</div> : null}</td>
                  <td className="num">{peso(row.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr><th scope="row" colSpan={3}>Total ({expenses.length})</th><td className="num"><b>{peso(details.expenses_total)}</b></td></tr>
            </tfoot>
          </table>
        </div>
      )}
    </>
  );
}

function Payroll({ details }) {
  return (
    <dl className="ld-fields">
      <div><dt>Pay period</dt><dd>{details.month}</dd></div>
      <div><dt>Step sent to you</dt><dd>{details.step}</dd></div>
      <div><dt>People paid</dt><dd>{details.people}</dd></div>
      <div><dt>Gross pay</dt><dd>{peso(details.gross_total)}</dd></div>
      <div><dt>Net pay</dt><dd><b>{peso(details.net_total)}</b></dd></div>
    </dl>
  );
}

/** An expense no Finance/Admin of the project may verify: the Program Leader verifies it. */
function ExpenseVerify({ details }) {
  return (
    <dl className="ld-fields">
      <div><dt>Reference</dt><dd>{details.reference}</dd></div>
      <div><dt>Description</dt><dd>{details.description}{details.payee ? ` · ${details.payee}` : ''}</dd></div>
      <div><dt>Date</dt><dd>{formatDate(details.expense_date)}</dd></div>
      <div><dt>Line item</dt><dd>{details.line_item ?? '—'}{details.category ? ` (${details.category})` : ''}</dd></div>
      <div><dt>Amount</dt><dd><b>{peso(details.amount)}</b></dd></div>
      <div><dt>Recorded by</dt><dd>{details.recorded_by ?? '—'}</dd></div>
      <div><dt>Approved by</dt><dd>{details.approved_by ?? '— (recorded by the Project Leader)'}</dd></div>
      <div><dt>Receipt</dt><dd>{details.receipts_count > 0 ? <>✓ {details.receipts_count} attached</> : <>! No receipt</>}</dd></div>
      <div><dt>Step sent to you</dt><dd>{details.step}</dd></div>
    </dl>
  );
}

/**
 * A file attached to an older LIB request (the signed Form B upload, no
 * longer asked for): a small link through the documents' secure download.
 */
function LibAttachments({ documents }) {
  if (documents.length === 0) return null;
  return (
    <ul className="lib-attachments">
      {documents.map((doc) => (
        <li key={doc.id}>
          Attachment:{' '}
          {doc.available === false
            ? <span title={doc.file_name}>{doc.file_name} <span className="ld-file-missing">· File not available</span></span>
            : <a href={apiUrl(doc.download_url)} title={doc.file_name}>{doc.file_name}</a>}
        </li>
      ))}
    </ul>
  );
}

const LIB_TABS = [['summary', 'Summary'], ['full', 'Full Form B']];

/**
 * The Project Leader's Line-Item Budget (Form B), read-only, all in this
 * modal: the two check tiles (funder total against the MOA grant,
 * allocated against the total budget), then Summary (per expense group) or
 * Full Form B (every line item with its computation). Only the table area
 * scrolls. The Program Leader approves (locks) or returns it; they never
 * edit it.
 */
function LibDetails({ details, approval }) {
  const [tab, setTab] = useState('summary');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const labels = details.labels ?? {};
  const totals = details.totals ?? {};
  const tiles = libCheckTiles({
    funder: labels.funder,
    funderTotal: totals.funder,
    grant: details.grant,
    allocated: totals.total,
    totalBudget: details.total_budget,
  }, peso);
  const documents = Array.isArray(approval?.documents) ? approval.documents : [];
  const projectId = approval?.project?.id;
  const formB = details.form_b;
  const empty = (formB?.sections ?? []).length === 0;
  const itemCount = formBSummary(formB).itemCount;

  // The same Export Form B action as the project page button (lib/formBExport).
  async function exportFormB() {
    if (exporting || projectId == null) return;
    setExporting(true);
    setExportError('');
    try {
      await exportFormBPdf(projectId);
    } catch (failure) {
      setExportError(errorText(failure, 'Could not load Form B. Please try again.'));
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      {tiles.length > 0 && (
        <CheckTiles compact>
          {tiles.map((tile) => <CheckTile key={tile.label} tile={tile} compact />)}
        </CheckTiles>
      )}
      <LibAttachments documents={documents} />
      {empty ? <p className="ld-muted">No line items.</p> : (
        <>
          <div className="lib-tabs-row">
            <div className="lib-tabs" role="tablist" aria-label="Form B view">
              {LIB_TABS.map(([key, text]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  id={`lib-tab-${key}`}
                  aria-selected={tab === key}
                  aria-controls="lib-tab-panel"
                  tabIndex={tab === key ? 0 : -1}
                  className={`lib-tab${tab === key ? ' is-active' : ''}`}
                  onClick={() => setTab(key)}
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                    const next = tab === 'summary' ? 'full' : 'summary';
                    setTab(next);
                    document.getElementById(`lib-tab-${next}`)?.focus();
                  }}
                >
                  {key === 'full' ? `${text} · ${itemCount} ${itemCount === 1 ? 'item' : 'items'}` : text}
                </button>
              ))}
            </div>
            {tab === 'full' && projectId != null && (
              <button type="button" className="program-btn sm lib-export" disabled={exporting} onClick={exportFormB}>
                {exporting ? 'Preparing…' : 'Print / export Form B'}
              </button>
            )}
          </div>
          {exportError && tab === 'full' && <p className="program-error lib-export-error" role="alert">{exportError}</p>}
          <div className="lib-tab-panel" id="lib-tab-panel" role="tabpanel" aria-labelledby={`lib-tab-${tab}`} tabIndex={0}>
            {tab === 'summary' ? <FormBSummaryTable formB={formB} /> : <FormBFullTable formB={formB} />}
          </div>
        </>
      )}
    </>
  );
}

const DETAILS = {
  lib: ['Line-Item Budget (Form B)', LibDetails],
  expense: ['Expense to verify', ExpenseVerify],
  fund_release: ['Fund release', FundRelease],
  realignment: ['What changes', Realignment],
  liquidation: ['Liquidation', Liquidation],
  payroll: ['Payroll batch', Payroll],
};

/**
 * Review modal for one approval request (Program Leader). Shows who asked,
 * the justification, the latest return reason, the type's figures and the
 * attachments with preview; Approve / Return (with a required reason) live
 * only here, so a request is always opened before it is decided.
 * `onDecided(text)` runs after a decision is saved.
 */
export default function ApprovalPanel({ approvalId, onClose, onDecided }) {
  const [result, setResult] = useState(null); // { id, approval } | { id, error }
  const [returning, setReturning] = useState(false);
  // Approve opens a confirmation with the summary (Approve LIB: Review → Confirm).
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const problems = useSubmitErrors({ remarks: reason }, (decision) => (
    decision === 'returned' && !reason.trim() ? { remarks: 'A reason is required to return a request.' } : {}
  ));
  const { errors } = problems;

  useEffect(() => {
    if (approvalId == null) return undefined;
    const controller = new AbortController();
    fetchApprovalDetail(approvalId, { signal: controller.signal })
      .then((data) => setResult({ id: approvalId, approval: data.approval }))
      .catch((error) => {
        if (controller.signal.aborted) return;
        const status = error?.response?.status;
        setResult({
          id: approvalId,
          error: status === 404 ? 'This request no longer exists.' : status === 403 ? 'You cannot see this request.' : 'Could not load this request. Please try again.',
        });
      });
    return () => controller.abort();
  }, [approvalId]);

  if (approvalId == null) return null;
  const approval = result?.id === approvalId ? result.approval : null;
  const error = result?.id === approvalId ? result.error : null;
  const [detailTitle, Details] = DETAILS[approval?.details?.kind] ?? [];
  // Beside Approve: an earlier released release has no approved liquidation (a warning, not a block).
  const liquidationWarning = reviewPanelWarning(approval);
  // The latest return reason stays visible (the requester needs it to fix the request).
  const lastReturn = approval?.history?.filter((entry) => entry.event === 'returned' && entry.reason).at(-1) ?? null;
  const kind = approval?.details?.kind;

  // `confirmFail`: Approve runs from the confirmation dialog, which shows its own error.
  async function decide(decision, confirmFail = null) {
    if (busy || !problems.check(decision)) return;
    setBusy(true);
    try {
      await decideApproval(approval.id, { decision, remarks: decision === 'returned' ? reason.trim() : '' });
      setConfirming(false);
      onDecided(decision === 'approved'
        ? `Approved “${approval.title}”.`
        : `Returned “${approval.title}”.`);
    } catch (requestError) {
      const message = messageFor(requestError, decision === 'approved' ? 'Unable to approve this request.' : 'Unable to return this request.');
      const aboutReason = decision === 'returned' && requestError?.response?.data?.errors?.remarks;
      if (confirmFail) confirmFail({}, message);
      else problems.fail(aboutReason ? { remarks: message } : {}, message);
    } finally {
      setBusy(false);
    }
  }

  const isLib = kind === 'lib';
  const libNote = isLib ? libNoteText(approval?.justification) : null;
  const requester = approval?.requested_by
    ? `${approval.requested_by.name}${approval.requested_by.role ? ` (${approval.requested_by.role})` : ''}`
    : null;
  // LIB: one muted line (since when, by whom) replaces the Project / Requested by / Submitted fields.
  const libLine = approval && isLib ? [
    approval.status === 'pending' ? `since ${relativeDays(approval.resubmitted_at ?? approval.created_at)}` : null,
    requester ? `by ${requester}` : null,
    approval.reviewed_at ? `decided ${formatDateTime(approval.reviewed_at)}${approval.reviewed_by ? ` by ${approval.reviewed_by}` : ''}` : null,
  ].filter(Boolean).join(' · ') : '';

  const chips = approval && (
    <>
      <ProgramPill value={approval.status_label} />
      {isLib
        ? libLine && <span className="dm-wait">{libLine}</span>
        : approval.status === 'pending' && <span className="dm-wait">{waitedText(approval.resubmitted_at ?? approval.created_at)}</span>}
    </>
  );

  const actions = approval?.can_decide ? (returning ? (
    <>
      <button type="button" className="program-btn" disabled={busy} onClick={() => { setReturning(false); problems.reset(); }}>Cancel</button>
      <button type="button" className="program-btn primary" disabled={busy} onClick={() => decide('returned')}>
        {busy ? 'Returning…' : 'Return to requester'}
      </button>
    </>
  ) : (
    <>
      <button type="button" className={`program-btn${isLib ? ' is-danger-outline' : ''}`} disabled={busy} onClick={() => { setReturning(true); problems.reset(); }}>Return</button>
      <button type="button" className="program-btn primary" disabled={busy} onClick={() => { problems.reset(); setConfirming(true); }}>
        {busy ? 'Saving…' : 'Approve'}
      </button>
    </>
  )) : null;

  const footerNotice = approval?.can_decide && (liquidationWarning || returning || problems.attempt > 0) ? (
    <>
      {liquidationWarning && (
        <p className="ld-waiting pa-return-field" role="status"><span aria-hidden="true">⚠</span> {liquidationWarning}</p>
      )}
      {returning && (
        <div className="program-field pa-return-field">
          <p className="pa-return-summary">{returnSummaryText(approval)}</p>
          <FormLabel htmlFor="pa-return-reason" required>Reason for returning</FormLabel>
          <textarea
            id="pa-return-reason"
            className="program-textarea"
            value={reason}
            {...invalidProps('pa-return-reason', errors.remarks)}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Tell the requester what to fix, e.g. add the work plan"
            autoFocus
          />
          <FieldError id="pa-return-reason" message={errors.remarks} />
        </div>
      )}
      <ErrorSummary errors={errorList([['remarks', 'pa-return-reason', 'Reason for returning']], errors)} message={problems.message} attempt={problems.attempt} busy={busy} />
    </>
  ) : null;

  return (
    <>
    <DetailModal
      titleId="pa-panel-title"
      className={isLib ? 'dm-lib' : ''}
      title={(isLib ? approval?.project?.title : null) ?? approval?.title ?? (error ? 'Request' : 'Loading…')}
      eyebrow={approval ? `${isLib ? 'LIB approval' : approval.type_label} · ${approval.project?.code ?? ''}` : 'Approval request'}
      icon={KIND_ICON[kind] ?? '▤'}
      chips={chips}
      amount={approval?.amount ?? null}
      amountCaption={kind === 'realignment' ? 'Amount to move' : kind === 'lib' ? 'LIB total' : 'Requested amount'}
      hint={returning ? 'The requester sees your reason and can edit and resubmit.' : isLib ? 'Approving locks the LIB; changes then go through realignment.' : ''}
      actions={actions}
      footerNotice={footerNotice}
      dirty={returning && reason.trim() !== ''}
      closeDisabled={busy}
      onClose={onClose}
    >
      {error && <div className="program-banner error" role="alert">{error}</div>}
      {!approval && !error && <p className="ld-muted" aria-busy="true">Loading…</p>}

      {approval && (
        <>
          {!isLib && (
            <dl className="ld-fields">
              <div><dt>Project</dt><dd>{approval.project?.title ?? '—'}</dd></div>
              <div><dt>Requested by</dt><dd>{requester ?? '—'}</dd></div>
              <div><dt>Submitted</dt><dd>{formatDateTime(approval.created_at)}</dd></div>
              {approval.resubmitted_at && <div><dt>Resubmitted</dt><dd>{formatDateTime(approval.resubmitted_at)}</dd></div>}
              {approval.reviewed_at && <div><dt>Decided</dt><dd>{approval.reviewed_by ?? '—'} · {formatDateTime(approval.reviewed_at)}</dd></div>}
            </dl>
          )}
          {isLib ? (
            // One line under the header; hidden when the Project Leader left no note.
            libNote && <p className="lib-note" title={libNote}><span className="lib-note-label">Note</span> “{libNote}”</p>
          ) : approval.justification?.trim()
            ? <DetailNote label="Justification">“{approval.justification.trim()}”</DetailNote>
            : <div className="dm-note is-empty" role="note">No justification</div>}

          {lastReturn && (
            <DetailNote label={`Returned ${formatDateTime(lastReturn.at)}${lastReturn.by ? ` · ${lastReturn.by}` : ''}`} tone="risk">
              <span aria-hidden="true">↩</span> Reason: “{lastReturn.reason}”
            </DetailNote>
          )}

          {Details && (
            <>
              {!isLib && <h3 className="ld-panel-sub">{detailTitle}</h3>}
              <Details details={approval.details} approval={approval} />
            </>
          )}

          {/* LIB: an older request's file shows as one "Attachment:" link under the tiles. */}
          {!isLib && (
            <>
              <h3 className="ld-panel-sub">Attachments</h3>
              <DocumentList type="approval" id={approval.id} documents={approval.documents} emptyText="No attachments" />
            </>
          )}

          {approval.blocked_text && approval.status === 'pending' && (
            <p className="ld-waiting"><span aria-hidden="true">⚠</span> {approval.blocked_text}</p>
          )}
        </>
      )}
    </DetailModal>
    {confirming && approval?.can_decide && (
      <ConfirmDialog
        {...approveConfirm(approval, { itemCount: isLib ? formBSummary(approval.details?.form_b).itemCount : null })}
        busy={busy}
        onClose={() => setConfirming(false)}
        onConfirm={(_reason, fail) => decide('approved', fail)}
      />
    )}
    </>
  );
}
