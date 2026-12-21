import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock, Hourglass, Loader2, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { formatJerusalemTime } from '@/lib/jerusalem-time';
import PayoffTable from '@/components/lab/PayoffTable';

/**
 * The live game screen (rules 1-3 and 13; Q8, Q16, Q19). Polling only (CLAUDE.md, "Live
 * updates"), one state call at a time, the next scheduled when the reply arrives: every 1.5
 * seconds while the player waits for the other player, every 5 seconds on their own decision, at
 * once when the tab becomes visible again, and once just after a countdown reaches zero, so the
 * timeout shows. A state call is the heartbeat while the interaction lasts (rule 7).
 *
 * An action's reply is the new state, applied at once; a refused action carries the current state,
 * applied the same way with no error shown (docs/port-map.md, "409 on action"). A reply older than
 * the one on screen is ignored. The countdown runs against the server's clock: the offset between
 * serverNow and the moment the reply arrived (rule 13). When the interaction ends, the page gets the
 * last reply (onEnded) and shows what follows.
 */
const WAITING_POLL_MS = 1500;
const DECIDING_POLL_MS = 5000;
const TICK_MS = 250;
// The server applies a deadline once it has passed: the poll at zero waits this much longer.
const AFTER_DEADLINE_MS = 300;

/** In progress with no decision of the player's own pending: the other player decides. */
const waitingFor = view => view.status === 'in_progress' && view.myDecision === null;

export default function ParticipantGame({ token, onReply, onEnded, onResync, onUnauthorized }) {
  const [reply, setReply] = useState(null);
  const [offset, setOffset] = useState(0);
  const [pending, setPending] = useState(null);
  const [error, setError] = useState('');
  const [clock, setClock] = useState(() => Date.now());
  const handlers = useRef({ onReply, onEnded, onResync, onUnauthorized });
  handlers.current = { onReply, onEnded, onResync, onUnauthorized };
  const loop = useRef(null);
  const pendingRef = useRef(false);
  const polledAt = useRef(null);

  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    let again = false;
    let timer = null;
    let shown = null;

    const schedule = (ms) => {
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(poll, ms ?? (shown && !waitingFor(shown) ? DECIDING_POLL_MS : WAITING_POLL_MS));
    };
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
    };
    const accept = (next, receivedAt) => {
      if (stopped) return;
      const view = next.view;
      if (shown && view.interactionId === shown.interactionId && view.version < shown.version) return;
      shown = view;
      setOffset(Date.parse(next.serverNow) - receivedAt);
      setReply(next);
      handlers.current.onReply(next);
      if (view.status !== 'in_progress') {
        stop();
        handlers.current.onEnded(next);
      }
    };
    const poll = async () => {
      if (stopped) return;
      if (inFlight) { again = true; return; }
      clearTimeout(timer);
      inFlight = true;
      try {
        const next = await api.participant.state(token);
        accept(next, Date.now());
        if (!stopped) setError('');
      } catch (e) {
        if (stopped) return;
        if (e?.status === 401) { stop(); handlers.current.onUnauthorized(e); return; }
        // Not in an interaction after all: the page asks the session where the participant stands.
        if (e?.status === 409) { stop(); handlers.current.onResync(); return; }
        setError(e?.message || 'שגיאת תקשורת עם השרת');
      } finally {
        inFlight = false;
        if (!stopped) schedule(again ? 0 : undefined);
        again = false;
      }
    };
    const act = async (body) => {
      if (stopped || pendingRef.current) return;
      pendingRef.current = true;
      setPending(body.kind === 'keep' ? 'keep' : body.actionIndex);
      setError('');
      try {
        accept(await api.participant.action(token, body), Date.now());
      } catch (e) {
        if (stopped) return;
        if (e?.status === 401) { stop(); handlers.current.onUnauthorized(e); return; }
        if (e?.state) accept(e.state, Date.now());
        else setError(e?.message || 'שגיאת תקשורת עם השרת');
      } finally {
        pendingRef.current = false;
        setPending(null);
        // The reply set the cadence the new state needs.
        if (!stopped && !inFlight) schedule();
      }
    };
    loop.current = { poll, act };

    const onVisible = () => {
      if (document.visibilityState === 'visible') void poll();
    };
    document.addEventListener('visibilitychange', onVisible);
    const tick = setInterval(() => setClock(Date.now()), TICK_MS);
    void poll();
    return () => {
      stop();
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisible);
      loop.current = null;
    };
  }, [token]);

  const view = reply?.view ?? null;
  const deadline = view?.countdown?.deadline ?? null;
  const remainingMs = deadline === null ? null : Date.parse(deadline) - (clock + offset);

  // A countdown that reached zero polls once, so the timeout's result shows without waiting.
  useEffect(() => {
    if (deadline !== null && remainingMs !== null && remainingMs <= -AFTER_DEADLINE_MS && polledAt.current !== deadline) {
      polledAt.current = deadline;
      void loop.current?.poll();
    }
  }, [deadline, remainingMs]);

  const statusLine = <div className="game-status-line">
    <span>דגימה אחרונה: <bdi dir="ltr">{reply ? formatJerusalemTime(reply.serverNow) : '—'}</bdi></span>
    {error && <span role="alert" style={{ color: '#b42318', fontWeight: 600 }}>{error}</span>}
  </div>;

  if (!view) return <div className="lobby-waiting">
    <div className="waiting-spinner" />
    <h2>מתחברים לחדר המשחק</h2>
    <p>טוען את מצב האינטראקציה…</p>
    {statusLine}
  </div>;

  const live = view.status === 'in_progress';
  const decision = live ? view.myDecision : null;
  const choosingInitial = decision?.phase === 'initial';
  const myTurn = decision?.phase === 'turn';
  const waiting = waitingFor(view);
  const myLabel = view.myAction === null ? null : view.actions.mine[view.myAction];
  const seconds = remainingMs === null ? null : Math.max(0, Math.ceil(remainingMs / 1000));
  const ownClock = view.countdown?.whose === 'me';

  const choose = (index) => {
    const base = { interactionId: view.interactionId };
    if (choosingInitial) void loop.current?.act({ ...base, kind: 'initial', actionIndex: index, chance: decision.secondChance ? 2 : 1 });
    // A click on the current action keeps it (docs/port-map.md, "ParticipantGame action kinds").
    else if (myTurn && index === view.myAction) void loop.current?.act({ ...base, kind: 'keep', version: view.version });
    else if (myTurn) void loop.current?.act({ ...base, kind: 'change', actionIndex: index, version: view.version });
  };

  return <div className="game-screen" dir="rtl" data-testid="game-screen">
    <div className="game-header">
      <span className="game-interaction-label" data-testid="game-interaction">אינטראקציה {view.interactionNumber} מתוך {reply.totalInteractions}{view.isTest ? ' · מבחן' : ' · למידה'}</span>
      <span className="game-role-badge">שחקן {view.role}</span>
    </div>

    {choosingInitial && decision.secondChance && <div className="warning-note" role="alert" data-testid="second-chance">הזמן נגמר לפני שבחרתם פעולה. זוהי הזדמנות נוספת ואחרונה.</div>}

    {view.revealed && view.points && <div className="current-state-panel" data-testid="current-state">
      <div className="current-state-row"><span>הפעולה שלך</span><strong>{myLabel}</strong></div>
      <div className="current-state-row"><span>הפעולה של השחקן האחר</span><strong>{view.actions.other[view.otherAction]}</strong></div>
      <div className="current-state-row highlighted"><span>הנקודות שלך</span><strong className="points-pill">{view.points.mine}</strong></div>
      <div className="current-state-row"><span>הנקודות של השחקן האחר</span><strong>{view.points.other}</strong></div>
    </div>}

    <div className="game-table-section"><h3>טבלת האפשרויות והתשלומים</h3><PayoffTable rows={view.payoffTable} current={view.revealed ? { myAction: view.myAction, otherAction: view.otherAction } : null} /></div>

    {choosingInitial && <div className="turn-banner your-turn" data-testid="turn-banner"><Users size={20} /><span>בחרו את הפעולה הראשונית שלכם</span></div>}
    {myTurn && <div className="turn-banner your-turn" data-testid="turn-banner"><span>תורכם להחליט — בחרו פעולה אחרת או השאירו את הנוכחית</span></div>}
    {waiting && <div className="turn-banner waiting" data-testid="turn-banner"><Hourglass size={20} /><span>המערכת ממתינה להחלטת השחקן האחר</span></div>}

    {live && seconds !== null && <div className={`timer-display ${ownClock && seconds <= 5 ? 'urgent' : ''}`} data-testid="countdown">
      <Clock size={18} /> {ownClock ? `נותרו ${seconds} שניות` : `לשחקן השני נותרו ${seconds} שניות`}
    </div>}

    {(choosingInitial || myTurn) && <div className="game-actions">
      {view.actions.mine.map((label, i) => {
        const current = myTurn && view.myAction === i;
        return <button key={i} type="button" className={`game-action-btn ${current ? 'current' : ''}`} disabled={pending !== null} onClick={() => choose(i)}>
          {label}{current && <CheckCircle2 size={16} />}
        </button>;
      })}
    </div>}

    {myTurn && <button type="button" className="keep-btn" disabled={pending !== null} onClick={() => choose(view.myAction)}>השארת הפעולה הנוכחית ({myLabel})</button>}

    {pending !== null && <div className="info-note choice-note" role="status"><Loader2 size={15} className="animate-spin" /> הבחירה נשלחת…</div>}

    {pending === null && waiting && myLabel !== null && <div className="info-note choice-note" role="status" data-testid="choice-note">
      <span>בחרת: <strong>{myLabel}</strong> · ממתינים לשחקן השני</span>
    </div>}

    {statusLine}
  </div>;
}
