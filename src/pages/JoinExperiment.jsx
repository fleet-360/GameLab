import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Loader2, Lock, ArrowLeft, CheckCircle2, AlertTriangle, CalendarClock, Users, Gamepad2, RefreshCw } from 'lucide-react';
import { api, NOT_BUILT_YET } from '@/lib/api';
import { formatJerusalem } from '@/lib/jerusalem-time';
import { participantKey, tokenStore, uiStore } from '@/lib/participant-storage';
import { stripDirectionMarks } from '@/engine';
import PayoffTable from '@/components/lab/PayoffTable';
import SafeInstructions from '@/components/lab/SafeInstructions';
import ParticipantLobby from '@/components/lab/ParticipantLobby';

// Texts by reason code (docs/port-map.md, "JoinExperiment reason texts"); left_while_waiting follows Q37's proposal.
const REASON_TEXT = {
  quiz_failed: 'לא עברתם את בדיקת ההבנה בשני הניסיונות',
  no_heartbeat: 'החיבור שלכם לא היה פעיל כשהגיע תורכם להחליט',
  turn_not_seen: 'ההחלטה לא נפתחה אצלכם בזמן',
  left_while_waiting: 'ההמתנה לשידוך הסתיימה: לא הייתם מחוברים כמה דקות, או שזמן המפגש הסתיים.',
  missed_both_chances: 'לא נענו ההחלטות בזמן הנדרש',
};
const FALLBACK_REASON = 'לא ניתן להמשיך בניסוי.';
const QUIZ_RETRY_TEXT = 'לפחות תשובה אחת אינה נכונה. קראו שוב את ההוראות ונסו פעם נוספת.'; // Q18
const FULL_TEXT = 'הניסוי מלא כרגע, נסו שוב בעוד כמה דקות'; // rule 16

// The join page's state, from the server (Q15, Q33): which screen it shows before anyone joins.
const PUBLIC_PHASE = { open: 'form', full: 'full', upcoming: 'upcoming', over: 'over', closed: 'closed' };
// Outside a window, when full and when closed, the page checks again every 5 seconds: a window
// opens, a place frees, or the researcher reopens the experiment or adds a window.
const PUBLIC_RECHECK_MS = 5000;
const RECHECKED_PHASES = new Set(['upcoming', 'full', 'closed', 'over']);
// The instructions and quiz screens call the session every minute: a heartbeat (Q14).
const SESSION_HEARTBEAT_MS = 60000;

const money = n => new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', maximumFractionDigits: 2 }).format(Number(n) || 0);

export default function JoinExperiment() {
  const { experimentId } = useParams();
  const slot = new URLSearchParams(window.location.search).get('slot') || '';
  const key = participantKey(experimentId, slot);
  const [phase, setPhase] = useState('loading');
  const [publicInfo, setPublicInfo] = useState(null);
  const [session, setSession] = useState(null);
  const [token, setToken] = useState(null);
  const [resumed, setResumed] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [quizAnswers, setQuizAnswers] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [restarts, setRestarts] = useState(0);
  const busyRef = useRef(false);

  /** Shows the screen for the participant's status; entering resumes its own step (instructions or quiz). */
  const applySession = useCallback((next) => {
    setSession(next);
    if (next.status === 'entering') {
      const ui = uiStore.read(key);
      setQuizAnswers(ui.answers);
      setPhase(ui.step);
      return;
    }
    uiStore.clear(key);
    if (next.status === 'waiting') setPhase('lobby');
    else if (next.status === 'playing') setPhase('game');
    else {
      // done, excluded or dropped. Q7: once a final screen is shown, only this tab keeps the token.
      tokenStore.finish(key);
      setPhase(next.status === 'done' ? 'done' : 'excluded');
    }
  }, [key]);

  const showPublic = useCallback(async () => {
    try {
      const info = await api.participant.getExperiment(experimentId);
      setPublicInfo(info);
      setPhase(PUBLIC_PHASE[info.joinState] ?? 'closed');
    } catch (e) {
      if (e?.status === 404) setPhase('not_found');
      else { setError(e?.message || ''); setPhase('error'); }
    }
  }, [experimentId]);

  /** Forgets the stored participant on this browser and starts again from the join page. */
  const startOver = useCallback((message = '') => {
    tokenStore.forget(key);
    uiStore.clear(key);
    // In the same update as the session: no step that needs a session renders without one.
    setPhase('loading');
    setToken(null); setSession(null); setResumed(false); setIdentifier(''); setQuizAnswers({});
    setError(message);
    setRestarts(n => n + 1);
  }, [key]);

  // On load: a stored participant resumes before the window checks (docs/port-map.md); a token the
  // server refuses is forgotten.
  useEffect(() => {
    if (!experimentId) return undefined;
    let cancelled = false;
    (async () => {
      setPhase('loading');
      const stored = tokenStore.read(key);
      if (stored) {
        try {
          const resumedSession = await api.participant.session(stored);
          if (cancelled) return;
          setToken(stored);
          setResumed(true);
          applySession(resumedSession);
          return;
        } catch (e) {
          if (cancelled) return;
          if (e?.status !== 401) { setError(e?.message || ''); setPhase('error'); return; }
          tokenStore.forget(key);
          uiStore.clear(key);
        }
      }
      if (!cancelled) await showPublic();
    })();
    return () => { cancelled = true; };
  }, [experimentId, key, restarts, applySession, showPublic]);

  // Outside a window, while full and while closed: check again, one request at a time.
  useEffect(() => {
    if (!RECHECKED_PHASES.has(phase)) return undefined;
    let stopped = false;
    let timer = null;
    const check = async () => {
      try {
        const info = await api.participant.getExperiment(experimentId);
        if (stopped) return;
        setPublicInfo(info);
        const next = PUBLIC_PHASE[info.joinState] ?? 'closed';
        if (next !== phase) { setError(''); setPhase(next); return; }
      } catch { /* the next check tries again */ }
      if (!stopped) timer = setTimeout(check, PUBLIC_RECHECK_MS);
    };
    timer = setTimeout(check, PUBLIC_RECHECK_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }, [phase, experimentId]);

  // The instructions and quiz screens: a session call every minute keeps the participant counted (Q14).
  useEffect(() => {
    if (!token || (phase !== 'instructions' && phase !== 'quiz')) return undefined;
    const timer = setInterval(async () => {
      try {
        const next = await api.participant.session(token);
        if (next.status === 'entering') setSession(next);
        else applySession(next);
      } catch (e) {
        if (e?.status === 401) startOver(e.message);
      }
    }, SESSION_HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [phase, token, applySession, startOver]);

  const goToStep = (step) => {
    uiStore.write(key, { step, answers: quizAnswers });
    setError('');
    setPhase(step);
  };

  const chooseAnswer = (question, option) => {
    const answers = { ...quizAnswers, [question]: option };
    setQuizAnswers(answers);
    uiStore.write(key, { step: 'quiz', answers });
  };

  const resync = async () => {
    try { applySession(await api.participant.session(token)); }
    catch (e) { if (e?.status === 401) startOver(e.message); else setError(e?.message || ''); }
  };

  const handleJoin = async () => {
    // Phones and copied Hebrew text add direction marks without showing them: they go before sending.
    const cleaned = stripDirectionMarks(identifier).trim();
    if (busyRef.current || !cleaned) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const reply = await api.participant.join(experimentId, cleaned);
      tokenStore.save(key, reply.token);
      uiStore.clear(key);
      setToken(reply.token);
      setResumed(false);
      applySession(reply.session);
    } catch (e) {
      if (e?.code === 'full') setPhase('full');
      else if (e?.code === 'outside_window' || e?.code === 'experiment_closed') await showPublic();
      else if (e?.status === 404) setPhase('not_found');
      else setError(e?.message || '');
    } finally {
      busyRef.current = false; setBusy(false);
    }
  };

  const handleQuiz = async () => {
    const answers = session.game.questions.map((_, i) => quizAnswers[i]);
    if (busyRef.current || answers.some(a => a === undefined)) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const reply = await api.participant.submitQuiz(token, answers);
      // A first failure goes back to the instructions (Q18), with no answers kept.
      uiStore.write(key, { step: 'instructions', answers: {} });
      applySession(reply.session);
    } catch (e) {
      if (e?.status === 401) startOver(e.message);
      else if (e?.code === 'quiz_closed') await resync();
      else setError(e?.message || '');
    } finally {
      busyRef.current = false; setBusy(false);
    }
  };

  const onLobbyChange = (progress) => applySession({ ...session, ...progress });

  const experiment = session?.experiment ?? publicInfo?.experiment;
  const header = experiment && <div className="participant-header"><h1>{experiment.title}</h1><p>{experiment.gameTitle}</p></div>;
  const final = phase === 'done' || phase === 'excluded';
  // Q7: a resumed session shows whose it is, with a button that forgets it; final screens show the button too.
  const resumeBar = session && (resumed || final) && <div className="participant-resume" data-testid="resume-bar">
    <span>{resumed ? <>ממשיכים כמשתתף <bdi dir="ltr">{session.maskedIdentifier}</bdi></> : <>השתתפות: <bdi dir="ltr">{session.maskedIdentifier}</bdi></>}</span>
    <button type="button" onClick={() => startOver()}>זה לא אני / משתתף חדש</button>
  </div>;
  const shell = (card, wide = false) => <div className="participant-shell" dir="rtl">{resumeBar}<div className={`participant-card${wide ? ' wide' : ''}`}>{card}</div></div>;
  const centered = (card) => <div className="participant-shell" dir="rtl">{resumeBar}<div className="participant-card center-content">{card}</div></div>;

  if (phase === 'loading') return shell(<><Loader2 className="animate-spin" size={28} /><p>טוען ניסוי…</p></>);
  if (phase === 'not_found') return centered(<><AlertTriangle size={36} /><h2>הניסוי לא נמצא</h2><p>ייתכן שהקישור אינו תקין.</p></>);
  if (phase === 'error') return centered(<><AlertTriangle size={36} /><h2>לא ניתן לטעון את הניסוי</h2><p>{error || 'אירעה שגיאה. נסו שוב בעוד רגע.'}</p><button className="btn btn-primary" onClick={() => setRestarts(n => n + 1)}><RefreshCw size={16} /> ניסיון חוזר</button></>);
  if (phase === 'closed') return centered(<><Lock size={36} /><h2>הניסוי סגור</h2><p>ההשתתפות בניסוי זה אינה פתוחה כעת.</p></>);
  if (phase === 'over') return centered(<><Lock size={36} /><h2>הניסוי סגור</h2><p>חלונות ההשתתפות בניסוי זה הסתיימו.</p></>);
  if (phase === 'upcoming') {
    const next = publicInfo?.nextWindow;
    return centered(<><CalendarClock size={36} /><h2>מחוץ לחלון ההשתתפות</h2><p data-testid="next-window">{next ? `החלון הבא ייפתח ב־${formatJerusalem(next.joinOpensAt)} (שעון ישראל)` : 'אין חלונות השתתפות עתידיים.'}</p></>);
  }
  if (phase === 'full') return centered(<><Users size={36} /><h2>הניסוי מלא</h2><p>{FULL_TEXT}</p></>);

  if (phase === 'form') {
    const label = experiment?.identifierLabel || 'קוד משתתף';
    return shell(<>{header}<div className="participant-phase">שלב 1 מתוך 4 · הזדהות</div>
      <label className="field" style={{ marginBottom: 18 }}>{label}<input value={identifier} onChange={e => setIdentifier(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void handleJoin(); } }} placeholder={label} autoComplete="off" autoFocus /></label>
      {error && <div className="form-error" role="alert" style={{ marginBottom: 16 }}>{error}</div>}
      <button className="btn btn-primary" style={{ width: '100%' }} disabled={busy || !stripDirectionMarks(identifier).trim()} onClick={() => void handleJoin()}>{busy ? <Loader2 size={17} className="animate-spin" /> : <ArrowLeft size={16} />} מעבר להוראות</button></>);
  }

  if (phase === 'instructions') {
    const game = session.game;
    const retry = session.quizAttempts === 1;
    return shell(<>{header}<div className="participant-phase">שלב 2 מתוך 4 · הוראות המשחק{retry && ' · ניסיון שני'}</div>
      {retry && <div className="form-error" role="alert" style={{ marginTop: 0, marginBottom: 16 }}>{QUIZ_RETRY_TEXT}</div>}
      {game.instructions ? <SafeInstructions html={game.instructions} /> : <div className="info-note">טרם נוספו הוראות.</div>}
      {game.show_table && <div style={{ marginTop: 20 }}><PayoffTable game={game} role={1} /></div>}
      {error && <div className="form-error" role="alert">{error}</div>}
      <button className="btn btn-primary" style={{ width: '100%', marginTop: 24 }} onClick={() => goToStep('quiz')}><ArrowLeft size={16} /> מעבר לבדיקת הבנה</button></>);
  }

  if (phase === 'quiz') {
    const questions = session.game.questions;
    const allAnswered = questions.every((_, i) => quizAnswers[i] !== undefined);
    return shell(<><div className="participant-header"><h1>בדיקת הבנה</h1><p>ניסיון {session.quizAttempts + 1} מתוך 2 · ענו על כל השאלות</p></div>
      {questions.map((q, i) => <div className="quiz-question" key={i}><h3>{i + 1}. {q.question}</h3>{q.options.map((opt, j) => <label key={j} className={`quiz-option ${quizAnswers[i] === j ? 'chosen' : ''}`}><input type="radio" name={`q-${i}`} checked={quizAnswers[i] === j} onChange={() => chooseAnswer(i, j)} />{opt}</label>)}</div>)}
      {error && <div className="form-error" role="alert" style={{ marginBottom: 16 }}>{error}</div>}
      <button className="btn btn-secondary" style={{ width: '100%' }} onClick={() => goToStep('instructions')}>חזרה להוראות</button>
      <button className="btn btn-primary" style={{ width: '100%' }} disabled={busy || !allAnswered} onClick={() => void handleQuiz()}>{busy ? <Loader2 size={17} className="animate-spin" /> : <CheckCircle2 size={16} />} בדיקת התשובות</button></>);
  }

  if (phase === 'lobby') return shell(<ParticipantLobby token={token} progress={session} onChange={onLobbyChange} onResync={() => void resync()} onUnauthorized={e => startOver(e.message)} />);

  // The game screen arrives in stage 4; until then a matched participant sees that the match worked.
  if (phase === 'game') {
    const interaction = session.interaction;
    return centered(<><Gamepad2 size={36} /><h2>נמצא שחקן נוסף</h2>
      {interaction && <div className="participant-phase" style={{ marginBottom: 0 }}>אינטראקציה {interaction.number} מתוך {session.totalInteractions} · {interaction.isTest ? 'אינטראקציית מבחן' : 'אינטראקציית למידה'}</div>}
      <p>{NOT_BUILT_YET}</p></>);
  }

  if (phase === 'done') return centered(<><div className="done-icon"><CheckCircle2 size={48} /></div><h2>הניסוי הסתיים</h2><p>תודה על השתתפותכם.</p><div className="payment-box"><small>התשלום שלכם</small><strong>{money(session.payment?.amount)}</strong></div></>);

  if (phase === 'excluded') return centered(<><AlertTriangle size={40} /><h2>ההשתתפות הסתיימה</h2><p>{REASON_TEXT[session.reason] || FALLBACK_REASON}</p></>);

  return null;
}
