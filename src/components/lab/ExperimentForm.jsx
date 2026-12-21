import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Save, Loader2, FlaskConical } from 'lucide-react';
import { api } from '@/lib/api';
import { fromJerusalemInput, toJerusalemInput } from '@/lib/jerusalem-time';
import { money, problemMap } from '@/components/lab/gameHelpers';
import ExperimentSettings from '@/components/lab/ExperimentSettings';
import WindowsEditor, { newWindow } from '@/components/lab/WindowsEditor';

const fromExperiment = x => ({
  title: x.title, game_id: x.game_id, learning_interactions: x.learning_interactions, decision_seconds: x.decision_seconds, mode: x.mode, conversion: x.conversion, identifier_label: x.identifier_label, participant_cap: x.participant_cap,
  windows: x.windows.map(w => ({ id: w.id, window_index: w.window_index, participant_count: w.participant_count, join_opens_at: toJerusalemInput(w.join_opens_at), join_closes_at: toJerusalemInput(w.join_closes_at), session_ends_at: toJerusalemInput(w.session_ends_at) })),
});

/** The body the server takes (src/lib/api-types.ts, ExperimentInput), with window times in UTC. */
const toInput = form => ({
  title: form.title, game_id: form.game_id, learning_interactions: Number(form.learning_interactions), decision_seconds: Number(form.decision_seconds), mode: form.mode, conversion: String(form.conversion).trim(), identifier_label: form.identifier_label, participant_cap: Number(form.participant_cap),
  windows: form.windows.map(w => ({ ...(w.id ? { id: w.id } : {}), join_opens_at: fromJerusalemInput(w.join_opens_at), join_closes_at: fromJerusalemInput(w.join_closes_at), session_ends_at: w.session_ends_at ? fromJerusalemInput(w.session_ends_at) : null })),
});

export default function ExperimentForm({ games, initial }) {
  const navigate = useNavigate(), qc = useQueryClient();
  const chosen = games.find(g => g.id === new URLSearchParams(window.location.search).get('game'));
  // Q6: once anyone has joined, the server refuses changes to these settings; the form locks them too.
  const frozen = (initial?.participant_count ?? 0) > 0;
  const [form, setForm] = useState(() => initial ? fromExperiment(initial) : { title: '', game_id: chosen?.id || '', learning_interactions: 3, decision_seconds: 30, mode: 'reactive', conversion: chosen?.conversion || '0.1', identifier_label: 'קוד משתתף', participant_cap: 60, windows: [newWindow()] });
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [problems, setProblems] = useState([]);
  const errors = useMemo(() => problemMap(problems), [problems]);
  const save = async e => {
    e.preventDefault(); setError(''); setProblems([]);
    const input = toInput(form);
    const missing = input.windows.flatMap((w, i) => ['join_opens_at', 'join_closes_at'].filter(key => !w[key]).map(key => ({ field: `windows.${i}.${key}`, code: 'invalid', message: 'יש להזין תאריך ושעה.' })));
    if (!input.game_id) missing.unshift({ field: 'game_id', code: 'required', message: 'יש לבחור משחק מאושר.' });
    if (missing.length) { setProblems(missing); setError('יש לתקן את השדות המסומנים.'); return; }
    setBusy(true);
    try {
      const saved = initial ? await api.admin.updateExperiment(initial.id, input) : await api.admin.createExperiment(input);
      qc.setQueryData(['experiment', saved.id], saved);
      await qc.invalidateQueries({ queryKey: ['experiments'] });
      navigate('/experiments');
    } catch (err) { setProblems(err.fields ?? []); setError(err.message || 'לא ניתן לשמור את הניסוי.'); }
    finally { setBusy(false); }
  };
  return <form onSubmit={save} noValidate><div className="experiment-editor-grid"><section className="panel experiment-form-panel">{frozen && <div className="info-note mb-5">משתתפים כבר הצטרפו לניסוי, ולכן המשחק, מצב ההפעלה, זמן ההחלטה, מספר אינטראקציות הלמידה ויחס ההמרה נעולים. אפשר עדיין לשנות את השם, את שדה הזיהוי, את מספר המשתתפים המרבי ואת החלונות.</div>}<ExperimentSettings form={form} setForm={setForm} games={games} errors={errors} frozen={frozen} /><div className="form-divider" /><WindowsEditor windows={form.windows} errors={errors} onChange={windows => setForm(f => ({ ...f, windows }))} /></section><aside className="panel experiment-summary"><span className="summary-icon"><FlaskConical size={24} /></span><h2>הניסוי במבט אחד</h2><dl><div><dt>אינטראקציות למידה</dt><dd>{form.learning_interactions}</dd></div><div><dt>אינטראקציית מבחן</dt><dd>1</dd></div><div><dt>סך אינטראקציות</dt><dd>{Number(form.learning_interactions) + 1}</dd></div><div><dt>זמן להחלטה</dt><dd>{form.decision_seconds} שנ׳</dd></div><div><dt>ערך נקודה</dt><dd>{money(form.conversion)}</dd></div><div><dt>חלונות הצטרפות</dt><dd>{form.windows.length}</dd></div><div><dt>משתתפים בו־זמנית</dt><dd>{form.participant_cap}</dd></div></dl><div className="payment-rule"><b>בחירת אינטראקציה לתשלום</b><p><strong>80%</strong> אינטראקציית המבחן</p><p><strong>20%</strong> אחת מאינטראקציות הלמידה</p><small>בחירה אחידה בין אינטראקציות הלמידה.</small></div><p className="summary-footnote">המשחק המאושר נעול לשינויים, כך שכל המשתתפים משחקים באותם כללים. לאחר שמירת הניסוי, ניתן להפעיל אותו ולשתף את קישור ההשתתפות עם משתתפים.</p></aside></div>{problems.length > 0 ? <div className="error-summary" role="alert"><b>{error || 'יש לתקן את השדות המסומנים.'}</b><ul>{problems.map(p => <li key={`${p.field}:${p.code}`}>{p.message}</li>)}</ul></div> : error && <div className="form-error" role="alert">{error}</div>}<div className="editor-footer"><button className="btn btn-primary" disabled={busy} type="submit">{busy ? <Loader2 className="animate-spin" size={17} /> : <Save size={17} />} שמירת הניסוי</button></div></form>;
}
