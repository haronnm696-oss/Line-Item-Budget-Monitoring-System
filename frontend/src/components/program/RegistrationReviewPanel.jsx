import { useState } from 'react';
import { decideRegistration } from '../../api/program';
import DetailModal from '../DetailModal';
import ErrorSummary from '../ErrorSummary';
import { FieldError, FormLabel } from '../FormField';
import ProgramPill from './ProgramPill';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import { projectName, registrationApproveConfirm, rejectSummaryText } from '../../lib/confirmSummaries';
import ConfirmDialog from '../assistant/ConfirmDialog';
import { ACCOUNT_ROLE_OPTIONS, assignableRoleOptions } from '../../lib/roles';
import {
  ONE_PROJECT_TRIMMED,
  canAddProjectRow,
  registrationProjectChoices,
  rowsForRole,
  singleProjectRole,
} from '../../lib/registrationAssignments';
import {
  REQUEST_GONE,
  canApprove,
  emailVerified,
  formatContactDisplay,
  nameInitials,
  requestedRole,
  submittedText,
} from '../../lib/registrationReview';

const NOTHING_SAVED = 'Nothing was saved. Fix the highlighted field and try again.';

let nextRowKey = 1;
const newRow = () => ({ key: nextRowKey++, project_id: '' });

function fieldErrorsFrom(error) {
  const errors = error?.response?.data?.errors ?? {};
  return Object.fromEntries(Object.entries(errors).map(([key, messages]) => [key, messages?.[0]]));
}

/**
 * Review one pending registration: the applicant's details, then approve
 * with an account role and optional project assignments (saved together;
 * if one row is wrong nothing is saved and that row shows why), or reject
 * with a required reason. The applicant is emailed either way.
 * The role is the one the applicant chose on Create account (shown, not
 * chosen here); older requests without one still get the "Choose a role"
 * select. A request already decided elsewhere (409) or gone (404) closes
 * the modal through onGone.
 */
export default function RegistrationReviewPanel({ user, projects, accountRoles, onClose, onDecided, onGone }) {
  const roleOptions = assignableRoleOptions(accountRoles?.length ? accountRoles : ACCOUNT_ROLE_OPTIONS);
  const chosen = requestedRole(user);

  const [role, setRole] = useState(chosen?.slug ?? '');
  // A requested Project Leader starts with its one project slot.
  const [rows, setRows] = useState(() => (chosen ? rowsForRole([], chosen.slug, newRow).rows : []));
  const [rejecting, setRejecting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [trimNote, setTrimNote] = useState('');

  const roleLabel = chosen?.label ?? roleOptions.find((option) => option.slug === role)?.label ?? '';
  // A Project Leader leads one project: one slot, no "+ Add project", and
  // projects that already have a Project Leader are disabled.
  const singleProject = singleProjectRole(role);
  const projectChoices = registrationProjectChoices(projects, role);
  const approveEnabled = canApprove(role, busy);

  function validate(decision) {
    const local = {};
    if (decision === 'approved') {
      if (!canApprove(role)) local.role = 'Choose a role.';
      rows.forEach((row, index) => {
        // The Project Leader's one slot may stay empty (no project yet).
        if (!row.project_id && !singleProject) local[`assignments.${index}.project_id`] = 'Choose a project.';
        const blocked = projectChoices.find((project) => String(project.id) === String(row.project_id) && project.disabled);
        if (blocked) local[`assignments.${index}.project_id`] = blocked.reason;
      });
    } else if (!reason.trim()) {
      local.remarks = 'A reason for rejection is required.';
    }
    return local;
  }

  const problems = useSubmitErrors({
    role,
    remarks: reason,
    assignments: rows.map((row) => row.project_id).join(','),
    ...Object.fromEntries(rows.flatMap((row, index) => [
      [`assignments.${index}.project_id`, row.project_id],
      [`assignments.${index}.role`, `${role}|${row.project_id}`],
    ])),
  }, validate);
  const fieldErrors = problems.errors;
  const hasErrors = Object.values(fieldErrors).some(Boolean);

  function updateRow(key, patch) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function addRow() {
    setRows((current) => [...current, newRow()]);
  }

  function changeRole(next) {
    const result = rowsForRole(rows, next, newRow, role);
    setRows(result.rows);
    setTrimNote(result.trimmed ? ONE_PROJECT_TRIMMED : '');
    setRole(next);
  }

  // Approve: the checks first, then a confirmation with the account and its projects.
  function askApprove() {
    if (busy || !problems.check('approved')) return;
    setConfirming(true);
  }

  const chosenProjectNames = rows
    .map((row) => projects?.find((project) => String(project.id) === String(row.project_id)))
    .filter(Boolean)
    .map(projectName);

  async function submit(decision) {
    if (busy) return;
    if (!problems.check(decision)) return;

    setBusy(true);
    try {
      const payload = decision === 'approved'
        ? {
          decision,
          // A chosen role is not sent: the server approves with it.
          role: chosen ? '' : role,
          // The role on each project is the account role, so rows carry the project only.
          assignments: rows
            .filter((row) => row.project_id || !singleProject)
            .map((row) => ({ project_id: Number(row.project_id) })),
        }
        : { decision, remarks: reason.trim() };
      const data = await decideRegistration(user.id, payload);
      onDecided(data?.message || (decision === 'approved' ? `${user.name} approved.` : `${user.name}'s registration was rejected.`));
    } catch (failure) {
      const status = failure?.response?.status;
      // Already approved or rejected (another tab, a double-click) or gone.
      if (status === 409 || status === 404) {
        onGone?.(REQUEST_GONE);
        return;
      }
      const fields = fieldErrorsFrom(failure);
      problems.fail(fields, Object.keys(fields).length
        ? NOTHING_SAVED
        : failure?.response?.data?.message || 'Could not save. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const actions = rejecting ? (
    <>
      <button type="button" className="program-btn" disabled={busy} onClick={() => { setRejecting(false); problems.reset(); }}>
        Cancel
      </button>
      <button type="button" className="program-btn is-danger-outline" disabled={busy} aria-busy={busy || undefined} onClick={() => submit('rejected')}>
        {busy ? 'Rejecting…' : 'Confirm rejection'}
      </button>
    </>
  ) : (
    <>
      <button type="button" className="program-btn is-danger-outline" disabled={busy} onClick={() => { setRejecting(true); problems.reset(); }}>
        Reject
      </button>
      <button
        type="button"
        className="program-btn primary"
        disabled={!approveEnabled}
        aria-busy={busy || undefined}
        aria-describedby={!role ? 'rr-approve-hint' : undefined}
        onClick={askApprove}
      >
        {busy ? 'Approving…' : 'Approve'}
      </button>
    </>
  );

  const unit = [user.college, user.department].filter(Boolean).join(' · ') || '—';

  return (
    <>
    <DetailModal
      titleId="rr-panel-title"
      className="rr-modal"
      title={user.name}
      eyebrow="Pending registration"
      icon={nameInitials(user.name)}
      chips={(
        <>
          <ProgramPill value="Pending" />
          <span className="dm-wait">{submittedText(user.created_at)}</span>
        </>
      )}
      hint="The applicant gets an email either way."
      actions={actions}
      footerNotice={problems.attempt > 0 || rejecting ? (
        <ErrorSummary
          errors={errorList([
            ['role', 'rr-role', 'Role'],
            ...rows.flatMap((row, index) => [
              [`assignments.${index}.project_id`, `rr-project-${row.key}`, `Project ${index + 1}`],
              [`assignments.${index}.role`, `rr-project-${row.key}`, `Project ${index + 1}`],
            ]),
            ['remarks', 'rr-reason', 'Reason for rejection'],
          ], fieldErrors)}
          message={problems.message === NOTHING_SAVED && !hasErrors ? '' : problems.message}
          attempt={problems.attempt}
          busy={busy}
        />
      ) : null}
      dirty={rejecting && reason.trim() !== ''}
      closeDisabled={busy}
      onClose={onClose}
    >
      <dl className="ld-fields rr-fields">
        {/* The title shows "First M. Last"; the full middle name is here. */}
        <div><dt>Middle name</dt><dd>{user.middle_name || 'None'}</dd></div>
        <div>
          <dt>Email</dt>
          <dd className="rr-email">
            <span>{user.email}</span>
            {emailVerified(user) && (
              <span className="rr-verified"><span aria-hidden="true">✓</span> Verified</span>
            )}
          </dd>
        </div>
        <div><dt>Contact number</dt><dd>{formatContactDisplay(user.contact_number)}</dd></div>
        {/* Create account no longer asks for a position; older requests still have one. */}
        {user.position && <div><dt>Position</dt><dd>{user.position}</dd></div>}
        <div><dt>College · Department</dt><dd>{unit}</dd></div>
      </dl>

      {!rejecting && (
        <>
          <div className="rr-divider" role="presentation"><span>Approve as</span></div>
          {chosen ? (
            // Read-only: approval uses this role. tabIndex lets the error summary focus it.
            <div className="program-field" role="group" aria-labelledby="rr-role-label">
              <FormLabel as="span" id="rr-role-label">Role (chosen by the applicant)</FormLabel>
              <span className="rr-chosen-role" id="rr-role" tabIndex={-1}>{chosen.label}</span>
              <FieldError id="rr-role" message={fieldErrors.role} />
            </div>
          ) : (
            <div className="program-field">
              <FormLabel htmlFor="rr-role" required>Role</FormLabel>
              <select
                id="rr-role"
                className="program-select"
                value={role}
                disabled={busy}
                required
                {...invalidProps('rr-role', fieldErrors.role)}
                onChange={(event) => changeRole(event.target.value)}
              >
                <option value="">Choose a role</option>
                {roleOptions.map((option) => (
                  <option key={option.slug} value={option.slug}>{option.label}</option>
                ))}
              </select>
              <FieldError id="rr-role" message={fieldErrors.role} />
              {!role && <p className="pa-sr-only" id="rr-approve-hint">Choose a role to approve.</p>}
            </div>
          )}

          {rows.length > 0 && (
            <ol className="rr-rows" aria-label="Projects">
              {rows.map((row, index) => {
                const projectError = fieldErrors[`assignments.${index}.project_id`];
                const roleError = fieldErrors[`assignments.${index}.role`];
                const rowError = projectError || roleError;
                return (
                  <li key={row.key} className={`rr-row${rowError ? ' has-error' : ''}`}>
                    <div className="program-field">
                      {/* Required unless one project is allowed ("No project yet"). */}
                      <FormLabel htmlFor={`rr-project-${row.key}`} required={!singleProject}>Project {index + 1}</FormLabel>
                      <select
                        id={`rr-project-${row.key}`}
                        className="program-select"
                        value={row.project_id}
                        disabled={busy}
                        {...invalidProps(`rr-project-${row.key}`, rowError)}
                        onChange={(event) => updateRow(row.key, { project_id: event.target.value })}
                      >
                        <option value="">{singleProject ? 'No project yet' : 'Choose a project'}</option>
                        {projectChoices.map((project) => (
                          <option key={project.id} value={String(project.id)} disabled={project.disabled}>
                            {project.title}{project.code ? ` · ${project.code}` : ''}
                            {project.disabled ? ` — ${project.short}` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    {roleLabel && <p className="pu-ro-value rr-row-role">as {roleLabel}</p>}
                    {!singleProject && <button
                      type="button"
                      className="program-btn"
                      disabled={busy}
                      aria-label={`Remove project ${index + 1}`}
                      onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}
                    >
                      Remove
                    </button>}
                    {rowError && (
                      <p className="program-error rr-row-error" id={`rr-project-${row.key}-error`}>
                        Project {index + 1}: {rowError}
                      </p>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          {singleProject && trimNote && (
            <p className="ld-muted" role="status"><span aria-hidden="true">ℹ</span> {trimNote}</p>
          )}
          <div className="rr-add">
            {canAddProjectRow(role) && (
              <button type="button" className="program-btn rr-add-btn" disabled={busy || projects.length === 0} onClick={addRow}>
                + Add project
              </button>
            )}
            <span className="ld-muted">Optional — you can also add projects later from Manage.</span>
          </div>
        </>
      )}

      {rejecting && (
        <div className="program-field">
          <p className="pa-return-summary">{rejectSummaryText(user)}</p>
          <FormLabel htmlFor="rr-reason" required>Reason for rejection</FormLabel>
          <textarea
            id="rr-reason"
            className="program-textarea"
            value={reason}
            disabled={busy}
            maxLength={2000}
            {...invalidProps('rr-reason', fieldErrors.remarks)}
            placeholder="Tell the applicant why this request was rejected. They will see it in the email."
            onChange={(event) => setReason(event.target.value)}
          />
          <FieldError id="rr-reason" message={fieldErrors.remarks} />
        </div>
      )}
    </DetailModal>
    {confirming && (
      <ConfirmDialog
        {...registrationApproveConfirm(user, { roleLabel, projectNames: chosenProjectNames })}
        onClose={() => setConfirming(false)}
        onConfirm={() => { setConfirming(false); submit('approved'); }}
      />
    )}
    </>
  );
}
