import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { normalizeRole } from '../lib/roles';
import { useApiData } from '../lib/useApiData';
import { pickProject, projectRoleFor } from '../lib/myProjects';
import { readProjectChoice, requestedProject, withProject, writeProjectChoice } from '../lib/projectChoice';
import { apiGet } from '../api/http';
import { ENDPOINTS } from '../api/endpoints';
import RoleShell from './RoleShell';
import { RoleBadgesContext } from './roleBadges';
import { ROLE_NAV } from './roleNav';

const BADGE_LABEL = {
  requests: (count) => `${count} request${count === 1 ? '' : 's'} decided since you last looked`,
  tracking: (count) => `${count} in routing or waiting for a check`,
  documents: (count) => `${count} new document${count === 1 ? '' : 's'} to review`,
};

/** Which badge endpoint each role uses, and how its counts map to nav badges. */
const BADGE_SOURCE = {
  // Project Leader: Project requests = decisions not seen yet; Documents = the
  // Research Assistants' files still "New" (the review never holds up routing).
  PL: {
    role: 'project-leader',
    url: ENDPOINTS.leaderBadges,
    read: (data) => ({ requests: Number(data?.requests) || 0, documents: Number(data?.documents) || 0 }),
  },
  // Research Assistant: Tracking = in routing or waiting for a check (same query as the Overview KPI).
  RA: {
    role: 'research-assistant',
    url: ENDPOINTS.assistantBadges,
    read: (data) => ({ tracking: Number(data?.tracking) || 0 }),
  },
};

/**
 * The project the role's pages show: ?project=, else the active workspace's
 * project (the top-bar switcher, lib/workspaces.js), else the one
 * remembered for the role, else the first one (lib/useAssignedProject.js
 * uses the same rule). It drives the sidebar badges and links, which keep
 * it in ?project= for every role. A valid ?project= that arrives by link is
 * remembered too.
 */
function useRoleProject(code) {
  const { user, active } = useAuth();
  const location = useLocation();
  const role = projectRoleFor(code);
  const projects = useApiData(role ? ENDPOINTS.projects : null);
  const fromUrl = new URLSearchParams(location.search).get('project');
  const workspaceProject = active?.role === code && active?.projectId ? String(active.projectId) : null;
  const remembered = workspaceProject ?? (role === 'project-leader' ? null : readProjectChoice(user?.id, role));
  const picked = role ? pickProject(projects.data, requestedProject(fromUrl, remembered), role) : { projects: [], project: null };
  const projectId = picked.project?.id ?? null;

  useEffect(() => {
    if (role && fromUrl && projectId && String(projectId) === String(fromUrl)) {
      writeProjectChoice(user?.id, role, projectId);
    }
  }, [fromUrl, projectId, user?.id, role]);

  return { projectId };
}

/**
 * Sidebar badges for the project the page shows. Project Leader: My
 * requests = decisions not seen yet. Research Assistant: Tracking = in
 * routing or waiting for a check. Finance/Admin has none (nothing waits for
 * them). Reloaded on every navigation and when a page calls
 * refreshBadges(). A failed count never breaks the shell.
 */
function useProjectBadges(code, projectId) {
  const source = BADGE_SOURCE[code] ?? null;
  const location = useLocation();
  const [badges, setBadges] = useState({});
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!projectId || !source) return undefined;
    let alive = true;
    apiGet(source.url(projectId))
      .then((data) => { if (alive) setBadges(source.read(data)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [projectId, source, location.pathname, location.search, tick]);

  const refreshBadges = useCallback(() => setTick((value) => value + 1), []);
  const take = useCallback((counts) => setBadges((current) => ({ ...current, ...counts })), []);

  return { badges: projectId && source ? badges : {}, refreshBadges, setBadges: take };
}

/**
 * Shell for the Project Leader, Research Assistant, Finance/Admin and
 * Researcher pages: the same shell as the Program Leader, with that role's
 * menu. The Project Leader and Research Assistant have badge counts. The role is the active workspace's (lib/workspaces.js):
 * the workspace switcher in the top bar changes project and role together,
 * and the sidebar links keep that project in ?project=.
 */
export default function RoleLayout() {
  const { user, roleInfo } = useAuth();
  const code = normalizeRole(user) ?? 'RES';
  const roleLabel = roleInfo?.label ?? 'Account';
  const current = useRoleProject(code);
  const badgeState = useProjectBadges(code, current.projectId);

  return (
    <RoleBadgesContext.Provider value={badgeState}>
      <RoleShell
        navGroups={ROLE_NAV[code] ?? ROLE_NAV.RES}
        navLabel={`${roleLabel} navigation`}
        badges={badgeState.badges}
        badgeLabel={(key, count) => (BADGE_LABEL[key] ?? ((n) => `${n}`))(count)}
        fallbackName={roleLabel}
        navTo={(to) => withProject(to, current.projectId)}
      />
    </RoleBadgesContext.Provider>
  );
}
