import { useState } from 'react';
import { Link } from 'react-router-dom';
import { errorText, fieldErrors, submitLib } from '../../api/leader';
import { canAddLineItems, libCard, libStatusPill, libSummary } from '../../lib/libStatus';
import { libCheckTiles, sectionTotal } from '../../lib/libChecks';
import { CheckTile, CheckTiles } from './LibChecks';
import { lineItemLabels } from '../../lib/lineItemForm';
import { formatDateTime } from '../../lib/datetime';
import { peso } from '../money';
import ProgramPill from '../program/ProgramPill';
import FormBTable from './FormBTable';
import FormBImportDialog from './FormBImport';
import LoadState from '../LoadState';
import ErrorSummary from '../ErrorSummary';
import { errorList } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import { Dialog, Field, LineItemDialog, RemoveDialog } from '../program/ProjectSetup';

/** LIB status pill: text plus icon. */
export function LibPill({ status }) {
  const pill = libStatusPill(status);
  return <ProgramPill value={`LIB ${pill.label}`} tone={pill.tone} icon={pill.icon} />;
}

/**
 * The Project Leader's LIB card (dashboard): status, the return reason and
 * the next step ("Prepare LIB" / "Submit for approval"). `lib` comes from
 * GET /projects/:id/lib. Renders nothing once the LIB is approved.
 */
export function LibStatusCard({ lib, projectId }) {
  const card = libCard(lib);
  if (!card || card.status === 'approved') return null;
  const to = `/budget?project=${projectId}`;
  return (
    <section className={`program-card lib-card${card.status === 'returned' ? ' is-returned' : ''}`} aria-labelledby="lib-card-title">
      <div className="program-card-head">
        <div>
          <div className="program-card-title" id="lib-card-title">{card.title}</div>
          <div className="program-card-sub">{card.text}</div>
        </div>
        <LibPill status={card.status} />
      </div>
      {card.reason && (
        <div className="program-banner error ld-return-banner" role="note"><b><span aria-hidden="true">↩ </span>Returned:</b> “{card.reason}”</div>
      )}
      {card.action && (
        <div className="lib-card-actions">
          <Link className="program-btn primary" to={to}>{card.action === 'submit' ? 'Submit for approval' : 'Prepare LIB'}</Link>
          {card.blocker && <p className="pu-hint" role="note"><span aria-hidden="true">ⓘ </span>{card.blocker}</p>}
        </div>
      )}
    </section>
  );
}

/**
 * The LIB summary card: the status, the funder share against the MOA grant
 * and the allocated total against the total budget (each with a bar and
 * "✓ Matches" / "⚠ ₱N short" / "⚠ ₱N over"), and the funder + counterpart
 * split. `onSubmit` (Draft / Returned, the Project Leader) adds the footer:
 * Submit for approval and one sentence on what is left to do. Without it
 * the card is read-only (Submitted / Approved). `labels` is form_b.labels.
 */
export function LibSummary({ lib, labels, onSubmit }) {
  const words = lineItemLabels(labels);
  const summary = libSummary(lib, words.funder, peso);
  return (
    <section className="program-card lib-summary" aria-labelledby="lib-summary-title">
      <div className="program-card-head">
        <div className="program-card-title" id="lib-summary-title">LIB summary</div>
        <LibPill status={lib.status} />
      </div>
      <div className="lib-summary-rows">
        {summary.rows.map((row) => (
          <div key={row.label} className={`lib-summary-row is-${row.state}`}>
            <div className="lib-summary-line">
              <span>{row.label}</span>
              <b>{row.figures}</b>
            </div>
            <div className="lib-summary-bar" aria-hidden="true"><span style={{ width: `${row.percent}%` }} /></div>
            <div className="lib-summary-status">{row.status}</div>
          </div>
        ))}
      </div>
      <p className="lib-summary-split">
        {words.funder} {peso(lib.funder_total)} + {words.counterpart} {peso(lib.counterpart_total)}
      </p>
      {onSubmit && (
        <div className="lib-summary-footer">
          <p id="lib-submit-reason" className={summary.submit.ready ? 'is-ready' : undefined} role="status">{summary.submit.text}</p>
          <button type="button" className="program-btn primary" disabled={!lib.can_submit} aria-describedby="lib-submit-reason" onClick={onSubmit}>
            Submit for approval
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * Submit for approval: the two checks (funder vs MOA grant, allocated vs
 * total budget) and an optional note. No file: the encoded line items are
 * the Form B. `formB` gives the PS / MOOE totals; `projectCode` the eyebrow.
 */
function SubmitLibDialog({ projectId, projectCode, lib, formB, onClose, onSaved }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const problems = useSubmitErrors({ note });
  const { errors } = problems;

  async function send(event) {
    event.preventDefault();
    if (busy) return;
    if (!problems.check()) return;
    setBusy(true);
    try {
      const data = await submitLib(projectId, note.trim());
      onSaved(data?.message ?? 'LIB submitted to the Program Leader for approval.');
    } catch (failure) {
      problems.fail(fieldErrors(failure), errorText(failure, 'Could not submit the LIB. Please try again.'));
      setBusy(false);
    }
  }

  const words = lineItemLabels(formB?.labels);
  const tiles = libCheckTiles({
    funder: words.funder,
    funderTotal: lib.funder_total,
    grant: lib.grant,
    allocated: lib.total,
    totalBudget: lib.total_budget,
  }, peso);
  const title = (
    <>
      <span className="lib-submit-eyebrow">LIB{projectCode ? ` · ${projectCode}` : ''}</span>
      Submit for approval
    </>
  );

  return (
    <Dialog title={title} labelId="lib-submit-title" busy={busy} onClose={onClose} className="lib-submit">
      <form className="pu-form" onSubmit={send} noValidate>
        {/* The same figures as the LIB summary card; the server decides can_submit. */}
        {tiles.length > 0 && (
          <CheckTiles>
            {tiles.map((tile) => <CheckTile key={tile.label} tile={tile} />)}
          </CheckTiles>
        )}
        <p className="pu-hint lib-submit-counts">
          {lib.line_items} line {lib.line_items === 1 ? 'item' : 'items'} · PS {peso(sectionTotal(formB, 'PS'))} · MOOE {peso(sectionTotal(formB, 'MOOE'))}
        </p>
        <Field id="lib-submit-note" label="Note to the Program Leader" optional error={errors.note}>
          {(a11y) => <textarea {...a11y} className="program-textarea" value={note} maxLength={2000} disabled={busy} placeholder="e.g. Based on the MOA signed on January 15, 2026." onChange={(event) => setNote(event.target.value)} />}
        </Field>
        <p className="pu-hint">You can't edit line items while the Program Leader reviews the LIB.</p>
        <ErrorSummary errors={errorList([['note', 'lib-submit-note', 'Note to the Program Leader']], errors)} message={problems.message} attempt={problems.attempt} busy={busy} />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit for approval'}</button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * The Project Leader's LIB editor (Line-item budget page while the LIB is
 * not approved): the return reason, the LIB summary (with "Submit for
 * approval" while Draft or Returned) and Form B with Add / Edit / Remove
 * while Draft or Returned. `state` is the page's GET /projects/:id/lib
 * (useApiData), so the page and the editor read the same status.
 * `onChanged` runs after a submit (the page reloads the project's status).
 */
export function LibEditor({ projectId, projectCode = '', state, onChanged }) {
  const [dialog, setDialog] = useState(null); // { kind: 'line' | 'removeLine' | 'submit' | 'import', item?, copyOf?, url? }
  const [notice, setNotice] = useState('');
  const lib = state.data?.lib ?? null;
  const formB = state.data?.form_b ?? null;
  const setup = state.data?.setup ?? null;
  const sections = formB?.sections ?? [];
  const canEdit = Boolean(lib?.can_edit);
  // Duplicate and Import from file: Draft or Returned only.
  const canAdd = canAddLineItems(lib);

  // A quiet reload (the page's LoadState would otherwise unmount this
  // editor and its notice while Form B and the summary reload).
  function saved(message) {
    setDialog(null);
    setNotice(message);
    (state.refresh ?? state.retry)();
  }

  // "Save and add another": the dialog stays open; Form B and the totals
  // reload quietly (the dialog is not unmounted) so its budget bar updates.
  function savedAnother() {
    setNotice('');
    (state.refresh ?? state.retry)();
  }

  function submitted(message) {
    saved(message);
    onChanged?.();
  }

  const openDialog = (next) => { setNotice(''); setDialog(next); };

  return (
    <LoadState state={state} loadingText="Loading the Line-Item Budget…">
      {lib && (
        <>
          <div aria-live="polite">{notice && <div className="program-banner ok">{notice}</div>}</div>
          {lib.return_reason && (
            <div className="program-banner error ld-return-banner" role="note">
              <b><span aria-hidden="true">↩ </span>Returned by the Program Leader:</b> “{lib.return_reason}” Edit the line items and submit again.
            </div>
          )}
          <LibSummary lib={lib} labels={formB?.labels} onSubmit={canEdit ? () => openDialog({ kind: 'submit' }) : null} />

          <section className="program-card" aria-labelledby="lib-editor-title">
            <div className="program-card-head">
              <div>
                <div className="program-card-title" id="lib-editor-title">Line-Item Budget (Form B)</div>
                <div className="program-card-sub">
                  {lib.status === 'submitted'
                    ? `Submitted ${formatDateTime(lib.submitted_at)}: waiting for the Program Leader's approval.`
                    : 'You prepare the LIB; the Program Leader approves it. Expenses, purchase requests, payroll and release requests start once it is approved.'}
                </div>
              </div>
              {canEdit && (
                <div className="program-head-actions">
                  <button type="button" className="program-btn" onClick={() => openDialog({ kind: 'line' })}>Add line item</button>
                  {canAdd && (
                    <button type="button" className="program-btn" onClick={() => openDialog({ kind: 'import' })}>Import from file</button>
                  )}
                </div>
              )}
            </div>

            {sections.length === 0 ? (
              <p className="pl-inbox-empty">{canEdit ? 'No line items yet. Add the first one.' : 'No line items yet.'}</p>
            ) : (
              <FormBTable formB={formB} setup={canEdit ? setup : null} onOpen={openDialog} duplicate={canAdd} issues />
            )}
          </section>

          {canEdit && setup && dialog?.kind === 'line' && (
            <LineItemDialog
              projectId={projectId}
              item={dialog.item ?? null}
              copyOf={canAdd ? dialog.copyOf ?? null : null}
              setup={setup}
              onClose={() => setDialog(null)}
              onSaved={saved}
              onSavedAnother={savedAnother}
            />
          )}
          {canAdd && setup && dialog?.kind === 'import' && (
            <FormBImportDialog
              projectId={projectId}
              projectCode={projectCode}
              setup={setup}
              labels={formB?.labels}
              onClose={() => setDialog(null)}
              onImported={saved}
            />
          )}
          {canEdit && dialog?.kind === 'removeLine' && (
            <RemoveDialog
              title="Remove line item"
              text={`Remove "${dialog.item.name}" (${peso(dialog.item.allocated)}) from the Line-Item Budget${projectCode ? ` of ${projectCode}` : ''}?`}
              url={dialog.url}
              confirmLabel="Remove line item"
              onClose={() => setDialog(null)}
              onSaved={saved}
            />
          )}
          {canEdit && dialog?.kind === 'submit' && (
            <SubmitLibDialog projectId={projectId} projectCode={projectCode} lib={lib} formB={formB} onClose={() => setDialog(null)} onSaved={submitted} />
          )}
        </>
      )}
    </LoadState>
  );
}
