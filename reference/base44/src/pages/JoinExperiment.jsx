import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { base44 } from '@/api/base44Client';
import { Loader2, Lock, ArrowLeft, CheckCircle2, AlertTriangle, Clock, CalendarClock } from 'lucide-react';
import PayoffTable from '@/components/lab/PayoffTable';
import SafeInstructions from '@/components/lab/SafeInstructions';
import ParticipantLobby from '@/components/lab/ParticipantLobby';
import ParticipantGame from '@/components/lab/ParticipantGame';
export default function JoinExperiment() {
  const { experimentId } = useParams();
  const slot = new URLSearchParams(window.location.search).get('slot') || '';
  const storageKey = 'lab_participant_' + experimentId + (slot ? '_' + slot : '');
  const [phase, setPhase] = useState('loading');
  const [participant, setParticipant] = useState(null);
  const [experiment, setExperiment] = useState(null);
  const [game, setGame] = useState(null);
  const [error, setError] = useState('');
  const [excludedReason, setExcludedReason] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [quizAnswers, setQuizAnswers] = useState({});
  const [quizAttempt, setQuizAttempt] = useState(1);
  const [matchData, setMatchData] = useState(null);
  const [resultData, setResultData] = useState(null);
  const [payment, setPayment] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!experimentId) return;
    (async () => {
      try {
        // The experiment and the participant are closed to the browser: this
        // function returns the join screen's data and only the caller's own record.
        const storedId = sessionStorage.getItem(storageKey);
        const res = await base44.functions.invoke('experimentPublic', { experiment_id: experimentId, participant_id: storedId || null });
        const data = res.data || {};
        if (data.error || !data.experiment) { setPhase('not_found'); return; }
        const exp = data.experiment;
        setExperiment(exp); setGame(data.game);
        const p = data.participant;
        if (p && p.experiment_id === experimentId) {
          setParticipant(p);
          if (p.status === 'done') { setPayment({ interactionId: p.payment_interaction_id, amount: p.payment_amount }); setPhase('done'); return; }
          if (p.status === 'excluded' || p.status === 'dropped') {
            let reason = '';
            try {
              const r = await base44.functions.invoke('lobbyJoin', { participant_id: p.id });
              reason = r.data?.reason || '';
            } catch {}
            setExcludedReason(reason || p.excluded_reason || '');
            setPhase('excluded');
            return;
          }
          if (p.quiz_passed) { setPhase('lobby'); return; }
          if (p.quiz_attempts > 0) { setQuizAttempt(2); setPhase('instructions'); return; }
          setPhase('instructions'); return;
        }
        if (exp.status === 'closed') { setPhase('closed'); return; }
        const now = new Date();
        const winIdx = exp.windows.findIndex(w => now >= new Date(w.opens_at) && now <= new Date(w.closes_at));
        if (winIdx < 0) { setPhase('outside_window'); return; }
        setPhase('entering');
      } catch { setPhase('not_found'); }
    })();
  }, [experimentId, storageKey]);

  const handleJoin = async () => {
    setBusy(true); setError('');
    try {
      const res = await base44.functions.invoke('joinExperiment', { experiment_id: experimentId, identifier });
      const data = res.data;
      if (data.status === 'outside_window') { setPhase('outside_window'); return; }
      if (data.error) { setError(data.error); return; }
      setParticipant(data.participant); setExperiment(data.experiment); setGame(data.game);
      sessionStorage.setItem(storageKey, data.participant.id);
      setPhase('instructions');
    } catch (e) { setError(e.response?.data?.error || e.message); }
    finally { setBusy(false); }
  };

  const handleQuiz = async () => {
    setBusy(true); setError('');
    const answers = game.questions.map((_, i) => quizAnswers[i]);
    try {
      const res = await base44.functions.invoke('submitQuiz', { participant_id: participant.id, answers });
      const data = res.data;
      if (data.passed) { setPhase('lobby'); }
      else if (data.excluded) { setExcludedReason('לא עברתם את בדיקת ההבנה בשני הניסיונות'); setPhase('excluded'); }
      else { setQuizAttempt(2); setPhase('instructions'); setQuizAnswers({}); }
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };

  const handleMatched = msg => { setMatchData(msg); setPhase('game'); };
  const handleCompleted = msg => { setResultData(msg); setPhase('result'); };
  const onCancelled = () => setPhase('lobby');
  const onDone = msg => { if (msg.excluded) { setExcludedReason(msg.reason || ''); setPhase('excluded'); return; } setPayment(msg.payment); setPhase('done'); };
  const backToLobby = () => setPhase('lobby');

  const money = n => new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', maximumFractionDigits: 2 }).format(n || 0);

  if (phase === 'loading') return <div className="participant-shell" dir="rtl"><div className="participant-card"><Loader2 className="animate-spin" size={28} /><p>טוען ניסוי…</p></div></div>;
  if (phase === 'not_found') return <div className="participant-shell" dir="rtl"><div className="participant-card center-content"><AlertTriangle size={36} /><h2>הניסוי לא נמצא</h2><p>ייתכן שהקישור אינו תקין.</p></div></div>;
  if (phase === 'closed') return <div className="participant-shell" dir="rtl"><div className="participant-card center-content"><Lock size={36} /><h2>הניסוי סגור</h2><p>ההשתתפות בניסוי זה אינה פתוחה כעת.</p></div></div>;
  if (phase === 'outside_window') {
    const now = new Date();
    const next = experiment?.windows?.find(w => now < new Date(w.opens_at));
    return <div className="participant-shell" dir="rtl"><div className="participant-card center-content"><CalendarClock size={36} /><h2>מחוץ לחלון ההשתתפות</h2><p>{next ? `החלון הבא ייפתח ב־${new Date(next.opens_at).toLocaleString('he-IL', { dateStyle: 'medium', timeStyle: 'short' })}` : 'אין חלונות השתתפות עתידיים.'}</p></div></div>;
  }

  if (phase === 'entering') return <div className="participant-shell" dir="rtl"><div className="participant-card"><div className="participant-header"><h1>{experiment?.title}</h1><p>{experiment?.game_title}</p></div><div className="participant-phase">שלב 1 מתוך 4 · הזדהות</div><label className="field" style={{ marginBottom: 18 }}>{experiment?.identifier_label || 'קוד משתתף'}<input value={identifier} onChange={e => setIdentifier(e.target.value)} onKeyDown={e => e.key === 'Enter' && identifier && handleJoin()} placeholder={experiment?.identifier_label || 'הזינו מזהה'} autoFocus /></label>{error && <div className="form-error" style={{ marginBottom: 16 }}>{error}</div>}<button className="btn btn-primary" style={{ width: '100%' }} disabled={busy || !identifier.trim()} onClick={handleJoin}>{busy ? <Loader2 size={17} className="animate-spin" /> : <ArrowLeft size={16} />} מעבר להוראות</button></div></div>;

  if (phase === 'instructions') return <div className="participant-shell" dir="rtl"><div className="participant-card"><div className="participant-header"><h1>{experiment?.title}</h1><p>{experiment?.game_title}</p></div><div className="participant-phase">שלב 2 מתוך 4 · הוראות המשחק {quizAttempt === 2 && ' · ניסיון שני'}</div>{game?.instructions ? <SafeInstructions html={game.instructions} /> : <div className="info-note">טרם נוספו הוראות.</div>}{game?.show_table && <div style={{ marginTop: 20 }}><PayoffTable game={game} role={1} /></div>}<button className="btn btn-primary" style={{ width: '100%', marginTop: 24 }} onClick={() => setPhase('quiz')}><ArrowLeft size={16} /> מעבר לבדיקת הבנה</button></div></div>;

  if (phase === 'quiz') {
    const allAnswered = game?.questions?.every((_, i) => quizAnswers[i] !== undefined);
    return <div className="participant-shell" dir="rtl"><div className="participant-card"><div className="participant-header"><h1>בדיקת הבנה</h1><p>ניסיון {quizAttempt} מתוך 2 · ענו על כל השאלות</p></div>{game?.questions?.map((q, i) => <div className="quiz-question" key={i}><h3>{i + 1}. {q.text}</h3>{q.options.map((opt, j) => <label key={j} className={`quiz-option ${quizAnswers[i] === j ? 'chosen' : ''}`}><input type="radio" name={`q-${i}`} checked={quizAnswers[i] === j} onChange={() => setQuizAnswers(a => ({ ...a, [i]: j }))} />{opt}</label>)}</div>)}{error && <div className="form-error" style={{ marginBottom: 16 }}>{error}</div>}<button className="btn btn-primary" style={{ width: '100%' }} disabled={busy || !allAnswered} onClick={handleQuiz}>{busy ? <Loader2 size={17} className="animate-spin" /> : <CheckCircle2 size={16} />} בדיקת התשובות</button></div></div>;
  }

  if (phase === 'lobby') return <div className="participant-shell" dir="rtl"><div className="participant-card"><ParticipantLobby participant={participant} experiment={experiment} onMatched={handleMatched} onDone={onDone} /></div></div>;

  if (phase === 'game') return <div className="participant-shell" dir="rtl"><div className="participant-card wide"><ParticipantGame participantId={participant.id} interactionId={matchData.interactionId} interactionNumber={matchData.interactionNumber} isTest={matchData.isTest} onCompleted={handleCompleted} onCancelled={onCancelled} /></div></div>;

  if (phase === 'result') return <div className="participant-shell" dir="rtl"><div className="participant-card center-content"><CheckCircle2 size={40} /><h2>האינטראקציה הסתיימה</h2><div className="result-grid"><div className="result-row"><span>הפעולה שלך</span><strong>{(resultData.role === 1 ? game.actions1 : game.actions2)[resultData.role === 1 ? resultData.action1 : resultData.action2]}</strong></div><div className="result-row"><span>הפעולה של השחקן האחר</span><strong>{(resultData.role === 1 ? game.actions2 : game.actions1)[resultData.role === 1 ? resultData.action2 : resultData.action1]}</strong></div><div className="result-row highlighted"><span>הנקודות שלך</span><strong className="points-pill">{resultData.role === 1 ? resultData.payoff1 : resultData.payoff2}</strong></div></div><button className="btn btn-primary" onClick={backToLobby}><ArrowLeft size={16} /> מעבר לאינטראקציה הבאה</button></div></div>;

  if (phase === 'done') return <div className="participant-shell" dir="rtl"><div className="participant-card center-content"><div className="done-icon"><CheckCircle2 size={48} /></div><h2>הניסוי הסתיים</h2><p>תודה על השתתפותכם.</p><div className="payment-box"><small>התשלום שלכם</small><strong>{money(payment?.amount)}</strong></div></div></div>;

  if (phase === 'excluded') return <div className="participant-shell" dir="rtl"><div className="participant-card center-content"><AlertTriangle size={40} /><h2>ההשתתפות הסתיימה</h2><p>{excludedReason || 'לא ניתן להמשיך בניסוי.'}</p></div></div>;

  return null;
}