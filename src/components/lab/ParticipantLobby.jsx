import React, { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { formatJerusalemTime } from '@/lib/jerusalem-time';

/**
 * The waiting screen. Each lobby call is the participant's heartbeat and may match them (rule 8),
 * so it polls every 1.5 seconds, one request at a time (the next is scheduled when the reply
 * arrives), and at once when the tab becomes visible again. It hands any status but waiting to
 * the page: "playing" moves both matched players on, whichever of them triggered the match. After
 * an interaction was cut short, the page passes a notice that says why (Q17).
 */
const POLL_MS = 1500;

export default function ParticipantLobby({ token, progress, notice, onChange, onResync, onUnauthorized }) {
  const [pooled, setPooled] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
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
        setUpdatedAt(reply.serverNow);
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
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [token]);

  return <div className="lobby-waiting">
    {notice && <div className="warning-note" role="status" data-testid="lobby-notice">{notice}</div>}
    <div className="waiting-spinner" />
    <h2>ממתינים לשידוך</h2>
    <p>אנו מחפשים שחקן נוסף לאינטראקציה הבאה שלכם.</p>
    {error && <div className="form-error" role="alert" style={{ marginBottom: 16 }}>{error}</div>}
    <div className="lobby-progress"><span>אינטראקציות שהושלמו</span><strong>{completed} / {total}</strong></div>
    <div className="lobby-progress"><span>ממתינים כרגע בתור</span><strong data-testid="lobby-pooled">{pooled === null ? '—' : pooled}</strong></div>
    <div className="lobby-progress"><span>עדכון אחרון (שעון ישראל)</span><strong data-testid="lobby-updated" dir="ltr">{updatedAt ? formatJerusalemTime(updatedAt) : '—'}</strong></div>
  </div>;
}
