import { Navigate, Outlet } from 'react-router-dom';
export default function AdminGate() {
  const authed = sessionStorage.getItem('lab_admin_authed') === 'true';
  return authed ? <Outlet /> : <Navigate to="/admin-login" replace />;
}