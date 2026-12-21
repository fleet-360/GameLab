import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '@/lib/api';
import { formatJerusalem } from '@/lib/jerusalem-time';
import { participantKey, tokenStore, uiStore } from '@/lib/participant-storage';
import { stripDirectionMarks } from '@/engine';
import { CUT_SHORT_NOTICE, FULL_TEXT } from '@/components/participant/copy';
import { ExcludedScreen, FinalScreen, InstructionsScreen, JoinScreen, MessageScreen, QuizScreen, ResultScreen, RetryButton } from '@/components/participant/screens';
import ParticipantLobby from '@/components/lab/ParticipantLobby';
import ParticipantGame from '@/components/lab/ParticipantGame';

// Q21: the result screen moves on after 10 seconds, or at once on a click.
const RESULT_SECONDS = 10;

// The join page's state, from the server (Q15, Q33): which screen it shows before anyone joins.
const PUBLIC_PHASE = { open: 'form', full: 'full', upcoming: 'upcoming', over: 'over', closed: 'closed' };
// Outside a window, when full and when closed, the page checks again every 5 seconds: a window
// opens, a place frees, or the researcher reopens the experiment or adds a window.
const PUBLIC_RECHECK_MS = 5000;
const RECHECKED_PHASES = new Set(['upcoming', 'full', 'closed', 'over']);
// The instructions and quiz screens call the session every minute: a heartbeat (Q14).
const SESSION_HEARTBEAT_MS = 60000;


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
  const [result, setResult] = useState(null);
  const [resultLeft, setResultLeft] = useState(RESULT_SECONDS);
  const [notice, setNotice] = useState('');
  const busyRef = useRef(false);
  const sessionRef = useRef(session);
  sessionRef.current = session;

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
    setResult(null); setNotice('');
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

  const onLobbyChange = (progress) => {
    setNotice('');
    applySession({ ...session, ...progress });
  };

  // Every game reply carries the participant's own progress; the page keeps it with the session.
  const progressOf = ({ view: _view, ...progress }) => progress;
  const onGameReply = (reply) => setSession(s => ({ ...s, ...progressOf(reply) }));
  const onGameEnded = (reply) => {
    const next = { ...sessionRef.current, ...progressOf(reply) };
    if (reply.view.status === 'completed') {
      setSession(next);
      setResult(reply.view);
      setPhase('result');
      return;
    }
    // Cut short (rules 6 and 7): a player sent back to the pool sees why (Q17); a dropped or
    // excluded one sees their own final screen.
    if (next.status === 'waiting') setNotice(CUT_SHORT_NOTICE[reply.view.endReason] ?? '');
    applySession(next);
  };

  /** Leaves the result screen: the lobby, or after the last interaction the final screen. */
  const leaveResult = useCallback(() => {
    setResult(null);
    applySession(sessionRef.current);
  }, [applySession]);

  useEffect(() => {
    if (phase !== 'result') return undefined;
    const started = Date.now();
    setResultLeft(RESULT_SECONDS);
    const timer = setInterval(() => {
      const left = RESULT_SECONDS - Math.floor((Date.now() - started) / 1000);
      if (left > 0) setResultLeft(left);
      else { clearInterval(timer); leaveResult(); }
    }, 250);
    return () => clearInterval(timer);
  }, [phase, leaveResult]);

  const experiment = session?.experiment ?? publicInfo?.experiment;
  const final = phase === 'done' || phase === 'excluded';
  // Q7: a resumed session shows whose it is, with a button that forgets it; final screens show the button too.
  const top = session && (resumed || final) ? <div className="pt-resume" data-testid="resume-bar">
    <span>{resumed ? <>ממשיכים כמשתתף <bdi dir="ltr">{session.maskedIdentifier}</bdi></> : <>השתתפות: <bdi dir="ltr">{session.maskedIdentifier}</bdi></>}</span>
    <button type="button" onClick={() => startOver()}>זה לא אני / משתתף חדש</button>
  </div> : null;
  const message = (props) => <MessageScreen top={top} {...props} />;

  if (phase === 'loading') return message({ icon: 'loading', title: 'טוען ניסוי…' });
  if (phase === 'not_found') return message({ icon: 'missing', title: 'הניסוי לא נמצא', text: 'ייתכן שהקישור אינו תקין. בדקו את הקישור שקיבלתם.' });
  if (phase === 'error') return message({ icon: 'error', warning: true, title: 'לא ניתן לטעון את הניסוי', text: error || 'אירעה שגיאה. נסו שוב בעוד רגע.', children: <RetryButton onClick={() => setRestarts(n => n + 1)} /> });
  if (phase === 'closed') return message({ icon: 'lock', title: 'הניסוי סגור', text: 'ההשתתפות בניסוי זה אינה פתוחה כעת.' });
  if (phase === 'over') return message({ icon: 'lock', title: 'הניסוי סגור', text: 'חלונות ההשתתפות בניסוי זה הסתיימו.' });
  if (phase === 'upcoming') {
    const next = publicInfo?.nextWindow;
    return message({ icon: 'calendar', title: 'מחוץ לחלון ההשתתפות', textTestId: 'next-window',
      text: next ? `החלון הבא ייפתח ב־${formatJerusalem(next.joinOpensAt)} (שעון ישראל)` : 'אין חלונות השתתפות עתידיים.',
      children: next && <p className="pt-small">הדף יתעדכן לבד כשהחלון ייפתח.</p> });
  }
  if (phase === 'full') return message({ icon: 'users', warning: true, title: 'הניסוי מלא', text: FULL_TEXT, children: <p className="pt-small">הדף בודק שוב לבד כל כמה שניות.</p> });

  if (phase === 'form') return <JoinScreen top={top} experiment={experiment} value={identifier} onValue={setIdentifier} onSubmit={() => void handleJoin()}
    busy={busy} error={error} canSubmit={!!stripDirectionMarks(identifier).trim()} />;

  if (phase === 'instructions') return <InstructionsScreen top={top} experiment={experiment} game={session.game} retry={session.quizAttempts === 1} error={error} onNext={() => goToStep('quiz')} />;

  if (phase === 'quiz') return <QuizScreen top={top} questions={session.game.questions} attempts={session.quizAttempts} answers={quizAnswers}
    onAnswer={chooseAnswer} onBack={() => goToStep('instructions')} onSubmit={() => void handleQuiz()} busy={busy} error={error} />;

  if (phase === 'lobby') return <ParticipantLobby top={top} token={token} progress={session} notice={notice} onChange={onLobbyChange} onResync={() => void resync()} onUnauthorized={e => startOver(e.message)} />;

  if (phase === 'game') return <ParticipantGame top={top} token={token} onReply={onGameReply} onEnded={onGameEnded} onResync={() => void resync()} onUnauthorized={e => startOver(e.message)} />;

  // Both players' final actions and points (Q19), then the lobby or the final screen (Q21).
  if (phase === 'result' && result) return <ResultScreen top={top} view={result} total={session.totalInteractions}
    left={session.totalInteractions - session.completedInteractions} secondsLeft={resultLeft} onNext={leaveResult} />;

  if (phase === 'done') return <FinalScreen top={top} payment={session.payment} total={session.totalInteractions} />;

  if (phase === 'excluded') return <ExcludedScreen top={top} reason={session.reason} />;

  return null;
}
