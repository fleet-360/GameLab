import React from 'react';
import { NavLink, Outlet, useLocation, useNavigate, Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { LayoutDashboard, Shapes, FlaskConical, ArrowUpLeft, Sparkles } from 'lucide-react';
const nav = [{ to: '/', label: 'סקירה כללית', icon: LayoutDashboard }, { to: '/games', label: 'המשחקים שלי', icon: Shapes }, { to: '/experiments', label: 'הניסויים שלי', icon: FlaskConical }];
export default function LabLayout() {
  const { pathname } = useLocation(), navigate = useNavigate(), qc = useQueryClient();
  // Logout ends the session on the server; whatever the answer, the browser forgets its data.
  const logout = async () => { await api.admin.logout().catch(() => null); qc.clear(); navigate('/admin-login', { replace: true }); };
  const title = pathname.startsWith('/games') ? 'המשחקים שלי' : pathname.startsWith('/experiments') ? 'הניסויים שלי' : 'סקירה כללית';
  return <div className="lab-shell" dir="rtl">
    <aside className="lab-sidebar">
      <Link to="/" className="brand"><span className="brand-symbol"><i /><i /></span><div><strong>דיאדה<span>.</span></strong><small>מעבדה למשחקים דו־שחקניים</small></div></Link>
      <div className="sidebar-label">סביבת המחקר שלך</div>
      <nav>{nav.map(({ to, label, icon: Icon }) => <NavLink end={to === '/'} key={to} to={to} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}><Icon size={19} strokeWidth={1.7} /><span>{label}</span><span className="nav-dot" /></NavLink>)}</nav>
      <div className="sidebar-note"><Sparkles size={20} /><strong>שאלות גדולות. שני שחקנים.</strong><p>מקום אחד לתכנון משחקים ולבניית ניסויים בהתנהגות ובקבלת החלטות.</p><Link to="/games/new">ליצירת המשחק הראשון <ArrowUpLeft size={15} /></Link></div>
      <div className="sidebar-bottom"><span className="workspace-avatar">ד</span><div><b>מנהל מחובר</b><small>מערכת מלאה · ניסויים חיים</small></div><button className="logout-btn" onClick={logout}>התנתקות</button></div>
    </aside>
    <div className="lab-main"><header className="lab-topbar"><span>סביבת עבודה <span className="crumb-slash">/</span> <b>{title}</b></span><div className="topbar-end"><span className="build-label">גרסת בנייה</span><span className="topbar-divider" /><span>{new Date().toLocaleDateString('he-IL', { day: 'numeric', month: 'long', year: 'numeric' })}</span><span className="top-avatar">ד</span></div></header><main className="page-content"><Outlet /></main><footer className="lab-footer"><span>דיאדה · מחקר מתחיל באינטראקציה</span></footer></div>
  </div>;
}