import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import AppLoading from '../components/AppLoading';

export default function ProtectedRoute() {
  const { user, checking } = useAuth();

  if (checking) return <AppLoading />;
  if (!user) return <Navigate to="/login" replace />;

  return <Outlet />;
}
