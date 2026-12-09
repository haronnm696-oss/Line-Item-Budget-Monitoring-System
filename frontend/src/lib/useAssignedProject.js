import { useSearchParams } from 'react-router-dom';
import { ENDPOINTS } from '../api/endpoints';
import { useAuth } from '../context/AuthContext';
import { normalizeRole } from './roles';
import { pickProject, projectRoleFor } from './myProjects';
import { readProjectChoice, requestedProject } from './projectChoice';
import { useApiData } from './useApiData';

/**
 * The project a page works on: one of the user's projects for their role
 * (see lib/myProjects.js, the one "my projects" rule), chosen with
 * ?project=, else the active workspace's project (the top-bar switcher,
 * lib/workspaces.js) or the one remembered for the role
 * (lib/projectChoice.js), else the first one.
 *
 * `role` (a project role slug) defaults to the signed-in user's role, so
 * every page of a role (Overview, Line-item budget, Transactions, Reports…)
 * lists the same projects. The Program Leader gets every project. Pages
 * have no picker of their own: the top bar has the one picker.
 */
export function useAssignedProject({ role } = {}) {
  const { user, active } = useAuth();
  const [searchParams] = useSearchParams();
  const state = useApiData(ENDPOINTS.projects);
  const effectiveRole = role === undefined ? projectRoleFor(normalizeRole(user)) : role;
  // The active workspace's project when it is in this role (the top-bar
  // switcher, lib/workspaces.js), else the one remembered for the role. The
  // Project Leader leads one project (lib/leaderRule.js): no remembered choice.
  const workspaceProject = active?.projectId && projectRoleFor(active.role) === effectiveRole ? String(active.projectId) : null;
  const remembered = workspaceProject ?? (effectiveRole === 'project-leader' ? null : readProjectChoice(user?.id, effectiveRole));
  const requested = requestedProject(searchParams.get('project'), remembered);
  const { projects, project, others, past } = pickProject(state.data, requested, effectiveRole);

  // others / past: the Project Leader's other active projects (older data) and completed ones.
  return { state, projects, project, projectId: project?.id ?? null, role: effectiveRole, others, past };
}
