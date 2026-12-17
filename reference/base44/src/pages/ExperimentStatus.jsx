import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Download, Copy, Check, Play, Square, Users, FlaskConical, Loader2, Link2, AlertTriangle } from 'lucide-react';
import { base44 } from '@/api/base44Client';
import { adminCall } from '@/lib/labAdmin';
export default function ExperimentStatus() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState('');

  const expQuery = useQuery({ queryKey: ['experiment', id], queryFn: () => adminCall('adminExperiments', { action: 'get', id }).then(d => d.experiment), refetchInterval: 5000 });
  // Participants and the load counter are closed to the browser, so both arrive
  // through the overview function, which checks the admin password.
  const overviewQuery = useQuery({ queryKey: ['overview', id], queryFn: () => adminCall('experimentOverview', { experiment_id: id }), refetchInterval: 5000 });

  const exp = expQuery.data;
  const intCounts = overviewQuery.data?.counts || { completed: 0, in_progress: 0, incomplete: 0 };
  const counts = overviewQuery.data?.participants || { waiting: 0, playing: 0, done: 0, excluded: 0, total: 0 };
  const rateCount = overviewQuery.data?.rateLimit || 0;

  const setStatus = async status => { await adminCall('adminExperiments', { action: 'set_status', id, status }); await qc.invalidateQueries({ queryKey: ['experiment', id] }); await qc.invalidateQueries({ queryKey: ['experiments'] }); };

  const copyLink = () => { navigator.clipboard.writeText(`${window.location.origin}/join/${id}`); setCopied(true); setTimeout(() => setCopied(false), 2000); };

  const downloadCsv = (csv, filename) => { const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url); };

  const handleExport = async () => {
    setExporting(true); setExportMsg('');
    try {
      const adminPassword = sessionStorage.getItem('lab_admin_password');
      const res = await base44.functions.invoke('exportData', { experiment_id: id, admin_password: adminPassword });
      const d = res.data;
      downloadCsv(d.summary, `${exp.title}_interactions.csv`);
      setTimeout(() => downloadCsv(d.events, `${exp.title}_events.csv`), 500);
      setTimeout(() => downloadCsv(d.participants, `${exp.title}_participants.csv`), 1000);
      setExportMsg(`הורדו ${d.counts.interactions} אינטראקציות, ${d.counts.events} אירועים, ${d.counts.participants} משתתפים`);
    } catch (e) { setExportMsg('שגיאה בייצוא: ' + (e.response?.data?.error || e.message)); }
    finally { setExporting(false); }
  };

  if (expQuery.isPending) return <div className="page-loading"><Loader2 className="animate-spin" />טוען נתוני ניסוי…</div>;
  if (expQuery.error || !exp) return <div className="form-error">לא ניתן לטעון את הניסוי.<Link to="/experiments">חזרה</Link></div>;

  const statusLabels = { planned: 'בתכנון', active: 'פעיל', closed: 'סגור' };

  return <><Link className="back-link" to="/experiments"><ArrowRight size={16} /> חזרה לניסויים</Link>
    <div className="page-heading"><div><span className="eyebrow page-eyebrow">מעקב וניהול</span><h1>{exp.title}</h1><p>{exp.game_title}</p></div><span className={`status-badge status-${exp.status === 'active' ? 'approved' : exp.status === 'closed' ? 'draft' : 'pending'}`}>{statusLabels[exp.status]}</span></div>
    <div className="status-controls-panel panel"><div className="section-row"><h2>בקרת מצב</h2></div><div className="status-controls">{exp.status !== 'active' && <button className="btn btn-primary" onClick={() => setStatus('active')}><Play size={16} /> פתיחת הניסוי</button>}{exp.status !== 'closed' && <button className="btn btn-secondary" onClick={() => setStatus('closed')}><Square size={16} /> סגירת הניסוי</button>}{exp.status === 'closed' && <button className="btn btn-secondary" onClick={() => setStatus('planned')}><ArrowRight size={16} /> החזרה לתכנון</button>}</div>
      <div className="link-box"><label>קישור השתתפות</label><div className="link-row"><code dir="ltr">{window.location.origin}/join/{id}</code><button className="icon-button" onClick={copyLink}>{copied ? <Check size={17} /> : <Copy size={16} />}</button></div></div></div>
    <div className="section-title"><h2>נתוני משתתפים</h2><span>מתעדכן אוטומטית</span></div>
    <div className="status-stats">{[{ label: 'ממתינים לשידוך', value: counts.waiting, icon: Users, color: 'amber' }, { label: 'משחקים כעת', value: counts.playing, icon: Play, color: 'teal' }, { label: 'השלימו', value: counts.done, icon: Check, color: 'green' }, { label: 'נפסלו/נשרו', value: counts.excluded, icon: Square, color: 'slate' }].map(({ label, value, icon: Icon, color }) => <div className="status-stat" key={label}><div className="stat-top"><span>{label}</span><span className={`stat-icon ${color}`}><Icon size={18} strokeWidth={1.7} /></span></div><strong>{value}</strong></div>)}</div>
    <div className="section-title"><h2>נתוני אינטראקציות</h2></div>
    <div className="status-stats">{[{ label: 'הושלמו', value: intCounts.completed, color: 'green' }, { label: 'בעיצומן', value: intCounts.in_progress, color: 'teal' }, { label: 'לא הושלמו', value: intCounts.incomplete, color: 'slate' }].map(({ label, value, color }) => <div className="status-stat" key={label}><div className="stat-top"><span>{label}</span><span className={`stat-icon ${color}`}><FlaskConical size={18} strokeWidth={1.7} /></span></div><strong>{value}</strong></div>)}</div>
    <div className="section-title"><h2>עומס מערכת</h2><span>10 הדקות האחרונות</span></div>
    <div className="panel" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '14px 18px' }}>
      <AlertTriangle size={18} style={{ color: rateCount > 0 ? '#b45309' : '#8b928a' }} />
      <span style={{ fontSize: 14 }}>שגיאות עומס (429): <strong>{rateCount}</strong></span>
      {rateCount > 0 && <span style={{ fontSize: 12, color: '#b45309' }}>עומס בזמן אמת — ייתכן שיותר מדי משתתפים על אותה כתובת IP</span>}
    </div>
    <div className="section-title"><h2>ייצוא נתונים</h2><span>קובצי CSV לניתוח</span></div>
    <div className="panel export-panel"><div className="export-info"><Download size={24} /><div><h3>הורדת נתוני הניסוי</h3><p>שלושה קבצים: סיכום אינטראקציות, אירועים מפורטים, ומשתתפים.</p></div></div><button className="btn btn-primary" disabled={exporting || counts.total === 0} onClick={handleExport}>{exporting ? <Loader2 size={17} className="animate-spin" /> : <Download size={16} />} ייצוא ל־CSV</button>{exportMsg && <div className="export-msg">{exportMsg}</div>}</div>
  </>;
}