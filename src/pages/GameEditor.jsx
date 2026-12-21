import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ArrowLeft, Eye, Save, Send, Check, Copy, Loader2, Undo2 } from 'lucide-react';
import { api } from '@/lib/api';
import { blankGame, gameProblems, problemMap, statuses, stepOf, toInput } from '@/components/lab/gameHelpers';
import GameBasics from '@/components/lab/GameBasics';
import PayoffEditor from '@/components/lab/PayoffEditor';
import InstructionsEditor from '@/components/lab/InstructionsEditor';
import QuestionsEditor from '@/components/lab/QuestionsEditor';
import GamePreview from '@/components/lab/GamePreview';
const steps = ['פרטי המשחק', 'טבלת תשלומים', 'הוראות למשתתפים', 'שאלות הבנה'];

// Draft -> submitted -> approved, or back to returned with a note (docs/port-map.md, "adminGames").
// Every save is checked by the engine here and again on the server, with one message per field.
export default function GameEditor() {
  const { id } = useParams(), navigate = useNavigate(), qc = useQueryClient();
  const [game, setGame] = useState(blankGame), [step, setStep] = useState(0), [preview, setPreview] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [problems, setProblems] = useState([]), [note, setNote] = useState('');
  const purpose = useRef(null);
  const { data, isPending, error: loadError } = useQuery({ queryKey: ['game', id], queryFn: () => api.admin.getGame(id), enabled: !!id });
  useEffect(() => { setGame(data ? { ...blankGame(), ...data } : blankGame()); setStep(0); setProblems([]); setError(''); setNote(''); purpose.current = null; }, [data, id]);
  // After a failed attempt, the marks follow the edits: a fixed field loses its message at once.
  useEffect(() => { if (purpose.current) setProblems(gameProblems(game, purpose.current)); }, [game]);
  const errors = useMemo(() => problemMap(problems), [problems]);
  const readOnly = game.status === 'approved';

  const fail = e => {
    if (e?.fields?.length) { setProblems(e.fields); setStep(stepOf(e.fields[0].field)); }
    setError(e?.message || 'השמירה נכשלה. נסו שוב.');
  };
  const check = kind => {
    purpose.current = kind;
    const found = gameProblems(game, kind);
    setProblems(found);
    if (found.length === 0) return true;
    setStep(stepOf(found[0].field));
    setError(kind === 'submit' ? 'לפני הגשה לאישור יש לתקן את השדות המסומנים.' : 'יש לתקן את השדות המסומנים.');
    return false;
  };
  // Saves the editor's content, then runs the transition, if any, on the saved game.
  const run = async (kind, transition) => {
    setError('');
    if (!check(kind)) return;
    setBusy(true);
    try {
      let saved = id ? await api.admin.updateGame(id, toInput(game)) : await api.admin.createGame(toInput(game));
      if (transition) saved = await transition(saved);
      qc.setQueryData(['game', saved.id], saved);
      await qc.invalidateQueries({ queryKey: ['games'] });
      navigate('/games');
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const sendBack = () => {
    if (!note.trim()) { setError('כדי להחזיר לתיקון יש לכתוב הערה שמסבירה מה לתקן.'); return; }
    run('save', saved => api.admin.returnGame(saved.id, note));
  };
  const duplicate = async () => {
    setBusy(true); setError('');
    try {
      const copy = await api.admin.duplicateGame(id);
      qc.setQueryData(['game', copy.id], copy);
      await qc.invalidateQueries({ queryKey: ['games'] });
      navigate(`/games/${copy.id}`);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  if (id && isPending) return <div className="page-loading"><Loader2 className="animate-spin" />טוען משחק…</div>;
  if (loadError || (id && !data)) return <div className="inline-empty">המשחק לא נמצא או שאינו זמין.<Link to="/games" className="text-link">חזרה למשחקים</Link></div>;
  const status = statuses[game.status] ?? statuses.draft;
  return <><Link className="back-link" to="/games"><ArrowRight size={16} /> חזרה למשחקים</Link><div className="page-heading editor-heading"><div><div className="title-with-status"><h1>{id ? game.title : 'יוצרים משחק חדש'}</h1><span className={`status-badge ${status.className}`}>{status.label}</span></div><p>מגדירים את הכללים. מפנים מקום לתובנות.</p></div><button className="btn btn-secondary" onClick={() => setPreview(true)}><Eye size={17} /> תצוגת משתתף</button></div>
    {readOnly && <div className="info-note mb-5">המשחק אושר ולכן אינו ניתן לשינוי. כדי לשנות אותו, שכפלו אותו ועבדו על העותק; ניסויים שכבר נפתחו ממנו לא יושפעו.</div>}
    {game.status === 'returned' && game.review_note && <div className="warning-note">הוחזר לתיקון. הערות הבודק: {game.review_note}</div>}
    {game.status === 'submitted' && game.review_note && <div className="warning-note">הערות מהבדיקה הקודמת: {game.review_note}</div>}
    <div className="editor-grid"><aside className="editor-steps">{steps.map((label, i) => <button key={label} className={`editor-step ${i === step ? 'current' : ''}`} onClick={() => setStep(i)}><span>{i < step ? <Check size={15} /> : `0${i + 1}`}</span><div><b>{label}</b><small>{['שם ופעולות לכל שחקן', 'נקודות ויחס המרה', 'מסבירים את כללי המשחק', 'מוודאים הבנה לפני ההתחלה'][i]}</small></div></button>)}<div className="editor-note">המשחק נשמר כטיוטה.<br />רק לאחר אישור אפשר להגדיר ממנו ניסוי.</div></aside>
      <section className="panel editor-panel"><fieldset disabled={readOnly}>{step === 0 && <GameBasics game={game} setGame={setGame} errors={errors} />}{step === 1 && <PayoffEditor game={game} setGame={setGame} errors={errors} />}{step === 2 && <InstructionsEditor game={game} setGame={setGame} errors={errors} readOnly={readOnly} />}{step === 3 && <QuestionsEditor questions={game.questions} errors={errors} onChange={questions => setGame(g => ({ ...g, questions }))} />}</fieldset><div className="step-navigation"><button className="text-link" disabled={step === 0} onClick={() => setStep(s => s - 1)}><ArrowRight size={16} /> הקודם</button><span>שלב {step + 1} מתוך 4</span>{step < 3 ? <button className="btn btn-secondary" onClick={() => setStep(s => s + 1)}>השלב הבא <ArrowLeft size={16} /></button> : <button className="btn btn-secondary" onClick={() => setPreview(true)}><Eye size={16} /> בדיקת התצוגה</button>}</div></section></div>
    {problems.length > 0 ? <div className="error-summary" role="alert"><b>{error || 'יש לתקן את השדות המסומנים.'}</b><ul>{problems.map(p => <li key={`${p.field}:${p.code}`}><button type="button" onClick={() => setStep(stepOf(p.field))}>{steps[stepOf(p.field)]}</button>: {p.message}</li>)}</ul></div> : error && <div role="alert" className="form-error">{error}</div>}
    {game.status === 'submitted' && <section className="panel review-panel"><h2>בדיקת המשחק</h2><p>עברו על תצוגת המשתתף לפני האישור. לאחר האישור המשחק נעול לשינויים, ואפשר להגדיר ממנו ניסוי ולפתוח אותו להשתתפות.</p><label className="field">הערות לתיקון<textarea value={note} maxLength={2000} onChange={e => setNote(e.target.value)} placeholder="מה צריך לתקן לפני האישור?" /></label><div className="form-actions"><button className="btn btn-primary" disabled={busy} onClick={() => run('submit', saved => api.admin.approveGame(saved.id))}><Check size={17} /> אישור המשחק</button><button className="btn btn-secondary" disabled={busy || !note.trim()} onClick={sendBack}><Undo2 size={16} /> החזרה לתיקון</button></div></section>}
    <div className="editor-footer"><span>{busy ? 'שומר את המשחק…' : readOnly ? 'משחק מאושר נשמר כפי שהוא' : 'השינויים נשמרים בלחיצה על שמירה'}</span><div>{readOnly ? <button className="btn btn-primary" disabled={busy} onClick={duplicate}>{busy ? <Loader2 size={16} className="animate-spin" /> : <Copy size={16} />} שכפול לעריכה</button> : <><button className="btn btn-secondary" disabled={busy} onClick={() => run('save')}><Save size={16} /> {game.status === 'submitted' ? 'שמירת שינויים' : 'שמירת טיוטה'}</button>{game.status !== 'submitted' && <button className="btn btn-primary" disabled={busy} onClick={() => run('submit', saved => api.admin.submitGame(saved.id))}>{busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} הגשה לבדיקה</button>}</>}</div></div><GamePreview game={preview ? game : null} onClose={() => setPreview(false)} /></>;
}
