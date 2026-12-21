import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Download, Copy, Check, Play, Square, Users, FlaskConical, Loader2, CalendarDays, Wifi, Gauge, UserX, LogOut } from 'lucide-react';
import { api } from '@/lib/api';
import { formatJerusalem, formatJerusalemTime } from '@/lib/jerusalem-time';

const statusLabels = { planned: 'בתכנון', active: 'פעיל', closed: 'סגור' };
const windowStates = {
  upcoming: { label: 'טרם נפתח', badge: 'status-draft' },
  joining: { label: 'ההצטרפות פתוחה', badge: 'status-approved' },
  session: { label: 'ההצטרפות נסגרה, המפגש נמשך', badge: 'status-pending' },
  ended: { label: 'הסתיים', badge: 'status-draft' },
};
const reasonLabels = {
  quiz_failed: 'נכשלו פעמיים בבדיקת ההבנה',
  missed_both_chances: 'החמיצו את שתי ההזדמנויות לבחירה',
  no_heartbeat: 'התנתקו כשהיה תורם',
  turn_not_seen: 'לא ראו את תורם',
  left_while_waiting: 'עזבו בזמן ההמתנה לשידוך',
};
// The three files, in the order of CLAUDE.md's export columns.
const exportFiles = [
  { file: 'participants.csv', label: 'משתתפים' },
  { file: 'interactions.csv', label: 'סיכום אינטראקציות' },
  { file: 'events.csv', label: 'אירועים מפורטים' },
];
const flag = isTest => (isTest ? 'מבחן' : 'למידה');

function Stat({ label, value, icon: Icon, color, hint }) {
  return <div className="status-stat"><div className="stat-top"><span>{label}</span><span className={`stat-icon ${color}`}><Icon size={18} strokeWidth={1.7} /></span></div><strong>{value}</strong>{hint && <small className="stat-hint">{hint}</small>}</div>;
}

function Player({ player, holds }) {
  return <span className={holds ? 'monitor-player monitor-turn' : 'monitor-player'}><b dir="auto">{player.identifier}</b> · אינטראקציה {player.interaction_number} ({flag(player.is_test)})</span>;
}

function phaseText(row) {
  if (row.phase === 'initial') return 'בחירה ראשונית';
  return `תור שחקן ${row.current_turn}`;
}

// The status page (spec section 15): status control, the join link, each window's state, and the
// live monitor refreshed every 5 seconds (the server runs the lazy sweep first), with the release
// button for participants still entering (Q23) and the three CSV downloads.
export default function ExperimentStatus() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false), [statusError, setStatusError] = useState('');
  const [releaseMsg, setReleaseMsg] = useState(null), [releasing, setReleasing] = useState('');
  const expQuery = useQuery({ queryKey: ['experiment', id], queryFn: () => api.admin.getExperiment(id), refetchInterval: 5000 });
  const monitorQuery = useQuery({ queryKey: ['monitor', id], queryFn: () => api.admin.experimentMonitor(id), refetchInterval: 5000 });
  const exp = expQuery.data, monitor = monitorQuery.data;
  const setStatus = async status => {
    setStatusError('');
    try { const saved = await api.admin.setExperimentStatus(id, status); qc.setQueryData(['experiment', id], saved); await qc.invalidateQueries({ queryKey: ['experiments'] }); }
    catch (e) { setStatusError(e.message); }
  };
  const release = async identifier => {
    if (!window.confirm(`לשחרר את המזהה ${identifier}? הרישום שלו יימחק, והוא יוכל להצטרף שוב.`)) return;
    setReleaseMsg(null); setReleasing(identifier);
    try { await api.admin.releaseParticipant(id, identifier); setReleaseMsg({ ok: true, text: `המזהה ${identifier} שוחרר ויכול להצטרף שוב.` }); }
    catch (e) { setReleaseMsg({ ok: false, text: e.message }); }
    finally { setReleasing(''); await Promise.all([qc.invalidateQueries({ queryKey: ['monitor', id] }), qc.invalidateQueries({ queryKey: ['experiment', id] })]); }
  };
  const joinLink = `${window.location.origin}/join/${id}`;
  const copyLink = () => { navigator.clipboard.writeText(joinLink).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }, () => null); };

  if (expQuery.isPending) return <div className="page-loading"><Loader2 className="animate-spin" />טוען נתוני ניסוי…</div>;
  if (expQuery.error || !exp) return <div className="form-error">לא ניתן לטעון את הניסוי.<Link to="/experiments">חזרה</Link></div>;
  const windows = monitor?.windows ?? exp.windows.map(w => ({ ...w, state: null }));
  const p = monitor?.participants, ints = monitor?.interactions;
  const dash = value => (monitor ? value : '—');
  const reasons = monitor ? Object.entries(monitor.reasons).filter(([, n]) => n > 0) : [];
  return <><Link className="back-link" to="/experiments"><ArrowRight size={16} /> חזרה לניסויים</Link>
    <div className="page-heading"><div><span className="eyebrow page-eyebrow">מעקב וניהול</span><h1>{exp.title}</h1><p>{exp.game_title}</p></div><span className={`status-badge status-${exp.status === 'active' ? 'approved' : exp.status === 'closed' ? 'draft' : 'pending'}`}>{statusLabels[exp.status]}</span></div>
    <div className="status-controls-panel panel"><div className="section-row"><h2>בקרת מצב</h2></div><div className="status-controls">{exp.status !== 'active' && <button className="btn btn-primary" onClick={() => setStatus('active')}><Play size={16} /> פתיחת הניסוי</button>}{exp.status !== 'closed' && <button className="btn btn-secondary" onClick={() => setStatus('closed')}><Square size={16} /> סגירת הניסוי</button>}{exp.status === 'closed' && <button className="btn btn-secondary" onClick={() => setStatus('planned')}><ArrowRight size={16} /> החזרה לתכנון</button>}</div>{statusError && <div className="form-error" role="alert">{statusError}</div>}
      <div className="link-box"><label>קישור השתתפות</label><div className="link-row"><code dir="ltr">{joinLink}</code><button className="icon-button" aria-label="העתקת הקישור" onClick={copyLink}>{copied ? <Check size={17} /> : <Copy size={16} />}</button></div></div></div>

    <div className="section-title"><h2>חלונות השתתפות</h2><span>שעון ישראל</span></div>
    <div className="panel monitor-windows" data-testid="monitor-windows">{windows.map(w => <div className="monitor-window" key={w.window_index}><CalendarDays size={15} /><b>חלון {w.window_index + 1}</b>{w.state && <span className={`status-badge ${windowStates[w.state].badge}`}>{windowStates[w.state].label}</span>}<span>הצטרפות {formatJerusalem(w.join_opens_at)} – {formatJerusalem(w.join_closes_at)}</span><span>· סיום המפגש {formatJerusalem(w.session_ends_at)}</span><span>· {w.participant_count === 1 ? 'משתתף אחד' : `${w.participant_count} משתתפים`}</span></div>)}</div>

    <div className="section-title"><h2>נתוני משתתפים</h2><span>{monitorQuery.error ? 'העדכון נכשל' : monitor ? `מתעדכן כל 5 שניות · עודכן ${formatJerusalemTime(monitor.serverNow)}` : 'טוען…'}</span></div>
    {monitorQuery.error && <div className="form-error mb-5" role="alert">{monitorQuery.error.message}</div>}
    <div className="status-stats" data-testid="monitor-participants">
      <Stat label="סך הכול הצטרפו" value={dash(p?.total)} icon={Users} color="slate" />
      <Stat label="בהוראות ובבדיקת ההבנה" value={dash(p?.entering)} icon={Users} color="amber" />
      <Stat label="ממתינים לשידוך" value={dash(p?.waiting)} icon={Users} color="amber" />
      <Stat label="משחקים כעת" value={dash(p?.playing)} icon={Play} color="teal" />
      <Stat label="השלימו" value={dash(p?.done)} icon={Check} color="green" />
      <Stat label="נפסלו" value={dash(p?.excluded)} icon={UserX} color="slate" />
      <Stat label="נשרו" value={dash(p?.dropped)} icon={LogOut} color="slate" />
      <Stat label="מחוברים עכשיו" value={dash(monitor?.live)} icon={Wifi} color="teal" hint="פנייה לשרת ב־30 השניות האחרונות" />
      <Stat label="תפוסה מתוך המכסה" value={monitor ? `${monitor.cap.used} / ${monitor.cap.limit}` : '—'} icon={Gauge} color={monitor && monitor.cap.used >= monitor.cap.limit ? 'amber' : 'green'} hint="משתתפים פעילים שנספרים במכסה" />
    </div>
    {reasons.length > 0 && <div className="panel monitor-reasons" data-testid="monitor-reasons">{reasons.map(([reason, n]) => <span key={reason}>{reasonLabels[reason] ?? reason}: <b>{n}</b></span>)}</div>}

    <div className="section-title"><h2>נתוני אינטראקציות</h2></div>
    <div className="status-stats" data-testid="monitor-interactions">
      <Stat label="בעיצומן" value={dash(ints?.in_progress)} icon={FlaskConical} color="teal" />
      <Stat label="הושלמו" value={dash(ints?.completed)} icon={FlaskConical} color="green" />
      <Stat label="לא הושלמו" value={dash(ints?.incomplete)} icon={FlaskConical} color="slate" />
    </div>
    <div className="panel table-scroll monitor-table" data-testid="monitor-active">{monitor && monitor.active.length === 0 ? <p className="monitor-empty">אין כרגע אינטראקציות פעילות.</p> : monitor && <table className="games-table"><thead><tr><th>התחלה</th><th>שחקן 1</th><th>שחקן 2</th><th>שלב</th><th>שינויים</th></tr></thead><tbody>{monitor.active.map(row => <tr key={row.id}><td>{formatJerusalemTime(row.started_at)}</td><td><Player player={row.participant1} holds={row.current_turn === 1} /></td><td><Player player={row.participant2} holds={row.current_turn === 2} /></td><td>{row.mode === 'single' ? 'חד־פעמי · ' : ''}{phaseText(row)}</td><td>{row.change_count}</td></tr>)}</tbody></table>}</div>

    <div className="section-title"><h2>משתתפים שטרם עברו את בדיקת ההבנה</h2><span>ניתן לשחרר רק מי שעוד לא ענה</span></div>
    {releaseMsg && <div className={releaseMsg.ok ? 'export-msg mb-5' : 'form-error mb-5'} role="status">{releaseMsg.text}</div>}
    <div className="panel table-scroll monitor-table" data-testid="monitor-entering">{monitor && monitor.entering.length === 0 ? <p className="monitor-empty">אין משתתפים בשלב הזה.</p> : monitor && <table className="games-table"><thead><tr><th>מזהה</th><th>חלון</th><th>הצטרפות</th><th>פנייה אחרונה</th><th>ניסיונות</th><th></th></tr></thead><tbody>{monitor.entering.map(row => <tr key={row.identifier}><td dir="auto">{row.identifier}</td><td>{row.window_index + 1}</td><td>{formatJerusalemTime(row.joined_at)}</td><td>{row.last_seen_at ? formatJerusalemTime(row.last_seen_at) : '—'}</td><td>{row.quiz_attempts}</td><td>{row.releasable ? <button className="btn btn-secondary btn-small" disabled={releasing !== ''} onClick={() => release(row.identifier)}>{releasing === row.identifier ? 'משחרר…' : 'שחרור המזהה'}</button> : <span className="monitor-muted">ענה על הבדיקה</span>}</td></tr>)}</tbody></table>}</div>

    <div className="section-title"><h2>ייצוא נתונים</h2><span>קובצי CSV, זמינים גם במהלך המפגש</span></div>
    <div className="panel export-panel"><div className="export-info"><Download size={24} /><div><h3>הורדת נתוני הניסוי</h3><p>כל קובץ נוצר מהנתונים העדכניים ברגע ההורדה, בקידוד UTF-8 שנפתח בעברית גם ב־Excel.</p></div></div><div className="export-links">{exportFiles.map(({ file, label }) => <a key={file} className="btn btn-primary" href={api.admin.exportUrl(id, file)} download><Download size={16} /> {label} <span dir="ltr" className="export-file">{file}</span></a>)}</div></div>
  </>;
}
