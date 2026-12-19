import { createContext, useContext, useEffect, useMemo, useState, useCallback } from 'react';
import {
  login as loginApi,
  logout as logoutApi,
  fetchCurrentUser,
  register as registerApi,
  forgotPassword as forgotPasswordApi,
  resetPassword as resetPasswordApi,
  verifyResetCode as verifyResetCodeApi,
} from '../api/auth';
import { ROLE_MAP, normalizeRole } from '../lib/roles';
import { activeHome, findWorkspace, initialActive, rememberWorkspace, validActive, workspaceHome, workspaceList } from '../lib/workspaces';

const AuthContext = createContext(null);

const STORAGE_KEY = 'lib_user';

function withNormalizedRole(u) {
  if (!u) return u;
  const code = normalizeRole(u);
  return code ? { ...u, role: code } : u;
}

function readStoredUser() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return withNormalizedRole(raw ? JSON.parse(raw) : null);
  } catch {
    return null;
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(readStoredUser);
  // Stale-while-revalidate: with a user saved in this tab (a page refresh),
  // the pages open at once while GET /api/me confirms the session in the
  // background (a 401 signs out, see lib:unauthorized below). The server
  // still checks every request. Without one, the loading view waits for it.
  const [checking, setChecking] = useState(() => !readStoredUser());

  useEffect(() => {
    // On first load, ask the backend whether a Sanctum session is still
    // valid (e.g. after a page refresh). No-ops in mock mode.
    fetchCurrentUser().then((serverUser) => {
      if (serverUser) persistUser(serverUser);
      setChecking(false);
    });
  }, []);

  function persistUser(u) {
    const normalized = withNormalizedRole(u);
    setUser(normalized);
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  }

  const signIn = useCallback(async (email, password, remember = false) => {
    const u = await loginApi(email, password, remember);
    persistUser(u);
    const normalized = withNormalizedRole(u);
    // Where to land: the last chosen workspace, else the account role's home.
    const start = initialActive(normalized?.id, normalizeRole(normalized), workspaceList(normalized));
    return { ...normalized, home: activeHome(start) };
  }, []);

  const signOut = useCallback(async () => {
    await logoutApi();
    setUser(null);
    sessionStorage.removeItem(STORAGE_KEY);
  }, []);

  const signUp = useCallback(async (credentials) => {
    // Registration creates a pending account. It deliberately does not start
    // a session or persist a user until a Program Leader assigns a role.
    return registerApi(credentials);
  }, []);

  const requestPasswordReset = useCallback(async (email) => {
    return await forgotPasswordApi(email);
  }, []);

  const verifyResetCode = useCallback(async (payload) => {
    return await verifyResetCodeApi(payload);
  }, []);

  const resetPassword = useCallback(async (payload) => {
    return await resetPasswordApi(payload);
  }, []);

  // After a profile change (e.g. the photo), keep the signed-in user in step
  // with the server's payload.
  const updateUser = useCallback((serverUser) => {
    if (serverUser) persistUser(serverUser);
  }, []);

  useEffect(() => {
    const onUnauthorized = () => { setUser(null); sessionStorage.removeItem(STORAGE_KEY); };
    window.addEventListener('lib:unauthorized', onUnauthorized);
    return () => window.removeEventListener('lib:unauthorized', onUnauthorized);
  }, []);

  // The workspace (project + role) the shell works in (lib/workspaces.js).
  // Kept with the user id, so another sign-in starts from its own choice.
  const [chosen, setChosen] = useState(null);
  const accountRole = normalizeRole(user);
  const userId = user?.id ?? null;
  const workspaces = useMemo(() => workspaceList(user), [user]);
  const active = useMemo(() => {
    if (!user) return null;
    if (chosen && chosen.userId === userId && validActive(chosen, accountRole, workspaces)) {
      return { role: chosen.role, projectId: chosen.projectId };
    }
    return initialActive(userId, accountRole, workspaces);
  }, [user, chosen, userId, accountRole, workspaces]);

  // Work in this state ({ role, projectId }); a project one is remembered.
  const setActiveWorkspace = useCallback((next) => {
    if (!next?.role) return;
    const workspace = findWorkspace(workspaces, next.projectId, next.role);
    if (workspace) rememberWorkspace(userId, workspace);
    setChosen({ role: next.role, projectId: next.projectId ?? null, userId });
  }, [workspaces, userId]);

  /** The switcher: work in this workspace; returns its home to navigate to. */
  const switchWorkspace = useCallback((workspace) => {
    setActiveWorkspace({ role: workspace.role, projectId: workspace.project_id });
    return workspaceHome(workspace);
  }, [setActiveWorkspace]);

  // Every page reads user.role: it is the ACTIVE workspace's role, so the
  // sidebar, badges and pages follow the switcher. account_role keeps the
  // account role (the default role).
  const effectiveUser = useMemo(() => (
    user && active?.role ? { ...user, role: active.role, account_role: accountRole, workspaces } : user
  ), [user, active, accountRole, workspaces]);

  const roleCode = normalizeRole(effectiveUser);
  const roleInfo = roleCode ? ROLE_MAP[roleCode] : null;
  const workspace = active ? findWorkspace(workspaces, active.projectId, active.role) : null;

  return (
    <AuthContext.Provider
      value={{
        user: effectiveUser, roleInfo, checking, signIn, signOut, signUp, requestPasswordReset, verifyResetCode, resetPassword, updateUser,
        workspaces, active, workspace, homePath: activeHome(active), setActiveWorkspace, switchWorkspace,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
