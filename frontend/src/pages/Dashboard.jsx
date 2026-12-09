import { useAuth } from '../context/AuthContext';
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { normalizeRole } from '../lib/roles';

// Post-login role routing: each role lands on its own dashboard URL
// (ROUTE_BY_ROLE in routes/access.js). A user with several project roles
// lands on the active workspace's dashboard, with its ?project= (homePath,
// lib/workspaces.js).

export default function Dashboard() {
  const { user, homePath } = useAuth();
  const navigate = useNavigate();
  const code = normalizeRole(user);

  useEffect(() => {
    if (!code) return;
    navigate(homePath || '/dashboard', { replace: true });
  }, [code, homePath, navigate]);

  return null;
}
