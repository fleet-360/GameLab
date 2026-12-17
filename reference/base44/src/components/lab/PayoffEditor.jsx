import React from 'react';
import PayoffTable from '@/components/lab/PayoffTable';
export default function PayoffEditor({ game, setGame }) {
  return <div className="form-stack"><div className="section-heading"><h2>מגדירים את התשלומים</h2><p>הזינו את הנקודות של כל שחקן, לכל שילוב פעולות אפשרי.</p></div><label className="field conversion-field">יחס המרה מנקודות לשקלים<div><span>נקודה אחת =</span><input type="number" min="0.001" step="any" value={game.conversion} onChange={e => setGame(g => ({ ...g, conversion: e.target.value }))} /><span>₪</span></div></label><PayoffTable game={game} editable onChange={payoffs => setGame(g => ({ ...g, payoffs }))} /><div className="info-note">המקסימום לזוג מחושב לפי סכום התשלומים באותו שילוב פעולות, ולא לפי סכום המקסימום האישי של כל שחקן.</div></div>;
}