import { useEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { rolesFor } from './access';
import { resolveWorkspace, sameActive } from '../lib/workspaces';
import AppLoading from '../components/AppLoading';

/**
 * Keeps a route inside one or more roles. One account can hold different
 * roles on different projects (lib/workspaces.js): a page of role R opens
 * when the user holds R on a project or as their account role, and the
 * shell then works in that role (the ?project= one, the remembered one, or
 * their first project in R). Another role's page sends them back to the
 * current workspace's home instead of a blank 403 screen. Authentication
 * itself still belongs to ProtectedRoute.
 */
export default function RoleRoute({ allow, path, children }) {
  const { user, checking, active, workspaces, setActiveWorkspace } = useAuth();
  const location = useLocation();

  // Roles come from an explicit list or from the route table (routes/access.js).
  const roles = allow ?? rolesFor(path ?? '');
  const projectParam = new URLSearchParams(location.search).get('project');
  const result = user
    ? resolveWorkspace({ allowed: roles, active, list: workspaces, accountRole: user.account_role, projectParam, userId: user.id })
    : null;
  const next = result?.active ?? null;
  const switching = Boolean(next) && !sameActive(next, active);
  const nextRole = next?.role ?? null;
  const nextProject = next?.projectId ?? null;

  useEffect(() => {
    if (switching) setActiveWorkspace({ role: nextRole, projectId: nextProject });
  }, [switching, nextRole, nextProject, setActiveWorkspace]);

  if (checking) return <AppLoading />;
  if (!user) return <Navigate to="/login" replace />;
  if (result.redirect) return <Navigate to={result.redirect} replace />;
  // One render while the shell moves to the page's workspace.
  if (switching) return null;

  return children;
}
