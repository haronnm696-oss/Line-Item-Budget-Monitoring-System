import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ACCOUNT_ROLE_OPTIONS, ALL_ACCOUNT_ROLE_OPTIONS } from '../../lib/roles';
import {
  MIDDLE_NAME_HINT,
  MIDDLE_NAME_MAX,
  POSITION_MAX,
  contactNumberCounter,
  contactNumberError,
  isEmailFormat,
  middleNameError,
  nameError,
  positionError,
} from '../../lib/authValidation';
import { displayName, nameParts } from '../../lib/displayName';
import ContactNumberInput from '../ContactNumberInput';
import AcademicUnitFields from '../AcademicUnitFields';
import ErrorSummary from '../ErrorSummary';
import FormField, { FieldError, FormLabel } from '../FormField';
import { academicUnitErrors, academicUnitPayload, unitFormFromUser } from '../../lib/academicUnits';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useAcademicUnits } from '../../lib/useAcademicUnits';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import { projectTabPath } from '../../lib/projectDetailTabs';

/**
 * "Manage" menu for one person: a real menu button (aria-haspopup="menu",
 * aria-expanded). Escape or a click outside closes it and focus returns to
 * the button. Arrow keys move between items.
 */
export function ManageMenu({ user, onEdit, onRole, onAssignments, onStatus }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);
  const menuId = useId();

  function close(returnFocus = true) {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }

  useEffect(() => {
    if (!open) return undefined;
    const first = menuRef.current?.querySelector('[role="menuitem"]:not([aria-disabled="true"])');
    first?.focus();

    function onPointer(event) {
      if (!menuRef.current?.contains(event.target) && !buttonRef.current?.contains(event.target)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [open]);

  function onMenuKeyDown(event) {
    const items = [...(menuRef.current?.querySelectorAll('[role="menuitem"]') ?? [])];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      (event.key === 'Home' ? items[0] : items[items.length - 1])?.focus();
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  }

  function choose(action) {
    setOpen(false);
    action();
  }

  const programWide = user.program_wide;
  const canAssign = user.is_active && !programWide;
  const hasAssignments = (user.assignments ?? []).length > 0;
  // One entry for adding and removing projects: open when there is something to remove or the person can be added.
  const canEditAssignments = hasAssignments || canAssign;
  const assignmentsHint = canEditAssignments
    ? undefined
    : (programWide ? 'Program Leaders already oversee all projects' : 'Reactivate the account first');
  // One Program Leader: the last active one keeps the account and role
  // (hand it over with "Transfer Program Leader role"); nobody deactivates
  // themselves; an inactive Program Leader stays inactive while another is active.
  const lastLeader = Boolean(user.is_last_program_leader);
  const roleHint = lastLeader ? 'The only active Program Leader keeps this role. Use "Transfer Program Leader role".' : undefined;
  const canDeactivate = !user.is_self && !lastLeader;
  const deactivateHint = user.is_self
    ? 'You cannot deactivate your own account'
    : (lastLeader ? 'The only active Program Leader cannot be deactivated' : undefined);
  const canReactivate = user.can_reactivate !== false;
  const reactivateHint = canReactivate ? undefined : 'Another Program Leader is active; the system has one Program Leader';

  return (
    <div className="pu-menu-wrap">
      <button
        ref={buttonRef}
        type="button"
        className="program-btn sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        Manage <span aria-hidden="true">▾</span>
        <span className="pa-sr-only"> {user.name}</span>
      </button>
      {open && (
        <div ref={menuRef} id={menuId} role="menu" aria-label={`Manage ${user.name}`} className="pu-menu" onKeyDown={onMenuKeyDown}>
          <button type="button" role="menuitem" className="pu-menu-item" onClick={() => choose(onEdit)}>
            Edit details
          </button>
          <button
            type="button"
            role="menuitem"
            className="pu-menu-item"
            aria-disabled={lastLeader || undefined}
            title={roleHint}
            onClick={() => !lastLeader && choose(onRole)}
          >
            Change account role
          </button>
          <button
            type="button"
            role="menuitem"
            className="pu-menu-item"
            aria-disabled={!canEditAssignments}
            title={assignmentsHint}
            onClick={() => canEditAssignments && choose(onAssignments)}
          >
            Edit project assignments
          </button>
          <Link role="menuitem" className="pu-menu-item" to={`/program-audit?q=${encodeURIComponent(user.name)}`} onClick={() => setOpen(false)}>
            View in audit log
          </Link>
          <div className="pu-menu-sep" role="separator" />
          {user.is_active ? (
            <button
              type="button"
              role="menuitem"
              className="pu-menu-item danger"
              aria-disabled={!canDeactivate || undefined}
              title={deactivateHint}
              onClick={() => canDeactivate && choose(onStatus)}
            >
              Deactivate account
            </button>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="pu-menu-item"
              aria-disabled={!canReactivate || undefined}
              title={reactivateHint}
              onClick={() => canReactivate && choose(onStatus)}
            >
              Reactivate account
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Shared dialog frame: Escape closes, focus moves into it, overlay click closes. */
function Dialog({ title, labelId, busy, onClose, children }) {
  const panelRef = useRef(null);

  useEffect(() => {
    const first = panelRef.current?.querySelector('input, select, textarea, button:not(.program-icon-btn)');
    first?.focus();
  }, []);

  return (
    <div
      className="program-modal-overlay"
      onClick={busy ? undefined : onClose}
      onKeyDown={(event) => { if (event.key === 'Escape' && !busy) onClose(); }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelId}
    >
      <div ref={panelRef} className="program-modal" onClick={(event) => event.stopPropagation()}>
        <div className="program-modal-head">
          <div className="program-modal-title" id={labelId}>{title}</div>
          <button type="button" className="program-icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * Edit details: first, middle (optional) and last name, email, position,
 * college / unit (required, the same rules as Create account) and contact
 * number (optional). Opens with the saved values, including the college,
 * department or office name; the employee ID is not edited here. The server
 * builds the full name ("First M. Last") from the three name fields. An
 * older account without saved name parts opens with its name split
 * (lib/displayName.js nameParts).
 */
export function EditDetailsDialog({ user, busy, onSave, onClose }) {
  const [initialNames] = useState(() => nameParts(user));
  const [form, setForm] = useState({
    first_name: initialNames.first,
    middle_name: initialNames.middle,
    last_name: initialNames.last,
    position: user.position ?? '',
    email: user.email ?? '',
    contact_number: user.contact_number ?? '',
  });
  // College / unit: starts from the saved values (shown as they are, even if
  // not in the list); a changed pair must come from the list.
  const units = useAcademicUnits();
  const [unitEdit, setUnitEdit] = useState(null);
  const unitForm = unitEdit ?? (units.status === 'ready' ? unitFormFromUser(user, units.data) : null);

  const change = (key, value) => setForm({ ...form, [key]: value });
  const email = form.email.trim().toLowerCase();

  function validate() {
    const next = {};
    // An existing (legacy) email is accepted as it is; the format rule
    // applies only when it is changed. The server checks the same.
    const emailChanged = email !== String(user.email ?? '').trim().toLowerCase();
    // A saved name is kept while unchanged; a changed one must match.
    const firstMessage = form.first_name.trim() ? nameError(form.first_name, { original: initialNames.first }) : 'First name is required.';
    if (firstMessage) next.first_name = firstMessage;
    const middleMessage = middleNameError(form.middle_name, { original: initialNames.middle });
    if (middleMessage) next.middle_name = middleMessage;
    const lastMessage = form.last_name.trim() ? nameError(form.last_name, { original: initialNames.last }) : 'Last name is required.';
    if (lastMessage) next.last_name = lastMessage;
    if (!email) next.email = 'Email is required.';
    else if (emailChanged && !isEmailFormat(email)) next.email = 'Enter a valid email address.';
    const positionMessage = positionError(form.position);
    if (positionMessage) next.position = positionMessage;
    // Optional; an unchanged legacy number is kept, a new or changed one must match.
    const contactError = contactNumberError(form.contact_number, { original: user.contact_number ?? '' });
    if (contactError) next.contact_number = contactError;
    if (unitForm) Object.assign(next, academicUnitErrors(unitForm, units.data, { original: user }));
    else next.college = 'The list of colleges and units has not loaded yet.';
    return next;
  }

  const problems = useSubmitErrors({
    ...form,
    college: unitForm?.college,
    department: unitForm?.department,
    office_name: unitForm?.officeName,
  }, validate);
  const { errors } = problems;

  function submit(event) {
    event.preventDefault();
    if (busy || !problems.check()) return;
    onSave({
      first_name: form.first_name.trim(),
      middle_name: form.middle_name.trim() || null,
      last_name: form.last_name.trim(),
      position: form.position.trim(),
      email,
      contact_number: form.contact_number || null,
      ...academicUnitPayload(unitForm, units.data),
    }, problems.fail);
  }

  const textField = (key, label, type = 'text', autoComplete = undefined, extra = {}) => (
    <FormField id={`pu-edit-${key}`} label={label} required={!extra.optional} optional={extra.optional} hint={extra.hint} error={errors[key]}>
      {(a11y) => (
        <input
          {...a11y}
          className="program-input"
          type={type}
          value={form[key]}
          autoComplete={autoComplete}
          placeholder={extra.placeholder}
          maxLength={extra.maxLength}
          disabled={busy}
          onChange={(event) => change(key, event.target.value)}
        />
      )}
    </FormField>
  );

  // The full name the server will save: "First M. Last".
  const preview = displayName(form.first_name, form.middle_name, form.last_name);

  return (
    <Dialog title={`Edit details · ${user.name}`} labelId="pu-edit-title" busy={busy} onClose={onClose}>
      <form onSubmit={submit} noValidate className="pu-form">
        <div className="program-name-row">
          {textField('first_name', 'First name', 'text', 'off', { placeholder: 'Juan' })}
          {textField('middle_name', 'Middle name', 'text', 'off', {
            optional: true, hint: MIDDLE_NAME_HINT, placeholder: 'Santos', maxLength: MIDDLE_NAME_MAX,
          })}
          {textField('last_name', 'Last name', 'text', 'off', { placeholder: 'Dela Cruz' })}
        </div>
        {preview && <div className="ld-hint" aria-live="polite">Shown as: <strong>{preview}</strong></div>}
        {textField('email', 'Email', 'email', 'off')}
        <FormField id="pu-edit-position" label="Position" required error={errors.position}>
          <input
            id="pu-edit-position"
            className="program-input"
            value={form.position}
            maxLength={POSITION_MAX}
            placeholder="e.g. Instructor I"
            autoComplete="off"
            disabled={busy}
            aria-invalid={Boolean(errors.position) || undefined}
            onChange={(event) => change('position', event.target.value)}
          />
        </FormField>
        <AcademicUnitFields
          units={units}
          form={unitForm ?? { college: '', department: '', officeName: '' }}
          onChange={setUnitEdit}
          errors={errors}
          disabled={busy}
          idPrefix="pu-edit"
          original={user}
          required
        />
        <FormField
          id="pu-edit-contact_number"
          label="Contact number"
          optional
          hint={`${contactNumberCounter(form.contact_number)} · 11 digits starting with 09.`}
          error={errors.contact_number}
        >
          {(a11y) => (
            <ContactNumberInput
              {...a11y}
              className="program-input"
              formatted
              value={form.contact_number}
              disabled={busy}
              onValueChange={(value) => change('contact_number', value)}
            />
          )}
        </FormField>
        {/* Until the list of units loads there is no college field to link to. */}
        <ErrorSummary
          errors={errorList([
            ['first_name', 'pu-edit-first_name', 'First name'],
            ['middle_name', 'pu-edit-middle_name', 'Middle name'],
            ['last_name', 'pu-edit-last_name', 'Last name'],
            // The full name the server builds (on the first name field).
            ['name', 'pu-edit-first_name', 'Name'],
            ['email', 'pu-edit-email', 'Email'],
            ['position', 'pu-edit-position', 'Position'],
            ...(unitForm ? [
              ['college', 'pu-edit-college', 'College or unit'],
              ['department', 'pu-edit-department', 'Department'],
              ['office_name', 'pu-edit-office', 'Office or unit name'],
            ] : []),
            ['contact_number', 'pu-edit-contact_number', 'Contact number'],
          ], errors)}
          message={problems.message}
          attempt={problems.attempt}
          busy={busy}
        />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form>
    </Dialog>
  );
}

export function ChangeRoleDialog({ user, busy, onSave, onClose }) {
  const [role, setRole] = useState(user.role_slug ?? '');
  const [reason, setReason] = useState('');
  const problems = useSubmitErrors({ role, reason });
  const { errors } = problems;
  const current = ALL_ACCOUNT_ROLE_OPTIONS.find((option) => option.slug === user.role_slug)?.label ?? user.role_label;
  const next = ACCOUNT_ROLE_OPTIONS.find((option) => option.slug === role)?.label;
  const unchanged = role === user.role_slug;

  function submit(event) {
    event.preventDefault();
    if (unchanged || user.is_self || !problems.check()) return;
    onSave({ role, reason: reason.trim() || null }, problems.fail);
  }

  return (
    <Dialog title={`Change account role · ${user.name}`} labelId="pu-role-title" busy={busy} onClose={onClose}>
      <form className="pu-form" onSubmit={submit}>
        {user.is_self ? (
          <div className="program-banner info" role="status">You cannot change your own role.</div>
        ) : (
          <>
            <div className="program-field">
              <FormLabel htmlFor="pu-role-select" required>Account role</FormLabel>
              <select id="pu-role-select" className="program-select" value={role} disabled={busy} {...invalidProps('pu-role-select', errors.role)} onChange={(event) => setRole(event.target.value)}>
                {/* Program Leader is never offered; shown only as the current role. */}
                {user.role_slug === 'program-leader' && (
                  <option value="program-leader" disabled>Program Leader (current)</option>
                )}
                {ACCOUNT_ROLE_OPTIONS.map((option) => (
                  <option key={option.slug} value={option.slug}>{option.label}</option>
                ))}
              </select>
              <FieldError id="pu-role-select" message={errors.role} />
            </div>
            <div className="program-field">
              <FormLabel htmlFor="pu-role-reason" optional>Reason</FormLabel>
              <textarea id="pu-role-reason" className="program-textarea" value={reason} disabled={busy} {...invalidProps('pu-role-reason', errors.reason)} onChange={(event) => setReason(event.target.value)} />
              <FieldError id="pu-role-reason" message={errors.reason} />
            </div>
            {!unchanged && (
              <p className="pu-confirm" role="status">
                Change {user.name} from <strong>{current}</strong> to <strong>{next}</strong>? This changes what they can see and do.
                {(user.assignments ?? []).length > 0 && (role === 'program-leader'
                  ? ' A Program Leader has no project assignments: remove theirs first.'
                  : ` Their role on ${user.assignments.length === 1 ? 'their project' : `all ${user.assignments.length} projects`} changes to ${next} too.`)}
              </p>
            )}
          </>
        )}
        <ErrorSummary
          errors={errorList([['role', 'pu-role-select', 'Account role'], ['reason', 'pu-role-reason', 'Reason']], errors)}
          message={problems.message}
          attempt={problems.attempt}
          busy={busy}
        />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          {!user.is_self && (
            <button type="submit" className="program-btn primary" disabled={busy || unchanged}>
              {busy ? 'Saving…' : 'Change role'}
            </button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

export function StatusDialog({ user, busy, onSave, onClose }) {
  const deactivating = user.is_active;
  const [reason, setReason] = useState('');
  const problems = useSubmitErrors({ reason }, () => (
    deactivating && !reason.trim() ? { reason: 'A reason is required to deactivate an account.' } : {}
  ));
  const { errors } = problems;

  function submit(event) {
    event.preventDefault();
    if (busy || !problems.check()) return;
    onSave({ is_active: !deactivating, reason: reason.trim() || null }, problems.fail);
  }

  return (
    <Dialog
      title={`${deactivating ? 'Deactivate' : 'Reactivate'} account · ${user.name}`}
      labelId="pu-status-title"
      busy={busy}
      onClose={onClose}
    >
      <form className="pu-form" onSubmit={submit} noValidate>
        {deactivating && user.is_self ? (
          <div className="program-banner info" role="status">You cannot deactivate your own account.</div>
        ) : (
          <>
            <p className="pu-confirm">
              {deactivating
                ? `${user.name} will be signed out and can no longer log in. Their records and history are kept.`
                : `${user.name} will be able to log in again with their existing password.`}
            </p>
            <div className="program-field">
              <FormLabel htmlFor="pu-status-reason" required={deactivating} optional={!deactivating}>Reason</FormLabel>
              <textarea
                id="pu-status-reason"
                className="program-textarea"
                value={reason}
                disabled={busy}
                {...invalidProps('pu-status-reason', errors.reason)}
                onChange={(event) => setReason(event.target.value)}
              />
              <FieldError id="pu-status-reason" message={errors.reason} />
            </div>
          </>
        )}
        <ErrorSummary errors={errorList([['reason', 'pu-status-reason', 'Reason']], errors)} message={problems.message} attempt={problems.attempt} busy={busy} />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          {!(deactivating && user.is_self) && (
            <button type="submit" className={`program-btn ${deactivating ? 'danger' : 'primary'}`} disabled={busy}>
              {busy ? 'Saving…' : deactivating ? 'Deactivate account' : 'Reactivate account'}
            </button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Transfer Program Leader role: pick an active account, confirm with your
 * password. The person leaves their project teams (a Program Leader
 * oversees every project) and you are deactivated and signed out.
 * candidates: active, non-Program-Leader accounts ({ id, name, role_label, project_ids }).
 */
export function TransferProgramLeaderDialog({ candidates, busy, onSave, onClose }) {
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const problems = useSubmitErrors({ user_id: userId, password }, () => ({
    ...(userId ? {} : { user_id: 'Choose the new Program Leader.' }),
    ...(password ? {} : { password: 'Enter your password to confirm.' }),
  }));
  const { errors } = problems;
  const chosen = (candidates ?? []).find((person) => String(person.id) === userId);
  const projectCount = chosen?.project_ids?.length ?? 0;

  function submit(event) {
    event.preventDefault();
    if (busy || !problems.check()) return;
    onSave({ user_id: Number(userId), password }, problems.fail);
  }

  return (
    <Dialog title="Transfer Program Leader role" labelId="pu-transfer-title" busy={busy} onClose={onClose}>
      <form className="pu-form" onSubmit={submit} noValidate>
        <p className="pu-confirm">
          The system has one Program Leader. The person you choose becomes the Program Leader;
          your account is then deactivated and you are signed out.
        </p>
        <div className="program-field">
          <FormLabel htmlFor="pu-transfer-user" required>New Program Leader</FormLabel>
          <select
            id="pu-transfer-user"
            className="program-select"
            value={userId}
            disabled={busy}
            {...invalidProps('pu-transfer-user', errors.user_id)}
            onChange={(event) => setUserId(event.target.value)}
          >
            <option value="">Choose an active account</option>
            {(candidates ?? []).map((person) => (
              <option key={person.id} value={String(person.id)}>
                {person.name}{person.role_label ? ` · ${person.role_label}` : ''}
              </option>
            ))}
          </select>
          <FieldError id="pu-transfer-user" message={errors.user_id} />
        </div>
        {chosen && (
          <p className="pu-confirm" role="status">
            <span aria-hidden="true">ℹ</span>{' '}
            {projectCount > 0
              ? `${chosen.name} is removed from ${projectCount === 1 ? 'their project team' : `their ${projectCount} project teams`}, because a Program Leader oversees every project. Their records and history are kept. If they are the only Project Leader of an ongoing project, choose a new Project Leader in that project's set-up first.`
              : `${chosen.name} has no project assignments.`}
          </p>
        )}
        <div className="program-field">
          <FormLabel htmlFor="pu-transfer-password" required>Your password</FormLabel>
          <input
            id="pu-transfer-password"
            type="password"
            className="program-input"
            autoComplete="current-password"
            value={password}
            disabled={busy}
            {...invalidProps('pu-transfer-password', errors.password)}
            onChange={(event) => setPassword(event.target.value)}
          />
          <FieldError id="pu-transfer-password" message={errors.password} />
        </div>
        <ErrorSummary
          errors={errorList([['user_id', 'pu-transfer-user', 'New Program Leader'], ['password', 'pu-transfer-password', 'Your password']], errors)}
          message={problems.message}
          attempt={problems.attempt}
          busy={busy}
        />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn danger" disabled={busy}>
            {busy ? 'Transferring…' : 'Transfer and sign out'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function messageOf(error, fallback) {
  return error?.response?.data?.errors?.reason?.[0]
    || error?.response?.data?.message
    || fallback;
}

/** Warning for an older row whose role differs from the account role. */
export function MismatchWarning({ assignment, user }) {
  return (
    <p className="pu-mismatch" role="note">
      <span aria-hidden="true">⚠</span> Role on this project differs from the account role
      <span className="pu-mismatch-sub"> ({assignment.role_label ?? 'No role'} here, {user.role_label} account)</span>
    </p>
  );
}

/**
 * One assignment in the "Edit project assignments" dialog. The role on the
 * project is the account role (read-only); an older row whose role differs
 * gets a warning and "Fix". Also: remove the person from the project
 * (confirmation + required reason). Pay is kept under Personnel on the
 * project page, not here.
 */
function AssignmentRow({ user, assignment, programWide, onFix, onRemove, onDone }) {
  const [removing, setRemoving] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(''); // of "Fix"
  const problems = useSubmitErrors({ reason }, () => (
    reason.trim() ? {} : { reason: 'A reason is required to remove someone from a project.' }
  ));
  const reasonId = `pu-asg-${assignment.project_id}-reason`;

  async function run(action, message, fail) {
    setBusy(true);
    setError('');
    try {
      await action();
      onDone(message);
    } catch (requestError) {
      fail(requestError, messageOf(requestError, 'Unable to save this change.'));
    } finally {
      setBusy(false);
    }
  }

  function confirmRemove(event) {
    event.preventDefault();
    if (busy || !problems.check()) return;
    run(
      () => onRemove(assignment.project_id, reason.trim()),
      `Removed from ${assignment.project}.`,
      (failure, message) => problems.fail(failure?.response?.data?.errors?.reason ? { reason: message } : {}, message),
    );
  }

  return (
    <li className="pu-asg-row">
      <div className="pu-asg-head">
        <Link className="au-link" to={`/program-projects/${assignment.project_id}`}>
          {assignment.project} · {assignment.project_code}
        </Link>
        <div className="au-sub">as {assignment.role_label ?? 'No role'}</div>
      </div>

      {!programWide && assignment.role_mismatch && !removing && (
        <div className="pu-asg-fix">
          <MismatchWarning assignment={assignment} user={user} />
          <button
            type="button"
            className="program-btn primary sm"
            disabled={busy}
            onClick={() => run(() => onFix(assignment.project_id), `Role on ${assignment.project} set to ${user.role_label}.`, (_failure, message) => setError(message))}
          >
            {busy ? 'Fixing…' : `Fix: make it ${user.role_label}`}
            <span className="pa-sr-only"> on {assignment.project}</span>
          </button>
        </div>
      )}

      {!programWide && !removing && (
        <div className="pu-asg-pay">
          <Link className="au-link" to={projectTabPath(assignment.project_id, 'team', 'personnel')}>
            Pay and Special Order: Personnel on the project page
          </Link>
        </div>
      )}

      {removing ? (
        <form className="program-reject" onSubmit={confirmRemove} noValidate>
          <p className="pu-confirm">
            Remove {assignment.project} from this person&apos;s assignments? Their expenses, approvals and audit history stay linked to them.
          </p>
          <div className="program-field">
            <FormLabel htmlFor={reasonId} required>Reason</FormLabel>
            <textarea
              id={reasonId}
              className="program-textarea"
              value={reason}
              disabled={busy}
              {...invalidProps(reasonId, problems.errors.reason)}
              onChange={(event) => setReason(event.target.value)}
            />
            <FieldError id={reasonId} message={problems.errors.reason} />
          </div>
          <ErrorSummary errors={errorList([['reason', reasonId, 'Reason']], problems.errors)} message={problems.message} attempt={problems.attempt} busy={busy} />
          <div className="program-reject-actions">
            <button type="button" className="program-btn" disabled={busy} onClick={() => { setRemoving(false); setReason(''); problems.reset(); }}>
              Cancel
            </button>
            <button type="submit" className="program-btn danger" disabled={busy}>
              {busy ? 'Removing…' : 'Confirm removal'}
            </button>
          </div>
        </form>
      ) : (
        <>
          {error && <p className="program-error" role="alert">{error}</p>}
          <button type="button" className="pp-clear pu-remove" disabled={busy} onClick={() => { setRemoving(true); setError(''); }}>
            Remove from project
          </button>
        </>
      )}
    </li>
  );
}

/**
 * "Edit project assignments": add a project (through the shared Assign to
 * project dialog, `onAdd`) and fix or remove existing ones.
 */
export function AssignmentsDialog({ user, onAdd, onFix, onRemove, onChanged, onClose }) {
  const [notice, setNotice] = useState('');
  const assignments = user.assignments ?? [];
  const canAdd = user.is_active && !user.program_wide;

  return (
    <Dialog title={`Edit project assignments · ${user.name}`} labelId="pu-asg-title" busy={false} onClose={onClose}>
      <div className="pu-form">
        {user.program_wide && (
          <div className="program-banner info" role="status">
            Program Leaders do not need project assignments. They oversee all projects; you can remove these rows.
          </div>
        )}
        {!user.program_wide && (
          <p className="au-muted">Uses the account role ({user.role_label}).</p>
        )}
        <div aria-live="polite">
          {notice && <div className="program-banner ok">{notice}</div>}
        </div>
        {assignments.length === 0 ? (
          <p className="au-muted">No project assignments.</p>
        ) : (
          <ul className="pu-asg-list">
            {assignments.map((assignment) => (
              <AssignmentRow
                key={`${assignment.project_id}-${assignment.role_slug}`}
                user={user}
                assignment={assignment}
                programWide={user.program_wide}
                onFix={onFix}
                onRemove={onRemove}
                onDone={(message) => { setNotice(message); onChanged(); }}
              />
            ))}
          </ul>
        )}
        {!user.program_wide && !user.is_active && (
          <p className="au-muted">Reactivate the account to add a project.</p>
        )}
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose}>Close</button>
          {canAdd && onAdd && (
            <button type="button" className="program-btn primary" onClick={onAdd}>Add to a project</button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
