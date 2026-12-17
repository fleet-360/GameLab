import React, { useEffect, useRef, useState } from 'react';
import { base44 } from '@/api/base44Client';

const POLL_MS = 10000;

export default function ParticipantLobby({ participant, experiment, onMatched, onDone }) {
  const stoppedRef = useRef(false);
  const [pooled, setPooled] = useState(null);
  const [sampledAt, setSampledAt] = useState(null);
  const [completed, setCompleted] = useState(participant.completed_interactions || 0);
  const [error, setError] = useState('');

  useEffect(() => {
    const tick = async () => {
      if (stoppedRef.current) return;
      try {
        const res = await base44.functions.invoke('lobbyJoin', { participant_id: participant.id });
        if (stoppedRef.current) return;
        const data = res.data || {};
        setSampledAt(new Date());
        if (data.error) { setError(data.error); return; }
        setError('');
        // "matched" is the answer to the participant who created the interaction;
        // "playing" with an interaction id is the same news for the partner who
        // was claimed into it, and for any page refreshed mid-interaction.
        if ((data.status === 'matched' || data.status === 'playing') && data.interactionId) {
          stoppedRef.current = true;
          onMatched(data);
          return;
        }
        if (data.status === 'done') { stoppedRef.current = true; onDone(data); return; }
        if (data.status === 'excluded') { stoppedRef.current = true; onDone({ ...data, excluded: true }); return; }
        setPooled(typeof data.pooled === 'number' ? data.pooled : null);
        if (typeof data.completedInteractions === 'number') setCompleted(data.completedInteractions);
      } catch (e) {
        setSampledAt(new Date());
        setError(e?.response?.data?.error || e?.message || 'שגיאת תקשורת עם השרת');
      }
    };
    tick();
    const interval = setInterval(tick, POLL_MS);
    return () => { stoppedRef.current = true; clearInterval(interval); };
  }, [participant.id]);

  const total = (experiment.learning_rounds || 3) + 1;
  const lastSample = sampledAt
    ? sampledAt.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '—';

  return <div className="lobby-waiting">
    <div className="waiting-spinner" />
    <h2>ממתינים לשידוך</h2>
    <p>אנו מחפשים שחקן נוסף לאינטראקציה הבאה שלכם.</p>
    {error && <div className="form-error" style={{ marginBottom: 16 }}>{error}</div>}
    <div className="lobby-progress"><span>אינטראקציות שהושלמו</span><strong>{completed} / {total}</strong></div>
    <div className="lobby-progress"><span>ממתינים כרגע בתור</span><strong>{pooled === null ? '—' : pooled}</strong></div>
    <div className="lobby-progress"><span>הדגימה האחרונה</span><strong>{lastSample}</strong></div>
  </div>;
}