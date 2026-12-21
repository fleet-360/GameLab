import React, { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import GameScreen from '@/components/participant/GameScreen';
import { MessageScreen } from '@/components/participant/screens';

/**
 * The live game screen (rules 1-3 and 13; Q8, Q16, Q19). Polling only (CLAUDE.md, 'Live
 * updates'), one state call at a time, the next scheduled when the reply arrives: every 1.5
 * seconds while the player waits for the other player, every 5 seconds on their own decision, at
 * once when the tab becomes visible again, and once just after a countdown reaches zero, so the
 * timeout shows. A state call is the heartbeat while the interaction lasts (rule 7).
 *
 * An action's reply is the new state, applied at once; a refused action carries the current state,
 * applied the same way with no error shown (docs/port-map.md, '409 on action'). A reply older than
 * the one on screen is ignored. The countdown runs against the server's clock: the offset between
 * serverNow and the moment the reply arrived (rule 13). When the interaction ends, the page gets the
 * last reply (onEnded) and shows what follows. What it shows is GameScreen, fed with the view.
 */
const WAITING_POLL_MS = 1500;
const DECIDING_POLL_MS = 5000;
const TICK_MS = 250;
// The server applies a deadline once it has passed: the poll at zero waits this much longer.
const AFTER_DEADLINE_MS = 300;

/** In progress with no decision of the player's own pending: the other player decides. */
const waitingFor = view => view.status === 'in_progress' && view.myDecision === null;

export default function ParticipantGame({ token, top = null, onReply, onEnded, onResync, onUnauthorized }) {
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

  if (!view) return <MessageScreen icon='loading' title='מתחברים לחדר המשחק' text={error || 'טוען את מצב האינטראקציה…'} testId='game-loading' />;

  const decision = view.status === 'in_progress' ? view.myDecision : null;
  const seconds = remainingMs === null ? null : Math.max(0, Math.ceil(remainingMs / 1000));
  const base = { interactionId: view.interactionId };
  const act = body => void loop.current?.act({ ...base, ...body });

  return <GameScreen top={top} view={view} total={reply.totalInteractions} seconds={view.status === 'in_progress' ? seconds : null} sending={pending !== null} error={error}
    onInitial={index => decision?.phase === 'initial' && act({ kind: 'initial', actionIndex: index, chance: decision.secondChance ? 2 : 1 })}
    onChange={index => decision?.phase === 'turn' && act({ kind: 'change', actionIndex: index, version: view.version })}
    onKeep={() => decision?.phase === 'turn' && act({ kind: 'keep', version: view.version })} />;
}
