import { useReducer } from 'react';
import { FieldError, FormLabel } from '../FormField';
import ErrorSummary from '../ErrorSummary';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import { ASSIGN_ROLE_OPTIONS, ASSIGN_ROLE_REQUIRED, NO_PROJECTS_LEFT, alreadyOnParts, assignFormReducer, assignRole, assignSubmission, initialAssignForm, projectChoices } from '../../lib/assignForm';

/**
 * Assign to project: user, project and the role on that project (default:
 * the person's account role). One account can hold different roles on
 * different projects, one role per project. Mount it only while open, so
 * each open starts clean (see lib/assignForm.js). `defaultProjectId`
 * preselects the project (Team > Add member on a project page).
 */
export default function ProgramAssignUserModal({ users = [], projects = [], busy = false, defaultUserId = '', defaultProjectId = '', onSave, onClose }) {
  const [form, dispatch] = useReducer(assignFormReducer, null, () => initialAssignForm(defaultUserId, defaultProjectId));

  // Program Leaders are program-wide and never listed (the server leaves them out too).
  const activeUsers = users.filter((user) => user.is_active && user.role_slug !== 'program-leader');
  const selectedUser = activeUsers.find((user) => String(user.id) === form.userId) ?? null;
  const role = assignRole(form, selectedUser);
  // Leaves out projects the person is already on; as Project Leader, greys
  // out (with the reason) projects that already have a leader, and every
  // project while they lead another active one.
  const choices = projectChoices(projects, selectedUser, role);
  const disabledChoices = choices.filter((project) => project.disabled);
  const projectValue = choices.some((project) => !project.disabled && String(project.id) === form.projectId) ? form.projectId : '';
  const alreadyOn = alreadyOnParts(selectedUser);
  const result = assignSubmission(form, activeUsers, projects);
  // The one message of a refused submit, on each field it is about.
  const roleMissing = result.error === ASSIGN_ROLE_REQUIRED;
  const problems = useSubmitErrors({ user_id: form.userId, project_id: projectValue, role }, () => ({
    ...(roleMissing ? { role: result.error } : {}),
    ...(result.error && !roleMissing && !selectedUser ? { user_id: result.error } : {}),
    ...(result.error && !roleMissing && (selectedUser || !projectValue) ? { project_id: result.error } : {}),
  }));
  const { errors } = problems;
  // The same message is written once, under the first field.
  const sameError = Boolean(errors.user_id) && errors.user_id === errors.project_id;
  const projectHint = disabledChoices.length ? 'assign-project-taken' : undefined;
  const projectDescription = errors.project_id ? `${sameError ? 'assign-user' : 'assign-project'}-error` : undefined;

  function handleSubmit(event) {
    event.preventDefault();
    if (!problems.check()) return;
    onSave(result.payload, problems.fail);
  }

  const change = (field) => (event) => dispatch({ type: 'change', field, value: event.target.value });

  return (
    <div className="program-modal-overlay" onClick={busy ? undefined : onClose} role="dialog" aria-modal="true" aria-labelledby="program-assign-title">
      <div className="program-modal" onClick={(event) => event.stopPropagation()}>
        <div className="program-modal-head">
          <div>
            <div className="program-modal-title" id="program-assign-title">Assign to project</div>
            <p className="program-card-sub">A person has one role per project; it can differ from project to project.</p>
          </div>
          <button type="button" className="program-icon-btn" onClick={onClose} aria-label="Close">×</button>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="program-field">
            <FormLabel htmlFor="assign-user" required>User</FormLabel>
            <select id="assign-user" name="user_id" className="program-select" value={form.userId} disabled={busy} {...invalidProps('assign-user', errors.user_id)} onChange={change('userId')}>
              <option value="">Select a user</option>
              {activeUsers.map((user) => (
                <option key={user.id} value={String(user.id)}>{user.name} ({user.email})</option>
              ))}
            </select>
            <FieldError id="assign-user" message={errors.user_id} />
            {activeUsers.length === 0 && <div className="program-muted">No active users available.</div>}
            <div className="program-muted">Program Leaders oversee every project and are not assigned to one.</div>
          </div>

          {/* Role before Project: the project list and its leader checks follow the role. */}
          <div className="program-field" style={{ marginTop: 14 }}>
            <FormLabel htmlFor="assign-role" required>Role on this project</FormLabel>
            <select
              id="assign-role"
              name="role"
              className="program-select"
              value={role}
              disabled={busy || !selectedUser}
              {...invalidProps('assign-role', errors.role)}
              onChange={change('role')}
            >
              {!role && <option value="">Choose a user first</option>}
              {ASSIGN_ROLE_OPTIONS.map((option) => (
                <option key={option.slug} value={option.slug}>{option.label}</option>
              ))}
            </select>
            <FieldError id="assign-role" message={errors.role} />
            {selectedUser?.role_label && (
              <div className="program-muted">Their account role is {selectedUser.role_label}.</div>
            )}
            {alreadyOn.length > 0 && (
              // Lines break only between projects, never inside "<CODE> as <Role>".
              <p className="program-muted" role="note" aria-live="polite">
                Already on:{' '}
                {alreadyOn.map((part, index) => (
                  <span key={part}>
                    {index > 0 && ' · '}
                    <span className="assign-already-on">{part}</span>
                  </span>
                ))}
              </p>
            )}
          </div>

          <div className="program-field" style={{ marginTop: 14 }}>
            <FormLabel htmlFor="assign-project" required>Project</FormLabel>
            {choices.length === 0 ? (
              <p className="program-muted" id="assign-project-none" role="status">
                {selectedUser ? NO_PROJECTS_LEFT : 'No active projects available.'}
              </p>
            ) : (
              <>
                <select
                  id="assign-project"
                  name="project_id"
                  className="program-select"
                  value={projectValue}
                  disabled={busy}
                  aria-invalid={Boolean(errors.project_id) || undefined}
                  aria-describedby={[projectDescription, projectHint].filter(Boolean).join(' ') || undefined}
                  onChange={change('projectId')}
                >
                  <option value="">Select a project</option>
                  {choices.map((project) => (
                    <option key={project.id} value={String(project.id)} disabled={project.disabled}>
                      {project.title} ({project.code}){project.disabled && project.leader ? ` — led by ${project.leader.name}` : ''}
                    </option>
                  ))}
                </select>
                {!sameError && <FieldError id="assign-project" message={errors.project_id} />}
                {disabledChoices.length > 0 && (
                  <ul className="program-muted" id="assign-project-taken">
                    {disabledChoices.map((project) => (
                      <li key={project.id}><span aria-hidden="true">⊘ </span>{project.code}: {project.reason}</li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>

          {/* With no project to choose there is no list to link to: its message is a plain line. */}
          <ErrorSummary
            errors={errorList([
              ['user_id', 'assign-user', 'User'],
              ['role', 'assign-role', 'Role on this project'],
              ...(choices.length ? [['project_id', 'assign-project', 'Project']] : []),
            ], errors)}
            message={problems.message}
            attempt={problems.attempt}
            busy={busy}
          />

          <div className="program-modal-actions">
            <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="program-btn primary" disabled={busy}>
              {busy ? 'Assigning…' : 'Assign'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
