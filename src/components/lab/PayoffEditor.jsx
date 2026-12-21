import React from 'react';
import PayoffTable from '@/components/lab/PayoffTable';
import FieldError from '@/components/lab/FieldError';
export default function PayoffEditor({ game, setGame, errors }) {
  return <div className="form-stack"><div className="section-heading"><h2>מגדירים את התשלומים</h2><p>הזינו את הנקודות של כל שחקן, לכל שילוב פעולות אפשרי.</p></div><label className="field conversion-field">יחס המרה מנקודות לשקלים<div><span>נקודה אחת =</span><input type="number" min="0.001" max="100" step="any" dir="ltr" aria-invalid={errors?.has('conversion') ? true : undefined} value={game.conversion} onChange={e => setGame(g => ({ ...g, conversion: e.target.value }))} /><span>₪</span></div><FieldError errors={errors} field="conversion" /></label><PayoffTable game={game} editable errors={errors} onChange={payoffs => setGame(g => ({ ...g, payoffs }))} /><div className="info-note">המקסימום לזוג מחושב לפי סכום התשלומים באותו שילוב פעולות, ולא לפי סכום המקסימום האישי של כל שחקן. תשלום שלילי נספר כאפס, כי התשלום למשתתף אינו יורד מאפס.</div></div>;
}
