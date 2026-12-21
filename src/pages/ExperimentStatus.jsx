import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Download, Copy, Check, Play, Square, Users, FlaskConical, Loader2, CalendarDays } from 'lucide-react';
import { api } from '@/lib/api';
import { formatJerusalem } from '@/lib/jerusalem-time';
const statusLabels = { planned: 'בתכנון', active: 'פעיל', closed: 'סגור' };
// Status, the join link and the windows work now; the live monitor and the CSV exports arrive in stage 5.
export default function ExperimentStatus() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false), [statusError, setStatusError] = useState(''), [exportMsg, setExportMsg] = useState('');
  const expQuery = useQuery({ queryKey: ['experiment', id], queryFn: () => api.admin.getExperiment(id), refetchInterval: 5000 });
  const monitorQuery = useQuery({ queryKey: ['monitor', id], queryFn: () => api.admin.experimentMonitor(id), retry: false, refetchInterval: q => (q.state.error ? false : 5000) });
  const exp = expQuery.data;
  const intCounts = monitorQuery.data?.counts || { completed: 0, in_progress: 0, incomplete: 0 };
  const counts = monitorQuery.data?.participants || { waiting: 0, playing: 0, done: 0, excluded: 0, total: exp?.participant_count ?? 0 };
  const setStatus = async status => {
    setStatusError('');
    try { const saved = await api.admin.setExperimentStatus(id, status); qc.setQueryData(['experiment', id], saved); await qc.invalidateQueries({ queryKey: ['experiments'] }); }
    catch (e) { setStatusError(e.message); }
  };
  const joinLink = `${window.location.origin}/join/${id}`;
  const copyLink = () => { navigator.clipboard.writeText(joinLink).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }, () => null); };
  const handleExport = () => { setExportMsg(''); try { window.location.assign(api.admin.exportUrl(id, 'interactions')); } catch (e) { setExportMsg(e.message); } };

  if (expQuery.isPending) return <div className="page-loading"><Loader2 className="animate-spin" />טוען נתוני ניסוי…</div>;
  if (expQuery.error || !exp) return <div className="form-error">לא ניתן לטעון את הניסוי.<Link to="/experiments">חזרה</Link></div>;
  return <><Link className="back-link" to="/experiments"><ArrowRight size={16} /> חזרה לניסויים</Link>
    <div className="page-heading"><div><span className="eyebrow page-eyebrow">מעקב וניהול</span><h1>{exp.title}</h1><p>{exp.game_title}</p></div><span className={`status-badge status-${exp.status === 'active' ? 'approved' : exp.status === 'closed' ? 'draft' : 'pending'}`}>{statusLabels[exp.status]}</span></div>
    <div className="status-controls-panel panel"><div className="section-row"><h2>בקרת מצב</h2></div><div className="status-controls">{exp.status !== 'active' && <button className="btn btn-primary" onClick={() => setStatus('active')}><Play size={16} /> פתיחת הניסוי</button>}{exp.status !== 'closed' && <button className="btn btn-secondary" onClick={() => setStatus('closed')}><Square size={16} /> סגירת הניסוי</button>}{exp.status === 'closed' && <button className="btn btn-secondary" onClick={() => setStatus('planned')}><ArrowRight size={16} /> החזרה לתכנון</button>}</div>{statusError && <div className="form-error" role="alert">{statusError}</div>}
      <div className="link-box"><label>קישור השתתפות</label><div className="link-row"><code dir="ltr">{joinLink}</code><button className="icon-button" aria-label="העתקת הקישור" onClick={copyLink}>{copied ? <Check size={17} /> : <Copy size={16} />}</button></div></div></div>
    <div className="section-title"><h2>חלונות השתתפות</h2><span>שעון ישראל</span></div>
    <div className="panel" style={{ padding: '14px 18px' }}>{exp.windows.map(w => <div className="date-cell" style={{ fontSize: 13, padding: '6px 0', display: 'flex', gap: 10, alignItems: 'center' }} key={w.id}><CalendarDays size={15} /><b>חלון {w.window_index + 1}</b><span>הצטרפות {formatJerusalem(w.join_opens_at)} – {formatJerusalem(w.join_closes_at)}</span><span>· סיום המפגש {formatJerusalem(w.session_ends_at)}</span><span>· {w.participant_count === 1 ? 'משתתף אחד' : `${w.participant_count} משתתפים`}</span></div>)}</div>
    <div className="section-title"><h2>נתוני משתתפים</h2><span>{monitorQuery.error ? 'בקרוב' : 'מתעדכן אוטומטית'}</span></div>
    {monitorQuery.error && <div className="info-note mb-5">{monitorQuery.error.message} עד אז מוצג כאן רק מספר המשתתפים שהצטרפו: {exp.participant_count}.</div>}
    <div className="status-stats">{[{ label: 'ממתינים לשידוך', value: counts.waiting, icon: Users, color: 'amber' }, { label: 'משחקים כעת', value: counts.playing, icon: Play, color: 'teal' }, { label: 'השלימו', value: counts.done, icon: Check, color: 'green' }, { label: 'נפסלו/נשרו', value: counts.excluded, icon: Square, color: 'slate' }].map(({ label, value, icon: Icon, color }) => <div className="status-stat" key={label}><div className="stat-top"><span>{label}</span><span className={`stat-icon ${color}`}><Icon size={18} strokeWidth={1.7} /></span></div><strong>{monitorQuery.error ? '—' : value}</strong></div>)}</div>
    <div className="section-title"><h2>נתוני אינטראקציות</h2></div>
    <div className="status-stats">{[{ label: 'הושלמו', value: intCounts.completed, color: 'green' }, { label: 'בעיצומן', value: intCounts.in_progress, color: 'teal' }, { label: 'לא הושלמו', value: intCounts.incomplete, color: 'slate' }].map(({ label, value, color }) => <div className="status-stat" key={label}><div className="stat-top"><span>{label}</span><span className={`stat-icon ${color}`}><FlaskConical size={18} strokeWidth={1.7} /></span></div><strong>{monitorQuery.error ? '—' : value}</strong></div>)}</div>
    <div className="section-title"><h2>ייצוא נתונים</h2><span>קובצי CSV לניתוח</span></div>
    <div className="panel export-panel"><div className="export-info"><Download size={24} /><div><h3>הורדת נתוני הניסוי</h3><p>שלושה קבצים: סיכום אינטראקציות, אירועים מפורטים, ומשתתפים.</p></div></div><button className="btn btn-primary" onClick={handleExport}><Download size={16} /> ייצוא ל־CSV</button>{exportMsg && <div className="export-msg" role="alert">{exportMsg}</div>}</div>
  </>;
}
