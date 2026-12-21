import React, { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import PayoffTable from '@/components/lab/PayoffTable';
import { CheckCircle2, Clock, Hourglass, Loader2, Users } from 'lucide-react';

// Polling only (CLAUDE.md, "Live updates"); stage 4 sets the 1.5 s and 5 s cadence and the server time.
const POLL_MS = 10000;

export default function ParticipantGame({ participantId, interactionId, interactionNumber, isTest, onCompleted, onCancelled }) {
  const stoppedRef = useRef(false);
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [sampledAt, setSampledAt] = useState(null);
  const [timeLeft, setTimeLeft] = useState(null);
  const [pending, setPending] = useState(null);

  const apply = data => {
    setState(data);
    if (data.status === 'completed') {
      stoppedRef.current = true;
      onCompleted({
        role: data.role,
        action1: data.finalAction1,
        action2: data.finalAction2,
        payoff1: data.finalPayoff1,
        payoff2: data.finalPayoff2
      });
    } else if (data.status === 'cancelled') {
      stoppedRef.current = true;
      onCancelled({ reason: 'cancelled' });
    }
  };

  const refresh = async () => {
    if (stoppedRef.current) return;
    try {
      const data = await api.participant.state({ interaction_id: interactionId, participant_id: participantId });
      setSampledAt(new Date());
      setError('');
      apply(data);
    } catch (e) {
      setSampledAt(new Date());
      setError(e?.message || 'שגיאת תקשורת עם השרת');
    }
  };

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, POLL_MS);

    return () => {
      stoppedRef.current = true;
      clearInterval(interval);
    };
  }, [interactionId, participantId]);

  useEffect(() => {
    if (!state?.deadline) { setTimeLeft(null); return; }
    const tick = () => setTimeLeft(Math.max(0, Math.ceil((Date.parse(state.deadline) - Date.now()) / 1000)));
    tick();
    const interval = setInterval(tick, 250);
    return () => clearInterval(interval);
  }, [state?.deadline]);

  const act = async payload => {
    if (pending !== null || stoppedRef.current) return;
    setPending(payload.keep ? 'keep' : payload.action);
    setError('');
    try {
      const data = await api.participant.action({ interaction_id: interactionId, participant_id: participantId, ...payload });
      setSampledAt(new Date());
      apply(data);
    } catch (e) {
      setSampledAt(new Date());
      setError(e?.message || 'שגיאת תקשורת עם השרת');
    } finally {
      setPending(null);
    }
  };

  const lastSample = sampledAt
    ? sampledAt.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '—';

  const statusLine = <div style={{ marginTop: 16, fontSize: 11, color: '#8b928a', display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
    <span>דגימה אחרונה: {lastSample}</span>
    {error && <span style={{ color: '#b42318', fontWeight: 600 }}>{error}</span>}
  </div>;

  if (!state) return <div className="lobby-waiting">
    <div className="waiting-spinner" />
    <h2>מתחברים לחדר המשחק</h2>
    <p>טוען את מצב האינטראקציה…</p>
    {statusLine}
  </div>;

  const game = state.game || {};
  const role = state.role;
  const myActions = role === 1 ? game.actions1 : game.actions2;
  const myAction = state.myAction;
  const otherAction = state.otherAction;
  const bothChosen = myAction !== null && myAction !== undefined && otherAction !== null && otherAction !== undefined;
  const isMyTurn = state.status === 'turn' && state.currentTurn === role;
  const waitingForOwnerAck = state.status === 'turn' && !state.ownerSeen;
  const choosingInitial = state.status === 'initial' && (myAction === null || myAction === undefined);
  const canPick = choosingInitial || (state.status === 'turn' && isMyTurn);
  const chosenWaiting = state.status === 'initial' && !choosingInitial && !bothChosen;

  return <div className="game-screen" dir="rtl">
    <div className="game-header">
      <div><span className="game-interaction-label">אינטראקציה {interactionNumber ?? state.interactionNumber}{isTest ?? state.isTest ? ' · מבחן' : ' · למידה'}</span></div>
      <span className="game-role-badge">שחקן {role}</span>
    </div>

    {state.secondChance && state.status === 'initial' && <div className="warning-note">הזמן נגמר לפני שבחרתם פעולה. זוהי הזדמנות נוספת ואחרונה.</div>}

    {bothChosen && <div className="current-state-panel">
      <div className="current-state-row"><span>הפעולה שלך</span><strong>{myActions?.[myAction]}</strong></div>
      <div className="current-state-row"><span>הפעולה של השחקן האחר</span><strong>{(role === 1 ? game.actions2 : game.actions1)?.[otherAction]}</strong></div>
      <div className="current-state-row highlighted"><span>הנקודות שלך</span><strong className="points-pill">{state.myPayoff}</strong></div>
    </div>}

    <div className="game-table-section"><h3>טבלת האפשרויות והתשלומים</h3><PayoffTable game={game} role={role} /></div>

    {choosingInitial && <div className="turn-banner your-turn"><Users size={20} /><span>בחרו את הפעולה הראשונית שלכם</span></div>}
    {state.status === 'turn' && isMyTurn && !waitingForOwnerAck && <div className="turn-banner your-turn"><span>תורכם להחליט — בחרו פעולה אחרת או השאירו את הנוכחית</span></div>}
    {state.status === 'turn' && !isMyTurn && <div className="turn-banner waiting"><Hourglass size={20} /><span>המערכת ממתינה להחלטת השחקן האחר</span></div>}

    {timeLeft !== null && <div className={`timer-display ${timeLeft <= 5 ? 'urgent' : ''}`}><Clock size={18} /> נותרו {timeLeft} שניות</div>}

    {canPick && <div className="game-actions">
      {myActions?.map((action, i) => <button
        key={i}
        className={`game-action-btn ${myAction === i && bothChosen ? 'current' : ''}`}
        disabled={pending !== null}
        onClick={() => act({ action: i })}
      >{action}{myAction === i && bothChosen && <CheckCircle2 size={16} />}</button>)}
    </div>}

    {state.status === 'turn' && isMyTurn && bothChosen && <button className="keep-btn" disabled={pending !== null} onClick={() => act({ keep: true })}>השארת הפעולה הנוכחית ({myActions?.[myAction]})</button>}

    {pending !== null && <div className="info-note" style={{ marginTop: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
      <Loader2 size={15} className="animate-spin" /> הבחירה נשלחת…
    </div>}

    {pending === null && chosenWaiting && <div className="info-note" style={{ marginTop: 14, textAlign: 'center' }}>
      בחרת: <strong>{myActions?.[myAction]}</strong> · ממתינים לשחקן האחר
    </div>}

    {statusLine}
  </div>;
}