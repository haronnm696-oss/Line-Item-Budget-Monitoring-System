import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { normalizeRole } from '../lib/roles';
import Landing from '../pages/Landing';

export default function HomeRoute() {
  const { user, homePath } = useAuth();
  const role = normalizeRole(user);

  if (user && role) {
    // The active workspace's home (lib/workspaces.js), else the role's dashboard.
    return <Navigate to={homePath || '/dashboard'} replace />;
  }

  return <Landing />;
}
