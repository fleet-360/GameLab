import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Lock, Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
export default function AdminLogin() {
  const navigate = useNavigate(), qc = useQueryClient();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async e => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const session = await api.admin.login(password);
      qc.setQueryData(['adminSession'], session);
      navigate('/', { replace: true });
    } catch (err) { setError(err.message || 'שגיאת התחברות'); }
    finally { setBusy(false); }
  };
  return <div className="admin-login-page" dir="rtl"><form className="admin-login-card" onSubmit={submit}><div className="admin-login-icon"><Lock size={28} /></div><h1>כניסת מנהל</h1><p>הזינו סיסמה לניהול הניסויים</p><label className="field" style={{ marginBottom: 16 }}>סיסמה<input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} autoFocus required /></label>{error && <div className="form-error" role="alert" style={{ marginBottom: 16 }}>{error}</div>}<button className="btn btn-primary" style={{ width: '100%' }} disabled={busy || !password} type="submit">{busy ? <Loader2 size={17} className="animate-spin" /> : <Lock size={16} />} כניסה</button></form></div>;
}
