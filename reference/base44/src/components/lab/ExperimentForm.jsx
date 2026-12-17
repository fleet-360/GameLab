import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Save, Loader2, FlaskConical } from 'lucide-react';
import { adminCall } from '@/lib/labAdmin';
import { money, cleanGame } from '@/components/lab/gameHelpers';
import ExperimentSettings from '@/components/lab/ExperimentSettings';
import WindowsEditor, { newWindow } from '@/components/lab/WindowsEditor';
export default function ExperimentForm({ games, initial }) {
  const navigate = useNavigate(), qc = useQueryClient();
  const chosen = games.find(g => g.id === new URLSearchParams(window.location.search).get('game'));
  const toLocal = s => { const d = new Date(s); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  const [form, setForm] = useState(() => initial ? { ...initial, windows: initial.windows.map(w => ({ opens_at: toLocal(w.opens_at), closes_at: toLocal(w.closes_at) })) } : { title: '', game_id: chosen?.id || '', learning_rounds: 3, decision_seconds: 30, mode: 'reactive', conversion: chosen?.conversion || 0.1, identifier_label: 'קוד משתתף', windows: [newWindow()] });
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const save = async e => {
    e.preventDefault(); setError(''); const game = games.find(g => g.id === form.game_id);
    if (!game || !form.title.trim() || !form.identifier_label.trim()) return setError('יש לבחור משחק ולהשלים את שדות החובה.');
    const windows = form.windows.map(w => ({ opens_at: new Date(w.opens_at), closes_at: new Date(w.closes_at) })).sort((a, b) => a.opens_at - b.opens_at);
    if (windows.some(w => !Number.isFinite(+w.opens_at) || !Number.isFinite(+w.closes_at) || w.closes_at <= w.opens_at)) return setError('כל חלון חייב להיסגר לאחר מועד הפתיחה.');
    if (windows.some((w, i) => i > 0 && w.opens_at < windows[i - 1].closes_at)) return setError('חלונות השתתפות אינם יכולים לחפוף.');
    setBusy(true);
    try { const payload = { title: form.title.trim(), game_id: game.id, game_title: game.title, game_snapshot: cleanGame(game), learning_rounds: Number(form.learning_rounds), decision_seconds: Number(form.decision_seconds), mode: form.mode, conversion: Number(form.conversion), identifier_label: form.identifier_label.trim(), windows: windows.map(w => ({ opens_at: w.opens_at.toISOString(), closes_at: w.closes_at.toISOString() })), status: 'planned' }; await adminCall('adminExperiments', { action: 'save', id: initial?.id || null, data: payload }); await qc.invalidateQueries({ queryKey: ['experiments'] }); await qc.invalidateQueries({ queryKey: ['experiment'] }); navigate('/experiments'); }
    catch (e) { setError(e.message || 'לא ניתן לשמור את הניסוי.'); } finally { setBusy(false); }
  };
  return <form onSubmit={save}><div className="experiment-editor-grid"><section className="panel experiment-form-panel"><ExperimentSettings form={form} setForm={setForm} games={games} /><div className="form-divider" /><WindowsEditor windows={form.windows} onChange={windows => setForm(f => ({ ...f, windows }))} /></section><aside className="panel experiment-summary"><span className="summary-icon"><FlaskConical size={24} /></span><h2>הניסוי במבט אחד</h2><dl><div><dt>אינטראקציות למידה</dt><dd>{form.learning_rounds}</dd></div><div><dt>אינטראקציית מבחן</dt><dd>1</dd></div><div><dt>סך אינטראקציות</dt><dd>{Number(form.learning_rounds) + 1}</dd></div><div><dt>זמן להחלטה</dt><dd>{form.decision_seconds} שנ׳</dd></div><div><dt>ערך נקודה</dt><dd>{money(form.conversion)}</dd></div><div><dt>חלונות הצטרפות</dt><dd>{form.windows.length}</dd></div></dl><div className="payment-rule"><b>בחירת אינטראקציה לתשלום</b><p><strong>80%</strong> אינטראקציית המבחן</p><p><strong>20%</strong> אחת מאינטראקציות הלמידה</p><small>בחירה אחידה בין אינטראקציות הלמידה.</small></div><p className="summary-footnote">הגדרת הניסוי נשמרת עם עותק של המשחק. לאחר שמירת הניסוי, ניתן להפעיל אותו ולשתף את קישור ההשתתפות עם משתתפים.</p></aside></div>{error && <div className="form-error" role="alert">{error}</div>}<div className="editor-footer"><button className="btn btn-primary" disabled={busy} type="submit">{busy ? <Loader2 className="animate-spin" size={17} /> : <Save size={17} />} שמירת הניסוי</button></div></form>;
}