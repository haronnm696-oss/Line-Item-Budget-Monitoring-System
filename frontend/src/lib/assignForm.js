/**
 * State rules of the "Assign to project" form: user, project and the role
 * on that project. One account can hold different roles on different
 * projects, but one role per project (the server refuses a second one). The
 * role starts as the chosen person's account role.
 *
 * The form must start clean every time it opens. It used to keep its state
 * while closed, so an earlier failed attempt's "required" message stayed on
 * screen next to a full selection; a change now also clears that message.
 */

export const ASSIGN_REQUIRED = 'Choose a user and a project.';
export const ASSIGN_ROLE_REQUIRED = 'Choose a role on this project.';

/** "Role on this project": the four project roles, in this order. Never Program Leader. */
export const ASSIGN_ROLE_OPTIONS = [
  { slug: 'project-leader', label: 'Project Leader' },
  { slug: 'researcher', label: 'Researcher' },
  { slug: 'research-assistant', label: 'Research Assistant' },
  { slug: 'finance-admin', label: 'Finance/Admin Staff' },
];

const ROLE_SLUGS = ASSIGN_ROLE_OPTIONS.map((option) => option.slug);

/**
 * Only these projects take new assignments: every status but Completed and
 * Terminated (the server checks the same, ProjectLeaderRule::isActive).
 */
export const ASSIGNABLE_STATUSES = ['Ongoing', 'Planning', 'Extended', 'For closeout'];

export function canAssignTo(project) {
  return ASSIGNABLE_STATUSES.includes(project?.status);
}

/**
 * A clean form. `defaultProjectId` preselects the project (the Team's "Add
 * member" on a project page); `defaultUserId` the person (Users and roles).
 * `role` is empty until changed: the person's account role is used.
 */
export function initialAssignForm(defaultUserId = '', defaultProjectId = '') {
  return {
    userId: defaultUserId ? String(defaultUserId) : '',
    projectId: defaultProjectId ? String(defaultProjectId) : '',
    role: '',
    error: '',
  };
}

export function assignFormReducer(state, action) {
  switch (action.type) {
    case 'open':
      return initialAssignForm(action.userId, action.projectId);
    case 'change': {
      const value = action.value == null ? '' : String(action.value);
      // Another person: the role goes back to their account role.
      const reset = action.field === 'userId' && value !== state.userId ? { role: '' } : {};
      return { ...state, ...reset, [action.field]: value, error: '' };
    }
    case 'invalid':
      return { ...state, error: action.error };
    default:
      return state;
  }
}

/** The role on the project: the one chosen, else the person's account role (when it can go on a project). */
export function assignRole(state, user) {
  if (state?.role) return state.role;
  return ROLE_SLUGS.includes(user?.role_slug) ? user.role_slug : '';
}

export const NO_PROJECTS_LEFT = 'No other projects to add.';

/** Why a Project Leader cannot be added to a project that already has one (the server refuses the same). */
export function leaderTakenReason(project) {
  return `Already led by ${project.leader.name}. A project has one Project Leader.`;
}

/** The active project the person already leads (ProjectLeaderRule: one at a time), or null. */
export function ledProject(user) {
  return (user?.assignments ?? []).find((row) => row.role_slug === 'project-leader' && row.active !== false) ?? null;
}

/** Same message as the server (ProjectLeaderRule::message). */
export function leadsAnotherReason(user, led) {
  return `${user.name} already leads ${led.project_code}. A Project Leader leads one active project at a time.`;
}

/**
 * The project options for one person: active projects they are not already
 * on (`user.project_ids`; one role per project). As Project Leader (`role`,
 * default their account role), a project that already has another leader
 * stays listed but disabled with `reason`, and so does every project while
 * they lead another active one. With no person chosen yet, every active
 * project is listed.
 *
 * projects: [{ id, title, code, status, leader: { id, name } | null }]
 */
export function projectChoices(projects = [], user = null, role = user?.role_slug) {
  const assigned = new Set((user?.project_ids ?? []).map(String));
  const isLeader = Boolean(user) && role === 'project-leader';
  const led = isLeader ? ledProject(user) : null;
  return projects
    .filter((project) => canAssignTo(project) && !assigned.has(String(project.id)))
    .map((project) => {
      const taken = isLeader && project.leader && String(project.leader.id) !== String(user.id);
      const reason = led ? leadsAnotherReason(user, led) : taken ? leaderTakenReason(project) : '';
      return { ...project, disabled: Boolean(reason), reason };
    });
}

/**
 * What a submit sends: { payload } or { error }. `users` are the assignable
 * users ({ id, role_slug }); the payload carries the role on the project.
 * With `projects`, the chosen project must be one of that person's enabled
 * choices for that role.
 */
export function assignSubmission(state, users = [], projects = null) {
  if (!state.userId || !state.projectId) return { error: ASSIGN_REQUIRED };
  const user = users.find((row) => String(row.id) === String(state.userId));
  if (!user) return { error: 'This user cannot be assigned. Reload the page and try again.' };
  const role = assignRole(state, user);
  if (!role) return { error: ASSIGN_ROLE_REQUIRED };
  if (projects) {
    const choices = projectChoices(projects, user, role);
    if (choices.length === 0) return { error: NO_PROJECTS_LEFT };
    const choice = choices.find((project) => String(project.id) === String(state.projectId));
    if (!choice) return { error: ASSIGN_REQUIRED };
    if (choice.disabled) return { error: choice.reason };
  }
  return { payload: { user_id: Number(state.userId), project_id: Number(state.projectId), role } };
}

/** "Already on: RP-2026-101 as Project Leader · RP-2026-104 as Researcher", or '' when on none. */
export function alreadyOnText(user) {
  const parts = alreadyOnParts(user);
  return parts.length ? `Already on: ${parts.join(' · ')}` : '';
}

/** Each "<CODE> as <Role>" on its own, so the modal keeps each one on one line. */
export function alreadyOnParts(user) {
  return (user?.assignments ?? [])
    .filter((row) => row.project_code || row.project)
    .map((row) => `${row.project_code || row.project} as ${row.role_label ?? 'No role'}`);
}
