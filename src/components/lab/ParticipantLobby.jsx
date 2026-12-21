import React, { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { WaitingScreen } from '@/components/participant/screens';

/**
 * The waiting screen. Each lobby call is the participant's heartbeat and may match them (rule 8),
 * so it polls every 1.5 seconds, one request at a time (the next is scheduled when the reply
 * arrives), and at once when the tab becomes visible again. It hands any status but waiting to
 * the page: "playing" moves both matched players on, whichever of them triggered the match. After
 * an interaction was cut short, the page passes a notice that says why (Q17). What it shows is
 * WaitingScreen, with `top` (the page's resume bar) above it.
 */
const POLL_MS = 1500;

export default function ParticipantLobby({ token, progress, notice, top, onChange, onResync, onUnauthorized }) {
  const [pooled, setPooled] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const [completed, setCompleted] = useState(progress.completedInteractions);
  const [total, setTotal] = useState(progress.totalInteractions);
  const [error, setError] = useState('');
  const handlers = useRef({ onChange, onResync, onUnauthorized });
  handlers.current = { onChange, onResync, onUnauthorized };

  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    let timer = null;
    const poll = async () => {
      if (stopped || inFlight) return;
      clearTimeout(timer);
      inFlight = true;
      try {
        const reply = await api.participant.lobby(token);
        if (stopped) return;
        setError('');
        setUpdatedAt(Date.now());
        if (typeof reply.pooled === 'number') setPooled(reply.pooled);
        setCompleted(reply.completedInteractions);
        setTotal(reply.totalInteractions);
        if (reply.status !== 'waiting') {
          stopped = true;
          handlers.current.onChange(reply);
        }
      } catch (e) {
        if (stopped) return;
        if (e?.status === 401) {
          stopped = true;
          handlers.current.onUnauthorized(e);
        } else if (e?.status === 409) {
          stopped = true;
          handlers.current.onResync();
        } else {
          setError(e?.message || 'שגיאת תקשורת עם השרת');
        }
      } finally {
        inFlight = false;
        if (!stopped) timer = setTimeout(poll, POLL_MS);
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poll();
    };
    document.addEventListener('visibilitychange', onVisible);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [token]);

  // The next interaction is the participant's own next number; the last one is the test (rule 8).
  const number = Math.min(completed + 1, total);
  return <WaitingScreen top={top} total={total} next={{ number, isTest: number === total }} pooled={pooled} notice={notice} error={error}
    updatedSeconds={updatedAt === null ? null : Math.max(0, Math.round((now - updatedAt) / 1000))} />;
}
