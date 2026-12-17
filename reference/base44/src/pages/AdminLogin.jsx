import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { base44 } from '@/api/base44Client';
import { Lock, Loader2 } from 'lucide-react';
export default function AdminLogin() {
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async e => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const res = await base44.functions.invoke('adminLogin', { password });
      if (res.data?.ok) {
        sessionStorage.setItem('lab_admin_authed', 'true');
        sessionStorage.setItem('lab_admin_password', password);
        navigate('/');
      } else setError('סיסמה שגויה');
    } catch (err) { setError(err.response?.data?.error || 'שגיאת התחברות'); }
    finally { setBusy(false); }
  };
  return <div className="admin-login-page" dir="rtl"><form className="admin-login-card" onSubmit={submit}><div className="admin-login-icon"><Lock size={28} /></div><h1>כניסת מנהל</h1><p>הזינו סיסמה לניהול הניסויים</p><label className="field" style={{ marginBottom: 16 }}>סיסמה<input type="password" value={password} onChange={e => setPassword(e.target.value)} autoFocus required /></label>{error && <div className="form-error" style={{ marginBottom: 16 }}>{error}</div>}<button className="btn btn-primary" style={{ width: '100%' }} disabled={busy || !password} type="submit">{busy ? <Loader2 size={17} className="animate-spin" /> : <Lock size={16} />} כניסה</button></form></div>;
}