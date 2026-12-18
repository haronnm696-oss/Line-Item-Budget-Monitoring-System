import { useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import ActionMenu from '../ActionMenu';
import FileField from '../FileField';
import ErrorSummary from '../ErrorSummary';
import { errorList } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import { Dialog, Field, useSave } from './ProjectSetup';
import { DATE_BOUNDS } from '../../lib/dateRange';
import { formatDate, todayInManila } from '../../lib/datetime';
import {
  checklistRows, extensionErrors, lifecycleMenuItems, reopenErrors, terminationErrors,
} from '../../lib/projectStatus';
import { archiveConfirm, extensionConfirm, projectName, terminationConfirm } from '../../lib/confirmSummaries';
import { archiveIntro, archiveMenuItems } from '../../lib/projectArchive';
import ConfirmDialog from '../assistant/ConfirmDialog';

/**
 * The project page header's "More ▾" menu (Program Leader): the lifecycle
 * actions the server allows (ProjectLifecycleService): Record extension,
 * Mark completed (disabled until the closeout checks pass), Reopen,
 * Terminate. Each opens a confirm dialog; each writes one audit entry on
 * the server. Renders nothing when no action is allowed.
 *
 * `lifecycle` is the project payload's `lifecycle`; `onSaved(message)`
 * reloads the page.
 */
export default function ProjectLifecycleMenu({ projectId, project = null, lifecycle, onSaved }) {
  const [dialog, setDialog] = useState(null);
  if (!lifecycle) return null;

  // Lifecycle actions, then Archive / Restore (lib/projectArchive.js; double confirmation).
  const items = [...lifecycleMenuItems(lifecycle), ...archiveMenuItems(lifecycle)];
  const done = (message) => { setDialog(null); onSaved(message); };
  const close = () => setDialog(null);

  return (
    <>
      {items.length > 0 && (
        <ActionMenu
          buttonContent={<>More <span aria-hidden="true">▾</span></>}
          menuLabel="More project actions"
          options={items.map((item) => ({ ...item, onSelect: () => setDialog(item.key) }))}
        />
      )}
      {dialog === 'extend' && <ExtendDialog projectId={projectId} project={project} lifecycle={lifecycle} onClose={close} onSaved={done} />}
      {dialog === 'complete' && <CompleteDialog projectId={projectId} project={project} onClose={close} onSaved={done} />}
      {dialog === 'terminate' && <TerminateDialog projectId={projectId} project={project} lifecycle={lifecycle} onClose={close} onSaved={done} />}
      {dialog === 'reopen' && <ReopenDialog projectId={projectId} lifecycle={lifecycle} onClose={close} onSaved={done} />}
      {(dialog === 'archive' || dialog === 'restore') && (
        <ArchiveDialog kind={dialog} projectId={projectId} project={project} lifecycle={lifecycle} onClose={close} onSaved={done} />
      )}
    </>
  );
}

/**
 * Archive or Restore, Review → Confirm (like Terminate): this dialog says
 * what happens and takes an optional reason; "Review archive" opens the
 * shared ConfirmDialog with the summary (project, status, completion or
 * termination date, records). Its "Archive project" / "Restore project"
 * saves; Back (focused on open, also Esc) returns here with the reason kept.
 * A refusal from the server shows in this dialog's error summary.
 */
function ArchiveDialog({ kind, projectId, project, lifecycle, onClose, onSaved }) {
  const intro = archiveIntro(kind);
  const [reason, setReason] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const problems = useSubmitErrors({ reason }, () => ({}));
  const { busy, save } = useSave(onSaved, { onFail: problems.fail });
  const url = kind === 'restore' ? ENDPOINTS.programProjectRestore(projectId) : ENDPOINTS.programProjectArchive(projectId);
  const fallback = kind === 'restore' ? 'Project restored.' : 'Project archived.';

  function submit(event) {
    event.preventDefault();
    if (!problems.check() || busy) return;
    setReviewing(true);
  }

  function confirm() {
    setReviewing(false);
    save('post', url, reason.trim() ? { reason: reason.trim() } : {}, fallback);
  }

  return (
    <Dialog title={intro.title} labelId={`ps-${kind}-title`} busy={busy} onClose={onClose}>
      <form className="pu-form" onSubmit={submit} noValidate>
        {intro.lines.map((line) => <p key={line} className="pu-confirm">{line}</p>)}
        <Field id={`ps-${kind}-reason`} label="Reason" optional full hint="Saved in the audit log.">
          {(a11y) => <textarea {...a11y} className="program-textarea" maxLength={2000} value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} />}
        </Field>
        <ErrorSummary
          errors={errorList([['reason', `ps-${kind}-reason`, 'Reason']], problems.errors)}
          message={problems.message}
          attempt={problems.attempt}
          busy={busy}
        />
        <DialogActions busy={busy} onClose={onClose}>
          <button type="submit" className={`program-btn ${kind === 'archive' ? 'danger' : 'primary'}`} disabled={busy}>
            {busy ? 'Saving…' : intro.reviewLabel}
          </button>
        </DialogActions>
      </form>
      {reviewing && (
        <ConfirmDialog
          {...archiveConfirm(kind, { project, lifecycle, reason })}
          onClose={() => setReviewing(false)}
          onConfirm={confirm}
        />
      )}
    </Dialog>
  );
}

/**
 * What the old Project status card said that the header does not: the
 * termination reason, and the closeout checklist while For closeout (the
 * reason "Mark completed" may still be disabled).
 */
export function LifecycleNotes({ lifecycle }) {
  if (!lifecycle) return null;
  const checks = checklistRows(lifecycle.checks);
  const terminated = lifecycle.status_key === 'terminated';
  if (!terminated && checks.length === 0) return null;

  return (
    <div className="pd-lifecycle-notes">
      {terminated && (
        <p className="pu-hint pst-reason" role="note">
          <b>Reason:</b> “{lifecycle.termination_reason}”
          {lifecycle.termination_reference ? ` · ref. ${lifecycle.termination_reference}` : ''}
        </p>
      )}
      {checks.length > 0 && (
        <div className="pst-checks">
          <div className="pst-checks-title" id="ps-checks-title">Before marking completed</div>
          <ul className="pst-checklist" aria-labelledby="ps-checks-title">
            {checks.map((check) => (
              <li key={check.key} className={check.ok ? 'is-ok' : 'is-missing'}>
                <span className="pst-check-mark" aria-hidden="true">{check.mark}</span>
                <span className="pa-sr-only">{check.state}: </span>
                <span>
                  <b>{check.label}</b>
                  <span className="pst-check-detail">{check.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** FormData for the writes that may carry a document. */
function formBody(fields, file) {
  const body = new FormData();
  Object.entries(fields).forEach(([key, value]) => {
    if (String(value ?? '').trim() !== '') body.append(key, String(value).trim());
  });
  if (file) body.append('file', file);
  return body;
}

function DialogActions({ busy, onClose, children }) {
  return (
    <div className="program-modal-actions">
      <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
      {children}
    </div>
  );
}

function ExtendDialog({ projectId, project, lifecycle, onClose, onSaved }) {
  const [form, setForm] = useState({ end_date: '', reference: '' });
  const [reviewing, setReviewing] = useState(false);
  const [file, setFile] = useState(null);
  const [fileProblem, setFileProblem] = useState(null);
  const [preparing, setPreparing] = useState(false);
  const problems = useSubmitErrors({ ...form, file }, () => ({
    ...extensionErrors(form, lifecycle.current_end_date),
    ...(fileProblem ? { file: fileProblem } : {}),
  }));
  const { errors } = problems;
  const { busy, save } = useSave(onSaved, { onFail: problems.fail });
  const set = (key) => (event) => setForm({ ...form, [key]: event.target.value });

  function submit(event) {
    event.preventDefault();
    if (!problems.check() || preparing) return;
    // The summary first; "Record extension" there saves.
    setReviewing(true);
  }

  function confirm() {
    setReviewing(false);
    save('post', ENDPOINTS.programProjectExtension(projectId), formBody(form, file), 'Extension recorded.');
  }

  return (
    <Dialog title="Record no-cost extension" labelId="ps-extend-title" busy={busy} onClose={onClose}>
      <form className="pu-form" onSubmit={submit} noValidate>
        <p className="pu-confirm">
          The project currently ends on <b>{formatDate(lifecycle.current_end_date)}</b>. The new end date replaces it for spending,
          expense dates and closeout; the original end date is kept.
        </p>
        <div className="program-form-grid">
          <Field id="ps-extend-date" label="New end date" required error={errors.end_date}>
            {(a11y) => <input {...a11y} type="date" {...DATE_BOUNDS} className="program-input" value={form.end_date} disabled={busy} onChange={set('end_date')} />}
          </Field>
          <Field id="ps-extend-reference" label="Reference" required error={errors.reference} hint="For example, the funder's letter number.">
            {(a11y) => <input {...a11y} className="program-input" maxLength={255} value={form.reference} disabled={busy} onChange={set('reference')} />}
          </Field>
        </div>
        <FileField
          id="ps-extend-file"
          label="Extension letter"
          optional
          disabled={busy}
          onPreparing={setPreparing}
          error={fileProblem || errors.file}
          onChange={(value, problem) => { setFile(value); setFileProblem(problem); }}
        />
        <ErrorSummary
          errors={errorList([
            ['end_date', 'ps-extend-date', 'New end date'],
            ['reference', 'ps-extend-reference', 'Reference'],
            ['file', 'ps-extend-file', 'Extension letter'],
          ], errors)}
          message={problems.message}
          attempt={problems.attempt}
          busy={busy}
        />
        <DialogActions busy={busy} onClose={onClose}>
          <button type="submit" className="program-btn primary" disabled={busy || preparing}>{busy ? 'Saving…' : 'Review extension'}</button>
        </DialogActions>
      </form>
      {reviewing && (
        <ConfirmDialog
          {...extensionConfirm({ project, currentEndDate: lifecycle.current_end_date, form, fileName: file?.name })}
          cancelLabel="Back"
          onClose={() => setReviewing(false)}
          onConfirm={confirm}
        />
      )}
    </Dialog>
  );
}

function CompleteDialog({ projectId, project, onClose, onSaved }) {
  const { busy, error, save } = useSave(onSaved);
  const name = projectName(project);

  return (
    <Dialog title="Mark project completed" labelId="ps-complete-title" busy={busy} onClose={onClose}>
      <div className="pu-form">
        {error && <div className="program-banner error" role="alert">{error}</div>}
        <p className="pu-confirm">
          Mark {name ? <b>{name}</b> : 'this project'} completed? No new spending or liquidation can be recorded afterwards, and it no longer counts as its
          Project Leader&apos;s active project. If this is a mistake, you can reopen it.
        </p>
        <DialogActions busy={busy} onClose={onClose}>
          <button type="button" className="program-btn primary" disabled={busy} onClick={() => save('post', ENDPOINTS.programProjectComplete(projectId), undefined, 'Project marked completed.')}>
            {busy ? 'Saving…' : 'Mark completed'}
          </button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

function TerminateDialog({ projectId, project, lifecycle, onClose, onSaved }) {
  const today = todayInManila();
  const [form, setForm] = useState({ terminated_at: today, reason: '', reference: '' });
  const [reviewing, setReviewing] = useState(false);
  const [file, setFile] = useState(null);
  const [fileProblem, setFileProblem] = useState(null);
  const [preparing, setPreparing] = useState(false);
  const problems = useSubmitErrors({ ...form, file }, () => ({
    ...terminationErrors(form, today, lifecycle.start_date),
    ...(fileProblem ? { file: fileProblem } : {}),
  }));
  const { errors } = problems;
  const { busy, save } = useSave(onSaved, { onFail: problems.fail });
  const set = (key) => (event) => setForm({ ...form, [key]: event.target.value });

  function submit(event) {
    event.preventDefault();
    if (!problems.check() || preparing) return;
    // Review → Confirm: the summary first; "Terminate project" there saves.
    setReviewing(true);
  }

  function confirm() {
    setReviewing(false);
    save('post', ENDPOINTS.programProjectTerminate(projectId), formBody(form, file), 'Project terminated.');
  }

  return (
    <Dialog title="Terminate project" labelId="ps-terminate-title" busy={busy} onClose={onClose}>
      <form className="pu-form" onSubmit={submit} noValidate>
        <p className="pu-confirm">
          Terminating stops all new spending (expenses, payroll, purchase requests, release and realignment requests).
          Liquidation of released funds stays allowed. You can reopen the project if this is a mistake.
        </p>
        <div className="program-form-grid">
          <Field id="ps-terminate-date" label="Termination date" required error={errors.terminated_at} hint="Today or earlier.">
            {(a11y) => <input {...a11y} type="date" min={DATE_BOUNDS.min} max={today} className="program-input" value={form.terminated_at} disabled={busy} onChange={set('terminated_at')} />}
          </Field>
          <Field id="ps-terminate-reference" label="Reference" optional error={errors.reference} hint="For example, the funder's memo number.">
            {(a11y) => <input {...a11y} className="program-input" maxLength={255} value={form.reference} disabled={busy} onChange={set('reference')} />}
          </Field>
          <Field id="ps-terminate-reason" label="Reason" required full error={errors.reason}>
            {(a11y) => <textarea {...a11y} className="program-textarea" maxLength={2000} value={form.reason} disabled={busy} onChange={set('reason')} />}
          </Field>
        </div>
        <FileField
          id="ps-terminate-file"
          label="Termination document"
          optional
          disabled={busy}
          onPreparing={setPreparing}
          error={fileProblem || errors.file}
          onChange={(value, problem) => { setFile(value); setFileProblem(problem); }}
        />
        <ErrorSummary
          errors={errorList([
            ['terminated_at', 'ps-terminate-date', 'Termination date'],
            ['reference', 'ps-terminate-reference', 'Reference'],
            ['reason', 'ps-terminate-reason', 'Reason'],
            ['file', 'ps-terminate-file', 'Termination document'],
          ], errors)}
          message={problems.message}
          attempt={problems.attempt}
          busy={busy}
        />
        <DialogActions busy={busy} onClose={onClose}>
          <button type="submit" className="program-btn danger" disabled={busy || preparing}>{busy ? 'Saving…' : 'Review termination'}</button>
        </DialogActions>
      </form>
      {reviewing && (
        <ConfirmDialog
          {...terminationConfirm({ project, form, fileName: file?.name })}
          onClose={() => setReviewing(false)}
          onConfirm={confirm}
        />
      )}
    </Dialog>
  );
}

function ReopenDialog({ projectId, lifecycle, onClose, onSaved }) {
  const [reason, setReason] = useState('');
  const problems = useSubmitErrors({ reason }, () => reopenErrors({ reason }));
  const { errors } = problems;
  const { busy, save } = useSave(onSaved, { onFail: problems.fail });

  function submit(event) {
    event.preventDefault();
    if (!problems.check()) return;
    save('post', ENDPOINTS.programProjectReopen(projectId), { reason: reason.trim() }, 'Project reopened.');
  }

  return (
    <Dialog title="Reopen project" labelId="ps-reopen-title" busy={busy} onClose={onClose}>
      <form className="pu-form" onSubmit={submit} noValidate>
        <p className="pu-confirm">
          Undo “{lifecycle.status}”? The project goes back to the status its dates give, and spending opens again if it is still
          within its period.
        </p>
        <Field id="ps-reopen-reason" label="Reason" required full error={errors.reason}>
          {(a11y) => <textarea {...a11y} className="program-textarea" maxLength={2000} value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} />}
        </Field>
        <ErrorSummary errors={errorList([['reason', 'ps-reopen-reason', 'Reason']], errors)} message={problems.message} attempt={problems.attempt} busy={busy} />
        <DialogActions busy={busy} onClose={onClose}>
          <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Reopen project'}</button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
