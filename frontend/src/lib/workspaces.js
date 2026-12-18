// One account, many projects, a role per project. A "workspace" is one
// project the user is assigned to with their role there (GET /api/me
// `workspaces`). The active workspace decides the role the whole shell
// works in: sidebar (roleNav), badges, pages and routes. The Program Leader
// has no workspaces (program-wide) and always works as PRG.
//
// The account role (users.role_id) stays the default: it is the role used
// before any project is chosen. Nothing here can add a project or change a
// role; only the Program Leader assigns them (Users and roles).
//
// Kept free of JSX and React so it can be unit-tested.

import { ROLE_MAP, SLUG_TO_CODE } from './roles.js';
import { homeFor } from '../routes/access.js';
import { readProjectChoice, withProject, writeProjectChoice } from './projectChoice.js';

/** Storage "role" under which the last chosen workspace (its project id) is kept. */
export const LAST_WORKSPACE = 'workspace';

/**
 * The user's workspaces, each with its frontend role code: active projects
 * first, then past ones (completed or terminated), each group by code.
 * Rows the frontend cannot place (unknown role) are left out.
 */
export function workspaceList(user) {
  const rows = Array.isArray(user?.workspaces) ? user.workspaces : [];
  return sortWorkspaces(rows
    .map((row) => ({ ...row, role: SLUG_TO_CODE[row?.role_slug] ?? null }))
    .filter((row) => row.role && row.role !== 'PRG' && row.project_id !== undefined && row.project_id !== null));
}

/** Active first, past last; by code (then id) inside each group. Does not change the input. */
export function sortWorkspaces(list) {
  return [...(list ?? [])].sort((a, b) => (
    (a.past ? 1 : 0) - (b.past ? 1 : 0)
    || String(a.code ?? '').localeCompare(String(b.code ?? ''))
    || Number(a.project_id) - Number(b.project_id)
  ));
}

/** "Your projects" and "Past projects" of the switcher menu. */
export function workspaceGroups(list) {
  const sorted = sortWorkspaces(list);
  return { current: sorted.filter((row) => !row.past), past: sorted.filter((row) => row.past) };
}

/** "RP-2026-101 · Researcher". */
export function workspaceLabel(workspace) {
  if (!workspace) return '';
  return [workspace.code, workspace.role_label].filter(Boolean).join(' · ');
}

/**
 * The switcher button's only text: the project code ("RP-2026-101"). The
 * project header's H1 already names the project, so the title is not repeated
 * in the top bar. No project chosen yet: "Choose a project".
 */
export function switcherCode(workspace) {
  if (!workspace) return 'Choose a project';
  return workspace.code || workspace.title || 'Project';
}

/**
 * The switcher button's accessible name and hover text:
 * "Switch project, current: <Title> as <Role>". No project chosen yet:
 * "Choose a project, working as <account role>".
 */
export function switcherLabel(workspace, accountRoleLabel = null) {
  if (!workspace) return accountRoleLabel ? `Choose a project, working as ${accountRoleLabel}` : 'Choose a project';
  const name = workspace.title || workspace.code || 'project';
  return workspace.role_label ? `Switch project, current: ${name} as ${workspace.role_label}` : `Switch project, current: ${name}`;
}

/** Every role code the user may work in: the account role and each project role. */
export function rolesHeld(accountRole, list) {
  const roles = new Set((list ?? []).map((row) => row.role));
  if (accountRole) roles.add(accountRole);
  return roles;
}

/** The workspace on that project (one role per project), optionally only in that role. */
export function findWorkspace(list, projectId, role = null) {
  if (projectId === undefined || projectId === null || projectId === '') return null;
  return (list ?? []).find((row) => String(row.project_id) === String(projectId) && (!role || row.role === role)) ?? null;
}

/** The active state for a workspace: { role, projectId }. */
export function activeFor(workspace) {
  return { role: workspace.role, projectId: workspace.project_id };
}

export function sameActive(a, b) {
  if (!a || !b) return a === b;
  return a.role === b.role && String(a.projectId ?? '') === String(b.projectId ?? '');
}

/** Where the active workspace's role lands, keeping its project: "/dashboard/researcher?project=4". */
export function activeHome(active) {
  if (!active?.role) return '/dashboard';
  return active.projectId ? withProject(homeFor(active.role), active.projectId) : homeFor(active.role);
}

/** Choosing a workspace: its role's home with ?project=. */
export function workspaceHome(workspace) {
  return activeHome(activeFor(workspace));
}

/**
 * Remembers the chosen workspace per user (the last one, for the next
 * sign-in) and as that role's project (lib/projectChoice.js), so every page
 * of the role opens on it. Storage failures are ignored.
 */
export function rememberWorkspace(userId, workspace, store) {
  if (!workspace) return;
  writeProjectChoice(userId, LAST_WORKSPACE, workspace.project_id, store);
  writeProjectChoice(userId, ROLE_MAP[workspace.role]?.slug ?? workspace.role, workspace.project_id, store);
}

/** The last chosen workspace if the user still has it, else null. */
export function lastWorkspace(userId, list, store) {
  return findWorkspace(list, readProjectChoice(userId, LAST_WORKSPACE, store));
}

/** The remembered workspace for one role, else the first one in that role (active ones first). */
export function workspaceForRole(userId, list, role, store) {
  const remembered = readProjectChoice(userId, ROLE_MAP[role]?.slug ?? role, store);
  return findWorkspace(list, remembered, role) ?? sortWorkspaces(list).find((row) => row.role === role) ?? null;
}

/**
 * The workspace a user starts in (after sign-in, or a fresh tab): the last
 * one they chose, else their account role (on their first project in that
 * role, or none yet). The Program Leader always starts as PRG.
 */
export function initialActive(userId, accountRole, list, store) {
  const last = lastWorkspace(userId, list, store);
  if (last) return activeFor(last);
  const first = accountRole ? sortWorkspaces(list).find((row) => row.role === accountRole) : null;
  return { role: accountRole ?? null, projectId: first?.project_id ?? null };
}

/** The active state is still valid: the account role, or one of the user's workspaces. */
export function validActive(active, accountRole, list) {
  if (!active?.role) return false;
  if (active.projectId === null || active.projectId === undefined) return active.role === accountRole;
  return Boolean(findWorkspace(list, active.projectId, active.role));
}

/**
 * Route access for a user with several roles (RoleRoute). A page of role R
 * opens when the user holds R on at least one project, or R is their
 * account role. Returns { active } (the workspace to work in, which may
 * differ from the current one) or { redirect } (another role's page: back
 * to the current workspace's home).
 *
 *  1. ?project= names one of their workspaces whose role may open the page:
 *     that workspace.
 *  2. The current workspace's role may open the page: stay.
 *  3. Another role they hold may: its remembered workspace, else their first
 *     project in that role.
 *  4. Their account role may (no project in it yet): the account role.
 */
export function resolveWorkspace({ allowed = [], active, list = [], accountRole = null, projectParam = null, userId = null, store }) {
  const fromUrl = findWorkspace(list, projectParam);
  if (fromUrl && allowed.includes(fromUrl.role)) return { active: activeFor(fromUrl) };
  if (active?.role && allowed.includes(active.role)) return { active };

  for (const role of allowed) {
    const workspace = workspaceForRole(userId, list, role, store);
    if (workspace) return { active: activeFor(workspace) };
  }
  if (accountRole && allowed.includes(accountRole)) return { active: { role: accountRole, projectId: null } };

  return { redirect: activeHome(active) };
}

/** Where to land after sign-in: the last chosen workspace's home, else the account role's. */
export function landingPath(userId, accountRole, list, store) {
  return activeHome(initialActive(userId, accountRole, list, store));
}
