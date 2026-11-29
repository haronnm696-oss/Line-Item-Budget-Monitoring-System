import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ENDPOINTS } from '../../api/endpoints';
import { errorText, fieldErrors, submitLib } from '../../api/leader';
import { useApiData } from '../../lib/useApiData';
import { budgetCheckText, grantCheckText, libCard, libStatusPill } from '../../lib/libStatus';
import { formatDateTime } from '../../lib/datetime';
import { peso } from '../money';
import ProgramPill from '../program/ProgramPill';
import FormBTable from './FormBTable';
import FundingWarnings from '../program/FundingWarnings';
import FileField from '../FileField';
import LoadState from '../LoadState';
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

/** Submit for approval: an optional note and the signed Form B (PDF/JPG). */
function SubmitLibDialog({ projectId, lib, onClose, onSaved }) {
  const [note, setNote] = useState('');
  const [file, setFile] = useState(null);
  const [fileProblem, setFileProblem] = useState(null);
  const [preparing, setPreparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errors, setErrors] = useState({});

  async function send(event) {
    event.preventDefault();
    if (busy || preparing || fileProblem) return;
    setBusy(true);
    setError('');
    setErrors({});
    try {
      const data = await submitLib(projectId, note.trim(), file);
      onSaved(data?.message ?? 'LIB submitted to the Program Leader for approval.');
    } catch (failure) {
      setErrors(fieldErrors(failure));
      setError(errorText(failure, 'Could not submit the LIB. Please try again.'));
      setBusy(false);
    }
  }

  return (
    <Dialog title="Submit the LIB for approval" labelId="lib-submit-title" busy={busy} onClose={onClose}>
      <form className="pu-form" onSubmit={send} noValidate>
        {error && <div className="program-banner error" role="alert">{error}</div>}
        <p className="pu-hint">
          {lib.line_items} line {lib.line_items === 1 ? 'item' : 'items'} · funder total {peso(lib.funder_total)} · {grantCheckText(lib.funder_total, lib.grant, peso)}
          {' '}The line items cannot change while the Program Leader reviews the LIB.
        </p>
        <Field id="lib-submit-note" label="Note to the Program Leader (optional)" error={errors.note}>
          {(a11y) => <textarea {...a11y} className="program-textarea" value={note} maxLength={2000} disabled={busy} onChange={(event) => setNote(event.target.value)} />}
        </Field>
        <div className="program-field">
          <FileField
            id="lib-submit-file"
            label={<>Signed Form B <span className="ld-muted">optional, PDF or JPG</span></>}
            disabled={busy}
            onPreparing={setPreparing}
            onChange={(prepared, problem) => { setFile(prepared); setFileProblem(problem); }}
          />
          {(fileProblem || errors.file) && <p className="program-error" role="alert">{fileProblem || errors.file}</p>}
        </div>
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy || preparing || Boolean(fileProblem)}>{busy ? 'Submitting…' : 'Submit for approval'}</button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * The Project Leader's LIB editor (Line-item budget page while the LIB is
 * not approved): status, the return reason, Form B with Add / Edit / Remove
 * while Draft or Returned, the funder total against the MOA grant and
 * "Submit for approval". `onChanged` runs after a submit (the page reloads
 * the project's status).
 */
export function LibEditor({ projectId, onChanged }) {
  const state = useApiData(projectId ? ENDPOINTS.lib(projectId) : null);
  const [dialog, setDialog] = useState(null); // { kind: 'line' | 'removeLine' | 'submit', item?, url? }
  const [notice, setNotice] = useState('');
  const lib = state.data?.lib ?? null;
  const formB = state.data?.form_b ?? null;
  const setup = state.data?.setup ?? null;
  const sections = formB?.sections ?? [];
  const canEdit = Boolean(lib?.can_edit);
  const left = setup ? Number(setup.total_budget) - Number(setup.allocated) : 0;

  function saved(message) {
    setDialog(null);
    setNotice(message);
    state.retry();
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
              <div className="program-head-actions">
                <LibPill status={lib.status} />
                {canEdit && <button type="button" className="program-btn" onClick={() => openDialog({ kind: 'line' })}>Add line item</button>}
                {canEdit && (
                  <button type="button" className="program-btn primary" disabled={!lib.can_submit} aria-describedby={lib.submit_blocker ? 'lib-submit-blocker' : undefined} onClick={() => openDialog({ kind: 'submit' })}>
                    Submit for approval
                  </button>
                )}
              </div>
            </div>

            <div aria-live="polite">{notice && <div className="program-banner ok">{notice}</div>}</div>
            {lib.return_reason && (
              <div className="program-banner error ld-return-banner" role="note">
                <b><span aria-hidden="true">↩ </span>Returned by the Program Leader:</b> “{lib.return_reason}” Edit the line items and submit again.
              </div>
            )}

            <dl className="ld-fields lib-totals">
              <div><dt>Funder total</dt><dd><b>{peso(lib.funder_total)}</b></dd></div>
              <div><dt>Counterpart total</dt><dd>{peso(lib.counterpart_total)}</dd></div>
              <div><dt>Allocated total</dt><dd>{peso(lib.total)}</dd></div>
              <div>
                <dt>Against the total budget</dt>
                <dd className={lib.budget_difference ? 'is-risk' : undefined}>
                  <span aria-hidden="true">{lib.budget_difference ? '⚠ ' : '✓ '}</span>
                  {budgetCheckText(lib.total, lib.total_budget, peso)}
                </dd>
              </div>
              <div><dt>MOA grant</dt><dd>{lib.grant != null ? peso(lib.grant) : 'Not entered'}</dd></div>
              <div>
                <dt>Funder total against the grant</dt>
                <dd className={lib.difference ? 'is-risk' : undefined}>
                  <span aria-hidden="true">{lib.grant != null && !lib.difference ? '✓ ' : '⚠ '}</span>
                  {grantCheckText(lib.funder_total, lib.grant, peso)}
                </dd>
              </div>
            </dl>
            {canEdit && lib.submit_blocker && (
              <p className="pu-hint" id="lib-submit-blocker" role="note"><span aria-hidden="true">ⓘ </span>{lib.submit_blocker}</p>
            )}
            {setup && (
              <p className={`ld-hint${left < 0 ? ' is-risk' : ''}`} role="status">
                {left >= 0 ? `${peso(left)} of the ${peso(setup.total_budget)} total budget left to allocate` : `⚠ ${peso(-left)} over the total budget`}
              </p>
            )}
            <FundingWarnings warnings={formB?.warnings} />
            {sections.length === 0 ? (
              <p className="pl-inbox-empty">{canEdit ? 'No line items yet. Add the first one.' : 'No line items yet.'}</p>
            ) : (
              <FormBTable formB={formB} setup={canEdit ? setup : null} onOpen={openDialog} />
            )}
          </section>

          {canEdit && setup && dialog?.kind === 'line' && (
            <LineItemDialog projectId={projectId} item={dialog.item ?? null} setup={setup} onClose={() => setDialog(null)} onSaved={saved} />
          )}
          {canEdit && dialog?.kind === 'removeLine' && (
            <RemoveDialog
              title="Remove line item"
              text={`Remove "${dialog.item.name}" (${peso(dialog.item.allocated)}) from the Line-Item Budget?`}
              url={dialog.url}
              onClose={() => setDialog(null)}
              onSaved={saved}
            />
          )}
          {canEdit && dialog?.kind === 'submit' && (
            <SubmitLibDialog projectId={projectId} lib={lib} onClose={() => setDialog(null)} onSaved={submitted} />
          )}
        </>
      )}
    </LoadState>
  );
}
