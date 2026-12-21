import { useQuery } from '@tanstack/react-query';
import { Navigate, Outlet } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { api } from '@/lib/api';

// The server decides: every admin route checks the session cookie (rule 15). The gate only asks
// whether there is one, and sends the browser to the sign-in when the answer is 401.
export default function AdminGate() {
  const session = useQuery({ queryKey: ['adminSession'], queryFn: api.admin.session, retry: false, staleTime: 60_000 });
  if (session.isPending) return <div className="page-loading" dir="rtl"><Loader2 className="animate-spin" />בודקים את הכניסה…</div>;
  if (session.isError) {
    if (session.error.status === 401) return <Navigate to="/admin-login" replace />;
    return <div className="admin-login-page" dir="rtl"><div className="admin-login-card"><div className="form-error" role="alert">{session.error.message}</div><button className="btn btn-secondary" onClick={() => session.refetch()}>ניסיון נוסף</button></div></div>;
  }
  return <Outlet />;
}
